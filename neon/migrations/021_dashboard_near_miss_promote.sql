-- Near Misses "Move to Jobs".
--
-- The dashboard's Near Misses tab lists held-back (shadow) jobs with fit 75+
-- that are still live. public.applygo_dashboard_promote_job_for_device moves
-- one of them to Jobs for the owner:
--   - status becomes 'recommended' (the job keeps its fit score; a job without
--     one cannot be moved, since recommended rows require a fit score);
--   - who, when and why are logged on the job: a first line on notes
--     ("Moved to Jobs from Near Misses <date> by <device label>: <reason>")
--     and _promoted_at, _promoted_by, _promotion_reason, _promoted_from_status
--     and _promoted_via in description_snapshot;
--   - a tailored resume is queued with _resume_requested_at when the job has
--     no stored resume PDF yet (_resume_pdf_key). The operator builds queued
--     resumes on its next cycle.
-- Only a shadow-status job of the person can be moved. A job already
-- recommended is a successful no-op (already: true). A job with a confirmed
-- application is refused (already_applied).
-- Like the apply approval write it requires an active device listing the
-- person and an active dashboard_access grant for the person on the same
-- credential. Dismiss uses the existing job feedback functions unchanged.
--
-- Additive: one new function; no table, column or existing function changes.
-- Identical in neon/migrations/021_dashboard_near_miss_promote.sql and
-- supabase/migrations/20261025120000_dashboard_near_miss_promote.sql.

create or replace function public.applygo_dashboard_promote_job_for_device(p_device_hash text, p_person_id text, p_job_id uuid, p_reason text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'career', 'public', 'pg_temp'
as $function$
declare
  v_label text;
  v_job career.job_posting%rowtype;
  v_reason text := left(nullif(btrim(coalesce(p_reason,'')),''),500);
  v_now text := to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  v_day text := to_char(now() at time zone 'UTC','YYYY-MM-DD');
  v_snapshot jsonb;
  v_queue boolean;
begin
  -- Same device check as job feedback, plus the active per-person grant the dashboard reads require.
  select coalesce(nullif(btrim(d.label),''),'owner') into v_label
  from career.dashboard_device d
  where d.credential_hash=p_device_hash and d.active=true and p_person_id=any(d.person_ids)
  limit 1;
  if v_label is null or not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true
  ) then
    return null;
  end if;
  v_label := left(v_label,120);

  select * into v_job
  from career.job_posting
  where id=p_job_id and person_id=p_person_id
  for update;
  if not found then
    return jsonb_build_object('ok',false,'error','job_not_found');
  end if;

  if coalesce(lower(v_job.status),'')='recommended' then
    return jsonb_build_object('ok',true,'already',true,'person_id',p_person_id,'job_id',p_job_id,'status',v_job.status,
      'promoted_at',v_job.description_snapshot->>'_promoted_at');
  end if;
  if coalesce(lower(v_job.status),'') not like 'shadow%' or v_job.fit_score is null then
    return jsonb_build_object('ok',false,'error','job_not_held','job_status',v_job.status);
  end if;
  if exists (select 1 from career.application a where a.person_id=p_person_id and a.job_id=p_job_id
             and (a.applied_at is not null or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))) then
    return jsonb_build_object('ok',false,'error','already_applied');
  end if;

  v_snapshot := coalesce(v_job.description_snapshot,'{}'::jsonb);
  v_queue := nullif(btrim(coalesce(v_snapshot->>'_resume_pdf_key','')),'') is null;
  v_snapshot := v_snapshot || jsonb_build_object(
      '_promoted_at',v_now,
      '_promoted_by',v_label,
      '_promotion_reason',coalesce(v_reason,'Moved to Jobs from Near Misses'),
      '_promoted_from_status',v_job.status,
      '_promoted_via','dashboard_near_misses')
    || case when v_queue then jsonb_build_object('_resume_requested_at',v_now) else '{}'::jsonb end;

  update career.job_posting
     set status='recommended',
         notes=left('Moved to Jobs from Near Misses '||v_day||' by '||v_label||coalesce(': '||v_reason,'')||'.'
               ||case when nullif(btrim(coalesce(v_job.notes,'')),'') is null then '' else E'\n'||v_job.notes end, 20000),
         description_snapshot=v_snapshot
   where id=p_job_id and person_id=p_person_id;
  update career.dashboard_device set last_seen_at=now() where credential_hash=p_device_hash and active=true;

  return jsonb_build_object('ok',true,'already',false,'person_id',p_person_id,'job_id',p_job_id,'status','recommended',
    'promoted_at',v_now,'promoted_by',v_label,'resume_requested',v_queue);
end;
$function$;

-- Least privilege: no PUBLIC or Supabase browser-role access.
revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from authenticated';
  end if;
  -- The dashboard API calls the RPC as service_role (Supabase) or applygo_runtime (Neon).
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) to applygo_runtime';
  end if;
end;
$$;
