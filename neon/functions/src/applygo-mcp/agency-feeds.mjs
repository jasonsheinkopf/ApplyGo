// Public job feeds of staffing agencies, read by fetchAts (ats-fetch.mjs) like any other
// provider: Manatal careers-page.com boards and WordPress job posts (REST API or RSS feed).
// Pure parsing; ats-fetch.mjs makes every request. Feed content is untrusted data: it is
// parsed into posting fields and never followed. The one page ever read from a feed is an RSS
// item's own job page on the tenant's host, for an item whose body names no location.

// Every request of these providers reads at most this many bytes.
export const FEED_MAX_BYTES = 5000000;
// RSS feeds keep old posts with no open/closed flag, so a feed is read as a recency window:
// pages until an item is older than the window or the page cap is reached.
export const FEED_WINDOW_DAYS = 120, FEED_PAGES = 20;
export const MANATAL_PAGE = 20, MANATAL_PAGES = 50, WP_PAGE = 100, WP_PAGES = 20;
export const WP_FIELDS = 'id,date_gmt,modified_gmt,link,title,content,status,class_list';

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·'};
export const decodeEntities = value => String(value ?? '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
// Plain text of an HTML fragment.
export const htmlText = html => decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
// Lines of an HTML body: <br> and block ends break lines.
export const htmlLines = html => decodeEntities(String(html ?? '').replace(/<br\s*\/?>|<\/(?:p|li|div|h[1-6]|tr|ul|ol)>/gi, '\n').replace(/<[^>]*>/g, ' '))
  .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const LOCATION_LINE = /^(?:job |work )?location\s*[:：]\s*(.+)$/i;
// A "Location" heading on a line of its own, with the place on the next line.
const LOCATION_HEADING = /^(?:job |work )?location\s*[:：]?$/i;
const PAY_LINE = /^(?:compensation|(?:annual |base )?salary(?: range)?|hourly pay|hourly rate|pay(?: rate| range)?|wages?)\s*[:：]\s*(.+)$/i;
const TYPE_LINE = /^(?:employment|job|position) type\s*[:：]\s*(.+)$/i;
const clip = (value, max) => value ? value.slice(0, max).trim() || null : null;
// The raw "Location:", pay ("Compensation:", "Salary:", "Hourly Pay:" ...) and "Employment Type:"
// lines of a posting body, as written. Pay stays text: ingestion parses USD ranges from the body.
export function bodyFacts(html) {
  const lines = htmlLines(html), find = re => lines.map(l => re.exec(l)?.[1]).find(Boolean) || null;
  const heading = lines.findIndex(l => LOCATION_HEADING.test(l)), below = heading >= 0 ? lines[heading + 1] : null;
  const located = find(LOCATION_LINE) || (below && below.length <= 100 && !/[:：]/.test(below) ? below : null);
  return {location_text: clip(located, 200), pay_text: clip(find(PAY_LINE), 200), employment_text: clip(find(TYPE_LINE), 120)};
}

// ---------- Manatal (careers-page.com) ----------
// tenant_key is the board slug: https://www.careers-page.com/<slug>.
const MANATAL_ORIGIN = 'https://www.careers-page.com';
export function manatalBoard(tenantKey) {
  const slug = String(tenantKey || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug) || ['api', 'static', 'media', 'admin', 'accounts'].includes(slug)) throw new Error('unsupported_or_unresolved_ats');
  const api = `${MANATAL_ORIGIN}/api/v1.0/c/${slug}`;
  return {slug, page: `${api}/`, jobs: `${api}/jobs/`, site: `${MANATAL_ORIGIN}/${slug}`};
}
// Manatal states no pay period: only a USD range in the annual band is a salary. Hourly
// and other amounts stay in the description for ingestion's text parser.
const annualUsd = v => Number(v) >= 15000 && Number(v) <= 2000000 ? Number(v) : null;
export function manatalPosting(board, j) {
  const hash = typeof j?.hash === 'string' && /^[A-Za-z0-9]{4,32}$/.test(j.hash) ? j.hash : null;
  if (!hash) throw new Error('ats_job_identity_missing');
  const title = htmlText(j.position_name);
  if (!title) throw new Error('ats_job_details_missing');
  const visible = j.is_salary_visible === true || String(j.is_salary_visible).toLowerCase() === 'true';
  const usd = visible && String(j.currency_code || '').toUpperCase() === 'USD';
  let min = usd ? annualUsd(j.salary_min) : null, max = usd ? annualUsd(j.salary_max) : null;
  if (min && max && max < min) min = max = null;
  return {external_job_id: hash, title, location: htmlText(j.location_display) || [j.city, j.state, j.country].map(htmlText).filter(Boolean).join(', ') || null,
    url: `${board.site}/job/${hash}`, description: htmlText(j.description),
    // The API publishes no date of any kind; age comes from observation history.
    source_posted_at: null, source_posted_at_confidence: 'unknown', source_updated_at: null,
    salary_min: min, salary_max: max, salary_currency: min || max ? 'USD' : null, employment_type: null, raw_payload: j};
}

// ---------- WordPress job posts ----------
// tenant_key is `<host>/<post type>` plus an optional search filter in the provider's own
// parameter: `staffmark.com/job?search=japanese` (wordpress_jobs, the REST API) or
// `www.pasona.com/job_listing?s=japanese` (wordpress_rss, the RSS feed). The host is a DNS
// name (no IP literal, port, credentials or internal suffix); the post type is [a-z0-9_-];
// the filter is lower-case words joined by `+` (a space) or `-`. Anything else is refused.
const QUERY_PARAM = {wordpress_jobs: 'search', wordpress_rss: 's'};
const DNS_NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const siteHost = host => DNS_NAME.test(host) && !/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host);
export function wordpressBoard(provider, tenantKey) {
  const param = QUERY_PARAM[provider];
  const m = /^([a-z0-9.-]+)\/([a-z0-9_-]{1,40})(?:\?([a-z]+)=([a-z0-9]+(?:[+-][a-z0-9]+)*))?$/i.exec(String(tenantKey || '').trim());
  const host = m?.[1].toLowerCase();
  if (!param || !m || !siteHost(host) || (m[3] && (m[3].toLowerCase() !== param || m[4].length > 60))) throw new Error('unsupported_or_unresolved_ats');
  const type = m[2].toLowerCase(), query = m[4] ? m[4].toLowerCase() : null, origin = `https://${host}`;
  const filter = query ? {[param]: query.replace(/\+/g, ' ')} : {};
  // The REST collection, or the feed of one post type. WordPress redirects `paged=1` to the bare feed.
  const url = provider === 'wordpress_jobs' ? `${origin}/wp-json/wp/v2/${type}` : `${origin}/feed/`;
  const params = provider === 'wordpress_jobs' ? filter : {post_type: type, ...filter};
  const board = new URL(url);
  for (const [k, v] of Object.entries(params)) board.searchParams.set(k, v);
  return {provider, host, origin, type, query, tenant: `${host}/${type}${query ? `?${param}=${query}` : ''}`, url, params, board_url: board.href};
}
// A posting link must be an https URL on the tenant's own host.
function onHost(board, link) {
  let u; try { u = new URL(String(link || '').trim()); } catch { return null; }
  return u.protocol === 'https:' && u.hostname === board.host && !u.port && !u.username && !u.password ? u : null;
}
const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const titleCase = slug => slug.split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
// "Torrance, CA" from a link slug ending in the post's job-city term and a state code
// (`...-torrance-ca/`, `...-arlington-heights-il-2/`), the WordPress job-city class naming the city.
export function slugLocation(url, classes = []) {
  const city = classes.map(String).find(c => /^job-city-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c))?.slice(9);
  if (!city) return null;
  const slug = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
  const state = new RegExp(`(?:^|-)${city}-([a-z]{2})(?:-\\d{1,3})?$`).exec(slug)?.[1]?.toUpperCase();
  return US_STATES.has(state) ? `${titleCase(city)}, ${state}` : null;
}
const gmt = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z?$/.test(v) && !Number.isNaN(Date.parse(v.endsWith('Z') ? v : `${v}Z`)) ? new Date(v.endsWith('Z') ? v : `${v}Z`).toISOString() : null;
// One REST post. Location: the link slug with the job-city term, else the body's "Location:"
// line, else the job-city term alone; the raw lines stay on raw_payload.
export function wordpressJobPosting(board, j) {
  if (j?.id == null || !/^\d{1,15}$/.test(String(j.id))) throw new Error('ats_job_identity_missing');
  const url = onHost(board, j.link), title = htmlText(j.title?.rendered ?? j.title);
  if (!url || !title) throw new Error('ats_job_details_missing');
  const body = j.content?.rendered ?? '', facts = bodyFacts(body), classes = Array.isArray(j.class_list) ? j.class_list.map(String) : [];
  const city = classes.find(c => /^job-city-[a-z0-9-]+$/.test(c));
  const types = classes.filter(c => /^employment-type-[a-z0-9-]+$/.test(c)).map(c => c.slice(16).replace(/-/g, ' '));
  const posted = gmt(j.date_gmt);
  return {external_job_id: String(j.id), title, location: slugLocation(url.href, classes) || facts.location_text || (city ? titleCase(city.slice(9)) : null), url: url.href,
    description: htmlText(body), source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown', source_updated_at: gmt(j.modified_gmt),
    salary_min: null, salary_max: null, salary_currency: null, employment_type: types.join(', ') || facts.employment_text, raw_payload: {...j, location_text: facts.location_text, pay_text: facts.pay_text}};
}
// A requisition reposted under a second post shares its link; the newest post stands for it.
export function newestPerLink(postings) {
  const byUrl = new Map();
  for (const p of postings) {
    const prior = byUrl.get(p.url);
    const newer = !prior || (Date.parse(p.source_posted_at) || 0) > (Date.parse(prior.source_posted_at) || 0) || ((Date.parse(p.source_posted_at) || 0) === (Date.parse(prior.source_posted_at) || 0) && Number(p.external_job_id) > Number(prior.external_job_id));
    if (newer) byUrl.set(p.url, p);
  }
  return [...byUrl.values()];
}

// ---------- WordPress RSS ----------
// Element text: CDATA sections verbatim, everything else XML-entity decoded.
const xmlText = raw => raw.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map(s => s.startsWith('<![CDATA[') ? s.slice(9, -3) : decodeEntities(s)).join('').trim();
export function parseRss(xml) {
  const text = String(xml || '');
  if (!/<rss[\s>]/i.test(text) || !/<channel[\s>]/i.test(text)) throw new Error('ats_invalid_inventory');
  return [...text.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(([, item]) => {
    const field = tag => { const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(item); return m ? xmlText(m[1]) : null; };
    return {title: field('title'), link: field('link'), guid: field('guid'), pub_date: field('pubDate'), content: field('content:encoded'), description: field('description')};
  });
}
// One feed item. The external ID is the numeric last segment of the link (`/job/063406/`), or
// the post ID in a `?p=<id>` guid. The body is the full content:encoded (the excerpt otherwise).
// The location is the body's "Location:" line; an item without one gets it from its job page
// (wordpressPageLocation), because some agencies keep the place only in the page's job table.
export function wordpressRssPosting(board, item) {
  const url = onHost(board, item?.link), title = htmlText(item?.title);
  if (!url || !title) throw new Error('ats_job_details_missing');
  const last = url.pathname.split('/').filter(Boolean).pop() || '';
  const id = /^\d{1,15}$/.test(last) ? last : /[?&]p=(\d{1,15})(?:&|$)/.exec(item.guid || '')?.[1];
  if (!id) throw new Error('ats_job_identity_missing');
  const body = item.content || item.description || '', facts = bodyFacts(body);
  const at = Date.parse(item.pub_date || ''), posted = Number.isNaN(at) ? null : new Date(at).toISOString();
  return {external_job_id: id, title, location: facts.location_text, url: url.href, description: htmlText(body), source_posted_at: posted, source_posted_at_confidence: posted ? 'high' : 'unknown',
    source_updated_at: null, salary_min: null, salary_max: null, salary_currency: null, employment_type: facts.employment_text, raw_payload: {...item, location_text: facts.location_text, pay_text: facts.pay_text}};
}

// ---------- WordPress job page location ----------
// Feed items read at most this many job pages per retrieval, newest first: one page for each
// item whose body names no location. A larger backlog keeps the oldest items unlocated.
export const WP_LOCATION_PAGES = 40;
// The job page of a feed item: its own link, which wordpressRssPosting already held to an https
// URL on the tenant's host. Anything else is refused before any request.
export function wordpressJobPage(board, entry) {
  const url = onHost(board, entry?.url);
  if (!url || url.href !== entry.url) throw new Error('ats_detail_identity_mismatch');
  return url.href;
}
const PAGE_LOCATION = [
  // The JobPosting JSON-LD's addresses, as WP Job Manager and SEO plugins write them.
  html => {
    for (const [, block] of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
      let data; try { data = JSON.parse(block); } catch { continue; }
      for (const item of [data, ...(Array.isArray(data) ? data : []), ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])]) {
        if (item?.['@type'] !== 'JobPosting') continue;
        const places = (Array.isArray(item.jobLocation) ? item.jobLocation : [item.jobLocation]).map(l => [l?.address?.addressLocality, l?.address?.addressRegion, l?.address?.addressCountry]
          .map(v => typeof v === 'string' ? htmlText(v) : '').filter(Boolean).join(', ')).filter(Boolean);
        if (places.length) return [...new Set(places)].join('; ');
      }
    }
    return null;
  },
  // A job table or definition list row "Job Location" / "Location" (Pasona: <th>Job Location</th><td>Novi, MI, US</td>).
  html => htmlText(/<(th|dt)[^>]*>\s*(?:job\s+|work\s+)?location\s*[:：]?\s*<\/\1>\s*<(td|dd)[^>]*>([\s\S]*?)<\/\2>/i.exec(html)?.[3]),
  // WP Job Manager's job meta list.
  html => htmlText(/<li class="location"[^>]*>([\s\S]*?)<\/li>/i.exec(html)?.[1]),
];
// The item with its location from the job page, or unchanged when the page names none: a page
// without a location is a posting whose place is unknown, not a failed read.
export function wordpressPageLocation(board, entry, html) {
  const text = String(html ?? ''), found = clip(PAGE_LOCATION.map(read => read(text)).find(Boolean) || null, 200);
  return found ? {...entry, location: found, raw_payload: {...entry.raw_payload, location_text: found, location_source: 'job_page'}} : entry;
}
