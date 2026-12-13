// Public job boards of the HR suites many employers run their careers pages on: ADP
// Recruiting (MyJobs and Workforce Now), UKG Pro Recruiting (UltiPro) and Jibe career sites.
// Read by fetchAts (ats-fetch.mjs) like any other provider. Pure parsing; ats-fetch.mjs makes
// every request. The database supplies tenants, never URLs: every request URL is built from a
// validated tenant key. The only parts ever taken from a source's recorded board URL (an ADP
// or UKG host, and the board ID of a legacy key) must match the strict patterns below and name
// the same board as the key. Board content is untrusted data: it is parsed into posting fields
// and never followed.
import {htmlText, siteHost} from './agency-feeds.mjs';

const unsupported = () => new Error('unsupported_or_unresolved_ats');
const iso = value => typeof value === 'string' && value.trim() && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// An https URL with no credentials or port, else null.
function httpsUrl(raw) {
  let u; try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null;
}
// A query parameter by case-insensitive name (ADP links spell ccId, ccid and CCID).
const param = (u, name) => { for (const [k, v] of u.searchParams) if (k.toLowerCase() === name) return v; return null; };
const places = rows => [...new Set(rows.filter(Boolean))].join('; ') || null;
const listed = rows => Array.isArray(rows) ? rows : [];

// ---------- ADP Recruiting ----------
// One provider key, two public boards:
// - MyJobs (https://myjobs.adp.com/<domain>/cx). tenant_key is the career-site domain in lower
//   case (`northwindcareers`). The career-site record names the organization (`orgoid`) whose
//   requisitions the listing serves; the listing and details need it and the domain as
//   request headers. Listing rows carry title and location; postingDate and the body come
//   from the per-requisition detail.
// - Workforce Now (https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=<guid>).
//   tenant_key is `wfn:<cid>`, plus `/<ccId>` when the board's ccId is not 19000101_000001: the
//   API answers a wrong ccId with an empty board, so the ccId is part of the identity. Some
//   clients are served only on workforcenow.cloud.adp.com (the other host answers 404); that
//   host comes from the source's recorded board URL for the same cid, never from anywhere else.
export const ADP_MYJOBS_PAGE = 100, ADP_MYJOBS_PAGES = 50, ADP_WFN_PAGE = 20, ADP_WFN_PAGES = 100;
export const ADP_WFN_DEFAULT_CCID = '19000101_000001';
const MYJOBS_ORIGIN = 'https://myjobs.adp.com', MYJOBS_API = `${MYJOBS_ORIGIN}/public/staffing/v1`;
const MYJOBS_DOMAIN = /^[a-z0-9][a-z0-9_-]{1,63}$/i, MYJOBS_RESERVED = new Set(['public', 'api', 'static', 'assets', 'cx']);
const MYJOBS_REQ = /^\d{1,20}$/;
const WFN_HOST = /^workforcenow(?:\.cloud)?\.adp\.com$/;
const WFN_PAGE_PATH = '/mascsr/default/mdf/recruitment/recruitment.html';
const WFN_API_PATH = '/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions';
const CCID = /^\d{1,20}_\d{1,6}$/, WFN_ITEM = /^\d{1,20}_\d{1,6}$/;
// A MyJobs board or job link: {domain, req_id} (req_id only for /job-details?reqId=<n>).
export function adpMyJobsUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || u.hostname !== 'myjobs.adp.com') return null;
  const parts = u.pathname.split('/').filter(Boolean), domain = String(parts[0] || '').toLowerCase();
  if (!MYJOBS_DOMAIN.test(domain) || MYJOBS_RESERVED.has(domain)) return null;
  const req = param(u, 'reqid');
  return {domain, req_id: parts.includes('job-details') && MYJOBS_REQ.test(req || '') ? req : null};
}
// A Workforce Now recruitment page link: {host, cid, ccid, job_id}.
export function adpWfnUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || !WFN_HOST.test(u.hostname) || u.pathname !== WFN_PAGE_PATH) return null;
  const cid = param(u, 'cid'), ccid = param(u, 'ccid') || ADP_WFN_DEFAULT_CCID, job = param(u, 'jobid');
  if (!GUID.test(cid || '') || !CCID.test(ccid)) return null;
  return {host: u.hostname, cid: cid.toLowerCase(), ccid, job_id: WFN_ITEM.test(job || '') ? job : null};
}
function wfnBoard(cid, ccid, host = 'workforcenow.adp.com') {
  const origin = `https://${host}`;
  return {variant: 'wfn', cid, ccid, host, tenant: `wfn:${cid}${ccid === ADP_WFN_DEFAULT_CCID ? '' : `/${ccid}`}`,
    jobs: `${origin}${WFN_API_PATH}`, params: {cid, lang: 'en_US', ccId: ccid, locale: 'en_US'},
    board_url: `${origin}${WFN_PAGE_PATH}?cid=${cid}&ccId=${ccid}&lang=en_US`};
}
const myJobsBoard = domain => ({variant: 'myjobs', domain, tenant: domain, site: `${MYJOBS_API}/career-site/${domain}`, jobs: `${MYJOBS_API}/job-requisitions`, board_url: `${MYJOBS_ORIGIN}/${domain}/cx`});
export function adpBoard(tenantKey, publicJobsUrl = null) {
  const key = String(tenantKey || '').trim(), stored = publicJobsUrl ? adpWfnUrl(publicJobsUrl) : null;
  const wfn = /^wfn:([0-9a-f-]{36})(?:\/(\d{1,20}_\d{1,6}))?$/i.exec(key);
  if (wfn) {
    if (!GUID.test(wfn[1])) throw unsupported();
    const cid = wfn[1].toLowerCase(), ccid = wfn[2] || ADP_WFN_DEFAULT_CCID;
    // The recorded board may place this cid on the cloud host; it may never name another board.
    if (stored && (stored.cid !== cid || stored.ccid !== ccid)) throw unsupported();
    return wfnBoard(cid, ccid, stored?.host);
  }
  // Older rows recorded the Workforce Now board under other tenant shapes (a bare cid,
  // `<ccId>/<cid>`, a slug) next to its recruitment URL. Recover the board from that URL;
  // a cid written in the key must be the URL's.
  if (stored) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/.test(key) || (key.match(GUIDS) || []).some(id => id.toLowerCase() !== stored.cid)) throw unsupported();
    return wfnBoard(stored.cid, stored.ccid, stored.host);
  }
  // A MyJobs domain names its board by itself. A recorded URL must be that same board: one
  // anywhere else (an employer page, an ADP Recruiting RTI portal) leaves the key unverified.
  const domain = key.toLowerCase();
  if (!MYJOBS_DOMAIN.test(domain) || MYJOBS_RESERVED.has(domain) || (publicJobsUrl && adpMyJobsUrl(publicJobsUrl)?.domain !== domain)) throw unsupported();
  return myJobsBoard(domain);
}
// MyJobs filters requisitions by Accept-Language, and answers any language it does not
// publish (including `*` and plain `en`) with an empty board, not an error. The adapter reads
// the English (US) board a US visitor sees; other languages list other requisition sets.
export const ADP_MYJOBS_LANGUAGE = 'en-US';
// The listing and detail headers from the career-site record, which must be this domain's.
// A site whose published languages exclude en-US would read as empty: unknown coverage.
export function adpMyJobsHeaders(board, site) {
  if (!site || typeof site !== 'object' || Array.isArray(site)) throw new Error('ats_invalid_inventory');
  const languages = listed(site.supportedLanguages).map(l => l?.codeValue);
  if (String(site.domain || '').toLowerCase() !== board.domain || site.isMyJobsEnabled === false || !/^[A-Z0-9]{8,32}$/i.test(String(site.orgoid || ''))
      || (languages.length && !languages.includes(ADP_MYJOBS_LANGUAGE))) throw new Error('ats_career_site_unverified');
  return {orgoid: String(site.orgoid), 'myjobs-domain': board.domain, 'Accept-Language': ADP_MYJOBS_LANGUAGE};
}
// "Fremont, CA, USA" from a requisition location's address, else its site name.
const adpPlace = l => [l?.address?.cityName, l?.address?.countrySubdivisionLevel1?.codeValue, l?.address?.country?.codeValue].map(htmlText).filter(Boolean).join(', ')
  || htmlText(l?.nameCode?.longName ?? l?.nameCode?.shortName) || null;
export function adpMyJobsListing(board, j) {
  const id = String(j?.reqId ?? '');
  if (!MYJOBS_REQ.test(id)) throw new Error('ats_job_identity_missing');
  const title = htmlText(j.jobTitle);
  if (!title) throw new Error('ats_job_details_missing');
  return {external_job_id: id, title, location: places(listed(j.requisitionLocations).map(adpPlace)), url: `${board.board_url}/job-details?reqId=${id}`, description: '',
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null, salary_min: null, salary_max: null, salary_currency: null, employment_type: null, raw_payload: j};
}
// The detail is `{jobRequisitions: [one]}`; an empty list is a requisition closed before detail.
// MyJobs publishes no structured pay: a range in the body is left to the salary text parser.
export function adpMyJobsDetail(board, entry, payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.jobRequisitions)) throw new Error('ats_invalid_detail');
  if (!payload.jobRequisitions.length) return null;
  const r = payload.jobRequisitions[0];
  if (payload.jobRequisitions.length !== 1 || String(r?.reqId ?? '') !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  const posted = iso(r.postingDate);
  return {...entry, title: htmlText(r.jobTitle) || entry.title, location: places(listed(r.requisitionLocations).map(adpPlace)) || entry.location,
    description: htmlText([r.jobDescription, r.jobQualifications].filter(Boolean).join(' ')), source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown',
    employment_type: htmlText(r.workLevelCode) || null, raw_payload: r};
}
// Workforce Now postDate is local wall time with no zone ("2026-10-27T02:17:00"), and its
// "Z" custom dates disagree with it by hours: keep the calendar day only.
function wfnDay(value) {
  const m = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.exec(String(value || ''));
  const stamp = m ? new Date(`${m[1]}T00:00:00Z`) : null;
  return stamp && !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === m[1] ? stamp.toISOString() : null;
}
// The pay grade range is a salary only when the requisition's SalaryType is annual and both
// ends share one currency; hourly ranges stay in the body for the salary text parser.
function wfnSalary(j) {
  const type = listed(j?.customFieldGroup?.codeFields).find(f => f?.nameCode?.codeValue === 'SalaryType');
  const min = j?.payGradeRange?.minimumRate, max = j?.payGradeRange?.maximumRate;
  const annual = type?.codeValue === 'AN' || /^annual/i.test(String(type?.shortName || ''));
  const low = Number(min?.amountValue), high = Number(max?.amountValue), currency = typeof min?.currencyCode === 'string' ? min.currencyCode : null;
  return annual && low > 0 && high >= low && currency && max?.currencyCode === currency ? {salary_min: low, salary_max: high, salary_currency: currency} : {salary_min: null, salary_max: null, salary_currency: null};
}
export function adpWfnListing(board, j) {
  const id = String(j?.itemID ?? '');
  if (!WFN_ITEM.test(id)) throw new Error('ats_job_identity_missing');
  const title = htmlText(j.requisitionTitle);
  if (!title) throw new Error('ats_job_details_missing');
  const posted = wfnDay(j.postDate);
  return {external_job_id: id, title, location: places(listed(j.requisitionLocations).map(adpPlace)),
    url: `https://${board.host}${WFN_PAGE_PATH}?cid=${board.cid}&ccId=${board.ccid}&jobId=${id}&lang=en_US`, description: '',
    source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? 'day' : null, source_updated_at: null,
    ...wfnSalary(j), employment_type: htmlText(j.workLevelCode?.shortName) || null, raw_payload: j};
}
// An unknown or withdrawn requisition answers 200 with an empty record: closed before detail.
export function adpWfnDetail(board, entry, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('ats_invalid_detail');
  if (payload.itemID == null && !payload.requisitionTitle) return null;
  if (String(payload.itemID) !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  return {...adpWfnListing(board, payload), description: htmlText(payload.requisitionDescription), raw_payload: payload};
}

// ---------- UKG Pro Recruiting (UltiPro) ----------
// tenant_key is `<tenant alias>/<job board id>`, e.g. `NWD1000NWND/0b5c3a3e-...` for the board
// https://recruiting.ultipro.com/NWD1000NWND/JobBoard/0b5c3a3e-.... A tenant is served on exactly
// one of recruiting.ultipro.com, recruiting2.ultipro.com or <name>.rec.pro.ukg.net (another host
// answers 404). The key does not name the host: it comes from the source's recorded board URL,
// which must be this same board on one of those hosts. Older rows that recorded only the alias
// get the board ID from that URL too. The listing is POST .../JobBoardView/LoadSearchResults
// (`Top`/`Skip`, `totalCount`); the full body is embedded in each posting's public detail page.
export const UKG_PAGE = 50, UKG_PAGES = 60;
const UKG_HOST = /^(?:recruiting2?\.ultipro\.com|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.rec\.pro\.ukg\.net)$/;
const UKG_ALIAS = /^[A-Za-z0-9]{3,32}$/;
// A UKG board or posting link: {host, alias, board, opportunity_id}.
export function ukgUrl(raw) {
  const u = httpsUrl(raw);
  if (!u || !UKG_HOST.test(u.hostname)) return null;
  const p = u.pathname.split('/').filter(Boolean);
  if (!UKG_ALIAS.test(p[0] || '') || String(p[1] || '').toLowerCase() !== 'jobboard' || !GUID.test(p[2] || '') || p.length > 4 || (p[3] && p[3] !== 'OpportunityDetail')) return null;
  const opportunity = p[3] ? param(u, 'opportunityid') : null;
  if (p[3] && !GUID.test(opportunity || '')) return null;
  return {host: u.hostname, alias: p[0], board: p[2].toLowerCase(), opportunity_id: opportunity ? opportunity.toLowerCase() : null};
}
export function ukgBoard(tenantKey, publicJobsUrl = null) {
  const m = /^([A-Za-z0-9]{3,32})(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/i.exec(String(tenantKey || '').trim());
  const url = ukgUrl(publicJobsUrl);
  if (!m || !url || url.alias.toLowerCase() !== m[1].toLowerCase() || (m[2] && m[2].toLowerCase() !== url.board)) throw unsupported();
  const base = `https://${url.host}/${m[1]}/JobBoard/${url.board}`;
  return {host: url.host, alias: m[1], board: url.board, tenant: `${m[1]}/${url.board}`, base, search: `${base}/JobBoardView/LoadSearchResults`, board_url: base};
}
// The search the public board itself posts: every posting, newest first, no filters.
export const ukgSearch = skip => ({
  opportunitySearch: {Top: UKG_PAGE, Skip: skip, QueryString: '', OrderBy: [{Value: 'postedDateDesc', PropertyName: 'PostedDate', Ascending: false}],
    Filters: [4, 5, 6].map(fieldName => ({t: 'TermsSearchFilterDto', fieldName, extra: null, values: []}))},
  matchCriteria: {PreferredJobs: [], Educations: [], LicenseAndCertifications: [], Skills: [], hasNoLicenses: false, SkippedSkills: []},
});
const ukgPlace = l => [l?.Address?.City, l?.Address?.State?.Code, l?.Address?.Country?.Code].map(htmlText).filter(Boolean).join(', ') || htmlText(l?.LocalizedName) || null;
const ukgType = full => full === true ? 'Full-time' : full === false ? 'Part-time' : null;
export function ukgListing(board, j) {
  const id = String(j?.Id ?? '').toLowerCase();
  if (!GUID.test(id)) throw new Error('ats_job_identity_missing');
  const title = htmlText(j.Title);
  if (!title) throw new Error('ats_job_details_missing');
  const posted = iso(j.PostedDate);
  return {external_job_id: id, title, location: places(listed(j.Locations).map(ukgPlace)), url: `${board.base}/OpportunityDetail?opportunityId=${id}`, description: htmlText(j.BriefDescription),
    source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_updated_at: null, salary_min: null, salary_max: null, salary_currency: null,
    employment_type: ukgType(j.FullTime), raw_payload: j};
}
// The detail page passes the posting to `new US.Opportunity.CandidateOpportunityDetail({...})`.
// Returns that object, or null for UKG's "opportunity not found" page (a closed posting).
// Anything else is ats_invalid_detail: the page changed and the body is unknown.
export function ukgDetailObject(html) {
  const text = String(html ?? ''), marker = 'CandidateOpportunityDetail(', at = text.indexOf(marker);
  if (at < 0) {
    if (text.includes('Opportunity.OpportunityError.NotFoundErrorMessage')) return null;
    throw new Error('ats_invalid_detail');
  }
  const start = at + marker.length;
  if (text[start] !== '{') throw new Error('ats_invalid_detail');
  // The object literal ends at its matching brace; braces inside JSON strings do not count.
  for (let i = start, depth = 0, quoted = false, escaped = false; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)); } catch { throw new Error('ats_invalid_detail'); }
    }
  }
  throw new Error('ats_invalid_detail');
}
// Only CompensationAnnual* states a pay period; PayRange does not (it is hourly on many
// boards), so it stays on raw_payload and the body's text goes to the salary parser.
export function ukgDetail(board, entry, html) {
  const o = ukgDetailObject(html);
  if (o === null || o?.OpportunityIsClosed === true) return null;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('ats_invalid_detail');
  if (String(o.Id || '').toLowerCase() !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  const title = htmlText(o.Title);
  if (!title) throw new Error('ats_job_details_missing');
  const low = Number(o.CompensationAnnualMinimum), high = Number(o.CompensationAnnualMaximum), currency = typeof o.CompensationCurrencyCode === 'string' && o.CompensationCurrencyCode ? o.CompensationCurrencyCode : null;
  const pay = low > 0 && high >= low && currency ? {salary_min: low, salary_max: high, salary_currency: currency} : {salary_min: null, salary_max: null, salary_currency: null};
  // The detail's PostedDate is when the opportunity was first posted on any board (months
  // earlier for a reposted job). This board's own date is its membership's ExternalPostedDate,
  // the date the listing shows.
  const membership = listed(o.JobBoardMemberships).find(m => String(m?.JobBoardId || '').toLowerCase() === board.board);
  const posted = iso(membership?.ExternalPostedDate) || entry.source_posted_at;
  return {...entry, title, location: places(listed(o.Locations).map(ukgPlace)) || entry.location, description: htmlText(o.Description),
    source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_updated_at: iso(o.UpdatedDate), ...pay,
    employment_type: ukgType(o.FullTime) || entry.employment_type, raw_payload: o};
}

// ---------- Jibe career sites ----------
// tenant_key is the career site's own host name (`careers.northwind.example`): Jibe serves the
// employer's careers domain. The host must be a public DNS name (no IP literal, port,
// credentials or internal suffix), the same rule as a WordPress feed's host. The listing
// GET https://<host>/api/jobs?page=<n>&limit=<k> (pages from 1, `totalCount`) carries complete
// postings; per-posting API paths are not JSON on every site and are never requested.
export const JIBE_PAGE = 50, JIBE_PAGES = 100;
const JIBE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export function jibeBoard(tenantKey) {
  const host = String(tenantKey || '').trim().toLowerCase();
  if (!siteHost(host)) throw unsupported();
  return {host, tenant: host, origin: `https://${host}`, jobs: `https://${host}/api/jobs`, board_url: `https://${host}/jobs`};
}
// Pay is often only in the body ("a wage range of $34-$36 per hour"); the salary text parser reads it.
export function jibePosting(board, row) {
  const d = row?.data, id = String(d?.req_id ?? '');
  if (!d || typeof d !== 'object' || !JIBE_ID.test(id)) throw new Error('ats_job_identity_missing');
  const title = htmlText(d.title);
  if (!title) throw new Error('ats_job_details_missing');
  const posted = iso(d.posted_date);
  return {external_job_id: id, title, location: htmlText(d.full_location) || [d.city, d.state, d.country].map(htmlText).filter(Boolean).join(', ') || null,
    url: `${board.origin}/jobs/${id}`, description: htmlText([d.description, d.responsibilities, d.qualifications].filter(Boolean).join(' ')),
    source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_updated_at: iso(d.update_date),
    salary_min: null, salary_max: null, salary_currency: null, employment_type: htmlText(d.employment_type) || null, raw_payload: d};
}
