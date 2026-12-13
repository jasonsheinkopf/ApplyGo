// iCIMS career portals through fetchAts. No network: every response is a synthetic fixture for a
// fictional employer in the shape the live portals serve (server-rendered search pages, and
// posting pages carrying a JSON-LD JobPosting).
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {icimsBoard, icimsUrl, icimsPlaces, icimsPostedDay, icimsListingPage, icimsDetailUrl, ICIMS_PAGES} from './icims-boards.mjs';

const html = (body, status = 200) => new Response(body, {status, headers: {'Content-Type': 'text/html;charset=UTF-8'}});
const noNetwork = async () => assert.fail('no request may be made');
const NOW = Date.parse('2026-10-28T11:06:30.000Z');

test('iCIMS is a registered whole-board provider', () => {
 assert.ok(providers.includes('icims'));assert.equal(RECENCY_WINDOW_PROVIDERS.has('icims'), false);
});

// ---------- fixtures ----------
const PORTAL = 'careers-northwind';
// One search results card, as the portal renders it.
const card = ({id, title, host = `${PORTAL}.icims.com`, location = 'US-MI-Novi', label = 'Job Locations'}) => `<li class="iCIMS_JobCardItem">
<div class="row">
<div class="col-xs-6 header left">
${location === null ? '' : `<span class="sr-only field-label">${label}</span>\n<span >\n${location}</span>`}
</div>
<div class="col-xs-6 header right">
<span class="sr-only field-label">Posted Date</span>
<span title="10/27/2026 6:33 PM">
13 hours ago<span class="sr-only">(10/27/2026 6:33 PM)</span></span>
</div>
<div class="col-xs-12 title">
<a href="https://${host}/jobs/${id}/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/job?in_iframe=1" class="iCIMS_Anchor" title="${id} - ${title}">
<span class="sr-only field-label">Title</span>
<h3 >
${title}</h3>
</a>
</div>
<div class="col-xs-12 description">
Northwind Robotics builds &amp; services warehouse robots...</div>
<div class="col-xs-12 additionalFields">
<dl class="iCIMS_JobHeaderGroup">
<div class="iCIMS_JobHeaderTag">
<dt class="iCIMS_JobHeaderField">ID</dt>
<dd class="iCIMS_JobHeaderData"><span >
2026-${id}</span>
</dd>
</div>
</dl>
</div>
</div>
</li>`;
const positionTypes = selected => `<select id="jsb_f_positiontype_s" name="searchPositionType" >
<option value="" ${selected ? '' : 'selected="selected"'}> (All) </option>
${[['24216', 'Northwind Robotics Michigan, Inc.'], ['24217', 'Northwind Robotics Ohio, Inc.']].map(([v, n]) => `<option value="${v}" ${v === selected ? 'selected="selected"' : ''}>${n}</option>`).join('\n')}
</select>`;
const searchPage = ({rows, page = 0, pages = 1, selected = null, portal = 'Northwind Robotics'}) => `<!DOCTYPE html><html><head>
<meta name="description" content="View all current positions at ${portal} across all categories and locations. See a position you like? Contact us and apply today!"/>
</head><body>
<div class="iCIMS_MainWrapper iCIMS_ListingsPage  ">
<form name="searchForm">${positionTypes(selected)}</form>
${pages ? `<div class="container-fluid iCIMS_SearchResultsHeader"><div class="row"><div class="pull-left">
<h2 class="iCIMS_SubHeader iCIMS_SubHeader_Jobs">
Search Results
Page ${page + 1} of ${pages}
</h2></div></div></div>
<ul class="container-fluid iCIMS_JobsTable">
${rows.map(card).join('\n')}
</ul>
<div class="iCIMS_PagingBatch "><a href="https://${PORTAL}.icims.com/jobs/search?pr=0&amp;in_iframe=1" class="selected"><span class="sr-only">Page</span>
1
<span class="sr-only">
of ${pages} , Current Page
</span></a></div>` : `<div tabindex="-1" class="iCIMS_Message iCIMS_ErrorMessage iCIMS_GenericMessage">
Sorry, no jobs were found that match your search criteria. Please try other selections.
</div>`}
</div></body></html>`;
const posting = (id, extra = {}) => ({validThrough: '2027-10-27T04:00:00.000Z', employmentType: 'FULL_TIME', '@type': 'JobPosting',
 baseSalary: {minValue: 6250, maxValue: 6250, '@type': 'MonetaryAmount', currency: 'USD'}, salaryCurrency: 'USD',
 description: `<h2>OVERVIEW</h2>\n<p>Service <strong>warehouse robots</strong> &amp; train customers ${id}.</p>\n<h2>RESPONSIBILITIES</h2><ul><li>Travel to sites</li></ul>`,
 title: `Field Service Technician ${id}`, '@context': 'http://schema.org', url: `https://${PORTAL}.icims.com/jobs/${id}/field-service-technician/job`,
 hiringOrganization: {'@type': 'Organization', name: 'Northwind Robotics, Inc.'},
 jobLocation: [{address: {addressCountry: 'US', streetAddress: 'UNAVAILABLE', '@type': 'PostalAddress', postalCode: 'UNAVAILABLE', addressLocality: 'Novi', addressRegion: 'MI'}, '@type': 'Place'}],
 datePosted: '2026-10-27T04:00:00.000Z', ...extra});
const jobPage = (id, extra = {}, header = 'US-MI-Novi') => `<!DOCTYPE html><html><head>
<script type="application/ld+json">${JSON.stringify(posting(id, extra))}</script>
</head><body><div class="iCIMS_MainWrapper iCIMS_JobPage">
<div class="col-xs-6 header left">${header ? `<span class="sr-only field-label">Job Locations</span>\n<span >\n${header}</span>` : ''}</div>
<h1 class="iCIMS_Header">Field Service Technician ${id}</h1>
</div></body></html>`;
// A portal of `rows`, `size` per page; `detail(id)` answers each posting page.
function portalNet({rows, size = 20, selected = null, detail = id => html(jobPage(id)), host = `${PORTAL}.icims.com`, pages: reported}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({host: url.hostname, path: url.pathname, search: url.search, accept: init.headers.Accept, redirect: init.redirect});
  assert.equal(init.redirect, 'error');assert.equal(init.headers.Accept, 'text/html');
  if (url.pathname === '/jobs/search') {
   assert.equal(url.hostname, host);
   assert.deepEqual([url.searchParams.get('ss'), url.searchParams.get('in_iframe'), url.searchParams.get('searchPositionType')], ['1', '1', selected]);
   const pr = Number(url.searchParams.get('pr')), pages = reported ?? Math.ceil(rows.length / size), slice = rows.slice(pr * size, pr * size + size);
   return html(searchPage({rows: slice, page: pr, pages: slice.length ? pages : 0, selected}));
  }
  const m = /^\/jobs\/(\d+)\/job$/.exec(url.pathname);
  assert.ok(m, url.pathname);assert.equal(url.searchParams.get('in_iframe'), '1');
  return detail(m[1], url.hostname);
 };
 return {transport, log};
}
const rowsOf = (n, from = 5100) => Array.from({length: n}, (_, i) => ({id: String(from + i), title: `Field Service Technician ${from + i}`}));
const northwind = {provider_key: 'icims', tenant_key: PORTAL, public_jobs_url: `https://${PORTAL}.icims.com/jobs/search?ss=1&hashed=-123456789`};

// ---------- listing ----------
test('iCIMS reads every search page of the portal and hydrates each posting from its JSON-LD', async () => {
 // Job 5107 was filled between listing and detail: iCIMS answers 410 Gone.
 const {transport, log} = portalNet({rows: rowsOf(45), detail: id => id === '5107' ? html('<html>This job is no longer available</html>', 410) : html(jobPage(id))});
 const jobs = await fetchAts(northwind, {}, transport, {now: NOW});
 const searches = log.filter(l => l.path === '/jobs/search').map(l => new URL(`https://x${l.path}${l.search}`).searchParams.get('pr'));
 assert.deepEqual(searches.sort(), ['0', '1', '2']);
 assert.equal(jobs.length, 44);assert.deepEqual(jobs.closed_external_job_ids, ['5107']);
 const [first] = jobs;
 // The external ID is the job ID in the posting path, not the "2026-5100" requisition label.
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['5100', 'Field Service Technician 5100', 'Novi, MI, US', 'https://careers-northwind.icims.com/jobs/5100/job']);
 assert.equal(first.description, 'OVERVIEW Service warehouse robots & train customers 5100. RESPONSIBILITIES Travel to sites');
 // datePosted is a calendar day (local midnight); employmentType maps to words.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.source_posted_at_confidence, first.employment_type], ['2026-10-27T00:00:00.000Z', 'day', 'high', 'Full-time']);
 // baseSalary names no period (this one is monthly): it is not a salary.
 assert.deepEqual([first.salary_min, first.salary_max], [null, null]);
 assert.equal(first.raw_payload.baseSalary.minValue, 6250);
 // Listing mode: identity, title and location from the cards only, no posting page.
 const listing = portalNet({rows: rowsOf(3)});
 const listed = await fetchAts(northwind, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].location, listed[0].description, listed[0].source_posted_at_confidence, listing.log.length], [3, 'Novi, MI, US', '', 'unknown', 1]);
 assert.equal(listed[0].raw_payload.portal_name, 'Northwind Robotics');
 // Slice hydration reads the same posting pages.
 const detail = await fetchAtsDetails(northwind, listed, portalNet({rows: rowsOf(3)}).transport);
 assert.deepEqual(detail.jobs.map(j => j.description.slice(0, 8)), ['OVERVIEW', 'OVERVIEW', 'OVERVIEW']);
});

test('iCIMS takes the page size from the first page and fails closed when the pages disagree', async () => {
 // A 50-per-page portal of 51 postings: two pages.
 assert.equal((await fetchAts(northwind, {}, portalNet({rows: rowsOf(51), size: 50}).transport, {listing: true})).length, 51);
 // An empty portal answers "no jobs were found" and is an empty board.
 assert.deepEqual(await fetchAts(northwind, {}, portalNet({rows: []}).transport), []);
 // A short middle page, a page past the end, a changed page count and a repeated posting are unknown coverage.
 const rows = rowsOf(45);
 const short = portalNet({rows, detail: noNetwork});
 const shortTransport = async (u, init) => new URL(u).searchParams.get('pr') === '1' ? html(searchPage({rows: rows.slice(20, 39), page: 1, pages: 3})) : short.transport(u, init);
 await assert.rejects(fetchAts(northwind, {}, shortTransport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, portalNet({rows: rowsOf(41), pages: 4}).transport, {listing: true}), /ats_inventory_incomplete/);
 const moved = async (u, init) => new URL(u).searchParams.get('pr') === '2' ? html(searchPage({rows: rows.slice(40), page: 2, pages: 4})) : portalNet({rows}).transport(u, init);
 await assert.rejects(fetchAts(northwind, {}, moved, {listing: true}), /ats_inventory_incomplete/);
 const repeated = [...rowsOf(20), rowsOf(1)[0], ...rowsOf(4, 6000)];
 await assert.rejects(fetchAts(northwind, {}, portalNet({rows: repeated}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, portalNet({rows: rowsOf(20 * ICIMS_PAGES + 1)}).transport, {listing: true}), /ats_inventory_truncated/);
});

test('iCIMS refuses a page that is not a listing: a portal moved to another careers site, or an unknown layout', async () => {
 const redirect = `<script type="text/javascript">\nwindow.top.location.href = 'https:\\/\\/careers.northwind.example\\/jobs';\n</script>`;
 await assert.rejects(fetchAts(northwind, {}, async () => html(redirect)), /ats_portal_redirected/);
 await assert.rejects(fetchAts(northwind, {}, async () => html('<html><body>Please enable cookies</body></html>')), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwind, {}, async () => html(searchPage({rows: rowsOf(2)}).replace(/Page 1 of 1/, 'Results'))), /ats_invalid_inventory/);
 // A card whose link is not an iCIMS posting has no identity.
 await assert.rejects(fetchAts(northwind, {}, async () => html(searchPage({rows: rowsOf(1)}).replace(/https:\/\/careers-northwind\.icims\.com\/jobs\/5100/, 'https://evil.example/jobs/5100'))), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwind, {}, async () => new Response('', {status: 503})), /ats_http_503/);
});

// ---------- tenants ----------
test('iCIMS tenants: the portal subdomain, an optional searchPositionType, and legacy host keys', async () => {
 assert.deepEqual((({sub, tenant, board_url}) => ({sub, tenant, board_url}))(icimsBoard('Careers-Northwind')), {sub: PORTAL, tenant: PORTAL, board_url: 'https://careers-northwind.icims.com/jobs/search?ss=1'});
 assert.equal(icimsBoard('careers-northwind.icims.com', 'https://careers-northwind.icims.com/jobs').tenant, PORTAL);
 assert.equal(icimsBoard(`${PORTAL}?searchPositionType=24216`).board_url, 'https://careers-northwind.icims.com/jobs/search?ss=1&searchPositionType=24216');
 // A legacy key takes the company filter from its recorded board URL on the same portal.
 const recorded = `https://${PORTAL}.icims.com/jobs/search?searchPositionType=24216&ss=1`;
 assert.equal(icimsBoard(PORTAL, recorded).tenant, `${PORTAL}?searchPositionType=24216`);
 assert.equal(icimsBoard(`${PORTAL}?searchPositionType=24216`, recorded).tenant, `${PORTAL}?searchPositionType=24216`);
 for (const [tenant_key, public_jobs_url] of [
  ['', null], ['www', null], ['social', null], ['careers northwind', null], ['careers-northwind/jobs', null], ['https://careers-northwind.icims.com', null],
  [`${PORTAL}?searchCategory=12`, null], [`${PORTAL}?searchPositionType=abc`, null], [`${PORTAL}.icims.com.evil.example`, null],
  [PORTAL, 'https://careers-contoso.icims.com/jobs/search?ss=1'],                       // another portal
  [PORTAL, 'https://careers.northwind.example/jobs'],                                    // an employer page
  [PORTAL, `http://${PORTAL}.icims.com/jobs/search?ss=1`],
  [PORTAL, `https://${PORTAL}.icims.com:8443/jobs/search?ss=1`],
  [`${PORTAL}?searchPositionType=24217`, recorded],                                      // contradicts the recorded filter
  [PORTAL, `https://${PORTAL}.icims.com/jobs/search?ss=1&searchPositionType=x`],
  [PORTAL, `https://${PORTAL}.icims.com/jobs/search?ss=1&searchKeyword=welder`],         // a visitor's search, not a board
 ]) await assert.rejects(fetchAts({provider_key: 'icims', tenant_key, public_jobs_url}, {}, noNetwork), /unsupported_or_unresolved_ats/, `${tenant_key} ${public_jobs_url}`);
 assert.deepEqual(icimsUrl('https://Careers-Northwind.icims.com/jobs/5100/field-service-technician/job?in_iframe=1'), {sub: PORTAL, job_id: '5100', position_type: null, visitor_filter: false});
 assert.equal(icimsUrl('https://social.icims.com/job/Technician-Job-US-MI-Novi-1.html'), null);
});

test('a filtered iCIMS board must show its filter selected; an unknown option answers the whole portal', async () => {
 const tenant = {provider_key: 'icims', tenant_key: `${PORTAL}?searchPositionType=24216`};
 const ok = await fetchAts(tenant, {}, portalNet({rows: rowsOf(2), selected: '24216'}).transport, {listing: true});
 assert.deepEqual([ok.length, ok[0].raw_payload.position_type_label], [2, 'Northwind Robotics Michigan, Inc.']);
 // The portal ignored the filter (a retired option value): its whole board is not this company's.
 const ignored = async u => html(searchPage({rows: rowsOf(2)}));
 await assert.rejects(fetchAts(tenant, {}, ignored, {listing: true}), /ats_career_site_unverified/);
});

// ---------- posting pages ----------
test('iCIMS posting pages: hub links, header locations, synthetic dates, annual pay only, and unknown bodies', async () => {
 // A hub portal links each job to its own sister portal; the hub's copy has no body, so the
 // posting page is read (and the posting URL kept) on the linked portal.
 const hub = [{id: '4392', title: 'Field Service Technician', host: 'careers-northwind-cryo.icims.com'}, {id: '4391', title: 'Controls Engineer'}];
 const {transport, log} = portalNet({rows: hub, detail: (id, host) => html(host === `${PORTAL}.icims.com` && id === '4392' ? jobPage(id, {description: 'UNAVAILABLE'}) : jobPage(id, {url: `https://${host}/jobs/${id}/x/job`}))});
 const jobs = await fetchAts(northwind, {}, transport, {now: NOW});
 assert.deepEqual(jobs.map(j => j.url), ['https://careers-northwind-cryo.icims.com/jobs/4392/job', 'https://careers-northwind.icims.com/jobs/4391/job']);
 assert.deepEqual(log.filter(l => l.path !== '/jobs/search').map(l => l.host).sort(), ['careers-northwind-cryo.icims.com', 'careers-northwind.icims.com']);
 const one = rowsOf(1), read = async detail => (await fetchAts(northwind, {}, portalNet({rows: one, detail: () => html(detail)}).transport, {now: NOW}))[0];
 // Several locations in the portal header; the JSON-LD's padded addresses only as a last resort.
 assert.equal((await read(jobPage('5100', {}, 'US-VA-Arlington | US-MD-Ellicott City | US-Remote'))).location, 'Arlington, VA, US; Ellicott City, MD, US; Remote, US');
 assert.equal((await fetchAts(northwind, {}, portalNet({rows: [{...one[0], location: null}], detail: () => html(jobPage('5100', {jobLocation: [{address: {addressLocality: 'VA-Arlington\nUS-MD-Ellicott City', addressRegion: 'UNAVAILABLE', addressCountry: 'US'}}, {address: {addressLocality: 'Ellicott City', addressRegion: 'MD', addressCountry: 'US'}}]}, null))}).transport, {now: NOW}))[0].location, 'Ellicott City, MD, US');
 // A portal with no posting date writes "now minus two years" (validThrough three years on): no date.
 const synthetic = await read(jobPage('5100', {datePosted: '2024-10-28T11:06:17.071Z', validThrough: '2027-10-28T11:06:17.071Z'}));
 assert.deepEqual([synthetic.source_posted_at, synthetic.source_posted_at_confidence, synthetic.source_posted_at_precision], [null, 'unknown', null]);
 // Only a baseSalary that names a yearly unit is a salary.
 const annual = await read(jobPage('5100', {baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {'@type': 'QuantitativeValue', minValue: 72000, maxValue: 80000, unitText: 'YEAR'}}}));
 assert.deepEqual([annual.salary_min, annual.salary_max, annual.salary_currency], [72000, 80000, 'USD']);
 const hourly = await read(jobPage('5100', {baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {minValue: 23.5, maxValue: 28.5, unitText: 'HOUR'}}}));
 assert.deepEqual([hourly.salary_min, hourly.employment_type], [null, 'Full-time']);
 // No JobPosting, a body-less copy, another job ID, or a mangled JSON-LD block: the body is unknown.
 await assert.rejects(read('<html><body>Maintenance</body></html>'), /ats_invalid_detail/);
 await assert.rejects(read(jobPage('5100', {description: 'UNAVAILABLE'})), /ats_invalid_detail/);
 await assert.rejects(read(jobPage('5100', {url: `https://${PORTAL}.icims.com/jobs/5999/other/job`})), /ats_detail_identity_mismatch/);
 await assert.rejects(read(jobPage('5100').replace('"@type":"JobPosting"', '"@type":"JobPosting",')), /ats_invalid_detail/);
 // A posting page is requested only at the entry's own URL, re-checked against the portal rule.
 assert.throws(() => icimsDetailUrl({external_job_id: '5100', url: 'https://evil.example/jobs/5100/job'}), /ats_detail_identity_mismatch/);
 assert.throws(() => icimsDetailUrl({external_job_id: '5100', url: 'https://careers-northwind.icims.com/jobs/5101/job'}), /ats_detail_identity_mismatch/);
});

test('iCIMS helpers: portal place strings, posting days and listing metadata', () => {
 assert.deepEqual(['US-MI-Romulus', 'US-CA-', 'US-Remote', 'US', 'US-NY-Springfield Gardens | US-WA-SeaTac', 'US-PA-Wilkes-Barre'].map(icimsPlaces),
  ['Romulus, MI, US', 'CA, US', 'Remote, US', 'US', 'Springfield Gardens, NY, US; SeaTac, WA, US', 'Wilkes-Barre, PA, US']);
 assert.equal(icimsPostedDay({datePosted: '2026-10-13T04:00:00.000Z', validThrough: '2027-10-13T04:00:00.000Z'}, NOW), '2026-10-13T00:00:00.000Z');
 assert.equal(icimsPostedDay({datePosted: '2027-01-01T05:00:00.000Z'}, NOW), null, 'a future date is no date');
 assert.equal(icimsPostedDay({datePosted: 'soon'}, NOW), null);
 const page = icimsListingPage(icimsBoard(PORTAL), searchPage({rows: rowsOf(2), portal: 'Northwind Robotics &amp; Controls'}));
 assert.deepEqual([page.page, page.pages, page.rows.length, page.rows[0].portal_name, page.rows[0].host, page.rows[0].posted_text], [0, 1, 2, 'Northwind Robotics & Controls', 'careers-northwind.icims.com', '13 hours ago (10/27/2026 6:33 PM)']);
});
