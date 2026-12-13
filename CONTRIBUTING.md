# Contributing to ApplyGo

Thank you for helping. ApplyGo is built to be run by each person from their
own fork, and improved by sending changes back to one shared upstream
repository. This page explains that model, the one rule that matters most,
and how to get a pull request merged.

By contributing you agree that your work is released under the
[MIT License](LICENSE) and that you follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as
described in [SECURITY.md](SECURITY.md), never in a public issue.

## How ApplyGo is shared: fork first

```mermaid
flowchart LR
  UP["Upstream repository (public)"] -->|Fork| F["Your fork"]
  F -->|"Open with your agent, run your copy"| D[("Your own database and dashboard")]
  F -->|"Pull request from a branch"| UP
  UP -->|"Sync fork"| F
```

1. **Fork upstream.** Use GitHub's **Fork** button instead of a plain clone. A
   fork stays linked to upstream, so you can pull in updates and send
   improvements back. A plain clone has nowhere to push and drifts.
2. **Open your fork with your agent and run your own copy.** Your fork deploys
   to your own database, functions and dashboard with your own secrets.
   GitHub does not copy secrets to forks, and workflows start disabled on a
   fork: enable them once on your fork's **Actions** tab.
3. **Send improvements as pull requests from a branch in your fork.** Create a
   branch (for example `fix-dashboard-filter`), commit there, and open a pull
   request against upstream's `main`. Do not work directly on your fork's
   `main`; keep it identical to upstream so syncing stays clean.
4. **Keep your fork current with Sync fork.** On your fork's page, choose
   **Sync fork**, or ask your agent to do it. After syncing, apply any new
   migrations to your database with `node neon/migrate.mjs upgrade` (a dry
   run first, then `--apply`) and redeploy your functions (see
   [Releasing database and function changes](#releasing-database-and-function-changes)).

A fork of a public repository is public, and Actions logs and artifacts on a
public fork are public too. That is safe only because nothing personal lives
in the repository; see the next section.

## The golden rule: no personal data in any file

Your job-search data lives in **your own database**, never in the repository.
That means no real names, email addresses, person IDs, resumes, target
companies, job titles, locations, time zones, employers, schools, project
references or deployment URLs in code, tests, docs, fixtures, commit messages,
pull request text or issue text.

- Use the example people `alex` (the owner) and `blair` (a second person), the
  domain `example.com`, placeholders such as `<your-project-ref>` and
  `your-dashboard.vercel.app`, and the time zone `UTC`.
- Configuration that differs per installation goes in environment variables,
  repository variables or secrets, with a safe non-personal default.
- Scripts and workflows print counts and opaque IDs only, because Actions logs
  on a public fork are public.

CI runs a personal-data guard on every pull request and blocks a change that
contains personal data. `npm run check` runs the same guard locally
(`scripts/checks/check-private-data.mjs`); it prints only the file, line and
rule, never the matched text. If it flags your change, replace the value with
an example value; do not try to work around the check.

## Run the checks locally

You need Node.js 24 and Python 3.12. The repository root has no npm
dependencies, so there is nothing to install there (`npm ci` applies to
`neon/`, below). From the repository root:

```bash
npm run build:demo && npm run check
```

These are the main checks. CI also runs the commands below; the exact list
is in [`.github/workflows/ci.yml`](.github/workflows/ci.yml), which is the
source of truth. Run the ones that cover what you changed:

```bash
# SQL syntax and baseline invariants
python -m pip install pglast==7.21
python scripts/checks/validate_sql.py

# Mermaid diagram fences in Markdown
python scripts/checks/test_extract_mermaid.py
python scripts/checks/extract_mermaid.py

# MCP server, relay and ATS contracts (the unit tests next to the function sources)
node --test 'neon/functions/src/**/*.test.mjs'

# Migration target and schema parity safeguards
node --test neon/migration.test.mjs

# Neon Functions bundles
npm ci --prefix neon --no-audit --no-fund
npm run test:functions --prefix neon
```

Four more workflows start only when their paths change:

- [`ci-pipeline.yml`](.github/workflows/ci-pipeline.yml) replays a fresh
  install against a disposable PostgreSQL 16 database. Run it locally with
  `APPLYGO_VERIFY_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres node scripts/verify/verify-pipeline.mjs`
  against a throwaway database, never a real one.
- [`ci-browser.yml`](.github/workflows/ci-browser.yml) renders the dashboard
  and runs the apply engine in real browsers (`npm run test:apply-browser`
  after installing Playwright).
- [`migrations.yml`](.github/workflows/migrations.yml) applies every file in
  `neon/migrations/` to an empty PostgreSQL 16 database with
  `node neon/migrate.mjs fresh`.
- [`docs.yml`](.github/workflows/docs.yml) checks that the generated MCP tool
  table is current (`node scripts/docs/mcp-tools.mjs --check`) and builds the
  documentation site with broken links as errors. Locally, in a virtual
  environment: `pip install -r requirements-docs.txt`, then
  `NO_MKDOCS_2_WARNING=1 mkdocs build --strict --site-dir /tmp/applygo-site`.

## Pull requests

- **Small and focused.** One problem per pull request. Several small pull
  requests are reviewed and merged faster than one large one.
- **Explain it.** Say what changed, why, and how you verified it (the commands
  you ran and their results). The pull request template has a checklist.
- **Keep installations working.** Every person runs ApplyGo from their own
  fork and updates at their own pace. Changes must be backward compatible:
  no new required setting without a safe default.
- **Update docs and diagrams** in the same pull request when behavior changes.
  Playbooks (agent instructions) live in `playbooks/`, human docs in `docs/`.
  A new docs page also goes into `mkdocs.yml` and [`docs/README.md`](docs/README.md),
  which list the same pages.
- **Large or uncertain changes:** open an issue first to agree the approach.
- Workflows on a pull request from a fork run without secrets. A check that
  needs a secret must skip cleanly when the secret is missing.

## Releasing database and function changes

Each person applies database migrations and deploys functions to their own
installation after syncing their fork, so these changes need extra care.

### Database migrations

- Add a **new numbered migration** in `neon/migrations/`, the next number
  after the highest one (for example `034_short_description.sql` when the
  highest is `033`).
- **Never edit a migration that has been released.** Installations record a
  checksum for each applied file and refuse a changed one. Each installation
  applies new files with `node neon/migrate.mjs upgrade`
  ([schema evolution](docs/development/schema-evolution.md#apply-it-to-an-installation)). To change or undo
  something, write another new migration.
- Prefer additive, backward-compatible changes (new tables, nullable columns,
  new functions). Destructive or security-weakening changes need explicit
  maintainer approval.
- Make the migration safe to run on a database that already has the change
  where practical (`if not exists`, `create or replace`).
- See [docs/development/schema-evolution.md](docs/development/schema-evolution.md)
  and [neon/README.md](neon/README.md) for the details.

### Functions

- Function sources live in `neon/functions/src/` and are bundled for Neon
  Functions by `neon/functions/build.mjs`. Run
  `npm run test:functions --prefix neon` after changing them.
- Functions are never deployed by a merge. Each person deploys their own copy
  by running the **Deploy Neon functions** workflow on their fork after
  syncing.
- Because a database may be updated before or after the functions, new
  function code must keep working with the previous schema, or the migration
  must ship first in an earlier release.
- Note material changes in [CHANGELOG.md](CHANGELOG.md) so people know what an
  update brings before they sync.
