---
id: applygo.lane-job-processing
version: 4
requires: [applygo.shared, applygo.production-search, applygo.funnel-stage-integrity]
parameter: person_id
---

# Lane: Job Processing and QA

Question answered: **Are the jobs ApplyGo already found being decided promptly, and are the visible recommendations still correct?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

Overview and shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md). Review semantics come from [production-search.md](production-search.md) and [funnel-stage-integrity.md](funnel-stage-integrity.md).

This lane helps the Job Search Funnel; it does not replace it. It never calls `ingest_ats_sources`, `start_search_run` or `complete_search_run`.

## Part 1: pending candidates

1. Load canonical policy (`get_state`, `get_search_preferences`).
2. Find the person's running sweep (`get_state` recent runs, then `get_run`). If there is none, go to part 2.
3. Page `get_run_ingestion` with `pending_only=true`.
4. Decide each candidate and save decisions with `review_candidates_batch` (at most 50 per call, stage `hard_filter`, `light_screen` or `deep_review`):
   - reject when the stated experience requirement is above the canonical bar, the title is senior, staff, lead or principal without a stated requirement within the bar, the location is not allowed, the stated pay maximum is below the floor, or the posting is stale;
   - a missing salary is never a reason to reject;
   - recommend reachable roles in the person's role families; when a role is plausibly reachable and aligned, recommend it rather than hold it back;
   - every recommendation carries `fit_score` (0–100). A batch with an unscored recommendation is refused with `recommended_review_requires_fit_score`, naming the jobs; score them and resend the whole batch rather than splitting it into one-item calls;
   - every recommendation sets `selection_dimensions.recommended_resume` (one of the person's résumé base keys from `get_resume_bases`, plus an optional `resume_reason` of at most 200 characters) from the person's canonical `ranking_policy.resume_routing`, as [production-search.md](production-search.md) describes;
   - when the person has job tags (`get_search_preferences` → `profile.job_tags`), every recommendation and near miss sets `selection_dimensions.tags` to the matching keys, as [production-search.md](production-search.md) describes. Remote is built in and comes from the job's location; add `remote` only when the posting text offers fully remote work but the location names a place.
   - when `get_search_preferences` → `profile.job_tags_recheck.pending_jobs` is above 0, re-check those jobs first ([re-checking jobs after a tag changes](production-search.md#re-checking-jobs-after-a-tag-changes)).
5. If a review fails with `review_job_not_in_run`, retry once using the candidate's ingest run from its snapshot.

## Part 2: recommendation QA (when nothing is pending)

1. `get_jobs` for visible recommended jobs, oldest first.
2. Open each official posting. When it is closed, the title or requirements make it senior or above the bar, or the posting date is outside policy, correct it the way [funnel-stage-integrity.md](funnel-stage-integrity.md) describes, using `upsert_job_posting` freshness fields or a new review, and say why.
3. A still-valid recommendation without a resume version gets one from the person's `ranking_policy.resume_routing`, set as [production-search.md](production-search.md#setting-the-resume-version-on-an-existing-job) describes.
4. Check about 20 jobs per run.

## Report

Pending candidates reviewed (recommended, rejected by reason), recommendations checked, corrections made.
