# Scheduled parallel job-board sweep

Question answered: **How does ApplyGo read every watched job board on a schedule without an assistant session, and how do I turn that on?**

A GitHub Actions workflow runs `scripts/sweep/parallel-sweep.mjs` every 6 hours. The script fetches each person's assigned job boards in parallel, saves new postings and rejects only the ones that fail a fixed rule. It uses no model and stores no credential in GitHub. It speeds up retrieval only: the [Job Search Funnel](scheduled-tasks.md) mission still reviews the saved jobs, handles the manual official-page lane and completes the run.

The workflow is **off by default**. A search works without it; the Job Search Funnel mission then fetches the boards itself, more slowly.

Terms used on this page:

- **Source**: one employer job board that ApplyGo reads through the board provider's public API.
- **Run**: one search for one person. A **sweep** is the part of a run that reads every assigned source.
- **Frozen assignment**: the list of sources a run must read, fixed by the server when the run starts.
- **Runner**: the script `scripts/sweep/parallel-sweep.mjs`.
- **Relay**: the `githubrelay` function, which lets the workflow call ApplyGo tools after it verifies the workflow's identity.

## Turn it on

1. Deploy the functions, so that `githubrelay` and `applygomcp` are current ([deploy the functions](../development/deploy-functions.md)).
2. Choose who the sweep covers: in an owner session, call `update_installation_settings` with `scheduled_sweep: {"<person_id>": true}` for each person. The flag is stored on the person (`person_workspace.config.search.scheduled_sweep`), and `get_installation_settings` lists who is covered.
3. Set `APPLYGO_RELAY_URL` (the `githubrelay` URL). Prefer a repository **secret**: GitHub masks it in the log, which is public on a public repository or fork. A repository variable with the same name also works, but its value appears in the log.
4. Run **ApplyGo ATS Sweep** once by hand (`workflow_dispatch`). Read the step summary and `get_run_ingestion`.
5. Set the repository variable `APPLYGO_SWEEP_ENABLED` to `true` to let the schedule run. Unset it to stop.

The workflow never fails for being half set up. Without `APPLYGO_SWEEP_ENABLED` the job is skipped. With it, but without a relay URL, the run ends successfully with one `Sweep not set up` notice. When nobody has `scheduled_sweep` set, the run ends successfully with one `Nobody to sweep` notice.

### Where the settings live

Each firing first asks the relay for the sweep plan: the people with `scheduled_sweep` set and the installation's `sweep_policy` (`career.meta`; read and change it with `get_installation_settings` and `update_installation_settings`).

| Setting | In the database | Default on a new install | Repository override |
| --- | --- | --- | --- |
| People swept | `scheduled_sweep` per person | Nobody | `APPLYGO_SWEEP_PERSON_IDS` (secret or variable, comma-separated) |
| Parallel ingest calls, 1 to 16 | `sweep_policy.concurrency` | 6 | `APPLYGO_SWEEP_CONCURRENCY`, or the `concurrency` input of a manual run |
| New runs a day ([run cap](#run-cap)); `0` turns the limit off | `sweep_policy.max_runs_per_day` | 2 | `APPLYGO_SWEEP_MAX_RUNS_PER_DAY` |
| Hours between new runs ([run cap](#run-cap)); `0` turns the limit off | `sweep_policy.min_run_gap_hours` | 10 | `APPLYGO_SWEEP_MIN_RUN_GAP_HOURS` |

Keep the overrides unset: the database is the one place agents and the dashboard read. A set override wins over the database for the workflow only, and the log line `SWEEP_PLAN` says where the people came from (`people_from: "database"` or `"override"`). If the plan cannot be read (an older deploy) and no override is set, the run fails with `sweep_plan_unavailable`.

### Why no credential is stored in GitHub

The workflow requests a GitHub OIDC token (a short-lived token that GitHub signs for one workflow run; `id-token: write`). The relay verifies it and calls `applygomcp` with the internal token that the deploy workflow set on both functions.

The relay accepts the token only from `.github/workflows/applygo-ats-sweep.yml` on `main` of the repository it was deployed from, for `schedule` and `workflow_dispatch` events. A run from another repository or branch fails with `wrong_workflow`.

The sweep identity is limited ([`sweep-policy.mjs`](../../neon/functions/src/applygo-github-relay/sweep-policy.mjs)):

- It may read the sweep plan (people and `sweep_policy`, nothing else) and call eight tools: `get_state`, `get_run`, `get_run_ingestion`, `start_search_run`, `ingest_ats_sources`, `review_candidates_batch`, `record_search_method` and `enqueue_worker_issue`.
- `start_search_run` may only start or resume an `ats_ingest_v1` sweep.
- `review_candidates_batch` may only record HARD FILTER rejections.
- `record_search_method` may only record a reasoned deferral.

### What the log shows

Logs name no person. The firing starts with one `SWEEP_PLAN {"people":...,"people_from":...,"concurrency":...,"run_cap":{...}}` line. Each person then gets one machine-readable line, `SWEEP {"person":1,...,"run_id":...,"outcome":...,"run_cap":{...}}`, where `person` is the 1-based position in the list of people swept. Logs and the step summary carry counts, outcomes, run IDs and opaque source IDs only: no person IDs, names, companies or job titles.

## What one invocation does

For each person swept, in order and with fresh scope:

1. **Start or continue.** The runner calls `start_search_run` with `ingestion_contract: ats_ingest_v1`. The server resumes the person's running sweep, or starts a new one when none is running ([start or continue](#start-or-continue)).
2. **Screen what is already saved.** It reads `get_run` and `get_state`, and screens saved pending candidates before it fetches anything.
3. **Fetch in parallel.** It splits the sources still owed into contiguous slices (default `4 × concurrency`). At most `concurrency` slices run at once. Every source is its own `ingest_ats_sources` call, so each board gets a full function invocation's CPU and memory. The server's writer lock still serializes the database writes.
4. **Screen after each save.** After each call that saved candidates, one serialized pass applies the [fixed rules](#fixed-screening-rules).
5. **Handle failures.** A permanent source error gets a reasoned same-run deferral. One failed retrieval is retried once. A transport failure leaves the source owed to the next invocation.
6. **Respect the review backlog.** See [review backlog](#review-backlog).

An invocation stops dispatching new sources after `--max-minutes` (default 110). The run stays open, and the next invocation continues it.

### Big boards

Some boards are too large for one call. The runner then reads the board in slices (the `ats_ingest_slice_v1` contract):

| Signal | What the runner does |
| --- | --- |
| A resource-limit refusal (`WORKER_RESOURCE_LIMIT`, HTTP 546) | Switches the source to slices of 500 postings. Each further refusal halves the slice. |
| A receipt that fails with `ats_inventory_timeout` | The same. The server's 45-second retrieval budget ran out, typically on a board that needs one detail request per posting. A timed-out slice is retried from the same cursor at half the size. |
| The slice size would fall below 25 | Fails the source with `slice_floor_reached`. |

An unfinished slice chain resumes from `get_run_ingestion.in_progress_sources` on the next invocation.

### Fixed screening rules

The runner reads `get_run_ingestion(pending_only=true)` and applies only these rules:

- **The operator runner's explicit hard filters:** a terminal lifecycle state, and explicit experience and salary limits.
- **The run's frozen freshness policy (`prefilter_freshness_v1`),** using the same verdict as the server's gate: a high-confidence publication date older than the cap plus the day-precision grace, measured at the run's own clock. The rule applies only while the owner's current policy still matches the frozen one.

A rule match is recorded as a HARD FILTER rejection through `review_candidates_batch`. Everything else stays pending for a reviewer. The runner never recommends, defers or closes a job.

### Review backlog

The server refuses more ingestion while too many saved candidates await review (`review_backlog_blocks_ingestion`). The limit is 25 pending per declared review worker (`parallel_workers`, at most 8; see [ApplyGo MCP](applygo-mcp.md)).

The runner declares 6 review workers, so the limit is 150 pending. That number describes the reviewer capacity behind the sweep, not its fetch concurrency. A local run can change it with `--review-workers` or `APPLYGO_SWEEP_REVIEW_WORKERS`.

When the server refuses, the runner screens and retries. If the held candidates alone exceed the allowance, the invocation stops with `held_for_review`. It then upserts one worker issue (`applygo-parallel-sweep-held:<run_id>`), so that the reviewer knows candidates are waiting.

## Schedule

The workflow fires every 6 hours, at 02:53, 08:53, 14:53 and 20:53 UTC (`53 2-23/6 * * *`). The minute is off the hour to avoid GitHub's top-of-hour backlog. GitHub may delay a scheduled firing and does not guarantee one.

- **No overlap.** The `applygo-ats-sweep` concurrency group has `cancel-in-progress: false`. A firing that arrives while a sweep runs waits for it and is never cancelled. GitHub keeps at most one waiting run per group, so a backlog collapses to one. The job times out after 130 minutes, well inside the interval.
- **Not a core mission.** This workflow is not one of the three scheduled missions in [scheduled missions](scheduled-tasks.md). It has no watchdog role and never creates, pauses or edits a scheduled task.

## Start or continue

The server decides whether a firing starts or continues a run. Under the writer lock, `start_search_run` with `ats_ingest_v1` looks for the person's `running` full-watchlist sweep:

| Server finds | Result |
| --- | --- |
| One running sweep | Returns that run with `resumed: true` and inserts nothing. It does not matter whether the sweep or a Job Search Funnel session started it. |
| Two running sweeps | Refuses with `multiple_active_ats_sweeps`. |
| None | Inserts a new run. The runner asks for one only when its [run cap](#run-cap) allows. |

The runner sends one start `request_id` per invocation: `sweep:start:<person>:gha-<run_id>-<attempt>` on Actions, or a timestamp locally. Retries inside the invocation replay that request, so they are idempotent, and every new firing asks the server again. A key shared by several firings would replay the first answer and could pin later firings to a run that has since closed.

In practice:

- **A run opened elsewhere** (for example by the Job Search Funnel) is continued, never duplicated. Both writers ingest only sources still owed in the same frozen assignment.
- **A run whose sources are all accounted for** stays `running` until the Job Search Funnel completes it. The sweep never closes a run. Firings in between only screen pending candidates and report `sources_complete` or `held_for_review`.
- **After the Job Search Funnel closes a run**, the next firing starts a new sweep with a new frozen assignment, subject to the run cap.
- **More held candidates than the review allowance** stop ingestion (`held_for_review`) until a reviewer screens them. Later firings retry automatically.

## Run cap

Continuing an open run is always allowed. Starting a new one is limited, so that a frequent schedule does not start a full sweep at every firing.

Before it calls `start_search_run`, the runner reads `get_state.recent_runs` (the person's five newest runs) and keeps only full-watchlist `ats_ingest_v1` runs:

1. If one of them is `running`, the firing continues it.
2. Otherwise the firing starts a new run only when **fewer than `max_runs_per_day` runs started since 00:00 UTC** and **the newest started at least `min_run_gap_hours` hours ago** (2 and 10 by default). Runs count whoever started them.
3. Otherwise it starts nothing and reports `run_cap_deferred` with the reason (`daily_cap`, `min_gap` or both), `runs_today`, `newest_started_at` and `next_allowed_at`. It still exits successfully, and the step summary shows the reason and the next allowed time.
4. If `get_state` returns no `recent_runs`, the cap cannot be checked. The firing starts nothing and reports `run_cap_deferred` with `recent_runs_unavailable`.

The limits come from the installation's `sweep_policy` (`max_runs_per_day`, `min_run_gap_hours`), or from `APPLYGO_SWEEP_MAX_RUNS_PER_DAY` and `APPLYGO_SWEEP_MIN_RUN_GAP_HOURS` when those are set. Every person swept gets the same limits, counted separately. An explicit `--run-id` (single person, local only) skips the check, because it continues a named run.

With the defaults and the 6-hour schedule, a person gets at most two new runs a day, and the firings in between continue them.

## Listing completeness

The runner treats every source alike; completeness is the server's rule.

- A **whole-board listing** is authoritative. When it no longer carries a lead's posting, that lead's snapshot goes inactive.
- A **slice** and a **recency-window feed** are not authoritative. WordPress RSS sources (`wordpress_rss`) read only the newest 120 days of a feed, at most 20 pages, because the feed keeps old posts with no open or closed flag. A posting that falls out of that window is never retired, and its receipts say `listing_scope: 'recency_window'`. Freshness for these postings comes from their `pubDate`.

See [provider adapters](../ats/hydration.md#provider-adapters) for the provider rules.

## Timing on the run

Every ingest receipt and its `search_run_method` row carry `timing` (`ats_source_timing_v1`): the server's `retrieval_ms` and `persist_ms` for the source, summed over slices for a sliced board.

- `get_run_ingestion.timing` summarizes the latest receipt per source: p50, p90 and max, the slowest sources, and the span from the first to the last receipt.
- `complete_search_run` copies that summary into `summary.sweep_timing` for any `ats_ingest_v1` close, partial ones included.
- The runner prints its own wall time and per-source client timing. These lines carry counts and IDs only.

## Why a GitHub Actions workflow

- **Each board needs its own invocation.** Six boards fetched inside one function invocation would share one invocation's CPU, memory and time limit. A full sweep can take one to two hours, which no single invocation can hold. A scheduler inside the database would need a self-rescheduling state machine to do the same.
- **No stored secret.** The workflow proves its identity with GitHub OIDC, so GitHub holds no ApplyGo credential.
- **The same runner works locally.** It runs over the OAuth MCP endpoint with `--transport mcp` and the [operator config](operator-sweep.md).

## Verification

```sh
node --test scripts/sweep/parallel-sweep.test.mjs neon/functions/src/applygo-github-relay/sweep-policy.test.mjs
node --test neon/functions/src/applygo-mcp/service.test.mjs
npm run verify:pipeline   # phase "Parallel sweep runner": serial and six-way sweeps agree
```
