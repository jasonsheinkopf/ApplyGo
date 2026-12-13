---
id: applygo.company-discovery
version: 3
requires: [applygo.shared, applygo.historical-discovery]
parameter: person_id
---

# Company-universe discovery worker

Question answered: **How should ApplyGo expand a person's durable employer universe and turn bulk company sources into useful searchable official sources?**

An optional discovery routine runs this worker, and an assistant runs it when the person asks to widen the set of employers their search covers.

This is a coverage worker, not the apply-now production search.

## Core operating rule

**Operate bulk discovery as an assembly line whose outcome target is useful promoted companies, not exhaustion of the source document.**

A scheduled invocation has a target wall-clock work budget of approximately **10 minutes**. Use the database clock (`now()`/`clock_timestamp()`) or equivalent available current-time source to establish the run start and periodically check elapsed time. This is a work target, not a hard platform execution guarantee.

The per-person target is up to **5 genuinely new credible companies promoted to active watch/source coverage**. Quality wins over quota.

## Bulk-source assembly-line rule

Bulk sources may be PDFs, conference/exhibitor lists, accelerator cohorts, VC portfolios, directories, spreadsheets, webpages, or other large company universes. They are durable feeders, not tasks that must be finished in one run.

Use this loop:

1. **Consume existing investigation inventory first when it is already sufficient.** If `career.company_investigation_queue` contains enough useful queued names to pursue the 5-company outcome, do not ingest more bulk pages merely because an unfinished source exists.
2. **Refill with one meaningful bounded chunk when supply is low.** Read the next chunk of the highest-priority queued/processing `career.company_bulk_source`. For PDFs, continue sequentially from `next_page` for a bounded page chunk (default `pages_per_run`, commonly about 5 pages), extract company names, normalize/deduplicate them, enqueue unseen names into `career.company_investigation_queue`, and advance source cursor/counters. Never restart at page 1 unless explicitly reset.
3. **Switch immediately from extraction to qualification.** Work queued company names in priority/discovered order. Determine what each company actually does, whether it has a relevant U.S./allowed-region hiring footprint, and whether it is plausible for the current person's canonical strategy.
4. **Reject quickly when clearly irrelevant.** Persist the rejection reason so the same name is not repeatedly researched.
5. **Promote evidence-backed companies.** Persist `career.company` / `career.person_company_watch`, resolve official careers/ATS source where possible, and classify A/B/C. Never invent an ATS tenant.
6. **Initial baseline is mandatory.** Whenever a previously unmonitored company gains an active deterministic `career.company_job_source`, immediately perform a one-time **30-day live-job backfill** for that person. Preserve authoritative original posting dates; never relabel old roles as fresh. Exceptional older-live rescue remains separate.
7. **Count successful promotions toward the target of 5.** If a chunk yields only 3 credible promotions and useful execution capacity remains, return to the bulk source for another bounded refill, then qualify again. If enough queued names remain, stay in qualification instead of ingesting more.
8. **Never spend the whole run merely extracting an enormous source.** A 1,000-page PDF should advance incrementally across runs while qualification/promotion continues every run.

Conceptually: **QUALIFY EXISTING INVENTORY -> REFILL IF NEEDED -> QUALIFY -> PROMOTE/BACKFILL -> COUNT TOWARD 5 -> REFILL AGAIN ONLY IF NEEDED.**

## Qualification and classification

For each queued or newly generated candidate:

1. Reality-check that the company is real.
2. Verify a relevant U.S./allowed-region presence or plausible hiring footprint.
3. Inspect enough current or historical role evidence to classify it as:
   - **A** — strong durable watch addition;
   - **B** — real/plausible but source or role evidence is incomplete;
   - **C** — reject after validation.
4. Persist A-stage company watches with concise provenance.
5. Preserve B-stage companies as unresolved queue work rather than silently dropping them.

Historical roles from any year may be used as learning evidence. Preserve their real dates and never present them as current unless they independently pass production freshness and hard policy.

Only after useful bulk/investigation inventory has been consumed should broad ideation generate additional previously unwatched candidates from other discovery channels.

## Source / ATS resolution

Before attempting source resolution:

1. Read active `career.ats_resolution_knowledge` rows relevant to the suspected provider/site pattern.
2. Read existing `career.ats_provider` capabilities and known `career.company_job_source` patterns.
3. Check prior `career.worker_issue_attempt` history for the company/source issue so failed approaches are not repeated blindly.

When a source is resolved, persist and re-read `career.company_job_source` so normal hydration/search can use it, then run the mandatory one-time 30-day baseline backfill if this is a newly monitored source.

When source resolution remains genuinely incomplete, create/update one idempotent queue item in `career.worker_issue` using a stable fingerprint such as `ats_resolution:<company_id>` with `entity_type='company'` and `entity_key=<company_id>`. Record material attempts in `career.worker_issue_attempt`.

Do not discard a real company just because its ATS is difficult to resolve.

### A verified absence of a dedicated ATS is a resolved source state

After bounded targeted investigation, if no dedicated employer-controlled careers/ATS board can be verified:

1. Do not invent a provider or tenant.
2. Persist `career.company_job_source` with `provider_key='official_site'`, an employer-controlled URL, `retrieval_mode='web_discovery'`, a stable company-specific source slug, and metadata documenting `dedicated_careers_source_found=false`, evidence, and `verified_at`.
3. Re-read the source and treat source resolution as complete.
4. Resolve the ATS/source issue rather than retrying it forever.
5. If company relevance remains uncertain, narrow the remaining work to `company_qualification`.
6. Any job recommendation still requires employer-controlled verification.

## ATS-resolution learning loop

`career.ats_resolution_knowledge` is the shared operational knowledge base for reusable source-resolution techniques.

Every source-resolution worker must read it first, reuse verified patterns, and add/update a row only when a technique is generally reusable. Company-specific facts belong in `career.company_job_source` or the company queue item.

## Worker issue queue contract

Any durable blocker discovered during company/source work should be written or updated in `career.worker_issue` with a stable fingerprint, and material attempts should be recorded in `career.worker_issue_attempt`.

If canonical runtime state is completely unavailable, return a structured control/queue failure rather than pretending persistence occurred.

## Persistence and safety

- GitHub `playbooks/` is the version-controlled instruction source.
- `career.agent_playbook` in the canonical runtime database is the runtime mirror scheduled workers load.
- Shared employer/source facts stay global; person relevance stays in `career.person_company_watch`.
- Do not change hard user policy.
- Do not touch scheduled-task lifecycle state, in any assistant.
- Retries and writes must follow `applygo.shared` idempotency rules.

## End-of-run report

Report at minimum:

- bulk-source chunks/pages processed and cursor progress;
- investigation-queue entries investigated/promoted/rejected;
- A/B/C classification counts;
- new watch additions and watchlist total;
- official careers pages / deterministic ATS / intentional web-discovery fallbacks resolved;
- one-time 30-day initial backfills triggered and resulting eligible roles;
- ATS-resolution queue items created/advanced/resolved;
- reusable ATS-resolution knowledge added/updated;
- exact remaining bottleneck;
- whether the run stopped because the 5-company outcome was reached, useful inventory was exhausted, or a connector/platform limit forced it to stop.

