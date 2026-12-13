// Staffing-agency feeds (Manatal boards, WordPress REST job posts, WordPress RSS feeds) through
// fetchAts. No network: every response is a synthetic fixture in the shape the live APIs serve.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {manatalBoard, wordpressBoard, bodyFacts, decodeEntities, slugLocation, parseRss, wordpressJobPage, wordpressPageLocation, FEED_MAX_BYTES, WP_LOCATION_PAGES} from './agency-feeds.mjs';

const json = (body, headers = {}) => new Response(JSON.stringify(body), {headers: {'Content-Type': 'application/json', ...headers}});
const xml = body => new Response(body, {headers: {'Content-Type': 'application/rss+xml; charset=UTF-8'}});
const feedFixture = readFileSync(new URL('./test-fixtures/agency-feed.xml', import.meta.url), 'utf8');

// ---------- Manatal ----------
const MANATAL = 'https://www.careers-page.com/api/v1.0/c/northwind-staffing/jobs/';
const manatalJob = (n, extra = {}) => ({id: 3600000 + n, hash: `NW${String(n).padStart(4, '0')}XY`, position_name: `Bilingual Coordinator ${n}`, description: `<p>Coordinate orders &amp; schedules ${n}.</p>`,
 country: 'United States', state: 'California', city: 'Torrance', address: '', zipcode: '', location_display: 'Torrance, California, United States', is_salary_visible: false, is_pinned_in_career_page: false, ...extra});
const manatalNet = (pages, {count = pages.flat().length, next = n => `${MANATAL}?page=${n + 1}&page_size=20`} = {}) => {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({url: url.pathname + url.search, accept: init.headers.Accept, redirect: init.redirect});
  assert.equal(url.origin + url.pathname, MANATAL);
  const n = Number(url.searchParams.get('page'));
  return json({count, next: n < pages.length ? next(n) : null, previous: null, results: pages[n - 1] || []});
 };
 return {transport, log};
};
const northwind = {provider_key: 'manatal', tenant_key: 'Northwind-Staffing'};

test('Manatal follows next links on the same board, 20 per page, and maps complete postings', async () => {
 const page1 = Array.from({length: 20}, (_, i) => manatalJob(i + 1));
 const page2 = [manatalJob(21, {is_salary_visible: true, salary_min: '80000.00', salary_max: '95000.00', currency_code: 'USD', location_display: '', city: 'New York', state: 'New York'}),
  manatalJob(22, {is_salary_visible: 'True', salary_min: '20.00', salary_max: '20.00', currency_code: 'USD'}),
  manatalJob(23, {is_salary_visible: true, salary_min: '4500000.00', salary_max: '7500000.00', currency_code: 'JPY', location_display: 'Tokyo, Tokyo, Japan'})];
 const {transport, log} = manatalNet([page1, page2]);
 const jobs = await fetchAts(northwind, {}, transport);
 assert.deepEqual(log.map(l => l.url), ['/api/v1.0/c/northwind-staffing/jobs/?page_size=20&page=1', '/api/v1.0/c/northwind-staffing/jobs/?page=2&page_size=20']);
 assert.ok(log.every(l => l.accept === 'application/json' && l.redirect === 'error'));
 assert.equal(jobs.length, 23);
 const [first] = jobs, [annual, hourly, yen] = jobs.slice(20);
 assert.deepEqual([first.external_job_id, first.url, first.title, first.location, first.description], ['NW0001XY', 'https://www.careers-page.com/northwind-staffing/job/NW0001XY', 'Bilingual Coordinator 1', 'Torrance, California, United States', 'Coordinate orders & schedules 1.']);
 // No date of any kind: unknown, never a manufactured or low-confidence publication date.
 assert.deepEqual([first.source_posted_at, first.source_posted_at_confidence], [null, 'unknown']);
 assert.deepEqual([annual.salary_min, annual.salary_max, annual.salary_currency, annual.location], [80000, 95000, 'USD', 'New York, New York, United States']);
 // No pay period is published: an hourly-looking amount and a non-USD amount stay in the body.
 assert.deepEqual([hourly.salary_min, hourly.salary_max, hourly.salary_currency], [null, null, null]);
 assert.deepEqual([yen.salary_min, yen.salary_currency], [null, null]);
});

test('Manatal fails closed on a foreign next link, a short board, a non-JSON page, a truncated board and a bad tenant', async () => {
 const job = [manatalJob(1)];
 for (const next of ['https://www.careers-page.com/api/v1.0/c/other-agency/jobs/?page=2', 'https://evil.example/api/v1.0/c/northwind-staffing/jobs/?page=2', 'http://www.careers-page.com/api/v1.0/c/northwind-staffing/jobs/?page=2'])
  await assert.rejects(fetchAts(northwind, {}, manatalNet([job, job], {next: () => next}).transport), /ats_invalid_inventory/, next);
 await assert.rejects(fetchAts(northwind, {}, manatalNet([job], {count: 2}).transport), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwind, {}, manatalNet([job], {count: 1001}).transport), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwind, {}, async () => new Response('<!doctype html><title>Jobs</title>', {headers: {'Content-Type': 'text/html'}})), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwind, {}, manatalNet([[manatalJob(1, {hash: '../x'})]]).transport), /ats_job_identity_missing/);
 for (const tenant of ['northwind staffing', 'api', '../northwind', 'northwind/jobs', ''])
  await assert.rejects(fetchAts({provider_key: 'manatal', tenant_key: tenant}, {}, async () => assert.fail('no request')), /unsupported_or_unresolved_ats/, tenant);
 assert.deepEqual(manatalBoard('Humina-Resource'), {slug: 'humina-resource', page: 'https://www.careers-page.com/api/v1.0/c/humina-resource/', jobs: 'https://www.careers-page.com/api/v1.0/c/humina-resource/jobs/', site: 'https://www.careers-page.com/humina-resource'});
});

// ---------- WordPress tenants ----------
test('WordPress tenants are <host>/<post type> with one optional filter in the provider\'s own parameter', () => {
 const rest = wordpressBoard('wordpress_jobs', 'Jobs.Northwind-Staffing.example/Job?search=Japanese+Bilingual');
 assert.deepEqual([rest.tenant, rest.url, rest.board_url], ['jobs.northwind-staffing.example/job?search=japanese+bilingual', 'https://jobs.northwind-staffing.example/wp-json/wp/v2/job', 'https://jobs.northwind-staffing.example/wp-json/wp/v2/job?search=japanese+bilingual']);
 assert.deepEqual(rest.params, {search: 'japanese bilingual'});
 const rss = wordpressBoard('wordpress_rss', 'www.northwind-staffing.example/job_listing?s=japanese');
 assert.deepEqual([rss.tenant, rss.url, rss.board_url], ['www.northwind-staffing.example/job_listing?s=japanese', 'https://www.northwind-staffing.example/feed/', 'https://www.northwind-staffing.example/feed/?post_type=job_listing&s=japanese']);
 assert.equal(wordpressBoard('wordpress_rss', 'www.northwind-staffing.example/job_listing').board_url, 'https://www.northwind-staffing.example/feed/?post_type=job_listing');
 for (const [provider, tenant] of [
  ['wordpress_jobs', 'https://northwind.example/job'], ['wordpress_jobs', 'northwind.example'], ['wordpress_jobs', 'northwind.example/../wp-admin'], ['wordpress_jobs', 'northwind.example/job/../x'],
  ['wordpress_jobs', '10.0.0.1/job'], ['wordpress_jobs', 'localhost/job'], ['wordpress_jobs', 'intranet.corp/job'], ['wordpress_jobs', 'northwind.example:8443/job'],
  ['wordpress_jobs', 'user@northwind.example/job'], ['wordpress_jobs', 'northwind.example/job?s=japanese'], ['wordpress_rss', 'northwind.example/job_listing?search=japanese'],
  ['wordpress_jobs', 'northwind.example/job?search=japanese&per_page=1'], ['wordpress_jobs', 'northwind.example/job?search=%2e%2e'], ['wordpress_jobs', `northwind.example/job?search=${'a'.repeat(61)}`],
  ['wordpress_jobs', 'northwind.example/j%6fb'], ['greenhouse', 'northwind.example/job']])
  assert.throws(() => wordpressBoard(provider, tenant), /unsupported_or_unresolved_ats/, `${provider} ${tenant}`);
});

// ---------- WordPress REST ----------
const WP = 'https://jobs.northwind-staffing.example/wp-json/wp/v2/job';
const wpPost = (id, extra = {}) => ({id, date_gmt: '2026-10-21T23:13:51', modified_gmt: '2026-10-21T23:20:00', status: 'publish', type: 'job',
 link: `https://jobs.northwind-staffing.example/jobs/detail/100${id}/bilingual-coordinator-torrance-ca/`, title: {rendered: 'Accounting Specialist &#8211; Japanese Conversational'},
 content: {rendered: '<p>Location: Torrance, CA (Onsite)</p><p>Pay: $26.00 to $27.00 per hour</p><p>Bilingual Japanese/English.</p>'},
 class_list: [`post-${id}`, 'job', 'type-job', 'status-publish', 'employment-type-full-time', 'employment-type-temp', 'job-city-torrance'], ...extra});
const wpNet = (pages, {total = pages.flat().length, totalPages = pages.length, headers = true} = {}) => {
 const log = [];
 const transport = async u => {
  const url = new URL(u);
  log.push(url.search);
  assert.equal(url.origin + url.pathname, WP);
  const n = Number(url.searchParams.get('page'));
  return json(pages[n - 1] || [], headers ? {'X-WP-Total': String(total), 'X-WP-TotalPages': String(totalPages)} : {});
 };
 return {transport, log};
};
const wpSource = {provider_key: 'wordpress_jobs', tenant_key: 'jobs.northwind-staffing.example/job?search=japanese'};

test('WordPress REST pages by X-WP-TotalPages with a search filter and maps posts with high-confidence dates', async () => {
 const page1 = Array.from({length: 100}, (_, i) => wpPost(1000 + i, {link: `https://jobs.northwind-staffing.example/jobs/detail/${5000 + i}/role-${i}-torrance-ca/`}));
 const page2 = [
  wpPost(2001, {link: 'https://jobs.northwind-staffing.example/jobs/detail/9001/japanese-bilingual-sales-consultant-arlington-heights-il-2/', class_list: ['job-city-arlington-heights', 'employment-type-full-time']}),
  wpPost(2002, {link: 'https://jobs.northwind-staffing.example/jobs/detail/9002/store-manager/', class_list: ['job-city-edgewater'], content: {rendered: '<p>Location: Edgewater, NJ&nbsp; (Onsite)</p>'}}),
  wpPost(2003, {link: 'https://jobs.northwind-staffing.example/jobs/detail/9003/tax-manager/', class_list: ['job-city-teaneck'], content: {rendered: '<p>Remote role.</p>'}, date_gmt: 'yesterday'})];
 const {transport, log} = wpNet([page1, page2]);
 const jobs = await fetchAts(wpSource, {}, transport);
 assert.deepEqual(log, ['?search=japanese&per_page=100&page=1&_fields=id%2Cdate_gmt%2Cmodified_gmt%2Clink%2Ctitle%2Ccontent%2Cstatus%2Cclass_list',
  '?search=japanese&per_page=100&page=2&_fields=id%2Cdate_gmt%2Cmodified_gmt%2Clink%2Ctitle%2Ccontent%2Cstatus%2Cclass_list']);
 assert.equal(jobs.length, 103);
 const first = jobs[0];
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['1000', 'Accounting Specialist – Japanese Conversational', 'Torrance, CA', 'https://jobs.northwind-staffing.example/jobs/detail/5000/role-0-torrance-ca/']);
 assert.deepEqual([first.source_posted_at, first.source_posted_at_confidence, first.source_updated_at], ['2026-10-21T23:13:51.000Z', 'high', '2026-10-21T23:20:00.000Z']);
 assert.deepEqual([first.employment_type, first.raw_payload.location_text, first.raw_payload.pay_text, first.salary_min], ['full time, temp', 'Torrance, CA (Onsite)', '$26.00 to $27.00 per hour', null]);
 assert.equal(first.description, 'Location: Torrance, CA (Onsite) Pay: $26.00 to $27.00 per hour Bilingual Japanese/English.');
 const [heights, edgewater, teaneck] = jobs.slice(100);
 assert.equal(heights.location, 'Arlington Heights, IL');
 // No city/state in the slug: the body's Location line, then the job-city term alone.
 assert.equal(edgewater.location, 'Edgewater, NJ (Onsite)');
 assert.deepEqual([teaneck.location, teaneck.source_posted_at, teaneck.source_posted_at_confidence], ['Teaneck', null, 'unknown']);
});

test('WordPress REST keeps the newest post of a reposted requisition and fails closed on bad boards', async () => {
 const link = 'https://jobs.northwind-staffing.example/jobs/detail/7001/coordinator-fresno-ca/';
 const jobs = await fetchAts(wpSource, {}, wpNet([[wpPost(11, {link, date_gmt: '2026-08-18T14:54:15'}), wpPost(12, {link, date_gmt: '2026-09-18T14:54:15'}), wpPost(13)]]).transport);
 assert.deepEqual(jobs.map(j => j.external_job_id), ['12', '13']);
 await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost(1)]], {total: 2}).transport), /ats_inventory_incomplete/);
 // A post shifted onto the next page while paging repeats one post and skips another: unknown coverage.
 await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost(1), wpPost(2)], [wpPost(2)]], {total: 3}).transport), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost(1)]], {totalPages: 21}).transport), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost(1)]], {headers: false}).transport), /ats_invalid_total/);
 await assert.rejects(fetchAts(wpSource, {}, wpNet([{code: 'rest_no_route'}]).transport), /ats_invalid_inventory/);
 for (const bad of ['https://other.example/jobs/detail/1/x/', 'http://jobs.northwind-staffing.example/jobs/detail/1/x/', 'https://jobs.northwind-staffing.example.evil.example/x/', 'https://jobs.northwind-staffing.example:8443/x/'])
  await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost(1, {link: bad})]]).transport), /ats_job_details_missing/, bad);
 await assert.rejects(fetchAts(wpSource, {}, wpNet([[wpPost('1x')]]).transport), /ats_job_identity_missing/);
});

// ---------- WordPress RSS ----------
const NOW = Date.parse('2026-10-23T00:00:00Z'), DAY = 86400000;
const rssItem = (id, at, extra = '') => `<item><title>Role ${id}</title><link>https://jobs.northwind-staffing.example/job/${id}/</link><pubDate>${new Date(at).toUTCString()}</pubDate>
<guid isPermaLink="false">https://jobs.northwind-staffing.example/job/${id}/</guid><content:encoded><![CDATA[<p>Location: Fresno, CA</p><p>Role ${id} body.</p>]]></content:encoded>${extra}</item>`;
const rssPage = items => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Jobs</title>${items.join('')}</channel></rss>`;
const rssSource = {provider_key: 'wordpress_rss', tenant_key: 'jobs.northwind-staffing.example/job_listing?s=japanese'};
const rssNet = pages => {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({search: url.search, accept: init.headers.Accept});
  // Every item here names its location, so only the feed is requested.
  assert.equal(url.origin + url.pathname, 'https://jobs.northwind-staffing.example/feed/');
  const n = Number(url.searchParams.get('paged') || 1), page = pages[n - 1];
  return page === undefined ? new Response('<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>', {status: 404}) : xml(page);
 };
 return {transport, log};
};

test('an RSS feed page yields full postings with location, pay and employment lines and a high-confidence date', async () => {
 const {transport, log} = rssNet([feedFixture]);
 const jobs = await fetchAts(rssSource, {}, transport, {now: NOW});
 // WordPress redirects paged=1 to the bare feed, so the first page never names it.
 assert.deepEqual(log.map(l => l.search), ['?post_type=job_listing&s=japanese', '?post_type=job_listing&s=japanese&paged=2']);
 assert.match(log[0].accept, /^application\/rss\+xml/);
 assert.deepEqual(jobs.map(j => [j.external_job_id, j.title, j.location, j.url]), [
  ['063406', 'Inside Sales – Japanese Bilingual', 'San Jose, CA', 'https://jobs.northwind-staffing.example/job/063406/'],
  ['063383', 'Office Administrator -Japanese Bilingual', 'Downtown Chicago, IL', 'https://jobs.northwind-staffing.example/job/063383/'],
  // A link without a numeric id takes the post id from a ?p= guid; an escaped description is the body.
  ['63403', 'Accounting Associate & Payroll', 'Redondo Beach, CA | Hybrid', 'https://jobs.northwind-staffing.example/job/accounting-associate-payroll/']]);
 const [sales, admin, accounting] = jobs;
 assert.deepEqual([sales.source_posted_at, sales.source_posted_at_confidence, sales.employment_type], ['2026-10-22T21:11:03.000Z', 'high', 'Full-time, Onsite, Temporary-to-Hire']);
 assert.deepEqual([sales.raw_payload.pay_text, admin.raw_payload.pay_text, accounting.raw_payload.pay_text], ['Approximately $28/hour', '$50,000–$60,000 annually, depending on experience', '$65,000 – $75,000']);
 assert.match(sales.description, /^Inside Sales Location: San Jose, CA Hourly Pay: Approximately \$28\/hour/);
 assert.equal(accounting.description, 'Work Location: Redondo Beach, CA | Hybrid Salary: $65,000 – $75,000');
 assert.equal(RECENCY_WINDOW_PROVIDERS.has('wordpress_rss'), true);
 assert.equal(RECENCY_WINDOW_PROVIDERS.has('wordpress_jobs') || RECENCY_WINDOW_PROVIDERS.has('manatal'), false);
 assert.ok(['manatal', 'wordpress_jobs', 'wordpress_rss'].every(p => providers.includes(p)));
});

test('an RSS feed is read as a bounded recency window', async () => {
 // Two pages inside the window, then a page that crosses it: older items are dropped and reading stops.
 const pages = [[rssItem(1, NOW - DAY), rssItem(2, NOW - 2 * DAY)], [rssItem(3, NOW - 50 * DAY)], [rssItem(4, NOW - 119 * DAY), rssItem(5, NOW - 121 * DAY)], [rssItem(6, NOW - 200 * DAY)]].map(rssPage);
 let net = rssNet(pages);
 let jobs = await fetchAts(rssSource, {}, net.transport, {now: NOW});
 assert.deepEqual(jobs.map(j => j.external_job_id), ['1', '2', '3', '4']);
 assert.equal(net.log.length, 3);
 // A 404 past the last page and an empty page both end the feed.
 net = rssNet([pages[0]]);
 assert.equal((await fetchAts(rssSource, {}, net.transport, {now: NOW})).length, 2); assert.equal(net.log.length, 2);
 net = rssNet([pages[0], rssPage([]), pages[1]]);
 assert.equal((await fetchAts(rssSource, {}, net.transport, {now: NOW})).length, 2); assert.equal(net.log.length, 2);
 // At most 20 pages (fewer when the caller asks), however long the window.
 const fresh = Array.from({length: 25}, (_, i) => rssPage([rssItem(100 + i, NOW - i * 60000)]));
 net = rssNet(fresh);
 assert.equal((await fetchAts(rssSource, {}, net.transport, {now: NOW})).length, 20); assert.equal(net.log.length, 20);
 net = rssNet(fresh);
 assert.equal((await fetchAts(rssSource, {}, net.transport, {now: NOW, windowPages: 3})).length, 3);
 // A post repeated on the next page (a new post shifted the pages) is one posting.
 net = rssNet([rssPage([rssItem(1, NOW - DAY), rssItem(2, NOW - 2 * DAY)]), rssPage([rssItem(2, NOW - 2 * DAY), rssItem(7, NOW - 200 * DAY)])]);
 assert.deepEqual((await fetchAts(rssSource, {}, net.transport, {now: NOW})).map(j => j.external_job_id), ['1', '2']);
});

test('an RSS feed fails closed on a first-page error, a non-feed body, off-host links, missing ids and oversized pages', async () => {
 await assert.rejects(fetchAts(rssSource, {}, async () => new Response('', {status: 404}), {now: NOW}), /ats_http_404/);
 await assert.rejects(fetchAts(rssSource, {}, async () => xml('<html><body>Checking your browser</body></html>'), {now: NOW}), /ats_invalid_inventory/);
 for (const link of ['https://other.example/job/1/', 'http://jobs.northwind-staffing.example/job/1/', 'javascript:alert(1)'])
  await assert.rejects(fetchAts(rssSource, {}, rssNet([rssPage([rssItem(1, NOW).replace(/<link>[^<]*<\/link>/, `<link>${link}</link>`)])]).transport, {now: NOW}), /ats_job_details_missing/, link);
 await assert.rejects(fetchAts(rssSource, {}, rssNet([rssPage([rssItem(1, NOW).replace(/job\/1\//g, 'job/coordinator/')])]).transport, {now: NOW}), /ats_job_identity_missing/);
 const big = rssPage([rssItem(1, NOW, `<description>${'x'.repeat(FEED_MAX_BYTES)}</description>`)]);
 await assert.rejects(fetchAts(rssSource, {}, async () => xml(big), {now: NOW}), /ats_response_too_large/);
 await assert.rejects(fetchAts(rssSource, {}, async () => new Response('', {headers: {'Content-Length': String(FEED_MAX_BYTES + 1)}}), {now: NOW}), /ats_response_too_large/);
});

// ---------- RSS items without a location: the job page ----------
const HOST = 'https://jobs.northwind-staffing.example';
// A feed item whose body has no "Location:" line (the agency keeps the place in the page's job table).
const bare = (id, at) => rssItem(id, at).replace('<p>Location: Fresno, CA</p>', '<p><strong>Salary:</strong> $55,000–$65,000 per year</p>');
const jobTable = place => `<!DOCTYPE html><html><body><p class="text-muted">JOB ID: 1</p><table class="table job-table"><tbody>
<tr><th>Job Category</th><td>Purchasing / Procurement</td></tr><tr><th>Salary Range</th><td>$55000 - $65000</td></tr><th>Job Location</th><td>${place} </td>        </tbody></table></body></html>`;
const pageNet = (items, pages) => {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  if (url.pathname === '/feed/') return xml(rssPage(items));
  log.push({path: url.pathname, accept: init.headers.Accept, redirect: init.redirect});
  const page = pages[url.pathname.split('/')[2]];
  return typeof page === 'function' ? page(url) : page === undefined ? new Response('', {status: 404}) : new Response(page, {headers: {'Content-Type': 'text/html'}});
 };
 return {transport, log};
};

test('an RSS item without a location line takes it from its job page; a page gone elsewhere is a closed posting', async () => {
 const items = [rssItem(1, NOW - DAY), bare(2, NOW - DAY), bare(3, NOW - 2 * DAY), bare(4, NOW - 3 * DAY), bare(5, NOW - 4 * DAY), bare(6, NOW - 5 * DAY)];
 const {transport, log} = pageNet(items, {
  2: jobTable('Novi, MI, US'),
  // WP Job Manager writes the place into the JobPosting JSON-LD.
  3: `<html><head><script type="application/ld+json">${JSON.stringify({'@context': 'https://schema.org/', '@type': 'JobPosting', title: 'Role 3', jobLocation: {'@type': 'Place', address: {'@type': 'PostalAddress', addressLocality: 'Schaumburg', addressRegion: 'IL', addressCountry: 'US'}}})}</script></head><body></body></html>`,
  // A filled job stays in the feed while its page redirects to the home page.
  4: () => new Response('', {status: 301, headers: {Location: `${HOST}/`}}),
  // A page that names no place leaves the location unknown; the posting is kept.
  5: '<html><body><h1>Role 5</h1></body></html>',
  // A trailing-slash hop on the same page is followed.
  6: url => url.pathname.endsWith('/') ? new Response('', {status: 301, headers: {Location: `${HOST}/job/6`}}) : new Response(jobTable('Fort Lee, NJ, US'), {headers: {'Content-Type': 'text/html'}}),
 });
 const jobs = await fetchAts(rssSource, {}, transport, {now: NOW});
 assert.deepEqual(jobs.map(j => [j.external_job_id, j.location]), [['1', 'Fresno, CA'], ['2', 'Novi, MI, US'], ['3', 'Schaumburg, IL, US'], ['5', null], ['6', 'Fort Lee, NJ, US']]);
 assert.deepEqual(jobs.closed_external_job_ids, ['4']);
 assert.equal(jobs[1].raw_payload.location_source, 'job_page');
 // Only items without a location line read a page; item 1 does not.
 assert.deepEqual(log.filter(l => l.path.startsWith('/job/')).map(l => l.path).sort(), ['/job/2/', '/job/3/', '/job/4/', '/job/5/', '/job/6', '/job/6/']);
 // Each page is read redirect-aware; the one followed hop itself refuses any further redirect.
 assert.ok(log.every(l => l.accept === 'text/html' && l.redirect === (l.path === '/job/6' ? 'error' : 'manual')));
 // Board verification (listing mode) reads the feed alone.
 const listing = pageNet(items, {});
 assert.equal((await fetchAts(rssSource, {}, listing.transport, {now: NOW, listing: true})).length, 6);
 assert.equal(listing.log.length, 0);
 // Slice hydration reads the same pages.
 const sliced = await fetchAtsDetails(rssSource, (await fetchAts(rssSource, {}, pageNet(items, {}).transport, {now: NOW, listing: true})).slice(0, 2), pageNet(items, {2: jobTable('Novi, MI, US')}).transport);
 assert.deepEqual(sliced.jobs.map(j => j.location), ['Fresno, CA', 'Novi, MI, US']);
});

test('RSS job-page reads are bounded, stay on the feed host and fail closed on unknown errors', async () => {
 // At most WP_LOCATION_PAGES pages per call, newest first; older items keep no location.
 const many = Array.from({length: WP_LOCATION_PAGES + 5}, (_, i) => bare(100 + i, NOW - i * 60000));
 const net = pageNet(many, Object.fromEntries(many.map((_, i) => [String(100 + i), jobTable('Torrance, CA, US')])));
 const jobs = await fetchAts(rssSource, {}, net.transport, {now: NOW});
 assert.equal(net.log.length, WP_LOCATION_PAGES);
 assert.deepEqual([jobs.filter(j => j.location).length, jobs[jobs.length - 1].location], [WP_LOCATION_PAGES, null]);
 // Many filled jobs in a recency window are not an unreliable detail endpoint.
 const gone = Array.from({length: 12}, (_, i) => bare(200 + i, NOW - i * 60000));
 const closed = await fetchAts(rssSource, {}, pageNet(gone, {}).transport, {now: NOW});
 assert.deepEqual([closed.length, closed.closed_external_job_ids.length], [0, 12]);
 // A redirect off the page, a server error and an off-host link: never followed, never guessed.
 await assert.rejects(fetchAts(rssSource, {}, pageNet([bare(2, NOW)], {2: () => new Response('', {status: 503})}).transport, {now: NOW}), /ats_http_503/);
 const board = wordpressBoard('wordpress_rss', rssSource.tenant_key);
 assert.throws(() => wordpressJobPage(board, {url: 'https://other.example/job/2/'}), /ats_detail_identity_mismatch/);
 assert.throws(() => wordpressJobPage(board, {url: 'http://jobs.northwind-staffing.example/job/2/'}), /ats_detail_identity_mismatch/);
 assert.equal(wordpressJobPage(board, {url: `${HOST}/job/2/`}), `${HOST}/job/2/`);
 // WP Job Manager's meta list; a page with nothing labelled leaves the entry as it was.
 const entry = {external_job_id: '2', location: null, url: `${HOST}/job/2/`, raw_payload: {}};
 assert.equal(wordpressPageLocation(board, entry, '<ul class="job-listing-meta meta"><li class="location"><a class="google_map_link" href="#">Plano, TX</a></li></ul>').location, 'Plano, TX');
 assert.equal(wordpressPageLocation(board, entry, '<html><body>Apply now</body></html>'), entry);
});

// ---------- text helpers ----------
test('body facts read the raw Location, pay and employment-type lines; entities decode once', () => {
 assert.deepEqual(bodyFacts('<p>Position: Coordinator<br>Job Location：Torrance, CA</p><ul><li>Hourly Rate: $25&#8211;$27/hour</li><li>Position Type: Temp-to-hire</li></ul>'),
  {location_text: 'Torrance, CA', pay_text: '$25–$27/hour', employment_text: 'Temp-to-hire'});
 // A "Location" heading with the place on the next line; a following label is not a place.
 assert.equal(bodyFacts('<h1>DX Consultant</h1><p><strong>Location</strong></p><p>New York or Texas</p><p>Salary Range</p>').location_text, 'New York or Texas');
 assert.equal(bodyFacts('<p>Location</p><p>Salary: $70,000</p>').location_text, null);
 assert.deepEqual(bodyFacts('<p>No labeled lines. Salary is competitive.</p>'), {location_text: null, pay_text: null, employment_text: null});
 assert.equal(decodeEntities('A &amp;#8211; B &#x2013; C &nbsp;&unknown;'), 'A &#8211; B – C  &unknown;');
 assert.equal(slugLocation('https://x.example/jobs/detail/1/role-new-york-ny/', ['job-city-new-york']), 'New York, NY');
 assert.equal(slugLocation('https://x.example/jobs/detail/1/role-new-york-zz/', ['job-city-new-york']), null);
 assert.equal(slugLocation('https://x.example/jobs/detail/1/role-torrance-ca/', []), null);
 assert.equal(parseRss(feedFixture).length, 3);
});
