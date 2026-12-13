# Discovery playbooks

These playbooks grow the set of employers and job boards the search covers. An employer's **board** is its page on an applicant-tracking system (ATS) such as Greenhouse or Workday. Once ApplyGo has verified a board and connected it, every later sweep reads it. Back to the [playbook index](../README.md).

The first three files hold the rules. The four **lanes** are optional recurring tasks that each apply those rules to one narrow job, so several can run in the same hour without colliding.

| File | When it is used |
| --- | --- |
| [company-discovery.md](company-discovery.md) | When the employer universe is expanded, by the person's request or an optional discovery routine. |
| [historical-discovery.md](historical-discovery.md) | When older jobs are used to learn which employers and titles fit, without treating them as current. |
| [ats-investigation.md](ats-investigation.md) | Whenever an employer's job board is found, verified or repaired; Funnel Repair uses it every run. |
| [lane-ats-resolution.md](lane-ats-resolution.md) | Optional lane: connects boards for watched employers that still lack one ([Source Resolution routine](../routines/source-resolution.md)). |
| [lane-company-discovery.md](lane-company-discovery.md) | Optional lane: finds employers the search does not cover yet. |
| [lane-engineering-company-discovery.md](lane-engineering-company-discovery.md) | Optional lane, only for a person whose role families name engineering domains. |
| [lane-role-discovery.md](lane-role-discovery.md) | Optional lane: fresh postings at unwatched employers ([Discovery routine](../routines/discovery.md)). |

How the optional lanes share the clock: [discovery-lanes.md](../../docs/automation/discovery-lanes.md).

Discovery widens what the search can see; it does not relax any rule. Every job it surfaces still has to pass the person's policy and the normal review before it is recommended.
