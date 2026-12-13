-- Installation settings come from the database, not from code (issue #1462).
--
-- Before this migration the dashboard SQL named one person as the installation's
-- default and used one fixed time zone for the sourcing day boundaries. Both now
-- come from the database:
--
--   career.default_person_id()
--     1. career.meta key 'default_person_id' (a JSON string), when it names an
--        existing person;
--     2. otherwise the only active person (person_workspace.active), when exactly
--        one exists;
--     3. otherwise null.
--
--   career.person_timezone(person_id)
--     1. person_workspace.config.timezone;
--     2. person_workspace.config.auto_apply.timezone (the apply gates' time zone);
--     3. career.meta key 'default_timezone' (a JSON string);
--     4. 'UTC'.
--     A value PostgreSQL does not recognise as a time zone is skipped.
--
-- Redefined to use them (bodies otherwise unchanged):
--   public.applygo_dashboard_snapshot   latest body from 007_dashboard_snapshot_reviewed_jobs.sql;
--                                       the default person is selected and listed first
--   career.applygo_dashboard_sourcing_stats   from 002_functions.sql; the 7-day daily
--                                       funnel uses the person's time zone
--   career.log_applygo_watchdog_reenable      from 002_functions.sql; logs for the default
--                                       person and refuses when there is none
--
-- This migration writes no rows. To keep an existing installation's behaviour, set
-- career.meta 'default_person_id' and 'default_timezone' (and, if wanted,
-- person_workspace.config.timezone per person) before applying it. Without them a
-- single-person installation uses that person and UTC; a multi-person installation
-- lists people by name with no preferred default and uses UTC.
--
-- Additive: two new functions; three existing functions keep their signatures,
-- owners and grants. No table or column changes.

-- The installation's default person, or null.
create or replace function career.default_person_id()
 returns text
 language sql
 stable
 set search_path to 'career', 'pg_temp'
as $function$
  select coalesce(
    (select p.id from career.meta m join career.person p on p.id = m.value #>> '{}'
      where m.key = 'default_person_id' and jsonb_typeof(m.value) = 'string'),
    (select min(w.person_id) from career.person_workspace w where w.active having count(*) = 1)
  )
$function$;

-- The IANA time zone for a person's dashboard day boundaries; 'UTC' when nothing is set.
create or replace function career.person_timezone(p_person_id text)
 returns text
 language plpgsql
 stable
 set search_path to 'career', 'pg_temp'
as $function$
declare
  v_candidate text;
begin
  for v_candidate in
    select c.tz from (
      select 1 ord, case when jsonb_typeof(w.config->'timezone') = 'string' then w.config->>'timezone' end tz
        from career.person_workspace w where w.person_id = p_person_id
      union all
      select 2, case when jsonb_typeof(w.config->'auto_apply'->'timezone') = 'string' then w.config->'auto_apply'->>'timezone' end
        from career.person_workspace w where w.person_id = p_person_id
      union all
      select 3, case when jsonb_typeof(m.value) = 'string' then m.value #>> '{}' end
        from career.meta m where m.key = 'default_timezone'
    ) c
    where c.tz ~ '^[A-Za-z][A-Za-z0-9_+/-]{0,63}$'
    order by c.ord
  loop
    begin
      perform now() at time zone v_candidate;
      return v_candidate;
    exception when invalid_parameter_value then
      null; -- not a time zone PostgreSQL knows; try the next setting
    end;
  end loop;
  return 'UTC';
end;
$function$;

CREATE OR REPLACE FUNCTION public.applygo_dashboard_snapshot(p_token_hash text, p_person_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_person_ids text[];
  v_selected text;
  v_default text := career.default_person_id();
  v_profiles jsonb := '[]'::jsonb;
  v_hydration jsonb;
  v_recent_hydration jsonb := '[]'::jsonb;
  v_search jsonb;
  v_optimizer jsonb;
  v_jobs jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
  v_applications_total bigint := 0;
  v_gaps jsonb := '[]'::jsonb;
  v_gaps_total bigint := 0;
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
  elsif v_default=any(v_person_ids) then
    v_selected:=v_default;
  else
    v_selected:=v_person_ids[1];
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('person_id',p.id,'full_name',p.full_name,'profile_slug',w.profile_slug,'onboarding_status',w.onboarding_status,'active',w.active) order by case when p.id=v_default then 0 else 1 end,p.full_name),'[]'::jsonb)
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

  -- Reviewed jobs only: a fit score and a non-shadow status, as the Jobs view requires.
  select coalesce(jsonb_agg(to_jsonb(r) order by r.discovered_at desc),'[]'::jsonb)
    into v_jobs
  from (
    select j.id,j.company,j.title,j.location,j.url,j.posted_at,j.source_posted_at,j.discovered_at,j.status,j.fit_score,j.freshness_status
    from career.job_posting j
    where j.person_id=v_selected
      and j.fit_score is not null
      and coalesce(lower(j.status),'') not like 'shadow%'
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

  select count(*) into v_applications_total
  from career.application a
  where a.person_id=v_selected
    and (
      a.applied_at is not null
      or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
    );

  select coalesce(jsonb_agg(r.item order by r.sort_at desc),'[]'::jsonb)
    into v_applications
  from (
    select coalesce(a.applied_at,a.updated_at) sort_at,
      jsonb_build_object(
        'id',a.id,
        'status',a.status,
        'applied_at',a.applied_at,
        'updated_at',a.updated_at,
        'source_channel',a.source_channel,
        'job',case when j.id is null then null else jsonb_build_object('id',j.id,'company',j.company,'title',j.title,'url',j.url) end
      ) item
    from career.application a
    left join career.job_posting j on j.id=a.job_id and j.person_id=v_selected
    where a.person_id=v_selected
      and (
        a.applied_at is not null
        or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')
      )
    order by coalesce(a.applied_at,a.updated_at) desc,a.id
    limit 100
  ) r;

  select count(*) into v_gaps_total
  from career.search_gap where person_id=v_selected and status<>'resolved';

  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb)
    into v_gaps
  from (
    select gap_type,subject,description,status,created_at
    from career.search_gap where person_id=v_selected and status<>'resolved' order by created_at desc,id limit 50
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
    'recent_strategy_changes',v_changes,
    'section_totals',jsonb_build_object('applications',v_applications_total,'open_gaps',v_gaps_total)
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION career.applygo_dashboard_sourcing_stats(p_person_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_summary jsonb := '{}'::jsonb;
  v_provider jsonb := '[]'::jsonb;
  v_funnel_totals jsonb := '{}'::jsonb;
  v_funnel_daily jsonb := '[]'::jsonb;
  v_histogram jsonb := '[]'::jsonb;
  v_companies jsonb := '[]'::jsonb;
  v_sources jsonb := '[]'::jsonb;
  v_tz text := career.person_timezone(p_person_id);
begin
  with watched as (
    select w.company_id,c.canonical_name
    from career.person_company_watch w
    join career.company c on c.id=w.company_id and c.active=true
    where w.person_id=p_person_id and w.active=true
  ), coverage as (
    select w.company_id,
           exists(select 1 from career.company_job_source s where s.company_id=w.company_id and s.active=true) as any_source,
           exists(select 1 from career.company_job_source s where s.company_id=w.company_id and s.active=true and coalesce(lower(s.retrieval_mode),'')='public_api') as deterministic
    from watched w
  ), src as (
    select s.* from career.company_job_source s join watched w on w.company_id=s.company_id where s.active=true
  ), jobs7 as (
    select count(*)::bigint as surfaced
    from career.job_posting j
    where j.person_id=p_person_id
      and coalesce(j.first_seen_at,j.discovered_at)>=now()-interval '7 days'
      and j.fit_score is not null
      and coalesce(lower(j.status),'') not like 'shadow%'
  )
  select jsonb_build_object(
    'watched_companies',(select count(*) from watched),
    'companies_with_any_source',(select count(*) from coverage where any_source),
    'companies_with_deterministic_source',(select count(*) from coverage where deterministic),
    'companies_web_or_page_only',(select count(*) from coverage where any_source and not deterministic),
    'companies_without_source',(select count(*) from coverage where not any_source),
    'active_sources',(select count(*) from src),
    'deterministic_sources',(select count(*) from src where coalesce(lower(retrieval_mode),'')='public_api'),
    'sources_success_24h',(select count(*) from src where last_success_at>=now()-interval '24 hours'),
    'sources_success_7d',(select count(*) from src where last_success_at>=now()-interval '7 days'),
    'sources_with_error',(select count(*) from src where nullif(btrim(coalesce(last_error,'')),'') is not null),
    'active_ats_jobs',(select count(*) from career.ats_job_snapshot a join watched w on w.company_id=a.company_id where a.active=true),
    'new_ats_jobs_7d',(select count(*) from career.ats_job_snapshot a join watched w on w.company_id=a.company_id where a.first_seen_at>=now()-interval '7 days'),
    'surfaced_jobs_7d',(select surfaced from jobs7),
    'effective_deterministic_coverage_pct',round(100.0*(select count(*) from coverage where deterministic)/nullif((select count(*) from watched),0),1),
    'window_days',7
  ) into v_summary;

  with watched as (
    select w.company_id from career.person_company_watch w join career.company c on c.id=w.company_id and c.active=true where w.person_id=p_person_id and w.active=true
  ), src as (
    select s.* from career.company_job_source s join watched w on w.company_id=s.company_id where s.active=true
  ), snap as (
    select a.job_source_id,
           count(*) filter(where a.active)::bigint active_jobs,
           count(*) filter(where a.first_seen_at>=now()-interval '7 days')::bigint new_jobs_7d,
           count(*) filter(where a.last_seen_at>=now()-interval '7 days')::bigint seen_jobs_7d
    from career.ats_job_snapshot a
    group by a.job_source_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'provider',provider_key,
      'retrieval_mode',retrieval_mode,
      'active_sources',active_sources,
      'watched_companies',watched_companies,
      'success_24h',success_24h,
      'success_7d',success_7d,
      'with_error',with_error,
      'active_jobs',active_jobs,
      'new_jobs_7d',new_jobs_7d,
      'seen_jobs_7d',seen_jobs_7d
    ) order by case when retrieval_mode='public_api' then 0 else 1 end, active_sources desc,provider_key),'[]'::jsonb)
  into v_provider
  from (
    select coalesce(s.provider_key,'unknown') provider_key,
           coalesce(s.retrieval_mode,'unknown') retrieval_mode,
           count(*)::bigint active_sources,
           count(distinct s.company_id)::bigint watched_companies,
           count(*) filter(where s.last_success_at>=now()-interval '24 hours')::bigint success_24h,
           count(*) filter(where s.last_success_at>=now()-interval '7 days')::bigint success_7d,
           count(*) filter(where nullif(btrim(coalesce(s.last_error,'')),'') is not null)::bigint with_error,
           coalesce(sum(sn.active_jobs),0)::bigint active_jobs,
           coalesce(sum(sn.new_jobs_7d),0)::bigint new_jobs_7d,
           coalesce(sum(sn.seen_jobs_7d),0)::bigint seen_jobs_7d
    from src s left join snap sn on sn.job_source_id=s.id
    group by coalesce(s.provider_key,'unknown'),coalesce(s.retrieval_mode,'unknown')
  ) q;

  with stage as (
    select case lower(m.stage) when 'retrieve' then 'retrieved' when 'recommend' then 'recommended' else lower(m.stage) end stage,
           sum(m.candidate_count)::bigint n
    from career.search_funnel_metric m
    join career.search_run r on r.id=m.run_id
    where r.person_id=p_person_id and r.started_at>=now()-interval '7 days'
    group by 1
  )
  select jsonb_build_object(
    'retrieved',coalesce((select n from stage where stage='retrieved'),0),
    'hard_filter',coalesce((select n from stage where stage='hard_filter'),0),
    'light_screen',coalesce((select n from stage where stage='light_screen'),0),
    'deep_review',coalesce((select n from stage where stage='deep_review'),0),
    'official_verify',coalesce((select n from stage where stage='official_verify'),0),
    'recommended',coalesce((select n from stage where stage='recommended'),0)
  ) into v_funnel_totals;

  with days as (
    select generate_series((timezone(v_tz,now())::date-6),(timezone(v_tz,now())::date),interval '1 day')::date d
  ), raw as (
    select timezone(v_tz,r.started_at)::date d,
           case lower(m.stage) when 'retrieve' then 'retrieved' when 'recommend' then 'recommended' else lower(m.stage) end stage,
           sum(m.candidate_count)::bigint n
    from career.search_funnel_metric m
    join career.search_run r on r.id=m.run_id
    where r.person_id=p_person_id and r.started_at>=now()-interval '7 days'
    group by 1,2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'date',d.d,
    'retrieved',coalesce((select n from raw where raw.d=d.d and stage='retrieved'),0),
    'hard_filter',coalesce((select n from raw where raw.d=d.d and stage='hard_filter'),0),
    'light_screen',coalesce((select n from raw where raw.d=d.d and stage='light_screen'),0),
    'deep_review',coalesce((select n from raw where raw.d=d.d and stage='deep_review'),0),
    'official_verify',coalesce((select n from raw where raw.d=d.d and stage='official_verify'),0),
    'recommended',coalesce((select n from raw where raw.d=d.d and stage='recommended'),0)
  ) order by d.d),'[]'::jsonb) into v_funnel_daily from days d;

  with watched as (
    select w.company_id,c.canonical_name
    from career.person_company_watch w join career.company c on c.id=w.company_id and c.active=true
    where w.person_id=p_person_id and w.active=true
  ), best_source as (
    select w.company_id,s.id source_id,s.provider_key,s.retrieval_mode,s.public_jobs_url,s.last_success_at,s.last_verified_at,s.last_error
    from watched w
    left join lateral (
      select x.* from career.company_job_source x
      where x.company_id=w.company_id and x.active=true
      order by case when coalesce(lower(x.retrieval_mode),'')='public_api' then 0 else 1 end,
               x.last_success_at desc nulls last,x.priority desc,x.updated_at desc
      limit 1
    ) s on true
  ), ats as (
    select a.company_id,
      count(*) filter(where a.last_seen_at>=now()-interval '7 days')::bigint ats_seen_7d,
      count(*) filter(where a.first_seen_at>=now()-interval '7 days')::bigint ats_new_7d,
      count(*) filter(where a.active)::bigint ats_active
    from career.ats_job_snapshot a join watched w on w.company_id=a.company_id group by a.company_id
  ), jp as (
    select j.company_id,
      count(*) filter(where coalesce(j.first_seen_at,j.discovered_at)>=now()-interval '7 days')::bigint ingested_7d,
      count(*) filter(where coalesce(j.first_seen_at,j.discovered_at)>=now()-interval '7 days' and j.fit_score is not null)::bigint rated_7d,
      count(*) filter(where coalesce(j.first_seen_at,j.discovered_at)>=now()-interval '7 days' and j.fit_score is not null and coalesce(lower(j.status),'') not like 'shadow%')::bigint surfaced_7d
    from career.job_posting j where j.person_id=p_person_id group by j.company_id
  ), dr as (
    select j.company_id,count(*) filter(where d.decision='selected')::bigint deep_selected_7d
    from career.search_candidate_decision d join career.job_posting j on j.id=d.job_posting_id and j.person_id=p_person_id
    where d.created_at>=now()-interval '7 days' group by j.company_id
  ), ap as (
    select j.company_id,count(*)::bigint applied_7d
    from career.application a join career.job_posting j on j.id=a.job_id and j.person_id=p_person_id
    where a.person_id=p_person_id and a.applied_at>=now()-interval '7 days' group by j.company_id
  ), rows as (
    select w.company_id,w.canonical_name company,
      bs.provider_key provider,bs.retrieval_mode,bs.public_jobs_url,bs.last_success_at,bs.last_verified_at,
      left(bs.last_error,240) last_error,
      coalesce(a.ats_seen_7d,0)::bigint ats_seen_7d,coalesce(a.ats_new_7d,0)::bigint ats_new_7d,coalesce(a.ats_active,0)::bigint ats_active,
      coalesce(j.ingested_7d,0)::bigint ingested_7d,coalesce(d.deep_selected_7d,0)::bigint deep_selected_7d,
      coalesce(j.rated_7d,0)::bigint rated_7d,coalesce(j.surfaced_7d,0)::bigint surfaced_7d,coalesce(ap.applied_7d,0)::bigint applied_7d,
      case when bs.source_id is null then 'no_source'
           when coalesce(lower(bs.retrieval_mode),'')='public_api' and bs.last_success_at>=now()-interval '24 hours' then 'healthy'
           when coalesce(lower(bs.retrieval_mode),'')='public_api' and bs.last_success_at>=now()-interval '7 days' then 'stale'
           when coalesce(lower(bs.retrieval_mode),'')='public_api' then 'broken_or_unverified'
           else 'non_deterministic' end source_health
    from watched w
    left join best_source bs on bs.company_id=w.company_id
    left join ats a on a.company_id=w.company_id
    left join jp j on j.company_id=w.company_id
    left join dr d on d.company_id=w.company_id
    left join ap on ap.company_id=w.company_id
  )
  select coalesce(jsonb_agg(to_jsonb(rows) order by surfaced_7d desc,ats_new_7d desc,ats_seen_7d desc,company),'[]'::jsonb)
    into v_companies from rows;

  with c as (
    select coalesce((x->>'ats_new_7d')::int,0) n from jsonb_array_elements(v_companies) x
  ), bins(label,ord,lo,hi) as (
    values ('0',1,0,0),('1',2,1,1),('2–4',3,2,4),('5–9',4,5,9),('10–24',5,10,24),('25+',6,25,2147483647)
  ), counts as (
    select b.label,b.ord,count(c.n)::bigint companies
    from bins b left join c on c.n between b.lo and b.hi
    group by b.label,b.ord
  )
  select coalesce(jsonb_agg(jsonb_build_object('label',label,'companies',companies) order by ord),'[]'::jsonb)
    into v_histogram from counts;

  with watched as (
    select w.company_id,c.canonical_name company
    from career.person_company_watch w join career.company c on c.id=w.company_id and c.active=true
    where w.person_id=p_person_id and w.active=true
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'company',w.company,
      'provider',s.provider_key,
      'retrieval_mode',s.retrieval_mode,
      'active',s.active,
      'public_jobs_url',s.public_jobs_url,
      'discovery_method',s.discovery_method,
      'created_at',s.created_at,
      'updated_at',s.updated_at,
      'last_verified_at',s.last_verified_at,
      'last_success_at',s.last_success_at,
      'last_error',left(s.last_error,240)
    ) order by w.company,s.active desc,s.updated_at desc),'[]'::jsonb)
  into v_sources
  from watched w join career.company_job_source s on s.company_id=w.company_id;

  return jsonb_build_object(
    'summary',v_summary,
    'provider_breakdown',v_provider,
    'funnel_7d',jsonb_build_object('totals',v_funnel_totals,'daily',v_funnel_daily),
    'company_histogram_7d',v_histogram,
    'companies_7d',v_companies,
    'source_log',v_sources,
    'definitions',jsonb_build_object(
      'ats_seen_7d','Distinct ATS snapshot jobs seen during the last 7 days; this is inventory activity, not only newly posted jobs.',
      'ats_new_7d','ATS snapshot jobs first seen during the last 7 days.',
      'ingested_7d','Person-scoped ApplyGo job rows first seen/discovered during the last 7 days.',
      'deep_selected_7d','Candidates selected for deep review in search_candidate_decision during the last 7 days.',
      'rated_7d','Newly ingested jobs with a fit score.',
      'surfaced_7d','Newly ingested rated jobs whose status is not a shadow state.',
      'funnel_7d','Search-run throughput telemetry. Counts can include the same job across separate runs.'
    )
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION career.log_applygo_watchdog_reenable(p_task_title text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'career', 'pg_temp'
AS $function$
declare
  v_id bigint;
  v_person text := career.default_person_id();
begin
  if p_task_title not in (
    'ApplyGo Exploit Search :00',
    'ApplyGo Explore Search :10',
    'ApplyGo ATS Coverage A :20',
    'ApplyGo System Repair :30'
  ) then
    raise exception 'non-canonical ApplyGo task title: %', p_task_title using errcode = '22023';
  end if;
  if v_person is null then
    raise exception 'no default person: set career.meta default_person_id' using errcode = '22023';
  end if;

  insert into career.change_log(
    person_id, entity_type, change_type, summary, source_context
  ) values (
    v_person,
    'automation',
    'reenabled',
    p_task_title || ' re-enabled by reliability watchdog',
    'ApplyGo Reliability Watchdog :40'
  ) returning id into v_id;

  return v_id;
end;
$function$
;

-- Least privilege, as for the other dashboard functions: no PUBLIC or Supabase
-- browser-role access to the new helpers; the runtime roles may call them (the
-- dashboard API calls applygo_dashboard_sourcing_stats as the runtime role).
revoke all on function career.default_person_id() from public;
revoke all on function career.person_timezone(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function career.default_person_id(), career.person_timezone(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function career.default_person_id(), career.person_timezone(text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function career.default_person_id(), career.person_timezone(text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function career.default_person_id(), career.person_timezone(text) to applygo_runtime';
  end if;
end;
$$;
