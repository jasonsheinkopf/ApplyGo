# Health checks and incidents

Question answered: **Something in ApplyGo looks broken. What do I check, in which order, and how do I record what happened?**

Check the layers below in order, from saved state, before you change anything: known problems, the database, the job-board cache, search runs, the optimizer, and which person the data belongs to. Record each attempt in the installation's own database so that the next session does not repeat a fix that already failed.

Do not weaken row-level security, freshness rules, hard search limits or failure handling to make a check pass. If a layer cannot be verified, report exactly which one and leave the run marked partial. Your assistant follows the same checklist in the [troubleshooting playbook](../../playbooks/maintenance/troubleshooting.md).

## 1. Look for a known problem first

Do this before you try a new fix for a failure that has happened before: ApplyGo "isn't working", a routine reports `CONTROL_PATH_BLOCKED` (the ApplyGo connector stayed unreachable), or a connector symptom returns.

1. Read the installation's open errors. `get_setup_progress` returns them as `open_errors` (table `career.install_error`). Runtime work that is still open is in the repair queue: `career.worker_issue`, with its attempts in `career.worker_issue_attempt` (`get_issues`).
2. Find the closest earlier incident and do not repeat an approach that already failed.
3. Record the new attempt: `record_install_error` for a setup or operating failure, `enqueue_worker_issue` and `record_worker_issue_attempt` for runtime work ([worker issue queue](../automation/worker-queue.md)).
4. Mark it fixed (`resolve_install_error`, `resolve_worker_issue`) only after the affected path has worked end to end. A merged code change alone is not a fix.

These records live in your own database, never in the repository. A repository can be public, and an incident note often carries a name, an address or a URL of your installation. When the ApplyGo connector itself is down and nothing can be written, keep the notes in the chat or your private operator directory and copy them into the database once it is back.

## 2. Database

Run [`neon/validation/health.sql`](../../neon/validation/health.sql) (read-only) against `applygo_production`. Healthy means:

- no missing or unexpected tables compared with the expected list;
- no `career` table with row-level security turned off;
- the expected views, functions and job-board service functions are present;
- the reference job-board providers, search methods and playbooks are loaded (the seeds);
- `hydration_runs_last_24h` is about 24 once a company source is active (the hourly trigger), and may be 0 before any source exists;
- no `anon` or `authenticated` grants on the job-board service functions. Neon has no such roles, so the grants query normally lists only `applygo_runtime`, the role the functions run as.

The file needs no extensions. The hydrator's schedule is not stored in the database. It is the Neon trigger `applygo-ats-hydrator`, which the **Deploy Neon functions** workflow turns on and off, plus the sweep in GitHub Actions if you use it. The report therefore reads what the schedule leaves behind (`career.ats_hydration_run`), and step 3 checks the trigger itself.

CI runs the file on a fresh PostgreSQL 16 database, and `scripts/checks/validate_sql.py` keeps its expected table list equal to the tables the migrations create.

[`neon/validation/smoke_test.sql`](../../neon/validation/smoke_test.sql) checks, inside a transaction that rolls back, that a person, workspace, profile, strategy and optimizer state can be saved and that an incomplete search run cannot be marked completed. The whole migration chain, these SQL checks and a full service sweep also run offline in [whole-pipeline verification](pipeline-verification.md).

## 3. Job-board cache (the hydrator)

The hydrator is the `atshydrator` function. Each hour it fetches the job lists of the registered employer boards and saves them as snapshots. Check in order:

1. Is `atshydrator` deployed? The **Deploy Neon functions** run summary lists each function's URL and smoke check.
2. Is its schedule trigger on? The deploy workflow enables or disables it (`hydrator_trigger`); it runs hourly ([job boards](../ats/hydration.md#schedule)).
3. Is there at least one active supported `company_job_source`?
4. Is there a recent `ats_hydration_run`?
5. Did the source in question succeed, fail, or not get tried?
6. If it succeeded, were snapshots written or updated?
7. If it failed, read the provider, HTTP status and timeout details. A failure means the current job list is unknown, **never** that the employer has zero jobs.

A new installation with no employer sources correctly has no hydration runs worth reading.

## 4. Search runs

The tables `search_run_method` and `search_funnel_metric` show where a run lost candidates.

- A run with many light-screen candidates but very few deep reviews needs its selection telemetry checked. Was the small sample chosen by a stated rule, or biased by source or order?
- If a run is `partial`, read why its completion was refused. Do not force `completed`: the database guard exists to block a completion that cannot be verified.

## 5. The optimizer

The optimizer is the routine that reviews past search runs and adjusts sources and strategy. Read the previous run's `recommended_next_investigation`, inherited status, changes and gaps. When an optimizer run says it added a source or changed the strategy, read that exact row again. When it changed code in GitHub, check later runtime telemetry before you call the behaviour fixed.

## 6. Mixed-up people

When data seems missing or mixed, check the `person_id` first. Confirm the workspace, profile, strategy, jobs and applications all belong to the intended person. Never fix a routing problem by copying data from one person to another.
