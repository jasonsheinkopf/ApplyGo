-- Issue #1276: keep the dashboard snapshot RPC small as sweeps add jobs.
--
-- recent_jobs: the device wrapper only ever shows rated, non-shadow jobs, but the
-- inner query aggregated every non-passed job (including ~12.6k unrated
-- shadow_candidate sweep rows) into jsonb first. The filter now runs in the inner
-- query, so swept shadow candidates never enter the snapshot.
--
-- Large sections are bounded. The snapshot keeps its keys and row shapes, returns
-- the newest rows of each list and reports full counts in section_totals. Complete
-- lists are served page by page through the dashboard API views.
--
-- Applies identically to supabase/migrations/20261009000000_dashboard_snapshot_reviewed_jobs.sql.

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
  v_sourcing jsonb;
  v_ledger_limit int := 25;
begin
  select d.id into v_device_id
  from career.dashboard_device d
  where d.credential_hash = p_device_hash and d.active = true;
  if v_device_id is null then return null; end if;

  update career.dashboard_device set last_seen_at=now() where id=v_device_id;
  v_snapshot := public.applygo_dashboard_snapshot(p_device_hash,p_person_id);
  if v_snapshot is null then return null; end if;
  v_person_id := v_snapshot->>'selected_person_id';

  -- The inner snapshot already excludes unrated and shadow jobs; the same filter
  -- stays here so the visible set never depends on the inner definition alone.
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

  -- The per-company and per-source ledgers grow with the watch list; keep the
  -- first rows in their canonical order and report the full counts.
  v_sourcing := career.applygo_dashboard_sourcing_stats(v_person_id);
  v_snapshot := jsonb_set(v_snapshot,'{section_totals}',
    coalesce(v_snapshot->'section_totals','{}'::jsonb) || jsonb_build_object(
      'recent_jobs',jsonb_array_length(v_jobs),
      'companies_7d',coalesce(jsonb_array_length(v_sourcing->'companies_7d'),0),
      'source_log',coalesce(jsonb_array_length(v_sourcing->'source_log'),0)
    ),true);
  if v_sourcing is not null then
    v_sourcing := v_sourcing || jsonb_build_object(
      'companies_7d',coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(v_sourcing->'companies_7d') with ordinality t(e,n) where n<=v_ledger_limit),'[]'::jsonb),
      'source_log',coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(v_sourcing->'source_log') with ordinality t(e,n) where n<=v_ledger_limit),'[]'::jsonb)
    );
  end if;

  v_snapshot := jsonb_set(v_snapshot,'{recent_jobs}',v_jobs,true);
  v_snapshot := v_snapshot || jsonb_build_object(
    'stats',public.applygo_dashboard_pipeline_stats(v_person_id),
    'company_stats',public.applygo_dashboard_company_stats(v_person_id),
    'sourcing',v_sourcing,
    'search_status',career.applygo_dashboard_search_status(v_person_id)
  );
  return v_snapshot;
end;
$function$
;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_snapshot"(p_token_hash text, p_person_id text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public."applygo_dashboard_snapshot_for_device"(p_device_hash text, p_person_id text) FROM PUBLIC;
