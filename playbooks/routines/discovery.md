---
id: applygo.routines.discovery
version: 2
updated: 2026-12-12
---

# ApplyGo Discovery (routine)

This optional routine finds and verifies new postings and employers and connects their job boards. It is scheduled hourly and does its work on every fourth UTC hour.

Connector-only: works with the ApplyGo connector and web access; start with [preamble-connector.md](preamble-connector.md) (or [preamble-shell.md](preamble-shell.md) in a shell session).

Run only when the current UTC hour is divisible by 4; otherwise reply "skipped" and stop.

Read [../shared.md](../shared.md), [../search/manual-lead-intake.md](../search/manual-lead-intake.md), [../discovery/lane-role-discovery.md](../discovery/lane-role-discovery.md) and [../discovery/lane-engineering-company-discovery.md](../discovery/lane-engineering-company-discovery.md). Load policy fresh with `get_state` and `get_search_preferences`; they are binding: role families (`profile.role_families`, each with its `priority`), the experience bar (`profile.experience_filters`), exclusions (`profile.negative_filters`), geography and work mode (`get_state` `profile.geography` and `profile.work_mode`), the pay floor (`profile.compensation`) and freshness (`profile.freshness_days`).

**Mode:** if (UTC hour / 4) is 3 and the person's role families name engineering domains, Engineering-Company-First discovery; otherwise Role Discovery, the person's top-priority role families first (as `profile.role_families` marks them, by `priority` or in `notes`).

- Find postings on the employer's own site or ATS; verify title, location, posted date and that it is open.
- Dedupe with `get_jobs`, `get_company_context`, `get_sources`.
- Add a company watch only when the employer has at least one open posting that passes hard policy and fits a role family; at most 5 new watches per run (`upsert_company_watch`, discovered_via `lane_discovery`, reason naming the posting).
- Connect the board first: `resolve_company_ats` for the company. Verified → the next sweep brings the job in for review.
- Board not connectable → `upsert_job_posting` with the exact official URL, status `discovered` (never `recommended`), discovered_via `lane_discovery`, notes on why it fits.
- Never set `recommended` or `fit_score`, never call `review_candidates_batch` or `update_*`, never start or complete runs.

`request_id`: `lane:discovery:<YYYYMMDDHH>:<entity-key>`. At most 8 leads per run; quality over volume.

**Report:** mode, leads verified/added, boards connected, watches added, rejections by rule.
