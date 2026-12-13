-- Registers Dover in the provider catalog. career.company_job_source.provider_key references
-- career.ats_provider, so a 'dover' source cannot be saved until this row exists. Same row as
-- supabase/seed.sql; an existing row is brought up to date.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
)
values (
  'dover','Dover',true,false,
  'https://app.dover.io/api/v1/careers-page/{tenant}/jobs',
  'https://app.dover.com/%/careers/{tenant}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public careers-page JSON API; no auth. tenant_key is the careers-page UUID. The page record names the employer and job-link slug; the listing (paged by next links) has no bodies; GET /api/v1/inbound/application-portal-job/<id> serves the description and pay. Ingested through applygo-mcp only.',
  '{"freshness":{"rule":"created is when the job record was made and can predate a repost by years; it is a low-confidence date, never proof of a new posting.","preferred_field":null,"fallback_field":"created","fallback_is_post_date":false},"stable_external_id":true}'::jsonb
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
