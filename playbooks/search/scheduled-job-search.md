---
id: applygo.scheduled-job-search
version: 6
requires: [applygo.shared, applygo.source-coverage, applygo.production-search, applygo.funnel-stage-integrity]
---

# Scheduled production job-search worker

Question answered: **What current jobs pass the full ApplyGo funnel for each active search-enabled person, and what were the exact counts at every stage?**

The Job Search Funnel routine runs this worker on each scheduled run (hourly by default), one person at a time.

This worker is deliberately narrow. It finds and evaluates jobs. It does **not** reconcile Gmail, ingest emailed AI/user leads, perform broad company discovery, or spend the run repairing ATS/system defects. Those responsibilities belong to the dedicated Gmail worker and funnel-repair worker.

## Critical execution order

The scheduled worker must make durable search progress before expensive broad reads. Otherwise an invocation can finish before `start_search_run`, or leave a created run open before any source attempt.

For each person, after the bounded watchdog and one minimal canonical state load:

1. Call start_search_run with summary.ingestion_contract="ats_ingest_v1". It creates a full-watchlist sweep or returns this person's existing running sweep.
2. Read get_run for that exact ID; retain the immutable full API assignment and separate manual IDs. The remaining API IDs come from source_coverage.unaccounted_source_ids.
3. Resume saved pending candidates before fetching more. Read get_run_ingestion in small pages and persist actual canonical outcomes.
4. Fetch one small batch of explicit assigned source_ids (at most eight; prefer one) through ingest_ats_sources or its documented bridge. Save before filtering, then filter the saved candidates before another fetch. Do not scan global historical snapshots.
5. Persist cumulative seven-stage metrics and selected/deferred decisions; account the manual batch separately. Share useful execution time across people.
6. Complete only when all source, review and telemetry guards pass. At the execution budget retain this SAME run running with exact remaining work for automatic continuation. Genuine incidents may close partial; never fabricate completion.

This ordering is a reliability requirement, not an optimization hint. The watchdog and preflight must remain small enough that they cannot consume the useful execution window before the search run starts.

## Mutual watchdog preflight

Inspect only the three registered ApplyGo workers for reporting. Lifecycle changes are operator-owned. Never automatically re-enable, pause, modify or recreate a task; an automatic re-enable would override an intentional incident pause.

## Person isolation

Discover active, onboarded, search-enabled people from canonical ApplyGo state. Work one explicit `person_id` at a time. Load that person's current profile, hard policy, adaptive strategy, applications, feedback/exclusions, and person-company watches fresh, then discard person-specific context before the next person.

An installation can have more than one person (`alex` and `blair` in the examples); reusable code and prompts must resolve actual person IDs from canonical state rather than hard-code names.

## Source-accounting contract

`playbooks/search/source-coverage.md` is the canonical run-scope contract. For each person, account for every source in that run's frozen assignment, and only those sources. Each must end the run as attempted/successful, attempted/failed, or (manual lane only) explicitly deferred/skipped with a concrete reason. A source failure is not the same as zero jobs. API sources added after the sweep started belong to the next sweep, and manual sources outside the batch to a later manual rotation; neither is a current-run coverage gap.

Each person's run is independent. Another person's open, failed, or partial run must not delay, enlarge, or block this person's run; persist one person's progress (an unfinished sweep stays running for continuation), reset person scope, and continue to the next person.

Also execute the person's configured query/title/location searches against supported official sources. Use exact current profile/strategy terms rather than stale chat memory.

Do not turn this worker into an ATS repair session. When a source is broken, unresolved, or disconnected from the correct employer/tenant, enqueue/update one stable-fingerprint `career.worker_issue` and continue safe search work.

## Mandatory production funnel

Execute the same stages for every person:

1. **RETRIEVED** — all unique new, changed, and pending current candidates already saved by this run's assigned API ingestion and manual searches.
2. **HARD FILTER** — explicit policy gates only: geography/work eligibility, compensation (a stated range maximum below the floor fails; missing pay passes)/work mode, freshness, already-applied/duplicate state, explicit seniority limits, and explicit negatives.
3. **LIGHT SCREEN** — role-family/work-content plausibility and obvious capability mismatch.
4. **DEEP REVIEW** — compare the complete eligible pool using the canonical 0–100 fit scale, freshness confidence, strategic priority, material experience gaps, and review value. Persist selected/deferred candidate decisions symmetrically.
5. **OFFICIAL VERIFY** — verify surviving roles on the employer-controlled posting/ATS, including exact job URL, requisition/external ID, open status, material requirements, location, compensation when stated, and source dates.
6. **RECOMMENDED** — strongest realistic current opportunities that passed all required gates.
7. **PERSISTED/PUBLISHED** — promote previously ingested and fully verified recommended jobs in canonical ApplyGo state with a valid 0–100 fit score and exact employer-controlled job-level URL, then verify the dashboard/website data path can see them. Never claim publication merely because an insert was attempted.

Applied, response/replied, interview, offer, rejected, withdrawn, invalid, duplicate, expired, or otherwise excluded jobs must not re-enter the unapplied Jobs hopper.

## Funnel telemetry is mandatory

Every run must persist and report counts for every funnel stage, even when the count is zero. At minimum report:

`retrieved -> hard_filter -> light_screen -> deep_review -> official_verify -> recommended -> persisted`

For HARD FILTER and LIGHT SCREEN, include compact reason breakdowns for the largest rejection categories. Preserve funnel-stage taxonomy: content/fit mismatch belongs in LIGHT SCREEN unless a real explicit hard negative fired.

Before claiming a run complete, verify that the persisted funnel metrics reconcile with candidate-decision counts and recommendations. If telemetry or persistence cannot be completed in this invocation, do not mark the run completed: keep the same sweep running for continuation when the gap is recoverable, close it partial only for a genuine nonrecoverable incident, enqueue a repair issue, and report `FUNNEL TELEMETRY BLOCKED` with the exact missing stage/write. Do not replace counts with vague prose.

## Gmail/application boundary

Consume current canonical application state so already-applied/later-stage roles are excluded, but do not scan Gmail in this worker. The dedicated Gmail Lifecycle + Leads worker owns mailbox reconciliation and lead intake.

## Required user-facing report

Return one compact section per person in this exact conceptual form:

`Retrieved N -> Hard filter N -> Light screen N -> Deep review N -> Official verify N -> Recommended N -> Persisted N`

Then state the newly persisted job titles/companies (if any), the largest filter reasons, source failures/coverage gaps, and whether dashboard publication verification succeeded. A healthy run with zero recommendations still reports the full funnel.

