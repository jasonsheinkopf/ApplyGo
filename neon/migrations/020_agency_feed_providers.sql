-- Provider catalog for the staffing-agency feed adapters: Manatal careers-page.com boards and
-- WordPress job posts read through the REST API or the RSS feed. career.company_job_source.provider_key
-- references career.ats_provider. Same rows as supabase/seed.sql; existing rows are brought up to date.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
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
  'Public WordPress RSS feed of a job post type on the employer''s own site; no auth. tenant_key is <host>/<post_type>[?s=<words joined by +>]. Items carry the full body (content:encoded); job pages are never fetched. The feed keeps old posts with no open/closed flag, so it is read as a recency window (120 days, at most 20 pages) and a posting missing from it is never treated as closed. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"pubDate is the post publication date.","preferred_field":"pubDate"},"stable_external_id":true,"external_id":"numeric last segment of the item link, else the guid post id","self_hosted":true,"listing_scope":"recency_window","window_days":120,"max_pages":20}'::jsonb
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
