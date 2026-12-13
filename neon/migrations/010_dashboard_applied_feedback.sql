-- Dashboard "Applied" action: the owner tells ApplyGo directly that he applied.
--
-- Under the submission truth contract (agents/application-state.md) an explicit
-- user statement is authoritative submission evidence, alongside Gmail. This
-- extends the device-authorized job feedback RPC with feedback_type 'applied'
-- and makes it produce the same canonical state as the applygo-mcp
-- record_application_event tool for an 'applied' event:
--   * one career.application row per person+job (reused when it exists,
--     status 'applied', applied_at set once and never overwritten);
--   * one career.application_event 'applied' row with source_type 'dashboard'
--     and the stable key source_external_id 'dashboard:<job_id>:applied';
--   * career.job_posting.status = 'applied';
--   * one career.job_feedback 'applied' row for the feedback history.
--
-- The canonical write logic lives in TypeScript (supabase/functions/applygo-mcp/
-- service.ts, record_application_event), which this SECURITY DEFINER SQL
-- function cannot call. The minimal equivalent is therefore implemented here,
-- inside the same device authorization and job row lock as Pass/Invalid. It
-- matches the application by person+job exactly as record_application_event
-- does, so a later Gmail confirmation for the same job attaches its own event to
-- this application instead of creating a second one, and keeps applied_at.
--
-- Idempotent: when the job already has a confirmed application (from Gmail, the
-- MCP tool or an earlier click) the call is a successful no-op and writes
-- nothing. Pass/Invalid behavior is unchanged.
--
-- Applies identically to supabase/migrations/20261012120000_dashboard_applied_feedback.sql.
-- CREATE OR REPLACE keeps the function's owner and existing grants/revokes.

alter table career.job_feedback drop constraint if exists job_feedback_feedback_type_check;
alter table career.job_feedback add constraint job_feedback_feedback_type_check
  check (feedback_type in ('pass','invalid','applied'));

create or replace function public.applygo_dashboard_job_feedback_for_device(p_device_hash text, p_person_id text, p_job_id uuid, p_feedback_type text, p_reason text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'career', 'public', 'pg_temp'
as $function$
declare
  v_job career.job_posting%rowtype;
  v_app career.application%rowtype;
  v_feedback_id uuid;
  v_event_id uuid;
  v_reason text;
  v_key text;
begin
  if p_feedback_type is null or p_feedback_type not in ('pass','invalid','applied') then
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

  if p_feedback_type='applied' then
    v_key:='dashboard:'||p_job_id::text||':applied';

    -- Same application match as record_application_event: person + job.
    select * into v_app
    from career.application
    where person_id=p_person_id and job_id=p_job_id
    order by created_at
    limit 1
    for update;

    -- Already a confirmed application (same predicate the dashboard uses to hide
    -- jobs), or this exact dashboard event exists: successful no-op.
    if (found and (v_app.applied_at is not null
          or lower(v_app.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')))
       or exists (select 1 from career.application_event e
                  where e.person_id=p_person_id and e.source_type='dashboard' and e.source_external_id=v_key) then
      update career.dashboard_device set last_seen_at=now() where credential_hash=p_device_hash and active=true;
      return jsonb_build_object('ok',true,'already_applied',true,'person_id',p_person_id,'job_id',p_job_id,
        'feedback_type','applied','application_id',v_app.id,'application_status',v_app.status);
    end if;

    if v_app.id is null then
      insert into career.application(person_id,job_id,status,applied_at,source_channel,notes)
      values (p_person_id,p_job_id,'applied',now(),'dashboard',coalesce(v_reason,'Marked applied from the ApplyGo dashboard.'))
      returning * into v_app;
    else
      -- Pre-application row (planned/materials_ready/...): advance to applied.
      update career.application
         set status='applied',applied_at=coalesce(applied_at,now()),updated_at=now()
       where id=v_app.id
      returning * into v_app;
    end if;

    insert into career.application_event(person_id,application_id,job_id,event_type,event_at,source_type,source_external_id,summary,raw_metadata)
    values (p_person_id,v_app.id,p_job_id,'applied',v_app.applied_at,'dashboard',v_key,
            'Owner marked this job applied from the ApplyGo dashboard.',
            jsonb_build_object('channel','dashboard_applied_button','note',v_reason))
    returning id into v_event_id;

    insert into career.job_feedback(person_id,job_id,feedback_type,reason,source)
    values (p_person_id,p_job_id,'applied',v_reason,'dashboard')
    returning id into v_feedback_id;

    update career.job_posting set status='applied' where id=p_job_id and person_id=p_person_id;

    update career.dashboard_device set last_seen_at=now() where credential_hash=p_device_hash and active=true;

    return jsonb_build_object('ok',true,'already_applied',false,'person_id',p_person_id,'job_id',p_job_id,
      'feedback_type','applied','feedback_id',v_feedback_id,'application_id',v_app.id,
      'application_status',v_app.status,'event_id',v_event_id,'reason',v_reason);
  end if;

  insert into career.job_feedback(person_id,job_id,feedback_type,reason,source)
  values (p_person_id,p_job_id,p_feedback_type,v_reason,'dashboard')
  returning id into v_feedback_id;

  update career.job_posting
     set status=case when p_feedback_type='pass' then 'passed' else 'invalid' end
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
$function$;
