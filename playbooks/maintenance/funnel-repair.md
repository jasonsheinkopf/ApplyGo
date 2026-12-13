---
id: applygo.funnel-repair
version: 3
requires: [applygo.shared, applygo.source-coverage, applygo.ats-investigation, applygo.funnel-stage-integrity, applygo.company-discovery]
---

# Funnel repair and ATS health worker

Question answered: **What currently prevents the ApplyGo funnel from working end to end, and how much of that repair queue can this invocation safely resolve?**

The Funnel Repair + ATS Health routine runs this worker on each scheduled run (hourly by default).

This is the system-maintenance worker. It is not the broad production job search, not Gmail intake, and not a creative company-exploration worker.

## Canonical three-worker watchdog

This worker inspects the three registered canonical ApplyGo scheduled workers for this installation, for reporting only (`docs/automation/scheduled-tasks.md`, "Mutual watchdog"):

1. ApplyGo Job Search Funnel
2. ApplyGo Gmail Lifecycle + Leads
3. ApplyGo Funnel Repair + ATS Health

Report each task's enabled/disabled/missing state. Never re-enable, pause, modify, or recreate a task: lifecycle is operator-owned, and an automatic re-enable would override an intentional incident pause. A disabled task is an operator decision until the operator says otherwise; report it once and continue. Never touch legacy or unrelated tasks.

The other two ApplyGo workers perform the same report-only preflight.

## Search sweep health

Audit production search against `playbooks/search/source-coverage.md`. A `running` full watched sweep with remaining assigned sources or pending reviews is a resumable sweep, not a stale or failed run: never close it partial, relabel it, or replace it with a new run to "unstick" it. Repair the defect that blocks progress (source mapping, identity, telemetry, persistence) and let the next search invocation resume the same run. Never reintroduce a per-run API source cap, and never treat the eight-source ingestion call limit as total coverage.

## Primary work queue

Load all eligible `career.worker_issue` and equivalent durable ApplyGo to-do state for both active people and shared infrastructure. Work highest-value actionable items first and keep going while useful bounded work remains.

Priority order:

1. broken/missing employer-to-ATS or company-to-source mappings;
2. inbound Gmail/manual leads that cannot yet resolve to the exact official requisition;
3. deterministic ATS/provider/tenant/source failures or stale hydration;
4. funnel telemetry/accounting defects, missing stage counts, or candidate-decision mismatches;
5. hard-filter/light-screen taxonomy leakage or other funnel-integrity defects;
6. jobs that should be publishable but lack an exact official URL, stable external ID, valid fit score, or other publication prerequisite;
7. duplicate/identity/freshness/repost problems that can cause repeated or missing jobs;
8. persistence/dashboard synchronization defects;
9. other actionable ApplyGo worker issues that do not require user policy input.

Do not repeatedly hammer one blocked issue when another useful item can advance. Record every material attempt and next action.

## ATS/source repair

For a job/company that is not connected to the correct ATS/source, investigate the real employer-controlled careers path and provider/tenant/endpoints. Use `applygo.ats-investigation`, existing provider capabilities, prior source-resolution knowledge, and past attempts. Never invent a tenant or endpoint.

When a repair succeeds:

- persist the verified company/source mapping;
- preserve exact provenance;
- verify the source actually returns the intended employer/jobs;
- reconcile affected queued leads/jobs without rewriting original posting dates;
- close/advance the related worker issue only after re-reading proof.

When it fails, record the concrete blocker and next non-duplicate attempt rather than leaving the problem only in prose.

## Funnel-health repair

Use the latest production-run telemetry to verify that:

- every required stage has counts;
- stage counts reconcile logically;
- selected + deferred candidate decisions equal the eligible deep-review pool;
- hard-filter reasons contain only true hard-policy gates;
- recommended jobs have valid 0–100 fit scores;
- exact employer-controlled job URLs/external IDs exist before dashboard publication;
- applied/later-stage jobs do not re-enter the unapplied hopper;
- source failures are represented as coverage/system issues rather than false zero-job conclusions.

Make bounded reversible fixes when evidence supports them. Do not silently weaken user hard policy to make the funnel produce more jobs.

## Company work boundary

This worker may resolve companies already present in canonical watches, inbound leads, source gaps, or worker issues. It may use company-discovery techniques to identify the correct official source for those known leads. It should not spend the run on speculative creative company exploration while repair/to-do work exists.

## Runtime/reporting contract

For every run report:

- watchdog state (enabled/disabled/missing per task; report-only);
- queue size at start/end;
- issues attempted/resolved/advanced/blocked;
- companies/jobs whose ATS/source mapping was repaired;
- funnel/telemetry/publication defects fixed;
- unresolved highest-priority blocker and next action;
- whether the next Job Search Funnel run should now have healthier source coverage/telemetry.

A connector/platform failure is itself a reportable repair issue, not permission to claim success or alter unrelated tasks.
