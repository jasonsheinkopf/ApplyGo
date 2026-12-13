-- Indexes for the pending-review and ingestion-run lookups.
--
-- get_run_ingestion with pending_only=true filters career.job_posting on two
-- description_snapshot keys, and readIngestion filters career.mcp_operation on
-- result->>'run_id'. Neither had a supporting index, so each call scanned the
-- whole table and decompressed every TOASTed snapshot (about 3 s warm and
-- 10 s cold on the canonical runtime). These partial expression indexes cover
-- only pending rows and ingest operations, and their order serves the queries'
-- ORDER BY.
--
-- On the canonical runtime they were created with CREATE INDEX CONCURRENTLY
-- on 2026-10-17, so IF NOT EXISTS makes this a no-op there. migrate.mjs runs
-- each file in a transaction, which CONCURRENTLY cannot use; a fresh database
-- has small tables, so a plain build is fine.
create index if not exists job_posting_pending_review_run_idx
  on career.job_posting (person_id, (description_snapshot->>'_ats_ingest_run_id'), id)
  where (description_snapshot->>'_ats_pending_review') = 'true';

create index if not exists mcp_operation_ingest_run_idx
  on career.mcp_operation (person_id, (result->>'run_id'), created_at)
  where tool = 'ingest_ats_sources';
