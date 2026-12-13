---
id: applygo.lane-role-discovery
version: 2
requires: [applygo.shared, applygo.manual-lead-intake]
parameter: person_id
---

# Lane: Role and Remote Lead Discovery

Question answered: **Which fresh, reachable postings exist at employers ApplyGo does not watch yet, including US-remote roles?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

Overview and shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md). Every lead goes through [manual-lead-intake.md](../search/manual-lead-intake.md); this lane only decides where to look.

## Pick this run's role lane

The role lanes come from the person's own role families (`get_search_preferences` → `profile.role_families`), never from this file:

- lanes `0` to `F-1` are the `F` role families, top priority first (by `priority`, or as their `notes` say), then in list order;
- lane `F` is remote roles across all of them, when `get_state` → `profile.work_mode` allows remote work;
- the number of lanes `L` is `F + 1` with the remote lane, `F` without it.

**Role lane** = `floor(UTC hour / 2) mod L` (this lane runs on odd UTC hours in the shared Discovery slot, so halving the hour still reaches every role lane).

## Do

1. Load canonical policy (`get_state`, `get_search_preferences`): experience bar, seniority rules, location, compensation and freshness.
2. Search the web for postings in this lane. Job boards and aggregators are fine for finding leads, but they are never the evidence.
3. For each lead, open the employer's official posting (company site or its ATS). Confirm title, location, posted date within the freshness policy, and that it is still open. Drop leads you cannot verify.
4. Apply hard policy before adding:
   - the stated experience requirement must be within the canonical bar;
   - senior, staff, lead and principal titles are out unless the posting itself states a requirement within that bar;
   - location must be allowed;
   - when pay is stated, its maximum must meet the canonical floor; **a posting with no stated pay is acceptable**.
5. Dedupe with `get_jobs` (company, URL, external job ID). Add the lead through manual-lead intake (`upsert_job_posting` with the exact official job URL and external job ID). Reachable, well-aligned roles should be added; the person decides whether to apply.
6. If the employer is not watched, add it with `upsert_company_watch` (`discovered_via='lane_role_discovery'`). Save its board with `upsert_company_job_source` only if a supported public API returns postings now; otherwise queue an `ats_resolution` worker issue as in [lane-company-discovery.md](lane-company-discovery.md).

Aim for up to 10 verified leads per run. Quality beats volume.

## Report

Role lane used, leads found, leads verified, leads added, leads rejected by rule (counts by reason), employers added, issues queued.
