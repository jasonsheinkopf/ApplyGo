-- ApplyGo reference seed data.
-- Safe for a new installation: no person, job, application, company-watch, or secret data.
--
-- adapter_module is a descriptive label that nothing loads. The values below are the
-- modules' locations before they moved to neon/functions/src/ (career-ats-hydrator/index.ts,
-- applygo-mcp/ats-fetch.mjs). They match the applied migrations 018-027, which are never
-- edited, so a fresh installation and an existing one store the same label.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
(
  'ashby','Ashby',true,false,
  'https://api.ashbyhq.com/posting-api/job-board/{tenant}?includeCompensation=true',
  'https://jobs.ashbyhq.com/{tenant}',
  'supabase/functions/career-ats-hydrator/index.ts',
  'Public Job Postings API; no auth required.',
  '{"freshness":{"rule":"publishedAt is when the job was last published. A later publishedAt on an already-seen stable identity may be a republish; observation history overrides naive freshness.","field_semantics":"last_published","preferred_field":"publishedAt"},"stable_external_id":true}'::jsonb
),
(
  'greenhouse','Greenhouse',true,false,
  'https://boards-api.greenhouse.io/v1/boards/{tenant}/jobs?content=true',
  'https://job-boards.greenhouse.io/{tenant}',
  'supabase/functions/career-ats-hydrator/index.ts',
  'Public GET job-board API; no auth required for reading published jobs.',
  '{"freshness":{"rule":"Use first_published when present. Never treat updated_at alone as proof a job was newly posted.","fallback_field":"updated_at","preferred_field":"first_published","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'icims','iCIMS',true,false,
  'https://{portal}.icims.com/jobs/search?ss=1[&searchPositionType={n}]&pr={page}&in_iframe=1; https://{portal}.icims.com/jobs/{id}/job?in_iframe=1',
  'https://{portal}.icims.com/jobs/search',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated iCIMS career portal (server-rendered HTML; iCIMS has no public listing API). tenant_key is the portal subdomain, plus ?searchPositionType=<n> for one company of a multi-company portal; a legacy key written as <portal>.icims.com is read as the subdomain, and a key without a filter takes the searchPositionType of its recorded board URL on the same portal. The listing is the portal''s own search pages (pr from 0, "Page n of N", the page size the portal sets); every page must report the same N and full pages before the last, or the source is ats_inventory_incomplete. A filtered board must show its filter selected (an unknown option answers the whole portal): ats_career_site_unverified otherwise. A portal that moved to another careers site answers with a script redirect: ats_portal_redirected. Each body is the JSON-LD JobPosting of the posting page; a closed job answers 410. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"JSON-LD datePosted is the posting day written as local midnight, kept as a calendar day (precision day). Portals without a posting date write the request time two years back (validThrough three years later); that is no date.","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"iCIMS job ID in the posting path /jobs/<id>/","posting_url":"https://<portal>.icims.com/jobs/<id>/job (no title slug)","detail_bodies":true,"structured_pay":"JSON-LD baseSalary only when its unitText is YEAR"}'::jsonb
),
(
  'lever','Lever',true,false,
  'https://api.lever.co/v0/postings/{tenant}?mode=json',
  'https://jobs.lever.co/{tenant}',
  'supabase/functions/career-ats-hydrator/index.ts',
  'Public postings API; no auth required for published jobs.',
  '{"freshness":{"rule":"Public Postings API does not document a reliable creation/publish timestamp. Do not use undocumented createdAt as a freshness guarantee. Verify posting date independently when the configured freshness policy matters.","fallback_field":null,"preferred_field":null,"fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'official_site','Official Career Site / ATS Unknown',false,false,null,null,null,
  'Use when the official employer careers source is known but the underlying ATS/provider has not yet been confidently identified. The optimizer should continue attempting provider identification.',
  '{}'::jsonb
),
(
  'smartrecruiters','SmartRecruiters',true,false,
  'https://api.smartrecruiters.com/v1/companies/{tenant}/postings',
  'https://jobs.smartrecruiters.com/{tenant}',
  'supabase/functions/career-ats-hydrator/index.ts',
  'Public Posting API supports unauthenticated reads of PUBLIC postings. Lists paginate with limit/offset (max 100); company identifier is case-sensitive.',
  '{"freshness":{"rule":"releasedDate is the posting release date. Still compare stable posting identity and observation history to detect mirrors/reposts.","preferred_field":"releasedDate"},"stable_external_id":true}'::jsonb
),
(
  'workday','Workday',true,false,
  'https://{tenant}.{wdN}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs',
  '%.myworkdayjobs.com%',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public CXS JSON API behind myworkdayjobs.com boards; no auth. tenant_key is <tenant>.<wdN>/<site> (acme.wd5/AcmeCareers for https://acme.wd5.myworkdayjobs.com/AcmeCareers). Listing is POST .../jobs, 20 per page, at most 2,000 per query (larger boards need query_defaults.applied_facets); details are GET .../job/<path>. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Listing postedOn is relative text and is never a date. The posting detail startDate is the posting date.","preferred_field":"startDate"},"stable_external_id":true,"external_id":"requisition ID suffix of jobPostingId (last externalPath segment)","listing_cap":2000}'::jsonb
),
(
  'gem','Gem',true,false,
  'https://api.gem.com/job_board/v0/{tenant}/job_posts/',
  'https://jobs.gem.com/{tenant}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public job-board API (Greenhouse-like job_posts); no auth. The listing carries bodies; GET job_posts/<id> serves one posting. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Use first_published_at. Never treat updated_at alone as proof a job was newly posted.","preferred_field":"first_published_at","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'dover','Dover',true,false,
  'https://app.dover.io/api/v1/careers-page/{tenant}/jobs',
  'https://app.dover.com/%/careers/{tenant}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public careers-page JSON API; no auth. tenant_key is the careers-page UUID. The page record names the employer and job-link slug; the listing (paged by next links) has no bodies; GET /api/v1/inbound/application-portal-job/<id> serves the description and pay. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"created is when the job record was made and can predate a repost by years; it is a low-confidence date, never proof of a new posting.","preferred_field":null,"fallback_field":"created","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'rippling','Rippling',true,false,
  'https://ats.rippling.com/api/v2/board/{tenant}/jobs',
  'https://ats.rippling.com/{tenant}/jobs',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public board JSON API; no auth. tenant_key is the board slug. The listing (page from 0, totalPages, totalItems) has titles and locations; GET .../jobs/<id> serves the company and role sections, pay ranges per location and createdOn. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"createdOn is when the posting record was made; it is a low-confidence date, never proof of a new posting.","preferred_field":null,"fallback_field":"createdOn","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'pinpoint','Pinpoint',true,false,
  'https://{tenant}.pinpointhq.com/postings.json',
  'https://{tenant}.pinpointhq.com',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public postings.json; no auth. tenant_key is the pinpointhq.com subdomain. One listing carries every published posting complete (description sections, pay, location); it has no publication date. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"No publication date is published; freshness comes from observation history.","preferred_field":null,"fallback_is_post_date":false},"stable_external_id":true}'::jsonb
),
(
  'manatal','Manatal',true,false,
  'https://www.careers-page.com/api/v1.0/c/{tenant}/jobs/',
  'https://www.careers-page.com/{tenant}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public careers-page.com JSON API; no auth. tenant_key is the board slug. The listing (count, next links, 20 per page) carries complete postings: description, location, and pay when the board shows it. It publishes no date. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"No date of any kind is published; freshness comes from observation history.","preferred_field":null,"fallback_is_post_date":false},"stable_external_id":true,"external_id":"hash (the token in the posting link)"}'::jsonb
),
(
  'wordpress_jobs','WordPress job posts (REST)',true,false,
  'https://{host}/wp-json/wp/v2/{post_type}?search={query}',
  '%/wp-json/wp/v2/%',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public WordPress REST collection of a job post type on the employer''s own site; no auth. tenant_key is <host>/<post_type>[?search=<words joined by +>]. Paged by X-WP-Total/X-WP-TotalPages, 100 per page, at most 20 pages. Posts can stay published after the job closes, so the publication date drives freshness. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"date_gmt is the post publication date (UTC).","preferred_field":"date_gmt"},"stable_external_id":true,"external_id":"WordPress post id","self_hosted":true}'::jsonb
),
(
  'wordpress_rss','WordPress job feed (RSS)',true,false,
  'https://{host}/feed/?post_type={post_type}&s={query}',
  '%/feed/?post_type=%',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public WordPress RSS feed of a job post type on the employer''s own site; no auth. tenant_key is <host>/<post_type>[?s=<words joined by +>]. Items carry the full body (content:encoded). An item whose body names no location reads its own job page on the same host for one (JSON-LD jobLocation, a "Job Location" table or list row, or WP Job Manager''s location field), at most 40 pages per read, newest first; a page that redirects elsewhere or 404s is a posting closed before detail. The feed keeps old posts with no open/closed flag, so it is read as a recency window (120 days, at most 20 pages) and a posting missing from it is never treated as closed. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"pubDate is the post publication date.","preferred_field":"pubDate"},"stable_external_id":true,"external_id":"numeric last segment of the item link, else the guid post id","self_hosted":true,"listing_scope":"recency_window","window_days":120,"max_pages":20,"location_from_job_page":{"when":"the item body has no Location line","max_pages":40}}'::jsonb
),
(
  'adp_recruiting','ADP Recruiting',true,false,
  'https://myjobs.adp.com/public/staffing/v1/job-requisitions (MyJobs); https://{host}/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid={cid}&ccId={ccId} (Workforce Now)',
  'https://myjobs.adp.com/{domain}/cx | https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid={cid}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated ADP job boards. MyJobs: tenant_key is the career-site domain; the career-site record supplies the orgoid header, and the listing is read in en-US (MyJobs filters by Accept-Language and answers other languages with an empty board). Workforce Now: tenant_key is wfn:<cid>, plus /<ccId> when it is not 19000101_000001 (a wrong ccId answers an empty board); a workforcenow.cloud.adp.com host comes from the recorded board URL for the same cid. Older rows that recorded a Workforce Now board under another tenant shape are read from their recorded recruitment URL. The ADP Recruiting RTI portal (recruiting.adp.com) has no public listing API and stays unsupported. Bodies come from each requisition detail. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"MyJobs postingDate (detail) is a UTC instant. Workforce Now postDate is local wall time without a zone, so only its calendar day is used (precision day).","preferred_field":"postingDate | postDate"},"stable_external_id":true,"external_id":"MyJobs reqId; Workforce Now itemID","listing_language":"en-US","detail_bodies":true,"structured_pay":"Workforce Now payGradeRange when SalaryType is annual"}'::jsonb
),
(
  'ukg_pro','UKG Pro Recruiting',true,false,
  'POST https://{host}/{tenant}/JobBoard/{board}/JobBoardView/LoadSearchResults',
  'https://{host}/{tenant}/JobBoard/{board}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated UKG Pro (UltiPro) job board search. tenant_key is <tenant alias>/<job board id>. The host (recruiting.ultipro.com, recruiting2.ultipro.com or <name>.rec.pro.ukg.net) is not in the key: it comes from the recorded board URL, which must be the same board on one of those hosts; a row that recorded only the alias gets the board id from that URL. The listing must return totalCount distinct postings. Each posting body is the JSON object embedded in its public OpportunityDetail page; a page without it is ats_invalid_detail. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"PostedDate in the listing, which equals this board''s JobBoardMemberships ExternalPostedDate. The detail PostedDate is the opportunity''s first posting on any board and is not used.","preferred_field":"PostedDate"},"stable_external_id":true,"external_id":"opportunity Id (UUID)","host_from_recorded_board_url":true,"host_allowlist":["recruiting.ultipro.com","recruiting2.ultipro.com","*.rec.pro.ukg.net"],"detail_bodies":true,"structured_pay":"CompensationAnnualMinimum/Maximum only"}'::jsonb
),
(
  'jibe','Jibe career site',true,false,
  'https://{host}/api/jobs?page={page}&limit=50',
  'https://{host}/jobs',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public Jibe career-site listing on the employer''s own careers domain; no auth. tenant_key is that host name (a public DNS name: no IP literal, port or internal suffix). The listing (pages from 1, totalCount) carries complete postings: description, responsibilities, qualifications, location and posted_date; per-posting API paths are never requested. Pay usually appears only in the body. Any host can serve one, so a lead naming one goes to ATS resolution. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"posted_date is the posting publication date.","preferred_field":"posted_date"},"stable_external_id":true,"external_id":"req_id","self_hosted":true}'::jsonb
),
(
  'successfactors','SAP SuccessFactors',true,false,
  'https://{host}[/{brand}]/search/?locale={locale}&sortColumn=id&sortDirection=asc&startrow={n}; POST https://{host}/services/recruiting/v1/jobs; https://{host}[/{brand}]/job/{slug}/{id}[-{locale}]/',
  'https://{host}[/{brand}]/search/',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated SAP SuccessFactors Career Site Builder site on the employer''s careers domain. tenant_key is the site host, plus /<brand> for a brand site and ?locale=<ll_CC> for a locale other than en_US (one locale is one board: each language lists its own job IDs); the source''s recorded public_jobs_url must be https on that host and under that brand path. Legacy career<N>.successfactors.com portals and bare company IDs are not readable. The site''s search page tells the generation apart: a classic site renders its results (startrow paging sorted by job ID, "Results 1 - 25 of N" or the tiles'' jobRecordsFound); a Unify site loads them from POST /services/recruiting/v1/jobs (pageNumber paging sorted by date, totalJobs). Every page must report the same total and be full before the last, and the distinct job IDs must equal the total, or the source is ats_inventory_incomplete; a page that is not this locale''s Career Site Builder page is ats_career_site_unverified; a Unify brand site is ats_inventory_unverifiable. The RSS feed (20 items) and sitemaps are never read. Bodies come from each job page (JSON-LD, schema.org microdata or Unify layout fields); a closed posting redirects to the error page or shows a not-available notice. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Classic job pages: microdata datePosted (a Java date at the site''s local midnight) kept as a calendar day. Unify sites: the en_US listing posting start date (M/D/YY) as a calendar day; other locales have no date.","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"the site''s job ID: the number in a classic job path /job/<slug>/<id>/ or the Unify job ID in /job/<slug>/<id>-<locale>/","posting_url":"the job page as the site links it","detail_bodies":true,"board_scope":"one locale of one career site (and brand path)","listing_sort":{"classic":"id asc","unify":"date"}}'::jsonb
),
(
  'workable','Workable',true,false,
  'POST https://apply.workable.com/api/v3/accounts/{slug}/jobs; https://apply.workable.com/api/v2/accounts/{slug}/jobs/{shortcode}',
  'https://apply.workable.com/{slug}/',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated Workable job board. tenant_key is the account slug of apply.workable.com/<slug>/ (lower case). The listing is the board''s own POST /api/v3/accounts/<slug>/jobs: total on every page, the next page by the nextPage token sent back as token; the distinct shortcodes must equal total or the source is ats_inventory_incomplete (above 1,000 ats_inventory_truncated). Bodies, locations and an annual salary range come from GET /api/v2/accounts/<slug>/jobs/<shortcode>; a posting no longer published or a 404 is closed before detail. Workable answers bursts with 429, so details are read two at a time. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"published is the day the posting was published (midnight UTC), kept as a calendar day.","preferred_field":"published"},"stable_external_id":true,"external_id":"shortcode (the ID in /<slug>/j/<shortcode>/)","posting_url":"https://apply.workable.com/<slug>/j/<shortcode>/","detail_bodies":true,"structured_pay":"salary_from/salary_to when salary_frequency is year"}'::jsonb
),
(
  'jobvite','Jobvite',true,false,
  'https://jobs.jobvite.com/{slug}/search/?p={n}; https://jobs.jobvite.com/{slug}/job/{id}',
  'https://jobs.jobvite.com/{slug}/jobs',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated Jobvite career site on jobs.jobvite.com. tenant_key is the company slug (lower case). The careers page (/<slug>/jobs) cuts long categories short, so the listing is the site''s own search: /<slug>/search/?p=<n> from 0, "<a>-<b> of <N>", the page size the site sets (50). Every page must report the same N and its own first position and be full before the last, and the distinct job IDs must equal N (ats_inventory_incomplete; above 5,000 ats_inventory_truncated). A slug Jobvite does not know redirects to its search portal: ats_portal_redirected. Bodies, every location, datePosted and an annual baseSalary come from each job page''s JSON-LD JobPosting (identifier = the job ID); a closed posting redirects with error=404 and is closed before detail. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Job-page JSON-LD datePosted (a calendar day).","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"the job ID in /<slug>/job/<id>","posting_url":"https://jobs.jobvite.com/<slug>/job/<id>","detail_bodies":true,"structured_pay":"JSON-LD baseSalary with unitText YEAR only"}'::jsonb
),
(
  'paylocity','Paylocity',true,false,
  'https://recruiting.paylocity.com/Recruiting/Jobs/All/{guid}; https://recruiting.paylocity.com/Recruiting/Jobs/Details/{jobId}',
  'https://recruiting.paylocity.com/Recruiting/Jobs/All/{guid}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated Paylocity job board. tenant_key is the company GUID of recruiting.paylocity.com/Recruiting/Jobs/All/<guid> (lower case). That page carries the whole board in its page data (window.pageData.Jobs); internal postings are left out. The JSON feed (/recruiting/v2/api/feed/jobs/<guid>) answers empty unless the employer enabled it and is never read. An unknown GUID redirects to the job-not-found page: ats_career_site_unverified. Bodies and an annual baseSalary come from each posting page''s JSON-LD JobPosting, whose og:url must name the job; a closed posting redirects to the job-not-found page and is closed before detail. Paylocity answers bursts with 429. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"PublishedDate in the board page data is a zoned instant.","preferred_field":"PublishedDate"},"stable_external_id":true,"external_id":"JobId","posting_url":"https://recruiting.paylocity.com/Recruiting/Jobs/Details/<JobId>","detail_bodies":true,"structured_pay":"JSON-LD baseSalary with unitText YEAR only"}'::jsonb
),
(
  'paycom','Paycom',true,false,
  'https://www.paycomonline.net/v4/ats/web.php/portal/{key}/career-page; POST https://portal-applicant-tracking.{region}.paycomonline.net/api/ats/job-posting-previews/search; https://portal-applicant-tracking.{region}.paycomonline.net/api/ats/job-postings/{jobId}',
  'https://www.paycomonline.net/v4/ats/web.php/portal/{key}/career-page',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated Paycom career page. tenant_key is the 32-hex client key (upper case) of paycomonline.net/v4/ats/web.php/portal/<KEY>/career-page (older links: /v4/ats/web.php/jobs?clientkey=<KEY>). The career page hands the visitor a session JWT and the regional portal API host (portal-applicant-tracking.<region>.paycomonline.net, checked against that pattern); a page without them (an unknown key) is ats_career_site_unverified. The listing is POST /api/ats/job-posting-previews/search with that JWT (skip/take 100, jobPostingPreviewsCount on every page, which must agree; the distinct job IDs must equal it). Bodies come from GET /api/ats/job-postings/<jobId>, whose jobId and client code must be this board''s and whose Google job JSON must name this job''s portal page; it supplies datePosted and an annual baseSalary. A 404 is closed before detail. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"googleJobJson datePosted in the posting record (a calendar day); the listing has none.","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"jobId","posting_url":"https://www.paycomonline.net/v4/ats/web.php/portal/<KEY>/jobs/<jobId>","detail_bodies":true,"session":"career-page JWT as the Authorization header","structured_pay":"googleJobJson baseSalary with unitText YEAR only"}'::jsonb
),
(
  'bamboohr','BambooHR',true,false,
  'https://{sub}.bamboohr.com/careers/list; https://{sub}.bamboohr.com/careers/{id}/detail',
  'https://{sub}.bamboohr.com/careers',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated BambooHR careers site. tenant_key is the company subdomain of <sub>.bamboohr.com (lower case). The listing is the careers app''s own GET /careers/list (the whole board, no paging); meta.totalCount must equal the rows served (ats_inventory_incomplete; above 2,000 ats_inventory_truncated). A row without an ID or title is skipped. An unknown subdomain redirects to www.bamboohr.com: ats_career_site_unverified. Bodies, the address, the employment status and datePosted come from GET /careers/<id>/detail, whose share URL must name this job; a 404 or an opening no longer Open is closed before detail. locationType 1 is a remote opening. Compensation is free text and is never mapped to a salary. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Detail datePosted (a calendar day).","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"the job opening ID in /careers/<id>","posting_url":"https://<sub>.bamboohr.com/careers/<id>","detail_bodies":true,"structured_pay":"none (compensation is free text, kept in raw_payload)"}'::jsonb
),
(
  'jazzhr','JazzHR',true,false,
  'https://app.jazz.co/feeds/export/jobs/{sub}',
  'https://{sub}.applytojob.com/apply',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated JazzHR career page on <sub>.applytojob.com. tenant_key is the company subdomain (lower case). JazzHR publishes the whole board, bodies included, as one XML feed: GET https://app.jazz.co/feeds/export/jobs/<sub> (no paging, Open jobs only, above 2,000 ats_inventory_truncated); no detail request is made. The external ID is the board code in the job link /apply/<code>/<slug>; a job without a code or title is skipped. An unknown subdomain answers 404: ats_career_site_unverified. The feed carries no posting date and no structured pay. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"The feed carries no posting date.","preferred_field":null},"stable_external_id":true,"external_id":"the board code in /apply/<code>/<slug>","posting_url":"https://<sub>.applytojob.com/apply/<code>","detail_bodies":false,"structured_pay":"none"}'::jsonb
),
(
  'paycor','Paycor Recruiting',true,false,
  'https://recruitingbypaycor.com/career/CareerAtomFeed.action?clientId={id}',
  'https://recruitingbypaycor.com/career/CareerHome.action?clientId={id}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated Paycor Recruiting career page. tenant_key is the 32-hex client ID (lower case) of recruitingbypaycor.com/career/CareerHome.action?clientId=<id> (older host newton.newtonsoftware.com). Paycor publishes the same board, bodies included, as an Atom feed: GET /career/CareerAtomFeed.action?clientId=<id> (no paging, above 2,000 ats_inventory_truncated); no detail request is made. The external ID is the entry''s 32-hex job ID; an entry without an ID or title is skipped. Each entry''s link points at the employer''s embedding page and is never used. An unknown client ID answers 404: ats_career_site_unverified. published is the requisition''s creation time (reused requisitions keep old dates), so it is a low-confidence date; updated is the update time. The salary text is never mapped to a salary. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Atom published is the requisition creation time (low confidence; reused requisitions keep old dates); updated is the provider update time.","preferred_field":"published"},"stable_external_id":true,"external_id":"the 32-hex job ID (Atom id)","posting_url":"https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=<id>&id=<job>","detail_bodies":false,"structured_pay":"none (newton:salary text kept in raw_payload)"}'::jsonb
)
on conflict (provider_key) do update set
  name=excluded.name,
  public_read_supported=excluded.public_read_supported,
  auth_required_for_public_read=excluded.auth_required_for_public_read,
  endpoint_template=excluded.endpoint_template,
  careers_url_pattern=excluded.careers_url_pattern,
  adapter_module=excluded.adapter_module,
  notes=excluded.notes,
  capabilities=excluded.capabilities,
  updated_at=now();

insert into career.search_method(method_key,name,method_type,active,priority,config,learned_notes,metrics)
values
  ('direct_ats_watchlist','Direct ATS Watchlist','deterministic_ats',true,100,
   '{"description":"Query known company ATS tenants directly before broad discovery."}'::jsonb,
   '["Promote companies to the active person''s watchlist when that person likes or applies to a role."]'::jsonb,'{}'::jsonb),
  ('gmail_application_monitor','Gmail Application Monitor','email_monitor',true,90,
   '{"scope":"recent application acknowledgements, recruiter responses, assessments, rejections, interview requests"}'::jsonb,
   '[]'::jsonb,'{}'::jsonb),
  ('official_web_discovery','Official Career Web Discovery','web_discovery',true,80,
   '{"final_source":"official employer career page or employer-controlled ATS"}'::jsonb,
   '["Use discovery to find new companies, then persist their ATS tenant for future deterministic checks."]'::jsonb,'{}'::jsonb),
  ('official_page_fallback','Official ATS/Careers Page Fallback','page_fallback',true,70,
   '{"use_when":"ATS API is unavailable, empty, or unverified"}'::jsonb,
   '[]'::jsonb,'{}'::jsonb)
on conflict (method_key) do update set
  name=excluded.name,
  method_type=excluded.method_type,
  active=excluded.active,
  priority=excluded.priority,
  config=excluded.config,
  learned_notes=excluded.learned_notes,
  metrics=excluded.metrics,
  updated_at=now();

