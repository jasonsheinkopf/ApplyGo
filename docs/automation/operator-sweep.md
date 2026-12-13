# Operator sweep runner

Question answered: **How do I run a search sweep from my own command line, one source at a time, and decide the unclear jobs by hand?**

`scripts/operator/sweep-runner.mjs` drives one search run from a terminal. It fetches the run's assigned job boards, rejects only jobs that fail an explicit rule, and writes every unclear job to a local file for you to decide. It calls the ApplyGo MCP tools over OAuth; it does not connect to the database or deploy anything.

This page is for an operator: the person, or an agent with a shell, who runs ApplyGo scripts by hand. Use this runner when you want a supervised, serial sweep that stops for your decisions. For the unattended version that runs on a schedule, see [the parallel sweep](parallel-sweep.md).

Terms: a **run** is one search for one person. Its **frozen assignment** is the list of sources (employer job boards) the server fixed when the run started. A **sweep** reads every source in that list.

## Local files and credentials

The runner reads `.applygo-operator/config.json`. The directory is git-ignored, and the runner writes every file with mode `0600`.

```json
{
  "mcp_url": "https://<applygo-mcp-host>/mcp",
  "token_url": "https://<oauth-host>/token",
  "client_id": "<oauth-client-id>",
  "access_token": "<oauth-access-token>",
  "refresh_token": "<oauth-refresh-token>",
  "expires_at": 0,
  "person_id": "<person-id>",
  "run_id": "<search-run-id>",
  "posting_budget": 500,
  "source_estimates": {
    "<source-id>": 120
  }
}
```

| Key | Meaning |
| --- | --- |
| `mcp_url`, `token_url`, `client_id`, `access_token`, `refresh_token`, `expires_at` | The OAuth session. Do not copy tokens by hand: `scripts/operator/connect.mjs` writes these fields from a five-minute pairing code ([fresh operator session](../operator/fresh-session.md)). |
| `person_id`, `run_id` | The person and the run to sweep. |
| `posting_budget` | How many postings the runner packs into one ingest call of small sources. Default 500. |
| `source_estimates` | Optional expected posting counts per source, used for packing. |
| `close_status`, `close_reason` | Optional. See [closing the run](#stop-signals-and-closing-the-run). |

Never commit this file or paste its contents into logs, issues or pull requests. If you create it by hand, run `chmod 600 .applygo-operator/config.json` first.

The runner refreshes the access token itself, under a file lock. If another process rotates the refresh token first, the runner reloads the file and continues. It prints neither token.

## Run and resume

```sh
node scripts/operator/sweep-runner.mjs
```

| Option | Default | Purpose |
| --- | --- | --- |
| `--config <path>` | `.applygo-operator/config.json` (or `APPLYGO_OPERATOR_CONFIG`) | The session and run. |
| `--state <path>` | `.applygo-operator/state.json` | Progress on large boards: slice size, cursor and completion flag. |
| `--queue <path>` | `.applygo-operator/queue.json` | Jobs that need your decision. |
| `--close` | off | Close the run after a dry run looked right. |

A restart resumes from the saved cursor and does not fetch a source that is already recorded complete.

Every write carries a request ID built from the run ID and a SHA-256 hash of its inputs. Repeating an operation is therefore idempotent, and a new run cannot collide with an earlier run's request IDs.

### What the runner does

1. Reads the person's state and search preferences, then the run's frozen assignment.
2. Pages all pending candidates before it fetches anything new.
3. Applies only unambiguous hard-filter decisions from the stored policy: required years, pay, freshness, role family and lifecycle state. A free-text location is never decided here; it always goes to your review.
4. Writes every other candidate to the local queue without committing a review.
5. Packs small sources together up to the posting budget.
6. Ingests a large board alone with a saved cursor, and halves the slice when the server reports a resource limit (HTTP 546).
7. Records a permanent source failure as a reasoned deferral in the same run.
8. If the active run refuses a review because the candidate belongs to another run, retries the review against the run that ingested the candidate.

### Deciding a queued job

Review stages are `hard_filter`, `light_screen` and `deep_review`. To resolve an undecided job, add a `decision` beside its `job` in the queue file:

```json
{
  "job": {"id": "<job-id>"},
  "decision": {
    "stage": "light_screen",
    "outcome": "deferred",
    "reason": "<explicit evidence-based reason>"
  }
}
```

The runner commits only such explicit decisions and its own hard-filter rejections. It never guesses.

## Stop signals and closing the run

Each invocation ends with one stable line:

| Line | Meaning | Next step |
| --- | --- | --- |
| `STOP: UNDECIDED n` | `n` queued jobs need a decision. | Decide them in the queue file, then run again. |
| `NO_SOURCES_LEFT` | Every assigned source is accounted for. | Read the two lines that follow. |
| `STOP: error <code>` | The invocation stopped on an error. | Fix the cause and run again. |

After `NO_SOURCES_LEFT`, the runner prints `COUNTS <json>` and `CALL <json>`: the exact ingestion totals and the proposed `complete_search_run` call. This is a dry run. Pass `--close` only after you have read those lines:

```sh
node scripts/operator/sweep-runner.mjs --close
```

The proposed status is `completed`. Set `close_status` to `partial` with a concrete `close_reason` in the config only when the run really was cut short, for example by an incident or because you cancelled it.

## Verification

```sh
node --test scripts/operator/*.test.mjs
npm run check
python3 scripts/checks/validate_sql.py
```
