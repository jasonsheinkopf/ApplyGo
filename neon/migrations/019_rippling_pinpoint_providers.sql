-- Provider catalog for the Rippling and Pinpoint adapters, and catalog rows brought in line
-- with adapters that already exist: Gem and Workday rows said no public read was supported.
-- career.company_job_source.provider_key references career.ats_provider. Same rows as
-- supabase/seed.sql; existing rows are brought up to date.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
(
  'gem','Gem',true,false,
  'https://api.gem.com/job_board/v0/{tenant}/job_posts/',
  'https://jobs.gem.com/{tenant}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public job-board API (Greenhouse-like job_posts); no auth. The listing carries bodies; GET job_posts/<id> serves one posting. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Use first_published_at. Never treat updated_at alone as proof a job was newly posted.","preferred_field":"first_published_at","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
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
