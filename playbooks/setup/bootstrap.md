---
id: applygo.bootstrap
version: 6
requires: [applygo.shared]
---

# Bootstrap a new ApplyGo installation

This playbook takes a new installation from nothing to a verified, working system: database, functions, dashboard, connector and scheduled tasks. The person's assistant runs it once per installation, when the person says "set me up", and resumes it in later sessions until every step of the setup checklist is done.

Read `AGENTS.md`, `docs/getting-started/install.md`, and `docs/getting-started/vercel-dashboard.md`. Show and keep the setup checklist from `AGENTS.md` (done / now / next). Its progress and the install error log live in the person's own database (`career.setup_step`, `career.install_error`, migration 031); before the database exists, in the git-ignored `.applygo/setup-state.json`, which never holds private data. Start every session by reading where setup stopped (`get_setup_progress`, or the same tables with SQL before the connector works) and resume at the first step that is not done or skipped; deal with its open errors first. Record each step as it starts and after its read-back, and every failure as an install error, as `AGENTS.md` "Start or resume" describes. Guide the user through connecting their accounts, then perform every available authorized setup step. Do not substitute the author's installation or claim success from code presence alone.

## Which assistant

At step 1, ask which assistant will run the daily search: **Claude Code**, the **Claude app**, **ChatGPT**, **Gemini** or **Codex**. The answer decides which steps you show:

| Assistant | Routine kind | Show |
| --- | --- | --- |
| Claude Code, Codex | `shell` | The shell path: render routines with `scripts/operator/render-routine.mjs`, Claude Code scheduled tasks or the Codex app's automations (or cron); applying can run unattended. |
| Claude app, ChatGPT, Gemini | `connector_only` | The connector path: connect the ApplyGo connector, save each routine's one-line prompt in that assistant's scheduler; no apply stage, no scripts. |

Show only the chosen assistant's rows from [connect your assistant](../../docs/getting-started/connect-assistant.md) and [routines](../routines/README.md#how-to-schedule-a-routine); do not walk the person through the others. Record the answer in the `connector` step's `detail`, for example `{"assistant": "chatgpt", "routine_kind": "connector_only"}` (values: `claude_code`, `claude_app`, `chatgpt`, `gemini`, `codex`, `other`; `shell` or `connector_only`). Before the database exists keep it in the chat with the checklist; from step 7 on write it with `record_setup_step` (`step` `connector`). `detail` is replaced on every write that passes it, so read the step first (`get_setup_progress`) and keep its other keys. If the person changes assistant later, update the same keys.

## Steps

The recommended path is Neon Postgres for the database, Neon Functions for the MCP server, dashboard API, GitHub relay and ATS hydrator, Vercel for the dashboard page, and the GitHub Actions sweep. Do not start a new installation on Supabase, the retired backend.

1. Resolve the user's repository, Neon project, Vercel project, timezone, and desired profile(s). Test each required connector with a harmless read. Explain any concrete interactive account/OAuth step when required. Persist the chosen identities in the private installation manifest before creating anything.
2. Create the `applygo_production` database. Inspect it first: apply `neon/migrations/` in order, each exactly once, only to an empty target, with a direct (non-pooled) connection; then apply the reference seeds (`neon/seeds/seed.sql`, `neon/seeds/seed_playbooks.sql`). Read the schema back (the `career` tables, including `setup_step` and `install_error`, and the dashboard functions). Copy the steps from `.applygo/setup-state.json` into `career.setup_step`, delete the local file, and record this step there. Pass the database name to every Neon tool call; the default database is not production. Migration 033 creates the functions' runtime role; give it a login by running `fresh` with `APPLYGO_RUNTIME_PASSWORD` and have the person store its connection string as the secret `APPLYGO_NEON_DATABASE_URL` (the install guide's runtime-role note). The password goes only into the person's shell and that secret, never into chat or files.
3. Deploy the functions with the owner-only **Deploy Neon functions** workflow (`function=all`), using the repository variable `NEON_PROJECT_ID` and the secret `NEON_API_KEY`. Check each printed URL with the workflow's read-only smoke checks. Point the ApplyGo connector at the `applygomcp` URL and confirm `get_capabilities` reports `backend: "neon"`. From here on record steps with `record_setup_step`, failures with `record_install_error` and verified fixes with `resolve_install_error`. Enable the hydrator schedule from the same workflow once a supported company source exists, then verify an actual hydration wrote snapshots.
4. Deploy the dashboard: the repository root on Vercel, `npm run build`, output `dist`, and `APPLYGO_DASHBOARD_API_URL` set to the `dashboardapi` function URL. Verify that anonymous and invalid-credential requests fail closed and that the intended stable URL serves the authorization shell. Never put database URLs or service keys in Vercel variables.
5. Create explicit person/workspace records. Read `playbooks/setup/profile-onboarding.md` and `playbooks/setup/search-preferences.md`, collect the résumé and interview evidence, persist it privately, and review hard search policy. Do not activate a half-built profile.
6. Follow `playbooks/setup/dashboard-access.md` for a five-minute pairing link and revocable device access. Use the secure authorization surface when available. Never create a permanent `?token=` link. Validate authorized and disallowed profile behavior.
7. Follow [`playbooks/routines/README.md`](../routines/README.md) for the chosen assistant only (`docs/automation/scheduled-tasks.md` has the mission boundaries). Set the sweep's repository variables (`APPLYGO_RELAY_URL`, `APPLYGO_SWEEP_ENABLED`) and mark each person to sweep with `update_installation_settings` (`scheduled_sweep`). Run once, verify persisted evidence, create/reconcile the scheduled tasks in the user's timezone within authorized recurring scope, record each task's title and returned ID with `update_installation_settings` (`watchdog_tasks`, plus `default_person_id` for the owner the routines report to when it is not set yet), and inspect the actual scheduled path.
8. Report links and verification outcomes without secrets. `get_setup_progress` should show every step `done` (or `skipped` by the person's choice) and no open install errors; name any that remain. Distinguish working components, incomplete gates, and any account action the user must complete. Existing authorization persists; do not ask again for already authorized routine work.
9. Auto-apply is optional and comes last. Follow `docs/getting-started/replication-guide.md` and `docs/automation/auto-apply.md`: build and validate the person's answer sheet, run dry runs, and create a separate apply task only after the owner sets an explicit apply policy for that person.

A fresh installation is complete only when the installation guide's completion gates pass. Keep source code, agent contracts, and runtime playbooks consistent; never overwrite runtime policy with repository-author personal defaults.
