#!/usr/bin/env node
// Applications from the operator session.
//
//   node scripts/operator/applications.mjs recommended --person <id>
//       Lists the person's recommended jobs (id | company | title | apply link | manual-submit reason).
//   node scripts/operator/applications.mjs record --person <id> --file <submitted.json> [--commit]
//       Records engine-confirmed submissions as `applied` events. The file is a private JSON array of
//       {job_id, status, submitted_at, company, title, platform, confirmation_text, resume_ref?}.
//       Only status "submitted" with confirmation text is accepted (apply policy rule 3); any other
//       entry stops the whole call before a write. Dry run unless --commit.
import {readFileSync} from 'node:fs';
import process from 'node:process';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,hasFlag,requirePerson} from './session.mjs';

const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

export function applicationEvents(personId,items){
 if(!Array.isArray(items))throw new Error('submissions_must_be_an_array');
 const bad=items.filter(i=>i?.status!=='submitted'||!String(i?.confirmation_text||'').trim()||!i?.job_id||!i?.platform||!i?.submitted_at);
 if(bad.length)throw new Error(`unconfirmed_submissions_refused: ${bad.map(i=>i?.job_id||'?').join(',')} (only confirmed engine submissions may be recorded as applied)`);
 return items.map(i=>({person_id:personId,request_id:`apply_engine:${i.job_id}:applied:v1`,job_id:i.job_id,event_type:'applied',event_at:i.submitted_at,
  source_type:'apply_engine',source_external_id:`${i.platform}:${i.job_id}`,
  subject:`Submitted by ApplyGo apply engine: ${i.company} | ${i.title}`,
  summary:`${i.platform} application to ${i.company} for ${i.title}; confirmation: ${String(i.confirmation_text).slice(0,300)}`,
  raw_metadata:{provider:i.platform,resume_ref:i.resume_ref||null}}));
}

async function main(argv){
 const [cmd]=argv;const personId=requirePerson(argv);
 const client=new McpToolClient(configPath(argv));
 if(cmd==='recommended'){
  const r=unwrap(await client.call('get_jobs',{person_id:personId,status:'recommended',limit:200}));
  for(const j of r.rows||[]){const d=j.description_snapshot||{};console.log([j.id,j.company,j.title,(j.apply_url||j.url||'').slice(0,120),d._manual_submit_reason?`MANUAL:${String(d._manual_submit_reason).slice(0,40)}`:''].join(' | '));}
  console.log(`TOTAL ${(r.rows||[]).length}`);return;
 }
 if(cmd==='record'){
  const events=applicationEvents(personId,JSON.parse(readFileSync(argValue(argv,'--file'),'utf8')));
  for(const e of events){
   if(!hasFlag(argv,'--commit')){console.log(`PLAN applied ${e.job_id} ${e.source_external_id}`);continue;}
   const r=unwrap(await client.call('record_application_event',e));
   console.log(`RECORDED ${e.job_id} ${r?.application?.status||''}${r?.deduplicated?' dedup':''}`);
  }
  return;
 }
 throw new Error('usage: applications.mjs recommended|record');
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
