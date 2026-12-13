# Several people on one installation

Question answered: **How can one ApplyGo installation serve several people without mixing up their data, and what do they share?**

One installation can hold several career profiles, for example two people in a household, and one assistant account can work for all of them. The rule is: **shared infrastructure is allowed; shared identity is not.** Employers, job boards and the cache of their postings are read once for everyone. Everything about a person is stored under that person's own `person_id`, and every tool call names exactly one.

Back to the [architecture overview](overview.md). Why it is built this way: [design decision 8](design-decisions.md#8-people-share-infrastructure-never-identity).

```mermaid
flowchart TB
  UI["One assistant account"] --> R{"Which person? Resolve person_id"}
  R --> A["Alex: profile and workspace"]
  R --> B["Blair: profile and workspace"]
  A --> PA[("Alex: evidence, policy, jobs, applications")]
  B --> PB[("Blair: evidence, policy, jobs, applications")]
  PA --> SH[("Shared: companies, job boards, job cache")]
  PB --> SH
```

Alex and Blair are the fictional people used in every example.

## What belongs to one person

Each of these is tied to one person, directly or through a parent row:

- identity and workspace settings (`person`, `person_workspace`);
- career evidence: education, experience, projects, publications, claims, metrics, skills and interview stories;
- hard policy for the job search (`job_search_profile`) and the adaptive strategy (`search_strategy`);
- which companies the person watches and how much each matters (`person_company_watch`);
- the jobs found and reviewed for the person, and each time a job was seen again (`job_posting`, `job_observation`);
- applications and their events;
- résumé and cover-letter versions, and which claims each one used;
- search runs and their funnel counts;
- optimizer runs, strategy changes and search gaps.

## What is shared

These tables describe the job market, not a person:

| Table | Holds |
| --- | --- |
| `career.company` | One row per employer. |
| `career.ats_provider` | Each job-board provider, with what it supports and what its date fields mean. |
| `career.company_job_source` | An employer's board on a provider: the tenant and endpoint. |
| `career.ats_hydration_run`, `career.ats_hydration_source_result` | Telemetry from refreshing the cache. |
| `career.ats_job_snapshot` | The cache: the latest normalized postings from each board. |
| `career.search_method` | The registry of retrieval methods. |
| `career.agent_playbook` | The core playbooks. |

Two people can watch the same company without duplicating its job board. Their priorities live separately in `person_company_watch`.

## Why jobs belong to a person and the cache is shared

A posting can be fetched once for everyone. Judging it cannot be shared: fit depends on one person's location, pay floor, experience, earlier contact with the employer and application history. So `ats_job_snapshot` holds the shared provider data, and `job_posting` holds one person's reviewed, scored copy.

## Resolving which person

- **Scheduled tasks** name the `person_id` in their prompt and reset the person scope between profiles.
- **Interactive chat** may infer the person only when the conversation is unambiguous. If more than one person is plausible, the assistant asks before it reads or writes anything person-scoped.
- **Never** resolve identity from the owner of a Drive or Gmail account, a folder name or a remembered relationship. Resolve `person_id` first, then read `career.person_workspace` for that person's connector routing.

The server enforces the same rule. A connection's grant lists the people it may reach, a call for anyone else is refused (`person_not_authorized`), and a run or job that belongs to another person is refused as a mismatch.

## Roles and a search-only person

Each connection and each dashboard device is an **owner** or a **viewer** for each person it can reach ([access and security](access-and-security.md#owner-and-viewer)). A viewer can read and cannot write.

A second person can also be search-only: ApplyGo finds and reviews jobs for them and never applies or contacts anyone. Applying is off for a person until their own auto-apply policy is turned on, and the [search-only scout](../../playbooks/routines/search-only-scout.md) routine covers a narrow search of that kind.

## Workspace slugs

`person_workspace.profile_slug` is the name used to route a person's files in storage and in Drive, for example `alex_example`. The schema does not depend on any person's actual name.

## Limits

This is separation inside one trusted installation, not multi-tenancy. The `career` schema is closed to every database role except the owner and the functions' runtime role, and the functions enforce the person scope. Whoever administers the installation can read every profile.

Offering ApplyGo to people who do not trust each other would need an explicit mapping from accounts to people and row-level security policies, added through reviewed migrations.
