// resolve_company_ats / promote_known_ats_boards: verify a watched company's job board and
// connect it as a deterministic public_api source (docs/automation/applygo-mcp.md#ats-board-resolution).
//
// Pipeline per company: collect candidate board URLs (caller URLs, the company's recorded
// non-API source URLs, then one Parallel Search call) -> detectAts normalizes provider and
// tenant -> fetchAts listing proves the board answers -> a strict identity check proves the
// board belongs to this employer -> the caller persists through upsert_company_job_source.
// Search results, careers pages and board contents are untrusted data: they are only matched
// against patterns here, never followed as instructions or stored verbatim.
import {fetchAts, workdayBoard, doverBoard, ripplingBoard, providers} from './ats-fetch.mjs';
import {manatalBoard} from './agency-feeds.mjs';
import {adpBoard} from './hr-suite-boards.mjs';
import {icimsBoard} from './icims-boards.mjs';
import {successfactorsTenant} from './successfactors-boards.mjs';
import {bamboohrBoard} from './small-employer-boards.mjs';
import {detectAts, boardUrl, SELF_HOSTED_PROVIDERS} from './lead-email.mjs';

export const ATS_RESOLVE_CONTRACT = 'ats_resolve_v1';
export const ATS_RESOLVE_TOOLS = ['resolve_company_ats', 'promote_known_ats_boards'];
export const SEARCH_PROVIDER = 'parallel';
export const PARALLEL_SEARCH_DEFAULT_URL = 'https://search.parallel.ai/mcp';
export const RESOLVE_LIMITS = {
  candidate_urls: 10, verified_candidates: 6, search_candidates: 5, search_timeout_ms: 10000,
  verify_budget_ms: 20000, page_timeout_ms: 6000, page_max_chars: 1500000, corpus_postings: 200,
  batch_default: 10, batch_max: 40, batch_budget_ms: 50000, batch_concurrency: 4,
};
const MCP_PROTOCOL = '2025-06-18';
const defaultTransport = (url, init) => globalThis.fetch(url, init);
const fail = (message, status = 400, details) => { throw Object.assign(new Error(message), {status, ...(details ? {details} : {})}); };

// ---------- configuration ----------
const envValue = name => {
  try { const v = globalThis.Deno?.env?.get?.(name) ?? globalThis.process?.env?.[name]; return v === '' ? undefined : v; } catch { return undefined; }
};
// APPLYGO_PARALLEL_SEARCH_URL overrides the endpoint (https only); APPLYGO_PARALLEL_API_KEY is an
// optional Bearer key that raises Parallel's free limits. Neither is ever returned or logged.
export function parallelConfig(get = envValue) {
  const raw = get('APPLYGO_PARALLEL_SEARCH_URL') || PARALLEL_SEARCH_DEFAULT_URL;
  let url = PARALLEL_SEARCH_DEFAULT_URL;
  try { const u = new URL(raw); if (u.protocol === 'https:') url = u.href; } catch { /* keep default */ }
  return {url, apiKey: get('APPLYGO_PARALLEL_API_KEY') || null};
}

// ---------- names, domains, tenants ----------
const ENTITY_SUFFIX = new Set(['inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag', 'sa', 'bv']);
const GENERIC_SUFFIX = new Set([...ENTITY_SUFFIX, 'holdings', 'group', 'technologies', 'technology', 'tech', 'labs', 'lab', 'ai', 'hq', 'software', 'systems']);
const TENANT_SUFFIX = new Set([...GENERIC_SUFFIX, 'com', 'io', 'careers', 'career', 'jobs', 'usa', 'us']);
const compact = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const tokens = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const dropTrailing = (list, set) => { const t = [...list]; while (t.length > 1 && set.has(t[t.length - 1])) t.pop(); return t; };
// "BD (Becton, Dickinson and Company)" -> "BD"; "Cognex Corporation" -> "Cognex"; "NXP USA, Inc." -> "NXP USA".
export function displayName(name) {
  const base = String(name || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const words = base.split(' ');
  while (words.length > 1 && ENTITY_SUFFIX.has(compact(words[words.length - 1]))) words.pop();
  return words.join(' ').replace(/[,.\s]+$/, '');
}
// Comparable employer key without generic trailing words: "Thinking Machines Lab" -> "thinkingmachines".
export const nameKey = name => dropTrailing(tokens(displayName(name)), GENERIC_SUFFIX).join('');
const ATS_HOST = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|gem\.com|smartrecruiters\.com|myworkdayjobs\.com|dayforcehcm\.com|pinpointhq\.com|careers-page\.com|adp\.com|ultipro\.com|ukg\.net|icims\.com|successfactors\.(com|eu)|jobs2web\.com|workable\.com|jobvite\.com|paylocity\.com|paycomonline\.(net|com)|bamboohr\.com|applytojob\.com|jazz\.co|recruitingbypaycor\.com|paycor\.com|newtonsoftware\.com)$|^(app\.dover\.(io|com)|ats\.rippling\.com)$/i;
const NOT_EMPLOYER_HOST = /(^|\.)(builtin[a-z]*\.com|linkedin\.com|crunchbase\.com|ycombinator\.com|wellfound\.com|angel\.co|glassdoor\.com|indeed\.com|google\.com|github\.com)$/i;
// The employer's own registrable domain from company.website, or null when the website is an
// ATS board or a directory page (those say nothing about who the employer is).
export function employerDomain(website) {
  let u; try { u = new URL(String(website || '').trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!host.includes('.') || ATS_HOST.test(host) || NOT_EMPLOYER_HOST.test(host) || /^[\d.]+$/.test(host)) return null;
  const parts = host.split('.');
  const take = parts.length >= 3 && parts.at(-1).length === 2 && ['co', 'com', 'org', 'net', 'ac', 'gov', 'edu'].includes(parts.at(-2)) ? 3 : 2;
  const domain = parts.slice(-take).join('.');
  return {domain, label: compact(domain.split('.')[0])};
}
// Workday tenant keys in the forms seen on official_page rows, normalized to the
// `<tenant>.<wdN>/<site>` form workdayBoard() requires. Returns null when the site is unknown
// (`bah`, `External`, `Wisk_Careers` carry only one part; their public_jobs_url has the rest).
export function normalizeWorkdayTenant(raw) {
  const m = /^\s*(?:https?:\/\/)?([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})(?:\.myworkdayjobs\.com)?[:/](?:[a-z]{2}-[a-z]{2}\/)?([a-z0-9][a-z0-9_-]{0,99})\/?\s*$/i.exec(String(raw || ''));
  if (!m) return null;
  const tenant = `${m[1].toLowerCase()}.${m[2].toLowerCase()}/${m[3]}`;
  try { workdayBoard(tenant); } catch { return null; }
  return tenant;
}
const boardKey = (provider, tenant) => `${provider}:${String(tenant).toLowerCase()}`;
const workdayBoardUrl = tenant => { const b = workdayBoard(tenant); return b.site; };

// One candidate from a URL: {url, origin, provider, tenant, board_url, supported} or an unsupported/unparsed marker.
export function candidateFromUrl(url, origin, extra = {}) {
  const d = detectAts(url);
  if (!d) return {url, origin, status: 'unparsed', ...extra};
  if (!d.supported) return {url, origin, provider: d.provider, status: 'unsupported_provider', ...extra};
  if (d.provider === 'workday' && !normalizeWorkdayTenant(d.tenant)) return {url, origin, provider: 'workday', status: 'unparsed', ...extra};
  return {url, origin, provider: d.provider, tenant: d.tenant, board_url: d.board_url, supported: true, ...extra};
}
// Candidates from the company's recorded source rows. The URL wins over the stored tenant
// because lanes stored malformed tenant keys (`bah`, `cognex`, colon forms) next to correct URLs.
export function sourceCandidate(s) {
  const extra = {source_id: s.id, source_retrieval_mode: s.retrieval_mode};
  if (s.public_jobs_url) {
    const c = candidateFromUrl(s.public_jobs_url, 'recorded_source', extra);
    if (c.supported) return c;
  }
  if (s.provider_key === 'workday') {
    const tenant = normalizeWorkdayTenant(s.tenant_key);
    if (tenant) return {url: s.public_jobs_url || workdayBoardUrl(tenant), origin: 'recorded_source', provider: 'workday', tenant, board_url: workdayBoardUrl(tenant), supported: true, ...extra};
  } else if (providers.includes(s.provider_key)) {
    const url = boardUrl(s.provider_key, s.tenant_key);
    if (url) return {url: s.public_jobs_url || url, origin: 'recorded_source', provider: s.provider_key, tenant: s.tenant_key, board_url: url, supported: true, ...extra};
  }
  return s.public_jobs_url ? candidateFromUrl(s.public_jobs_url, 'recorded_source', extra) : null;
}
export const sourceBoardKey = s => { const c = sourceCandidate(s); return c?.supported ? boardKey(c.provider, c.tenant) : null; };

// ---------- input ----------
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const normalizeCompanyName = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
export function normalizeResolveInput(a) {
  const byId = a.company_id != null, byName = a.company != null;
  if (byId === byName) fail('company_or_company_id_required', 400, {action: 'Pass exactly one of company_id or company (the canonical name).'});
  if (byId && (typeof a.company_id !== 'string' || !UUID_RE.test(a.company_id))) fail('invalid_company_id');
  if (byName && (typeof a.company !== 'string' || !normalizeCompanyName(a.company))) fail('invalid_company');
  for (const k of ['use_search', 'dry_run']) if (a[k] != null && typeof a[k] !== 'boolean') fail(`invalid_${k}`);
  const urls = a.candidate_urls ?? [];
  if (!Array.isArray(urls) || urls.length > RESOLVE_LIMITS.candidate_urls) fail('invalid_candidate_urls', 400, {max: RESOLVE_LIMITS.candidate_urls});
  const candidateUrls = urls.map(u => {
    let parsed = null; try { parsed = new URL(String(u).trim()); } catch { /* invalid */ }
    if (typeof u !== 'string' || u.length > 1000 || !parsed || !/^https?:$/.test(parsed.protocol)) fail('invalid_candidate_urls', 400, {action: 'Each candidate_urls entry must be an http(s) URL of at most 1000 characters.'});
    return parsed.href;
  });
  return {company_id: byId ? a.company_id.toLowerCase() : null, company: byName ? normalizeCompanyName(a.company) : null, candidate_urls: candidateUrls, use_search: a.use_search !== false, dry_run: a.dry_run === true};
}
export function normalizePromoteInput(a) {
  for (const k of ['dry_run']) if (a[k] != null && typeof a[k] !== 'boolean') fail(`invalid_${k}`);
  const limit = a.limit ?? RESOLVE_LIMITS.batch_default, offset = a.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > RESOLVE_LIMITS.batch_max) fail('invalid_limit', 400, {max: RESOLVE_LIMITS.batch_max});
  if (!Number.isInteger(offset) || offset < 0) fail('invalid_offset');
  return {dry_run: a.dry_run !== false, limit, offset};
}

// ---------- small HTTP helpers ----------
const remainingMs = (deadline, cap) => Math.max(0, Math.min(cap, deadline - Date.now()));
async function getJson(transport, url, deadline, init = {}) {
  const ms = remainingMs(deadline, RESOLVE_LIMITS.page_timeout_ms);
  if (!ms) throw new Error('verification_timeout');
  const res = await transport(url, {...init, headers: {Accept: 'application/json', ...(init.headers || {})}, redirect: 'error', signal: AbortSignal.timeout(ms)});
  if (!res.ok) throw new Error(`http_${res.status}`);
  return res.json();
}
// Employer pages: https, a DNS name (no IP literal, no internal suffix), default port.
export function safePageUrl(raw) {
  let u; try { u = new URL(String(raw || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return null;
  return u;
}
// Redirects are followed by hand so every hop passes safePageUrl before it is requested.
export async function getPage(transport, url, deadline) {
  let target = safePageUrl(url);
  try {
    for (let hop = 0; target && hop <= 3; hop++) {
      const ms = remainingMs(deadline, RESOLVE_LIMITS.page_timeout_ms);
      if (!ms) return null;
      const res = await transport(target.href, {headers: {Accept: 'text/html,application/xhtml+xml'}, redirect: 'manual', signal: AbortSignal.timeout(ms)});
      if (res.status >= 300 && res.status < 400) { target = safePageUrl(new URL(res.headers?.get?.('location') || '', target).href); continue; }
      if (!res.ok) return null;
      return (await res.text()).slice(0, RESOLVE_LIMITS.page_max_chars);
    }
    return null;
  } catch { return null; }
}

// ---------- Parallel Search (https://docs.parallel.ai/integrations/mcp/search-mcp) ----------
function parseMcpBody(text, contentType) {
  if (String(contentType || '').includes('text/event-stream')) {
    const messages = text.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5).trim()); } catch { return null; } }).filter(Boolean);
    return messages.find(m => 'result' in m || 'error' in m) || messages.at(-1) || null;
  }
  return text ? JSON.parse(text) : null;
}
const URL_RE = /https?:\/\/[^\s"'<>()\]\\`]+/g;
// URLs from a web_search result: the structured results list plus any URL in the text.
export function searchResultUrls(result) {
  const text = (result?.content || []).map(c => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  const urls = [];
  try { for (const r of JSON.parse(text)?.results || []) if (typeof r?.url === 'string') urls.push(r.url); } catch { /* prose result */ }
  for (const m of text.match(URL_RE) || []) urls.push(m.replace(/[.,;:!?]+$/, ''));
  return [...new Set(urls)].slice(0, 50);
}
export function searchRequest(company, domain) {
  const name = displayName(company.canonical_name) || company.canonical_name;
  return {
    objective: `Find the official job board of the employer "${name}"${domain ? ` (${domain})` : ''}: its careers page on Greenhouse, Ashby, Lever, Gem, SmartRecruiters or Workday. Only pages for this exact employer.`,
    search_queries: [`${name} careers job board`, `${name} jobs greenhouse ashby lever rippling`, `${name} myworkdayjobs gem smartrecruiters dover pinpoint`],
  };
}
// One sequential initialize -> initialized -> tools/call web_search exchange within timeoutMs.
export async function parallelSearch({objective, search_queries, session_id}, {transport = defaultTransport, config = parallelConfig(), timeoutMs = RESOLVE_LIMITS.search_timeout_ms} = {}) {
  const deadline = Date.now() + timeoutMs;
  let session = null, id = 0;
  const rpc = async (method, params, notify = false) => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error('parallel_search_timeout');
    const headers = {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    if (session) { headers['Mcp-Session-Id'] = session; headers['MCP-Protocol-Version'] = MCP_PROTOCOL; }
    let res;
    try {
      res = await transport(config.url, {method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(ms),
        body: JSON.stringify(notify ? {jsonrpc: '2.0', method, params} : {jsonrpc: '2.0', id: ++id, method, params})});
    } catch (e) { throw new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'parallel_search_timeout' : 'parallel_search_unreachable'); }
    const sid = res.headers?.get?.('mcp-session-id'); if (sid) session = sid;
    const text = await res.text();
    if (notify) return null;
    if (!res.ok) throw new Error(`parallel_search_http_${res.status}`);
    let message; try { message = parseMcpBody(text, res.headers?.get?.('content-type')); } catch { throw new Error('parallel_search_invalid_response'); }
    if (message?.error) throw new Error('parallel_search_rpc_error');
    return message?.result;
  };
  await rpc('initialize', {protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: {name: 'applygo-resolve-company-ats', version: '1.0'}});
  await rpc('notifications/initialized', {}, true);
  const result = await rpc('tools/call', {name: 'web_search', arguments: {objective, search_queries, session_id}});
  if (result?.isError) throw new Error('parallel_search_tool_error');
  return searchResultUrls(result);
}

// ---------- verification ----------
// fetchAts in listing mode proves the board answers through the same code the sweep uses.
// A Workday board at the 2,000-posting listing cap exists but needs facets before ingestion.
export async function verifyBoard(c, {transport = defaultTransport, deadline = Date.now() + RESOLVE_LIMITS.verify_budget_ms} = {}) {
  let firstWorkdayPage = null;
  const recording = async (url, init) => {
    const res = await transport(url, init);
    if (c.provider === 'workday' && !firstWorkdayPage && res.ok && /\/jobs$/.test(new URL(url).pathname)) { try { firstWorkdayPage = await res.clone().json(); } catch { /* fetchAts reports it */ } }
    return res;
  };
  try {
    // An RSS feed is a recency window: its first pages prove it answers.
    // The board URL rides along: a UKG Pro board's host and a Workforce Now cloud host come from it.
    const postings = await fetchAts({provider_key: c.provider, tenant_key: c.tenant, public_jobs_url: c.board_url || null, query_defaults: {}}, {}, recording, {listing: true, deadline, windowPages: 3});
    return {status: 'verified', posting_count: postings.length, postings};
  } catch (e) {
    const message = String(e?.message || e);
    if (message === 'ats_inventory_truncated' && firstWorkdayPage) {
      const board = workdayBoard(c.tenant);
      const postings = (firstWorkdayPage.jobPostings || []).filter(j => typeof j?.externalPath === 'string').map(j => ({title: j.title, location: j.locationsText, url: board.site + j.externalPath, description: '', raw_payload: j}));
      return {status: 'needs_facets', posting_count: Number(firstWorkdayPage.total) || null, postings};
    }
    if (message === 'ats_http_404') return {status: 'not_found', error: message};
    return {status: 'fetch_failed', error: e?.name === 'TimeoutError' ? 'ats_inventory_timeout' : message.slice(0, 120)};
  }
}

const decode = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').toLowerCase();
const postingText = p => decode([p.title, p.location, p.description, p.raw_payload?.company?.name, p.raw_payload?.company_name, p.raw_payload?.descriptionPlain].filter(Boolean).join(' ')).slice(0, 20000);
// Board-level names the provider publishes for the employer: the Greenhouse board name,
// SmartRecruiters company names, the Workday hiringOrganization of one posting (plus that
// posting's description, since Workday listings carry none), the Dover careers-page name
// (plus its primary domain and logo link as text), the Rippling companyName of one posting
// (plus that posting's company section), the Manatal career-page name (plus its website), the
// ADP MyJobs career-site client name, the Jibe hiring organization of sampled postings, the
// iCIMS portal name (plus, for one company of a shared portal, its position-type label), the
// company a SuccessFactors career site names in its page title ("<name> Jobs"), the company a
// Jobvite site names in its title ("<name> Careers"), the Paylocity board's module title, the
// BambooHR careers site's company name, and the company a JazzHR or Paycor feed names.
async function boardMetadata(c, verification, {transport, deadline}) {
  const names = [], texts = [];
  try {
    if (c.provider === 'greenhouse') {
      const meta = await getJson(transport, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.tenant)}`, deadline);
      if (typeof meta?.name === 'string') names.push(meta.name);
    } else if (c.provider === 'dover') {
      const page = await getJson(transport, doverBoard(c.tenant).page, deadline);
      if (typeof page?.name === 'string') names.push(page.name);
      const text = [page?.primary_domain, page?.careers_page_logo_redirect_url].filter(v => typeof v === 'string').join(' ');
      if (text) texts.push(decode(text));
    } else if (c.provider === 'rippling' && verification.postings.length) {
      const detail = await getJson(transport, `${ripplingBoard(c.tenant).jobs}/${encodeURIComponent(verification.postings[0].external_job_id)}`, deadline);
      if (typeof detail?.companyName === 'string') names.push(detail.companyName);
      const sections = detail?.description && typeof detail.description === 'object' ? detail.description : {};
      if (sections.company) texts.push(decode(sections.company).slice(0, 20000));
    } else if (c.provider === 'manatal') {
      const page = await getJson(transport, manatalBoard(c.tenant).page, deadline);
      if (typeof page?.name === 'string') names.push(page.name);
      if (typeof page?.website === 'string') texts.push(decode(page.website));
    } else if (c.provider === 'adp_recruiting') {
      const board = adpBoard(c.tenant, c.board_url || null);
      if (board.variant === 'myjobs') {
        const site = await getJson(transport, board.site, deadline);
        for (const name of [site?.clientName, site?.name]) if (typeof name === 'string') names.push(name);
      }
    } else if (c.provider === 'jibe') {
      for (const p of verification.postings.slice(0, 20)) if (typeof p.raw_payload?.hiring_organization === 'string') names.push(p.raw_payload.hiring_organization);
    } else if (c.provider === 'icims' && verification.postings.length) {
      const row = verification.postings[0].raw_payload || {};
      for (const name of [row.position_type_label, row.portal_name]) if (typeof name === 'string') names.push(name);
    } else if (c.provider === 'bamboohr') {
      const info = await getJson(transport, bamboohrBoard(c.tenant).company, deadline);
      if (typeof info?.result?.name === 'string') names.push(info.result.name);
    } else if (['successfactors', 'jobvite', 'jazzhr', 'paycor'].includes(c.provider) && verification.postings.length) {
      const name = verification.postings[0].raw_payload?.site_name;
      if (typeof name === 'string') names.push(name);
    } else if (c.provider === 'paylocity' && verification.postings.length) {
      const name = verification.postings[0].raw_payload?.module_title;
      if (typeof name === 'string') names.push(name);
    } else if (c.provider === 'smartrecruiters') {
      for (const p of verification.postings.slice(0, 20)) if (typeof p.raw_payload?.company?.name === 'string') names.push(p.raw_payload.company.name);
    } else if (c.provider === 'workday' && verification.postings.length) {
      const board = workdayBoard(c.tenant), site = new URL(board.site).pathname, path = new URL(verification.postings[0].url).pathname;
      if (path.startsWith(`${site}/job/`)) {
        const detail = await getJson(transport, `${board.api}${path.slice(site.length)}`, deadline);
        if (typeof detail?.hiringOrganization?.name === 'string') names.push(detail.hiringOrganization.name);
        if (detail?.jobPostingInfo?.jobDescription) texts.push(decode(detail.jobPostingInfo.jobDescription).slice(0, 20000));
      }
    }
  } catch { /* metadata is one optional signal */ }
  return {names: [...new Set(names)].slice(0, 5), texts};
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = phrase => new RegExp(`(^|[^a-z0-9])${phrase.split(/\s+/).map(escapeRe).join('\\s+')}([^a-z0-9]|$)`, 'i');
// Does an employer page link this exact board?
export function pageLinksBoard(html, c) {
  const text = String(html || '').toLowerCase().replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const t = escapeRe(String(c.tenant).toLowerCase()), end = '(?=$|[^a-z0-9_-])';
  const patterns = {
    greenhouse: [`(?:boards|job-boards)\\.greenhouse\\.io/(?:embed/job_board(?:/js)?\\?for=)?${t}${end}`, `boards-api\\.greenhouse\\.io/v1/boards/${t}${end}`],
    ashby: [`jobs\\.ashbyhq\\.com/${t}${end}`, `api\\.ashbyhq\\.com/posting-api/job-board/${t}${end}`],
    lever: [`jobs\\.lever\\.co/${t}${end}`],
    gem: [`jobs\\.gem\\.com/${t}${end}`],
    smartrecruiters: [`(?:jobs|careers)\\.smartrecruiters\\.com/${t}${end}`],
    rippling: [`ats\\.rippling\\.com/(?:[a-z]{2}-[a-z]{2}/)?${t}/jobs${end}`, `ats\\.rippling\\.com/api/v2/board/${t}${end}`],
    pinpoint: [`${t}\\.pinpointhq\\.com${end}`],
    manatal: [`careers-page\\.com/${t}${end}`, `careers-page\\.com/api/v1\\.0/c/${t}${end}`],
    jibe: [`//${t}(?=$|[/"'?#<\\s])`],
    dover: [`app\\.dover\\.(?:io|com)/(?:[a-z0-9_-]+/)?careers/${t}${end}`, `app\\.dover\\.io/api/v1/careers-page/${t}${end}`],
    workable: [`apply\\.workable\\.com/${t}${end}`, `//${t}\\.workable\\.com${end}`],
    jobvite: [`jobs\\.jobvite\\.com/(?:careers/)?${t}${end}`],
    paylocity: [`recruiting\\.paylocity\\.com/recruiting/jobs/(?:all|list)/${t}${end}`],
    paycom: [`paycomonline\\.net/v4/ats/web\\.php/(?:portal/${t}|jobs\\?[^"'<>\\s]*clientkey=${t})${end}`],
    bamboohr: [`//${t}\\.bamboohr\\.com${end}`],
    jazzhr: [`//${t}\\.applytojob\\.com${end}`, `app\\.jazz\\.co/(?:widgets/basic/create|feeds/export/jobs)/${t}${end}`],
    paycor: [`(?:recruitingbypaycor\\.com|newton\\.newtonsoftware\\.com)/career/[a-z]+\\.action\\?[^"'<>\\s]*clientid=${t}${end}`],
  };
  // ADP: a MyJobs domain, or a Workforce Now recruitment page carrying the board's cid.
  if (c.provider === 'adp_recruiting') {
    const wfn = /^wfn:([0-9a-f-]{36})/.exec(String(c.tenant).toLowerCase());
    return wfn ? new RegExp(`workforcenow(?:\\.cloud)?\\.adp\\.com/mascsr/default/mdf/recruitment/recruitment\\.html\\?[^"'<>\\s]*cid=${wfn[1]}${end}`).test(text)
      : new RegExp(`myjobs\\.adp\\.com/${t}${end}`).test(text);
  }
  // iCIMS: a link to the portal, and for one company of a shared portal, its filtered search.
  if (c.provider === 'icims') {
    let board; try { board = icimsBoard(c.tenant); } catch { return false; }
    const host = `(?:https?:)?//${escapeRe(board.host)}`;
    return board.position_type ? new RegExp(`${host}/jobs/search\\?[^"'<>\\s]*searchpositiontype=${board.position_type}${end}`).test(text)
      : new RegExp(`${host}(?=$|[/"'?#<\\s])`).test(text);
  }
  // SuccessFactors: a link to the career site's host, and for a brand site, to its brand path.
  if (c.provider === 'successfactors') {
    let board; try { board = successfactorsTenant(c.tenant); } catch { return false; }
    return new RegExp(`(?:https?:)?//${escapeRe(board.host)}${board.brand ? `/${escapeRe(board.brand.toLowerCase())}` : ''}(?=$|[/"'?#<\\s])`).test(text);
  }
  // UKG Pro: /<alias>/JobBoard/<board id> on any UKG recruiting host.
  if (c.provider === 'ukg_pro') {
    const m = /^([a-z0-9]+)\/([0-9a-f-]{36})$/.exec(String(c.tenant).toLowerCase());
    return !!m && new RegExp(`(?:recruiting2?\\.ultipro\\.com|[a-z0-9-]+\\.rec\\.pro\\.ukg\\.net)/${m[1]}/jobboard/${m[2]}${end}`).test(text);
  }
  if (c.provider === 'workday') {
    const m = /^([^.]+)\.(wd\d+)\/(.+)$/.exec(String(c.tenant).toLowerCase());
    return !!m && new RegExp(`${escapeRe(m[1])}\\.${m[2]}\\.myworkdayjobs\\.com/(?:[a-z]{2}-[a-z]{2}/)?${escapeRe(m[3])}${end}`).test(text);
  }
  return (patterns[c.provider] || []).some(p => new RegExp(p).test(text));
}

// A board name names the employer when it contains the employer's name and that name does not run
// on into a longer one: "Northwind Robotics_United States" and "Northwind Robotics, Inc." name
// Northwind Robotics, but "Emerson College" does not name Emerson and "Google Operations Center"
// does not name Google. Only a generic word ("Inc", "Careers", "US") may follow after a space.
export function namesEmployer(boardName, display) {
  const re = new RegExp(`(^|[^a-z0-9])${display.split(/\s+/).map(escapeRe).join('\\s+')}(?:\\s+([a-z0-9]+))?(?![a-z0-9])`, 'gi');
  for (const m of String(boardName).matchAll(re)) if (!m[2] || TENANT_SUFFIX.has(m[2].toLowerCase())) return true;
  return false;
}

// The identity rule. A live board is accepted for an employer only when it is plausibly that
// employer's own (single-employer) board AND something beyond a name resemblance ties it to
// the employer. Name similarity alone never passes: ClearML must not become greenhouse:clear.
export function assessIdentity({company, domain, candidate, postings = [], metadataNames = [], metadataTexts = [], careersLinked = false}) {
  const display = displayName(company.canonical_name);
  const key = nameKey(company.canonical_name);
  const employerKeys = new Set([key, compact(display), domain?.label].filter(k => k && k.length >= 3));
  // A self-hosted feed's tenant is its host: compare the host's registrable name, and a host on
  // the employer's own domain is the employer's board.
  const site = SELF_HOSTED_PROVIDERS.includes(candidate.provider) ? employerDomain(`https://${String(candidate.tenant).split('/')[0]}`) : null;
  const ownDomain = !!(site && domain && site.domain === domain.domain);
  const rawTenant = candidate.provider === 'workday' ? String(candidate.tenant).split('.')[0] : site ? site.label : String(candidate.tenant);
  const tenantKeys = [compact(rawTenant), dropTrailing(tokens(rawTenant), TENANT_SUFFIX).join('')];
  const exactTenant = tenantKeys.some(k => employerKeys.has(k));
  const namePattern = compact(display).length >= 4 ? phraseRe(display) : null;
  const metadataMatch = metadataNames.some(n => (key.length >= 3 && nameKey(n) === key) || (namePattern && namesEmployer(String(n), display)));
  const corpus = [...postings.slice(0, RESOLVE_LIMITS.corpus_postings).map(postingText), ...metadataTexts];
  const domainHits = domain ? corpus.filter(t => t.includes(domain.domain)).length : 0;
  const nameHits = namePattern ? corpus.filter(t => namePattern.test(t)).length : 0;
  const share = n => corpus.length ? Math.round((n / corpus.length) * 100) / 100 : 0;
  const recorded = candidate.origin === 'recorded_source' || candidate.recorded_source === true;
  const singleEmployer = ownDomain || exactTenant || metadataMatch || share(domainHits) >= 0.5 || (corpus.length >= 2 && share(nameHits) >= 0.5);
  const evidence = [];
  if (careersLinked) evidence.push('employer_careers_page_links_board');
  if (ownDomain) evidence.push('board_on_employer_domain');
  if (metadataMatch) evidence.push('board_metadata_names_employer');
  if (domainHits) evidence.push('postings_cite_employer_domain');
  if (nameHits && exactTenant) evidence.push('postings_name_employer_and_tenant_matches');
  if (recorded && exactTenant) evidence.push('recorded_source_and_tenant_matches');
  const accepted = singleEmployer && evidence.length > 0;
  const reasons = accepted ? [] : [
    ...(!singleEmployer ? ['possible_shared_or_other_employer_board'] : []),
    ...(!evidence.length ? ['no_employer_identity_evidence'] : []),
  ];
  return {accepted, evidence, reasons, signals: {
    exact_tenant: exactTenant, board_metadata_names: metadataNames, board_metadata_match: metadataMatch,
    careers_page_links_board: careersLinked, board_on_employer_domain: ownDomain, postings_sampled: corpus.length, domain: domain?.domain || null,
    domain_mentions: domainHits, domain_share: share(domainHits), name_mentions: nameHits, name_share: share(nameHits), recorded_source: recorded,
  }};
}

// Employer careers pages, fetched at most once per company and only when needed.
function careersPages(company, transport, deadline) {
  let pending = null;
  return () => pending ??= (async () => {
    const site = safePageUrl(company.website);
    if (!site || ATS_HOST.test(site.hostname) || NOT_EMPLOYER_HOST.test(site.hostname)) return [];
    const urls = [...new Set([site.href, `${site.origin}/careers`])];
    return (await Promise.all(urls.map(u => getPage(transport, u, deadline)))).filter(Boolean);
  })();
}

async function evaluateCandidate(c, ctx) {
  const out = {url: c.url, origin: c.origin, provider: c.provider || null, tenant: c.tenant || null, board_url: c.board_url || null, ...(c.source_id ? {source_id: c.source_id} : {})};
  if (!c.supported) return {...out, status: c.status};
  const deadline = Math.min(ctx.deadline, Date.now() + RESOLVE_LIMITS.verify_budget_ms);
  const v = await verifyBoard(c, {transport: ctx.transport, deadline});
  if (v.status !== 'verified' && v.status !== 'needs_facets') return {...out, status: v.status, error: v.error};
  const meta = await boardMetadata(c, v, {transport: ctx.transport, deadline});
  const base = {company: ctx.company, domain: ctx.domain, candidate: c, postings: v.postings, metadataNames: meta.names, metadataTexts: meta.texts};
  let identity = assessIdentity(base);
  if (!identity.accepted) {
    const pages = await ctx.pages();
    if (pages.some(p => pageLinksBoard(p, c))) identity = assessIdentity({...base, careersLinked: true});
  }
  const flags = [...(v.posting_count === 0 ? ['zero_postings'] : []), ...(v.status === 'needs_facets' ? ['workday_listing_cap'] : [])];
  const status = !identity.accepted ? 'identity_rejected' : v.status === 'needs_facets' ? 'needs_facets' : 'verified';
  return {...out, status, posting_count: v.posting_count, flags, identity};
}

// Resolve one company: returns the evaluation the dry run reports and the write path persists.
export async function resolveCompany({company, sources, candidateUrls = [], useSearch = true, requestId = '', transport = defaultTransport, config = parallelConfig(), deadline = Date.now() + 45000}) {
  const domain = employerDomain(company.website);
  const companyView = {id: company.id, name: company.canonical_name, website: company.website || null, domain: domain?.domain || null};
  const activeApi = sources.filter(s => s.active && s.retrieval_mode === 'public_api');
  if (activeApi.length) return {company: companyView, verified: false, outcome: 'already_public_api', existing_source_ids: activeApi.map(s => s.id), candidates: [], search: {used: false}, reasons: ['company_already_has_public_api_source']};
  const seen = new Map();
  const add = c => {
    if (!c) return;
    const k = c.supported ? boardKey(c.provider, c.tenant) : `${c.origin}:${c.url}`;
    const prior = seen.get(k);
    if (prior) { if (c.origin === 'recorded_source') Object.assign(prior, {recorded_source: true, source_id: prior.source_id || c.source_id}); return; }
    seen.set(k, {...c});
  };
  for (const url of candidateUrls) add(candidateFromUrl(url, 'input'));
  for (const s of sources.filter(s => s.active && s.retrieval_mode !== 'public_api')) add(sourceCandidate(s));
  const ctx = {company, domain, transport, deadline, pages: careersPages(company, transport, deadline)};
  const evaluated = [];
  let selected = null;
  const work = async list => {
    let checked = 0;
    for (const c of list) {
      if (selected) break;
      if (c.supported && checked >= RESOLVE_LIMITS.verified_candidates) { evaluated.push({url: c.url, origin: c.origin, provider: c.provider, tenant: c.tenant, status: 'not_checked_limit'}); continue; }
      if (c.supported && Date.now() >= deadline) { evaluated.push({url: c.url, origin: c.origin, provider: c.provider, tenant: c.tenant, status: 'not_checked_budget'}); continue; }
      if (c.supported) checked++;
      const r = await evaluateCandidate(c, ctx);
      evaluated.push(r);
      if (r.status === 'verified') selected = r;
    }
  };
  await work([...seen.values()]);
  const search = {used: false};
  if (!selected && useSearch && Date.now() < deadline) {
    const req = searchRequest(company, domain?.domain);
    const t0 = Date.now();
    Object.assign(search, {used: true, provider: SEARCH_PROVIDER, queries: req.search_queries});
    try {
      const urls = await parallelSearch({...req, session_id: `applygo-ats-${String(requestId || company.id).replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 80)}`}, {transport, config, timeoutMs: Math.min(RESOLVE_LIMITS.search_timeout_ms, deadline - Date.now())});
      const fresh = [];
      for (const url of urls) {
        const c = candidateFromUrl(url, 'search');
        if (!c.supported) continue;
        const k = boardKey(c.provider, c.tenant);
        if (seen.has(k) || fresh.some(f => boardKey(f.provider, f.tenant) === k)) continue;
        fresh.push(c);
      }
      Object.assign(search, {ok: true, result_urls: urls.length, board_candidates: fresh.length, ms: Date.now() - t0});
      await work(fresh.slice(0, RESOLVE_LIMITS.search_candidates));
    } catch (e) {
      // Graceful degradation: the non-search candidates above already ran; report and stop.
      Object.assign(search, {ok: false, error: String(e?.message || e).slice(0, 80), ms: Date.now() - t0, degraded: true});
    }
  }
  const reasons = selected ? [] : [...new Set(evaluated.flatMap(r => r.status === 'identity_rejected' ? r.identity.reasons.map(x => `${r.provider}:${r.tenant}:${x}`) : r.status === 'verified' ? [] : [`${r.provider || 'unknown'}${r.tenant ? `:${r.tenant}` : ''}:${r.status}`]))];
  if (!selected && !evaluated.length) reasons.push(useSearch ? 'no_candidate_board_found' : 'no_candidate_board_urls');
  if (search.used && search.ok === false) reasons.push(`search_unavailable:${search.error}`);
  return {company: companyView, verified: !!selected, outcome: selected ? 'verified' : evaluated.some(r => r.status === 'needs_facets') ? 'needs_facets' : 'unverified', selected, candidates: evaluated, search, ...(search.used ? {search_provider: SEARCH_PROVIDER} : {}), reasons};
}

// ---------- persistence planning (pure) ----------
// sources: every company_job_source row of the company; owner: another company's active
// public_api row for the same board, if any.
export function planPromotion({sources, selected, owner}) {
  if (owner) return {action: 'board_owned_by_other_company', owner_company_id: owner.company_id, owner_source_id: owner.id};
  const key = boardKey(selected.provider, selected.tenant);
  const same = sources.find(s => s.provider_key === selected.provider && String(s.tenant_key).toLowerCase() === String(selected.tenant).toLowerCase());
  if (same?.active && same.retrieval_mode === 'public_api') return {action: 'already_public_api', source_id: same.id};
  const otherApi = sources.find(s => s !== same && s.active && s.retrieval_mode === 'public_api');
  if (otherApi) return {action: 'conflicts_with_active_public_api', conflicting_source_id: otherApi.id};
  const demote = sources.filter(s => s !== same && s.active && s.retrieval_mode !== 'public_api' && sourceBoardKey(s) === key);
  return {action: same ? 'converted_in_place' : 'created', tenant_key: same ? same.tenant_key : selected.tenant, converted_source_id: same?.id || null, demote};
}
const readSources = (db, companyId, lock = false) => lock
  ? db`select id::text,company_id::text,provider_key,tenant_key,public_jobs_url,retrieval_mode,active,priority,last_error,discovery_method from career.company_job_source where company_id=${companyId}::uuid order by created_at,id for update`
  : db`select id::text,company_id::text,provider_key,tenant_key,public_jobs_url,retrieval_mode,active,priority,last_error,discovery_method from career.company_job_source where company_id=${companyId}::uuid order by created_at,id`;
const readOwner = async (db, companyId, s) => (await db`select s.id::text,s.company_id::text from career.company_job_source s where s.active and s.retrieval_mode='public_api' and s.provider_key=${s.provider} and lower(s.tenant_key)=lower(${s.tenant}) and s.company_id<>${companyId}::uuid order by s.created_at limit 1`)[0] || null;
export const issueFingerprint = (personId, companyId) => `ats_resolution:${personId}:${companyId}`;

async function loadCompany(db, personId, input) {
  const [company] = input.company_id
    ? await db`select c.id::text,c.canonical_name,c.normalized_name,c.website,exists(select 1 from career.person_company_watch w where w.person_id=${personId} and w.company_id=c.id and w.active) as watched from career.company c where c.id=${input.company_id}::uuid`
    : await db`select c.id::text,c.canonical_name,c.normalized_name,c.website,exists(select 1 from career.person_company_watch w where w.person_id=${personId} and w.company_id=c.id and w.active) as watched from career.company c where c.normalized_name=${input.company} limit 1`;
  if (!company) fail('company_not_found', 404, {action: 'Add the company first with upsert_company_watch, then pass its company_id. Nothing was written.'});
  if (!company.watched) fail('company_not_watched', 409, {company_id: company.id, action: 'This person does not actively watch the company. Add or reactivate the watch with upsert_company_watch first. Nothing was written.'});
  return company;
}
const plannedAction = (plan, dry) => dry ? ({converted_in_place: 'would_convert_in_place', created: 'would_create'})[plan.action] || plan.action : plan.action;
function view(evaluation, plan, dry) {
  const s = evaluation.selected;
  return {contract: ATS_RESOLVE_CONTRACT, dry_run: dry, company: evaluation.company, verified: evaluation.verified, outcome: evaluation.outcome,
    action: evaluation.verified ? plannedAction(plan, dry) : evaluation.outcome === 'already_public_api' ? 'already_public_api' : 'none',
    ...(s ? {provider: s.provider, tenant: plan?.tenant_key || s.tenant, board_url: s.board_url, posting_count: s.posting_count, flags: s.flags, identity_evidence: s.identity.evidence} : {}),
    ...(plan?.demote?.length ? {[dry ? 'would_deactivate_source_ids' : 'deactivated_source_ids']: plan.demote.map(x => x.id)} : {}),
    ...(plan && !['converted_in_place', 'created'].includes(plan.action) ? {plan: {...plan, demote: undefined}} : {}),
    candidates: evaluation.candidates, search: evaluation.search, ...(evaluation.search_provider ? {search_provider: evaluation.search_provider} : {}),
    reasons: evaluation.reasons, ...(evaluation.existing_source_ids ? {existing_source_ids: evaluation.existing_source_ids} : {}),
    next_step: evaluation.verified ? (dry ? 'Call again without dry_run to save the source.' : 'The next Job Search Funnel sweep ingests this source; check its hydration result.')
      : evaluation.outcome === 'needs_facets' ? 'Board exceeds the Workday 2,000-posting listing cap: configure query_defaults.applied_facets (scripts/operator/workday-facets.mjs) and save it manually.'
      : evaluation.outcome === 'already_public_api' ? 'Nothing to do.' : 'Investigate by hand per playbooks/discovery/ats-investigation.md and record the attempt.'};
}

// Network work for resolve_company_ats, outside any transaction. Reads only.
export async function prepareResolveCompany(db, a, deps = {}) {
  const input = normalizeResolveInput(a);
  const company = await loadCompany(db, a.person_id, input);
  const sources = await readSources(db, company.id);
  const evaluation = await resolveCompany({company, sources, candidateUrls: input.candidate_urls, useSearch: input.use_search, requestId: a.request_id, ...deps});
  const plan = evaluation.verified ? planPromotion({sources, selected: evaluation.selected, owner: await readOwner(db, company.id, evaluation.selected)}) : null;
  return {input, company, evaluation, plan, preview: view(evaluation, plan, true)};
}

// Writes for one verified company inside the caller's transaction. Re-reads and re-plans under
// row locks, then reuses the named controls (upsert_company_job_source, record_worker_issue_attempt).
export async function persistResolution(tx, personId, evaluation, {runControl, requestId, now = () => new Date()}) {
  if (!evaluation.verified) return {result: view(evaluation, null, false), wrote: false};
  const companyId = evaluation.company.id, s = evaluation.selected, at = now().toISOString();
  const sources = await readSources(tx, companyId, true);
  const plan = planPromotion({sources, selected: s, owner: await readOwner(tx, companyId, s)});
  const result = view(evaluation, plan, false);
  if (!['converted_in_place', 'created', 'already_public_api'].includes(plan.action)) return {result, wrote: false};
  if (plan.action !== 'already_public_api') {
    const saved = await runControl(tx, {action: 'upsert_company_job_source', company_id: companyId, provider_key: s.provider, tenant_key: plan.tenant_key,
      public_jobs_url: s.board_url, discovery_method: 'resolve_company_ats', active: true, priority: 50, last_verified_at: at, retrieval_mode: 'public_api',
      metadata: {ats_resolution: {contract: ATS_RESOLVE_CONTRACT, verified_at: at, request_id: requestId, origin: s.origin, posting_count: s.posting_count, flags: s.flags,
        identity_evidence: s.identity.evidence, ...(evaluation.search_provider && s.origin === 'search' ? {search_provider: evaluation.search_provider} : {}),
        ...(plan.converted_source_id ? {converted_from_retrieval_mode: sources.find(x => x.id === plan.converted_source_id)?.retrieval_mode} : {})}}});
    result.source = saved.source;
    for (const old of plan.demote) {
      await runControl(tx, {action: 'upsert_company_job_source', company_id: companyId, provider_key: old.provider_key, tenant_key: old.tenant_key, active: false,
        retrieval_mode: old.retrieval_mode, priority: 0, last_error: old.last_error || undefined,
        metadata: {superseded: {by_source_id: saved.source.id, at, contract: ATS_RESOLVE_CONTRACT, reason: 'same_board_promoted_to_public_api'}}});
    }
  } else result.source_id = plan.source_id;
  const fingerprint = issueFingerprint(personId, companyId);
  const [issue] = await tx`select status from career.worker_issue where fingerprint=${fingerprint}`;
  if (issue && ['open', 'in_progress', 'blocked'].includes(issue.status)) {
    await runControl(tx, {action: 'record_worker_issue_attempt', fingerprint, worker_key: 'resolve_company_ats', outcome: 'resolved',
      notes: `Verified ${s.provider}:${plan.tenant_key || s.tenant} live (${s.posting_count ?? 'unknown'} postings) with employer identity evidence: ${s.identity.evidence.join(', ')}.`,
      evidence: {contract: ATS_RESOLVE_CONTRACT, board_url: s.board_url, origin: s.origin, posting_count: s.posting_count, identity: s.identity.signals, ...(evaluation.search_provider ? {search_provider: evaluation.search_provider} : {})},
      resolution: {method: 'resolve_company_ats', source_id: result.source?.id || plan.source_id, provider: s.provider, tenant: plan.tenant_key || s.tenant}});
    result.issue = {fingerprint, previous_status: issue.status, status: 'resolved'};
  }
  return {result, wrote: true};
}

// ---------- backfill: promote_known_ats_boards ----------
const SUPPORTED_URL_RE = '(greenhouse\\.io|ashbyhq\\.com|lever\\.co|gem\\.com|smartrecruiters\\.com|myworkdayjobs\\.com|app\\.dover\\.(io|com)|ats\\.rippling\\.com|pinpointhq\\.com|careers-page\\.com|myjobs\\.adp\\.com/|workforcenow(\\.cloud)?\\.adp\\.com/mascsr/|ultipro\\.com/[^/]+/jobboard/|rec\\.pro\\.ukg\\.net/[^/]+/jobboard/|[a-z0-9-]+\\.icims\\.com(/|$)|/wp-json/wp/v2/|/feed/?\\?([^#]*&)?post_type=)';
async function pooled(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}
export async function preparePromoteKnown(db, a, deps = {}) {
  const input = normalizePromoteInput(a);
  const p = a.person_id;
  // One scope, written out twice (count and page) so each statement stays a single flat query.
  const [{total}] = await db`select count(*)::int as total from career.person_company_watch w join career.company c on c.id=w.company_id
   where w.person_id=${p} and w.active and c.active
    and exists(select 1 from career.company_job_source s where s.company_id=c.id and s.active and s.retrieval_mode<>'public_api' and s.public_jobs_url ~* ${SUPPORTED_URL_RE})
    and not exists(select 1 from career.company_job_source s where s.company_id=c.id and s.active and s.retrieval_mode='public_api')`;
  const companies = await db`select c.id::text,c.canonical_name,c.normalized_name,c.website from career.person_company_watch w join career.company c on c.id=w.company_id
   where w.person_id=${p} and w.active and c.active
    and exists(select 1 from career.company_job_source s where s.company_id=c.id and s.active and s.retrieval_mode<>'public_api' and s.public_jobs_url ~* ${SUPPORTED_URL_RE})
    and not exists(select 1 from career.company_job_source s where s.company_id=c.id and s.active and s.retrieval_mode='public_api')
   order by c.canonical_name,c.id limit ${input.limit} offset ${input.offset}`;
  const ids = companies.map(c => c.id);
  const allSources = ids.length ? await db`select id::text,company_id::text,provider_key,tenant_key,public_jobs_url,retrieval_mode,active,priority,last_error,discovery_method from career.company_job_source where company_id=any(${ids}::uuid[]) order by created_at,id` : [];
  const batchDeadline = Date.now() + RESOLVE_LIMITS.batch_budget_ms;
  const items = await pooled(companies, RESOLVE_LIMITS.batch_concurrency, async company => {
    const sources = allSources.filter(s => s.company_id === company.id);
    if (Date.now() >= batchDeadline) return {company, sources, evaluation: null};
    const evaluation = await resolveCompany({company, sources, useSearch: false, ...deps, deadline: Math.min(batchDeadline, Date.now() + RESOLVE_LIMITS.verify_budget_ms + 10000)});
    const plan = evaluation.verified ? planPromotion({sources, selected: evaluation.selected, owner: await readOwner(db, company.id, evaluation.selected)}) : null;
    return {company, sources, evaluation, plan};
  });
  return {input, total, items};
}
const compactItem = (company, r) => r ? {company_id: company.id, name: company.canonical_name, action: r.action, outcome: r.outcome, provider: r.provider || null, tenant: r.tenant || null,
  posting_count: r.posting_count ?? null, flags: r.flags || [], identity_evidence: r.identity_evidence || [], reasons: r.reasons,
  ...(r.source ? {source_id: r.source.id} : {}), ...(r.deactivated_source_ids ? {deactivated_source_ids: r.deactivated_source_ids} : {}), ...(r.would_deactivate_source_ids ? {would_deactivate_source_ids: r.would_deactivate_source_ids} : {}), ...(r.issue ? {issue: r.issue} : {}),
  candidates: r.candidates.map(c => ({url: c.url, provider: c.provider, tenant: c.tenant, status: c.status, posting_count: c.posting_count ?? null, ...(c.error ? {error: c.error} : {})}))}
  : {company_id: company.id, name: company.canonical_name, action: 'not_attempted_budget', reasons: ['batch_time_budget_exhausted']};
export function promoteSummary(prepared, results, dry) {
  const companies = prepared.items.map((it, i) => compactItem(it.company, results[i]));
  const counts = {};
  for (const c of companies) counts[c.action] = (counts[c.action] || 0) + 1;
  const attempted = companies.filter(c => c.action !== 'not_attempted_budget').length;
  const promoted = companies.filter(c => ['created', 'converted_in_place'].includes(c.action)).length;
  const nextOffset = prepared.input.offset + attempted - (dry ? 0 : promoted);
  return {contract: ATS_RESOLVE_CONTRACT, dry_run: dry, total_candidates: prepared.total, offset: prepared.input.offset, limit: prepared.input.limit, attempted, counts,
    next_offset: nextOffset, more: nextOffset < prepared.total - (dry ? 0 : promoted), companies,
    next_step: dry ? 'Review would_* rows, then call again with dry_run=false (owner-approved) to save them.' : 'Promoted sources are ingested by the next sweep; unverified companies stay with the ATS Resolution lane.'};
}
export const promoteDryRun = prepared => promoteSummary(prepared, prepared.items.map(it => it.evaluation ? view(it.evaluation, it.plan, true) : null), true);
export async function persistPromoteKnown(tx, personId, prepared, deps) {
  const results = [];
  for (const it of prepared.items) results.push(it.evaluation ? (await persistResolution(tx, personId, it.evaluation, deps)).result : null);
  return promoteSummary(prepared, results, false);
}
