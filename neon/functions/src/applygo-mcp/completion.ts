import {error} from './db.ts';
import {readIngestion,requireIngestionComplete} from './ats-ingestion.ts';
export const stages = ['retrieved','hard_filter','light_screen','deep_review','official_verify','recommended','persisted'];
// review_candidates_batch records a decision for every evaluated candidate,
// including hard-filter and light-screen exits. Only decisions at or after deep
// review belong to the deep-review pool (career.search_run_telemetry_ready
// applies the same predicate). Legacy rows without a stage remain in the pool.
const preDeepReviewStages = new Set(['hard_filter','light_screen']);
export function isDeepReviewDecision(d:any) {
 const stage = d.metadata?.stage ?? d.selection_dimensions?.stage;
 return d.decision==='selected' || !preDeepReviewStages.has(stage);
}
export function completionSummary(metrics:any[], allDecisions:any[]) {
 const counts = new Map(metrics.map(m=>[m.stage,Number(m.candidate_count)]));
 const decisions = allDecisions.filter(isDeepReviewDecision);
 const selected = decisions.filter(d=>d.decision==='selected');
 const deferred = decisions.filter(d=>d.decision==='deferred');
 const deep = counts.get('deep_review') ?? 0;
 return {
  funnel:Object.fromEntries(counts), deep_review_count:deep,
  deep_review_eligible_count:deep, deep_review_persisted_count:decisions.length,
  deep_review_persistence_gap:Math.max(0,deep-decisions.length),
  deep_review_selected_count:selected.length, deep_review_deferred_count:deferred.length,
  deep_review_selection_dimensions:[...new Set(decisions.flatMap(d=>Object.keys(d.selection_dimensions||{})))],
  deep_review_deferred_sample:deferred.slice(0,10).map(d=>({candidate_key:d.candidate_key,reason:d.decision_reason})),
  pre_deep_review_decision_count:allDecisions.length-decisions.length,
  reused_prior_decision_count:decisions.filter(d=>d.metadata?.unchanged_prior_review===true).length
 };
}
// The BEFORE status trigger reads the stored summary, not NEW.summary. Stage the
// derived summary first inside the caller's transaction; a failed gate rolls it back.
export async function prepareCompletion(tx:any, a:any) {
 const [current]=await tx`select status,summary from career.search_run where id=${a.run_id}::uuid and person_id=${a.person_id} for update`;
 if(current && current.status!=='running' && current.status!==a.status)error('search_run_already_closed',409);
 const metrics=await tx`select stage,candidate_count,reason_breakdown from career.search_funnel_metric where run_id=${a.run_id}::uuid`;
 const decisions=await tx`select candidate_key,decision,decision_reason,selection_dimensions,metadata from career.search_candidate_decision where run_id=${a.run_id}::uuid`;
 const counts=new Map(metrics.map((m:any)=>[m.stage,Number(m.candidate_count)]));
 let apiDeferrals:any[]=[];
 const atsIngest=current?.summary?.ingestion_contract==='ats_ingest_v1' || a.summary?.ingestion_contract==='ats_ingest_v1';
 // Read for every ats_ingest_v1 close: completion gates use it, and any close records per-source timing (#1334).
 const ingestion=atsIngest?await readIngestion(tx,a,false):null;
 if(a.status==='completed') {
  if(atsIngest) {
   // Same latest-row-per-source rule as career.search_run_official_source_coverage.
   if(ingestion.unattempted_source_ids.length)apiDeferrals=await tx`
    select distinct on (company_job_source_id) company_job_source_id::text as source_id,
           details->>'execution_status' as execution_status,
           coalesce(nullif(details->>'defer_reason',''),nullif(details->>'skip_reason',''),nullif(details->>'reason','')) as reason
    from career.search_run_method
    where run_id=${a.run_id}::uuid and company_job_source_id=any(${ingestion.unattempted_source_ids}::uuid[])
    order by company_job_source_id, created_at desc`;
   requireIngestionComplete(ingestion,counts.get('retrieved')||0,apiDeferrals,metrics.find((m:any)=>m.stage==='hard_filter')||null);
  }
  if(stages.some(s=>!counts.has(s)))error('all_seven_funnel_stages_required',409);
  for(let i=1;i<stages.length;i++)if(counts.get(stages[i])!>counts.get(stages[i-1])!)error('funnel_counts_inconsistent',409);
 }
 const summary:any={...(a.summary||{}),...completionSummary(metrics,decisions)};
 if(ingestion?.timing)summary.sweep_timing=ingestion.timing;
 if(apiDeferrals.length)summary.api_deferred_sources=apiDeferrals.map((d:any)=>({source_id:d.source_id,execution_status:d.execution_status,reason:d.reason}));
 await tx`update career.search_run set summary=summary || ${tx.json(summary)} where id=${a.run_id}::uuid and person_id=${a.person_id}`;
 const [gate]=await tx`select career.search_run_telemetry_ready(${a.run_id}::uuid) as ready, career.search_run_official_source_coverage(${a.run_id}::uuid,80) as source_coverage`;
 if(a.status==='completed' && !gate.ready) {
  throw Object.assign(new Error('search_run_completion_blocked'),{status:409,details:{source_coverage:gate.source_coverage,deep_review_eligible_count:counts.get('deep_review'),decision_count:decisions.length,deep_review_decision_count:summary.deep_review_persisted_count,action:'Correct source accounting and candidate dimensions, or close honestly as partial. Do not retry unchanged.'}});
 }
 return {...a,summary:{...summary,telemetry_ready:gate.ready,source_coverage:gate.source_coverage}};
}
