-- Installation setup records live in the person's own database (issues #1462, #1465).
--
-- Decided 2026-12-12: the setup checklist's progress and the installation error
-- log are kept in a table in each installation's own database, not in git, so
-- setup can be resumed from any session and the agent can see what went wrong.
-- The repository ships only these empty tables.
--
--   career.setup_step     one row per setup checklist step (AGENTS.md "Setup
--                         checklist"): status, a small detail object, attempts
--                         and timestamps. A step with no row is pending.
--   career.install_error  the installation error log: what failed, where, and
--                         whether it has been resolved. A repeat of an open
--                         error is counted on that row instead of a new one.
--
-- Both tables are installation-level (no person_id). They hold step names,
-- statuses, error codes and short messages, never credentials: the ApplyGo
-- MCP tools (get_setup_progress, record_setup_step, record_install_error,
-- resolve_install_error; supabase/functions/applygo-mcp/setup-records.mjs)
-- redact anything that looks like a secret before writing.
--
-- The trigger keeps the timestamps and the attempt count, so a row written with
-- plain SQL (before the ApplyGo connector exists) behaves the same as one
-- written through the MCP tools.
--
-- Additive and idempotent: new tables, one trigger function, one trigger, an
-- index and grants. Writes no rows; changes no existing object. Neon only,
-- like 028 and 029.

create table if not exists career.setup_step (
  step_key text primary key check (step_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  status text not null default 'pending'
    check (status in ('pending','in_progress','done','skipped','blocked','failed')),
  -- Short, non-secret facts about the step (what was verified, what is missing).
  -- The tools allow 4,000 JSON characters; jsonb's text form adds spaces, hence 8,000 here.
  detail jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and length(detail::text) <= 8000),
  -- Number of times the step entered in_progress.
  attempts integer not null default 0 check (attempts >= 0),
  -- Start of the latest attempt, and when the step became done or skipped.
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Who wrote the row last: an agent or client name, never a credential.
  updated_by text check (updated_by is null or length(updated_by) between 1 and 80)
);

create table if not exists career.install_error (
  id uuid default gen_random_uuid() primary key,
  occurred_at timestamptz not null default now(),
  last_occurred_at timestamptz not null default now(),
  occurrences integer not null default 1 check (occurrences >= 1),
  -- The setup step the error happened in, when there is one.
  step_key text check (step_key is null or step_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- The part that failed (database, functions, dashboard, connector, ...).
  component text not null check (component ~ '^[a-z][a-z0-9_.-]{0,59}$'),
  -- A short machine-readable code (HTTP_401, 42P01, deploy_failed, ...).
  code text not null check (length(code) between 1 and 120),
  message text not null check (length(message) between 1 and 2000),
  context jsonb not null default '{}'::jsonb
    check (jsonb_typeof(context) = 'object' and length(context::text) <= 8000),
  recorded_by text check (recorded_by is null or length(recorded_by) between 1 and 80),
  resolved_at timestamptz,
  resolved_by text check (resolved_by is null or length(resolved_by) between 1 and 80),
  resolution text check (resolution is null or length(resolution) between 1 and 1000),
  constraint install_error_resolution_shape check (resolved_at is not null or (resolved_by is null and resolution is null))
);

-- The open errors, newest first (get_setup_progress).
create index if not exists install_error_open_idx
  on career.install_error (last_occurred_at desc) where resolved_at is null;

-- Timestamps and attempts for every write path (MCP tool or plain SQL upsert).
create or replace function career.setup_step_stamp()
 returns trigger
 language plpgsql
 set search_path to 'career', 'pg_temp'
as $function$
declare
  v_old_status text := case when tg_op = 'UPDATE' then old.status end;
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.created_at := old.created_at;
    new.attempts := greatest(coalesce(new.attempts, 0), old.attempts);
  end if;
  if new.status = 'in_progress' and v_old_status is distinct from 'in_progress' then
    new.attempts := coalesce(new.attempts, 0) + 1;
    new.started_at := now();
  end if;
  if new.status in ('done', 'skipped') then
    new.completed_at := case when v_old_status = new.status then coalesce(old.completed_at, now()) else now() end;
  else
    new.completed_at := null;
  end if;
  return new;
end;
$function$;

drop trigger if exists setup_step_stamp_trg on career.setup_step;
create trigger setup_step_stamp_trg
  before insert or update on career.setup_step
  for each row execute function career.setup_step_stamp();

-- Closed by default, like the other career tables; the functions' runtime role reads and writes.
revoke execute on function career.setup_step_stamp() from public;
alter table career.setup_step enable row level security;
alter table career.install_error enable row level security;
revoke all on career.setup_step, career.install_error from public;

do $$
begin
  -- Supabase API roles exist only on the Supabase control plane, not on Neon.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on career.setup_step, career.install_error from anon';
    execute 'revoke execute on function career.setup_step_stamp() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on career.setup_step, career.install_error from authenticated';
    execute 'revoke execute on function career.setup_step_stamp() from authenticated';
  end if;
  -- The ApplyGo functions connect as applygo_runtime (Neon) or service_role (Supabase).
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update on career.setup_step, career.install_error to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'applygo_runtime') then
    execute 'grant select, insert, update on career.setup_step, career.install_error to applygo_runtime';
  end if;
end;
$$;
