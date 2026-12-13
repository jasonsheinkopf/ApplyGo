#!/usr/bin/env node
// Manual official-page batch for a search run (docs/operator/cycle-helpers.md).
//
//   node scripts/operator/manual-pages.mjs pending --person <id> --run <run_id>
//       Prints the run's manual official-page sources that still need a record, as JSON.
//   node scripts/operator/manual-pages.mjs record --person <id> --run <run_id> --pages <pages.json>
//       Records one official_page_fallback method result per page.
//
// pages.json is a list of {source_id, company, candidates_seen, new_jobs, note, skip_reason?}.
// A page you read gets execution_status "attempted"; a page you did not read needs a skip_reason
// (for example "checked_within_24h", "bot_protection", "renders_client_side"), or run completion
// stays blocked. Request IDs are derived from the run and source, so re-running is safe.
import {readFileSync} from 'node:fs';
import process from 'node:process';
import {argValue} from './session.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function pendingSourceIds(getRunResult){
 const r=getRunResult?.result??getRunResult;
 return r?.source_coverage?.manual_unaccounted_source_ids||[];
}

export function recordArgs({person,run,page,checkedAt=new Date().toISOString(),operator='operator_session'}){
 if(!UUID.test(run||''))throw new Error('run_id_invalid');
 if(!UUID.test(page?.source_id||''))throw new Error(`source_id_invalid: ${page?.source_id}`);
 const skipped=Boolean(page.skip_reason);
 const n=Math.max(0,Number(page.candidates_seen)||0),s=Math.max(0,Number(page.new_jobs)||0);
 return {
  person_id:person,run_id:run,request_id:`manual-${run.slice(0,8)}-${page.source_id.slice(0,8)}`,
  method_key:'official_page_fallback',company_job_source_id:page.source_id,
  candidates_seen:n,new_jobs:s,strong_matches:s,error_count:0,
  details:{lane:'manual_official_page',company:String(page.company||''),operator,checked_at:checkedAt,
   note:String(page.note||'').slice(0,500),result_status:skipped?'skipped':'succeeded',
   execution_status:skipped?'skipped':'attempted',...(skipped?{skip_reason:String(page.skip_reason)}:{})},
 };
}

async function main(argv){
 const [cmd]=argv;const person=argValue(argv,'--person'),run=argValue(argv,'--run');
 if(!['pending','record'].includes(cmd)||!person||!run)throw new Error('usage: manual-pages.mjs pending|record --person <id> --run <run_id> [--pages <pages.json>]');
 const {operatorClient}=await import('./mcp.mjs');const client=operatorClient(argv);
 if(cmd==='pending'){console.log(JSON.stringify(pendingSourceIds(await client.call('get_run',{person_id:person,run_id:run}))));return;}
 const pages=JSON.parse(readFileSync(argValue(argv,'--pages'),'utf8'));let failed=0;
 for(const page of pages){
  try{await client.call('record_search_method',recordArgs({person,run,page}));console.log(`ok ${page.company||page.source_id}`);}
  catch(e){failed++;console.log(`FAIL ${page.company||page.source_id}: ${e.message}`);}
 }
 const left=pendingSourceIds(await client.call('get_run',{person_id:person,run_id:run}));
 console.log(`recorded ${pages.length-failed}/${pages.length}; still pending ${left.length}`);
 if(failed||left.length)process.exitCode=1;
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.message}`);process.exitCode=1;});
