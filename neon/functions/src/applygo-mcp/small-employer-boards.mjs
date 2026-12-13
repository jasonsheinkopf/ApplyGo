// Hosted job boards of three HR suites many small employers use: BambooHR (<sub>.bamboohr.com),
// JazzHR (<sub>.applytojob.com) and Paycor Recruiting (recruitingbypaycor.com). Read by fetchAts
// (ats-fetch.mjs) like any other provider. Pure parsing; ats-fetch.mjs makes every request.
// The database supplies tenants, never URLs: every request URL is a fixed template on the vendor's
// own host built from the validated tenant key (a subdomain or a client ID). Board content is
// untrusted data: it is parsed into posting fields and never followed, and no value from it is
// ever put into a request.
// A posting the board lists without an ID or a title is skipped (and counted) rather than failing
// the whole board; a board where every posting lacks one is not a board this parser understands.
// A present but malformed ID still fails the board (ats_job_identity_missing).
import {decodeEntities, htmlText} from './agency-feeds.mjs';

const unsupported = () => new Error('unsupported_or_unresolved_ats');
const text = value => typeof value === 'string' ? htmlText(value) : '';
// Plain-text bodies are cut at this many characters; a body longer than this is boilerplate.
export const BODY_MAX_CHARS = 60000;
const body = html => { const plain = htmlText(html); return plain.length > BODY_MAX_CHARS ? plain.slice(0, BODY_MAX_CHARS).trim() : plain; };
const joined = parts => parts.map(p => typeof p === 'string' ? decodeEntities(p).replace(/\s+/g, ' ').trim() : '').filter(Boolean).join(', ');
const blank = value => value == null || (typeof value === 'string' && !value.trim());
// An https URL with no credentials or port, else null.
function httpsUrl(raw) {
  let u; try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null;
}
const param = (u, name) => { for (const [k, v] of u.searchParams) if (k.toLowerCase() === name) return v; return null; };
const instant = value => typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
// A calendar day ("2026-09-21") as midnight UTC; a future day is no date.
function calendarDay(value, now = Date.now()) {
  const m = /^(\d{4}-\d{2}-\d{2})$/.exec(String(value ?? '').trim());
  const stamp = m ? new Date(`${m[1]}T00:00:00.000Z`) : null;
  return stamp && !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === m[1] && stamp.getTime() <= now + 86400000 ? stamp.toISOString() : null;
}
const NO_SALARY = {salary_min: null, salary_max: null, salary_currency: null};
const UNDATED = {source_posted_at: null, source_posted_at_confidence: 'unknown', source_posted_at_precision: null};
const EMPLOYMENT = {FULL_TIME: 'Full-time', FULLTIME: 'Full-time', PART_TIME: 'Part-time', PARTTIME: 'Part-time', CONTRACTOR: 'Contract', CONTRACT: 'Contract',
  TEMPORARY: 'Temporary', TEMP: 'Temporary', INTERN: 'Internship', INTERNSHIP: 'Internship', PER_DIEM: 'Per diem', VOLUNTEER: 'Volunteer', SEASONAL: 'Seasonal'};
const employment = value => EMPLOYMENT[String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_')] || text(value) || null;
// The plain text of one XML element: CDATA sections as written, anything else entity-decoded.
// Empty or absent elements are ''.
function xmlText(block, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'i').exec(block);
  const inner = m?.[1] ?? '';
  return /<!\[CDATA\[/.test(inner) ? [...inner.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map(c => c[1]).join('') : decodeEntities(inner);
}
const xmlBlocks = (doc, tag) => [...String(doc ?? '').matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi'))].map(m => m[1]);
// Rows with an ID and a title, in board order; `skipped` counts the others. Every row missing one
// is a board in a format this parser does not understand.
function keep(rows, id, title) {
  const kept = rows.filter(r => !blank(id(r)) && !blank(title(r)));
  if (rows.length && !kept.length) throw new Error('ats_invalid_inventory');
  return {rows: kept, skipped: rows.length - kept.length};
}

// ---------- BambooHR ----------
// tenant_key is the company subdomain of https://<sub>.bamboohr.com/careers. The careers app lists
// the whole board from GET /careers/list ({meta: {totalCount}, result: [...]}, no paging); each
// body comes from GET /careers/<id>/detail. The external ID is the job opening ID, which is the
// posting URL /careers/<id>. An unknown subdomain redirects to www.bamboohr.com.
export const BAMBOOHR_MAX_POSTINGS = 2000;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BAMBOOHR_RESERVED = new Set(['www', 'api', 'app', 'help', 'status', 'partners', 'marketplace', 'static', 'images', 'resources', 'blog', 'go', 'info', 'mail']);
const BAMBOOHR_ID = /^\d{1,10}$/;
const bamboohrSub = raw => { const sub = String(raw ?? '').trim().toLowerCase(); return SUBDOMAIN.test(sub) && !BAMBOOHR_RESERVED.has(sub) ? sub : null; };
export function bamboohrBoard(tenantKey) {
  const sub = bamboohrSub(tenantKey);
  if (!sub) throw unsupported();
  const origin = `https://${sub}.bamboohr.com`;
  return {sub, tenant: sub, host: `${sub}.bamboohr.com`, list: `${origin}/careers/list`, company: `${origin}/careers/company-info`, board_url: `${origin}/careers`};
}
export const bamboohrJobUrl = (board, id) => `${board.board_url}/${id}`;
export const bamboohrDetailUrl = (board, id) => `${board.board_url}/${id}/detail`;
// The listing: {total, rows, skipped}. totalCount must equal the rows served.
export function bamboohrListingPage(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.result)) throw new Error('ats_invalid_inventory');
  const total = Number(payload.meta?.totalCount ?? payload.result.length);
  if (!Number.isInteger(total) || total < 0) throw new Error('ats_invalid_total');
  if (total > BAMBOOHR_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
  if (total !== payload.result.length) throw new Error('ats_inventory_incomplete');
  return {total, ...keep(payload.result, r => r?.id, r => text(r?.jobOpeningName))};
}
// "Raleigh, North Carolina[, United States]": the office address, else the remote location
// (atsLocation). locationType "1" (or isRemote) is a remote posting.
function bamboohrPlace(j) {
  const office = j?.location && typeof j.location === 'object' ? j.location : {}, remote = j?.atsLocation && typeof j.atsLocation === 'object' ? j.atsLocation : {};
  const place = joined([office.city, office.state, office.addressCountry]) || joined([remote.city, remote.state || remote.province, remote.country]);
  const isRemote = j?.isRemote === true || String(j?.locationType ?? '') === '1';
  return isRemote ? (place ? `${place} (Remote)` : 'Remote') : place || null;
}
export function bamboohrListing(board, j) {
  const id = String(j?.id ?? '').trim();
  if (!BAMBOOHR_ID.test(id)) throw new Error('ats_job_identity_missing');
  return {external_job_id: id, title: text(j.jobOpeningName), location: bamboohrPlace(j), url: bamboohrJobUrl(board, id), description: '',
    ...UNDATED, source_updated_at: null, ...NO_SALARY, employment_type: employment(j.employmentStatusLabel), raw_payload: j};
}
// The detail: {result: {jobOpening}}. Its share URL must name this job on this board; an opening
// no longer Open is closed before detail. datePosted is a calendar day. Compensation is free text
// ("25-55 DOE", "15Euro/Hour") and stays in raw_payload; it is never a salary.
export function bamboohrDetail(board, entry, payload, now = Date.now()) {
  const j = payload?.result?.jobOpening;
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('ats_invalid_detail');
  const share = httpsUrl(j.jobOpeningShareUrl);
  if (share && (share.hostname.toLowerCase() !== board.host || share.pathname.replace(/\/+$/, '') !== `/careers/${entry.external_job_id}`)) throw new Error('ats_detail_identity_mismatch');
  if (j.jobOpeningStatus && String(j.jobOpeningStatus).toLowerCase() !== 'open') return null;
  const description = body(j.description);
  if (!description) throw new Error('ats_invalid_detail');
  const posted = calendarDay(j.datePosted, now);
  return {...entry, title: text(j.jobOpeningName) || entry.title, location: bamboohrPlace(j) || entry.location, description,
    source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? 'day' : null, ...NO_SALARY,
    employment_type: employment(j.employmentStatusLabel) || entry.employment_type, raw_payload: {...j, description: undefined, listing: entry.raw_payload}};
}
// A BambooHR board or job link: {sub, job_id}. https://<sub>.bamboohr.com/careers[/<id>[/detail]],
// the older /jobs/view.php?id=<id>, and the embed widget's /jobs/ pages.
export function bamboohrUrl(raw) {
  const u = httpsUrl(raw);
  const m = u ? /^([a-z0-9-]{1,63})\.bamboohr\.com$/.exec(u.hostname.toLowerCase()) : null, sub = m ? bamboohrSub(m[1]) : null;
  if (!sub) return null;
  const p = u.pathname.split('/').filter(Boolean);
  if (p[0] === 'careers') return {sub, job_id: BAMBOOHR_ID.test(p[1] || '') ? p[1] : null};
  if (p[0] === 'jobs') { const id = p[1] === 'view.php' ? param(u, 'id') : null; return {sub, job_id: BAMBOOHR_ID.test(id || '') ? id : null}; }
  return null;
}

// ---------- JazzHR ----------
// tenant_key is the company subdomain of https://<sub>.applytojob.com/apply. JazzHR publishes the
// whole board, bodies included, as one XML feed: GET https://app.jazz.co/feeds/export/jobs/<sub>
// (<jobs><company/><job>...</job></jobs>, no paging). The external ID is the job's board code, the
// <code> in its public URL /apply/<code>/<slug>; the URL is https://<sub>.applytojob.com/apply/<code>.
// An unknown subdomain answers 404. The feed carries no posting date.
export const JAZZHR_MAX_POSTINGS = 2000;
const JAZZHR_RESERVED = new Set(['www', 'app', 'api', 'info', 'help', 'static', 'assets', 'mail', 'careers']);
const JAZZHR_CODE = /^[A-Za-z0-9]{4,20}$/;
const jazzhrSub = raw => { const sub = String(raw ?? '').trim().toLowerCase(); return SUBDOMAIN.test(sub) && !JAZZHR_RESERVED.has(sub) ? sub : null; };
export function jazzhrBoard(tenantKey) {
  const sub = jazzhrSub(tenantKey);
  if (!sub) throw unsupported();
  return {sub, tenant: sub, feed: `https://app.jazz.co/feeds/export/jobs/${sub}`, board_url: `https://${sub}.applytojob.com/apply`};
}
export const jazzhrJobUrl = (board, code) => `${board.board_url}/${code}`;
// The board code in a job link the feed gives: /apply/<code>[/<slug>] on any https host (a board
// may sit on the employer's own careers domain). Never requested.
const jazzhrCode = raw => { const u = httpsUrl(raw), p = u ? u.pathname.split('/').filter(Boolean) : []; return p[0] === 'apply' && p[1] && p[1] !== 'jobs' ? p[1] : null; };
// The feed: {company, rows, skipped}. Only Open jobs are on the board.
export function jazzhrFeed(xml) {
  const doc = String(xml ?? '');
  if (!/<jobs>/i.test(doc) || !/<\/jobs>\s*$/i.test(doc)) throw new Error('ats_invalid_inventory');
  const company = text(xmlText(doc.replace(/<job>[\s\S]*<\/job>/i, ''), 'company')) || null;
  const all = xmlBlocks(doc, 'job').map(block => ({
    feed_id: xmlText(block, 'id').trim(), code: jazzhrCode(xmlText(block, 'url')), feed_url: xmlText(block, 'url').trim() || null,
    status: xmlText(block, 'status').trim(), title: xmlText(block, 'title'), department: text(xmlText(block, 'department')) || null,
    city: xmlText(block, 'city'), state: xmlText(block, 'state'), country: xmlText(block, 'country'), postalcode: xmlText(block, 'postalcode').trim() || null,
    type: xmlText(block, 'type'), experience: text(xmlText(block, 'experience')) || null, description: xmlText(block, 'description'), site_name: company,
  })).filter(r => !r.status || r.status.toLowerCase() === 'open');
  if (all.length > JAZZHR_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
  // A job whose link names no board code has no identity on the board.
  return {company, ...keep(all, r => r.code, r => text(r.title))};
}
export function jazzhrListing(board, row) {
  const code = String(row?.code ?? '');
  if (!JAZZHR_CODE.test(code)) throw new Error('ats_job_identity_missing');
  const description = body(row.description);
  return {external_job_id: code, title: text(row.title), location: joined([row.city, row.state, row.country]) || null, url: jazzhrJobUrl(board, code), description,
    ...UNDATED, source_updated_at: null, ...NO_SALARY, employment_type: employment(row.type), raw_payload: {...row, description: undefined}};
}
// A JazzHR board or job link: {sub, code}. https://<sub>.applytojob.com/apply[/jobs][/<code>[/<slug>]]
// and the feed https://app.jazz.co/feeds/export/jobs/<sub>.
export function jazzhrUrl(raw) {
  const u = httpsUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase(), p = u.pathname.split('/').filter(Boolean);
  if (host === 'app.jazz.co') { const sub = p[0] === 'feeds' && p[1] === 'export' && p[2] === 'jobs' ? jazzhrSub(p[3]) : null; return sub ? {sub, code: null} : null; }
  const m = /^([a-z0-9-]{1,63})\.applytojob\.com$/.exec(host), sub = m ? jazzhrSub(m[1]) : null;
  if (!sub || (p.length && p[0] !== 'apply')) return null;
  return {sub, code: p[1] && p[1] !== 'jobs' && JAZZHR_CODE.test(p[1]) ? p[1] : null};
}

// ---------- Paycor Recruiting ----------
// tenant_key is the client ID (32 hex digits, lower case) of the career page
// https://recruitingbypaycor.com/career/CareerHome.action?clientId=<id>. Paycor publishes the same
// board, bodies included, as an Atom feed: GET /career/CareerAtomFeed.action?clientId=<id> (no
// paging; the feed lists exactly the career page's jobs). The external ID is the job ID (32 hex);
// the URL is the career page's own job page JobIntroduction.action?clientId=<id>&id=<job>. Each
// entry's <link> points at the employer's embedding page and is never used. An unknown client ID
// answers 404.
export const PAYCOR_MAX_POSTINGS = 2000;
const PAYCOR_ORIGIN = 'https://recruitingbypaycor.com';
const HEX32 = /^[0-9a-f]{32}$/;
export function paycorBoard(tenantKey) {
  const id = String(tenantKey ?? '').trim().toLowerCase();
  if (!HEX32.test(id)) throw unsupported();
  return {client_id: id, tenant: id, feed: `${PAYCOR_ORIGIN}/career/CareerAtomFeed.action?clientId=${id}`, board_url: `${PAYCOR_ORIGIN}/career/CareerHome.action?clientId=${id}`};
}
export const paycorJobUrl = (board, id) => `${PAYCOR_ORIGIN}/career/JobIntroduction.action?clientId=${board.client_id}&id=${id}`;
// The feed: {company, rows, skipped}. <generator> names the employer.
export function paycorFeed(xml) {
  const doc = String(xml ?? '');
  if (!/<feed\b[^>]*xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/i.test(doc) || !/<\/feed>\s*$/i.test(doc)) throw new Error('ats_invalid_inventory');
  const company = text(xmlText(doc.replace(/<entry>[\s\S]*<\/entry>/i, ''), 'generator')) || null;
  const all = xmlBlocks(doc, 'entry').map(block => ({
    id: xmlText(block, 'id').trim(), title: xmlText(block, 'title'), summary: xmlText(block, 'summary'),
    published: xmlText(block, 'published').trim() || null, updated: xmlText(block, 'updated').trim() || null,
    department: text(xmlText(block, 'newton:department')) || null, city: xmlText(block, 'newton:location'), state: xmlText(block, 'newton:state'), country: xmlText(block, 'newton:country'),
    postal_code: xmlText(block, 'newton:postal_code').trim() || null, openings: xmlText(block, 'newton:openings').trim() || null,
    salary_text: text(xmlText(block, 'newton:salary')) || null, site_name: company,
  }));
  if (all.length > PAYCOR_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
  return {company, ...keep(all, r => r.id, r => text(r.title))};
}
// `published` is when the requisition was created: employers reopen old requisitions (a 2016
// requisition for the "2026/2027 season"), so it is a low-confidence date that never alone marks
// a posting stale. `updated` is the provider's update time. The salary text stays in raw_payload.
export function paycorListing(board, row) {
  const id = String(row?.id ?? '').toLowerCase();
  if (!HEX32.test(id)) throw new Error('ats_job_identity_missing');
  const posted = instant(row.published);
  return {external_job_id: id, title: text(row.title), location: joined([row.city, row.state, row.country]) || null, url: paycorJobUrl(board, id), description: body(row.summary),
    source_posted_at: posted, source_posted_at_confidence: posted ? 'low' : 'unknown', source_posted_at_precision: posted ? 'instant' : null,
    source_updated_at: instant(row.updated), ...NO_SALARY, employment_type: null, raw_payload: {...row, summary: undefined}};
}
// A Paycor board or job link: {client_id, job_id}. /career/<Page>.action?clientId=<id>[&id=<job>] on
// recruitingbypaycor.com or the older newton.newtonsoftware.com.
export function paycorUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || !['recruitingbypaycor.com', 'www.recruitingbypaycor.com', 'newton.newtonsoftware.com'].includes(u.hostname.toLowerCase())) return null;
  if (!/^\/career\/[A-Za-z]{1,40}\.action$/.test(u.pathname)) return null;
  const client = String(param(u, 'clientid') || '').toLowerCase(), job = String(param(u, 'id') || '').toLowerCase();
  return HEX32.test(client) ? {client_id: client, job_id: /^\/career\/JobIntroduction\.action$/i.test(u.pathname) && HEX32.test(job) ? job : null} : null;
}
