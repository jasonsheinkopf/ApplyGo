---
id: applygo.lane-company-discovery
version: 3
requires: [applygo.shared, applygo.company-discovery]
parameter: person_id
---

# Lane: Company Discovery

Question answered: **Which previously unwatched employers should this person's search cover, and how does a recurring agent find different ones every hour?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

Overview and shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md). Qualification, A/B/C classification and promotion rules come from [company-discovery.md](company-discovery.md); this lane only fixes where to look and how much to do.

## Pick this run's slice

Use the UTC clock at the start of the run.

- **Sector** = `floor(UTC hour / 2) mod S` over the person's sector list `<your sectors>` (`S` sectors: the industries that hire the person's role families). No profile field holds this list yet; until one does, derive it at the start of the run from `profile.role_families` and their `notes` and name the sectors you used in the report. This lane runs on even UTC hours in the shared Discovery slot, so halving the hour still reaches every sector.
- **Source type** = `UTC day of month mod 4`:
  0. Trade-show exhibitor lists (for example Automate, MD&M West, CES, Embedded World, SEMICON West, Sensors Converge, Xponential, RoboBusiness)
  1. Conference sponsors and exhibitors (for example ICRA, RSS, CVPR, NeurIPS, The AI Conference, robotics and medical-device summits)
  2. Venture and accelerator portfolios (for example Y Combinator, Eclipse, Lux, a16z American Dynamism, Costanoa, sector-specific funds)
  3. Curated lists and associations (for example AI 50-style lists, industry association member directories, and startup lists for the regions in `profile.geography`)

If the chosen source type is exhausted for the sector, take the next source type in order.

For a person whose canonical strategy targets engineering domains, [lane-engineering-company-discovery.md](lane-engineering-company-discovery.md) is an alternative slice for this run: established engineering employers first, by preferred region, with Workday facet scoping for large boards.

## Do

1. Load canonical policy (`get_state`, `get_search_preferences`). Location (`profile.geography`, `profile.work_mode`), seniority (`profile.experience_filters`) and role families (`profile.role_families`) decide what "fits".
2. From one or two concrete sources for this slice, list candidate employers. Skip any already present in `get_company_context` (normalized name) or `get_sources`.
3. Qualify each candidate: real current hiring in a location `profile.geography` and `profile.work_mode` allow, and plausible roles in the person's role families at a level within `profile.experience_filters`. Reject quickly and move on when it clearly does not fit.
4. Promote up to **10** qualified employers per run: `upsert_company_watch` with `discovered_via='lane_company_discovery'` and a reason naming the sector and source.
5. For each promoted employer, call `resolve_company_ats` (`company_id` from the watch result, `request_id` `lane:company-discovery:<YYYYMMDDHH>:<company_id>`, and `candidate_urls` with any board URL you saw on the employer's own pages). It verifies the board live, searches with Parallel Search when needed, checks employer identity and saves a verified `public_api` source ([applygo-mcp.md](../../docs/automation/applygo-mcp.md#ats-board-resolution)). Never save a `public_api` source yourself or guess a tenant.
6. When it returns `verified: false`, queue the employer: `enqueue_worker_issue` with `issue_type='ats_resolution'`, fingerprint `ats_resolution:<person_id>:<company_id>`, `source_worker='lane_company_discovery'`, and evidence (careers URL, suspected provider).

## Report

Sector and source type used, sources read, candidates considered, employers promoted, boards saved, issues queued.
