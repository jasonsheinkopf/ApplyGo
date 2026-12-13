# Whole-pipeline verification

Question answered: **How do I prove that the whole search pipeline works, in the code and on my own installation?**

There are two checks, and neither replaces the other. The **repository harness** builds a throwaway database and runs the real service code through a full search with two made-up people; it proves the code. The **controlled live check** walks one real installation through the same stages with the ApplyGo tools; it proves your deployment. A passing harness says nothing about what is deployed.

This page is for a contributor changing `neon/` or the sweep, and for the person or assistant who verifies an installation after setup or after an incident.

Terms used here: a **run** is one search for one person. A **sweep** is the part of a run that reads every assigned employer job board. A **source** is one board. **Ingestion** fetches a source's postings and saves the new ones as candidates for review.

## 1. Repository harness (offline, repeatable)

```sh
# Throwaway local PostgreSQL 16 (any local server where you may create databases and roles):
docker run --rm -d --name applygo-verify -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
npm install --no-save postgres@3.4.9
APPLYGO_VERIFY_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres \
  npm run verify:pipeline -- --evidence pipeline-evidence.json
```

The harness (`scripts/verify/verify-pipeline.mjs`) accepts only a local database host, because it creates and drops databases. It creates `applygo_verify_<random>` and drops it at the end; `--keep` retains it for inspection.

CI runs the same command in the `pipeline` job of `.github/workflows/ci-pipeline.yml` on pull requests that change `neon/`, `scripts/sweep/` or the harness, and keeps `pipeline-evidence.json` as a build artifact.

### What it runs

The harness has three phases.

1. **Fresh installation.** It applies every file in `neon/migrations/` in order, then `neon/seeds/seed.sql` and `neon/seeds/seed_playbooks.sql`, as the [install guide](../getting-started/install.md) prescribes.
2. **SQL regressions.** It runs every `neon/validation/*_regression.sql` file and `smoke_test.sql`. Each runs in a transaction and rolls back.
3. **A search through the real service code.** It transpiles `service.ts`, `control.ts`, `completion.ts`, `ats-ingestion.ts` and `ats-fetch.mjs` unchanged and calls them through `callTool` with owner grants for synthetic people. Only the HTTP transport to the public job boards is replaced, by fixture boards. Production code handles every response: identity, persistence, receipts, guards, screening writes, completion gates and the dashboard snapshot.

### What it checks

The table lists the main groups. The evidence file names every individual check and its result.

| Pipeline stage | Checks |
| --- | --- |
| Frozen retrieval | `start_search_run` freezes the full list of watched sources plus the manual lane. A second start (an interrupted worker) resumes the same running sweep. A source outside the assignment is refused. |
| Empty and failed sources | A board with zero postings records `succeeded` with 0 observed. An HTTP 503 records `failed`, which means unknown coverage and never "empty". A later retry replaces the failure. |
| Identity and persistence | Distinct provider IDs that share one careers URL path (`?gh_jid=`) persist as distinct jobs. Each is saved as a `shadow_candidate` pending review before any screening. |
| Repeat ingestion | Replaying a `request_id` returns the committed receipt without fetching or writing. Reusing a `request_id` with different input is refused. Fetching an unchanged board again creates no jobs and reopens no reviewed candidates. |
| Changed postings | A changed title updates the same job and reopens only that review. An unchanged recommended job stays reviewed. |
| Backlog guard | With 32 pending reviews, ingestion returns `review_backlog_blocks_ingestion` (409) and makes no board request, job row, receipt or method row. With 3 pending (25 or fewer) it continues. |
| Screening and decisions | Outcomes persist through `upsert_job_posting` and `upsert_candidate_decision`. Re-evaluation updates the row, so there is one decision per candidate. |
| Batch review | A mixed 19-decision `review_candidates_batch` commits in one call. A batch with one unscored recommendation is refused with `recommended_review_requires_fit_score` before any write. |
| Completion gate | Completion is refused while sources are unaccounted or reviews are pending. It succeeds once coverage, manual accounting, decisions and the seven cumulative funnel stages agree. A closed run refuses further ingestion. |
| Official-evidence gate | A scored recommendation whose only evidence is a generic careers URL is hidden from the dashboard. A verified job-specific recommendation is shown. Shadow candidates are never shown. |
| Dashboard output | `applygo_dashboard_snapshot_for_device` and `get_dashboard_status` agree. The dashboard's search status equals `get_run_ingestion` for run state, coverage, pending and candidate counts. |
| Manual-submit flag | `set_manual_submit` sets the three snapshot keys on a recommended job, and the Jobs view shows it without changing its rows or order. An exact retry replays the original time. Another person or an unknown reason is refused. An `applied` event clears the flag. |
| Application task queue | See [the queue checks](#application-task-queue-checks) below. |
| Lead email intake | A sanitized fixture through `ingest_lead_email` creates four `lead_email` watches, `public_api` sources for the supported boards only, and `ats_resolution` issues for the rest. An overlapping run with a new `request_id` replays the receipts without new rows. |
| Person isolation | Person B sweeps a company both people watch into B-scoped rows only. B cannot read or ingest into A's run, and A's grant cannot act for B. One person's completion never blocks the other. B's dashboard device never sees A's jobs or run. |

The harness also covers the listing prefilter and its ledger, sliced ingestion of large boards, each supported board provider, the settings tools, the setup records and the outreach tools.

#### Application task queue checks

`application_task_queue_regression.sql` and the service phase together prove the rules that [auto-apply](../automation/auto-apply.md) depends on:

- A lease is refused until the owner turns auto-apply on, and nothing is queued.
- Five database sessions each hold a lease at once and get five different tasks (`FOR UPDATE SKIP LOCKED`).
- Five workers drain 20 tasks through the tools; each task is leased and submitted exactly once.
- An expired lease returns to the queue, and its old holder can neither renew nor fail it.
- A replayed completion, under the same or a new `request_id`, never adds a second application event.
- A CAPTCHA stop sets the manual-submit flag and is retried at most once a day.
- `needs_human` is not retried. Errors back off and stop after three attempts.
- Queue reads are person-scoped and never return lease tokens.

### What it cannot prove

These need the live check below. The harness writes the same list into its evidence file.

- Live responses from job-board providers (fixture boards replace the HTTP transport).
- The Neon Functions platform: the deployed bundle, OAuth grants, the connection pooler and statement timeouts under load.
- Your data: real profiles, strategies, watchlists and history, and the migrations actually applied to your database.
- Official-page browsing in the manual lane. Only its accounting rows are exercised.
- Screening judgement. The harness writes fixed outcomes through the same tools.
- The deployed dashboard: the Vercel build, headers and browser rendering.
- Scheduled tasks: registration, pauses and cadence. The harness never touches them.

## 2. Controlled live check

An assistant connected through the ApplyGo connector runs this check against one installation. It uses only ApplyGo tools.

Before you start:

- The database has every migration from your fork's `main`, and `applygomcp` is deployed from the same commit ([deploy the functions](../development/deploy-functions.md)).
- If the installation has scheduled tasks, the person pauses them for the duration, so that two workers do not write to one run. The assistant running this check never resumes, re-enables or edits a scheduled task.

Do the steps for **each active person**, resolved from the database. Reset the person scope between people.

1. Call `get_capabilities` and record `version` and the tool list. Call `get_state` and confirm the workspace is active.
2. Call `start_search_run` with `summary.ingestion_contract="ats_ingest_v1"`. Record `run_id`, `resumed`, and the API and manual assignment sizes. Call it again with a new `request_id`: the same `run_id` must come back with `resumed: true`.
3. Read `get_run` → `source_coverage.unaccounted_source_ids`. Ingest one batch of at most 8 of those IDs (prefer 1 to 3 while reviews are pending). Record each source's `result_status` and `live_postings_observed`. A failure stays a failure.
4. Replay the same call with the same `request_id`. Expect `replayed: true` and an unchanged job count from `get_jobs`.
5. Read `get_run_ingestion`, page the pending candidates, evaluate them under the person's policy and persist the outcomes (`upsert_job_posting`, `upsert_candidate_decision`). Confirm `pending_review_count` falls. If it is above 25, confirm the next ingestion returns `review_backlog_blocks_ingestion` and that job and receipt counts did not change.
6. Ingest one already-reviewed source again in the same run. Expect `new: 0`, no new rows, and no reviewed candidate reopened unless its posting changed.
7. Continue until `unaccounted_source_ids` is empty, or stop at your time budget and leave the run `running`. Account for manual sources with attempted outcomes or reasoned deferrals.
8. Write the seven funnel stages cumulatively and call `complete_search_run`. It completes, or it refuses with a precise gate error. Record which.
9. Open the paired dashboard for that person. Compare **System → Latest search** and **Jobs** with `get_run_ingestion`, `get_run` and `get_dashboard_status` for two or three job IDs.
10. With person B's scope, call `get_run` on person A's `run_id`. It must return `run_person_mismatch`.

Steps 2 and 7 also cover an interrupted worker: the next start must return the same `run_id` and continue from `unaccounted_source_ids`, without fetching completed sources again.

## 3. Evidence template

Record the result with this template. Use run IDs and counts only: no job titles tied to a person, no email bodies, no URLs of private deployments and no credentials. An issue on a public fork is public, so keep person IDs out of it.

```text
ApplyGo pipeline verification: <YYYY-MM-DD>
Repository commit (main): <sha>          Harness: npm run verify:pipeline → <PASSED n/n | FAILED …> (CI run <link>)
Deployed applygomcp version/commit: <get_capabilities.version / deploy sha>
Dashboard production deployment: <Vercel deployment id> @ <sha>, READY <timestamp>
Applied migrations (latest): <file name>

Person <ref 1> (person_id resolved from the database; not repeated in public text)
  run_id: <uuid>  started: <ts>  resumed on 2nd start: <yes/no>  final status: <running|completed|partial|blocked>
  API sources: assigned <n> / attempted <n> / with jobs <n> / empty <n> / failed (unknown) <n> / remaining <n>
  Manual sources: assigned <n> / attempted <n> / deferred with reason <n> / unaccounted <n>
  Candidates: saved <n> / pending reviews <n> / backlog guard observed: <yes/no, count>
  Decisions: selected <n> / deferred <n>   Funnel: retrieved <n> → … → persisted <n>
  Replay: same request_id replayed=<true>, job count unchanged <yes/no>
  Repeat fetch: new 0 <yes/no>, reopened reviews <n> (expected 0 unless changed)
  Dashboard System/Jobs vs get_run_ingestion/get_dashboard_status: <agree | differences>
  Isolation probe (other person's scope on this run): <run_person_mismatch>

Person <ref 2>: …

Blockers / limitations: <exact gate errors, failed sources, unverified boundaries>
Schedules: <paused for the check; not touched by the assistant>
```

## 4. Normal operation and recovery

| Situation | What to do |
| --- | --- |
| Normal operation | The search worker resumes one sweep per person (`start_search_run` resumes), ingests in batches of at most 8 sources, screens before it fetches more (the server enforces the 25-pending-review guard) and completes only through the gate. The dashboard's System view shows whether the sweep can be resumed, is ready to close or is closed. |
| Interrupted worker | Nothing special. The next invocation resumes the same run. Never start a second sweep or relabel a closed run. |
| Failed source | Its coverage stays unknown. Retry it in the same run. A repeated failure goes to the Funnel Repair + ATS Health mission ([ATS investigation](../../playbooks/discovery/ats-investigation.md)). |
| Backlog guard refusal | Evaluate the saved candidates (`get_run_ingestion`), persist the outcomes, then continue. Up to 25 unresolved candidates may stay pending. |
| Completion refused | The error names the gate: `ats_sources_unaccounted`, `ingested_candidates_not_evaluated`, `funnel_counts_inconsistent` or `search_run_completion_blocked`. Fix the accounting, or close the run as `partial` and state the remaining work. |
| Old duplicate or collapsed job identities | Run `plan_identity_recovery` (a dry run), then `apply_identity_recovery` only with the person's approval. |

Who does what:

- **A contributor in the repository** changes code, migrations, the harness and this page.
- **The assistant, through the ApplyGo connector,** runs live sweeps, reads results back, compares the dashboard and fills in the evidence.
- **The person** owns the schedules, the account settings (GitHub, Neon, Vercel) and the decision to resume scheduled tasks. Finishing a repair does not by itself authorize resuming them.
