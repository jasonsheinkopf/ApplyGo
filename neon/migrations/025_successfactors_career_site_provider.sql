-- Provider catalog for the SAP SuccessFactors career-site adapter
-- (supabase/functions/applygo-mcp/successfactors-boards.mjs). successfactors already exists in
-- installations as provider identity only (public_read_supported=false); it becomes a supported
-- public-read provider. Same row as supabase/seed.sql.
-- Existing sources are not changed: an operator rekeys each one to <career site host>[/<brand>]
-- (with its recorded public_jobs_url on that host) and promotes it to public_api.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
(
  'successfactors','SAP SuccessFactors',true,false,
  'https://{host}[/{brand}]/search/?locale={locale}&sortColumn=id&sortDirection=asc&startrow={n}; POST https://{host}/services/recruiting/v1/jobs; https://{host}[/{brand}]/job/{slug}/{id}[-{locale}]/',
  'https://{host}[/{brand}]/search/',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated SAP SuccessFactors Career Site Builder site on the employer''s careers domain. tenant_key is the site host, plus /<brand> for a brand site and ?locale=<ll_CC> for a locale other than en_US (one locale is one board: each language lists its own job IDs); the source''s recorded public_jobs_url must be https on that host and under that brand path. Legacy career<N>.successfactors.com portals and bare company IDs are not readable. The site''s search page tells the generation apart: a classic site renders its results (startrow paging sorted by job ID, "Results 1 - 25 of N" or the tiles'' jobRecordsFound); a Unify site loads them from POST /services/recruiting/v1/jobs (pageNumber paging sorted by date, totalJobs). Every page must report the same total and be full before the last, and the distinct job IDs must equal the total, or the source is ats_inventory_incomplete; a page that is not this locale''s Career Site Builder page is ats_career_site_unverified; a Unify brand site is ats_inventory_unverifiable. The RSS feed (20 items) and sitemaps are never read. Bodies come from each job page (JSON-LD, schema.org microdata or Unify layout fields); a closed posting redirects to the error page or shows a not-available notice. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"Classic job pages: microdata datePosted (a Java date at the site''s local midnight) kept as a calendar day. Unify sites: the en_US listing posting start date (M/D/YY) as a calendar day; other locales have no date.","preferred_field":"datePosted"},"stable_external_id":true,"external_id":"the site''s job ID: the number in a classic job path /job/<slug>/<id>/ or the Unify job ID in /job/<slug>/<id>-<locale>/","posting_url":"the job page as the site links it","detail_bodies":true,"board_scope":"one locale of one career site (and brand path)","listing_sort":{"classic":"id asc","unify":"date"}}'::jsonb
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
