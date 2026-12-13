# Database tables

Question answered: **What does each table hold, and who writes and reads it?**

A ApplyGo installation keeps all its data in one PostgreSQL database on Neon, `applygo_production`, in the schema `career`. The numbered files in [`neon/migrations/`](../../neon/migrations/) create 84 tables and 5 views. This page describes each one by domain.

The migrations are the authority. When this page and a migration disagree, the migration is right. For a picture of how the main tables connect, read the [database map](../architecture/database-map.md). For which person sees which rows, read [several people](../architecture/multi-person.md).

```mermaid
flowchart LR
  ID[Identity + career evidence] --> POL[Hard policy + adaptive strategy]
  ID --> JOB[Person job state]
  ATS[Shared company + ATS sources] --> CACHE[Hydrated ATS cache]
  CACHE --> JOB
  POL --> RUN[Search + funnel telemetry]
  JOB --> RUN
  JOB --> APP[Applications + recruiting events]
  RUN --> OPS[Optimizer + worker queue]
  ID --> DOC[Resume / keyword evidence]
  JOB --> DOC
  AUTH[Dashboard authorization] --> JOB
  AUTH --> APP
```

## How to read the tables

Each table row on this page has up to five columns.

| Column | Meaning |
| --- | --- |
| Table | The table's name in the `career` schema. |
| Purpose | What one row holds and its main columns. |
| Writers | The workflow or tool that inserts and updates rows. |
| Readers | The workflows that read the table. |
| Lifecycle class | The kind of data the table holds. See the list below. |

The lifecycle classes are:

- **User truth**: facts the person stated or confirmed.
- **Evidence**: supporting statements and their sources.
- **Derived state**: values the system computes from evidence, and can compute again.
- **Shared infrastructure**: data every person in the installation uses, such as employers and job boards.
- **Runtime state or config**: settings a workflow needs in order to run.
- **Telemetry and history**: append-only records of what happened.

A few terms recur. An **ATS** (applicant tracking system) is the service that hosts an employer's job board. **Hydration** is fetching a board's public postings and saving a copy of each. A **funnel** is the sequence of stages a search run passes postings through, from retrieved to recommended.

## The domains

| Domain | What it covers |
| --- | --- |
| Identity, evidence and skills | The person and workspace, sources, education, experience, projects, publications, claims, metrics, skills, patterns, stories and open factual issues. |
| Search policy and operations | The person's hard search policy, the adaptive strategy, methods, runs, funnel metrics, candidate decisions, optimizer state, strategy changes, search gaps and playbooks. |
| Shared employers and job boards | Employers, provider capabilities, each employer's official job sources, hydration runs and results, and the shared posting snapshots. |
| Jobs and applications | Job postings, requirements and their evidence matches, the application lifecycle and events, and the person's feedback on jobs. |
| Résumé and keyword evidence | Keywords, aliases and evidence, keywords observed in jobs, résumé assets, versions, usages and references, and cover letters. |
| Operations, access and setup | The repair queue, the connector's OAuth state and write receipts, dashboard pairing and devices, the setup checklist and the error log. |

## Shared and person-scoped data

Some tables are shared by everyone in the installation. Others belong to one person.

| Scope | Tables |
| --- | --- |
| Shared | `company`, `ats_provider`, `company_job_source`, `ats_job_snapshot`, the hydration telemetry tables, `search_method` and `ats_resolution_knowledge`. |
| Person-scoped | The profile and evidence tables, `job_search_profile`, `search_strategy`, `person_company_watch`, `job_posting`, applications and events, feedback, search and optimizer history, and document records. |

This split lets ApplyGo read one employer's board once without mixing two people's preferences or applications.

## Identity, workspace and career evidence

These tables record who the system works for and what it knows about that person's career.

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `person` | The profile registry: `id`, name, contact details (`email`, and `phone` and `location` from migration 035, which make the résumé contact line), work authorization, links and narrative context. | Onboarding and evidence agents | Every person-scoped workflow | User truth |
| `person_workspace` | Per-person routing and configuration: a unique `profile_slug`, the person's Google Drive folder IDs when they use Drive (`drive_root_folder_id` for `ApplyGo/<full name>`, `drive_reference_resumes_folder_id` for `Intake résumés`, `drive_templates_folder_id` for `Résumé templates`, `drive_applications_folder_id` for `Applications`; read and written with `get_drive_folders` and `save_drive_folders`, which call them `root_folder_id`, `intake_folder_id`, `templates_folder_id` and `applications_folder_id`), a Gmail account hint, `onboarding_status`, `active` and a JSON `config`. It holds identifiers, never connector secrets. No root folder means the person works without Drive. | Bootstrap and onboarding | Document, application and scheduled workflows | Runtime state |
| `meta` | A small key-value store for installation-level settings; [installation settings](#installation-settings) lists the keys. | Migrations and the owner (`update_installation_settings`) | The sweep, routines and maintenance agents (`get_installation_settings`) | Runtime config |
| `source` | Where a fact came from: source name, type, locator, role and raw metadata. | Onboarding and evidence capture | Evidence and audit workflows | Evidence |
| `change_log` | A readable record of material corrections to career data. | Evidence and maintenance agents | Audit and onboarding | Telemetry and history |
| `fact_issue` | A conflict or missing fact, with its status and resolved value. | Evidence capture and onboarding | Evidence, résumé and search workflows | Evidence and history |
| `education` | Institution, degree, field, specialization, dates, honors, confidence and raw data. | Onboarding and evidence capture | Profile, résumé and search | User truth and evidence |
| `experience` | Organization, title, alternate titles, dates, a current-role flag, domain, summary, confidence and raw data. | Onboarding and evidence capture | Profile, résumé and search | User truth and evidence |
| `project` | A named project with its categories, status, summary, confidence and raw data. | Onboarding and evidence capture | Profile, résumé and search | User truth and evidence |
| `publication` | Title, venue, role, topic, authors, confidence and raw data. | Onboarding and evidence capture | Profile, résumé and search | User truth and evidence |
| `claim` | One atomic career statement. It can link to an experience, project, education or publication, and carries a type, confidence, status, `resume_safe` flag and source note. | Evidence capture | Résumé, search, interview and keyword workflows | Evidence |
| `metric` | A quantitative or text outcome linked to a claim, experience or project: value, unit, timeframe, confidence and interpretation. | Evidence capture | Résumé, search and interview workflows | Evidence |
| `skill` | The person's canonical skill vocabulary: normalized name, category, type, confidence and usage metadata. | Evidence and keyword agents | Search, résumé and keyword workflows | Derived state |
| `skill_alias` | Another supported spelling or name for one skill. | Evidence and keyword agents | Matching, résumé and search | Derived state |
| `claim_skill` | A link from a claim to a skill, with evidence strength and notes. | Evidence capture | The `skill_evidence` view, résumé and search | Evidence |
| `pattern` | A recurring career pattern with its supporting evidence and relevance. | Onboarding and evidence reasoning | Positioning, interview and search | Derived state |
| `interview_story` | A structured story: title, situation, task, actions, result and keywords. | Onboarding and evidence capture | Interview and résumé preparation | User truth and evidence |
| `profile_snapshot` | A historical JSON snapshot of an imported or generated profile, with its source and version. | Migrations and importers | Audit and migration tools | Telemetry and history |

### Relationship shape

```mermaid
flowchart LR
  PERSON[person] --> EXP[experience]
  PERSON --> PROJ[project]
  PERSON --> EDU[education]
  PERSON --> PUB[publication]
  EXP --> C[claim]
  PROJ --> C
  EDU --> C
  PUB --> C
  C --> M[metric]
  C --> CS[claim_skill]
  CS --> SK[skill]
  SK --> SA[skill_alias]
```

### Why claims are separate from experience rows

An experience row is a container for one role. A claim is a reusable unit of evidence. One role can support many claims, and a workflow can select different claims for a search, an interview or a tailored résumé. The `resume_safe` flag and the confidence value stop an uncertain statement from a conversation from becoming résumé content automatically.

### Why skills are person-specific

`skill` is not a global dictionary of job-board keywords. It lists capabilities that this person's evidence supports. The separate keyword tables hold the exact vocabulary that jobs and résumés use.

## Search policy, runs and optimization

This domain keeps three things apart: what the person allows and wants, how ApplyGo adapts its search mechanics, and the evidence of what each run did.

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `agent_playbook` | The versioned instructions for the core workflows. The repository's `playbooks/` folder is the source; the database copy lets a scheduled run work without reading GitHub. | Seed and maintenance agents | Scheduled and interactive agents | Runtime config |
| `job_search_profile` | One active policy record per person: role families, geography, compensation, work mode, freshness, source policy, experience filters, negative filters, ranking preferences, learning notes, and the screening rules (`screening_rules`: the ordered pack the operator review scripts apply; discovery filters sit in `source_policy.discovery`). | Onboarding and the owner-preference tools | Production search and the optimizer | User truth |
| `search_strategy` | The person's adaptive strategy as JSON, with a version. | The optimizer and maintenance | Production search and the optimizer | Derived state |
| `search_method` | The registry of search methods: type, active flag, priority, config, learned notes and metrics. | Seed and the optimizer | Production search and the optimizer | Shared runtime config |
| `search_run` | One production search run for a person: profile version, start, end, status and a JSON summary. | Production search | The optimizer and health checks | Telemetry and history |
| `search_run_method` | One method's result within a run: the source (optional), counts of candidates, new jobs, strong matches and errors, and details. | Production search | The optimizer and health checks | Telemetry and history |
| `search_funnel_metric` | One funnel stage's count for a run, with a breakdown of reasons and samples. Unique per run and stage. | Production search | The optimizer, health checks and the completion guard | Telemetry and history |
| `optimizer_run` | One optimizer iteration for a person, optionally tied to a production run: timing, status, health and a summary that includes the handoff to the next iteration. | The optimizer | Later optimizer runs and health checks | Telemetry and history |
| `strategy_change` | An auditable before-and-after record of one change: category, target, rationale, confidence, and whether it was applied automatically or needed approval. | The optimizer, maintenance and the owner-preference tools | The optimizer and audit | Telemetry and history |
| `search_gap` | An open or resolved gap in a person's evidence, the system or the sources, with evidence and an optional link to an optimizer run. | The optimizer and onboarding | Later optimizer runs and the person | Telemetry and history |
| `person_company_watch` | How relevant one shared company is to one person: priority and reason. | The optimizer and the person | Production search and the optimizer | Derived state |

### Policy and strategy

```mermaid
flowchart LR
  U[User policy] --> P[job_search_profile]
  P --> S[Production search]
  A[Adaptive learning] --> ST[search_strategy]
  ST --> S
  S --> T[Telemetry]
  T --> O[Optimizer]
  O --> ST
  O -.cannot silently alter.-> P
```

The optimizer may change `search_strategy`. It must not change `job_search_profile`, because that table holds what the person decided. The database cannot enforce the meaning of every JSON field, so `playbooks/shared.md` and the optimizer's instructions state this boundary as a rule.

### Search run lifecycle

1. The search inserts a `search_run` row with `status='running'`.
2. It writes a `search_run_method` row for each retrieval path as the path runs.
3. It writes one `search_funnel_metric` row for every required funnel stage.
4. It saves the state of each deep-reviewed candidate and the run summary.
5. It sets the run to `partial` when evidence is incomplete or a material path failed.
6. It sets the run to `completed` only when `search_run_telemetry_ready` passes.

The trigger `trg_search_run_requires_telemetry` rejects a `completed` status that the telemetry does not support. This keeps a run from claiming success it cannot prove.

### Optimizer lifecycle

An optimizer run reads the latest production evidence and the previous optimizer run's handoff. It records what it investigated, what it changed, the gaps it found and the handoff for the next run. Frequent runs therefore form one saved chain, not a series of agents with no memory.

## Shared job boards, jobs and keywords

This domain keeps shared employer data apart from each person's view of a job.

### Shared employer and job-board tables

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `ats_provider` | The provider registry: key, name, whether the provider can be read publicly, endpoint and careers-page patterns, the adapter reference, and a machine-readable `capabilities` object that includes what the provider's dates mean. | Seed, migrations and the optimizer | The hydrator, search and the optimizer | Shared infrastructure |
| `company` | One shared employer: canonical name, normalized name, website, active flag and notes. The columns `watch_priority` and `watch_reason` are not the authority for a person's priority; `person_company_watch` is. | The optimizer and source discovery | Search and the optimizer | Shared infrastructure |
| `company_job_source` | One job board of one employer: company, provider, tenant key, URLs and overrides, retrieval mode, active flag, priority, last health timestamps and error, query defaults and metadata. | Board investigation and the optimizer | The hydrator and search | Shared infrastructure |
| `ats_hydration_run` | One hydrator run: start, end, status, and counts of sources, successes, errors and postings. | The hydrator's database functions | Search, the optimizer and health checks | Telemetry and history |
| `ats_hydration_source_result` | One source's outcome within a run: provider, tenant, HTTP status, posting count, error, timing and metadata. | The hydrator's database functions | Search, the optimizer and health checks | Telemetry and history |
| `ats_job_snapshot` | The shared copy of each posting, keyed by source and external ID: title, location, URL, provider dates, employment type, raw payload, first-seen and last-seen times and an active flag. | The hydrator's database functions and `ingest_ats_sources` | Production search and the optimizer | Shared derived state |

### Person-scoped jobs and requirements

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `job_posting` | One job as one person sees it: company, title, location, URL, source, compensation, description, status, fit score, source IDs, identity key, first-seen and last-seen times, provider dates, freshness confidence and status, and repost flags. | Production search and application workflows | Search, the optimizer, résumé and application workflows | Derived state |
| `job_observation` | One sighting of a person's job: source and external IDs, provider dates, title, location, URL, content hashes and raw metadata. Rows are appended. | `register_job_observation` and search | Freshness checks, duplicate detection and the optimizer | Telemetry and history |
| `job_requirement` | One parsed requirement of a job: text, type, importance, normalized keyword, match status and notes. | Deep review and résumé preparation | Search, résumé and evidence mapping | Derived state |
| `job_requirement_skill` | A link from a requirement to one of the person's skills, with relevance. | Deep review and résumé preparation | Matching and résumé | Derived state |
| `requirement_claim` | A link from a requirement to a career claim, with match strength and rationale. | Deep review and résumé preparation | Matching and résumé | Derived state |

### Keyword tables

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `keyword` | One exact vocabulary term for a person: term, normalized term, category, type, status and notes. | Search, résumé and job-board feedback | Search and résumé | Derived state |
| `keyword_alias` | An equivalent or related form of a keyword, with an alias type. | Search and résumé | Keyword matching | Derived state |
| `keyword_evidence` | Exactly one piece of evidence that supports a keyword (a claim, skill, project, experience, publication or education), with strength, a résumé-safe flag and a preferred rendering. | Evidence and résumé agents | Résumé and search | Evidence |
| `job_keyword` | An exact phrase observed in a job or requirement, with importance, context and first-seen and last-seen times. | Production search and the résumé pre-check | Résumé and search | Derived state and history |
| `resume_keyword_observation` | Feedback from an external keyword check of a résumé against a job: observer, status, notes, raw payload and time. | Résumé and application feedback | Later résumé tailoring | Telemetry and history |
| `resume_keyword_usage` | An exact keyword phrase that appeared in a résumé section, with an exact-phrase flag and context. | Résumé generation | Quality checks and learning | Telemetry and history |

### Shared snapshot and person job state

```mermaid
flowchart LR
  CO[company] --> SRC[company_job_source]
  SRC --> SNAP[ats_job_snapshot]
  SNAP --> JP1[Person A job_posting]
  SNAP --> JP2[Person B job_posting]
  JP1 --> REQ1[job_requirement]
  JP2 --> REQ2[job_requirement]
```

A snapshot is source data that ApplyGo fetches once and shares. A `job_posting` belongs to one person, because its status, fit score, duplicate history, freshness decision and recommendation depend on that person's policy and past actions.

### Why the raw payload is kept

Normalization extracts the common fields, but each provider's format changes over time. Keeping `raw_payload` lets an engineer reproduce a parser decision, recover a field later and debug a provider-specific detail that the normalized columns do not hold.

## Applications, résumés and cover letters

These tables track what the person intends to apply to, what happened, and which evidence appeared in each generated document.

| Table | Purpose | Writers | Readers | Lifecycle class |
| --- | --- | --- | --- | --- |
| `application` | The current state of one application, optionally linked to a job: status, applied time, source channel, notes, and `artifacts` (the Drive IDs of the application folder, the résumé used, the answers doc and, from migration 038, the Interview prep & notes doc `notes_doc_id`). | Application, résumé and Gmail workflows; `set_application_artifacts` | Application, search and résumé workflows | Runtime state |
| `application_event` | The event history: person, application, job, type, time, source, external ID, subject, summary and raw metadata. An external ID is unique per person and source type. | Gmail reconciliation and the person | Application, search and the optimizer | Telemetry and history |
| `resume_asset` | A reusable piece of résumé evidence or phrasing: theme, text, strength and source status. | Onboarding and résumé workflows | Résumé generation | Evidence and derived state |
| `resume_base` | One résumé base per person and `base_key` (for example one per career direction): `label`, the master Google Doc in the person's Drive when they use Drive (`master_doc_id`, null without Drive) and the Drive revision the content was read from (`master_doc_revision`, `synced_at`), the structured `content` (headline, `skills_first`, sections), the `headline_rule`, a `version` that grows on every content or Doc change, and `active`. The builder's name and contact line come from `person`, not from here. | `save_resume_base` (the agent, after reading the master Doc, or after the person approves the text when they work without Drive) | The résumé builder (`get_resume_bases`), recommendation routing (`recommended_resume` must be an active base key) | User truth |
| `resume_version` | One tailored résumé version: person, job, application, version name, role family, references to the editable file and the PDF, content text, status and time. Tailored builds also record `base_key`, `base_version` and `master_doc_revision` (the base and Doc revision they came from), the per-job `tailoring` entry, and the stored PDF (`pdf_bucket`, `pdf_key`, `pdf_sha256`, `built_at`). A change creates a new version; workflows do not edit an old one. | Résumé generation (`save_resume_tailoring`) | Application, audit and résumé workflows | Telemetry and history |
| `resume_claim_usage` | A claim used in a résumé, with the rendered text, section and order. | Résumé generation | Audit and learning | Telemetry and history |
| `resume_skill_usage` | A skill rendered in a résumé, with the term and context. | Résumé generation | Audit and learning | Telemetry and history |
| `resume_reference` | Marks an earlier résumé version as the layout and phrasing benchmark for a role family or scope. | Résumé workflows and the person | Résumé generation | Runtime config |
| `cover_letter` | A cover-letter record linked to a person, job and application. | Cover-letter generation | Application and audit | Telemetry and history |
| `cover_letter_version` | One version of a cover letter: references to the editable file and the PDF, content, status, and links to the person, job and application. | Cover-letter generation | Application and audit | Telemetry and history |

### Application state

`materials_ready` means the tailored documents exist. It does **not** mean the application was submitted. `applied_at` stays `NULL` until the person confirms the submission or reliable external evidence establishes it.

This distinction lets a query such as "what have I not applied to?" include jobs whose documents were prepared but never submitted.

### Why usage tables matter

ApplyGo records which claims, skills and exact keyword phrases went into each résumé version. This makes later questions answerable:

- Which evidence did we use for this employer?
- Did we repeatedly leave out a strong skill?
- Did keyword feedback ask for a phrase that the evidence supports?
- Which reference layout produced a good résumé without copying its facts?

### Document storage

Google Drive is recommended, not required. With Drive, each person's intake résumés, master résumé Docs and application folders (résumé PDF, answers, research, interview prep & notes) live in their own Drive, under `ApplyGo/<full name>/`. ApplyGo stores identifiers and links only, plus the structured copy of each master Doc in `resume_base`. `person_workspace` names the correct person's folders. Without Drive, résumé bases live only in `resume_base` and built PDFs only in Neon storage. Never pick a folder by whoever owns the shared assistant or Google account, because that would put one person's documents in another person's Drive.

## Operations, access and setup

| Table | What it holds | Written by |
| --- | --- | --- |
| `worker_issue` | The durable repair and to-do queue: one row per problem, keyed by a stable `fingerprint`, with type, subject, priority, status, evidence and attempt counts. See the [worker issue queue](../automation/worker-queue.md). | `enqueue_worker_issue` and the repair tools |
| `worker_issue_attempt` | Each material attempt at an issue: what was tried and what changed. | `record_worker_issue_attempt` |
| `ats_resolution_knowledge` | Reusable techniques for finding an employer's official job board, per provider, with evidence and confidence. Shared. | `upsert_ats_knowledge` |
| `company_investigation_queue` | Company names waiting to be investigated for an official board. | Discovery routines |
| `company_bulk_source` | Long lists of companies (for example a PDF directory) that discovery reads one chunk at a time, with a cursor. | Discovery routines |
| `search_candidate_decision` | Each run's `selected` or `deferred` decision for a candidate, with rank, dimensions and reason. | `review_candidates_batch`, `upsert_candidate_decision` |
| `search_prefilter_decision` | Postings that a hard filter rejected before they were saved as jobs. See [hard filters before saving](../architecture/pre-persistence-hard-filters.md). | `ingest_ats_sources` |
| `job_feedback` | The person's dashboard feedback on a job (Applied, Pass, Invalid), with an optional `reason_code`. | The dashboard |
| `application_task` | The apply queue: one task per approved job, with its lease, attempts and result. See [auto-apply](../automation/auto-apply.md). | `lease_application_task` and the task tools |
| `network_contact`, `network_touch`, `network_company_search` | Networking outreach: contacts, each message or step with a contact, and per-company searches for people to contact. `region`, `segment`, `source` and `search_scope` are free text with no default; the regions and segments a person uses are their networking settings in `person_workspace.config.networking`. | The outreach tools and the dashboard |
| `identity_recovery_action` | Every change an identity-recovery batch made, so the batch can be rolled back. | `apply_identity_recovery`, `rollback_identity_recovery` |
| `mcp_email_checkpoint` | Gmail processing checkpoints, keyed by the immutable message ID. | `record_email_checkpoint`, `ingest_lead_email` |
| `mcp_operation` | The receipt of every tool write (tool, request ID, input hash and result). The receipt makes a retry safe. | Every tool write |
| `mcp_client`, `mcp_authorization`, `mcp_code`, `mcp_grant` | The connector's OAuth state: registered clients, pending consent requests, authorization codes and token grants. Hashes only. | `applygomcp` |
| `mcp_setting` | One optional row with the connector's public issuer and MCP addresses. The deploy normally sets these in the function's environment instead. | The owner |
| `dashboard_pairing_code`, `dashboard_device`, `dashboard_access` | Browser pairing codes, paired devices, and which people each device may see and with which role. Hashes only. | The pairing playbook, `dashboardapi` |
| `setup_step`, `install_error` | The setup checklist and the installation's error log. | `record_setup_step`, `record_install_error` |
| `computer_run`, `computer_resume`, `computer_worker` | Records of an earlier remote-computer apply worker. Some database functions still read them. Nothing in the current code writes them. | Nothing |

## Security

Every `career` table has row-level security turned on and no policies. Only two roles read the tables: the database owner, and the functions' role `applygo_runtime`, which bypasses row-level security. "Shared" therefore means shared inside your own installation, not public.

A browser reaches data only through the dashboard functions, which check the paired device first. See [access and security](../architecture/access-and-security.md).

## Views

| View | What it shows |
| --- | --- |
| `career.skill_evidence` | Each skill joined to its claims, evidence and work context. |
| `career.search_source_coverage` | Totals of employers and sources, used for system-health analysis. |
| `career.v_job_contacts` | Each job with counts of the person's contacts at that company, by status, and the contact list. |
| `career.v_network_outreach_due` | Each open application paired with a contact at the company who has not yet been told about it, and the next outreach step for that contact. |
| `career.v_network_companies_to_search` | Companies with a strong-fit job (fit score 85 or higher) where the person has no contact and no contact search yet. |

## Installation settings

Installation-wide settings are rows in `career.meta`. Each key is optional; a reader that finds no row uses the default shown.

| Key | Value | Default |
| --- | --- | --- |
| `sweep_policy` | `{"max_runs_per_day": int, "min_run_gap_hours": int, "concurrency": int}` | `{"max_runs_per_day": 2, "min_run_gap_hours": 10, "concurrency": 6}`, written on install |
| `cost_alerts` | `{"thresholds_usd": [number, ...], "spike_gb": number}` | `{"thresholds_usd": [20, 30, 40], "spike_gb": 15}`, written on install |
| `application_log_sheet_id` | A spreadsheet ID string | None: no application log is kept |
| `watchdog_tasks` | `[{"title": text, "id": text (optional)}, ...]`: the scheduled tasks the routine watchdog checks | None: the watchdog checks nothing and says so |
| `default_person_id` | A person ID: the owner routines report to | None |
| `default_timezone` | An IANA time zone name | None |

Two per-person settings sit next to them:

- `person_workspace.config.search.scheduled_sweep` (boolean): the scheduled sweep covers this person.
- `job_search_profile.ranking_policy` keys `recommend_min_fit`, `fresh_recommend_min_fit` and `fresh_days`: the person's recommendation thresholds. Excluded employers stay in `negative_filters` (`employer exclusion: <name>`) and the pay floor in `compensation`.

Read them with `get_installation_settings` and `get_search_preferences`; change them with `update_installation_settings` and `update_recommendation_policy`.

## Important function families

Functions live in `career` unless the table says otherwise. A function in `public` is one that a service calls directly.

| Family | Functions |
| --- | --- |
| Career evidence | `build_context`, `build_context_text`, `find_evidence_for_keyword`, `get_keyword_map` |
| Job identity and freshness | `compute_job_identity_key`, `compute_job_repost_fingerprint`, `compute_job_locale_mirror_fingerprint`, `register_job_observation` |
| Search integrity | `search_run_telemetry_ready`; `search_run_official_source_coverage`, which evaluates the run's frozen source assignment; `assign_search_run_sources`, which freezes each run's source scope at start (see `playbooks/search/source-coverage.md`); and the triggers that enforce completion and the hard-filter reason list |
| Worker reliability | `enqueue_worker_issue`, the issue and attempt helpers, and `log_applygo_watchdog_reenable`, which logs a re-enabled scheduled task only when its title or ID is in `meta.watchdog_tasks` (with none set it checks nothing) |
| Installation settings | `default_person_id`, `person_timezone`, and `scheduled_sweep_person_ids`, which lists the active people whose `person_workspace.config.search.scheduled_sweep` is true |
| Dashboard (`public`) | The `applygo_dashboard_*` functions. Each `*_for_device` function checks the paired device before it reads or writes. |
| Hydrator (`public`) | `career_ats_active_sources`, `career_ats_start_run`, `career_ats_record_success`, `career_ats_record_error`, `career_ats_finish_run` |
