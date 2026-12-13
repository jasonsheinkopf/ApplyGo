// HR-suite boards (ADP MyJobs and Workforce Now, UKG Pro Recruiting, Jibe career sites)
// through fetchAts. No network: every response is a synthetic fixture for a fictional employer
// in the shape the live public endpoints serve.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {adpBoard, adpMyJobsUrl, adpWfnUrl, ukgBoard, ukgUrl, ukgDetailObject, jibeBoard} from './hr-suite-boards.mjs';

const json = body => new Response(JSON.stringify(body), {headers: {'Content-Type': 'application/json'}});
const html = body => new Response(body, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
const noNetwork = async () => assert.fail('no request may be made');

test('the three HR-suite providers are registered whole-board providers', () => {
 for (const p of ['adp_recruiting', 'ukg_pro', 'jibe']) { assert.ok(providers.includes(p), p); assert.equal(RECENCY_WINDOW_PROVIDERS.has(p), false, p); }
});

// ---------- ADP MyJobs ----------
const MYJOBS = 'https://myjobs.adp.com/public/staffing/v1';
const site = (extra = {}) => ({id: 'c0ffee00-0000-4000-8000-000000000001', name: 'External', domain: 'northwindcareers', clientName: 'Northwind Robotics America', orgoid: 'G3NWR0B0T1CS0001', isMyJobsEnabled: true, supportedLanguages: [{codeValue: 'en-US', longName: 'English (US)'}, {codeValue: 'fr-CA', longName: 'Français (CA)'}], ...extra});
const req = (n, extra = {}) => ({reqId: String(5001200000000 + n), jobTitle: `Supply Chain Planner ${n}`, clientRequisitionID: `NWR-${n}`, type: 'Normal',
 requisitionLocations: [{itemID: '5000000000001', address: {cityName: 'Auburn Hills', countrySubdivisionLevel1: {codeValue: 'MI', longName: 'Michigan'}, country: {codeValue: 'USA', longName: 'United States'}}, nameCode: {codeValue: 'AH', longName: 'Auburn Hills Campus'}}], ...extra});
const reqDetail = (n, extra = {}) => ({...req(n), jobDescription: `<p>Plan materials &amp; inbound logistics ${n}.</p>`, jobQualifications: '<ul><li>Bachelor degree</li></ul>', postingDate: '2026-10-20T15:04:05Z', workLevelCode: 'Full-time', ...extra});
function myJobsNet({count, rows, details = n => ({jobRequisitions: [reqDetail(n)]}), siteRecord = site()}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, search: url.search, headers: init.headers, redirect: init.redirect});
  if (url.pathname === '/public/staffing/v1/career-site/northwindcareers') return json(siteRecord);
  assert.equal(init.headers.orgoid, 'G3NWR0B0T1CS0001');assert.equal(init.headers['myjobs-domain'], 'northwindcareers');
  // MyJobs answers any language it does not publish with an empty board.
  assert.equal(init.headers['Accept-Language'], 'en-US');
  if (url.pathname === '/public/staffing/v1/job-requisitions') {
   const skip = Number(url.searchParams.get('$skip')), top = Number(url.searchParams.get('$top'));
   return json({count, jobRequisitions: rows.slice(skip, skip + top)});
  }
  const n = Number(url.pathname.split('/').pop()) - 5001200000000;
  const body = details(n);
  return typeof body === 'string' ? html(body) : json(body);
 };
 return {transport, log};
}
const northwindMyJobs = {provider_key: 'adp_recruiting', tenant_key: 'northwindcareers', public_jobs_url: 'https://myjobs.adp.com/northwindcareers/cx'};

test('ADP MyJobs reads the career site, pages the en-US listing by $top/$skip and hydrates each requisition', async () => {
 const rows = Array.from({length: 101}, (_, i) => req(i + 1));
 // Requisition 7 left the board between listing and detail: MyJobs serves its HTML app shell.
 const {transport, log} = myJobsNet({count: 101, rows, details: n => n === 7 ? '<!DOCTYPE html><html><head><title id="cx-title"></title></head></html>' : {jobRequisitions: [reqDetail(n)]}});
 const jobs = await fetchAts(northwindMyJobs, {}, transport);
 assert.deepEqual(log.slice(0, 3).map(l => l.path + l.search), ['/public/staffing/v1/career-site/northwindcareers', '/public/staffing/v1/job-requisitions?%24top=100&%24skip=0', '/public/staffing/v1/job-requisitions?%24top=100&%24skip=100']);
 assert.ok(log.every(l => l.redirect === 'error'));
 assert.equal(log.filter(l => l.path.includes('career-site')).length, 1, 'one career-site read serves the listing and every detail');
 assert.equal(jobs.length, 100);assert.deepEqual(jobs.closed_external_job_ids, ['5001200000007']);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['5001200000001', 'Supply Chain Planner 1', 'Auburn Hills, MI, USA', 'https://myjobs.adp.com/northwindcareers/cx/job-details?reqId=5001200000001']);
 assert.deepEqual([first.source_posted_at, first.source_posted_at_confidence, first.employment_type], ['2026-10-20T15:04:05.000Z', 'high', 'Full-time']);
 assert.equal(first.description, 'Plan materials & inbound logistics 1. Bachelor degree');
 // MyJobs publishes no structured pay; a range in the body is for the salary text parser.
 assert.deepEqual([first.salary_min, first.salary_max], [null, null]);
 // Listing mode makes no detail request: title and location only, no date.
 const listing = myJobsNet({count: 2, rows: rows.slice(0, 2)});
 const listed = await fetchAts(northwindMyJobs, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].source_posted_at_confidence, listing.log.length], [2, 'unknown', 2]);
 // Slice hydration reads the career site itself.
 const hydrate = myJobsNet({count: 2, rows});
 const detail = await fetchAtsDetails(northwindMyJobs, listed, hydrate.transport);
 assert.deepEqual([detail.jobs.length, hydrate.log[0].path], [2, '/public/staffing/v1/career-site/northwindcareers']);
});

test('ADP MyJobs fails closed on another site, a non-English site, short, truncated or contradictory inventory', async () => {
 const rows = [req(1), req(2)];
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 2, rows, siteRecord: site({domain: 'contosocareers'})}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 2, rows, siteRecord: site({supportedLanguages: [{codeValue: 'fr-CA'}]})}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 2, rows, siteRecord: site({orgoid: ''})}).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 3, rows}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 5001, rows}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 'many', rows}).transport, {listing: true}), /ats_invalid_total/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 2, rows, details: n => ({jobRequisitions: [reqDetail(n + 1)]})}).transport), /ats_detail_identity_mismatch/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, myJobsNet({count: 1, rows: [req(1, {reqId: '../1'})]}).transport, {listing: true}), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwindMyJobs, {}, async u => u.includes('career-site') ? json(site()) : html('<html></html>'), {listing: true}), /ats_invalid_inventory/);
});

// ---------- ADP Workforce Now ----------
const CID = '4f1d2c3b-5a69-4788-9a0b-1c2d3e4f5a6b';
const WFN_API = '/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions';
const wfnReq = (n, extra = {}) => ({itemID: `92011${String(n).padStart(8, '0')}_1`, requisitionTitle: `Production Supervisor ${n}`, postDate: '2026-10-27T02:17:00',
 requisitionLocations: [{address: {cityName: 'Fremont', countrySubdivisionLevel1: {codeValue: 'CA'}, postalCode: '94538'}, nameCode: {shortName: 'California, Fremont, CA, US'}}],
 workLevelCode: {shortName: 'Regular Full-Time'}, payGradeRange: {minimumRate: {amountValue: 72000, currencyCode: 'USD'}, maximumRate: {amountValue: 88000, currencyCode: 'USD'}},
 customFieldGroup: {codeFields: [{codeValue: 'AN', nameCode: {codeValue: 'SalaryType'}, shortName: 'Annually'}], dateFields: [{dateValue: '2026-10-26T16:17Z', nameCode: {codeValue: 'PostingDate'}}]}, ...extra});
function wfnNet({total, rows, host = 'workforcenow.adp.com', ccid = '19000101_000001', detail = r => ({...r, requisitionDescription: `<div><p>Lead the ${r.requisitionTitle} shift.</p></div>`})}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push(url.pathname.replace(WFN_API, '') + url.search);
  assert.equal(url.hostname, host);
  assert.deepEqual(['cid', 'lang', 'ccId', 'locale'].map(k => url.searchParams.get(k)), [CID, 'en_US', ccid, 'en_US']);
  if (url.pathname === WFN_API) {
   const skip = Number(url.searchParams.get('$skip')), top = Number(url.searchParams.get('$top'));
   const page = rows.slice(skip - 1, skip - 1 + top);
   return json({...(total === 0 && !page.length ? {} : {jobRequisitions: page}), meta: {startSequence: skip, totalNumber: total, links: []}});
  }
  const id = url.pathname.split('/').pop(), row = rows.find(r => r.itemID === id);
  return json(row ? detail(row) : {postingInstructions: [], links: [], requisitionLocations: []});
 };
 return {transport, log};
}
const northwindWfn = {provider_key: 'adp_recruiting', tenant_key: `wfn:${CID}`};

test('ADP Workforce Now pages from $skip=1, keeps the posting day, maps annual pay only and hydrates the body', async () => {
 const rows = [...Array.from({length: 20}, (_, i) => wfnReq(i + 1)),
  wfnReq(21, {payGradeRange: {minimumRate: {amountValue: 0, currencyCode: 'USD'}, maximumRate: {amountValue: 24.5, currencyCode: 'USD'}}, customFieldGroup: {codeFields: [{codeValue: 'HR', nameCode: {codeValue: 'SalaryType'}, shortName: 'Hourly'}]}}),
  wfnReq(22, {payGradeRange: undefined, customFieldGroup: undefined, postDate: 'soon'})];
 const {transport, log} = wfnNet({total: 22, rows});
 const jobs = await fetchAts(northwindWfn, {}, transport);
 assert.deepEqual(log.slice(0, 2), [`?cid=${CID}&lang=en_US&ccId=19000101_000001&locale=en_US&%24top=20&%24skip=1`, `?cid=${CID}&lang=en_US&ccId=19000101_000001&locale=en_US&%24top=20&%24skip=21`]);
 assert.equal(jobs.length, 22);
 const [first] = jobs, hourly = jobs[20], undated = jobs[21];
 assert.deepEqual([first.external_job_id, first.title, first.location, first.employment_type], ['9201100000001_1', 'Production Supervisor 1', 'Fremont, CA', 'Regular Full-Time']);
 assert.equal(first.url, `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&ccId=19000101_000001&jobId=9201100000001_1&lang=en_US`);
 // postDate is local wall time without a zone: the calendar day, never an invented instant.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.source_posted_at_confidence], ['2026-10-27T00:00:00.000Z', 'day', 'high']);
 assert.deepEqual([first.salary_min, first.salary_max, first.salary_currency], [72000, 88000, 'USD']);
 assert.deepEqual([hourly.salary_min, hourly.salary_max], [null, null], 'hourly pay stays in the body for the text parser');
 assert.deepEqual([undated.source_posted_at, undated.source_posted_at_confidence, undated.salary_min], [null, 'unknown', null]);
 assert.equal(first.description, 'Lead the Production Supervisor 1 shift.');
});

test('ADP Workforce Now keeps the ccId and the recorded cloud host, closes empty records and refuses unknown coverage', async () => {
 const rows = [wfnReq(1), wfnReq(2)];
 // A non-default ccId is part of the tenant; a wrong one would answer an empty board.
 const keyed = wfnNet({total: 2, rows, ccid: '9200012345678_2'});
 assert.equal((await fetchAts({...northwindWfn, tenant_key: `wfn:${CID}/9200012345678_2`}, {}, keyed.transport)).length, 2);
 // The cloud host comes from the recorded board URL for the same cid, never from elsewhere.
 const cloud = wfnNet({total: 2, rows, host: 'workforcenow.cloud.adp.com', detail: r => r.itemID === rows[1].itemID ? {postingInstructions: [], links: []} : {...r, requisitionDescription: '<p>Body</p>'}});
 const recorded = `https://workforcenow.cloud.adp.com/mascsr/default/mdf/recruitment/recruitment.html?ccId=19000101_000001&cid=${CID.toUpperCase()}&lang=en_US`;
 const jobs = await fetchAts({...northwindWfn, public_jobs_url: recorded}, {}, cloud.transport);
 assert.deepEqual([jobs.length, jobs.closed_external_job_ids, new URL(jobs[0].url).hostname], [1, [rows[1].itemID], 'workforcenow.cloud.adp.com']);
 // An empty board omits jobRequisitions and reports zero.
 assert.deepEqual(await fetchAts(northwindWfn, {}, wfnNet({total: 0, rows: []}).transport), []);
 await assert.rejects(fetchAts(northwindWfn, {}, wfnNet({total: 3, rows}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindWfn, {}, wfnNet({total: 2001, rows}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwindWfn, {}, wfnNet({total: 2, rows, detail: r => ({...r, itemID: '9209999999999_1'})}).transport), /ats_detail_identity_mismatch/);
 await assert.rejects(fetchAts(northwindWfn, {}, async () => new Response('<html>404 Not Found</html>', {status: 404})), /ats_http_404/);
});

test('ADP tenants: a MyJobs domain, wfn:<cid>[/<ccId>], and legacy Workforce Now rows recovered from their recorded URL', async () => {
 const wfnUrl = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&ccId=19000101_000001&lang=en_US&selectedMenuKey=CareerCenter`;
 assert.deepEqual((({variant, tenant, board_url}) => ({variant, tenant, board_url}))(adpBoard('NorthwindCareers', 'https://myjobs.adp.com/northwindcareers/cx/job-listing?c=1&d=External')),
  {variant: 'myjobs', tenant: 'northwindcareers', board_url: 'https://myjobs.adp.com/northwindcareers/cx'});
 assert.equal(adpBoard('northwindcareers').tenant, 'northwindcareers');
 for (const legacy of [CID, `19000101_000001/${CID}`, `${CID}/19000101_000001`, `northwind-ccid-19000101_000001-cid-${CID}`])
  assert.equal(adpBoard(legacy, wfnUrl).tenant, `wfn:${CID}`, legacy);
 // A legacy row whose URL names a non-default ccId keeps it in the canonical tenant.
 assert.equal(adpBoard(CID, wfnUrl.replace('19000101_000001', '9200012345678_2')).tenant, `wfn:${CID}/9200012345678_2`);
 assert.equal(adpBoard(`wfn:${CID.toUpperCase()}`).board_url, `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&ccId=19000101_000001&lang=en_US`);
 // The legacy read requests the same board as the canonical key.
 const net = wfnNet({total: 1, rows: [wfnReq(1)]});
 assert.equal((await fetchAts({provider_key: 'adp_recruiting', tenant_key: `19000101_000001/${CID}`, public_jobs_url: wfnUrl}, {}, net.transport, {listing: true})).length, 1);
});

test('ADP tenant validation fails closed before any request', async () => {
 const wfnUrl = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&ccId=19000101_000001&lang=en_US`;
 const other = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
 for (const [tenant_key, public_jobs_url] of [
  ['northwind_robotics', 'https://workforcenow.adp.com/'],                        // no cid in the recorded URL
  ['nwr', 'https://careers.northwind.example/robotics/index.html'],               // an employer page, not this board
  ['2201234', 'https://www.northwind.example/careers/'],                          // a client number next to an employer page
  ['1101234', 'https://recruiting.adp.com/srccar/public/RTI.home?c=1101234&d=ExternalCareerSite'], // RTI portal: no public listing API
  ['2201234', 'https://myjobs.adp.com/northwindcareers/cx?c=2201234&d=External'], // a MyJobs URL for another key
  ['northwind:1593362092_8566:' + CID, 'https://www.northwind.example/careers'],  // colon form, no board URL
  ['1087941/NORTHWIND_USA', 'https://careers.northwind.example/jobs/'],
  [other, wfnUrl],                                                                 // a cid that contradicts the URL
  [`wfn:${CID}`, wfnUrl.replace(CID, other)],                                      // the recorded board is another cid
  [`wfn:${CID}`, wfnUrl.replace('19000101_000001', '9200012345678_2')],            // or another ccId
  ['wfn:not-a-guid', null], ['public', null], ['', null],
  ['northwindcareers', 'http://myjobs.adp.com/northwindcareers/cx'],
 ]) await assert.rejects(fetchAts({provider_key: 'adp_recruiting', tenant_key, public_jobs_url}, {}, noNetwork), /unsupported_or_unresolved_ats/, `${tenant_key} ${public_jobs_url}`);
 assert.equal(adpWfnUrl(wfnUrl.replace('workforcenow.adp.com', 'workforcenow.adp.com.evil.example')), null);
 assert.equal(adpWfnUrl(wfnUrl.replace('https://workforcenow.adp.com', 'https://workforcenow.adp.com:8443')), null);
 assert.deepEqual(adpWfnUrl(`https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?CCID=9200012345678_2&cid=${CID}&jobId=9201100000001_1`), {host: 'workforcenow.adp.com', cid: CID, ccid: '9200012345678_2', job_id: '9201100000001_1'});
 assert.deepEqual(adpMyJobsUrl('https://myjobs.adp.com/northwindcareers/cx/job-details?reqId=5001200000001'), {domain: 'northwindcareers', req_id: '5001200000001'});
 assert.equal(adpMyJobsUrl('https://myjobs.adp.com/public/staffing/v1/career-site/northwindcareers'), null);
});

// ---------- UKG Pro ----------
const BOARD = '7c1e2d3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f', OPP = n => `0b5c3a3e-0000-4000-8000-${String(n).padStart(12, '0')}`;
const opportunity = (n, extra = {}) => ({Id: OPP(n), Title: `Logistics Coordinator ${n}`, RequisitionNumber: `LOGIS${n}`, FullTime: true, JobCategoryName: 'Supply Chain',
 Locations: [{Id: 'loc-1', LocalizedName: 'Torrance Plant', Address: {Line1: '1 Example Way', City: 'Torrance', PostalCode: '90501', State: {Code: 'CA', Name: 'California'}, Country: {Code: 'USA', Name: 'United States'}}}],
 PostedDate: '2026-10-21T18:30:00.000Z', BriefDescription: `Coordinate inbound freight ${n}.`, ...extra});
const detailPage = (o, extra = {}) => `<!DOCTYPE html><html><head><title>Fabrikam</title></head><body>
<script>
    $(function () {
        var opportunity = new US.Opportunity.CandidateOpportunityDetail(${JSON.stringify({...o, PostedDate: '2026-05-01T09:00:00.000Z', UpdatedDate: '2026-10-21T18:29:00.000Z',
         Description: `<p>Coordinate inbound freight for the {West} region &amp; "cross-dock" moves.</p>`, OpportunityIsClosed: false, PayRange: {PayRangeMinimum: '24.80', PayRangeMaximum: '31.00'},
         CompensationAnnualMinimum: null, CompensationAnnualMaximum: null, CompensationCurrencyCode: null,
         JobBoardMemberships: [{JobBoardId: 'aaaaaaaa-0000-4000-8000-000000000000', PublishedExternal: false, ExternalPostedDate: null}, {JobBoardId: BOARD, PublishedExternal: true, ExternalPostedDate: o.PostedDate}], ...extra})});
        var applicantSourceId = null;
    });
</script></body></html>`;
const notFoundPage = '<html><body><h3 data-i18n="Opportunity.OpportunityError.NotFoundErrorMessage"></h3></body></html>';
function ukgNet({total, rows, host = 'recruiting2.ultipro.com', page = o => detailPage(o)}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  assert.equal(url.hostname, host);
  if (url.pathname === `/FAB1000FABI/JobBoard/${BOARD}/JobBoardView/LoadSearchResults`) {
   assert.equal(init.method, 'POST');assert.equal(init.headers['Content-Type'], 'application/json');assert.equal(init.redirect, 'error');
   const body = JSON.parse(init.body);
   log.push(['search', body.opportunitySearch.Skip, body.opportunitySearch.Top]);
   assert.deepEqual(body.opportunitySearch.OrderBy, [{Value: 'postedDateDesc', PropertyName: 'PostedDate', Ascending: false}]);
   assert.deepEqual(body.opportunitySearch.Filters.map(f => f.values), [[], [], []]);
   const skip = body.opportunitySearch.Skip;
   return json({opportunities: rows.slice(skip, skip + 50), totalCount: total});
  }
  assert.equal(url.pathname, `/FAB1000FABI/JobBoard/${BOARD}/OpportunityDetail`);
  assert.equal(init.headers.Accept, 'text/html');
  const id = url.searchParams.get('opportunityId'), o = rows.find(r => r.Id === id);
  log.push(['detail', id]);
  return html(o ? page(o) : notFoundPage);
 };
 return {transport, log};
}
const recorded = `https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${BOARD}/?o=postedDateDesc&q=`;
const fabrikam = {provider_key: 'ukg_pro', tenant_key: `FAB1000FABI/${BOARD}`, public_jobs_url: recorded};

test('UKG Pro posts the board search 50 at a time on the recorded host and reads each embedded detail', async () => {
 const rows = Array.from({length: 51}, (_, i) => opportunity(i + 1));
 const {transport, log} = ukgNet({total: 51, rows, page: o => o.Id === OPP(9) ? notFoundPage : detailPage(o, o.Id === OPP(2) ? {CompensationAnnualMinimum: 61000, CompensationAnnualMaximum: 74000, CompensationCurrencyCode: 'USD'} : {})});
 const jobs = await fetchAts(fabrikam, {}, transport);
 assert.deepEqual(log.filter(l => l[0] === 'search'), [['search', 0, 50], ['search', 50, 50]]);
 assert.equal(jobs.length, 50);assert.deepEqual(jobs.closed_external_job_ids, [OPP(9)]);
 const [first, second] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.employment_type], [OPP(1), 'Logistics Coordinator 1', 'Torrance, CA, USA', 'Full-time']);
 assert.equal(first.url, `https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${BOARD}/OpportunityDetail?opportunityId=${OPP(1)}`);
 // Braces and quotes inside the embedded JSON strings do not end the object.
 assert.equal(first.description, 'Coordinate inbound freight for the {West} region & "cross-dock" moves.');
 // This board's ExternalPostedDate (the listing date), not the opportunity's first PostedDate.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_confidence, first.source_updated_at], ['2026-10-21T18:30:00.000Z', 'high', '2026-10-21T18:29:00.000Z']);
 // PayRange names no period; only CompensationAnnual* is a salary.
 assert.deepEqual([first.salary_min, first.salary_max], [null, null]);
 assert.deepEqual([second.salary_min, second.salary_max, second.salary_currency], [61000, 74000, 'USD']);
 // Listing mode keeps the brief description and makes no detail request.
 const listing = ukgNet({total: 2, rows: rows.slice(0, 2)});
 const listed = await fetchAts(fabrikam, {}, listing.transport, {listing: true});
 assert.deepEqual([listed[0].description, listing.log.length], ['Coordinate inbound freight 1.', 1]);
});

test('UKG Pro recovers a legacy alias-only key from the recorded board and fails closed on anything else', async () => {
 const rows = [opportunity(1)];
 const legacy = await fetchAts({...fabrikam, tenant_key: 'FAB1000FABI'}, {}, ukgNet({total: 1, rows}).transport, {listing: true});
 assert.equal(legacy.length, 1);
 const named = await fetchAts({...fabrikam, public_jobs_url: `https://fabrikam.rec.pro.ukg.net/FAB1000FABI/JobBoard/${BOARD}`}, {}, ukgNet({total: 1, rows, host: 'fabrikam.rec.pro.ukg.net'}).transport, {listing: true});
 assert.equal(new URL(named[0].url).hostname, 'fabrikam.rec.pro.ukg.net');
 for (const [tenant_key, public_jobs_url] of [
  [`FAB1000FABI/${BOARD}`, null],                                                              // no recorded host
  [`FAB1000FABI/${BOARD}`, `https://recruiting.ultipro.com.evil.example/FAB1000FABI/JobBoard/${BOARD}`],
  [`FAB1000FABI/${BOARD}`, `https://evil.example/FAB1000FABI/JobBoard/${BOARD}`],
  [`FAB1000FABI/${BOARD}`, `http://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${BOARD}`],
  [`FAB1000FABI/${BOARD}`, `https://recruiting2.ultipro.com:444/FAB1000FABI/JobBoard/${BOARD}`],
  [`FAB1000FABI/${BOARD}`, `https://recruiting2.ultipro.com/CON1000CONT/JobBoard/${BOARD}`],  // another tenant
  [`FAB1000FABI/${BOARD}`, `https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${OPP(1)}`],  // another board
  ['FAB1000FABI', 'https://FABRIKAM.rec.pro.ukg.net/FAB1000FABI'],                            // no board id anywhere
  ['fabrikam-ukg-board', recorded], ['../FAB1000FABI', recorded], ['', recorded],
 ]) await assert.rejects(fetchAts({provider_key: 'ukg_pro', tenant_key, public_jobs_url}, {}, noNetwork), /unsupported_or_unresolved_ats/, `${tenant_key} ${public_jobs_url}`);
 await assert.rejects(fetchAts(fabrikam, {}, ukgNet({total: 2, rows}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(fabrikam, {}, ukgNet({total: 3001, rows}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(fabrikam, {}, ukgNet({total: 1, rows, page: () => '<html><body>maintenance</body></html>'}).transport), /ats_invalid_detail/);
 await assert.rejects(fetchAts(fabrikam, {}, ukgNet({total: 1, rows, page: o => detailPage(o).replace('"Id":', '"Id":"x","Ignored":')}).transport), /ats_detail_identity_mismatch|ats_invalid_detail/);
 await assert.rejects(fetchAts(fabrikam, {}, ukgNet({total: 1, rows, page: o => detailPage(o, {Id: OPP(2)})}).transport), /ats_detail_identity_mismatch/);
 assert.equal(ukgDetailObject(detailPage(opportunity(1), {OpportunityIsClosed: true})).OpportunityIsClosed, true);
 assert.throws(() => ukgDetailObject('x CandidateOpportunityDetail({"Id":"unterminated'), /ats_invalid_detail/);
 assert.deepEqual(ukgUrl(`https://recruiting.ultipro.com/FAB1000FABI/JobBoard/${BOARD}/OpportunityDetail?opportunityId=${OPP(3).toUpperCase()}`), {host: 'recruiting.ultipro.com', alias: 'FAB1000FABI', board: BOARD, opportunity_id: OPP(3)});
 assert.deepEqual((({tenant, board_url}) => ({tenant, board_url}))(ukgBoard('FAB1000FABI', recorded)), {tenant: `FAB1000FABI/${BOARD}`, board_url: `https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${BOARD}`});
});

// ---------- Jibe ----------
const jibeJob = (n, extra = {}) => ({data: {slug: String(60000 + n), req_id: String(60000 + n), title: `Inventory Analyst ${n}`, city: 'Peachtree City', state: 'Georgia', country: 'United States', country_code: 'US',
 full_location: 'Peachtree City, Georgia', posted_date: '2026-10-20T16:04:00+0000', update_date: '2026-10-21T08:00:00+0000', employment_type: 'FULL_TIME', hiring_organization: 'Tailspin Electronics',
 description: '<p>Overview</p><p>Own cycle counts.</p>', responsibilities: '<ul><li>Reconcile inventory</li></ul>', qualifications: '<p>The wage range is $27-$31 per hour.</p>',
 apply_url: 'https://tailspin.icims.example/jobs/60001/login', ...extra}});
function jibeNet({total, rows}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push(url.pathname + url.search);
  assert.equal(url.origin + url.pathname, 'https://careers.tailspin.example/api/jobs');assert.equal(init.redirect, 'error');
  const page = Number(url.searchParams.get('page')), limit = Number(url.searchParams.get('limit'));
  return json({jobs: rows.slice((page - 1) * limit, page * limit), totalCount: total, count: rows.length});
 };
 return {transport, log};
}
const tailspin = {provider_key: 'jibe', tenant_key: 'Careers.Tailspin.example'};

test('Jibe pages the career site listing from page 1 and maps complete postings', async () => {
 const rows = Array.from({length: 51}, (_, i) => jibeJob(i + 1));
 const {transport, log} = jibeNet({total: 51, rows});
 const jobs = await fetchAts(tailspin, {}, transport);
 assert.deepEqual(log, ['/api/jobs?page=1&limit=50', '/api/jobs?page=2&limit=50']);
 assert.equal(jobs.length, 51);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url, first.employment_type], ['60001', 'Inventory Analyst 1', 'Peachtree City, Georgia', 'https://careers.tailspin.example/jobs/60001', 'FULL_TIME']);
 assert.deepEqual([first.source_posted_at, first.source_posted_at_confidence, first.source_updated_at], ['2026-10-20T16:04:00.000Z', 'high', '2026-10-21T08:00:00.000Z']);
 assert.equal(first.description, 'Overview Own cycle counts. Reconcile inventory The wage range is $27-$31 per hour.');
 // Pay is text in the body: the salary text parser reads it, not the adapter.
 assert.deepEqual([first.salary_min, first.salary_max], [null, null]);
});

test('Jibe takes only a public DNS host and fails closed on unknown coverage', async () => {
 for (const tenant_key of ['127.0.0.1', 'careers.tailspin.example:8443', 'localhost', 'careers.tailspin.local', 'careers.tailspin.example/jobs', 'https://careers.tailspin.example', 'tailspin', '', '[::1]'])
  await assert.rejects(fetchAts({provider_key: 'jibe', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(jibeBoard('Careers.Tailspin.example'), {host: 'careers.tailspin.example', tenant: 'careers.tailspin.example', origin: 'https://careers.tailspin.example', jobs: 'https://careers.tailspin.example/api/jobs', board_url: 'https://careers.tailspin.example/jobs'});
 const rows = [jibeJob(1)];
 await assert.rejects(fetchAts(tailspin, {}, jibeNet({total: 2, rows}).transport), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(tailspin, {}, jibeNet({total: 5001, rows}).transport), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(tailspin, {}, jibeNet({total: 1, rows: [jibeJob(1, {req_id: '../1'})]}).transport), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(tailspin, {}, async () => json({data: {error: 'An unexpected error occurred'}})), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(tailspin, {}, async () => html('<!doctype html><title>Careers</title>')), /ats_invalid_inventory/);
});
