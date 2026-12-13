// The Today view (default dashboard screen): what needs the owner's attention now, in order.
//   replies       applications whose current stage is a response or interview, latest employer signal first;
//                 an application the owner withdrew (e.g. declined an assessment) no longer needs attention, and one
//                 whose latest event is the owner's own sent reply (owner_replied) is listed after the rest as answered
//   approvals     recommended jobs awaiting "Approve to apply" (fit >= 85 first, then new since the last visit)
//   manual_submit recommended jobs an apply agent could not submit
//   networking    applied heads-ups due and the invite queue size
//   status        open search-run progress, the last sweep and whether applying is paused
// Every query is scoped to the person dashboardData already authorized. Each section fails on its own:
// a failed query leaves that section null and the rest of the screen intact.
import {JOB_VISIBLE_SQL,NEEDS_SUBMIT_SQL,SUBMITTED_APPLICATION_SQL,APPLICATION_STAGE_SQL,applicationLinks} from './job-visibility.mjs';
import {latestSweep,applyingPaused} from './pipeline-metrics.mjs';
import {networkToday} from './networking.mjs';
import {APPROVAL_DAILY_LIMIT} from './approval.mjs';
import {WARNING_FIELDS_SQL,NOT_BLOCKED_SQL,warningContext,withWarnings} from './apply-warning.mjs';
import {RAW_TAGS_SQL,tagMatchSql} from './job-tags.mjs';

export const TODAY_LIMITS=Object.freeze({replies:10,approvals:10,approved:10,manual_submit:10,heads_up:5});
// The person's own sent reply (record_application_event owner_replied): the latest employer message is answered.
export const OWNER_REPLIED='owner_replied';
export const REPLY_WINDOW_DAYS=21,FIT_PRIORITY=85,SINCE_MAX_DAYS=90;
// Awaiting-approval rows read before jobs with a company-rejection warning are set aside (see approvals()).
export const APPROVAL_SCAN_LIMIT=500;
const n=v=>Number(v)||0;

// The browser's previous Today visit (an ISO timestamp it stored), accepted when it is in the last 90 days.
export function todaySince(value,now=Date.now()){
  if(typeof value!=='string'||value.length>40)return null;
  const t=Date.parse(value);
  if(!Number.isFinite(t)||t>now+60000||t<now-SINCE_MAX_DAYS*86400000)return null;
  return new Date(t).toISOString();
}

// Card fields shared by the approval, approved and manual-submit lists.
const JOB_FIELDS=`j.id,j.company,j.title,j.location,j.url,j.posted_at,j.source_posted_at,j.discovered_at,j.status,j.fit_score,j.salary_min,j.salary_max,j.salary_currency,
      case when j.description_snapshot->>'_recommended_resume' ~ '^[a-z][a-z0-9_-]{0,39}$' then j.description_snapshot->>'_recommended_resume' end recommended_resume,
      nullif(left(j.description_snapshot->>'_manual_submit_reason',200),'') manual_submit_reason,j.description_snapshot->>'_manual_submit_at' manual_submit_at,nullif(j.description_snapshot->>'_resume_pdf_url','') resume_pdf_url,nullif(j.description_snapshot->>'_resume_pdf_expires_at','') resume_pdf_expires_at,(coalesce(j.description_snapshot->>'_resume_pdf_key','')<>'') resume_pdf_stored,
      nullif(j.description_snapshot->>'_apply_approved_at','') apply_approved_at,nullif(left(j.description_snapshot->>'_apply_approved_by',120),'') apply_approved_by,
      nullif(j.description_snapshot->>'_apply_rejected_at','') apply_rejected_at,${WARNING_FIELDS_SQL},${RAW_TAGS_SQL}`;
// Awaiting approval: recommended, undecided, not flagged for manual submit, and with no recorded reason not to apply.
const AWAITING_SQL=`coalesce(lower(j.status),'')='recommended' and nullif(j.description_snapshot->>'_apply_approved_at','') is null
        and nullif(j.description_snapshot->>'_apply_rejected_at','') is null and nullif(btrim(j.description_snapshot->>'_manual_submit_reason'),'') is null
        and ${NOT_BLOCKED_SQL}`;
// A job counts toward today's limit when it was approved today, even if the approval was later withdrawn (migration 015).
const UTC_DAY=`to_char(now() at time zone 'UTC','YYYY-MM-DD')`;
const APPROVED_TODAY_SQL=`(left(j.description_snapshot->>'_apply_approved_at',10)=${UTC_DAY} or left(j.description_snapshot->>'_apply_last_approved_at',10)=${UTC_DAY})`;

async function section(name,run){
  try{return await run()}catch(e){console.error('applygo_dashboard_today_'+name,e?.message);return null}
}
const strip=rows=>rows.map(({total_count,new_count,...row})=>row);
const total=rows=>rows.length?n(rows[0].total_count):0;

export async function replies(sql,person){
  const rows=await sql.unsafe(`select a.id,a.status,a.applied_at,a.updated_at,o.outcome stage,
      case when j.id is null then null else jsonb_build_object('id',j.id,'company',j.company,'title',j.title,'url',j.url,'resume_pdf_url',j.description_snapshot->>'_resume_pdf_url','resume_pdf_expires_at',j.description_snapshot->>'_resume_pdf_expires_at','resume_pdf_stored',(coalesce(j.description_snapshot->>'_resume_pdf_key','')<>'')) end job,
      ev.event_type last_event_type,ev.event_at last_event_at,ev.source_type last_event_source,nullif(left(ev.summary,200),'') last_event_summary,
      (lower(coalesce(ev.event_type,''))='${OWNER_REPLIED}') answered,
      to_jsonb(a)->'artifacts' artifacts,count(*) over() total_count,count(*) filter (where lower(coalesce(ev.event_type,''))<>'${OWNER_REPLIED}') over() needs_count
    from career.application a left join career.job_posting j on j.id=a.job_id and j.person_id=a.person_id
    ${APPLICATION_STAGE_SQL}
    left join lateral (select e.event_type,e.event_at,e.source_type,e.summary from career.application_event e
      where e.application_id=a.id and e.person_id=a.person_id and lower(e.event_type) not in ('applied','submitted','application_submitted','application_received','agent_submission')
      order by e.event_at desc nulls last,e.id limit 1) ev on true
    where a.person_id=$1 and ${SUBMITTED_APPLICATION_SQL} and o.outcome in ('response','interview')
      and lower(coalesce(a.status,''))<>'withdrawn'
      and coalesce(ev.event_at,a.updated_at)>=now()-make_interval(days=>$2::int)
    order by (lower(coalesce(ev.event_type,''))='${OWNER_REPLIED}'),coalesce(ev.event_at,a.updated_at) desc,a.id limit $3`,[person,REPLY_WINDOW_DAYS,TODAY_LIMITS.replies]);
  return {rows:strip(rows).map(({artifacts,needs_count,...row})=>({...row,links:applicationLinks({...row,artifacts})})),total:total(rows),needs_response:rows.length?n(rows[0].needs_count):0,window_days:REPLY_WINDOW_DAYS};
}

// Jobs with a "Don't apply" warning (apply-warning.mjs) are never listed as awaiting approval: a block reason
// is excluded in SQL, and a recent company rejection (company identity needs the gates' normalization) is set
// aside after reading up to APPROVAL_SCAN_LIMIT ordered rows. warned_total counts those set aside.
// tag (optional, job-tag keys, comma-separated) narrows the awaiting and approved lists; today's approval quota stays whole.
export async function approvals(sql,person,since,ctx,tag=null){
  ctx??=await warningContext(sql,person);
  const scanned=await sql.unsafe(`select ${JOB_FIELDS},
      ($2::timestamptz is not null and j.discovered_at>$2::timestamptz) is_new,
      count(*) over() total_count,count(*) filter(where $2::timestamptz is not null and j.discovered_at>$2::timestamptz) over() new_count
    from career.job_posting j
    where ${JOB_VISIBLE_SQL} and ${AWAITING_SQL} and ${tagMatchSql('$4')}
    order by (j.fit_score>=${FIT_PRIORITY}) desc nulls last,($2::timestamptz is not null and j.discovered_at>$2::timestamptz) desc,j.fit_score desc nulls last,j.discovered_at desc nulls last,j.id
    limit $3`,[person,since,APPROVAL_SCAN_LIMIT,tag]);
  const all=withWarnings(scanned,ctx),warned=all.filter(x=>x.apply_warning),clear=all.filter(x=>!x.apply_warning);
  const rows=clear.slice(0,TODAY_LIMITS.approvals),warnedNew=warned.filter(x=>x.is_new).length;
  const approved=await sql.unsafe(`select ${JOB_FIELDS},count(*) over() total_count
    from career.job_posting j
    where ${JOB_VISIBLE_SQL} and nullif(j.description_snapshot->>'_apply_approved_at','') is not null and ${tagMatchSql('$3')}
    order by j.description_snapshot->>'_apply_approved_at' desc,j.id limit $2`,[person,TODAY_LIMITS.approved,tag]);
  const [count]=await sql.unsafe(`select count(*)::int n from career.job_posting j where j.person_id=$1 and ${APPROVED_TODAY_SQL}`,[person]);
  const approvedToday=n(count?.n);
  return {rows:strip(rows),total:Math.max(0,total(scanned)-warned.length),new_since_last_visit:scanned.length?Math.max(0,n(scanned[0].new_count)-warnedNew):0,fit_priority:FIT_PRIORITY,
    warned_total:warned.length,
    approved:strip(withWarnings(approved,ctx)),approved_total:total(approved),
    approved_today:approvedToday,daily_limit:APPROVAL_DAILY_LIMIT,remaining_today:Math.max(0,APPROVAL_DAILY_LIMIT-approvedToday)};
}

export async function manualSubmit(sql,person,ctx,tag=null){
  const rows=await sql.unsafe(`select ${JOB_FIELDS},count(*) over() total_count
    from career.job_posting j
    where ${JOB_VISIBLE_SQL} and ${NEEDS_SUBMIT_SQL} and ${tagMatchSql('$3')}
    order by j.description_snapshot->>'_manual_submit_at' desc nulls last,j.fit_score desc nulls last,j.id limit $2`,[person,TODAY_LIMITS.manual_submit,tag]);
  return {rows:strip(ctx?withWarnings(rows,ctx):rows),total:total(rows)};
}

export async function networking(sql,person,today){
  const headsUp=await sql`select application_id::text application_id,job_id::text job_id,contact_id::text contact_id,full_name,linkedin_url,contact_status,company,title,count(*) over() total_count
    from career.v_network_outreach_due where person_id=${person} and next_step='send_applied_heads_up'
      and contact_id not in (select id from career.network_contact where person_id=${person} and metadata->>'channel'='email')
    order by applied_at desc nulls last,full_name,contact_id limit ${TODAY_LIMITS.heads_up}`;
  const [c]=await sql`select count(*) filter(where status='queued')::int queued,
      count(*) filter(where status='queued' and planned_send_date<=${today}::date)::int due_today,
      count(*) filter(where status='invited')::int invited
    from career.network_contact where person_id=${person} and coalesce(metadata->>'channel','linkedin')<>'email'`;
  return {today,heads_up_due:total(headsUp),heads_up:strip(headsUp),queued:n(c?.queued),due_today:n(c?.due_today),invited:n(c?.invited)};
}

export async function todayStatus(sql,person){
  const [s]=await sql`select career.applygo_dashboard_search_status(${person}) data`;
  return {search_status:s?.data??null,last_sweep:await latestSweep(sql,person),applying_paused:await applyingPaused(sql,person)};
}

// tag (job-tags.mjs): the active tag filter (one key or several, comma-separated). It narrows only the job lists (awaiting approval, approved,
// needs your submit); replies, networking and status stay whole. dashboardData labels the rows' tags.
export async function todayView(sql,person,{since:rawSince='',today:rawToday='',tag=null}={},now=Date.now()){
  const since=todaySince(rawSince,now),day=networkToday(rawToday,now),ctx=await warningContext(sql,person,now);
  return {as_of:new Date(now).toISOString(),since,
    replies:await section('replies',()=>replies(sql,person)),
    approvals:await section('approvals',()=>approvals(sql,person,since,ctx,tag)),
    manual_submit:await section('manual_submit',()=>manualSubmit(sql,person,ctx,tag)),
    tag_filter:tag,
    networking:await section('networking',()=>networking(sql,person,day)),
    status:await section('status',()=>todayStatus(sql,person))};
}
