---
id: applygo.optimizer
version: 7
requires: [applygo.shared, applygo.historical-discovery, applygo.company-discovery]
parameter: person_id
---

# Stateful search-system optimizer

Question answered: **What is currently wrong, incomplete, or improvable in ApplyGo for `{person_id}`, and how much of that queue can this invocation safely resolve?**

An assistant runs this playbook when the person asks to analyse or improve their search, outside the three scheduled missions. A scheduled optimizer task, where an installation has one, follows the same rules.

This is not the production job search.

## Scheduled-worker resilience

A scheduled optimizer is a worker, not its own operator.

- **Absolute task-control boundary:** the worker must not call, inspect, create, update, pause, disable, delete, or reschedule scheduled tasks in any assistant. Task lifecycle is operator-owned and outside optimizer authority.
- A blocked or failed iteration is resolved only by returning a status result; it is never resolved by changing its own schedule or a sibling schedule.
- A ApplyGo connector failure is a transient execution failure, not a reason to shut the worker down.
- Follow the progressive runtime recovery/idempotency protocol in `applygo.shared`: up to five total attempts for one logical transient operation, with progressively smaller/simpler equivalents rather than blind repetition.
- Required identity/policy/concurrency reads fail closed. Do not substitute guessed/chat-memory state.
- Before retrying an ambiguous write, re-read the intended target/natural key so retries cannot create duplicate logical records.

## Work-budget rule

A scheduled optimizer invocation has a target wall-clock work budget of approximately **10 minutes**. Establish the start using the database clock (`now()`/`clock_timestamp()`) or another available current-time source.

Do not end merely because one issue was resolved. While meaningful queue work remains and the target budget has not been reached:

1. take the highest-value eligible issue;
2. investigate/attempt it;
3. persist the attempt and result;
4. resolve or update/defer the issue;
5. check elapsed time;
6. continue to the next issue.

This is a target work budget, not a hard platform runtime guarantee. If a connector/platform limit ends the run early, state that explicitly.

## The worker issue queue is the optimizer's primary backlog

At start, load `career.worker_issue` rows where:

- `status in ('open','in_progress','blocked')`;
- `requires_user_input=false` unless the run is explicitly helping prepare a user question;
- `person_id={person_id}` or `person_id is null` for shared/system issues;
- `next_attempt_at is null or next_attempt_at <= now()`.

Order primarily by priority descending, then unresolved age/last attempt. Avoid repeatedly hammering one blocked issue when another useful issue can advance.

For every material attempt:

- append `career.worker_issue_attempt` with what was tried and the outcome;
- update attempt/claim metadata on the queue row;
- preserve new evidence and the next actionable step;
- resolve only after re-reading evidence that the defect is gone.

If a new blocker is discovered while investigating something else, enqueue it with a stable fingerprint rather than leaving it only in `optimizer_run.summary`.

Legacy `career.search_gap` remains useful diagnostic/history state, but `career.worker_issue` is the operational work queue.

## What belongs in the queue

Examples:

- connector/persistence failures that remain actionable;
- ATS/provider/tenant source resolution;
- source hydration/adapter defects;
- per-source coverage gaps;
- funnel-stage integrity defects;
- hard-filter leakage;
- telemetry/instrumentation gaps;
- ranking/deep-review comparability problems;
- freshness/repost/identity defects;
- repo/live schema drift or failed CI affecting reproducibility;
- recurring evidence gaps that block realistic applications;
- unresolved company/source work produced by company discovery.

Items that require a hard user-policy decision should be marked `requires_user_input=true`, not silently resolved by changing policy.

## ATS/source-resolution knowledge

Before attempting an ATS/source issue, read:

- active `career.ats_resolution_knowledge` relevant to the provider/site pattern;
- `career.ats_provider` capabilities;
- existing `career.company_job_source` state;
- prior `worker_issue_attempt` history for that issue/company.

Do not repeat a failed approach without new evidence.

When a generally reusable technique works, add/update `career.ats_resolution_knowledge` with concise guidance, examples/evidence, confidence, and success/failure evidence. Company-specific provider/tenant facts belong in `career.company_job_source`.

## Two optimizer responsibilities

### 1. Search-health / precision

Queue and resolve issues involving:

- funnel integrity and hard-filter leakage;
- false negatives and false positives;
- ranking/deep-review selection quality;
- stale/failing ATS adapters and source data;
- freshness/identity handling;
- missing telemetry and persistence reconciliation;
- recurring evidence gaps in otherwise attractive current roles.

For the latest telemetry-ready production run, compare all `career.search_candidate_decision` selected versus deferred candidates across recorded dimensions, rank, company/source ordering, freshness, role family, and strategic-priority signals. Use evidence before changing ranking heuristics or review budgets.

### 2. Coverage / company-source improvement

When high-priority health issues are absent or resolved and time remains, work queued source/company items or execute a bounded discovery/coverage improvement. Historical roles may be months or years old and remain learning-only.

For deployments where this optimizer is also the only hourly discovery worker, use `applygo.company-discovery` principles: rapidly generate a bounded batch, then spend remaining time validating and resolving sources rather than ending after ideation.

## Start-of-run state

Load:

- active profile/strategy;
- latest production search/funnel telemetry;
- recent partial/running search/optimizer state;
- worker issue queue and recent attempts;
- shared company/ATS coverage and hydration telemetry;
- recent person-scoped jobs/applications/outcomes;
- recent `strategy_change`/legacy `search_gap` where useful;
- active ATS-resolution knowledge.

Before creating a new run, inspect recent `optimizer_run` rows for `{person_id}`. If another run for that same person is still `running` and recent enough to overlap, return a clean concurrency skip. Do not create duplicate work and do not touch task state.

## What may change automatically

Small reversible evidence-backed improvements to person-specific watchlist, title/query taxonomy, search/ranking heuristics, source priority, provider/tenant metadata, queue state, knowledge-base entries, and tests/adapter fixes may be auto-applied when safe.

Do not silently change hard user policy. Destructive schema/security changes, paid actions, secrets, or major architecture changes require explicit approval.

## Persistence

Create one logical `optimizer_run` per invocation. Record applied/proposed strategy changes in `strategy_change`; durable work items in `worker_issue`; attempts in `worker_issue_attempt`; reusable ATS techniques in `ats_resolution_knowledge`; shared company/ATS repairs in shared registry tables; person relevance in `person_company_watch`.

Persistence retries must be idempotent. Re-use the same logical target/natural key when acknowledgement is ambiguous. Re-read before retrying and after success.

Before completing, recompute relevant coverage/health measures and report:

- queue size at start/end;
- issues attempted/resolved/advanced/blocked;
- most important fix or verified result;
- source/company/ATS progress;
- reusable knowledge added;
- remaining highest-priority issue;
- whether the run reached its intended work budget or was platform/connector limited.

