# `neon/`: the database schema and the server functions

This folder holds the SQL that builds a ApplyGo database and the source of the four server functions that run next to it.

**Neon** is the hosted PostgreSQL service each installation runs on. Your database, `applygo_production`, stores your career evidence, preferences, jobs, applications and search history in the `career` schema. Neon also hosts **Neon Functions**: serverless programs that start when a request arrives. ApplyGo uses four of them as its backend.

## When it's used

| When | What happens | Who starts it |
| --- | --- | --- |
| Once, during setup | `migrate.mjs fresh` applies every file in `migrations/` to an empty database. | You ([install guide](../docs/getting-started/install.md), step 2) |
| After an update adds a migration | `migrate.mjs upgrade` applies the new files: a dry run first, then `--apply`, then you redeploy the functions. Nothing applies migrations automatically. | You ([schema evolution](../docs/development/schema-evolution.md#apply-it-to-an-installation)) |
| When the functions change | The **Deploy Neon functions** workflow builds, tests and deploys them. Merging code does not redeploy them. | You ([install guide](../docs/getting-started/install.md), step 3) |
| On every pull request | CI builds and tests the function bundles. A change under `neon/` also replays all migrations on an empty local database. CI never connects to Neon. | GitHub Actions |

## The four functions

| Function | Source folder | What it does |
| --- | --- | --- |
| `applygomcp` | `functions/src/applygo-mcp/` | The connector your AI assistant calls. MCP (Model Context Protocol) is a standard way for an assistant to use outside tools. See the [tool reference](../docs/automation/applygo-mcp.md). |
| `dashboardapi` | `functions/src/applygo-dashboard-api/` | The dashboard's backend. The dashboard reaches it through [`api/`](../api/README.md). |
| `githubrelay` | `functions/src/applygo-github-relay/` | Lets the scheduled GitHub Actions sweep call `applygomcp`. It first checks GitHub's signed identity token (OIDC) and accepts only your repository. |
| `atshydrator` | `functions/src/career-ats-hydrator/` | Reads employer job boards on a schedule, when its trigger is enabled. See [job-board hydration](../docs/ats/hydration.md). |

Each function has one copy of its source. `functions/build.mjs` bundles it for Neon.

## What's inside

| Path | What it is |
| --- | --- |
| `migrations/` | Numbered SQL files, applied in order, each exactly once. Each file starts with a comment that says what it changes. |
| `seeds/` | Reference data a new installation loads after the migrations: `seed.sql` (job-board providers) and `seed_playbooks.sql` (the playbooks copied into the database). |
| `validation/` | SQL checks. `health.sql` is read-only. `smoke_test.sql` and the `*_regression.sql` files run inside a transaction; `scripts/verify/verify-pipeline.mjs` runs them. |
| `migrate.mjs` | The migration runner. Its `fresh` phase builds a new database; its `upgrade` phase applies new files to an existing one. |
| `migration.test.mjs` | Tests for the runner's safety checks. |
| `inventory.sql` | A read-only query that lists the schema's tables, columns, indexes and functions. The runner uses it to compare two databases. |
| `functions/src/` | The functions' source, each with its unit tests (`*.test.mjs`). |
| `functions/entries/` | One entry file per function. |
| `functions/build.mjs` | Bundles each function for Node.js 24 with esbuild into `neon/.functions/`, which git ignores. |
| `functions/runtime-db.mjs` | Opens a function's database connection. |
| `functions/deno-shim.mjs` | An adapter that lets the source, written in the Deno style (`Deno.env`, `Deno.serve`), run on Neon's Node.js. |
| `functions/deploy.mjs` | Deploys the bundles through the Neon API. The workflow runs it. |
| `functions/smoke.mjs` | Runs read-only checks against each deployed function. |
| `functions/functions.test.mjs`, `functions/test-fixtures/` | Tests of the built bundles against a fake database. |
| `package.json`, `package-lock.json` | This folder's own dependencies: `postgres`, `jose` and `esbuild`. |

A function connects only through `APPLYGO_DATABASE_URL`. It refuses to start unless that URL names a Neon host and the `applygo_production` database, and it never uses the `DATABASE_URL` that Neon injects. This stops a function from writing to the project's default database by mistake.

## Apply the migrations to a new database

1. Create the Neon project and an empty database named `applygo_production`.
2. Install this folder's dependencies: `npm ci --prefix neon`.
3. Run the runner with a direct (not pooled) connection string for the database owner:

   ```sh
   APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" \
   APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production \
     node neon/migrate.mjs fresh
   ```

4. Load the reference data in `seeds/` with `psql`. `fresh` does not load it.
5. Run `validation/health.sql` to read the schema back.

The [install guide](../docs/getting-started/install.md) gives the full commands, including how to set the functions' database password with `APPLYGO_RUNTIME_PASSWORD`.

### What `fresh` does

- It applies each file in `migrations/` that the database has not recorded, in name order, each in its own transaction.
- It records each applied file and its SHA-256 checksum in `applygo_migration.schema_version`. A rerun skips recorded files and continues where a failed run stopped.
- It stops with `Migration checksum changed` when a recorded file's contents differ. An applied migration must never be edited.
- It starts only on a database with no `career` schema, or on one it built itself. It refuses any other existing schema with `SCHEMA_NOT_FROM_FRESH`, because that database has no reliable record of which files were applied.
- It refuses a pooled (`-pooler`) host, and a target database named `postgres`, `applygo_pilot` or `applygo_shadow`. The database in the URL must match `APPLYGO_MIGRATION_TARGET_DATABASE`.
- It writes a report to `migration-report.json` (or the path in `APPLYGO_MIGRATION_REPORT`). The report never holds a password.

### The functions' database role

Migration `033_runtime_role_on_fresh_install.sql` creates the role `applygo_runtime` without a login. With `APPLYGO_RUNTIME_PASSWORD` set (24 to 128 letters, digits or `. _ ~ -`), `fresh` turns on the role's login with that password and logs in once to verify it. `fresh` never prints or stores the password. Where the role already has access, the migration changes nothing.

### Migration rules

- Never edit a file that has been applied. Add a new, higher-numbered file instead.
- Prefer additive changes, so a function built against the previous schema keeps working. See [schema evolution](../docs/development/schema-evolution.md).
- Files `001`–`005` are the baseline schema (tables, functions, constraints and indexes, views and triggers, public functions and security). Files from `006` on each make one change.
- This folder holds the only migration chain.

### Other runner phases

`migrate.mjs` also accepts `schema`, `backfill`, `refresh`, `verify` and `provision-runtime`. These phases copy an existing ApplyGo database from another PostgreSQL server into Neon and compare every table. They need `APPLYGO_MIGRATION_SOURCE_URL` as well. A new installation does not use them. `refresh` refuses to run once Neon is recorded as the authoritative database, so it cannot overwrite live data.

## Apply new migrations to an existing database

After an update adds files to `migrations/`, run `upgrade` with the same two variables. It works on any database that has the ledger `applygo_migration.schema_version`, whether `fresh` built it or not, and connects only to that database.

```sh
export APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production
node neon/migrate.mjs upgrade                                   # dry run: the plan, nothing changes
node neon/migrate.mjs upgrade --already-applied <file>.sql      # dry run with verified files marked
node neon/migrate.mjs upgrade --already-applied <file>.sql --apply
```

- It refuses a database without the `career` schema or the ledger (`UPGRADE_NO_LEDGER`; use `fresh` for a new database), and any recorded file whose checksum changed.
- The dry run lists each unrecorded file in order as `APPLY` (run it) or `MARK` (record it without running it).
- `--already-applied` takes a comma-separated list and can be repeated. Each name must be a migration file the ledger does not record. Name only files whose change you have checked is already in the database; the runner never works this out itself.
- With `--apply`, each `APPLY` file runs in its own transaction under the migration lock and is then recorded. The first failure stops the run: that file rolls back, the files before it stay. The report names the file and its SQL error code.
- Every run writes the report and an audit row with phase `upgrade` in `applygo_migration.parity_run`.

Then redeploy the functions. The full procedure is in [schema evolution](../docs/development/schema-evolution.md#apply-it-to-an-installation).

When your machine cannot reach the database, the dispatch-only workflow `.github/workflows/neon-upgrade.yml` (**Upgrade the Neon database**) runs the same `upgrade` from GitHub Actions with the database owner's direct connection, which it gets from the Neon API. It can rehearse on a copy of the branch and creates a backup branch before it applies ([from GitHub Actions](../docs/development/schema-evolution.md#from-github-actions)).

## Deploy the functions

The workflow `.github/workflows/deploy-neon-functions.yml` (**Deploy Neon functions**) deploys the functions. It runs only when you start it from the repository's **Actions** tab. A push never deploys.

The workflow runs these steps:

1. It checks that the repository secret `NEON_API_KEY` is set and that a trigger request is allowed.
2. It installs this folder's dependencies and runs `npm run test:functions`, which builds the bundles and tests them.
3. It runs `functions/deploy.mjs`, which deploys in the order `applygomcp`, `dashboardapi`, `atshydrator`, `githubrelay`.
4. It runs `functions/smoke.mjs`, which calls each deployed function with read-only requests and reports statuses and counts.

| Input | Values | Default | Meaning |
| --- | --- | --- | --- |
| `function` | `all`, one function name, `none` | `all` | Which function to deploy. |
| `hydrator_trigger` | `none`, `enable`, `disable` | `none` | Whether to change the hydrator's schedule trigger, `applygo-ats-hydrator` (hourly at minute 17). |
| `confirm_supabase_cron_stopped` | `true`, `false` | `false` | Must be `true` to enable the trigger. See the note below. |
| `runtime_mode` | `neon`, `frozen` | `neon` | `frozen` makes the functions answer career calls with HTTP 503, which stops all writes. |
| `smoke_person_id` | a person ID | empty | The person for the read-only smoke checks. Prefer the secret `APPLYGO_SMOKE_PERSON_ID`, because a typed input shows on the run page. With neither, the smoke reads the installation's default person (`career.default_person_id()`). |

Enabling the trigger also requires a run from `main`. The confirmation input exists for an installation that moved from the earlier Supabase backend: its old scheduler and the Neon trigger must never run at the same time. On a new installation there is no old scheduler, so set the input to `true`.

`githubrelay` trusts exactly one repository: the one the workflow runs in. The workflow reads the repository's name and numeric IDs from the GitHub context, so a fork's deploy trusts only that fork.

The [deploy guide](../docs/development/deploy-functions.md) covers the secrets, the trigger and rollback.

## How to run / test it

From the repository root:

```sh
npm ci --prefix neon
npm test --prefix neon                         # runner tests and bundle tests
npm run build:functions --prefix neon          # build the bundles into neon/.functions/
node --test neon/migration.test.mjs            # the runner's safety checks, as CI runs them
node --test 'neon/functions/src/**/*.test.mjs' # the functions' unit tests, as CI runs them
scripts/ci/ci-neon-migrations.sh               # replay all migrations on an empty local database, then exercise upgrade
```

`scripts/ci/ci-neon-migrations.sh` needs a local PostgreSQL server and refuses any host other than `localhost`. Its header lists the variables it reads.

These tests prove the code. They do not prove your installation: after a deploy, read the workflow's smoke-check results.

## Related

- [Install guide](../docs/getting-started/install.md): the database (step 2) and the functions (step 3)
- [Deploy the functions](../docs/development/deploy-functions.md): deploying, the hydrator trigger and rollback
- [Table reference](../docs/database/schema.md): what each table stores
- [Architecture overview](../docs/architecture/overview.md) and [database map](../docs/architecture/database-map.md)
- [Where data lives](../docs/architecture/where-data-lives.md): which secret lives in which service
