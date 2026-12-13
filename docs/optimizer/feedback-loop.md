# The optimizer

Question answered: **How does the search get better over time without anyone's rules changing behind their back?**

The optimizer is a second kind of run, separate from the job search. A search run asks "which jobs are best?" An optimizer run asks "why did the search behave this way, and what should change?" It works through a saved list of known problems, fixes what it safely can, and records what it tried. It may adjust how the search looks for jobs. It may not change what the person said they will accept.

The optimizer is a playbook, [`optimizer.md`](../../playbooks/maintenance/optimizer.md), that an assistant runs when the person asks for it. It is not one of the scheduled missions in [the daily loop](../architecture/daily-loop.md).

```mermaid
flowchart LR
  P["Search runs and their funnel counts"] --> O["Optimizer run"]
  Q[("Issue queue")] --> O
  O --> F["Investigate one issue"]
  F --> A["Record the attempt"]
  A --> Q
  F --> C["Small, reversible change"]
  C --> S[("Search strategy and job board registry")]
  S --> N["Next search run"]
  N --> P
```

## Terms

| Term | Meaning |
| --- | --- |
| Hard policy | What the person will accept: pay, place, work mode, seniority limits, posting age, and explicit exclusions. Stored in `job_search_profile`. |
| Search strategy | How the search looks for jobs: titles, queries, ranking hints, which companies to watch first. Stored in `search_strategy`. |
| Issue queue | The saved list of known problems, in `career.worker_issue`. |
| Fingerprint | A stable text key for one problem, such as `hydration:<company_job_source_id>`, so that a problem found twice updates one row. |

## The issue queue carries work from one run to the next

An assistant does not remember its last session, so the optimizer's memory is the database. Each known problem is one row in `career.worker_issue`, and each attempt on it is one row in `career.worker_issue_attempt`. A run reads the queue first. This keeps separate runs from rediscovering the same problem without moving it forward.

One run goes through the queue like this:

1. Load the issues that are due (`get_issues`): status `open`, `in_progress` or `blocked`, for this person or shared by everyone, not waiting on the person, and with no `next_attempt_at` in the future.
2. Take the highest-priority issue and claim it (`claim_worker_issue`). A claim lasts 30 minutes, so two workers do not take the same issue at once.
3. Read the earlier attempts, so a failed approach is not repeated without new evidence.
4. Investigate, then record what was tried and the outcome (`record_worker_issue_attempt`).
5. Resolve the issue only after reading back evidence that the problem is gone (`resolve_worker_issue`). Otherwise leave it open, blocked or deferred with the next step written down.
6. Continue with the next issue. The playbook aims for about ten minutes of work per run.

A new problem found along the way goes into the queue with `enqueue_worker_issue`, not only into the run's summary. A problem that needs the person to decide something is saved with `requires_user_input=true` and is left for them.

More on the queue: [worker issue queue](../automation/worker-queue.md).

## What the optimizer looks into

| Area | Examples |
| --- | --- |
| Missed and wrong results | A strong job that was filtered out or never reviewed; a recommended job that should not have been. |
| The funnel | A stage that drops far more jobs than expected; a hard rule that let a job through; counts that do not add up. |
| Ranking | Jobs from some companies or boards reviewed first for no good reason; too few jobs given a full review. |
| Coverage | Titles and queries the search does not cover; employers or job boards that are missing; boards that fail or go stale. |
| Dates and duplicates | A repost treated as new; a wrong posting date. |
| Telemetry | Counts that are missing or misleading. |
| The person's evidence | A requirement that keeps appearing in attractive jobs and that the person has no evidence for. |

The optimizer may look at older postings to learn employers, titles and job boards. An old posting found this way never becomes a job to apply to; the person's age limit still applies. See [the search loop](../search/production-loop.md#the-historical-search).

## What it may change

| The optimizer may change, when the change is small, reversible and backed by evidence | The optimizer may not change |
| --- | --- |
| Queries, title synonyms, ranking and screening hints | Pay limits |
| Which companies the person watches, and their priority | Place and work eligibility |
| The priority of a job board, and its provider details | Work mode |
| Reusable notes on how to find a company's job board (`upsert_ats_knowledge`) | Stated seniority limits |
| Small fixes to a board adapter, with tests | The posting age limit |
| | Explicit exclusions |

The right-hand column is hard policy. It changes only when the person asks for it, through the owner-only tools such as `update_hard_filters` and `update_search_preferences`, and every such change is recorded. The reason for the boundary: a search that quietly widens its own rules produces more results and less trust.

Changes that destroy data, cost money, touch secrets or change the architecture need the person's explicit approval.

## Whose change is it

A change is saved at the level it applies to.

| Applies to one person | Shared by everyone on the installation |
| --- | --- |
| A preferred title or role family | A fix to a board adapter |
| How much a company matters (`person_company_watch`) | Which job board a company uses (`company`, `company_job_source`) |
| | A reusable way to find job boards (`ats_resolution_knowledge`) |

Shared facts are saved once. They are not copied for each person.

## What is recorded

| Table | What it holds |
| --- | --- |
| `optimizer_run` | One row per run: status, a free-form `summary`, and a `health_score`. |
| `worker_issue`, `worker_issue_attempt` | The queue and the history of attempts. |
| `strategy_change` | One change: the value before and after, the reason, the confidence, and whether it was applied automatically or needs approval. |
| `ats_resolution_knowledge` | Reusable techniques for finding a company's official job board. |
| `search_gap` | An older record of unresolved problems, kept for history. New work goes into `worker_issue`. |

The MCP server has tools for the queue and for the shared registry. It has no tool that writes `optimizer_run` or `search_strategy`; the playbook has the assistant write those through its database connection.

The dashboard shows the latest run under **System**, recorded changes under **Improvements** and open gaps under **Gaps**: [dashboard](../observability/dashboard.md).

## How sure is a claim

An optimizer report must say which of these each statement is:

| Level | Meaning |
| --- | --- |
| Observed | Looked at; nothing changed. |
| Written and read back | A change was saved and then read again from the database. |
| Code changed, not yet run | Source and tests changed; no run has used them yet. |
| Proposed | A recommendation that needs approval or later work. |

A changed strategy is not proof that the next search followed it. A problem counts as fixed only when a later search run's counts show the expected behaviour.
