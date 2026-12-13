# `career-ats-hydrator`: the scheduled job-board reader

This folder holds the source of the Neon Function `atshydrator`. On each run it reads employer job boards and stores what it finds, so later searches start from fresh postings.

An ATS (applicant tracking system) is the service that hosts an employer's job board. **Hydration** means fetching a board's public postings and saving a normalized copy of each one, called a snapshot, in `career.ats_job_snapshot`.

## What one run does

1. It asks the database for the eight active sources that were attempted least recently (`career_ats_active_sources`).
2. It fetches each source's public postings. One failed source does not stop the others.
3. It saves the snapshots and one telemetry row per source, then closes the run as `completed`, `partial` or `failed`.

The function reads four providers: Ashby, Greenhouse, Lever and SmartRecruiters. The other providers are read on demand by the MCP tool `ingest_ats_sources`.

The function knows nothing about any person. It applies no salary, location or role-fit rule. A person's search applies those rules later.

## What's inside

| Path | What it is |
| --- | --- |
| `index.ts` | The handler: fetch, normalize, persist. |
| `../../entries/atshydrator.mjs` | The Neon entry file. It accepts a POST only from the Neon schedule trigger or with the bearer token `APPLYGO_HYDRATOR_TOKEN`, and it skips a run while another one is in progress. |

## Deploy and verify

The **Deploy Neon functions** workflow deploys the function and, on request, enables its schedule trigger. See [`neon/README.md`](../../../README.md).

After you enable the trigger, wait for one scheduled run. Then confirm that `career.ats_hydration_run` has a new row and that `career.ats_job_snapshot` rows have a recent `last_seen_at`. The unit tests alone do not prove that the trigger reaches the function.

## Related

- [Job-board hydration](../../../../docs/ats/hydration.md): providers, failure handling, telemetry and the schedule
