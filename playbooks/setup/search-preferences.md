---
id: applygo.search-preferences
version: 3
requires: [applygo.shared]
---

# Establish job-search policy

This playbook records a person's hard search policy (pay, geography, seniority, exclusions) and keeps it separate from the adaptive strategy that may evolve from evidence. The person's assistant runs it in conversation during onboarding, and again whenever the person changes a requirement.

Do this once the Career Intelligence profile is developed enough to form evidence-backed targeting hypotheses. Preferences may be captured earlier whenever the user naturally states them; do not make the user repeat them later just because the formal search-policy stage has started.

## ApplyGo owns the taxonomy work

The candidate is not expected to know exact US job titles, adjacent role names, or employer taxonomy.

- Infer provisional role families from the person's evidence and stated direction.
- Explain them in plain language and show concrete title/job examples.
- Ask for reactions rather than asking the user to invent titles.
- Mark unvalidated role families as provisional.
- Persist a role family as a strong preference only after the user's reaction supports it.

## Collect hard user policy

Clarify and persist:

- role families and capability-based adjacent roles;
- industries or domains that are required, preferred, disliked, or excluded;
- company types that are required, preferred, disliked, or excluded;
- geography and legal/work-authorization constraints;
- remote/hybrid/onsite preferences and commute/relocation boundaries;
- compensation floor/target and acceptable compensation ambiguity;
- seniority/years-of-experience constraints;
- explicit negative filters;
- target companies or company types;
- freshness policy for routine discovery.

Store durable policy in `career.job_search_profile`.

## Hard exclusion vs. ranking preference

Do not collapse every dislike into a hard filter.

Examples:

- “Absolutely not / never / exclude” -> hard negative filter.
- “I would rather not, but show me if it is interesting” -> keep eligible and rank lower.
- “I prefer X” -> ranking preference, not an exclusion of non-X roles.
- “Nice to have” -> positive ranking signal only.

Preserve these distinctions explicitly so the optimizer does not over-filter.

## Separate policy from adaptive strategy

**Hard user policy** answers “what is acceptable to this person?” The optimizer may not silently change it.

**Adaptive search strategy** answers “how should ApplyGo find and rank acceptable opportunities?” It lives in `career.search_strategy` and may evolve from evidence.

Examples of adaptive state: title synonyms, role-family query variants, source priorities, company watch priorities, ranking heuristics, screen thresholds, deep-review allocation, and ATS coverage.

## Confirm with examples, not abstractions

When a policy dimension is unclear, prefer showing two or three concrete examples and asking which feels closer. This is especially important for role titles, seniority, employer types, and ambiguous work-mode boundaries.

Do not repeatedly ask a user to restate information already persisted. At a return visit, summarize the current policy and ask only about material gaps or contradictions.

## Completion gate

Before proposing scheduled automation, verify that:

- the profile is active enough for initial search;
- hard constraints are explicit enough to filter jobs safely;
- soft preferences remain rankable rather than being accidentally converted to exclusions;
- work authorization/legal constraints required for the target geography are known;
- obvious contradictions have been resolved or are explicitly blocked;
- provisional role families are clearly labeled if not yet validated.

Summarize the policy back to the user before activation, including what ApplyGo will prioritize, what it will still show at lower priority, and what it will exclude entirely.

## Runtime preference changes

Before reviewing jobs, call the canonical ApplyGo MCP `get_search_preferences(person_id)` and use its current profile version. Do not rely on a remembered chat instruction when the canonical preference differs or the read fails.

When the owner explicitly changes target role families or stretch lanes, use `update_search_preferences` with:

- `mode: "merge"` to add or update named families while keeping the rest, or the default `mode: "replace"` with the complete intended `role_families` list;
- family objects `{name, notes, priority}` when notes or priority matter (a name that matches a stored family keeps its stored notes and priority unless the object sets them);
- the complete ranked `role_exceptions` list (required for replace; omit it in merge to keep the stored list);
- a stable `request_id` for safe replay;
- `requested_by` and a concise `rationale` for the audit trail.

Read back `get_search_preferences` before applying the change to reviews or future runs. Stretch exceptions broaden ranking consideration only. They do not weaken hard exclusions such as a 6+ years experience requirement, legal/work-authorization constraints, geography, compensation, explicit negative filters, or already-applied/excluded state.

A hard-policy change requires a separate explicit owner decision. Two narrow hard-policy surfaces have owner-only tools: `update_hard_filters` for the salary gate (`compensation.range_max_min_usd`, targets and regional overrides) and `update_listing_prefilter` for the listing title/location rule. Use them only for an owner's explicit instruction, never on optimizer evidence. Experience, negative, geography, work-mode and freshness policy have no tool and stay outside agent writes. See [applygo-mcp.md](../../docs/automation/applygo-mcp.md#owner-preference-changes).

### Recommendation threshold and excluded employers

Ask the person how strong a fit a job must be before it is recommended to them, and whether a job published in the last few days may pass at a lower fit. Record their answer with `update_recommendation_policy` (`recommend_min_fit`, `fresh_recommend_min_fit`, `fresh_days`; owner only, with `requested_by` and `rationale`). When they have no view, set nothing: the default bar in [funnel-stage integrity](../search/funnel-stage-integrity.md) applies. Employers they never want to see go in the same call (`employer_exclusions: {add: [...]}`); they are stored as `employer exclusion:` entries in `negative_filters`. The pay floor stays in `compensation` (`update_hard_filters`). Read all of it back with `get_search_preferences` (`profile.recommendation_policy`, `profile.employer_exclusions`).

When the person's search is ready for the scheduled sweep, mark them with `update_installation_settings` (`scheduled_sweep: {"<person_id>": true}`). The sweep covers only people marked this way.

### Screening rules and discovery filters

The person's screening rules (the ordered pack the operator review scripts apply to saved jobs) and discovery filters (the patterns `startup-leads.mjs` keeps leads with) are stored on the same search profile. Read them with `get_screening_rules` and change them with `update_screening_rules`: send the whole pack or the whole filter object, with `requested_by` and a `rationale`. The rules mirror the hard policy above for speed; they never widen it. With no rules stored, nothing is screened out and every saved job goes to review. Build the first pack from the confirmed policy with the person, in the shape of `scripts/operator/fixtures/screening-rules.example.json`.
