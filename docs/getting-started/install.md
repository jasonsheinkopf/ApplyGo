# Set up your own ApplyGo

Question answered: **How do I install ApplyGo in my own accounts, step by step, and how do I know each step worked?**

You create a Neon database, deploy four functions next to it, deploy the dashboard on Vercel, connect your assistant, then build your profile and run one search before anything is scheduled. Each step ends with a check that reads the real state back. Your assistant can run most of it: ask it to read [`AGENTS.md`](../../AGENTS.md) and [`playbooks/setup/bootstrap.md`](../../playbooks/setup/bootstrap.md) in your fork and guide you ([which assistant](which-assistant.md)).

This page holds the detail for the core installation. The [replication guide](replication-guide.md) is the map of the whole path, including auto-apply and the steps that need your hands.

## What you are building

| Piece | Where it runs |
|---|---|
| Career database (`applygo_production`) | **Neon** Postgres |
| ApplyGo MCP server, dashboard API, GitHub relay, ATS hydrator | **Neon Functions**, built from `neon/functions/src/` by `neon/functions/build.mjs` |
| Dashboard page | **Vercel** (`vercel.json`, `api/dashboard.mjs`) |
| Scheduled job-board sweep | **GitHub Actions** (`applygo-ats-sweep.yml`), through the relay |
| Scheduled tasks (review, Gmail intake, repair) | Your assistant's own scheduled tasks |

What this costs: [the cost guide](costs.md). How the pieces talk to each other: [architecture overview](../architecture/overview.md).

## Before you start

You need:

- Your own fork of this repository, opened with your assistant (a GitHub connector in a chat assistant, or a Claude Code or Codex session on a clone).
- For the commands on this page: Node.js 24, `npm`, and the `psql` client. A chat-only assistant cannot run them; it tells you what to click or run instead.

Create the private [installation manifest](installation-manifest.md) before you create anything at a provider. It records which resources belong to this installation, so a half-finished setup resumes without creating duplicate projects.

## 1. Connect your accounts

You need GitHub, Neon, Vercel and an assistant with scheduled tasks (Claude, ChatGPT, Gemini or Codex). A Google account with Google Drive is strongly recommended.

1. Connect each account when its step comes. Account creation, OAuth consent and some administrative actions need your hands.
2. Have your assistant run a harmless read on each connector and confirm the exact project it will act on.

| Account | Needed | Why |
|---|---|---|
| Google Drive (any Google account, free is fine; a new one just for the job search works) | Strongly recommended | Your résumé sits in a Google Doc you can open and edit by hand, even after the assistant updates it, and you can see what it changed. Each application gets one folder you and the assistant both use: the résumé sent, the answers, research, and an interview prep & notes doc. Without Drive everything still works from your database: the assistant keeps your résumés there, you change wording by asking it, and interview prep happens in the conversation ([Drive layout](replication-guide.md#drive-layout), [résumé tailoring](../automation/resume-tailoring.md)). |
| Gmail | No, recommended | A separate Gmail account used only for the job search. Apply with that address, and the assistant reads it (never sends from it without your approval) to track confirmations, rejections and replies ([Gmail intake](../../playbooks/applications/gmail-lifecycle-intake.md)). |

Each person in an installation uses their own Google account.

Provider prices and free-tier limits change; check each provider and the [cost guide](costs.md). Never copy another installation's profiles, applications, account IDs, device credentials or exports into yours.

## 2. Create and verify the database

1. **Create the database.** Create a Neon project and a database named `applygo_production`. Neon tools that take a database argument must always receive it: omitting it uses the project's default database, which is not the one ApplyGo uses.
2. **Choose a password for the functions' database role**, `applygo_runtime`, for example with `openssl rand -hex 32` (24 to 128 letters, digits or `. _ ~ -`). Keep it only in your shell for this step and in the GitHub secret below; never in a file, an issue or a chat.
3. **Build the schema** with the repository's runner, `neon/migrate.mjs fresh`. It applies every file in `neon/migrations/` in order, each exactly once, and records each file with its checksum in `applygo_migration.schema_version`:

   ```sh
   npm ci --prefix neon
   read -rs APPLYGO_RUNTIME_PASSWORD && export APPLYGO_RUNTIME_PASSWORD   # paste the password; it is not echoed
   APPLYGO_MIGRATION_TARGET_URL="$DIRECT_URL" \
   APPLYGO_MIGRATION_TARGET_DATABASE=applygo_production \
     node neon/migrate.mjs fresh
   ```

   `DIRECT_URL` is the owner role's connection string for `applygo_production`, from the Neon console's **Connect** dialog with connection pooling turned off. The runner refuses a pooled `-pooler` host.

   The runner prints how many files it applied and the state of the runtime role (`applygo_runtime can log in (password set, login verified)`). It also writes a sanitized `migration-report.json`, which is git-ignored and never holds the password.
4. **Load the reference data** in `neon/seeds/seed.sql` and `neon/seeds/seed_playbooks.sql`. `fresh` does not load them. They are plain SQL (job-board providers and playbooks), not a career profile:

   ```sh
   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f neon/seeds/seed.sql
   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f neon/seeds/seed_playbooks.sql
   ```
5. **Read the schema back** before you continue: the tables in the `career` schema and the dashboard functions in `public`. [`neon/validation/health.sql`](../../neon/validation/health.sql) does this in one read-only run (`psql "$DIRECT_URL" -f neon/validation/health.sql`). A healthy new database reports `0` for `missing_tables`, `unexpected_tables` and `rls_disabled_tables`.
6. **Create your person record.** Every ApplyGo tool call names one person, and the MCP server refuses the call until that person has an active workspace row. Choose a short lowercase ID (letters, digits, `_` or `-`) and keep it; the onboarding interview fills in the rest later:

   ```sql
   insert into career.person (id, full_name) values ('alex', 'Alex Example');
   insert into career.person_workspace (person_id, profile_slug) values ('alex', 'alex');
   ```
7. **Store the functions' connection string** as the GitHub Actions secret `APPLYGO_NEON_DATABASE_URL` (repository **Settings → Secrets and variables → Actions**):

   ```text
   postgresql://applygo_runtime:<password>@<endpoint>-pooler.<region>.aws.neon.tech/applygo_production?sslmode=require
   ```

   It is your `DIRECT_URL` with the user and password replaced and `-pooler` added after the endpoint ID, because the functions use the pooled endpoint.
8. **Record the step** in the setup checklist (`database`), so a later session knows it is done.

### If a migration fails

The report names the file and its SQL error code. Fix the cause and run the same command again: the runner skips the files already recorded and continues. Never skip a file.

### What `fresh` will and will not do

`fresh` starts only on a database with no `career` schema. Afterwards it resumes only a database it built itself, and it refuses any other existing schema (`SCHEMA_NOT_FROM_FRESH`), because that database has no reliable record of which files were applied.

After an update adds migrations, bring the database up to date with `node neon/migrate.mjs upgrade`, not `fresh`: a dry run first, then `--apply`, then redeploy the functions ([schema evolution](../development/schema-evolution.md#apply-it-to-an-installation)). `upgrade` also works on a database the runner did not build, as long as it has the migration ledger. When your machine cannot reach the database, run it with the **Upgrade the Neon database** workflow ([from GitHub Actions](../development/schema-evolution.md#from-github-actions)).

If you apply the files by hand with `psql` instead (001 through the highest number, in order, with `-v ON_ERROR_STOP=1`), the database has no ledger and the runner refuses it, so apply every later migration by hand too.

CI runs the same `fresh` command against an empty PostgreSQL 16 database on every change under `neon/` (`.github/workflows/migrations.yml`). The runner's other phases (`schema`, `backfill`, `refresh`, `verify`, `provision-runtime`) exist to move an older installation off the retired backend; a new installation never uses them ([`neon/README.md`](../../neon/README.md)).

### The runtime role

The functions connect as `applygo_runtime`, not as the database owner, so a bug in a function cannot change the schema. Migration `033_runtime_role_on_fresh_install.sql` creates the role on a new database with no password and no login. It has:

- `BYPASSRLS`, and no `SUPERUSER`, `CREATEDB` or `CREATEROLE`. The `career` tables keep row-level security on with no policies, so without `BYPASSRLS` the functions would see no rows.
- `CONNECT` on `applygo_production` and `USAGE` on schema `career`.
- `SELECT, INSERT, UPDATE, DELETE` on the `career` tables, `USAGE, SELECT, UPDATE` on its sequences and `EXECUTE` on its functions, plus the same as default privileges for objects that later migrations create.
- `EXECUTE` on the `public` functions that read `career`, and nothing on `applygo_migration`.

**Setting the login.** With `APPLYGO_RUNTIME_PASSWORD` set, `fresh` turns on `LOGIN` with that password and logs in once as `applygo_runtime` to prove it works. It never prints, reports or stores the password.

- Without the variable, the role stays without a login and `fresh` says so. Run the same command again with the variable set: it applies nothing new and only sets the login.
- Running it again with a different password rotates it. Then update the `APPLYGO_NEON_DATABASE_URL` secret and redeploy the functions.
- If you applied the files by hand, set the login yourself as the owner: `ALTER ROLE applygo_runtime WITH LOGIN PASSWORD '<password>';`. Neon accepts only a plain-text password here and stores it hashed.

**If the migration stops with SQL error `42501`.** Creating a `BYPASSRLS` role needs an owner role that has `BYPASSRLS` and `CREATEROLE` itself. Neon's project owner role normally has both. If yours does not, the migration stops instead of creating a role that would read no rows. Check with `select rolbypassrls, rolcreaterole from pg_roles where rolname = current_user;`.

**Why the secret is needed.** Without `APPLYGO_NEON_DATABASE_URL`, the deploy asks the Neon API for the role's connection string. That fallback has not been tested for a role whose password was set in SQL, so set the secret.

**An existing `applygo_runtime` role.** If the role already exists with access to `career`, migration 033 changes nothing and prints a notice. A role created by hand before the schema keeps its attributes and password; 033 adds only the grants it is missing.

## 3. Deploy the functions

The workflow **Deploy Neon functions** (`deploy-neon-functions.yml`) bundles the four handlers, deploys them through the Neon API, prints each URL in the run summary and runs read-only smoke checks. Nothing deploys on a push; you start it by hand.

1. **Set the values the workflow reads** (repository **Settings → Secrets and variables → Actions**):

   | Name | Kind | Needed | What it is |
   |---|---|---|---|
   | `NEON_API_KEY` | secret | yes | The Neon API key. Neon's GitHub integration can add it. |
   | `NEON_PROJECT_ID` | variable | recommended | Your Neon project. If it is missing, the deploy uses the only project the key can see. |
   | `APPLYGO_NEON_DATABASE_URL` | secret | yes, on a new installation | The runtime role's pooled connection string from [step 2](#2-create-and-verify-the-database). |
   | `APPLYGO_NEON_INTERNAL_TOKEN` | secret | optional | The secret the relay uses to call the MCP server. Without it the deploy derives one from `NEON_API_KEY`, so redeploy `all` after rotating that key. |
   | `APPLYGO_HYDRATOR_TOKEN` | secret | optional | Allows authenticated manual hydrator runs. |
   | `APPLYGO_PARALLEL_API_KEY` | secret | optional | The Parallel Search key for `resolve_company_ats`. Without it the free anonymous search is used. |
   | `NEON_BRANCH`, `APPLYGO_NEON_DATABASE_NAME`, `APPLYGO_NEON_DATABASE_ROLE` | variables | optional | Defaults: `main`, `applygo_production`, `applygo_runtime`. |

   Secret values go into each Neon function's encrypted environment through the API. They are masked in logs and never written to the repository.
2. **Run the workflow** with `function=all`. It deploys `applygomcp`, `dashboardapi`, `githubrelay` and `atshydrator`. Each function receives its own connection to `applygo_production`; none of them uses Neon's injected default-database URL.
3. **Protect later deploys.** The first run creates the GitHub environment `neon-functions`. Add yourself under **Required reviewers**, so every deploy waits for your approval.
4. **Check the run summary.** Each function URL is printed and its smoke checks pass.
5. **Enable the hydrator's schedule** once at least one official company source is configured: run the same workflow from `main` with `hydrator_trigger=enable`. The hydrator is the function that keeps a shared cache of job-board postings fresh, hourly. The workflow also asks for `confirm_supabase_cron_stopped=true`, a guard for older installations that are leaving the retired backend; a new installation has no such job, so set it to true.
6. **Confirm one hydration run** succeeded and wrote snapshots. "No sources configured" is different from a failed source.
7. **Connect your assistant** to the `applygomcp` URL with a pairing code for your person ID ([connect your assistant](connect-assistant.md)). Confirm that `get_capabilities` reports `backend: "neon"` and that `get_state` answers for your person.

### The relay trusts only your repository

The GitHub relay (`githubrelay`) accepts sweep requests from exactly one repository: the one the deploy workflow ran in. The workflow sets `APPLYGO_GITHUB_REPOSITORY`, `APPLYGO_GITHUB_REPOSITORY_ID`, `APPLYGO_GITHUB_OWNER` and `APPLYGO_GITHUB_OWNER_ID` on the function from its own GitHub context, so there is nothing to edit in the code.

After you rename or transfer the repository, redeploy `githubrelay` so it picks up the new name and IDs. The only GitHub caller a new installation needs is the sweep workflow, `applygo-ats-sweep.yml`.

## 4. Deploy the private dashboard

1. Create a Vercel project with the repository root as the project root, `npm run build` as the build command and `dist` as the output directory.
2. Set the Vercel environment variable `APPLYGO_DASHBOARD_API_URL` to the `dashboardapi` function URL. Do not put database URLs, service keys or private data in Vercel variables.
3. Verify that the production deployment is ready, that the stable URL shows the authorization page, and that a request without a valid device credential gets 401.

Details: [deploy the dashboard](vercel-dashboard.md).

## 5. Build the career profile through conversation

Your assistant follows [`playbooks/setup/profile-onboarding.md`](../../playbooks/setup/profile-onboarding.md) and [`playbooks/setup/search-preferences.md`](../../playbooks/setup/search-preferences.md):

1. It uses the person record from [step 2](#2-create-and-verify-the-database) (or creates one for each additional person) and stores your résumé in private storage.
2. It interviews you about what you did, the constraints, your decisions, the outcomes, your skills and what is missing. It keeps uncertainty as uncertainty and never invents a number.
3. It saves the structured evidence and reads it back for your review.
4. It records your hard rules (role interests, location and work eligibility, pay, seniority, work mode, posting age, exclusions) separately from the search strategy, which adapts over time.

Each additional person gets their own onboarding and their own rules. What the interview covers: [build your profile](../onboarding/profile.md).

## 6. Pair the browser

Your assistant follows [`playbooks/setup/dashboard-access.md`](../../playbooks/setup/dashboard-access.md):

1. It creates a random pairing code that lasts five minutes, stores only the code's hash with the people the browser may see, and gives you a private pairing link.
2. You open the link. Your browser exchanges the code for its own revocable device credential.
3. Test that an expired code and an invalid credential are refused, and that the browser shows only the permitted profiles.

Never commit pairing codes, device credentials or their hashes.

## 7. Test once, then schedule

1. **Run a first search** after you have reviewed the profile and the rules. Check the official links, scores, dates, that every row belongs to the right person, and that the decisions were saved.
2. **Set up the scheduled sweep.** Set the repository variables `APPLYGO_RELAY_URL` (the `githubrelay` URL) and `APPLYGO_SWEEP_ENABLED=true`, and mark each person to sweep with `scheduled_sweep` through `update_installation_settings` ([the parallel sweep](../automation/parallel-sweep.md)). On a fork, enable workflows once on the **Actions** tab.
3. **Create the scheduled tasks** in your assistant ([scheduled tasks](../automation/scheduled-tasks.md), [routines for your assistant](../../playbooks/routines/README.md)).
4. **Re-read every saved task and watch one real scheduled run.** A search that worked while you were watching does not prove the schedule works.

## Completion means evidence

Setup is complete only when every one of these has been observed:

- the schema read back from the database;
- a successful hydration run;
- a request without a credential refused;
- a paired browser that sees only its permitted profiles;
- a stable dashboard deployment;
- the profile read back and reviewed;
- a first search with saved decisions;
- one scheduled run that left a record.

Name anything unverified and call the setup partial until it passes. A clone alone creates no accounts, grants no access and starts no tasks.

A public fork must never receive private runtime data in issues, Actions logs or artifacts ([Git, forks and making a repository public](../architecture/access-and-security.md#git-forks-and-making-a-repository-public)).

## Optional: auto-apply

Auto-apply comes after every check above passes, never before:

1. Build your answer sheet ([replication guide](replication-guide.md#answer-sheet)).
2. Run dry runs, which fill a form and submit nothing.
3. Turn auto-apply on for yourself, with the limits you want.

After that, the Job Search Funnel task applies to the jobs your apply policy allows (by default, only jobs you approved one by one on the dashboard), and only when your assistant has a shell with this repository. A chat-only assistant never submits; approved jobs wait on the dashboard.

The engine, the apply policy and the safety rules: [auto-apply](../automation/auto-apply.md).
