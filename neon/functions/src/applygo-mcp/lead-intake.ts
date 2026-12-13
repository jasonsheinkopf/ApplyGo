// ingest_lead_email (#1339): deterministic intake for "These jobs are for ApplyGo" lead emails.
// Runs inside callTool's single write transaction. Every sub-write is a named control
// operation with its own mcp_operation receipt whose request_id derives from the Gmail
// message_id, so a retried or overlapping run replays instead of duplicating, and the
// processed checkpoint can cite committed operation request IDs.
import {error, hash} from './db.ts';
import {runControl} from './control.ts';
import {parseLeadEmail, normalizeCompanies, normalizeName, leadJobIdentity, SUPPORTED_PROVIDERS, MAX_COMPANIES, MAX_JOBS} from './lead-email.mjs';

export const LEAD_INTAKE_CONTRACT = 'lead_email_intake_v1';
export const LEAD_LINK_CONTRACT = 'lead_job_link_v1';

// The rows career.manual_lead_dashboard_verified gates (same lists as that SQL function).
const MANUAL_VIA = ['user_supplied', 'gmail', 'email', 'manual', 'chat'];
const MANUAL_SOURCE = ['user_submitted_lead', 'gmail', 'email', 'manual', 'chat'];
export function isManualLead(job: any) {
 const via = String(job?.discovered_via || '').toLowerCase(), source = String(job?.source || '').toLowerCase();
 return MANUAL_VIA.includes(via) || source.startsWith('user_supplied') || MANUAL_SOURCE.includes(source);
}

// Link a manual/Gmail lead to the canonical source of the exact requisition its URL names (#1367).
// The dashboard shows such a lead only once its (job_source_id, external_job_id) has an active
// ATS snapshot, so a lead with a supported job URL must carry that pair; the ATS sweep then
// confirms it on the official board. Nothing here marks a lead verified or fresh. Returns
// {status, ...}; only status 'link' carries values to write. Every other status leaves the row
// unlinked, so it stays hidden until a person or the resolution lane connects it:
//  not_manual_lead | already_linked | no_supported_job_url | no_active_source |
//  conflicting_link (the row names another source or requisition) |
//  company_mismatch (the row names another company) |
//  duplicate_requisition (another row of this person already holds that requisition).
export async function planLeadLink(tx: any, personId: string, job: any) {
 if (!isManualLead(job)) return {status: 'not_manual_lead'};
 if (job.job_source_id && job.external_job_id) return {status: 'already_linked'};
 const identity = job.url ? leadJobIdentity(job.url) : null;
 if (!identity) return {status: 'no_supported_job_url'};
 const base = {provider: identity.provider, tenant: identity.tenant, external_job_id: identity.external_job_id};
 const source = await companyByBoard(tx, personId, identity.provider, identity.tenant);
 if (!source) return {status: 'no_active_source', ...base};
 const out = {...base, job_source_id: source.source_id, company_id: source.company_id};
 if ((job.job_source_id && job.job_source_id !== source.source_id) || (job.external_job_id && job.external_job_id !== identity.external_job_id)) return {status: 'conflicting_link', ...out};
 if (job.company_id && job.company_id !== source.company_id) return {status: 'company_mismatch', ...out};
 const [dup] = await tx`select id::text from career.job_posting where person_id=${personId} and job_source_id=${source.source_id}::uuid and external_job_id=${identity.external_job_id} and (${job.id || null}::uuid is null or id<>${job.id || null}::uuid) limit 1`;
 if (dup) return {status: 'duplicate_requisition', duplicate_job_id: dup.id, ...out};
 return {status: 'link', ...out};
}

export const LEAD_LINK_SCAN_LIMIT = 500;
// Person-scoped backfill (link_lead_jobs): plan or apply planLeadLink for every unlinked manual
// lead of one person. Idempotent: a linked row is never a candidate again, so a second run
// links nothing. dry_run reports the same plan without writing.
export async function linkLeadJobs(tx: any, a: any) {
 const dryRun = a.dry_run === true;
 const limit = Math.min(Number.isInteger(a.limit) ? a.limit : LEAD_LINK_SCAN_LIMIT, LEAD_LINK_SCAN_LIMIT);
 const rows = await tx`select id::text,url,source,discovered_via,company_id::text,job_source_id::text,external_job_id from career.job_posting
  where person_id=${a.person_id} and url is not null and (job_source_id is null or nullif(external_job_id,'') is null)
   and (lower(coalesce(discovered_via,'')) = any(${MANUAL_VIA}::text[]) or lower(coalesce(source,'')) like 'user_supplied%' or lower(coalesce(source,'')) = any(${MANUAL_SOURCE}::text[]))
  order by discovered_at,id limit ${limit + 1}`;
 const counts: Record<string, number> = {};
 const jobs: any[] = [];
 const planned = new Map<string, string>();
 // Two unlinked rows naming one requisition: only the first is linked; the other reports the duplicate.
 for (const row of rows.slice(0, limit)) {
  const plan: any = await planLeadLink(tx, a.person_id, {...row, external_job_id: row.external_job_id || null});
  const key = plan.status === 'link' ? `${plan.job_source_id}|${plan.external_job_id}` : '';
  if (key && planned.has(key)) { plan.status = 'duplicate_requisition'; plan.duplicate_job_id = planned.get(key); }
  else if (key) planned.set(key, row.id);
  if (plan.status === 'link' && !dryRun) {
   const [done] = await tx`update career.job_posting set job_source_id=${plan.job_source_id}::uuid,external_job_id=${plan.external_job_id},company_id=coalesce(company_id,${plan.company_id}::uuid),
     description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||${tx.json({_lead_link: {contract: LEAD_LINK_CONTRACT, provider: plan.provider, tenant: plan.tenant, method: 'link_lead_jobs'}})}
    where id=${row.id}::uuid and person_id=${a.person_id} and (job_source_id is null or nullif(external_job_id,'') is null) returning id`;
   if (!done) plan.status = 'already_linked';
  }
  const status = plan.status === 'link' ? (dryRun ? 'would_link' : 'linked') : plan.status;
  counts[status] = (counts[status] || 0) + 1;
  jobs.push({job_id: row.id, status, provider: plan.provider || null, tenant: plan.tenant || null, external_job_id: plan.external_job_id || null, job_source_id: plan.job_source_id || null, ...(plan.duplicate_job_id ? {duplicate_job_id: plan.duplicate_job_id} : {})});
 }
 return {contract: LEAD_LINK_CONTRACT, dry_run: dryRun, scanned: jobs.length, more: rows.length > limit, counts, jobs,
  next_step: 'Linked leads appear on the dashboard after an ATS sweep of their source observes the posting (active ats_job_snapshot). Unlinked statuses stay hidden.'};
}
export const leadRequestId = (messageId: string) => `lead-email:${String(messageId).trim().slice(0, 150)}`;

const short = (s: string, max: number) => s.length > max ? s.slice(0, max) : s;

// The company that already owns an active source for this board (provider + tenant, tenant
// case-insensitive). Sources are shared catalog rows, so any company's active source counts;
// a company this person already watches wins, then a public_api row, then the oldest.
// The board tenant identifies the employer more reliably than a name parsed from prose (#1359).
async function companyByBoard(tx: any, personId: string, provider: string, tenant: string) {
 const [row] = await tx`select s.id::text as source_id,c.id::text as company_id,c.canonical_name,c.normalized_name from career.company_job_source s join career.company c on c.id=s.company_id where s.active and s.provider_key=${provider} and lower(s.tenant_key)=lower(${tenant}) order by exists(select 1 from career.person_company_watch w where w.person_id=${personId} and w.company_id=s.company_id and w.active) desc,(s.retrieval_mode='public_api') desc,s.created_at,s.id limit 1`;
 return row || null;
}

// Validate the tool input and parse the companies it names. Pure; throws before any write.
export function planLeadEmail(a: any) {
 const messageId = typeof a.message_id === 'string' ? a.message_id.trim() : '';
 if (!messageId || messageId.length > 200) error('invalid_message_id');
 if (a.received_at != null && (typeof a.received_at !== 'string' || !Number.isFinite(Date.parse(a.received_at)))) error('invalid_received_at');
 const hasBody = typeof a.body === 'string' && a.body.trim() !== '';
 const hasCompanies = Array.isArray(a.companies);
 if (hasBody === hasCompanies) error('lead_email_body_or_companies_required');
 const parsed = hasBody ? parseLeadEmail(a.body) : {format: 'companies', unassigned_jobs: [], ...normalizeCompanies(a.companies)};
 if (parsed.companies.length > MAX_COMPANIES) throw Object.assign(new Error('lead_email_too_many_companies'), {status: 400, details: {companies: parsed.companies.length, max: MAX_COMPANIES, action: 'Pass the companies in pre-parsed batches with distinct request_ids; nothing was written.'}});
 const jobCount = parsed.unassigned_jobs.length + parsed.companies.reduce((n: number, c: any) => n + c.jobs.length, 0);
 if (jobCount > MAX_JOBS) throw Object.assign(new Error('lead_email_too_many_jobs'), {status: 400, details: {jobs: jobCount, max: MAX_JOBS}});
 if (!parsed.companies.length && !parsed.unassigned_jobs.length) throw Object.assign(new Error('lead_email_no_leads_found'), {status: 400, details: {format: parsed.format, warnings: parsed.warnings, action: 'Nothing was written. Process this email by hand, or ask the lane to add a applygo-leads block (docs/automation/discovery-lanes.md).'}});
 return {messageId, parsed};
}

// One idempotent sub-operation: replay the committed receipt or run the control and record it.
async function subOperation(tx: any, a: any, g: any, canonical: (x: any) => string, tool: string, requestId: string, args: any) {
 const input = {...args, person_id: a.person_id, request_id: requestId};
 const inputHash = await hash(canonical(input));
 const [old] = await tx`select input_hash,result from career.mcp_operation where person_id=${a.person_id} and tool=${tool} and request_id=${requestId}`;
 if (old) {
  if (old.input_hash !== inputHash) throw Object.assign(new Error('lead_email_operation_conflict'), {status: 409, details: {tool, request_id: requestId, action: 'This message was already ingested with different content for this company. Review it by hand; nothing in this call was written.'}});
  return {result: old.result, replayed: true};
 }
 const result = await runControl(tx, {...input, action: tool});
 await tx`insert into career.mcp_operation(person_id,tool,request_id,input_hash,grant_id,result) values(${a.person_id},${tool},${requestId},${inputHash},${g.id},${tx.json(result)})`;
 return {result, replayed: false};
}

export async function ingestLeadEmail(tx: any, a: any, g: any, canonical: (x: any) => string) {
 const {messageId, parsed} = planLeadEmail(a);
 const base = leadRequestId(messageId);
 const provenance = {message_id: messageId, thread_id: a.thread_id || null, received_at: a.received_at || null};
 // A message an operator (or another worker) already processed outside this tool is left alone.
 const [existing] = await tx`select status,evidence from career.mcp_email_checkpoint where person_id=${a.person_id} and message_id=${messageId}`;
 if (existing && existing.status === 'processed' && existing.evidence?.intake_contract !== LEAD_INTAKE_CONTRACT) {
  return {contract: LEAD_INTAKE_CONTRACT, message_id: messageId, already_processed: true, checkpoint: {message_id: messageId, status: existing.status}, companies: [], job_candidates: [], operation_request_ids: []};
 }
 const operationIds: string[] = [];
 const companies: any[] = [];
 const candidates: any[] = [];
 const counts = {companies_mentioned: parsed.companies.length, sources_upserted: 0, sources_already_known: 0, resolution_handoffs: 0, exact_jobs_mentioned: 0};
 const usedKeys = new Set<string>();
 for (const lead of parsed.companies) {
  const normalized = normalizeName(lead.name);
  let key = short(normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company', 80);
  for (let i = 2; usedKeys.has(key); i++) key = `${key.replace(/~\d+$/, '')}~${i}`;
  usedKeys.add(key);
  // A board already active under some company names that company, whatever the email calls it:
  // never create a second company (and a duplicate source) for the same tenant.
  const supported = SUPPORTED_PROVIDERS.includes(lead.ats_provider) && lead.tenant;
  const byBoard = supported ? await companyByBoard(tx, a.person_id, lead.ats_provider, lead.tenant) : null;
  // Keep an existing company's canonical spelling; the email's spelling must not rename it.
  const [known] = byBoard ? [byBoard] : await tx`select canonical_name from career.company where normalized_name=${normalized}`;
  const watchId = `${base}:watch:${key}`;
  const watch = await subOperation(tx, a, g, canonical, 'upsert_company_watch', watchId, {
   canonical_name: known?.canonical_name || lead.name, normalized_name: byBoard ? byBoard.normalized_name : normalized, priority: 50, discovered_via: 'lead_email',
   reason: short(`Lead email ${messageId}${lead.description ? `: ${lead.description}` : ''}${lead.roles.length ? ` (roles: ${lead.roles.join('; ')})` : ''}`, 1000),
   metadata: {lead_email: {...provenance, careers_url: lead.careers_url, location: lead.location, roles: lead.roles, pay: lead.pay, notes: lead.notes}}
  });
  operationIds.push(watchId);
  const companyId = watch.result.company.id;
  const entry: any = {name: lead.name, normalized_name: byBoard ? byBoard.normalized_name : normalized, company_id: companyId, ...(byBoard ? {matched_by: 'board_tenant', matched_company: byBoard.canonical_name} : {}), careers_url: lead.careers_url, ats_provider: lead.ats_provider, ats_claim: lead.ats_claim, tenant: lead.tenant, board_url: lead.board_url, operation_request_ids: [watchId]};
  // Supported provider with a tenant: a public_api source, unless the company already has one.
  let reason = '';
  if (supported) {
   const sourceId = `${base}:source:${key}`;
   const sourceArgs = {
    company_id: companyId, provider_key: lead.ats_provider, tenant_key: lead.tenant, public_jobs_url: lead.board_url,
    discovery_method: 'lead_email', active: true, priority: 50, retrieval_mode: 'public_api',
    metadata: {lead_email: provenance, verification: 'unverified_lead_email', careers_url: lead.careers_url}
   };
   const sources = await tx`select id::text,provider_key,tenant_key,active,retrieval_mode from career.company_job_source where company_id=${companyId}::uuid`;
   const same = sources.find((s: any) => s.provider_key === lead.ats_provider && String(s.tenant_key).toLowerCase() === lead.tenant.toLowerCase());
   const otherActive = sources.find((s: any) => s !== same && s.active && s.retrieval_mode === 'public_api');
   const [ownReceipt] = await tx`select 1 as found from career.mcp_operation where person_id=${a.person_id} and tool='upsert_company_job_source' and request_id=${sourceId}`;
   if (ownReceipt) {
    // This message created the source earlier: replay that receipt (or refuse changed input) so ids stay stable.
    const source = await subOperation(tx, a, g, canonical, 'upsert_company_job_source', sourceId, sourceArgs);
    operationIds.push(sourceId); entry.operation_request_ids.push(sourceId);
    entry.outcome = 'source_upserted'; entry.source_id = source.result.source.id; counts.sources_upserted++;
   } else if ((same && same.active && same.retrieval_mode === 'public_api') || (byBoard && same?.active && same.id === byBoard.source_id)) {
    // Includes a board found under another spelling of the company: report it, never duplicate it.
    entry.outcome = 'source_already_known'; entry.source_id = same.id; counts.sources_already_known++;
   } else if (same) {
    // A deactivated (or non-API) row was set that way for a reason; an email does not change it.
    reason = same.active ? 'lead_names_non_api_source' : 'lead_names_inactive_source'; entry.source_id = same.id;
   } else if (otherActive) {
    // An email does not overwrite a verified source (gmail-lifecycle-intake.md, company registration rule 6).
    reason = 'lead_conflicts_with_active_source'; entry.conflicting_source_id = otherActive.id;
   } else {
    const source = await subOperation(tx, a, g, canonical, 'upsert_company_job_source', sourceId, sourceArgs);
    operationIds.push(sourceId); entry.operation_request_ids.push(sourceId);
    entry.outcome = 'source_upserted'; entry.source_id = source.result.source.id; counts.sources_upserted++;
   }
  } else {
   reason = SUPPORTED_PROVIDERS.includes(lead.ats_provider) ? 'supported_provider_without_tenant' : 'unknown_or_unsupported_ats';
  }
  if (reason) {
   const issueId = `${base}:issue:${key}`;
   const fingerprint = `ats_resolution:${a.person_id}:${companyId}`;
   await subOperation(tx, a, g, canonical, 'enqueue_worker_issue', issueId, {
    fingerprint, issue_type: 'ats_resolution', priority: 60, source_worker: 'lead_email_intake', entity_type: 'company', entity_key: companyId,
    subject: short(`Resolve job board for ${lead.name}`, 300),
    description: short(`A lead email named ${lead.name} but ApplyGo could not connect a searchable board (${reason}). Find the official careers source and provider per playbooks/discovery/lane-ats-resolution.md.`, 2000),
    evidence: {reason, careers_url: lead.careers_url, ats_provider: lead.ats_provider, ats_claim: lead.ats_claim, tenant: lead.tenant, board_url: lead.board_url, existing_source_id: entry.source_id || entry.conflicting_source_id || null, lead_email: provenance}
   });
   operationIds.push(issueId); entry.operation_request_ids.push(issueId);
   entry.outcome = 'resolution_enqueued'; entry.reason = reason; entry.issue_fingerprint = fingerprint; counts.resolution_handoffs++;
  }
  companies.push(entry);
  for (const job of lead.jobs) candidates.push({...job, company: lead.name, company_id: companyId});
 }
 for (const job of parsed.unassigned_jobs) candidates.push({...job, company: null, company_id: null});
 counts.exact_jobs_mentioned = candidates.length;
 // Job URLs are discovery leads only (playbooks/search/manual-lead-intake.md); nothing here recommends them.
 const jobCandidates = candidates.map(c => ({...c, review_state: 'unverified_lead', next_step: 'Dedupe with get_jobs(url), then verify through playbooks/search/manual-lead-intake.md.'}));
 // processed only when every company produced committed operations; jobs with no company need a person.
 const status = companies.length && !parsed.unassigned_jobs.length ? 'processed' : 'partial';
 if (status === 'processed') {
  const [{count}] = await tx`select count(distinct request_id)::int as count from career.mcp_operation where person_id=${a.person_id} and request_id=any(${operationIds}::text[])`;
  if (count !== new Set(operationIds).size) error('checkpoint_operations_not_committed');
 }
 const evidence = {
  intake_contract: LEAD_INTAKE_CONTRACT, parse_format: parsed.format, received_at: a.received_at || null,
  operation_request_ids: operationIds, lead_usefulness: counts,
  companies: companies.map(c => ({name: c.name, company_id: c.company_id, matched_by: c.matched_by || null, outcome: c.outcome, reason: c.reason || null, source_id: c.source_id || null, issue_fingerprint: c.issue_fingerprint || null})),
  job_candidates: jobCandidates.map(j => ({url: j.url, company: j.company, title: j.title, external_job_id: j.external_job_id})),
  warnings: parsed.warnings
 };
 const [checkpoint] = await tx`insert into career.mcp_email_checkpoint(person_id,message_id,thread_id,classification,status,evidence) values(${a.person_id},${messageId},${a.thread_id || null},'company_lead',${status},${tx.json(evidence)}) on conflict(person_id,message_id) do update set thread_id=coalesce(excluded.thread_id,career.mcp_email_checkpoint.thread_id),classification=excluded.classification,status=case when career.mcp_email_checkpoint.status='processed' then 'processed' else excluded.status end,evidence=career.mcp_email_checkpoint.evidence||excluded.evidence,updated_at=now() returning message_id,thread_id,classification,status,evidence`;
 return {contract: LEAD_INTAKE_CONTRACT, message_id: messageId, format: parsed.format, companies, job_candidates: jobCandidates, operation_request_ids: operationIds, lead_usefulness: counts, checkpoint, warnings: parsed.warnings};
}
