---
id: applygo.manual-lead-intake
version: 1
requires: [applygo.shared, applygo.production-search]
parameter: person_id
---

# Manual, chat, and Gmail job lead intake

This playbook verifies a job that arrived outside the scheduled sweep before it can reach the dashboard. An assistant follows it when the person pastes a job into a chat; the Gmail Lifecycle + Leads routine and the discovery lanes follow it for emailed and web-found leads.

A job supplied by the user, pasted from another AI/agent, or discovered in connected Gmail is a **discovery lead**, not an employer-verified posting.

## Mandatory verification flow

Before a supplied lead can become a visible ApplyGo job:

1. Search existing canonical `career.company`, `career.company_job_source`, and active `career.ats_job_snapshot` state for the exact employer and requisition.
2. If needed, investigate the employer-controlled careers/ATS source using the normal ATS-resolution contract. Never invent a provider or tenant.
3. Independently verify the exact role/requisition. Confirm employer, title/work identity, location, and that the posting is still actionable.
4. Resolve and persist a stable external requisition/job ID.
5. Persist the exact job-level employer-controlled ATS/posting URL.
6. Only then run the normal person-scoped policy/fit/freshness funnel and allow the job into a non-shadow dashboard-visible state.

## Link integrity

For a dashboard-visible manual/email lead, `career.job_posting.url` must be the exact job-level employer-controlled posting for that requisition.

The following are never acceptable as the visible job URL:

- company home pages;
- generic careers pages;
- ATS tenant/board roots;
- company or web search-result pages;
- LinkedIn/Indeed/Dice/ZipRecruiter search pages;
- guessed or synthesized URLs;
- a different nearby role selected merely because it has a valid URL.

Third-party job pages may be used as discovery/corroboration evidence, but the worker must independently seek the employer/ATS posting and must not trust supplied title, date, compensation, location, or URL without verification.

## Fail closed

If the exact requisition cannot be verified:

- keep the lead in `shadow_candidate` or another non-dashboard shadow state;
- set `url` to NULL when the supplied URL is generic, search-level, guessed, or third-party-only;
- preserve useful evidence in notes/telemetry;
- enqueue a stable source-resolution/verification issue when continued investigation is warranted;
- do not surface the lead in the Jobs hopper.

The dashboard also enforces this independently: manual/email jobs cannot render until canonical source identity, external job ID, and exact job-level verification are present.

When a lead's URL is an exact posting on a supported ATS board (Ashby, Greenhouse, Lever, Gem, SmartRecruiters, Workday, Rippling, Manatal, Dayforce, ADP MyJobs or Workforce Now, UKG Pro, iCIMS, a SuccessFactors Unify job page, Workable, Jobvite, Paycom, BambooHR, JazzHR, Paycor) whose source is active, `upsert_job_posting` links it to that source and requisition and reports `lead_link`; the next ATS sweep that observes the posting provides the snapshot evidence. Do not set `freshness_status` by hand to make a lead visible. For older unlinked leads, `link_lead_jobs` (dry run first) applies the same link; see [applygo-mcp.md](../../docs/automation/applygo-mcp.md#lead-job-links).

