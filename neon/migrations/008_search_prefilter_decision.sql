-- Issue #1313 (design docs/architecture/pre-persistence-hard-filters.md, #1272):
-- compact audit ledger for postings rejected before person-scoped persistence.
--
-- One row is one fetched provider posting that ingest_ats_sources did not insert
-- into career.job_posting because a deterministic hard-policy gate rejected it
-- from authoritative evidence. The first and only gate is high-confidence
-- freshness (prefilter_freshness_v1). Rows store identity, hashes, a reference to
-- the shared ats_job_snapshot observation, the normalized evidence the gate used,
-- and the frozen policy version/fingerprint. They never store descriptions, raw
-- provider payloads or private profile content.
--
-- Additive only: no existing row is rewritten or deleted. The ledger is written
-- in the same transaction as the ingestion receipt that counts it, and rows are
-- immutable apart from the snapshot reference being nulled when shared evidence
-- is deleted with its source.
--
-- Applies identically to supabase/migrations/20261012000000_search_prefilter_decision.sql.

create table if not exists career.search_prefilter_decision (
  id uuid default gen_random_uuid() primary key,
  run_id uuid not null references career.search_run(id) on delete cascade,
  person_id text not null references career.person(id) on delete cascade,
  job_source_id uuid not null references career.company_job_source(id) on delete cascade,
  -- The ingest_ats_sources request whose receipt counts this row.
  request_id text not null,
  external_job_id text not null,
  job_identity_key text,
  content_hash text not null,
  ats_job_snapshot_id uuid references career.ats_job_snapshot(id) on delete set null,
  decision text not null default 'hard_rejected_before_persistence'
    check (decision = 'hard_rejected_before_persistence'),
  reason_code text not null check (reason_code ~ '^[a-z][a-z0-9_]*_v[0-9]+$'),
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  profile_version integer,
  policy_fingerprint text not null,
  gate_version text not null,
  evaluated_at timestamptz not null default now()
);

-- A run records one decision per posting version and source: an exact repeat
-- fetch is counted as known, never written twice. A materially changed posting
-- has a new content hash and is evaluated again.
create unique index if not exists search_prefilter_decision_run_posting_uidx
  on career.search_prefilter_decision (run_id, job_source_id, external_job_id, content_hash);
-- Re-observation lookup across runs, always person-scoped.
create index if not exists search_prefilter_decision_person_posting_idx
  on career.search_prefilter_decision (person_id, job_source_id, external_job_id);
create index if not exists search_prefilter_decision_snapshot_idx
  on career.search_prefilter_decision (ats_job_snapshot_id) where ats_job_snapshot_id is not null;

create or replace function career.search_prefilter_decision_immutable()
returns trigger
language plpgsql
set search_path to 'career','public','pg_temp'
as $function$
begin
  if (to_jsonb(new) - 'ats_job_snapshot_id') is distinct from (to_jsonb(old) - 'ats_job_snapshot_id')
     or (new.ats_job_snapshot_id is not null and new.ats_job_snapshot_id is distinct from old.ats_job_snapshot_id) then
    raise exception 'search_prefilter_decision rows are immutable';
  end if;
  return new;
end;
$function$;

-- Neon has no default-privileges rule that revokes PUBLIC execute on new functions.
revoke execute on function career.search_prefilter_decision_immutable() from public;

drop trigger if exists trg_search_prefilter_decision_immutable on career.search_prefilter_decision;
create trigger trg_search_prefilter_decision_immutable
  before update on career.search_prefilter_decision
  for each row execute function career.search_prefilter_decision_immutable();

comment on table career.search_prefilter_decision is
'Pre-persistence hard-filter ledger (#1272/#1313). One immutable row per fetched posting rejected before career.job_posting insertion, written atomically with the ingest receipt that counts it. Person-scoped; stores identity, hashes, shared snapshot reference, gate evidence and frozen policy fingerprint, never descriptions or raw payloads.';

alter table career.search_prefilter_decision enable row level security;
revoke all on career.search_prefilter_decision from public;
-- Supabase API roles exist only on the Supabase control plane, not on Neon.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on career.search_prefilter_decision from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on career.search_prefilter_decision from authenticated';
  end if;
end;
$$;
