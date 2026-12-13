# Design decisions

Question answered: **Which design choices shape ApplyGo, what problem does each one solve, and what does each one cost?**

ApplyGo puts a language model in charge of a job search and gives it one person's private database to work on. The twelve decisions below keep that arrangement correct, private and cheap. Each entry names the problem, the code that implements the answer, and what the design gives up.

Back to the [architecture overview](overview.md).

| # | Decision | What it gives up |
| --- | --- | --- |
| 1 | [The model judges; code does the exact work](#1-the-model-judges-code-does-the-exact-work) | Every new capability needs a tool first |
| 2 | [One write path with idempotent retries](#2-one-write-path-with-idempotent-retries) | One writer at a time for the whole installation |
| 3 | [Hard filters run before a job is saved](#3-hard-filters-run-before-a-job-is-saved) | A rejected posting gets no second opinion |
| 4 | [A board that failed is unknown, never "zero jobs"](#4-a-board-that-failed-is-unknown-never-zero-jobs) | Runs stay open or end as partial more often |
| 5 | [Only official employer boards, read by plain code](#5-only-official-employer-boards-read-by-plain-code) | Employers without a supported board are missed |
| 6 | [A posting date is trusted only as far as its source](#6-a-posting-date-is-trusted-only-as-far-as-its-source) | Postings with weak dates cost a review |
| 7 | [A person approves every application; a lease gives each job to one worker](#7-a-person-approves-every-application-a-lease-gives-each-job-to-one-worker) | Throughput is limited by the person's attention |
| 8 | [People share infrastructure, never identity](#8-people-share-infrastructure-never-identity) | The administrator can read every profile |
| 9 | [Personal data never enters the repository](#9-personal-data-never-enters-the-repository) | Nothing in Git reproduces a person's problem |
| 10 | [Schema changes are numbered migrations, tested on a throwaway database](#10-schema-changes-are-numbered-migrations-tested-on-a-throwaway-database) | A merged migration cannot be edited |
| 11 | [Prompts are versioned files](#11-prompts-are-versioned-files) | A prompt instructs; it does not enforce |
| 12 | [Cost is bounded by design](#12-cost-is-bounded-by-design) | A new posting can take half a day to appear |

## 1. The model judges; code does the exact work

Code fetches, deduplicates, filters, counts and stores. The model judges fit and writes text.

**Problem.** A model asked to page through a job board, compare IDs or count rows makes mistakes that look like results, and every posting it reads costs tokens.

**How it works.** The assistant reaches ApplyGo only through the tools of the MCP server ([`neon/functions/src/applygo-mcp/`](../../neon/functions/src/applygo-mcp/); MCP is the Model Context Protocol). `ingest_ats_sources` fetches boards and resolves job identity in SQL. The assistant reads the saved candidates and returns decisions through `review_candidates_batch`, which the server validates: a recommendation needs a fit score, and a job tag must be on the person's own list. No tool runs SQL, sends mail or submits an application.

**Trade-off.** Each new capability needs a tool, an input schema and tests first. That is slower than handing the model a database connection.

## 2. One write path with idempotent retries

Every write an assistant makes is a tool call that carries a `request_id`, and the server keeps one receipt per request.

**Problem.** Scheduled agents time out and retry. Without a stable key, a retry duplicates a search run, a job or an application event.

**How it works.** `callTool` in [`service.ts`](../../neon/functions/src/applygo-mcp/service.ts) hashes the input, takes one advisory lock and looks up `(person_id, tool, request_id)`, the primary key of `career.mcp_operation`. The same input returns the stored result with `replayed: true`; the same ID with different input is refused. The result and its receipt commit in one transaction. The five tools that change a person's policy also record an audit row in `career.strategy_change` ([`owner-policy.ts`](../../neon/functions/src/applygo-mcp/owner-policy.ts)).

**Trade-off.** The lock serializes every writer across all people, and a writer that waits 15 seconds fails with a retryable error. That suits a household, not a service with many tenants. Two writers sit outside this path: the dashboard's database functions, and SQL during setup before the connector exists.

## 3. Hard filters run before a job is saved

A posting that a fixed rule can reject from the provider's own structured data is rejected before a job row exists for the person and before any model reads it.

**Problem.** Most postings on a watched board can never match: they are too old, have the wrong title or sit in the wrong country. Saving and screening each one costs storage and model time.

**How it works.** Three gates in [`ats-ingestion.ts`](../../neon/functions/src/applygo-mcp/ats-ingestion.ts) cover posting age, title rules and a board's country list. Each rejection is one immutable row in `career.search_prefilter_decision` ([migration 008](../../neon/migrations/008_search_prefilter_decision.sql)) with the evidence and a fingerprint of the policy that decided it. Every receipt must account for each posting it observed, or the call aborts. Details: [hard filters before saving](pre-persistence-hard-filters.md).

**Trade-off.** A rejected posting has no job row, so no reviewer gives it a second opinion. That is why only unambiguous evidence may reject and anything unknown is saved for review. The ledger and its fallback paths are extra code to maintain.

## 4. A board that failed is unknown, never "zero jobs"

A search run cannot complete until every board it owed is accounted for.

**Problem.** A board that timed out looks like a board with no openings unless something tracks the difference. A search that skips half its boards then reports a clean, misleading result.

**How it works.** When a run starts, the server freezes the list of boards it owes into `search_run.summary.source_assignment`; a caller cannot supply or edit that list. `complete_search_run` calls `requireIngestionComplete` ([`ats-ingestion.ts`](../../neon/functions/src/applygo-mcp/ats-ingestion.ts)), which refuses while an assigned board has neither a receipt nor a recorded reason for skipping it, while a large board is half read, or while saved candidates await review.

**Trade-off.** Runs stay open longer or end as `partial`, and an agent must record a reason for each board it could not read. The dashboard's status is honest and less tidy.

## 5. Only official employer boards, read by plain code

ApplyGo reads jobs from employers' own applicant tracking systems (ATSs) with one deterministic adapter per provider.

**Problem.** Aggregators and search results carry duplicates, expired postings and reposts with fresh dates. A model browsing career pages is slow and cannot prove it saw the whole board.

**How it works.** Each adapter ([`ats-fetch.mjs`](../../neon/functions/src/applygo-mcp/ats-fetch.mjs) and the `*-boards.mjs` modules beside it) builds its request from the provider and tenant stored in `career.company_job_source`, pages through the listing and fails the source when the listing is incomplete, for example when the distinct postings do not add up to the total the provider reports. Providers and their rules: [job boards](../ats/hydration.md).

**Trade-off.** Coverage ends where the adapters end. An employer on an unsupported system needs the slower manual lane, an employer that posts only on an aggregator is missed, and each new provider is new code and test fixtures.

## 6. A posting date is trusted only as far as its source

Each adapter labels the date it returns by what the provider's field means, and rules act only on dates labelled reliable.

**Problem.** Providers mean different things by a posting date: first publication, the latest republication, the creation of the record, or nothing at all. Treating them alike makes old jobs look new.

**How it works.** Adapters set `source_posted_at_confidence` to `high`, `low` or `unknown`. Lever's `createdAt`, for example, is `low`, and Workday's relative "posted" text is never turned into a date. The freshness gate rejects only on a `high` date, and a date without a time of day gets two days of grace (`freshnessVerdict` in [`ats-ingestion.ts`](../../neon/functions/src/applygo-mcp/ats-ingestion.ts)). A `low` date never overwrites a stored one, and the time ApplyGo first saw a job is never its posting date.

**Trade-off.** A posting with a weak date stays in the review queue and costs a model read, and some stale postings survive until the reviewer checks the employer's page.

## 7. A person approves every application; a lease gives each job to one worker

Nothing is submitted without the person's approval, and the queue hands each approved job to exactly one apply worker at a time.

**Problem.** An application cannot be recalled, and two parallel workers must never submit the same job.

**How it works.** **Approve to apply** on the dashboard calls a database function that requires an owner device and allows five approvals per person per UTC day ([migration 029](../../neon/migrations/029_dashboard_owner_role_for_approval.sql)). `lease_application_task` requires that approval, the person's auto-apply policy and every apply gate, then claims one row of `career.application_task` with `FOR UPDATE SKIP LOCKED` ([migration 011](../../neon/migrations/011_application_task_queue.sql)). A lease carries a token and an expiry; an expired lease returns to the queue. A runner in [`apply/`](../../apply/README.md) submits; the server never does.

**Trade-off.** Throughput is capped by the person's attention. A crashed worker holds its job until the lease expires. A worker that submits and dies before reporting leaves a window in which the job can be leased again; renewing immediately before the final submit narrows that window and does not close it.

## 8. People share infrastructure, never identity

One installation can serve several people. Employers, boards and the job cache are shared; everything about a person is keyed by one explicit `person_id`.

**Problem.** A household wants one installation, and reading a board once for everyone is cheaper. One person's profile, jobs or applications must never land in another's.

**How it works.** A pairing code names the people and the role (`owner` or `viewer`) it grants, and each connection or device made from it inherits them. Every tool call names one `person_id`; the server checks it against the grant and checks that each run and job in the call belongs to that person. A viewer cannot write ([access and security](access-and-security.md), [several people](multi-person.md)).

**Trade-off.** This is not multi-tenancy. The functions enforce the separation, not per-user database policies, so whoever administers the installation can read every profile. Serving strangers from one installation would need an account model that does not exist.

## 9. Personal data never enters the repository

A person's profile, résumés, jobs and settings live in their own database and storage. Git holds code, playbooks and fictional examples.

**Problem.** Every installation is a fork of a public repository, and a fork of a public repository is public. One committed résumé or email address is published.

**How it works.** Setup progress, installation settings and the profile are database rows ([where data lives](where-data-lives.md)). [`check-private-data.mjs`](../../scripts/checks/check-private-data.mjs) runs in CI and in `npm run check`. It combines structural rules (real email addresses, project references, time zones) with denied words stored only as salted hashes, and it prints a path, a line and a rule, never the matched text. A per-file baseline of counts can only go down.

**Trade-off.** Nothing in Git reproduces a person's problem, and public logs hold only counts and opaque IDs, so debugging starts from the database. The guard catches known patterns; it cannot recognize a name nobody told it about.

## 10. Schema changes are numbered migrations, tested on a throwaway database

The schema changes only through numbered SQL files in [`neon/migrations/`](../../neon/README.md), and CI applies all of them to an empty database on every change.

**Problem.** A schema edited by hand drifts from the code. A migration tested only against a long-lived database may not build a new one.

**How it works.** [`migrate.mjs`](../../neon/migrate.mjs) applies the files in order and records a checksum for each. CI ([`ci-neon-migrations.sh`](../../scripts/ci/ci-neon-migrations.sh)) applies every file to an empty PostgreSQL, applies them again to prove the second pass changes nothing, and checks the runtime role. A second job ([`verify-pipeline.mjs`](../../scripts/verify/verify-pipeline.mjs)) builds a database from the migrations and drives the real server code through a two-person search against fixture boards.

**Trade-off.** A merged migration cannot be edited, because its checksum would change, so every fix is a new file. There are no down migrations. CI uses stock PostgreSQL, so behaviour specific to Neon is not exercised.

## 11. Prompts are versioned files

The instructions an assistant follows are Markdown files in [`playbooks/`](../../playbooks/README.md), each with an ID and a version number.

**Problem.** A prompt pasted into an assistant's settings has no history and no review. When the agent's behaviour changes, nobody can say which edit caused it.

**How it works.** A change to agent behaviour is a pull request with a diff, reviewed like code. The prompt saved in an assistant's scheduler only points at a [routine](../../playbooks/routines/README.md) file on the `main` branch of the person's fork, so a scheduled task changes when its file changes. An optional sync mirrors every version to a prompt-management tool for browsing ([prompt versioning](../automation/prompt-versioning.md)).

**Trade-off.** A playbook instructs; it does not enforce. A model can skip a step, which is why the rules that must hold live in the server (decision 1). A merged change also reaches the next scheduled run with no deploy step, so review is the only gate.

## 12. Cost is bounded by design

One person's installation is built to run for about $10–20 a month, and a daily check warns before it costs more.

**Problem.** A database that never sleeps and a search that re-reads every board every hour would cost several times that for the same results.

**How it works.** The dashboard is a static page with one small proxy function. The database scales to zero between calls. The sweep (the scheduled job that reads the watched boards) starts at most two new runs per person per day, and the hydrator (the function that refreshes the shared job cache) reads eight boards per run, least recently attempted first. [`neon-cost-check.mjs`](../../scripts/cost/neon-cost-check.mjs) projects the month from Neon's usage counters and fails its workflow when the projection crosses a threshold ([costs](../getting-started/costs.md)).

**Trade-off.** A new posting can take about twelve hours to appear, and a board in the shared cache waits its turn in the rotation, so its copy can be hours old.
