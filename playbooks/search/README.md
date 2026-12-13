# Search playbooks

These playbooks define how ApplyGo finds jobs and decides on them. The Job Search Funnel routine follows the first four on every scheduled run; the others apply when a job arrives another way or needs a second look. Back to the [playbook index](../README.md).

Two terms recur:

- The **funnel** is the fixed sequence every job passes through: retrieve, hard filter (the person's explicit rules, such as pay, location and seniority), light screen (a cheap check that the role plausibly fits), deep review, official verify (the employer's own posting is read), recommend.
- A **sweep** is one resumable pass over every official job board the person watches. It can span several scheduled runs, and a run is complete only when every board is accounted for.

| File | When it is used |
| --- | --- |
| [scheduled-job-search.md](scheduled-job-search.md) | Every Job Search Funnel run: the worker contract, stage by stage. |
| [production-search.md](production-search.md) | With the worker above, and for any supervised search: how each job is retrieved, filtered, reviewed, verified and recommended. |
| [source-coverage.md](source-coverage.md) | By all three missions: what one run covers (a resumable sweep of every watched board) and when it is complete. |
| [funnel-stage-integrity.md](funnel-stage-integrity.md) | Whenever a job is rejected or published: which stage a reason belongs to, the publication gates, and the 0–100 fit rubric. |
| [manual-lead-intake.md](manual-lead-intake.md) | When a job arrives from the person, an email or another AI: verify it before it reaches the dashboard. |
| [repost-detection.md](repost-detection.md) | When a posting looks like one seen before under another ID or URL. |
| [lane-job-processing.md](lane-job-processing.md) | Optional lane: keeps reviews moving and audits recommendations between search runs. |

Every count the search reports comes from the database, stage by stage, so a run with no recommendations still shows where each job left the funnel.
