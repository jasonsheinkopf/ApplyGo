# Fresh operator session

Question answered: **How does a brand-new shell session get ApplyGo access without anyone copying a token, and where does it find the installation's settings?**

A session mints a pairing code that lasts five minutes, stores only the code's hash in the database, exchanges the code for an OAuth grant, and revokes the grant when it ends. Everything about the installation and its people (who they are, who the owner is, the run cap, cost alerts, recommendation thresholds, screening rules) is read from the database through ApplyGo tools. The session needs only a few bootstrap values to reach the database. Nothing durable lives in the session.

**Who needs this page.** An operator: a person or an agent that runs the scripts in `scripts/operator/` from a shell. That is mainly a shell [routine](../../playbooks/routines/README.md#two-kinds-of-routine), which starts a new session on every firing, and anyone working after their container was wiped. An assistant that uses only the ApplyGo connector never needs it.

## Where things live

| What | Where | How a session gets it |
|---|---|---|
| Operator code: MCP client, screening engine, review loop, metrics, intake, application recording | `scripts/operator/`, `scripts/sweep/` | The repository checkout |
| Apply engine | `apply/` ([auto-apply](../automation/auto-apply.md)) | The repository checkout |
| Résumé builder and QA gate | `apply/resume/` ([résumé tailoring](../automation/resume-tailoring.md)) | The repository checkout |
| Profile, hard policy, search preferences, the auto-apply switch, the answer sheet, storage folder IDs | The person's database | ApplyGo tools (`get_state`, `get_search_preferences`) |
| Installation settings: people swept, the owner, run cap, cost alerts, watchdog tasks, application log sheet | The database (`career.meta`, `person_workspace.config.search`) | `get_installation_settings` |
| Recommendation thresholds and excluded employers | The person's database (`job_search_profile`) | `get_search_preferences` |
| Screening rules and discovery filters | The person's database, on the search profile | ApplyGo tools (`get_screening_rules`, `update_screening_rules`) |
| Résumé bases (synced from master Google Docs in the person's Drive when they use Drive), contact line, per-job tailoring, Drive folder ids (`get_drive_folders`) | The person's database | ApplyGo tools (`get_resume_bases`, `get_resume_tailoring`, `get_onboarding_progress`) |
| Bootstrap values: repository, connector URL, Neon project, database name | The routine prompt (rendered by `render-routine.mjs`), or `installation.json` in the operator directory | Already in the session |
| OAuth tokens, the pairing code, the review queue, rendered résumés | The session's operator directory | Created per session, deleted at the end |

The **operator directory** is `APPLYGO_OPERATOR_DIR`, or `<tmpdir>/applygo-operator-<uid>` by default (`.applygo-operator/` in a checkout is git-ignored too). The scripts create it with mode `0700` and write every file in it with mode `0600`. Never copy it between sessions.

### `installation.json` (bootstrap only)

This file holds only what a session needs to reach the database, and no secrets. Keep it in the operator directory on the machine where you run the scripts; `render-routine.mjs` copies the same values into each shell routine prompt, so a routine needs no file.

```json
{
  "repository": "<your-github-owner>/<repo>",
  "mcp_url": "https://<applygomcp host>",
  "neon_project_id": "<Neon project ID>",
  "database_name": "applygo_production"
}
```

Everything else lives in the database:

| Value | Where | Read with |
|---|---|---|
| The people | Active `person_workspace` rows; a pairing code from `connect.mjs mint` covers them | `get_capabilities` |
| The owner routines report to | `career.meta` `default_person_id` and that person's `full_name` | `get_installation_settings` → `owner` |
| People the scheduled sweep covers | `person_workspace.config.search.scheduled_sweep` | `get_installation_settings` → `scheduled_sweep` |
| Run cap and sweep concurrency | `career.meta` `sweep_policy` | `get_installation_settings` → `effective.sweep_policy` |
| Cost alert thresholds | `career.meta` `cost_alerts` | `get_installation_settings` → `effective.cost_alerts` |
| Scheduled tasks the watchdog checks | `career.meta` `watchdog_tasks` | `get_installation_settings` → `watchdog` |
| Application log spreadsheet | `career.meta` `application_log_sheet_id` (optional) | `get_installation_settings` |
| Recommendation thresholds, excluded employers, pay floor | The person's search profile | `get_search_preferences` |

Change installation settings with `update_installation_settings` and a person's thresholds and excluded employers with `update_recommendation_policy` (owner only; [ApplyGo MCP](../automation/applygo-mcp.md#installation-settings)). An older `installation.json` may still carry `owner_name`, `person_ids`, `private_drive_folder_id`, `resume_reference_doc_id` and `application_log_sheet_id`; the scripts ignore them. No routine downloads files from Drive any more: the résumé bases, the contact line and the tailoring are in the database ([résumé tailoring](../automation/resume-tailoring.md)).

### Move old settings into the database

An installation set up before these settings moved runs this once, from a session with MCP access (below), as the owner:

```sh
# Values from the old installation.json and the repository variables (Settings > Secrets and variables > Actions).
export APPLYGO_SWEEP_MAX_RUNS_PER_DAY=<value> APPLYGO_SWEEP_MIN_RUN_GAP_HOURS=<value> APPLYGO_SWEEP_CONCURRENCY=<value>
export APPLYGO_COST_THRESHOLDS=<value> APPLYGO_COST_SPIKE_GB=<value>
node scripts/operator/import-installation-settings.mjs --person <owner person_id> \
  --installation <old installation.json> --sweep-person-ids <id,id> \
  --default-person <owner person_id> --watchdog-task "<task title>" --watchdog-task "<task title>"
# Read the dry run, then repeat with --apply.
```

Leave a variable unset when it was never set: the database already holds the product default. The script writes only differences, through `update_installation_settings`, so a rerun changes nothing, and it reads the result back. It prints setting values and counts, never person or sheet IDs. Afterwards the repository variables `APPLYGO_SWEEP_PERSON_IDS`, `APPLYGO_SWEEP_MAX_RUNS_PER_DAY`, `APPLYGO_SWEEP_MIN_RUN_GAP_HOURS` and `APPLYGO_SWEEP_CONCURRENCY` can be deleted (while set, they override the database), and the old `installation.json` can be reduced to the bootstrap keys.

## Get MCP access

The ApplyGo OAuth server ([`oauth.ts`](../../neon/functions/src/applygo-mcp/oauth.ts)) authorizes a client with a pairing code from `career.dashboard_pairing_code`. These are the same short-lived codes that pair a browser with the dashboard ([dashboard access](../../playbooks/setup/dashboard-access.md)).

```sh
export APPLYGO_OPERATOR_DIR="$(mktemp -d)/applygo-operator"
node scripts/operator/connect.mjs mint
```

1. **Mint.** `mint` generates 32 random bytes and writes the plaintext code only to `pairing.json` (`0600`). It prints an `insert into career.dashboard_pairing_code ...` statement with the code's SHA-256 hash, role `owner` and an expiry five minutes ahead. The statement reads the installation's active people from `person_workspace` itself, so no person ID is typed; with no active person it inserts nothing. `--persons <id,id>` limits the code to named people.
2. **Store the hash.** Run that statement with the Neon connector against the `applygo_production` database. The project's default database is a different one. Read the row back by `code_hash` and confirm it is `active`, not expired, and lists the people.
3. **Connect.** Within five minutes, run `node scripts/operator/connect.mjs connect` (`--mcp-url <url>` when there is no `installation.json`). It registers a public OAuth client, sends the authorization request with a PKCE S256 challenge, submits the pairing code on the consent form, exchanges the result for tokens, and writes `config.json`. It erases the plaintext code whether or not the exchange worked, then prints the deactivation statement.
4. **Deactivate the code.** Run the printed `update career.dashboard_pairing_code set active = false ...` statement the same way and read back `active = false`.
5. **Check access.** `node scripts/operator/mcp.mjs call get_capabilities '{"person_id":"<id>"}'`.
6. **End of session.** `node scripts/operator/connect.mjs revoke`, then delete the operator directory.

The insert and the deactivation are the only SQL writes this needs. The code never reaches stdout, a log or the database; the database holds only its hash.

Tokens refresh automatically under a file lock. If a parallel process rotates the refresh token, the scripts pick up the new one from disk.

`config.json` is the format that `scripts/operator/sweep-runner.mjs` and `scripts/sweep/parallel-sweep.mjs --transport mcp --config <path>` read, so every operator script shares one session.

### Why a pairing code and not a stored credential

A stored credential would have to live somewhere a scheduled session can read it, and it would stay valid if it leaked. A pairing code:

- needs only the Neon connector;
- expires in five minutes;
- leaves an audit row (`label`, `use_count`, `created_by`);
- produces a grant that the session revokes at the end.

Two other secrets exist and are not for sessions:

- The credential vault (`apply/lib/vault.mjs`) holds per-tenant Workday accounts for the apply engine, not ApplyGo access.
- `APPLYGO_INTERNAL_TOKEN` is the secret between the relay and the MCP function inside the Neon deployment. It is never handed out.

## Private operator files

| File | Used by | Contents |
|---|---|---|
| `overrides.json` | `review-queue.mjs decide` | The reviewer's decisions for one run (job ID or 8-character prefix → decision). Per session; not kept in private storage. |

### Screening rules and discovery filters

The person's **screening rules** are an ordered pack of rules that propose HARD FILTER and LIGHT SCREEN rejections and send the rest to review. Their **discovery filters** are the regular-expression lists that `startup-leads.mjs` keeps leads with. Both live in the person's database on the active search profile (`career.job_search_profile.screening_rules` and `source_policy.discovery`), so each change bumps the profile version and keeps the previous value in the change history.

- `review-queue.mjs decide`, `review-loop.mjs` and `startup-leads.mjs` read them with `get_screening_rules`. `--policy <file>` and `--filters <file>` use a local file instead, for tests or to try a change before saving it.
- With no screening rules stored, nothing is screened out: every job goes to review and the scripts print `NO_SCREENING_RULES`. With no discovery filters stored, `startup-leads.mjs` stops and asks for them.
- Change them with `update_screening_rules` (owner session; the whole pack or the whole filter object, checked before it is saved).
- The pack schema is at the top of `scripts/operator/screen-rules.mjs`; a fictional example is `scripts/operator/fixtures/screening-rules.example.json`.

The screening rules mirror the person's canonical policy for speed. They are not the policy. When the two disagree, the policy wins and the routine reports the difference.

To move a pack and filters kept as local files (`screen-policy.json`, `discovery-filters.json` in the operator directory) into the database, run `scripts/operator/import-screening.mjs` (below).

The answer sheet is not a file. Scripts read it from `person_workspace.config.application_answers` through `get_state`.

Résumés are not files either. The résumé builder reads the person's résumé bases (synced from their master Google Docs when they use Drive), contact line and per-job tailoring through the ApplyGo MCP tools (`get_resume_bases`, `get_resume_tailoring`); see [résumé tailoring](../automation/resume-tailoring.md). An installation that still has `resume-masters.json` and `resume-tailor.json` imports them once with `node scripts/operator/import-resume-masters.mjs` (dry run first, then `--apply`) and then deletes them from private storage.

## Operator scripts

| Command | What it does |
|---|---|
| `node scripts/operator/mcp.mjs list` / `schema <tool>` / `call <tool> <json>` | Raw MCP access over the session config. |
| `node scripts/operator/review-loop.mjs --person <id> [--run <id>]` | Alternates parallel sweep rounds with pull, decide and commit, until it prints `DONE`, `RUN_CLOSED`, `REVIEW_NEEDED` or `SWEEP_ERROR`. |
| `node scripts/operator/review-queue.mjs pull` / `decide` / `commit` | One review step by hand: pending rows to `queue.json`, screening-rule decisions to `decisions.json` (prints `UNDECIDED` lines), then an idempotent `review_candidates_batch`. |
| `node scripts/operator/import-screening.mjs --person <id> [--policy <file>] [--filters <file>] [--apply]` | Imports a screening pack and discovery filters from local files with `update_screening_rules`. A dry run by default: it prints `IMPORT`, `UNCHANGED` or `NO_FILE` per value and never prints the files. `--apply` saves; a rerun writes nothing. |
| `node scripts/operator/run-metrics.mjs --person <id> --run <id> [--record] [--close]` | The seven funnel metrics from the run's reviews. A dry run by default; `--close` closes the run only when every guard holds. |
| `node scripts/operator/applications.mjs recommended` / `record --file <f> [--commit]` | Lists recommended jobs with their manual-submit flags; records only submissions the apply engine confirmed. |
| `node scripts/operator/gmail-intake.mjs --person <id> --file <intake.json> [--commit]` | Applies a prepared batch of lifecycle events, noise and lead emails, with checkpoints and a read-back. |
| `node scripts/operator/harvest-questions.mjs --person <id> [--dry-run]` / `question-interview.mjs --person <id> [--apply <answers.json> ...]` | The application question bank: harvest form questions from public endpoints, list the unanswered ones and store the person's answers ([auto-apply](../automation/auto-apply.md#application-question-bank)). |
| `node scripts/operator/render-routine.mjs <key>` | Prints one routine prompt filled with the bootstrap values from `installation.json`. |
| `node scripts/operator/import-installation-settings.mjs --person <id> [--apply]` | Moves an older installation's settings into the database ([above](#move-old-settings-into-the-database)). |

The commands in the order a review cycle uses them are in [operator cycle helpers](cycle-helpers.md).

## Verification

```sh
node --test scripts/operator/*.test.mjs apply/test/resume.test.mjs
npm run check
```

`connect.test.mjs` runs the whole bootstrap against a fake ApplyGo server: registration, consent with the pairing hash, PKCE, tool calls, refresh rotation and revoke. `screen-rules.test.mjs` covers the screening engine on the fictional pack, and `routines.test.mjs` keeps the routine templates free of installation data.
