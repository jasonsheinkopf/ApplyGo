-- Every dashboard write needs an owner grant (issue #1463, after #1479).
--
-- Migration 029 made approve to apply (and Not now) require an active
-- career.dashboard_access grant with role 'owner'. The other dashboard
-- writes still accepted any active grant, so a device paired as a viewer
-- could change the person's data. This migration gives them the same rule:
--   - public.applygo_dashboard_job_feedback_for_device (body from
--     010_dashboard_applied_feedback.sql): Applied, Pass and Invalid on Jobs
--     and Today, and Dismiss on Near Misses. The reason-chip wrapper
--     public.applygo_dashboard_job_feedback_with_reason_for_device (015)
--     calls it and returns its refusal unchanged, so it is not redefined.
--   - public.applygo_dashboard_promote_job_for_device (body from
--     021_dashboard_near_miss_promote.sql): Near Misses "Move to Jobs".
--   - public.applygo_dashboard_network_action_for_device (body from
--     013_dashboard_networking.sql): Mark invited, Mark accepted and Mark
--     heads-up sent.
-- No later migration redefines any of them. Each keeps its body and gains
-- the check 029 added, right after its existing device (and grant) check:
--   - no active device or no active grant for the person: null, as before
--     (the dashboard API answers 401 device_not_authorized);
--   - an active grant, but no active grant with role = 'owner' for this
--     person on the same credential: {"ok":false,"error":"owner_required"}
--     and nothing is written (the dashboard API answers 403 owner_required).
-- The feedback function used to check only the device; it now also needs the
-- active per-person grant, which every pairing creates and every dashboard
-- read already requires. Reads (the dashboard views, resume links) are
-- unchanged and stay open to viewers.
--
-- This reverses one choice in 029, which left job feedback open to viewers:
-- Pass, Invalid and Dismiss remove a job from the person's list, and Applied
-- records an application, so they are the owner's decisions too.
--
-- Before applying: confirm every device the owner uses has an active owner
-- grant (career.dashboard_access.role = 'owner'). A pairing code inserted
-- without a role defaults to 'viewer', and such a device can no longer use
-- any dashboard button once this applies. The notice at the end lists how
-- many people have active dashboard grants but no active owner grant.
--
-- Same signatures, return types, language, SECURITY DEFINER, search_path,
-- owners and grants (create or replace keeps the owner and grants). The grant
-- block of 013, 015, 021 and 029 is repeated for all three. The feedback
-- function never had one (005 only revokes PUBLIC; the live runtime role got
-- EXECUTE when neon/migrate.mjs provisioned it), so on a fresh database the
-- block also lets applygo_runtime call it, as the dashboard API needs. No
-- table, column or other function changes; writes no rows. Neon only, like
-- 028 and 029: no counterpart in supabase/migrations/.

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
  -- Applied, Pass, Invalid and Dismiss change the person's job list (issue #1463, after #1479): like every
  -- other dashboard write they need an active dashboard_access grant for the person on this credential
  -- (none: null, as for a missing device), and only an active owner grant may write.
  if not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true
  ) then
    return null;
  end if;
  if not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true and a.role='owner'
  ) then
    return jsonb_build_object('ok',false,'error','owner_required');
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
  -- Moving a job to Jobs queues a tailored resume and puts it in the apply path (issue #1463, after #1479):
  -- a viewer grant may read Near Misses, but only an active owner grant for this person may move a job.
  if not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true and a.role='owner'
  ) then
    return jsonb_build_object('ok',false,'error','owner_required');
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

create or replace function public.applygo_dashboard_network_action_for_device(p_device_hash text, p_person_id text, p_action text, p_contact_id uuid, p_application_id uuid default null::uuid, p_job_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'career', 'public', 'pg_temp'
as $function$
declare
  v_contact career.network_contact%rowtype;
  v_app career.application%rowtype;
  v_job_key text;
  v_touch_id uuid;
  v_already boolean := false;
begin
  if p_action is null or p_action not in ('invited','accepted','heads_up') then
    return jsonb_build_object('ok',false,'error','unsupported_network_action');
  end if;

  -- Same device check as job feedback, plus the active per-person grant the dashboard reads require.
  if not exists (
    select 1 from career.dashboard_device d
    where d.credential_hash=p_device_hash and d.active=true and p_person_id=any(d.person_ids)
  ) or not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true
  ) then
    return null;
  end if;
  -- Marking a contact invited, accepted or sent a heads-up records the person's own outreach (issue #1463,
  -- after #1479): a viewer grant may read Networking, but only an active owner grant for this person may write.
  if not exists (
    select 1 from career.dashboard_access a
    where a.token_hash=p_device_hash and a.person_id=p_person_id and a.active=true and a.role='owner'
  ) then
    return jsonb_build_object('ok',false,'error','owner_required');
  end if;

  select * into v_contact
  from career.network_contact
  where id=p_contact_id and person_id=p_person_id
  for update;
  if not found then
    return jsonb_build_object('ok',false,'error','contact_not_found');
  end if;

  if p_action='invited' then
    if v_contact.status in ('invited','accepted','messaged','met') then
      v_already:=true;
    elsif v_contact.status<>'queued' then
      return jsonb_build_object('ok',false,'error','invalid_contact_status','contact_status',v_contact.status);
    else
      update career.network_contact
         set status='invited',invited_at=now(),last_touch_at=now(),updated_at=now()
       where id=v_contact.id
      returning * into v_contact;
      insert into career.network_touch(person_id,contact_id,touch_type,body,status,sent_at)
      values (p_person_id,v_contact.id,'connect_note',v_contact.note_draft,'sent',now())
      returning id into v_touch_id;
    end if;

  elsif p_action='accepted' then
    if v_contact.status in ('accepted','messaged','met') then
      v_already:=true;
    elsif v_contact.status<>'invited' then
      return jsonb_build_object('ok',false,'error','invalid_contact_status','contact_status',v_contact.status);
    else
      update career.network_contact
         set status='accepted',accepted_at=now(),updated_at=now()
       where id=v_contact.id
      returning * into v_contact;
    end if;

  else
    -- The application and its job must both belong to the person.
    select a.* into v_app
    from career.application a
    join career.job_posting j on j.id=a.job_id and j.person_id=p_person_id
    where a.id=p_application_id and a.person_id=p_person_id
    for update of a;
    if not found then
      return jsonb_build_object('ok',false,'error','application_not_found');
    end if;
    if p_job_id is not null and p_job_id<>v_app.job_id then
      return jsonb_build_object('ok',false,'error','application_job_mismatch');
    end if;
    select career.company_key(coalesce(c.canonical_name,j.company)) into v_job_key
    from career.job_posting j left join career.company c on c.id=j.company_id
    where j.id=v_app.job_id;
    if v_contact.company_key is distinct from v_job_key or v_job_key is null then
      return jsonb_build_object('ok',false,'error','contact_not_at_company');
    end if;
    if v_contact.status not in ('accepted','messaged','met') then
      return jsonb_build_object('ok',false,'error','contact_not_connected','contact_status',v_contact.status);
    end if;

    if exists (select 1 from career.network_touch t
               where t.contact_id=v_contact.id and t.application_id=v_app.id
                 and t.touch_type in ('applied_heads_up','referral_ask') and t.status<>'drafted') then
      v_already:=true;
    else
      -- A heads-up an agent drafted for this application becomes the sent touch.
      update career.network_touch
         set status='sent',sent_at=now(),job_id=v_app.job_id,updated_at=now()
       where id=(select t.id from career.network_touch t
                 where t.contact_id=v_contact.id and t.application_id=v_app.id
                   and t.touch_type='applied_heads_up' and t.status='drafted'
                 order by t.created_at desc limit 1)
      returning id into v_touch_id;
      if v_touch_id is null then
        insert into career.network_touch(person_id,contact_id,job_id,application_id,touch_type,status,sent_at)
        values (p_person_id,v_contact.id,v_app.job_id,v_app.id,'applied_heads_up','sent',now())
        returning id into v_touch_id;
      end if;
      -- 'met' is further along than 'messaged' and is kept.
      update career.network_contact
         set status=case when status='met' then 'met' else 'messaged' end,last_touch_at=now(),updated_at=now()
       where id=v_contact.id
      returning * into v_contact;
    end if;
  end if;

  update career.dashboard_device set last_seen_at=now() where credential_hash=p_device_hash and active=true;

  return jsonb_build_object('ok',true,'action',p_action,'already',v_already,'person_id',p_person_id,
    'contact_id',v_contact.id,'contact_status',v_contact.status,'touch_id',v_touch_id,
    'application_id',v_app.id,'job_id',v_app.job_id);
end;
$function$;

-- Least privilege, as in 013, 015, 021 and 029: no PUBLIC or Supabase browser-role access; the runtime roles may
-- call them. create or replace already keeps owner and grants; repeating the block makes a fresh database match.
revoke all on function public.applygo_dashboard_job_feedback_for_device(text,text,uuid,text,text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_job_feedback_for_device(text,text,uuid,text,text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_job_feedback_for_device(text,text,uuid,text,text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_job_feedback_for_device(text,text,uuid,text,text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_job_feedback_for_device(text,text,uuid,text,text) to applygo_runtime';
  end if;
end$$;
revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_promote_job_for_device(text,text,uuid,text) to applygo_runtime';
  end if;
end$$;
revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) to applygo_runtime';
  end if;
end$$;

-- Read-only report: people who can open the dashboard but have no device that may change anything.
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
    raise notice 'applygo 030: % person(s) have active dashboard grants but no active owner grant; their devices can only read the dashboard', v_missing;
  end if;
end$$;
