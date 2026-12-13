-- Live production schema captured 2026-10-07 for issue #1255.
-- Apply once using the checksum ledger. No production row data is included.
SET check_function_bodies = false;

CREATE OR REPLACE FUNCTION public.career_ats_active_sources()
 RETURNS TABLE(id uuid, company_id uuid, provider_key text, tenant_key text, api_endpoint_override text, priority integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
  with last_attempt as (
    select company_job_source_id, max(started_at) as last_attempt_at
    from career.ats_hydration_source_result
    group by company_job_source_id
  )
  select s.id, s.company_id, s.provider_key, s.tenant_key, s.api_endpoint_override, s.priority
  from career.company_job_source s
  left join last_attempt a on a.company_job_source_id = s.id
  where s.active = true
    and s.provider_key in ('ashby','greenhouse','lever','smartrecruiters')
  order by a.last_attempt_at asc nulls first, s.priority desc nulls last, s.updated_at asc;
$function$
;

CREATE OR REPLACE FUNCTION public.career_ats_active_sources(p_limit integer DEFAULT 8)
 RETURNS TABLE(id uuid, company_id uuid, provider_key text, tenant_key text, api_endpoint_override text, priority integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
  with last_attempt as (
    select company_job_source_id, max(started_at) as last_attempt_at
    from career.ats_hydration_source_result
    group by company_job_source_id
  )
  select s.id, s.company_id, s.provider_key, s.tenant_key, s.api_endpoint_override, s.priority
  from career.company_job_source s
  left join last_attempt a on a.company_job_source_id = s.id
  where s.active = true
    and s.provider_key in ('ashby','greenhouse','lever','smartrecruiters')
  order by a.last_attempt_at asc nulls first, s.priority desc nulls last, s.updated_at asc
  limit greatest(1, least(coalesce(p_limit,8),20));
$function$
;

CREATE OR REPLACE FUNCTION public.career_ats_finish_run(p_run_id uuid, p_source_count integer, p_success_count integer, p_error_count integer, p_posting_count integer, p_details jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
begin
  update career.ats_hydration_run set
    completed_at = now(),
    status = case when p_error_count=0 then 'completed' when p_success_count>0 then 'partial' else 'failed' end,
    source_count=p_source_count, success_count=p_success_count, error_count=p_error_count, posting_count=p_posting_count,
    details=coalesce(p_details,'{}'::jsonb)
  where id=p_run_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.career_ats_record_error(p_run_id uuid, p_source_id uuid, p_provider text, p_tenant text, p_http_status integer, p_error text, p_started_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
begin
  update career.company_job_source
  set last_verified_at = now(), last_error = left(p_error,2000), updated_at = now()
  where id = p_source_id;
  insert into career.ats_hydration_source_result(
    run_id, company_job_source_id, provider_key, tenant_key, status, http_status, posting_count, error, started_at, completed_at
  ) values (p_run_id,p_source_id,p_provider,p_tenant,'error',p_http_status,0,left(p_error,4000),p_started_at,now());
end;
$function$
;

CREATE OR REPLACE FUNCTION public.career_ats_record_success(p_run_id uuid, p_source_id uuid, p_provider text, p_tenant text, p_http_status integer, p_jobs jsonb, p_started_at timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
declare
  v_company_id uuid;
  v_now timestamptz := now();
  v_count integer := 0;
  v_jobs jsonb;
  v_finalize boolean := true;
  v_all_ids jsonb := null;
  v_total_count integer := null;
begin
  select company_id into v_company_id from career.company_job_source where id = p_source_id;
  if v_company_id is null then raise exception 'unknown source %', p_source_id; end if;

  if jsonb_typeof(coalesce(p_jobs,'[]'::jsonb)) = 'object' then
    v_jobs := coalesce(p_jobs->'jobs','[]'::jsonb);
    v_finalize := coalesce((p_jobs->>'final')::boolean,false);
    v_all_ids := p_jobs->'all_ids';
    v_total_count := nullif(p_jobs->>'total_count','')::integer;
  else
    v_jobs := coalesce(p_jobs,'[]'::jsonb);
    v_finalize := true;
  end if;

  if jsonb_typeof(v_jobs) <> 'array' then raise exception 'jobs must be array'; end if;

  insert into career.ats_job_snapshot(
    job_source_id, company_id, provider_key, tenant_key, external_job_id, title, location, url,
    source_posted_at, source_updated_at, employment_type, raw_payload, last_seen_at, active
  )
  select
    p_source_id, v_company_id, p_provider, p_tenant,
    j->>'external_job_id', coalesce(j->>'title','Untitled'), nullif(j->>'location',''), nullif(j->>'url',''),
    nullif(j->>'source_posted_at','')::timestamptz, nullif(j->>'source_updated_at','')::timestamptz,
    nullif(j->>'employment_type',''), coalesce(j->'raw_payload','{}'::jsonb), v_now, true
  from jsonb_array_elements(v_jobs) j
  where nullif(j->>'external_job_id','') is not null
  on conflict (job_source_id, external_job_id) do update set
    title=excluded.title, location=excluded.location, url=excluded.url,
    source_posted_at=excluded.source_posted_at, source_updated_at=excluded.source_updated_at,
    employment_type=excluded.employment_type, raw_payload=excluded.raw_payload,
    last_seen_at=excluded.last_seen_at, active=true;

  get diagnostics v_count = row_count;

  if v_finalize then
    if v_all_ids is not null and jsonb_typeof(v_all_ids)='array' then
      update career.ats_job_snapshot s
      set active=false, last_seen_at=v_now
      where s.job_source_id=p_source_id and s.active=true
        and not exists (select 1 from jsonb_array_elements_text(v_all_ids) x(id) where x.id=s.external_job_id);
    else
      update career.ats_job_snapshot s
      set active=false, last_seen_at=v_now
      where s.job_source_id=p_source_id and s.active=true
        and not exists (select 1 from jsonb_array_elements(v_jobs) j where j->>'external_job_id'=s.external_job_id);
    end if;

    update career.company_job_source
    set last_verified_at=v_now, last_success_at=v_now, last_error=null, updated_at=v_now
    where id=p_source_id;

    insert into career.ats_hydration_source_result(
      run_id, company_job_source_id, provider_key, tenant_key, status, http_status, posting_count, started_at, completed_at,
      metadata
    ) values (
      p_run_id,p_source_id,p_provider,p_tenant,'success',p_http_status,
      coalesce(v_total_count,jsonb_array_length(v_jobs)),p_started_at,v_now,
      jsonb_build_object('persistence_mode',case when v_all_ids is not null then 'chunked' else 'single' end)
    );
  end if;

  return v_count;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.career_ats_start_run()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'career', 'pg_temp'
AS $function$
declare v_id uuid;
begin
  if exists (
    select 1 from career.ats_hydration_run
    where started_at > now() - interval '3 minutes'
      and status = 'running'
  ) then
    raise exception 'hydrator already running';
  end if;

  insert into career.ats_hydration_run(status) values ('running') returning id into v_id;
  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.exchange_dashboard_pairing_code(p_code_hash text, p_device_hash text, p_device_label text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select career.exchange_dashboard_pairing_code(
    p_code_hash,
    p_device_hash,
    p_device_label,
    p_metadata
  );
$function$
;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_company_stats(p_person_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_current bigint := 0;
  v_timeline jsonb := '[]'::jsonb;
begin
  with first_source as (
    select s.company_id, min(s.created_at) as first_source_at
    from career.company_job_source s
    where s.active=true
    group by s.company_id
  ), connected as (
    select w.company_id, greatest(w.created_at,fs.first_source_at) as connected_at
    from career.person_company_watch w
    join career.company c on c.id=w.company_id and c.active=true
    join first_source fs on fs.company_id=w.company_id
    where w.person_id=p_person_id and w.active=true
  ), daily as (
    select connected_at::date as d,count(*)::bigint as added
    from connected
    group by connected_at::date
  ), cumulative as (
    select d,sum(added) over(order by d rows unbounded preceding)::bigint as total
    from daily
  )
  select (select count(*) from connected),
         coalesce((select jsonb_agg(jsonb_build_object('date',d,'total',total) order by d) from cumulative),'[]'::jsonb)
    into v_current,v_timeline;

  return jsonb_build_object(
    'current_total',v_current,
    'timeline',v_timeline,
    'definition','Active watched companies with at least one active job source'
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_job_feedback_for_device(p_device_hash text, p_person_id text, p_job_id uuid, p_feedback_type text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_job career.job_posting%rowtype;
  v_feedback_id uuid;
  v_reason text;
begin
  if p_feedback_type not in ('pass','invalid') then
    return jsonb_build_object('ok',false,'error','unsupported_feedback_type');
  end if;

  if not exists (
    select 1 from career.dashboard_device d
    where d.credential_hash=p_device_hash
      and d.active=true
      and p_person_id=any(d.person_ids)
  ) then
    return null;
  end if;

  select * into v_job
  from career.job_posting
  where id=p_job_id and person_id=p_person_id
  for update;

  if not found then
    return jsonb_build_object('ok',false,'error','job_not_found');
  end if;

  v_reason:=nullif(btrim(coalesce(p_reason,'')),'');

  insert into career.job_feedback(person_id,job_id,feedback_type,reason,source)
  values (p_person_id,p_job_id,p_feedback_type,v_reason,'dashboard')
  returning id into v_feedback_id;

  update career.job_posting
     set status=case when p_feedback_type='pass' then 'passed' else 'invalid' end,
         last_seen_at=case when p_feedback_type='invalid' then last_seen_at else last_seen_at end
   where id=p_job_id;

  update career.dashboard_device
     set last_seen_at=now()
   where credential_hash=p_device_hash and active=true;

  return jsonb_build_object(
    'ok',true,
    'feedback_id',v_feedback_id,
    'person_id',p_person_id,
    'job_id',p_job_id,
    'feedback_type',p_feedback_type,
    'reason',v_reason
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_pipeline_stats(p_person_id text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
with rated as (
  select j.*
  from career.job_posting j
  where j.person_id=p_person_id
    and j.fit_score is not null
    and coalesce(lower(j.status),'') not like 'shadow%'
), counts as (
  select
    count(*)::bigint as rated_total,
    count(*) filter (
      where lower(status)='passed'
         or exists (
           select 1 from career.job_feedback f
           where f.person_id=r.person_id and f.job_id=r.id and f.feedback_type='pass'
         )
    )::bigint as passed,
    count(*) filter (
      where lower(status)='invalid'
         or exists (
           select 1 from career.job_feedback f
           where f.person_id=r.person_id and f.job_id=r.id and f.feedback_type='invalid'
         )
    )::bigint as invalid,
    count(*) filter (
      where coalesce(lower(status),'') not in ('passed','invalid')
        and not exists (
          select 1 from career.job_feedback f
          where f.person_id=r.person_id and f.job_id=r.id and f.feedback_type in ('pass','invalid')
        )
        and not exists (
          select 1 from career.application a
          where a.person_id=r.person_id and a.job_id=r.id
            and (
              a.applied_at is not null
              or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
            )
        )
    )::bigint as open_rated
  from rated r
), confirmed as (
  select a.*
  from career.application a
  where a.person_id=p_person_id
    and (
      a.applied_at is not null
      or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
    )
), signals0 as (
  select
    c.*,
    case when r.id is null then false else true end as from_rated,
    lower(coalesce(c.status,'')) as status_l,
    (
      lower(coalesce(c.status,'')) like '%interview%'
      or lower(coalesce(c.status,'')) in ('phone_screen','recruiter_screen','screening')
      or exists (
        select 1
        from career.application_event e
        where e.application_id=c.id
          and e.person_id=c.person_id
          and (
            lower(e.event_type) in (
              'interview','interview_requested','interview_scheduled','interview_completed',
              'phone_screen','recruiter_screen','screening','technical_interview',
              'behavioral_interview','behavioural_interview','onsite_interview','final_interview'
            )
            or (
              lower(e.event_type) like '%interview%'
              and lower(e.event_type) not like '%prep%'
            )
          )
      )
    ) as has_interview,
    (
      lower(coalesce(c.status,'')) in (
        'response','responded','replied','recruiter_reply','recruiter_response',
        'assessment','assessment_requested'
      )
      or lower(coalesce(c.status,'')) like '%assessment%'
      or exists (
        select 1
        from career.application_event e
        where e.application_id=c.id
          and e.person_id=c.person_id
          and (
            lower(e.event_type) in (
              'response','responded','replied','recruiter_reply','recruiter_response',
              'assessment','assessment_requested','assessment_completed'
            )
            or lower(e.event_type) like 'assessment%'
          )
      )
    ) as has_noninterview_response,
    (
      lower(coalesce(c.status,'')) in ('offer','hired')
      or lower(coalesce(c.status,'')) like '%offer%'
      or exists (
        select 1
        from career.application_event e
        where e.application_id=c.id
          and e.person_id=c.person_id
          and (
            lower(e.event_type)='hired'
            or lower(e.event_type) like 'offer%'
          )
      )
    ) as has_offer_or_hired,
    (
      lower(coalesce(c.status,''))='rejected'
      or exists (
        select 1
        from career.application_event e
        where e.application_id=c.id
          and e.person_id=c.person_id
          and lower(e.event_type) in (
            'rejected','declined','not_selected','not_selected_by_employer'
          )
      )
    ) as is_rejected
  from confirmed c
  left join rated r on r.id=c.job_id and r.person_id=c.person_id
), signals as (
  select
    s0.*,
    (s0.has_noninterview_response or s0.has_interview or s0.has_offer_or_hired) as has_response
  from signals0 s0
), classified as (
  select
    s.*,
    case
      when is_rejected then 'rejected'
      when has_offer_or_hired then 'offer'
      when has_interview then 'interview'
      when has_response then 'response'
      when status_l in ('applied','submitted','application_received','received','in_review','under_review')
           and coalesce(applied_at,updated_at)<=now()-interval '30 days' then 'ghosted'
      when status_l in ('applied','submitted','application_received','received','in_review','under_review') then 'waiting'
      else 'other'
    end as outcome
  from signals s
), app_counts as (
  select
    count(*)::bigint as applied,
    count(*) filter(where from_rated)::bigint as applied_from_rated,
    count(*) filter(where not from_rated)::bigint as historical_apps,
    count(*) filter(where outcome='waiting')::bigint as waiting,
    count(*) filter(where outcome='ghosted')::bigint as ghosted,
    count(*) filter(where is_rejected)::bigint as rejected,
    count(*) filter(where outcome='response')::bigint as response_active,
    count(*) filter(where outcome='interview')::bigint as interview_active,
    count(*) filter(where outcome='offer')::bigint as offer_or_hired,
    count(*) filter(where outcome='other')::bigint as other,
    coalesce(jsonb_agg(jsonb_build_object('id',id,'replied',has_response,'interviewed',has_interview,'rejected',is_rejected)),'[]'::jsonb) as application_stage_history,
    count(*) filter(where has_response)::bigint as responded_stage,
    count(*) filter(where has_interview)::bigint as interview_stage,
    count(*) filter(where is_rejected and not has_response)::bigint as rejected_without_response,
    count(*) filter(where is_rejected and has_response and not has_interview)::bigint as rejected_after_response,
    count(*) filter(where is_rejected and has_interview)::bigint as rejected_after_interview,
    count(*) filter(where has_offer_or_hired and not is_rejected and not has_interview)::bigint as offer_or_hired_without_interview,
    count(*) filter(where has_offer_or_hired and not is_rejected and has_interview)::bigint as offer_or_hired_after_interview
  from classified
)
select jsonb_build_object(
  'rated_total',c.rated_total,
  'recommended_total',c.rated_total,
  'recommended_open',c.open_rated,
  'passed',c.passed,
  'invalid',c.invalid,
  'applied',a.applied,
  'applied_from_rated',a.applied_from_rated,
  'historical_applications',a.historical_apps,
  'unlinked_applications',a.historical_apps,
  'waiting',a.waiting,
  'ghosted',a.ghosted,
  'rejected',a.rejected,
  'other_application_statuses',a.other,
  'application_stage_history',a.application_stage_history,
  'responded_stage',a.responded_stage,
  'interview_stage',a.interview_stage,
  'response_active',a.response_active,
  'interview_active',a.interview_active,
  'rejected_without_response',a.rejected_without_response,
  'rejected_after_response',a.rejected_after_response,
  'rejected_after_interview',a.rejected_after_interview,
  'offer_or_hired',a.offer_or_hired,
  'offer_or_hired_without_interview',a.offer_or_hired_without_interview,
  'offer_or_hired_after_interview',a.offer_or_hired_after_interview,
  'response_only',a.response_active,
  'interview',a.interview_stage,
  'response',a.responded_stage,
  'interest',a.responded_stage,
  'advanced',a.responded_stage,
  'ghost_after_days',30
)
from counts c
cross join app_counts a;
$function$
;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_snapshot(p_token_hash text, p_person_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_person_ids text[];
  v_selected text;
  v_profiles jsonb := '[]'::jsonb;
  v_hydration jsonb;
  v_recent_hydration jsonb := '[]'::jsonb;
  v_search jsonb;
  v_optimizer jsonb;
  v_jobs jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
  v_gaps jsonb := '[]'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_active_sources bigint := 0;
  v_active_snapshots bigint := 0;
  v_system_status text := 'degraded';
begin
  select array_agg(distinct da.person_id order by da.person_id)
    into v_person_ids
  from career.dashboard_access da
  where da.active=true and da.token_hash=p_token_hash;

  if coalesce(array_length(v_person_ids,1),0)=0 then return null; end if;

  if p_person_id is not null and p_person_id=any(v_person_ids) then
    v_selected:=p_person_id;
  elsif 'alex'=any(v_person_ids) then
    v_selected:='alex';
  else
    v_selected:=v_person_ids[1];
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('person_id',p.id,'full_name',p.full_name,'profile_slug',w.profile_slug,'onboarding_status',w.onboarding_status,'active',w.active) order by case when p.id='alex' then 0 else 1 end,p.full_name),'[]'::jsonb)
    into v_profiles
  from unnest(v_person_ids) x(person_id)
  join career.person p on p.id=x.person_id
  left join career.person_workspace w on w.person_id=p.id;

  select to_jsonb(r) into v_hydration from (
    select status,started_at,completed_at,source_count,success_count,error_count,posting_count
    from career.ats_hydration_run order by started_at desc limit 1
  ) r;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.started_at desc),'[]'::jsonb)
    into v_recent_hydration
  from (
    select status,started_at,completed_at,source_count,success_count,error_count,posting_count
    from career.ats_hydration_run order by started_at desc limit 6
  ) r;

  select count(*) into v_active_sources from career.company_job_source where active=true;
  select count(*) into v_active_snapshots from career.ats_job_snapshot where active=true;

  if v_hydration is not null
     and v_hydration->>'status'='completed'
     and coalesce((v_hydration->>'error_count')::int,0)=0
     and (v_hydration->>'started_at')::timestamptz>now()-interval '20 minutes'
  then v_system_status:='healthy'; end if;

  select to_jsonb(r) into v_search from (
    select status,started_at,completed_at,summary
    from career.search_run where person_id=v_selected order by started_at desc limit 1
  ) r;

  select to_jsonb(r) into v_optimizer from (
    select status,started_at,completed_at,health_score,summary
    from career.optimizer_run where person_id=v_selected order by started_at desc limit 1
  ) r;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.discovered_at desc),'[]'::jsonb)
    into v_jobs
  from (
    select j.id,j.company,j.title,j.location,j.url,j.posted_at,j.source_posted_at,j.discovered_at,j.status,j.fit_score,j.freshness_status
    from career.job_posting j
    where j.person_id=v_selected
      and coalesce(lower(j.status),'') not in ('passed','invalid')
      and not exists (
        select 1 from career.job_feedback f
        where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid')
      )
      and not exists (
        select 1
        from career.application a
        where a.person_id=j.person_id
          and a.job_id=j.id
          and (
            a.applied_at is not null
            or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
          )
      )
  ) r;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',a.id,
        'status',a.status,
        'applied_at',a.applied_at,
        'updated_at',a.updated_at,
        'source_channel',a.source_channel,
        'job',case when j.id is null then null else jsonb_build_object('id',j.id,'company',j.company,'title',j.title,'url',j.url) end
      ) order by coalesce(a.applied_at,a.updated_at) desc
    ),'[]'::jsonb
  ) into v_applications
  from career.application a
  left join career.job_posting j on j.id=a.job_id and j.person_id=v_selected
  where a.person_id=v_selected
    and (
      a.applied_at is not null
      or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
    );

  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb)
    into v_gaps
  from (
    select gap_type,subject,description,status,created_at
    from career.search_gap where person_id=v_selected and status<>'resolved' order by created_at desc
  ) r;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb)
    into v_changes
  from (
    select change_category,target_key,rationale,confidence,auto_applied,requires_user_approval,created_at
    from career.strategy_change where person_id=v_selected order by created_at desc limit 100
  ) r;

  return jsonb_build_object(
    'generated_at',now(),
    'profiles',v_profiles,
    'selected_person_id',v_selected,
    'system',jsonb_build_object('status',v_system_status,'active_sources',v_active_sources,'active_snapshots',v_active_snapshots,'latest_hydration',v_hydration,'recent_hydration_runs',v_recent_hydration),
    'latest_search',v_search,
    'latest_optimizer',v_optimizer,
    'recent_jobs',v_jobs,
    'applications',v_applications,
    'open_gaps',v_gaps,
    'recent_strategy_changes',v_changes
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_snapshot_for_device(p_device_hash text, p_person_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_device_id uuid;
  v_snapshot jsonb;
  v_jobs jsonb := '[]'::jsonb;
  v_person_id text;
begin
  select d.id into v_device_id
  from career.dashboard_device d
  where d.credential_hash = p_device_hash and d.active = true;
  if v_device_id is null then return null; end if;

  update career.dashboard_device set last_seen_at=now() where id=v_device_id;
  v_snapshot := public.applygo_dashboard_snapshot(p_device_hash,p_person_id);
  if v_snapshot is null then return null; end if;
  v_person_id := v_snapshot->>'selected_person_id';

  select coalesce(jsonb_agg(
      x || jsonb_build_object(
        'source',j.source,
        'discovered_via',j.discovered_via,
        'origin_category',case
          when lower(coalesce(j.discovered_via,'')) in ('user_supplied','manual_applygo_application')
            or lower(coalesce(j.source,'')) like '%user_submitted%'
            or lower(coalesce(j.source,'')) like '%user_supplied%' then 'self'
          when lower(coalesce(j.discovered_via,'')) like '%gmail%'
            or lower(coalesce(j.source,'')) like '%gmail%' then 'email'
          when (s.provider_key is not null and lower(s.provider_key)<>'official_site')
            or lower(coalesce(j.source,'')) ~ '(ashby|greenhouse|lever|workday|smartrecruiters|icims|jobvite|successfactors|dayforce|eightfold|jazzhr|applicantpro|appone|cornerstone|oracle_recruiting_cloud|official_ats|ats_)' then 'ats'
          when lower(coalesce(s.provider_key,''))='official_site'
            or lower(coalesce(j.discovered_via,'')) like '%web%'
            or lower(coalesce(j.source,'')) like '%web%'
            or lower(coalesce(j.source,'')) like '%career%'
            or lower(coalesce(j.source,'')) like '%employer%' then 'web'
          else 'other'
        end,
        'provider',s.provider_key,
        'retrieval_mode',s.retrieval_mode
      )
      order by (x->>'discovered_at')::timestamptz desc
    ),'[]'::jsonb)
    into v_jobs
  from jsonb_array_elements(coalesce(v_snapshot->'recent_jobs','[]'::jsonb)) x
  join career.job_posting j on j.id=(x->>'id')::uuid
  left join career.company_job_source s on s.id=j.job_source_id
  where nullif(x->>'fit_score','') is not null
    and coalesce(lower(x->>'status'),'') not like 'shadow%'
    and career.dashboard_job_link_verified((x->>'id')::uuid);

  v_snapshot := jsonb_set(v_snapshot,'{recent_jobs}',v_jobs,true);
  v_snapshot := v_snapshot || jsonb_build_object(
    'stats',public.applygo_dashboard_pipeline_stats(v_person_id),
    'company_stats',public.applygo_dashboard_company_stats(v_person_id),
    'sourcing',career.applygo_dashboard_sourcing_stats(v_person_id),
    'search_status',career.applygo_dashboard_search_status(v_person_id)
  );
  return v_snapshot;
end;
$function$
;

REVOKE ALL ON ALL TABLES IN SCHEMA career FROM PUBLIC;

REVOKE ALL ON ALL SEQUENCES IN SCHEMA career FROM PUBLIC;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA career FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_active_sources"() FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_active_sources"(p_limit integer) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_finish_run"(p_run_id uuid, p_source_count integer, p_success_count integer, p_error_count integer, p_posting_count integer, p_details jsonb) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_record_error"(p_run_id uuid, p_source_id uuid, p_provider text, p_tenant text, p_http_status integer, p_error text, p_started_at timestamp with time zone) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_record_success"(p_run_id uuid, p_source_id uuid, p_provider text, p_tenant text, p_http_status integer, p_jobs jsonb, p_started_at timestamp with time zone) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."career_ats_start_run"() FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."exchange_dashboard_pairing_code"(p_code_hash text, p_device_hash text, p_device_label text, p_metadata jsonb) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_company_stats"(p_person_id text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_job_feedback_for_device"(p_device_hash text, p_person_id text, p_job_id uuid, p_feedback_type text, p_reason text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_pipeline_stats"(p_person_id text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_snapshot"(p_token_hash text, p_person_id text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_snapshot_for_device"(p_device_hash text, p_person_id text) FROM PUBLIC;
