# ApplyGo playbooks

A **playbook** is a plain-language instruction file that tells your AI assistant how to do one ApplyGo job: set up an installation, interview you, run the search, track applications, write outreach, repair a source. The human documentation in [`docs/`](../docs/README.md) explains the system; the playbooks tell the assistant how to operate it.

They work with any assistant that can read this repository or a link to it: Claude (Claude Code, or the Claude app), ChatGPT, Gemini or Codex. Where a step differs between assistants, the playbook says so; otherwise "your assistant" means whichever one you use.

Playbooks are written for the assistant, so they are dense and exact. Read this page and the folder pages for the overview; open a playbook when you want to know precisely what the assistant will do, or to change it.

## Terms

- **Routine**: a saved prompt your assistant runs on a schedule. Each routine is one file in [`routines/`](routines/README.md).
- **Mission**: one of the three routines that make up the core scheduled system: Job Search Funnel, Gmail Lifecycle + Leads, and Funnel Repair + ATS Health.
- **Lane**: an optional recurring task with one narrow job, such as connecting job boards. Lanes run beside the missions ([discovery lanes](../docs/automation/discovery-lanes.md)).
- **Funnel**: the fixed stages every job passes through: retrieve, hard filter, light screen, deep review, official verify, recommend.
- **Sweep**: one resumable pass over every job board a person watches. A sweep can span several scheduled runs.
- **Canonical state**: the person's own database, read and written through the ApplyGo tools. It is the source of truth; chat memory is not.

## How an assistant finds them

1. Every session starts at [`AGENTS.md`](../AGENTS.md) (Claude Code reads it through `CLAUDE.md`). Its "Route the request" list names the playbook for each kind of request.
2. The assistant reads [`shared.md`](shared.md) before any playbook. It holds the rules that apply to all of them: identity, canonical state, retries, verification.
3. The front matter at the top of each file names its `id` and the playbooks it `requires`. The assistant reads those too.
4. A scheduled task's saved prompt points at one file in [`routines/`](routines/README.md), which names the playbooks it follows.
5. An assistant with only the ApplyGo connector (no copy of the repository) opens the file's GitHub link on the `main` branch of your fork. Copies of the core rules are also seeded into your database (`career.agent_playbook`), and `get_state` returns them.

Each file is also a prompt in Langfuse, a prompt-management service, with one version per commit that changed the file ([prompt versioning](../docs/automation/prompt-versioning.md)). A prompt's name comes from its file name, not its folder: `applygo/agents/<file>` for playbooks and `applygo/routines/<file>` for routines, with the few exceptions that page lists. Renaming a file therefore changes its prompt name; moving it to another folder does not.

## Every playbook

"When it runs" says who opens it: **you ask** (a conversation), **setup** (once per installation or person), a **routine** (a scheduled task), or **as needed** (another playbook sends the assistant there).

| Playbook | Purpose | When it runs |
| --- | --- | --- |
| [shared.md](shared.md) | Rules every playbook follows: identity, canonical state, retries, verification, the worker issue queue. | Always, first |
| **Setup** ([folder](setup/README.md)) | | |
| [setup/bootstrap.md](setup/bootstrap.md) | Create and verify a new installation, step by step with the setup checklist. | Setup |
| [setup/profile-onboarding.md](setup/profile-onboarding.md) | Build a person's evidence-backed career profile from résumés and an interview. | Setup, then you ask |
| [setup/evidence-capture.md](setup/evidence-capture.md) | Save career facts with provenance, uncertainty and corrections. | Setup and whenever new facts come up |
| [setup/search-preferences.md](setup/search-preferences.md) | Record hard search policy (pay, geography, seniority, exclusions) apart from adaptive strategy. | Setup, then you ask |
| [setup/dashboard-access.md](setup/dashboard-access.md) | Pair a browser with the private dashboard and revoke devices. | Setup, then you ask |
| **Search** ([folder](search/README.md)) | | |
| [search/production-search.md](search/production-search.md) | The person-scoped job-search funnel contract: retrieve, filter, review, verify, recommend. | Routine (Job Search Funnel) |
| [search/scheduled-job-search.md](search/scheduled-job-search.md) | The hourly search worker: run the funnel for each person and report every stage count. | Routine (Job Search Funnel) |
| [search/source-coverage.md](search/source-coverage.md) | The one definition of a run's source scope: a resumable full sweep of watched boards. | Routine (all three missions) |
| [search/funnel-stage-integrity.md](search/funnel-stage-integrity.md) | Which rejection belongs in which funnel stage, and the publication gates. | Routine, as needed |
| [search/manual-lead-intake.md](search/manual-lead-intake.md) | Verify a job you, an email or another AI supplied before it reaches the dashboard. | You ask, routine (Gmail) |
| [search/repost-detection.md](search/repost-detection.md) | Tell a genuinely new opening from a reposted one. | As needed |
| [search/lane-job-processing.md](search/lane-job-processing.md) | Optional lane: keep reviews moving and audit visible recommendations. | Optional routine |
| **Applications** ([folder](applications/README.md)) | | |
| [applications/application-state.md](applications/application-state.md) | Keep application and recruiting state true, with evidence; the application folder and interview prep & notes doc. | Routine (Gmail), as needed |
| [applications/gmail-lifecycle-intake.md](applications/gmail-lifecycle-intake.md) | The hourly Gmail worker: confirmations, replies, interviews, rejections and emailed leads. | Routine (Gmail Lifecycle + Leads) |
| [applications/resume-generation.md](applications/resume-generation.md) | Build an evidence-grounded résumé for one job with the template pipeline. | Routine (apply stage), you ask |
| [applications/chrome-apply-agent.md](applications/chrome-apply-agent.md) | A browser agent finishes "Needs your submit" applications with you present. | You ask |
| **Outreach** ([folder](outreach/README.md)) | | |
| [outreach/network-outreach.md](outreach/network-outreach.md) | Rules for first-contact LinkedIn notes and follow-ups, written at send time. | As needed |
| [outreach/linkedin-outreach-agent.md](outreach/linkedin-outreach-agent.md) | A browser agent finds people, writes each message at send time, sends it on LinkedIn and logs it. | You ask |
| [outreach/email-outreach.md](outreach/email-outreach.md) | A small number of personal emails, each approved by you before it is sent. | You ask |
| **Discovery** ([folder](discovery/README.md)) | | |
| [discovery/company-discovery.md](discovery/company-discovery.md) | Grow the employer universe and connect official job boards. | Optional routine, you ask |
| [discovery/historical-discovery.md](discovery/historical-discovery.md) | Learn employers and titles from older jobs without weakening freshness rules. | As needed |
| [discovery/ats-investigation.md](discovery/ats-investigation.md) | Find, verify and repair an employer's applicant-tracking board. | Routine (Funnel Repair), as needed |
| [discovery/lane-ats-resolution.md](discovery/lane-ats-resolution.md) | Optional lane: connect boards for watched employers that still lack one. | Optional routine |
| [discovery/lane-company-discovery.md](discovery/lane-company-discovery.md) | Optional lane: find employers the search does not cover yet. | Optional routine |
| [discovery/lane-engineering-company-discovery.md](discovery/lane-engineering-company-discovery.md) | Optional lane: established engineering employers, for people whose role families name engineering domains. | Optional routine |
| [discovery/lane-role-discovery.md](discovery/lane-role-discovery.md) | Optional lane: fresh postings at employers not yet watched, including remote roles. | Optional routine |
| **Maintenance** ([folder](maintenance/README.md)) | | |
| [maintenance/funnel-repair.md](maintenance/funnel-repair.md) | The hourly repair worker: work the issue queue, fix sources and telemetry, report the watchdog. | Routine (Funnel Repair + ATS Health) |
| [maintenance/optimizer.md](maintenance/optimizer.md) | Analyse and improve the search system outside the scheduled missions. | You ask |
| [maintenance/stale-issue-reconciliation.md](maintenance/stale-issue-reconciliation.md) | Close source issues that an existing source already satisfies. | As needed |
| [maintenance/dashboard-status.md](maintenance/dashboard-status.md) | Summarise health and progress, and give correctly scoped dashboard access. | You ask |
| [maintenance/troubleshooting.md](maintenance/troubleshooting.md) | Diagnose an installation or runtime failure from evidence, layer by layer. | You ask |
| [maintenance/schema-evolution.md](maintenance/schema-evolution.md) | Make a controlled, migration-backed database change. | You ask (development) |
| [maintenance/lane-repo-presentation.md](maintenance/lane-repo-presentation.md) | Optional lane: check the repository reads well for a newcomer. | Optional routine |
| **Routines** ([folder](routines/README.md)) | Saved prompts your assistant runs on a schedule. The folder page has the cadence table and how to schedule them in each assistant. | |
| [routines/preamble-connector.md](routines/preamble-connector.md) | What every routine does first and last when the assistant has only the ApplyGo connector. | Start of every connector-only routine |
| [routines/preamble-shell.md](routines/preamble-shell.md) | What every routine does first and last in a fresh session with a shell and this repository. | Start of every shell routine |
| [routines/job-search-funnel.md](routines/job-search-funnel.md) | Sweep, review, close runs and (when you turned it on) apply. | Hourly |
| [routines/gmail-lifecycle-leads.md](routines/gmail-lifecycle-leads.md) | Reconcile application mail and emailed leads. | Hourly |
| [routines/funnel-repair.md](routines/funnel-repair.md) | Work the repair queue and report the watchdog. | Hourly |
| [routines/search-only-scout.md](routines/search-only-scout.md) | A narrow, search-only daily search for a second person. | Daily, optional |
| [routines/source-resolution.md](routines/source-resolution.md) | Connect job boards for queued source issues. | Every 2 hours, optional |
| [routines/discovery.md](routines/discovery.md) | Find and verify new leads and employers. | Every 4 hours, optional |
| [routines/recommendation-qa.md](routines/recommendation-qa.md) | Audit recommendations and sample rejections for misses. | Daily, optional |
| [routines/morning-shortlist.md](routines/morning-shortlist.md) | A read-only shortlist of the best open recommendations. | Daily, optional |

## Operational memory

A scheduled run starts with no memory of the last one, so the playbooks keep what a later run needs in four database tables:

| Table | Holds |
| --- | --- |
| `career.worker_issue` | The work queue for blockers and follow-up, shared or scoped to one person. |
| `career.worker_issue_attempt` | What workers already tried on each issue and what happened, so a dead end is not repeated. |
| `career.ats_resolution_knowledge` | Reusable techniques for connecting job boards. |
| `career.company_job_source` | Board facts for one company: provider, tenant and URL. |

## Conventions

- `{person_id}` means one explicit row in `career.person`. Scheduled work finds eligible people in the database, binds one at a time and resets person context between them.
- A person's own choices (pay floor, geography, role families, résumé bases) live in their database and come back from the ApplyGo tools (`get_state`, `get_search_preferences`, `get_base_resumes`). Playbooks name the tool and field; they never hard-code one person's values or name.
- Change a playbook by editing it on `main` of your fork. Saved prompts only point at these files, so they pick up the change on their next run.
