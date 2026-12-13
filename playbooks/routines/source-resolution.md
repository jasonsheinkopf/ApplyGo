---
id: applygo.routines.source-resolution
version: 2
updated: 2026-12-12
---

# ApplyGo Source Resolution (routine)

This optional routine connects official job boards for queued source issues. It is scheduled hourly and does its work on even UTC hours.

Connector-only: works with the ApplyGo connector and web access; start with [preamble-connector.md](preamble-connector.md) (or [preamble-shell.md](preamble-shell.md) in a shell session).

If the current UTC hour is odd, reply "skipped (odd hour)" and stop. Otherwise read [../shared.md](../shared.md), [../discovery/lane-ats-resolution.md](../discovery/lane-ats-resolution.md) and [../discovery/ats-investigation.md](../discovery/ats-investigation.md), then work about 15 minutes and stop cleanly.

**Queue:** `get_issues`; keep open/in_progress issues whose `issue_type` is `ats_resolution`, `source_resolution`, `source_gap`, `ats_source_unresolved` or `source_retrieval` and whose `next_attempt_at` is empty or past; oldest and highest priority first.

**For each issue**
1. `claim_worker_issue` (worker_key `lane:source-resolution`).
2. Dedupe with `get_company_context` and `get_sources`. If the company already has an active `public_api` source: `resolve_worker_issue` with evidence `{"closed_as":"already_connected"}`; next issue.
3. Call `resolve_company_ats` for the company (`use_search: true`; pass any careers or board URLs you already know as `candidate_urls`). It searches with Parallel, verifies the board against the ATS public API, checks the board belongs to this employer, and on success creates the source and resolves the issue. Verified means done.
4. Only if unverified: find the official careers page yourself. A supported board URL (Ashby, Greenhouse, Lever, Gem, SmartRecruiters, Workday) → call `resolve_company_ats` again with it in `candidate_urls`. Unsupported provider (custom site, iCIMS, Rippling, Eightfold, SuccessFactors, Oracle, …) → `record_worker_issue_attempt` outcome `blocked`, evidence `{"reason":"unsupported_provider","provider":"<name>","careers_url":"..."}`, `next_attempt_at` 14 days out. Nothing conclusive → outcome `deferred` with what you tried, 3 days out.
5. A technique that helps other employers → `upsert_ats_knowledge`.

`request_id`: `lane:source-resolution:<YYYYMMDDHH>:<fingerprint>`. Never guess a tenant. Never review candidates, recommend or change jobs, start or complete runs, change watches or policy, or call `update_*` tools.

**Report:** issues claimed, boards connected, closed as already connected, unsupported (by provider), deferred, blockers.
