// Hosted job boards of four ATS vendors many small and mid-size employers use: Workable
// (apply.workable.com), Jobvite (jobs.jobvite.com), Paylocity (recruiting.paylocity.com) and Paycom
// (paycomonline.net). Read by fetchAts (ats-fetch.mjs) like any other provider. Pure parsing;
// ats-fetch.mjs makes every request.
// The database supplies tenants, never URLs: every request URL is a fixed template on the vendor's
// own host built from the validated tenant key (a slug, a GUID or a client key). Board content is
// untrusted data: it is parsed into posting fields and never followed. The only values ever taken
// from board content into a request are opaque tokens the vendor hands the board's own browser
// page (Workable's next-page token, sent back in the POST body; Paycom's session JWT, sent as the
// Authorization header) and Paycom's regional API host, which must match a strict pattern on
// paycomonline.net.
import {decodeEntities, htmlText} from './agency-feeds.mjs';
import {icimsJobPosting} from './icims-boards.mjs';

const unsupported = () => new Error('unsupported_or_unresolved_ats');
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const listed = rows => Array.isArray(rows) ? rows : [];
const places = rows => [...new Set(rows.filter(Boolean))].join('; ') || null;
const text = value => typeof value === 'string' ? htmlText(value) : '';
// An https URL with no credentials or port, else null.
function httpsUrl(raw) {
  let u; try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null;
}
// A query parameter by case-insensitive name.
const param = (u, name) => { for (const [k, v] of u.searchParams) if (k.toLowerCase() === name) return v; return null; };
const instant = value => typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
// A calendar day ("2026-09-21", or that day at midnight UTC) as midnight UTC; a future day is no date.
function calendarDay(value, now = Date.now()) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0{1,3})?)?(?:Z|[+-]00:?00)?)?$/.exec(String(value ?? '').trim());
  const stamp = m ? new Date(`${m[1]}T00:00:00.000Z`) : null;
  return stamp && !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === m[1] && stamp.getTime() <= now + 86400000 ? stamp.toISOString() : null;
}
const dated = (posted, precision) => ({source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? precision : null});
const NO_SALARY = {salary_min: null, salary_max: null, salary_currency: null};
// A schema.org baseSalary is a salary only with unitText YEAR, a currency and an ordered range.
function yearlyBaseSalary(posting) {
  const pay = posting?.baseSalary, value = pay?.value && typeof pay.value === 'object' ? pay.value : pay;
  const unit = String(value?.unitText || pay?.unitText || '').toUpperCase(), low = Number(value?.minValue), high = Number(value?.maxValue);
  const currency = typeof pay?.currency === 'string' && /^[A-Z]{3}$/.test(pay.currency) ? pay.currency : null;
  return unit === 'YEAR' && low > 0 && high >= low && currency ? {salary_min: low, salary_max: high, salary_currency: currency} : NO_SALARY;
}
// Every schema.org jobLocation address: "Novi, Michigan, United States"; an address naming only a
// country is kept only when none says more.
function ldPlaces(locations) {
  const addresses = (Array.isArray(locations) ? locations : [locations]).map(l => l?.address).filter(a => a && typeof a === 'object');
  const part = v => typeof v === 'string' || typeof v === 'number' ? decodeEntities(String(v)).trim() : '';
  const named = addresses.filter(a => part(a.addressLocality) || part(a.addressRegion));
  return places((named.length ? named : addresses).map(a => [a.addressLocality, a.addressRegion, a.addressCountry].map(part).filter(Boolean).join(', ')));
}
const EMPLOYMENT = {FULL_TIME: 'Full-time', 'FULL-TIME': 'Full-time', PART_TIME: 'Part-time', 'PART-TIME': 'Part-time', CONTRACTOR: 'Contract', CONTRACT: 'Contract',
  TEMPORARY: 'Temporary', INTERN: 'Internship', INTERNSHIP: 'Internship', PER_DIEM: 'Per diem', VOLUNTEER: 'Volunteer', SEASONAL: 'Seasonal'};
const employment = value => EMPLOYMENT[String(value || '').trim().toUpperCase().replace(/\s+/g, '_')] || null;
// A JSON object literal that starts at `marker` in a page script; braces inside JSON strings do
// not count. Returns the parsed object, or null when the marker is absent.
function scriptObject(html, marker, error) {
  const page = String(html ?? ''), at = page.indexOf(marker);
  if (at < 0) return null;
  let start = at + marker.length;
  while (/\s/.test(page[start] || '')) start++;
  if (page[start] !== '{') throw new Error(error);
  for (let i = start, depth = 0, quoted = false, escaped = false; i < page.length; i++) {
    const c = page[i];
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(page.slice(start, i + 1)); } catch { throw new Error(error); }
    }
  }
  throw new Error(error);
}

// ---------- Workable ----------
// tenant_key is the account slug of https://apply.workable.com/<slug>/ (`northwind-robotics`).
// The listing is the board's own POST /api/v3/accounts/<slug>/jobs (`total`, a `nextPage` token
// sent back as `token`, 10 a page); each body, pay range and location comes from the posting's
// GET /api/v2/accounts/<slug>/jobs/<shortcode>. The external ID is the posting's shortcode, the ID
// in its public URL /<slug>/j/<shortcode>/.
export const WORKABLE_MAX_POSTINGS = 1000;
const WORKABLE_ORIGIN = 'https://apply.workable.com';
const WORKABLE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const WORKABLE_RESERVED = new Set(['api', 'j', 'jobs', 'careers', 'static', 'assets', 'www', 'apply', 'login', 'signup', 'help', 'resources', 'workable']);
const WORKABLE_CODE = /^[A-Z0-9]{6,16}$/;
const workableSlug = raw => { const slug = String(raw ?? '').trim().toLowerCase(); return WORKABLE_SLUG.test(slug) && !WORKABLE_RESERVED.has(slug) ? slug : null; };
export function workableBoard(tenantKey) {
  const slug = workableSlug(tenantKey);
  if (!slug) throw unsupported();
  return {slug, tenant: slug, jobs: `${WORKABLE_ORIGIN}/api/v3/accounts/${slug}/jobs`, detail: `${WORKABLE_ORIGIN}/api/v2/accounts/${slug}/jobs`, board_url: `${WORKABLE_ORIGIN}/${slug}/`};
}
export const workableJobUrl = (board, code) => `${WORKABLE_ORIGIN}/${board.slug}/j/${code}/`;
// The search the public board itself posts: every posting, no filters.
export const workableQuery = token => ({query: '', department: [], location: [], workplace: [], worktype: [], ...(token ? {token} : {})});
// One listing page: {total, rows, next}. `next` is the opaque token of the following page.
export function workablePage(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) throw new Error('ats_invalid_inventory');
  const total = Number(payload.total), next = payload.nextPage ?? null;
  if (!Number.isInteger(total) || total < 0) throw new Error('ats_invalid_total');
  if (next !== null && (typeof next !== 'string' || !/^[A-Za-z0-9+/=_-]{1,512}$/.test(next))) throw new Error('ats_invalid_inventory');
  return {total, rows: payload.results, next: next || null};
}
// "Paris, Île-de-France, France"; every shown location of the posting, else its primary one. A
// remote posting says so.
function workablePlace(j) {
  const place = l => [l?.city, l?.region, l?.country].map(text).filter(Boolean).join(', ');
  const shown = listed(j?.locations).filter(l => l && l.hidden !== true).map(place).filter(Boolean);
  const all = shown.length ? shown : [place(j?.location)].filter(Boolean);
  const remote = j?.workplace === 'remote' || (j?.workplace == null && j?.remote === true);
  return places(remote ? (all.length ? all.map(p => `${p} (Remote)`) : ['Remote']) : all);
}
const WORKABLE_TYPE = {full: 'Full-time', part: 'Part-time', contract: 'Contract', temporary: 'Temporary', internship: 'Internship', other: null};
export function workableListing(board, j) {
  const code = String(j?.shortcode ?? '').toUpperCase();
  if (!WORKABLE_CODE.test(code)) throw new Error('ats_job_identity_missing');
  const title = text(j.title);
  if (!title) throw new Error('ats_job_details_missing');
  return {external_job_id: code, title, location: workablePlace(j), url: workableJobUrl(board, code), description: '',
    // `published` is the day the posting was published (midnight UTC).
    ...dated(calendarDay(j.published), 'day'), source_updated_at: null, ...NO_SALARY,
    employment_type: WORKABLE_TYPE[String(j.type || '').toLowerCase()] ?? null, raw_payload: j};
}
// The detail: description, requirements and benefits; a yearly salary range when the board shows
// one. A posting no longer published is closed before detail.
export function workableDetail(board, entry, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('ats_invalid_detail');
  if (String(payload.shortcode ?? '').toUpperCase() !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  if (payload.state && payload.state !== 'published') return null;
  const description = htmlText([payload.description, payload.requirements, payload.benefits].filter(v => typeof v === 'string').join(' '));
  if (!description) throw new Error('ats_invalid_detail');
  const low = Number(payload.salary_from), high = Number(payload.salary_to), currency = typeof payload.salary_currency_iso_code === 'string' && /^[A-Z]{3}$/.test(payload.salary_currency_iso_code) ? payload.salary_currency_iso_code : null;
  const pay = String(payload.salary_frequency || '').toLowerCase() === 'year' && low > 0 && high >= low && currency ? {salary_min: low, salary_max: high, salary_currency: currency} : NO_SALARY;
  const posted = calendarDay(payload.published) || entry.source_posted_at;
  return {...entry, title: text(payload.title) || entry.title, location: workablePlace(payload) || entry.location, description, ...dated(posted, 'day'), ...pay,
    employment_type: WORKABLE_TYPE[String(payload.type || '').toLowerCase()] ?? entry.employment_type, raw_payload: {...payload, description: undefined, requirements: undefined, benefits: undefined}};
}
// A Workable board or job link: {slug, code}. apply.workable.com/<slug>/[j/<code>/], the API paths,
// and legacy <slug>.workable.com boards. A bare apply.workable.com/j/<code> link names no account.
export function workableUrl(raw) {
  const u = httpsUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase(), p = u.pathname.split('/').filter(Boolean);
  const code = c => WORKABLE_CODE.test(String(c || '').toUpperCase()) ? String(c).toUpperCase() : null;
  if (host === 'apply.workable.com') {
    if (p[0] === 'api') {
      const at = p.indexOf('accounts'), slug = at > 0 ? workableSlug(p[at + 1]) : null;
      return slug ? {slug, code: p[at + 2] === 'jobs' ? code(p[at + 3]) : null} : null;
    }
    const slug = workableSlug(p[0]);
    if (!slug) return null;
    return {slug, code: p[1] === 'j' ? code(p[2]) : null};
  }
  const sub = /^([a-z0-9-]{1,100})\.workable\.com$/.exec(host)?.[1], slug = sub ? workableSlug(sub) : null;
  return slug ? {slug, code: p[0] === 'j' ? code(p[1]) : null} : null;
}

// ---------- Jobvite ----------
// tenant_key is the company slug of https://jobs.jobvite.com/<slug>/jobs (`northwind-robotics`).
// The careers page groups jobs by category and cuts long categories short ("Show More"), so the
// listing is the site's own search instead: GET /<slug>/search/?p=<n> (pages from 0, 50 a page,
// "1-50 of N"). Each body comes from the posting's page /<slug>/job/<id>, whose JSON-LD JobPosting
// carries the description, every location, datePosted and the job ID.
export const JOBVITE_MAX_POSTINGS = 5000;
const JOBVITE_ORIGIN = 'https://jobs.jobvite.com';
const JOBVITE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const JOBVITE_RESERVED = new Set(['careers', 'api', 'search', 'jobs', 'job', 'static', 'www', 'common', '__assets__']);
const JOBVITE_ID = /^[A-Za-z0-9]{6,16}$/;
const jobviteSlug = raw => { const slug = String(raw ?? '').trim().toLowerCase(); return JOBVITE_SLUG.test(slug) && !JOBVITE_RESERVED.has(slug) ? slug : null; };
export function jobviteBoard(tenantKey) {
  const slug = jobviteSlug(tenantKey);
  if (!slug) throw unsupported();
  return {slug, tenant: slug, search: `${JOBVITE_ORIGIN}/${slug}/search/`, board_url: `${JOBVITE_ORIGIN}/${slug}/jobs`};
}
export const jobviteJobUrl = (board, id) => `${JOBVITE_ORIGIN}/${board.slug}/job/${id}`;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// One search page: {first, last, total, rows, site_name}. An empty board answers "No results
// found." Anything that is not this site's search page is unknown coverage, never an empty board.
export function jobviteSearchPage(board, html) {
  const page = String(html ?? '');
  if (!/<body[^>]*class="[^"]*\bjv-page-search\b/i.test(page)) throw new Error('ats_invalid_inventory');
  const site = /<title>\s*([^<]{1,200}?)\s*<\/title>/i.exec(page)?.[1];
  const site_name = site ? decodeEntities(site).replace(/\s+Careers$/i, '').trim() || null : null;
  const counter = /class="jv-pagination-text"[^>]*>\s*(\d{1,6})\s*-\s*(\d{1,6})\s+of\s+(\d{1,6})\s*</i.exec(page);
  const start = page.search(/class="jv-job-list jv-search-list/i);
  if (!counter) {
    if (start < 0 && /class="no-search"/i.test(page)) return {first: 0, last: 0, total: 0, rows: [], site_name};
    throw new Error('ats_invalid_inventory');
  }
  if (start < 0) throw new Error('ats_invalid_inventory');
  const end = page.indexOf('jv-pagination', start), list = page.slice(start, end < 0 ? undefined : end);
  // One row per job link; the row runs to the next job link. A link elsewhere on this site's job
  // path with a malformed ID has no identity.
  const link = new RegExp(`<a\\b[^>]*href="/${escapeRe(board.slug)}/job/([^"/?#]*)"([^>]*)>`, 'gi');
  const marks = [...list.matchAll(link)];
  const rows = marks.map((m, i) => {
    if (!JOBVITE_ID.test(m[1])) throw new Error('ats_job_identity_missing');
    const row = list.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : undefined);
    const named = /class="jv-job-list-name"[^>]*>([\s\S]*?)<\/(?:h[1-6]|td|div|span)>/i.exec(row)?.[1];
    const title = htmlText(/\btitle="([^"]*)"/i.exec(m[2])?.[1]) || htmlText(named) || htmlText(/^[^]*?>([\s\S]*?)<\/a>/i.exec(row)?.[1]);
    const where = /class="[^"]*\bjv-job-list-location\b[^"]*"[^>]*>([\s\S]*?)<\/(?:td|div)>/i.exec(row)?.[1] || '';
    // "3 Locations" is a count, not a place: the posting page lists them.
    const location = /class="jv-meta"/i.test(where) ? null : htmlText(where).replace(/\s*,\s*/g, ', ') || null;
    return {id: m[1], title, location, site_name};
  });
  const [, first, last, total] = counter.map(Number);
  return {first, last, total, rows, site_name};
}
export function jobviteListing(board, row) {
  if (!JOBVITE_ID.test(String(row?.id ?? ''))) throw new Error('ats_job_identity_missing');
  if (!row.title) throw new Error('ats_job_details_missing');
  return {external_job_id: row.id, title: row.title, location: row.location || null, url: jobviteJobUrl(board, row.id), description: '',
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null, ...NO_SALARY, employment_type: null, raw_payload: row};
}
// A posting page: the JSON-LD JobPosting, whose identifier must be this job, supplies the body,
// locations, posting day, type and an annual pay range; a page whose JSON-LD is missing or broken
// falls back to the rendered description. Neither is ats_invalid_detail.
export function jobviteDetail(board, entry, html, now = Date.now()) {
  const page = String(html ?? ''), posting = icimsJobPosting(page);
  if (posting?.identifier != null && String(posting.identifier) !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  const rendered = /<div class="jv-job-detail-description"[^>]*>([\s\S]*?)<div class="jv-job-detail-bottom-actions/i.exec(page)?.[1];
  const description = text(posting?.description) || htmlText(rendered).replace(/^Description\s+/, '');
  if (!description) throw new Error('ats_invalid_detail');
  if (!posting && !new RegExp(`href="/${escapeRe(board.slug)}/job/${escapeRe(entry.external_job_id)}/apply"`, 'i').test(page)) throw new Error('ats_detail_identity_mismatch');
  return {...entry, title: text(posting?.title) || entry.title, location: ldPlaces(posting?.jobLocation) || entry.location, description,
    ...dated(calendarDay(posting?.datePosted, now), 'day'), ...yearlyBaseSalary(posting), employment_type: employment(posting?.employmentType),
    raw_payload: {...(posting || {}), description: undefined, listing: entry.raw_payload}};
}
// A closed posting redirects to the careers page with error=404.
export const jobviteClosedRedirect = next => next.hostname === 'jobs.jobvite.com' && param(next, 'error') === '404';
// A Jobvite board or job link: {slug, job_id}. jobs.jobvite.com/<slug>[/jobs|/search|/job/<id>],
// also under /careers/<slug>/.
export function jobviteUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || u.hostname.toLowerCase() !== 'jobs.jobvite.com') return null;
  let p = u.pathname.split('/').filter(Boolean);
  if (p[0] === 'careers' && p.length > 1) p = p.slice(1);
  const slug = jobviteSlug(p[0]);
  if (!slug) return null;
  return {slug, job_id: p[1] === 'job' && JOBVITE_ID.test(p[2] || '') ? p[2] : null};
}

// ---------- Paylocity ----------
// tenant_key is the company GUID of https://recruiting.paylocity.com/Recruiting/Jobs/All/<guid>.
// That page carries every posting of the board in its page data (`window.pageData.Jobs`); the
// JSON feed (/recruiting/v2/api/feed/jobs/<guid>) answers empty unless the employer enabled it, so
// it is never read. Each body and pay range comes from the posting page
// /Recruiting/Jobs/Details/<JobId> (JSON-LD JobPosting). The external ID is the JobId.
const PAYLOCITY_ORIGIN = 'https://recruiting.paylocity.com';
const PAYLOCITY_ID = /^\d{1,12}$/;
export function paylocityBoard(tenantKey) {
  const guid = String(tenantKey ?? '').trim().toLowerCase();
  if (!GUID.test(guid)) throw unsupported();
  return {guid, tenant: guid, page: `${PAYLOCITY_ORIGIN}/Recruiting/Jobs/All/${guid}`, board_url: `${PAYLOCITY_ORIGIN}/Recruiting/Jobs/All/${guid}`};
}
export const paylocityJobUrl = id => `${PAYLOCITY_ORIGIN}/Recruiting/Jobs/Details/${id}`;
// The board page's data: {rows, module_title}. Internal postings (shown only to employees) are not
// on the public board. A page without the data is not this board.
export function paylocityListingPage(board, html) {
  const data = scriptObject(html, 'window.pageData =', 'ats_invalid_inventory');
  if (!data || typeof data !== 'object' || !Array.isArray(data.Jobs)) throw new Error('ats_invalid_inventory');
  const module_title = typeof data.ModuleTitle === 'string' ? decodeEntities(data.ModuleTitle).trim() || null : null;
  return {rows: data.Jobs.filter(j => j?.IsInternal !== true).map(j => ({...j, module_title})), module_title};
}
const PAYLOCITY_COUNTRY = {USA: 'US', 'UNITED STATES': 'US'};
function paylocityPlace(j) {
  const l = j?.JobLocation && typeof j.JobLocation === 'object' ? j.JobLocation : {};
  const country = text(l.Country), place = j?.ShouldDisplayLocation === false ? '' : [l.City, l.State].map(text).filter(Boolean).concat(country ? [PAYLOCITY_COUNTRY[country.toUpperCase()] || country] : []).join(', ') || text(j?.LocationName);
  return j?.IsRemote === true ? (place ? `${place} (Remote)` : 'Remote') : place || null;
}
export function paylocityListing(board, j) {
  const id = String(j?.JobId ?? '');
  if (!PAYLOCITY_ID.test(id)) throw new Error('ats_job_identity_missing');
  const title = text(j.JobTitle);
  if (!title) throw new Error('ats_job_details_missing');
  return {external_job_id: id, title, location: paylocityPlace(j), url: paylocityJobUrl(id), description: '',
    ...dated(instant(j.PublishedDate), 'instant'), source_updated_at: null, ...NO_SALARY, employment_type: null, raw_payload: j};
}
// A posting page: its og:url must name this job; the JSON-LD JobPosting supplies the body, the
// address and an annual pay range. The listing's PublishedDate stays the posting date.
export function paylocityDetail(board, entry, html) {
  const page = String(html ?? ''), posting = icimsJobPosting(page);
  const named = /<meta property="og:url" content="https:\/\/recruiting\.paylocity\.com\/Recruiting\/Jobs\/Details\/(\d{1,12})"/i.exec(page)?.[1];
  if (named !== entry.external_job_id) throw new Error(named ? 'ats_detail_identity_mismatch' : 'ats_invalid_detail');
  // The body opens with the page's own "Description" heading.
  const description = text(posting?.description).replace(/^Description\s+/, '');
  if (!description) throw new Error('ats_invalid_detail');
  return {...entry, title: text(posting.title) || entry.title, location: entry.location || ldPlaces(posting.jobLocation), description,
    ...yearlyBaseSalary(posting), employment_type: employment(posting.employmentType), raw_payload: {...posting, description: undefined, listing: entry.raw_payload}};
}
// A closed posting redirects to the "job not found" page.
export const paylocityClosedRedirect = next => next.hostname === 'recruiting.paylocity.com' && /^\/Recruiting\/Jobs\/JobNotFound\/?$/i.test(next.pathname);
// A Paylocity board link: {guid}. /Recruiting/Jobs/All/<guid>, /Recruiting/Jobs/List/<guid> or the
// feed path. A posting link (/Recruiting/Jobs/Details/<id>) names no board.
export function paylocityUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || u.hostname.toLowerCase() !== 'recruiting.paylocity.com') return null;
  const p = u.pathname.split('/').filter(Boolean).map(s => s.toLowerCase());
  const guid = p[0] === 'recruiting' && p[1] === 'jobs' && ['all', 'list'].includes(p[2]) ? p[3]
    : p[0] === 'recruiting' && p[1] === 'v2' && p[2] === 'api' && p[3] === 'feed' && p[4] === 'jobs' ? p[5] : null;
  return GUID.test(guid || '') ? {guid} : null;
}

// ---------- Paycom ----------
// tenant_key is the client key (32 hex digits) of the career page
// https://www.paycomonline.net/v4/ats/web.php/portal/<KEY>/career-page. That page is a browser app:
// it hands the visitor a session JWT and the regional portal API host, and the app lists the board
// through POST <api>/api/ats/job-posting-previews/search (`skip`/`take`, jobPostingPreviewsCount)
// and reads each posting from GET <api>/api/ats/job-postings/<jobId>, both with that JWT as the
// Authorization header. The external ID is the jobId; the URL is the portal's job page.
export const PAYCOM_PAGE = 100, PAYCOM_MAX_POSTINGS = 5000;
const PAYCOM_ORIGIN = 'https://www.paycomonline.net', PAYCOM_PORTAL = `${PAYCOM_ORIGIN}/v4/ats/web.php/portal`;
const PAYCOM_KEY = /^[0-9A-F]{32}$/;
const PAYCOM_ID = /^\d{1,12}$/;
const PAYCOM_API_HOST = /^portal-applicant-tracking\.[a-z0-9]{2,12}(?:-[a-z0-9]{2,12}){0,2}\.paycomonline\.net$/;
export function paycomBoard(tenantKey) {
  const key = String(tenantKey ?? '').trim().toUpperCase();
  if (!PAYCOM_KEY.test(key)) throw unsupported();
  return {key, tenant: key, portal: `${PAYCOM_PORTAL}/${key}/career-page`, board_url: `${PAYCOM_PORTAL}/${key}/career-page`};
}
export const paycomJobUrl = (board, id) => `${PAYCOM_PORTAL}/${board.key}/jobs/${id}`;
// The career page's session: {headers, search, detail, client_code}. A page without a session JWT
// (an unknown client key) or naming an API host off the pattern is not this board.
export function paycomSession(board, html) {
  const config = scriptObject(html, 'var configsFromHost =', 'ats_career_site_unverified');
  const jwt = typeof config?.sessionJWT === 'string' ? config.sessionJWT : '';
  if (!/^[A-Za-z0-9_-]{10,2000}\.[A-Za-z0-9_-]{10,8000}\.[A-Za-z0-9_-]{10,2000}$/.test(jwt)) throw new Error('ats_career_site_unverified');
  let lib, claims;
  try { lib = JSON.parse(String(config.libConfig || '')); } catch { throw new Error('ats_career_site_unverified'); }
  try { claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(jwt.split('.')[1].length / 4) * 4, '=')), c => c.charCodeAt(0)))); } catch { throw new Error('ats_career_site_unverified'); }
  const api = httpsUrl(lib?.atsPortalMantleServiceUrl);
  if (!api || !PAYCOM_API_HOST.test(api.hostname) || api.pathname !== '/' || api.search || api.hash) throw new Error('ats_career_site_unverified');
  const client = typeof claims?.clientcode === 'string' && /^[A-Z0-9]{3,12}$/i.test(claims.clientcode) ? claims.clientcode.toUpperCase() : null;
  if (claims?.system !== 'ats' || !client) throw new Error('ats_career_site_unverified');
  const origin = `https://${api.hostname}`;
  return {headers: {Authorization: jwt, Locale: 'en-US'}, search: `${origin}/api/ats/job-posting-previews/search`, detail: `${origin}/api/ats/job-postings`, client_code: client};
}
// The search the career page itself posts: every posting, no filters, the portal's default order.
export const paycomQuery = skip => ({skip, take: PAYCOM_PAGE, filtersForQuery: {distanceFrom: 0, workEnvironments: [], positionTypes: [], educationLevels: [], categories: [],
  travelTypes: [], shiftTypes: [], otherFilters: [], keywordSearchText: '', location: '', sortOption: ''}});
export function paycomPage(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('ats_invalid_inventory');
  const total = Number(payload.jobPostingPreviewsCount), rows = payload.jobPostingPreviews ?? (total === 0 ? [] : null);
  if (!Number.isInteger(total) || total < 0) throw new Error('ats_invalid_total');
  if (!Array.isArray(rows)) throw new Error('ats_invalid_inventory');
  return {total, rows};
}
const paycomRemote = (place, remote) => /remote/i.test(String(remote || '')) ? (place ? `${place} (Remote)` : 'Remote') : place || null;
export function paycomListing(board, j) {
  const id = String(j?.jobId ?? '');
  if (!PAYCOM_ID.test(id)) throw new Error('ats_job_identity_missing');
  const title = text(j.jobTitle);
  if (!title) throw new Error('ats_job_details_missing');
  return {external_job_id: id, title, location: paycomRemote(text(j.locations), j.remoteType), url: paycomJobUrl(board, id), description: '',
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null, ...NO_SALARY, employment_type: employment(j.positionType) || text(j.positionType) || null, raw_payload: j};
}
// The detail: {jobPosting}. Its jobId and client code must be this board's, and its embedded
// Google job JSON (when present) must name this job's portal page. That JSON supplies datePosted
// (a calendar day) and an annual baseSalary; the body is the description and qualifications.
export function paycomDetail(board, entry, payload, clientCode = null, now = Date.now()) {
  const p = payload?.jobPosting;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('ats_invalid_detail');
  if (String(p.jobId ?? '') !== entry.external_job_id || (clientCode && p.clientCode && String(p.clientCode).toUpperCase() !== clientCode)) throw new Error('ats_detail_identity_mismatch');
  let google = null;
  if (typeof p.googleJobJson === 'string' && p.googleJobJson.trim()) { try { google = JSON.parse(p.googleJobJson); } catch { google = null; } }
  if (google?.url && google.url !== entry.url) throw new Error('ats_detail_identity_mismatch');
  const description = htmlText([p.description, p.qualifications].filter(v => typeof v === 'string').join(' '));
  if (!description) throw new Error('ats_invalid_detail');
  const location = places([text(p.location), ...listed(p.secondaryLocations).map(l => text(typeof l === 'string' ? l : l?.location ?? l?.name))]);
  return {...entry, title: text(p.jobTitle) || entry.title, location: paycomRemote(location || ldPlaces(google?.jobLocation), p.remoteType) || entry.location, description,
    ...dated(calendarDay(google?.datePosted, now), 'day'), ...yearlyBaseSalary(google), employment_type: employment(p.positionType) || text(p.positionType) || entry.employment_type,
    raw_payload: {...p, description: undefined, qualifications: undefined, socialMedia: undefined, googleJobJson: undefined, google_job: google ? {...google, description: undefined, responsibilities: undefined, qualifications: undefined} : null}};
}
// A Paycom board or job link: {key, job_id}. The career page /v4/ats/web.php/portal/<KEY>/...,
// its job pages /portal/<KEY>/jobs/<id>, and the older /v4/ats/web.php/jobs?clientkey=<KEY>
// (job details: &job=<id>).
export function paycomUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || !['www.paycomonline.net', 'paycomonline.net'].includes(u.hostname.toLowerCase())) return null;
  const p = u.pathname.split('/').filter(Boolean);
  if (p[0] !== 'v4' || p[1] !== 'ats' || p[2] !== 'web.php') return null;
  if (p[3] === 'portal') {
    const key = String(p[4] || '').toUpperCase();
    return PAYCOM_KEY.test(key) ? {key, job_id: p[5] === 'jobs' && PAYCOM_ID.test(p[6] || '') ? p[6] : null} : null;
  }
  const key = String(param(u, 'clientkey') || '').toUpperCase(), job = param(u, 'job');
  return p[3] === 'jobs' && PAYCOM_KEY.test(key) ? {key, job_id: PAYCOM_ID.test(job || '') ? job : null} : null;
}
