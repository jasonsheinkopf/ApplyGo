-- Issue #1336: application task queue with leasing for parallel submit agents.
--
-- One row is one person's recommended job waiting for, or handled by, an apply
-- agent. N agents drain the queue concurrently: each lease claims exactly one
-- task with FOR UPDATE SKIP LOCKED, carries a TTL and a fresh lease_token, and
-- ends with an outcome. An expired lease returns to the queue (or to error once
-- attempts are exhausted), so a crashed agent never strands a job.
--
-- The applygo-mcp tools lease_application_task, renew_application_task,
-- complete_application_task and get_application_tasks are the only writers in
-- normal operation. They own the policy gate (workspace config auto_apply),
-- request_id receipts, and the application/manual-submit writes that a
-- completion makes in the same transaction. These functions are the mechanism:
-- eligibility, enqueue, stale-lease recovery and the skip-locked lease.
--
-- Additive only: no existing row is rewritten or deleted.
--
-- Identical files: supabase/migrations/20261014120000_application_task_queue.sql and
-- neon/migrations/011_application_task_queue.sql.

create table if not exists career.application_task (
  id uuid default gen_random_uuid() primary key,
  person_id text not null references career.person(id) on delete cascade,
  job_id uuid not null references career.job_posting(id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued','leased','submitted','captcha_blocked','needs_human','error')),
  -- Apply platform the engine will use (greenhouse, workday, ashby, lever, gem, other).
  provider text not null default 'other',
  -- The current lease while status='leased'; afterwards the last lease, kept so a
  -- late or replayed completion can be matched to the lease that made it.
  lease_owner text check (lease_owner is null or length(lease_owner) between 1 and 200),
  lease_token uuid,
  leased_at timestamptz,
  lease_expires_at timestamptz,
  -- Number of leases taken. Each lease is one attempt.
  attempts integer not null default 0 check (attempts >= 0),
  -- Earliest time a captcha_blocked or error task may be leased again.
  not_before timestamptz,
  -- Compact outcome of the last lease: event, outcome, reason, detail, lease token/owner, time.
  last_result jsonb not null default '{}'::jsonb check (jsonb_typeof(last_result) = 'object'),
  -- Private references only (a path or Drive file id), never file contents.
  resume_ref text check (resume_ref is null or length(resume_ref) <= 500),
  record_ref text check (record_ref is null or length(record_ref) <= 500),
  application_event_id uuid references career.application_event(id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint application_task_person_job_key unique (person_id, job_id),
  -- A leased task always has a live lease; any other status has no expiry.
  constraint application_task_lease_shape check (
    case when status = 'leased'
      then lease_owner is not null and lease_token is not null and leased_at is not null and lease_expires_at is not null
      else lease_expires_at is null
    end
  )
);

-- The lease scan: one person's leasable tasks.
create index if not exists application_task_person_status_idx
  on career.application_task (person_id, status, not_before);
-- Stale-lease recovery scan.
create index if not exists application_task_lease_expiry_idx
  on career.application_task (lease_expires_at) where status = 'leased';
create index if not exists application_task_job_idx
  on career.application_task (job_id);

comment on table career.application_task is
'Application task queue (#1336). One row per person+job. Apply agents lease with FOR UPDATE SKIP LOCKED and a TTL, renew, and complete with an outcome: submitted (records the application event), captcha_blocked or needs_human (sets the manual-submit flag), error (retry later). Expired leases return to the queue. Person-scoped; written through applygo-mcp tools.';

-- Platform from the job URL; the engine needs it to pick a runner.
create or replace function career.application_task_provider(p_url text)
returns text
language sql
immutable
set search_path to 'career','public','pg_temp'
as $function$
  select case
    when p_url ~* '^https?://([a-z0-9-]+\.)*greenhouse\.io/' then 'greenhouse'
    when p_url ~* '^https?://[a-z0-9-]+(\.wd[0-9]+)?\.myworkdayjobs\.com/' then 'workday'
    when p_url ~* '^https?://jobs\.ashbyhq\.com/' then 'ashby'
    when p_url ~* '^https?://jobs\.lever\.co/' then 'lever'
    when p_url ~* '^https?://jobs\.gem\.com/' then 'gem'
    else 'other'
  end;
$function$;

-- A job is eligible while it is a visible, scored recommendation with no
-- submitted application. Same submitted rule as set_manual_submit and the
-- dashboard Pipeline panel: planning-only application rows do not count.
create or replace function career.application_task_job_eligible(p_job_id uuid)
returns boolean
language sql
stable
set search_path to 'career','public','pg_temp'
as $function$
  select coalesce((
    select j.status = 'recommended'
       and j.fit_score is not null
       and career.dashboard_job_link_verified(j.id)
       and not exists (
         select 1 from career.application ap
         where ap.person_id = j.person_id and ap.job_id = j.id
           and (ap.applied_at is not null
                or lower(coalesce(ap.status,'')) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')))
    from career.job_posting j
    where j.id = p_job_id
  ), false);
$function$;

-- Queue every eligible job of one person that has no task yet. Idempotent.
-- The caller owns the auto-apply policy check.
create or replace function career.enqueue_application_tasks(p_person_id text)
returns integer
language plpgsql
set search_path to 'career','public','pg_temp'
as $function$
declare
  n integer;
begin
  insert into career.application_task (person_id, job_id, provider)
  select j.person_id, j.id,
         case when career.application_task_provider(j.url) <> 'other' then career.application_task_provider(j.url)
              when lower(s.provider_key) in ('greenhouse','workday','ashby','lever','gem') then lower(s.provider_key)
              else 'other' end
  from career.job_posting j
  left join career.company_job_source s on s.id = j.job_source_id
  where j.person_id = p_person_id
    and j.status = 'recommended'
    and career.application_task_job_eligible(j.id)
  on conflict (person_id, job_id) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$function$;

-- Return expired leases of one person to the queue, or to error once the task
-- has used p_max_attempts leases. Rows another session holds are skipped.
-- The last lease token is kept, so a late completion can still be matched.
create or replace function career.recover_application_task_leases(p_person_id text, p_max_attempts integer)
returns integer
language plpgsql
set search_path to 'career','public','pg_temp'
as $function$
declare
  n integer;
begin
  update career.application_task t
     set status = case when t.attempts >= p_max_attempts then 'error' else 'queued' end,
         lease_expires_at = null,
         not_before = null,
         last_result = jsonb_build_object(
           'event', 'lease_expired',
           'lease_owner', t.lease_owner,
           'lease_token', t.lease_token,
           'expired_at', t.lease_expires_at,
           'attempt', t.attempts,
           'exhausted', t.attempts >= p_max_attempts),
         updated_at = now()
   where t.id in (
     select x.id from career.application_task x
      where x.person_id = p_person_id and x.status = 'leased' and x.lease_expires_at <= now()
      for update skip locked);
  get diagnostics n = row_count;
  return n;
end;
$function$;

-- Lease one task of one person. Concurrent callers never receive the same
-- task: the candidate row is locked with FOR UPDATE SKIP LOCKED, so a second
-- session moves on to the next row instead of waiting or double-leasing.
-- Highest fit first, then oldest. Returns null when nothing is leasable.
create or replace function career.lease_application_task(
  p_person_id text,
  p_lease_owner text,
  p_ttl_seconds integer,
  p_max_attempts integer,
  p_provider text default null
)
returns career.application_task
language plpgsql
set search_path to 'career','public','pg_temp'
as $function$
declare
  picked uuid;
  leased career.application_task;
begin
  if p_lease_owner is null or length(p_lease_owner) not between 1 and 200 then
    raise exception 'application_task_invalid_lease_owner';
  end if;
  if p_ttl_seconds is null or p_ttl_seconds not between 60 and 3600 then
    raise exception 'application_task_invalid_ttl';
  end if;
  select t.id into picked
    from career.application_task t
    join career.job_posting j on j.id = t.job_id and j.person_id = t.person_id
   where t.person_id = p_person_id
     and t.attempts < p_max_attempts
     and (t.status = 'queued'
          or (t.status in ('captcha_blocked','error') and t.not_before is not null and t.not_before <= now()))
     and (p_provider is null or t.provider = p_provider)
     and career.application_task_job_eligible(j.id)
   order by j.fit_score desc nulls last, t.created_at, t.id
   limit 1
   for update of t skip locked;
  if picked is null then
    return null;
  end if;
  update career.application_task
     set status = 'leased',
         lease_owner = p_lease_owner,
         lease_token = gen_random_uuid(),
         leased_at = now(),
         lease_expires_at = now() + make_interval(secs => p_ttl_seconds),
         attempts = attempts + 1,
         not_before = null,
         updated_at = now()
   where id = picked
  returning * into leased;
  return leased;
end;
$function$;

-- Neon has no default-privileges rule that revokes PUBLIC execute on new functions.
revoke execute on function career.application_task_provider(text) from public;
revoke execute on function career.application_task_job_eligible(uuid) from public;
revoke execute on function career.enqueue_application_tasks(text) from public;
revoke execute on function career.recover_application_task_leases(text, integer) from public;
revoke execute on function career.lease_application_task(text, text, integer, integer, text) from public;

alter table career.application_task enable row level security;
revoke all on career.application_task from public;
-- Supabase API roles exist only on the Supabase control plane, not on Neon.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on career.application_task from anon';
    execute 'revoke execute on function career.application_task_provider(text), career.application_task_job_eligible(uuid), career.enqueue_application_tasks(text), career.recover_application_task_leases(text, integer), career.lease_application_task(text, text, integer, integer, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on career.application_task from authenticated';
    execute 'revoke execute on function career.application_task_provider(text), career.application_task_job_eligible(uuid), career.enqueue_application_tasks(text), career.recover_application_task_leases(text, integer), career.lease_application_task(text, text, integer, integer, text) from authenticated';
  end if;
end;
$$;
