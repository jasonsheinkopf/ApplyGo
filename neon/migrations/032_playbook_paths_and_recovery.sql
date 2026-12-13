-- Runtime playbook rows follow the move from agents/ to playbooks/ (issue #1461).
--
-- career.agent_playbook holds compact copies of six core playbooks
-- (neon/seeds/seed_playbooks.sql). Rows seeded before 2026-12-12 still name
-- the old repository paths (agents/<file>.md), describe the Supabase
-- connector, and carry the retired GitHub control-mailbox fallback. This
-- migration brings those rows to the current seed:
--   - instruction_source, ats_scope.instruction_source and
--     application_reconciliation.canonical_contract: agents/<file>.md becomes
--     playbooks/<group>/<file>.md (the old paths are one-line redirect stubs
--     for one release);
--   - connector_recovery_protocol: retry the ApplyGo connector, then report a
--     blocker (playbooks/shared.md rules 14-18); the github_oidc_fallback key
--     is removed from the content (the mailbox path no longer exists);
--   - career_system_manifest: canonical_store and source_repository describe
--     the Neon database and playbooks/.
-- A row whose content changes gets version + 1 and a new updated_at.
--
-- Idempotent: rows are matched by key and changed only where the new content
-- differs, so a second run (or a run after the new seed) changes nothing. No
-- row is inserted or deleted, and keys this migration does not name are kept.
-- On a new database the table is empty here and the seed loads the new rows.

with path_map(old_path, new_path) as (
  values
    ('agents/shared.md', 'playbooks/shared.md'),
    ('agents/evidence-capture.md', 'playbooks/setup/evidence-capture.md'),
    ('agents/production-search.md', 'playbooks/search/production-search.md'),
    ('agents/source-coverage.md', 'playbooks/search/source-coverage.md'),
    ('agents/application-state.md', 'playbooks/applications/application-state.md'),
    ('agents/company-discovery.md', 'playbooks/discovery/company-discovery.md'),
    ('agents/resume-generation.md', 'playbooks/applications/resume-generation.md'),
    ('agents/optimizer.md', 'playbooks/maintenance/optimizer.md')
),
base as (
  select p.key, p.content - 'github_oidc_fallback' as c
  from career.agent_playbook p
  where p.key in ('career_system_manifest', 'evidence_capture', 'job_search',
                  'company_discovery', 'resume_generation', 'search_optimizer')
),
top_level as (
  select b.key,
    b.c
    || case when b.c ? 'instruction_source' then jsonb_build_object('instruction_source',
         coalesce((select m.new_path from path_map m where m.old_path = b.c->>'instruction_source'), b.c->>'instruction_source'))
       else '{}'::jsonb end
    || case when b.c ? 'connector_recovery_protocol' then jsonb_build_object('connector_recovery_protocol',
         'Use the ApplyGo connector (MCP tools) first. For one logical transient connector/safety/transport failure, retry progressively narrower/simpler equivalents up to five total attempts; stop immediately on deterministic SQL/schema/constraint errors. If the connector stays unavailable, stop the dependent work and report CONTROL_PATH_BLOCKED with what was tried; there is no second control path. Never guess required canonical state.')
       else '{}'::jsonb end
    || case when b.key = 'career_system_manifest' and b.c ? 'canonical_store' then jsonb_build_object('canonical_store',
         'Neon database applygo_production, schema career')
       else '{}'::jsonb end
    || case when b.key = 'career_system_manifest' and b.c ? 'source_repository' then jsonb_build_object('source_repository',
         'GitHub playbooks/ and migrations are the version-controlled source; career.agent_playbook is the runtime mirror')
       else '{}'::jsonb end
    as c
  from base b
),
nested as (
  select t.key,
    case when jsonb_typeof(t.c->'application_reconciliation') = 'object' and t.c->'application_reconciliation' ? 'canonical_contract'
      then jsonb_set(t.c, '{application_reconciliation,canonical_contract}', to_jsonb(
        coalesce((select m.new_path from path_map m where m.old_path = t.c#>>'{application_reconciliation,canonical_contract}'),
                 t.c#>>'{application_reconciliation,canonical_contract}')))
      else t.c end as c
  from (
    select x.key,
      case when jsonb_typeof(x.c->'ats_scope') = 'object' and x.c->'ats_scope' ? 'instruction_source'
        then jsonb_set(x.c, '{ats_scope,instruction_source}', to_jsonb(
          coalesce((select m.new_path from path_map m where m.old_path = x.c#>>'{ats_scope,instruction_source}'),
                   x.c#>>'{ats_scope,instruction_source}')))
        else x.c end as c
    from top_level x
  ) t
)
update career.agent_playbook p
set content = n.c,
    version = p.version + 1,
    updated_at = now()
from nested n
where p.key = n.key
  and p.content is distinct from n.c;
