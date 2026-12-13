---
id: applygo.routines.morning-shortlist
version: 3
updated: 2026-12-12
---

# ApplyGo Morning Shortlist (routine)

This optional daily routine gives the person a read-only shortlist of their best open recommendations, with why each fits.

Connector-only: works with the ApplyGo connector and web access; start with [preamble-connector.md](preamble-connector.md) (or [preamble-shell.md](preamble-shell.md) in a shell session).

Read-only: make no writes of any kind. Load `get_state`, `get_search_preferences`, `get_jobs` status `recommended`, `get_applications`, `get_career_evidence` and `get_base_resumes`.

Pick at most 5 jobs: `fit_score` at or above the person's recommendation threshold, the same bar the screener recommends at (`get_search_preferences` `profile.recommendation_policy`: `recommend_min_fit`, or `fresh_recommend_min_fit` for a job first published within `fresh_days`; when none is set, the default bar in [funnel-stage-integrity.md](../search/funnel-stage-integrity.md#fit-rubric)); not at an employer in `profile.employer_exclusions`; posted within 180 days and still live; no application, Pass or Invalid on the job; no application to the same company in the last 60 days; at most one per company; prefer the person's top-priority role families (`profile.role_families`), then jobs in the person's preferred regions (`get_state` `profile.geography.preferred`, when set) and preferred work mode (`profile.work_mode`). Open each official posting to confirm it is live; drop closed ones.

For each: company, title, location, pay if stated, posted date, link; **Why it fits** (3 bullets tied to specific items from `get_career_evidence`); **Gaps/risks** (1–2 bullets); recommended résumé base (the job's `selection_dimensions.recommended_resume` when set, otherwise the best fit among the person's bases from `get_base_resumes`) and one line on what to emphasise; how to apply (Ashby usually needs a human submit click; Workday needs an account).

Then list any job with a manual-submit flag older than 3 days. End with: "Approve or pass these in the ApplyGo dashboard." If nothing qualifies, say so in one line.
