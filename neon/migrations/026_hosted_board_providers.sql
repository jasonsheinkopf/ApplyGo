-- Provider catalog for the hosted-board adapters in supabase/functions/applygo-mcp/hosted-boards.mjs:
-- Workable, Jobvite, Paylocity and Paycom. jobvite already exists in installations as provider
-- identity only (public_read_supported=false), and installations may have recorded the others the
-- same way; all four become supported public-read providers. Same rows as supabase/seed.sql.
-- Existing sources are not changed: an operator rekeys each one (Workable account slug, Jobvite
-- company slug, Paylocity company GUID, Paycom client key) and promotes it to public_api.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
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
