// Lead-email parser for "These jobs are for ApplyGo" messages (#1339).
// Pure and deterministic: text in, company leads out. No network, no database.
//
// Research lanes write these emails by hand, so the prose format drifts. The
// parser accepts the shapes seen so far (bold company headers with bullet
// fields, numbered one-line entries, "Company:" blocks separated by ---, and
// the daily digest of direct job URLs). A lane can instead embed one fenced
// machine-readable block (```applygo-leads ... ```), documented in
// docs/automation/discovery-lanes.md; when present and valid it wins.
//
// Provider and tenant always come from URLs, never from a claimed ATS name:
// "ATS: Ashby" with no board URL stays unresolved for the ATS Resolution lane.
import {wordpressBoard} from './agency-feeds.mjs';
import {adpBoard, adpMyJobsUrl, adpWfnUrl, ADP_WFN_DEFAULT_CCID, ukgBoard, ukgUrl, jibeBoard} from './hr-suite-boards.mjs';
import {icimsBoard, icimsUrl, icimsJobUrl} from './icims-boards.mjs';
import {successfactorsTenant, successfactorsUrl} from './successfactors-boards.mjs';
import {workableBoard, workableUrl, workableJobUrl, jobviteBoard, jobviteUrl, jobviteJobUrl, paylocityBoard, paylocityUrl, paycomBoard, paycomUrl, paycomJobUrl} from './hosted-boards.mjs';
import {bamboohrBoard, bamboohrUrl, bamboohrJobUrl, jazzhrBoard, jazzhrUrl, jazzhrJobUrl, paycorBoard, paycorUrl, paycorJobUrl} from './small-employer-boards.mjs';

export const LEAD_EMAIL_CONTRACT = 'lead_email_parse_v1';
export const LEAD_BLOCK_SCHEMA = 'applygo_leads_v1';
// The providers applygo-mcp reads through a public API (ats-fetch.mjs `providers`).
export const SUPPORTED_PROVIDERS = ['adp_recruiting', 'ashby', 'bamboohr', 'dayforce', 'dover', 'gem', 'greenhouse', 'icims', 'jazzhr', 'jibe', 'jobvite', 'lever', 'manatal', 'paycom', 'paycor', 'paylocity', 'pinpoint', 'rippling', 'smartrecruiters', 'successfactors', 'ukg_pro', 'wordpress_jobs', 'wordpress_rss', 'workable', 'workday'];
// Boards on the employer's own website: any host can serve one, so a lead naming one never
// creates a source by itself; resolve_company_ats must tie the host to the employer first.
// A Jibe or SuccessFactors career site is the employer's careers domain, so it is self-hosted in
// this sense.
export const SELF_HOSTED_PROVIDERS = ['jibe', 'successfactors', 'wordpress_jobs', 'wordpress_rss'];
export const MAX_COMPANIES = 40;
export const MAX_JOBS = 100;

const clip = (value, max) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text.length > max ? text.slice(0, max).trim() : text;
};
const TENANT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const tenantOk = value => typeof value === 'string' && TENANT.test(value) && !/^(embed|v0|v1|api|jobs|job|apply)$/i.test(value);

// Recognized hosts that ApplyGo cannot read through a public API. They resolve to
// "unknown" with the provider named in ats_claim so the resolution lane has a lead.
const UNSUPPORTED_HOSTS = [
  [/(^|\.)breezy\.hr$/, 'breezy'],
  [/(^|\.)recruitee\.com$/, 'recruitee'],
  [/(^|\.)teamtailor\.com$/, 'teamtailor'],
  // Paycor's HR suite; only Paycor Recruiting career pages (recruitingbypaycor.com) are read.
  [/(^|\.)paycor\.com$/, 'paycor'],
  [/(^|\.)trinethire\.com$/, 'trinet'],
  [/(^|\.)oraclecloud\.com$/, 'oracle'],
  // Legacy SuccessFactors career portals (career<N>.successfactors.com/career?company=...) render
  // their listing in the browser; only Career Site Builder sites on the employer's domain are read.
  [/(^|\.)successfactors\.(com|eu)$/, 'successfactors'],
  [/(^|\.)eightfold\.ai$/, 'eightfold'],
  [/(^|\.)ycombinator\.com$/, 'ycombinator'],
  [/(^|\.)wellfound\.com$/, 'wellfound'],
  // Regional Greenhouse and Lever boards are served by APIs other than the ones applygo-mcp calls.
  [/^(boards|job-boards)\.eu\.greenhouse\.io$/, 'greenhouse_eu'],
  [/^jobs\.eu\.lever\.co$/, 'lever_eu'],
];
// Provider names a lane may write in an "ATS:" line without a URL.
const CLAIMS = [
  ['ashby', /\bashby/i], ['greenhouse', /\bgreen\s?house\b/i], ['lever', /\blever\b/i], ['gem', /\bgem\b/i],
  ['smartrecruiters', /\bsmart\s?recruiters\b/i], ['workday', /\bworkday\b/i],
  ['rippling', /\brippling\b/i], ['dover', /\bdover\b/i], ['workable', /\bworkable\b/i], ['bamboohr', /\bbamboo\s?hr\b/i],
  ['icims', /\bicims\b/i], ['jobvite', /\bjobvite\b/i], ['teamtailor', /\bteamtailor\b/i], ['trinet', /\btri\s?net\b/i],
  ['adp_recruiting', /\badp\b/i], ['ukg_pro', /\b(?:ukg|ultipro)\b/i], ['jibe', /\bjibe\b/i], ['successfactors', /\bsuccess\s?factors\b/i],
  ['paylocity', /\bpaylocity\b/i], ['paycom', /\bpaycom\b/i], ['jazzhr', /\bjazz\s?hr\b/i], ['paycor', /\bpaycor\b/i], ['custom', /\bcustom\b/i],
];

// Classify one URL. Returns null for a URL that is not on a known ATS host.
// A supported board is {provider, tenant, kind:'board', board_url}; a supported job
// adds kind:'job', url and external_job_id. Unsupported hosts return {provider, supported:false}.
export function detectAts(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean).map(p => { try { return decodeURIComponent(p); } catch { return p; } });
  for (const [re, provider] of UNSUPPORTED_HOSTS) if (re.test(host)) return {provider, supported: false, url: u.href};
  const out = (provider, tenant, jobId = null, jobUrl = null) => {
    if (!tenantOk(tenant)) return null;
    const board = boardUrl(provider, tenant);
    if (!board) return null;
    return jobId ? {provider, tenant, supported: true, kind: 'job', board_url: board, url: jobUrl || u.href, external_job_id: jobId}
      : {provider, tenant, supported: true, kind: 'board', board_url: board};
  };
  // Dayforce public boards require BOTH the namespace and exact career-site code.
  // The tenant-wide JobFeeds can include multiple sites with mirrored requisitions.
  if (host === 'jobs.dayforcehcm.com') {
    const rest = /^[a-z]{2}-[A-Za-z]{2}$/.test(parts[0] || '') ? parts.slice(1) : null;
    const namespace = rest?.[0], site = rest?.[1], jobId = rest?.[2] === 'jobs' ? rest[3] : null;
    if (u.protocol !== 'https:' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(namespace || '') || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(site || '') || (rest.length > 2 && (!/^[1-9]\d{0,14}$/.test(jobId || '') || rest.length !== 4))) return {provider:'dayforce', supported:false, url:u.href};
    const tenant = `${namespace.toLowerCase()}/${site}`, board_url = `https://jobs.dayforcehcm.com/en-US/${namespace.toLowerCase()}/${site}`;
    return jobId ? {provider:'dayforce', tenant, supported:true, kind:'job', board_url, url:u.href, external_job_id:jobId}
      : {provider:'dayforce', tenant, supported:true, kind:'board', board_url};
  }
  // ADP MyJobs boards (myjobs.adp.com/<domain>/cx[/job-details?reqId=<n>]) and Workforce Now
  // recruitment pages (workforcenow[.cloud].adp.com/.../recruitment.html?cid=<guid>[&ccId=][&jobId=]).
  // Other ADP shapes (the RTI portal on recruiting.adp.com) have no public listing API.
  if (host === 'myjobs.adp.com' || /^workforcenow(?:\.cloud)?\.adp\.com$/.test(host)) {
    const my = adpMyJobsUrl(u.href), wfn = my ? null : adpWfnUrl(u.href);
    let board = null;
    try { board = my ? adpBoard(my.domain) : wfn ? adpBoard(`wfn:${wfn.cid}${wfn.ccid === ADP_WFN_DEFAULT_CCID ? '' : `/${wfn.ccid}`}`, u.href) : null; } catch { board = null; }
    if (!board) return {provider: 'adp_recruiting', supported: false, url: u.href};
    const jobId = my ? my.req_id : wfn.job_id;
    const jobUrl = !jobId ? null : my ? `${board.board_url}/job-details?reqId=${jobId}` : `https://${board.host}/mascsr/default/mdf/recruitment/recruitment.html?cid=${board.cid}&ccId=${board.ccid}&jobId=${jobId}&lang=en_US`;
    return jobId ? {provider: 'adp_recruiting', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: jobUrl, external_job_id: jobId}
      : {provider: 'adp_recruiting', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  if (/(^|\.)adp\.com$/.test(host)) return {provider: 'adp_recruiting', supported: false, url: u.href};
  // iCIMS portals: any page of https://<portal>.icims.com is that portal's board, narrowed to one
  // company by a searchPositionType in the URL; /jobs/<id>/<slug>/job names a posting by its job
  // ID. A visitor's search (keyword, category, location) is not a board and is dropped. Other
  // iCIMS hosts (social.icims.com job ads, service hosts) name no portal.
  if (/(^|\.)icims\.com$/.test(host)) {
    const link = icimsUrl(u.href);
    let board = null;
    try { board = link && link.position_type !== undefined ? icimsBoard(link.position_type ? `${link.sub}?searchPositionType=${link.position_type}` : link.sub) : null; } catch { board = null; }
    if (!board) return {provider: 'icims', supported: false, url: u.href};
    return link.job_id ? {provider: 'icims', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: icimsJobUrl(board.host, link.job_id), external_job_id: link.job_id}
      : {provider: 'icims', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // Workable boards: apply.workable.com/<slug>/[j/<shortcode>/] (and legacy <slug>.workable.com);
  // a bare apply.workable.com/j/<shortcode> link names no account.
  if (/(^|\.)workable\.com$/.test(host)) {
    const link = workableUrl(u.href);
    let board = null; try { board = link ? workableBoard(link.slug) : null; } catch { board = null; }
    if (!board) return {provider: 'workable', supported: false, url: u.href};
    return link.code ? {provider: 'workable', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: workableJobUrl(board, link.code), external_job_id: link.code}
      : {provider: 'workable', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // Jobvite career sites: jobs.jobvite.com/<slug>[/jobs|/search|/job/<id>]. Other Jobvite hosts
  // (app.jobvite.com feeds, search.jobvite.com) name no site.
  if (/(^|\.)jobvite\.com$/.test(host)) {
    const link = jobviteUrl(u.href);
    let board = null; try { board = link ? jobviteBoard(link.slug) : null; } catch { board = null; }
    if (!board) return {provider: 'jobvite', supported: false, url: u.href};
    return link.job_id ? {provider: 'jobvite', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: jobviteJobUrl(board, link.job_id), external_job_id: link.job_id}
      : {provider: 'jobvite', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // Paylocity boards: recruiting.paylocity.com/Recruiting/Jobs/All/<company guid>. A posting link
  // (/Recruiting/Jobs/Details/<id>) does not name its company, so it stays unresolved.
  if (/(^|\.)paylocity\.com$/.test(host)) {
    const link = paylocityUrl(u.href);
    let board = null; try { board = link ? paylocityBoard(link.guid) : null; } catch { board = null; }
    return board ? {provider: 'paylocity', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url} : {provider: 'paylocity', supported: false, url: u.href};
  }
  // Paycom career pages: paycomonline.net/v4/ats/web.php/portal/<client key>/career-page (job pages
  // /portal/<key>/jobs/<id>) or the older /v4/ats/web.php/jobs?clientkey=<key>.
  if (/(^|\.)paycomonline\.(net|com)$/.test(host) || /(^|\.)paycom\.com$/.test(host)) {
    const link = paycomUrl(u.href);
    let board = null; try { board = link ? paycomBoard(link.key) : null; } catch { board = null; }
    if (!board) return {provider: 'paycom', supported: false, url: u.href};
    return link.job_id ? {provider: 'paycom', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: paycomJobUrl(board, link.job_id), external_job_id: link.job_id}
      : {provider: 'paycom', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // BambooHR boards: <sub>.bamboohr.com/careers[/<id>] (older /jobs/view.php?id=<id>). Other
  // BambooHR hosts and pages (www.bamboohr.com, the employee app) name no board.
  if (/(^|\.)bamboohr\.com$/.test(host)) {
    const link = bamboohrUrl(u.href);
    let board = null; try { board = link ? bamboohrBoard(link.sub) : null; } catch { board = null; }
    if (!board) return {provider: 'bamboohr', supported: false, url: u.href};
    return link.job_id ? {provider: 'bamboohr', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: bamboohrJobUrl(board, link.job_id), external_job_id: link.job_id}
      : {provider: 'bamboohr', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // JazzHR boards: <sub>.applytojob.com/apply[/<code>/<slug>] and the feed app.jazz.co/feeds/export/jobs/<sub>.
  if (/(^|\.)applytojob\.com$/.test(host) || host === 'app.jazz.co') {
    const link = jazzhrUrl(u.href);
    let board = null; try { board = link ? jazzhrBoard(link.sub) : null; } catch { board = null; }
    if (!board) return {provider: 'jazzhr', supported: false, url: u.href};
    return link.code ? {provider: 'jazzhr', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: jazzhrJobUrl(board, link.code), external_job_id: link.code}
      : {provider: 'jazzhr', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // Paycor Recruiting career pages: recruitingbypaycor.com/career/CareerHome.action?clientId=<id>
  // (job pages JobIntroduction.action?clientId=<id>&id=<job>; older host newton.newtonsoftware.com).
  if (/(^|\.)recruitingbypaycor\.com$/.test(host) || host === 'newton.newtonsoftware.com') {
    const link = paycorUrl(u.href);
    let board = null; try { board = link ? paycorBoard(link.client_id) : null; } catch { board = null; }
    if (!board) return {provider: 'paycor', supported: false, url: u.href};
    return link.job_id ? {provider: 'paycor', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: paycorJobUrl(board, link.job_id), external_job_id: link.job_id}
      : {provider: 'paycor', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // UKG Pro boards: /<alias>/JobBoard/<board id>[/OpportunityDetail?opportunityId=<id>] on
  // recruiting(2).ultipro.com or <name>.rec.pro.ukg.net. The tenant is <alias>/<board id>; the
  // host stays in board_url, which the source records.
  if (/(^|\.)ultipro\.com$/.test(host) || /(^|\.)ukg\.net$/.test(host)) {
    const k = ukgUrl(u.href);
    let board = null;
    try { board = k ? ukgBoard(`${k.alias}/${k.board}`, u.href) : null; } catch { board = null; }
    if (!board) return {provider: 'ukg_pro', supported: false, url: u.href};
    return k.opportunity_id ? {provider: 'ukg_pro', tenant: board.tenant, supported: true, kind: 'job', board_url: board.board_url, url: `${board.base}/OpportunityDetail?opportunityId=${k.opportunity_id}`, external_job_id: k.opportunity_id}
      : {provider: 'ukg_pro', tenant: board.tenant, supported: true, kind: 'board', board_url: board.board_url};
  }
  // Dover careers pages name their board by careers-page UUID (/<Slug>/careers/<uuid>,
  // /careers/<uuid>, or the API path). A job link (/apply/<Slug>/<job uuid>) names only
  // the slug, which the public API does not accept, so it stays unresolved.
  if (host === 'app.dover.com' || host === 'app.dover.io') {
    const uuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v || '') ? v.toLowerCase() : null;
    const tenant = parts[0] === 'careers' ? uuid(parts[1]) : parts[1] === 'careers' ? uuid(parts[2])
      : parts[0] === 'api' && parts[2] === 'careers-page' ? uuid(parts[3]) : null;
    return tenant ? out('dover', tenant) : {provider: 'dover', supported: false, url: u.href};
  }
  if (/(^|\.)dover\.(com|io)$/.test(host)) return {provider: 'dover', supported: false, url: u.href};
  // Rippling boards: ats.rippling.com/<slug>/jobs[/<job uuid>] (an optional locale segment first).
  if (host === 'ats.rippling.com') {
    const rest = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(parts[0] || '') && parts.length > 1 ? parts.slice(1) : parts;
    if (rest[0] === 'api') return rest[1] === 'v2' && rest[2] === 'board' ? out('rippling', rest[3]) : null;
    if (rest[1] && rest[1] !== 'jobs') return null;
    const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rest[2] || '') ? rest[2].toLowerCase() : null;
    return out('rippling', rest[0], jobId, jobId ? `https://ats.rippling.com/${rest[0]}/jobs/${jobId}` : null);
  }
  if (/(^|\.)rippling\.com$/.test(host)) return {provider: 'rippling', supported: false, url: u.href};
  // Manatal boards: careers-page.com/<slug>[/job/<hash>], or the API path /api/v1.0/c/<slug>/.
  if (host === 'www.careers-page.com' || host === 'careers-page.com') {
    if (parts[0] === 'api') return parts[1] === 'v1.0' && parts[2] === 'c' ? out('manatal', String(parts[3] || '').toLowerCase()) : null;
    const slug = String(parts[0] || '').toLowerCase(), hash = parts[1] === 'job' && /^[A-Za-z0-9]{4,32}$/.test(parts[2] || '') ? parts[2] : null;
    return out('manatal', slug, hash, hash ? `https://www.careers-page.com/${slug}/job/${hash}` : null);
  }
  // WordPress job posts, recognized only by their machine endpoints on any host: the REST
  // collection /wp-json/wp/v2/<type>[?search=] or the feed /feed/?post_type=<type>[&s=].
  const wpQuery = name => { const v = u.searchParams.get(name); return v ? `?${name}=${v.trim().toLowerCase().replace(/\s+/g, '+')}` : ''; };
  const wp = parts.length === 4 && parts[0] === 'wp-json' && parts[1] === 'wp' && parts[2] === 'v2' ? ['wordpress_jobs', `${host}/${parts[3]}${wpQuery('search')}`]
    : parts.length === 1 && parts[0] === 'feed' && u.searchParams.get('post_type') ? ['wordpress_rss', `${host}/${u.searchParams.get('post_type')}${wpQuery('s')}`] : null;
  if (wp) {
    if (u.protocol !== 'https:') return null;
    let board; try { board = wordpressBoard(wp[0], wp[1]); } catch { return null; }
    return {provider: wp[0], tenant: board.tenant, supported: true, self_hosted: true, kind: 'board', board_url: board.board_url};
  }
  // Pinpoint boards: <tenant>.pinpointhq.com. Postings are /<locale>/postings/<uuid>, but the
  // listing identifies them by a numeric id, so a posting link stays a board-level lead.
  const pin = /^([a-z0-9][a-z0-9-]{0,62})\.pinpointhq\.com$/.exec(host);
  if (pin) return pin[1] === 'www' || pin[1] === 'app' ? {provider: 'pinpoint', supported: false, url: u.href} : out('pinpoint', pin[1]);
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io') {
    if (parts[0] === 'embed') {
      const tenant = u.searchParams.get('for');
      const token = u.searchParams.get('token');
      return out('greenhouse', tenant, token && /^\d+$/.test(token) ? token : null);
    }
    const jobId = parts[1] === 'jobs' && /^\d+$/.test(parts[2] || '') ? parts[2] : null;
    return out('greenhouse', parts[0], jobId);
  }
  if (host === 'boards-api.greenhouse.io' && parts[0] === 'v1' && parts[1] === 'boards') {
    const jobId = parts[3] === 'jobs' && /^\d+$/.test(parts[4] || '') ? parts[4] : null;
    return out('greenhouse', parts[2], jobId, jobId ? `https://boards.greenhouse.io/${parts[2]}/jobs/${jobId}` : null);
  }
  if (host === 'jobs.ashbyhq.com') {
    const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[1] || '') ? parts[1] : null;
    return out('ashby', parts[0], jobId, jobId ? `https://jobs.ashbyhq.com/${parts[0]}/${jobId}` : null);
  }
  if (host === 'api.ashbyhq.com' && parts[0] === 'posting-api' && parts[1] === 'job-board') return out('ashby', parts[2]);
  if (host === 'jobs.lever.co') {
    const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[1] || '') ? parts[1] : null;
    return out('lever', parts[0], jobId, jobId ? `https://jobs.lever.co/${parts[0]}/${jobId}` : null);
  }
  if (host === 'api.lever.co' && parts[0] === 'v0' && parts[1] === 'postings') return out('lever', parts[2]);
  if (host === 'jobs.gem.com') {
    const jobId = parts[1] && /^[A-Za-z0-9_-]{6,}$/.test(parts[1]) ? parts[1] : null;
    return out('gem', parts[0], jobId, jobId ? `https://jobs.gem.com/${parts[0]}/${jobId}` : null);
  }
  if (host === 'api.gem.com' && parts[0] === 'job_board' && parts[1] === 'v0') return out('gem', parts[2]);
  if (host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') {
    const m = /^(\d{6,})(?:-|$)/.exec(parts[1] || '');
    return out('smartrecruiters', parts[0], m ? m[1] : null);
  }
  if (host === 'api.smartrecruiters.com' && parts[0] === 'v1' && parts[1] === 'companies') return out('smartrecruiters', parts[2]);
  const wd = /^([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})\.myworkdayjobs\.com$/.exec(host);
  if (wd) {
    // /wday/cxs/<tenant>/<site>/..., otherwise an optional locale then the site.
    let rest = parts;
    if (rest[0] === 'wday' && rest[1] === 'cxs') rest = rest.slice(3);
    else if (/^[a-z]{2}(-[A-Za-z]{2})?$/.test(rest[0] || '') && rest.length > 1) rest = rest.slice(1);
    const site = rest[0];
    if (!site || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(site) || site === 'job') return null;
    const tenant = `${wd[1]}.${wd[2]}/${site}`;
    const jobIndex = rest.indexOf('job');
    const slug = jobIndex >= 0 ? rest[rest.length - 1] : null;
    const req = slug && jobIndex < rest.length - 1 ? (/_([A-Za-z0-9][A-Za-z0-9-]{0,63})$/.exec(slug)?.[1] || slug) : null;
    return {provider: 'workday', tenant, supported: true, kind: req ? 'job' : 'board', board_url: `https://${wd[1]}.${wd[2]}.myworkdayjobs.com/${site}`, ...(req ? {url: u.href, external_job_id: req} : {})};
  }
  // SuccessFactors Career Site Builder sites serve the employer's own careers domain. Only a link
  // that names one by itself is recognized: a Unify job page /job/<slug>/<id>-<locale>/ (that job
  // ID on the site's board in that locale) or the Unify job search service. A classic job page
  // (/job/<slug>/<id>/) looks like many other sites' links and is not. Like a Jibe site, it goes to
  // ATS resolution, which reads the board before saving anything.
  const sf = successfactorsUrl(u.href);
  if (sf) {
    let board; try { board = successfactorsTenant(`${sf.host}${sf.locale === 'en_US' ? '' : `?locale=${sf.locale}`}`); } catch { return null; }
    return sf.job_id ? {provider: 'successfactors', tenant: board.tenant, supported: true, self_hosted: true, kind: 'job', board_url: board.board_url, url: `${u.origin}${u.pathname.replace(/\/?$/, '/')}`, external_job_id: sf.job_id}
      : {provider: 'successfactors', tenant: board.tenant, supported: true, self_hosted: true, kind: 'board', board_url: board.board_url};
  }
  // Last, after every known host: Jibe career sites serve the employer's own careers domain and
  // are recognized only by their listing endpoint https://<host>/api/jobs. Like a WordPress
  // endpoint, it goes to ATS resolution, which reads it before saving anything.
  if (parts.length === 2 && parts[0] === 'api' && parts[1] === 'jobs' && u.protocol === 'https:' && !u.port) {
    let board; try { board = jibeBoard(host); } catch { return null; }
    return {provider: 'jibe', tenant: board.tenant, supported: true, self_hosted: true, kind: 'board', board_url: board.board_url};
  }
  return null;
}

// The requisition a supported-ATS job URL names, in the form the ATS sweep stores it:
// {provider, tenant, external_job_id, url}, or null for a board root, an unsupported host
// or anything that is not one exact posting (#1367). Ashby and Lever IDs are UUIDs; the
// provider APIs return them in lower case, so a mixed-case URL still matches the snapshot.
export function leadJobIdentity(raw) {
  const ats = detectAts(raw);
  if (!ats || !ats.supported || ats.kind !== 'job' || !ats.external_job_id) return null;
  const uuid = ['ashby', 'lever', 'rippling'].includes(ats.provider);
  return {provider: ats.provider, tenant: ats.tenant, external_job_id: uuid ? ats.external_job_id.toLowerCase() : ats.external_job_id, url: ats.url};
}

// The public board root a person would open for this provider and tenant.
export function boardUrl(provider, tenant) {
  if (provider === 'jibe') { try { return jibeBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'successfactors') { try { return successfactorsTenant(tenant).board_url; } catch { return null; } }
  if (SELF_HOSTED_PROVIDERS.includes(provider)) { try { return wordpressBoard(provider, tenant).board_url; } catch { return null; } }
  // A Workforce Now board on the cloud host keeps that host only in its recorded URL.
  if (provider === 'adp_recruiting') { try { return adpBoard(tenant).board_url; } catch { return null; } }
  // A UKG Pro tenant does not name its host: its board URL exists only as recorded.
  if (provider === 'ukg_pro') return null;
  if (provider === 'icims') { try { return icimsBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'workable') { try { return workableBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'jobvite') { try { return jobviteBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'paylocity') { try { return paylocityBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'paycom') { try { return paycomBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'bamboohr') { try { return bamboohrBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'jazzhr') { try { return jazzhrBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'paycor') { try { return paycorBoard(tenant).board_url; } catch { return null; } }
  if (provider === 'dayforce') {
    const m = /^([a-z0-9][a-z0-9_-]{0,63})\/([a-z0-9][a-z0-9_-]{0,63})$/i.exec(String(tenant || ''));
    return m ? `https://jobs.dayforcehcm.com/en-US/${m[1].toLowerCase()}/${m[2]}` : null;
  }
  if (!tenantOk(tenant)) return null;
  if (provider === 'greenhouse') return `https://boards.greenhouse.io/${tenant}`;
  if (provider === 'ashby') return `https://jobs.ashbyhq.com/${tenant}`;
  if (provider === 'lever') return `https://jobs.lever.co/${tenant}`;
  if (provider === 'gem') return `https://jobs.gem.com/${tenant}`;
  if (provider === 'smartrecruiters') return `https://jobs.smartrecruiters.com/${tenant}`;
  if (provider === 'rippling') return `https://ats.rippling.com/${tenant}/jobs`;
  if (provider === 'manatal') return /^[a-z0-9][a-z0-9-]{0,99}$/.test(tenant) ? `https://www.careers-page.com/${tenant}` : null;
  if (provider === 'pinpoint') return /^[a-z0-9][a-z0-9-]{0,62}$/i.test(tenant) ? `https://${tenant.toLowerCase()}.pinpointhq.com` : null;
  if (provider === 'dover') return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenant) ? `https://app.dover.com/careers/${tenant.toLowerCase()}` : null;
  return null;
}

const URL_RE = /https?:\/\/[^\s<>()"'`*\]]+/gi;
const urlsIn = text => [...String(text || '').matchAll(URL_RE)].map(m => m[0].replace(/[.,;:!?)]+$/, ''));

// Field labels. Line-start labels may be followed by ":" or a dash; inline labels need ":".
const LABELS = [
  ['company', 'company|employer|company name'],
  ['careers', 'careers(?: page| url| site)?|career page|jobs page'],
  ['board', 'board(?: url| root)?|job board|ats board|board link'],
  ['ats', 'ats(?: provider)?'],
  ['location', 'location|locations|hq|headquarters|where'],
  ['roles', 'roles?|open roles|relevant roles|positions?|titles?'],
  ['pay', 'pay|salary|compensation|comp|pay range'],
  ['notes', 'notes?|why|fit|context'],
  ['posted', 'posted(?: on| date)?|date posted'],
  ['job', 'job(?: url| link| posting)?|posting|apply(?: url| link)?|link|url'],
  ['website', 'website|site|homepage'],
];
const labelAlternation = LABELS.map(([, re]) => re).join('|');
const LINE_LABEL = new RegExp(`^(${labelAlternation})\\s*(?::|\\s[—–-]\\s|—|–)\\s*(.*)$`, 'i');
const ATS_BARE = /^ats\b\s*(.*)$/i;
const INLINE_LABEL = new RegExp(`(?:^|[\\s;|·•,(])(${labelAlternation})\\s*:`, 'gi');
const labelKey = word => {
  const w = word.toLowerCase().trim();
  for (const [key, re] of LABELS) if (new RegExp(`^(?:${re})$`, 'i').test(w)) return key;
  return null;
};

// Split one line into [key, value] segments. Text before the first label is returned as key null.
function segments(line) {
  const out = [];
  const head = LINE_LABEL.exec(line);
  let text = line, startKey = null;
  if (head) { startKey = labelKey(head[1]); text = head[2]; }
  else if (ATS_BARE.test(line) && !/^ats\w/i.test(line)) { startKey = 'ats'; text = ATS_BARE.exec(line)[1]; }
  const marks = [];
  INLINE_LABEL.lastIndex = 0;
  for (let m; (m = INLINE_LABEL.exec(text));) {
    // A label inside a URL (".../careers:" never occurs, but "?for=x" etc.) is ignored.
    const at = m.index + m[0].indexOf(m[1]);
    const before = text.slice(0, at);
    if (/https?:\/\/\S*$/.test(before)) continue;
    marks.push({at, end: m.index + m[0].length, key: labelKey(m[1])});
  }
  let cursor = 0, key = startKey;
  for (const mark of marks) {
    out.push([key, text.slice(cursor, mark.at)]);
    key = mark.key; cursor = mark.end;
  }
  out.push([key, text.slice(cursor)]);
  return out.map(([k, v]) => [k, v.replace(/^[\s—–:-]+|[\s;,|—–-]+$/g, '').trim()]).filter(([k, v]) => v || k);
}

const stripMarkdown = line => line.replace(/\*\*|__/g, '').replace(/^\s*>\s?/, '');
const BULLET = /^\s*(?:[-*•▪◦]|\d{1,3}[.)])\s+/;
const SEPARATOR = /^\s*(?:-{3,}|_{3,}|\*{3,}|={3,})\s*$/;

// A company header: bold name, numbered entry, markdown heading or "Company:" line.
function headerOf(raw) {
  const bold = /^\s{0,3}(?:#{1,4}\s+)?(?:\d{1,3}[.)]\s+)?\*\*([^*]+?)\*\*\s*(.*)$/.exec(raw);
  if (bold) {
    const name = bold[1].trim();
    if (!/:$/.test(name) && !labelKey(name.replace(/:$/, ''))) return {name, rest: bold[2]};
  }
  const company = /^\s*(?:[-*•]\s+)?(?:company|employer)\s*:\s*(.+)$/i.exec(stripMarkdown(raw));
  if (company) return {name: company[1], rest: '', explicit: true};
  const numbered = /^\s{0,3}(\d{1,3})[.)]\s+(.+)$/.exec(raw);
  if (numbered && !LINE_LABEL.test(stripMarkdown(numbered[2]))) return {name: stripMarkdown(numbered[2]), rest: ''};
  const heading = /^\s{0,3}#{1,4}\s+(.+)$/.exec(raw);
  if (heading) return {name: stripMarkdown(heading[1]), rest: ''};
  return null;
}

// The first name/description separator (" — ", " - ", ": ") outside parentheses, or null.
// A dash inside "(Physical AI — robotic labs)", or after an unclosed "(", never splits the name.
function separatorOutsideParens(text) {
  const re = /\s[—–]\s|\s-\s|:\s/g;
  for (let m; (m = re.exec(text));) {
    const before = text.slice(0, m.index);
    if ((before.match(/\(/g) || []).length <= (before.match(/\)/g) || []).length) return m;
  }
  return null;
}

// A short parenthetical that reads as a place ("Palo Alto", "Remote", "Austin, TX") is a location;
// anything else ("Physical AI — robotic labs", "Series B robotics") is a description.
const DESCRIPTIVE = /[—–:;]|\s-\s|\b(ai|ml|llms?|robotics?|robots?|labs?|saas|platform|startup|series\s+[a-f]|yc|fintech|biotech|healthtech|software|hardware|devtools|infra(structure)?|stealth|acquired)\b/i;
const looksLikeLocation = text => !DESCRIPTIVE.test(text) && text.split(/\s+/).length <= 5;

// Split a trailing parenthetical off a company name: balanced "(...)" at the end, or an unclosed "(..." tail.
export function splitCompanyName(raw) {
  let name = String(raw || '').trim(), location = '', description = '';
  const closed = /^(.*?)\s*\(([^()]{1,120})\)\s*$/.exec(name);
  const open = !closed && /^(.*?)\s*\(([^()]*)$/.exec(name);
  const m = closed || open;
  if (m && m[1].trim()) {
    name = m[1];
    const inner = m[2].trim();
    if (inner && looksLikeLocation(inner) && closed) location = inner;
    else description = inner;
  }
  return {name: name.replace(/^[\s#*\d.)]+|[\s:—–-]+$/g, '').trim(), location, description};
}

// "Example Co (Oakland) — short description Careers: ..." -> name, location, description, trailing fields.
function splitHeader(text) {
  const segs = segments(stripMarkdown(text));
  let lead = segs[0] && segs[0][0] === null ? segs.shift()[1] : '';
  let description = '';
  const dash = separatorOutsideParens(lead);
  let name = lead;
  if (dash) { name = lead.slice(0, dash.index); description = lead.slice(dash.index + dash[0].length); }
  const split = splitCompanyName(name);
  description = [split.description, description].filter(Boolean).join(' — ');
  return {name: split.name, location: split.location, description, segs};
}

// A bare company-name line directly followed by labeled bullets ("- Careers: ...", "- ATS: ...").
// Short, no URL, no label, no sentence punctuation at the end, and not itself a bullet.
function bareHeaderAt(lines, i) {
  const raw = lines[i];
  const line = stripMarkdown(raw).trim();
  if (!line || BULLET.test(raw) || urlsIn(line).length || LINE_LABEL.test(line) || ATS_BARE.test(line)) return null;
  if (line.length > 80 || line.split(/\s+/).length > 8 || /[.!?:,;]$/.test(line) || /^[—–-]/.test(line)) return null;
  const next = lines[i + 1];
  if (!next || !BULLET.test(next)) return null;
  const field = stripMarkdown(next).replace(BULLET, '').trim();
  return LINE_LABEL.test(field) || ATS_BARE.test(field) ? {name: line, rest: ''} : null;
}

function emptyLead() {
  return {name: '', careers_url: null, ats_provider: null, ats_claim: null, board_url: null, tenant: null, location: null, roles: [], pay: null, notes: null, description: null, job_urls: [], jobs: [], _urls: [], _fields: {}};
}

function addField(lead, key, value) {
  if (!value) return;
  (lead._fields[key] ||= []).push(value);
  for (const url of urlsIn(value)) lead._urls.push({url, key});
}

// Parse the lines of one block into raw fields.
function parseBlock(lines, header) {
  const lead = emptyLead();
  if (header) {
    const h = header.explicit ? {...splitCompanyName(header.name), segs: segments(stripMarkdown(header.rest || ''))} : splitHeader(`${header.name} ${header.rest || ''}`);
    lead.name = h.name.replace(/[\s:—–-]+$/, '').trim();
    if (h.location) addField(lead, 'location', h.location);
    if (h.description) addField(lead, 'description', h.description);
    for (const [k, v] of h.segs) addField(lead, k || 'notes', v);
  }
  let last = null, sawBlank = false;
  for (const raw of lines) {
    const indented = /^\s{2,}\S/.test(raw) && last;
    const line = stripMarkdown(raw).replace(BULLET, '').trim();
    if (!line) { last = null; sawBlank = true; continue; }
    const segs = segments(line);
    if (segs.length === 1 && segs[0][0] === null) {
      // Unlabeled line: continuation of the previous field when indented, else a note.
      // After a blank line, unlabeled prose without a URL is a sign-off, not part of the company.
      if (indented) addField(lead, last, segs[0][1]);
      else if (urlsIn(line).length) addField(lead, 'link', segs[0][1]);
      else if (!sawBlank) addField(lead, 'notes', segs[0][1]);
      continue;
    }
    for (const [k, v] of segs) {
      if (k === 'company' && !lead.name) { lead.name = v; continue; }
      addField(lead, k || 'notes', v);
      if (k) last = k;
    }
  }
  return lead;
}

// Turn raw fields into the public lead shape; provider and tenant come only from URLs.
function finishLead(lead, digest = false) {
  const f = lead._fields;
  const first = key => (f[key] || [])[0] || null;
  const detected = lead._urls.map(x => ({...x, ats: detectAts(x.url)}));
  const atsText = (f.ats || []).join(' ');
  const careers = detected.find(x => x.key === 'careers' && !x.ats) || detected.find(x => x.key === 'careers') || detected.find(x => !x.ats && !['job', 'board', 'ats'].includes(x.key) && !digest);
  lead.careers_url = careers ? careers.url : null;
  const supported = detected.filter(x => x.ats?.supported && !x.ats.self_hosted);
  const unsupported = detected.find(x => x.ats && !x.ats.supported) || detected.find(x => x.ats?.self_hosted);
  const board = supported.find(x => ['board', 'ats'].includes(x.key) && x.ats.kind === 'board') || supported.find(x => x.ats.kind === 'board') || supported[0];
  const claim = CLAIMS.find(([, re]) => re.test(atsText));
  if (board) {
    // Two different supported tenants in one block is ambiguous: resolve by hand.
    const tenants = new Set(supported.map(x => `${x.ats.provider}|${x.ats.tenant.toLowerCase()}`));
    if (tenants.size === 1) {
      lead.ats_provider = board.ats.provider; lead.tenant = board.ats.tenant; lead.board_url = board.ats.board_url;
    } else {
      lead.ats_provider = 'unknown'; lead.ats_claim = 'conflicting_boards';
    }
  } else if (unsupported) {
    lead.ats_provider = 'unknown'; lead.ats_claim = unsupported.ats.provider;
    // A self-hosted feed goes to resolution with its URL as the candidate board.
    if (unsupported.ats.self_hosted) lead.board_url = unsupported.ats.board_url;
  } else if (claim && SUPPORTED_PROVIDERS.includes(claim[0]) && !/\bunknown\b|\bunverified\b|\?/i.test(atsText)) {
    lead.ats_provider = claim[0]; // Named, but no tenant: still needs resolution.
  } else {
    lead.ats_provider = 'unknown';
    if (claim) lead.ats_claim = claim[0];
  }
  if (!lead.ats_claim && atsText && lead.ats_provider !== (board?.ats.provider)) lead.ats_claim = clip(atsText.replace(URL_RE, ''), 200) || null;
  if (lead.ats_claim === '') lead.ats_claim = null;
  // Job URLs: supported job-level URLs plus anything labeled as a job link.
  const seen = new Set();
  const posted = first('posted'), pay = first('pay');
  for (const x of detected) {
    const isJob = x.ats?.kind === 'job' || (x.key === 'job') || (x.ats && !x.ats.supported && digest);
    if (!isJob) continue;
    const url = x.ats?.kind === 'job' ? x.ats.url : x.url;
    if (seen.has(url)) continue;
    seen.add(url);
    lead.jobs.push({url, provider: x.ats?.provider || null, tenant: x.ats?.tenant || null, external_job_id: x.ats?.external_job_id || null, title: null, posted: posted ? clip(posted, 80) : null, salary: pay ? clip(pay, 200) : null});
  }
  lead.job_urls = lead.jobs.map(j => j.url);
  lead.location = clip((f.location || []).join('; '), 300) || null;
  lead.pay = clip((f.pay || []).join('; '), 300) || null;
  const roleNotes = [];
  for (const value of f.roles || []) for (const part of value.split(/;\s*/)) {
    const cleaned = part.replace(URL_RE, '').trim().replace(/\.+$/, '');
    if (!cleaned) continue;
    const dash = /\s[—–]\s/.exec(cleaned);
    lead.roles.push(clip(dash ? cleaned.slice(0, dash.index) : cleaned, 200));
    if (dash) roleNotes.push(cleaned.slice(dash.index + dash[0].length));
  }
  lead.roles = [...new Set(lead.roles.filter(Boolean))].slice(0, 20);
  lead.description = clip((f.description || []).join(' '), 500) || null;
  lead.notes = clip([...roleNotes, ...(f.notes || [])].map(n => n.replace(URL_RE, '').trim()).filter(Boolean).join(' | '), 1500) || null;
  lead.name = clip(lead.name.replace(/\*\*/g, ''), 200);
  delete lead._urls; delete lead._fields;
  return lead;
}

const compact = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const TITLE_WORDS = /\b(engineer|developer|scientist|architect|manager|lead|specialist|analyst|designer|advocate|researcher|technologist|consultant|staff|associate|intern|director|educator|instructor)\b/i;
// A digest field that can be a company name: not a job title, place, work mode, pay, date or link.
const plainCompanyName = part => {
  const p = String(part || '').trim();
  return !!p && p.length <= 60 && !TITLE_WORDS.test(p) && !/https?:|\$|\d{4}-\d{2}-\d{2}|^(remote|hybrid|on-?site|in-?office)\b|,\s*[A-Z]{2}\b|\bposted\b|\bpay\b/i.test(p);
};

// Digest entry: "Title — Company", "Title at Company", "Company: X / Title: Y" plus a job URL.
function parseDigestEntry(lines) {
  const lead = parseBlock(lines, null);
  const urls = lead._urls.map(x => ({...x, ats: detectAts(x.url)}));
  const job = urls.find(x => x.ats?.kind === 'job') || urls.find(x => x.ats) || urls[0];
  if (!job) return null;
  const title = (lead._fields.roles || [])[0] || null;
  let company = lead.name || null, role = title;
  // The title line, with any link on it removed (one-line entries put the job URL there too).
  const textLine = lines.map(l => stripMarkdown(l).replace(BULLET, '').replace(URL_RE, '').replace(/(\s[—–|]\s*)+$/, '').trim()).find(l => l && !LINE_LABEL.test(l));
  if (textLine && (!company || !role)) {
    const at = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(textLine);
    // Em dashes, en dashes and pipes separate fields first; a spaced hyphen only when there are none
    // ("Software Engineer - AI Engineer II/III — Company" keeps its title whole).
    const strong = textLine.split(/\s[—–|]\s/);
    const parts = (strong.length >= 2 ? strong : textLine.split(/\s-\s/)).map(s => s.replace(/\(.*?\)\s*$/, '').trim()).filter(Boolean);
    const tenant = compact(job.ats?.tenant?.split(/[./]/)[0]);
    if (at) { role ||= at[1].trim(); company ||= at[2].replace(/\(.*?\)\s*$/, '').trim(); }
    else if (parts.length >= 2) {
      // The side that matches the board tenant is the company; otherwise the shape is ambiguous.
      const match = tenant ? parts.findIndex(p => compact(p) && (compact(p).includes(tenant) || tenant.includes(compact(p)))) : -1;
      if (match >= 0) { company ||= parts[match]; role ||= parts.filter((_, i) => i !== match).join(' — '); }
      // "Title — Company — Location — pay — …" (job links on boards that name no tenant, such as
      // LinkedIn): a job title first and a plain name second make the second the company.
      else if (TITLE_WORDS.test(parts[0]) && plainCompanyName(parts[1])) { company ||= parts[1]; role ||= parts[0]; }
      else role ||= textLine;
    } else role ||= textLine;
  }
  lead.name = company || '';
  if (role && !(lead._fields.roles || []).length) lead._fields.roles = [role];
  // The entry's title line became company and role; it is not also a note.
  if (textLine && lead._fields.notes) lead._fields.notes = lead._fields.notes.filter(n => n !== textLine);
  const finished = finishLead(lead, true);
  if (finished.jobs.length) finished.jobs[0].title = role ? clip(role, 200) : null;
  return finished;
}

// Merge leads that name the same company (a digest can list several roles per employer).
function mergeLeads(leads) {
  const byKey = new Map(), out = [];
  for (const lead of leads) {
    const key = normalizeName(lead.name);
    const prior = key && byKey.get(key);
    if (!prior) { if (key) byKey.set(key, lead); out.push(lead); continue; }
    for (const field of ['careers_url', 'board_url', 'tenant', 'location', 'pay', 'notes', 'description', 'ats_claim']) prior[field] ||= lead[field];
    if (lead.tenant && prior.tenant && (lead.tenant.toLowerCase() !== prior.tenant.toLowerCase() || lead.ats_provider !== prior.ats_provider)) { prior.ats_provider = 'unknown'; prior.tenant = null; prior.board_url = null; prior.ats_claim = 'conflicting_boards'; }
    else if (prior.ats_provider === 'unknown' && lead.ats_provider && lead.ats_provider !== 'unknown' && !prior.ats_claim) prior.ats_provider = lead.ats_provider;
    prior.roles = [...new Set([...prior.roles, ...lead.roles])].slice(0, 20);
    for (const job of lead.jobs) if (!prior.jobs.some(j => j.url === job.url)) prior.jobs.push(job);
    prior.job_urls = prior.jobs.map(j => j.url);
  }
  return out;
}

// Matches career.company.normalized_name as control.ts writes it.
export const normalizeName = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

// The optional fenced block: ```applygo-leads {"schema":"applygo_leads_v1","companies":[...]} ```
export function extractLeadBlock(body) {
  const m = /```[ \t]*applygo-leads[ \t]*\r?\n([\s\S]*?)```/i.exec(String(body || ''));
  if (!m) return {found: false};
  try {
    const parsed = JSON.parse(m[1]);
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== LEAD_BLOCK_SCHEMA || !Array.isArray(parsed.companies)) return {found: true, error: 'lead_block_schema_invalid'};
    return {found: true, companies: parsed.companies};
  } catch {
    return {found: true, error: 'lead_block_json_invalid'};
  }
}

// Normalize structured company objects (the JSON block or a caller's pre-parsed list)
// through the same URL-derived provider/tenant rules as prose.
export function normalizeCompanies(list) {
  if (!Array.isArray(list)) return {companies: [], warnings: ['companies_not_array']};
  const warnings = [], leads = [];
  list.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { warnings.push(`company_${i}_not_object`); return; }
    const lead = emptyLead();
    lead.name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const str = v => typeof v === 'string' ? v : '';
    const arr = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : typeof v === 'string' ? [v] : [];
    if (str(raw.careers_url)) addField(lead, 'careers', str(raw.careers_url));
    if (str(raw.board_url)) addField(lead, 'board', str(raw.board_url));
    // A declared provider name is a claim only; with no board URL it cannot yield a tenant.
    if (str(raw.ats) || str(raw.ats_provider)) addField(lead, 'ats', str(raw.ats) || str(raw.ats_provider));
    if (str(raw.location)) addField(lead, 'location', str(raw.location));
    for (const role of arr(raw.roles)) addField(lead, 'roles', role.replace(/;/g, ','));
    if (str(raw.pay)) addField(lead, 'pay', str(raw.pay));
    if (str(raw.notes)) addField(lead, 'notes', str(raw.notes));
    if (str(raw.description)) addField(lead, 'description', str(raw.description));
    for (const url of arr(raw.job_urls)) addField(lead, 'job', url);
    const jobs = Array.isArray(raw.jobs) ? raw.jobs.filter(j => j && typeof j === 'object' && typeof j.url === 'string') : [];
    for (const job of jobs) addField(lead, 'job', job.url);
    const finished = finishLead(lead);
    // Keep supplied per-job title/posted/salary on the matching job.
    for (const job of jobs) {
      const target = finished.jobs.find(j => j.url === job.url || j.url === detectAts(job.url)?.url);
      if (!target) continue;
      if (typeof job.title === 'string') target.title = clip(job.title, 200);
      if (typeof job.posted === 'string') target.posted = clip(job.posted, 80);
      if (typeof job.salary === 'string') target.salary = clip(job.salary, 200);
    }
    if (!finished.name) { warnings.push(`company_${i}_missing_name`); return; }
    leads.push(finished);
  });
  return {companies: mergeLeads(leads), warnings};
}

// Parse a whole email body.
// Returns {contract, format, companies, unassigned_jobs, warnings}.
export function parseLeadEmail(body) {
  const text = String(body || '').replace(/\r\n?/g, '\n');
  const warnings = [];
  const block = extractLeadBlock(text);
  if (block.found && !block.error) {
    const r = normalizeCompanies(block.companies);
    return cap({contract: LEAD_EMAIL_CONTRACT, format: 'json_block', companies: r.companies, unassigned_jobs: [], warnings: r.warnings});
  }
  if (block.error) warnings.push(block.error);
  const prose = text.replace(/```[\s\S]*?```/g, '');
  const lines = prose.split('\n');
  // "ApplyGo daily digest", "CORRECTED digest — ApplyGo daily" and similar headers.
  const digest = /applygo\s+daily|daily\s+digest|corrected\s+digest/i.test(prose);
  // Chunks: --- separators first, then headers inside each chunk.
  const chunks = [[]];
  for (const line of lines) SEPARATOR.test(line) ? chunks.push([]) : chunks[chunks.length - 1].push(line);
  const blocks = [];
  for (const chunk of chunks) {
    let current = null;
    const pre = [];
    for (const [i, line] of chunk.entries()) {
      const header = headerOf(line) || bareHeaderAt(chunk, i);
      if (header) { current = {header, lines: []}; blocks.push(current); continue; }
      (current ? current.lines : pre).push(line);
    }
    // A chunk with no header ("Company: X" handled by headerOf) may still be one digest entry.
    if (pre.some(l => l.trim())) blocks.push({header: null, lines: pre, preamble: true});
  }
  let leads = [], unassigned = [];
  if (digest) {
    // Digest entries: each header block, or blank-line paragraph, with a job URL.
    const entries = [];
    for (const b of blocks) {
      const all = b.header ? [`${b.header.explicit ? 'Company: ' : ''}${b.header.name} ${b.header.rest || ''}`, ...b.lines] : b.lines;
      let para = [];
      const flush = () => { if (para.some(l => urlsIn(l).length)) entries.push(para); para = []; };
      if (b.header) entries.push(all);
      else { for (const l of all) l.trim() ? para.push(l) : flush(); flush(); }
    }
    for (const entry of entries) {
      const lead = parseDigestEntry(entry);
      if (!lead) continue;
      if (lead.name) leads.push(lead);
      else unassigned.push(...lead.jobs);
    }
  } else {
    for (const b of blocks) {
      if (b.preamble) continue;
      const lead = finishLead(parseBlock(b.lines, b.header));
      if (!lead.name) { warnings.push('block_without_company_name'); unassigned.push(...lead.jobs); continue; }
      // A header with nothing under it and no URL is prose, not a company (e.g. a numbered sentence).
      if (!lead.careers_url && !lead.board_url && !lead.jobs.length && lead.ats_provider === 'unknown' && !lead.ats_claim && !lead.roles.length && !lead.location) {
        warnings.push(`skipped_header_without_fields:${lead.name.slice(0, 60)}`);
        continue;
      }
      leads.push(lead);
    }
  }
  if (unassigned.length) warnings.push(`jobs_without_company:${unassigned.length}`);
  return cap({contract: LEAD_EMAIL_CONTRACT, format: digest ? 'digest' : 'prose', companies: mergeLeads(leads), unassigned_jobs: unassigned, warnings});
}

function cap(result) {
  if (result.companies.length > MAX_COMPANIES) result.warnings.push(`companies_over_limit:${result.companies.length}`);
  let jobs = result.unassigned_jobs.length + result.companies.reduce((n, c) => n + c.jobs.length, 0);
  if (jobs > MAX_JOBS) result.warnings.push(`jobs_over_limit:${jobs}`);
  return result;
}
