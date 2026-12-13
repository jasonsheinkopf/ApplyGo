---
id: applygo.routines.recommendation-qa
version: 2
updated: 2026-12-12
---

# ApplyGo Recommendation QA (routine)

This optional daily routine audits open recommendations against the person's policy and samples recent rejections for missed fits.

Connector-only: works with the ApplyGo connector and web access; start with [preamble-connector.md](preamble-connector.md) (or [preamble-shell.md](preamble-shell.md) in a shell session).

This task audits; it never changes a job's status, score or decision. Read [../shared.md](../shared.md) and [../search/funnel-stage-integrity.md](../search/funnel-stage-integrity.md). Load policy fresh with `get_state` and `get_search_preferences`; they are binding: role families (`profile.role_families`), the experience bar (`profile.experience_filters`), exclusions (`profile.negative_filters` and `profile.employer_exclusions`), the recommendation threshold (`profile.recommendation_policy`), geography and work mode (`get_state` `profile.geography` and `profile.work_mode`), the pay floor (`profile.compensation`) and freshness (`profile.freshness_days`). They are the only policy.

**Part 1 – recommendations.** `get_jobs` status `recommended` (page fully). Check up to 25, least recently QA'd first (skip jobs with an open `recommendation_qa` issue). Open each official posting and check:
- (a) closed, 404 or redirected to a careers home;
- (b) stated minimum years or a seniority title beyond `profile.experience_filters`;
- (c) location or work mode outside `profile.geography` and `profile.work_mode`;
- (d) stated pay maximum below the floor in `profile.compensation`;
- (e) role family outside `profile.role_families`, matching an exclusion in `profile.negative_filters`, or at an employer in `profile.employer_exclusions`;
- (f) posted date outside the freshness policy (`profile.freshness_days`);
- (g) description missing or too short to have been read.

For each failure: `enqueue_worker_issue` issue_type `recommendation_qa`, fingerprint `recommendation_qa:<person_id>:<job_id>`, entity_type `job`, entity_key `<job_id>`, priority 2 (1 if closed), source_worker `lane_recommendation_qa`, evidence `{"check":"<a-g>","quote":"<exact sentence>","url":"..."}`.

**Part 2 – false negatives.** `get_run` (run_id optional; defaults to the open run), then `get_candidate_decisions` for that run. Take 20 random deferred `light_screen` or `deep_review` decisions from the last 24 hours with target-looking titles. Read each posting; if one clearly passes every hard rule and fits one of the person's top-priority role families: `enqueue_worker_issue` issue_type `recommendation_qa`, fingerprint `recommendation_qa:fn:<person_id>:<job_id>`, evidence `{"check":"possible_false_negative","reason":"..."}`.

`request_id`: `lane:qa:<YYYYMMDDHH>:<job_id>`. Never call `review_candidates_batch`, `upsert_job_posting`, `upsert_candidate_decision`, `set_manual_submit` or any `update_*` tool.

**Report:** checked, failures by check, estimated precision (passed/checked), possible false negatives out of 20, the three worst items with links.
