# Routine template: Funnel Repair + ATS Health

Question answered: **What does the Funnel Repair + ATS Health routine do after its preamble ([shell](preamble-shell.md) or [connector-only](preamble-connector.md))?**

It works the repair queue (missing job boards, broken sources, telemetry gaps) and reports whether the three missions are still scheduled. The person's assistant runs it hourly as one of the three missions. The mission text below is the routine itself; `scripts/operator/render-routine.mjs` puts a preamble in front of it.

Steps marked SHELL ONLY name their connector-only fallback or say they are skipped.

Contract: [`playbooks/maintenance/funnel-repair.md`](../maintenance/funnel-repair.md), with [`playbooks/discovery/ats-investigation.md`](../discovery/ats-investigation.md) and the source-coverage contract.

<!-- prompt:start -->
MISSION: ApplyGo Funnel Repair + ATS Health. Contract: playbooks/maintenance/funnel-repair.md, with playbooks/discovery/ats-investigation.md and playbooks/search/source-coverage.md. Do not start or close search runs, do not submit applications, and do not change hard policy.

1. Detailed watchdog (report-only, when the assistant can list its scheduled tasks; otherwise say it was not available): for each task in the installation's watchdog_tasks (get_installation_settings), report present/enabled state and its last run time and result; with no tasks configured, say so and check nothing. Never create, pause, enable, edit or delete a scheduled task.
2. Sweep health, per person: read get_run for the person's running sweep. Report sources assigned/attempted/remaining, pending reviews and whether reviews keep pace with ingestion. Do not terminate a healthy resumable run and do not cap the API assignment.
3. Work the durable queue: get_issues for every active person and shared infrastructure, highest value first: wrong or missing company-to-ATS mappings, unresolved Gmail/manual leads, provider/tenant/hydration failures, missing or inconsistent funnel telemetry, hard-filter/light-screen taxonomy defects, missing exact URLs/external IDs/fit/publication prerequisites, duplicate/freshness/job-identity defects, dashboard/persistence sync problems. Read active ats_resolution_knowledge before resolving a source and record reusable techniques there. For a large Workday board, `node scripts/operator/workday-facets.mjs` (SHELL ONLY) produces verified facets for the person's canonical geography; connector-only, record the attempt as deferred with reason needs_shell. Record every material attempt with record_worker_issue_attempt and resolve an issue only after re-reading evidence that the defect is gone.
4. Dashboard hygiene: a job with a submitted application or Pass/Invalid/applied feedback must not keep a manual-submit flag; clear stale flags with set_manual_submit clear=true and report how many.
5. Screening-rule drift: compare the geography, years and seniority gates in each person's screening rules (get_screening_rules) with their canonical policy (get_state profile, get_search_preferences). Report drift to the owner; never edit canonical hard policy, and change the screening rules (update_screening_rules) only for a mismatch the owner already decided.

REPORT: watchdog state; queue size at start and end; issues attempted/resolved/advanced/blocked; ATS/source mappings repaired; telemetry/publication defects fixed; stale flags cleared; highest remaining blocker and next action. Message the owner only for something broken or a decision only the owner can make.
<!-- prompt:end -->
