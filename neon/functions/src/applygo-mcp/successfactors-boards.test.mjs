// SAP SuccessFactors career sites through fetchAts. No network: every response is a synthetic
// fixture for a fictional employer in the shapes the live Career Site Builder sites serve (a
// classic search page as a table or as tiles, a Unify search page plus its job search service,
// and job pages with schema.org microdata, JSON-LD or Unify layout fields).
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {successfactorsBoard, successfactorsTenant, successfactorsSearchPage, successfactorsDetailUrl, successfactorsPostedDay, successfactorsUrl, SF_MAX_POSTINGS} from './successfactors-boards.mjs';

const html = (body, status = 200, headers = {}) => new Response(body, {status, headers: {'Content-Type': 'text/html;charset=UTF-8', ...headers}});
const json = body => new Response(JSON.stringify(body), {headers: {'Content-Type': 'application/json'}});
const noNetwork = async () => assert.fail('no request may be made');
const NOW = Date.parse('2026-10-28T11:06:30.000Z');
const HOST = 'jobs.northwind.example';

test('SuccessFactors is a registered whole-board provider', () => {
 assert.ok(providers.includes('successfactors'));assert.equal(RECENCY_WINDOW_PROVIDERS.has('successfactors'), false);
});

// ---------- fixtures ----------
const slug = title => title.replace(/[^A-Za-z0-9]+/g, '-');
const head = (lang = 'en-US') => `<!DOCTYPE html>\n<html class="html5" xml:lang="${lang}" lang="${lang}" xmlns="http://www.w3.org/1999/xhtml">
<head><title>Northwind Robotics Jobs  | Northwind Robotics</title>
<script type="text/javascript" src="/platform/js/j2w/min/j2w.core.min.js?h=275f70e9"></script>
<script type="text/javascript">j2w.init({"locale":"en_US"});</script></head>`;
// One classic table row, as the search page renders it (title link twice: desktop and phone).
const tableRow = ({id, title, brand = '', location = 'Novi, MI, US, 48375'}) => `<tr class="data-row">
<td class="colTitle" headers="hdrTitle"><span class="jobTitle hidden-phone">
<a href="${brand}/job/Novi-${slug(title)}-MI-48375/${id}/" class="jobTitle-link">${title.replace(/&/g, '&amp;')}</a></span>
<div class="jobdetail-phone visible-phone"><span class="jobTitle visible-phone"><a class="jobTitle-link" href="${brand}/job/Novi-${slug(title)}-MI-48375/${id}/">${title}</a></span></div></td>
<td class="colLocation hidden-phone" headers="hdrLocation"><span class="jobLocation">
            ${location}
        </span></td>
<td class="colDate hidden-phone" nowrap="nowrap" headers="hdrDate"><span class="jobDate">Oct 27, 2026
</span></td></tr>`;
const tablePage = ({rows, startrow = 0, total = rows.length, brand = '', lang}) => `${head(lang)}<body>
${total || rows.length ? `<div class="pagination-well pagination"><span class="paginationLabel" aria-label="Results ${startrow + 1} – ${startrow + rows.length}">Results <b>${startrow + 1} – ${startrow + rows.length}</b> of <b>${total.toLocaleString('en-US')}</b></span></div>` : ''}
${rows.length ? `<table id="searchresults"><tbody>${rows.map(r => tableRow({...r, brand})).join('\n')}</tbody></table>` : '<div id="noresults" xml:lang="en-US" lang="en-US" class="alert alert-block"><div id="noresults-message">There are currently no open jobs matching this search.</div></div>'}
</body></html>`;
// One tile, as a tile-layout search page renders it (a desktop and a mobile copy of each field).
const tile = ({id, title, index, city = 'Novi', state = 'MI'}) => `<li class="job-tile job-id-${id} job-row-index-${index} linkhovercolor7ec9" data-url="/job/${city}-${slug(title)}-${state}/${id}/" data-row-index="${index}" data-focus-tile=".job-id-${id}">
<div class="col-md-12 sub-section sub-section-desktop"><div class="tiletitle"><a class="jobTitle-link fontcolor80345" href="/job/${city}-${slug(title)}-${state}/${id}/">
${title}
</a></div>
<div id="job-${id}-desktop-section-city" class="section-field city"><span id="job-${id}-desktop-section-city-label" aria-describedby="job-${id}-desktop-section-city-value" class="section-label">City</span>
<div id="job-${id}-desktop-section-city-value">${city}</div></div>
<div id="job-${id}-desktop-section-state" class="section-field state"><span class="section-label">State</span><div id="job-${id}-desktop-section-state-value">${state}</div></div>
<div id="job-${id}-desktop-section-country" class="section-field country"><span class="section-label">Country</span><div id="job-${id}-desktop-section-country-value">US</div></div></div>
<span class="col-md-12 sub-section sub-section-mobile"><div id="job-${id}-mobile-section-city-value">${city}</div></span>
</li>`;
const tilePage = ({rows, startrow = 0, total = rows.length}) => `${head()}<body>
<div class="job-tile-result-container" role="region"><span id="tile-search-results-label">${rows.length ? `Showing ${startrow + 1} to ${rows.length} of ${total} Jobs` : `Showing ${startrow + 1} to 0 of ${total} Jobs`}</span>
${rows.length ? `<ul id="job-tile-list" class="container job-list" data-per-page="5">${rows.map((r, i) => tile({...r, index: i + 1})).join('\n')}</ul>` : '<div id="noresults" class="alert alert-block">No jobs</div>'}</div>
<script type="text/javascript">var j2wTiles = {jobRecordsFound: parseInt("${total}"), perPage: 5};</script>
</body></html>`;
// A Unify search page: no results in the page, only the job search widget.
const unifyPage = () => `${head()}<body><script type="text/javascript" src="/platform/js/j2w/min/j2w.searchResultsUnify.min.js?h=275f70e9"></script>
<script type="application/javascript">window['widgetLoaderComponents'].push({widgetName: 'xweb/rmk-jobs-search', widgetRenderId:'jobSearch_j_id1', uiComponentName:'jobSearch'});</script>
<div id="jobSearch_j_id1"></div></body></html>`;
const unifyRow = ({id, title, start = '10/27/26'}) => ({response: {jobLocationShort: ['Novi, MI, USA, 48375 '], supportedLocales: ['en_US'], unifiedUrlTitle: slug(title), unifiedStandardStart: start, id, unifiedStandardTitle: title, urlTitle: slug(title)}});
// A classic job page: schema.org microdata, the canonical link naming the job.
const classicJob = ({id, url, title = `Field Service Technician ${id}`, posted = 'Tue Oct 27 07:00:00 UTC 2026', jsonld = null, places = [['Novi', 'MI', 'US']]}) => `${head()}
<link rel="canonical" href="${url.replace(/&/g, '&amp;')}" />
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>` : ''}
<body><div itemscope="itemscope" itemtype="http://schema.org/JobPosting">
<span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">${places.map(([city, region, country]) => `<span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress"><meta itemprop="addressLocality" content="${city}"><meta itemprop="addressRegion" content="${region}"><meta itemprop="postalCode" content="48375"><meta itemprop="addressCountry" content="${country}"></span>`).join('')}</span>
<meta itemprop="datePosted" content="${posted}">
<meta itemprop="hiringOrganization" content="Northwind Robotics">
<h1><span itemprop="title" data-careersite-propertyid="title" class="rtltextaligneligible">${title}</span></h1>
<span class="jobdescription" itemprop="description" data-careersite-propertyid="description"><p><span><b>Overview</b></span></p><p>Service <span>warehouse robots</span> &amp; train customers ${id}.</p></span>
</div></body></html>`;
// A Unify job page: the layout fields the site renders, no microdata.
const unifyJob = ({id, title = `Field Service Technician ${id}`}) => `${head()}
<link rel="canonical" href="https://${HOST}/job/${slug(title)}/${id}-en_US/" />
<body><div class="job">
<div class="joblayouttoken displayDTM "><div class="inner"><div class="row"><div class="col-xs-12 fontalign-left">
<span class="joblayouttoken-label" role="heading" aria-level="2">Job Title: </span><span xml:lang="en-US" lang="en-US" class="rtltextaligneligible">${title}</span></div></div></div></div>
<div class="joblayouttoken displayDTM "><div class="inner"><div class="row"><div class="col-xs-12 fontalign-left">
<span class="joblayouttoken-label" role="heading" aria-level="2">Job Location (Long): </span><span xml:lang="en-US" lang="en-US" class="rtltextaligneligible"></span></div></div></div></div>
<div class="joblayouttoken displayDTM "><div class="inner"><div class="row"><div class="col-xs-12 fontalign-left">
<span class="joblayouttoken-label" role="heading" aria-level="2">Job Description: </span><span xml:lang="en-US" lang="en-US" class="rtltextaligneligible"><p><span><strong>What awaits you?</strong></span></p><ul><li><span>Service warehouse robots ${id}</span></li></ul></span></div></div></div></div>
</div></body></html>`;
const gone = () => new Response(null, {status: 302, headers: {location: `https://${HOST}/errorpage/?errortype=Exception`}});

const rowsOf = (n, from = 1300100) => Array.from({length: n}, (_, i) => ({id: String(from + i), title: `Field Service Technician ${from + i}`}));
// A career site of `rows`, `size` per page, in the given layout; `detail(id, url)` answers each job page.
function siteNet({rows, size = 25, layout = 'table', total: reported, brand = '', detail = (id, url) => html(classicJob({id, url})), unify = false, unifyTotal}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, search: url.search, method: init.method || 'GET', accept: init.headers.Accept, redirect: init.redirect, body: init.body});
  assert.equal(url.hostname, HOST);
  if (url.pathname === `${brand}/search/`) {
   assert.deepEqual([init.redirect, init.headers.Accept, url.searchParams.get('locale'), url.searchParams.get('sortColumn'), url.searchParams.get('sortDirection')], ['error', 'text/html', 'en_US', 'id', 'asc']);
   if (unify) return html(unifyPage());
   const startrow = Number(url.searchParams.get('startrow')), slice = rows.slice(startrow, startrow + size);
   return html((layout === 'tiles' ? tilePage : tablePage)({rows: slice, startrow, total: reported ?? rows.length, brand}));
  }
  if (url.pathname === '/services/recruiting/v1/jobs') {
   assert.equal(init.method, 'POST');
   const body = JSON.parse(init.body);
   assert.deepEqual([body.locale, body.sortBy, body.keywords, body.brand], ['en_US', 'date', '', '']);
   const slice = rows.slice(body.pageNumber * 10, body.pageNumber * 10 + 10);
   return json(slice.length ? {jobSearchResult: slice.map(unifyRow), totalJobs: unifyTotal ?? rows.length} : {totalJobs: unifyTotal ?? rows.length});
  }
  const m = new RegExp(`^${brand}/job/[^/]+/(\\d+)(?:-en_US)?/$`).exec(url.pathname);
  assert.ok(m, url.pathname);assert.equal(init.redirect, 'manual');assert.equal(url.search, '');
  return detail(m[1], url.href);
 };
 return {transport, log};
}
const northwind = {provider_key: 'successfactors', tenant_key: HOST, public_jobs_url: `https://${HOST}/`};
const searches = log => log.filter(l => l.path.endsWith('/search/')).map(l => new URLSearchParams(l.search).get('startrow'));

// ---------- classic sites ----------
test('a classic site is read page by page in job-ID order, and each posting is hydrated from its job page', async () => {
 // Job 1300107 was filled between listing and detail: the site redirects to its error page.
 const {transport, log} = siteNet({rows: rowsOf(60), detail: (id, url) => id === '1300107' ? gone() : html(classicJob({id, url}))});
 const jobs = await fetchAts(northwind, {}, transport, {now: NOW});
 assert.deepEqual(searches(log).sort(), ['0', '25', '50']);
 assert.equal(jobs.length, 59);assert.deepEqual(jobs.closed_external_job_ids, ['1300107']);
 const [first] = jobs;
 // The external ID is the job ID in the path; the URL is the job page as the site links it.
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['1300100', 'Field Service Technician 1300100', 'Novi, MI, US', `https://${HOST}/job/Novi-Field-Service-Technician-1300100-MI-48375/1300100/`]);
 assert.equal(first.description, 'Overview Service warehouse robots & train customers 1300100.');
 // datePosted is the site's local midnight as a Java date: a calendar day.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.source_posted_at_confidence], ['2026-10-27T00:00:00.000Z', 'day', 'high']);
 assert.deepEqual([first.raw_payload.hiring_organization, first.raw_payload.listing.site_name], ['Northwind Robotics', 'Northwind Robotics']);
 // Listing mode: identity, title and location from the rows only, no job page.
 const listing = siteNet({rows: rowsOf(3), detail: noNetwork});
 const listed = await fetchAts(northwind, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].location, listed[0].description, listed[0].source_posted_at_confidence, listing.log.length], [3, 'Novi, MI, US, 48375', '', 'unknown', 1]);
 // Slice hydration reads the same job pages.
 const detail = await fetchAtsDetails(northwind, listed, siteNet({rows: rowsOf(3)}).transport, {});
 assert.deepEqual(detail.jobs.map(j => j.description.slice(0, 8)), ['Overview', 'Overview', 'Overview']);
});

test('a classic tile site counts tiles from 1 on every page and takes the page size from the first page', async () => {
 const {transport, log} = siteNet({rows: rowsOf(12), size: 5, layout: 'tiles', detail: noNetwork});
 const listed = await fetchAts(northwind, {}, transport, {listing: true});
 assert.deepEqual([listed.length, searches(log).sort().join(), listed[0].location, listed[0].url], [12, '0,10,5', 'Novi, MI, US', `https://${HOST}/job/Novi-Field-Service-Technician-1300100-MI/1300100/`]);
 // One result reads "Showing 1 Job"; an empty site answers "no results".
 const one = async () => html(tilePage({rows: rowsOf(1)}).replace(/Showing 1 to 1 of 1 Jobs/, 'Showing 1 Job'));
 assert.equal((await fetchAts(northwind, {}, one, {listing: true})).length, 1);
 assert.deepEqual(await fetchAts(northwind, {}, siteNet({rows: [], layout: 'tiles'}).transport), []);
 // A tile that does not count from 1, or a page whose first position is not its startrow, is not a listing.
 const renumbered = async () => html(tilePage({rows: rowsOf(2)}).replace(/data-row-index="1"/, 'data-row-index="26"'));
 await assert.rejects(fetchAts(northwind, {}, renumbered, {listing: true}), /ats_invalid_inventory/);
 const shifted = siteNet({rows: rowsOf(7), size: 5, layout: 'tiles'});
 const stale = async (u, init) => new URL(u).searchParams.get('startrow') === '5' ? html(tilePage({rows: rowsOf(2, 1300105), startrow: 0, total: 7})) : shifted.transport(u, init);
 await assert.rejects(fetchAts(northwind, {}, stale, {listing: true}), /ats_invalid_inventory/);
});

test('a brand site is read under its brand path and may list a sister brand\'s jobs on the same host', async () => {
 const brand = {provider_key: 'successfactors', tenant_key: `${HOST}/robotics`, public_jobs_url: `https://${HOST}/robotics/`};
 const rows = rowsOf(3);
 const transport = async (u, init) => {
  const url = new URL(u);
  if (url.pathname === '/robotics/search/') return html(tablePage({rows}).replace(/href="\/job\//g, 'href="/robotics/job/').replace('href="/robotics/job/Novi-Field-Service-Technician-1300102', 'href="/Northwind-Cryo/job/Novi-Field-Service-Technician-1300102'));
  assert.match(url.pathname, /^\/(robotics|Northwind-Cryo)\/job\//);
  return html(classicJob({id: url.pathname.split('/').at(-2), url: url.href}));
 };
 const jobs = await fetchAts(brand, {}, transport, {now: NOW});
 assert.deepEqual(jobs.map(j => new URL(j.url).pathname.split('/')[1]), ['robotics', 'robotics', 'Northwind-Cryo']);
});

test('a classic site fails closed when its pages disagree, run short, repeat a posting or lose their total', async () => {
 // The total moved between pages, a short middle page, a repeated posting, a page past the end.
 const rows = rowsOf(60);
 const moved = siteNet({rows});
 await assert.rejects(fetchAts(northwind, {}, async (u, init) => new URL(u).searchParams.get('startrow') === '50' ? html(tablePage({rows: rows.slice(50), startrow: 50, total: 61})) : moved.transport(u, init), {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, async (u, init) => new URL(u).searchParams.get('startrow') === '25' ? html(tablePage({rows: rows.slice(25, 49), startrow: 25, total: 60})) : moved.transport(u, init), {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, siteNet({rows: [...rowsOf(25), rowsOf(1)[0], ...rowsOf(4, 1400000)]}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, siteNet({rows: rowsOf(26), total: 51}).transport, {listing: true}), /ats_inventory_incomplete/);
 // A page with rows and no total, or neither rows nor a "no results" notice, is unknown coverage.
 await assert.rejects(fetchAts(northwind, {}, async () => html(tablePage({rows: rowsOf(2)}).replace(/class="paginationLabel"/, 'class="label"')), {listing: true}), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwind, {}, async () => html(`${head()}<body><div id="content">Maintenance</div></body></html>`), {listing: true}), /ats_invalid_inventory/);
 // A label whose range disagrees with the rows it shows.
 await assert.rejects(fetchAts(northwind, {}, async () => html(tablePage({rows: rowsOf(2)}).replace('<b>1 – 2</b>', '<b>1 – 3</b>')), {listing: true}), /ats_invalid_inventory/);
 // A row whose link is not a job page on this host has no identity.
 await assert.rejects(fetchAts(northwind, {}, async () => html(tablePage({rows: rowsOf(1)}).replace(/href="\/job\//g, 'href="https://evil.example/job/')), {listing: true}), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwind, {}, siteNet({rows: rowsOf(SF_MAX_POSTINGS + 1), size: 50}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwind, {}, async () => new Response('', {status: 503})), /ats_http_503/);
});

test('a page that is not this locale\'s Career Site Builder page is not this board', async () => {
 // A site that does not publish the locale answers in its default language.
 await assert.rejects(fetchAts(northwind, {}, async () => html(tablePage({rows: rowsOf(2), lang: 'de-DE'})), {listing: true}), /ats_career_site_unverified/);
 // Another careers platform on the same host.
 await assert.rejects(fetchAts(northwind, {}, async () => html('<html lang="en-US"><head><title>Jobs</title></head><body><a href="/job/x/1/">x</a></body></html>'), {listing: true}), /ats_career_site_unverified/);
 const german = {...northwind, tenant_key: `${HOST}?locale=de_DE`};
 const de = await fetchAts(german, {}, async u => { assert.equal(new URL(u).searchParams.get('locale'), 'de_DE'); return html(tablePage({rows: rowsOf(2), lang: 'de-DE'}).replace(/Results <b>/, 'Ergebnisse <b>').replace(/<\/b> of <b>/, '</b> von <b>')); }, {listing: true});
 assert.equal(de.length, 2);
});

// ---------- Unify sites ----------
test('a Unify site is read from its job search service by date order, with bodies from the layout fields', async () => {
 const {transport, log} = siteNet({rows: rowsOf(23), unify: true, detail: id => html(id === '1300104' ? `${head()}<link rel="canonical" href="https://${HOST}/job///" /><body><p class="jobErrMsg"><strong>You can't view this job because it's not available at this time.</strong></p></body>` : unifyJob({id}))});
 const jobs = await fetchAts(northwind, {}, transport, {now: NOW});
 const pages = log.filter(l => l.method === 'POST').map(l => JSON.parse(l.body).pageNumber).sort();
 assert.deepEqual(pages, [0, 1, 2]);
 assert.deepEqual([jobs.length, jobs.closed_external_job_ids], [22, ['1300104']]);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.url, first.location], ['1300100', `https://${HOST}/job/Field-Service-Technician-1300100/1300100-en_US/`, 'Novi, MI, USA, 48375']);
 assert.equal(first.description, 'Job Description: What awaits you? Service warehouse robots 1300100');
 // The en_US posting start date (M/D/YY) is the posting day.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision], ['2026-10-27T00:00:00.000Z', 'day']);
 // An empty site reports totalJobs 0.
 assert.deepEqual(await fetchAts(northwind, {}, siteNet({rows: [], unify: true}).transport), []);
});

test('a Unify site fails closed on a moved total, a row without a job ID, a missing total or a brand path', async () => {
 const rows = rowsOf(23);
 await assert.rejects(fetchAts(northwind, {}, siteNet({rows, unify: true, unifyTotal: 24}).transport, {listing: true}), /ats_inventory_incomplete/);
 const base = siteNet({rows, unify: true});
 const drift = async (u, init) => init.body && JSON.parse(init.body).pageNumber === 2 ? json({jobSearchResult: rows.slice(20).map(unifyRow), totalJobs: 22}) : base.transport(u, init);
 await assert.rejects(fetchAts(northwind, {}, drift, {listing: true}), /ats_inventory_incomplete/);
 // A posting the service lists without an ID cannot be identified: the board is unknown coverage.
 const noId = async (u, init) => init.body ? json({jobSearchResult: [unifyRow(rows[0]), {response: {unifiedStandardTitle: 'Technical Trainer', supportedLocales: ['en_US']}}], totalJobs: 2}) : html(unifyPage());
 await assert.rejects(fetchAts(northwind, {}, noId, {listing: true}), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwind, {}, async (u, init) => init.body ? json({error: {code: 'Error'}}) : html(unifyPage()), {listing: true}), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwind, {}, async (u, init) => init.body ? new Response('{"totalJobs":0}', {status: 401}) : html(unifyPage()), {listing: true}), /ats_http_401/);
 // A brand path on a Unify host: no service request is known to be scoped to the brand.
 await assert.rejects(fetchAts({...northwind, tenant_key: `${HOST}/robotics`, public_jobs_url: `https://${HOST}/robotics`}, {}, async () => html(unifyPage()), {listing: true}), /ats_inventory_unverifiable/);
});

// ---------- job pages ----------
test('job pages: JSON-LD first, every microdata location, identity by canonical link, and unknown bodies', async () => {
 const one = rowsOf(1), read = async page => (await fetchAts(northwind, {}, siteNet({rows: one, detail: (id, url) => html(typeof page === 'function' ? page(id, url) : page)}).transport, {now: NOW}))[0];
 const ld = await read((id, url) => classicJob({id, url, jsonld: {'@type': 'JobPosting', title: 'Field Service Lead', description: '<p>Lead the field team.</p>', datePosted: '2026-10-20T04:00:00.000Z'}}));
 assert.deepEqual([ld.title, ld.description, ld.source_posted_at], ['Field Service Lead', 'Lead the field team.', '2026-10-20T00:00:00.000Z']);
 const multi = await read((id, url) => classicJob({id, url, places: [['Novi', 'MI', 'US'], ['Toledo', 'OH', 'US'], ['Novi', 'MI', 'US']]}));
 assert.equal(multi.location, 'Novi, MI, US; Toledo, OH, US');
 // A posting with no date, or a future one, has no date.
 assert.deepEqual([(await read((id, url) => classicJob({id, url, posted: ''}))).source_posted_at_confidence, (await read((id, url) => classicJob({id, url, posted: 'Mon Jan 04 07:00:00 UTC 2027'}))).source_posted_at], ['unknown', null]);
 // Another job's page, a page without a canonical link or a body: unknown, never empty.
 await assert.rejects(read((id, url) => classicJob({id, url: url.replace(`/${id}/`, '/1399999/')})), /ats_detail_identity_mismatch/);
 await assert.rejects(read((id, url) => classicJob({id, url}).replace(/<link rel="canonical"[^>]*>/, '')), /ats_invalid_detail/);
 await assert.rejects(read((id, url) => classicJob({id, url}).replace(/<span class="jobdescription"[\s\S]*?<\/p><\/span>/, '')), /ats_invalid_detail/);
 // A redirect anywhere but the site's error page is refused, not read.
 await assert.rejects(fetchAts(northwind, {}, siteNet({rows: one, detail: () => new Response(null, {status: 301, headers: {location: 'https://evil.example/job/x/1300100/'}})}).transport), /ats_redirect_refused/);
 // A job page is requested only at the entry's own URL, re-checked against the job-page shape on the tenant host.
 const board = successfactorsBoard(HOST, `https://${HOST}/`);
 assert.throws(() => successfactorsDetailUrl(board, {external_job_id: '1300100', url: 'https://evil.example/job/x/1300100/'}), /ats_detail_identity_mismatch/);
 assert.throws(() => successfactorsDetailUrl(board, {external_job_id: '1300100', url: `https://${HOST}/job/x/1300101/`}), /ats_detail_identity_mismatch/);
 assert.throws(() => successfactorsDetailUrl(board, {external_job_id: '1300100', url: `https://${HOST}/job/x/1300100/?next=https://evil.example`}), /ats_detail_identity_mismatch/);
 assert.equal(successfactorsDetailUrl(board, {external_job_id: '1300100', url: `https://${HOST}/job/Maker&apos;s-Mark-Diplomat/1300100/`}), `https://${HOST}/job/Maker&apos;s-Mark-Diplomat/1300100/`);
});

// ---------- tenants ----------
test('SuccessFactors tenants: the career site host, a brand path, a locale, and the recorded board URL on that host', async () => {
 const pick = b => [b.host, b.brand, b.locale, b.tenant, b.board_url];
 assert.deepEqual(pick(successfactorsBoard('Jobs.Northwind.example', 'https://jobs.northwind.example/job_search?locale=en_US')), [HOST, null, 'en_US', HOST, `https://${HOST}/search/`]);
 assert.deepEqual(pick(successfactorsBoard(`${HOST}/robotics`, `https://${HOST}/Robotics/`)), [HOST, 'robotics', 'en_US', `${HOST}/robotics`, `https://${HOST}/robotics/search/`]);
 assert.deepEqual(pick(successfactorsTenant(`${HOST}?locale=de_DE`)), [HOST, null, 'de_DE', `${HOST}?locale=de_DE`, `https://${HOST}/search/?locale=de_DE`]);
 for (const [tenant_key, public_jobs_url] of [
  [HOST, null],                                                          // no recorded board URL
  ['SCOA', 'https://career4.successfactors.com/portalcareer?company=SCOA'], // a legacy portal's company ID
  ['northwindco', `https://${HOST}/`], ['northwind-global-job-market', `https://${HOST}/`],
  ['career4.successfactors.com', 'https://career4.successfactors.com/'], ['rmk-map-12.jobs2web.com', 'https://rmk-map-12.jobs2web.com/'],
  ['localhost', 'https://localhost/'], ['10.0.0.8', 'https://10.0.0.8/'], ['jobs.northwind.internal', 'https://jobs.northwind.internal/'],
  [`https://${HOST}`, `https://${HOST}/`], [`${HOST}/search`, `https://${HOST}/search`], [`${HOST}/a/b`, `https://${HOST}/a/b`],
  [`${HOST}?locale=english`, `https://${HOST}/`], [`${HOST}?q=engineer`, `https://${HOST}/`],
  [HOST, 'https://careers.northwind.example/'],                           // another host
  [HOST, `http://${HOST}/`], [HOST, `https://${HOST}:8443/`], [HOST, `https://user@${HOST}/`],
  [HOST, `https://${HOST}/robotics/`],                                    // a brand board the key does not name
  [`${HOST}/robotics`, `https://${HOST}/cryo/`],                          // another brand path
 ]) await assert.rejects(fetchAts({provider_key: 'successfactors', tenant_key, public_jobs_url}, {}, noNetwork), /unsupported_or_unresolved_ats/, `${tenant_key} ${public_jobs_url}`);
});

test('SuccessFactors helpers: posting days, search page metadata and self-identifying links', () => {
 assert.deepEqual(['Wed Oct 28 07:00:00 UTC 2026', 'Fri Oct 16 02:00:00 UTC 2026', '2026-10-01T04:00:00.000Z', 'Mon Feb 30 07:00:00 UTC 2026', 'soon', ''].map(v => successfactorsPostedDay(v, NOW)),
  ['2026-10-28T00:00:00.000Z', '2026-10-16T00:00:00.000Z', '2026-10-01T00:00:00.000Z', null, null, null]);
 const board = successfactorsBoard(HOST, `https://${HOST}/`);
 const page = successfactorsSearchPage(board, tablePage({rows: rowsOf(2), total: 1234}), 0);
 assert.deepEqual([page.variant, page.layout, page.total, page.from, page.rows.length, page.site_name, page.rows[0].date_text], ['classic', 'table', 1234, 1, 2, 'Northwind Robotics', 'Oct 27, 2026']);
 assert.deepEqual(successfactorsSearchPage(board, unifyPage()), {variant: 'unify', site_name: 'Northwind Robotics'});
 assert.deepEqual(successfactorsUrl(`https://${HOST}/job/Field-Service-Technician/149752-en_US/`), {host: HOST, locale: 'en_US', job_id: '149752'});
 assert.deepEqual(successfactorsUrl(`https://${HOST}/services/recruiting/v1/jobs`), {host: HOST, locale: 'en_US', job_id: null});
 for (const url of [`https://${HOST}/job/Novi-Technician-MI/1300100/`, `http://${HOST}/job/x/149752-en_US/`, 'https://career4.successfactors.com/job/x/1-en_US/', `https://${HOST}/search/?q=`]) assert.equal(successfactorsUrl(url), null, url);
});
