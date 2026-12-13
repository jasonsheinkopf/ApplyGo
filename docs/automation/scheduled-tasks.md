# The three scheduled missions

Question answered: **Why is scheduled work split into three missions, what may each one do, and what rules hold for all of them?**

**The routines are the source.** How to schedule a routine in your assistant, the cadence, the saved prompt and every step a routine runs are in [`playbooks/routines/`](../../playbooks/routines/README.md), one file per scheduled task. Each mission's detailed contract is a playbook (table below). This page only explains how the missions divide the work and the rules they share; it repeats no routine instructions.

ApplyGo runs three recurring missions as scheduled tasks in your own assistant (Claude, ChatGPT, Gemini or Codex). Your database `applygo_production` holds the private state; GitHub holds the routines and contracts. Cloning the repository creates no scheduled tasks.

## Why three

Each mission has one job, so a search run cannot spend its budget debugging infrastructure and a Gmail run cannot quietly turn into broad job discovery.

| Mission | Routine | Contract | Owns | Never does |
| --- | --- | --- | --- | --- |
| Job Search Funnel | [job-search-funnel.md](../../playbooks/routines/job-search-funnel.md) | [scheduled-job-search.md](../../playbooks/search/scheduled-job-search.md) | The person's search sweep, every funnel stage from retrieval to published recommendation, closing finished runs, and (shell only, when auto-apply is on) applying | Scan Gmail, repair ATS sources (it queues them for Funnel Repair) |
| Gmail Lifecycle + Leads | [gmail-lifecycle-leads.md](../../playbooks/routines/gmail-lifecycle-leads.md) | [gmail-lifecycle-intake.md](../../playbooks/applications/gmail-lifecycle-intake.md) | Application and recruiting mail, emailed job and company leads, and registering credible employers for future searches | Run job retrieval or recommend jobs |
| Funnel Repair + ATS Health | [funnel-repair.md](../../playbooks/routines/funnel-repair.md) | [funnel-repair.md](../../playbooks/maintenance/funnel-repair.md) | The repair queue (`career.worker_issue`): missing or broken job boards, telemetry gaps, publication defects; the watchdog report | Speculative company exploration while repair work is waiting |

All three share the sweep contract in [`playbooks/search/source-coverage.md`](../../playbooks/search/source-coverage.md).

Outside the three:

- **Optional routines** (Source Resolution, Discovery, Recommendation QA, Morning Shortlist, the search-only scout) and the [discovery lanes](discovery-lanes.md) run alongside. They are not part of the watchdog set.
- **The [parallel job-board sweep](parallel-sweep.md)** is a GitHub Actions workflow, not a mission. When enabled it continues the person's running sweep, or starts one, records only hard-filter rejections, and never completes a run or manages tasks. The missions do not inspect it.

Each mission runs on its own, usually hourly at a different minute. Offsets are not locks: runs can overlap, so every write is person-scoped and idempotent.

## Mutual watchdog

The three missions form a narrow mutual watchdog set. The tasks to check are the installation's `watchdog_tasks` setting: each task's title and, once it is known, its ID, saved with `update_installation_settings` ([installation settings](applygo-mcp.md#installation-settings)). Each run may inspect only those tasks, and only to report a missing or disabled one. With no `watchdog_tasks` set, the watchdog checks nothing and says so. Task lifecycle belongs to the person who owns the installation: never automatically re-enable, pause, recreate or edit a task, and never touch unrelated, older or intentionally paused tasks. Funnel Repair writes the detailed watchdog report; the other two report only their short task-state check.

## Person scope

A mission may serve several people, but each operation binds one explicit `person_id`. Load that person's state fresh, finish and save that scope, then drop person-specific context before the next person. Shared companies and job-board facts may be reused; one person's relevance, policy, applications and feedback never mix with another's ([several people](../architecture/multi-person.md)).

## Completion

An enabled schedule is not proof that work happened. A run is proven by its output plus the saved state: the Job Search Funnel's seven funnel counts, the Gmail mission's message checkpoints and company, source and watch outcomes, the repair mission's queue start and end, attempts, fixes and blockers. When a required write fails, the run is partial and leaves a retryable issue or checkpoint; an attempted write alone is never success.

No mission sends outreach. Only the Job Search Funnel's apply stage submits applications, and only in a shell routine for a person whose `person_workspace.config.auto_apply.enabled` is `true`, under the [apply policy](auto-apply.md#apply-policy).

## Setting the tasks up

Follow [How to schedule a routine](../../playbooks/routines/README.md#how-to-schedule-a-routine) for your assistant only. Reuse existing ApplyGo tasks instead of creating duplicates, record each task's title and ID in `watchdog_tasks` (never in git), and check the three saved prompts, their schedules and the first saved run. Changing the saved tasks is the owner's step; missions never create or change tasks. [`task-templates.json`](task-templates.json) holds the portable task definitions the shell renderer and the checks use.
