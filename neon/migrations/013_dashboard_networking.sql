-- Dashboard alumni networking (issue #1377).
--
-- The networking ledger (career.network_contact, career.network_touch,
-- career.network_company_search) and its three read views were created in the
-- canonical runtime outside the repository migration chain. This migration
-- records them so a fresh installation and the pipeline harness have the same
-- definitions. Every object is created only when it is missing, so on the
-- canonical runtime the existing tables, rows and views are left exactly as
-- they are. The definitions match the canonical catalog as inspected
-- read-only on 2026-10-15, except that person_id has no default here: a
-- reusable migration never names a person (the canonical tables keep theirs).
--
-- It also adds one device-authorized write function for the dashboard,
-- public.applygo_dashboard_network_action_for_device. Like the job feedback
-- RPC it is SECURITY DEFINER and requires an active device whose person_ids
-- include the person, plus an active dashboard_access grant for that person
-- on the same credential (the grant the read views require). Every write
-- checks that the contact belongs to the person; a heads-up also checks that
-- the application and its job belong to the person and that the contact works
-- at that job's company. Repeated clicks are successful no-ops.
--
-- Additive. Applies identically to
-- supabase/migrations/20261015120000_dashboard_networking.sql.

-- Company-name key shared by contacts, searches and the job views.
do $$
begin
  if to_regprocedure('career.company_key(text)') is null then
    execute $f$
      create function career.company_key(t text) returns text language sql immutable as
      $body$ select nullif(trim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(t,'')), '[^a-z0-9]+', ' ', 'g'), '\m(inc|llc|ltd|corp|corporation|co|company|industries|technologies|technology|systems|labs|lab|ai|hq|the|medtech|robotics|automation)\M', ' ', 'g'), '\s+', ' ', 'g')), '') $body$
    $f$;
  end if;
end$$;

create table if not exists career.network_contact (
  id uuid primary key default gen_random_uuid(),
  person_id text not null,
  full_name text not null,
  linkedin_url text,
  headline text,
  company_name text,
  company_id uuid references career.company(id),
  region text check (region = any (array['SF Bay Area','Los Angeles / SoCal','San Diego','California - other'])),
  segment text,
  source text default 'gt_alumni_linkedin',
  connection_degree text,
  note_draft text check (char_length(note_draft) <= 300),
  status text not null default 'queued' check (status = any (array['queued','invited','accepted','ignored','withdrawn','skipped','messaged','met'])),
  planned_send_date date,
  invited_at timestamptz,
  accepted_at timestamptz,
  last_touch_at timestamptz,
  next_action text,
  notes text,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  company_key text generated always as (career.company_key(company_name)) stored,
  constraint network_contact_person_id_linkedin_url_key unique (person_id, linkedin_url)
);
create index if not exists network_contact_status_idx on career.network_contact (person_id, status, planned_send_date);
create index if not exists network_contact_company_key_idx on career.network_contact (person_id, company_key);

create table if not exists career.network_touch (
  id uuid primary key default gen_random_uuid(),
  person_id text not null,
  contact_id uuid not null references career.network_contact(id) on delete cascade,
  job_id uuid references career.job_posting(id),
  application_id uuid references career.application(id),
  touch_type text not null check (touch_type = any (array['connect_note','first_message','chat_ask','chat','thank_you','applied_heads_up','referral_ask','trip_ask','check_in','other'])),
  channel text not null default 'linkedin',
  body text,
  status text not null default 'drafted' check (status = any (array['drafted','sent','replied','no_reply','declined'])),
  sent_at timestamptz,
  replied_at timestamptz,
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index if not exists network_touch_contact_idx on career.network_touch (contact_id);
create index if not exists network_touch_app_idx on career.network_touch (application_id);

create table if not exists career.network_company_search (
  id uuid primary key default gen_random_uuid(),
  person_id text not null,
  company_name text not null,
  search_scope text not null default 'gt_alumni_california',
  alumni_total integer,
  contacts_added integer default 0,
  searched_at timestamptz default now(),
  company_key text generated always as (career.company_key(company_name)) stored
);
create unique index if not exists network_company_search_uq on career.network_company_search (person_id, company_key, search_scope);

-- Read views (canonical definitions). Created only when missing.
do $$
begin
  if to_regclass('career.v_job_contacts') is null then
    execute $v$
      create view career.v_job_contacts as
      select jp.id as job_id, jp.person_id, coalesce(c.canonical_name, jp.company) as company, jp.title, jp.fit_score, jp.status as job_status,
        count(nc.id) as contacts_total,
        count(nc.id) filter (where nc.status = any (array['accepted','messaged','met'])) as contacts_connected,
        count(nc.id) filter (where nc.status = 'invited') as contacts_pending,
        count(nc.id) filter (where nc.status = 'queued') as contacts_queued,
        jsonb_agg(jsonb_build_object('contact_id', nc.id, 'name', nc.full_name, 'headline', nc.headline, 'status', nc.status, 'linkedin_url', nc.linkedin_url)
          order by case nc.status when 'met' then 0 when 'messaged' then 1 when 'accepted' then 2 when 'invited' then 3 else 4 end) filter (where nc.id is not null) as contacts
      from career.job_posting jp
      left join career.company c on c.id = jp.company_id
      left join career.network_contact nc on nc.person_id = jp.person_id
        and nc.company_key = career.company_key(coalesce(c.canonical_name, jp.company))
        and nc.status <> all (array['skipped','withdrawn'])
      group by jp.id, jp.person_id, c.canonical_name, jp.company, jp.title, jp.fit_score, jp.status
    $v$;
  end if;
  if to_regclass('career.v_network_outreach_due') is null then
    execute $v$
      create view career.v_network_outreach_due as
      select a.id as application_id, a.person_id, a.job_id, a.status as application_status, a.applied_at, jp.title,
        coalesce(c.canonical_name, jp.company) as company, nc.id as contact_id, nc.full_name, nc.headline, nc.linkedin_url, nc.status as contact_status,
        case when nc.status = any (array['accepted','messaged','met']) then 'send_applied_heads_up'
             when nc.status = 'invited' then 'wait_for_connection'
             when nc.status = 'queued' then 'send_connection_invite_now'
             else null end as next_step
      from career.application a
      join career.job_posting jp on jp.id = a.job_id
      left join career.company c on c.id = jp.company_id
      join career.network_contact nc on nc.person_id = a.person_id
        and nc.company_key = career.company_key(coalesce(c.canonical_name, jp.company))
        and nc.status <> all (array['skipped','withdrawn','ignored'])
      where a.status <> all (array['rejected','withdrawn','closed'])
        and not exists (select 1 from career.network_touch t
          where t.contact_id = nc.id and t.application_id = a.id
            and t.touch_type = any (array['applied_heads_up','referral_ask']) and t.status <> 'drafted')
    $v$;
  end if;
  if to_regclass('career.v_network_companies_to_search') is null then
    execute $v$
      create view career.v_network_companies_to_search as
      select career.company_key(coalesce(c.canonical_name, jp.company)) as company_key,
        min(coalesce(c.canonical_name, jp.company)) as company, jp.person_id,
        count(*) filter (where jp.fit_score >= 85) as fit_jobs, max(jp.fit_score) as best_fit, max(jp.discovered_at) as last_job_seen,
        bool_or(exists (select 1 from career.application a where a.job_id = jp.id)) as has_application
      from career.job_posting jp
      left join career.company c on c.id = jp.company_id
      where jp.fit_score >= 85
        and not exists (select 1 from career.network_company_search s where s.person_id = jp.person_id and s.company_key = career.company_key(coalesce(c.canonical_name, jp.company)))
        and not exists (select 1 from career.network_contact nc where nc.person_id = jp.person_id and nc.company_key = career.company_key(coalesce(c.canonical_name, jp.company)))
      group by career.company_key(coalesce(c.canonical_name, jp.company)), jp.person_id
      order by bool_or(exists (select 1 from career.application a where a.job_id = jp.id)) desc,
        count(*) filter (where jp.fit_score >= 85) desc, max(jp.fit_score) desc
    $v$;
  end if;
end$$;

-- Dashboard writes: invited, accepted and applied heads-up.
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

-- Least privilege: no PUBLIC or Supabase API-role access to the ledger or the RPC.
alter table career.network_contact enable row level security;
alter table career.network_touch enable row level security;
alter table career.network_company_search enable row level security;
revoke all on career.network_contact, career.network_touch, career.network_company_search from public;
revoke all on career.v_job_contacts, career.v_network_outreach_due, career.v_network_companies_to_search from public;
revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on career.network_contact, career.network_touch, career.network_company_search, career.v_job_contacts, career.v_network_outreach_due, career.v_network_companies_to_search from anon';
    execute 'revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on career.network_contact, career.network_touch, career.network_company_search, career.v_job_contacts, career.v_network_outreach_due, career.v_network_companies_to_search from authenticated';
    execute 'revoke all on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) from authenticated';
  end if;
  -- The dashboard API calls the RPC as service_role (Supabase) or applygo_runtime (Neon).
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function public.applygo_dashboard_network_action_for_device(text,text,text,uuid,uuid,uuid) to applygo_runtime';
    execute 'grant select on career.v_job_contacts, career.v_network_outreach_due, career.v_network_companies_to_search to applygo_runtime';
    execute 'grant select, insert, update, delete on career.network_contact, career.network_touch, career.network_company_search to applygo_runtime';
  end if;
end$$;
