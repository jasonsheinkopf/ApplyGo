# `scripts/`: build steps, safety checks and helper tools

This folder holds the small programs that build the dashboard, check the repository before a change is merged, and help your AI assistant and GitHub Actions do routine work.

Most files are Node.js scripts (`.mjs`); a few are Python (`.py`) or shell (`.sh`). A file ending in `.test.mjs` is the automated test for the script of the same name, and sits next to it.

## When it's used

| Who runs it | When | Which scripts |
| --- | --- | --- |
| Vercel (the dashboard host) | On every deploy, through `npm run build` | The first three scripts in `build/` |
| You or a contributor | Before opening a pull request: `npm run build:demo && npm run check` | `build/`, `checks/` and the tests |
| CI (GitHub Actions on each pull request) | Automatically | The same checks, plus the Python checks, `ci/` and `verify/` |
| GitHub Actions, on a schedule | Only if you turned the workflow on: the sweep every 6 hours, the cost check daily | `sweep/parallel-sweep.mjs`; `cost/neon-cost-check.mjs` |
| GitHub Actions, when you start it | The database upgrade workflow (`neon-upgrade.yml`) | `operator/neon-owner-url.mjs` |
| Your AI assistant | During setup and the scheduled routines, in a session with a command line | `operator/`, `installation-manifest.mjs`, `prompts/` |

## What's inside

### `build/`: the dashboard build

`npm run build` runs the first three in this order. Vercel runs the same command.

| File | What it does |
| --- | --- |
| `build-dashboard.mjs` | Copies [`web/`](../web/README.md) to `dist/` and inlines the search-status script into the page. |
| `cache-bust-dashboard-assets.mjs` | Inlines the logo, stamps the browser-tab icon and writes `full.html`, a copy of the page at a fixed address. |
| `add-csp.mjs` | Adds the Content-Security-Policy. It runs last because the policy contains a hash of the page's script. |
| `build-demo.mjs` | `npm run build:demo`: builds a sample-data copy into `.demo/`, with every network call and write removed ([`examples/`](../examples/README.md)). |

### `checks/`: guards that run before a merge

| File | What it does |
| --- | --- |
| `check-documentation.mjs` | Fails on a broken link between documents, and checks the shared scheduled-task templates. |
| `check-private-data.mjs` | The personal-data guard. It fails if a tracked file gains a real name, email, private web address, project ID or fixed time zone. |
| `private-data-baseline.json` | Counts of known older findings for that guard. A count may only go down. |
| `check-retired-backend.mjs` | Fails if the first pages a newcomer reads describe the retired Supabase backend as current. |
| `validate_sql.py` | Parses the SQL files with PostgreSQL's own grammar and checks the migration rules. |
| `extract_mermaid.py` | Pulls the diagrams out of Markdown so CI can render them. `test_extract_mermaid.py` is its test. |

### `ci/`: helpers the workflows call

| File | What it does |
| --- | --- |
| `ci-changes.sh` | Decides which checks a change needs. |
| `ci-neon-migrations.sh` | Applies every [`neon/`](../neon/README.md) migration to an empty local database. |

### `verify/`: checks against something real

| File | What it does |
| --- | --- |
| `verify-dashboard-browser.mjs` | Opens the built dashboard in WebKit and Chromium with sample data (`ci-browser.yml`). |
| `verify-pipeline.mjs` | Tests the whole pipeline against a throwaway local PostgreSQL database (`ci-pipeline.yml`). It refuses any other database; `verify-pipeline-target.test.mjs` tests that refusal. |
| `verify-identity-recovery-concurrency.mjs` | A two-session check of identity recovery, also on a throwaway local database (`ci-pipeline.yml`). |
| `verify-applygo-mcp.mjs` | A live check of your own installation's connector, using a short-lived test pairing code you create. |

### `operator/`: command-line helpers for your assistant

Your assistant runs these in the scheduled routines. [Fresh-session bootstrap](../docs/operator/fresh-session.md) and [operator cycle helpers](../docs/operator/cycle-helpers.md) explain how they fit together.

| File | What it does |
| --- | --- |
| `connect.mjs` | Gives a new session access to ApplyGo through a one-time pairing code. |
| `mcp.mjs` | Lists and calls ApplyGo tools from the command line. |
| `session.mjs` | Shared code: where the private operator files live and how they are read. |
| `sweep-runner.mjs` | Runs the job-board sweep for one person from the command line. |
| `review-loop.mjs` | Alternates sweep rounds with review rounds until the run is done or needs a person. |
| `review-queue.mjs` | One review round by hand: pull the pending candidates, decide, commit. |
| `screen-rules.mjs` | The screening engine that `review-queue.mjs` uses. Its rules come from a private policy file. |
| `keep-recommended.mjs` | Keeps jobs that are already recommended from being rejected in a later round. |
| `manual-pages.mjs` | Records the official careers pages a run had to read by hand. |
| `run-metrics.mjs` | Computes a run's seven funnel counts and can close the run. |
| `applications.mjs` | Lists recommended jobs and records confirmed applications. |
| `gmail-intake.mjs` | Records a prepared batch of application emails and emailed leads. |
| `harvest-questions.mjs` | Collects application-form questions into the person's question bank. |
| `question-interview.mjs` | Lists the unanswered questions and stores the person's answers. |
| `render-routine.mjs` | Prints a scheduled-routine prompt filled with your installation's values. |
| `startup-leads.mjs` | Finds startup company leads on Hacker News hiring threads and portfolio job boards. |
| `workday-facets.mjs` | Splits a very large Workday board by location so it can be read in full. |
| `neon-owner-url.mjs` | Gets the database owner's direct connection from the Neon API for the upgrade workflow, and creates its backup or rehearsal branch. It never prints the connection string. |
| `fixtures/` | Made-up test data. |

### Other folders and files

| Path | What it holds |
| --- | --- |
| `sweep/parallel-sweep.mjs` | The job-board sweep that GitHub Actions can run every 6 hours, with no AI model involved. Off until you enable it. |
| `cost/neon-cost-check.mjs` | The daily Neon cost check and price alert. Off until you enable it. |
| `docs/mcp-tools.mjs` | Writes the tool table in the [ApplyGo tools reference](../docs/automation/applygo-mcp.md) from the server's own tool list. |
| `docs/screenshots.mjs` | Rebuilds the documentation screenshots from the sample-data dashboard. |
| `prompts/langfuse-sync.mjs` | Optional: keeps a versioned copy of ApplyGo prompts in Langfuse (a prompt-management service). |
| `installation-manifest.mjs` | Helper for the private file that records which resources belong to your installation, so an interrupted setup can resume. Your assistant runs it during setup. |

## How to run / test it

From the repository root, after `npm ci`:

```sh
npm run build                                   # dashboard build (what Vercel runs)
npm run build:demo && npm run check             # the full local check; run before every pull request
python3 scripts/checks/validate_sql.py          # needs: pip install pglast==7.21
python3 scripts/checks/test_extract_mermaid.py

# Whole-pipeline test: needs a throwaway local PostgreSQL 16 server
npm install --no-save postgres@3.4.9
APPLYGO_VERIFY_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run verify:pipeline
```

`npm run check` finds the tests by pattern: every `*.test.mjs` in `scripts/`, `web/tests/`, `api/` and `apply/test/`. It leaves out the tests that need a database (`scripts/verify/`) or a real browser (`*.browser.test.mjs`); those run in their own CI workflows. A new test file is picked up without editing `package.json`.

The dashboard's own tests live with the dashboard, in [`web/tests/`](../web/README.md) and [`api/_tests/`](../api/README.md). The exact CI steps are in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

## Related

- [Build and verify](../docs/development/verification.md): local checks and the demo
- [Whole-pipeline verification](../docs/troubleshooting/pipeline-verification.md): `verify-pipeline.mjs`
- [Operator cycle helpers](../docs/operator/cycle-helpers.md) and [fresh-session bootstrap](../docs/operator/fresh-session.md): how the `operator/` tools are used
- [Scheduled parallel job-board sweep](../docs/automation/parallel-sweep.md): `sweep/`
- [What ApplyGo costs](../docs/getting-started/costs.md): `cost/` and the price alert
- [Prompt versioning](../docs/automation/prompt-versioning.md): `prompts/`
- [Installation manifest](../docs/getting-started/installation-manifest.md)
