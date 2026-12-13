import {error, hash} from './db.ts';
import {fetchAts, fetchAtsDetails, queryContext, classifyPosting, providers, RECENCY_WINDOW_PROVIDERS, LISTING_FIRST_PROVIDERS, FULL_REFRESH_WINDOW_MS, RETRIEVAL_BUDGET_MS, listingFingerprintText, reusableStored, planListingFirst, hydrateListingFirst} from './ats-fetch.mjs';
import {runControl} from './control.ts';
import {listingPrefilterPolicy,listingVerdict,emptyListingPrefilterReceipt,recordListingVerdict,sumListingPrefilterReceipts,enforcedListingReason,listingEnforcementFingerprintText} from './listing-prefilter.mjs';
import {descriptionSalaryFill} from './salary.mjs';
import {locationTerms} from './location-terms.mjs';
import {SOURCE_COUNTRY_GATE_VERSION,SOURCE_COUNTRY_REASON,sourceCountryPolicy,sourceCountryVerdict,sourceCountryFingerprintText,emptySourceCountryReceipt,recordSourceCountryVerdict,sumSourceCountryReceipts} from './source-country.mjs';

const uuid = (x:any) => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);

// Production source scope (frozen_run_assignment_v1). start_search_run freezes a
// bounded, person-scoped batch in search_run.summary.source_assignment. That
// batch is the run's entire ATS work set: ingestion, readback, and completion
// never consult the global watch/source catalog.
// Zero requests the full watched API universe; eight is only a transport bound.
export const RUN_API_BATCH_SIZE=0;
export const INGEST_CALL_MAX_SOURCES=8;
export function assignedApiSourceIds(summary:any):string[]|null {
 const ids=summary?.source_assignment?.api_source_ids;
 return Array.isArray(ids)?ids.map(String):null;
}
// Splits remaining assigned IDs into ingest calls of at most eight; a call
// limit, never a cap on the sweep.
export function planIngestionBatches(ids:string[]):string[][] {
 const batches:string[][]=[];
 for(let i=0;i<ids.length;i+=INGEST_CALL_MAX_SOURCES)batches.push(ids.slice(i,i+INGEST_CALL_MAX_SOURCES));
 return batches;
}
export function assertAssignedSources(sourceIds:any, runSummary:any) {
 if(!Array.isArray(sourceIds) || !sourceIds.length)error('explicit_source_ids_required');
 if(sourceIds.length>INGEST_CALL_MAX_SOURCES || sourceIds.some((id:any)=>!uuid(id)) || new Set(sourceIds).size!==sourceIds.length)error('invalid_ingestion_sources');
 const assigned=assignedApiSourceIds(runSummary);
 if(!assigned)error('run_source_assignment_missing',409);
 const allowed=new Set(assigned);
 const outside=sourceIds.filter((id:string)=>!allowed.has(id));
 if(outside.length)throw Object.assign(new Error('source_not_assigned_to_run'),{status:403,details:{unassigned_source_ids:outside,action:'Ingest only get_run.source_coverage.unaccounted_source_ids. Other sources belong to future runs.'}});
}

export const normalizedJobUrl=(value:any) => typeof value==='string'?value.trim().split('#')[0].replace(/\/+$/,'').toLowerCase():'';

const HTML_ENTITIES:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function decodeHtmlEntities(value:string) {
 return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,entity)=>{
  const lower=entity.toLowerCase();
  if(lower.startsWith('#')) {
   const point=Number.parseInt(lower.slice(lower[1]==='x'?2:1),lower[1]==='x'?16:10);
   return Number.isInteger(point) && point>=0 && point<=0x10ffff?String.fromCodePoint(point):_;
  }
  return HTML_ENTITIES[lower]??_;
 });
}
// Material comparisons deliberately ignore provider markup, entity encoding,
// whitespace and case. The normalized value is never persisted as a second copy
// of the description; only its hash is stored in description_snapshot.
export function normalizeMaterialText(value:any) {
 return decodeHtmlEntities(String(value??'')).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().toLocaleLowerCase('en-US');
}
const materialTokens=(value:any)=>normalizeMaterialText(value).match(/[\p{L}\p{N}]+/gu)||[];
export function materialTokenSimilarity(left:any,right:any) {
 const a=new Set(materialTokens(left)), b=new Set(materialTokens(right));
 if(!a.size && !b.size)return 1;
 let shared=0;
 for(const token of a)if(b.has(token))shared++;
 return (2*shared)/(a.size+b.size);
}
export const MATERIAL_DESCRIPTION_SIMILARITY_THRESHOLD=0.8;
// Version of normalizeMaterialText/material hashing recorded with the hashes.
// Bump it when either changes: rows on an older version are rehashed by the
// per-posting update and never take the unchanged-listing skip.
export const MATERIAL_HASH_VERSION=1;
const norm=(value:any)=>normalizeMaterialText(value);
const numberValue=(value:any)=>Number(value??0);
function materialScalarChanged(job:any,prior:any) {
 if(norm(prior.title)!==norm(job.title) || norm(prior.location)!==norm(job.location))return true;
 // Persistence keeps the prior salary when the feed omits it (coalesce), so a
 // blank incoming value is not a change; comparing it would reopen review on every run.
 const present=(value:any)=>value!==null && value!==undefined && value!=='';
 if(present(job.salary_min) && numberValue(prior.salary_min)!==numberValue(job.salary_min))return true;
 if(present(job.salary_max) && numberValue(prior.salary_max)!==numberValue(job.salary_max))return true;
 if(present(job.salary_currency) && norm(prior.salary_currency)!==norm(job.salary_currency))return true;
 const recordedEmployment=prior.description_snapshot?._ats_employment_type;
 return recordedEmployment!==undefined && norm(recordedEmployment)!==norm(job.employment_type);
}
// Keep never-reviewed postings on the existing byte-sensitive path. Once a
// decision exists, only scalar changes or a materially different description
// reopen review. A legacy reviewed row gets one conservative backfill pass:
// scalar matches stay reviewed while the new material hashes are recorded.
export function classifyMaterialPosting(job:any,prior:any) {
 const classification=classifyPosting(job,prior);
 if(classification!=='changed' || !prior)return classification;
 const flag=prior.description_snapshot?._ats_pending_review;
 const reviewed=flag===false || String(prior.status||'').toLowerCase()!=='shadow_candidate';
 if(!reviewed)return classification;
 if(materialScalarChanged(job,prior))return 'changed';
 if(!prior.description_snapshot?._ats_material_hash)return 'known_unchanged';
 return materialTokenSimilarity(prior.description,job.description)<MATERIAL_DESCRIPTION_SIMILARITY_THRESHOLD?'changed':'known_unchanged';
}

// Republication. A provider publication date more than a day after the one
// this row was last compared with is a repost and reopens review, once. The
// source_posted_at column keeps the first publication date (the update
// coalesces it), so it cannot be the baseline on its own: every later run would
// see the same republication again and reopen an already reviewed row forever.
// Ingestion therefore records the publication date it compared with in
// description_snapshot._ats_source_published_at on every insert and update.
// A row written before that key existed is covered by its last review: a
// completed review at or after the publication already saw it.
export function republishedSincePrior(job:any,prior:any) {
 const posted=Date.parse(job?.source_posted_at);
 if(!prior || !Number.isFinite(posted))return false;
 const snapshot=prior.description_snapshot||{};
 const recorded=Date.parse(snapshot._ats_source_published_at);
 const baselines=[Date.parse(prior.source_posted_at),recorded].filter(Number.isFinite);
 if(!baselines.length || posted<=Math.max(...baselines)+DAY_MS)return false;
 if(!Number.isFinite(recorded) && snapshot._ats_pending_review===false) {
  const reviewed=Date.parse(snapshot._ats_reviewed_at);
  if(Number.isFinite(reviewed) && reviewed>=posted)return false;
 }
 return true;
}

// ATS payloads always carry a provider external ID. Before any insert/update,
// prove that the database matcher is injective for this page. A broken identity
// function or overly broad fallback must fail the whole transaction instead of
// letting PostgreSQL UPDATE ... FROM choose one arbitrary payload for a shared
// canonical row.
export function assertOneToOneCanonicalMatches(matched:any[], page:any[]) {
 const identityOwners=new Map<string,string>();
 const priorOwners=new Map<string,string>();
 for(const match of matched) {
  const job=page[match.input_index];
  if(!job || !job.external_job_id)error('ats_identity_collision',409);
  const incoming=`${job.external_job_id}|${normalizedJobUrl(job.url)}`;
  const identity=match.identity_key==null?'':String(match.identity_key);
  if(identity) {
   const owner=identityOwners.get(identity);
   if(owner && owner!==incoming)throw Object.assign(new Error('ats_identity_collision'),{status:409,details:{collision_type:'computed_identity_many_to_one',identity_key:identity,action:'Do not persist this source until canonical identity matching is repaired.'}});
   identityOwners.set(identity,incoming);
  }
  const prior=match.prior;
  if(!prior)continue;
  const priorId=String(prior.id||'');
  const owner=priorOwners.get(priorId);
  if(owner && owner!==incoming)throw Object.assign(new Error('ats_identity_collision'),{status:409,details:{collision_type:'canonical_job_many_to_one',canonical_job_id:priorId,action:'Do not persist this source until canonical identity matching is repaired.'}});
  priorOwners.set(priorId,incoming);
  if(prior.external_job_id && String(prior.external_job_id)!==String(job.external_job_id))
   throw Object.assign(new Error('ats_identity_collision'),{status:409,details:{collision_type:'external_id_conflict',canonical_job_id:priorId,prior_external_job_id:String(prior.external_job_id),incoming_external_job_id:String(job.external_job_id),action:'Do not overwrite a canonical job with a different ATS external ID.'}});
 }
}
// Distinct provider IDs that share one job URL cannot both be stored
// (UNIQUE (person_id, url)), and keeping either would silently drop the other.
// Return those groups so the source fails closed as unknown coverage.
export function sharedUrlIdentityConflicts(jobs:any[]) {
 const byUrl=new Map<string,Set<string>>();
 for(const job of jobs){const url=normalizedJobUrl(job.url);if(!url)continue;if(!byUrl.has(url))byUrl.set(url,new Set());byUrl.get(url)!.add(String(job.external_job_id));}
 return [...byUrl.entries()].filter(([,ids])=>ids.size>1).map(([url,ids])=>({url,external_job_ids:[...ids].sort()}));
}
// Official pages read by hand each run. A person can raise it with
// person_workspace.config.search.manual_source_batch_size (the database function clamps it to 0..50).
export const RUN_MANUAL_BATCH_SIZE=12;
export async function assignRunSources(tx:any, runId:string) {
 const [row]=await tx`select career.assign_search_run_sources(${runId}::uuid,${providers}::text[],${RUN_API_BATCH_SIZE},
  coalesce((select case when w.config->'search'->>'manual_source_batch_size' ~ '^[0-9]{1,3}$' then (w.config->'search'->>'manual_source_batch_size')::int end
   from career.search_run r join career.person_workspace w on w.person_id=r.person_id and w.active where r.id=${runId}::uuid),${RUN_MANUAL_BATCH_SIZE}),80) as assignment`;
 const assignment=row?.assignment;
 if(!assignedApiSourceIds({source_assignment:assignment}))error('run_source_assignment_failed',409);
 return {source_assignment:assignment,ingest_batches:planIngestionBatches(assignment.api_source_ids)};
}

// Screening before more retrieval (#123). New ingestion must not outrun review:
// once this run holds more than this many saved-but-unreviewed candidates, more
// sources are refused until they are evaluated. A small allowance remains so
// candidates whose evidence is genuinely unresolved (they stay pending by
// contract) cannot deadlock the sweep.
// Per worker slice (#1335): the backlog is run-wide, so N parallel workers sharing one run each
// get the same 25-candidate allowance by declaring `parallel_workers` on ingest_ats_sources. The
// ceiling stays bounded (8 x 25 = 200) and completion still requires zero pending reviews.
export const MAX_PENDING_REVIEWS_BEFORE_FETCH=25;
export const MAX_PARALLEL_REVIEW_WORKERS=8;
export function reviewBacklogAllowance(parallelWorkers:any=null):number {
 if(parallelWorkers===undefined || parallelWorkers===null)return MAX_PENDING_REVIEWS_BEFORE_FETCH;
 if(!Number.isInteger(parallelWorkers) || parallelWorkers<1 || parallelWorkers>MAX_PARALLEL_REVIEW_WORKERS)error('invalid_parallel_workers');
 return MAX_PENDING_REVIEWS_BEFORE_FETCH*parallelWorkers;
}
export function assertReviewBacklogAllowsFetch(pendingReviewCount:number, parallelWorkers:any=null) {
 const allowance=reviewBacklogAllowance(parallelWorkers);
 if(pendingReviewCount>allowance)throw Object.assign(new Error('review_backlog_blocks_ingestion'),{status:409,details:{pending_review_count:pendingReviewCount,max_pending_reviews_before_fetch:allowance,per_worker_allowance:MAX_PENDING_REVIEWS_BEFORE_FETCH,parallel_workers:parallelWorkers??1,action:`Evaluate this run's saved candidates (get_run_ingestion) and persist real outcomes before fetching more sources. Up to ${allowance} genuinely unresolved candidates may stay pending.`}});
}

// Sliced ingestion of one large source (ats_ingest_slice_v1). Boards of
// thousands of postings exceed one edge invocation's CPU/memory, so a caller may
// persist a single source across several bounded calls. Each call reads the
// board's current identity listing, orders it by provider external ID and
// persists only the postings after `source_cursor` (the previous slice's last
// external ID), at most `source_slice_size` of them. A keyset cursor rather than
// a numeric offset keeps a posting that closes between calls from shifting the
// next slice past an unseen posting.
//
// Cost (#1270): where the provider serves bodies
// separately (Greenhouse), the listing omits them and only the slice's postings
// are fetched in full, so a call's work tracks the slice, not the board. For
// Anduril the content=true board is 43 MB and cost ~1.3 s CPU and ~230 MB heap
// to parse and normalize on every slice; the listing is 2.6 MB. The listing is
// re-read on every call rather than stored as a per-run manifest: it is cheap,
// always current, and needs no schema or receipt growth.
//
// Coverage contract: a non-final slice is written to the receipt's
// `source_slices`, never to `source_results`, and records no search_run_method
// row. The source therefore stays in get_run.source_coverage.unaccounted_source_ids
// and get_run_ingestion.unattempted_source_ids until its final slice commits. The
// final slice records one `source_results` entry and one method row carrying the
// chain's aggregated counts and candidate IDs, so every reader of the latest
// receipt per source (readback, completion, dashboard SQL) sees the whole board.
// A failed slice records the source as failed (unknown coverage, as for any
// failed source) and leaves the chain open so it can continue from the same
// cursor.
//
// Review backlog: a continuation slice is guarded exactly like any other fetch.
// This cannot deadlock: candidates saved by earlier slices are part of this
// run's candidate set (get_run_ingestion rows and pending_review_count), carry
// this run's _ats_ingest_run_id, and review_candidates_batch clears them without
// the source being complete.
export const SOURCE_SLICE_MAX=1000;
export function assertSliceArgs(a:any) {
 const sized=a.source_slice_size!==undefined && a.source_slice_size!==null;
 const cursor=a.source_cursor===undefined?null:a.source_cursor;
 if(cursor!==null && !sized)error('source_slice_size_required');
 if(!sized)return null;
 if(!Number.isInteger(a.source_slice_size) || a.source_slice_size<1 || a.source_slice_size>SOURCE_SLICE_MAX)error('invalid_source_slice_size');
 if(!Array.isArray(a.source_ids) || a.source_ids.length!==1)error('source_slice_requires_single_source');
 if(cursor!==null && (typeof cursor!=='string' || !cursor.trim() || cursor.length>200))error('invalid_source_cursor');
 return {size:a.source_slice_size as number,cursor:cursor as string|null};
}
// Code-unit order: deterministic across runtimes and calls (no locale collation).
const byExternalId=(x:any,y:any)=>x.external_job_id<y.external_job_id?-1:x.external_job_id>y.external_job_id?1:0;
export function sliceBoard(jobs:any[], slice:{size:number,cursor:string|null}) {
 const ordered=[...jobs].sort(byExternalId);
 const start=slice.cursor===null?0:ordered.findIndex(j=>j.external_job_id>slice.cursor!);
 const remaining=start<0?[]:ordered.slice(start);
 const page=remaining.slice(0,slice.size);
 const complete=remaining.length<=slice.size;
 return {jobs:page,complete,next_cursor:complete?null:page[page.length-1].external_job_id,board_postings_observed:ordered.length,remaining_after_slice:remaining.length-page.length};
}
// Rebuilds each source's open slice chain from this run's receipts in commit
// order. A first slice (no cursor) starts a chain, a matching continuation
// extends it, and any succeeded source result (final slice or whole-board
// ingestion) closes it.
export function sliceChains(operations:any[]) {
 const chains=new Map<string,any[]|null>();
 for(const op of operations) {
  for(const s of op.result?.source_slices||[]) {
   const chain=chains.get(s.source_id);
   if(s.slice?.cursor==null)chains.set(s.source_id,[s]);
   else if(chain && chain[chain.length-1].slice?.next_cursor===s.slice.cursor)chain.push(s);
  }
  for(const s of op.result?.source_results||[])if(s.result_status==='succeeded')chains.set(s.source_id,null);
 }
 return chains;
}
function sliceCursorMismatch(sourceId:string, expected:string|null):never {
 throw Object.assign(new Error('source_slice_cursor_mismatch'),{status:409,details:{source_id:sourceId,expected_next_cursor:expected,action:'Continue with get_run_ingestion.in_progress_sources[].next_cursor, or omit source_cursor to restart this source from its first slice.'}});
}
// The chain is rebuilt from this source's entries only: sliceChains keys every
// step on source_id, so receipts that never mention the source cannot change
// its chain. SQL keeps just those entries (slices in receipt order, succeeded
// results as closing markers), so a call reads its own source's history instead
// of every receipt in the run.
export async function openSliceChain(db:any, a:any, sourceId:string) {
 const operations=await db`
  select jsonb_build_object(
   'source_slices',coalesce((select jsonb_agg(s order by x.ord) from jsonb_array_elements(coalesce(o.result->'source_slices','[]'::jsonb)) with ordinality x(s,ord) where s->>'source_id'=${sourceId}),'[]'::jsonb),
   'source_results',coalesce((select jsonb_agg(jsonb_build_object('source_id',r->>'source_id','result_status',r->>'result_status') order by x.ord) from jsonb_array_elements(coalesce(o.result->'source_results','[]'::jsonb)) with ordinality x(r,ord) where r->>'source_id'=${sourceId} and r->>'result_status'='succeeded'),'[]'::jsonb)) as result
  from career.mcp_operation o where o.person_id=${a.person_id} and o.tool='ingest_ats_sources' and o.result->>'run_id'=${a.run_id}
   and (coalesce(o.result->'source_slices','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('source_id',${sourceId}::text))
    or coalesce(o.result->'source_results','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('source_id',${sourceId}::text,'result_status','succeeded')))
  order by o.created_at`;
 return sliceChains(operations).get(sourceId)||null;
}
// The ingest pre-check's backlog count, computed in SQL. Same candidate
// set as readIngestion: the latest receipt per assigned source plus every
// assigned source's slice candidates, counted where review is still pending.
// Only the count leaves the database, so the guard costs the same at the
// run's first call and its thousandth.
export async function pendingReviewCount(db:any, a:any, assigned:string[]) {
 const [row]=await db`
  with ops as (select o.created_at,o.result from career.mcp_operation o where o.person_id=${a.person_id} and o.tool='ingest_ats_sources' and o.result->>'run_id'=${a.run_id}),
  latest as (select distinct on (r->>'source_id') r->'candidate_ids' as candidate_ids from ops cross join lateral jsonb_array_elements(coalesce(ops.result->'source_results','[]'::jsonb)) with ordinality x(r,ord)
   where r->>'source_id'=any(${assigned}::text[]) order by r->>'source_id',ops.created_at desc,x.ord desc),
  ids as (select jsonb_array_elements_text(case when jsonb_typeof(candidate_ids)='array' then candidate_ids else '[]'::jsonb end) as id from latest
   union select jsonb_array_elements_text(case when jsonb_typeof(s->'candidate_ids')='array' then s->'candidate_ids' else '[]'::jsonb end) from ops cross join lateral jsonb_array_elements(coalesce(ops.result->'source_slices','[]'::jsonb)) s
   where s->>'source_id'=any(${assigned}::text[]))
  select count(*)::int as pending_review_count from career.job_posting j
  where j.person_id=${a.person_id} and j.id in (select id::uuid from ids) and j.description_snapshot->>'_ats_pending_review'='true'`;
 return Number(row?.pending_review_count)||0;
}
const COUNT_KEYS=['live_postings_observed','new','changed','pending','known_unchanged','excluded','prefilter_rejected_count','prefiltered_known_count','prefilter_fallback_count'];
function aggregateSlices(prior:any[], current:any) {
 const all=[...prior,current];
 const total:any={...current,candidate_ids:[...new Set(all.flatMap(s=>s.candidate_ids||[]))]};
 for(const key of COUNT_KEYS)total[key]=all.reduce((sum,s)=>sum+(s[key]||0),0);
 // A sliced board's time is the sum of its slices' server time.
 const timed=all.filter(s=>s.timing);
 if(timed.length)total.timing={contract:SOURCE_TIMING_CONTRACT,retrieval_ms:timed.reduce((sum,s)=>sum+(s.timing.retrieval_ms||0),0),persist_ms:timed.reduce((sum,s)=>sum+(s.timing.persist_ms||0),0),slices_timed:timed.length};
 total.prefilter_rejected_by_reason={};
 for(const s of all)for(const [reason,n] of Object.entries(s.prefilter_rejected_by_reason||{}))total.prefilter_rejected_by_reason[reason]=(total.prefilter_rejected_by_reason[reason]||0)+Number(n);
 const listing=sumListingPrefilterReceipts(all.map(s=>s.listing_prefilter));
 if(listing)total.listing_prefilter=listing;
 const country=sumSourceCountryReceipts(all.map(s=>s.source_country));
 if(country)total.source_country=country;
 return finalizeReceiptCounts(total);
}

// Pre-persistence hard filters (docs/architecture/pre-persistence-hard-filters.md,
// #1272/#1313). The only gate is authoritative freshness: a genuinely new posting
// (no canonical match) whose provider publication date has high confidence and
// is older than the person's freshness cap at the run's frozen clock is recorded
// in career.search_prefilter_decision and not inserted into job_posting.
// Everything else (unknown/low/missing dates, any canonical match, a gate that
// is off, a failed evidence write) follows the persist-then-review path.
//
// Enablement is canonical state, never a deploy: the active
// job_search_profile.source_policy.prefilter_freshness must be true when the run
// starts (freeze) and still true, with the same cap, at each ingest. Turning the
// flag off therefore returns the very next ingest call to persist-then-review.
export const RECEIPT_CONTRACT='ats_ingest_receipt_v2';
export const PREFILTER_POLICY_CONTRACT='prefilter_policy_v1';
export const PREFILTER_FRESHNESS_GATE='prefilter_freshness_v1';
export const PREFILTER_FRESHNESS_REASON='freshness_cap_exceeded_v1';
export const PREFILTER_FRESHNESS_DAYS_MAX=3650;
const DAY_MS=86400000;
export function prefilterPolicyFields(personId:string, profile:any) {
 const days=profile?.freshness_days;
 const valid=Number.isInteger(days) && days>=1 && days<=PREFILTER_FRESHNESS_DAYS_MAX;
 return {gate_version:PREFILTER_FRESHNESS_GATE,person_id:personId,enabled:profile?.source_policy?.prefilter_freshness===true && valid,freshness_days:valid?days:null};
}
const policyFingerprint=(f:any)=>hash(JSON.stringify([f.gate_version,f.person_id,f.enabled,f.freshness_days]));
// Called once, when start_search_run creates an ats_ingest_v1 run. The clock is
// the run's own started_at; a resumed or legacy run without a freeze keeps the
// gate off for its whole life.
export async function freezePrefilterPolicy(tx:any, runId:string, personId:string) {
 const [run]=await tx`select started_at from career.search_run where id=${runId}::uuid and person_id=${personId}`;
 const [profile]=await tx`select version,freshness_days,source_policy from career.job_search_profile where person_id=${personId} and active order by version desc limit 1`;
 if(!run)error('search_run_not_found',404);
 const fields=prefilterPolicyFields(personId,profile);
 const policy={contract:PREFILTER_POLICY_CONTRACT,...fields,profile_version:profile?.version??null,policy_fingerprint:await policyFingerprint(fields),frozen_at:new Date(run.started_at).toISOString()};
 await tx`update career.search_run set summary=summary||${tx.json({prefilter_policy:policy})} where id=${runId}::uuid and person_id=${personId}`;
 return policy;
}
// The gate is active only when the frozen policy is intact and the current
// canonical policy still matches it. Any doubt returns an inactive gate with
// its reason, which means persist-then-review.
export async function resolvePrefilterGate(policy:any, personId:string, currentProfile:any, runStartedAt:any) {
 const off=(reason:string)=>({active:false,gate_version:PREFILTER_FRESHNESS_GATE,reason});
 if(!policy || typeof policy!=='object')return off('policy_not_frozen');
 if(policy.contract!==PREFILTER_POLICY_CONTRACT || policy.gate_version!==PREFILTER_FRESHNESS_GATE || policy.person_id!==personId)return off('policy_not_applicable');
 if(policy.enabled!==true)return off('disabled');
 const days=policy.freshness_days;
 if(!Number.isInteger(days) || days<1 || days>PREFILTER_FRESHNESS_DAYS_MAX)return off('policy_invalid');
 if(await policyFingerprint(policy)!==policy.policy_fingerprint)return off('policy_fingerprint_invalid');
 const clock=Date.parse(policy.frozen_at);
 // The frozen clock is the run's own started_at; anything else was not frozen by start_search_run.
 if(!Number.isFinite(clock) || runStartedAt==null || clock!==new Date(runStartedAt).getTime())return off('policy_clock_invalid');
 const current=prefilterPolicyFields(personId,currentProfile);
 if(!current.enabled)return off('disabled_since_freeze');
 if(await policyFingerprint(current)!==policy.policy_fingerprint)return off('policy_changed_since_freeze');
 return {active:true,gate_version:PREFILTER_FRESHNESS_GATE,reason_code:PREFILTER_FRESHNESS_REASON,freshness_days:days,clock_ms:clock,frozen_at:policy.frozen_at,policy_fingerprint:policy.policy_fingerprint,profile_version:policy.profile_version??null};
}
// A date with no time of day (Workday startDate "2026-10-05") is normalized to
// midnight UTC, which can be most of a day earlier than the employer's local
// date. Such a date, whether marked by the adapter or simply at midnight UTC,
// gets this grace so a posting inside the cap in any time zone is never rejected.
export const DAY_PRECISION_GRACE_DAYS=2;
export function postedAtGraceDays(job:any) {
 const posted=Date.parse(job?.source_posted_at);
 return job?.source_posted_at_precision==='day' || (Number.isFinite(posted) && posted%DAY_MS===0)?DAY_PRECISION_GRACE_DAYS:0;
}
// Deterministic: only a high-confidence, parseable provider publication date
// strictly older than the cap (plus any day-precision grace) is stale. Exactly
// the cap is not stale; a date after the frozen clock is fresh. Discovery or
// update time is never used.
export function freshnessVerdict(job:any, gate:any):'stale'|'fresh'|'unknown' {
 if(job?.source_posted_at_confidence!=='high' || typeof job.source_posted_at!=='string')return 'unknown';
 const posted=Date.parse(job.source_posted_at);
 if(!Number.isFinite(posted))return 'unknown';
 return gate.clock_ms-posted>(gate.freshness_days+postedAtGraceDays(job))*DAY_MS?'stale':'fresh';
}
// Enforced listing prefilter (listing_prefilter_v1 in mode 'enforce'). Unlike
// freshness it is not frozen per run: like report mode it reads the active
// profile at every ingest call, so the owner's update_listing_prefilter applies
// from the next call. Its ledger rows carry gate_version listing_prefilter_v1 and
// a fingerprint over the enforced title lists (never the location list, which
// stays report-only). Anything other than a usable enforce policy is inactive.
export const LISTING_GATE_VERSION='listing_prefilter_v1';
export async function resolveListingGate(policy:any, profileVersion:any=null) {
 if(!policy?.active || policy.mode!=='enforce')return {active:false};
 return {active:true,gate_version:LISTING_GATE_VERSION,policy_fingerprint:await hash(listingEnforcementFingerprintText(policy)),profile_version:profileVersion!=null && Number.isInteger(Number(profileVersion))?Number(profileVersion):null};
}
// Source country filter (source_country_v1, source-country.mjs). Configured on
// the source row (query_defaults.country_include), read on every ingest call
// like the source's other query_defaults, and active only for an adapter that
// publishes structured countries. Its ledger rows carry gate_version
// source_country_v1, reason source_country_not_included_v1, no profile version
// and a fingerprint over the source ID and the resolved country codes.
export async function resolveSourceCountryGate(source:any) {
 const policy=sourceCountryPolicy(source?.query_defaults);
 if(!policy)return {gate:{active:false},policy:null,receipt:null};
 const receipt:any=emptySourceCountryReceipt(policy,source.provider_key);
 if(!receipt.active)return {gate:{active:false},policy,receipt};
 const gate={active:true,gate_version:SOURCE_COUNTRY_GATE_VERSION,reason_code:SOURCE_COUNTRY_REASON,policy_fingerprint:await hash(sourceCountryFingerprintText(policy,source.id)),profile_version:null};
 receipt.policy_fingerprint=gate.policy_fingerprint;
 return {gate,policy,receipt};
}
const persistedCandidates=(r:any)=>(r.new||0)+(r.changed||0)+(r.pending||0);
export function finalizeReceiptCounts(r:any) {
 r.observed_count=r.live_postings_observed||0;
 r.persisted_candidate_count=persistedCandidates(r);
 r.prefilter_rejected_count=r.prefilter_rejected_count||0;
 r.prefiltered_known_count=r.prefiltered_known_count||0;
 r.prefilter_fallback_count=r.prefilter_fallback_count||0;
 r.prefilter_rejected_by_reason=r.prefilter_rejected_by_reason||{};
 return r;
}
// Conservation for one successful receipt (or non-final slice). The buckets are
// mutually exclusive: every observed posting is exactly one of them. Legacy
// ats_ingest_v1 receipts carry no prefilter buckets and are not checked here.
export function receiptConservation(r:any) {
 const observed=r.observed_count??r.live_postings_observed??0;
 const accounted=persistedCandidates(r)+(r.prefilter_rejected_count||0)+(r.prefiltered_known_count||0)+(r.known_unchanged||0)+(r.excluded||0);
 const reasons=Object.values(r.prefilter_rejected_by_reason||{}).reduce((sum:number,n:any)=>sum+Number(n),0);
 const ok=observed===accounted && reasons===(r.prefilter_rejected_count||0) && (r.persisted_candidate_count??persistedCandidates(r))===persistedCandidates(r);
 return {ok,observed,accounted,source_id:r.source_id};
}

// Per-source server timing (#1334). Every receipt carries the wall time this
// edge invocation spent retrieving the source (outside the writer lock) and
// persisting it (inside the lock). Timing is telemetry only: it never decides
// coverage, conservation or review. sweepTiming() summarizes the latest
// receipt per assigned source for get_run_ingestion and the closed run summary.
export const SOURCE_TIMING_CONTRACT='ats_source_timing_v1';
export function sweepTiming(sources:any[], operations:any[], slowest=10) {
 const timed=sources.filter(s=>Number.isFinite(s?.timing?.retrieval_ms)).map(s=>{
  const retrieval=Number(s.timing.retrieval_ms), persist=Number(s.timing.persist_ms)||0;
  return {source_id:s.source_id,company:s.company??null,result_status:s.result_status,retrieval_ms:retrieval,persist_ms:persist,total_ms:retrieval+persist,slices:s.timing.slices_timed??1};
 });
 const ms=timed.map(t=>t.total_ms).sort((x,y)=>x-y);
 const pct=(p:number)=>ms.length?ms[Math.min(ms.length-1,Math.max(0,Math.ceil(p*ms.length)-1))]:null;
 const stamps=operations.map((o:any)=>Date.parse(o?.created_at)).filter(Number.isFinite);
 const first=stamps.length?Math.min(...stamps):null, last=stamps.length?Math.max(...stamps):null;
 return {contract:SOURCE_TIMING_CONTRACT,sources_timed:timed.length,sources_untimed:sources.length-timed.length,
  retrieval_ms_sum:timed.reduce((sum,t)=>sum+t.retrieval_ms,0),persist_ms_sum:timed.reduce((sum,t)=>sum+t.persist_ms,0),
  p50_ms:pct(0.5),p90_ms:pct(0.9),max_ms:ms.length?ms[ms.length-1]:null,
  slowest_sources:[...timed].sort((x,y)=>y.total_ms-x.total_ms||String(x.source_id).localeCompare(String(y.source_id))).slice(0,slowest),
  first_receipt_at:first===null?null:new Date(first).toISOString(),last_receipt_at:last===null?null:new Date(last).toISOString(),
  receipt_span_ms:first===null?null:last!-first};
}

// Hashes of the fields persistence compares. A rebuilt listing-first posting
// keeps its stored content hash and gets material hashes once its description
// is filled inside the writer transaction.
const contentHash=(job:any)=>hash(JSON.stringify([job.title,job.location,job.description,job.salary_min,job.salary_max,job.salary_currency,job.employment_type]));
async function materialHashes(job:any) {
 const materialDescription=normalizeMaterialText(job.description);
 job.material_description_hash=await hash(materialDescription);
 job.material_hash=await hash(JSON.stringify([norm(job.title),norm(job.location),materialDescription,numberValue(job.salary_min),numberValue(job.salary_max),norm(job.salary_currency),norm(job.employment_type)]));
}

// ---- Listing-first whole-board retrieval (ats_listing_first_v1, #1314) ----
// Whole-board calls for LISTING_FIRST_PROVIDERS read the bodiless listing,
// rebuild known unchanged postings from storage and fetch bodies only for new
// or updated ones. Outcomes equal a content=true read:
// - A posting is rebuilt only when this person's row for (source, external ID)
//   carries the listing's identity key, title, location, URL and provider update
//   time, and its stored description reproduces its stored content hash (checked
//   in SQL, then again in JS under the writer lock). That row's content is the
//   provider's body at that update time.
// - Persistence is unchanged: the same matcher, classification and writes run on
//   the rebuilt posting. A row that changed after the pre-read fails the call as
//   a retryable conflict before anything is written.
// - The first call after a failed, sliced or missing receipt, a source config
//   change, or FULL_REFRESH_WINDOW_MS since the last content=true read is that
//   content=true read; so is a call where many postings need a body, and so is
//   any call whose receipt lookup, listing, pre-read or details fail. One
//   retrieval deadline covers listing, details and that fallback.
// - An unchanged listing (same fingerprint as the last receipt) whose every row
//   would classify known_unchanged or excluded with no column change records
//   those counts and only advances last_seen_at and _ats_ingest_run_id, which is
//   all the per-posting update would change (rows hashed by an older
//   MATERIAL_HASH_VERSION are not a no-op). Re-verified under the writer lock.
export const LISTING_FETCH_CONTRACT='ats_listing_first_v1';
const listingInput=(jobs:any[])=>jobs.map(j=>({external_job_id:j.external_job_id,title:j.title,location:j.location??null,url:j.url,employment_type:j.employment_type??null}));
// This person's row per listed posting, matched exactly as the persistence
// matcher's first arm would (the identity key is unique per person). No
// description leaves the database: SQL reproduces JSON.stringify of the content
// hash input, so `consistent` is true only when the stored description is the
// one that produced the stored hash. A serialization difference can only make
// it false, which costs a detail request, never a wrong posting.
async function storedPostings(db:any, a:any, source:any, jobs:any[]) {
 if(!jobs.length)return new Map<string,any>();
 const rows=await db`
  select j.id::text as id,j.external_job_id,j.title,j.location,j.url,j.status,j.source_posted_at,j.posted_at,j.salary_min,j.salary_max,j.salary_currency,
   j.description_snapshot->>'_ats_source_updated_at' as ats_source_updated_at,j.description_snapshot->'_ats_material_version' as material_version,
   j.description_snapshot->>'_ats_content_hash' as content_hash,j.description_snapshot->'_ats_pending_review' as pending_review,
   j.description_snapshot->>'_ats_material_hash' as material_hash,j.description_snapshot->'_ats_employment_type' as recorded_employment_type,
   j.description_snapshot->>'_ats_source_posted_at_confidence' as posted_at_confidence,
   j.description_snapshot->>'_ats_source_published_at' as source_published_at,j.description_snapshot->>'_ats_reviewed_at' as reviewed_at,
   (j.description_snapshot ? '_ats_material_hash' and j.description_snapshot ? '_ats_material_description_hash' and j.description_snapshot ? '_ats_employment_type') as snapshot_complete,
   coalesce(j.description_snapshot->>'_ats_content_hash'=encode(sha256(convert_to('['||to_json(j.title)::text||','||coalesce(to_json(j.location)::text,'null')||','||coalesce(to_json(j.description)::text,'null')||',null,null,null,'||(x->'employment_type')::text||']','UTF8')),'hex'),false) as consistent,
   exists(select 1 from career.application ap where ap.person_id=j.person_id and ap.job_id=j.id and (ap.applied_at is not null or lower(ap.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))) as applied,
   exists(select 1 from career.job_feedback f where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid')) as excluded
  from jsonb_array_elements(${db.json(listingInput(jobs))}::jsonb) q(x)
  join career.job_posting j on j.person_id=${a.person_id} and j.job_source_id=${source.id}::uuid and j.external_job_id=x->>'external_job_id'
   and j.job_identity_key=career.compute_job_identity_key(${source.canonical_name},x->>'title',x->>'location',x->>'external_job_id',x->>'url',${source.id}::uuid)
   and j.title=x->>'title' and j.location is not distinct from x->>'location' and j.url=x->>'url'`;
 return new Map<string,any>(rows.map((r:any)=>[r.external_job_id,r]));
}
// What persistIngestion would record for a rebuilt posting, or null when its
// update would change anything beyond last_seen_at and _ats_ingest_run_id.
export function unchangedPostingOutcome(job:any, row:any) {
 if(!job.reused_job_id || !row || String(row.id)!==job.reused_job_id || !reusableStored(job,row) || row.content_hash!==job.content_hash)return null;
 if(row.pending_review!==false || !row.snapshot_complete || row.material_version!==MATERIAL_HASH_VERSION)return null;
 const prior={...row,description:job.description,description_snapshot:{_ats_content_hash:row.content_hash,_ats_pending_review:false,_ats_material_hash:row.material_hash,_ats_employment_type:row.recorded_employment_type}};
 const classification=classifyMaterialPosting(job,prior);
 if(!['known_unchanged','excluded'].includes(classification))return null;
 if(republishedSincePrior(job,{source_posted_at:row.source_posted_at,description_snapshot:{_ats_source_published_at:row.source_published_at,_ats_pending_review:row.pending_review,_ats_reviewed_at:row.reviewed_at}}))return null;
 // The update records the publication date it compared with; a row without that exact date is not a no-op.
 if(job.source_posted_at && !(Date.parse(row.source_published_at)===Date.parse(job.source_posted_at)))return null;
 const lowConfidence=job.source_posted_at_confidence==='low';
 if(!lowConfidence && job.source_posted_at && (!row.source_posted_at || !row.posted_at))return null;
 if(row.posted_at_confidence!==(lowConfidence?(row.posted_at_confidence??'unknown'):(job.source_posted_at_confidence||'unknown')))return null;
 if((row.recorded_employment_type??null)!==(job.employment_type??null))return null;
 return classification;
}
export function unchangedBoardOutcome(jobs:any[], rows:Map<string,any>) {
 const counts={known_unchanged:0,excluded:0,prefiltered_known_count:0} as Record<string,number>;
 for(const job of jobs) {
  // Validated against the ledger and the matcher by knownGatedPostings.
  if(job.prefilter_known){counts.prefiltered_known_count++;continue;}
  const outcome=unchangedPostingOutcome(job,rows.get(job.external_job_id));
  if(!outcome)return null;
  counts[outcome]++;
 }
 return counts;
}
// Listing entries without a stored row that the freshness gate (#1313) already
// rejected at this exact listing version: stale by the active gate, with one
// ledger content hash for this person, source, external ID, identity key,
// publication date and listing_version_hash under the same policy fingerprint,
// and no job_posting row on any matcher arm. Persistence would count each as
// prefiltered_known, so none needs a body. Returns external ID -> {content_hash}.
const listingVersionHash=(job:any)=>hash(JSON.stringify([job.title,job.location,job.url,job.source_posted_at,job.source_updated_at??null]));
async function knownGatedPostings(db:any, a:any, source:any, gate:any, entries:any[]) {
 const known=new Map<string,any>();
 if(!gate?.active)return known;
 const stale=entries.filter(e=>freshnessVerdict(e,gate)==='stale');
 if(!stale.length)return known;
 const input=await Promise.all(stale.map(async e=>({external_job_id:e.external_job_id,title:e.title,location:e.location??null,url:e.url,source_posted_at:e.source_posted_at,listing_version_hash:await listingVersionHash(e)})));
 const rows=await db`
  select x->>'external_job_id' as external_job_id,array_agg(distinct d.content_hash) as content_hashes
  from jsonb_array_elements(${db.json(input)}::jsonb) q(x)
  join career.search_prefilter_decision d on d.person_id=${a.person_id} and d.job_source_id=${source.id}::uuid and d.external_job_id=x->>'external_job_id'
   and d.job_identity_key=career.compute_job_identity_key(${source.canonical_name},x->>'title',x->>'location',x->>'external_job_id',x->>'url',${source.id}::uuid)
   and d.evidence->>'listing_version_hash'=x->>'listing_version_hash' and (d.evidence->>'source_posted_at')::timestamptz=(x->>'source_posted_at')::timestamptz
   and d.policy_fingerprint=${gate.policy_fingerprint}
  group by x->>'external_job_id'`;
 // Two content hashes at one listing version cannot say which body is current.
 const single=new Map<string,string>(rows.filter((r:any)=>r.content_hashes.length===1).map((r:any)=>[r.external_job_id,r.content_hashes[0]]));
 const candidates=stale.filter(e=>single.has(e.external_job_id));
 for(let offset=0;offset<candidates.length;offset+=100) {
  const page=candidates.slice(offset,offset+100);
  for(const m of await matchCanonical(db,a,source,page))if(!m.prior)known.set(page[m.input_index].external_job_id,{content_hash:single.get(page[m.input_index].external_job_id)});
 }
 return known;
}
// Listing-first counterpart for the enforced listing prefilter: entries without
// a stored row whose title the active enforce policy rejects, with one ledger
// content hash for this person, source, external ID, identity key and
// listing_version_hash under the same listing fingerprint, and no job_posting
// row on any matcher arm. Returns external ID -> {content_hash, gate, policy_fingerprint}.
async function knownListingRejections(db:any, a:any, source:any, listingGate:any, listingPolicy:any, entries:any[]) {
 const known=new Map<string,any>();
 if(!listingGate?.active)return known;
 const rejected=entries.filter(e=>enforcedListingReason(listingVerdict(e,listingPolicy),listingPolicy));
 if(!rejected.length)return known;
 const input=await Promise.all(rejected.map(async e=>({external_job_id:e.external_job_id,title:e.title,location:e.location??null,url:e.url,listing_version_hash:await listingVersionHash(e)})));
 const rows=await db`
  select x->>'external_job_id' as external_job_id,array_agg(distinct d.content_hash) as content_hashes
  from jsonb_array_elements(${db.json(input)}::jsonb) q(x)
  join career.search_prefilter_decision d on d.person_id=${a.person_id} and d.job_source_id=${source.id}::uuid and d.external_job_id=x->>'external_job_id'
   and d.job_identity_key=career.compute_job_identity_key(${source.canonical_name},x->>'title',x->>'location',x->>'external_job_id',x->>'url',${source.id}::uuid)
   and d.evidence->>'listing_version_hash'=x->>'listing_version_hash'
   and d.gate_version=${LISTING_GATE_VERSION} and d.policy_fingerprint=${listingGate.policy_fingerprint}
  group by x->>'external_job_id'`;
 const single=new Map<string,string>(rows.filter((r:any)=>r.content_hashes.length===1).map((r:any)=>[r.external_job_id,r.content_hashes[0]]));
 const candidates=rejected.filter(e=>single.has(e.external_job_id));
 for(let offset=0;offset<candidates.length;offset+=100) {
  const page=candidates.slice(offset,offset+100);
  for(const m of await matchCanonical(db,a,source,page))if(!m.prior)known.set(page[m.input_index].external_job_id,{content_hash:single.get(page[m.input_index].external_job_id),gate:'listing',policy_fingerprint:listingGate.policy_fingerprint});
 }
 return known;
}
// The person's latest receipt for each source inside the refresh window, with
// the time of the last content=true read it rests on (database clock).
async function latestSourceReceipts(db:any, personId:string, sourceIds:string[]) {
 // No readable history means a full refresh, never a failed source.
 let rows:any[];
 try { rows=await db`
  select distinct on (sr->>'source_id') sr->>'source_id' as source_id,sr as entry,
   case when sr->'listing_fetch'->>'mode'='full_refresh' then o.created_at else (sr->'listing_fetch'->>'full_refresh_at')::timestamptz end as full_refresh_at,
   extract(epoch from now()-case when sr->'listing_fetch'->>'mode'='full_refresh' then o.created_at else (sr->'listing_fetch'->>'full_refresh_at')::timestamptz end)::float8 as full_refresh_age_s
  from career.mcp_operation o cross join lateral jsonb_array_elements(coalesce(o.result->'source_results','[]'::jsonb)||coalesce(o.result->'source_slices','[]'::jsonb)) sr
  where o.person_id=${personId} and o.tool='ingest_ats_sources' and o.created_at>now()-make_interval(secs=>${FULL_REFRESH_WINDOW_MS/1000})
   and sr->>'source_id'=any(${sourceIds}::text[])
  order by sr->>'source_id',o.created_at desc`; } catch { return new Map<string,any>(); }
 return new Map<string,any>(rows.map((r:any)=>[r.source_id,r]));
}
// Full refresh unless the latest receipt is a succeeded whole-board result from
// this contract, for the same source configuration, inside the window.
export function listingFetchMode(last:any, configFingerprint:string) {
 const e=last?.entry, lf=e?.listing_fetch;
 if(!e)return {mode:'full_refresh',reason:'no_recent_receipt'};
 if(e.result_status!=='succeeded')return {mode:'full_refresh',reason:'previous_attempt_failed'};
 if(e.slice)return {mode:'full_refresh',reason:'previous_attempt_sliced'};
 if(lf?.contract!==LISTING_FETCH_CONTRACT || !lf.listing_fingerprint)return {mode:'full_refresh',reason:'no_listing_baseline'};
 if(lf.config_fingerprint!==configFingerprint)return {mode:'full_refresh',reason:'source_config_changed'};
 const age=last.full_refresh_age_s==null?NaN:Number(last.full_refresh_age_s);
 if(!last.full_refresh_at || !(age>=0 && age*1000<FULL_REFRESH_WINDOW_MS))return {mode:'full_refresh',reason:'refresh_window_elapsed'};
 return {mode:'listing_first',full_refresh_at:new Date(last.full_refresh_at).toISOString(),listing_fingerprint:lf.listing_fingerprint};
}
async function listingFirstFetch(db:any, a:any, source:any, context:any, last:any, gate:any, listingGate:any={active:false}, listingPolicy:any=null) {
 const configFingerprint=await hash(JSON.stringify([source.provider_key,source.tenant_key,source.api_endpoint_override??null,source.query_defaults??{}]));
 const decision:any=listingFetchMode(last,configFingerprint);
 const info:any={contract:LISTING_FETCH_CONTRACT,mode:decision.mode,config_fingerprint:configFingerprint,requests:{listing:0,detail:0,board:0},rebuilt_postings:0};
 const deadline=Date.now()+RETRIEVAL_BUDGET_MS;
 const fullRefresh=async (reason:string)=>{
  const jobs=await fetchAts(source,context,fetch,{deadline});
  info.requests.board++;
  Object.assign(info,{mode:'full_refresh',reason,listing_fingerprint:await hash(listingFingerprintText(jobs))});
  delete info.full_refresh_at;
  return {jobs,listing_fetch:info};
 };
 if(decision.mode==='full_refresh')return fullRefresh(decision.reason);
 info.full_refresh_at=decision.full_refresh_at;
 let listed:any[], stored:Map<string,any>, plan:any, detail:any;
 // Any failure on the listing-first path is an uncertain path: today's read decides.
 try {
  listed=await fetchAts(source,context,fetch,{listing:true,deadline});
  info.requests.listing++;
  info.listing_fingerprint=await hash(listingFingerprintText(listed));
  stored=await storedPostings(db,a,source,listed);
  const unstored=listed.filter(e=>!stored.has(e.external_job_id));
  const gated=await knownGatedPostings(db,a,source,gate,unstored);
  for(const [id,known] of await knownListingRejections(db,a,source,listingGate,listingPolicy,unstored.filter(e=>!gated.has(e.external_job_id))))gated.set(id,known);
  plan=planListingFirst(listed,stored,undefined,gated);
  if(!plan.full_refresh) {
   detail=await hydrateListingFirst(source,listed,plan,stored,fetch,{deadline,gated,policyFingerprint:gate?.policy_fingerprint??null});
   info.requests.detail=detail.detail_requests;
  }
 } catch(e) {
  info.listing_first_error=e instanceof Error && /^ats_[a-z0-9_]+$/.test(e.message)?e.message:'listing_first_failed';
  return fullRefresh('listing_first_error');
 }
 if(plan.full_refresh)return fullRefresh('many_new_or_updated_postings');
 info.rebuilt_postings=plan.reuse.length;
 if(plan.gated.length)info.prefilter_known_postings=plan.gated.length;
 const result:any={jobs:detail.jobs,listing_fetch:info};
 if(detail.closed_external_job_ids.length)result.closed_before_detail=detail.closed_external_job_ids;
 // Candidate only; persistIngestion re-reads the rows under the writer lock.
 else if(info.listing_fingerprint===decision.listing_fingerprint && !plan.fetch.length && unchangedBoardOutcome(detail.jobs,stored)){info.mode='unchanged_listing_skip';result.unchanged_skip=true;}
 return result;
}
// Retryable (applygo_operation_failed); thrown before anything is written.
const listingReuseStale=():never=>{throw Object.assign(new Error('ats_listing_reuse_stale'),{status:503});};
// Inside the writer transaction: a rebuilt posting takes its description from
// the row the matcher chose, which must be the pre-read row with the same
// content. Anything else is a concurrent change; nothing is written.
async function fillRebuiltPostings(page:any[], matched:any[]) {
 for(const match of matched) {
  const job=page[match.input_index];
  if(!job?.reused_job_id)continue;
  const prior=match.prior, filled={...job,description:prior?.description??null};
  if(!prior || String(prior.id)!==job.reused_job_id || await contentHash(filled)!==job.content_hash)listingReuseStale();
  job.description=filled.description;
  await materialHashes(job);
 }
}
// The unchanged-listing skip's only writes, applied when the rows still give
// the same outcome under the writer lock. Returns the counts, or null to run
// normal per-posting persistence instead. No description is read: every row's
// material hashes were written from this same body by the current
// MATERIAL_HASH_VERSION, so recomputing them would write the same values. Like
// the per-posting update it assigns title, location and repost_suspected, so
// job_posting_repost_fingerprint_trg fires exactly as it would (a sibling
// posting saved since can mark a repost).
async function applyUnchangedSkip(tx:any, a:any, source:any, jobs:any[], gate:any, listingGate:any={active:false}, listingPolicy:any=null) {
 const rebuilt=jobs.filter(j=>!j.prefilter_known), gatedJobs=jobs.filter(j=>j.prefilter_known && j.prefilter_gate!=='listing'), listingJobs=jobs.filter(j=>j.prefilter_known && j.prefilter_gate==='listing');
 const outcome=unchangedBoardOutcome(jobs,await storedPostings(tx,a,source,rebuilt));
 if(!outcome)return null;
 if(listingJobs.length) {
  if(!listingGate?.active || listingJobs.some(j=>j.prefilter_policy_fingerprint!==listingGate.policy_fingerprint))return null;
  const known=await knownListingRejections(tx,a,source,listingGate,listingPolicy,listingJobs);
  if(listingJobs.some(j=>known.get(j.external_job_id)?.content_hash!==j.content_hash))return null;
 }
 // Gated postings: the same active policy, the same single ledger version, and still no canonical row.
 if(gatedJobs.length) {
  if(!gate?.active || gatedJobs.some(j=>j.prefilter_policy_fingerprint!==gate.policy_fingerprint))return null;
  const known=await knownGatedPostings(tx,a,source,gate,gatedJobs);
  if(gatedJobs.some(j=>known.get(j.external_job_id)?.content_hash!==j.content_hash))return null;
 }
 const ids=rebuilt.map(j=>j.reused_job_id);
 if(ids.length)await tx`
  update career.job_posting j set last_seen_at=now(),title=j.title,location=j.location,repost_suspected=j.repost_suspected,
   description_snapshot=j.description_snapshot||jsonb_build_object('_ats_ingest_run_id',${a.run_id}::text)
  where j.person_id=${a.person_id} and j.id=any(${ids}::uuid[])`;
 return outcome;
}
// ---- end listing-first ----

export async function prepareIngestion(db:any, a:any) {
 if(!uuid(a.run_id))error('invalid_ingestion_sources');
 const [run]=await db`select person_id,status,summary from career.search_run where id=${a.run_id}::uuid`;
 if(!run || run.person_id!==a.person_id)error('run_person_mismatch',403);
 if(run.status!=='running')error('search_run_already_closed',409);
 assertAssignedSources(a.source_ids,run.summary);
 const slice=assertSliceArgs(a);
 // Checked before any retrieval, so a refused call fetches and writes nothing.
 // Both checks read only what they decide on; readIngestion's full
 // receipt reload stays with readback and completion.
 const pending=await pendingReviewCount(db,a,assignedApiSourceIds(run.summary)||[]);
 if(slice && slice.cursor!==null) {
  const chain=await openSliceChain(db,a,a.source_ids[0]);
  const open=chain?chain[chain.length-1].slice:null;
  if(!open || open.next_cursor!==slice.cursor)sliceCursorMismatch(a.source_ids[0],open?.next_cursor??null);
 }
 assertReviewBacklogAllowsFetch(pending,a.parallel_workers);
 const [profile]=await db`select * from career.job_search_profile where person_id=${a.person_id} and active order by version desc limit 1`;
 const [strategy]=await db`select version,config from career.search_strategy where person_id=${a.person_id} and active order by version desc limit 1`;
 if(!profile || !strategy)error('canonical_search_config_required',409);
 // has_lead_snapshots (#1367): some manual/Gmail lead is confirmed by an active snapshot of this
 // source, so persistence must retire the ones a complete listing no longer carries.
 const sources=await db`select s.*,c.canonical_name,exists(select 1 from career.ats_job_snapshot ls join career.job_posting lj on lj.job_source_id=ls.job_source_id and lj.external_job_id=ls.external_job_id where ls.job_source_id=s.id and ls.active and (lower(coalesce(lj.discovered_via,'')) in ('user_supplied','gmail','email','manual','chat') or lower(coalesce(lj.source,'')) like 'user_supplied%' or lower(coalesce(lj.source,'')) in ('user_submitted_lead','gmail','email','manual','chat'))) as has_lead_snapshots from career.company_job_source s join career.company c on c.id=s.company_id where s.id=any(${a.source_ids}::uuid[]) and s.active and c.active and s.retrieval_mode='public_api' and s.provider_key=any(${providers}::text[]) and exists(select 1 from career.person_company_watch w where w.person_id=${a.person_id} and w.company_id=s.company_id and w.active)`;
 if(sources.length!==a.source_ids.length)error('source_not_in_person_api_universe',403);
 const listingFirst=!slice && sources.some((s:any)=>LISTING_FIRST_PROVIDERS.has(s.provider_key));
 const receipts=listingFirst?await latestSourceReceipts(db,a.person_id,a.source_ids):new Map();
 // The freshness gate as persistence will resolve it (#1313); any doubt is an inactive gate.
 let gate:any={active:false};
 if(listingFirst && run.summary?.prefilter_policy?.enabled===true) {
  try { const [started]=await db`select started_at from career.search_run where id=${a.run_id}::uuid`; gate=await resolvePrefilterGate(run.summary.prefilter_policy,a.person_id,profile,started?.started_at); } catch { gate={active:false}; }
 }
 // The enforced listing prefilter as persistence will resolve it; known rejections need no body.
 const listingPolicy=listingFirst?listingPrefilterPolicy(profile?.source_policy?.listing_prefilter):null;
 let listingGate:any={active:false};
 if(listingFirst) { try { listingGate=await resolveListingGate(listingPolicy,profile?.version); } catch { listingGate={active:false}; } }
 // External retrieval is outside the database writer lock. Persistence and its
 // receipt remain one atomic transaction after the complete response is known.
 return Promise.all(sources.map(async (source:any)=>{
  const context=queryContext(source,profile,strategy);
  // Server wall time for this source's retrieval (#1334), success or failure.
  const started=Date.now(), timed=(item:any)=>({...item,retrieval_ms:Date.now()-started});
  try {
   let jobs:any[], sliceInfo:any, identityConflicts:any, listed:any=null;
   if(slice) {
    const board=await fetchAts(source,context,fetch,{listing:true});
    // Shared-URL conflicts are a property of the whole board, not of one slice.
    identityConflicts=sharedUrlIdentityConflicts(board);
    const part=sliceBoard(board,slice);
    // A board with shared-URL conflicts fails closed below; skip its details.
    const detail=identityConflicts.length?{jobs:[],closed_external_job_ids:[]}:await fetchAtsDetails(source,part.jobs);
    jobs=detail.jobs;
    sliceInfo={cursor:slice.cursor,slice_size:slice.size,next_cursor:part.next_cursor,complete:part.complete,board_postings_observed:part.board_postings_observed,remaining_after_slice:part.remaining_after_slice};
    if(detail.closed_external_job_ids.length)sliceInfo.closed_before_detail=detail.closed_external_job_ids;
   } else if(LISTING_FIRST_PROVIDERS.has(source.provider_key)) {
    listed=await listingFirstFetch(db,a,source,context,receipts.get(source.id),gate,listingGate,listingPolicy);
    jobs=listed.jobs;
   } else jobs=await fetchAts(source,context);
   // Hash only the postings this call persists; rebuilt postings keep their stored hash.
   for(const job of jobs) {
    if(job.reused_job_id || job.prefilter_known)continue;
    job.content_hash=await contentHash(job);
    await materialHashes(job);
   }
   if(slice)return timed({source,context,jobs,result_status:'succeeded',slice:sliceInfo,identity_conflicts:identityConflicts});
   if(listed){const {jobs:_,...rest}=listed;return timed({source,context,jobs,result_status:'succeeded',...rest});}
   // Whole-board Workday fetches hydrate details and report postings that closed in between.
   const closed=(jobs as any).closed_external_job_ids;
   return timed(closed?.length?{source,context,jobs,result_status:'succeeded',closed_before_detail:closed}:{source,context,jobs,result_status:'succeeded'});
  } catch(e) {
   const failed:any={source,context,jobs:[],result_status:'failed',error:e instanceof Error?e.message:'ats_retrieval_failed'};
   if(slice)failed.slice={cursor:slice.cursor,slice_size:slice.size,complete:false};
   return timed(failed);
  }
 }));
}
// The canonical identity matcher: for each input posting, this person's row it
// would update (identity key first, then source/external ID, company/external
// ID, normalized URL), or none. Identity is computed by the existing database
// function; only matchFields are sent.
function matchCanonical(tx:any, a:any, source:any, page:any[]) {
 return tx`
  with input as (select (ord-1)::int as input_index,x,career.compute_job_identity_key(${source.canonical_name},x->>'title',x->>'location',x->>'external_job_id',x->>'url',${source.id}::uuid) as identity_key from jsonb_array_elements(${tx.json(page.map(matchFields))}::jsonb) with ordinality q(x,ord))
  select i.input_index,i.identity_key,to_jsonb(j) as prior from input i left join lateral (
   select j.*,exists(select 1 from career.application ap where ap.person_id=j.person_id and ap.job_id=j.id and (ap.applied_at is not null or lower(ap.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))) as applied,
    exists(select 1 from career.job_feedback f where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid')) as excluded
   from career.job_posting j where j.person_id=${a.person_id} and (
    j.job_identity_key=i.identity_key or (j.job_source_id=${source.id}::uuid and j.external_job_id=i.x->>'external_job_id') or
    (j.company_id=${source.company_id}::uuid and j.external_job_id=i.x->>'external_job_id') or
    lower(regexp_replace(split_part(trim(j.url),'#',1),'/+$',''))=lower(regexp_replace(split_part(trim(i.x->>'url'),'#',1),'/+$','')) or
    -- The provider's own job id from the URL (migration 016): boards./job-boards. hosts, ?gh_jid and
    -- tenant case are the same posting.
    career.ats_url_job_key(j.url)=career.ats_url_job_key(i.x->>'url'))
   -- A twin retired as a duplicate (status invalid) is matched only when nothing live matches.
   order by (j.status='invalid'),case when j.job_identity_key=i.identity_key then 0
    when j.job_source_id=${source.id}::uuid and j.external_job_id=i.x->>'external_job_id' then 1
    when j.company_id=${source.company_id}::uuid and j.external_job_id=i.x->>'external_job_id' then 2
    else 3 end,j.discovered_at limit 1
  ) j on true order by i.input_index`;
}
// Same rows as career.manual_lead_dashboard_verified and lead-intake.ts isManualLead (kept local so
// this module stays free of the lead-intake import graph).
const LEAD_LINK_CONTRACT='lead_job_link_v1';
const isManualLead=(job:any)=>{
 const via=String(job?.discovered_via||'').toLowerCase(), src=String(job?.source||'').toLowerCase();
 return ['user_supplied','gmail','email','manual','chat'].includes(via) || src.startsWith('user_supplied') || ['user_submitted_lead','gmail','email','manual','chat'].includes(src);
};
// Manual/Gmail leads the sweep observed on this board (#1367). An unlinked lead matched by URL
// is linked to this source and requisition unless it names another company or another row of
// the person already holds the requisition. Every linked lead gets the shared active snapshot
// that career.manual_lead_dashboard_verified requires. Returns the number of leads confirmed.
async function confirmLeadJobs(tx:any, a:any, source:any, leads:any[]) {
 const unlinked=leads.filter(l=>!l.linked).map(l=>({id:l.id,external_job_id:String(l.job.external_job_id)}));
 const linked=unlinked.length?await tx`
  update career.job_posting j set job_source_id=${source.id}::uuid,external_job_id=x->>'external_job_id',company_id=coalesce(j.company_id,${source.company_id}::uuid),
   description_snapshot=coalesce(j.description_snapshot,'{}'::jsonb)||jsonb_build_object('_lead_link',jsonb_build_object('contract',${LEAD_LINK_CONTRACT}::text,'provider',${source.provider_key}::text,'tenant',${source.tenant_key??null}::text,'method','ats_sweep'))
  from jsonb_array_elements(${tx.json(unlinked)}::jsonb) q(x)
  where j.id=(x->>'id')::uuid and j.person_id=${a.person_id} and j.job_source_id is null and nullif(j.external_job_id,'') is null and (j.company_id is null or j.company_id=${source.company_id}::uuid)
   and not exists(select 1 from career.job_posting o where o.person_id=j.person_id and o.id<>j.id and o.job_source_id=${source.id}::uuid and o.external_job_id=x->>'external_job_id')
  returning j.id::text`:[];
 const ids=new Set(linked.map((r:any)=>r.id));
 const observed=leads.filter(l=>l.linked || ids.has(l.id)).map(l=>l.job);
 if(!observed.length)return 0;
 await tx`
  insert into career.ats_job_snapshot(job_source_id,company_id,provider_key,tenant_key,external_job_id,title,location,url,source_posted_at,source_updated_at,employment_type,raw_payload,last_seen_at,active)
  select ${source.id}::uuid,${source.company_id}::uuid,${source.provider_key},${source.tenant_key??null},x->>'external_job_id',coalesce(x->>'title','Untitled'),nullif(x->>'location',''),nullif(x->>'url',''),
   nullif(x->>'source_posted_at','')::timestamptz,nullif(x->>'source_updated_at','')::timestamptz,nullif(x->>'employment_type',''),'{}'::jsonb,now(),true
  from jsonb_array_elements(${tx.json(observed.map((j:any)=>({external_job_id:String(j.external_job_id),title:j.title,location:j.location,url:j.url,source_posted_at:j.source_posted_at,source_updated_at:j.source_updated_at??null,employment_type:j.employment_type??null})))}::jsonb) q(x)
  on conflict (job_source_id,external_job_id) do update set title=excluded.title,location=excluded.location,url=excluded.url,
   source_posted_at=excluded.source_posted_at,source_updated_at=excluded.source_updated_at,employment_type=excluded.employment_type,last_seen_at=excluded.last_seen_at,active=true`;
 return observed.length;
}
// The identity matcher needs only these fields; never ship descriptions or raw
// provider payloads to SQL just to compute identity.
const matchFields=(job:any)=>({external_job_id:job.external_job_id,title:job.title,location:job.location,url:job.url});

// Shared provider evidence and ledger rows for postings the gate rejects. Runs
// inside a savepoint: if any write or count check fails, nothing from this step
// remains and the caller persists the postings as ordinary candidates instead.
async function recordPrefilterDecisions(tx:any, a:any, source:any, gate:any, rejected:any[]) {
 const snapshots=await tx`
  insert into career.ats_job_snapshot(job_source_id,company_id,provider_key,tenant_key,external_job_id,title,location,url,source_posted_at,source_updated_at,employment_type,raw_payload,last_seen_at,active)
  select ${source.id}::uuid,${source.company_id}::uuid,${source.provider_key},${source.tenant_key??null},x->>'external_job_id',coalesce(x->>'title','Untitled'),nullif(x->>'location',''),nullif(x->>'url',''),
   nullif(x->>'source_posted_at','')::timestamptz,nullif(x->>'source_updated_at','')::timestamptz,nullif(x->>'employment_type',''),coalesce(x->'raw_payload','{}'::jsonb),now(),true
  from jsonb_array_elements(${tx.json(rejected.map(r=>r.job))}::jsonb) q(x)
  on conflict (job_source_id,external_job_id) do update set title=excluded.title,location=excluded.location,url=excluded.url,
   source_posted_at=excluded.source_posted_at,source_updated_at=excluded.source_updated_at,employment_type=excluded.employment_type,
   raw_payload=excluded.raw_payload,last_seen_at=excluded.last_seen_at,active=true
  returning id::text,external_job_id`;
 const snapshotId=new Map(snapshots.map((s:any)=>[s.external_job_id,s.id]));
 if(rejected.some(r=>!snapshotId.has(r.job.external_job_id)))error('prefilter_shared_evidence_incomplete',409);
 const rows=rejected.map(r=>({external_job_id:r.job.external_job_id,identity_key:r.identity_key,content_hash:r.job.content_hash,snapshot_id:snapshotId.get(r.job.external_job_id),reason_code:r.reason_code??gate.reason_code,evidence:r.evidence}));
 const written=await tx`
  insert into career.search_prefilter_decision(run_id,person_id,job_source_id,request_id,external_job_id,job_identity_key,content_hash,ats_job_snapshot_id,reason_code,evidence,profile_version,policy_fingerprint,gate_version)
  select ${a.run_id}::uuid,${a.person_id},${source.id}::uuid,${a.request_id},x->>'external_job_id',x->>'identity_key',x->>'content_hash',(x->>'snapshot_id')::uuid,coalesce(x->>'reason_code',${gate.reason_code??null}),x->'evidence',${gate.profile_version},${gate.policy_fingerprint},${gate.gate_version}
  from jsonb_array_elements(${tx.json(rows)}::jsonb) q(x)
  returning id::text`;
 if(written.length!==rejected.length)error('prefilter_ledger_incomplete',409);
 return written.length;
}

// Ledger step shared by the gates that key a known rejection on the posting
// version (listing title and source country): a version already rejected for
// this person under the same gate and fingerprint, any posting already in this
// run's ledger with the same content hash, and a provider ID repeated on one
// page count as prefiltered_known and write nothing. The rest are written in a
// savepoint; if that fails nothing from it remains and they are returned as
// `fallback` for the caller to persist (fail closed to persist-then-review).
async function ledgerGateRejections(tx:any, a:any, source:any, gate:any, list:any[], counts:any, evidenceOf:(r:any)=>Promise<any>) {
 const priorDecisions=await tx`select run_id::text,external_job_id,job_identity_key,content_hash,gate_version,policy_fingerprint from career.search_prefilter_decision
  where person_id=${a.person_id} and job_source_id=${source.id}::uuid and external_job_id=any(${list.map(r=>String(r.job.external_job_id))}::text[]) and ((gate_version=${gate.gate_version} and policy_fingerprint=${gate.policy_fingerprint}) or run_id=${a.run_id}::uuid)`;
 const versionKey=(ext:any,identity:any,content:any)=>JSON.stringify([String(ext),identity??null,content]);
 const runKey=(ext:any,content:any)=>JSON.stringify([String(ext),content]);
 const known=new Set(priorDecisions.filter((d:any)=>d.gate_version===gate.gate_version && d.policy_fingerprint===gate.policy_fingerprint).map((d:any)=>versionKey(d.external_job_id,d.job_identity_key,d.content_hash)));
 const knownInRun=new Set(priorDecisions.filter((d:any)=>d.run_id===a.run_id).map((d:any)=>runKey(d.external_job_id,d.content_hash)));
 const rejected:any[]=[], decidedHere=new Set<string>();
 for(const r of list) {
  const ext=String(r.job.external_job_id);
  if(decidedHere.has(ext) || knownInRun.has(runKey(ext,r.job.content_hash)) || known.has(versionKey(ext,r.identity_key,r.job.content_hash))){counts.prefiltered_known_count++;continue;}
  if(r.job.prefilter_known)listingReuseStale();
  decidedHere.add(ext);
  rejected.push({...r,evidence:await evidenceOf(r)});
 }
 if(!rejected.length)return {written:0,fallback:[] as any[]};
 try {
  const written=await tx.savepoint((sp:any)=>recordPrefilterDecisions(sp,a,source,gate,rejected));
  counts.prefilter_rejected_count+=written;
  for(const r of rejected)counts.prefilter_rejected_by_reason[r.reason_code]=(counts.prefilter_rejected_by_reason[r.reason_code]||0)+1;
  return {written,fallback:[] as any[]};
 } catch(e) {
  counts.prefilter_fallback_count+=rejected.length;
  // Our own guard errors are safe labels; database errors report only their code.
  counts.prefilter_fallback_error=(e as any)?.status?String((e as any).message):`prefilter_evidence_write_failed:${(e as any)?.code||'unknown'}`;
  return {written:0,fallback:rejected};
 }
}

export async function persistIngestion(tx:any, a:any, fetched:any[]) {
 // The listing prefilter (listing-prefilter.mjs) reads the active profile's current config on every call.
 const [run]=await tx`select status,started_at,(select p.source_policy->'listing_prefilter' from career.job_search_profile p where p.person_id=${a.person_id} and p.active order by p.version desc limit 1) as listing_prefilter,(select p.version from career.job_search_profile p where p.person_id=${a.person_id} and p.active order by p.version desc limit 1) as listing_profile_version,(select p.geography from career.job_search_profile p where p.person_id=${a.person_id} and p.active order by p.version desc limit 1) as geography,summary->'prefilter_policy' as prefilter_policy from career.search_run where id=${a.run_id}::uuid and person_id=${a.person_id} for update`;
 if(run?.status!=='running')error('search_run_already_closed',409);
 // The person's location terms pick which of several stated salary ranges applies (salary.mjs).
 const salaryOptions={locations:locationTerms(run.geography)};
 // Resolved under the writer lock from the frozen run policy plus the current
 // canonical profile; profile reads are skipped when no gate was frozen on.
 let profile:any=null;
 if(run.prefilter_policy?.enabled===true)[profile]=await tx`select version,freshness_days,source_policy from career.job_search_profile where person_id=${a.person_id} and active order by version desc limit 1`;
 const gate:any=await resolvePrefilterGate(run.prefilter_policy,a.person_id,profile,run.started_at);
 const listingPolicy=listingPrefilterPolicy(run.listing_prefilter);
 const listingGate:any=await resolveListingGate(listingPolicy,run.listing_profile_version);
 const gateReceipt=gate.active?{gate_version:gate.gate_version,active:true,freshness_days:gate.freshness_days,frozen_at:gate.frozen_at,policy_fingerprint:gate.policy_fingerprint}:{gate_version:gate.gate_version,active:false,reason:gate.reason};
 const results:any[]=[], slices:any[]=[];
 let sliceOutcome:any=null, ledgerRowsWritten=0;
 for(const item of fetched) {
  const {source,context}=item, persistStarted=Date.now();
  // Re-read the chain under the writer lock: a concurrent call cannot slip a
  // slice in between the pre-fetch check and this commit.
  let prior:any[]=[];
  if(item.slice) {
   const chain=await openSliceChain(tx,a,source.id);
   if(item.slice.cursor!==null) {
    if(!chain || chain[chain.length-1].slice?.next_cursor!==item.slice.cursor)sliceCursorMismatch(source.id,chain?chain[chain.length-1].slice?.next_cursor??null:null);
    prior=chain;
   }
  }
  const counts:any={source_id:source.id,provider_key:source.provider_key,company:source.canonical_name,result_status:item.result_status,receipt_contract:RECEIPT_CONTRACT,live_postings_observed:item.jobs.length,new:0,changed:0,pending:0,known_unchanged:0,excluded:0,prefilter_rejected_count:0,prefiltered_known_count:0,prefilter_fallback_count:0,prefilter_rejected_by_reason:{},prefilter:gateReceipt,candidate_ids:[],query_config:context};
  if(listingPolicy)counts.listing_prefilter=emptyListingPrefilterReceipt(listingPolicy);
  if(listingGate.active)counts.listing_prefilter.policy_fingerprint=listingGate.policy_fingerprint;
  // Per source: the filter lives on the source row (query_defaults.country_include).
  const {gate:countryGate,policy:countryPolicy,receipt:countryReceipt}=await resolveSourceCountryGate(source);
  if(countryReceipt)counts.source_country=countryReceipt;
  const conflicts=item.result_status==='failed'?[]:(item.identity_conflicts??sharedUrlIdentityConflicts(item.jobs));
  if(conflicts.length){counts.result_status='failed';counts.error='ats_identity_collision_shared_url';counts.identity_conflicts=conflicts.slice(0,20);}
  if(item.closed_before_detail)counts.closed_before_detail=item.closed_before_detail;
  if(item.listing_fetch)counts.listing_fetch=item.listing_fetch;
  // A recency-window feed (an RSS feed of recent posts) is not the whole board.
  const windowed=RECENCY_WINDOW_PROVIDERS.has(source.provider_key);
  if(windowed)counts.listing_scope='recency_window';
  if(counts.result_status==='failed') counts.error=counts.error||item.error;
  else {
   // #1314: an unchanged listing whose rows still prove a no-op skips per-posting persistence.
   const skipped=item.unchanged_skip?await applyUnchangedSkip(tx,a,source,item.jobs,gate,listingGate,listingPolicy):null;
   if(skipped){counts.known_unchanged=skipped.known_unchanged;counts.excluded=skipped.excluded;counts.prefiltered_known_count=skipped.prefiltered_known_count;counts.unchanged_listing_skip=true;}
   else if(item.unchanged_skip)counts.listing_fetch={...item.listing_fetch,mode:'listing_first',skip_rejected_at_commit:true};
   // Identity is computed by the existing database function. A shared hydrated
   // snapshot is observation memory; it is not a person-scoped persisted job.
   if(!skipped)for(let offset=0;offset<item.jobs.length;offset+=100) {
    const page=item.jobs.slice(offset,offset+100);
    const matched=await matchCanonical(tx,a,source,page);
    assertOneToOneCanonicalMatches(matched,page);
    await fillRebuiltPostings(page,matched);
    const inserts:any[]=[]; const updates:any[]=[]; const stale:any[]=[]; const leads:any[]=[]; const listingRejected:any[]=[]; const countryRejected:any[]=[];
    // `counted` carries a listing verdict already recorded on the receipt (an
    // enforced rejection that fell back to persistence).
    const insertRow=(job:any,identityKey:any,counted:any=null)=>{
     // raw_payload is stored once, inside the snapshot; updates never read it.
     const {raw_payload,reused_job_id,...fields}=job;
     // Report mode, and the location rule in enforce mode: a genuinely new posting the
     // listing prefilter would reject is still inserted, counted and marked so its
     // review outcome can be compared.
     let listingMark:any={};
     if(listingPolicy?.active) {
      const verdict=counted??listingVerdict(job,listingPolicy);
      if(!counted)recordListingVerdict(counts.listing_prefilter,verdict);
      if(!verdict.keep)listingMark={_listing_prefilter:{version:listingPolicy.version,mode:listingPolicy.mode,verdict:'would_reject',reason:verdict.reason}};
     }
     // salary_text_v1: a posting without a structured salary takes the USD range its
     // description states. The content and material hashes stay over provider fields.
     const salary=descriptionSalaryFill(job,null,salaryOptions);
     const salaryFields=salary.mode==='derived'?{salary_min:salary.salary_min,salary_max:salary.salary_max,salary_currency:salary.salary_currency}:{};
     const salaryMark:any=salary.mode==='derived'?{_salary_source:'description'}:{};
     if(salary.evidence)salaryMark._salary_parse=salary.evidence;
     return {...fields,...salaryFields,identity_key:identityKey,snapshot:{...listingMark,...salaryMark,_ats_content_hash:job.content_hash,_ats_source_updated_at:job.source_updated_at??null,_ats_material_hash:job.material_hash,_ats_material_version:MATERIAL_HASH_VERSION,_ats_material_description_hash:job.material_description_hash,_ats_employment_type:job.employment_type??null,_ats_source_published_at:job.source_posted_at??null,_ats_pending_review:true,_ats_ingest_run_id:a.run_id,provider_key:source.provider_key,_ats_source_posted_at_confidence:job.source_posted_at_confidence || 'unknown',raw_payload}};
    };
    for(const match of matched) {
     const job=page[match.input_index], prior=match.prior;
     // #1314: a gated posting has no body. It may only be a known rejection under this gate.
     if(job.prefilter_known && job.prefilter_gate==='listing') {
      const verdict=listingPolicy?.active?listingVerdict(job,listingPolicy):null, reason=verdict?enforcedListingReason(verdict,listingPolicy):null;
      if(prior || !listingGate.active || listingGate.policy_fingerprint!==job.prefilter_policy_fingerprint || !reason)listingReuseStale();
      recordListingVerdict(counts.listing_prefilter,verdict);
      listingRejected.push({job,identity_key:match.identity_key,reason_code:reason,verdict});continue;
     }
     if(job.prefilter_known) {
      if(prior || !gate.active || gate.policy_fingerprint!==job.prefilter_policy_fingerprint || freshnessVerdict(job,gate)!=='stale')listingReuseStale();
      stale.push({job,identity_key:match.identity_key});continue;
     }
     // #1367: a manual/Gmail lead for this requisition (linked, or matched by URL and still
     // unlinked) is observed live on the official board: record the shared snapshot evidence.
     if(prior && isManualLead(prior))leads.push({id:prior.id,linked:prior.job_source_id===source.id && prior.external_job_id===String(job.external_job_id),job});
     // A row whose salary an earlier description supplied is compared with the
     // salary this description gives, so an unchanged posting stays unchanged. A
     // row without one is compared as before: a newly parsed salary is written by
     // the update below but never reopens review on its own.
     const salary=prior?descriptionSalaryFill(job,prior,salaryOptions):null;
     const compared=salary?.mode==='derived' && prior.description_snapshot?._salary_source==='description'?{...job,salary_min:salary.salary_min,salary_max:salary.salary_max,salary_currency:salary.salary_currency}:job;
     let classification=classifyMaterialPosting(compared,prior);
     // The gate sees only genuinely new identities. Any canonical match, including
     // applied, excluded, reviewed or reposted jobs, keeps the existing path.
     if(!prior && gate.active && freshnessVerdict(job,gate)==='stale'){stale.push({job,identity_key:match.identity_key});continue;}
     // Source country filter: a genuinely new posting whose structured countries are all
     // known and none is included is recorded in the ledger below instead of being inserted.
     if(!prior && countryGate.active) {
      const verdict=sourceCountryVerdict(job,countryPolicy);
      recordSourceCountryVerdict(counts.source_country,verdict);
      if(!verdict.keep){countryRejected.push({job,identity_key:match.identity_key,reason_code:SOURCE_COUNTRY_REASON,verdict});continue;}
     }
     // Enforced listing prefilter: a genuinely new posting whose title fails the rule
     // is recorded in the ledger below instead of being inserted.
     if(!prior && listingGate.active) {
      const verdict=listingVerdict(job,listingPolicy), reason=enforcedListingReason(verdict,listingPolicy);
      if(reason){recordListingVerdict(counts.listing_prefilter,verdict);listingRejected.push({job,identity_key:match.identity_key,reason_code:reason,verdict});continue;}
     }
     const republished=republishedSincePrior(job,prior);
     if(republished && !['excluded','new'].includes(classification))classification='changed';
     counts[classification]++;
     const pending=['new','changed','pending'].includes(classification);
     if(!prior)inserts.push(insertRow(job,match.identity_key));
     else {
      const {raw_payload,reused_job_id,...fields}=job;
      // An excluded row keeps its stored description, so its salary is not re-derived.
      const fill:any=classification==='excluded'?{mode:salary?.mode==='provider'?'provider':'keep'}:salary;
      updates.push({...fields,id:prior.id,pending,classification,republished:!!republished,salary_mode:fill?.mode??'keep',derived_salary_min:fill?.salary_min??null,derived_salary_max:fill?.salary_max??null,derived_salary_currency:fill?.salary_currency??null,salary_parse:fill?.evidence??null});
      if(pending)counts.candidate_ids.push(prior.id);
     }
    }
    if(stale.length) {
     // Re-observation: the same posting version (identity, content and
     // publication date) already rejected for this person under the same policy
     // fingerprint is counted, not written again. Within this run, any posting
     // already recorded with the same content hash is known too: the ledger's
     // unique key is (run, source, external ID, content hash), so writing it
     // again would fail the savepoint and un-gate the whole page.
     const priorDecisions=await tx`select run_id::text,external_job_id,job_identity_key,content_hash,evidence->>'source_posted_at' as source_posted_at from career.search_prefilter_decision
      where person_id=${a.person_id} and job_source_id=${source.id}::uuid and external_job_id=any(${stale.map(s=>s.job.external_job_id)}::text[]) and (policy_fingerprint=${gate.policy_fingerprint} or run_id=${a.run_id}::uuid)`;
     const versionKey=(ext:any,identity:any,content:any,posted:any)=>JSON.stringify([String(ext),identity??null,content,new Date(posted).toISOString()]);
     const runKey=(ext:any,content:any)=>JSON.stringify([String(ext),content]);
     const known=new Set(priorDecisions.map((d:any)=>versionKey(d.external_job_id,d.job_identity_key,d.content_hash,d.source_posted_at)));
     const knownInRun=new Set(priorDecisions.filter((d:any)=>d.run_id===a.run_id).map((d:any)=>runKey(d.external_job_id,d.content_hash)));
     const rejected:any[]=[], decidedHere=new Set<string>();
     for(const s of stale) {
      const ext=String(s.job.external_job_id);
      // A provider ID listed twice on one page is one decision (the snapshot
      // upsert cannot touch the same row twice in one statement).
      if(decidedHere.has(ext) || knownInRun.has(runKey(ext,s.job.content_hash)) || known.has(versionKey(ext,s.identity_key,s.job.content_hash,s.job.source_posted_at)))counts.prefiltered_known_count++;
      else {
       if(s.job.prefilter_known)listingReuseStale();
       decidedHere.add(ext);
       const grace=postedAtGraceDays(s.job);
       // listing_version_hash lets listing-first retrieval (#1316) recognize a gated posting without its body.
       const listingVersionHash=await hash(JSON.stringify([s.job.title,s.job.location,s.job.url,s.job.source_posted_at,s.job.source_updated_at??null]));
       rejected.push({...s,evidence:{listing_version_hash:listingVersionHash,source_posted_at:new Date(s.job.source_posted_at).toISOString(),source_posted_at_confidence:'high',source_posted_at_precision:grace?'day':'instant',grace_days:grace,source_updated_at:s.job.source_updated_at??null,freshness_days:gate.freshness_days,frozen_clock:gate.frozen_at,age_days:Math.floor((gate.clock_ms-Date.parse(s.job.source_posted_at))/DAY_MS),provider_key:source.provider_key}});
      }
     }
     if(rejected.length) {
      try {
       const written=await tx.savepoint((sp:any)=>recordPrefilterDecisions(sp,a,source,gate,rejected));
       counts.prefilter_rejected_count+=written;
       counts.prefilter_rejected_by_reason[gate.reason_code]=(counts.prefilter_rejected_by_reason[gate.reason_code]||0)+written;
       ledgerRowsWritten+=written;
      } catch(e) {
       // Fail closed to persist-then-review: never drop a posting because its
       // audit evidence could not be written.
       counts.prefilter_fallback_count+=rejected.length;
       // Our own guard errors are safe labels; database errors report only their code.
       counts.prefilter_fallback_error=(e as any)?.status?String((e as any).message):`prefilter_evidence_write_failed:${(e as any)?.code||'unknown'}`;
       for(const r of rejected){counts.new++;inserts.push(insertRow(r.job,r.identity_key));}
      }
     }
    }
    if(countryRejected.length) {
     // Evidence is the structured country the adapter published and the verdict; never free text alone.
     const out=await ledgerGateRejections(tx,a,source,countryGate,countryRejected,counts,async(r:any)=>({listing_version_hash:await listingVersionHash(r.job),countries:r.job.source_countries,country_codes:r.verdict.codes,remote:r.job.source_remote??null,title:r.job.title??null,location:r.job.location??null,source_posted_at:r.job.source_posted_at??null,source_updated_at:r.job.source_updated_at??null,provider_key:source.provider_key}));
     counts.source_country.enforced=(counts.source_country.enforced||0)+out.written;
     ledgerRowsWritten+=out.written;
     for(const r of out.fallback){counts.new++;inserts.push(insertRow(r.job,r.identity_key));}
    }
    if(listingRejected.length) {
     // Same re-observation rules as the freshness gate, keyed on the listing fingerprint.
     // Evidence is the listing fields the rule read and the verdict, never the person's patterns.
     const out=await ledgerGateRejections(tx,a,source,listingGate,listingRejected,counts,async(r:any)=>({listing_version_hash:await listingVersionHash(r.job),title:r.job.title??null,location:r.job.location??null,verdict_reason:r.verdict.reason,mode:listingPolicy.mode,source_posted_at:r.job.source_posted_at??null,source_updated_at:r.job.source_updated_at??null,provider_key:source.provider_key}));
     counts.listing_prefilter.enforced=(counts.listing_prefilter.enforced||0)+out.written;
     ledgerRowsWritten+=out.written;
     for(const r of out.fallback){counts.new++;inserts.push(insertRow(r.job,r.identity_key,r.verdict));}
    }
    if(inserts.length) {
     const rows=await tx`
      insert into career.job_posting(person_id,company,title,location,url,source,description,description_snapshot,status,company_id,job_source_id,external_job_id,job_identity_key,first_seen_at,last_seen_at,posted_at,source_posted_at,source_updated_at,salary_min,salary_max,salary_currency,discovered_via,freshness_status)
      select ${a.person_id},${source.canonical_name},x->>'title',x->>'location',x->>'url',${source.provider_key},x->>'description',x->'snapshot','shadow_candidate',${source.company_id}::uuid,${source.id}::uuid,x->>'external_job_id',x->>'identity_key',now(),now(),nullif(x->>'source_posted_at','')::timestamptz,nullif(x->>'source_posted_at','')::timestamptz,nullif(x->>'source_updated_at','')::timestamptz,nullif(x->>'salary_min','')::numeric,nullif(x->>'salary_max','')::numeric,x->>'salary_currency','direct_ats_watchlist','unknown'
      from jsonb_array_elements(${tx.json(inserts)}::jsonb) q(x)
      returning id::text`;
     if(rows.length!==inserts.length)error('new_posting_persistence_incomplete',409);
     counts.candidate_ids.push(...rows.map((r:any)=>r.id));
    }
    if(updates.length)await tx`
     update career.job_posting j set last_seen_at=now(),
      title=case when x->>'classification'='excluded' then j.title else x->>'title' end,
      location=case when x->>'classification'='excluded' then j.location else x->>'location' end,
      description=case when x->>'classification'='excluded' then j.description else x->>'description' end,
      description_snapshot=(coalesce(j.description_snapshot,'{}'::jsonb) - (case when x->>'salary_mode' in ('derived','provider') then array['_salary_source','_salary_parse'] else array[]::text[] end)) || jsonb_build_object('_ats_content_hash',x->>'content_hash','_ats_source_updated_at',x->'source_updated_at','_ats_material_hash',x->>'material_hash','_ats_material_version',${MATERIAL_HASH_VERSION}::int,'_ats_material_description_hash',x->>'material_description_hash','_ats_employment_type',x->'employment_type','_ats_source_published_at',coalesce(nullif(x->'source_posted_at','null'::jsonb),j.description_snapshot->'_ats_source_published_at','null'::jsonb),'_ats_pending_review',(x->>'pending')::boolean,'_ats_ingest_run_id',${a.run_id}::text,'_ats_source_posted_at_confidence',case when x->>'source_posted_at_confidence'='low' then coalesce(j.description_snapshot->>'_ats_source_posted_at_confidence','unknown') else coalesce(x->>'source_posted_at_confidence','unknown') end)
       || (case when x->>'salary_mode'='derived' and (x->>'derived_salary_min' is not null or x->>'derived_salary_max' is not null) then jsonb_build_object('_salary_source','description') else '{}'::jsonb end)
       || (case when jsonb_typeof(x->'salary_parse')='object' then jsonb_build_object('_salary_parse',x->'salary_parse') else '{}'::jsonb end),
      source_posted_at=case when x->>'source_posted_at_confidence'='low' then j.source_posted_at else coalesce(j.source_posted_at,nullif(x->>'source_posted_at','')::timestamptz) end,posted_at=case when x->>'source_posted_at_confidence'='low' then j.posted_at else coalesce(j.posted_at,nullif(x->>'source_posted_at','')::timestamptz) end,
      source_updated_at=coalesce(nullif(x->>'source_updated_at','')::timestamptz,j.source_updated_at),
      repost_suspected=j.repost_suspected or (x->>'republished')::boolean,
      salary_min=case when x->>'salary_mode'='derived' then nullif(x->>'derived_salary_min','')::numeric else coalesce(nullif(x->>'salary_min','')::numeric,j.salary_min) end,
      salary_max=case when x->>'salary_mode'='derived' then nullif(x->>'derived_salary_max','')::numeric else coalesce(nullif(x->>'salary_max','')::numeric,j.salary_max) end,
      salary_currency=case when x->>'salary_mode'='derived' then nullif(x->>'derived_salary_currency','') else coalesce(nullif(x->>'salary_currency',''),j.salary_currency) end
     from jsonb_array_elements(${tx.json(updates)}::jsonb) q(x) where j.id=(x->>'id')::uuid and j.person_id=${a.person_id}`;
    if(leads.length)counts.lead_jobs_observed=(counts.lead_jobs_observed||0)+await confirmLeadJobs(tx,a,source,leads);
   }
   // A complete board listing is authoritative: a manual lead's snapshot whose posting is no
   // longer listed goes inactive, so the lead leaves the dashboard (#1367). Slices see part of a
   // board, and a recency-window feed drops postings that are merely old, not closed.
   if(!item.slice && !windowed && source.has_lead_snapshots===true)await tx`update career.ats_job_snapshot s set active=false,last_seen_at=now()
    where s.job_source_id=${source.id}::uuid and s.active and s.external_job_id<>all(${item.jobs.map((j:any)=>String(j.external_job_id))}::text[])
     and exists(select 1 from career.job_posting j where j.person_id=${a.person_id} and j.job_source_id=s.job_source_id and j.external_job_id=s.external_job_id
      and (lower(coalesce(j.discovered_via,'')) in ('user_supplied','gmail','email','manual','chat') or lower(coalesce(j.source,'')) like 'user_supplied%' or lower(coalesce(j.source,'')) in ('user_submitted_lead','gmail','email','manual','chat')))`;
   // A source is verified only once its whole board has been persisted.
   if(!item.slice || item.slice.complete)await tx`update career.company_job_source set last_success_at=now(),last_verified_at=now(),last_error=null where id=${source.id}::uuid`;
  }
  if(Number.isFinite(item.retrieval_ms))counts.timing={contract:SOURCE_TIMING_CONTRACT,retrieval_ms:item.retrieval_ms,persist_ms:Date.now()-persistStarted};
  finalizeReceiptCounts(counts);
  // Checked before commit: a receipt that does not account for every observed
  // posting aborts the whole call (nothing is written, the request is retryable).
  if(counts.result_status==='succeeded' && !receiptConservation(counts).ok)throw Object.assign(new Error('ingestion_conservation_violated'),{status:409,details:{source_id:source.id,...receiptConservation(counts)}});
  let receipt=counts;
  if(item.slice) {
   const slice={...item.slice,slice_index:prior.length};
   if(counts.result_status==='succeeded' && !slice.complete) {
    // Non-final slice: receipt evidence only; the source stays unaccounted.
    slices.push({...counts,slice});
    sliceOutcome={source_id:source.id,complete:false,next_cursor:slice.next_cursor,slice_index:slice.slice_index};
    continue;
   }
   receipt=aggregateSlices(prior,{...counts,slice:{...slice,slices_recorded:prior.length+1,complete:counts.result_status==='succeeded'}});
   sliceOutcome=counts.result_status==='succeeded'
    ?{source_id:source.id,complete:true,next_cursor:null,slice_index:slice.slice_index}
    // A failed slice leaves the chain open at its cursor for a retry.
    :{source_id:source.id,complete:false,next_cursor:slice.cursor,slice_index:slice.slice_index,retry_same_cursor:true};
  }
  if(receipt.result_status==='succeeded' && !receiptConservation(receipt).ok)throw Object.assign(new Error('ingestion_conservation_violated'),{status:409,details:{source_id:source.id,...receiptConservation(receipt)}});
  await runControl(tx,{action:'record_search_method',person_id:a.person_id,run_id:a.run_id,company_job_source_id:source.id,method_key:'direct_ats_watchlist',candidates_seen:receipt.live_postings_observed,new_jobs:receipt.new,error_count:receipt.result_status==='failed'?1:0,details:{execution_status:'attempted',...receipt,ingestion_contract:'ats_ingest_v1',candidate_ids:undefined}});
  results.push(receipt);
 }
 // ingestion_contract stays the run's ats_ingest_v1 scope contract; the receipt
 // shape is versioned separately so every existing reader keeps working.
 const result:any={run_id:a.run_id,ingestion_contract:'ats_ingest_v1',receipt_contract:RECEIPT_CONTRACT,prefilter:gateReceipt,prefilter_ledger_rows_written:ledgerRowsWritten,source_results:results};
 // Sliced calls add their slice outcome; whole-board calls keep the original shape.
 if(sliceOutcome)Object.assign(result,{slice_contract:'ats_ingest_slice_v1',source_slices:slices,...sliceOutcome});
 return result;
}

export async function readIngestion(db:any,a:any,includeRows=true) {
 const [run]=await db`select id,person_id,started_at,summary from career.search_run where id=${a.run_id}::uuid`;
 if(!run || run.person_id!==a.person_id)error('run_person_mismatch',403);
 // The expected universe is the frozen assignment, never the catalog. A run
 // without an assignment cannot prove ats_ingest_v1 coverage.
 const assigned=assignedApiSourceIds(run.summary);
 const expected=assigned||[], scope=new Set(expected);
 const operations=await db`select created_at,result from career.mcp_operation where person_id=${a.person_id} and tool='ingest_ats_sources' and result->>'run_id'=${a.run_id} order by created_at`;
 const bySource=new Map<string,any>();
 for(const op of operations)for(const s of op.result.source_results||[])if(scope.has(s.source_id))bySource.set(s.source_id,s);
 // Postings saved by non-final slices are this run's candidates too: they need
 // review (and count toward the backlog guard) before the source completes.
 const sliceIds:string[]=[];
 for(const op of operations)for(const s of op.result.source_slices||[])if(scope.has(s.source_id))sliceIds.push(...(s.candidate_ids||[]));
 const chains=sliceChains(operations);
 const inProgress=expected.filter(id=>chains.get(id)).map(id=>{
  const chain=chains.get(id)!, last=chain[chain.length-1];
  return {source_id:id,company:last.company,next_cursor:last.slice.next_cursor,slices_recorded:chain.length,postings_persisted:chain.reduce((sum,s)=>sum+(s.live_postings_observed||0),0),board_postings_observed:last.slice.board_postings_observed,slice_size:last.slice.slice_size};
 });
 const sources=[...bySource.values()], ids=[...new Set([...sources.flatMap(s=>s.candidate_ids),...sliceIds])];
 const totals:any={source_count:expected.length,attempted:sources.length,succeeded:sources.filter(s=>s.result_status==='succeeded').length,failed:sources.filter(s=>s.result_status==='failed').length,in_progress:inProgress.length,candidate_count:ids.length};
 for(const key of ['live_postings_observed','new','changed','pending','known_unchanged','excluded'])totals[key]=sources.reduce((sum,s)=>sum+(s[key]||0),0);
 const missing=expected.filter(id=>!bySource.has(id));
 const [review]=ids.length?await db`select count(*)::int as pending_review_count from career.job_posting where person_id=${a.person_id} and id=any(${ids}::uuid[]) and description_snapshot->>'_ats_pending_review'='true'`:[{pending_review_count:0}];
 totals.pending_review_count=review.pending_review_count;
 // Receipt contract v2 (#1313). candidate_count keeps meaning persisted,
 // reviewable IDs. Legacy v1 receipts read as zero prefilter activity.
 totals.observed_count=totals.live_postings_observed;
 totals.persisted_candidate_count=totals.candidate_count;
 for(const key of ['prefiltered_known_count','prefilter_fallback_count'])totals[key]=sources.reduce((sum,s)=>sum+(s[key]||0),0);
 totals.prefilter_ledger_rows_written=operations.reduce((sum:number,op:any)=>sum+(Number(op.result?.prefilter_ledger_rows_written)||0),0);
 // Rejections are decisions this run made, read from the ledger itself: a
 // posting rejected once and re-observed later in the run is still one decision.
 const policy=run.summary?.prefilter_policy;
 const ledger=policy?.enabled===true || totals.prefilter_ledger_rows_written>0
  ?await db`select reason_code,count(*)::int as n from career.search_prefilter_decision where run_id=${a.run_id}::uuid and person_id=${a.person_id} group by reason_code order by reason_code`:[];
 totals.prefilter_rejected_by_reason=Object.fromEntries(ledger.map((r:any)=>[r.reason_code,Number(r.n)]));
 totals.prefilter_rejected_count=ledger.reduce((sum:number,r:any)=>sum+Number(r.n),0);
 // RETRIEVED must cover every persisted candidate and every prefilter rejection;
 // the rejections belong in HARD FILTER under their reason codes.
 totals.funnel_retrieved_minimum=totals.candidate_count+totals.prefilter_rejected_count;
 const checked=[...sources.filter(s=>s.result_status==='succeeded'),...operations.flatMap((op:any)=>op.result.source_slices||[]).filter((s:any)=>scope.has(s.source_id))].filter(s=>s.receipt_contract===RECEIPT_CONTRACT);
 const conservationViolations=checked.map(receiptConservation).filter(c=>!c.ok);
 const rows=includeRows && ids.length?await db`select j.* from career.job_posting j where j.person_id=${a.person_id} and j.id=any(${ids}::uuid[]) order by j.id limit ${a.limit||50} offset ${a.offset||0}`:[];
 const prefilterRows=includeRows && totals.prefilter_rejected_count?await db`select id::text,job_source_id::text,external_job_id,job_identity_key,reason_code,evidence,ats_job_snapshot_id::text,evaluated_at from career.search_prefilter_decision where run_id=${a.run_id}::uuid and person_id=${a.person_id} order by evaluated_at,id limit 20`:[];
 return {person_id:a.person_id,run_id:a.run_id,ingestion_contract:'ats_ingest_v1',scope_contract:'frozen_run_assignment_v1',receipt_contracts:[...new Set(sources.map(s=>s.receipt_contract||'ats_ingest_v1'))].sort(),
  prefilter:{policy:policy?{gate_version:policy.gate_version,enabled:policy.enabled===true,freshness_days:policy.freshness_days,frozen_at:policy.frozen_at,profile_version:policy.profile_version??null}:null,decisions_sample:prefilterRows},
  assignment_missing:!assigned,assigned_source_ids:expected,totals,timing:sweepTiming(sources,operations),conservation_violations:conservationViolations,unattempted_source_ids:missing,in_progress_sources:inProgress,failed_sources:sources.filter(s=>s.result_status==='failed').map(s=>({source_id:s.source_id,company:s.company,error:s.error})),rows,limit:a.limit||50,offset:a.offset||0};
}
// An assigned API source without an ingest receipt is accounted only by this
// run's latest method row for it saying deferred/skipped with a concrete reason.
// Like a failed attempt, that is unknown coverage, never zero jobs. A source
// with an open slice chain is resumable work, so no deferral accounts for it.
export function requireIngestionComplete(summary:any,retrieved:number,deferrals:any[]=[],hardFilter:any=null) {
 if(summary.assignment_missing)error('run_source_assignment_missing',409);
 const open=(summary.in_progress_sources||[]).filter((s:any)=>summary.unattempted_source_ids.includes(s.source_id));
 if(open.length)throw Object.assign(new Error('ats_source_slice_chain_open'),{status:409,details:{in_progress_sources:open.map((s:any)=>({source_id:s.source_id,next_cursor:s.next_cursor})),action:'Continue each chain with source_cursor=next_cursor until complete=true; a failed final attempt records the source as failed.'}});
 const reasoned=new Set(deferrals.filter(d=>['deferred','skipped'].includes(d.execution_status)&&String(d.reason||'').trim()).map(d=>d.source_id));
 if(summary.unattempted_source_ids.some((id:string)=>!reasoned.has(id)))error('ats_sources_unaccounted',409);
 const t=summary.totals;
 if(summary.conservation_violations?.length)throw Object.assign(new Error('ingestion_conservation_violated'),{status:409,details:{violations:summary.conservation_violations.slice(0,20),action:'A receipt does not account for every observed posting. Re-ingest the source; do not complete.'}});
 const rejected=t.prefilter_rejected_count||0;
 if((t.prefilter_ledger_rows_written||0)!==rejected)throw Object.assign(new Error('prefilter_ledger_mismatch'),{status:409,details:{ledger_rows:rejected,receipt_rows_written:t.prefilter_ledger_rows_written||0}});
 if(retrieved<t.candidate_count+rejected)throw Object.assign(new Error('ingested_candidates_missing_from_funnel'),{status:409,details:{retrieved,candidate_count:t.candidate_count,prefilter_rejected_count:rejected,required_minimum:t.candidate_count+rejected}});
 // Prefilter rejections are HARD FILTER exits with their real reason codes.
 // (A missing hard_filter stage is reported by the seven-stage check.)
 if(rejected && hardFilter) {
  const breakdown=hardFilter.reason_breakdown||{};
  const short=Object.entries(t.prefilter_rejected_by_reason||{}).filter(([reason,n])=>!(Number(breakdown[reason])>=Number(n)));
  if(Number(hardFilter.candidate_count)>retrieved-rejected || short.length)throw Object.assign(new Error('prefilter_rejections_missing_from_hard_filter'),{status:409,details:{hard_filter_count:Number(hardFilter.candidate_count),max_hard_filter_survivors:retrieved-rejected,required_reason_breakdown:t.prefilter_rejected_by_reason,action:'Count prefilter rejections in RETRIEVED and as HARD FILTER exits under their reason codes.'}});
 }
 if(t.pending_review_count>0)error('ingested_candidates_not_evaluated',409);
}
