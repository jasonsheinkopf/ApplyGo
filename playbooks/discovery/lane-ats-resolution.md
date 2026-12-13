---
id: applygo.lane-ats-resolution
version: 2
requires: [applygo.shared, applygo.ats-investigation]
parameter: person_id
---

# Lane: ATS Resolution

Question answered: **Which watched employers still lack a searchable job board, and how does a recurring agent connect them?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

Overview and shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md). Investigation technique comes from [ats-investigation.md](ats-investigation.md).

## Work queue, in order

1. `get_issues` for the person; keep rows whose `issue_type` is `ats_resolution` (oldest and highest priority first). Read each row's recent attempts so you do not repeat a failed approach.
2. When that queue is empty, page `get_sources` and pick watched companies that have no active source, or whose only sources are not `retrieval_mode='public_api'`. Prefer higher `watch_priority`.

## For each item

1. `claim_worker_issue` (fingerprint `ats_resolution:<person_id>:<company_id>`; enqueue it first with `enqueue_worker_issue` if it came from `get_sources`).
2. **Call `resolve_company_ats` first** (`company_id`, `request_id` `lane:ats-resolution:<YYYYMMDDHH>:<company_id>`). The server verifies the company's recorded board URLs live, searches with Parallel Search when none verify, and checks employer identity ([applygo-mcp.md](../../docs/automation/applygo-mcp.md#ats-board-resolution)). Pass `candidate_urls` for any board URL you already have. This lane cannot reach public ATS APIs itself, so this server-side check is its verification.
   - `verified: true`: the source is saved and the issue resolved. Report it and move on.
   - `outcome: 'already_public_api'`: nothing to do; resolve the issue if it is still open.
   - `outcome: 'needs_facets'`: a Workday board above the 2,000-posting listing cap. Record the attempt with the board URL; the source needs `query_defaults.applied_facets` from an operator.
   - Otherwise read `candidates` and `reasons` (for example `identity_rejected`, `not_found`, `unsupported_provider`) and continue with the manual steps below. Do not retry the same URL by hand; a board the tool rejected for identity needs new employer evidence, not a second save.
3. Read `get_ats_context` for provider facts and reusable resolution knowledge.
4. Find the employer-controlled careers page and the provider and tenant behind it.
5. If you find a supported board URL the tool did not try, call `resolve_company_ats` again with it in `candidate_urls` and a new `request_id`. Never save a `public_api` source the tool has not verified.
6. If the employer uses a provider ApplyGo cannot read yet (custom site, Phenom, Eightfold, Deel, and so on), `record_worker_issue_attempt` with outcome `blocked`, evidence `{"reason":"unsupported_provider","provider":"<name>","careers_url":"..."}`, and `next_attempt_at` 14 days out (the same shape as [`../routines/source-resolution.md`](../routines/source-resolution.md)). These counts tell the owner which adapter to build next.
7. If nothing conclusive was found, record the attempt with what was tried (including the `resolve_company_ats` reasons) and schedule a retry.
8. When a technique would help with other employers, save it with `upsert_ats_knowledge`.

Aim for about 8 resolved items per run. Never invent a provider, tenant or endpoint.

## Report

Items claimed, boards connected (by `resolve_company_ats` directly and after manual research), unsupported providers seen (with counts by provider), retries scheduled, knowledge entries added.
