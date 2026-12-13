// Hosted boards (Workable, Jobvite, Paylocity, Paycom) through fetchAts. No network: every response
// is a small fixture for a fictional employer, cut down from the shape the live boards serve
// (recorded October 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {workableBoard, workableUrl, jobviteBoard, jobviteUrl, jobviteSearchPage, paylocityBoard, paylocityUrl, paycomBoard, paycomUrl, paycomSession} from './hosted-boards.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
const html = (body, status = 200) => new Response(body, {status, headers: {'Content-Type': 'text/html; charset=utf-8'}});
const redirect = (location, status = 302) => new Response('', {status, headers: {Location: location}});
const noNetwork = async () => assert.fail('no request may be made');
const NOW = Date.parse('2026-10-28T12:00:00.000Z');

test('the four hosted-board providers are registered whole-board providers', () => {
 for (const p of ['workable', 'jobvite', 'paylocity', 'paycom']) { assert.ok(providers.includes(p), p); assert.equal(RECENCY_WINDOW_PROVIDERS.has(p), false, p); }
});

// ---------- Workable ----------
const SLUG = 'northwind-robotics';
const wkRow = (n, extra = {}) => ({id: 6100000 + n, shortcode: `NW${String(n).padStart(8, '0')}`, title: `Robotics Engineer ${n}`, remote: false,
 location: {city: 'Boston', country: 'United States', countryCode: 'US', region: 'Massachusetts'},
 locations: [{city: 'Boston', country: 'United States', countryCode: 'US', hidden: false, region: 'Massachusetts'}],
 state: 'published', isInternal: false, code: '', published: '2026-10-21T00:00:00.000Z', type: 'full', language: 'en', department: ['Engineering'], workplace: 'on_site', ...extra});
const wkDetail = (n, extra = {}) => ({...wkRow(n), salary_from: 140000, salary_to: 175000, salary_currency_iso_code: 'USD', salary_frequency: 'year',
 description: `<p><strong>About us</strong></p><p>Build warehouse robots &amp; their fleets ${n}.</p>`, requirements: '<ul><li>5+ years of C++</li></ul>', benefits: '<p>Health insurance</p>', ...extra});
// A board of `rows`, `size` a page, paged by an opaque token; `detail(code)` answers each posting.
function workableNet({rows, size = 10, total = rows.length, detail = code => json(wkDetail(Number(code.slice(2))))}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, redirect: init.redirect});
  assert.equal(url.origin, 'https://apply.workable.com');assert.equal(init.redirect, 'error');
  if (url.pathname === `/api/v3/accounts/${SLUG}/jobs`) {
   assert.equal(init.method, 'POST');
   const body = JSON.parse(init.body), at = body.token ? Number(Buffer.from(body.token, 'base64').toString()) : 0;
   const page = rows.slice(at, at + size);
   return json({total, results: page, ...(at + size < rows.length ? {nextPage: Buffer.from(String(at + size)).toString('base64')} : {})});
  }
  const m = new RegExp(`^/api/v2/accounts/${SLUG}/jobs/([A-Z0-9]+)$`).exec(url.pathname);
  assert.ok(m, url.pathname);
  return detail(m[1]);
 };
 return {transport, log};
}
const rowsOf = n => Array.from({length: n}, (_, i) => wkRow(i + 1));
const northwindWorkable = {provider_key: 'workable', tenant_key: SLUG, public_jobs_url: `https://apply.workable.com/${SLUG}/`};

test('Workable pages the board search by token and hydrates each posting from its API detail', async () => {
 // Posting 3 closed between listing and detail.
 const {transport, log} = workableNet({rows: rowsOf(24), detail: code => code === 'NW00000003' ? json({error: 'Not found'}, 404) : json(wkDetail(Number(code.slice(2))))});
 const jobs = await fetchAts(northwindWorkable, {}, transport, {now: NOW});
 const searches = log.filter(l => l.method === 'POST');
 assert.equal(searches.length, 3);
 assert.deepEqual(searches[0].body, {query: '', department: [], location: [], workplace: [], worktype: []});
 assert.equal(searches[1].body.token, Buffer.from('10').toString('base64'));
 assert.equal(jobs.length, 23);assert.deepEqual(jobs.closed_external_job_ids, ['NW00000003']);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['NW00000001', 'Robotics Engineer 1', 'Boston, Massachusetts, United States', `https://apply.workable.com/${SLUG}/j/NW00000001/`]);
 assert.equal(first.description, 'About us Build warehouse robots & their fleets 1. 5+ years of C++ Health insurance');
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.source_posted_at_confidence, first.employment_type], ['2026-10-21T00:00:00.000Z', 'day', 'high', 'Full-time']);
 assert.deepEqual([first.salary_min, first.salary_max, first.salary_currency], [140000, 175000, 'USD']);
 // Listing mode: no detail request.
 const listing = workableNet({rows: rowsOf(3)});
 const listed = await fetchAts(northwindWorkable, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].description, listing.log.length], [3, '', 1]);
 // Slice hydration reads the same details.
 const detail = await fetchAtsDetails(northwindWorkable, listed, workableNet({rows: rowsOf(3)}).transport);
 assert.deepEqual(detail.jobs.map(j => j.salary_min), [140000, 140000, 140000]);
});

test('Workable places, pay periods, unpublished postings and inventory that does not add up', async () => {
 const one = async (row, detail) => (await fetchAts(northwindWorkable, {}, workableNet({rows: [row], detail: () => json(detail)}).transport, {now: NOW}))[0];
 // A remote posting whose only location is hidden from the board keeps its primary location.
 const remote = wkRow(1, {workplace: 'remote', remote: true, location: {city: '', country: 'France', countryCode: 'FR', region: null}, locations: [{city: '', country: 'France', hidden: true}]});
 assert.equal((await fetchAts(northwindWorkable, {}, workableNet({rows: [remote]}).transport, {listing: true}))[0].location, 'France (Remote)');
 // An hourly range is not a salary; an unpublished posting is closed before detail.
 const hourly = await one(wkRow(1), wkDetail(1, {salary_from: 30, salary_to: 38, salary_frequency: 'hour'}));
 assert.deepEqual([hourly.salary_min, hourly.salary_max], [null, null]);
 const closed = await fetchAts(northwindWorkable, {}, workableNet({rows: [wkRow(1)], detail: () => json(wkDetail(1, {state: 'closed'}))}).transport);
 assert.deepEqual([closed.length, closed.closed_external_job_ids], [0, ['NW00000001']]);
 await assert.rejects(one(wkRow(1), wkDetail(2)), /ats_detail_identity_mismatch/);
 await assert.rejects(one(wkRow(1), wkDetail(1, {description: '', requirements: null, benefits: null})), /ats_invalid_detail/);
 // Fewer postings than the total, a total that changes between pages, and a board over the cap.
 await assert.rejects(fetchAts(northwindWorkable, {}, workableNet({rows: rowsOf(12), total: 13}).transport, {listing: true}), /ats_inventory_incomplete/);
 const shifting = workableNet({rows: rowsOf(12)});
 await assert.rejects(fetchAts(northwindWorkable, {}, async (u, init) => { const r = await shifting.transport(u, init); const b = await r.json(); return json(JSON.parse(init.body).token ? {...b, total: 11} : b); }, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindWorkable, {}, workableNet({rows: rowsOf(2), total: 1001}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwindWorkable, {}, workableNet({rows: [wkRow(1, {shortcode: '../x'})]}).transport, {listing: true}), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwindWorkable, {}, async () => json({results: 'none'}), {listing: true}), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindWorkable, {}, async () => new Response('error code: 1015', {status: 429}), {listing: true}), /ats_http_429/);
});

test('Workable tenants and links', async () => {
 assert.deepEqual((({slug, jobs, board_url}) => ({slug, jobs, board_url}))(workableBoard('Northwind-Robotics')), {slug: SLUG, jobs: `https://apply.workable.com/api/v3/accounts/${SLUG}/jobs`, board_url: `https://apply.workable.com/${SLUG}/`});
 for (const tenant_key of ['', 'api', 'j', 'northwind robotics', 'northwind/robotics', '-northwind', 'https://apply.workable.com/northwind', 'northwind.workable.com'])
  await assert.rejects(fetchAts({provider_key: 'workable', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(workableUrl(`https://apply.workable.com/${SLUG}/j/nw00000001/`), {slug: SLUG, code: 'NW00000001'});
 assert.deepEqual(workableUrl(`https://apply.workable.com/api/v3/accounts/${SLUG}/jobs`), {slug: SLUG, code: null});
 assert.deepEqual(workableUrl('https://northwind.workable.com/j/AB12CD34EF'), {slug: 'northwind', code: 'AB12CD34EF'});
 assert.equal(workableUrl('https://apply.workable.com/j/AB12CD34EF'), null, 'a bare job link names no account');
 assert.equal(workableUrl(`http://apply.workable.com/${SLUG}/`), null);
});

// ---------- Jobvite ----------
const JV = 'northwind';
const jvRow = ({id, title, location = 'Novi,\n Michigan'}) => `<tr>
            <td class="jv-job-list-name"><a href="/${JV}/job/${id}" title="${title}">${title}</a></td>
            <td class="jv-job-list-location">
        ${location === 'multi' ? '<div class="jv-meta">\n            3 Locations\n        </div>' : `\n            ${location}\n        `}
</td>
        </tr>`;
const jvSearch = ({rows, first = 1, total = rows.length}) => `<!doctype html><html class="no-js" lang="en-US"><head><title>Northwind Robotics Careers</title></head>
<body class="jv-desktop jv-page-search " ng-app="jv.careersite.desktop.app" ng-controller="JVMain">
<article class="jv-page-body" role="main"><div class="jv-wrapper">
${rows.length ? `<table class="jv-job-list jv-search-list"><thead><tr><th>Job Title</th><th>Job Location</th></tr></thead><tbody>
${rows.map(jvRow).join('\n')}
</tbody></table>
<div class="jv-pagination"><div class="jv-pagination-text">
${first}-${first + rows.length - 1} of ${total}        </div></div>` : '<p class="no-search" ng-non-bindable>No results found.</p>'}
<a class="jv-button jv-button-primary" href="/${JV}/jobs">View All</a></div></article></body></html>`;
const jvPosting = (id, extra = {}) => ({'@context': 'http://schema.org', '@type': 'JobPosting', datePosted: '2026-10-14',
 description: `<div>Program industrial robots &amp; train operators ${id}.</div><ul><li>PLC experience</li></ul>`,
 hiringOrganization: {'@type': 'Organization', name: 'Northwind Robotics'}, employmentType: 'Full-Time', industry: 'Engineering', identifier: id,
 jobLocation: [{'@type': 'Place', address: {'@type': 'PostalAddress', addressLocality: 'Novi', addressRegion: 'Michigan', addressCountry: 'United States'}}],
 title: `Controls Technician ${id}`, baseSalary: {'@type': 'MonetaryAmount', currency: '', value: {'@type': 'QuantitativeValue', minValue: '', maxValue: '', unitText: ''}}, ...extra});
const jvJobPage = (id, extra = {}) => `<!doctype html><html><body class="jv-desktop jv-page-job"><article class="jv-page-body" role="main" ng-controller="JVJobDetail"><div class="jv-wrapper">
<script type="application/ld+json">${JSON.stringify(jvPosting(id, extra), null, 1)}</script>
<h2 class="jv-header">Controls Technician ${id}</h2>
<div class="jv-job-detail-description" ng-non-bindable><h3>Description</h3><p>Program industrial robots ${id}.</p></div>
<div class="jv-job-detail-bottom-actions"><a class="jv-button jv-button-primary jv-button-apply" href="/${JV}/job/${id}/apply">Apply</a></div></div></article></body></html>`;
const jvIds = n => Array.from({length: n}, (_, i) => ({id: `oNw${String(i).padStart(4, '0')}fw`, title: `Controls Technician ${i}`}));
function jobviteNet({rows, size = 50, total = rows.length, detail = id => html(jvJobPage(id))}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, search: url.search, redirect: init.redirect});
  assert.equal(url.origin, 'https://jobs.jobvite.com');assert.equal(init.headers.Accept, 'text/html');assert.equal(init.redirect, 'manual');
  if (url.pathname === `/${JV}/search/`) {
   const p = Number(url.searchParams.get('p')), slice = rows.slice(p * size, p * size + size);
   return html(jvSearch({rows: slice, first: p * size + 1, total}));
  }
  const m = new RegExp(`^/${JV}/job/([A-Za-z0-9]+)$`).exec(url.pathname);
  assert.ok(m, url.pathname);
  return detail(m[1]);
 };
 return {transport, log};
}
const northwindJobvite = {provider_key: 'jobvite', tenant_key: JV, public_jobs_url: `https://jobs.jobvite.com/${JV}/jobs`};

test('Jobvite reads every search page and hydrates each posting from its JSON-LD', async () => {
 const rows = jvIds(120);
 // The second posting closed between listing and detail: Jobvite redirects to the careers page.
 const {transport, log} = jobviteNet({rows, detail: id => id === rows[1].id ? redirect(`https://jobs.jobvite.com/careers/${JV}/jobs?error=404`, 303) : html(jvJobPage(id))});
 const jobs = await fetchAts(northwindJobvite, {}, transport, {now: NOW});
 assert.deepEqual(log.filter(l => l.path.endsWith('/search/')).map(l => l.search).sort(), ['?p=0', '?p=1', '?p=2']);
 assert.equal(jobs.length, 119);assert.deepEqual(jobs.closed_external_job_ids, [rows[1].id]);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['oNw0000fw', 'Controls Technician oNw0000fw', 'Novi, Michigan, United States', `https://jobs.jobvite.com/${JV}/job/oNw0000fw`]);
 assert.equal(first.description, 'Program industrial robots & train operators oNw0000fw. PLC experience');
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.employment_type, first.salary_min], ['2026-10-14T00:00:00.000Z', 'day', 'Full-time', null]);
 // Listing mode: the search rows only; a multi-location row has no single place.
 const listing = jobviteNet({rows: [{id: 'oNwAAAAfw', title: 'Field Technician'}, {id: 'oNwBBBBfw', title: 'Field Technician', location: 'multi'}]});
 const listed = await fetchAts(northwindJobvite, {}, listing.transport, {listing: true});
 assert.deepEqual(listed.map(j => [j.external_job_id, j.location]), [['oNwAAAAfw', 'Novi, Michigan'], ['oNwBBBBfw', null]]);
 assert.deepEqual([listing.log.length, listed[0].raw_payload.site_name], [1, 'Northwind Robotics']);
 const detail = await fetchAtsDetails(northwindJobvite, listed, jobviteNet({rows: []}).transport);
 assert.equal(detail.jobs.length, 2);
});

test('Jobvite fails closed on pages that disagree, unknown sites and pages that are not this posting', async () => {
 assert.deepEqual(await fetchAts(northwindJobvite, {}, jobviteNet({rows: []}).transport), []);
 const rows = jvIds(60);
 await assert.rejects(fetchAts(northwindJobvite, {}, jobviteNet({rows, total: 61}).transport, {listing: true}), /ats_inventory_incomplete/);
 const short = async u => html(new URL(u).searchParams.get('p') === '1' ? jvSearch({rows: rows.slice(50, 59), first: 51, total: 60}) : jvSearch({rows: rows.slice(0, 50), total: 60}));
 await assert.rejects(fetchAts(northwindJobvite, {}, short, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindJobvite, {}, jobviteNet({rows: jvIds(2), total: 5001}).transport, {listing: true}), /ats_inventory_truncated/);
 // An unknown slug redirects to Jobvite's search portal; a page in another layout is unknown coverage.
 await assert.rejects(fetchAts(northwindJobvite, {}, async () => redirect('http://search.jobvite.com/?invalid=1')), /ats_portal_redirected/);
 await assert.rejects(fetchAts(northwindJobvite, {}, async () => html('<html><body class="jv-page-jobs">Open Jobs</body></html>')), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindJobvite, {}, async () => html(jvSearch({rows: jvIds(1)}).replace('/job/oNw0000fw', '/job/o..x'))), /ats_job_identity_missing/);
 const read = page => fetchAts(northwindJobvite, {}, jobviteNet({rows: jvIds(1), detail: () => html(page)}).transport, {now: NOW});
 await assert.rejects(read(jvJobPage('oNw9999fw')), /ats_detail_identity_mismatch/);
 // A broken JSON-LD block falls back to the rendered description of this posting.
 const broken = (await read(jvJobPage('oNw0000fw').replace('"@type": "JobPosting",', '"@type": "JobPosting",,')))[0];
 assert.deepEqual([broken.description, broken.source_posted_at], ['Program industrial robots oNw0000fw.', null]);
 await assert.rejects(read('<html><body>Maintenance</body></html>'), /ats_invalid_detail/);
 // A yearly baseSalary is a salary.
 const paid = (await read(jvJobPage('oNw0000fw', {baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {minValue: 85000, maxValue: 99000, unitText: 'YEAR'}}})))[0];
 assert.deepEqual([paid.salary_min, paid.salary_max, paid.salary_currency], [85000, 99000, 'USD']);
});

test('Jobvite tenants and links', async () => {
 assert.equal(jobviteBoard('Northwind').board_url, 'https://jobs.jobvite.com/northwind/jobs');
 for (const tenant_key of ['', 'careers', 'north wind', 'northwind/jobs', 'jobs.jobvite.com/northwind'])
  await assert.rejects(fetchAts({provider_key: 'jobvite', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(jobviteUrl('https://jobs.jobvite.com/northwind/job/oNw0000fw/apply'), {slug: 'northwind', job_id: 'oNw0000fw'});
 assert.deepEqual(jobviteUrl('https://jobs.jobvite.com/careers/northwind/jobs?error=404'), {slug: 'northwind', job_id: null});
 assert.equal(jobviteUrl('https://app.jobvite.com/CompanyJobs/Careers.aspx?c=qRlaVfw1'), null);
 const page = jobviteSearchPage(jobviteBoard(JV), jvSearch({rows: jvIds(2)}));
 assert.deepEqual([page.first, page.last, page.total, page.rows.length, page.site_name], [1, 2, 2, 2, 'Northwind Robotics']);
});

// ---------- Paylocity ----------
const GUID = '0b5c3a3e-7d2f-4c1a-9e8b-1234567890ab';
const plJob = (n, extra = {}) => ({JobId: 4600000 + n, JobTitle: `Assembly Technician ${n}`, LocationName: 'Phoenix, AZ', ShouldDisplayLocation: true, PublishedDate: '2026-10-23T15:31:50-05:00',
 Description: 'Northwind Robotics builds warehouse robots...', IsInternal: false, HiringDepartment: 'Operations',
 JobLocation: {LocationId: 4500001, ModuleId: 31000, Name: 'Phoenix, AZ', City: 'Phoenix', State: 'AZ', Zip: '85034', Country: 'USA'}, IsRemote: false, ...extra});
const plAll = (jobs, title = 'NORTHWIND ROBOTICS LLC') => `<!DOCTYPE html><html><head><title>Job Opportunities</title></head><body>
<script>
    window.pageData = ${JSON.stringify({Departments: ['All Departments', 'Operations'], Jobs: jobs, Locations: ['All Locations', 'Phoenix, AZ'], ModuleId: '31000', ModuleTitle: title, ShowInternal: false})};
    window.other = {};
</script></body></html>`;
const plPage = (n, extra = {}) => `<!DOCTYPE html><html><head><meta property="og:url" content="https://recruiting.paylocity.com/Recruiting/Jobs/Details/${4600000 + n}" /></head><body>
<script type="application/ld+json">
    ${JSON.stringify({'@context': 'https://schema.org', '@type': 'JobPosting', title: `Assembly Technician ${n}`, datePosted: '2026-10-23T15:32:01-05:00',
  hiringOrganization: {'@type': 'Organization', name: 'Northwind Robotics, LLC'}, description: `<p>Description</p><p>Assemble robot arms &amp; grippers ${n}.</p>`,
  jobLocation: {'@type': 'Place', address: {'@type': 'PostalAddress', addressLocality: 'Phoenix', addressRegion: 'AZ', postalCode: '85034', addressCountry: 'US'}},
  baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {'@type': 'QuantitativeValue', minValue: 52000.0, maxValue: 61000.0, unitText: 'YEAR'}}, ...extra})}
  </script></body></html>`;
function paylocityNet({jobs, detail = n => html(plPage(n))}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, redirect: init.redirect});
  assert.equal(url.origin, 'https://recruiting.paylocity.com');assert.equal(init.redirect, 'manual');
  if (url.pathname === `/Recruiting/Jobs/All/${GUID}`) return html(plAll(jobs));
  const m = /^\/Recruiting\/Jobs\/Details\/(\d+)$/.exec(url.pathname);
  assert.ok(m, url.pathname);
  return detail(Number(m[1]) - 4600000);
 };
 return {transport, log};
}
const northwindPaylocity = {provider_key: 'paylocity', tenant_key: GUID.toUpperCase(), public_jobs_url: `https://recruiting.paylocity.com/Recruiting/Jobs/All/${GUID}`};

test('Paylocity reads the board page data and hydrates each posting from its page', async () => {
 const jobs = [plJob(1), plJob(2, {IsRemote: true}), plJob(3), plJob(4, {IsInternal: true})];
 const {transport, log} = paylocityNet({jobs, detail: n => n === 3 ? redirect('https://recruiting.paylocity.com/Recruiting/Jobs/JobNotFound') : html(plPage(n))});
 const read = await fetchAts(northwindPaylocity, {}, transport);
 assert.deepEqual(log.map(l => l.path).sort(), [`/Recruiting/Jobs/All/${GUID}`, '/Recruiting/Jobs/Details/4600001', '/Recruiting/Jobs/Details/4600002', '/Recruiting/Jobs/Details/4600003']);
 assert.deepEqual([read.length, read.closed_external_job_ids], [2, ['4600003']], 'an internal posting is not on the public board');
 const [first, second] = read;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['4600001', 'Assembly Technician 1', 'Phoenix, AZ, US', 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001']);
 assert.equal(second.location, 'Phoenix, AZ, US (Remote)');
 assert.equal(first.description, 'Assemble robot arms & grippers 1.');
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.salary_min, first.salary_max, first.salary_currency], ['2026-10-23T20:31:50.000Z', 'instant', 52000, 61000, 'USD']);
 const listed = await fetchAts(northwindPaylocity, {}, paylocityNet({jobs}).transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].description, listed[0].raw_payload.module_title], [3, '', 'NORTHWIND ROBOTICS LLC']);
 assert.equal((await fetchAtsDetails(northwindPaylocity, listed, paylocityNet({jobs}).transport)).jobs.length, 3);
});

test('Paylocity fails closed on an unknown board, a page without its data, or another posting', async () => {
 assert.deepEqual(await fetchAts(northwindPaylocity, {}, paylocityNet({jobs: []}).transport), []);
 await assert.rejects(fetchAts(northwindPaylocity, {}, async () => redirect('https://recruiting.paylocity.com/Recruiting/Jobs/JobNotFound')), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindPaylocity, {}, async () => redirect('https://evil.example/jobs')), /ats_redirect_refused/);
 await assert.rejects(fetchAts(northwindPaylocity, {}, async () => html('<html><body>Down for maintenance</body></html>')), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindPaylocity, {}, async () => html(plAll([plJob(1, {JobId: '12/../3'})]))), /ats_job_identity_missing/);
 const read = page => fetchAts(northwindPaylocity, {}, paylocityNet({jobs: [plJob(1)], detail: () => html(page)}).transport);
 await assert.rejects(read(plPage(2)), /ats_detail_identity_mismatch/);
 await assert.rejects(read(plPage(1).replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')), /ats_invalid_detail/);
 const hourly = (await read(plPage(1, {baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {minValue: 21, maxValue: 24, unitText: 'HOUR'}}})))[0];
 assert.deepEqual([hourly.salary_min, hourly.salary_max], [null, null]);
});

test('Paylocity tenants and links', async () => {
 assert.equal(paylocityBoard(GUID.toUpperCase()).board_url, `https://recruiting.paylocity.com/Recruiting/Jobs/All/${GUID}`);
 for (const tenant_key of ['', 'northwind', `${GUID}/x`, '00000000-0000-0000-0000-00000000000g'])
  await assert.rejects(fetchAts({provider_key: 'paylocity', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(paylocityUrl(`https://recruiting.paylocity.com/recruiting/jobs/All/${GUID.toUpperCase()}/Northwind-Robotics`), {guid: GUID});
 assert.deepEqual(paylocityUrl(`https://recruiting.paylocity.com/recruiting/v2/api/feed/jobs/${GUID}`), {guid: GUID});
 assert.equal(paylocityUrl('https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001'), null, 'a posting link names no board');
});

// ---------- Paycom ----------
const KEY = '0A1B2C3D4E5F60718293A4B5C6D7E8F9';
const API = 'https://portal-applicant-tracking.us-cent.paycomonline.net';
const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const JWT = `${b64url({typ: 'JWT', alg: 'RS256'})}.${b64url({aud: '0NW42', system: 'ats', clientcode: '0NW42', exp: 1793208606})}.${'s'.repeat(40)}`;
const pcPortal = ({jwt = JWT, api = `${API}/`} = {}) => `<!DOCTYPE html><html><head><title>Job Opportunities</title></head><body><div id="9dd604be8ac90b2f"></div>
<script>    var configsFromHost = ${JSON.stringify({sessionJWT: jwt, libConfig: JSON.stringify({isDevEnvironment: false, atsPortalMantleServiceUrl: api}), locale: 'en-US'})};
    var Mountable = Sprawl('@paycom/sprawl')('Mountable');</script></body></html>`;
const pcPreview = (n, extra = {}) => ({jobId: 300000 + n, jobTitle: `Field Service Engineer ${n}`, positionType: 'Full Time', remoteType: '', locations: 'Plant 2 - Novi, MI 48375',
 description: 'Northwind Robotics is hiring...', postedOn: '', isHotJob: false, ...extra});
const pcDetail = (n, extra = {}, google = {}) => ({jobPosting: {jobId: 300000 + n, clientCode: '0NW42', jobTitle: `Field Service Engineer ${n}`, location: 'Plant 2 - Novi, MI 48375', secondaryLocations: [],
 remoteType: '', salaryRange: '$90,000.00 - $110,000.00 Salary/year', positionType: 'Full Time', description: `<p>Service robot fleets &amp; train customers ${n}.</p>`, qualifications: '<ul><li>Travel 50%</li></ul>',
 googleJobJson: JSON.stringify({'@context': 'https://schema.org/', '@type': 'JobPosting', title: `Field Service Engineer ${n}`, identifier: `J0NW42${300000 + n}`,
  url: `https://www.paycomonline.net/v4/ats/web.php/portal/${KEY}/jobs/${300000 + n}`, datePosted: '2026-10-02',
  baseSalary: {'@type': 'MonetaryAmount', currency: 'USD', value: {'@type': 'QuantitativeValue', minValue: 90000, maxValue: 110000, unitText: 'YEAR'}}, ...google}), ...extra}});
function paycomNet({rows, total = rows.length, detail = n => json(pcDetail(n)), portal = () => html(pcPortal())}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({url: `${url.origin}${url.pathname}`, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization});
  assert.equal(init.redirect, 'error');
  if (url.origin === 'https://www.paycomonline.net') { assert.equal(url.pathname, `/v4/ats/web.php/portal/${KEY}/career-page`); return portal(); }
  assert.equal(url.origin, API);assert.equal(init.headers.Authorization, JWT);
  if (url.pathname === '/api/ats/job-posting-previews/search') {
   const body = JSON.parse(init.body);
   return json({jobPostingPreviews: rows.slice(body.skip, body.skip + body.take), jobPostingPreviewsCount: total});
  }
  const m = /^\/api\/ats\/job-postings\/(\d+)$/.exec(url.pathname);
  assert.ok(m, url.pathname);
  return detail(Number(m[1]) - 300000);
 };
 return {transport, log};
}
const pcRows = n => Array.from({length: n}, (_, i) => pcPreview(i + 1));
const northwindPaycom = {provider_key: 'paycom', tenant_key: KEY.toLowerCase(), public_jobs_url: `https://www.paycomonline.net/v4/ats/web.php/portal/${KEY}/career-page`};

test('Paycom takes the career page session, pages the portal search and hydrates each posting', async () => {
 const {transport, log} = paycomNet({rows: pcRows(150), detail: n => n === 5 ? json({message: 'Not Found'}, 404) : json(pcDetail(n))});
 const jobs = await fetchAts(northwindPaycom, {}, transport, {now: NOW});
 assert.equal(log.filter(l => l.url.endsWith('/career-page')).length, 1, 'one career-page read serves the listing and every detail');
 assert.deepEqual(log.filter(l => l.method === 'POST').map(l => [l.body.skip, l.body.take, l.body.filtersForQuery.keywordSearchText]), [[0, 100, ''], [100, 100, '']]);
 assert.deepEqual([jobs.length, jobs.closed_external_job_ids], [149, ['300005']]);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['300001', 'Field Service Engineer 1', 'Plant 2 - Novi, MI 48375', `https://www.paycomonline.net/v4/ats/web.php/portal/${KEY}/jobs/300001`]);
 assert.equal(first.description, 'Service robot fleets & train customers 1. Travel 50%');
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.salary_min, first.salary_max, first.salary_currency, first.employment_type], ['2026-10-02T00:00:00.000Z', 'day', 90000, 110000, 'USD', 'Full-time']);
 const listing = paycomNet({rows: pcRows(2)});
 const listed = await fetchAts(northwindPaycom, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].description, listing.log.length], [2, '', 2]);
 // Slice hydration takes its own session.
 const hydrate = paycomNet({rows: []});
 assert.equal((await fetchAtsDetails(northwindPaycom, listed, hydrate.transport)).jobs.length, 2);
 assert.ok(hydrate.log[0].url.endsWith('/career-page'));
});

test('Paycom fails closed without a session, on another API host, on short inventory or another posting', async () => {
 assert.deepEqual(await fetchAts(northwindPaycom, {}, paycomNet({rows: []}).transport), []);
 await assert.rejects(fetchAts(northwindPaycom, {}, paycomNet({rows: [], portal: () => html('<html><body>Oops</body></html>')}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindPaycom, {}, paycomNet({rows: [], portal: () => html(pcPortal({api: 'https://evil.example/'}))}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindPaycom, {}, paycomNet({rows: [], portal: () => html(pcPortal({jwt: 'not-a-jwt'}))}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindPaycom, {}, paycomNet({rows: pcRows(3), total: 4}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindPaycom, {}, paycomNet({rows: pcRows(3), total: 5001}).transport, {listing: true}), /ats_inventory_truncated/);
 const read = detail => fetchAts(northwindPaycom, {}, paycomNet({rows: pcRows(1), detail: () => json(detail)}).transport, {now: NOW});
 await assert.rejects(read(pcDetail(2)), /ats_detail_identity_mismatch/);
 await assert.rejects(read(pcDetail(1, {clientCode: '0XX99'})), /ats_detail_identity_mismatch/);
 await assert.rejects(read(pcDetail(1, {}, {url: 'https://www.paycomonline.net/v4/ats/web.php/portal/FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF/jobs/300001'})), /ats_detail_identity_mismatch/);
 await assert.rejects(read({jobPosting: null}), /ats_invalid_detail/);
 const hourly = (await read(pcDetail(1, {remoteType: 'Fully Remote'}, {baseSalary: {currency: 'USD', value: {minValue: 25, maxValue: 30, unitText: 'HOUR'}}})))[0];
 assert.deepEqual([hourly.salary_min, hourly.location], [null, 'Plant 2 - Novi, MI 48375 (Remote)']);
});

test('Paycom tenants, links and sessions', async () => {
 assert.equal(paycomBoard(KEY.toLowerCase()).board_url, `https://www.paycomonline.net/v4/ats/web.php/portal/${KEY}/career-page`);
 for (const tenant_key of ['', 'northwind', KEY.slice(1), `${KEY}0`, `${KEY.slice(0, 31)}G`])
  await assert.rejects(fetchAts({provider_key: 'paycom', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(paycomUrl(`https://www.paycomonline.net/v4/ats/web.php/portal/${KEY.toLowerCase()}/jobs/300001`), {key: KEY, job_id: '300001'});
 assert.deepEqual(paycomUrl(`https://www.paycomonline.net/v4/ats/web.php/jobs?clientkey=${KEY}`), {key: KEY, job_id: null});
 assert.deepEqual(paycomUrl(`https://www.paycomonline.net/v4/ats/web.php/jobs/ViewJobDetails?job=300001&clientkey=${KEY}`), {key: KEY, job_id: '300001'});
 assert.equal(paycomUrl('https://www.paycomonline.net/v4/ee/web.php/app/login'), null);
 const session = paycomSession(paycomBoard(KEY), pcPortal());
 assert.deepEqual([session.search, session.detail, session.client_code, session.headers.Authorization], [`${API}/api/ats/job-posting-previews/search`, `${API}/api/ats/job-postings`, '0NW42', JWT]);
});
