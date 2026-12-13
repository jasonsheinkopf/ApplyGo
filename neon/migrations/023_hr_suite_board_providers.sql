-- Provider catalog for the HR-suite board adapters in supabase/functions/applygo-mcp/hr-suite-boards.mjs:
-- ADP Recruiting (MyJobs and Workforce Now), UKG Pro Recruiting (UltiPro) and Jibe career sites.
-- adp_recruiting and ukg_pro already exist in installations that recorded them as provider
-- identity only (ukg_pro with public_read_supported=false); they are brought up to date. jibe is new.
-- career.company_job_source.provider_key references career.ats_provider. Same rows as supabase/seed.sql.
-- Existing sources are not changed: an operator rekeys and promotes each one to public_api.

insert into career.ats_provider(
  provider_key,name,public_read_supported,auth_required_for_public_read,
  endpoint_template,careers_url_pattern,adapter_module,notes,capabilities
) values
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
