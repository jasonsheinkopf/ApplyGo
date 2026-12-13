#!/usr/bin/env node
// Seven-stage funnel metrics for one search run, computed from the run's own reviewed candidates.
//
//   node scripts/operator/run-metrics.mjs --person <id> --run <run_id>
//        [--manual-recommended N] [--manual-sources N] [--record] [--close]
//
// Default is a dry run: prints READY/NOT_READY, the seven metrics and the complete_search_run call.
// --record writes the seven metrics (upsert_funnel_metric, idempotent request IDs).
// --close also closes the run as completed, and only when every guard holds (all assigned sources
// attempted, nothing in progress, zero pending reviews, row count equal to the server's candidate count).
// Closing is the Job Search Funnel mission's decision; the parallel sweep never closes runs.
import process from 'node:process';
import {requestId} from './sweep-runner.mjs';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,hasFlag,requirePerson} from './session.mjs';

const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;
export const reasonCategory=r=>(String(r||'').match(/^([A-Za-z /-]+?):/)?.[1]||'other').trim().toLowerCase().replace(/[ /-]+/g,'_');

export function readiness(ingestion,rowCount){
 const t=ingestion.totals||{};
 const blockers=[];
 // Same rule as the server's completion gate: an open slice chain blocks only while its source is
 // still unattempted. A chain whose source already recorded a failed slice is accounted as failed.
 const unattempted=ingestion.unattempted_source_ids||[];
 const open=(ingestion.in_progress_sources||[]).filter(x=>unattempted.includes(x?.source_id??x));
 if(open.length)blockers.push(`in_progress_sources=${open.length}`);
 if((ingestion.unattempted_source_ids||[]).length)blockers.push(`unattempted_sources=${ingestion.unattempted_source_ids.length}`);
 if(Number(t.pending_review_count||0))blockers.push(`pending_reviews=${t.pending_review_count}`);
 if(rowCount!=null&&t.candidate_count!=null&&rowCount!==t.candidate_count)blockers.push(`row_count_mismatch=${rowCount}/${t.candidate_count}`);
 return {ready:!blockers.length,blockers};
}

export function funnelMetrics(rows,totals={},{manualRecommended=0,manualSources=0}={}){
 const c={},hf={};
 for(const j of rows){
  const s=j.description_snapshot||{};const k=`${s._ats_review_stage}:${s._ats_review_outcome}`;c[k]=(c[k]||0)+1;
  if(s._ats_review_stage==='hard_filter'&&s._ats_review_outcome==='rejected'){const q=reasonCategory(s._ats_review_reason);hf[q]=(hf[q]||0)+1;}
 }
 const pre=Number(totals.prefilter_rejected_count||0),n=rows.length;
 const retrieved=n+pre+manualRecommended;
 const HF=c['hard_filter:rejected']||0,LSr=c['light_screen:rejected']||0,LSd=c['light_screen:deferred']||0,DRr=c['deep_review:rejected']||0,DRd=c['deep_review:deferred']||0;
 // review_candidates_batch records recommendations at deep_review or official_verify.
 const rec=(c['deep_review:recommended']||0)+(c['official_verify:recommended']||0)+manualRecommended;
 const afterHF=retrieved-HF-pre,afterLS=afterHF-LSr-LSd,afterDR=afterLS-DRr-DRd;
 return {stage_outcomes:c,metrics:[
  ['retrieved',retrieved,{api_ingested_candidates:n,manual_lane_candidates:manualRecommended,manual_sources_attempted:manualSources,prefilter_rejected:pre,api_sources_attempted:totals.attempted??null,api_sources_failed:totals.failed??null}],
  ['hard_filter',afterHF,{...(totals.prefilter_rejected_by_reason||{}),...hf}],
  ['light_screen',afterLS,{rejected:LSr,deferred:LSd}],
  // deep_review counts the eligible pool that reached deep review: career.search_run_telemetry_ready
  // requires it to equal the run's selected plus deep-review-deferred decisions.
  ['deep_review',afterLS,{rejected:DRr,deferred:DRd}],
  ['official_verify',afterDR,{live_on_official_ats_board_this_run:rec}],
  ['recommended',rec,{selected_deep_review:rec-manualRecommended,manual_lane_recommended:manualRecommended}],
  ['persisted',rec,{}],
 ]};
}

async function main(argv){
 const personId=requirePerson(argv),runId=argValue(argv,'--run');if(!runId)throw new Error('run_id_required');
 const client=new McpToolClient(configPath(argv));
 const head=unwrap(await client.call('get_run_ingestion',{person_id:personId,run_id:runId,limit:1,offset:0}));
 const rows=[];
 for(let o=0;o<20000;o+=100){const x=unwrap(await client.call('get_run_ingestion',{person_id:personId,run_id:runId,limit:100,offset:o}));const b=x.rows||[];rows.push(...b);if(b.length<100)break;}
 const ready=readiness(head,rows.length);
 const opts={manualRecommended:Number(argValue(argv,'--manual-recommended',0)),manualSources:Number(argValue(argv,'--manual-sources',0))};
 const f=funnelMetrics(rows,head.totals,opts);
 console.log(ready.ready?'READY':`NOT_READY ${ready.blockers.join(' ')}`);
 console.log(`STAGES ${JSON.stringify(f.stage_outcomes)}`);
 for(const [stage,count,b] of f.metrics)console.log(`METRIC ${stage} ${count} ${JSON.stringify(b)}`);
 const at=new Date().toISOString(),t=head.totals||{};
 const close={person_id:personId,run_id:runId,status:'completed',summary:{close_reason:'all_sources_processed',sources_assigned:t.source_count??null,sources_attempted:t.attempted??null,candidates:rows.length,recommended_new_postings:f.metrics[5][1],closed_by:'operator',closed_at:at}};
 console.log(`CALL complete_search_run ${JSON.stringify(close)}`);
 if(hasFlag(argv,'--record')||hasFlag(argv,'--close')){
  for(const [stage,count,breakdown] of f.metrics){
   const args={person_id:personId,run_id:runId,stage,candidate_count:count,reason_breakdown:breakdown,sample_metadata:[{computed_from:'get_run_ingestion review stage/outcome plus prefilter ledger',operator:'scripts/operator/run-metrics.mjs'}]};
   args.request_id=requestId(runId,'upsert_funnel_metric',args);
   await client.call('upsert_funnel_metric',args);console.log(`RECORDED ${stage} ${count}`);
  }
 }
 if(hasFlag(argv,'--close')){
  if(!ready.ready)throw new Error(`close_refused ${ready.blockers.join(' ')}`);
  close.request_id=requestId(runId,'complete_search_run',{run_id:runId,status:'completed'});
  await client.call('complete_search_run',close);console.log('CLOSED completed');
 }
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
