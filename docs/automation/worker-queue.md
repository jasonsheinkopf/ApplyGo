# Worker issue queue and ATS-resolution knowledge

Question answered: **How do scheduled agents hand problems to each other and remember how they solved them?**

Agents do not rely on chat history. A problem that one run cannot finish becomes a row in a queue in the person's database, and the next run, by any agent, picks it up from there. Reusable lessons about finding an employer's job board go into a second table, so that the same investigation is not repeated.

This page applies to an installation that runs scheduled agents. The queue's main reader is the Funnel Repair + ATS Health mission ([scheduled missions](scheduled-tasks.md)).

An ATS (applicant tracking system) is the hiring software behind an employer's job board. "ATS resolution" means finding which provider and account an employer uses, so that ApplyGo can read the board through its public API.

## Tables

| Table | Purpose |
| --- | --- |
| `career.worker_issue` | The queue: blockers, defects, missing sources and follow-up work. One row per problem. |
| `career.worker_issue_attempt` | What an agent tried on an issue and what happened. |
| `career.ats_resolution_knowledge` | Reusable techniques for finding official careers pages, providers, tenants and endpoints. |
| `career.company_job_source` | Facts about one company's board: provider, tenant and URL. |

`career.search_gap` holds older diagnostic history. Agents work from `worker_issue`.

## Tools

Agents use the queue through the ApplyGo MCP tools, never through SQL ([ApplyGo MCP](applygo-mcp.md)):

| Tool | Use |
| --- | --- |
| `get_issues` | Page the due issues for this person and for shared infrastructure, each with its latest attempts. |
| `enqueue_worker_issue` | Add an issue, or update the existing one with the same fingerprint. |
| `claim_worker_issue` | Take an issue before working on it. |
| `record_worker_issue_attempt` | Save what was tried and the result. |
| `resolve_worker_issue` | Close an issue. |
| `get_ats_context`, `upsert_ats_knowledge` | Read and add reusable ATS-resolution knowledge. |

## Stable fingerprints

A fingerprint is a stable key for one logical problem. A repeated blocker updates its issue instead of creating a duplicate, because `enqueue_worker_issue` upserts on the fingerprint.

Typical fingerprints:

- `ats_resolution:<person_id>:<company_id>`
- `hydration:<company_job_source_id>`
- `telemetry:<person_id>:per_source_execution`
- `funnel:<person_id>:geography_hard_filter`

An issue is either scoped to one person or shared infrastructure. An issue that needs a policy decision from the person sets `requires_user_input=true`, so that no agent makes the decision silently.

## How a repair run works the queue

A repair run aims at about ten minutes of useful work ([optimizer playbook](../../playbooks/maintenance/optimizer.md)):

1. Load the eligible issues.
2. Take the highest-value one.
3. Read its earlier attempts and the relevant knowledge.
4. Investigate.
5. Record the attempt.
6. Resolve, advance, block or defer the issue.
7. Check the elapsed time, and continue with the next issue while work and budget remain.

Resolving one issue does not end the run.

Company discovery feeds the same queue: a company it could not connect to a board becomes an `ats_resolution` issue instead of being dropped ([company discovery playbook](../../playbooks/discovery/company-discovery.md)).

## What goes in the knowledge table

Before investigating a source, an agent reads `ats_resolution_knowledge`, the provider list, the company's current `company_job_source` rows and the earlier attempts.

Reusable techniques belong in `ats_resolution_knowledge`:

- a provider's URL and tenant conventions;
- redirect or site-family patterns;
- clues that reveal which provider a careers page uses;
- reliable ways to tell an official board from a mirror;
- pagination or endpoint behaviour that holds across companies.

Facts about one company (its provider and tenant) belong in `company_job_source`, not in the knowledge table.

## Where instructions live

- The repository's `playbooks/` and migrations are the versioned source of behaviour and schema.
- `career.agent_playbook` is a copy of the playbooks in the database (loaded from `neon/seeds/seed_playbooks.sql`). `get_state` returns the active rows, so an agent can read its instructions even when it cannot reach GitHub.
- A scheduled prompt stays short: it names the person and the mission, and points at the current playbook.

## When the queue cannot be written

If the database is readable and writable enough to record a blocker, enqueue it. If the database is unavailable, the queue cannot be written: the agent reports `QUEUE_WRITE_BLOCKED` or the connector failure as it is. It never claims that something was saved, and it never disables its own schedule.
