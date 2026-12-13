// SAP SuccessFactors career sites (Career Site Builder, on the employer's own careers domain:
// https://jobs.northwind.example), read by fetchAts (ats-fetch.mjs) like any other provider. Pure
// parsing; ats-fetch.mjs makes every request. Two site generations answer the same search page
// (/search/): a classic site renders its results in the page (a table or tiles, `startrow` paging,
// "Results 1 – 25 of N"), and a Unify site loads them from the site's job search service
// (POST /services/recruiting/v1/jobs, `pageNumber` paging, `totalJobs`). Each body comes from the
// posting's page on the same site (JSON-LD when present, else the schema.org microdata or the
// layout fields the site renders).
// The site's RSS feed (20 newest items, no paging) and sitemaps (stale and every locale) are not
// complete listings and are never read.
// The database supplies tenants, never URLs: every request URL is a fixed template on the tenant
// host, which must be a public DNS name and the host of the source's recorded board URL. Site
// content is untrusted data: it is parsed into posting fields and never followed; a posting page is
// read only at a path of the job-page shape on that same host.
import {decodeEntities, htmlText, siteHost} from './agency-feeds.mjs';

const unsupported = () => new Error('unsupported_or_unresolved_ats');
// Postings read per board. Classic sites serve 5 to 50 rows a page, Unify sites 10.
export const SF_MAX_POSTINGS = 5000;
// One locale's board. A site lists each language separately, under other job IDs, and the
// same requisition can be posted in several, so a board is exactly one locale.
export const SF_DEFAULT_LOCALE = 'en_US';
// SAP's own hosts (legacy career portals career<N>.successfactors.com, API and staging hosts) are
// not Career Site Builder sites.
const SAP_HOST = /(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu|cn)|jobs2web\.com)$/;
// The first path segment of a brand site (`/hma`, `/Hydranautics`); never a page of the site itself.
const BRAND = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const NOT_BRAND = /^(search|job|jobs|go|content|talentcommunity|services|platform|errorpage|sitemap\.xml|sitemap|viewalljobs|job_search|js|css|portal|career|careers)$/i;
const LOCALE = /^[a-z]{2}_[A-Z]{2}$/;
const JOB_ID = /^\d{1,15}$/;

// tenant_key is the career site's host, plus the brand path of a brand site and a locale other
// than en_US: `jobs.northwind.example`, `careers.northwind.example/robotics`,
// `jobs.northwind.example?locale=de_DE`. The host must be a public DNS name that is not an SAP
// host; anything else is unsupported_or_unresolved_ats before any request.
export function successfactorsTenant(tenantKey) {
  const m = /^([a-z0-9.-]{4,253})(?:\/([^/?#]{1,64}))?\/?(?:\?locale=([^&#]{5}))?$/i.exec(String(tenantKey || '').trim());
  const host = m?.[1].toLowerCase(), brand = m?.[2] || null, locale = m?.[3] || SF_DEFAULT_LOCALE;
  if (!m || !siteHost(host) || SAP_HOST.test(host) || (brand && (!BRAND.test(brand) || NOT_BRAND.test(brand))) || !LOCALE.test(locale)) throw unsupported();
  const base = `https://${host}${brand ? `/${brand}` : ''}`, query = locale === SF_DEFAULT_LOCALE ? '' : `?locale=${locale}`;
  return {host, brand, locale, tenant: `${host}${brand ? `/${brand}` : ''}${query}`, origin: `https://${host}`, base,
    // Sorted by job ID, a key no two postings share: date and title order ties, and offset paging
    // over ties skips and repeats postings.
    search: `${base}/search/`, params: {locale, sortColumn: 'id', sortDirection: 'asc'},
    api: `https://${host}/services/recruiting/v1/jobs`, board_url: `${base}/search/${query}`};
}
// The board a source reads: its tenant, whose host must also be the host of the source's
// recorded board URL (public_jobs_url, https, under the brand path of a brand site). A source
// without one, or with one on another host or under another brand path, is
// unsupported_or_unresolved_ats before any request.
export function successfactorsBoard(tenantKey, publicJobsUrl = null) {
  const board = successfactorsTenant(tenantKey);
  let recorded; try { recorded = new URL(String(publicJobsUrl || '').trim()); } catch { throw unsupported(); }
  // A recorded URL under a brand path the key does not name is another board of the same host.
  const first = recorded.pathname.split('/').filter(Boolean)[0] || '';
  if (recorded.protocol !== 'https:' || recorded.hostname.toLowerCase() !== board.host || recorded.port || recorded.username || recorded.password
    || (board.brand ? first.toLowerCase() !== board.brand.toLowerCase() : first && !NOT_BRAND.test(first))) throw unsupported();
  return board;
}
// The Unify job search request for one page (from 0). Sorted by date, the one order the service
// keeps stable across pages (its default order shuffles between requests).
export const successfactorsUnifyQuery = (board, page) => ({locale: board.locale, pageNumber: page, sortBy: 'date', keywords: '', location: '', facetFilters: {}, brand: '', skills: [], categoryId: 0, alertId: '', rcmCandidateId: ''});

const number = text => { const digits = String(text ?? '').replace(/[^\d]/g, ''); return digits && digits.length <= 7 ? Number(digits) : null; };
// The element that starts at `at` (an opening tag), with everything nested in it: its inner HTML.
function elementAt(html, at) {
  const open = /^<([a-z][a-z0-9]*)\b[^>]*>/i.exec(html.slice(at));
  if (!open) return '';
  const tag = new RegExp(`<(/?)${open[1]}\\b[^>]*>`, 'gi');
  tag.lastIndex = at + open[0].length;
  for (let depth = 1, m; (m = tag.exec(html));) if ((depth += m[1] ? -1 : 1) === 0) return html.slice(at + open[0].length, m.index);
  return html.slice(at + open[0].length);
}
// Inner HTML of every element whose opening tag matches `attr` (a regex source matched inside the tag).
const elements = (html, attr) => [...html.matchAll(new RegExp(`<[a-z][a-z0-9]*\\b[^>]*${attr}[^>]*>`, 'gi'))].map(m => elementAt(html, m.index));
// "Hyundai Motor Company Jobs | ..." names the site's company in the page title.
const siteName = html => { const t = /<title>\s*([^<|]{1,200}?)\s+Jobs\s*(?:\||<)/i.exec(html)?.[1]; return t ? decodeEntities(t).trim() : null; };

// A tile's field value (`location`, `city`, `date`, ...): the first (desktop) copy of the tile.
const tileField = (body, name) => htmlText(new RegExp(`<div id="[^"]*-section-${name}-value"[^>]*>([\\s\\S]*?)</div>`, 'i').exec(body)?.[1]) || null;
// The job title link of a result row or tile: its attributes and text.
const TITLE_LINK = /<a\b([^>]*\bclass="jobTitle-link\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/i;
// A job path as the site links it: [/<brand>]/job/<slug>/<id>/ (classic) or /job/<slug>/<id>-<locale>/
// (Unify), relative or absolute on the tenant host. Returns {id, url} or null. An href read from
// a page is entity-decoded once (`html`); a URL already built is checked as it is. A brand site can
// list a sister brand's jobs under that brand's path (Teradyne lists /Universal-Robots/job/...):
// job IDs are the site's, whatever the path, so any brand path on the host is the same site.
function jobLink(board, href, unify = false, html = true) {
  const raw = html ? decodeEntities(String(href ?? '').trim()) : String(href ?? '');
  let u; try { u = new URL(raw, board.origin); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== board.host || u.port || u.username || u.password || u.search || u.hash || /%(?:2e|2f|5c)/i.test(u.pathname)) return null;
  const m = /^(?:\/([^/]+))?\/job\/([^/]+)\/(\d{1,15})(?:-([a-z]{2}_[A-Z]{2}))?\/$/.exec(u.pathname), brand = m?.[1] ?? null;
  if (!m || (brand && (!BRAND.test(brand) || NOT_BRAND.test(brand))) || m[2] === '..' || m[2] === '.' || (unify ? m[4] !== board.locale || brand : m[4])) return null;
  return {id: m[3], url: u.href};
}

// One search page. Returns {variant: 'unify', site_name} for a Unify site (its results are not in
// the page), or {variant: 'classic', layout, total, from, rows, site_name}: `total` is the
// displayed total ("Results <b>1 – 25</b> of <b>N</b>", or the tiles' jobRecordsFound), `from` the
// first row's position, and rows {id, url, title, location, date_text, site_name}. A page that is
// not a Career Site Builder page in the board's locale (another careers site, a site that does not
// publish the locale and answers in its default one) is ats_career_site_unverified; a page with
// rows but no total, or a total and no "no results" notice, is unknown coverage.
export function successfactorsSearchPage(board, html, startrow = 0) {
  const text = String(html ?? '');
  const lang = /<html\b[^>]*\blang="([a-z]{2})-([A-Z]{2})"/.exec(text);
  if (!/\bj2w\.[A-Za-z]/.test(text) || !lang || `${lang[1]}_${lang[2]}` !== board.locale) throw new Error('ats_career_site_unverified');
  const site_name = siteName(text);
  if (/j2w\.searchResultsUnify|xweb\/rmk-jobs-search/.test(text)) return {variant: 'unify', site_name};
  const tiles = text.split(/<li class="job-tile\b/i).slice(1), table = text.split(/<tr class="data-row\b/i).slice(1);
  let rows, total, from;
  if (tiles.length || /jobRecordsFound\s*:/.test(text)) {
    total = number(/jobRecordsFound\s*:\s*parseInt\("(\d{1,7})"\)/.exec(text)?.[1]);
    rows = tiles.map((tile, i) => {
      const body = tile.split(/<\/li>/i)[0], link = jobLink(board, /\bdata-url="([^"]*)"/.exec(body)?.[1]);
      if (!link || /\bjob-id-(\d+)/.exec(body)?.[1] !== link.id) throw new Error('ats_job_identity_missing');
      // Tiles count from 1 on every page.
      if (number(/\bdata-row-index="(\d+)"/.exec(body)?.[1]) !== i + 1) throw new Error('ats_invalid_inventory');
      const place = tileField(body, 'location') || tileField(body, 'multilocation') || ['city', 'state', 'country'].map(f => tileField(body, f)).filter(Boolean).join(', ');
      return {id: link.id, url: link.url, title: htmlText(TITLE_LINK.exec(body)?.[2]), location: place || null, date_text: tileField(body, 'date')};
    });
    // "Showing 26 to 14 of 39 Jobs" (the second number is this page's count) in the site's
    // language: the first number is the first row's position. One result reads "Showing 1 Job".
    const shown = (decodeEntities(/id="tile-search-results-label"[^>]*>([^<]{1,200})</.exec(text)?.[1] || '').match(/\d[\d.,]*/g) || []).map(number);
    from = shown.length >= 3 ? shown[0] : rows.length === 1 && total === 1 ? 1 : null;
  } else {
    const label = /class="paginationLabel"[^>]*>[^<]*<b>([^<]{1,30})<\/b>[^<]*<b>([^<]{1,20})<\/b>/i.exec(text);
    const range = label ? /^\s*([\d.,\s]+?)\s*[–—-]\s*([\d.,\s]+?)\s*$/.exec(decodeEntities(label[1])) : null;
    total = label ? number(label[2]) : null;
    from = range ? number(range[1]) : null;
    rows = table.map(row => {
      const body = row.split(/<\/tr>/i)[0], a = TITLE_LINK.exec(body), link = jobLink(board, a ? /\bhref="([^"]*)"/.exec(a[1])?.[1] : null);
      if (!link) throw new Error('ats_job_identity_missing');
      return {id: link.id, url: link.url, title: htmlText(a[2]), location: htmlText(/<span class="jobLocation">([\s\S]*?)<\/span>/i.exec(body)?.[1]) || null,
        date_text: htmlText(/<span class="jobDate">([\s\S]*?)<\/span>/i.exec(body)?.[1]) || null};
    });
    if (range && rows.length && number(range[2]) - from + 1 !== rows.length) throw new Error('ats_invalid_inventory');
  }
  const empty = /\bid="noresults"/.test(text) && !rows.length;
  if (total === null && empty) total = 0;
  if (total === null || (rows.length && from !== startrow + 1) || (!rows.length && !empty)) throw new Error('ats_invalid_inventory');
  for (const row of rows) row.site_name = site_name;
  return {variant: 'classic', layout: tiles.length || /jobRecordsFound/.test(text) ? 'tiles' : 'table', total, from, rows, site_name};
}
// One Unify job search page: {total, rows}. A page past the end answers the total without
// results; anything without a numeric total is not a listing.
export function successfactorsUnifyPage(board, payload, site_name = null) {
  const total = payload?.totalJobs;
  if (!Number.isInteger(total) || total < 0 || (payload.jobSearchResult !== undefined && !Array.isArray(payload.jobSearchResult))) throw new Error('ats_invalid_inventory');
  return {total, rows: (payload.jobSearchResult || []).map(r => ({...(r?.response && typeof r.response === 'object' ? r.response : {}), unify: true, site_name}))};
}

// "Solon, Ohio, USA, 44139-3378 " as Unify writes a place, without the empty trailing parts.
const unifyPlace = v => String(v ?? '').split(',').map(s => s.trim()).filter(Boolean).join(', ');
// en_US writes the Unify posting start date as M/D/YY; other locales write their own forms,
// which are not read.
function unifyDay(board, text) {
  const m = board.locale === 'en_US' ? /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(String(text ?? '').trim()) : null;
  if (!m) return null;
  const day = `20${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day ? `${day}T00:00:00.000Z` : null;
}
const SLUG = /^[A-Za-z0-9%._~-]{1,300}$/;
// A listing row: identity, title, location; no body. The external ID is the site's job ID: the
// number in a classic job path (/job/<slug>/<id>/), or a Unify job ID (/job/<slug>/<id>-<locale>/).
// The URL is the job page as the site links it.
export function successfactorsListing(board, row) {
  if (row?.unify) {
    const id = String(row.id ?? '');
    if (!JOB_ID.test(id)) throw new Error('ats_job_identity_missing');
    const title = htmlText(row.unifiedStandardTitle);
    if (!title) throw new Error('ats_job_details_missing');
    const slug = SLUG.test(String(row.unifiedUrlTitle || '')) && !/^\.\.?$/.test(row.unifiedUrlTitle) ? row.unifiedUrlTitle : 'job';
    const posted = unifyDay(board, row.unifiedStandardStart), places = [...new Set((Array.isArray(row.jobLocationShort) ? row.jobLocationShort : []).map(unifyPlace).filter(Boolean))];
    return {external_job_id: id, title, location: places.join('; ') || null, url: `${board.origin}/job/${slug}/${id}-${board.locale}/`, description: '',
      source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? 'day' : null, source_updated_at: null,
      salary_min: null, salary_max: null, salary_currency: null, employment_type: null, raw_payload: row};
  }
  if (!JOB_ID.test(String(row?.id ?? '')) || jobLink(board, row.url, false, false)?.url !== row.url) throw new Error('ats_job_identity_missing');
  if (!row.title) throw new Error('ats_job_details_missing');
  return {external_job_id: String(row.id), title: row.title, location: row.location || null, url: row.url, description: '',
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null, salary_min: null, salary_max: null, salary_currency: null, employment_type: null, raw_payload: row};
}
// A Unify job page URL ends in <id>-<locale>/.
const UNIFY_URL = /\/\d{1,15}-[a-z]{2}_[A-Z]{2}\/$/;
// The page to read for a listing entry: its own URL, re-checked against the job-page shape on the tenant host.
export function successfactorsDetailUrl(board, entry) {
  const link = jobLink(board, entry?.url, UNIFY_URL.test(String(entry?.url || '')), false);
  if (!link || link.id !== entry.external_job_id || link.url !== entry.url) throw new Error('ats_detail_identity_mismatch');
  return entry.url;
}

// The JobPosting object of a page's JSON-LD blocks, or null when there is none.
function jobPosting(html) {
  for (const [, block] of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(block); } catch { continue; }
    for (const item of [data, ...(Array.isArray(data) ? data : []), ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])])
      if (item && typeof item === 'object' && item['@type'] === 'JobPosting') return item;
  }
  return null;
}
const MONTHS = {jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12};
// The posting day. Classic pages write datePosted as a Java date ("Wed Oct 28 07:00:00 UTC 2026",
// the site's local midnight), JSON-LD as ISO; either is kept as the calendar day it names. A future
// date is no date.
export function successfactorsPostedDay(text, now = Date.now()) {
  const s = String(text ?? '').trim(), java = /^(?:[A-Za-z]{3} )?([A-Za-z]{3}) (\d{1,2}) \d{2}:\d{2}:\d{2} (?:UTC|GMT) (\d{4})$/.exec(s), iso = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(s);
  const [y, mo, d] = java ? [java[3], MONTHS[java[1].toLowerCase()], java[2]] : iso ? [iso[1], Number(iso[2]), iso[3]] : [];
  if (!mo) return null;
  const day = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, at = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day && at <= now + 86400000 ? `${day}T00:00:00.000Z` : null;
}
// schema.org addresses ("Novi, MI, US"), one per job location, without postal codes.
function places(html) {
  const out = elements(html, 'itemprop="address"').map(a => ['addressLocality', 'addressRegion', 'addressCountry'].map(k => decodeEntities(new RegExp(`itemprop="${k}"[^>]*content="([^"]*)"`, 'i').exec(a)?.[1] || '').trim()).filter(Boolean).join(', '));
  return [...new Set(out.filter(Boolean))].join('; ') || null;
}
const attrContent = (html, prop) => { const m = new RegExp(`itemprop="${prop}"[^>]*content="([^"]*)"|content="([^"]*)"[^>]*itemprop="${prop}"`, 'i').exec(html); return m ? decodeEntities(m[1] ?? m[2]).trim() : null; };
// The layout fields a Unify job page renders ("Job Description: ...") as "Label value" text, the
// title field left out.
function layoutText(html, title) {
  return elements(html, 'class="joblayouttoken[ "]').map(token => {
    const label = htmlText(/class="joblayouttoken-label"[^>]*>([\s\S]*?)<\/span>/i.exec(token)?.[1]).replace(/:$/, '');
    const value = htmlText(elements(token, 'class="rtltextaligneligible"')[0] ?? '');
    return value && value !== title ? `${label ? `${label}: ` : ''}${value}` : '';
  }).filter(Boolean).join(' ');
}
// A posting page. Returns null for a posting the site no longer shows (a Unify "not available"
// notice). The page must be this job's (its canonical link names the job ID). The body is the JSON-LD
// JobPosting description, else every schema.org description block, else the layout fields; a page
// with none of them is ats_invalid_detail. The location is the page's job locations, else the
// listing's; the posting day comes from the page (classic) or the listing (Unify).
export function successfactorsDetail(board, entry, html, now = Date.now()) {
  const text = String(html ?? '');
  if (/class="jobErrMsg"/.test(text)) return null;
  const canonical = /<link\s+rel="canonical"\s+href="([^"]*)"/i.exec(text)?.[1];
  if (!canonical) throw new Error('ats_invalid_detail');
  const own = jobLink(board, canonical, UNIFY_URL.test(String(entry.url || '')));
  if (!own || own.id !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  const posting = jobPosting(text), title = htmlText(posting?.title) || htmlText(elements(text, 'itemprop="title"')[0]) || entry.title;
  const description = htmlText(posting?.description) || elements(text, 'itemprop="description"').map(htmlText).filter(Boolean).join(' ') || layoutText(text, title);
  if (!description) throw new Error('ats_invalid_detail');
  const posted = successfactorsPostedDay(posting?.datePosted ?? attrContent(text, 'datePosted'), now) || entry.source_posted_at;
  const organization = typeof posting?.hiringOrganization?.name === 'string' ? posting.hiringOrganization.name : attrContent(text, 'hiringOrganization');
  return {...entry, title, location: places(text) || entry.location, description, source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_posted_at_precision: posted ? 'day' : null,
    raw_payload: {listing: entry.raw_payload, hiring_organization: organization || null, date_posted: posting?.datePosted ?? attrContent(text, 'datePosted')}};
}

// A link that names a SuccessFactors career site by itself: a Unify job page
// (https://<host>/job/<slug>/<id>-<locale>/) or the Unify job search service
// (https://<host>/services/recruiting/v1/jobs). {host, locale, job_id}. A classic job page
// (/job/<slug>/<id>/) looks like many other sites' job links and is not recognized.
export function successfactorsUrl(raw) {
  let u; try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !siteHost(host) || SAP_HOST.test(host)) return null;
  const job = /^\/job\/[^/]+\/(\d{1,15})-([a-z]{2}_[A-Z]{2})\/?$/.exec(u.pathname);
  if (job) return {host, locale: job[2], job_id: job[1]};
  return u.pathname === '/services/recruiting/v1/jobs' ? {host, locale: SF_DEFAULT_LOCALE, job_id: null} : null;
}
