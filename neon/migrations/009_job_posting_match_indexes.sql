-- Index every arm of the ATS ingestion identity matcher
-- (supabase/functions/applygo-mcp/ats-ingestion.ts, persistIngestion).
--
-- The matcher's lateral subquery ORs four conditions per incoming posting:
-- job_identity_key, (job_source_id, external_job_id), (company_id,
-- external_job_id) and the normalized URL. Without an index on the normalized
-- URL expression the planner filtered all of a person's postings for every
-- incoming row. At ~15.5k postings for one person a 100-posting page took
-- ~6.9 s and ingest_ats_sources failed with SQLSTATE 57014 (statement
-- timeout) even for small boards. With these indexes the planner uses a
-- BitmapOr and the same page takes ~3 ms.
--
-- Applied to production on 2026-10-09 (renumbered from 006 to 009 on 2026-10-12
-- because 006-008 were taken by later merges) with CREATE INDEX CONCURRENTLY; the
-- IF NOT EXISTS forms below are no-ops there and create the indexes on new
-- installations (the migration runner wraps each file in a transaction, so
-- CONCURRENTLY is not used here).
create index if not exists job_posting_person_norm_url_idx
  on career.job_posting (person_id, lower(regexp_replace(split_part(trim(url), '#', 1), '/+$', '')));
create index if not exists job_posting_person_source_external_idx
  on career.job_posting (person_id, job_source_id, external_job_id);
create index if not exists job_posting_person_company_external_idx
  on career.job_posting (person_id, company_id, external_job_id);
