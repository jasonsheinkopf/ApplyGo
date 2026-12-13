// Public ATS transport. The database supplies tenants and preferences, never URLs.
import {FEED_MAX_BYTES, FEED_WINDOW_DAYS, FEED_PAGES, MANATAL_PAGE, MANATAL_PAGES, WP_PAGE, WP_PAGES, WP_FIELDS, WP_LOCATION_PAGES, manatalBoard, manatalPosting, wordpressBoard, wordpressJobPosting, newestPerLink, parseRss, wordpressRssPosting, wordpressJobPage, wordpressPageLocation} from './agency-feeds.mjs';
import {ADP_MYJOBS_PAGE, ADP_MYJOBS_PAGES, ADP_WFN_PAGE, ADP_WFN_PAGES, UKG_PAGE, UKG_PAGES, JIBE_PAGE, JIBE_PAGES, adpBoard, adpMyJobsHeaders, adpMyJobsListing, adpMyJobsDetail, adpWfnListing, adpWfnDetail, ukgBoard, ukgSearch, ukgListing, ukgDetail, jibeBoard, jibePosting} from './hr-suite-boards.mjs';
import {ICIMS_PAGES, icimsBoard, icimsListingPage, icimsListing, icimsDetailUrl, icimsDetail} from './icims-boards.mjs';
import {SF_MAX_POSTINGS, successfactorsBoard, successfactorsSearchPage, successfactorsUnifyQuery, successfactorsUnifyPage, successfactorsListing, successfactorsDetailUrl, successfactorsDetail} from './successfactors-boards.mjs';
import {WORKABLE_MAX_POSTINGS, JOBVITE_MAX_POSTINGS, PAYCOM_PAGE, PAYCOM_MAX_POSTINGS, workableBoard, workableQuery, workablePage, workableListing, workableDetail, jobviteBoard, jobviteSearchPage, jobviteListing, jobviteDetail, jobviteClosedRedirect, jobviteJobUrl, paylocityBoard, paylocityListingPage, paylocityListing, paylocityDetail, paylocityClosedRedirect, paylocityJobUrl, paycomBoard, paycomSession, paycomQuery, paycomPage, paycomListing, paycomDetail} from './hosted-boards.mjs';
import {bamboohrBoard, bamboohrListingPage, bamboohrListing, bamboohrDetailUrl, bamboohrDetail, jazzhrBoard, jazzhrFeed, jazzhrListing, paycorBoard, paycorFeed, paycorListing} from './small-employer-boards.mjs';
export const providers = ['adp_recruiting', 'ashby', 'bamboohr', 'dayforce', 'dover', 'gem', 'greenhouse', 'icims', 'jazzhr', 'jibe', 'jobvite', 'lever', 'manatal', 'paycom', 'paycor', 'paylocity', 'pinpoint', 'rippling', 'smartrecruiters', 'successfactors', 'ukg_pro', 'wordpress_jobs', 'wordpress_rss', 'workable', 'workday'];
// Providers whose listing is a recency window, not the whole board: a posting missing from it
// is not evidence that it closed, so ingestion never retires anything on its absence.
export const RECENCY_WINDOW_PROVIDERS = new Set(['wordpress_rss']);
const iso = value => (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toISOString() : null;
// Workday startDate is a calendar date without a time zone ("2026-10-10").
const dayOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
const plain = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

 // Dayforce's public JobFeeds is one complete multi-site JSON feed. The exact
 // career-site code belongs in the tenant key so mirrored postings on other
 // sites cannot collide or silently duplicate a requisition.
export function dayforceBoard(tenantKey, publicJobsUrl = null) {
  let key = String(tenantKey || '').trim();
  // Existing verified sources may store only the Dayforce namespace. Recover
  // the *exact* site from their recorded official Dayforce board, never from a
  // feed guess or another tenant's mirrored jobs. No arbitrary URL is fetched.
  if (/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(key)) {
    let url;
    try { url = new URL(String(publicJobsUrl || '')); }
    catch { throw new Error('unsupported_or_unresolved_ats'); }
    const p = url.pathname.split('/').filter(Boolean);
    if (url.origin !== 'https://jobs.dayforcehcm.com' || url.username || url.password || url.search || url.hash ||
        p.length !== 3 || !/^[a-z]{2}-[A-Z]{2}$/.test(p[0]) || p[1].toLowerCase() !== key.toLowerCase() ||
        !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(p[2])) throw new Error('unsupported_or_unresolved_ats');
    key = `${key}/${p[2]}`;
  }
  const m = /^([a-z0-9][a-z0-9_-]{0,63})\/([a-z0-9][a-z0-9_-]{0,63})$/i.exec(key);
  if (!m) throw new Error('unsupported_or_unresolved_ats');
  const namespace = m[1].toLowerCase(), site = m[2];
  return {namespace, site, feed:`https://www.dayforcehcm.com/api/${namespace}/V1/JobFeeds`, board:`https://jobs.dayforcehcm.com/en-US/${namespace}/${site}`};
}
// Dayforce answers the public feed URL with a 302 to the tenant's regional
// services host (us262-services.dayforcehcm.com). Follow exactly that one hop:
// HTTPS, a dayforcehcm.com subdomain, the same tenant's feed path, nothing else.
export function dayforceFeedRedirect(board, url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port &&
    /^[a-z0-9-]+\.dayforcehcm\.com$/i.test(url.hostname) && url.pathname === `/api/${board.namespace}/V1/JobFeeds`;
}
function dayforcePostedDay(value) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(String(value || ''));
  if (!m) return null;
  const stamp = new Date(`${m[1]}T00:00:00Z`);
  return !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === m[1] ? stamp.toISOString() : null;
}
export function dayforcePosting(board, j) {
  const id = String(j?.ReferenceNumber ?? '');
  if (!/^[1-9]\d{0,14}$/.test(id)) throw new Error('ats_job_identity_missing');
  let url;
  try { url = new URL(String(j.JobDetailsUrl || '')); } catch { throw new Error('ats_job_details_missing'); }
  const p = url.pathname.split('/').filter(Boolean);
  if (url.origin !== 'https://jobs.dayforcehcm.com' || url.search || url.hash || p.length !== 5 || !/^[a-z]{2}-[A-Z]{2}$/.test(p[0]) || p[1].toLowerCase() !== board.namespace || p[2] !== board.site || p[3] !== 'jobs' || p[4] !== id || !String(j.Title || '').trim()) throw new Error('ats_job_details_missing');
  const posted = dayforcePostedDay(j.DatePosted);
  return {external_job_id:id,title:String(j.Title).trim(),location:[j.City,j.State,j.Country].filter(Boolean).join(', ') || null,url:url.href,description:plain(j.Description),source_posted_at:posted,source_posted_at_confidence:posted ? 'high' : 'unknown',source_posted_at_precision:posted ? 'day' : null,source_updated_at:null,salary_min:null,salary_max:null,salary_currency:null,employment_type:null,raw_payload:j};
}
export function parseDayforceFeed(board, payload) {
  if (!Array.isArray(payload)) throw new Error('ats_invalid_inventory');
  const rows = payload.filter(j => j?.ClientSiteXRefCode === board.site);
  // A valid feed for another site is not proof this site has zero jobs.
  if (!rows.length) throw new Error('ats_career_site_unverified');
  // Some Dayforce tenants repeat one requisition on the same career site with
  // a second locationless copy, or with one row per city of a multi-city
  // requisition (Kubota). Preserve one stable identity; never let a locationless
  // duplicate erase a known California city, and keep every listed city.
  const byId = new Map();
  for (const row of rows) {
    const posting = dayforcePosting(board, row);
    const prior = byId.get(posting.external_job_id);
    if (!prior) { byId.set(posting.external_job_id, posting); continue; }
    if (prior.url !== posting.url || prior.title !== posting.title || prior.source_posted_at !== posting.source_posted_at) throw new Error('ats_job_identity_conflict');
    if (!posting.location?.includes(',')) continue;
    if (!prior.location?.includes(',')) { byId.set(posting.external_job_id, posting); continue; }
    const places = prior.location.split('; ');
    if (!places.includes(posting.location)) prior.location = [...places, posting.location].join('; ');
  }
  return [...byId.values()];
}

const label = value => typeof value === 'string' ? value : value?.name || value?.label || null;
export function queryContext(source, profile, strategy) {
  const config = strategy?.config || strategy || {};
  const defaults = source.query_defaults || {};
  const terms = config.quick_search_terms || config.quick_search?.terms || config.zero_to_one_positioning?.title_terms || [];
  return {defaults, quick_terms:terms, role_families:profile.role_families || [], geography:profile.geography || {}, profile_version:profile.version, strategy_version:strategy?.version};
}
// Structured countries Ashby publishes for a posting: the primary address and
// each secondary location's address (raw names, deduplicated). source-country.mjs
// resolves them; free-text `location` is never used for country evidence.
export function ashbyCountries(j) {
  const country = a => a?.postalAddress?.addressCountry ?? a?.addressCountry;
  const values = [country(j?.address), ...(Array.isArray(j?.secondaryLocations) ? j.secondaryLocations.map(l => country(l?.address)) : [])];
  return [...new Set(values.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()))];
}
function normalizePosting(provider, j) {
  const id = j.id ?? j.jobPostingId ?? j.uuid;
  if (id == null || !String(id).trim()) throw new Error('ats_job_identity_missing');
  let location, url, description, salaryMin = null, salaryMax = null, currency = null, posted = null, structured = {};
  let employment = label(j.employmentType || j.typeOfEmployment || j.categories?.commitment);
  if (provider === 'ashby') {
    location = label(j.location); url = j.jobUrl || j.applyUrl;
    description = plain(j.descriptionHtml || j.descriptionPlain || j.description);
    const salary = (j.compensation?.summaryComponents || j.summaryComponents || []).find(c => c.compensationType === 'Salary');
    salaryMin = salary?.minValue ?? null; salaryMax = salary?.maxValue ?? null; currency = salary?.currencyCode ?? null;
    posted = iso(j.publishedAt);
    // Country evidence for the opt-in source country filter (never part of the content hash).
    structured = {source_countries:ashbyCountries(j), source_remote:j.isRemote === true};
  } else if (provider === 'greenhouse') {
    location = label(j.location); url = j.absolute_url; description = plain(j.content);
    posted = iso(j.first_published || j.first_published_at);
  } else if (provider === 'gem') {
    // Gem's job-board API mirrors Greenhouse's job_posts shape.
    location = label(j.location) || (j.offices || []).map(o => label(o.location) || o.name).filter(Boolean).join('; ') || null;
    url = j.absolute_url; description = plain(j.content ?? j.content_plain);
    posted = iso(j.first_published_at); employment = label(j.employment_type);
  } else if (provider === 'lever') {
    location = label(j.categories?.location); url = j.hostedUrl || j.applyUrl;
    description = plain([j.descriptionPlain || j.description, ...(j.lists || []).map(x => `${x.text || ''} ${x.content || ''}`), j.additionalPlain || j.additional].join(' '));
    // Lever exposes createdAt but does not document it as an authoritative publish date.
    // Preserve it for age estimation and mark it low-confidence for policy decisions.
    posted = iso(j.createdAt);
  } else {
    location = [j.location?.city,j.location?.region,j.location?.country].filter(Boolean).join(', ') || null;
    url = j.postingUrl || j.ref;
    // The list ref is the authoritative job-level API detail URL. Preserve
    // it for intake; official verification must resolve postingUrl/applyUrl
    // from that detail before any recommendation/publication. The listing
    // carries no jobAd: sections (company, job description, qualifications,
    // additional information) exist only on the per-posting detail.
    description = plain(Object.values(j.jobAd?.sections || {}).map(s => s?.text || '').join(' '));
    posted = iso(j.releasedDate);
  }
  if (!url || !/^https:\/\//i.test(url) || !(j.title || j.name || j.text)) throw new Error('ats_job_details_missing');
  return {external_job_id:String(id),title:String(j.title || j.name || j.text),location:location || null,url,description,source_posted_at:posted,source_posted_at_confidence:posted ? (provider === 'lever' ? 'low' : 'high') : 'unknown',source_updated_at:iso(j.updated_at || j.updatedAt),salary_min:salaryMin,salary_max:salaryMax,salary_currency:currency,employment_type:employment,...structured,raw_payload:j};
}
// Workday CXS (the JSON API behind every myworkdayjobs.com board). tenant_key
// is `<tenant>.<wdN>/<site>`: `acme.wd5/AcmeCareers` is the board
// https://acme.wd5.myworkdayjobs.com/AcmeCareers. The listing serves 20
// postings per page and at most 2,000 per query; its postedOn is relative
// ("Posted 3 Days Ago") and never becomes a date. Bodies, locations and
// startDate come from the per-posting detail.
const WORKDAY_PAGE = 20, WORKDAY_LISTING_CAP = 2000;
export function workdayBoard(tenantKey) {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})\/([a-z0-9][a-z0-9_-]{0,99})$/i.exec(String(tenantKey || '').trim());
  if (!m) throw new Error('unsupported_or_unresolved_ats');
  const host = `https://${m[1].toLowerCase()}.${m[2].toLowerCase()}.myworkdayjobs.com`;
  return {api:`${host}/wday/cxs/${m[1]}/${m[3]}`, site:`${host}/${m[3]}`};
}
// The last externalPath segment is the posting's jobPostingId: a title slug
// plus the requisition ID (`Senior-Engineer_JR2026658`). The external ID is that
// trailing requisition ID, which survives a retitle or a reposted slug; the
// listing carries no jobReqId field, so both listing and detail derive it from
// the same segment. A segment without one keeps the whole jobPostingId.
const workdayId = segment => /_([a-z0-9][a-z0-9-]{0,63})$/i.exec(segment)?.[1] || segment;
// Percent-encoded dots and separators are refused outright: URL parsing would
// otherwise turn `%2e%2e` into a path traversal.
function workdayPath(path) {
  if (typeof path !== 'string' || !/^\/job\/[^?#\\]+$/.test(path) || /%(?:2e|2f|5c)/i.test(path) || path.split('/').some(p => p === '..' || p === '.')) throw new Error('ats_job_identity_missing');
  const segment = path.split('/').pop();
  if (!segment) throw new Error('ats_job_identity_missing');
  return workdayId(segment);
}
const workdayUrl = (board, path) => new URL(board.site + path).href;
function workdayListing(board, j) {
  const id = workdayPath(j.externalPath);
  if (!j.title) throw new Error('ats_job_details_missing');
  return {external_job_id:id,title:String(j.title),location:j.locationsText || null,url:workdayUrl(board, j.externalPath),description:'',source_posted_at:null,source_posted_at_confidence:'unknown',source_updated_at:null,salary_min:null,salary_max:null,salary_currency:null,employment_type:null,raw_payload:j};
}
// Returns null for a posting Workday still serves but no longer publishes.
function workdayDetail(board, path, payload) {
  const info = payload?.jobPostingInfo;
  if (!info || typeof info !== 'object') throw new Error('ats_invalid_detail');
  if (info.posted === false) return null;
  if (!info.jobPostingId || !info.title) throw new Error('ats_job_details_missing');
  const locations = [...new Set([info.location, ...(info.additionalLocations || [])].map(label).filter(Boolean))];
  return {external_job_id:workdayId(String(info.jobPostingId)),title:String(info.title),location:locations.join('; ') || null,url:workdayUrl(board, path),description:plain(info.jobDescription),source_posted_at:iso(info.startDate),source_posted_at_confidence:iso(info.startDate) ? 'high' : 'unknown',source_posted_at_precision:dayOnly(info.startDate) ? 'day' : 'instant',source_updated_at:null,salary_min:null,salary_max:null,salary_currency:null,employment_type:label(info.timeType),raw_payload:payload};
}
// Dover careers pages. tenant_key is the careers-page (client) UUID: the board
// https://app.dover.com/<Slug>/careers/<uuid>. The page record names the employer
// (name, primary_domain) and the slug its job links use; the listing carries
// titles and locations only, so bodies and pay come from each posting's detail.
// The JSON API answers on app.dover.io; people open postings on app.dover.com.
const DOVER_API = 'https://app.dover.io/api/v1', DOVER_SITE = 'https://app.dover.com', DOVER_PAGES = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function doverBoard(tenantKey) {
  const id = String(tenantKey || '').trim().toLowerCase();
  if (!UUID.test(id)) throw new Error('unsupported_or_unresolved_ats');
  return {id, page:`${DOVER_API}/careers-page/${id}`, jobs:`${DOVER_API}/careers-page/${id}/jobs`};
}
const doverSlug = page => typeof page?.slug === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(page.slug) ? page.slug : null;
// "San Mateo, CA; United States (Remote)": one entry per location, its arrangement
// added only for remote ones (hybrid and in-office sit at the named place).
const doverLocation = locations => [...new Set((Array.isArray(locations) ? locations : []).map(l => {
  const name = label(l?.location_option?.display_name) || label(l?.name);
  return name ? `${name}${l?.location_type === 'REMOTE' ? ' (Remote)' : ''}` : null;
}).filter(Boolean))].join('; ') || null;
function doverListing(board, slug, j) {
  if (j?.id == null || !UUID.test(String(j.id))) throw new Error('ats_job_identity_missing');
  if (!j.title) throw new Error('ats_job_details_missing');
  const id = String(j.id).toLowerCase();
  return {external_job_id:id,title:String(j.title),location:doverLocation(j.locations),url:`${DOVER_SITE}/apply/${slug}/${id}`,description:'',source_posted_at:null,source_posted_at_confidence:'unknown',source_updated_at:null,salary_min:null,salary_max:null,salary_currency:null,employment_type:null,raw_payload:j};
}
// Returns null for a posting Dover still serves but no longer offers (inactive or private).
// `created` is when the job record was made, which can be years before a repost, so it
// is kept as a low-confidence date rather than a publication date.
function doverDetail(board, entry, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('ats_invalid_detail');
  if (String(payload.client_id || '').toLowerCase() !== board.id || String(payload.id || '').toLowerCase() !== entry.external_job_id) throw new Error('ats_detail_identity_mismatch');
  if (payload.active === false || payload.is_private === true) return null;
  if (!payload.title) throw new Error('ats_job_details_missing');
  const pay = payload.compensation && typeof payload.compensation === 'object' ? payload.compensation : {};
  const yearly = !pay.salary_range_type || pay.salary_range_type === 'YEARLY';
  const amount = v => yearly && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
  const posted = iso(payload.created);
  return {...entry,title:String(payload.title),location:doverLocation(payload.locations) || entry.location,description:plain(payload.user_provided_description),
    source_posted_at:posted,source_posted_at_confidence:posted ? 'low' : 'unknown',salary_min:amount(pay.lower_bound),salary_max:amount(pay.upper_bound),
    salary_currency:amount(pay.lower_bound) || amount(pay.upper_bound) ? label(pay.currency_code) : null,employment_type:label(pay.employment_type),raw_payload:payload};
}
// Rippling ATS boards. tenant_key is the board slug: https://ats.rippling.com/<slug>/jobs.
// The listing (`page` from 0, `totalPages`, `totalItems` rows: one per posting and location)
// carries titles and locations; each
// posting's detail carries the body (company and role sections), pay ranges per location and
// `createdOn`, which is when the posting record was made (kept as a low-confidence date).
const RIPPLING_API = 'https://ats.rippling.com/api/v2/board', RIPPLING_PAGES = 100;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
export function ripplingBoard(tenantKey) {
  const slug = String(tenantKey || '').trim();
  if (!SLUG.test(slug)) throw new Error('unsupported_or_unresolved_ats');
  return {slug, jobs:`${RIPPLING_API}/${encodeURIComponent(slug)}/jobs`, site:`https://ats.rippling.com/${encodeURIComponent(slug)}/jobs`};
}
function ripplingListing(board, j) {
  if (j?.id == null || !UUID.test(String(j.id))) throw new Error('ats_job_identity_missing');
  if (!j.name) throw new Error('ats_job_details_missing');
  const id = String(j.id).toLowerCase(), url = `${board.site}/${id}`;
  const location = [...new Set((Array.isArray(j.locations) ? j.locations : []).map(l => label(l?.name)).filter(Boolean))].join('; ') || null;
  return {external_job_id:id,title:String(j.name),location,url,description:'',source_posted_at:null,source_posted_at_confidence:'unknown',source_updated_at:null,salary_min:null,salary_max:null,salary_currency:null,employment_type:null,raw_payload:j};
}
// The yearly envelope of the posting's pay ranges in one currency, or no salary.
function yearlyEnvelope(ranges) {
  const yearly = (Array.isArray(ranges) ? ranges : []).filter(r => String(r?.frequency || '').toUpperCase() === 'YEAR' && Number(r?.rangeStart) > 0 && Number(r?.rangeEnd) >= Number(r?.rangeStart));
  const currencies = [...new Set(yearly.map(r => r.currency))];
  if (!yearly.length || currencies.length !== 1) return {salary_min:null, salary_max:null, salary_currency:null};
  return {salary_min:Math.min(...yearly.map(r => Number(r.rangeStart))), salary_max:Math.max(...yearly.map(r => Number(r.rangeEnd))), salary_currency:label(currencies[0])};
}
function ripplingDetail(board, entry, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('ats_invalid_detail');
  if (String(payload.uuid || '').toLowerCase() !== entry.external_job_id || (payload.board?.slug && String(payload.board.slug).toLowerCase() !== board.slug.toLowerCase())) throw new Error('ats_detail_identity_mismatch');
  if (payload.unlistedFromSearch === true) return null;
  if (!payload.name) throw new Error('ats_job_details_missing');
  const sections = payload.description && typeof payload.description === 'object' ? payload.description : {};
  const posted = iso(payload.createdOn);
  return {...entry,title:String(payload.name),description:plain([sections.role, sections.company].filter(Boolean).join(' ')),...yearlyEnvelope(payload.payRangeDetails),
    source_posted_at:posted,source_posted_at_confidence:posted ? 'low' : 'unknown',employment_type:label(payload.employmentType?.id) || label(payload.employmentType?.label),raw_payload:payload};
}
// Pinpoint boards. tenant_key is the subdomain of https://<tenant>.pinpointhq.com. One
// listing (`postings.json`) carries every published posting complete: description sections,
// pay and location. It has no publication date. Boards on a custom domain link postings there.
export function pinpointBoard(tenantKey) {
  const tenant = String(tenantKey || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(tenant)) throw new Error('unsupported_or_unresolved_ats');
  return {tenant, origin:`https://${tenant}.pinpointhq.com`, jobs:`https://${tenant}.pinpointhq.com/postings.json`};
}
function pinpointPosting(board, j) {
  if (j?.id == null || !/^\d{1,15}$/.test(String(j.id))) throw new Error('ats_job_identity_missing');
  let url;
  try { url = new URL(String(j.url || '')); } catch { throw new Error('ats_job_details_missing'); }
  // Postings live on the board's origin or on the employer's custom careers domain; either way
  // the path is a Pinpoint posting path.
  const postingPath = /^(\/[a-z]{2}(-[A-Za-z]{2})?)?\/postings\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i.test(url.pathname);
  if (url.protocol !== 'https:' || (url.origin !== board.origin && !postingPath) || !j.title) throw new Error('ats_job_details_missing');
  const place = label(j.location?.name) || label(j.location?.city);
  const location = place ? `${place}${String(j.workplace_type || '') === 'remote' ? ' (Remote)' : ''}` : (String(j.workplace_type || '') === 'remote' ? 'Remote' : null);
  const yearly = String(j.compensation_frequency || '').toLowerCase() === 'year' && j.compensation_visible !== false;
  const amount = v => yearly && Number(v) > 0 ? Number(v) : null;
  const min = amount(j.compensation_minimum), max = amount(j.compensation_maximum);
  const description = plain([j.description, j.key_responsibilities_header, j.key_responsibilities, j.skills_knowledge_expertise_header, j.skills_knowledge_expertise, j.benefits_header, j.benefits].filter(Boolean).join(' '));
  return {external_job_id:String(j.id),title:String(j.title),location,url:url.href,description,source_posted_at:null,source_posted_at_confidence:'unknown',source_updated_at:null,
    salary_min:min,salary_max:max,salary_currency:min || max ? label(j.compensation_currency) : null,employment_type:label(j.employment_type_text) || label(j.employment_type),raw_payload:j};
}
// Runs fn over items with at most `limit` in flight, keeping input order.
// After one failure the call is unknown coverage; the other workers stop
// issuing requests.
async function pooled(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0, failed = false;
  const run = async () => { while (next < items.length && !failed) { const index = next++; out[index] = await fn(items[index]); } };
  const worker = () => run().catch(e => { failed = true; throw e; });
  await Promise.all(Array.from({length:Math.min(limit, items.length)}, worker));
  return out;
}
// One deadline per retrieval: every request shares the remaining budget. A
// caller that makes several retrievals for one source passes one deadline.
export const RETRIEVAL_BUDGET_MS = 45000;
// Reads at most `max` bytes of a body (agency feeds, whose size no API contract bounds).
async function boundedText(response, max = FEED_MAX_BYTES) {
  if (Number(response.headers?.get?.('content-length')) > max) throw new Error('ats_response_too_large');
  const reader = response.body?.getReader?.();
  if (!reader) { const text = await response.text(); if (text.length > max) throw new Error('ats_response_too_large'); return text; }
  const chunks = []; let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw new Error('ats_response_too_large'); }
    chunks.push(value);
  }
  const all = new Uint8Array(size); let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}
const feedJson = text => { try { return JSON.parse(text); } catch { throw new Error('ats_invalid_inventory'); } };
const detailJson = text => { try { return JSON.parse(text); } catch { throw new Error('ats_invalid_detail'); } };
const RSS_ACCEPT = 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8';
function getter(transport, deadline = Date.now() + RETRIEVAL_BUDGET_MS) {
  const get = async (base, params = {}, body, read) => {
    const url = new URL(base);
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('ats_inventory_timeout');
    // read.headers: provider request headers built by an adapter (ADP MyJobs orgoid and domain).
    const init = {headers:{Accept:read?.accept || 'application/json', ...(read?.headers || {})}, redirect:read?.follow ? 'manual' : 'error', signal:AbortSignal.timeout(Math.min(20000, remaining))};
    if (body !== undefined) Object.assign(init, {method:'POST', headers:{...init.headers, 'Content-Type':'application/json'}, body:JSON.stringify(body)});
    // A request cut off by the retrieval deadline (not by its own 20 s cap) is
    // the whole retrieval running out: report it as one stable code so callers
    // can slice the board instead of retrying the same call.
    let response;
    try { response = await transport(url.toString(), init); }
    catch (e) { if (e?.name === 'TimeoutError' && remaining <= 20000) throw new Error('ats_inventory_timeout'); throw e; }
    // A caller-approved single redirect hop (read.follow validates the target).
    if (read?.follow && response.status >= 300 && response.status < 400) {
      let next;
      try { next = new URL(response.headers?.get?.('location') || '', url); } catch { throw new Error('ats_redirect_refused'); }
      if (!response.headers?.get?.('location') || !read.follow(next)) throw new Error('ats_redirect_refused');
      return get(next.toString(), {}, body, {accept:read.accept, headers:read.headers});
    }
    if (!response.ok) throw new Error(`ats_http_${response.status}`);
    if (!read) return response.json();
    try { return {body:await boundedText(response), headers:response.headers}; }
    catch (e) { if (e?.name === 'TimeoutError' && remaining <= 20000) throw new Error('ats_inventory_timeout'); throw e; }
  };
  // Agency feeds and HR-suite boards: a size-capped body text plus the response headers.
  get.bounded = (base, params, accept, follow, headers) => get(base, params, undefined, {accept, follow, headers});
  return get;
}
const greenhouseBoard = tenant => `https://boards-api.greenhouse.io/v1/boards/${tenant}/jobs`;
const gemBoard = tenant => `https://api.gem.com/job_board/v0/${tenant}/job_posts`;
export const DETAIL_CONCURRENCY = 8;
// `listing` requests a board's identity listing without bodies where the
// provider serves bodies separately (Greenhouse without content=true: 2.6 MB
// instead of 43 MB for a 2,478-posting board). Listing entries carry the same
// IDs and URLs; fetchAtsDetails must hydrate them before anything is persisted.
// Workday, SmartRecruiters, ADP, UKG Pro, iCIMS, SuccessFactors, Workable, Jobvite, Paylocity,
// Paycom and BambooHR never serve full bodies in their listings,
// so a whole-board (non-listing) call hydrates every posting; large boards of any
// of them belong in slices. A WordPress RSS item whose body names no location gets
// it from its job page (at most WP_LOCATION_PAGES pages per call).
// `windowPages` caps an RSS recency window below FEED_PAGES (board verification reads a few pages).
export async function fetchAts(source, context, transport = fetch, {listing = false, deadline, now = Date.now(), windowPages = FEED_PAGES} = {}) {
  if (!providers.includes(source.provider_key) || !source.tenant_key) throw new Error('unsupported_or_unresolved_ats');
  const provider = source.provider_key, tenant = encodeURIComponent(source.tenant_key), defaults = context.defaults || {};
  const get = getter(transport, deadline);
  let raw = [], expected = null, normalize = j => normalizePosting(provider, j), board;
  if (provider === 'ashby' || provider === 'greenhouse') {
    const payload = await get(provider === 'ashby' ? `https://api.ashbyhq.com/posting-api/job-board/${tenant}` : greenhouseBoard(tenant), provider === 'ashby' ? {includeCompensation:true} : listing ? {} : {content:true});
    if (!Array.isArray(payload.jobs)) throw new Error('ats_invalid_inventory');
    raw = payload.jobs.filter(j => j.isListed !== false);
  } else if (provider === 'gem') {
    // One response carries the whole board, bodies included.
    const payload = await get(`${gemBoard(tenant)}/`);
    if (!Array.isArray(payload)) throw new Error('ats_invalid_inventory');
    raw = payload;
  } else if (provider === 'dover') {
    board = doverBoard(source.tenant_key);
    const page = await get(board.page), slug = doverSlug(page);
    if (!slug || String(page.id || '').toLowerCase() !== board.id) throw new Error('ats_invalid_inventory');
    normalize = j => doverListing(board, slug, j);
    // Paged by `next` links, which must stay on this board's listing.
    for (let n = 0, next = board.jobs; next; n++) {
      if (n >= DOVER_PAGES) throw new Error('ats_inventory_incomplete');
      const payload = await get(next);
      if (!Array.isArray(payload?.results)) throw new Error('ats_invalid_inventory');
      raw.push(...payload.results.filter(j => j?.is_published !== false && j?.is_sample !== true));
      next = payload.next || null;
      if (next && !String(next).startsWith(`${board.jobs}?`)) throw new Error('ats_invalid_inventory');
    }
  } else if (provider === 'rippling') {
    board = ripplingBoard(source.tenant_key); normalize = j => ripplingListing(board, j);
    for (let page = 0; ; page++) {
      if (page >= RIPPLING_PAGES) throw new Error('ats_inventory_incomplete');
      const payload = await get(board.jobs, {page});
      if (!Array.isArray(payload?.items)) throw new Error('ats_invalid_inventory');
      if (page === 0) { expected = Number(payload.totalItems); if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total'); }
      raw.push(...payload.items);
      const pages = Number(payload.totalPages);
      if (!Number.isInteger(pages) || pages < 0) throw new Error('ats_invalid_total');
      if (page + 1 >= pages) break;
      if (!payload.items.length) throw new Error('ats_inventory_incomplete');
    }
    // The listing has one row per posting and location (`totalItems` counts rows): check
    // the rows, then merge each posting's rows into one entry with all its locations.
    if (raw.length !== expected) throw new Error('ats_inventory_incomplete');
    expected = null;
    const merged = new Map();
    for (const j of raw) {
      const key = String(j?.id ?? '').toLowerCase(), prior = merged.get(key);
      if (!prior) merged.set(key, {...j, locations:[...(Array.isArray(j?.locations) ? j.locations : [])]});
      else prior.locations.push(...(Array.isArray(j?.locations) ? j.locations : []));
    }
    raw = [...merged.values()];
  } else if (provider === 'pinpoint') {
    board = pinpointBoard(source.tenant_key); normalize = j => pinpointPosting(board, j);
    const payload = await get(board.jobs);
    if (!Array.isArray(payload?.data)) throw new Error('ats_invalid_inventory');
    raw = payload.data;
  } else if (provider === 'dayforce') {
    // JobFeeds returns the complete multi-site tenant feed. Filter by the exact
    // employer-controlled career site before normalizing, or mirrored jobs would
    // enter the canonical inventory twice under distinct posting IDs.
    board = dayforceBoard(source.tenant_key, source.public_jobs_url);
    raw = parseDayforceFeed(board, feedJson((await get.bounded(board.feed, {}, undefined, url => dayforceFeedRedirect(board, url))).body));
    normalize = j => j;
  } else if (provider === 'adp_recruiting') {
    board = adpBoard(source.tenant_key, source.public_jobs_url);
    if (board.variant === 'myjobs') {
      // `count` on the first page, `$top`/`$skip` from 0. Rows carry title and location only.
      const headers = await myJobsHeaders(get, board);
      normalize = j => adpMyJobsListing(board, j);
      for (let skip = 0; ; skip += ADP_MYJOBS_PAGE) {
        const payload = feedJson((await get.bounded(board.jobs, {$top:ADP_MYJOBS_PAGE, $skip:skip}, undefined, undefined, headers)).body);
        if (!Array.isArray(payload?.jobRequisitions)) throw new Error('ats_invalid_inventory');
        if (skip === 0) {
          expected = Number(payload.count);
          if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
          if (expected > ADP_MYJOBS_PAGE * ADP_MYJOBS_PAGES) throw new Error('ats_inventory_truncated');
        }
        raw.push(...payload.jobRequisitions);
        if (skip + ADP_MYJOBS_PAGE >= expected) break;
        if (!payload.jobRequisitions.length) throw new Error('ats_inventory_incomplete');
      }
    } else {
      // Workforce Now: `meta.totalNumber` on the first page; `$skip` counts from 1 (`$skip=0`
      // answers the first page one row short). An empty board omits jobRequisitions.
      normalize = j => adpWfnListing(board, j);
      for (let page = 0; ; page++) {
        const payload = feedJson((await get.bounded(board.jobs, {...board.params, $top:ADP_WFN_PAGE, $skip:1 + page * ADP_WFN_PAGE})).body);
        if (page === 0) {
          expected = Number(payload?.meta?.totalNumber);
          if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
          if (expected > ADP_WFN_PAGE * ADP_WFN_PAGES) throw new Error('ats_inventory_truncated');
        }
        const rows = payload?.jobRequisitions ?? (expected === 0 ? [] : null);
        if (!Array.isArray(rows)) throw new Error('ats_invalid_inventory');
        raw.push(...rows);
        if ((page + 1) * ADP_WFN_PAGE >= expected) break;
        if (!rows.length) throw new Error('ats_inventory_incomplete');
      }
    }
  } else if (provider === 'ukg_pro') {
    // The board's own search (POST, `Top`/`Skip`, `totalCount`); bodies come from each detail page.
    board = ukgBoard(source.tenant_key, source.public_jobs_url); normalize = j => ukgListing(board, j);
    for (let page = 0; ; page++) {
      const payload = feedJson((await get(board.search, {}, ukgSearch(page * UKG_PAGE), {accept:'application/json'})).body);
      if (!Array.isArray(payload?.opportunities)) throw new Error('ats_invalid_inventory');
      if (page === 0) {
        expected = Number(payload.totalCount);
        if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
        if (expected > UKG_PAGE * UKG_PAGES) throw new Error('ats_inventory_truncated');
      }
      raw.push(...payload.opportunities);
      if ((page + 1) * UKG_PAGE >= expected) break;
      if (!payload.opportunities.length) throw new Error('ats_inventory_incomplete');
    }
  } else if (provider === 'jibe') {
    // Complete postings, pages from 1 and `totalCount`, on the employer's own careers host.
    board = jibeBoard(source.tenant_key); normalize = j => jibePosting(board, j);
    for (let page = 1; ; page++) {
      const payload = feedJson((await get.bounded(board.jobs, {page, limit:JIBE_PAGE})).body);
      if (!Array.isArray(payload?.jobs)) throw new Error('ats_invalid_inventory');
      if (page === 1) {
        expected = Number(payload.totalCount);
        if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
        if (expected > JIBE_PAGE * JIBE_PAGES) throw new Error('ats_inventory_truncated');
      }
      raw.push(...payload.jobs);
      if (page * JIBE_PAGE >= expected) break;
      if (!payload.jobs.length) throw new Error('ats_inventory_incomplete');
    }
  } else if (provider === 'icims') {
    // The portal's own search pages: `pr` from 0, "Page <n> of <N>", a page size the portal sets
    // (10 to 50). Page 0 gives N and the size; the other pages are read together and must report
    // the same N, with full pages before the last. The total is size x (N - 1) + the last page's rows.
    board = icimsBoard(source.tenant_key, source.public_jobs_url); normalize = j => icimsListing(board, j);
    const read = async pr => {
      const page = icimsListingPage(board, (await get.bounded(board.search, {...board.params, pr}, 'text/html')).body);
      // A page past the end answers "no jobs were found": the board shrank while it was read.
      if (page.page !== pr || (pr > 0 && !page.pages)) throw new Error('ats_inventory_incomplete');
      return page;
    };
    const first = await read(0), size = first.rows.length;
    if (first.pages > ICIMS_PAGES) throw new Error('ats_inventory_truncated');
    if (first.pages && !size) throw new Error('ats_invalid_inventory');
    const rest = await pooled(Array.from({length: Math.max(0, first.pages - 1)}, (_, i) => i + 1), DETAIL_CONCURRENCY, read);
    rest.forEach((page, i) => {
      const count = page.rows.length, last = i === rest.length - 1;
      if (page.pages !== first.pages || (last ? !count || count > size : count !== size)) throw new Error('ats_inventory_incomplete');
    });
    expected = first.pages ? size * (first.pages - 1) + (rest.length ? rest[rest.length - 1].rows.length : size) : 0;
    raw = [first, ...rest].flatMap(page => page.rows);
  } else if (provider === 'successfactors') {
    // The career site's search page tells the two site generations apart. A classic page holds
    // its results (`startrow` from 0, the displayed total, the page size the site sets); a Unify
    // page loads them from the job search service (`pageNumber` from 0, `totalJobs`, 10 a page).
    // Page 0 gives the total and the size; the other pages are read together, must report the same
    // total, and must be full before the last. A Unify brand site (a path on a shared host) has no
    // service request known to be scoped to that brand: ats_inventory_unverifiable.
    board = successfactorsBoard(source.tenant_key, source.public_jobs_url); normalize = j => successfactorsListing(board, j);
    const search = async startrow => {
      const page = successfactorsSearchPage(board, (await get.bounded(board.search, {...board.params, startrow}, 'text/html')).body, startrow);
      if (startrow && page.variant !== 'classic') throw new Error('ats_invalid_inventory');
      return page;
    };
    const top = await search(0);
    if (top.variant === 'unify' && board.brand) throw new Error('ats_inventory_unverifiable');
    const read = top.variant === 'unify'
      ? async n => successfactorsUnifyPage(board, feedJson((await get(board.api, {}, successfactorsUnifyQuery(board, n), {accept: 'application/json'})).body), top.site_name)
      : null;
    const first = read ? await read(0) : top, size = first.rows.length;
    if (first.total > SF_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
    if (first.total && !size) throw new Error('ats_invalid_inventory');
    const count = first.total ? Math.ceil(first.total / size) : 0;
    const rest = await pooled(Array.from({length: Math.max(0, count - 1)}, (_, i) => i + 1), DETAIL_CONCURRENCY, n => read ? read(n) : search(n * size));
    rest.forEach((page, i) => {
      const want = i === rest.length - 1 ? first.total - size * (count - 1) : size;
      if (page.total !== first.total || page.rows.length !== want) throw new Error('ats_inventory_incomplete');
    });
    expected = first.total;
    raw = [first, ...rest].flatMap(page => page.rows);
  } else if (provider === 'workable') {
    // The board's own search: POST, `total` on every page, the next page by the `nextPage` token
    // the previous page returned (sent back in the body, never as a URL). Every page must report
    // the same total; a page with a next token but no rows is a board that changed under the read.
    board = workableBoard(source.tenant_key); normalize = j => workableListing(board, j);
    for (let page = 0, token = null; ; page++) {
      const {total, rows, next} = workablePage(feedJson((await get(board.jobs, {}, workableQuery(token), {accept:'application/json'})).body));
      if (page === 0) {
        expected = total;
        if (expected > WORKABLE_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
      } else if (total !== expected) throw new Error('ats_inventory_incomplete');
      raw.push(...rows);
      if (!next || raw.length >= expected) break;
      if (!rows.length) throw new Error('ats_inventory_incomplete');
      token = next;
    }
  } else if (provider === 'jobvite') {
    // The site's search, not its careers page (which cuts long categories short): `p` from 0,
    // "<a>-<b> of <N>", the page size the site sets. Page 0 gives N and the size; the other pages
    // are read together, must report the same N and their own first position, and must be full
    // before the last. A slug Jobvite does not know redirects to its search portal.
    board = jobviteBoard(source.tenant_key); normalize = j => jobviteListing(board, j);
    const read = async p => {
      let moved = false;
      try { return jobviteSearchPage(board, (await get.bounded(board.search, {p}, 'text/html', () => { moved = true; return false; })).body); }
      catch (e) { if (moved && e instanceof Error && e.message === 'ats_redirect_refused') throw new Error('ats_portal_redirected'); throw e; }
    };
    const first = await read(0), size = first.rows.length;
    if (first.total > JOBVITE_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
    if (first.total && (!size || first.first !== 1 || first.last !== size)) throw new Error('ats_invalid_inventory');
    const count = first.total ? Math.ceil(first.total / size) : 0;
    const rest = await pooled(Array.from({length: Math.max(0, count - 1)}, (_, i) => i + 1), DETAIL_CONCURRENCY, read);
    rest.forEach((page, i) => {
      const want = i === rest.length - 1 ? first.total - size * (count - 1) : size;
      if (page.total !== first.total || page.first !== size * (i + 1) + 1 || page.rows.length !== want) throw new Error('ats_inventory_incomplete');
    });
    expected = first.total;
    raw = [first, ...rest].flatMap(page => page.rows);
  } else if (provider === 'paylocity') {
    // One page carries the whole board in its page data; Paylocity answers an unknown GUID with a
    // redirect to its "job not found" page.
    board = paylocityBoard(source.tenant_key); normalize = j => paylocityListing(board, j);
    let missing = false;
    try { raw = paylocityListingPage(board, (await get.bounded(board.page, {}, 'text/html', next => { missing = paylocityClosedRedirect(next); return false; })).body).rows; }
    catch (e) { if (missing && e instanceof Error && e.message === 'ats_redirect_refused') throw new Error('ats_career_site_unverified'); throw e; }
  } else if (provider === 'paycom') {
    // The career page hands out a session; the portal API lists the board (`skip`/`take`,
    // jobPostingPreviewsCount on every page, which must agree).
    board = paycomBoard(source.tenant_key); normalize = j => paycomListing(board, j);
    const session = await paycomSessionFor(get, board);
    for (let skip = 0; ; skip += PAYCOM_PAGE) {
      const {total, rows} = paycomPage(feedJson((await get(session.search, {}, paycomQuery(skip), {accept:'application/json', headers:session.headers})).body));
      if (skip === 0) {
        expected = total;
        if (expected > PAYCOM_MAX_POSTINGS) throw new Error('ats_inventory_truncated');
      } else if (total !== expected) throw new Error('ats_inventory_incomplete');
      raw.push(...rows);
      if (skip + PAYCOM_PAGE >= expected) break;
      if (rows.length !== PAYCOM_PAGE) throw new Error('ats_inventory_incomplete');
    }
  } else if (provider === 'bamboohr') {
    // One listing carries the whole board (totalCount must equal its rows); an unknown subdomain
    // redirects to www.bamboohr.com. Rows without an ID or title are skipped, not counted.
    board = bamboohrBoard(source.tenant_key); normalize = j => bamboohrListing(board, j);
    const page = bamboohrListingPage(feedJson((await boardOrUnverified(get, board.list, 'application/json')).body));
    raw = page.rows; expected = page.rows.length;
  } else if (provider === 'jazzhr' || provider === 'paycor') {
    // One public XML feed carries the whole board, bodies included; an unknown tenant answers 404.
    board = provider === 'jazzhr' ? jazzhrBoard(source.tenant_key) : paycorBoard(source.tenant_key);
    normalize = provider === 'jazzhr' ? j => jazzhrListing(board, j) : j => paycorListing(board, j);
    const xml = (await boardOrUnverified(get, board.feed, 'application/xml, text/xml;q=0.9, */*;q=0.1')).body;
    raw = (provider === 'jazzhr' ? jazzhrFeed(xml) : paycorFeed(xml)).rows;
  } else if (provider === 'manatal') {
    board = manatalBoard(source.tenant_key); normalize = j => manatalPosting(board, j);
    // `count` on the first page, then `next` links (20 per page) that must stay on this board.
    for (let n = 0, next = null; ; n++) {
      if (n >= MANATAL_PAGES) throw new Error('ats_inventory_incomplete');
      const payload = feedJson((await (n ? get.bounded(next) : get.bounded(board.jobs, {page_size:MANATAL_PAGE, page:1}))).body);
      if (!Array.isArray(payload?.results)) throw new Error('ats_invalid_inventory');
      if (n === 0) {
        expected = Number(payload.count);
        if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
        if (expected > MANATAL_PAGE * MANATAL_PAGES) throw new Error('ats_inventory_truncated');
      }
      raw.push(...payload.results);
      next = payload.next || null;
      if (!next) break;
      if (!String(next).startsWith(`${board.jobs}?`)) throw new Error('ats_invalid_inventory');
      if (!payload.results.length) throw new Error('ats_inventory_incomplete');
    }
  } else if (provider === 'wordpress_jobs') {
    board = wordpressBoard(provider, source.tenant_key); normalize = j => j;
    // X-WP-Total and X-WP-TotalPages on the first page; the board must deliver that many distinct posts.
    for (let page = 1, pages = 1; page <= pages; page++) {
      const {body, headers} = await get.bounded(board.url, {...board.params, per_page:WP_PAGE, page, _fields:WP_FIELDS});
      const rows = feedJson(body);
      if (!Array.isArray(rows)) throw new Error('ats_invalid_inventory');
      if (page === 1) {
        expected = Number(headers?.get?.('x-wp-total') ?? NaN); pages = Number(headers?.get?.('x-wp-totalpages') ?? NaN);
        if (!Number.isInteger(expected) || expected < 0 || !Number.isInteger(pages) || pages < 0) throw new Error('ats_invalid_total');
        if (pages > WP_PAGES) throw new Error('ats_inventory_truncated');
      }
      raw.push(...rows);
    }
    if (new Set(raw.map(j => String(j?.id))).size !== expected) throw new Error('ats_inventory_incomplete');
    expected = null;
    raw = newestPerLink(raw.filter(j => !j?.status || j.status === 'publish').map(j => wordpressJobPosting(board, j)));
  } else if (provider === 'wordpress_rss') {
    board = wordpressBoard(provider, source.tenant_key); normalize = j => wordpressRssPosting(board, j);
    // Newest first. Items older than the window are dropped and end the read; so do an empty
    // page, a 404 past the last page and the page cap. Job pages are read only for a location (below).
    const oldest = now - FEED_WINDOW_DAYS * 86400000;
    for (let page = 1; page <= Math.min(FEED_PAGES, windowPages); page++) {
      let body;
      try { ({body} = await get.bounded(board.url, page > 1 ? {...board.params, paged:page} : board.params, RSS_ACCEPT)); }
      catch (e) { if (page > 1 && e?.message === 'ats_http_404') break; throw e; }
      const items = parseRss(body), old = item => Date.parse(item.pub_date || '') < oldest;
      raw.push(...items.filter(item => !old(item)));
      if (!items.length || items.some(old)) break;
    }
  } else if (provider === 'workday') {
    board = workdayBoard(source.tenant_key); normalize = j => workdayListing(board, j);
    // Facets are the only way to enumerate a board above the 2,000 listing cap;
    // like SmartRecruiters queries they apply only when explicitly configured.
    const facets = defaults.applied_facets && typeof defaults.applied_facets === 'object' && !Array.isArray(defaults.applied_facets) ? defaults.applied_facets : {};
    const page = async offset => {
      const payload = await get(`${board.api}/jobs`, {}, {appliedFacets:facets, limit:WORKDAY_PAGE, offset, searchText:''});
      if (!Array.isArray(payload?.jobPostings)) throw new Error('ats_invalid_inventory');
      return payload;
    };
    // Only the first page reports the total; later pages report 0.
    const first = await page(0);
    expected = Number(first.total);
    if (!Number.isInteger(expected) || expected < 0) throw new Error('ats_invalid_total');
    if (expected >= WORKDAY_LISTING_CAP) throw new Error('ats_inventory_truncated');
    const offsets = [];
    for (let offset = WORKDAY_PAGE; offset < expected; offset += WORKDAY_PAGE) offsets.push(offset);
    raw = [first, ...await pooled(offsets, DETAIL_CONCURRENCY, page)].flatMap(p => p.jobPostings);
  } else if (provider === 'lever') {
    for (let page = 0; ; page++) {
      if (page >= 100) throw new Error('ats_inventory_incomplete');
      const jobs = await get(`https://api.lever.co/v0/postings/${tenant}`, {mode:'json',limit:100,skip:page*100,location:defaults.location,team:defaults.team,commitment:defaults.commitment});
      if (!Array.isArray(jobs)) throw new Error('ats_invalid_inventory');
      raw.push(...jobs);
      if (jobs.length < 100) break;
    }
  } else {
    // SmartRecruiters has documented q/geography parameters. Board-only APIs
    // above enumerate completely; unsupported query fields must never hide jobs.
    const explicit = Array.isArray(defaults.q) ? defaults.q : [defaults.q || null];
    for (const q of explicit) for (let page = 0; ; page++) {
      if (page >= 100) throw new Error('ats_inventory_incomplete');
      const payload = await get(`https://api.smartrecruiters.com/v1/companies/${tenant}/postings`, {destination:'PUBLIC',limit:100,offset:page*100,q,country:defaults.country,region:defaults.region,city:defaults.city});
      if (!Array.isArray(payload.content)) throw new Error('ats_invalid_inventory');
      raw.push(...payload.content);
      const next = (page + 1) * 100;
      if (payload.totalFound !== undefined) {
        if (!Number.isFinite(Number(payload.totalFound))) throw new Error('ats_invalid_total');
        if (next >= Number(payload.totalFound)) break;
        if (!payload.content.length) throw new Error('ats_inventory_incomplete');
      } else if (payload.content.length < 100) break;
    }
  }
  const jobs = new Map();
  for (const j of raw) {
    const job = normalize(j);
    // The provider ID is the identity. An exact repeat (e.g. across SmartRecruiters
    // queries) is one posting; the same ID with a different URL is contradictory.
    // Distinct IDs that share a URL are all kept so the ingestion guard sees them.
    const repeat = jobs.get(job.external_job_id);
    if (repeat) {
      if (repeat.url === job.url) continue;
      throw new Error('ats_duplicate_external_id_conflict');
    }
    jobs.set(job.external_job_id, job);
  }
  // Offset paging over a changing board can skip or repeat a posting; anything
  // short of the reported total is unknown coverage, not a smaller board.
  if (expected !== null && jobs.size !== expected) throw new Error('ats_inventory_incomplete');
  if (provider === 'wordpress_rss' && !listing) {
    // Items whose body names no location: their job pages, newest first and at most
    // WP_LOCATION_PAGES of them. A page that is gone (404, or a redirect elsewhere) is a
    // posting closed before detail.
    const all = [...jobs.values()], missing = all.filter(j => !j.location).slice(0, WP_LOCATION_PAGES);
    if (!missing.length) return all;
    const detail = await hydrateDetails(source, missing, get);
    const located = new Map(detail.jobs.map(j => [j.external_job_id, j])), closed = new Set(detail.closed_external_job_ids);
    return Object.defineProperty(all.filter(j => !closed.has(j.external_job_id)).map(j => located.get(j.external_job_id) || j), 'closed_external_job_ids', {value:detail.closed_external_job_ids});
  }
  if (DETAIL_ONLY_BODY_PROVIDERS.has(provider) && !listing) {
    // Details share the listing's deadline. Postings closed before detail are
    // kept on the result so the receipt can report them.
    const detail = await hydrateDetails(source, [...jobs.values()], get);
    return Object.defineProperty(detail.jobs, 'closed_external_job_ids', {value:detail.closed_external_job_ids});
  }
  return [...jobs.values()];
}
// Hydrates listing entries into complete postings. Greenhouse, Dover, Rippling, Workday,
// SmartRecruiters, ADP, UKG Pro, iCIMS, SuccessFactors, Workable, Jobvite, Paylocity, Paycom and
// BambooHR serve bodies only per posting; Gem serves them in its listing and is fetched per posting only
// when a listing entry lacks one; a WordPress RSS item reads its job page only when its body names
// no location; every other provider's listing is already complete. A posting that closed between
// listing and detail (404, an iCIMS 410, a SuccessFactors, Jobvite or Paylocity "not found"
// redirect, or a Workday, Workable or BambooHR posting no longer published) is reported, not
// persisted; any other failure fails the call as unknown coverage. JazzHR and Paycor feeds carry
// complete postings.
const DETAIL_ONLY_BODY_PROVIDERS = new Set(['adp_recruiting', 'bamboohr', 'dover', 'icims', 'jobvite', 'paycom', 'paylocity', 'rippling', 'successfactors', 'ukg_pro', 'workable', 'workday', 'smartrecruiters']);
// Paycom's listing and details need the session its career page hands out. One career-page read
// per retrieval (per getter), like the ADP MyJobs career-site record.
const paycomSessions = new WeakMap();
function paycomSessionFor(get, board) {
  const sessions = paycomSessions.get(get) || new Map();
  paycomSessions.set(get, sessions);
  if (!sessions.has(board.key)) sessions.set(board.key, get.bounded(board.portal, {}, 'text/html').then(r => paycomSession(board, r.body)));
  return sessions.get(board.key);
}
// A board document read with redirects refused: an unknown BambooHR subdomain redirects to the
// vendor's home page and an unknown JazzHR or Paycor tenant answers 404, both
// ats_career_site_unverified.
async function boardOrUnverified(get, url, accept) {
  let moved = false;
  try { return await get.bounded(url, {}, accept, () => { moved = true; return false; }); }
  catch (e) {
    if (e instanceof Error && ((moved && e.message === 'ats_redirect_refused') || e.message === 'ats_http_404')) throw new Error('ats_career_site_unverified');
    throw e;
  }
}
// A detail page fetched with redirects refused: a redirect `closed` recognizes is a posting closed
// before detail (null); any other redirect stays ats_redirect_refused.
async function pageOrClosed(get, url, closed) {
  let gone = false;
  try { return (await get.bounded(url, {}, 'text/html', next => { gone = closed(next); return false; })).body; }
  catch (e) { if (gone && e instanceof Error && e.message === 'ats_redirect_refused') return null; throw e; }
}
// ADP MyJobs listing and details need the career site's orgoid. One career-site read per
// retrieval (per getter): the listing primes it and slice hydration reuses or repeats it.
const myJobsSites = new WeakMap();
function myJobsHeaders(get, board) {
  const sites = myJobsSites.get(get) || new Map();
  myJobsSites.set(get, sites);
  if (!sites.has(board.domain)) sites.set(board.domain, get.bounded(board.site).then(r => adpMyJobsHeaders(board, feedJson(r.body))));
  return sites.get(board.domain);
}
// SmartRecruiters detail: the same tenant-scoped API URL as the listing's ref,
// built from the tenant and provider ID (never from a stored URL). The posting
// keeps the listing ref as its URL so identity matches every stored row; the
// detail's postingUrl/applyUrl stay on raw_payload for verification. A detail
// reporting active=false is a posting closed before detail.
function smartrecruitersDetail(entry, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('ats_invalid_detail');
  if (payload.active === false) return null;
  if (!payload.jobAd || typeof payload.jobAd !== 'object') throw new Error('ats_invalid_detail');
  return {...normalizePosting('smartrecruiters', {...payload, postingUrl:undefined, ref:entry.url}), raw_payload:payload};
}
const detailFetchers = {
  adp_recruiting: async (get, source, entry) => {
    const board = adpBoard(source.tenant_key, source.public_jobs_url), path = `${board.jobs}/${encodeURIComponent(entry.external_job_id)}`;
    if (board.variant === 'wfn') return adpWfnDetail(board, entry, detailJson((await get.bounded(path, board.params)).body));
    const {body} = await get.bounded(path, {}, undefined, undefined, await myJobsHeaders(get, board));
    // MyJobs answers a requisition it no longer has with its HTML app shell (200), not JSON.
    return /^\s*</.test(body) ? null : adpMyJobsDetail(board, entry, detailJson(body));
  },
  // The posting page the listing links to; iCIMS answers a closed or withdrawn job with 410 Gone.
  icims: async (get, source, entry) => {
    const board = icimsBoard(source.tenant_key, source.public_jobs_url);
    let page;
    try { page = await get.bounded(icimsDetailUrl(entry), {in_iframe:1}, 'text/html'); }
    catch (e) { if (e instanceof Error && e.message === 'ats_http_410') return null; throw e; }
    return icimsDetail(board, entry, page.body);
  },
  // The job page the listing links to. A classic site answers a closed posting with a redirect to
  // its error page (no redirect is followed), a Unify site with a "not available" notice.
  successfactors: async (get, source, entry) => {
    const board = successfactorsBoard(source.tenant_key, source.public_jobs_url);
    let gone = false;
    const errorPage = next => { gone = next.hostname === board.host && /^\/errorpage\/?$/i.test(next.pathname); return false; };
    try { return successfactorsDetail(board, entry, (await get.bounded(successfactorsDetailUrl(board, entry), {}, 'text/html', errorPage)).body); }
    catch (e) { if (gone && e instanceof Error && e.message === 'ats_redirect_refused') return null; throw e; }
  },
  // Workable: the posting's API detail, built from the tenant and the shortcode.
  workable: async (get, source, entry) => {
    const board = workableBoard(source.tenant_key);
    return workableDetail(board, entry, await get(`${board.detail}/${encodeURIComponent(entry.external_job_id)}`));
  },
  // Jobvite: the posting page, built from the tenant and the job ID. A closed posting redirects to
  // the careers page with error=404.
  jobvite: async (get, source, entry) => {
    const board = jobviteBoard(source.tenant_key), html = await pageOrClosed(get, jobviteJobUrl(board, entry.external_job_id), jobviteClosedRedirect);
    return html === null ? null : jobviteDetail(board, entry, html);
  },
  // Paylocity: the posting page by JobId. A closed posting redirects to "job not found".
  paylocity: async (get, source, entry) => {
    const board = paylocityBoard(source.tenant_key), html = await pageOrClosed(get, paylocityJobUrl(entry.external_job_id), paylocityClosedRedirect);
    return html === null ? null : paylocityDetail(board, entry, html);
  },
  // Paycom: the portal API's posting record, with the career page's session. A closed posting is 404.
  paycom: async (get, source, entry) => {
    const board = paycomBoard(source.tenant_key), session = await paycomSessionFor(get, board);
    const {body} = await get.bounded(`${session.detail}/${encodeURIComponent(entry.external_job_id)}`, {}, 'application/json', undefined, session.headers);
    return paycomDetail(board, entry, detailJson(body), session.client_code);
  },
  // BambooHR: the opening's detail by ID on the tenant's host. A closed opening is 404.
  bamboohr: async (get, source, entry) => {
    const board = bamboohrBoard(source.tenant_key);
    return bamboohrDetail(board, entry, detailJson((await get.bounded(bamboohrDetailUrl(board, entry.external_job_id), {}, 'application/json')).body));
  },
  // A feed item whose body names no location: the location from its own job page. The feed
  // keeps filled jobs whose page now redirects elsewhere (Pasona: 301 to the home page); such a
  // page is a posting closed before detail. Only a same-path hop (a trailing slash) is followed.
  wordpress_rss: async (get, source, entry) => {
    if (entry.location) return entry;
    const board = wordpressBoard('wordpress_rss', source.tenant_key), page = new URL(wordpressJobPage(board, entry)), path = u => u.pathname.replace(/\/+$/, '');
    const samePage = next => next.protocol === 'https:' && next.hostname === board.host && !next.port && !next.username && !next.password && path(next) === path(page);
    try { return wordpressPageLocation(board, entry, (await get.bounded(page.href, {}, 'text/html', samePage)).body); }
    catch (e) { if (e instanceof Error && e.message === 'ats_redirect_refused') return null; throw e; }
  },
  ukg_pro: (get, source, entry) => {
    const board = ukgBoard(source.tenant_key, source.public_jobs_url);
    return get.bounded(`${board.base}/OpportunityDetail`, {opportunityId:entry.external_job_id}, 'text/html').then(r => ukgDetail(board, entry, r.body));
  },
  rippling: (get, source, entry) => {
    const board = ripplingBoard(source.tenant_key);
    return get(`${board.jobs}/${encodeURIComponent(entry.external_job_id)}`).then(payload => ripplingDetail(board, entry, payload));
  },
  dover: (get, source, entry) => {
    const board = doverBoard(source.tenant_key);
    return get(`${DOVER_API}/inbound/application-portal-job/${encodeURIComponent(entry.external_job_id)}`).then(payload => doverDetail(board, entry, payload));
  },
  greenhouse: (get, source, entry) => get(`${greenhouseBoard(encodeURIComponent(source.tenant_key))}/${encodeURIComponent(entry.external_job_id)}`).then(payload => normalizePosting('greenhouse', payload)),
  gem: (get, source, entry) => entry.raw_payload?.content != null ? entry : get(`${gemBoard(encodeURIComponent(source.tenant_key))}/${encodeURIComponent(entry.external_job_id)}`).then(payload => normalizePosting('gem', payload)),
  smartrecruiters: (get, source, entry) => get(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(source.tenant_key)}/postings/${encodeURIComponent(entry.external_job_id)}`).then(payload => smartrecruitersDetail(entry, payload)),
  workday: (get, source, entry) => {
    const board = workdayBoard(source.tenant_key), site = new URL(board.site).pathname, path = new URL(entry.url).pathname;
    if (!path.startsWith(`${site}/job/`)) throw new Error('ats_detail_identity_mismatch');
    return get(`${board.api}${path.slice(site.length)}`).then(payload => workdayDetail(board, path.slice(site.length), payload));
  },
};
export function fetchAtsDetails(source, listed, transport = fetch, {deadline} = {}) {
  return hydrateDetails(source, listed, getter(transport, deadline));
}
// Workable answers bursts with 429 (a Cloudflare rate limit): its details are read two at a time.
const DETAIL_CONCURRENCY_BY_PROVIDER = {workable: 2};
async function hydrateDetails(source, listed, get) {
  const detail = detailFetchers[source.provider_key];
  if (!detail) return {jobs:listed, closed_external_job_ids:[]};
  const closed = [];
  const jobs = await pooled(listed, DETAIL_CONCURRENCY_BY_PROVIDER[source.provider_key] || DETAIL_CONCURRENCY, async entry => {
    let job;
    try { job = await detail(get, source, entry); }
    catch (e) { if (e instanceof Error && e.message === 'ats_http_404') { closed.push(entry.external_job_id); return null; } throw e; }
    if (job === null) { closed.push(entry.external_job_id); return null; }
    if (job.external_job_id !== entry.external_job_id || job.url !== entry.url) throw new Error('ats_detail_identity_mismatch');
    return job;
  });
  // A few postings close in the seconds between listing and detail; many 404s
  // mean the detail endpoint itself is unreliable, which is not a closed board.
  // A recency-window feed lists filled jobs for months, so many gone pages are expected there.
  if (!RECENCY_WINDOW_PROVIDERS.has(source.provider_key) && closed.length > Math.max(5, listed.length / 10)) throw new Error('ats_detail_unavailable');
  return {jobs:jobs.filter(Boolean), closed_external_job_ids:closed.sort()};
}
// Listing-first whole-board retrieval (ats_listing_first_v1, #1314). For a
// provider whose bodiless listing carries a per-posting update time, a known
// posting whose stored row is proven to hold the provider's content at that
// update time needs no detail request: its stored description is the body.
// Only Greenhouse qualifies. Workday's and SmartRecruiters' listings have no
// update time, so an in-place edit would be invisible; Ashby, Lever and Gem
// already return complete postings in one listing.
export const LISTING_FIRST_PROVIDERS = new Set(['greenhouse']);
// Above this many postings needing a body, one content=true board read is
// cheaper than one detail request each, and it is exactly today's fetch.
export const LISTING_FIRST_DETAIL_MAX = 40;
// A stored body is never trusted for longer than this: the next whole-board
// call after it is a full content=true read, so drift self-heals.
export const FULL_REFRESH_WINDOW_MS = 7 * 86400000;
const byId = (x, y) => x.external_job_id < y.external_job_id ? -1 : x.external_job_id > y.external_job_id ? 1 : 0;
// Canonical text of everything the listing says about the board. Equal text
// means the same IDs, titles, locations, URLs, publish and update times.
export function listingFingerprintText(postings) {
  return JSON.stringify([...postings].sort(byId).map(p => [p.external_job_id, p.title, p.location, p.url, p.source_posted_at, p.source_updated_at]));
}
const sameInstant = (a, b) => a != null && b != null && Date.parse(a) === Date.parse(b);
// `stored` maps external ID to the pre-read row for this person and source.
// The pre-read only returns a row whose identity, title, location and URL equal
// the listing entry; `consistent` says its stored description reproduces its
// stored content hash. `ats_source_updated_at` is the provider update time that
// ingestion recorded in the same write as that hash (the column itself can be
// written by other tools). With the same provider update time, that row's
// description is the provider's current body. A row without it needs a detail.
export function reusableStored(entry, row) {
  return !!row && row.consistent === true && !!entry.source_updated_at && sameInstant(entry.source_updated_at, row.ats_source_updated_at) && row.title === entry.title && (row.location ?? null) === (entry.location ?? null) && row.url === entry.url;
}
// Splits a listing into postings rebuilt from storage, postings the freshness
// gate already rejected at this listing version (`gated` maps external ID to
// that ledger content hash; they need no body, #1313) and postings that need a
// body. When too many need one, `full_refresh` asks for the content=true board.
export function planListingFirst(listed, stored, detailMax = LISTING_FIRST_DETAIL_MAX, gated = new Map()) {
  const reuse = [], known = [], fetch = [];
  for (const entry of listed) (reusableStored(entry, stored.get(entry.external_job_id)) ? reuse : gated.has(entry.external_job_id) ? known : fetch).push(entry);
  const allowance = Math.min(detailMax, Math.max(1, Math.ceil(listed.length / 4)));
  return {reuse, gated: known, fetch, full_refresh: fetch.length > allowance};
}
// A gated posting carries the ledger's content hash and no body. Persistence
// counts it as prefiltered_known only if the gate still rejects it as a known
// version; anything else is a retryable conflict. `gated.gate` names the gate
// that recorded it ('freshness' by default, or 'listing' for an enforced
// listing prefilter, which carries its own policy fingerprint).
export function gatedPosting(entry, gated, policyFingerprint) {
  return {...entry, description: null, content_hash: gated.content_hash, prefilter_known: true, prefilter_gate: gated.gate || 'freshness', prefilter_policy_fingerprint: gated.policy_fingerprint ?? policyFingerprint};
}
// A rebuilt posting is the listing entry plus the stored row's identity and
// content hash. Its description is filled from the matched row inside the
// writer transaction, after that row's hash is checked again.
export function rebuiltPosting(entry, row) {
  return {...entry, description: null, content_hash: row.content_hash, reused_job_id: String(row.id)};
}
// Hydrates the plan in listing order: rebuilt postings plus detail requests for
// new or updated ones. Postings that close before detail are reported.
export async function hydrateListingFirst(source, listed, plan, stored, transport = fetch, {deadline, gated = new Map(), policyFingerprint = null} = {}) {
  const detail = plan.fetch.length ? await fetchAtsDetails(source, plan.fetch, transport, {deadline}) : {jobs: [], closed_external_job_ids: []};
  const fetched = new Map(detail.jobs.map(j => [j.external_job_id, j]));
  const reused = new Set(plan.reuse.map(e => e.external_job_id)), known = new Set((plan.gated || []).map(e => e.external_job_id));
  const jobs = [];
  for (const entry of listed) {
    if (reused.has(entry.external_job_id)) jobs.push(rebuiltPosting(entry, stored.get(entry.external_job_id)));
    else if (known.has(entry.external_job_id)) jobs.push(gatedPosting(entry, gated.get(entry.external_job_id), policyFingerprint));
    else if (fetched.has(entry.external_job_id)) jobs.push(fetched.get(entry.external_job_id));
  }
  return {jobs, closed_external_job_ids: detail.closed_external_job_ids, detail_requests: plan.fetch.length};
}
export function classifyPosting(job, prior) {
  if (!prior) return 'new';
  if (prior.excluded || prior.applied || ['applied','response','replied','interview','offer','rejected','withdrawn','invalid','duplicate','expired','passed'].includes(String(prior.status).toLowerCase())) return 'excluded';
  if (prior.description_snapshot?._ats_content_hash && prior.description_snapshot._ats_content_hash !== job.content_hash) return 'changed';
  if (String(prior.title || '').trim() !== String(job.title || '').trim() || String(prior.location || '').trim() !== String(job.location || '').trim() || plain(prior.description) !== plain(job.description) || Number(prior.salary_min || 0) !== Number(job.salary_min || 0) || Number(prior.salary_max || 0) !== Number(job.salary_max || 0)) return 'changed';
  // An unevaluated save stays pending. A shadow candidate whose review was
  // persisted (_ats_pending_review false) is reviewed: refetching the same
  // unchanged posting must not reopen it (#125). Legacy shadow rows without the
  // flag are treated as unreviewed.
  const flag = prior.description_snapshot?._ats_pending_review;
  if (flag === true || (prior.status === 'shadow_candidate' && flag !== false)) return 'pending';
  return 'known_unchanged';
}
