// Read-only application pipeline metrics for the dashboard Pipeline panel (#1341).
// Counts only: no job titles, company names, email content or free-text reasons leave this module.
// The dashboard API exposes no person timezone, so "today" is the current UTC calendar day.
// Job counts use the Jobs list's own visibility rules (#1370), so each equals what its drill-down lists.
import {JOB_VISIBLE_SQL,NEEDS_SUBMIT_SQL,SUBMITTED_APPLICATION_SQL,APPLICATION_STAGE_SQL,APPLICATION_STAGE_FILTERS} from './job-visibility.mjs';
export const PROVIDERS=['greenhouse','ashby','lever','workday','gem','other'];
export const MANUAL_REASONS=['captcha','login_required','account_required','human_verification','other'];
export const WINDOW_DAYS=7;

// An agent-recorded provider name (for example "Greenhouse" or "workday_v2").
export function normalizeProvider(value) {
  const text=String(value??'').toLowerCase();
  return PROVIDERS.find(p=>p!=='other'&&text.includes(p)) || 'other';
}
// The ATS from the job URL host. A careers page on the employer's own domain is "other".
export function providerFromUrl(url) {
  let host;
  try{host=new URL(String(url)).hostname.toLowerCase()}catch{return 'other'}
  const on=(...domains)=>domains.some(d=>host===d||host.endsWith('.'+d));
  if(on('greenhouse.io'))return 'greenhouse';
  if(on('ashbyhq.com'))return 'ashby';
  if(on('lever.co'))return 'lever';
  if(on('myworkdayjobs.com','myworkdaysite.com','workday.com'))return 'workday';
  if(on('gem.com'))return 'gem';
  return 'other';
}
export function submissionProvider(row) {
  return row?.agent_provider!=null&&String(row.agent_provider).trim()?normalizeProvider(row.agent_provider):providerFromUrl(row?.job_url);
}
// The set_manual_submit reason code (_manual_submit_code) when present; otherwise the
// operator-written _manual_submit_reason text, normalized into a fixed set of buckets.
const MANUAL_CODES={captcha:'captcha',human_verification:'human_verification',login_required:'login_required',account_required:'account_required',unanswerable_question:'other',other:'other'};
export function normalizeManualReason(value,code) {
  if(Object.hasOwn(MANUAL_CODES,String(code)))return MANUAL_CODES[code];
  const text=String(value??'').toLowerCase();
  if(/captcha|recaptcha|hcaptcha|turnstile/.test(text))return 'captcha';
  if(/human|verif|robot|\bbot\b/.test(text))return 'human_verification';
  if(/log\s*-?\s*in|sign\s*-?\s*in|sso|password/.test(text))return 'login_required';
  if(/account|register|sign\s*-?\s*up/.test(text))return 'account_required';
  return 'other';
}
export function utcDayStart(now) {
  const d=new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()));
}
const count=v=>{const n=Number(v);return Number.isFinite(n)&&n>=0?Math.round(n):0};
const finite=v=>v!=null&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const iso=v=>{if(!v)return null;const t=new Date(v);return Number.isFinite(t.getTime())?t.toISOString():null};

export function summarizeSubmissions(rows,now) {
  const today=utcDayStart(now).getTime(),since=new Date(now).getTime()-WINDOW_DAYS*86400000;
  const by=Object.fromEntries(PROVIDERS.map(p=>[p,{provider:p,today:0,last_7_days:0}]));
  let todayTotal=0,weekTotal=0;
  for(const row of rows||[]){
    const at=new Date(row.applied_at).getTime();
    if(!Number.isFinite(at)||at<since)continue;
    const entry=by[submissionProvider(row)];
    entry.last_7_days++;weekTotal++;
    if(at>=today){entry.today++;todayTotal++}
  }
  return {today:todayTotal,last_7_days:weekTotal,by_provider:PROVIDERS.map(p=>by[p])};
}
export function summarizeManualSubmit(rows) {
  const by=Object.fromEntries(MANUAL_REASONS.map(r=>[r,0]));
  for(const row of rows||[])by[normalizeManualReason(row.reason,row.code)]+=count(row.n);
  return {total:MANUAL_REASONS.reduce((sum,r)=>sum+by[r],0),by_reason:by};
}
// Duration and start/finish come from summary.sweep_timing (first to last ingest receipt) when the run
// recorded it, otherwise from the search_run row itself.
export function summarizeSweep(run) {
  if(!run)return null;
  const s=run.summary&&typeof run.summary==='object'?run.summary:{};
  const timing=s.sweep_timing&&typeof s.sweep_timing==='object'?s.sweep_timing:null,funnel=s.funnel&&typeof s.funnel==='object'?s.funnel:{};
  const timed=timing&&(timing.first_receipt_at||finite(timing.receipt_span_ms)!=null);
  const started=iso(timed?timing.first_receipt_at||run.started_at:run.started_at),finished=iso(timed?timing.last_receipt_at||run.completed_at:run.completed_at);
  let duration=timed?finite(timing.receipt_span_ms):null;
  if(duration==null&&started&&finished)duration=Math.max(0,Date.parse(finished)-Date.parse(started));
  const timedSources=timing?finite(timing.sources_timed):null;
  const sources=timedSources!=null?timedSources+(finite(timing.sources_untimed)??0):finite(s.source_count)??finite(s.sources_checked);
  return {status:run.status??null,started_at:started,finished_at:finished,duration_ms:duration,timing_source:timed?'sweep_timing':'search_run',
    sources,candidates:finite(funnel.retrieved)??finite(s.candidate_count),recommended:finite(funnel.recommended)??finite(s.recommended_count)??finite(s.deep_review_selected_count)};
}
export function emptyPipelineMetrics(now=new Date()) {
  return {timezone:'UTC',window_days:WINDOW_DAYS,as_of:new Date(now).toISOString(),
    submitted:summarizeSubmissions([],now),manual_submit:summarizeManualSubmit([]),still_open:0,waiting:0,
    responses:{last_7_days:0,total:0},rejections:{last_7_days:0,total:0},last_sweep:null,applying_paused:null};
}

// Latest search run: numeric summary fields only (sweep_timing.slowest_sources is left behind).
export async function latestSweep(sql,person) {
  const [run]=await sql`select status,started_at,completed_at,
      jsonb_build_object('sweep_timing',(summary->'sweep_timing')-'slowest_sources','funnel',summary->'funnel',
        'source_count',summary->'source_count','sources_checked',summary->'sources_checked','candidate_count',summary->'candidate_count',
        'recommended_count',summary->'recommended_count','deep_review_selected_count',summary->'deep_review_selected_count') summary
    from career.search_run where person_id=${person} order by started_at desc nulls last limit 1`;
  return summarizeSweep(run);
}
// Applying (the apply agents' lease) runs only while person_workspace.config.auto_apply.enabled is true.
export async function applyingPaused(sql,person) {
  const [w]=await sql`select config->'auto_apply' policy from career.person_workspace where person_id=${person} and active`;
  return w?.policy?.enabled!==true;
}

export async function pipelineMetrics(sql,person,now=new Date()) {
  const since=new Date(new Date(now).getTime()-WINDOW_DAYS*86400000).toISOString();
  // Confirmed submissions in the window. The provider an apply agent recorded wins over the URL host.
  const submissions=await sql`select a.applied_at,j.url job_url,
      (select e.raw_metadata->>'provider' from career.application_event e
        where e.person_id=a.person_id and e.source_type='agent_submission' and (e.application_id=a.id or (a.job_id is not null and e.job_id=a.job_id))
        order by e.event_at desc nulls last limit 1) agent_provider
    from career.application a left join career.job_posting j on j.id=a.job_id and j.person_id=a.person_id
    where a.person_id=${person} and a.applied_at>=${since}::timestamptz`;
  // Recommended jobs an agent could not submit, grouped by the operator-written reason (never returned).
  // Only jobs the Jobs list can show are counted, so the tile equals its drill-down list.
  const manual=await sql.unsafe(`select j.description_snapshot->>'_manual_submit_reason' reason,j.description_snapshot->>'_manual_submit_code' code,count(*)::int n
    from career.job_posting j
    where ${JOB_VISIBLE_SQL} and ${NEEDS_SUBMIT_SQL}
    group by 1,2`,[person]);
  // "Still open": the Jobs list without the user-selectable age filter. "Waiting": submitted under 30 days ago, no response.
  const [open]=await sql.unsafe(`select count(*)::int n from career.job_posting j where ${JOB_VISIBLE_SQL}`,[person]);
  const [waiting]=await sql.unsafe(`select count(*)::int n from career.application a ${APPLICATION_STAGE_SQL} where a.person_id=$1 and ${SUBMITTED_APPLICATION_SQL} and ${APPLICATION_STAGE_FILTERS.waiting}`,[person]);
  // Current application status: response or any interview stage, and rejections (as in the stage-history
  // pipeline stats). The 7-day window uses the row's last update (when the status changed).
  const [outcomes]=await sql`select
      count(*) filter(where responded)::int responses_total,
      count(*) filter(where responded and updated_at>=${since}::timestamptz)::int responses_7d,
      count(*) filter(where rejected)::int rejections_total,
      count(*) filter(where rejected and updated_at>=${since}::timestamptz)::int rejections_7d
    from (select a.updated_at,
        lower(coalesce(a.status,'')) in ('response','responded','replied','recruiter_reply','recruiter_response','phone_screen','recruiter_screen','screening') or lower(coalesce(a.status,'')) like '%interview%' responded,
        lower(coalesce(a.status,'')) in ('rejected','declined','not_selected','not_selected_by_employer') rejected
      from career.application a where a.person_id=${person}) s`;
  const sweep=await latestSweep(sql,person);
  // Applying is paused unless the owner's auto-apply policy is on; unknown (query failed) is null.
  const paused=await applyingPaused(sql,person).catch(e=>{console.error('applygo_dashboard_applying_paused',e?.message);return null});
  return {...emptyPipelineMetrics(now),
    submitted:summarizeSubmissions(submissions,now),manual_submit:summarizeManualSubmit(manual),
    still_open:count(open?.n),waiting:count(waiting?.n),
    responses:{last_7_days:count(outcomes?.responses_7d),total:count(outcomes?.responses_total)},
    rejections:{last_7_days:count(outcomes?.rejections_7d),total:count(outcomes?.rejections_total)},
    last_sweep:sweep,applying_paused:paused};
}
