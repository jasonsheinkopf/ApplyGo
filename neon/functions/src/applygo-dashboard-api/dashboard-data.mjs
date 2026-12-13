// Small, authenticated view responses. No schema or job-record changes.
import {pipelineMetrics} from './pipeline-metrics.mjs';
import {jobNetwork,applicationOutreach,networkingView} from './networking.mjs';
import {todayView} from './today.mjs';
import {WARNING_FIELDS_SQL,warningContext,withWarnings} from './apply-warning.mjs';
import {nearMissCount,nearMissRows,nearMissRow,nearMissLocationTerms} from './near-misses.mjs';
import {timelineView} from './timeline.mjs';
import {jobTags,tagFilter,tagFilterKeys,tagResult,RAW_TAGS_SQL,tagMatchSql} from './job-tags.mjs';
import {JOB_VISIBLE_SQL,NEEDS_SUBMIT_SQL,SUBMITTED_APPLICATION_SQL,APPLICATION_STAGE_SQL,APPLICATION_STAGE_FILTERS,applicationLinks} from './job-visibility.mjs';
export const PAGE_SIZE = 25;
// Views that list jobs and so carry the person's job tags and accept ?tag= (one key or several, comma-separated; job-tags.mjs).
export const TAGGED_VIEWS = new Set(['jobs','today','near_misses']);
export const VIEWS = new Set(['today','jobs','applications','stats','companies','sources','sourcing','gaps','improvements','system','networking','near_misses','timeline']);
export function pageNumber(value) {
  const n=Number(value || 0);
  return Number.isSafeInteger(n) && n>=0 && n<=100000 ? n : null;
}
export function pageRows(rows,page) {
  return {rows:rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE),total:rows.length,total_pages:totalPages(rows.length),has_more:rows.length>(page+1)*PAGE_SIZE};
}
export function totalPages(total) {
  return Number.isSafeInteger(total) && total>=0 ? Math.ceil(total/PAGE_SIZE) : null;
}
// SQL list views select `count(*) over() total_count` with their own WHERE clause, so the total
// always matches the filtered rows. A page past the end returns no rows and leaves the total unknown (null).
export function countedPage(rows,page) {
  const raw=rows.length?Number(rows[0].total_count):page===0?0:null;
  const total=Number.isSafeInteger(raw)&&raw>=0?raw:null;
  return {rows:rows.slice(0,PAGE_SIZE).map(({total_count,...row})=>row),total,total_pages:totalPages(total),has_more:rows.length>PAGE_SIZE};
}
export async function dashboardData(sql,hash,requestedPerson,view,page,filters={}) {
  // Both an active device AND active per-person grants are required, as in the legacy RPC.
  // role is this device's grant for the person ('owner' or 'viewer'): the page hides Approve to apply
  // for a viewer, and public.applygo_dashboard_apply_approval_for_device refuses it (migration 029).
  const profiles=await sql`select p.id person_id,p.full_name,w.profile_slug,w.onboarding_status,w.active,a.role
    from career.dashboard_access a join career.dashboard_device d on d.credential_hash=a.token_hash and d.active=true
    join career.person p on p.id=a.person_id left join career.person_workspace w on w.person_id=p.id
    where a.token_hash=${hash} and a.active=true
    order by (w.onboarding_status='active') desc nulls last,p.created_at,p.full_name`;
  if(!profiles.length)return null;
  if(requestedPerson && !profiles.some(p=>p.person_id===requestedPerson))return null;
  const person=requestedPerson || profiles[0].person_id;
  const result={generated_at:new Date().toISOString(),profiles,selected_person_id:person,view,pagination:{page,page_size:PAGE_SIZE,total:null,total_pages:null,has_more:false}};
  const offset=page*PAGE_SIZE;
  // The person's own job tags (job-tags.mjs) ride on every response, so any view can offer the tag filter.
  // Only the views that list jobs carry it. The list is read first when a filter is requested; otherwise after
  // the view, to label its job rows. A failure only turns tags off for this response.
  const tagged=TAGGED_VIEWS.has(view);
  let tags=null;
  const loadTags=async()=>{if(tags)return tags;try{tags=await jobTags(sql,person)}catch(e){console.error('applygo_dashboard_job_tags',e?.message||e);tags=[]}return tags};
  const tag=tagged&&filters.tag?tagFilter(filters.tag,await loadTags()):null;
  const list=(key,rows)=>{const {rows:shown,...counts}=countedPage(rows,page);result[key]=shown;Object.assign(result.pagination,counts);};
  if(view==='jobs') {
    const age=['3','7','14','30','60'].includes(filters.age)?Number(filters.age):null;
    // The mobile client lists recommended jobs separately; it may ask for the remaining jobs only so that
    // its page and row counts stay exact. The desktop request omits this and keeps the full list.
    const excludeRecommended=filters.recommended==='exclude';
    // The Pipeline "Needs your submit" drill-down (#1370) lists the same jobs that count toward that tile.
    const needsSubmit=filters.filter==='needs_submit';
    const order={new:'j.discovered_at desc nulls last',date:'coalesce(j.posted_at,j.source_posted_at,j.discovered_at) desc nulls last',fit:'j.fit_score desc nulls last'}[filters.sort] || 'j.discovered_at desc nulls last';
    const rows=await sql.unsafe(`select j.id,j.company,j.title,j.location,j.url,j.posted_at,j.source_posted_at,j.discovered_at,j.status,j.fit_score,j.freshness_status,j.salary_min,j.salary_max,j.salary_currency,j.source,j.discovered_via,s.provider_key provider,s.retrieval_mode,
      case when j.description_snapshot->>'_recommended_resume' ~ '^[a-z][a-z0-9_-]{0,39}$' then j.description_snapshot->>'_recommended_resume' end recommended_resume,nullif(left(j.description_snapshot->>'_resume_reason',200),'') resume_reason,
      nullif(left(j.description_snapshot->>'_manual_submit_reason',200),'') manual_submit_reason,j.description_snapshot->>'_manual_submit_at' manual_submit_at,nullif(j.description_snapshot->>'_resume_pdf_url','') resume_pdf_url,nullif(j.description_snapshot->>'_resume_pdf_expires_at','') resume_pdf_expires_at,(coalesce(j.description_snapshot->>'_resume_pdf_key','')<>'') resume_pdf_stored,
      nullif(j.description_snapshot->>'_apply_approved_at','') apply_approved_at,nullif(left(j.description_snapshot->>'_apply_approved_by',120),'') apply_approved_by,nullif(j.description_snapshot->>'_apply_rejected_at','') apply_rejected_at,
      ${WARNING_FIELDS_SQL},${RAW_TAGS_SQL},
      case when lower(coalesce(j.discovered_via,'')) in ('user_supplied','manual_applygo_application') or lower(coalesce(j.source,'')) ~ '(user_submitted|user_supplied)' then 'self'
        when lower(coalesce(j.discovered_via,'') || ' ' || coalesce(j.source,'')) like '%gmail%' then 'email'
        when (s.provider_key is not null and lower(s.provider_key)<>'official_site') or lower(coalesce(j.source,'')) ~ '(ashby|greenhouse|lever|workday|smartrecruiters|icims|jobvite|successfactors|dayforce|eightfold|jazzhr|applicantpro|appone|cornerstone|oracle_recruiting_cloud|official_ats|ats_)' then 'ats'
        when lower(coalesce(s.provider_key,''))='official_site' or lower(coalesce(j.discovered_via,'') || ' ' || coalesce(j.source,'')) ~ '(web|career|employer)' then 'web' else 'other' end origin_category,
      count(*) over() total_count
      from career.job_posting j left join career.company_job_source s on s.id=j.job_source_id
      where ${JOB_VISIBLE_SQL}
        and ($2::int is null or coalesce(j.posted_at,j.source_posted_at,j.discovered_at)>=now()-make_interval(days=>$2::int))
        and (not $5::boolean or coalesce(lower(j.status),'')<>'recommended')
        and (not $6::boolean or (${NEEDS_SUBMIT_SQL}))
        and ${tagMatchSql('$7')}
      order by ${order},j.id limit $3 offset $4`,[person,age,PAGE_SIZE+1,offset,excludeRecommended,needsSubmit,tag]);
    // "Don't apply" warnings on recommended jobs (apply-warning.mjs); warned jobs stay listed.
    const recommended=rows.some(r=>String(r.status||'').toLowerCase()==='recommended');
    list('recent_jobs',withWarnings(rows,recommended?await warningContext(sql,person):{rejections:[],cooldownDays:0,now:Date.now()}));
    // People the person knows at each listed job's company (#1377). A failure leaves the job list intact.
    await jobNetwork(sql,person,result.recent_jobs);
    if(excludeRecommended)result.pagination.recommended='excluded';
    if(needsSubmit)result.pagination.filter='needs_submit';
  } else if(['sourcing','companies','sources'].includes(view)) {
    // Existing metrics retain their canonical definitions. Large ledgers never reach the browser whole.
    const [row]=await sql`select career.applygo_dashboard_sourcing_stats(${person}) data`;
    const sourcing=row.data || {};
    const key=view==='companies'?'companies_7d':'source_log';
    if(view!=='sourcing') {
      const q=String(filters.query||'').slice(0,200).toLowerCase().trim(),f=String(filters.filter||'all');
      const rows=(sourcing[key]||[]).filter(x=>(!q||String(x.company||'').toLowerCase().includes(q)||(view==='sources'&&String(x.provider||'').toLowerCase().includes(q))) && (f==='all'||(view==='companies'?x.source_health===f:f==='active'?x.active:f==='inactive'?!x.active:x.retrieval_mode===f)));
      const bounded=pageRows(rows,page);result.pagination={...result.pagination,total:bounded.total,total_pages:bounded.total_pages,has_more:bounded.has_more};
      sourcing[key]=bounded.rows;
    }
    if(view!=='companies')delete sourcing.companies_7d;
    if(view!=='sources')delete sourcing.source_log;
    result.sourcing=sourcing;
  } else if(view==='applications') {
    // Pipeline lifecycle drill-downs (#1370) list exactly the applications a tile counts. The filter is a
    // whitelisted key; its SQL comes from APPLICATION_STAGE_FILTERS, never from the request.
    const stage=Object.hasOwn(APPLICATION_STAGE_FILTERS,filters.filter)?filters.filter:null;
    // Artifacts are read through to_jsonb so the view keeps working before the artifacts migration is applied.
    const rows=await sql.unsafe(`select a.id,a.status,a.applied_at,a.updated_at,a.source_channel,o.outcome stage,
      case when j.id is null then null else jsonb_build_object('id',j.id,'company',j.company,'title',j.title,'url',j.url,'resume_pdf_url',j.description_snapshot->>'_resume_pdf_url','resume_pdf_expires_at',j.description_snapshot->>'_resume_pdf_expires_at','resume_pdf_stored',(coalesce(j.description_snapshot->>'_resume_pdf_key','')<>'')) end job,
      to_jsonb(a)->'artifacts' artifacts,
      count(*) over() total_count
      from career.application a left join career.job_posting j on j.id=a.job_id and j.person_id=a.person_id
      ${APPLICATION_STAGE_SQL}
      where a.person_id=$1 and ${SUBMITTED_APPLICATION_SQL} and (${stage?APPLICATION_STAGE_FILTERS[stage]:'true'})
      order by coalesce(a.applied_at,a.updated_at) desc,a.id limit $2 offset $3`,[person,PAGE_SIZE+1,offset]);
    list('applications',rows.map(({artifacts,...row})=>({...row,links:applicationLinks({...row,artifacts})})));
    if(stage)result.pagination.filter=stage;
    // Contacts at each listed application's company with no heads-up sent yet (#1377).
    await applicationOutreach(sql,person,result.applications);
    // Stage history is decoration: a failure in the heavy stats function must not take down the list.
    try{
      const [s]=await sql`select public.applygo_dashboard_pipeline_stats(${person}) data`;
      result.stats={application_stage_history:(s.data?.application_stage_history||[]).filter(h=>result.applications.some(a=>String(a.id)===String(h.id)))};
    }catch(e){console.error('applygo_dashboard_stage_history',e?.message||e);result.stats={application_stage_history:[]}}
  } else if(view==='stats') {
    const [s]=await sql`select public.applygo_dashboard_pipeline_stats(${person}) data`;
    result.stats=s.data;delete result.stats?.application_stage_history;
    // Pipeline panel (#1341). A failure here leaves the existing pipeline stats intact.
    try{result.pipeline_metrics=await pipelineMetrics(sql,person)}catch(e){console.error('applygo_dashboard_pipeline_metrics',e?.message);result.pipeline_metrics=null}
    // "Still open" in the lifecycle pipeline is the Jobs list with no age limit (#1370). The stats RPC's own
    // count omits the Jobs list's link-verification and applied-feedback rules; the difference is reported.
    const open=result.pipeline_metrics?.still_open;
    if(result.stats&&Number.isSafeInteger(open)){
      const counted=Number(result.stats.recommended_open)||0;
      result.stats.recommended_open=open;result.stats.recommended_open_unlisted=Math.max(0,counted-open);
    }
  } else if(view==='gaps') {
    list('open_gaps',await sql`select gap_type,subject,description,status,created_at,count(*) over() total_count from career.search_gap where person_id=${person} and status<>'resolved' order by created_at desc,id limit ${PAGE_SIZE+1} offset ${offset}`);
  } else if(view==='improvements') {
    list('recent_strategy_changes',await sql`select change_category,target_key,rationale,confidence,auto_applied,requires_user_approval,created_at,count(*) over() total_count from career.strategy_change where person_id=${person} order by created_at desc,id limit ${PAGE_SIZE+1} offset ${offset}`);
  } else if(view==='today') {
    // The default screen (migration 015): replies, jobs awaiting approval, manual-submit flags, networking and status.
    result.today=await todayView(sql,person,{since:filters.since,today:filters.today,tag});
  } else if(view==='networking') {
    result.network=await networkingView(sql,person,filters.today);
  } else if(view==='near_misses') {
    // Held-back high-fit jobs (near-misses.mjs), highest fit first, each with a readable hold reason;
    // the Relocation reason compares the job's location with the person's search geography.
    const now=Date.now(),terms=await nearMissLocationTerms(sql,person);
    list('near_misses',(await nearMissRows(sql,person,PAGE_SIZE+1,offset,tag)).map(r=>nearMissRow(r,now,terms)));
  } else if(view==='timeline') {
    // Companies and recommended jobs over time (timeline.mjs), kept vs retired. A failure shows "not available".
    try{result.timeline=await timelineView(sql,person)}catch(e){console.error('applygo_dashboard_timeline',e?.message||e);result.timeline=null}
  } else if(view==='system') {
    const h=await sql`select status,started_at,completed_at,source_count,success_count,error_count,posting_count from career.ats_hydration_run order by started_at desc limit 6`;
    const [counts]=await sql`select (select count(*) from career.company_job_source where active=true) active_sources,(select count(*) from career.ats_job_snapshot where active=true) active_snapshots`;
    const [search]=await sql`select status,started_at,completed_at,summary from career.search_run where person_id=${person} order by started_at desc limit 1`;
    const [optimizer]=await sql`select status,started_at,completed_at,health_score,summary from career.optimizer_run where person_id=${person} order by started_at desc limit 1`;
    const [status]=await sql`select career.applygo_dashboard_search_status(${person}) data`;
    result.system={...counts,latest_hydration:h[0],recent_hydration_runs:h,status:h[0]?.status==='completed'&&Number(h[0]?.error_count)===0&&new Date(h[0]?.started_at)>new Date(Date.now()-1200000)?'healthy':'degraded'};
    result.latest_search=search;result.latest_optimizer=optimizer;result.search_status=status.data;
  }
  // The Near Misses tab badge, on Today (the default screen) and Near Misses; the page keeps the last count
  // for the other views. A failure leaves the requested view intact.
  if(view==='today'||view==='near_misses'){
    try{result.near_miss_count=view==='near_misses'&&result.pagination.total!=null&&!tag?result.pagination.total:await nearMissCount(sql,person)}
    catch(e){console.error('applygo_dashboard_near_miss_count',e?.message||e);result.near_miss_count=null}
  }
  if(tagged){result.job_tags=await loadTags();result.tag_filter=tag;result.tag_filters=tagFilterKeys(tag);tagResult(result,result.job_tags);}
  return result;
}
