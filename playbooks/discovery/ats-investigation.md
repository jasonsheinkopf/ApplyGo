---
id: applygo.ats-investigation
version: 4
requires: [applygo.shared]
---

# Investigate employer ATS coverage

This playbook finds, verifies and repairs an employer's applicant-tracking system (ATS) job board, the source ApplyGo reads that employer's postings from. The Funnel Repair + ATS Health routine follows it on every run, and the discovery lanes follow it whenever they connect a board.

Use this workflow when discovering a new employer, repairing a source, or diagnosing hydration gaps.

## Read operational memory first

Before investigating a source:

1. Read active `career.ats_resolution_knowledge` relevant to the suspected provider/site pattern.
2. Read `career.ats_provider` capabilities and known endpoint/careers URL patterns.
3. Read existing `career.company_job_source` rows for the company.
4. If this investigation is tied to `career.worker_issue`, read prior `career.worker_issue_attempt` rows so failed approaches are not repeated blindly.

## Investigation flow

For a watched company, call `resolve_company_ats` first. It verifies recorded and supplied board URLs through the public APIs, searches with Parallel Search, and saves a `public_api` source only with employer identity evidence ([applygo-mcp.md](../../docs/automation/applygo-mcp.md#ats-board-resolution)). Continue with the steps below only when it returns `verified: false`, and start from its `candidates` and `reasons`.

1. Start from the employer's official careers site or official employer site.
2. Identify the underlying ATS/provider and tenant/company key from authoritative page/API evidence; do not guess from company name alone.
3. Check `career.ats_provider` capabilities before interpreting date fields or deciding a public adapter exists.
4. For providers with supported deterministic public endpoints, test the endpoint and pagination behavior. Verify at least one known posting when possible.
5. Upsert shared `career.company` and `career.company_job_source` only after provider/tenant evidence is sufficient. Person-specific strategic relevance belongs in `career.person_company_watch`.
6. Do not mark a source inactive merely because one request timed out or returned an error. Record failure telemetry and preserve prior cached jobs.
7. After adding/repairing a supported source, verify a later hydration source result and snapshots. Source metadata written to the DB is not proof that the hydrator can fetch it.
8. If the provider lacks a generic ApplyGo adapter but a verified employer-controlled careers board exists (for example Workday, iCIMS, Dayforce, UKG Pro, Oracle Recruiting Cloud, ApplicantPro, JazzHR, Jobvite, or PrevueAPS), persist the real provider/board as `retrieval_mode='official_page'`. A missing generic adapter is not a reason to invent a public API.
9. If bounded targeted investigation shows that the employer exposes **no dedicated public careers/ATS board**, persist an intentional `official_site` + `web_discovery` fallback as described below. That is a resolved source state, not an eternal ATS-resolution blocker.

## Verified no-ATS / no-public-board resolution

A real employer may not have a dedicated public ATS board. ApplyGo should remember that conclusion instead of repeatedly rediscovering the same absence.

After checking the official site, careers/navigation links, redirects, likely provider patterns, and targeted search evidence:

- Never fabricate a provider or tenant to make the company look deterministic.
- Persist `career.company_job_source` with `provider_key='official_site'`, an employer-controlled `public_jobs_url`, `retrieval_mode='web_discovery'`, and a stable company-specific tenant key.
- Store concise evidence in metadata, including `dedicated_careers_source_found=false` and `verified_at`.
- Re-read the row after writing it.
- Resolve the ATS/source issue once this fallback is verified.
- If the employer's strategic fit remains uncertain, create or narrow a separate `company_qualification` issue. Do not keep an ATS-resolution issue open merely to represent incomplete role-fit evidence.
- A future worker should reopen source investigation only when the fallback stops working or new evidence indicates a dedicated careers/ATS board now exists.

This distinction prevents repeated source work while preserving honest retrieval limits.

## Queue and attempt logging

For genuinely unresolved work, create/update a stable-fingerprint `career.worker_issue`, normally tied to the company/source. Record every material investigation in `career.worker_issue_attempt` with the approach, result, and evidence.

Resolve the issue after re-reading proof that one of these is true:

- the deterministic source works;
- a verified employer-controlled official-page source is persisted even though no generic adapter exists; or
- a justified `web_discovery` fallback is persisted because no dedicated public board could be verified.

Do not leave a source issue open simply because role qualification remains incomplete.

## Teach the next investigation

When an investigation reveals a **reusable** technique, add/update `career.ats_resolution_knowledge`:

- describe the provider/site pattern and the technique that worked;
- record concise evidence/examples;
- distinguish hypothesis/supported/verified confidence;
- track success/failure evidence over time;
- avoid storing company-specific facts as generic advice.

Examples of useful reusable knowledge include tenant extraction conventions, redirect/URL patterns, official-site clues that reveal a provider, company-specific Workday/Dayforce path structures that generalize to a class of sites, and ways to distinguish official boards from mirrors.

Company-specific provider/tenant/source facts belong in `career.company_job_source`; reusable resolution methods belong in `ats_resolution_knowledge`.

Provider-specific freshness semantics remain encoded in `career.ats_provider.capabilities` and documented under `docs/ats/`.

