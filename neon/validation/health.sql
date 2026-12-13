-- ApplyGo read-only database health report. Runs on a Neon database (no extensions needed).
-- A healthy installation returns zero missing or unexpected tables, zero RLS gaps, the expected
-- views/functions/RPCs, the reference providers, search methods and playbooks, and (once a company
-- source is configured) recent hydration runs.
--
-- The hydrator's schedule is not in the database: it is the Neon trigger `applygo-ats-hydrator`
-- (enabled or disabled by the Deploy Neon functions workflow) plus the GitHub Actions sweep. So this
-- file reads what the schedule leaves behind, `career.ats_hydration_run`, instead of a cron table.
--
-- Keep the expected list equal to EXPECTED_TABLES in scripts/checks/validate_sql.py (checked there).

with expected(name) as (values
 ('agent_playbook'),('application'),('application_event'),('application_task'),('ats_hydration_run'),
 ('ats_hydration_source_result'),('ats_job_snapshot'),('ats_provider'),('ats_resolution_knowledge'),('change_log'),
 ('claim'),('claim_skill'),('company'),('company_bulk_source'),('company_investigation_queue'),('company_job_source'),
 ('computer_resume'),('computer_run'),('computer_worker'),('cover_letter'),('cover_letter_version'),
 ('dashboard_access'),('dashboard_device'),('dashboard_pairing_code'),('education'),('experience'),('fact_issue'),
 ('identity_recovery_action'),('install_error'),('interview_story'),('job_feedback'),('job_keyword'),
 ('job_observation'),('job_posting'),('job_requirement'),('job_requirement_skill'),('job_search_profile'),('keyword'),
 ('keyword_alias'),('keyword_evidence'),('mcp_authorization'),('mcp_client'),('mcp_code'),('mcp_email_checkpoint'),
 ('mcp_grant'),('mcp_operation'),('mcp_setting'),('meta'),('metric'),('network_company_search'),('network_contact'),
 ('network_touch'),('optimizer_run'),('pattern'),('person'),('person_company_watch'),('person_workspace'),
 ('profile_snapshot'),('project'),('publication'),('requirement_claim'),('resume_asset'),('resume_base'),('resume_claim_usage'),
 ('resume_keyword_observation'),('resume_keyword_usage'),('resume_reference'),('resume_skill_usage'),
 ('resume_version'),('search_candidate_decision'),('search_funnel_metric'),('search_gap'),('search_method'),
 ('search_prefilter_decision'),('search_run'),('search_run_method'),('search_strategy'),('setup_step'),('skill'),
 ('skill_alias'),('source'),('strategy_change'),('worker_issue'),('worker_issue_attempt')
), actual as (
  select c.relname name
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='career' and c.relkind in ('r','p')
)
select 'missing_tables' check_name, count(*)::text value,
       coalesce(string_agg(expected.name,', ' order by expected.name),'') detail
from expected left join actual using(name) where actual.name is null
union all
select 'unexpected_tables', count(*)::text,
       coalesce(string_agg(actual.name,', ' order by actual.name),'')
from actual left join expected using(name) where expected.name is null
union all
select 'rls_disabled_tables', count(*)::text,
       coalesce(string_agg(c.relname,', ' order by c.relname),'')
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='career' and c.relkind in ('r','p') and not c.relrowsecurity
union all
select 'career_views', count(*)::text,
       coalesce(string_agg(c.relname,', ' order by c.relname),'')
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='career' and c.relkind='v'
union all
select 'career_functions', count(*)::text,
       coalesce(string_agg(p.proname,', ' order by p.proname),'')
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='career'
union all
select 'ats_service_rpcs', count(*)::text,
       coalesce(string_agg(p.proname,', ' order by p.proname),'')
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname like 'career_ats_%'
union all
select 'reference_ats_providers', count(*)::text,
       coalesce(string_agg(provider_key,', ' order by provider_key),'')
from career.ats_provider
union all
select 'reference_search_methods', count(*)::text,
       coalesce(string_agg(method_key,', ' order by method_key),'')
from career.search_method
union all
select 'runtime_playbooks', count(*)::text,
       coalesce(string_agg(key,', ' order by key),'')
from career.agent_playbook where active
union all
-- The hourly trigger leaves about 24 runs a day. Zero with active sources means the trigger is off
-- or failing (see docs/troubleshooting/health-checks.md, step 3); zero with no sources is normal.
select 'hydration_runs_last_24h', count(*)::text,
       coalesce('latest ' || to_char(max(started_at) at time zone 'UTC','YYYY-MM-DD HH24:MI') || ' UTC',
                'none; active sources: ' || (select count(*) from career.company_job_source where active))
from career.ats_hydration_run where started_at > now() - interval '24 hours';

-- Security-sensitive API grants. Expected: no anon/authenticated grants on the ATS service RPCs
-- (those roles exist only on the retired backend; on Neon they are simply absent). The functions'
-- runtime role, applygo_runtime, may hold EXECUTE.
select routine_name, grantee, privilege_type
from information_schema.routine_privileges
where routine_schema='public'
  and routine_name like 'career_ats_%'
  and grantee in ('anon','authenticated','service_role','applygo_runtime')
order by routine_name,grantee;

-- Runtime freshness/telemetry summary. Empty snapshots are valid before any
-- company source has been configured; errors must be inspected rather than
-- interpreted as zero jobs.
select
  (select count(*) from career.company_job_source where active) as active_sources,
  (select count(*) from career.ats_job_snapshot where active) as active_snapshots,
  (select max(started_at) from career.ats_hydration_run) as latest_hydration_started_at,
  (select max(completed_at) from career.ats_hydration_run) as latest_hydration_completed_at,
  (select status from career.ats_hydration_run order by started_at desc limit 1) as latest_hydration_status;

