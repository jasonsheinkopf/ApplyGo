-- Provider catalog for the small-employer board adapters in
-- supabase/functions/applygo-mcp/small-employer-boards.mjs: BambooHR, JazzHR and Paycor Recruiting.
-- jazzhr already exists in installations as provider identity only (public_read_supported=false),
-- and installations may have recorded the others the same way; all three become supported
-- public-read providers. Same rows as supabase/seed.sql.
-- Existing sources are not changed: an operator rekeys each one (BambooHR subdomain, JazzHR
-- subdomain, Paycor client ID) and promotes it to public_api.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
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
