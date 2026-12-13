-- Live production schema captured 2026-10-07 for issue #1255.
-- Apply once using the checksum ledger. No production row data is included.
SET check_function_bodies = false;

CREATE OR REPLACE FUNCTION career.apply_identity_recovery(p_person_id text, p_job_source_id uuid, p_expected_plan_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_plan jsonb;
  v_batch uuid := gen_random_uuid();
  v_action jsonb;
  v_job uuid;
  v_before jsonb;
  v_payload jsonb;
  v_last_seen timestamptz;
  v_restored int := 0;
  v_created int := 0;
begin
  -- Lock the source and the person's jobs on it before planning, so the plan,
  -- its hash and the recorded pre-apply state describe the rows actually changed.
  -- Lock everything the plan reads before planning: the source, its company
  -- (canonical name), the person's jobs on it and the provider snapshots. A
  -- concurrent hydration update either committed before these locks (the plan
  -- then differs and an old hash is refused) or waits until this transaction ends.
  perform 1 from career.company_job_source where id = p_job_source_id for update;
  perform 1 from career.company c join career.company_job_source cs on cs.company_id = c.id where cs.id = p_job_source_id for share of c;
  perform 1 from career.job_posting where person_id = p_person_id and job_source_id = p_job_source_id for update;
  perform 1 from career.ats_job_snapshot where job_source_id = p_job_source_id for share;
  v_plan := career.plan_identity_recovery(p_person_id, p_job_source_id);
  if v_plan->>'plan_hash' is distinct from p_expected_plan_hash then
    raise exception 'identity_recovery_plan_changed: expected %, current %', p_expected_plan_hash, v_plan->>'plan_hash'
      using errcode = 'P0001';
  end if;
  if jsonb_array_length(v_plan->'actions') = 0 then
    return jsonb_build_object('batch_id', null, 'restored', 0, 'created', 0, 'noop', true, 'plan_hash', v_plan->>'plan_hash');
  end if;
  for v_action in select * from jsonb_array_elements(v_plan->'actions') loop
    if v_action->>'action' = 'restore_anchor_content' then
      v_job := (v_action->>'job_id')::uuid;
      perform career.identity_recovery_lock_job(v_job);
      v_before := career.identity_recovery_row_state(v_job);
      update career.job_posting j
         set title = v_action->'after'->>'title',
             location = v_action->'after'->>'location',
             url = v_action->'after'->>'url',
             description = null,
             description_snapshot = (coalesce(j.description_snapshot,'{}'::jsonb) - '_ats_content_hash')
               || jsonb_build_object('_ats_pending_review', true,
                    '_identity_recovery', jsonb_build_object('batch_id', v_batch, 'action', 'restore_anchor_content'))
       where j.id = v_job and j.person_id = p_person_id;
      v_restored := v_restored + 1;
    else
      v_before := '{}'::jsonb;
      -- Create exactly the reviewed payload. Under the snapshot lock it cannot
      -- differ from the current snapshot; check anyway and fail closed.
      v_payload := v_action->'snapshot';
      if v_payload is null or career.identity_recovery_snapshot_payload((v_action->>'snapshot_id')::uuid) is distinct from v_payload then
        raise exception 'identity_recovery_plan_changed: snapshot % differs from the reviewed plan', v_action->>'snapshot_id'
          using errcode = 'P0001';
      end if;
      select last_seen_at into v_last_seen from career.ats_job_snapshot where id = (v_action->>'snapshot_id')::uuid;
      insert into career.job_posting(person_id, company, title, location, url, source, description_snapshot, status,
                                     company_id, job_source_id, external_job_id, job_identity_key,
                                     first_seen_at, last_seen_at, posted_at, source_posted_at, source_updated_at,
                                     discovered_via, freshness_status)
      values (p_person_id, v_payload->>'company', v_payload->>'title', v_payload->>'location', v_payload->>'url', v_payload->>'provider_key',
              jsonb_build_object('_ats_pending_review', true,
                '_identity_recovery', jsonb_build_object('batch_id', v_batch, 'action', 'create_sibling', 'snapshot_id', v_payload->>'snapshot_id')),
              'shadow_candidate', (v_payload->>'company_id')::uuid, p_job_source_id, v_payload->>'external_job_id', v_payload->>'job_identity_key',
              (v_payload->>'first_seen_at')::timestamp at time zone 'UTC', v_last_seen,
              (v_payload->>'source_posted_at')::timestamp at time zone 'UTC', (v_payload->>'source_posted_at')::timestamp at time zone 'UTC',
              (v_payload->>'source_updated_at')::timestamp at time zone 'UTC',
              'identity_recovery', 'unknown')
      returning id into v_job;
      v_created := v_created + 1;
    end if;
    -- The post-apply state is read back from the row itself, so trigger-derived
    -- columns are part of what rollback later requires to be unchanged.
    insert into career.identity_recovery_action(batch_id, person_id, job_source_id, action, job_id, external_job_id,
                                                before_values, after_values, user_state_at_apply, planned, plan_hash)
    values (v_batch, p_person_id, p_job_source_id, v_action->>'action', v_job, v_action->>'external_job_id',
            v_before, career.identity_recovery_row_state(v_job), career.identity_recovery_user_state(v_job),
            v_action, v_plan->>'plan_hash');
  end loop;

  insert into career.change_log(person_id, entity_type, entity_id, change_type, summary, source_context)
  values (p_person_id, 'identity_recovery_batch', v_batch::text, 'identity_recovery_apply',
          format('Identity recovery for source %s: restored %s collapsed jobs, created %s sibling postings. Reversible with rollback_identity_recovery.', p_job_source_id, v_restored, v_created),
          v_plan->>'plan_hash');

  return jsonb_build_object('batch_id', v_batch, 'restored', v_restored, 'created', v_created, 'noop', false, 'plan_hash', v_plan->>'plan_hash');
end;
$function$
;

CREATE OR REPLACE FUNCTION career.assign_search_run_sources(p_run_id uuid, p_api_provider_keys text[], p_api_batch_size integer DEFAULT 12, p_manual_batch_size integer DEFAULT 12, p_manual_min_priority integer DEFAULT 80)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_run career.search_run%rowtype;
  v_api_limit integer := case when p_api_batch_size = 0 then null else greatest(1, least(coalesce(p_api_batch_size,12), 50)) end;
  v_manual_limit integer := greatest(0, least(coalesce(p_manual_batch_size,12), 50));
  v_min_priority integer := greatest(0, least(coalesce(p_manual_min_priority,80), 100));
  v_api jsonb;
  v_manual jsonb;
  v_assignment jsonb;
begin
  select * into v_run from career.search_run where id = p_run_id for update;
  if not found then
    raise exception 'search_run % not found', p_run_id using errcode = 'P0002';
  end if;

  -- Idempotent: an existing assignment is the run's scope forever.
  if v_run.summary ? 'source_assignment' then
    return v_run.summary->'source_assignment';
  end if;

  if v_run.status <> 'running' then
    raise exception 'search_run % is closed; source assignment is only created at run start', p_run_id
      using errcode = 'P0001';
  end if;

  -- ATS lane: the person's supported public_api sources, stalest prior attempt
  -- by this person first. Other people's runs never influence the order.
  with candidates as (
    select distinct on (s.id)
      s.id as source_id,
      c.canonical_name as company,
      s.priority,
      w.priority as watch_priority,
      (
        select max(m.created_at)
        from career.search_run_method m
        join career.search_run prior_run on prior_run.id = m.run_id
        where m.company_job_source_id = s.id
          and prior_run.person_id = v_run.person_id
          and prior_run.id <> v_run.id
          and m.created_at < v_run.started_at
      ) as prior_attempt_at
    from career.person_company_watch w
    join career.company c on c.id = w.company_id and c.active
    join career.company_job_source s on s.company_id = c.id
    where w.person_id = v_run.person_id
      and w.active
      and w.created_at <= v_run.started_at
      and s.active
      and s.created_at <= v_run.started_at
      and s.retrieval_mode = 'public_api'
      and s.provider_key = any(coalesce(p_api_provider_keys, array[]::text[]))
    order by s.id, w.priority desc nulls last
  ), picked as (
    select * from candidates
    order by prior_attempt_at asc nulls first, priority desc, watch_priority desc nulls last, company asc, source_id asc
    limit v_api_limit
  )
  select coalesce(jsonb_agg(source_id::text order by prior_attempt_at asc nulls first, priority desc, watch_priority desc nulls last, company asc, source_id asc), '[]'::jsonb)
  into v_api
  from picked;

  -- Manual lane: the existing bounded official_page rotation, now frozen too.
  with candidates as (
    select distinct on (s.id)
      s.id as source_id,
      c.canonical_name as company,
      s.priority,
      w.priority as watch_priority,
      (
        select max(m.created_at)
        from career.search_run_method m
        join career.search_run prior_run on prior_run.id = m.run_id
        where m.company_job_source_id = s.id
          and prior_run.person_id = v_run.person_id
          and prior_run.id <> v_run.id
          and m.created_at < v_run.started_at
      ) as prior_attempt_at
    from career.person_company_watch w
    join career.company c on c.id = w.company_id and c.active
    join career.company_job_source s on s.company_id = c.id
    where w.person_id = v_run.person_id
      and w.active
      and w.created_at <= v_run.started_at
      and s.active
      and s.created_at <= v_run.started_at
      and s.retrieval_mode = 'official_page'
      and s.priority >= v_min_priority
    order by s.id, w.priority desc nulls last
  ), picked as (
    select * from candidates
    order by prior_attempt_at asc nulls first, priority desc, watch_priority desc nulls last, company asc, source_id asc
    limit v_manual_limit
  )
  select coalesce(jsonb_agg(source_id::text order by prior_attempt_at asc nulls first, priority desc, watch_priority desc nulls last, company asc, source_id asc), '[]'::jsonb)
  into v_manual
  from picked;

  v_assignment := jsonb_build_object(
    'contract', 'frozen_run_assignment_v1',
    'assigned_at', now(),
    'api_scope', case when p_api_batch_size = 0 then 'full_watchlist' else 'bounded_rotation' end,
    'api_batch_size', jsonb_array_length(v_api),
    'ingest_call_max_sources', 8,
    'api_source_ids', v_api,
    'manual_source_ids', v_manual,
    'manual_min_priority', v_min_priority
  );

  perform set_config('applygo.assigning_run_sources', p_run_id::text, true);
  update career.search_run
     set summary = summary || jsonb_build_object('source_assignment', v_assignment)
   where id = p_run_id;
  perform set_config('applygo.assigning_run_sources', '', true);

  return v_assignment;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.build_context(p_person_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public'
AS $function$
select jsonb_build_object(
  'person', (select to_jsonb(p) - 'created_at' - 'updated_at' from career.person p where p.id=p_person_id),
  'education', coalesce((select jsonb_agg(to_jsonb(e) - 'created_at' - 'updated_at' order by e.start_date) from career.education e where e.person_id=p_person_id),'[]'::jsonb),
  'experience', coalesce((select jsonb_agg(to_jsonb(e) - 'created_at' - 'updated_at' order by e.start_date) from career.experience e where e.person_id=p_person_id),'[]'::jsonb),
  'projects', coalesce((select jsonb_agg(to_jsonb(pj) - 'created_at' - 'updated_at' order by pj.name) from career.project pj where pj.person_id=p_person_id),'[]'::jsonb),
  'publications', coalesce((select jsonb_agg(to_jsonb(pub) - 'created_at' - 'updated_at') from career.publication pub where pub.person_id=p_person_id),'[]'::jsonb),
  'claims', coalesce((select jsonb_agg(to_jsonb(c) - 'created_at' - 'updated_at') from career.claim c where c.person_id=p_person_id and c.status='active'),'[]'::jsonb),
  'metrics', coalesce((select jsonb_agg(to_jsonb(m) - 'created_at') from career.metric m where m.person_id=p_person_id),'[]'::jsonb),
  'skills', coalesce((select jsonb_agg(to_jsonb(s) - 'first_added_at' - 'last_used_at') from career.skill s where s.person_id=p_person_id),'[]'::jsonb),
  'patterns', coalesce((select jsonb_agg(to_jsonb(pa)) from career.pattern pa where pa.person_id=p_person_id),'[]'::jsonb),
  'interview_stories', coalesce((select jsonb_agg(to_jsonb(i)) from career.interview_story i where i.person_id=p_person_id),'[]'::jsonb),
  'resume_assets', coalesce((select jsonb_agg(to_jsonb(a)) from career.resume_asset a where a.person_id=p_person_id),'[]'::jsonb),
  'fact_issues', coalesce((select jsonb_agg(to_jsonb(f) - 'updated_at') from career.fact_issue f where f.person_id=p_person_id),'[]'::jsonb)
);
$function$
;

CREATE OR REPLACE FUNCTION career.build_context_text(p_person_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public'
AS $function$
select jsonb_pretty(career.build_context(p_person_id));
$function$
;

CREATE OR REPLACE FUNCTION career.canonical_job_url(p_url text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
with u as (
  select trim(coalesce(p_url,'')) as v
), parts as (
  select
    lower(regexp_replace(split_part(v,'?',1), '/+$', '')) as base,
    -- A fragment after the query is an in-page anchor, not identity.
    split_part(case when position('?' in v) > 0 then substr(v, position('?' in v) + 1) else '' end, '#', 1) as q
  from u
), kept as (
  select lower(p) as p
  from parts, unnest(string_to_array(q, '&')) p
  where p <> ''
    and lower(split_part(p, '=', 1)) !~ '^(utm_[a-z0-9_]*|gh_src|lever-source|lever-origin|fbclid|gclid|msclkid|mc_cid|mc_eid|trk|trackingid|refid|_hsenc|_hsmi)$'
)
select nullif(
  (select base from parts) || coalesce('?' || (select string_agg(p, '&' order by p) from kept), ''),
  ''
);
$function$
;

CREATE OR REPLACE FUNCTION career.compute_job_identity_key(p_company text, p_title text, p_location text, p_external_job_id text, p_url text, p_job_source_id uuid)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
select md5(
  case
    when nullif(trim(p_external_job_id),'') is not null then
      'external|' || coalesce(p_job_source_id::text,'nosource') || '|' || lower(trim(p_external_job_id))
    when nullif(trim(p_url),'') is not null then
      'url|' || career.canonical_job_url(p_url)
    else
      'fallback|' || lower(trim(coalesce(p_company,''))) || '|' || lower(trim(coalesce(p_title,''))) || '|' || lower(trim(coalesce(p_location,'')))
  end
);
$function$
;

CREATE OR REPLACE FUNCTION career.compute_job_locale_mirror_fingerprint(p_company_id uuid, p_company text, p_title text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select case
    when nullif(trim(coalesce(p_title,'')),'') is null then null
    else md5(
      'locale_mirror_family|' ||
      coalesce(p_company_id::text, lower(trim(regexp_replace(trim(coalesce(p_company,'')), '[^a-z0-9]+', ' ', 'gi')))) || '|' ||
      lower(trim(regexp_replace(trim(coalesce(p_title,'')), '[^a-z0-9]+', ' ', 'gi')))
    )
  end;
$function$
;

CREATE OR REPLACE FUNCTION career.compute_job_repost_fingerprint(p_company_id uuid, p_company text, p_title text, p_location text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select case
    when nullif(trim(coalesce(p_title,'')),'') is null then null
    else md5(
      'repost_family|' ||
      coalesce(p_company_id::text, lower(regexp_replace(trim(coalesce(p_company,'')), '[^a-z0-9]+', ' ', 'gi'))) || '|' ||
      lower(trim(regexp_replace(trim(coalesce(p_title,'')), '[^a-z0-9]+', ' ', 'gi'))) || '|' ||
      lower(trim(regexp_replace(trim(coalesce(p_location,'')), '[^a-z0-9]+', ' ', 'gi')))
    )
  end;
$function$
;

CREATE OR REPLACE FUNCTION career.dashboard_job_link_verified(p_job_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select case
    when j.id is null or nullif(btrim(j.url),'') is null then false
    when j.url ~* '/careers/?([?#].*)?$' then false
    when j.url ~* '/jobs/?([?#].*)?$' then false
    when j.url ~* '/jobs/search/?([?#].*)?$' then false
    when j.url ~* 'linkedin\.com/(company/[^/]+/jobs|jobs/search)' then false
    when j.url ~* 'ziprecruiter\.com/Jobs/' then false
    when j.url ~* '^https?://[^/]+/?([?#].*)?$' then false
    when lower(coalesce(j.discovered_via,'')) in ('user_supplied','gmail','email','manual','chat')
      or lower(coalesce(j.source,'')) like 'user_supplied%'
      or lower(coalesce(j.source,'')) in ('user_submitted_lead','gmail','email','manual','chat')
    then career.manual_lead_dashboard_verified(j.id)
    else true
  end
  from career.job_posting j where j.id=p_job_id;
$function$
;

CREATE OR REPLACE FUNCTION career.enforce_completed_search_run_telemetry()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
begin
  if new.status='completed' then
    if tg_op='INSERT' or not career.search_run_telemetry_ready(new.id) then
      raise exception 'Cannot mark search_run % completed before method and required funnel telemetry are recorded; use running/partial until telemetry is complete.', new.id;
    end if;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.enforce_hard_filter_reason_taxonomy()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
begin
  if new.stage = 'hard_filter' and coalesce(new.reason_breakdown, '{}'::jsonb) ? 'role_content_mismatch' then
    raise exception 'role_content_mismatch is a LIGHT_SCREEN reason, not a HARD_FILTER reason. Use an explicit hard-policy reason only when an actual hard policy rule is violated.';
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.enqueue_worker_issue(p_fingerprint text, p_person_id text, p_issue_type text, p_subject text, p_description text, p_priority integer DEFAULT 50, p_source_worker text DEFAULT NULL::text, p_entity_type text DEFAULT NULL::text, p_entity_key text DEFAULT NULL::text, p_evidence jsonb DEFAULT '{}'::jsonb, p_requires_user_input boolean DEFAULT false, p_source_run_kind text DEFAULT NULL::text, p_source_run_id text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
begin
  insert into career.worker_issue(
    fingerprint, person_id, issue_type, subject, description, priority,
    source_worker, entity_type, entity_key, evidence, requires_user_input,
    source_run_kind, source_run_id
  ) values (
    p_fingerprint, p_person_id, p_issue_type, p_subject, p_description,
    greatest(0, least(100, coalesce(p_priority,50))), p_source_worker,
    p_entity_type, p_entity_key, coalesce(p_evidence,'{}'::jsonb),
    coalesce(p_requires_user_input,false), p_source_run_kind, p_source_run_id
  )
  on conflict (fingerprint) do update set
    person_id = coalesce(excluded.person_id, career.worker_issue.person_id),
    issue_type = excluded.issue_type,
    subject = excluded.subject,
    description = excluded.description,
    priority = greatest(career.worker_issue.priority, excluded.priority),
    source_worker = coalesce(excluded.source_worker, career.worker_issue.source_worker),
    entity_type = coalesce(excluded.entity_type, career.worker_issue.entity_type),
    entity_key = coalesce(excluded.entity_key, career.worker_issue.entity_key),
    evidence = career.worker_issue.evidence || excluded.evidence,
    requires_user_input = career.worker_issue.requires_user_input or excluded.requires_user_input,
    source_run_kind = coalesce(excluded.source_run_kind, career.worker_issue.source_run_kind),
    source_run_id = coalesce(excluded.source_run_id, career.worker_issue.source_run_id),
    status = case when career.worker_issue.status in ('resolved','wont_fix') then 'open' else career.worker_issue.status end,
    resolved_at = case when career.worker_issue.status in ('resolved','wont_fix') then null else career.worker_issue.resolved_at end,
    resolution = case when career.worker_issue.status in ('resolved','wont_fix') then null else career.worker_issue.resolution end,
    occurrence_count = career.worker_issue.occurrence_count + 1,
    last_seen_at = now(),
    updated_at = now()
  returning id into v_id;
  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.exchange_dashboard_pairing_code(p_code_hash text, p_device_hash text, p_device_label text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_code career.dashboard_pairing_code%rowtype;
  v_device_id uuid := gen_random_uuid();
  v_person_id text;
begin
  select * into v_code
  from career.dashboard_pairing_code
  where code_hash = p_code_hash
    and active = true
    and expires_at > now()
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_or_expired');
  end if;

  if p_device_hash is null or btrim(p_device_hash) = '' then
    raise exception 'device hash is required';
  end if;

  if exists (
    select 1
    from unnest(v_code.person_ids) x(person_id)
    left join career.person p on p.id = x.person_id
    where p.id is null
  ) then
    raise exception 'pairing code contains unknown person_id';
  end if;

  insert into career.dashboard_device(
    id, credential_hash, label, person_ids, role, active, pairing_code_id, metadata
  ) values (
    v_device_id, p_device_hash, nullif(btrim(p_device_label), ''),
    v_code.person_ids, v_code.role, true, v_code.id, coalesce(p_metadata, '{}'::jsonb)
  );

  foreach v_person_id in array v_code.person_ids loop
    insert into career.dashboard_access(
      person_id, email, role, active, token_hash, token_label
    ) values (
      v_person_id, null, v_code.role, true, p_device_hash,
      'device:' || v_device_id::text
    );
  end loop;

  update career.dashboard_pairing_code
     set use_count = use_count + 1,
         last_used_at = now()
   where id = v_code.id;

  return jsonb_build_object(
    'ok', true,
    'device_id', v_device_id,
    'person_ids', to_jsonb(v_code.person_ids),
    'role', v_code.role,
    'pairing_expires_at', v_code.expires_at
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION career.find_evidence_for_keyword(p_keyword text, p_person_id text DEFAULT NULL::text)
 RETURNS TABLE(skill text, claim_id text, statement text, evidence_strength text, claim_confidence text, resume_safe boolean, organization text, experience_title text, project_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public'
AS $function$
with matched_skills as (
  select distinct s.id
  from career.skill s
  left join career.skill_alias a on a.skill_id=s.id
  where s.person_id=p_person_id
    and (
      s.normalized_name = lower(trim(p_keyword))
      or a.normalized_alias = lower(trim(p_keyword))
      or s.normalized_name like '%' || lower(trim(p_keyword)) || '%'
      or a.normalized_alias like '%' || lower(trim(p_keyword)) || '%'
    )
)
select se.skill,se.claim_id,se.statement,se.evidence_strength,se.claim_confidence,se.resume_safe,se.organization,se.experience_title,se.project_name
from career.skill_evidence se
join matched_skills ms on ms.id=se.skill_id
order by case se.evidence_strength when 'direct' then 1 when 'strong' then 2 when 'contextual' then 3 else 4 end, se.claim_confidence, se.claim_id;
$function$
;

CREATE OR REPLACE FUNCTION career.freeze_search_run_source_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
begin
  if tg_op = 'INSERT' then
    -- Only assign_search_run_sources may create the scope.
    new.summary := coalesce(new.summary,'{}'::jsonb) - 'source_assignment';
    return new;
  end if;

  if old.summary ? 'source_assignment' then
    new.summary := jsonb_set(coalesce(new.summary,'{}'::jsonb), '{source_assignment}', old.summary->'source_assignment', true);
  elsif coalesce(new.summary,'{}'::jsonb) ? 'source_assignment'
        and coalesce(current_setting('applygo.assigning_run_sources', true),'') <> new.id::text then
    new.summary := new.summary - 'source_assignment';
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.get_keyword_map(p_person_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public'
AS $function$
select coalesce(jsonb_agg(
  jsonb_build_object(
    'skill', s.canonical_name,
    'category', s.category,
    'confidence', s.confidence,
    'aliases', coalesce((select jsonb_agg(a.alias order by a.alias) from career.skill_alias a where a.skill_id=s.id),'[]'::jsonb),
    'evidence', coalesce((select jsonb_agg(jsonb_build_object(
      'claim_id',c.id,'statement',c.statement,'strength',cs.evidence_strength,'resume_safe',c.resume_safe,
      'experience',e.organization,'project',p.name
    ) order by c.id)
    from career.claim_skill cs
    join career.claim c on c.id=cs.claim_id
    left join career.experience e on e.id=c.experience_id
    left join career.project p on p.id=c.project_id
    where cs.skill_id=s.id and c.status='active'),'[]'::jsonb)
  ) order by s.category,s.canonical_name
),'[]'::jsonb)
from career.skill s where s.person_id=p_person_id;
$function$
;

CREATE OR REPLACE FUNCTION career.get_applygo_reliability_attempts(p_limit integer DEFAULT 8)
 RETURNS TABLE(id uuid, worker_key text, started_at timestamp with time zone, completed_at timestamp with time zone, outcome text, notes text, evidence jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'career'
AS $function$
  select a.id, a.worker_key, a.started_at, a.completed_at, a.outcome, a.notes, a.evidence
  from career.worker_issue_attempt a
  join career.worker_issue wi on wi.id = a.issue_id
  where wi.fingerprint = 'shared:connector_reliability:scheduled-supabase-predispatch'
  order by a.started_at desc
  limit greatest(1, least(coalesce(p_limit, 8), 25))
$function$
;

CREATE OR REPLACE FUNCTION career.get_applygo_reliability_issue()
 RETURNS TABLE(id uuid, fingerprint text, issue_type text, subject text, priority integer, status text, occurrence_count integer, attempt_count integer, last_seen_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'career'
AS $function$
  select wi.id, wi.fingerprint, wi.issue_type, wi.subject, wi.priority, wi.status,
         wi.occurrence_count, wi.attempt_count, wi.last_seen_at, wi.updated_at
  from career.worker_issue wi
  where wi.fingerprint = 'shared:connector_reliability:scheduled-supabase-predispatch'
  limit 1
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_conflicts(p_current jsonb, p_after jsonb, p_user_now jsonb, p_user_at_apply jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select coalesce(jsonb_agg(reason order by ord), '[]'::jsonb) from (values
    (1, 'identity_changed', p_current->'person_id' is distinct from p_after->'person_id'
                         or p_current->'job_source_id' is distinct from p_after->'job_source_id'
                         or p_current->'external_job_id' is distinct from p_after->'external_job_id'
                         or p_current->'job_identity_key' is distinct from p_after->'job_identity_key'),
    (2, 'recovery_marker_changed', p_current->'description_snapshot'->'_identity_recovery' is distinct from p_after->'description_snapshot'->'_identity_recovery'),
    (3, 'status_changed', p_current->'status' is distinct from p_after->'status'),
    (4, 'review_state_changed', p_current->'description_snapshot'->'_ats_pending_review' is distinct from p_after->'description_snapshot'->'_ats_pending_review'
                             or p_current->'fit_score' is distinct from p_after->'fit_score'),
    (5, 'content_changed', p_current->'title' is distinct from p_after->'title'
                        or p_current->'location' is distinct from p_after->'location'
                        or p_current->'url' is distinct from p_after->'url'
                        or p_current->'description' is distinct from p_after->'description'
                        or p_current->'description_snapshot'->'_ats_content_hash' is distinct from p_after->'description_snapshot'->'_ats_content_hash'),
    (6, 'decisions_changed', p_user_now->'decisions' is distinct from p_user_at_apply->'decisions'),
    (7, 'user_state_changed', (p_user_now - 'decisions') is distinct from (p_user_at_apply - 'decisions')),
    (8, 'row_changed_since_apply', p_current is distinct from p_after)
  ) c(ord, reason, hit)
  where hit;
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_lock_job(p_job_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
begin
  perform 1 from career.job_posting where id = p_job_id for update;
  perform 1 from career.search_candidate_decision where job_posting_id = p_job_id for update;
  perform 1 from career.application where job_id = p_job_id for update;
  perform 1 from career.application_event where job_id = p_job_id for update;
  perform 1 from career.job_feedback where job_id = p_job_id for update;
  perform 1 from career.cover_letter where job_id = p_job_id for update;
  perform 1 from career.cover_letter_version where job_id = p_job_id for update;
  perform 1 from career.resume_version where job_id = p_job_id for update;
  perform 1 from career.computer_run where job_id = p_job_id for update;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_receipt_repeats(p_person_id text, p_job_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select coalesce(max(n), 0)::int from (
    select count(*) as n
    from career.mcp_operation o
    cross join lateral jsonb_array_elements(coalesce(o.result->'source_results','[]'::jsonb)) with ordinality sr(v, i)
    cross join lateral jsonb_array_elements_text(coalesce(sr.v->'candidate_ids','[]'::jsonb)) cid
    where o.person_id = p_person_id and o.tool = 'ingest_ats_sources' and cid = p_job_id::text
    group by o.request_id, sr.i
  ) per_fetch;
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_row_state(p_job_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select to_jsonb(j) - 'last_seen_at' from career.job_posting j where j.id = p_job_id;
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_snapshot_payload(p_snapshot_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'snapshot_id', sn.id, 'job_source_id', sn.job_source_id, 'company_id', sn.company_id,
    'company', c.canonical_name, 'provider_key', sn.provider_key, 'external_job_id', sn.external_job_id,
    'title', sn.title, 'location', sn.location, 'url', sn.url, 'active', sn.active,
    'first_seen_at', to_jsonb(sn.first_seen_at at time zone 'UTC'),
    'source_posted_at', to_jsonb(sn.source_posted_at at time zone 'UTC'),
    'source_updated_at', to_jsonb(sn.source_updated_at at time zone 'UTC'),
    'job_identity_key', career.compute_job_identity_key(c.canonical_name, sn.title, sn.location, sn.external_job_id, sn.url, sn.job_source_id))
  from career.ats_job_snapshot sn
  join career.company_job_source cs on cs.id = sn.job_source_id
  join career.company c on c.id = cs.company_id
  where sn.id = p_snapshot_id;
$function$
;

CREATE OR REPLACE FUNCTION career.identity_recovery_user_state(p_job_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'decisions', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.search_candidate_decision x where x.job_posting_id = p_job_id) t),
    'applications', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.application x where x.job_id = p_job_id) t),
    'application_events', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.application_event x where x.job_id = p_job_id) t),
    'feedback', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.job_feedback x where x.job_id = p_job_id) t),
    'cover_letters', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.cover_letter x where x.job_id = p_job_id) t),
    'cover_letter_versions', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.cover_letter_version x where x.job_id = p_job_id) t),
    'resumes', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.resume_version x where x.job_id = p_job_id) t),
    'automation_runs', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from (select md5(to_jsonb(x)::text) h from career.computer_run x where x.job_id = p_job_id) t));
$function$
;

CREATE OR REPLACE FUNCTION career.job_posting_set_repost_fingerprint()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  new_location_norm text;
begin
  new.repost_fingerprint := career.compute_job_repost_fingerprint(new.company_id,new.company,new.title,new.location);
  new.locale_mirror_fingerprint := career.compute_job_locale_mirror_fingerprint(new.company_id,new.company,new.title);
  new_location_norm := lower(trim(regexp_replace(trim(coalesce(new.location,'')), '[^a-z0-9]+', ' ', 'gi')));

  if new.repost_fingerprint is not null then
    new.repost_suspected := coalesce(new.repost_suspected,false) or exists (
      select 1
      from career.job_posting j
      where j.person_id = new.person_id
        and j.id is distinct from new.id
        and j.repost_fingerprint = new.repost_fingerprint
        and j.job_identity_key is distinct from new.job_identity_key
    );
  end if;

  if new.locale_mirror_fingerprint is not null then
    new.locale_mirror_suspected := coalesce(new.locale_mirror_suspected,false) or exists (
      select 1
      from career.job_posting j
      where j.person_id = new.person_id
        and j.id is distinct from new.id
        and j.locale_mirror_fingerprint = new.locale_mirror_fingerprint
        and j.job_identity_key is distinct from new.job_identity_key
        and lower(trim(regexp_replace(trim(coalesce(j.location,'')), '[^a-z0-9]+', ' ', 'gi'))) is distinct from new_location_norm
    );
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.legacy_stripped_job_url(p_url text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select nullif(lower(regexp_replace(split_part(trim(coalesce(p_url,'')),'?',1), '/+$', '')), '');
$function$
;

CREATE OR REPLACE FUNCTION career.log_applygo_watchdog_reenable(p_task_title text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'career', 'pg_temp'
AS $function$
declare
  v_id bigint;
begin
  if p_task_title not in (
    'ApplyGo Exploit Search :00',
    'ApplyGo Explore Search :10',
    'ApplyGo ATS Coverage A :20',
    'ApplyGo System Repair :30'
  ) then
    raise exception 'non-canonical ApplyGo task title: %', p_task_title using errcode = '22023';
  end if;

  insert into career.change_log(
    person_id, entity_type, change_type, summary, source_context
  ) values (
    'alex',
    'automation',
    'reenabled',
    p_task_title || ' re-enabled by reliability watchdog',
    'ApplyGo Reliability Watchdog :40'
  ) returning id into v_id;

  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.manual_lead_dashboard_verified(p_job_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  select case
    when j.id is null then false
    when j.url is null then false
    when lower(coalesce(j.discovered_via,'')) in ('user_supplied','gmail','email','manual','chat')
      or lower(coalesce(j.source,'')) like 'user_supplied%'
      or lower(coalesce(j.source,'')) in ('user_submitted_lead','gmail','email','manual','chat')
    then
      j.job_source_id is not null
      and nullif(j.external_job_id,'') is not null
      and exists (
        select 1
        from career.company_job_source s
        where s.id=j.job_source_id and s.active=true
      )
      and (
        exists (
          select 1
          from career.ats_job_snapshot a
          where a.job_source_id=j.job_source_id
            and a.external_job_id=j.external_job_id
            and a.active=true
        )
        or (
          lower(coalesce(j.freshness_status,'')) in ('fresh_authoritative','live_official','fresh_independently_verified')
          and position(lower(j.external_job_id) in lower(j.url))>0
        )
      )
    else true
  end
  from career.job_posting j
  where j.id=p_job_id;
$function$
;

CREATE OR REPLACE FUNCTION career.plan_identity_recovery(p_person_id text, p_job_source_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_source jsonb;
  v_groups jsonb := '[]'::jsonb;
  v_actions jsonb := '[]'::jsonb;
  v_group record;
  g_reasons jsonb; g_actions jsonb; g_skipped jsonb; g_rows jsonb; g_user_state jsonb;
  r record; s record;
  v_anchor record;
  v_user_state_total int;
  v_unexplained jsonb;
begin
  select jsonb_build_object('job_source_id', cs.id, 'company_id', cs.company_id, 'company', c.canonical_name,
                            'provider_key', cs.provider_key, 'retrieval_mode', cs.retrieval_mode, 'active', cs.active,
                            'metadata_flags', coalesce((select jsonb_object_agg(k, cs.metadata->k) from jsonb_object_keys(cs.metadata) k
                                                        where k ilike '%quarantin%' or k ilike '%collapse%' or k ilike '%identity%'), '{}'::jsonb))
    into v_source
  from career.company_job_source cs join career.company c on c.id = cs.company_id
  where cs.id = p_job_source_id;
  if v_source is null then
    raise exception 'identity_recovery_source_not_found' using errcode = 'P0001';
  end if;

  -- One group per query-stripped URL with more than one provider posting.
  for v_group in
    select g.stripped_url, count(distinct g.external_job_id) as provider_ids
    from (select career.legacy_stripped_job_url(sn.url) as stripped_url, sn.external_job_id
          from career.ats_job_snapshot sn where sn.job_source_id = p_job_source_id) g
    where g.stripped_url is not null
    group by g.stripped_url
    having count(distinct g.external_job_id) > 1
       and exists (select 1 from career.job_posting j
                   where j.person_id = p_person_id and j.job_source_id = p_job_source_id
                     and career.legacy_stripped_job_url(j.url) = g.stripped_url)
    order by g.stripped_url
  loop
    g_reasons := '[]'::jsonb; g_actions := '[]'::jsonb; g_skipped := '[]'::jsonb; g_rows := '[]'::jsonb;
    v_user_state_total := 0;

    -- Canonical rows of this person in the group, with their evidence.
    for r in
      select j.*,
        (select count(*) from career.search_candidate_decision d where d.job_posting_id = j.id) as decision_count,
        career.identity_recovery_receipt_repeats(p_person_id, j.id) as receipt_repeats,
        jsonb_build_object(
          'applications', (select count(*) from career.application a where a.job_id = j.id),
          'application_events', (select count(*) from career.application_event e where e.job_id = j.id),
          'feedback', (select count(*) from career.job_feedback f where f.job_id = j.id),
          'cover_letters', (select count(*) from career.cover_letter cl where cl.job_id = j.id)
                         + (select count(*) from career.cover_letter_version cv where cv.job_id = j.id),
          'resumes', (select count(*) from career.resume_version rv where rv.job_id = j.id),
          'automation_runs', (select count(*) from career.computer_run cr where cr.job_id = j.id)
        ) as user_state
      from career.job_posting j
      where j.person_id = p_person_id and j.job_source_id = p_job_source_id
        and career.legacy_stripped_job_url(j.url) = v_group.stripped_url
      order by j.discovered_at, j.id
    loop
      g_user_state := r.user_state;
      v_user_state_total := v_user_state_total
        + (select coalesce(sum(value::int),0) from jsonb_each_text(g_user_state))
        + case when r.status not in ('shadow_candidate','discovered') then 1 else 0 end;
      g_rows := g_rows || jsonb_build_array(jsonb_build_object(
        'job_id', r.id, 'external_job_id', r.external_job_id, 'status', r.status, 'title', r.title,
        'decision_count', r.decision_count, 'receipt_repeats', r.receipt_repeats, 'user_state', g_user_state));
      if r.external_job_id is null then
        g_reasons := g_reasons || jsonb_build_array(jsonb_build_object('reason','canonical_without_provider_id','job_id',r.id));
        continue;
      end if;
      select * into v_anchor from career.ats_job_snapshot sn
        where sn.job_source_id = p_job_source_id and sn.external_job_id = r.external_job_id;
      if not found then
        g_reasons := g_reasons || jsonb_build_array(jsonb_build_object('reason','anchor_snapshot_missing','job_id',r.id,'external_job_id',r.external_job_id));
        continue;
      end if;
      if r.title is distinct from v_anchor.title or r.location is distinct from v_anchor.location
         or career.canonical_job_url(r.url) is distinct from career.canonical_job_url(v_anchor.url) then
        g_actions := g_actions || jsonb_build_array(jsonb_build_object(
          'action','restore_anchor_content','job_id',r.id,'external_job_id',r.external_job_id,
          'before', jsonb_build_object('title',r.title,'location',r.location,'url',r.url,'description',r.description,
                                       'ats_content_hash',r.description_snapshot->>'_ats_content_hash',
                                       'ats_pending_review',r.description_snapshot->'_ats_pending_review'),
          'after', jsonb_build_object('title',v_anchor.title,'location',v_anchor.location,'url',coalesce(v_anchor.url,r.url),'description',null)));
      end if;
    end loop;

    if v_user_state_total > 0 then
      g_reasons := g_reasons || jsonb_build_array(jsonb_build_object('reason','user_state_attribution_ambiguous',
        'detail','A job in this group carries applications, feedback, documents, automation runs or a promoted status; which posting they belong to cannot be proven from provider IDs.'));
    end if;

    -- Provider postings that have no canonical job for this person.
    for s in
      select sn.* from career.ats_job_snapshot sn
      where sn.job_source_id = p_job_source_id and career.legacy_stripped_job_url(sn.url) = v_group.stripped_url
        and not exists (select 1 from career.job_posting j where j.person_id = p_person_id
                          and ((j.job_source_id = p_job_source_id and j.external_job_id = sn.external_job_id)
                               or j.job_identity_key = career.compute_job_identity_key(null,null,null,sn.external_job_id,sn.url,p_job_source_id)))
      order by sn.external_job_id
    loop
      if not s.active then
        g_skipped := g_skipped || jsonb_build_array(jsonb_build_object('external_job_id',s.external_job_id,'reason','inactive_snapshot'));
      elsif s.url is null or exists (select 1 from career.job_posting j where j.person_id = p_person_id and j.url = s.url) then
        g_reasons := g_reasons || jsonb_build_array(jsonb_build_object('reason','sibling_url_in_use','external_job_id',s.external_job_id));
      else
        g_actions := g_actions || jsonb_build_array(jsonb_build_object(
          'action','create_sibling','external_job_id',s.external_job_id,'snapshot_id',s.id,
          'after', jsonb_build_object('title',s.title,'location',s.location,'url',s.url),
          'snapshot', career.identity_recovery_snapshot_payload(s.id)));
      end if;
    end loop;

    -- Ambiguous groups are reported, never repaired.
    if jsonb_array_length(g_reasons) > 0 then
      g_actions := '[]'::jsonb;
    end if;
    v_actions := v_actions || g_actions;
    v_groups := v_groups || jsonb_build_array(jsonb_build_object(
      'stripped_url', v_group.stripped_url,
      'provider_ids', v_group.provider_ids,
      'classification', case when jsonb_array_length(g_reasons) > 0 then 'ambiguous'
                             when jsonb_array_length(g_actions) > 0 then 'recoverable' else 'already_consistent' end,
      'canonical_rows', g_rows, 'ambiguity', g_reasons, 'actions', g_actions, 'skipped', g_skipped));
  end loop;

  -- Receipt evidence of a collapse with no snapshot group to rebuild from:
  -- reported for hydration/review, never repaired.
  select coalesce(jsonb_agg(jsonb_build_object('job_id', x.id, 'external_job_id', x.external_job_id, 'receipt_repeats', x.repeats,
                                               'reason', 'receipt_collapse_without_snapshot_group') order by x.repeats desc), '[]'::jsonb)
    into v_unexplained
  from (select j.id, j.external_job_id, career.identity_recovery_receipt_repeats(p_person_id, j.id) as repeats
        from career.job_posting j
        where j.person_id = p_person_id and j.job_source_id = p_job_source_id
          and not exists (select 1 from jsonb_array_elements(v_groups) g where g->>'stripped_url' = career.legacy_stripped_job_url(j.url))) x
  where x.repeats > 1;

  return jsonb_build_object(
    'contract', 'identity_recovery_v1',
    'person_id', p_person_id,
    'source', v_source,
    'groups', v_groups,
    'unexplained_receipt_collapses', v_unexplained,
    'totals', jsonb_build_object(
      'groups', jsonb_array_length(v_groups),
      'recoverable_groups', (select count(*) from jsonb_array_elements(v_groups) g where g->>'classification' = 'recoverable'),
      'ambiguous_groups', (select count(*) from jsonb_array_elements(v_groups) g where g->>'classification' = 'ambiguous'),
      'restore_actions', (select count(*) from jsonb_array_elements(v_actions) a where a->>'action' = 'restore_anchor_content'),
      'create_actions', (select count(*) from jsonb_array_elements(v_actions) a where a->>'action' = 'create_sibling')),
    'actions', v_actions,
    'plan_hash', md5(p_person_id || '|' || p_job_source_id::text || '|' || v_actions::text),
    'dry_run', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION career.record_applygo_reliability_attempt(p_outcome text, p_notes text DEFAULT NULL::text, p_evidence jsonb DEFAULT '{}'::jsonb, p_worker_key text DEFAULT 'ApplyGo Supabase Reliability :40'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'career', 'pg_temp'
AS $function$
declare
  v_issue_id uuid;
  v_attempt_id uuid;
  v_occurrence_count integer;
  v_attempt_count integer;
  v_summary_evidence jsonb;
begin
  if p_outcome not in ('started','progress','blocked','resolved','failed','deferred') then
    raise exception 'invalid worker attempt outcome: %', p_outcome using errcode = '22023';
  end if;

  select id into v_issue_id
  from career.worker_issue
  where fingerprint = 'shared:connector_reliability:scheduled-supabase-predispatch'
  for update;

  if v_issue_id is null then
    raise exception 'canonical ApplyGo reliability issue not found' using errcode = 'P0002';
  end if;

  insert into career.worker_issue_attempt(
    issue_id, worker_key, started_at, completed_at, outcome, notes, evidence
  ) values (
    v_issue_id,
    coalesce(nullif(p_worker_key,''), 'ApplyGo Supabase Reliability :40'),
    now(), now(), p_outcome, p_notes, coalesce(p_evidence,'{}'::jsonb)
  ) returning id into v_attempt_id;

  v_summary_evidence :=
    case
      when jsonb_typeof(coalesce(p_evidence, '{}'::jsonb)) = 'object'
        then coalesce(p_evidence, '{}'::jsonb)
      else '{}'::jsonb
    end;

  update career.worker_issue
  set occurrence_count = occurrence_count + 1,
      attempt_count = attempt_count + 1,
      last_seen_at = now(),
      updated_at = now(),
      evidence =
        case when jsonb_typeof(evidence) = 'object' then evidence else '{}'::jsonb end
        || jsonb_build_object(
             'latest_attempt_id', v_attempt_id,
             'latest_direct_supabase', 'pass',
             'latest_reliability_helper', 'career.record_applygo_reliability_attempt'
           )
        || v_summary_evidence
  where id = v_issue_id
  returning occurrence_count, attempt_count
    into v_occurrence_count, v_attempt_count;

  return jsonb_build_object(
    'issue_id', v_issue_id,
    'attempt_id', v_attempt_id,
    'occurrence_count', v_occurrence_count,
    'attempt_count', v_attempt_count
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION career.register_job_observation(p_person_id text, p_job_id uuid, p_job_source_id uuid DEFAULT NULL::uuid, p_external_job_id text DEFAULT NULL::text, p_source_posted_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_source_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_title text DEFAULT NULL::text, p_location text DEFAULT NULL::text, p_url text DEFAULT NULL::text, p_description_hash text DEFAULT NULL::text, p_compensation_hash text DEFAULT NULL::text, p_raw_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public'
AS $function$
declare
  v_id uuid;
  v_first_seen timestamptz;
  v_old_source_posted timestamptz;
  v_repost boolean := false;
begin
  select first_seen_at, source_posted_at into v_first_seen, v_old_source_posted
  from career.job_posting where id=p_job_id and person_id=p_person_id for update;

  if not found then
    raise exception 'job not found for person';
  end if;

  if v_old_source_posted is not null and p_source_posted_at is not null and p_source_posted_at > v_old_source_posted + interval '1 day' then
    v_repost := true;
  end if;

  insert into career.job_observation(
    person_id,job_id,job_source_id,external_job_id,source_posted_at,source_updated_at,title,location,url,description_hash,compensation_hash,raw_metadata
  ) values (
    p_person_id,p_job_id,p_job_source_id,p_external_job_id,p_source_posted_at,p_source_updated_at,p_title,p_location,p_url,p_description_hash,p_compensation_hash,coalesce(p_raw_metadata,'{}'::jsonb)
  ) returning id into v_id;

  update career.job_posting
  set last_seen_at = now(),
      first_seen_at = coalesce(first_seen_at, now()),
      source_posted_at = coalesce(source_posted_at, p_source_posted_at),
      source_updated_at = greatest(coalesce(source_updated_at, p_source_updated_at), coalesce(p_source_updated_at, source_updated_at)),
      repost_suspected = repost_suspected or v_repost,
      freshness_status = case
        when v_repost then 'repost_suspected'
        when coalesce(source_posted_at,p_source_posted_at) is not null then 'source_dated'
        else freshness_status
      end,
      freshness_notes = case when v_repost then coalesce(freshness_notes||' ','') || 'Source posted date moved forward for same canonical job identity; do not treat as newly posted without independent evidence.' else freshness_notes end
  where id=p_job_id;

  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.revoke_dashboard_device(p_device_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  v_hash text;
begin
  select credential_hash into v_hash
  from career.dashboard_device
  where id = p_device_id
  for update;

  if v_hash is null then
    return false;
  end if;

  update career.dashboard_device
     set active = false
   where id = p_device_id;

  update career.dashboard_access
     set active = false,
         updated_at = now()
   where token_hash = v_hash;

  return true;
end;
$function$
;

CREATE OR REPLACE FUNCTION career.applygo_dashboard_search_status(p_person_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  r career.search_run%rowtype;
  v_assigned text[];
  v_api jsonb;
  v_receipts jsonb;
  v_manual jsonb;
  v_coverage jsonb;
  v_pending int := 0;
  v_candidates int := 0;
  v_decisions jsonb;
  v_funnel jsonb;
  v_last timestamptz;
  v_state text;
  v_remaining int := 0;
  v_failed int := 0;
  v_outstanding jsonb;
  v_max_pending int := 25;  -- MAX_PENDING_REVIEWS_BEFORE_FETCH in applygo-mcp
begin
  select * into r from career.search_run where person_id = p_person_id order by started_at desc limit 1;
  if not found then
    return jsonb_build_object('state', 'none', 'person_id', p_person_id);
  end if;

  if jsonb_typeof(r.summary->'source_assignment'->'api_source_ids') = 'array' then
    select array_agg(x) into v_assigned from jsonb_array_elements_text(r.summary->'source_assignment'->'api_source_ids') x;
    v_assigned := coalesce(v_assigned, array[]::text[]);
  end if;

  -- ATS lane: same basis as get_run_ingestion / the backlog guard — the latest
  -- ingestion receipt per assigned source in this run, for this person only.
  if v_assigned is not null then
    select coalesce(jsonb_agg(sr), '[]'::jsonb) into v_receipts from (
    select distinct on (sr->>'source_id') sr
    from career.mcp_operation o
    cross join lateral jsonb_array_elements(coalesce(o.result->'source_results','[]'::jsonb)) with ordinality x(sr, ord)
    where o.person_id = p_person_id and o.tool = 'ingest_ats_sources' and o.result->>'run_id' = r.id::text
      and sr->>'source_id' = any(v_assigned)
    order by sr->>'source_id', o.created_at desc, x.ord desc) latest;

    select jsonb_build_object(
      'assigned', cardinality(v_assigned),
      'attempted', count(*),
      'succeeded', count(*) filter (where result->>'result_status' = 'succeeded'),
      'succeeded_with_jobs', count(*) filter (where result->>'result_status' = 'succeeded' and coalesce((result->>'live_postings_observed')::int,0) > 0),
      'succeeded_empty', count(*) filter (where result->>'result_status' = 'succeeded' and coalesce((result->>'live_postings_observed')::int,0) = 0),
      'failed_unknown_coverage', count(*) filter (where coalesce(result->>'result_status','') <> 'succeeded'),
      'remaining', cardinality(v_assigned) - count(*),
      'live_postings_observed', coalesce(sum((result->>'live_postings_observed')::int) filter (where result->>'result_status' = 'succeeded'), 0),
      'failed_sources', coalesce(jsonb_agg(jsonb_build_object('source_id', source_id, 'company', result->>'company', 'error', result->>'error')
                                           order by result->>'company', source_id)
                                 filter (where coalesce(result->>'result_status','') <> 'succeeded'), '[]'::jsonb))
      into v_api
    from (select x->>'source_id' as source_id, x as result from jsonb_array_elements(v_receipts) x) src;
    v_remaining := (v_api->>'remaining')::int;
    v_failed := (v_api->>'failed_unknown_coverage')::int;

    select count(*), count(*) filter (where j.description_snapshot->>'_ats_pending_review' = 'true')
      into v_candidates, v_pending
    from career.job_posting j
    where j.person_id = p_person_id
      and j.id in (select distinct cid::uuid from jsonb_array_elements(v_receipts) x
                   cross join lateral jsonb_array_elements_text(coalesce(x->'candidate_ids','[]'::jsonb)) cid);
  end if;

  v_coverage := career.search_run_official_source_coverage(r.id, 80);
  v_manual := jsonb_build_object(
    'scope_contract', v_coverage->>'scope_contract',
    -- Legacy runs report a fixed batch size; their evaluated universe is eligible_source_count.
    'assigned', coalesce(case when v_coverage->>'scope_contract' = 'frozen_run_assignment_v1'
                              then (v_coverage->>'manual_source_batch_size')::int
                              else (v_coverage->>'eligible_source_count')::int end, 0),
    'unaccounted', coalesce((v_coverage->>'manual_unaccounted_count')::int, (v_coverage->>'unaccounted_count')::int, 0),
    'deferred', coalesce((v_coverage->>'deferred_source_count')::int, 0),
    'deferred_missing_reason', coalesce((v_coverage->>'deferred_missing_reason_count')::int, 0));

  select coalesce(jsonb_object_agg(decision, n), '{}'::jsonb) into v_decisions
  from (select decision, count(*) n from career.search_candidate_decision where run_id = r.id group by decision) d;
  select coalesce(jsonb_object_agg(stage, candidate_count), '{}'::jsonb) into v_funnel
  from career.search_funnel_metric where run_id = r.id;

  select greatest(r.started_at,
                  (select max(created_at) from career.search_run_method where run_id = r.id),
                  (select max(created_at) from career.search_candidate_decision where run_id = r.id),
                  r.completed_at)
    into v_last;

  -- Outstanding retrieval/review work the completion gates require. The state
  -- never claims a run can close: completion also checks funnel and decision
  -- telemetry that only exists when the worker closes the run. A failed source
  -- is attempted with unknown coverage; it is listed, not hidden.
  select coalesce(jsonb_agg(item), '[]'::jsonb) into v_outstanding from (values
    ('api_sources_remaining', v_remaining > 0),
    ('pending_reviews', v_pending > 0),
    ('manual_sources_unaccounted', coalesce((v_manual->>'unaccounted')::int, 0) > 0),
    ('manual_deferrals_missing_reason', coalesce((v_manual->>'deferred_missing_reason')::int, 0) > 0),
    ('api_sources_failed_unknown_coverage', v_failed > 0)
  ) o(item, hit) where hit;

  v_state := case
    when r.status = 'running' and (v_assigned is null) then 'running'
    when r.status = 'running' and (v_outstanding - 'api_sources_failed_unknown_coverage') <> '[]'::jsonb then 'running_resumable'
    when r.status = 'running' then 'running_sources_accounted'
    else r.status
  end;

  return jsonb_build_object(
    'person_id', p_person_id,
    'run_id', r.id,
    'status', r.status,
    'state', v_state,
    'started_at', r.started_at,
    'completed_at', r.completed_at,
    'last_activity_at', v_last,
    'coverage_tracked', v_assigned is not null,
    'outstanding', case when v_assigned is null then null else v_outstanding end,
    'api', v_api,
    'manual', v_manual,
    'coverage_complete', v_assigned is not null and v_remaining = 0 and v_failed = 0
                         and coalesce((v_manual->>'unaccounted')::int, 0) = 0,
    'candidates', v_candidates,
    'pending_reviews', v_pending,
    'backlog_guard', jsonb_build_object('max_pending_reviews_before_fetch', v_max_pending,
                                        'blocking_ingestion', v_pending > v_max_pending),
    'decisions', v_decisions,
    'funnel', v_funnel);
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
    select generate_series((timezone('UTC',now())::date-6),(timezone('UTC',now())::date),interval '1 day')::date d
  ), raw as (
    select timezone('UTC',r.started_at)::date d,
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

CREATE OR REPLACE FUNCTION career.rollback_identity_recovery(p_person_id text, p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
declare
  a record;
  v_current jsonb;
  v_reasons jsonb;
  v_rolled int := 0;
  v_absent int := 0;
  v_conflicts jsonb := '[]'::jsonb;
begin
  for a in select * from career.identity_recovery_action
           where batch_id = p_batch_id and person_id = p_person_id and rolled_back_at is null
           -- Remove created siblings first: restoring an anchor's content while a
           -- sibling with that content still exists would trip repost detection.
           order by (action = 'restore_anchor_content'), applied_at, id for update
  loop
    perform career.identity_recovery_lock_job(a.job_id);
    v_current := career.identity_recovery_row_state(a.job_id);
    if v_current is null or v_current->>'person_id' is distinct from p_person_id then
      if a.action = 'create_sibling' then
        -- Already gone: nothing of ours remains to remove.
        update career.identity_recovery_action set rolled_back_at = now() where id = a.id;
        v_absent := v_absent + 1;
      else
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('action_id', a.id, 'job_id', a.job_id, 'action', a.action, 'reasons', '["job_missing"]'::jsonb));
      end if;
      continue;
    end if;
    v_reasons := career.identity_recovery_conflicts(v_current, a.after_values,
                                                    career.identity_recovery_user_state(a.job_id), a.user_state_at_apply);
    if jsonb_array_length(v_reasons) > 0 then
      -- Fail closed: the row or something referring to it changed after apply.
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('action_id', a.id, 'job_id', a.job_id, 'action', a.action, 'reasons', v_reasons));
      continue;
    end if;
    if a.action = 'create_sibling' then
      delete from career.job_posting where id = a.job_id;
    else
      -- Apply changed only these columns; restoring them must return the exact
      -- pre-apply row. If it cannot (e.g. a kept sibling now shares the restored
      -- content, so repost detection fires), undo this restore and report it.
      begin
        update career.job_posting
           set title = a.before_values->>'title', location = a.before_values->>'location',
               url = a.before_values->>'url', description = a.before_values->>'description',
               description_snapshot = a.before_values->'description_snapshot',
               -- The repost trigger only ever ORs these flags in, so restore them
               -- explicitly; it recomputes the fingerprints from the restored text.
               repost_suspected = (a.before_values->>'repost_suspected')::boolean,
               locale_mirror_suspected = (a.before_values->>'locale_mirror_suspected')::boolean
         where id = a.job_id;
        select coalesce(jsonb_agg(key order by key), '[]'::jsonb) into v_reasons
          from jsonb_object_keys(a.before_values) key
         where career.identity_recovery_row_state(a.job_id)->key is distinct from a.before_values->key;
        if jsonb_array_length(v_reasons) > 0 then
          raise exception using errcode = 'ZZ002', message = v_reasons::text;
        end if;
      exception when sqlstate 'ZZ002' then
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('action_id', a.id, 'job_id', a.job_id, 'action', a.action,
          'reasons', '["restore_not_exact"]'::jsonb, 'columns', sqlerrm::jsonb));
        continue;
      end;
    end if;
    update career.identity_recovery_action set rolled_back_at = now() where id = a.id;
    v_rolled := v_rolled + 1;
  end loop;

  insert into career.change_log(person_id, entity_type, entity_id, change_type, summary, source_context)
  values (p_person_id, 'identity_recovery_batch', p_batch_id::text, 'identity_recovery_rollback',
          format('Rolled back %s identity recovery actions (%s created rows already absent); %s conflicts left in place.', v_rolled, v_absent, jsonb_array_length(v_conflicts)), null);

  return jsonb_build_object('batch_id', p_batch_id, 'rolled_back', v_rolled, 'already_absent', v_absent, 'conflicts', v_conflicts);
end;
$function$
;

CREATE OR REPLACE FUNCTION career.search_run_official_source_coverage(p_run_id uuid, p_min_priority integer DEFAULT 80)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
with r as (
  select id, person_id, started_at, summary->'source_assignment' as assignment
  from career.search_run
  where id = p_run_id
),
-- Frozen runs: evaluate exactly the stored assignment, never the catalog.
frozen as (
  select x.source_id::uuid as source_id, 'api'::text as lane, x.ord
  from r cross join lateral jsonb_array_elements_text(coalesce(r.assignment->'api_source_ids','[]'::jsonb)) with ordinality x(source_id, ord)
  where r.assignment is not null
  union all
  select x.source_id::uuid, 'manual', x.ord
  from r cross join lateral jsonb_array_elements_text(coalesce(r.assignment->'manual_source_ids','[]'::jsonb)) with ordinality x(source_id, ord)
  where r.assignment is not null
),
-- Legacy runs (no assignment): unchanged bounded official_page rotation.
legacy_candidates as (
  select distinct
    s.id as source_id,
    c.canonical_name as company,
    s.priority,
    w.priority as watch_priority,
    (
      select max(m.created_at)
      from career.search_run_method m
      join career.search_run prior_run on prior_run.id = m.run_id
      where m.company_job_source_id = s.id
        and prior_run.person_id = r.person_id
        and m.created_at < r.started_at
    ) as prior_attempt_at
  from r
  join career.person_company_watch w
    on w.person_id = r.person_id
   and w.active = true
   and w.created_at <= r.started_at
  join career.company c on c.id = w.company_id
  join career.company_job_source s
    on s.company_id = c.id
   and s.active = true
   and s.created_at <= r.started_at
  where r.assignment is null
    and s.priority >= greatest(0, least(coalesce(p_min_priority,80),100))
    and s.retrieval_mode = 'official_page'
),
legacy as (
  select source_id, 'manual'::text as lane,
         row_number() over (order by prior_attempt_at asc nulls first, priority desc, watch_priority desc, company asc, source_id asc) as ord
  from legacy_candidates
  order by prior_attempt_at asc nulls first, priority desc, watch_priority desc, company asc, source_id asc
  limit 12
),
eligible as (
  select * from frozen
  union all
  select * from legacy
),
coverage as (
  select
    e.*,
    m.id as method_row_id,
    case
      when m.id is null then null
      when nullif(m.details->>'execution_status','') in ('deferred','skipped')
        then m.details->>'execution_status'
      -- Succeeded and failed network outcomes are both real attempts.
      else 'attempted'
    end as execution_status,
    coalesce(
      nullif(m.details->>'defer_reason',''),
      nullif(m.details->>'skip_reason',''),
      nullif(m.details->>'reason','')
    ) as defer_reason
  from eligible e
  left join lateral (
    select m.id, m.details
    from career.search_run_method m
    where m.run_id = p_run_id
      and m.company_job_source_id = e.source_id
    order by m.created_at desc
    limit 1
  ) m on true
)
select case
  when (select assignment from r) is not null then jsonb_build_object(
    'scope_contract', 'frozen_run_assignment_v1',
    'rotation_mode', 'frozen_at_run_start_stalest_first',
    'assigned_at', (select assignment->'assigned_at' from r),
    'ingest_call_max_sources', 8,
    -- ATS work set: the only IDs ingest_ats_sources may receive for this run.
    'assigned_source_ids', (select coalesce(r.assignment->'api_source_ids','[]'::jsonb) from r),
    'assigned_source_count', count(*) filter (where lane = 'api')::int,
    'manual_assigned_source_ids', (select coalesce(r.assignment->'manual_source_ids','[]'::jsonb) from r),
    'manual_source_batch_size', count(*) filter (where lane = 'manual')::int,
    'eligible_source_count', count(*)::int,
    'accounted_source_count', count(*) filter (where method_row_id is not null)::int,
    'attempted_source_count', count(*) filter (where execution_status = 'attempted')::int,
    'deferred_source_count', count(*) filter (where execution_status in ('deferred','skipped'))::int,
    'unaccounted_count', count(*) filter (where method_row_id is null)::int,
    'api_unaccounted_count', count(*) filter (where lane = 'api' and method_row_id is null)::int,
    'manual_unaccounted_count', count(*) filter (where lane = 'manual' and method_row_id is null)::int,
    'deferred_missing_reason_count', count(*) filter (
      where execution_status in ('deferred','skipped') and defer_reason is null
    )::int,
    'unaccounted_source_ids', coalesce(
      jsonb_agg(source_id::text order by ord) filter (where lane = 'api' and method_row_id is null),
      '[]'::jsonb
    ),
    'manual_unaccounted_source_ids', coalesce(
      jsonb_agg(source_id::text order by ord) filter (where lane = 'manual' and method_row_id is null),
      '[]'::jsonb
    ),
    'deferred_source_ids', coalesce(
      jsonb_agg(source_id::text order by lane, ord) filter (where execution_status in ('deferred','skipped')),
      '[]'::jsonb
    ),
    'attempted_source_ids', coalesce(
      jsonb_agg(source_id::text order by lane, ord) filter (where execution_status = 'attempted'),
      '[]'::jsonb
    )
  )
  else jsonb_build_object(
    'scope_contract', 'legacy_manual_rotation',
    'min_priority', greatest(0, least(coalesce(p_min_priority,80),100)),
    'rotation_mode', 'bounded_stalest_first',
    'manual_source_batch_size', 12,
    'candidate_source_count', (select count(*)::int from legacy_candidates),
    'eligible_source_count', count(*)::int,
    'accounted_source_count', count(*) filter (where method_row_id is not null)::int,
    'attempted_source_count', count(*) filter (where execution_status = 'attempted')::int,
    'deferred_source_count', count(*) filter (where execution_status in ('deferred','skipped'))::int,
    'unaccounted_count', count(*) filter (where method_row_id is null)::int,
    'deferred_missing_reason_count', count(*) filter (
      where execution_status in ('deferred','skipped') and defer_reason is null
    )::int,
    'unaccounted_source_ids', coalesce(jsonb_agg(source_id::text order by ord) filter (where method_row_id is null), '[]'::jsonb),
    'deferred_source_ids', coalesce(jsonb_agg(source_id::text order by ord) filter (where execution_status in ('deferred','skipped')), '[]'::jsonb),
    'attempted_source_ids', coalesce(jsonb_agg(source_id::text order by ord) filter (where execution_status = 'attempted'), '[]'::jsonb)
  )
end
from coverage;
$function$
;

CREATE OR REPLACE FUNCTION career.search_run_telemetry_ready(p_run_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'career', 'public', 'pg_temp'
AS $function$
  with r as (
    select id, status, summary
    from career.search_run
    where id = p_run_id
  ),
  d as (
    select candidate_count
    from career.search_funnel_metric
    where run_id = p_run_id and stage = 'deep_review'
    order by created_at desc
    limit 1
  ),
  c as (
    select
      count(*)::int as total_count,
      count(*) filter (where decision='selected')::int as selected_count,
      count(*) filter (where decision='deferred')::int as deferred_count,
      count(*) filter (
        where decision not in ('selected','deferred')
           or selection_dimensions is null
           or jsonb_typeof(selection_dimensions) <> 'object'
           or selection_dimensions = '{}'::jsonb
           or (
             decision = 'selected'
             and not (
               ((selection_dimensions ? 'fit') and jsonb_typeof(selection_dimensions->'fit') = 'number')
               or ((selection_dimensions ? 'fit_score') and jsonb_typeof(selection_dimensions->'fit_score') = 'number')
             )
           )
           or (
             decision = 'deferred'
             and coalesce(
               nullif(decision_reason,''),
               nullif(selection_dimensions->>'review_value','')
             ) is null
           )
      )::int as missing_dimensions_count
    from career.search_candidate_decision
    where run_id = p_run_id
  ),
  sc as (
    select career.search_run_official_source_coverage(p_run_id,80) as v
  )
  select
    exists(select 1 from career.search_run_method m where m.run_id=p_run_id)
    and not exists(
      select 1
      from (values ('retrieved'),('hard_filter'),('light_screen'),('deep_review'),('official_verify'),('recommended')) required(stage)
      where not exists (
        select 1 from career.search_funnel_metric f
        where f.run_id=p_run_id and f.stage=required.stage
      )
    )
    and exists(
      select 1
      from r cross join d cross join c cross join sc
      where summary ?& array[
        'deep_review_count',
        'deep_review_persisted_count',
        'deep_review_persistence_gap',
        'deep_review_eligible_count',
        'deep_review_selected_count',
        'deep_review_deferred_count',
        'deep_review_selection_dimensions',
        'deep_review_deferred_sample'
      ]
      and (summary->>'deep_review_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_persisted_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_persistence_gap') ~ '^[0-9]+$'
      and (summary->>'deep_review_eligible_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_selected_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_deferred_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_count')::int = d.candidate_count
      and (summary->>'deep_review_persisted_count')::int = d.candidate_count
      and (summary->>'deep_review_persistence_gap')::int = 0
      and (summary->>'deep_review_eligible_count')::int = d.candidate_count
      and (summary->>'deep_review_selected_count')::int
          + (summary->>'deep_review_deferred_count')::int
          = (summary->>'deep_review_eligible_count')::int
      and jsonb_typeof(summary->'deep_review_selection_dimensions') in ('array','object')
      and jsonb_typeof(summary->'deep_review_deferred_sample') = 'array'
      and (
        (summary->>'deep_review_deferred_count')::int = 0
        or jsonb_array_length(summary->'deep_review_deferred_sample') > 0
      )
      and c.total_count = (summary->>'deep_review_eligible_count')::int
      and c.selected_count = (summary->>'deep_review_selected_count')::int
      and c.deferred_count = (summary->>'deep_review_deferred_count')::int
      and c.missing_dimensions_count = 0
      and coalesce((sc.v->>'unaccounted_count')::int,0) = 0
      and coalesce((sc.v->>'deferred_missing_reason_count')::int,0) = 0
      and coalesce((sc.v->>'accounted_source_count')::int,0)
          = coalesce((sc.v->>'eligible_source_count')::int,0)
      and coalesce((sc.v->>'attempted_source_count')::int,0)
          + coalesce((sc.v->>'deferred_source_count')::int,0)
          = coalesce((sc.v->>'eligible_source_count')::int,0)
    );
$function$
;
