# Maintenance playbooks

These playbooks keep an installation healthy and explain what it is doing. Funnel Repair runs every hour as one of the three missions. The rest are used when you ask a question, report a problem or change the system. Back to the [playbook index](../README.md).

| File | When it is used |
| --- | --- |
| [funnel-repair.md](funnel-repair.md) | Every Funnel Repair + ATS Health run: the repair queue and the report-only watchdog. |
| [stale-issue-reconciliation.md](stale-issue-reconciliation.md) | Before working a source issue: close it when an existing source already satisfies it. |
| [optimizer.md](optimizer.md) | When the person asks to analyse or improve the search outside the scheduled missions. |
| [dashboard-status.md](dashboard-status.md) | When the person asks how things are going, or for a dashboard link. |
| [troubleshooting.md](troubleshooting.md) | When something in the installation or a run fails: diagnose layer by layer from evidence. |
| [schema-evolution.md](schema-evolution.md) | When a database change is needed (development): migration-backed, reviewed, reversible. |
| [lane-repo-presentation.md](lane-repo-presentation.md) | Optional lane: checks the repository reads well for a newcomer. Works on the repository only. |

The **watchdog** is a narrow check each mission makes: it reports whether the three missions are still scheduled and changes nothing. Pausing or resuming a task stays your decision. A problem a run cannot fix goes into the issue queue (`career.worker_issue`) with what was tried, so the next run continues from there.
