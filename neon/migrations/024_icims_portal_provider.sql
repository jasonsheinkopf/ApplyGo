-- Provider catalog for the iCIMS career-portal adapter (supabase/functions/applygo-mcp/icims-boards.mjs)
-- and the WordPress RSS job-page location read (agency-feeds.mjs). icims already exists in every
-- installation as provider identity only (public_read_supported=false); it becomes a supported
-- public-read provider. wordpress_rss keeps its recency window; its notes now say that an item
-- whose body names no location reads that one job page. Same rows as supabase/seed.sql.
-- Existing sources are not changed: an operator rekeys and promotes each one to public_api.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
(
  'icims','iCIMS',true,false,
  'https://{portal}.icims.com/jobs/search?ss=1[&searchPositionType={n}]&pr={page}&in_iframe=1; https://{portal}.icims.com/jobs/{id}/job?in_iframe=1',
  'https://{portal}.icims.com/jobs/search',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated iCIMS career portal (server-rendered HTML; iCIMS has no public listing API). tenant_key is the portal subdomain, plus ?searchPositionType=<n> for one company of a multi-company portal; a legacy key written as <portal>.icims.com is read as the subdomain, and a key without a filter takes the searchPositionType of its recorded board URL on the same portal. The listing is the portal''s own search pages (pr from 0, "Page n of N", the page size the portal sets); every page must report the same N and full pages before the last, or the source is ats_inventory_incomplete. A filtered board must show its filter selected (an unknown option answers the whole portal): ats_career_site_unverified otherwise. A portal that moved to another careers site answers with a script redirect: ats_portal_redirected. Each body is the JSON-LD JobPosting of the posting page; a closed job answers 410. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"JSON-LD datePosted is the posting day written as local midnight, kept as a calendar day (precision day). Portals without a posting date write the request time two years back (validThrough three years later); that is no date.","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"iCIMS job ID in the posting path /jobs/<id>/","posting_url":"https://<portal>.icims.com/jobs/<id>/job (no title slug)","detail_bodies":true,"structured_pay":"JSON-LD baseSalary only when its unitText is YEAR"}'::jsonb
),
(
  'wordpress_rss','WordPress job feed (RSS)',true,false,
  'https://{host}/feed/?post_type={post_type}&s={query}',
  '%/feed/?post_type=%',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public WordPress RSS feed of a job post type on the employer''s own site; no auth. tenant_key is <host>/<post_type>[?s=<words joined by +>]. Items carry the full body (content:encoded). An item whose body names no location reads its own job page on the same host for one (JSON-LD jobLocation, a "Job Location" table or list row, or WP Job Manager''s location field), at most 40 pages per read, newest first; a page that redirects elsewhere or 404s is a posting closed before detail. The feed keeps old posts with no open/closed flag, so it is read as a recency window (120 days, at most 20 pages) and a posting missing from it is never treated as closed. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"pubDate is the post publication date.","preferred_field":"pubDate"},"stable_external_id":true,"external_id":"numeric last segment of the item link, else the guid post id","self_hosted":true,"listing_scope":"recency_window","window_days":120,"max_pages":20,"location_from_job_page":{"when":"the item body has no Location line","max_pages":40}}'::jsonb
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
