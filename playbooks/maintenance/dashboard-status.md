---
id: applygo.dashboard-status
version: 3
requires: [applygo.shared]
parameter: person_id
---

# Progress dashboard and status report

Use this workflow when the user asks to see ApplyGo status, health, progress, what the system is doing, or a dashboard/progress-report link.

## Conversational status first

Read canonical runtime state and give a short status summary before or alongside the dashboard link. At minimum distinguish:

- deterministic ATS hydration health;
- persisted production-search heartbeat from the latest person-scoped `search_run` activity;
- persisted optimizer heartbeat from the latest person-scoped `optimizer_run` activity;
- latest production funnel observability;
- latest optimizer health/work summary and next investigation;
- meaningful recent recommendations/applications;
- failures or unresolved gaps that actually need attention.

Do not infer runtime health from documentation, code presence, or task configuration alone. Prefer persisted run timestamps as end-to-end heartbeat evidence.

## Schedule boundary

Dashboard/status reporting is observational. Scheduled workers are not allowed to inspect or manage scheduled-task state themselves. If an operator explicitly asks for configured task status, that is a separate operator action; do not conflate configured schedules with persisted worker execution health.

## Dashboard scope

Resolve one explicit `{person_id}` unless the active user is authorized to see multiple profiles and explicitly wants an owner/multi-profile view. Never widen a profile-specific dashboard link merely because profiles share one installation.

Dashboard authorization is installation-local runtime state in `career.dashboard_access`. Reusable GitHub source must never contain real bearer tokens, token hashes, personal emails, or private dashboard URLs.

## Vercel link construction

The dashboard frontend is hosted on Vercel; its same-origin `/api/dashboard` proxy forwards to the `dashboardapi` Neon Function, which serves live data from the canonical runtime database. Locate the installation's current Vercel production base URL from Vercel or non-secret installation metadata.

A browser is authorized with a short-lived pairing link, `https://<VERCEL_PRODUCTION_HOST>/?pair=<PLAINTEXT_PAIRING_CODE>`, created as described in `playbooks/setup/dashboard-access.md`. The Vercel frontend is installation-neutral: it contains no backend URL, project ID or key. The page removes the code from the visible URL after reading it.

## Private links

The dashboard accepts no permanent token link. The page reads only a short-lived `?pair=` code from its URL, and `dashboardapi` serves data only to a device credential that a pairing exchange created: it requires an active `career.dashboard_device` row as well as the `career.dashboard_access` grants, so a `career.dashboard_access` row written by hand gives no access. To give the user a private link, create a pairing link as described in [../setup/dashboard-access.md](../setup/dashboard-access.md); that page also covers listing and revoking devices.

Pairing codes and device credentials are high-entropy private access material. The plaintext is intentionally not recoverable from the database because only SHA-256 hashes are persisted.

Never weaken RLS, expose a service key, or persist a plaintext pairing code or device credential to make dashboard access easier.

Tell the user that anyone who opens the pairing link while it is valid can pair a browser. If exposure is suspected, revoke the devices paired from it.

## Read-only boundary

The dashboard is observability, not a second control plane. Do not change search policy, application state, career evidence, or optimizer behavior merely because the user opened the dashboard. Those changes continue through normal ApplyGo workflows and are then reflected in the dashboard.

Human architecture, Vercel deployment, and token-lifecycle details live in `docs/observability/dashboard.md` and `docs/getting-started/vercel-dashboard.md`.

