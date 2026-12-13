---
id: applygo.lane-engineering-company-discovery
version: 1
requires: [applygo.shared, applygo.company-discovery, applygo.lane-ats-resolution]
parameter: person_id
---

# Lane: Engineering-Company-First Discovery

Question answered: **Which established engineering employers (manufacturers, OEMs, suppliers, device makers, engineering-software vendors) hire for this person's hybrid AI-plus-engineering roles, and how does ApplyGo cover their often very large job boards?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

This is a variant of [Company Discovery](lane-company-discovery.md) for people whose canonical role families sit at the intersection of physical engineering, applied AI and customer-facing technical work. The startup- and FDE-oriented discovery lanes stay unchanged; this lane adds a company-first pass over established engineering employers, whose roles are rarely titled "Forward Deployed Engineer" and are easy to miss with title-first search. Shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md).

Run it only when the person's canonical `search_strategy` or role families name engineering domains (for example automotive, industrial automation, aerospace, medical devices, engineering software or manufacturing AI). Never infer that from this repository.

## Pick this run's slice

**Segment** = `UTC day of month mod 6`:

0. Automotive OEMs, suppliers and vehicle R&D centers
1. Industrial automation, test and measurement, building systems
2. Aerospace, defense and advanced manufacturing
3. Medical devices and physical-product makers using AI
4. Engineering software: AI for CAD, simulation, design, manufacturing and digital twins
5. Small and midsize industrial companies adopting AI (industrial data, inspection, digital manufacturing)

**Region order** comes from the person's canonical `geography.preferred` list, then `geography.allowed`. Work the first preferred region until it yields nothing new, then move down the list. Do not treat a preferred region as the only allowed one.

## Do

1. Load canonical policy (`get_state`, `get_search_preferences`). Location, seniority, experience and compensation rules decide what "fits"; this lane never changes them.
2. List employers for the slice that have engineering, R&D, plant or field sites in the preferred region. Company sites, trade-show exhibitor lists, industry association directories and regional manufacturing lists are good sources. Dedupe with `get_company_context` (compare names without punctuation or suffixes such as Inc. and Corporation; pass the existing `normalized_name` when you reuse a company) and `get_sources`.
3. Qualify each employer the same way as Company Discovery, but judge by work content rather than exact titles. Hybrid roles to look for: applied AI/ML engineering in an engineering or manufacturing setting, AI applications engineer, AI solutions engineer or architect, technical solutions or customer engineer, forward-deployed engineer, AI implementation or integration engineer, manufacturing or industrial AI engineer, digital transformation engineer, AI product engineer, and other roles that connect engineering teams, customers and AI systems.
4. Promote qualified employers with `upsert_company_watch` (`discovered_via='lane_engineering_company_first'`, metadata `lane`, `segment`, `region`). For an employer already watched, pass only `metadata` and `priority`: `reason` and `discovered_via` overwrite the old values.
5. Resolve the official board ([lane-ats-resolution.md](lane-ats-resolution.md)). Verify a supported public board returns postings before saving it with `upsert_company_job_source` (`retrieval_mode='public_api'`).
   - **Workday:** the `tenant_key` is `<tenant>.<wdN>/<site>`; a key without the `wdN` host cannot be read and stays on the manual lane. Boards at or above 2,000 postings are refused as truncated, and big boards are slow to hydrate, so scope them with `query_defaults.applied_facets`. `node scripts/operator/workday-facets.mjs <tenant>.<wdN>/<site>` reads the board's own facet tree and prints a verified `applied_facets` object for the `california-us-remote` preset plus both totals. Use a preset that matches the person's canonical geography, and record the faceted and unfaceted totals in source metadata.
   - **SmartRecruiters:** check `query_defaults` scope. A city filter hides other allowed cities; prefer a region filter that matches the allowed geography.
   - **Unsupported providers** (custom sites, Avature, Phenom, Oracle, SuccessFactors, iCIMS, and so on): `enqueue_worker_issue` with `issue_type='ats_resolution'` and fingerprint `ats_resolution:<person_id>:<company_id>`, unless the company already has an official source.
6. When a reusable technique is confirmed (for example a facet scoping pattern), save it with `upsert_ats_knowledge`.

Aim for up to 10 promoted employers per run.

## Screening guidance for reviewers

This lane widens which titles reach review; it does not relax hard policy. When reviewing postings from these employers:

- Keep titles that pair an AI, ML, Python, data or digital-twin signal with an engineering, manufacturing or industrial context, and customer-facing implementation, integration or digital-transformation titles, even when the title also contains "mechanical", "manufacturing" or "industrial".
- Light-screen out conventional mechanical design, CAD drafting, PLC or controls programming, process, quality and manufacturing engineering without an AI or software core, technician, sales-only and generic IT administration roles.
- Do not require a specific degree when the posting accepts comparable experience.
- A listing prefilter that excludes broad words such as "manufacturing" should carry a `title_keep` list for these hybrid patterns (see [applygo-mcp.md](../../docs/automation/applygo-mcp.md)).

## Report

Segment and region worked, sources read, employers considered, promoted, boards saved (with faceted totals for Workday), `ats_resolution` issues queued, knowledge entries added.
