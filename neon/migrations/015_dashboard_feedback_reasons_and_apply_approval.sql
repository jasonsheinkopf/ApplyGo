-- Dashboard Pass/Invalid reason codes and owner approval for applying.
--
-- 1. Reason codes. career.job_feedback gains a nullable reason_code column so
--    calibration can group Pass/Invalid feedback without parsing free text.
--    The dashboard sends one of a fixed set of codes plus an optional note
--    through public.applygo_dashboard_job_feedback_with_reason_for_device.
--    That function validates the code, then calls the existing
--    public.applygo_dashboard_job_feedback_for_device unchanged (same device
--    check, row lock, status update and Applied behavior) and stamps the code
--    on the feedback row it created. The reason text keeps the readable form
--    "<label>" or "<label>: <note>" for readers that only know `reason`.
--    The five-argument function, its signature and its grants are unchanged,
--    so older dashboard API deployments and applygo-computer-api keep working.
--
-- 2. Approval for applying. public.applygo_dashboard_apply_approval_for_device
--    records the owner's decision on a recommended job in
--    career.job_posting.description_snapshot:
--      approve  -> _apply_approved_at (ISO 8601 UTC) and _apply_approved_by
--                  (the device label, or 'owner'); clears _apply_rejected_at
--      not_now  -> _apply_rejected_at (ISO 8601 UTC); an earlier approval is
--                  moved to _apply_last_approved_at and its two keys removed
--    lease_application_task requires _apply_approved_at. At most 5 jobs per
--    person may be approved per UTC calendar day: a job counts when its
--    _apply_approved_at or _apply_last_approved_at falls on today, so
--    approving, withdrawing and approving other jobs cannot exceed the limit.
--    A per-person transaction advisory lock serializes concurrent approvals.
--    Like the networking write it requires an active device listing the
--    person and an active dashboard_access grant for the person on the same
--    credential. Repeated clicks are successful no-ops (already: true).
--
-- Additive: one nullable column, one check constraint and two new functions.
-- Applies identically to
-- supabase/migrations/20261018120000_dashboard_feedback_reasons_and_apply_approval.sql.

alter table career.job_feedback add column if not exists reason_code text;
alter table career.job_feedback drop constraint if exists job_feedback_reason_code_check;
alter table career.job_feedback add constraint job_feedback_reason_code_check
  check (reason_code is null or reason_code in ('too_senior','wrong_field','location','pay_too_low','company_not_fit','already_applied','stale_closed','other'));

create or replace function public.applygo_dashboard_job_feedback_with_reason_for_device(p_device_hash text, p_person_id text, p_job_id uuid, p_feedback_type text, p_reason_code text, p_note text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'career', 'public', 'pg_temp'
as $function$
declare
  v_code text := nullif(btrim(coalesce(p_reason_code,'')),'');
  v_note text := nullif(btrim(coalesce(p_note,'')),'');
  v_label text;
  v_reason text;
  v_result jsonb;
begin
  if p_feedback_type is null or p_feedback_type not in ('pass','invalid','applied') then
    return jsonb_build_object('ok',false,'error','unsupported_feedback_type');
  end if;
  if v_code is not null and p_feedback_type='applied' then
    return jsonb_build_object('ok',false,'error','reason_code_not_allowed');
  end if;

  v_label := case v_code
    when 'too_senior' then 'Too senior'
    when 'wrong_field' then 'Wrong field / not AI'
    when 'location' then 'Location'
    when 'pay_too_low' then 'Pay too low'
    when 'company_not_fit' then 'Company not a fit'
    when 'already_applied' then 'Already applied / duplicate'
    when 'stale_closed' then 'Stale / closed'
    when 'other' then 'Other'
  end;
  if v_code is not null and v_label is null then
    return jsonb_build_object('ok',false,'error','unsupported_reason_code');
  end if;

  v_reason := left(case when v_label is null then v_note when v_note is null then v_label else v_label||': '||v_note end, 4000);

  -- Device authorization, the job row lock and every state change stay in the existing function.
  v_result := public.applygo_dashboard_job_feedback_for_device(p_device_hash,p_person_id,p_job_id,p_feedback_type,v_reason);
  if v_result is null or coalesce((v_result->>'ok')::boolean,false) is not true then
    return v_result;
  end if;

  if v_code is not null and v_result ? 'feedback_id' then
    update career.job_feedback
       set reason_code=v_code
     where id=(v_result->>'feedback_id')::uuid and person_id=p_person_id;
  end if;

  return v_result || jsonb_build_object('reason_code',v_code,'note',v_note);
end;
$function$;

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

-- Least privilege: no PUBLIC or Supabase browser-role access to either function.
revoke all on function public.applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text) from public;
revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text) from anon';
    execute 'revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text) from authenticated';
    execute 'revoke all on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) from authenticated';
  end if;
  -- The dashboard API calls the RPCs as service_role (Supabase) or applygo_runtime (Neon).
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text) to service_role';
    execute 'grant execute on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text) to applygo_runtime';
    execute 'grant execute on function public.applygo_dashboard_apply_approval_for_device(text,text,uuid,text) to applygo_runtime';
  end if;
end$$;
