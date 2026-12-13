# Schema changes

Question answered: **How do I change the ApplyGo database schema without losing data or leaving the repository out of date?**

Every schema change is a new numbered SQL file in `neon/migrations/`. Applied files are never edited, changes are additive where possible, and the code, checks and documents that depend on the change go into the same pull request. Nothing applies a migration automatically: the owner applies each new file to the installation's database with `node neon/migrate.mjs upgrade` ([apply it to an installation](#apply-it-to-an-installation)).

An assistant making a schema change follows the [schema evolution playbook](../../playbooks/maintenance/schema-evolution.md). This page explains the same rules for people.

## How migrations work

- `neon/migrations/` holds numbered SQL files. The runner `neon/migrate.mjs` applies them in order, each exactly once.
- The runner records every applied file and its SHA-256 checksum in `applygo_migration.schema_version`. A rerun skips files already recorded and refuses a file whose checksum changed. That is why an applied file must never be edited.
- Files `001` to `005` are the baseline: tables, functions, constraints and indexes, views and triggers, and the public functions with their access rules. Each later file makes one narrow change.
- `neon/seeds/` holds the reference data a new installation loads after the migrations: `seed.sql` (job-board providers) and `seed_playbooks.sql` (the playbooks copied into the database).

The runner's commands and safety checks are described in the [`neon/` README](../../neon/README.md).

## Write a migration

1. Inspect what exists first: the tables, functions, constraints, indexes and row-level security policies that touch the area. Confirm that the need is not already modelled.
2. Add a new file with the next number and a name that says what it changes, in the form `<next number>_<what_changes>.sql`.
3. Start the file with a comment that states the problem, the objects that change, and whether older code still works with the new schema.
4. Prefer additions: a new column, table or relationship. A rename, a drop or a narrower type can break the deployed functions, and a function rollback does not undo a migration.
5. Keep generated IDs and person-specific data out of the file.
6. Keep every `career` table under row-level security, and set a fixed `search_path` on every `SECURITY DEFINER` function.

A change that destroys data, weakens access rules, changes how people are identified, or cannot be reversed needs the owner's explicit approval before anyone applies it to a live database.

## Change everything that depends on it

Put these in the same pull request as the migration, so the repository never describes a schema that differs from the one the code expects:

- function code under `neon/functions/src/` that reads or writes the changed objects;
- tests and the SQL checks under `neon/validation/`;
- the expected table list in `scripts/checks/validate_sql.py` and `neon/validation/health.sql`, when a table is added or removed;
- affected playbooks, and `neon/seeds/seed_playbooks.sql` when a seeded playbook changes;
- the pages under [`docs/database/`](../database/schema.md);
- the changelog, when the change matters to an installation.

When a playbook's meaning changes, raise its `version` in the file's front matter and say why in the commit.

## Check it

| Check | Command or workflow | What it proves |
|---|---|---|
| SQL syntax and source rules | `python scripts/checks/validate_sql.py` | Every file parses, and every expected `career` table enables row-level security. |
| Fresh install and upgrade | `scripts/ci/ci-neon-migrations.sh`, or the `migrations.yml` workflow on a pull request that touches `neon/` | All files apply in order to an empty PostgreSQL 16 database, a second run skips them, and the seeds load. With two ledger rows removed, an `upgrade` dry run changes nothing, `--already-applied` records a file without running it, a failing file stops the run, and the refusals hold. |
| Whole pipeline | `npm run verify:pipeline` | The migrations, the SQL regressions and a full service sweep on a disposable local database. See [whole-pipeline verification](../troubleshooting/pipeline-verification.md). |

These checks prove the source. They do not prove the installation's database. After the owner applies the file, read the changed objects back from the live database, and for a change to search, hydration or the optimizer, read the next run's telemetry before you call the change verified.

## Apply it to an installation

Nothing applies a migration automatically. After an update brings new files into `neon/migrations/`, the owner brings the installation's database up to date with the runner's `upgrade` phase, then redeploys the functions. `upgrade` works on any existing installation that has the migration ledger (`applygo_migration.schema_version`), whether `fresh` built it or not. It connects only to the installation's database, with the same direct connection and database-name checks as `fresh`, and prints no connection string or password. The steps below run it from a machine that reaches the database; when yours cannot, run the same steps [from GitHub Actions](#from-github-actions).

1. **Dry run.** Without `--apply`, `upgrade` changes nothing. It checks every recorded file's checksum, then lists each file the ledger does not record, in order, as `APPLY`:

   ```sh
   APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" \
   APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production \
     node neon/migrate.mjs upgrade
   ```

2. **Check each listed file against the database.** A file can be missing from the ledger although its change is already in the database, for example when someone applied it by hand. For each listed file, read the objects it creates or changes back from the database. A file whose change is fully present is already applied; do not run it again. When a file is only partly present, stop and repair the database first. The runner never decides this for you.
3. **Name the files that are already applied** and run the dry run again. Each one now shows as `MARK`: it is recorded with its checksum but not run. A name that is not a migration file, or that is already recorded, is refused.

   ```sh
   APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" \
   APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production \
     node neon/migrate.mjs upgrade --already-applied <file>.sql,<file>.sql
   ```

   The flag takes a comma-separated list and can be repeated. Leave it out when every listed file is new.
4. **Apply.** Run the same command with `--apply`. Each `APPLY` file runs in its own transaction and is recorded; each `MARK` file is only recorded. A file that fails rolls back, the run stops there, and the files before it stay applied. The report names the failed file and its SQL error code; fix the cause and run the same command again.

   ```sh
   APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" \
   APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production \
     node neon/migrate.mjs upgrade --already-applied <file>.sql --apply
   ```

5. **Redeploy the functions** with the **Deploy Neon functions** workflow, after the migration and never before, so new function code never runs against the older schema. See [Deploy the functions](deploy-functions.md).
6. Read the changed objects back from the database.

Each run writes a `migration-report.json` (or the path in `APPLYGO_MIGRATION_REPORT`) with the plan and the files applied, marked and refused, and adds an audit row with phase `upgrade` to `applygo_migration.parity_run`. A dry run writes only that audit row.

`upgrade` refuses:

| Code | Cause | What to do |
| --- | --- | --- |
| `UPGRADE_NO_LEDGER` | The database has no `career` schema or no `applygo_migration.schema_version`. It changes nothing in that database. | A new installation uses `fresh`. |
| `SCHEMA_CHECKSUM_MISMATCH` | A recorded file's contents differ from the file in the repository. | An applied file was edited; restore it. Changes go in a new file. |
| `ALREADY_APPLIED_REFUSED` | A name passed to `--already-applied` is not a migration file, or is already recorded. | Correct the list. |

### From GitHub Actions

The **Upgrade the Neon database (owner only)** workflow (`.github/workflows/neon-upgrade.yml`) runs `upgrade` from GitHub Actions. It starts only by hand, from the repository's **Actions** tab. It uses the names the [deploy workflow](deploy-functions.md#secrets-and-variables) already has, and nothing else: the secret `NEON_API_KEY` and the variables `NEON_PROJECT_ID`, `NEON_BRANCH` (default `main`) and `APPLYGO_NEON_DATABASE_NAME` (default `applygo_production`).

The functions connect as `applygo_runtime`, which cannot change the schema. So the workflow asks the Neon API which role owns the database and gets a direct (non-pooled) connection string for that role (`scripts/operator/neon-owner-url.mjs`). The string is masked in the log and kept only in the job's environment; it is never printed and never written to the report. The workflow runs in the `neon-functions` environment, so the reviewers you require for a deploy approve it too, and it never runs at the same time as a function deploy.

| Input | Default | Meaning |
| --- | --- | --- |
| `apply` | off | Off: a dry run that changes nothing. On: the run passes `--apply`. |
| `already_applied` | empty | Comma-separated file names passed to `--already-applied`. |
| `backup_branch` | on | With `apply`, first create the branch `pre-upgrade-<UTC time>-run<run id>` from the database's branch, with no compute. It is the rollback point. Skipped on a dry run and on a rehearsal. |
| `rehearsal` | off | Copy the database's branch to a new branch `upgrade-rehearsal-<UTC time>-run<run id>` with its own compute, and run the upgrade there. The configured branch is not touched. |

The run summary says whether the run was a dry run or applied, names the backup or rehearsal branch with its ID, and shows the plan lines the runner printed. The report is attached to the run as the artifact `migration-report`; the workflow checks first that it holds no connection string. On a public fork, the log, the summary and the artifact are public: they hold file names, branch names and branch IDs, never a connection string.

1. **Dry run.** Run the workflow with every input at its default. The summary lists each file the ledger does not record as `APPLY`.
2. **Check each listed file against the database**, as in step 2 above: read the objects it creates or changes back, for example in the Neon console's SQL editor. Note each file whose change is fully present. Stop and repair the database first when a file is only partly present.
3. **Rehearse.** Run with `rehearsal` and `apply` on, and `already_applied` set to the files from step 2 (empty when there are none). The upgrade runs on the copy; the files listed as `MARK` are recorded, the others run. Read the changed objects back on the rehearsal branch. When a file fails, your branch is unchanged: fix the cause and rehearse again, which creates a new rehearsal branch.
4. **Apply.** Run with the same `apply` and `already_applied` and with `rehearsal` off. With `backup_branch` on, the run first creates the backup branch and names it in the summary; then it applies the plan to your branch.
5. **Redeploy the functions** and read the changed objects back, as in steps 5 and 6 above.
6. **Delete the extra branches by hand** in the Neon console: the rehearsal branch once you have reviewed it, and the backup branch once the new schema is proven (the functions are redeployed and work). Until then each one counts toward the project's branches and storage, and the rehearsal branch's compute toward compute time while it runs.

The backup branch is the rollback point. To undo an applied upgrade, restore your branch from the backup branch with Neon's branch restore, with the backup branch as the source, then redeploy the functions from a commit that matches the older schema. A restore also discards every write made after the backup was created.

## Databases without a migration ledger

A database built by applying every file by hand with `psql` has no `applygo_migration.schema_version`, so neither `fresh` nor `upgrade` knows what it holds; both refuse it. Keep applying later files to it by hand, in order, with `-v ON_ERROR_STOP=1`. Do not replay the baseline over it to make the numbers match.

A `fresh` run against such a database refuses it (`SCHEMA_NOT_FROM_FRESH`) but leaves an empty ledger behind. `upgrade` then lists every file as unrecorded: check each one against the database as in step 2 and name every file already present with `--already-applied` before you pass `--apply`.
