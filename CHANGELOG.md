# Changelog

Notable changes to ApplyGo, newest first. The history before this file was restarted is in the Git log.

Each entry lists what was added, changed or removed, and any new database migration (applied with `node neon/migrate.mjs upgrade`; see [`neon/README.md`](neon/README.md)).

## Unreleased

### Added

- Google Drive folders per person: `get_drive_folders` and `save_drive_folders` read and record `ApplyGo/<full name>/` with `Intake résumés`, `Résumé templates` and `Applications` (the existing `person_workspace` folder columns). Onboarding recommends Drive once and creates the layout when the person wants it.
- An Interview prep & notes Google Doc per application folder, recorded as `notes_doc_id` by `set_application_artifacts` and linked from the dashboard. Migration `038_application_notes_doc.sql` lets `application.artifacts` hold it.
- The **Upgrade the Neon database (owner only)** workflow (`.github/workflows/neon-upgrade.yml`) runs `node neon/migrate.mjs upgrade` from GitHub Actions with the database owner's direct connection, which `scripts/operator/neon-owner-url.mjs` gets from the Neon API. It is a dry run unless `apply` is on, can rehearse on a new copy of the branch, and creates a backup branch before it applies. It uses only the deploy workflow's existing secret and variables. See [schema evolution](docs/development/schema-evolution.md#from-github-actions).
- `node neon/migrate.mjs upgrade` applies new migrations to any existing installation's database that has the migration ledger, including one the runner did not build. It is a dry run unless `--apply` is given; `--already-applied` records files the owner has verified are already in the database without running them. See [schema evolution](docs/development/schema-evolution.md#apply-it-to-an-installation).
- `docs/responsible-use.md`: what ApplyGo does on other sites, where it stops, and what the person running it is responsible for. The README has a short section that links to it.
- The README has a "How it's built" section: the main design decisions, each with its reason and a link to the page that explains it.
- Logo files for the documentation site: a square mark for the header and favicon (`docs/assets/applygo-mark.png`) and a wordmark for dark backgrounds (`docs/assets/applygo-logo-dark.png`).

### Changed

- Google Drive is strongly recommended, not required. Without it, résumé bases live only in the database, the person changes wording by asking the assistant, and built PDFs stay in Neon storage. Every playbook step that uploads to Drive runs only when `get_drive_folders` reports Drive connected.
- The documentation site uses the logo's colours in the light and dark schemes (`docs/assets/site.css`), shows the repository name in the header where it showed "None", and shows the name once on the home page.
- The install guide creates the person record in the database step, because the MCP server refuses every tool call for a person without an active workspace row. Its steps are numbered, and the settings of the deploy workflow are in one table.
- The getting-started pages describe the current backend only and open with the question they answer. The dashboard page says that production follows `main` through Vercel's Git connection, and that a pairing code stays valid until it expires.
- Site navigation labels: "Scheduled missions" is now "Scheduled tasks", and "The whole path" is now "Setup from scratch". No page moved.
- `README.md` is a short newcomer page: what ApplyGo is, who it is for, a normal day, what it costs, one architecture diagram, how to get started and a map of the repository. It absorbs `START_HERE.md`, which is now a pointer to it.
- `.claude/settings.json` pre-approves only safe defaults: read-only shell, git and connector tools and the repository's own checks. Owner-specific approvals (network calls, file moves, SQL, Drive and Gmail writes, the retired backend's tools) are gone; the deny rules stay.
- This changelog starts over.
- `scripts/` is grouped by job: `build/` (the dashboard build), `checks/` (repository guards), `ci/` (workflow helpers) and `verify/` (database and browser checks). The dashboard tests moved to `web/tests/` and the proxy test to `api/_tests/`. `web/index.html` is now the whole dashboard page: the five build-time patch scripts that rewrote it (`build-dashboard-extra`, `build-sourcing-dashboard`, `add-interview-stage`, `add-job-tags`, `add-job-time`) and the patches inside `build-dashboard` are folded into it, and the built page is unchanged. The site no longer serves `/README.md`. `npm run check` finds tests by pattern.
- The `supabase/` folder is gone. Function sources live in `neon/functions/src/` (`applygo-mcp`, `applygo-dashboard-api`, `applygo-github-relay`, `career-ats-hydrator`), the reference seeds in `neon/seeds/` and the SQL checks in `neon/validation/`. Every handler connects through `neon/functions/runtime-db.mjs`; the relay and the MCP internal route read `APPLYGO_INTERNAL_TOKEN` directly.
- The dashboard always calls the same-origin `/api/dashboard` proxy, which needs `APPLYGO_DASHBOARD_API_URL`. The scheduled sweep needs `APPLYGO_RELAY_URL`.
- The pipeline and identity-recovery checks build their database from `neon/migrations/` and `neon/seeds/`; `scripts/checks/validate_sql.py` checks the `neon/` SQL files.

### Removed

Everything below is still in the Git history.

- History docs: the study course (`docs/course/`), the offline textbook (`docs/offline/`), the August 2026 runtime inventory, old runbooks for the GitHub control mailbox, backlog drains, deferred mailbox recovery, outreach regeneration and job identity recovery, the onboarding Q&A log, the September 2026 privacy review, the retired backend's function deploy page, the Neon migration preflight and reverse-delta recovery designs, the October 2026 ATS coverage report and its evidence file, and an unused screenshot.
- `neon/evidence/`: one-time records from the move to Neon.
- `apply/artifacts/` (the Google Drive writer, never wired into the apply engine) and its test.
- `scripts/operator/salary-backfill-report.mjs` (a one-off report) and its test.
- `job_search/` (Python ATS adapters that nothing used at runtime) and its CI step.
- The retired backend's files: its migration chain, `config.toml`, cron setup, the functions that were never moved (`applygo-agent-control`, `applygo-worker-bootstrap`, `applygo-computer-api`, `applygo-dashboard`), and the per-function `runtime-db.ts` and `deno.json` files.
- The Supabase fallbacks: `APPLYGO_SUPABASE_URL` in the dashboard proxy, build, CSP and sweep; `?supabase=` pairing links; `SUPABASE_URL` in the MCP server and relay (legacy agent-control operations answer 501).
- Workflows `deploy-edge-functions.yml`, `applygo-neon-migration.yml` and `applygo-agent-control-relay.yml`.
- The phone page (`web/mobile.html`, `web/mobile.js`) and its logging endpoint (`api/diagnostics.mjs`). The live site already showed the full dashboard on every device; `/mobile.html` still redirects to `/`.

### Database

- None. `career.ats_provider.adapter_module` keeps the label `supabase/functions/applygo-mcp/ats-fetch.mjs` that applied migrations 018-027 store.
