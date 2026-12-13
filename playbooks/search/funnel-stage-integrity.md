---
id: applygo.funnel-stage-integrity
version: 3
requires: [applygo.shared, applygo.production-search]
parameter: person_id
---

# Funnel-stage integrity

This playbook says which funnel stage a rejection belongs to, when a job may appear on the dashboard, and how the 0–100 fit score is built. Every worker that reviews, rejects or publishes a job follows it: the Job Search Funnel routine on each run, and the optional review and QA routines.

HARD FILTER is reserved for explicit hard-policy gates only: geography/work eligibility, compensation/work-mode rules, freshness or already-applied/duplicate gates, explicit seniority limits, and explicit negatives.

Ordinary role-family/work-content plausibility, capability mismatch, and weak fit belong in LIGHT SCREEN.

## Posting-date confidence

ATS ingestion records `_ats_source_posted_at_confidence` in the posting snapshot. A provider-documented publication field is `high`; Lever `createdAt` is `low` because Lever does not document it as the publication date; a missing or invalid date is `unknown`.

Use a low-confidence date for age display and to prevent `discovered_at` from making an old Lever record appear newly posted. By default it is not sufficient by itself for a hard freshness rejection or a claim that a role is freshly published. If the low-confidence date falls outside policy, keep the role out of recommendations until the official posting or another authoritative source verifies freshness; record the uncertainty as a deferred/shadow outcome. A hard rejection based only on low-confidence age requires an explicit canonical policy rule allowing that evidence. Unknown dates follow the existing uncertainty path and must never be replaced with discovery time as claimed source age.

`role_content_mismatch` is therefore forbidden in `career.search_funnel_metric.reason_breakdown` when `stage='hard_filter'`. If an explicit hard negative is truly triggered, record the actual hard-policy reason rather than relabeling it as generic role-content mismatch.

The database trigger `trg_hard_filter_reason_taxonomy` enforces this boundary through `career.enforce_hard_filter_reason_taxonomy()`.

## Pre-persistence rejections

When a person's freshness gate is enabled, their listing prefilter is in `enforce` mode, or a source carries `query_defaults.country_include`, `ingest_ats_sources` may reject a new posting before it becomes a job row (`get_run_ingestion.totals.prefilter_rejected_count`, by reason in `prefilter_rejected_by_reason`: `freshness_cap_exceeded_v1`, `listing_title_not_included_v1`, `listing_title_excluded_v1`, `source_country_not_included_v1`). Those postings were retrieved and failed a hard policy: include them in RETRIEVED (at least `totals.funnel_retrieved_minimum`) and as HARD FILTER exits whose `reason_breakdown` carries each reason code with its count. Completion enforces both. They are not candidates and need no review.

## Dashboard publication gate

A job may be persisted before full review so ApplyGo does not lose a lead, but it is **not eligible for the user-facing Jobs page until it has a valid 0–100 `career.job_posting.fit_score`**.

- This applies to every ingestion path: scheduled search, optimizer discovery, user-supplied links/titles, manual research, Gmail/application reconciliation, and imported leads.
- Unrated leads remain durable backend state (normally `discovered` or an appropriate shadow state) and must not be presented as recommendations or dashboard Jobs.
- When the user directly supplies a job for consideration, deep-review and score it as part of the same logical workflow whenever enough evidence is available; do not publish a blank-FIT placeholder first.
- Source, freshness, compensation, location, or qualification uncertainty may lower confidence, trigger a hard filter, or place the job in a shadow/near-miss state. None of those uncertainties justify exposing a null fit score.
- `recommended` and `live` states require a non-null fit score at the database level. The dashboard snapshot independently filters out null-fit and shadow rows as a defense-in-depth publication gate.

This rule changes funnel-stage accounting and publication eligibility only. It does not relax or modify any hard job-search policy.

## Fit rubric

Score every reviewed candidate 0–100 the same way so `fit_score` means the same thing across runs and reviewers. All thresholds and role families come from the person's canonical policy (`get_state`, `get_search_preferences`); the numbers below are the default calibration, derived from owner Pass/Invalid/Applied feedback.

Hard gates come first. A candidate that fails one is a HARD FILTER exit and is not scored:

- stated minimum experience above the person's limit;
- a Senior/Staff/Lead/Principal/Manager title, unless the posting states a minimum within the limit;
- location outside the person's allowed geography;
- pay maximum below the compensation gate. Only a stated range whose maximum is below the gate fails; a posting with no stated pay passes. Missing, undisclosed or unverifiable pay is never a reason to reject, defer or hold a candidate, and `review_candidates_batch` refuses a non-recommended review whose reason is only that (`compensation_hold_not_allowed`);
- older than the freshness cap (see posting-date confidence above), or the official posting is not live;
- already applied to the same requisition (check `get_applications` across job IDs, not only this row);
- an employer or explicit negative in the person's stored policy.

Score = 35 + A + B + C + D + E, capped at 100:

- **A. Role family, 0–25.** Top-priority family 25, priority 1 18, priority 2 12, secondary 6. Outside every family 0, and the exit is LIGHT SCREEN.
- **B. Attainability, −20 to +10.** Minimum 0–2 years or new grad +10; 3 years, or none stated with individual-contributor scope, +5. Hidden seniority in the body (mentoring engineers, org-level ownership, "senior judgment") −10. Each required skill, language or credential the career evidence lacks −10. Research pedigree required −10. Floor −20.
- **C. Evidence match, 0–15.** +3 for each core requirement backed by `get_career_evidence`; cap 15.
- **D. Company and channel, −10 to +5.** Early-stage company on a direct ATS +5. Large company on an enterprise ATS or custom career site −5. The company rejected the person in the last 60 days, or enforces a reapply cooldown, −10. This is a penalty, not a gate.
- **E. Domain, 0–10.** The person's preferred domains +10, adjacent domains +5, other 0.

Caps:

- Stored description under 500 characters or not fetched: cap 79. Fetch the full posting text and rescore; never reject on this alone.
- Posting date unknown or low-confidence: cap 84.
- Work content the person's policy excludes (for example program management, communications/marketing, or hardware-only test or field work when the policy asks for software/AI work): cap 74.

Meaning:

- 80+ with no cap applied may be recommended, unless the person set their own bar: `get_search_preferences` `profile.recommendation_policy` (`recommend_min_fit`, or `fresh_recommend_min_fit` for a job first published within `fresh_days`) replaces 80 for them. 90+ means the person likely wants it.
- Auto-apply thresholds come from the person's auto-apply policy, never from this section.
- 75–79 is a near miss and stays shadow.
- Shadow candidates with fit 75+ that are still live appear on the dashboard's Near Misses tab with a short hold reason taken from the review note, so name the deciding gate plainly. The owner moves them to Jobs or dismisses them there; do not re-hold a job the owner moved to Jobs.

Record a one-line reason that names the gate, cap or deciding component, so a later Pass or Invalid can be traced back to the rubric.

