# Job boards (ATS): providers, hydration and ingestion

Question answered: **Which employer job boards can ApplyGo read, and how does it read them?**

ApplyGo reads jobs only from employers' own official boards, with plain code and no model. It supports 25 board providers. Two paths read them: a scheduled **hydrator** keeps a shared copy of four providers' boards fresh, and on-demand **ingestion** reads any supported board during a person's search run.

A board outside these providers can still be watched through the manual official-page lane, where an agent reads the employer's careers page. An optional outside source of leads is described in [the open jobs dataset](open-jobs-dataset.md).

## Terms

| Term | Meaning |
| --- | --- |
| ATS | Applicant tracking system: the service that hosts an employer's job board. |
| Provider | One ATS product, named by `provider_key` (for example `greenhouse`). |
| Source | One board of one employer: a row in `career.company_job_source`. |
| Tenant key | The value in `company_job_source.tenant_key` that names the board to its provider, such as a board slug or an ID. Each provider has its own format. |
| Adapter | The code that reads one provider: it builds the request URLs from the tenant key and normalizes the response. |
| Snapshot | The shared, normalized copy of one posting in `career.ats_job_snapshot`, keyed by source and the provider's posting ID. |
| Hydration | A scheduled read of a board that refreshes its snapshots. It serves no particular person. |
| Ingestion | A read of a board during one person's search run (`ingest_ats_sources`). It saves the run's new postings as that person's jobs. |
| Lane | One route by which jobs reach a search run. The API lane uses the adapters on this page. The manual official-page lane uses an agent and a browser. |
| Listing and detail | The listing is the request that enumerates a board's postings. A detail is a per-posting request for the body, when the listing does not carry it. |
| Closed before detail | A posting that the listing named but whose detail request shows it has closed. The adapter reports it and does not save it. |

## Two paths read a board

```mermaid
flowchart LR
  REG[(company_job_source)] --> ROT[Least recently attempted first]
  ROT --> HYD[Scheduled hydrator]
  REG --> ASG[Run's frozen source assignment]
  ASG --> ING[ingest_ats_sources]
  HYD --> APIS[Provider boards]
  ING --> APIS
  HYD --> SNAP[(ats_job_snapshot)]
  HYD --> TEL[(hydration telemetry)]
  ING --> JOB[(job_posting for one person)]
  ING -.skipped postings and confirmed leads.-> SNAP
```

| | Scheduled hydrator | On-demand ingestion |
| --- | --- | --- |
| Code | `neon/functions/src/career-ats-hydrator/index.ts` (function `atshydrator`) | `neon/functions/src/applygo-mcp/` (tool `ingest_ats_sources`) |
| Started by | The Neon schedule trigger, hourly | A search run: the Job Search Funnel or the [parallel sweep](../automation/parallel-sweep.md) |
| Providers | Ashby, Greenhouse, Lever, SmartRecruiters | All 25 |
| Sources per call | 8, the least recently attempted | Up to 8 that the caller names, from the run's assignment |
| Writes | Snapshots and hydration telemetry | The person's `job_posting` rows and the run's ingestion receipts. It writes a snapshot only for a posting that a prefilter skipped or that confirms a lead |
| Applies a person's filters | No | Yes |

Hydration does not replace ingestion. A search run counts a source as covered only when `ingest_ats_sources` read it in that run. The [MCP tool reference](../automation/applygo-mcp.md#current-api-ingestion) describes ingestion's arguments, receipts and completion rules.

## Supported providers

"Read by" shows which path reads each provider. `career.ats_provider.capabilities` is the machine-readable authority for what each provider's dates mean.

| Provider (`provider_key`) | Read by | Paging | Posting date |
| --- | --- | --- | --- |
| Ashby (`ashby`) | Both | One board response | `publishedAt`. A republish can change it, so observation history still matters. |
| Greenhouse (`greenhouse`) | Both | One board response | `first_published`. Never `updated_at` alone. |
| Lever (`lever`) | Both | `limit=100`, `skip` | `createdAt`, low confidence. The hydrator stores no date. |
| SmartRecruiters (`smartrecruiters`) | Both | `limit=100`, `offset`, `totalFound` | `releasedDate`. |
| Workday (`workday`) | Ingestion | `limit=20`, `offset`; total on the first page; 2,000-posting cap | Detail `startDate`. The listing's `postedOn` is relative text and never a date. |
| Gem (`gem`) | Ingestion | One board response | `first_published_at`. Never `updated_at` alone. |
| Dover (`dover`) | Ingestion | `next` links | `created`, low confidence. |
| Rippling (`rippling`) | Ingestion | `page` from 0, `totalPages` | `createdOn`, low confidence. |
| Pinpoint (`pinpoint`) | Ingestion | One request | None. |
| Dayforce (`dayforce`) | Ingestion | One feed for the whole tenant, filtered by career-site code | `DatePosted`, a calendar day. |
| Manatal (`manatal`) | Ingestion | `page_size=20`, `next` links, `count` | None. |
| WordPress REST (`wordpress_jobs`) | Ingestion | `per_page=100`, `page`, `X-WP-Total` | `date_gmt`. |
| WordPress RSS (`wordpress_rss`) | Ingestion | `paged` from 2; a 120-day recency window | `pubDate`. |
| ADP Recruiting (`adp_recruiting`) | Ingestion | MyJobs: `$top=100`, `$skip` from 0, `count`. Workforce Now: `$top=20`, `$skip` from 1, `meta.totalNumber` | MyJobs: detail `postingDate`, a UTC instant. Workforce Now: `postDate`, a calendar day. |
| UKG Pro (`ukg_pro`) | Ingestion | Search POST, `Top=50`, `Skip`, `totalCount` | Listing `PostedDate`. Never the detail's first-posted date. |
| Jibe (`jibe`) | Ingestion | `page` from 1, `limit=50`, `totalCount` | `posted_date`. |
| iCIMS (`icims`) | Ingestion | Search pages, `pr` from 0, "Page n of N" | Posting-page `datePosted`, a calendar day. |
| SuccessFactors (`successfactors`) | Ingestion | Classic: `startrow` in job-ID order. Unify: `pageNumber` by date, 10 a page | Job-page `datePosted` (classic) or the listing's start date (Unify, `en_US`), a calendar day. |
| Workable (`workable`) | Ingestion | Search POST, `nextPage` token, 10 a page | Listing `published`, a calendar day. |
| Jobvite (`jobvite`) | Ingestion | Search `p` from 0, "a-b of N" | Job-page `datePosted`, a calendar day. |
| Paylocity (`paylocity`) | Ingestion | One board page | Listing `PublishedDate`, a zoned instant. |
| Paycom (`paycom`) | Ingestion | Search POST, `skip`, `take` 100 | Posting record's `datePosted`, a calendar day. |
| BambooHR (`bamboohr`) | Ingestion | One careers list | Detail `datePosted`, a calendar day. |
| JazzHR (`jazzhr`) | Ingestion | One XML feed | None. |
| Paycor (`paycor`) | Ingestion | One Atom feed | `published`, low confidence. |
| `official_site` | Neither | None | Verify on the employer's page. |

`official_site` is not an adapter. It marks a source that names an employer's own careers page for the manual lane.

A source joins a run's API assignment only with `retrieval_mode='public_api'`. A source with `retrieval_mode='official_page'` stays on the manual lane, whatever its provider.

## The scheduled hydrator

The hydrator keeps the snapshots of known boards fresh between search runs. It knows nothing about any person and applies no salary, location or role rule.

### Source rotation

`career.company` holds one shared employer. `career.company_job_source` holds each of its boards. On each run the hydrator calls `career_ats_active_sources(p_limit => 8)`, which returns active sources of the four hydrator providers in this order:

1. least recent hydration attempt first, with never-attempted sources ahead of all others;
2. then higher priority;
3. then least recently updated.

Each run therefore advances through the registry. With many sources, no employer is refreshed every hour and none is skipped forever.

### Behaviour

- The function accepts POST only. Other methods return HTTP 405.
- A POST must come from the Neon schedule trigger or carry `Authorization: Bearer <APPLYGO_HYDRATOR_TOKEN>`. Any other POST returns HTTP 401 `unauthorized`. See [access and security](../architecture/access-and-security.md).
- The function builds each provider URL in code from the source's provider and tenant key. It never accepts a URL as request input.
- It fetches the eight sources concurrently with `Promise.allSettled`, so one failed source does not stop the others.
- Each HTTP request times out after 25 seconds. A request that times out or returns 408, 429 or a 5xx status is retried once after 750 ms.
- Paging is bounded: at most 20 pages of 100 for Lever and 50 pages of 100 for SmartRecruiters.
- It saves postings in chunks of 100.
- The database connection string stays in the function's environment.

### Overlapping runs

Each run takes the eight least recently attempted sources, so two runs at once would fetch the same boards. Three guards prevent that:

| Guard | Where | Effect |
| --- | --- | --- |
| A run is in progress in this function instance | `neon/functions/entries/atshydrator.mjs` | Returns `{"ok":true,"skipped":"run_in_progress","scope":"isolate"}`. |
| `career.ats_hydration_run` has a `running` row started in the last 4 minutes | The same entry file | Returns the same response with `"scope":"database"`. |
| A `running` row started in the last 3 minutes | `career_ats_start_run` | Raises `hydrator already running`. |

A crashed run therefore blocks later runs for a few minutes at most.

### Saving a successful read

`career_ats_record_success` upserts snapshots by `(job_source_id, external_job_id)`. The last chunk of a source carries the complete set of posting IDs the read observed. Only then does the function mark snapshots that were active but are now absent as inactive.

A timeout or a partial read never reaches that step. This protects the last known copy of a board from being erased by a failed fetch.

### Failures

`career_ats_record_error` records the source's error and updates its telemetry. It does **not** mark any snapshot inactive. A hydration error means "the current state of this board is unknown", not "this employer has no jobs".

A run finishes as `completed` when every source succeeded, `partial` when some failed and `failed` when all failed.

### Telemetry

| Where | What it records |
| --- | --- |
| `ats_hydration_run` | One run's summary: start, end, status and counts. |
| `ats_hydration_source_result` | One source's outcome in a run: status, HTTP status, posting count or error, timing and persistence metadata. |
| `company_job_source.last_success_at`, `last_error`, `last_verified_at` | The source's current health. |

### Schedule

The Neon Functions schedule trigger `applygo-ats-hydrator` starts the hydrator hourly at minute 17 UTC (`TRIGGER_CRON` in `neon/functions/deploy.mjs`). The **Deploy Neon functions** workflow enables or disables the trigger with its `hydrator_trigger` input. See [`neon/README.md`](../../neon/README.md).

## Rules every ingestion adapter follows

The adapters live in `neon/functions/src/applygo-mcp/`. `providers` in `ats-fetch.mjs` lists the 25 keys.

| File | Providers |
| --- | --- |
| `ats-fetch.mjs` | Ashby, Greenhouse, Lever, SmartRecruiters, Workday, Gem, Dover, Rippling, Pinpoint, Dayforce |
| `agency-feeds.mjs` | Manatal, WordPress REST, WordPress RSS |
| `hr-suite-boards.mjs` | ADP Recruiting, UKG Pro, Jibe |
| `icims-boards.mjs` | iCIMS |
| `successfactors-boards.mjs` | SuccessFactors |
| `hosted-boards.mjs` | Workable, Jobvite, Paylocity, Paycom |
| `small-employer-boards.mjs` | BambooHR, JazzHR, Paycor |

### Request limits

- Every request uses HTTPS and refuses redirects, apart from the few single hops named under a provider below.
- One source has a retrieval budget of 45 seconds for its listing. One request waits at most 20 seconds. A request cut off by the budget fails the source with `ats_inventory_timeout`.
- A feed or page response is read up to 5 MB.
- Detail requests run eight at a time (two at a time for Workable).
- Request URLs are fixed templates filled from the validated tenant key. An adapter never follows a URL found in board content, except where a provider section says so.

### A board is complete or it fails

An adapter never returns a silently partial board. Partial results would make a missing posting look closed.

| Error | Meaning |
| --- | --- |
| `unsupported_or_unresolved_ats` | The provider is unknown or the tenant key has the wrong shape. Raised before any request. |
| `ats_inventory_incomplete` | The adapter read fewer distinct postings than the board reported, or hit its page limit. |
| `ats_inventory_truncated` | The board is larger than the adapter's cap. |
| `ats_inventory_timeout` | The retrieval budget ran out. |
| `ats_inventory_unverifiable` | No request is known that lists exactly this board. |
| `ats_invalid_inventory`, `ats_invalid_total` | The listing or its total is not in the expected format. |
| `ats_invalid_detail` | A posting's detail has no usable body. |
| `ats_detail_identity_mismatch` | A detail names another posting or another board. |
| `ats_detail_unavailable` | Too many postings closed before detail: more than the larger of 5 and one tenth of the listing. |
| `ats_job_identity_missing`, `ats_job_details_missing` | A posting has no usable ID, title or HTTPS URL. |
| `ats_job_identity_conflict` | One posting ID appears with contradictory fields. |
| `ats_career_site_unverified` | The adapter cannot establish that the response belongs to the requested board. |
| `ats_portal_redirected` | The board moved to another careers site. |
| `ats_http_<status>` | The provider answered with that HTTP status. |

### Listings without bodies

Some providers' listings carry no description. A whole-board call then requests every posting's detail inside the same 45-second budget. A board too large for that fails with `ats_inventory_timeout` and must be read in slices: several calls that each read part of the board. The parallel sweep slices automatically; see [parallel sweep](../automation/parallel-sweep.md).

The providers that need a detail request per posting are Workday, SmartRecruiters, Dover, Rippling, ADP Recruiting, UKG Pro, iCIMS, SuccessFactors, Workable, Jobvite, Paylocity, Paycom and BambooHR.

### Date confidence and precision

Each posting carries `source_posted_at_confidence`:

| Value | Meaning | Providers |
| --- | --- | --- |
| `high` | The provider documents the field as the publication date. | All providers with a date, except those below |
| `low` | The field is a creation time that can predate a repost by months or years. | Lever, Dover, Rippling, Paycor |
| `unknown` | The provider publishes no date, or the value cannot be parsed. | Pinpoint, Manatal, JazzHR |

A provider that publishes a calendar day and no time is stored with `source_posted_at_precision='day'`. Update times and discovery times are never used as a publication date.

### Pay

An adapter maps pay to `salary_min` and `salary_max` only from a structured field that the provider section names, and for most providers only when the amount is stated per year. Any other amount stays in the body or in `raw_payload`. The salary text parser may then read a range from the description; see the [MCP tool reference](../automation/applygo-mcp.md#current-api-ingestion).

## Provider adapters

Each provider below has the same entries: the tenant key, how the listing pages, where the body and the posting date come from, how a posting is identified, and known limits.

### Ashby

- **Tenant key:** the board name in `https://jobs.ashbyhq.com/<board>`.
- **Listing and paging:** one request, `GET https://api.ashbyhq.com/posting-api/job-board/<board>?includeCompensation=true`. Postings with `isListed` false are skipped.
- **Body:** in the listing (`descriptionHtml`).
- **Posting date:** `publishedAt`, high confidence.
- **Identity and URL:** the posting `id`; `jobUrl`.
- **Pay:** the `Salary` component of the compensation summary.
- **Extra:** Ashby is the only provider with structured countries. The adapter records each posting's address countries and its remote flag for the optional source country filter.
- **Known limits:** none recorded.

### Greenhouse

- **Tenant key:** the board token in `https://boards.greenhouse.io/<board>`.
- **Listing and paging:** one request, `GET https://boards-api.greenhouse.io/v1/boards/<board>/jobs`. With `content=true` the response includes every body.
- **Body:** in the listing with `content=true`, or from `GET .../jobs/<id>`.
- **Posting date:** `first_published`, high confidence.
- **Identity and URL:** the posting `id`; `absolute_url`.
- **Listing first:** Greenhouse's listing without bodies carries each posting's update time. Ingestion therefore reads the small listing first and reuses the stored body of a posting whose update time has not changed. It falls back to one full `content=true` read when more than `min(40, max(1, ceil(listed / 4)))` postings need a body, and at least once every 7 days. The [MCP tool reference](../automation/applygo-mcp.md#current-api-ingestion) lists every reason for a full read.
- **Known limits:** `updated_at` changes on any edit and is never treated as a publication date.

### Lever

- **Tenant key:** the site name in `https://jobs.lever.co/<site>`.
- **Listing and paging:** `GET https://api.lever.co/v0/postings/<site>?mode=json&limit=100&skip=<n>`. Ingestion reads up to 100 pages and sends `query_defaults.location`, `team` and `commitment` when set. The hydrator reads up to 20 pages.
- **Body:** in the listing (description, lists and additional text).
- **Posting date:** `createdAt`, low confidence in ingestion. The hydrator stores no posting date.
- **Identity and URL:** the posting `id`; `hostedUrl`.
- **Known limits:** Lever documents no publication date, so the freshness gate never acts on a Lever posting. A board that still returns full pages after 100 pages fails with `ats_inventory_incomplete`.

### SmartRecruiters

- **Tenant key:** the company identifier in `https://api.smartrecruiters.com/v1/companies/<company>/postings`.
- **Listing and paging:** `GET .../postings?destination=PUBLIC`, 100 per page by `offset`, until `totalFound`. Ingestion reads up to 100 pages and sends `query_defaults.q`, `country`, `region` and `city` only when they are set explicitly. The hydrator reads up to 50 pages.
- **Body:** the listing has no `jobAd`. The body is the detail `GET .../postings/<id>`. Its `jobAd.sections` (company description, job description, qualifications, additional information) become the description. A detail without `jobAd` is `ats_invalid_detail`.
- **Posting date:** `releasedDate`, high confidence.
- **Identity and URL:** the posting `id`. The URL stays the listing's `ref` (the detail API URL), so a posting's identity does not change. The detail's `postingUrl` and `applyUrl` stay in `raw_payload` for official verification.
- **Closed postings:** a detail that returns 404 or reports `active: false`.
- **Known limits:** a board of more than a few hundred postings must be read in slices.

### Workday

- **Tenant key:** `<tenant>.<wdN>/<site>`, for example `acme.wd5/AcmeCareers` for `https://acme.wd5.myworkdayjobs.com/AcmeCareers`.
- **Listing and paging:** `POST https://<tenant>.<wdN>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs`, 20 postings per page, eight pages at a time. Only the first page reports the total. Fewer distinct postings than that total is `ats_inventory_incomplete`.
- **Body:** the detail `GET .../job/<path>` supplies the title, all locations (`location` plus `additionalLocations`), the description and the time type. Paths that contain `%2e`, `%2f` or `%5c` are refused.
- **Posting date:** the detail's `startDate`, high confidence. The listing's relative `postedOn` text is never converted to a date.
- **Identity and URL:** the requisition ID at the end of `jobPostingId` (the last `externalPath` segment, `<title-slug>_<req>`). A retitled posting therefore keeps its identity. A `jobPostingId` without that suffix is used whole. The URL is the official `https://<tenant>.<wdN>.myworkdayjobs.com/<site>/job/...` page.
- **Closed postings:** a detail that returns 404 or reports `posted: false`. A whole-board call lists them in the source result's `closed_before_detail`.
- **Known limits:** Workday serves at most 2,000 postings per query, so a total of 2,000 or more is `ats_inventory_truncated`. Set `query_defaults.applied_facets` (the `appliedFacets` object of the request) to split such a board into sources below the cap. Read large boards in slices.

### Gem

- **Tenant key:** the board path in `https://jobs.gem.com/<board>`.
- **Listing and paging:** one request, `GET https://api.gem.com/job_board/v0/<board>/job_posts/`.
- **Body:** in the listing (`content`), or from `GET .../job_posts/<id>`.
- **Posting date:** `first_published_at`, high confidence.
- **Identity and URL:** `id`; `absolute_url`. Gem's fields map like Greenhouse's: `title`, `location.name` (or the office locations), `content`, `updated_at` and `employment_type`.
- **Known limits:** none recorded.

### Dover

- **Tenant key:** the careers-page UUID in `https://app.dover.com/<Slug>/careers/<uuid>`.
- **Listing and paging:** the page record `GET https://app.dover.io/api/v1/careers-page/<uuid>` supplies the employer's name, `primary_domain` and the slug used in job links. The listing `GET .../careers-page/<uuid>/jobs` pages by `next` links, up to 50 pages. Each link must stay on the same board. Unpublished and sample postings are skipped.
- **Body:** the listing has titles and locations only. The detail `GET https://app.dover.io/api/v1/inbound/application-portal-job/<id>` supplies the description, the yearly pay range and the employment type.
- **Posting date:** `created`, low confidence. It is when the job record was made, which can be years before a repost.
- **Identity and URL:** the job ID; `https://app.dover.com/apply/<slug>/<id>`.
- **Closed postings:** a detail that is inactive or private. A detail for another careers page is `ats_detail_identity_mismatch`.
- **Known limits:** a Dover job link names only the slug, which the API does not accept. A lead therefore needs the careers-page URL to resolve.

### Rippling

- **Tenant key:** the board slug in `https://ats.rippling.com/<slug>/jobs`.
- **Listing and paging:** `GET https://ats.rippling.com/api/v2/board/<slug>/jobs?page=<n>` from page 0 to `totalPages`, up to 100 pages. The listing has one row per posting and location. The row count must equal the first page's `totalItems`, or the call is `ats_inventory_incomplete`. The adapter then merges the rows of one posting.
- **Body:** the detail `GET .../jobs/<id>`. Its role and company sections become the description.
- **Posting date:** `createdOn`, low confidence.
- **Identity and URL:** the posting ID and its board page.
- **Pay:** the detail's yearly pay ranges, when they share one currency.
- **Closed postings:** a detail that returns 404 or has `unlistedFromSearch`. A detail for another posting or board is `ats_detail_identity_mismatch`.
- **Known limits:** none recorded. Board resolution reads `companyName` from one posting's detail as board metadata.

### Pinpoint

- **Tenant key:** the subdomain in `https://<tenant>.pinpointhq.com`.
- **Listing and paging:** one request, `GET https://<tenant>.pinpointhq.com/postings.json`, returns every published posting.
- **Body:** in the listing: description, responsibilities, skills and benefits sections, the location (plus "(Remote)" for a remote posting) and the employment type.
- **Posting date:** none. Pinpoint publishes no posting date.
- **Identity and URL:** the numeric posting ID. A posting link must stay on the board's origin, or be a Pinpoint posting path (`/<locale>/postings/<uuid>`) on the employer's custom careers domain.
- **Pay:** yearly pay, when the board shows it.
- **Known limits:** a posting link names a UUID while the listing uses a numeric ID, so a lead link resolves to the board only.

### Dayforce

- **Tenant key:** `<namespace>/<site>`, for example `northwind/CANDIDATEPORTAL`. The namespace alone is not enough. A source that recorded only the namespace gets the site from its recorded `public_jobs_url`, which must be `https://jobs.dayforcehcm.com/<locale>/<namespace>/<site>`.
- **Listing and paging:** one request, `GET https://www.dayforcehcm.com/api/<namespace>/V1/JobFeeds`. The feed can hold postings for several career sites of one tenant. The adapter keeps the rows whose `ClientSiteXRefCode` equals the site. It follows one redirect to the same feed path on a `dayforcehcm.com` subdomain.
- **Body:** in the feed (`Description`).
- **Posting date:** `DatePosted`, high confidence, stored as a calendar day because the feed gives no time zone.
- **Identity and URL:** `ReferenceNumber` within the site. `JobDetailsUrl` must be `https://jobs.dayforcehcm.com/<locale>/<namespace>/<site>/jobs/<ReferenceNumber>`, or the posting is `ats_job_details_missing`.
- **Pay:** not mapped. The feed does not establish the pay period.
- **Duplicate rows:** some tenants repeat one requisition, once per city or once without a location. The adapter keeps one posting and joins the cities. Rows that disagree on URL, title or date are `ats_job_identity_conflict`.
- **Known limits:** a feed with no rows for the site is `ats_career_site_unverified`, not an empty board, because a feed for another site proves nothing about this one.

### Staffing-agency feeds

Manatal and the two WordPress providers follow the shared request limits. Posting links must stay on the tenant's host.

Any host can serve a WordPress endpoint, so the two WordPress providers are **self-hosted**: the board runs on the employer's or agency's own domain. `detectAts` recognizes only the machine endpoints (`/wp-json/wp/v2/<type>` and `/feed/?post_type=<type>`), never a job page. A lead email that names one creates no source. The lead gets a board-resolution item with the endpoint as `board_url`, and `resolve_company_ats` saves it only with identity evidence, normally that the host is on the employer's own domain.

#### Manatal

- **Tenant key:** the board slug in `https://www.careers-page.com/<slug>`, lower case.
- **Listing and paging:** `GET https://www.careers-page.com/api/v1.0/c/<slug>/jobs/?page_size=20&page=1` reports `count` and pages by `next` links, which must stay on the same board's listing. At most 50 pages are read. A board above 1,000 postings is `ats_inventory_truncated`. Fewer distinct postings than `count` is `ats_inventory_incomplete`. A page that is not JSON is `ats_invalid_inventory`.
- **Body:** in the listing: `position_name`, the description HTML and `location_display` (or city, state and country).
- **Posting date:** none. The API publishes no date, so `source_posted_at` is null with confidence `unknown`. Freshness comes from observation history.
- **Identity and URL:** the posting `hash`; `https://www.careers-page.com/<slug>/job/<hash>`. A Manatal job link names its hash, so a lead link resolves to the posting.
- **Pay:** Manatal states no pay period. Only a USD range between 15,000 and 2,000,000, shown when `is_salary_visible`, becomes `salary_min` and `salary_max`. Hourly and other amounts stay in the description.
- **Known limits:** none recorded. Board resolution reads the career-page record `GET .../api/v1.0/c/<slug>/` (`name`, `website`) as board metadata.

#### WordPress REST

- **Tenant key:** `<host>/<post type>[?search=<filter>]`, for example `jobs.example.com/job?search=engineer`.
    - The host must be a lower-case DNS name with no IP literal, port, credentials or internal suffix (`localhost`, `local`, `internal`, `lan`, `home`, `corp`).
    - The post type must match `[a-z0-9_-]{1,40}`.
    - The optional filter is lower-case words joined by `+` (a space) or `-`, at most 60 characters, in the parameter `search` only.
    - Anything else, such as `..`, `%` or another parameter, is `unsupported_or_unresolved_ats` before any request.
- **Listing and paging:** `GET https://<host>/wp-json/wp/v2/<type>?search=...&per_page=100&page=<n>&_fields=id,date_gmt,modified_gmt,link,title,content,status,class_list`. The first page must carry `X-WP-Total` and `X-WP-TotalPages` (`ats_invalid_total`). At most 20 pages are read (`ats_inventory_truncated` above that), and the rows must number `X-WP-Total` (`ats_inventory_incomplete`).
- **Body:** in the listing (`content`). The body's raw "Location:" and pay lines are kept as `raw_payload.location_text` and `raw_payload.pay_text`.
- **Posting date:** `date_gmt`, high confidence. `modified_gmt` is the update time.
- **Identity and URL:** the post `id`; its `link`, which must be HTTPS on the tenant host (`ats_job_details_missing` otherwise). Two posts with the same link are one posting, and the newest post stands for it.
- **Location:** best effort, in this order: the link slug that ends in the post's `job-city-<city>` class and a US state code (`...-springfield-il/` gives "Springfield, IL"); the body's "Location:" line; the city term. `employment-type-*` classes become the employment type.
- **Pay:** only from the salary text parser.
- **Known limits:** a post can stay published after a job closes, so the high-confidence date drives freshness. With a filter, the listing is complete for that filter: a post that leaves it is treated as absent, as on any board.

#### WordPress RSS

- **Tenant key:** `<host>/<post type>[?s=<filter>]`, with the WordPress REST rules and the parameter `s`. Example: `www.example.com/job_listing`.
- **Listing and paging:** `GET https://<host>/feed/?post_type=<type>[&s=...]`, then `&paged=<n>` from page 2. WordPress redirects `paged=1`, and redirects are refused.
- **Body:** each item's `content:encoded`, or the excerpt when that is missing.
- **Posting date:** `pubDate`, high confidence.
- **Identity and URL:** the numeric last segment of the item `link` (`/job/063406/` gives `063406`), or the post ID of a `?p=<id>` guid. An item with neither is `ats_job_identity_missing`.
- **Location and pay:** the body's "Location:" line (or a "Location" heading with the place on the next line) and "Employment Type:" line, as written. The pay line ("Compensation:", "Salary:", "Hourly Pay:" and similar) stays in `raw_payload.pay_text`.
- **Known limits:** the feed is a **recency window**, not a complete board. See below.

**The recency window.** The feed keeps old posts and has no open or closed flag. The adapter reads newest first and stops at the first item older than 120 days, an empty page, a 404 past the last page or the 20-page cap. Every source result carries `listing_scope: 'recency_window'`. Ingestion never retires a posting because it is missing from this feed (`RECENCY_WINDOW_PROVIDERS` in `ats-fetch.mjs`): a posting that leaves the window is old, not proven closed. Board verification reads at most three feed pages.

**Location from the job page.** Some agencies show the place only in a table on the job page, and a posting without a location is screened as out of area. For each item whose body names no location, the adapter therefore requests the item's own `link`:

1. It requests only that link, which is the HTTPS URL on the tenant host that the item already passed. It follows only a trailing-slash redirect on the same path.
2. It reads newest first, at most 40 pages per call (`WP_LOCATION_PAGES`). Older items keep no location.
3. It takes the location from the page's JSON-LD `jobLocation`, then a `<th>` or `<dt>` "Job Location" or "Location" row, then WP Job Manager's `li.location`, and sets `raw_payload.location_source='job_page'`. A page that names none leaves the location unknown.
4. A page that redirects elsewhere or returns 404 is a posting closed before detail. It appears in `closed_before_detail` and is not saved.
5. Any other page failure fails the source as unknown coverage.

The feed can list filled jobs for months, so the `ats_detail_unavailable` guard does not apply to this provider. Board verification reads no job page. A row stored without a location gets one on its next read and counts as changed, so it is screened again.

### HR-suite boards

ADP Recruiting, UKG Pro and Jibe are common on the career sites of large employers. They follow the shared request limits.

The only values an adapter reads from a source's recorded `public_jobs_url` are an ADP or UKG host from the allowlists below and the board ID of an older-format key, and only when that URL names the same board as the key. A key that cannot be resolved that way is `unsupported_or_unresolved_ats` before any request.

#### ADP Recruiting: MyJobs

- **Tenant key:** the career-site domain in `https://myjobs.adp.com/<domain>/cx`, lower case (`northwindcareers`).
- **Site check:** the career-site record `GET https://myjobs.adp.com/public/staffing/v1/career-site/<domain>` must name the same domain and an `orgoid`. A different domain, a missing `orgoid` or a site whose `supportedLanguages` exclude `en-US` is `ats_career_site_unverified`.
- **Listing and paging:** `GET .../job-requisitions?$top=100&$skip=<n>` with the headers `orgoid`, `myjobs-domain` and `Accept-Language: en-US`. The first page's `count` must be met by distinct rows (`ats_inventory_incomplete`). A count above 5,000 is `ats_inventory_truncated`.
- **Body:** the detail `GET .../job-requisitions/<reqId>` (`{jobRequisitions: [one]}`) supplies `jobDescription` plus `jobQualifications`, and `workLevelCode`. The listing rows carry the title and locations.
- **Posting date:** the detail's `postingDate`, a UTC instant, high confidence.
- **Identity and URL:** `reqId`; `https://myjobs.adp.com/<domain>/cx/job-details?reqId=<reqId>`.
- **Pay:** no structured pay. A range in the body goes to the salary text parser.
- **Closed postings:** MyJobs answers a requisition it no longer has with its HTML app shell (status 200) or an empty list.
- **Known limits:** MyJobs filters requisitions by language. It answers a language it does not publish, including `*` and plain `en`, with an empty board, and other languages list other requisitions. The adapter therefore reads the English (US) board only. Board resolution reads the site's `clientName` as board metadata.

#### ADP Recruiting: Workforce Now

- **Tenant key:** `wfn:<cid>`, plus `/<ccId>` when the board's `ccId` is not `19000101_000001`. Both come from `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=<cid>&ccId=<ccId>`. The API answers a wrong `ccId` with an empty board, which is why `ccId` is part of the identity.
- **Host:** some clients are served only on `workforcenow.cloud.adp.com`; the other host answers 404. The host comes from the recorded board URL for the same `cid` and `ccId`. A recorded URL that names another board is refused.
- **Older keys:** a row that recorded the board under another shape (a bare cid, `<ccId>/<cid>`, `<cid>/<ccId>` or a slug) is read from its recorded recruitment URL. A cid written in such a key must equal the URL's.
- **Listing and paging:** `GET https://<host>/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid=...&ccId=...&lang=en_US&locale=en_US&$top=20&$skip=<n>`. `$skip` counts from 1, because `$skip=0` returns the first page one row short. The listing must return `meta.totalNumber` distinct requisitions. An empty board omits `jobRequisitions`. A total above 2,000 is `ats_inventory_truncated`.
- **Body:** `requisitionDescription` from `GET .../job-requisitions/<itemID>?<same parameters>`.
- **Posting date:** `postDate`, stored as a calendar day (`source_posted_at_precision='day'`). It is local time with no zone, and the `PostingDate` custom field disagrees with it by hours.
- **Identity and URL:** `itemID`; the recruitment page with `&jobId=<itemID>`.
- **Pay:** `payGradeRange` becomes the salary only when the requisition's `SalaryType` is annual and both ends share one currency. Hourly ranges stay in the body.
- **Closed postings:** an empty detail record (status 200, no `itemID`).
- **Known limits:** the ADP Recruiting RTI portal (`recruiting.adp.com/srccar/...`) has no public listing API and is unsupported.

#### UKG Pro Recruiting

- **Tenant key:** `<tenant alias>/<job board id>`, for example `NOR1000NORT/7c1e2d3f-...` for `https://recruiting2.ultipro.com/NOR1000NORT/JobBoard/7c1e2d3f-...`.
- **Host:** a tenant is served on exactly one of `recruiting.ultipro.com`, `recruiting2.ultipro.com` or `<name>.rec.pro.ukg.net`; another host answers 404. The key does not name the host. It comes from the recorded `public_jobs_url`, which must be the same alias and board on a host that matches `^recruiting2?\.ultipro\.com$` or `^[a-z0-9-]+\.rec\.pro\.ukg\.net$`. A row that recorded only the alias gets the board ID from that URL.
- **Listing and paging:** the board's own search, `POST https://<host>/<alias>/JobBoard/<board>/JobBoardView/LoadSearchResults` (`Top` 50, `Skip`, newest first, no filters). It must return `totalCount` distinct postings. A total above 3,000 is `ats_inventory_truncated`.
- **Body:** the object that the public page `GET .../OpportunityDetail?opportunityId=<Id>` passes to `CandidateOpportunityDetail(...)`: its `Description`, locations and `UpdatedDate`.
- **Posting date:** the listing's `PostedDate`, high confidence. It is this board's posting date (it equals the board membership's `ExternalPostedDate`). The detail's own `PostedDate` is when the opportunity was first posted on any board, months earlier for a repost, and is not used.
- **Identity and URL:** the opportunity `Id` (a lower-case UUID); that detail page.
- **Pay:** only `CompensationAnnualMinimum` and `CompensationAnnualMaximum`, with a currency. `PayRange` names no period (it is hourly on many boards) and stays in `raw_payload`.
- **Closed postings:** UKG's "opportunity not found" page or `OpportunityIsClosed`. Any other page is `ats_invalid_detail`.
- **Known limits:** none recorded.

#### Jibe

- **Tenant key:** the career site's own host, for example `careers.tailspin.example`. It must be a public DNS name under the WordPress host rule.
- **Listing and paging:** `GET https://<host>/api/jobs?page=<n>&limit=50`, pages from 1. It must return `totalCount` distinct postings. A total above 5,000 is `ats_inventory_truncated`.
- **Body:** in the listing. Each row's `data` holds `title`, `full_location` (or city, state and country), `description`, `responsibilities` and `qualifications` (the body, in that order), `update_date` and `employment_type`.
- **Posting date:** `posted_date`, high confidence.
- **Identity and URL:** `req_id`; `https://<host>/jobs/<req_id>`.
- **Pay:** usually only in the body ("a wage range of $34-$36 per hour"), which goes to the salary text parser.
- **Known limits:** per-posting API paths are not JSON on every site and are never requested. One career site can list several group companies (`hiring_organization`, `tags3`); the whole site is one board. Jibe is self-hosted, so a lead that names a Jibe site goes to board resolution.

### iCIMS

iCIMS publishes no public listing API. The adapter reads the portal's server-rendered HTML under the shared request limits.

- **Tenant key:** the portal subdomain in `https://<portal>.icims.com` (`careers-northwind`), plus `?searchPositionType=<n>` for one company of a multi-company portal (`uscareers-northwind?searchPositionType=24216`).
    - The subdomain must be a DNS label that is not an iCIMS service host (`www`, `social`, `api`, `cdn*` and similar).
    - An older key written as the host (`careers-northwind.icims.com`) is read as the subdomain.
    - A recorded `public_jobs_url` must be on the same portal. A key without a filter takes that URL's `searchPositionType`; a key with one must agree with it.
    - A URL that carries a visitor's search (`searchKeyword`, `searchCategory`, `searchLocation`, `searchZip`, `searchRadius`) is refused.
- **Listing and paging:** the portal's own search, `GET https://<portal>.icims.com/jobs/search?ss=1[&searchPositionType=<n>]&in_iframe=1&pr=<page>`, with `pr` from 0. See "Counting an iCIMS board" below.
- **Body:** each posting page, `GET <url>?in_iframe=1`, eight at a time. Its JSON-LD `JobPosting` supplies the title, the full description and `employmentType`. The location is the page's own location field, then the card's, then the JSON-LD addresses without iCIMS's `UNAVAILABLE` padding.
- **Posting date:** the page's `datePosted`, stored as a calendar day. A portal that publishes no posting date writes the request time two years back (with `validThrough` exactly three years later). The adapter treats that as no date.
- **Identity and URL:** the iCIMS job ID, which is the number in the posting link `/jobs/<id>/<slug>/job`. It is not the requisition label (such as "2026-1845") that some portals print beside it. The URL is the slug-free page `https://<portal>.icims.com/jobs/<id>/job`, because iCIMS ignores the slug and the slug changes with the title.
- **Pay:** `baseSalary` is a salary only with `unitText: YEAR`. On these portals monthly, hourly and annual amounts look alike, so any other value stays in `raw_payload`.
- **Closed postings:** a page that returns 410 or 404. A page without a `JobPosting`, or with an `UNAVAILABLE` body, is `ats_invalid_detail`. A page that names another job ID is `ats_detail_identity_mismatch`.
- **Known limits:** a large portal must be read in slices.

**Counting an iCIMS board.** Pages report "Page n of N" but no result count, and each portal sets its own page size (20 and 50 have been seen).

1. Page 0 gives N and the page size.
2. The other pages are read eight at a time. Each must report its own number and the same N, and every page before the last must be full.
3. The total is size × (N − 1) plus the last page's rows. The distinct job IDs must equal it (`ats_inventory_incomplete`).
4. More than 100 pages is `ats_inventory_truncated`.

Special answers:

| Portal answer | Result |
| --- | --- |
| "Sorry, no jobs were found" | An empty board. |
| A page without the listing layout | `ats_invalid_inventory`. |
| A `window.top.location` script | `ats_portal_redirected`: the portal moved to another careers site. |
| A filtered board whose option is not selected in the `searchPositionType` list | `ats_career_site_unverified`. iCIMS answers an unknown option value with the whole portal. |

**Cards and hub portals.** Each card gives the job ID, the title and the portal's location string. The adapter rewrites "US-MI-Springfield" as "Springfield, MI, US" and joins several locations. A hub portal lists the jobs of sister portals of the same customer and links each to its own portal. The hub's copy of such a page has no body (`description: "UNAVAILABLE"`), so the posting's URL and page are on the linked portal, which must pass the same subdomain rule.

### SuccessFactors

The adapter reads SAP SuccessFactors Career Site Builder sites on the employer's own careers domain (`jobs.northwind.example`), under the shared request limits. The site's RSS feed (`/services/rss/job/`, the 20 newest items, no paging) and its sitemaps (stale entries, every locale) are not complete listings and are never read.

- **Tenant key:** the site's host, plus `/<brand>` for a brand site on a shared host (`careers-americas.northwind.example/nwa`) and `?locale=<ll_CC>` for a locale other than `en_US`.
    - One locale is one board. Each language lists its own postings under its own job IDs, and one requisition can be posted in several.
    - The host must be a public DNS name (the WordPress host rule) and not an SAP host (`*.successfactors.com`, `*.successfactors.eu`, `*.sapsf.*`, `*.jobs2web.com`).
    - The brand is a single path segment that is not a page of the site (`search`, `job`, `go` and similar).
    - The source's recorded `public_jobs_url` must be HTTPS on the same host and, for a brand site, under the brand path. A URL under a brand path that the key does not name is another board.
    - A source without a recorded URL, or an older portal's company ID (`career4.successfactors.com/portalcareer?company=...`, rendered in the browser), is `unsupported_or_unresolved_ats`.
- **Site check:** `GET https://<host>[/<brand>]/search/?locale=<ll_CC>&sortColumn=id&sortDirection=asc&startrow=<n>` must be a Career Site Builder page (`j2w` scripts) in the board's locale (`<html lang>`). A site that does not publish the locale answers in its default one, and another platform on the host is not this board: both are `ats_career_site_unverified`.
- **Listing and paging:** the search page also tells the two site generations apart. See "Classic and Unify sites" below. For both, the distinct job IDs must equal the displayed total or `totalJobs` (`ats_inventory_incomplete`). More than 5,000 postings is `ats_inventory_truncated`.
- **Body:** each job page, eight at a time, at its own URL after a second check against the job-page shape on the host. The body is the JSON-LD `JobPosting` description, then every schema.org `itemprop="description"` block (classic pages), then the Unify layout fields ("Job Description: ..."). A page with none is `ats_invalid_detail`. The location is the page's schema.org job locations (every one of a multi-location posting), then the listing's.
- **Posting date:** the job page's `datePosted` (the site's local midnight), stored as a calendar day. A future date is treated as no date. On an `en_US` Unify site the listing's posting start date (M/D/YY) is used, also as a calendar day.
- **Identity and URL:** the site's job ID. On a classic site it is the number in `[/<brand>]/job/<slug>/<id>/`. On a Unify site it is the job ID in `/job/<slug>/<id>-<locale>/`. The URL is the job page as the site links it. The page's canonical link must name the job ID (`ats_detail_identity_mismatch`).
- **Closed postings:** a classic posting redirects to the site's `/errorpage/` (the redirect is not followed). A Unify posting shows a "not available" notice.
- **Known limits:** a row without a job ID, or with a link that is not a job page on the host, is `ats_job_identity_missing` and fails the board, because a board missing one posting has unknown coverage. A large site must be read in slices.

**Classic and Unify sites.**

| | Classic | Unify |
| --- | --- | --- |
| Results | Rendered in the page, as a table (`Results 1 – 25 of N`) or as tiles (`jobRecordsFound`). | Loaded by the browser from `POST https://<host>/services/recruiting/v1/jobs`. |
| Paging | `startrow`, in job-ID order. The site sets the page size (5 to 50). | `pageNumber`, sorted by date, 10 a page, `totalJobs`. |
| Why that order | Job ID is a key no two postings share. The default date order has ties, and offset paging over ties skips and repeats postings. | Date is the one order the service keeps stable across pages. Its default order changes between requests. |
| Checks | Pages after the first are read eight at a time. Each must report the same total and its own first position, and be full before the last. | A classic site answers this service with 401 and is never asked. |
| Empty or invalid | An empty site shows its "no results" notice. Rows without a total, or neither rows nor the notice, are `ats_invalid_inventory`. | A Unify brand site has no known request scoped to its brand: `ats_inventory_unverifiable`. |

A brand site may list a sister brand's jobs under that brand's path on the same host. The listing carries the title and the location (classic: the row's location; Unify: `jobLocationShort`).

### Hosted boards

Workable, Jobvite, Paylocity and Paycom host the board on their own domain and name it by an ID in the URL. The tenant key is that ID, and every request is a fixed template on the vendor's host, under the shared request limits.

The adapters never follow board content. The only values taken from content into a request are Workable's next-page token (sent back in the POST body) and Paycom's session JWT and regional API host.

#### Workable

- **Tenant key:** the account slug in `https://apply.workable.com/<slug>/`, lower case (`northwind-robotics`).
- **Listing and paging:** the board's own `POST https://apply.workable.com/api/v3/accounts/<slug>/jobs` with no filters: 10 a page, `total` on every page, and the next page by sending the `nextPage` token back as `token`. Every page must report the same total, and the distinct shortcodes must equal it (`ats_inventory_incomplete`). A total above 1,000 is `ats_inventory_truncated`.
- **Body:** `GET https://apply.workable.com/api/v2/accounts/<slug>/jobs/<shortcode>`: description, requirements and benefits. The listing carries the title, the board's shown locations (or the primary one; "(Remote)" for a remote posting) and the type.
- **Posting date:** the listing's `published` (the publication day at midnight UTC), stored as a calendar day.
- **Identity and URL:** the posting's shortcode; `https://apply.workable.com/<slug>/j/<shortcode>/`.
- **Pay:** `salary_from` and `salary_to`, only when `salary_frequency` is `year`.
- **Closed postings:** a detail that returns 404 or has a state other than `published`.
- **Known limits:** Workable answers bursts with 429 (a rate limit), so details are read two at a time. A 429 fails the source as `ats_http_429`, and the next sweep retries it.

#### Jobvite

- **Tenant key:** the company slug in `https://jobs.jobvite.com/<slug>/jobs`, lower case.
- **Listing and paging:** the site's own search, `GET https://jobs.jobvite.com/<slug>/search/?p=<n>`, pages from 0, with "1-50 of N" and the page size the site sets. The careers page itself is not used, because it groups jobs by category and cuts long categories short. Page 0 gives N and the size. The other pages are read eight at a time, must report the same N and their own first position, and must be full before the last. The distinct job IDs must equal N (`ats_inventory_incomplete`). More than 5,000 is `ats_inventory_truncated`.
- **Body:** each job page's JSON-LD `JobPosting`, whose `identifier` must be the job ID (`ats_detail_identity_mismatch`). It supplies the body, every location and the employment type. A page whose JSON-LD is missing or broken falls back to its rendered description.
- **Posting date:** the job page's `datePosted`, a calendar day.
- **Identity and URL:** the job ID in `/<slug>/job/<id>`, which is also the URL.
- **Pay:** an annual `baseSalary`.
- **Closed postings:** a posting that redirects to the careers page with `error=404`.
- **Known limits:** an empty site shows "No results found." A page that is not the site's search page is `ats_invalid_inventory`. A slug Jobvite does not know redirects to its search portal (`ats_portal_redirected`).

#### Paylocity

- **Tenant key:** the company GUID in `https://recruiting.paylocity.com/Recruiting/Jobs/All/<guid>`, lower case.
- **Listing and paging:** that one page carries the whole board in its page data (`window.pageData.Jobs`). There is no paging. Internal postings are left out.
- **Body:** each posting page's JSON-LD `JobPosting`. The page's `og:url` must name the job (`ats_detail_identity_mismatch`). The listing carries the title and the job location ("(Remote)" when `IsRemote`).
- **Posting date:** the listing's `PublishedDate`, a zoned instant.
- **Identity and URL:** `JobId`; `https://recruiting.paylocity.com/Recruiting/Jobs/Details/<JobId>`.
- **Pay:** an annual `baseSalary`.
- **Closed postings:** a posting that redirects to the job-not-found page.
- **Known limits:** an unknown GUID redirects to the job-not-found page: `ats_career_site_unverified`. The JSON feed `/recruiting/v2/api/feed/jobs/<guid>` answers an empty list unless the employer enabled it, so it is never read. Paylocity also answers bursts with 429.

#### Paycom

- **Tenant key:** the 32-hex client key, upper case, in `https://www.paycomonline.net/v4/ats/web.php/portal/<KEY>/career-page`. Older links use `/v4/ats/web.php/jobs?clientkey=<KEY>`, which redirects there.
- **Session:** the career page is a browser app. It hands the visitor a session JWT and the regional portal API host (`https://portal-applicant-tracking.<region>.paycomonline.net/`, checked against that pattern). A page without them, which means an unknown key, is `ats_career_site_unverified`. One career-page read per retrieval serves the listing and every detail.
- **Listing and paging:** `POST <api>/api/ats/job-posting-previews/search` with the JWT as the `Authorization` header: no filters, the portal's default order, `skip` and `take` 100. `jobPostingPreviewsCount` appears on every page and must agree, and the distinct job IDs must equal it. More than 5,000 is `ats_inventory_truncated`.
- **Body:** `GET <api>/api/ats/job-postings/<jobId>`: description and qualifications. Its `jobId` and client code must be this board's (the client code is the JWT's). Its embedded Google job JSON, when present, must name this job's portal page (`ats_detail_identity_mismatch`).
- **Posting date:** `datePosted` in that Google job JSON, a calendar day. The listing has no date.
- **Identity and URL:** `jobId`; `https://www.paycomonline.net/v4/ats/web.php/portal/<KEY>/jobs/<jobId>`.
- **Pay:** an annual `baseSalary` from the same JSON.
- **Closed postings:** a detail that returns 404.
- **Known limits:** none recorded.

### Small-employer boards

BambooHR, JazzHR and Paycor Recruiting host the board on their own domain and name it by a subdomain or client ID. The tenant key is that ID, and every request is a fixed template on the vendor's host, under the shared request limits. No value from board content is ever put into a request.

Rules shared by the three:

- A posting listed without an ID or a title is skipped and does not fail the board. A board where every posting lacks one is `ats_invalid_inventory`. A present but malformed ID fails the board (`ats_job_identity_missing`).
- A plain-text body is cut at 60,000 characters. A board above 2,000 postings is `ats_inventory_truncated`.
- An unknown tenant is `ats_career_site_unverified`: BambooHR redirects to the vendor's home page, and JazzHR and Paycor return 404.
- None maps pay to `salary_min` and `salary_max`. Their pay is free text and stays in `raw_payload`.

#### BambooHR

- **Tenant key:** the company subdomain in `https://<sub>.bamboohr.com/careers`, lower case.
- **Listing and paging:** the careers app's own `GET https://<sub>.bamboohr.com/careers/list`, the whole board with no paging. `meta.totalCount` must equal the rows served (`ats_inventory_incomplete`). The listing carries the title, the office city and state (or the remote location, `atsLocation`; "(Remote)" when `locationType` is `1` or `isRemote`) and the employment status.
- **Body:** `GET https://<sub>.bamboohr.com/careers/<id>/detail`, which also supplies the full address. Its share URL must name this job on this board (`ats_detail_identity_mismatch`).
- **Posting date:** the detail's `datePosted`, a calendar day.
- **Identity and URL:** the job opening ID; `https://<sub>.bamboohr.com/careers/<id>`.
- **Closed postings:** a detail that returns 404, or an opening that is no longer `Open`.
- **Known limits:** none recorded. Board resolution reads the company name from `/careers/company-info` as board metadata.

#### JazzHR

- **Tenant key:** the company subdomain in `https://<sub>.applytojob.com/apply`, lower case.
- **Listing and paging:** one XML feed, `GET https://app.jazz.co/feeds/export/jobs/<sub>`, with no paging. Only `Open` jobs are kept.
- **Body:** in the feed, so no detail request is made. The location is city, state and country.
- **Posting date:** none. The feed carries no posting date.
- **Identity and URL:** the board code in the job link `/apply/<code>/<slug>`, on any host, because a board may sit on the employer's careers domain. The URL is `https://<sub>.applytojob.com/apply/<code>`.
- **Known limits:** none recorded. The feed's company name is board metadata.

#### Paycor Recruiting

- **Tenant key:** the 32-hex client ID, lower case, in `https://recruitingbypaycor.com/career/CareerHome.action?clientId=<id>` (older host `newton.newtonsoftware.com`).
- **Listing and paging:** one Atom feed, `GET https://recruitingbypaycor.com/career/CareerAtomFeed.action?clientId=<id>`, with no paging. It lists exactly the career page's jobs.
- **Body:** in the feed, so no detail request is made.
- **Posting date:** `published`, low confidence. It is when the requisition was created, and employers reopen old requisitions. `updated` is stored as `source_updated_at`.
- **Identity and URL:** the entry's 32-hex job ID; the career page's job page `JobIntroduction.action?clientId=<id>&id=<job>`. Each entry's own link points at the employer's embedding page and is never used.
- **Known limits:** none recorded. The feed's generator (the employer name) is board metadata.

## Recognizing a board from a link

`detectAts` (in `lead-email.mjs`) maps a URL from a lead to a provider and tenant key. When the URL also names a posting, the lead resolves to that posting. A URL on a supported vendor's domain that names no board is recorded as a named unsupported claim. A claim such as "ATS: Paycom" without a URL queues board resolution for that provider.

| Provider | Recognized links | Not recognized |
| --- | --- | --- |
| ADP Recruiting | `myjobs.adp.com/<domain>/...`; Workforce Now recruitment pages. A job link names its requisition. | Other ADP URLs. |
| UKG Pro | `JobBoard` URLs on the allowlisted hosts. A job link names its opportunity. | Other UKG URLs. |
| Jibe | Only `https://<host>/api/jobs`. The lead goes to board resolution, where `board_on_employer_domain` can verify it. | Job pages. |
| iCIMS | Any page of `https://<portal>.icims.com` maps to the portal's board, with its `searchPositionType` and without a visitor's search. `/jobs/<id>/<slug>/job` names the job. | `social.icims.com` job ads and service hosts. |
| SuccessFactors | A Unify job page `/job/<slug>/<id>-<locale>/` and the Unify job search service. The lead goes to board resolution. | A classic job page (`/job/<slug>/<id>/`), which looks like many other sites' job links. Older `career<N>.successfactors.com` links. |
| Workable | `apply.workable.com/<slug>/[j/<shortcode>/]` and older `<slug>.workable.com` boards. | A bare `apply.workable.com/j/<shortcode>` link. |
| Jobvite | `jobs.jobvite.com/<slug>[/job/<id>]`. | Other Jobvite pages. |
| Paylocity | `recruiting.paylocity.com/Recruiting/Jobs/All/<guid>`. | A posting link (`/Recruiting/Jobs/Details/<id>`), which names no board. |
| Paycom | `/portal/<KEY>/career-page`, `/portal/<KEY>/jobs/<id>`, `/jobs?clientkey=<KEY>`. | Other Paycom pages. |
| BambooHR | `<sub>.bamboohr.com/careers[/<id>]` and `/jobs/view.php?id=<id>`. | `www.bamboohr.com`. |
| JazzHR | `<sub>.applytojob.com/apply[/<code>/<slug>]` and the feed URL. | `app.applytojob.com`. |
| Paycor | `CareerHome.action?clientId=<id>` and `JobIntroduction.action?clientId=<id>&id=<job>`. | The Paycor HCM app on `paycor.com`. |

Board resolution also reads a board's own name as metadata to tie it to the employer: the iCIMS portal name ("View all current positions at <name>") and the selected position-type label, the SuccessFactors search page title ("<name> Jobs"), the Jobvite site name ("<name> Careers") and the Paylocity board's module title. An employer page links a board when it links that board's URL. A recorded `successfactors` source is a resolution candidate through its tenant key.

## Material changes and review invalidation

Ingestion keeps the provider's byte-level content hash as observation evidence. A posting that was already reviewed returns to review only after a **material change**:

- its normalized title, location, salary minimum, salary maximum, salary currency or employment type changed;
- it was republished more than one day after its earlier source posting date; or
- its description still differs after HTML stripping, entity decoding, whitespace collapse and case folding, and the token-set Dice similarity of the two descriptions is below 0.80.

Changes to markup, entity encoding, whitespace or case, and small boilerplate edits, therefore update the saved observation without reopening review. A posting that was never reviewed keeps the byte-sensitive comparison.

A reviewed row that has no material hash stays reviewed when its scalar fields match. The same update writes its material hashes, so later description changes use the similarity rule.

## Freshness gate before saving

A person can enable `prefilter_freshness` (see the [MCP tool reference](../automation/applygo-mcp.md)). `ingest_ats_sources` may then skip saving a new posting as a job when both conditions hold:

- the provider's publication date has `high` confidence; and
- that date is older than the person's limit.

The gate never acts on a `low` or `unknown` date, an update time or a discovery time.

Before it skips a posting, ingestion upserts the posting's shared snapshot by `(job_source_id, external_job_id)`, with the same field meanings as `career_ats_record_success`, and references that row from `career.search_prefilter_decision`. If that write fails, ingestion saves the posting for review instead. Ingestion marks a snapshot inactive in one case only: the snapshot belongs to a manual lead of this person, and a complete, unsliced read of a board that is not a recency window no longer lists the posting.

## Adding and verifying a source

1. Find the employer's official careers page.
2. Identify the provider and the tenant key from evidence on that page. `resolve_company_ats` does both and records the evidence.
3. Save the shared company and source with `retrieval_mode='public_api'`.
4. Add the person's interest in the company separately, with `upsert_company_watch`.
5. Run one search run whose assignment includes the source, or wait for the hydrator if the provider is one of its four.
6. Read the result back: the source's row in `get_run_ingestion` (or `ats_hydration_source_result`) shows success, `company_job_source.last_success_at` is set and `ats_job_snapshot` has rows for the source.

Treat a source as working only after step 6. Passing tests and an applied migration show that the code is present, not that this board can be read.

## Adding a provider

A new provider is infrastructure work. It needs all of these:

1. Document the endpoint, authentication, paging and the meaning of each date field. Do not infer what a date means from its field name.
2. Implement bounded fetching and normalization that fail the board when the read is incomplete.
3. Add tests.
4. Add the provider's row and `capabilities` in a new migration and in `neon/seeds/seed.sql`.
5. Deploy, then verify a real source as described above.
