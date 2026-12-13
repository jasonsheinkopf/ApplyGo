# Deploy the functions

Question answered: **How do I deploy the ApplyGo functions to my own Neon project, confirm they work, and roll back?**

One GitHub workflow, **Deploy Neon functions (owner only)**, builds four small server programs, deploys them next to your database and runs read-only checks against each one. It runs only when you start it: merging code never redeploys a function. Set one secret and one variable, run the workflow with `function=all`, then give each printed URL to the client that calls it.

Run it once during setup ([install guide, section 3](../getting-started/install.md#3-deploy-the-functions)) and again after any change under `neon/functions/`, including one that arrives by syncing your fork.

## After an update

When syncing your fork brings new files into `neon/migrations/`, update the database first and the functions second, because new function code can depend on the new schema:

1. Run `node neon/migrate.mjs upgrade` against your database. Without `--apply` it is a dry run: it changes nothing and lists each file your database has not recorded.
2. For each listed file, check whether its change is already in your database (for example because it was applied by hand). Pass only the files you have verified to `--already-applied`, so they are recorded without running again.
3. Run the same command with `--apply`.
4. Run this workflow with `function=all`.

The commands, what each run reports and what `upgrade` refuses are in [schema evolution](schema-evolution.md#apply-it-to-an-installation). When your own machine cannot reach the database, run steps 1 to 3 with the **Upgrade the Neon database (owner only)** workflow (`neon-upgrade.yml`) instead: it uses this workflow's secret and variables, can rehearse the upgrade on a copy of the branch, and creates a backup branch before it applies ([from GitHub Actions](schema-evolution.md#from-github-actions)). An update with no new migration needs only step 4.

## What gets deployed

A Neon Function is a serverless program that Neon starts when a request arrives. ApplyGo has four. Each has a fixed short name (its slug) that Neon uses in the function's URL.

| Slug | Source in `neon/functions/src/` | What it does | Who calls it |
| --- | --- | --- | --- |
| `applygomcp` | `applygo-mcp/` | The ApplyGo MCP server: the tools your assistant uses to read and change your search. | Your assistant's connector; `githubrelay` |
| `dashboardapi` | `applygo-dashboard-api/` | The dashboard's backend. | The Vercel proxy `api/dashboard.mjs` |
| `githubrelay` | `applygo-github-relay/` | Lets the scheduled sweep (the GitHub Actions job that reads employer job boards) call ApplyGo tools without a stored credential. | `.github/workflows/applygo-ats-sweep.yml` |
| `atshydrator` | `career-ats-hydrator/` | Hydration: refreshes saved postings from the official boards of the 8 least recently attempted sources per run. | A Neon schedule trigger |

A function's URL has the form `https://<branch_id>-<slug>.compute.<cell>.<region>.aws.neon.tech`. The workflow prints all four in its run summary.

```mermaid
flowchart LR
  A["Your assistant"] --> M["applygomcp"]
  V["Vercel: api/dashboard.mjs"] --> D["dashboardapi"]
  S["Sweep workflow"] -->|"GitHub OIDC token"| R["githubrelay"]
  R -->|"internal token"| M
  T["Neon schedule trigger"] --> H["atshydrator"]
  M --> DB[("applygo_production")]
  D --> DB
  H --> DB
```

## Before you start

- The database exists and the migrations are applied: with `fresh` on a new installation ([install guide, section 2](../getting-started/install.md#2-create-and-verify-the-database)), with `upgrade` after an update ([above](#after-an-update)). The deploy stops if the branch has no database with the expected name.
- You know the runtime role's pooled connection string, if you set the `applygo_runtime` password yourself during a fresh install.

## Secrets and variables

Set these in the repository under **Settings → Secrets and variables → Actions**.

| Name | Kind | Required | Purpose |
| --- | --- | --- | --- |
| `NEON_API_KEY` | secret | yes | Lets the workflow deploy through the Neon API. Neon's GitHub integration can add it. |
| `NEON_PROJECT_ID` | variable | recommended | The Neon project. When it is empty, the deploy uses the only project the key can see and fails if the key sees more than one. |
| `NEON_BRANCH` | variable | no | Branch to deploy to. Default `main`. |
| `APPLYGO_NEON_DATABASE_NAME` | variable | no | Database the functions must connect to. Default `applygo_production`. |
| `APPLYGO_NEON_DATABASE_ROLE` | variable | no | Role used when the workflow asks Neon for a connection string. Default `applygo_runtime`. |
| `APPLYGO_NEON_DATABASE_URL` | secret | on a fresh install | The runtime role's pooled connection string. Without it, the deploy asks the Neon API for the pooled connection of `APPLYGO_NEON_DATABASE_ROLE`. A fresh install sets that role's password in SQL, so Neon cannot supply it: set this secret. |
| `APPLYGO_NEON_INTERNAL_TOKEN` | secret | no | The shared secret between `githubrelay` and `applygomcp`. Without it, the deploy derives one from `NEON_API_KEY`, the project and the branch. |
| `APPLYGO_HYDRATOR_TOKEN` | secret | no | Allows a manual, authenticated hydrator run. Without it only the schedule trigger can start a run. |
| `APPLYGO_PARALLEL_API_KEY` | secret | no | Parallel Search key used by `resolve_company_ats` ([ApplyGo MCP](../automation/applygo-mcp.md#parallel-search)). Without it the tool uses the free anonymous search. |
| `APPLYGO_PARALLEL_SEARCH_URL` | variable | no | Overrides the Parallel Search endpoint. |
| `APPLYGO_SMOKE_PERSON_ID` | secret | no | Person whose state the smoke checks read. Without it, the smoke reads the installation's default person (`career.default_person_id()`, through the internal sweep plan check). With no default person either, the two person-scoped checks are skipped. |

The workflow passes secret values to each function's encrypted environment through the Neon API. It masks them in the log and writes none of them to the repository.

The first run creates a GitHub environment named `neon-functions`. Add yourself under **Required reviewers** there so that every deploy waits for your approval.

## Run the deploy

1. Open **Actions → Deploy Neon functions (owner only)** and choose **Run workflow**.
2. Set the inputs:

   | Input | Values | Use |
   | --- | --- | --- |
   | `function` | `all`, one slug, or `none` | `all` for a first deploy. `none` changes only the hydrator trigger. |
   | `hydrator_trigger` | `none` (default), `enable`, `disable` | See [the hydrator trigger](#turn-on-the-hydrator-trigger). |
   | `confirm_supabase_cron_stopped` | checkbox | Required with `enable`. See the same section. |
   | `runtime_mode` | `neon` (default), `frozen` | `frozen` makes every career-data call answer 503. |
   | `smoke_person_id` | a person ID, or empty | Leave empty to use the secret, or the default person when no secret is set. A typed value is visible on the run page. |

3. Approve the run if the environment asks for a reviewer.

The job (`neon/functions/deploy.mjs`) then:

1. Tests the function bundles (`npm run test:functions --prefix neon`).
2. Bundles each handler for Node.js 24 with esbuild.
3. Deploys in the order `applygomcp`, `dashboardapi`, `atshydrator`, `githubrelay`, and waits up to 5 minutes for each deployment to report `completed`.
4. Applies the trigger request.
5. Writes the URLs to the run summary and runs the smoke checks.

On the very first deploy, `applygomcp` is deployed twice. Its public URL is unknown until Neon creates the function, and the server needs that URL in `APPLYGO_PUBLIC_MCP_URL` for its OAuth metadata.

`githubrelay` needs the URL of `applygomcp`, so deploy `applygomcp` first when you deploy one function at a time. The script refuses otherwise.

## Confirm it worked

The last step, `neon/functions/smoke.mjs`, fails the run when any check fails. It only reads: it calls no tool that writes, starts no hydration run and pairs no device. Each check retries for about a minute, because a new deployment can take a short while to replace running instances.

| Function | Check | Expected |
| --- | --- | --- |
| `applygomcp` | `GET /health` | 200 and `backend: "neon"` |
| `applygomcp` | OAuth metadata at `/.well-known/oauth-protected-resource` | 200, and `resource` equals the function's URL |
| `applygomcp` | `tools/list` without a grant | 401 |
| `applygomcp` | `get_capabilities` and `get_state` for the smoke person, through the internal route | 200 (skipped without a smoke person) |
| `dashboardapi` | `OPTIONS` | 204 |
| `dashboardapi` | `GET` without a device token | 401 `device_authorization_required` |
| `dashboardapi` | `GET` with an unknown device token | 401 `device_not_authorized`. This one reads the database. |
| `githubrelay` | `GET ?op=health` | 200, and it names this repository |
| `githubrelay` | `POST` without a token | 401 |
| `githubrelay` | `POST` with a real GitHub token from the deploy workflow | 401, because only the sweep workflow is accepted |
| `atshydrator` | `GET` | 405 |
| `atshydrator` | `POST` without the trigger header or token | 401 |

The run summary shows each result as `PASS` or `FAIL`. The smoke checks prove that the functions answer and reach the database. They do not prove that a client is connected, so finish the next section and check each client.

## Point each client at its function

A deploy changes no client. Give each URL from the run summary to the thing that calls it:

| Function | Setting | Then check |
| --- | --- | --- |
| `applygomcp` | The connector URL in your assistant, paired with a code ([connect your assistant](../getting-started/connect-assistant.md)). | `get_capabilities` reports `backend: "neon"`. |
| `dashboardapi` | Vercel environment variable `APPLYGO_DASHBOARD_API_URL`, then redeploy the dashboard ([Vercel dashboard](../getting-started/vercel-dashboard.md)). | A paired browser loads jobs; an unpaired one gets 401. |
| `githubrelay` | Repository secret (or variable) `APPLYGO_RELAY_URL` ([parallel sweep](../automation/parallel-sweep.md)). | A manual sweep run reaches the server and reports counts. |
| `atshydrator` | Nothing to set. The trigger below calls it. | `career.ats_hydration_run` gains a row after the next firing. |

A function's URL comes from the branch and the slug, and a slug never changes after its first deploy, so you set these once per branch.

## Turn on the hydrator trigger

The hydrator runs on a Neon schedule trigger named `applygo-ats-hydrator`, hourly at minute 17 UTC (`TRIGGER_CRON` in `neon/functions/deploy.mjs`). The deploy leaves the trigger alone unless you ask.

Enable it once at least one company source is configured:

1. Run the workflow from `main` with `function=none` and `hydrator_trigger=enable`.
2. Tick `confirm_supabase_cron_stopped`. The checkbox guards installations that are moving off the retired Supabase backend, where a second scheduler could fetch the same sources. A new installation has no such scheduler, so tick it.
3. After the next firing, confirm a run in `career.ats_hydration_run` finished and wrote snapshots.

The workflow refuses `enable` from any branch other than `main`, and without the confirmation.

Two kinds of guard protect the hydrator:

- **Caller check.** The hydrator accepts a `POST` only with Neon's `X-Neon-Trigger-Invocation-Id` header or `Authorization: Bearer $APPLYGO_HYDRATOR_TOKEN`. Neon strips `X-Neon-*` headers that a client sets, so only the trigger system can send the first.
- **No overlap.** Each run takes the 8 least recently attempted sources, so two runs at once would fetch the same boards. Three checks, in the order below, stop a second run.

| Check | Where it lives | When it triggers | What that firing returns |
|---|---|---|---|
| Same instance busy | `neon/functions/entries/atshydrator.mjs` (an in-memory flag) | This function instance is already running a hydration. | `200` with `{"ok": true, "skipped": "run_in_progress", "scope": "isolate"}` |
| Recent run in the database | The same file | `career.ats_hydration_run` has a `running` row started in the last 4 minutes. | `200` with `{"ok": true, "skipped": "run_in_progress", "scope": "database"}` |
| Run start | `career_ats_start_run()` in `neon/migrations/005_public_rpcs_security.sql` | A `running` row started in the last 3 minutes exists. | The function raises `hydrator already running`; the hydrator answers `500` with that error. |

The first two are skips: the firing succeeds and fetches nothing. If the entry file cannot read the database for its check, it answers `503` and runs nothing. The third check is narrower than the second, so a firing reaches it only when two firings pass the entry file's read at the same moment. That firing fails with an error and fetches nothing.

None of these is a lock, so do not add a second scheduler.

## Roll back

Rolling back a function never moves data. All four functions read the same database, and a redeploy changes code and environment only.

| Situation | Action |
| --- | --- |
| A new build misbehaves | Create a branch or tag at the last good commit and run the workflow from it, with the same inputs. The deploy uses the code of the ref you run it from. |
| You need to stop all writes now | Run with `runtime_mode=frozen`. Every career-data call answers 503 until you redeploy with `neon`. |
| The hydrator must stop | Run with `function=none` and `hydrator_trigger=disable`. A run already queued for the coming minute still fires: if you disable the trigger at minute 16 or 17, treat it as stopped from minute 18. |
| A secret was exposed | Rotate it at its source, update the GitHub secret and redeploy `all`. |

A function rollback does not undo a migration. If the newer code depended on a migration, the older code must still work with the newer schema; ApplyGo migrations are additive for that reason ([schema evolution](schema-evolution.md)).

## How the build works

There is one copy of each handler, in `neon/functions/src/`. `neon/functions/build.mjs` bundles it into a single file for Node.js 24.

- **Deno-style source.** The handlers use `Deno.env.get`, `Deno.serve` and `npm:` imports. `neon/functions/deno-shim.mjs` supplies the two Deno calls on Node.js. The bundler maps each `npm:<name>@<version>` import to the package pinned in `neon/package.json` and fails when the versions differ.
- **One database gate.** Every handler imports `neon/functions/runtime-db.mjs`. It connects only to `APPLYGO_DATABASE_URL` and answers 503 before any query unless that URL names a `*.neon.tech` host and the expected database. It never uses the `DATABASE_URL` that Neon injects, because that points at the branch's default database.
- **Entry files.** `neon/functions/entries/<slug>.mjs` wraps each handler. Only `atshydrator.mjs` adds behaviour: the caller check and the first two overlap checks above.

Environment the deploy sets on each function:

| Slug | Environment names |
| --- | --- |
| `applygomcp` | `APPLYGO_DATABASE_URL`, `APPLYGO_DATABASE_NAME`, `APPLYGO_RUNTIME_MODE`, `APPLYGO_INTERNAL_TOKEN`, `APPLYGO_PUBLIC_MCP_URL`; optional `APPLYGO_PARALLEL_SEARCH_URL`, `APPLYGO_PARALLEL_API_KEY` |
| `dashboardapi` | `APPLYGO_DATABASE_URL`, `APPLYGO_DATABASE_NAME`, `APPLYGO_RUNTIME_MODE` |
| `atshydrator` | `APPLYGO_DATABASE_URL`, `APPLYGO_DATABASE_NAME`, `APPLYGO_RUNTIME_MODE`; optional `APPLYGO_HYDRATOR_TOKEN` |
| `githubrelay` | `APPLYGO_INTERNAL_TOKEN`, `APPLYGO_MCP_INTERNAL_URL`, `APPLYGO_GITHUB_REPOSITORY`, `APPLYGO_GITHUB_REPOSITORY_ID`, `APPLYGO_GITHUB_OWNER`, `APPLYGO_GITHUB_OWNER_ID` |

### How the relay knows which repository to trust

The relay accepts calls from exactly one repository: the one the deploy workflow ran in. The workflow sets the four `APPLYGO_GITHUB_*` values from its own GitHub context, so nobody types them and a fork's deploy trusts only that fork.

- A caller proves its identity with a GitHub OIDC token (a short-lived token GitHub signs for a workflow run). The relay checks the issuer, the signature, the repository and owner names and their numeric IDs.
- A sweep token (audience `applygo-ats-sweep`) must also pass the sweep policy in `applygo-github-relay/sweep-policy.mjs`, which limits the workflow file, the branch, the events and the tools the sweep may call.
- When any of the four values is missing, the relay answers `503 github_identity_not_configured` to every call, including the health check, and `deploy.mjs` refuses to deploy `githubrelay`.
- After you rename or transfer the repository, redeploy `githubrelay` so that it picks up the new name and IDs.

The relay also verifies a second audience, `applygo-agent-control`, for a workflow file named `applygo-agent-control-relay.yml`. This repository does not ship that workflow, so nothing can present such a token. Any request other than `op: "applygo_tool"` answers `501 control_surface_not_available`.

### Derived internal token

When `APPLYGO_NEON_INTERNAL_TOKEN` is not set, `deploy.mjs` derives the relay-to-MCP secret from `NEON_API_KEY`, the project ID and the branch ID with HMAC-SHA-256. Both functions get the same value without another stored secret. The cost: after you rotate `NEON_API_KEY`, redeploy `applygomcp` and `githubrelay` together, or the relay's calls are refused.

### Limits

Neon caps concurrent function invocations per account and answers `429` with `Retry-After` beyond the cap. The sweep client retries `429`. One person's load (assistant calls, a sweep with 6 parallel calls by default, one hydrator run an hour) is small; check Neon's current limits before you raise the sweep's concurrency.

## Run the same steps locally

Tests and the build need no Neon account:

```sh
npm ci --prefix neon
npm run test:functions --prefix neon     # test the built bundles against a fake database
npm run build:functions --prefix neon    # write the bundles to neon/.functions/
```

Deploy through the workflow, not from a laptop. The workflow supplies the trusted-repository values and the OIDC token that one smoke check needs, and it keeps the API key in GitHub.

## Historical: installations that used Supabase

ApplyGo originally ran these functions as Supabase Edge Functions with a `pg_cron` hydrator job. That backend is retired and its files are no longer in the repository; git history keeps them. Two traces remain:

- The workflow input `confirm_supabase_cron_stopped`. On an installation that still has the old `career-ats-hydrator` cron job, unschedule it before you enable the Neon trigger. The two schedulers must never run at the same time.
- Client settings that named a Supabase URL (`APPLYGO_SUPABASE_URL`, a `supabase.co` connector URL) are replaced by the settings in [Point each client at its function](#point-each-client-at-its-function).
