-- Neon twin of supabase/migrations/20261024100000_dayforce_public_jobfeeds_provider.sql (same statement).
-- Enable the Dayforce public JobFeeds adapter after its ApplyGo MCP code is deployed.
-- Dayforce's authenticated HCM API is NOT used: this is the public job-board feed.
-- A tenant_key is <namespace>/<exact-career-site-code>, e.g. wafna/USACAREERSITE.
-- A feed can include several career sites with duplicate requisitions; the adapter
-- filters ClientSiteXRefCode before mapping ReferenceNumber to a stable posting ID.
insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values (
  'dayforce','Dayforce',true,false,
  'https://www.dayforcehcm.com/api/{namespace}/V1/JobFeeds',
  'https://jobs.dayforcehcm.com/en-US/{namespace}/{site}',
  'supabase/functions/applygo-mcp/ats-fetch.mjs',
  'Public, unauthenticated JobFeeds returns a complete JSON array including multiple career sites. tenant_key must be <namespace>/<exact-site-code>. The ApplyGo MCP adapter filters by ClientSiteXRefCode, validates each employer-hosted job URL and numeric ReferenceNumber, and fails closed if the configured site is absent. The public feed has full descriptions and DatePosted. Missing postings are not retired on a failed fetch. Ingested through applygo-mcp only; the separate background hydrator is not enabled for Dayforce.',
  '{"freshness":{"rule":"DatePosted is the employer public feed posting date. The timestamp has no time-zone offset, so use its calendar day with day precision; never infer an instant from its hour.","preferred_field":"DatePosted","precision":"day"},"stable_external_id":true,"external_id":"site-scoped ReferenceNumber","site_scoped":true,"complete_feed":true,"max_bytes":5000000}'::jsonb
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
