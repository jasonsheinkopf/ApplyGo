# Database map

Question answered: **What are the main tables in a ApplyGo database and how do they connect?**

Everything lives in one Neon Postgres database, `applygo_production`, schema `career`, built by the numbered files in `neon/migrations/`. The database has about 80 tables; this page shows the main ones in four groups. Every table, with what it holds and who writes it: [database tables](../database/schema.md).

Back to the [architecture overview](overview.md).

## 7. Database map

Lines are foreign keys unless marked with a dashed line. `||--o{` reads "one to many"; `|o--o{` means the parent is optional.

### Profile and career evidence

Written during onboarding ([onboarding flow](setup-and-onboarding.md#4-onboarding-flow)). An experience is a role; a claim is one reusable, sourced statement about it.

```mermaid
erDiagram
  person ||--o| person_workspace : "routing"
  person ||--o{ experience : has
  person ||--o{ project : has
  person ||--o{ education : has
  person ||--o{ publication : has
  experience |o--o{ claim : supports
  project |o--o{ claim : supports
  education |o--o{ claim : supports
  publication |o--o{ claim : supports
  claim ||--o{ metric : measures
  person ||--o{ interview_story : tells
  person ||--o{ fact_issue : "gaps"
```

### Skills

```mermaid
erDiagram
  person ||--o{ skill : has
  skill ||--o{ skill_alias : "also called"
  claim ||--o{ claim_skill : shows
  skill ||--o{ claim_skill : "shown by"
  claim ||--o{ resume_claim_usage : "used in"
  resume_version ||--o{ resume_claim_usage : uses
  person ||--o{ resume_base : "résumé bases"
  resume_base ||--o{ resume_version : "built from"
```

Every evidence table also carries `person_id`. The view `skill_evidence` joins skills to their claims.

### Search: preferences, companies, jobs, runs

Employers and their job boards are shared by everyone on an installation; watches, jobs and runs belong to one person ([multi-person model](multi-person.md)).

```mermaid
erDiagram
  person ||--o| job_search_profile : "hard policy"
  person ||--o{ person_company_watch : watches
  company ||--o{ person_company_watch : "watched by"
  company ||--o{ company_job_source : "job boards"
  ats_provider ||--o{ company_job_source : type
  company_job_source ||--o{ ats_job_snapshot : "cached jobs"
  company_job_source ||--o{ job_posting : "found on"
  person ||--o{ job_posting : "my jobs"
  person ||--o{ search_run : runs
  search_run ||--o{ search_run_method : sources
  search_run ||--o{ search_prefilter_decision : "hard filter"
  search_run ||--o{ search_candidate_decision : reviews
  job_posting ||--o{ search_candidate_decision : "reviewed in"
  job_posting ||--o{ job_feedback : "your feedback"
```

Three distinctions matter here:

- `job_search_profile` holds hard policy (role families, geography, compensation, work mode, freshness, negative filters). `search_strategy` holds the adaptive strategy.
- `ats_job_snapshot` is shared provider data. `job_posting` is one person's reviewed, scored job.
- `search_prefilter_decision` records postings a fixed rule rejected before a job row was saved ([hard filters before saving](pre-persistence-hard-filters.md)). `search_candidate_decision` records what the review decided about saved jobs.

### Applications and follow-up

```mermaid
erDiagram
  person ||--o{ application : applies
  job_posting |o--o{ application : "for job"
  application ||--o{ application_event : history
  job_posting ||--o{ application_task : "apply queue"
  application_event |o--o{ application_task : "result"
  job_posting |o--o{ resume_version : "tailored for"
  application |o--o{ resume_version : "sent with"
  person ||--o{ mcp_email_checkpoint : "mail processed"
```

Approval to apply is stored on the job (`_apply_approved_at` in `description_snapshot`); `lease_application_task` refuses a job without it. `application_task` allows one row per person and job, which is what lets several apply workers share the queue safely.

### Access

Hashes only. A pairing code's people and role are copied into each device or OAuth grant made from it (dashed lines: copied, not a foreign key). `mcp_operation` holds one receipt per write an assistant makes, which is what makes a retried call safe.

```mermaid
erDiagram
  dashboard_pairing_code |o--o{ dashboard_device : "paired"
  dashboard_device ||..o{ dashboard_access : "token hash"
  person ||--o{ dashboard_access : "may see"
  dashboard_pairing_code ||..o{ mcp_code : "copied"
  mcp_client ||--o{ mcp_authorization : consent
  mcp_client ||--o{ mcp_code : "auth code"
  mcp_client ||--o{ mcp_grant : tokens
  mcp_grant ||--o{ mcp_operation : "audited calls"
```

### Operations

These tables are not drawn:

| Tables | Purpose |
| --- | --- |
| `worker_issue`, `worker_issue_attempt` | The repair queue. |
| `optimizer_run`, `strategy_change`, `search_gap` | Search improvement and its audit trail. |
| `ats_hydration_run`, `ats_hydration_source_result` | Telemetry from refreshing the job cache. |
| `agent_playbook` | Copies of the playbooks that an assistant can read from the database. |
| `mcp_setting`, `meta` | Installation settings. |
| `setup_step`, `install_error` | Setup progress and the install error log. |
| `network_contact`, `network_touch` | The networking ledger. |
