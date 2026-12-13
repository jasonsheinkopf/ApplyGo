---
id: applygo.stale-issue-reconciliation
version: 1
requires: [applygo.shared, applygo.optimizer]
parameter: person_id
---

# Stale source-issue reconciliation

This playbook closes a source issue that an existing source already satisfies, so that no worker investigates it again. Any worker about to investigate an `ats_resolution` or `source_resolution` issue checks it first.

Before external investigation of an `ats_resolution` or `source_resolution` worker issue, re-read `career.company_job_source` for the issue's company/entity key.

If a valid active source already exists and directly satisfies the issue subject:

1. do not repeat web/ATS investigation;
2. append a `worker_issue_attempt` with `outcome='resolved'` and the source ID/provider/tenant/URL as proof;
3. resolve the stale worker issue;
4. re-read both the source and issue before claiming success.

This prevents queue items created before a source write from remaining blocked after the underlying source defect is already gone.

Do not close an issue merely because some unrelated source exists for the company. The active source must actually satisfy the issue being reconciled.

