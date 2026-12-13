-- Approve to apply needs an owner grant (issue #1479).
--
-- public.applygo_dashboard_apply_approval_for_device (migration 015) checked
-- only that the device is active, lists the person, and has an active
-- career.dashboard_access grant for the person. It did not check the grant's
-- role, so a device paired as a viewer could approve jobs for applying.
--
-- Redefined here with the body from
-- 015_dashboard_feedback_reasons_and_apply_approval.sql (no later migration
-- redefines it) plus one check, after the existing device and grant check:
--   - no active device or no active grant for the person: null, as before
--     (the dashboard API answers 401 device_not_authorized);
--   - an active grant, but no active grant with role = 'owner' for this
--     person on the same credential: {"ok":false,"error":"owner_required"}
--     and nothing is written (the dashboard API answers 403 owner_required).
-- Both decisions need the owner grant: approve, and not_now (which withdraws
-- an approval). Everything else (daily limit, lock, job checks, keys written,
-- result shape) is unchanged.
--
-- Job feedback (public.applygo_dashboard_job_feedback_for_device and
-- public.applygo_dashboard_job_feedback_with_reason_for_device) is unchanged:
-- a viewer may still mark Pass, Invalid or Applied. Feedback records an
-- opinion on a job and never lets an apply agent submit anything; only an
-- approval does that.
--
-- Before applying: confirm every device the owner uses has an active owner
-- grant (career.dashboard_access.role = 'owner'). A pairing code inserted
-- without a role defaults to 'viewer', and such a device can no longer
-- approve once this applies. The notice at the end lists how many people have
-- active dashboard grants but no active owner grant.
--
-- Same signature, return type, language, SECURITY DEFINER, search_path, owner
-- and grants (create or replace keeps the owner and grants; the grant block
-- is repeated so a fresh database ends in the same state). No table, column
-- or other function changes; writes no rows. Neon only, like 028: no
-- counterpart in supabase/migrations/.

create or replace function public.applygo_dashboard_apply_approval_for_device(p_device_hash text, p_person_id text, p_job_id uuid, p_decision text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'career', 'public', 'pg_temp'
as $function$
declare
  c_daily_limit constant integer := 5;
  v_label text;
  v_job career.job_posting%rowtype;
  v_snapshot jsonb;
  v_now text := to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  v_today text := to_char(now() at time zone 'UTC','YYYY-MM-DD');
  v_count integer;
begin
  if p_decision is null or p_decision not in ('approve','not_now') then
    return jsonb_build_object('ok',false,'error','unsupported_approval_decision');
  end if;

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
  -- Approving to apply (or withdrawing an approval) is the owner's decision (issue #1479): a viewer grant
  -- may read the dashboard and leave job feedback, but only an active owner grant for this person may decide.
  if not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true and a.role='owner'
  ) then
    return jsonb_build_object('ok',false,'error','owner_required');
  end if;
  v_label := left(v_label,120);

  -- One approval decision at a time per person, so the daily limit holds under concurrent clicks.
  perform pg_advisory_xact_lock(hashtextextended('applygo_apply_approval:'||p_person_id,0));

  select * into v_job
  from career.job_posting
  where id=p_job_id and person_id=p_person_id
  for update;
  if not found then
    return jsonb_build_object('ok',false,'error','job_not_found');
  end if;

  -- Only a rated, still-actionable recommended job (the Jobs list rules) can be approved or deferred.
  if v_job.fit_score is null
     or coalesce(lower(v_job.status),'')<>'recommended'
     or exists (select 1 from career.job_feedback f where f.person_id=p_person_id and f.job_id=p_job_id and f.feedback_type in ('pass','invalid','applied'))
     or exists (select 1 from career.application a where a.person_id=p_person_id and a.job_id=p_job_id
                and (a.applied_at is not null or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))) then
    return jsonb_build_object('ok',false,'error','job_not_actionable','job_status',v_job.status);
  end if;

  v_snapshot := coalesce(v_job.description_snapshot,'{}'::jsonb);

  select count(*)::int into v_count
  from career.job_posting j
  where j.person_id=p_person_id
    and (left(j.description_snapshot->>'_apply_approved_at',10)=v_today
         or left(j.description_snapshot->>'_apply_last_approved_at',10)=v_today);

  if p_decision='approve' then
    if nullif(v_snapshot->>'_apply_approved_at','') is not null then
      return jsonb_build_object('ok',true,'already',true,'decision','approve','person_id',p_person_id,'job_id',p_job_id,
        'apply_approved_at',v_snapshot->>'_apply_approved_at','apply_approved_by',v_snapshot->>'_apply_approved_by',
        'approved_today',v_count,'daily_limit',c_daily_limit);
    end if;
    -- A job approved and withdrawn earlier today is already counted.
    if left(v_snapshot->>'_apply_last_approved_at',10) is distinct from v_today and v_count>=c_daily_limit then
      return jsonb_build_object('ok',false,'error','daily_approval_limit','approved_today',v_count,'daily_limit',c_daily_limit);
    end if;
    v_snapshot := (v_snapshot - '_apply_rejected_at')
      || jsonb_build_object('_apply_approved_at',v_now,'_apply_approved_by',v_label);
    if left(v_snapshot->>'_apply_last_approved_at',10) is distinct from v_today then
      v_count := v_count+1;
    end if;
  else
    if nullif(v_snapshot->>'_apply_rejected_at','') is not null and nullif(v_snapshot->>'_apply_approved_at','') is null then
      return jsonb_build_object('ok',true,'already',true,'decision','not_now','person_id',p_person_id,'job_id',p_job_id,
        'apply_rejected_at',v_snapshot->>'_apply_rejected_at','approved_today',v_count,'daily_limit',c_daily_limit);
    end if;
    if nullif(v_snapshot->>'_apply_approved_at','') is not null then
      v_snapshot := v_snapshot || jsonb_build_object('_apply_last_approved_at',v_snapshot->>'_apply_approved_at');
    end if;
    v_snapshot := (v_snapshot - '_apply_approved_at' - '_apply_approved_by')
      || jsonb_build_object('_apply_rejected_at',v_now);
  end if;

  update career.job_posting set description_snapshot=v_snapshot where id=p_job_id and person_id=p_person_id;
  update career.dashboard_device set last_seen_at=now() where credential_hash=p_device_hash and active=true;

  return jsonb_build_object('ok',true,'already',false,'decision',p_decision,'person_id',p_person_id,'job_id',p_job_id,
    'apply_approved_at',v_snapshot->>'_apply_approved_at','apply_approved_by',v_snapshot->>'_apply_approved_by',
    'apply_rejected_at',v_snapshot->>'_apply_rejected_at','approved_today',v_count,'daily_limit',c_daily_limit);
end;
$function$;

-- Least privilege, as in 015: no PUBLIC or Supabase browser-role access; the runtime roles may call it.
revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) to applygo_runtime';
  end if;
end$$;

-- Read-only report: people who can open the dashboard but have no device that may approve.
do $$
declare
  v_missing integer;
begin
  select count(distinct a.person_id)::int into v_missing
  from career.dashboard_access a
  where a.active=true and a.token_hash is not null
    and not exists (select 1 from career.dashboard_access o
                    where o.person_id=a.person_id and o.active=true and o.token_hash is not null and o.role='owner');
  if v_missing>0 then
    raise notice 'applygo 029: % person(s) have active dashboard grants but no active owner grant; their devices can no longer approve to apply', v_missing;
  end if;
end$$;
