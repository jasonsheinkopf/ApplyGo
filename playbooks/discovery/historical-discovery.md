---
id: applygo.historical-discovery
version: 2
requires: [applygo.shared]
parameter: person_id
---

# Historical job and company discovery

Question answered: **What real employers should ApplyGo add to the durable company universe for `{person_id}`, and what historical jobs/titles/work patterns make those employers worth inspecting?**

Production search, company discovery and the optimizer follow this playbook whenever they use older postings as learning evidence.

This lane is deliberately separate from production freshness. Historical roles may be months or years old. There is no hard year restriction for company discovery unless the person's active `career.search_strategy` explicitly imposes one.

## Primary design principle

**Discovery wide; qualification narrow.**

Do not require a company to already have a current high-fit opening before adding it to the discovery funnel. That creates a circular recall problem: ApplyGo only learns companies it already knows how to search.

The worker therefore uses a staged employer funnel:

1. **GENERATE** — produce a large set of previously unwatched candidate employers using many independent expansion channels.
2. **REALITY CHECK** — verify each candidate is a real organization and establish evidence of relevant U.S./allowed-region presence or plausible hiring footprint. Reject obvious noise/duplicates.
3. **SOURCE RESOLUTION** — identify the official careers page and, when possible, ATS provider/tenant or another deterministic official source. A company may remain a valid watch candidate even if source resolution is still pending.
4. **ROLE EVIDENCE** — inspect current or historical postings to determine whether the employer has hired work plausibly relevant to the person's validated or adjacent role families. Preserve true dates. Old/closed postings are valid evidence.
5. **CLASSIFY** — assign the company to one of:
   - **A: strong durable watch** — real company + relevant footprint + clear role/employer evidence;
   - **B: plausible / source-or-role evidence incomplete** — real and strategically plausible, worth revisiting;
   - **C: reject** — irrelevant, disallowed, duplicate, no credible footprint, or evidence contradicts the person's policy.
6. **HYDRATE / LEARN** — where a deterministic source is resolved, let normal ATS hydration/search consume it. Learn title, work-content, requirement, and employer-cluster patterns from the jobs found.
7. **GRAPH EXPAND** — use every strong company as a seed for competitors, affiliates, suppliers, customers, distributors, portfolio peers, neighboring subsidiaries, industry associations, and geographic clusters.

Do not collapse these stages into a single high-precision decision. A company can be real and worth tracking before ApplyGo has enough evidence to call it a strong fit.

## Purpose

Historical/company discovery should:

- rapidly expand the durable employer universe;
- find high-fit historical postings across validated and adjacent role families;
- discover unfamiliar titles whose work content matches the person's goals;
- resolve official employer/ATS sources and persist reusable company/source coverage;
- identify recurring requirements and compare them with canonical career evidence;
- create compounding graph-expansion seeds for later runs;
- present representative old jobs to the user for preference validation when useful.

A stale/closed role may be extremely valuable evidence even though it is not reportable as a current opportunity.

## Generation channels

Each run should deliberately use several different channels rather than repeatedly querying the same obvious employer list. Depending on the person, use combinations of:

- known high-fit employer competitors and peers;
- parent/subsidiary/affiliate networks;
- suppliers, customers, distributors, integrators, and ecosystem partners;
- industry and trade-association member directories;
- geographic business directories and local employer clusters;
- companies found through historical job postings;
- companies using role vocabulary discovered in prior runs;
- adjacent industries that employ the same work-content pattern;
- relevant foreign-headquartered companies with U.S. subsidiaries;
- employer lists from credible industry publications/directories;
- ATS tenant discovery and official career-site graph expansion.

Avoid spending an entire run polishing a handful of already-known companies while the employer universe is still small.

## Throughput and coverage targets

For an active broad-discovery worker, the default **attempted** target is approximately **50–100 previously unwatched real-company candidates per run** when evidence/search capacity permits. The target is intentionally about candidates investigated, not companies accepted.

A healthy run should normally produce a mix of A/B/C outcomes. Do not add filler merely to hit a quota, but do not use strict role-fit validation as an excuse to investigate only 10–20 companies.

Track at minimum:

- `unwatched_candidates_generated`;
- `real_companies_validated`;
- `rejected_noise_or_duplicates`;
- `official_careers_pages_resolved`;
- `deterministic_sources_resolved`;
- `strong_watch_additions` (A);
- `plausible_pending` (B);
- `rejected_after_validation` (C);
- `watchlist_total_after`;
- `new_graph_seeds` / major employer clusters explored.

The worker should report these numbers so slow discovery is visible immediately.

## Freshness boundary

Never weaken or overwrite the person's live production freshness policy. Historical examples must remain distinguishable from current recommendations.

When a historical role is persisted in `career.job_posting`:

- preserve authoritative `source_posted_at`/`posted_at` when known;
- preserve `discovered_at`, `first_seen_at`, and `last_seen_at` observation history;
- use `discovered_via='historical_discovery'` (or an equally explicit historical method identifier);
- do not fabricate a recent date;
- do not report it in the apply-now section unless it independently satisfies current production freshness and all other hard policy.

## Company persistence boundary

Shared `career.company` and `career.company_job_source` represent factual employer/source infrastructure. Person relevance belongs in `career.person_company_watch`.

- Deduplicate against the shared company registry before creating a company.
- Persist verified official careers/source metadata even if no current suitable opening exists.
- A strong watch addition should include concise provenance explaining why the company is worth durable inspection for this person.
- Plausible B-stage companies may be kept as investigation/search gaps or other reversible pending state instead of being promoted prematurely.
- Never encode person-specific preference as a global company fact.

## Selection of role evidence

Prefer work-content evidence over exact title matching. Search validated role families plus adjacent titles and responsibilities. Historical discovery may inspect jobs outside the current freshness window, but it must preserve hard-policy distinctions when judging whether an example represents desirable work.

The long-run learning targets are coverage goals, not per-run caps. A mature profile should accumulate many dozens of strong historical role examples and a broad employer universe; discovery should continue expanding until marginal new-company yield falls materially.

## User feedback loop

Whenever historical examples are shown, explicitly label them **Historical examples — learning only / may no longer be open** and ask which ones feel attractive or unattractive.

Treat explicit user reactions as high-value preference evidence:

- positive reactions may strengthen role-family/title/work-content/company-environment ranking signals;
- negative reactions may create or strengthen soft negatives, or hard exclusions only when the user explicitly states a hard rule;
- repeated requirements unsupported by canonical claims/skills create an evidence gap/question; never invent experience;
- persist resulting reversible strategy changes with `career.strategy_change` and update canonical profile/policy only when the user's statement actually changes policy.

One reaction should not silently rewrite unrelated hard constraints.

## Reporting contract

A broad-discovery report should distinguish:

1. **Company funnel throughput** — generated → reality-checked → source-resolved → A/B/C classifications.
2. **Strong watch additions** — credible new durable employers.
3. **Plausible pending companies** — real candidates that need source or role evidence.
4. **Historical role/title patterns** — learning-only evidence.
5. **Graph expansion** — which clusters/seeds were explored and what frontier comes next.
6. **Current apply-now jobs** — only if explicitly requested and only if they independently satisfy production freshness/policy.

Never imply an old role is still open merely because its historical posting was found.

