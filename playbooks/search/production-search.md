---
id: applygo.production-search
version: 19
requires: [applygo.shared, applygo.source-coverage, applygo.historical-discovery, applygo.application-state]
parameter: person_id
---

# Production job search

Question answered: **What are the best current opportunities for `{person_id}`, and what operational problems discovered during search need follow-up?**

This is the contract for one person's search funnel: retrieve, filter, review, verify, recommend. The Job Search Funnel routine follows it on every run through [scheduled-job-search.md](scheduled-job-search.md), and an assistant follows it for any supervised search.

Production freshness and historical learning are separate lanes. Execute the active person's stored freshness policy exactly. If that person explicitly enables an exceptional older-live rescue lane, treat it as a distinct labeled current-opportunity exception; never rewrite an older posting as newly posted.

## Scheduled-worker resilience

Production search is a scheduled worker, not its own operator.

- It must never disable, pause, delete, reschedule, or modify itself or sibling ApplyGo schedules.
- Canonical runtime state (through the ApplyGo MCP tools) is mandatory source-of-truth state. Do not substitute remembered or inferred state when required reads fail.
- Follow the progressive runtime recovery/idempotency protocol in `applygo.shared`: retry transient connector/safety/transport failures with progressively smaller/simpler equivalents, up to five total attempts for one logical operation.
- Stop retrying deterministic SQL/schema/constraint errors until corrected.
- Required identity/policy/concurrency reads fail closed. If those cannot be recovered, exit without dependent writes.
- If verified search analysis completed but a later authorized telemetry/persistence write fails, preserve the analytical result, label persistence as pending/unverified, and allow a later run to reconcile it rather than discarding the entire search.
- Before retrying an ambiguous write, re-read the intended target/natural key and re-use the same logical record so retries cannot duplicate runs, candidate decisions, jobs, observations, watches, sources, or issues.

## Worker issue queue contract

The production worker is a **producer of operational issues**, not the primary issue resolver.

Whenever the search encounters a durable unresolved blocker/defect that another run should work, create/update one stable-fingerprint `career.worker_issue` using `career.enqueue_worker_issue` when practical. Examples:

- company source/ATS cannot be resolved;
- an assigned API source failed or was deferred with a reason, or a manual official-page source in the run's batch could not be searched and was explicitly deferred;
- hydration/source failure;
- funnel-stage or hard-filter integrity problem;
- telemetry/persistence defect;
- freshness/repost identity ambiguity that needs system work;
- connector problem when canonical state remains writable enough to log it.

Use `person_id={person_id}` for person-specific issues and NULL only for truly shared infrastructure defects. Mark items that require a policy/user decision `requires_user_input=true`.

Do not spend the whole production run redesigning the system. Enqueue the issue, preserve enough evidence for the optimizer, and continue safe production work when possible.

If canonical runtime state is completely unavailable, the worker queue cannot be written. Return a structured `QUEUE_WRITE_BLOCKED`/connector result rather than claiming persistence.

## Load first

- active `career.job_search_profile` for `{person_id}`;
- active `career.search_strategy` for `{person_id}`;
- recent person-scoped `job_posting`, `application`, and `application_event` state;
- person-specific `person_company_watch`;
- shared ATS providers, company sources, active `ats_job_snapshot`, and recent hydration telemetry;
- relevant open `worker_issue` rows so known source defects are treated as retrieval conditions, not interpreted as zero jobs.

Also inspect recent partial search state for unresolved persistence. Reconcile safe pending telemetry only after re-validating the underlying evidence.

## Application reconciliation before recommendation

Every scheduled daily production search must run the canonical `applygo.application-state` Gmail reconciliation for the same explicit `{person_id}` before final recommendations are produced.

- Use the connected Gmail account as an external evidence source; Gmail is not the canonical store.
- Search a bounded recent window since the last successful reconciliation/search checkpoint when practical.
- Reliable submission evidence such as an ATS/application acknowledgement, “application received,” or “thank you for applying” is sufficient to create/update `career.application` to `status='applied'` with `applied_at` set from the evidence timestamp, unless a later lifecycle state already exists.
- Persist deduplicated Gmail evidence in `career.application_event` using `source_type='gmail'` and the Gmail message/thread identifier as `source_external_id` when available.
- Assessment, interview, rejection, offer, and other later-stage mail should advance application state according to `applygo.application-state` rather than merely recording a generic message.
- Do not classify job alerts, saved-job mail, newsletters, or cold recruiter outreach as submitted applications.
- If Gmail proves that an application was submitted but the exact stored `job_posting` cannot yet be matched safely, preserve the person-scoped application/event with enough company/title/requisition context for later reconciliation instead of discarding the evidence.
- The current search must treat jobs already reconciled as applied as ineligible for the unapplied recommendation list.

## Current-opportunity funnel

1. **RETRIEVE** — first resume this run's saved pending candidates. Then fetch a small batch of the run's remaining assigned sources (`get_run.source_coverage.unaccounted_source_ids`, see `playbooks/search/source-coverage.md`) with `ingest_ats_sources`; compute deterministic canonical identities and persist new postings before screening. Screen each saved batch through the stages below before fetching the next; the batch size limits one call, never the sweep's total scope. Read the resulting same-run candidate set with `get_run_ingestion`. A board too large for one call is ingested alone in bounded slices (`source_slice_size`, then `source_cursor=next_cursor` until `complete=true`); it counts as attempted only after its final slice (see `docs/automation/applygo-mcp.md`). ATS snapshots are observation memory, not a substitute for this current run. Use the run's frozen manual official-page batch and official-web discovery as additional lanes.
2. **HARD FILTER** — enforce explicit user policy: geography/work eligibility, compensation rules (a stated range maximum below the person's floor fails; no stated pay passes), work mode, standard freshness, explicit seniority, and negatives. Exclude jobs already confirmed applied through canonical application state.
3. **OLDER-LIVE RESCUE, WHEN ENABLED** — after the standard freshness filter, separately inspect active deterministic ATS snapshots within the person's configured rescue age cap. Only candidates satisfying every configured rescue condition continue; freshness is the only normal hard gate this lane may override.
4. **LIGHT SCREEN** — cheaply assess capability/role-family plausibility and remove obvious weak fits.
5. **DEEP REVIEW** — rank the complete eligible light-screen pool using fit, freshness confidence, strategic priority, and review value. Persist every deep-reviewed candidate and selected/deferred observability fields.
6. **OFFICIAL VERIFY** — verify surviving candidates on the official employer page/employer-controlled ATS, especially posting status, material requirements, location, compensation when stated, and freshness evidence. An official page with no pay range is not a verification failure.
7. **RECOMMEND** — return a small set of realistic strongest current opportunities, or explicitly explain why zero passed.

## Exceptional older-live rescue lane

This lane exists to prevent a strict freshness cutoff from hiding unusually strong requisitions that are still genuinely open. It is **not** a generic stale-job fallback.

- Execute it only when the active person's `career.search_strategy` explicitly enables `exceptional_older_live_rescue`.
- Read the configured `max_age_days`, `min_fit_score`, and verification requirements from canonical person-scoped state; never hard-code one person's values into the shared worker.
- Candidate must be active in the deterministic ATS cache and still live on the employer-controlled posting at OFFICIAL VERIFY.
- Candidate must pass every non-freshness hard gate: geography/work eligibility, compensation, work mode, explicit seniority and explicit negatives.
- Candidate must meet the configured minimum 0-100 fit threshold before recommendation.
- Preserve `source_posted_at` / authoritative publication date exactly. Do not replace it with `last_seen_at`, `discovered_at`, or the current run time.
- Persist a distinct freshness classification such as `older_live_exception` and include rescue-lane metadata in candidate decisions when the schema permits.
- User-facing copy must visibly label the role as **OLDER LIVE — EXCEPTIONAL FIT** (or the person-configured equivalent), including the original publication date.
- Rediscovery, rehydration, a new search run, or a refreshed `last_seen_at` never makes an older requisition `NEW`. Novelty still comes from prior surfaced/recommendation history.
- Treat a known false-negative regression case as a test fixture when appropriate. The case this lane exists for: a posting that is still officially live but is hidden before semantic review because its authoritative publish date is outside the freshness window.

## Historical learning lane

After or alongside the current funnel, execute the active `historical_discovery` strategy when enabled. Historical discovery is not subject to the current-job freshness cutoff for learning, but stale/closed/old roles remain learning examples and must preserve true dates.

Use historical jobs to learn attractive role/work-content patterns, unfamiliar/adjacent titles, companies that repeatedly hire desirable work, official ATS/provider/tenant sources worth deterministic coverage, and recurring requirements that expose evidence gaps. Source-resolution blockers discovered here must enter `worker_issue` rather than disappearing in prose.

## Fit-score contract

ApplyGo uses **one product-wide 0-100 fit scale for every person and every workflow**.

- `career.job_posting.fit_score` is always interpreted as 0-100.
- `career.search_candidate_decision.selection_dimensions.fit` is always 0-100.
- User-facing rankings and dashboard scores are always 0-100.
- Never create a person-specific 0-10 scale, even if an earlier run or imported record used one.
- When reconciling a clearly legacy 0-10 value, convert it to the equivalent 0-100 value and preserve the same ordering unless new evidence justifies a substantive re-score.
- Fit score is a comparative decision aid, not a probability of receiving an interview or offer.

## Deep-review candidate telemetry

Every candidate that survives LIGHT SCREEN in the current-opportunity funnel is part of the deep-review eligible pool and must receive one row in `career.search_candidate_decision` for the current `search_run`.

- Use a stable `candidate_key`, preferably the persisted `job_posting.job_identity_key`; otherwise use a deterministic provider/external-ID key.
- Set `decision='selected'` for candidates chosen for DEEP REVIEW and `decision='deferred'` for every other eligible candidate.
- Store `selection_rank` when available.
- `selection_dimensions` must be a non-empty JSON object containing the actual dimensions used to order that candidate.
- Selected and deferred rows must use the same field names and value types for every ranking dimension. At minimum persist numeric `fit`, numeric `freshness_confidence`, numeric strategic/watch priority, a normalized review-value field, `material_experience_gap`, and explicit experience-years fields when known.
- Store a concise `decision_reason`.
- Every recommendation (review `outcome='recommended'`) sets `selection_dimensions.recommended_resume` to the resume version named by the person's canonical `job_search_profile.ranking_policy.resume_routing` (one of the person's own base keys), with an optional `resume_reason` of at most 200 characters. The key must be one of the person's active résumé bases (`get_resume_bases`); `review_candidates_batch` refuses any other (`invalid_recommended_resume`, naming the allowed keys). Read the routing rule from canonical state; never hard-code one person's rule. `review_candidates_batch` copies both onto the job (`description_snapshot._recommended_resume` / `_resume_reason`) for the dashboard badge. When the person has no `resume_routing`, omit the field.
- When the person has job tags (`get_search_preferences` → `profile.job_tags`, a short list of `{key, label, description}` the person chose, in the agent chat or the dashboard's **+ Add tag** dialog), every recommendation and every near miss (a rejected deep review at fit 75 or more) sets `selection_dimensions.tags` to the keys whose description fits the job: none, one or several. Judge from the posting, not the title alone. `review_candidates_batch` refuses keys outside the list (`invalid_job_tags`, naming the allowed keys), copies the tags onto the job (`description_snapshot._tags`) for the dashboard tag filter and stamps the job as checked (`_tags_checked_at`). When the person has no tags of their own, omit the field. See [job tags](../../docs/search/job-tags.md).
- **Remote is built in** for everyone (`profile.builtin_job_tags`). The dashboard marks a job Remote from its own location: every job board adapter writes "Remote" or "(Remote)" into a remote posting's location. Add `remote` to a job's tags only when the posting text offers fully remote work but the location names a place; never for hybrid or "remote within commuting distance". Never add Remote to the person's own list: `update_job_tags` merges it into the built-in tag.
- Selected plus deferred rows must exactly equal the LIGHT SCREEN eligible count.
- `review_candidates_batch` also records hard-filter and light-screen exits, stamped with their `stage`. Those are not deep-review decisions: `career.search_run_telemetry_ready` and the completion summary count only selected rows plus rows whose stage is `deep_review`, `official_verify` or unrecorded. The excluded rows are reported as `pre_deep_review_decision_count`.

### Setting the resume version on an existing job

To add or correct the resume version on a job that is already recommended, prefer a new `review_candidates_batch` review when the job is still in a running sweep. Otherwise use `upsert_job_posting` with the job's own `job_identity_key` (or `url` when it has none) and `description_snapshot: {"_recommended_resume": "<one of the person's résumé base keys>", "_resume_reason": "..."}`. The base keys are the person's active résumé bases (`get_resume_bases`); with none stored, the keys their `ranking_policy.resume_routing` names. The snapshot is merged, so other snapshot keys are kept, and other values are rejected (`invalid_recommended_resume` lists the allowed keys, `invalid_resume_reason`). That upsert overwrites `company`, `title`, `status`, `freshness_status` and `repost_suspected`, and a recommended row must carry `fit_score`, so first read the job with `get_jobs(job_id=...)` and send its current values for those six fields unchanged. Re-read the job afterwards.

### Setting tags on an existing job

To add or correct a job's tags outside a review, use `set_job_tags` with the job's `job_id` and `tags` (keys or labels from the person's `job_tags`, plus `remote`; `[]` removes them). It replaces the job's tags, refuses keys outside the list and stamps the job as checked. `upsert_job_posting` also accepts `description_snapshot._tags` under the same check.

### Re-checking jobs after a tag changes

The person can add a tag, or change what earns one, at any time (in the dashboard or through you). Jobs recommended before that were never judged against it, so on the next cycle, before new work:

1. Read `get_search_preferences` → `profile.job_tags_recheck`. `pending_jobs` counts the open recommended jobs last checked before the newest tag change (a tag added, or its description changed, after the job was tagged; or a tag that no job carries yet and the job was never checked). When it is 0, skip this section.
2. List them with `get_jobs` and `tag_check_pending: true` (oldest check first, paged with `limit` and `offset`).
3. For each job, judge the posting against every tag's description, as in a review, and call `set_job_tags` with the job's complete tag set: the tags it already carries that still fit, plus each new tag that fits; `[]` when none fit. Each call stamps the job, so it leaves the list.
4. Stop when `get_jobs` returns no rows, or at the cycle's time budget; the rest carries over to the next cycle.

Jobs still pending review (`get_jobs` `pending_review: true`) are not re-checked here: their own review sets every current tag. Then continue the funnel, tagging new recommendations and near misses as usual.

## Freshness and identity

Use stable ATS IDs and `career.compute_job_identity_key`; record repeated observations. Identity is the provider job/requisition ID scoped to its source; a URL is only a fallback key, and it keeps job-identifying query parameters (for example `gh_jid`) while ignoring tracking parameters. Distinct provider IDs that share one job URL fail that source closed as `ats_identity_collision_shared_url` (unknown coverage, queued for repair) rather than merging or dropping a posting. Provider date semantics come from `ats_provider.capabilities`. Never treat an `updated_at` or republish-like timestamp as proof of a brand-new job unless provider semantics and observation history support it.

## Current API ingestion before screening

Run source scope is defined once in playbooks/search/source-coverage.md: a resumable full watched ATS sweep. Start with summary.ingestion_contract="ats_ingest_v1"; the server freezes all supported watched API sources and returns an existing running full sweep when present. Read get_run for the exact returned ID and use its remaining assigned API IDs, with explicit source_ids and at most eight per call. Prefer one source at a time, then evaluate its saved canonical jobs before fetching more. Never cap the sweep at 12 APIs or substitute hydration for fresh retrieval. Sources added after start belong to the next sweep.

Read current canonical profile/strategy and source query defaults, not remembered preferences. The server uses supported provider query parameters; APIs without title search enumerate their complete boards and preserve role/geography context for the subsequent filters.

The operation uses `career.compute_job_identity_key` and canonical person job/application/feedback state, inserts every new returned posting as an unscored `shadow_candidate`, preserves original dates and terminal/application state, records each actual API success/failure, and returns persisted IDs. A matching shared ATS snapshot alone does not mean a canonical person job exists. Known unchanged postings skip review; changed/reposted and previously inserted but unreviewed postings remain eligible.

If a connected client's tool schemas are cached, use the supported bridge: `record_search_method(method_key="direct_ats_watchlist", details={"operation":"ingest_ats_sources","source_ids":[...assigned IDs...]}, person_id,run_id,request_id)`. `details.source_ids` is mandatory; the bridge never falls back to `company_job_source_id` or the catalog. It invokes the same named backend operation, including retrieval, identity code, insertion, and source accounting. It must never be replaced by an invented success row. `get_run` exposes the same paginated result in `api_ingestion` for these runs.

Before HARD FILTER, manual/web candidates likewise require targeted identity resolution and a canonical `job_posting` insert/update with `status="shadow_candidate"`. All filtering and candidate decisions refer to canonical IDs. After a candidate is evaluated, persist its actual result/reason and clear `description_snapshot._ats_pending_review`; use a shadow status for withheld/rejected candidates. Promote only fully verified recommendations. Raw ingestion count and recommendation publication count are separate measurements.

Completion requires every `get_run_ingestion.unattempted_source_ids` entry (assigned sources only) to have a same-run reasoned deferral (see `playbooks/search/source-coverage.md`), normally none, and RETRIEVED at least equal to the run's ingested candidate count plus its pre-persistence rejections (`totals.funnel_retrieved_minimum`; the rejections are HARD FILTER exits under their reason codes, see `playbooks/search/funnel-stage-integrity.md`), in addition to the frozen manual batch and existing funnel gates. Network failures stay unknown coverage and are explicitly recorded. If the invocation reaches its execution budget, retain the same running sweep with exact remaining work; the next invocation resumes it automatically. Close partial only for a genuine incident or operator cancellation.

## Manual official-source batch

Deterministic public-API sources and manual employer pages are separate execution lanes inside the same frozen assignment. The API lane is the full watched sweep; only the manual lane is a bounded rotation.

- Supported deterministic `public_api` sources are ingested only through the run's frozen ATS assignment. Background hydration remains a shared cache service; it does not satisfy this run's API coverage contract. Do not enumerate public APIs through manual web search.
- Manual `official_page` sources come from the same assignment: `get_run.source_coverage.manual_unaccounted_source_ids` (frozen at run start; up to 12 sources with priority ≥ 80, stalest prior attempt first). Never pass them to `ingest_ats_sources`.
- Every source in the manual batch must receive a same-run `career.search_run_method` row that records either:
  - `execution_status='attempted'`; or
  - `execution_status='deferred'` / `skipped` with a concrete persisted defer/skip reason.
- A manual source outside this run's manual batch remains eligible for a later manual rotation. It is **not** an unaccounted source for the current run and must not make an otherwise valid run partial.
- Manual sources stay a separate bounded lane. All supported watched APIs belong to the logical full sweep, which may span scheduled invocations.
- Do not replace the frozen assignment with a hand-picked subset. The database function keeps the manual rotation stable and progressively covers stale manual sources over successive runs.
- If an assigned source cannot be attempted because of a real blocker, persist the reason and queue a durable issue when appropriate. A reasoned defer is honest coverage telemetry; silently omitting it is not.

## Telemetry contract

Create one logical `search_run`, `search_run_method` rows for attempted/deferred current-search methods, and funnel metrics for `retrieved`, `hard_filter`, `light_screen`, `deep_review`, `official_verify`, and `recommended`.

Before setting status=`completed`, populate the deep-review fields required by `career.search_run_telemetry_ready` and fully account for the run's frozen ATS and manual assignment. Never mark an unfinished run completed. If work remains at the execution budget, keep the same sweep `running` with its exact remaining work for the next invocation. Close it `partial` only for a genuine nonrecoverable incident or operator cancellation, and enqueue a telemetry/persistence issue when actionable.

Persistence retries must be idempotent. If acknowledgement is ambiguous, re-read before retrying and never create a second logical `search_run` merely because the connector returned an error.

## User-facing report

Report current strongest matches first. Historical examples, if included, must be clearly labeled learning-only/may be closed. Older-live rescue candidates must be visibly distinguished from ordinary fresh/current-window recommendations and must retain their original publication date. Add one compact operational line when blockers were queued so the user can distinguish “no jobs” from “coverage/system issue.”

## Boundaries

Production search executes current policy/strategy; it does not redesign hard policy. Straightforward company/source capture and reversible preference-learning updates based on explicit feedback are allowed. Larger search-system changes belong to the optimizer queue.



## Durable operator runner

For a resumable frozen-assignment sweep over the OAuth MCP interface, use [the operator sweep runner](../../docs/automation/operator-sweep.md). Keep its local credentials, cursor state, and decision queue outside Git; the runner is a transport and policy-execution aid, not a replacement for this production-search contract.
