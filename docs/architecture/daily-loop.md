# The daily loop

Question answered: **Once setup and onboarding are done, what happens every day, who does each step, and where is the person in the loop?**

Every day, plain code reads the job boards you watch and drops the jobs that break your fixed rules. Your assistant reviews what is left and puts real fits on the dashboard. You approve the ones to apply to, and nothing is submitted without that approval.

Back to the [architecture overview](overview.md).

Terms used on this page:

| Term | Meaning |
| --- | --- |
| Sweep | The scheduled job that reads every job board a person watches. |
| Hard filter | A fixed rule from the person's own requirements (for example pay or posting age) that rejects a job without any model judgment. |
| Mission | One of the three scheduled tasks the assistant runs: Job Search Funnel, Gmail Lifecycle + Leads, and Funnel Repair + ATS Health. |
| Lease | A time-limited claim on one approved job, so that only one apply worker handles it. |

## 5. Daily loop

```mermaid
flowchart TD
  S["1. Sweep: fetch watched job boards"] --> HF["Hard filters: fixed rules"]
  HF --> R["2. Review: screen, deep review, verify"]
  R --> REC["3. Recommend: scored job on dashboard"]
  REC --> RES["4. Resume: tailored one-page PDF"]
  RES --> OK{"5. You approve?"}
  OK -->|"approve, up to 5 a day"| AP["6. Apply"]
  OK -->|"pass or not now"| FB["Your feedback shapes the search"]
  AP --> FU["7. Follow-up: confirmations, replies"]
  FU --> S
  FB --> S
```

| Step | Who runs it | When | Writes |
| --- | --- | --- | --- |
| 1. Sweep | GitHub Actions `applygo-ats-sweep.yml` through `githubrelay` → `applygomcp` (`ingest_ats_sources`); the Job Search Funnel mission finishes any sources left | Every 6 hours at :53 past 02, 08, 14 and 20 UTC; at most 2 new runs per person per day | `search_run`, `search_run_method`, `job_posting` (unscored candidates) |
| Hard filters | Fixed rules in the sweep and the server, before any model reads the job | Same call | `search_prefilter_decision` (rejected before a job row is saved), `search_candidate_decision` |
| Cache refresh | `atshydrator`, started by the optional Neon schedule trigger | Hourly at :17 UTC when enabled | `ats_job_snapshot`, `ats_hydration_run` |
| 2. Review | Your assistant's **Job Search Funnel** scheduled task (`playbooks/search/scheduled-job-search.md`) with `review_candidates_batch` | Hourly; the routine template uses minute :20 | `search_candidate_decision`, `search_funnel_metric`, fit score on `job_posting` |
| 3. Recommend | Same mission, after official verification of the employer's job page | Same run | Recommended `job_posting` rows; the dashboard shows them |
| 4. Resume | The agent, with the one resume pipeline in `apply/resume/` (`docs/automation/resume-tailoring.md`) | Before applying | PDF in Neon Storage under the person's prefix; the dashboard serves a fresh 15-minute link |
| 5. Approve | **You**, on the dashboard (**Approve to apply** or **Not now**, Pass, Invalid) | Any time | `job_posting` approval fields, `job_feedback`; at most 5 approvals per person per UTC day |
| 6. Apply | An apply runner in `apply/` leases the job (`lease_application_task`) and submits only approved jobs that pass every gate; a CAPTCHA or a question it cannot answer hands the job back to you | When you or your agent runs it | `application_task`, `application`, `application_event`; a manual-submit flag when you need to finish it |
| 7. Follow-up | Your assistant's **Gmail Lifecycle + Leads** scheduled task (`playbooks/applications/gmail-lifecycle-intake.md`), if you connected Gmail | Hourly; the template uses minute :35 | `application_event`, `mcp_email_checkpoint`, new leads |
| Repair | Your assistant's **Funnel Repair + ATS Health** scheduled task (`playbooks/maintenance/funnel-repair.md`) | Hourly; the template uses minute :50 | `worker_issue`, fixed sources |

The three missions are the assistant's own scheduled tasks (Claude scheduled tasks, ChatGPT Tasks, Gemini scheduled actions, or cron for Claude Code and Codex), made from [the routines](../../playbooks/routines/README.md). Forking the repository does not create them; you set them up once, after onboarding.

The sweep and the review are separate on purpose. The sweep is plain code on a timer, so retrieval costs no assistant time and never depends on a model. The review is the only step that judges fit.

## Inside the review

A review moves each job through the seven stages below. Each stage records how many jobs entered and left it, with reasons for the biggest losses, so you can see where jobs drop out. The server marks a run complete only when every stage was recorded and every job board the run owed is accounted for.

```mermaid
flowchart LR
  A["Retrieved"] --> B["Hard filter"]
  B --> C["Light screen"]
  C --> D["Deep review"]
  D --> E["Official verify"]
  E --> F["Recommended"]
  F --> G["Persisted"]
```

| Stage | What happens |
| --- | --- |
| Retrieved | Every posting the run read from its job boards. |
| Hard filter | Fixed rules reject jobs that break the person's requirements. |
| Light screen | A quick read removes obvious poor fits and keeps anything uncertain. |
| Deep review | A full read of the posting against the person's evidence and preferences, ending in a fit score. |
| Official verify | The job is checked again on the employer's own page: still open, same details. |
| Recommended | The reviewer selects the job as a real fit. |
| Persisted | The recommendation is saved with a fit score and the employer's own job link, so the dashboard can show it. |

A source that failed is reported as a failure, never as zero jobs. See [the search loop](../search/production-loop.md), [parallel sweep](../automation/parallel-sweep.md) and [hard filters before saving](pre-persistence-hard-filters.md).

## The person stays in control

- Nothing is submitted without an approval on the dashboard, and the apply runner checks it again before it leases a job.
- `applygomcp` itself never sends mail and never submits an application.
- Pass, Invalid and Not now are saved with their reasons, and the reviewer loads them fresh on every run.
