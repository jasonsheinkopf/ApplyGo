-- A person's screening rules live in their database, versioned with their search profile.
--
-- career.job_search_profile.screening_rules holds the ordered screening pack that the operator review
-- scripts (scripts/operator/review-queue.mjs, review-loop.mjs) apply to saved jobs before any reviewer reads
-- them: {schema_version: 1, label?, preferred_days?, tags?, rules: [...], default?}. '{}' means no pack is
-- stored; then nothing is screened out and every saved job goes to review.
--
-- The discovery filters that scripts/operator/startup-leads.mjs reads need no column: they are stored under
-- the existing source_policy jsonb as source_policy.discovery, next to listing_prefilter.
--
-- Both are read with the MCP tool get_screening_rules and changed with update_screening_rules, which bumps
-- job_search_profile.version and keeps the previous value in career.strategy_change, as the other owner
-- policy writes do. To move an existing installation's private files into the database, run
-- scripts/operator/import-screening.mjs (dry run by default, --apply to write).
--
-- Additive and idempotent: one new column with a default; existing rows get '{}'. No rows are changed or
-- deleted, and no function, grant or policy changes (the runtime role already has table-level access).

alter table career.job_search_profile
  add column if not exists screening_rules jsonb not null default '{}'::jsonb;

comment on column career.job_search_profile.screening_rules is
  'Ordered screening pack (schema_version 1) applied by the operator review scripts; {} = none stored. Read with get_screening_rules, changed with update_screening_rules.';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'job_search_profile_screening_rules_object'
      and conrelid = 'career.job_search_profile'::regclass
  ) then
    alter table career.job_search_profile
      add constraint job_search_profile_screening_rules_object check (jsonb_typeof(screening_rules) = 'object');
  end if;
end
$$;
