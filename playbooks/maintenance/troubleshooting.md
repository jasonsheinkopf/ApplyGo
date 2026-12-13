---
id: applygo.troubleshooting
version: 1
requires: [applygo.shared]
---

# Troubleshoot ApplyGo from evidence

This playbook diagnoses an installation or runtime failure from evidence, one layer at a time. An assistant runs it when the person reports that something is not working, or when a routine keeps failing.

Diagnose the narrowest failing layer before changing architecture.

## Order of checks

1. **Identity/configuration** — correct `{person_id}`, active workspace/profile/strategy, no accidental cross-person lookup.
2. **Database** — expected tables/functions/views exist; migrations are current; RLS and privileges match documented boundaries.
3. **ATS registry** — provider capability and company tenant/source metadata are valid.
4. **Hydrator deployment** — the function's source/version exists and required environment variables are available.
5. **Cron** — exactly one active hydrator schedule trigger, hourly at minute :17 UTC (`TRIGGER_CRON` in `neon/functions/deploy.mjs`); recent invocations exist.
6. **Hydration telemetry** — recent `ats_hydration_run` and source results; distinguish timeout/parser/source error from legitimate zero postings.
7. **Cache** — expected `ats_job_snapshot` rows are active and recently observed.
8. **Production search** — method and funnel telemetry show where candidates disappeared; completed runs satisfy the deep-review observability contract.
9. **Optimizer** — inherited investigation, changes, gaps, and claimed writes are actually persisted.
10. **Artifacts/connectors** — Drive/Gmail routes are resolved from the active person's workspace; connector failures are not confused with database failures.

Use `neon/validation/health.sql` against the canonical runtime database as the baseline database check. Report each conclusion as observed/verified, inferred, or unresolved. Do not “fix” a failure by weakening security, freshness, or hard user policy.

