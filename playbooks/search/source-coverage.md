---
id: applygo.source-coverage
version: 8
requires: [applygo.shared]
parameter: person_id
---

# Full watched ATS sweep

This playbook is the one definition of what a search run covers and when it is complete. The Job Search Funnel routine executes the sweep; the Gmail Lifecycle + Leads and Funnel Repair + ATS Health routines read it so that they register sources and audit runs against the same rules.

A logical production run covers every active watched supported public_api source for its person. It can span several scheduled invocations. Eight sources is a transport bound; it is not a coverage cap.

Call start_search_run with summary.ingestion_contract="ats_ingest_v1". The server atomically freezes the full API watchlist plus the separate manual rotation. If a full-watchlist sweep is already running for this person, start_search_run returns that SAME run with resumed=true. Read get_run for the returned ID. Do not create a replacement run merely because an invocation timed out.

career.assign_search_run_sources(run_id, provider_keys, 0, 12, 80) selects all supported watched APIs at run start. Zero means no API limit; positive sizes retain compatibility for older bounded callers. The server-owned assignment has api_scope="full_watchlist". Existing assignments stay immutable. Sources added after start belong to the next sweep. Manual official_page sources remain a separate batch of up to 12 high-priority sources.

Use source_coverage.unaccounted_source_ids or get_run_ingestion.unattempted_source_ids from this exact run for remaining API work. Pass explicit source_ids, at most eight per call; prefer one source per call while a review backlog exists. Never add unassigned sources from inventory or treat background hydration as this run's retrieval proof.

## Stream retrieval through review

1. Resume existing saved pending candidates first.
2. Fetch one small source batch through ingest_ats_sources using canonical profile, strategy and query defaults. The backend deterministically matches database identity, preserves applications/exclusions/dates, and saves new postings BEFORE filters.
3. Page this run's saved canonical candidates in small pages. Evaluate pending jobs through hard policy, light screen, deep review and official verification as appropriate. Persist actual outcomes and reasons against canonical IDs. Clear _ats_pending_review only after a real evaluation; unresolved evidence stays pending. Avoid retrieving more sources while saved candidates still need review.
4. Rebuild cumulative seven-stage metrics from persisted same-run outcomes; never reset totals at a continuation or invent passes to satisfy completion.
5. Continue remaining sources only after that saved batch is evaluated. The server enforces this: while more than 25 of this run's saved candidates are unreviewed, `ingest_ats_sources` returns `review_backlog_blocks_ingestion` (nonretryable, with `pending_review_count`) and fetches nothing. Evaluate pending candidates, then continue; genuinely unresolved candidates within that allowance do not block retrieval. Give every active person a useful slice before spending the invocation on one person's larger sweep.
6. If one source's board is too large for a single call (HTTP 546 `WORKER_RESOURCE_LIMIT` or a retryable `applygo_operation_failed` on that source alone), ingest it by itself with `source_slice_size` and continue with `source_cursor=next_cursor` (fresh request_id each) until `complete=true`. The source remains unattempted until its final slice; resume an open chain from `get_run_ingestion.in_progress_sources[].next_cursor`. Postings from earlier slices are reviewed like any other saved batch, and the backlog guard applies between slices.

## Completion and continuation

A source attempt records succeeded or failed. Failure means unknown coverage, never zero jobs. Manual deferrals need actual reasons.

An assigned API source that cannot be attempted in this sweep because of a real blocker may be deferred.

- A persistent provider error (for example HTTP 546 or a retryable `applygo_operation_failed` that survives bounded retries) qualifies only after sliced ingestion (step 6, `source_slice_size`/`source_cursor`) has also failed for that source.
- A source with an open slice chain (`get_run_ingestion.in_progress_sources`) cannot be deferred: continue it from `next_cursor`; completion rejects it with `ats_source_slice_chain_open`.
- To defer, call record_search_method with method_key="direct_ats_watchlist", its company_job_source_id and no details.operation (that would invoke ingestion), details.execution_status="deferred" (or "skipped") and a concrete details.defer_reason, and queue a worker_issue when actionable. The latest same-run method row for the source decides.
- A reasoned deferral is unknown coverage like a failure, never zero jobs, and never a way to finish early: remaining work at the invocation budget stays running.
- A source with neither an ingest receipt nor a reasoned deferral is unaccounted and blocks completion; completion records the accepted deferrals in summary.api_deferred_sources.

Completed requires every assigned API source attempted or deferred with a reason, manual accounting, zero pending reviews, all canonical candidates in RETRIEVED, consistent seven stages, and real selected/deferred deep-review decision evidence. Hard-filter and light-screen exits recorded by review_candidates_batch are not deep-review decisions and do not count toward that evidence.

If the invocation reaches its execution budget, keep the durable sweep running and report its exact remaining sources/pending reviews. The next invocation resumes it automatically. Running here means an unfinished resumable sweep, not a completed search. Close partial/blocked only for a genuine nonrecoverable incident or an explicit operator cancellation; include exact remaining work. Closed historical runs are never reopened or relabeled completed.

The worker lifecycle is operator-owned. Inspect the three registered tasks for reporting only; never automatically re-enable or pause a task.

Hard person policy remains authoritative. Stored strategy/playbook retrieval mechanics that say hydration-only or 12-API rotation are superseded by this contract; compensation, geography, dates and application state are preserved.
