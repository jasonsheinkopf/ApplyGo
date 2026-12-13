// iCIMS career portals (https://<portal>.icims.com/jobs/search), read by fetchAts (ats-fetch.mjs)
// like any other provider. Pure parsing; ats-fetch.mjs makes every request. iCIMS publishes no
// public listing API: the portal is server-rendered HTML. The listing is the portal's own search
// pages (`pr` from 0, "Page <n> of <N>"), and each body comes from the posting's public page,
// whose JSON-LD JobPosting carries the full description and locations.
// The database supplies tenants, never URLs: every request URL is a fixed template on
// https://<portal>.icims.com built from the validated tenant key. The only part ever taken from a
// source's recorded board URL is a `searchPositionType` filter on that same portal. Portal content
// is untrusted data: it is parsed into posting fields and never followed, except that a posting
// page is read on the <portal>.icims.com host its listing card links to (a hub portal links to
// sister portals), under the same subdomain rule as the tenant.
import {decodeEntities, htmlText} from './agency-feeds.mjs';

const unsupported = () => new Error('unsupported_or_unresolved_ats');
// Listing pages read per board. Portals serve 10 to 50 postings a page, so up to 5,000 postings.
export const ICIMS_PAGES = 100;
// A portal subdomain (`careers-kwe`, `uscareers-fujifilm`). iCIMS's own service hosts are not portals.
const PORTAL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NOT_PORTAL = /^(?:www|api|social|login|images|cdn\d*|community|developer|developers|help|status|support|care|ir)$/;
const ICIMS_HOST = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.icims\.com$/;
// The one search filter a tenant may carry: the portal's "position type" (on multi-company
// portals, the employing company) as its numeric option value. Other portal search fields
// (category, location, keyword, radius) are a visitor's search, never a board.
const FILTER = /^\d{1,9}$/;
const VISITOR_FILTERS = ['searchcategory', 'searchlocation', 'searchkeyword', 'searchzip', 'searchradius'];
const JOB_ID = /^\d{1,12}$/;
// A query parameter by case-insensitive name.
const param = (u, name) => { for (const [k, v] of u.searchParams) if (k.toLowerCase() === name) return v; return null; };
const portalName = sub => PORTAL.test(sub) && !NOT_PORTAL.test(sub) ? sub : null;

// An iCIMS portal link: {sub, job_id, position_type, visitor_filter} (job_id for /jobs/<id>/...).
// Only https links on <portal>.icims.com with no credentials or port qualify.
export function icimsUrl(raw) {
  let u; try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  const m = ICIMS_HOST.exec(u.hostname.toLowerCase()), sub = m ? portalName(m[1]) : null;
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !sub) return null;
  const p = u.pathname.split('/').filter(Boolean);
  const job = p[0] === 'jobs' && JOB_ID.test(p[1] || '') && p[p.length - 1] === 'job' && p.length <= 4 ? p[1] : null;
  const type = param(u, 'searchpositiontype');
  return {sub, job_id: job, position_type: type && FILTER.test(type) ? type : type ? undefined : null,
    visitor_filter: VISITOR_FILTERS.some(k => (param(u, k) || '').trim() !== '')};
}
// tenant_key is the portal subdomain, plus `?searchPositionType=<n>` for one company of a
// multi-company portal: `careers-kwe`, `uscareers-fujifilm?searchPositionType=24216`. Older rows
// that wrote the host (`careers-jobyaviation.icims.com`) are read as the subdomain. A recorded
// board URL must be this same portal: a key without a filter takes the URL's searchPositionType,
// a key with one must agree with it, and a URL carrying a visitor's search is refused.
export function icimsBoard(tenantKey, publicJobsUrl = null) {
  const m = /^([a-z0-9-]{1,63})(?:\.icims\.com)?(?:\?searchPositionType=(\d{1,9}))?$/i.exec(String(tenantKey || '').trim());
  const sub = m ? portalName(m[1].toLowerCase()) : null;
  if (!sub) throw unsupported();
  let type = m[2] || null;
  if (publicJobsUrl) {
    const stored = icimsUrl(publicJobsUrl);
    if (!stored || stored.sub !== sub || stored.position_type === undefined || stored.visitor_filter || (type && stored.position_type && stored.position_type !== type)) throw unsupported();
    type ||= stored.position_type;
  }
  const host = `${sub}.icims.com`, filter = type ? {searchPositionType: type} : {};
  const board = new URL(`https://${host}/jobs/search`);
  for (const [k, v] of Object.entries({ss: '1', ...filter})) board.searchParams.set(k, v);
  return {sub, host, position_type: type, tenant: `${sub}${type ? `?searchPositionType=${type}` : ''}`, search: `https://${host}/jobs/search`,
    params: {ss: 1, ...filter, in_iframe: 1}, board_url: board.href};
}
// The posting's public page, without the title slug (iCIMS ignores it, and it changes with the
// title). A hub portal lists the jobs of sister portals of the same customer and links each to
// its own portal; the hub serves those pages without a body ("UNAVAILABLE"), so a posting's page
// is on the portal its listing row links to: a host under the same <portal>.icims.com rule.
export const icimsJobUrl = (host, id) => `https://${host}/jobs/${id}/job`;
// The page to read for a listing entry: its own URL, re-checked against that rule.
export function icimsDetailUrl(entry) {
  const link = icimsUrl(entry?.url);
  if (!link || link.job_id !== entry.external_job_id || icimsJobUrl(`${link.sub}.icims.com`, link.job_id) !== entry.url) throw new Error('ats_detail_identity_mismatch');
  return entry.url;
}

// Locations as the portal writes them, "US-MI-Romulus" or "US-VA-Arlington | US-MD-Ellicott City":
// "Romulus, MI, US"; "US-Remote" is "Remote, US"; anything else is kept as written.
export function icimsPlaces(text) {
  const place = raw => {
    const s = raw.trim(), full = /^([A-Z]{2})-([A-Z0-9]{1,3})-(.*)$/.exec(s), short = full ? null : /^([A-Z]{2})-(.+)$/.exec(s);
    return full ? [full[3].trim(), full[2], full[1]].filter(Boolean).join(', ') : short ? `${short[2].trim()}, ${short[1]}` : s;
  };
  return [...new Set(htmlText(text).split('|').map(place).filter(Boolean))].join('; ') || null;
}
// JSON-LD addresses, which iCIMS pads with "UNAVAILABLE" (and sometimes several locations run
// together in one field): only clean parts are kept.
const clean = v => { const s = typeof v === 'string' ? decodeEntities(v).trim() : ''; return s && s !== 'UNAVAILABLE' && !/[\n|]/.test(s) ? s : null; };
// An address without a clean city or region says only the country, which is kept only when no
// address says more.
function ldPlaces(places) {
  const addresses = (Array.isArray(places) ? places : [places]).map(l => l?.address).filter(a => a && typeof a === 'object');
  const named = addresses.filter(a => clean(a.addressLocality) || clean(a.addressRegion));
  const parts = named.length ? named.map(a => [a.addressLocality, a.addressRegion, a.addressCountry].map(clean).filter(Boolean).join(', ')) : addresses.map(a => clean(a.addressCountry));
  return [...new Set(parts.filter(Boolean))].join('; ') || null;
}
// The value of the labelled header field ("Job Locations", "Location : Location", ...).
const labelled = (html, re) => { const m = new RegExp(`<span class="sr-only field-label">\\s*(?:${re})\\s*</span>\\s*<span[^>]*>([\\s\\S]*?)</span>`, 'i').exec(html); return m ? htmlText(m[1].replace(/<span class="sr-only">[\s\S]*?<\/span>/gi, '')) : null; };
const LOCATION_LABEL = '(?:Job )?Locations?(?: : [^<]{1,40})?';

// One search results page. Returns {page, pages, rows, portal_name, position_type_label}:
// `page` and `pages` from "Page <n> of <N>" (0 and 0 for a portal answering "no jobs were found").
// Anything that is not a listing page (a portal moved to another careers site answers with a
// script redirect; a page in an unexpected layout) is unknown coverage, never an empty board.
export function icimsListingPage(board, html) {
  const text = String(html ?? '');
  if (!text.includes('iCIMS_ListingsPage')) throw new Error(/window\.top\.location\.href\s*=/.test(text) ? 'ats_portal_redirected' : 'ats_invalid_inventory');
  // A filtered portal must show the filter selected: an unknown option value answers the whole portal.
  let label = null;
  if (board.position_type) {
    const select = /<select[^>]*name="searchPositionType"[^>]*>([\s\S]*?)<\/select>/i.exec(text)?.[1] || '';
    const option = new RegExp(`<option value="${board.position_type}"\\s+selected(?:="selected")?\\s*>([^<]*)`, 'i').exec(select);
    if (!option) throw new Error('ats_career_site_unverified');
    label = htmlText(option[1]) || null;
  }
  const name = /<meta name="description" content="View all current positions at ([^"]{1,200}?) across all categories/i.exec(text)?.[1];
  const meta = {portal_name: name ? decodeEntities(name).trim() : null, position_type_label: label};
  const cards = text.split(/<li class="iCIMS_JobCardItem[^"]*">/i).slice(1);
  const counter = /Page\s+(\d{1,4})\s+of\s+(\d{1,4})\s*<\/h2>/i.exec(text);
  if (!counter) {
    if (!cards.length && /Sorry, no jobs were found/i.test(text)) return {page: 0, pages: 0, rows: [], ...meta};
    throw new Error('ats_invalid_inventory');
  }
  const rows = cards.map(card => {
    const body = card.split(/<\/li>/i)[0];
    const link = /<a href="(https:\/\/([a-z0-9-]+)\.icims\.com\/jobs\/(\d{1,12})\/[^"]*)"[^>]*class="iCIMS_Anchor"(?:[^>]*title="([^"]*)")?/i.exec(body);
    const sub = link ? portalName(link[2].toLowerCase()) : null;
    if (!sub) throw new Error('ats_job_identity_missing');
    const title = htmlText(/<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(body)?.[1]) || htmlText(String(link[4] || '').replace(/^\d+\s+-\s+/, ''));
    // The portal and filter names ride on every row: the resolver reads them as board metadata.
    return {id: link[3], host: `${sub}.icims.com`, title, location: labelled(body, LOCATION_LABEL), posted_text: labelled(body, 'Posted Date'),
      snippet: htmlText(/<div class="col-xs-12 description">([\s\S]*?)<\/div>/i.exec(body)?.[1]).slice(0, 500) || null, ...meta};
  });
  return {page: Number(counter[1]) - 1, pages: Number(counter[2]), rows, ...meta};
}
// A listing row: identity, title and the portal's location; no body and no date. The external
// ID is the iCIMS job ID in the posting's path (/jobs/<id>/), the ID every portal of the customer
// shares, not the requisition label ("2026-1845") some portals print beside it.
export function icimsListing(board, row) {
  const host = ICIMS_HOST.exec(String(row?.host ?? ''));
  if (!JOB_ID.test(String(row?.id ?? '')) || !host || !portalName(host[1])) throw new Error('ats_job_identity_missing');
  if (!row.title) throw new Error('ats_job_details_missing');
  return {external_job_id: String(row.id), title: row.title, location: icimsPlaces(row.location), url: icimsJobUrl(row.host, row.id), description: '',
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null, salary_min: null, salary_max: null, salary_currency: null, employment_type: null, raw_payload: row};
}

// The JobPosting object of a posting page's JSON-LD blocks, or null when there is none.
export function icimsJobPosting(html) {
  for (const [, block] of String(html ?? '').matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(block); } catch { continue; }
    for (const item of [data, ...(Array.isArray(data) ? data : []), ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])])
      if (item && typeof item === 'object' && item['@type'] === 'JobPosting') return item;
  }
  return null;
}
// datePosted is the calendar day the job was posted, written as local midnight ("2026-10-27T04:00:00.000Z").
// A portal that publishes no posting date writes the request time two years back instead, with
// validThrough three years after it to the millisecond: that is no date at all.
const YEAR_MS = 365.2425 * 86400000;
export function icimsPostedDay(posting, now = Date.now()) {
  const posted = Date.parse(posting?.datePosted), through = Date.parse(posting?.validThrough);
  if (!Number.isFinite(posted) || posted > now + 86400000) return null;
  const shifted = new Date(posted); shifted.setUTCFullYear(shifted.getUTCFullYear() + 3);
  if (shifted.getTime() === through || Math.abs(posted + 2 * YEAR_MS - now) < 2 * 86400000) return null;
  return `${new Date(posted).toISOString().slice(0, 10)}T00:00:00.000Z`;
}
// baseSalary names a pay period only through unitText; iCIMS portals usually omit it (monthly,
// hourly and annual amounts look alike), so only an annual range is a salary. The rest stays on
// raw_payload, and pay in the body goes to the salary text parser.
function icimsSalary(posting) {
  const pay = posting?.baseSalary, value = pay?.value && typeof pay.value === 'object' ? pay.value : pay;
  const unit = String(value?.unitText || pay?.unitText || '').toUpperCase(), low = Number(value?.minValue), high = Number(value?.maxValue);
  const currency = typeof pay?.currency === 'string' && pay.currency ? pay.currency : null;
  return unit === 'YEAR' && low > 0 && high >= low && currency ? {salary_min: low, salary_max: high, salary_currency: currency} : {salary_min: null, salary_max: null, salary_currency: null};
}
const EMPLOYMENT = {FULL_TIME: 'Full-time', PART_TIME: 'Part-time', CONTRACTOR: 'Contract', TEMPORARY: 'Temporary', INTERN: 'Internship', PER_DIEM: 'Per diem', VOLUNTEER: 'Volunteer'};
// A posting page: the JSON-LD JobPosting supplies title, body, posting day and type; the location
// is the portal's own header field, else the listing's, else the JSON-LD addresses. A page
// without a JobPosting is ats_invalid_detail (the page changed and the body is unknown); a
// JobPosting for another job ID is ats_detail_identity_mismatch.
export function icimsDetail(board, entry, html, now = Date.now()) {
  const posting = icimsJobPosting(html);
  if (!posting) throw new Error('ats_invalid_detail');
  const id = /\/jobs\/(\d{1,12})\//.exec(String(posting.url || ''))?.[1];
  if (id && id !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  // A page without the body (a hub portal's copy of a sister portal's job) says "UNAVAILABLE".
  const description = htmlText(posting.description);
  if (!description || description === 'UNAVAILABLE') throw new Error('ats_invalid_detail');
  const posted = icimsPostedDay(posting, now);
  return {...entry, title: htmlText(posting.title) || entry.title,
    location: icimsPlaces(labelled(String(html), LOCATION_LABEL)) || entry.location || ldPlaces(posting.jobLocation),
    description, source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? 'day' : null,
    ...icimsSalary(posting), employment_type: EMPLOYMENT[String(posting.employmentType || '').toUpperCase()] || null,
    raw_payload: {...posting, description: undefined, listing: entry.raw_payload}};
}
