# The search loop

Question answered: **How does ApplyGo find the jobs worth applying to now, and how does it keep learning what to search for without mixing old jobs into that list?**

ApplyGo runs two searches for each person and keeps them apart. The **current search** finds jobs the person can apply to now: it reads the watched job boards, applies the person's fixed rules, reviews what is left and recommends only verified, live jobs. The **historical search** looks at older postings to learn which employers, titles and kinds of work fit the person. An old posting can teach the search something; it is never recommended as a job to apply to.

The two answer different questions, so they use different time limits. A person's limit for a current job may be 7 days old while historical discovery looks back a year or more.

Related: [the daily loop](../architecture/daily-loop.md) (who runs each step and when), [hard filters before saving](../architecture/pre-persistence-hard-filters.md), [job boards](../ats/hydration.md). The reviewer's instructions are the playbooks [`production-search.md`](../../playbooks/search/production-search.md) and [`scheduled-job-search.md`](../../playbooks/search/scheduled-job-search.md).

## The current search

```mermaid
flowchart LR
  A["Watched job boards, plus a manual batch of official pages"] --> R["Retrieved"]
  R --> H["Hard filter"]
  H --> L["Light screen"]
  L --> D["Deep review"]
  D --> V["Official verify"]
  V --> Q["Recommended"]
  Q --> P["Persisted"]
```

A **search run** is one pass over every job board the person watches. It can span several scheduled invocations: a run stays open until all of its boards are accounted for and all of its saved jobs are reviewed.

### Inputs

| Belongs to the person | Shared by everyone on the installation |
| --- | --- |
| Hard policy (`job_search_profile`) and the active `search_strategy` | Companies and their job boards (`company`, `company_job_source`) |
| Career evidence and skills | What each provider supports and what its date fields mean (`ats_provider`) |
| Jobs seen before, applications and their events | The cache of board postings and its refresh telemetry |
| Which companies matter and how much (`person_company_watch`) | The registry of retrieval methods |

### The seven stages

| Stage | What happens | Who decides |
| --- | --- | --- |
| Retrieved | `ingest_ats_sources` reads each board the run owes, matches every posting against the jobs the person already has, and saves new ones as unrated candidates. Boards without a supported provider go into a separate manual batch of official pages. | Code |
| Hard filter | The person's explicit policy rejects jobs: location and work eligibility, work mode, pay, posting age, stated seniority limits, and negative filters. Jobs already applied to are excluded. | Code for the fixed rules, the reviewer for the rest |
| Light screen | A quick read removes obvious poor fits and keeps anything uncertain. | Reviewer |
| Deep review | The reviewer reads the whole eligible pool against the person's evidence and records a 0–100 fit score with its reasons. | Reviewer |
| Official verify | Each survivor is checked on the employer's own page: still open, same requirements, location and pay. | Reviewer |
| Recommended | The strongest verified jobs, or an explicit explanation of why none passed. | Reviewer |
| Persisted | The recommendation is saved with its score and the employer's own job link, so the dashboard can show it. | Code |

Two rules shape the stages. Hard policy is never loosened to produce a recommendation: an empty result is a valid result. And a pay rule rejects only a stated range whose maximum is below the person's floor; a posting with no stated pay passes.

### What the server enforces

The reviewer follows a playbook, and a model can skip a step. The rules below are therefore checked by the server, not left to the prompt:

- **The run's scope is fixed.** `start_search_run` freezes the list of boards the run owes. A caller cannot change it, and a board added later belongs to the next run.
- **Review before more retrieval.** While more than 25 of a run's saved candidates are unreviewed (25 for each declared parallel worker), `ingest_ats_sources` refuses to fetch more (`review_backlog_blocks_ingestion`). This keeps a run from piling up thousands of unread jobs.
- **A failed board is unknown.** A source that failed is recorded as failed. It is never counted as zero jobs.
- **Completion needs evidence.** `complete_search_run` refuses unless all seven stage counts are recorded and never increase from one stage to the next, every board has a receipt or a recorded reason, and no saved candidate is still waiting. An unfinished run stays `running` and the next invocation continues it. A run stopped by a real incident is closed as `partial`, never as `completed`.

### Older jobs that are still open

A strict age limit can hide a strong job that is still open. A person's `search_strategy` can turn on an exception for this. The reviewer then looks at older postings that are still live, and a job continues only if it passes every other hard rule and reaches the configured minimum fit. The job keeps its real posting date and is labelled as an older, still-open job. This lane is an instruction in the playbook; it is off unless the person's strategy enables it.

## The historical search

Historical discovery ignores the age limit **for learning only**. Its goals are to find:

- past jobs whose work the person may like;
- unfamiliar or adjacent titles the search should cover;
- companies that repeatedly hire for attractive work;
- official job boards worth watching;
- requirements that recur, and evidence the person is missing for them.

A historical example keeps its true dates and is marked as historical, for example with `discovered_via='historical_discovery'`. It can become a current job only if a live posting independently passes the age limit and every other hard rule.

A stale or closed posting can still be valuable when it reveals an employer or a job board worth watching. The company and its board are shared across people; how much the company matters stays with each person. The aim is a pool of well-evidenced examples and companies, not a quota.

Instructions: [`historical-discovery.md`](../../playbooks/discovery/historical-discovery.md).

## Learning from the person's reactions

People judge a concrete job more accurately than an abstract list of job titles. So a report can show a few historical examples and ask which ones appeal.

| The person says | Effect |
| --- | --- |
| "I like this one" | Strengthens ranking for that role family, title, kind of work or kind of employer. |
| "Not this" | Weakens the same signals. |
| "Never show me X" | Changes a hard exclusion, and only because the person stated it as a rule. |
| The job needs something the person has no evidence for | Becomes a question or an evidence gap. No claim is invented. |

Reversible changes to the search strategy are recorded in `career.strategy_change`, with the value before and after and the reason. The optimizer uses the same record: [the optimizer](../optimizer/feedback-loop.md).

## Identity, duplicates and dates

A job found again must not look new. Three things prevent that:

- `career.compute_job_identity_key` gives a posting the same identity each time it is seen, alongside the provider's own job ID.
- `job_observation` records each time a job was seen, so the history of a posting survives.
- A posting's date is never rewritten because the job was found today. Whether a job counts as current or historical comes from its stored dates and the person's policy.

## What the person sees

When both searches have results, a report has two separate groups:

1. **Apply now**: current, verified jobs that pass the age limit and every hard rule.
2. **Historical examples, for learning only**: older jobs that help confirm roles, titles, kinds of work and employers.

Keeping the groups apart lets the search keep learning while the person is not ready to apply widely, without weakening the list of current jobs.
