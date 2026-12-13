# Hard filters before saving

Question answered: **Which jobs does ApplyGo reject before it saves them, on what evidence, and how can each rejection be checked afterwards?**

When ApplyGo reads an employer's job board, three fixed rules can reject a posting before a job row is created for the person and before any model reads it: the posting is older than the person's age limit, its title fails the person's title rules, or it sits in a country the board is not watched for. Each rejection is written to an audit ledger with the evidence that decided it. A rule rejects only on clear, structured evidence from the provider; anything missing or ambiguous is saved and reviewed as usual.

Back to the [architecture overview](overview.md). Why the design looks like this: [design decision 3](design-decisions.md#3-hard-filters-run-before-a-job-is-saved). The tool that runs these rules is `ingest_ats_sources` ([ApplyGo MCP tools](../automation/applygo-mcp.md)).

```mermaid
flowchart TD
  F["Posting fetched from a job board"] --> M{"Already known for this person?"}
  M -->|yes| E["Existing path: unchanged, changed or excluded"]
  M -->|no| G1{"Reliable date, older than the limit?"}
  G1 -->|yes| L[("Ledger row")]
  G1 -->|"no or unknown"| G2{"All listed countries known, none included?"}
  G2 -->|yes| L
  G2 -->|"no or unknown"| G3{"Title fails an enforced title rule?"}
  G3 -->|yes| L
  G3 -->|no| S["Saved as a candidate for review"]
  L -.->|"ledger write failed"| S
```

## Terms

| Term | Meaning |
| --- | --- |
| Gate | One fixed rule that can reject a posting before it is saved. |
| Ledger | The table `career.search_prefilter_decision`: one row per rejected posting. |
| Receipt | The per-source result of one `ingest_ats_sources` call, with counts for every posting it observed. |
| Canonical match | The posting matches a job row the person already has, found by the database's identity function. |
| Persist-then-review | The default path: save the posting as an unrated candidate (status `shadow_candidate`) and let the review decide. |
| Shared snapshot | The posting's row in `career.ats_job_snapshot`, the provider data shared by everyone on the installation. |

## Why filter before saving

Without these gates, every posting on a watched board becomes a job row for the person, waits in the review queue and is screened. Most of those postings can never match. Rejecting them first keeps the person's job table and the review queue to postings that might matter.

The cost of a wrong rejection is high, because a rejected posting never reaches a reviewer. So the gates are narrow, and every doubt falls back to persist-then-review.

## What happens to one posting

`persistIngestion` in [`ats-ingestion.ts`](../../neon/functions/src/applygo-mcp/ats-ingestion.ts) handles each source in pages of 100 postings, inside one database transaction for the whole call:

1. **Match.** The database computes each posting's identity and looks for a canonical match.
2. **Protect existing jobs.** A posting with a canonical match never meets a gate. Its applied, excluded, reviewed or reposted state follows the existing classification.
3. **Evaluate the gates** on each new posting, in this order: freshness, source country, title rules. The first gate that rejects wins.
4. **Skip known rejections.** A posting version already rejected for this person under the same policy is counted as `prefiltered_known_count` and not written again.
5. **Write the evidence.** For the rest, the server upserts the shared snapshot and inserts one ledger row per posting, inside a savepoint.
6. **Save the survivors** as candidates for review.
7. **Check the counts.** The receipt must account for every observed posting ([Counts](#counts-and-the-conservation-rule)). If it does not, the whole call aborts and nothing is written.

## Eligible gates

A rule may reject before saving only when all of these hold:

1. It is an explicit policy that a person set (or, for the country filter, explicit configuration of one board). It is never a search heuristic or an optimizer guess.
2. The evidence is structured data from the provider, normalized by code with no model judgment.
3. A versioned, deterministic function produces the verdict, so the same input always gives the same result.
4. The ledger row records the policy that decided it, as a fingerprint (a SHA-256 hash of the rule's settings).
5. Identity, evidence, decision and reason can be audited without a job row.
6. Unknown evidence saves the posting for review. It never rejects.

| Kind of rule | Rejects before saving? | Why |
| --- | --- | --- |
| Posting age | Yes: [freshness](#freshness-prefilter_freshness_v1) | A provider publication date marked high confidence is authoritative. |
| Title | Yes, when the person turns enforcement on: [listing prefilter](#listing-prefilter-listing_prefilter_v1) | The patterns are the person's own explicit policy, matched against the provider's title. |
| Country | Yes, per board, where the provider publishes a structured country: [source country](#source-country-filter-source_country_v1) | A structured country code is not free text. |
| Free-text location | No (reported only) | "Remote", a city name or a multi-location string cannot be resolved safely by a pattern. |
| Pay, work mode | No | Providers publish these too inconsistently. |
| Role fit, seniority read from the description | No | These need judgment, which belongs to the review. |
| Already applied, excluded, duplicate | Not a gate | The identity match in step 2 handles these. No gate can override it. |

## The three gates

### Freshness (`prefilter_freshness_v1`)

Rejects a new posting whose publication date is reliable and older than the person's limit.

- **Evidence.** The posting's `source_posted_at` with `source_posted_at_confidence` of `high`. A missing, unparseable or lower-confidence date is unknown, and the posting is saved. The time ApplyGo first saw the posting and the provider's update time are never used.
- **Verdict.** `freshnessVerdict` returns stale when the date is more than `freshness_days` before the run's clock. Exactly the limit is not stale. A date with no time of day (for example Workday's `startDate`) gets two extra days, because midnight UTC can be most of a day earlier than the employer's local date.
- **Policy.** The gate is on when the person's active `job_search_profile` has `source_policy.prefilter_freshness` set to `true` and a `freshness_days` between 1 and 3650.
- **Frozen per run.** `start_search_run` copies the policy, its fingerprint and the run's `started_at` into `search_run.summary.prefilter_policy`. Every posting in the run is measured against that one clock, so a long run does not judge the first and last board differently. A caller cannot supply this block.
- **Checked again at every call.** The gate stays active only while the current profile still matches the frozen fingerprint. If the person turns the flag off or changes the limit mid-run, the next call returns to persist-then-review.
- **Ledger.** Reason `freshness_cap_exceeded_v1`. Evidence: the publication date and its precision, the grace days, the limit, the frozen clock and the age in days.

No MCP tool changes `prefilter_freshness`, because it is hard policy. The installation's administrator sets it on the profile row with the person's approval ([ApplyGo MCP tools](../automation/applygo-mcp.md)).

<a id="listing-prefilter-shadow-evaluation-listing_prefilter_v1"></a>

### Listing prefilter (`listing_prefilter_v1`)

A per-person rule over the title and location that every board listing carries. The person changes it with the tool `update_listing_prefilter` ([reference](../automation/applygo-mcp.md#listing-prefilter-update_listing_prefilter)); the code is [`listing-prefilter.mjs`](../../neon/functions/src/applygo-mcp/listing-prefilter.mjs).

The rule has four lists of case-insensitive regular expressions:

| List | Effect on a new posting |
| --- | --- |
| `title_include` | When the list is not empty, a title that matches none of it fails. |
| `title_exclude` | A title that matches any pattern fails. |
| `title_keep` | A title that matches passes both title rules. This protects a hybrid title such as "Manufacturing AI Engineer" from a broad exclude word such as "manufacturing". |
| `location_include` | A non-blank location that matches none of it fails. A blank location always passes. |

It runs in one of two modes:

| Mode | What it does |
| --- | --- |
| `report` (shadow) | Rejects nothing. Each posting is saved as before. The receipt's `listing_prefilter` block counts `evaluated`, `would_reject` and `by_reason`, and each would-be rejection is marked on its job row (`description_snapshot._listing_prefilter`). Comparing those marks with later review outcomes shows how often the rule would have been wrong. |
| `enforce` | Rejects a new posting on the **title rules only**, with reason `listing_title_not_included_v1` or `listing_title_excluded_v1`. The location rule keeps reporting and never rejects. |

Start in `report` mode, read a few runs of receipts, then switch to `enforce` when the would-reject list holds nothing you wanted.

Unlike freshness, this policy is read from the active profile at every call and is not frozen with the run, so a change applies from the next call. The fingerprint covers the mode and the three title lists. Ledger evidence holds the title, location and verdict that were read, never the person's patterns.

### Source country filter (`source_country_v1`)

An opt-in filter on one board, for boards that list many postings in countries nobody watching them can take.

- **Configuration.** `company_job_source.query_defaults.country_include`, a list of English country names or ISO 3166-1 alpha-2 codes. [`source-country.mjs`](../../neon/functions/src/applygo-mcp/source-country.mjs) resolves each entry to a code. An empty list, or any entry that is not a recognizable country, turns the filter off for that board and records the reason on the receipt.
- **Scope.** It is configuration of a shared board, not a person's preference. It narrows what that board contributes for everyone who watches it, and it holds no personal data.
- **Evidence.** The structured countries the adapter publishes as `source_countries`. Today only the Ashby adapter does (`address.postalAddress.addressCountry`, plus each secondary location). For any other provider the filter is inactive (`adapter_has_no_structured_country`). Free-text location is never read.
- **Verdict.** Reject only when every structured country resolves to a code and none is on the list.
- **Unknown keeps the posting.** No structured country, a value that is not a country (some boards use "Global"), or a multi-location posting with any included country. A remote posting is judged by its structured country like any other; remote without one is unknown.
- **Ledger.** Reason `source_country_not_included_v1`, no profile version, and a fingerprint over the source ID and the resolved codes.

The list is read at every call. Only new postings are evaluated: turning the filter on never rewrites or re-queues an existing job, and removing the key returns the board to persist-then-review on the next call.

## The ledger

`career.search_prefilter_decision` ([migration 008](../../neon/migrations/008_search_prefilter_decision.sql)) holds one row per rejected posting version.

| Column | Holds |
| --- | --- |
| `run_id`, `person_id`, `job_source_id`, `request_id` | The run, person, board and tool call that made the decision. |
| `external_job_id`, `job_identity_key`, `content_hash` | The provider's ID, the computed identity and a hash of the posting's content. |
| `ats_job_snapshot_id` | The shared snapshot that holds the provider data. |
| `reason_code`, `gate_version` | The versioned reason and the gate that decided. |
| `evidence` | The normalized fields the gate read. |
| `profile_version`, `policy_fingerprint` | The policy that was in force. |
| `evaluated_at` | When the decision was made. |

- A row never stores a description, a raw provider payload or private profile content.
- Rows are immutable: a trigger refuses any update except clearing the snapshot reference when the shared snapshot is deleted.
- The unique key is `(run_id, job_source_id, external_job_id, content_hash)`. A changed posting has a new content hash and is evaluated again.
- The table has row-level security on and access revoked from `PUBLIC`, like every table in the `career` schema.

## Counts and the conservation rule

Every posting a source returns lands in exactly one bucket of its receipt:

| Receipt field | Meaning |
| --- | --- |
| `observed_count` | Postings the provider returned. |
| `persisted_candidate_count` | Saved for review (`new + changed + pending`). |
| `prefilter_rejected_count` | Rejected by a gate in this call, with `prefilter_rejected_by_reason`. |
| `prefiltered_known_count` | Already rejected at this exact version; nothing written. |
| `known_unchanged` | Matches an existing job with no material change. |
| `excluded` | Matches a job the person already applied to or excluded. |

The server checks this equation before it commits, for each source and each slice of a large board:

```text
observed_count = persisted_candidate_count + prefilter_rejected_count
               + prefiltered_known_count + known_unchanged + excluded
```

A receipt that does not balance aborts the call with `ingestion_conservation_violated`, and the request can be retried.

The run's funnel must agree with the ledger. `complete_search_run` refuses to complete a run unless:

- the ledger holds one row for every rejection the receipts counted (`prefilter_ledger_mismatch` otherwise);
- the RETRIEVED stage covers the saved candidates plus the rejections;
- the HARD FILTER stage lists the rejections under their real reason codes (`prefilter_rejections_missing_from_hard_filter` otherwise).

`get_run_ingestion` returns the totals, the frozen policy and a sample of up to 20 ledger rows. Its `candidate_count` still means saved, reviewable jobs; rejections are reported separately and never mixed into it.

## When something fails

| Situation | Result |
| --- | --- |
| The date, country or title evidence is missing or ambiguous | The posting is saved for review. |
| The frozen policy is missing, altered or no longer matches the profile | The freshness gate is inactive for that call; the receipt's `prefilter.reason` says why. |
| The shared snapshot or a ledger row cannot be written | The savepoint rolls back and those postings are saved as ordinary candidates. The receipt counts them in `prefilter_fallback_count` with `prefilter_fallback_error`. |
| The source itself failed | Its coverage is unknown. A failed source publishes no rejections and no candidates. |
| The same request is retried | The stored receipt is returned. Nothing is evaluated or written twice. |
| A posting was rejected earlier and appears again unchanged | It is counted as `prefiltered_known_count`. For a board read listing-first, the server recognizes it from the listing and does not fetch its body again. |

A posting is never dropped because its audit evidence could not be written.

## Turning a gate on and off

| Gate | Where the setting lives | Who changes it | Takes effect |
| --- | --- | --- | --- |
| Freshness | `job_search_profile.source_policy.prefilter_freshness` and `freshness_days` | The administrator, with the person's approval | On: the next new run. Off or changed: the next call. |
| Listing prefilter | `job_search_profile.source_policy.listing_prefilter` | The person, through `update_listing_prefilter` (owner-only, audited) | The next call. |
| Source country | `company_job_source.query_defaults.country_include` | The administrator, on the board's row | The next call. |

All three are off until someone sets them; deploying the code turns nothing on. Turning a gate off never brings back postings it already rejected: they stay in the ledger and the shared snapshot, with no job row. A posting whose content later changes is evaluated again.

Receipts from before these gates existed carry the contract `ats_ingest_v1` and no rejection buckets. Readers accept both shapes and treat the old one as zero rejections.

## Related screening after saving

The [parallel sweep](../automation/parallel-sweep.md) applies the same freshness verdict to candidates that are already saved, and records each match as a HARD FILTER rejection through `review_candidates_batch`. That path updates a job row; the gates on this page prevent the row from existing.

## How it is tested

- Unit tests beside the code cover each verdict function and the ingestion paths: `listing-prefilter.test.mjs`, `source-country.test.mjs` and `service.test.mjs` in [`neon/functions/src/applygo-mcp/`](../../neon/functions/src/applygo-mcp/).
- The [whole-pipeline verification](../troubleshooting/pipeline-verification.md) builds a throwaway database, runs a sweep against fixture boards and checks the ledger, the receipts and the conservation rule.

## Trade-offs

- **No second opinion.** A rejected posting has no job row and is never reviewed. This is the reason for the strict evidence rules and for `report` mode.
- **More moving parts.** The ledger, the receipt contract, the fallback path and the re-observation rule exist only to make rejections auditable. A count-only receipt would be smaller but could not explain why one particular posting was rejected.
- **Shared data is kept.** The shared snapshot of a rejected posting stays, so the provider data behind a decision can be read later.
- **Location still costs review time.** Because free-text location never rejects, postings in the wrong place are saved and screened unless the board publishes a structured country.
