// Small-employer boards (BambooHR, JazzHR, Paycor Recruiting) through fetchAts. No network: every
// response is a small fixture for a fictional employer, cut down from the shape the live boards
// serve (recorded October 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchAts, fetchAtsDetails, RECENCY_WINDOW_PROVIDERS, providers} from './ats-fetch.mjs';
import {BODY_MAX_CHARS, bamboohrBoard, bamboohrUrl, jazzhrBoard, jazzhrUrl, jazzhrFeed, paycorBoard, paycorUrl, paycorFeed} from './small-employer-boards.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
const xml = (body, status = 200) => new Response(body, {status, headers: {'Content-Type': 'text/xml;charset=utf-8'}});
const html = (body, status = 200) => new Response(body, {status, headers: {'Content-Type': 'text/html; charset=UTF-8'}});
const redirect = (location, status = 302) => new Response('', {status, headers: {Location: location}});
const noNetwork = async () => assert.fail('no request may be made');
const NOW = Date.parse('2026-10-29T12:00:00.000Z');

test('the three small-employer providers are registered whole-board providers', () => {
 for (const p of ['bamboohr', 'jazzhr', 'paycor']) { assert.ok(providers.includes(p), p); assert.equal(RECENCY_WINDOW_PROVIDERS.has(p), false, p); }
});

// ---------- BambooHR ----------
const SUB = 'northwind';
const bhRow = (n, extra = {}) => ({id: String(40 + n), jobOpeningName: `Field Technician ${n}`, departmentId: '18585', departmentLabel: 'Service', employmentStatusLabel: 'Full-Time', employmentType: null,
 location: {city: 'Novi', state: 'Michigan'}, atsLocation: {country: null, state: null, province: null, city: null}, isRemote: null, locationType: '0', ...extra});
const bhDetail = (n, extra = {}) => ({meta: {}, result: {jobOpening: {jobOpeningShareUrl: `https://${SUB}.bamboohr.com/careers/${40 + n}`, jobOpeningName: `Field Technician ${n}`, jobOpeningStatus: 'Open',
 departmentLabel: 'Service', employmentStatusLabel: 'Full-Time', location: {city: 'Novi', state: 'Michigan', postalCode: '48375', addressCountry: 'United States'},
 atsLocation: {country: null, countryId: null, state: null, city: null}, description: `<p><strong>Summary:&nbsp;</strong>Service warehouse robots &amp; train operators ${n}.</p><ul><li>PLC experience</li></ul>`,
 compensation: '$28-$34/hour DOE', datePosted: '2026-10-20', minimumExperience: 'Experienced', locationType: '0', ...extra}, formFields: {firstName: {isRequired: true, label: 'First Name'}}}});
function bambooNet({rows, total = rows.length, detail = id => json(bhDetail(Number(id) - 40))}) {
 const log = [];
 const transport = async (u, init) => {
  const url = new URL(u);
  log.push({path: url.pathname, redirect: init.redirect});
  assert.equal(url.origin, `https://${SUB}.bamboohr.com`);assert.equal(init.headers.Accept, 'application/json');assert.equal(init.redirect, url.pathname === '/careers/list' ? 'manual' : 'error');
  if (url.pathname === '/careers/list') return json({meta: {totalCount: total}, result: rows});
  const m = /^\/careers\/(\d+)\/detail$/.exec(url.pathname);
  assert.ok(m, url.pathname);
  return detail(m[1]);
 };
 return {transport, log};
}
const bhRows = n => Array.from({length: n}, (_, i) => bhRow(i + 1));
const northwindBamboo = {provider_key: 'bamboohr', tenant_key: 'Northwind', public_jobs_url: `https://${SUB}.bamboohr.com/careers`};

test('BambooHR reads the careers list and hydrates each opening from its detail', async () => {
 // Opening 43 closed between listing and detail; 44 is no longer Open.
 const {transport, log} = bambooNet({rows: bhRows(5), detail: id => id === '43' ? json({type: 'not_found'}, 404) : json(bhDetail(Number(id) - 40, id === '44' ? {jobOpeningStatus: 'Filled'} : {}))});
 const jobs = await fetchAts(northwindBamboo, {}, transport, {now: NOW});
 assert.deepEqual(log.map(l => l.path), ['/careers/list', '/careers/41/detail', '/careers/42/detail', '/careers/43/detail', '/careers/44/detail', '/careers/45/detail']);
 assert.deepEqual([jobs.length, jobs.closed_external_job_ids], [3, ['43', '44']]);
 const [first] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], ['41', 'Field Technician 1', 'Novi, Michigan, United States', `https://${SUB}.bamboohr.com/careers/41`]);
 assert.equal(first.description, 'Summary: Service warehouse robots & train operators 1. PLC experience');
 assert.deepEqual([first.source_posted_at, first.source_posted_at_precision, first.source_posted_at_confidence, first.employment_type], ['2026-10-20T00:00:00.000Z', 'day', 'high', 'Full-time']);
 // Free-text compensation is never a salary; it stays in raw_payload.
 assert.deepEqual([first.salary_min, first.salary_max, first.raw_payload.compensation], [null, null, '$28-$34/hour DOE']);
 // Listing mode: the list only.
 const listing = bambooNet({rows: bhRows(2)});
 const listed = await fetchAts(northwindBamboo, {}, listing.transport, {listing: true});
 assert.deepEqual([listed.length, listed[0].description, listed[0].location, listing.log.length], [2, '', 'Novi, Michigan', 1]);
 assert.equal((await fetchAtsDetails(northwindBamboo, listed, bambooNet({rows: []}).transport)).jobs.length, 2);
});

test('BambooHR remote openings, skipped rows and inventory that does not add up', async () => {
 const remote = bhRow(1, {location: {city: null, state: null}, atsLocation: {country: 'United States', state: 'Washington', province: null, city: 'Bellingham'}, locationType: '1'});
 assert.equal((await fetchAts(northwindBamboo, {}, bambooNet({rows: [remote]}).transport, {listing: true}))[0].location, 'Bellingham, Washington, United States (Remote)');
 // A row without an ID or a title is skipped; the rest of the board is read.
 const rows = [bhRow(1), bhRow(2, {id: null}), bhRow(3, {jobOpeningName: '  '}), bhRow(4)];
 assert.deepEqual((await fetchAts(northwindBamboo, {}, bambooNet({rows}).transport, {listing: true})).map(j => j.external_job_id), ['41', '44']);
 // A board where every row lacks one is not a board this parser understands.
 await assert.rejects(fetchAts(northwindBamboo, {}, bambooNet({rows: [bhRow(1, {id: ''})]}).transport, {listing: true}), /ats_invalid_inventory/);
 // A present but malformed ID fails the board.
 await assert.rejects(fetchAts(northwindBamboo, {}, bambooNet({rows: [bhRow(1, {id: '../7'})]}).transport, {listing: true}), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwindBamboo, {}, bambooNet({rows: bhRows(2), total: 3}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindBamboo, {}, bambooNet({rows: [bhRow(1), bhRow(1)]}).transport, {listing: true}), /ats_inventory_incomplete/);
 await assert.rejects(fetchAts(northwindBamboo, {}, bambooNet({rows: bhRows(1), total: 2001}).transport, {listing: true}), /ats_inventory_truncated/);
 await assert.rejects(fetchAts(northwindBamboo, {}, async () => json({result: 'none'}), {listing: true}), /ats_invalid_inventory/);
 // An unknown subdomain redirects to the vendor's home page.
 await assert.rejects(fetchAts(northwindBamboo, {}, async () => redirect('https://www.bamboohr.com/')), /ats_career_site_unverified/);
 const read = detail => fetchAts(northwindBamboo, {}, bambooNet({rows: bhRows(1), detail: () => json(detail)}).transport, {now: NOW});
 await assert.rejects(read(bhDetail(2)), /ats_detail_identity_mismatch/);
 await assert.rejects(read(bhDetail(1, {jobOpeningShareUrl: 'https://contoso.bamboohr.com/careers/41'})), /ats_detail_identity_mismatch/);
 await assert.rejects(read(bhDetail(1, {description: ''})), /ats_invalid_detail/);
 await assert.rejects(read({result: {}}), /ats_invalid_detail/);
 // The share URL's host may be capitalized; a future datePosted is no date; long bodies are cut.
 const odd = (await read(bhDetail(1, {jobOpeningShareUrl: `https://Northwind.bamboohr.com/careers/41`, datePosted: '2027-01-01', description: `<p>${'robot '.repeat(20000)}</p>`})))[0];
 assert.deepEqual([odd.source_posted_at, odd.source_posted_at_confidence, odd.description.length <= BODY_MAX_CHARS], [null, 'unknown', true]);
});

test('BambooHR tenants and links', async () => {
 assert.deepEqual((({sub, list, board_url}) => ({sub, list, board_url}))(bamboohrBoard('Northwind')), {sub: SUB, list: `https://${SUB}.bamboohr.com/careers/list`, board_url: `https://${SUB}.bamboohr.com/careers`});
 for (const tenant_key of ['', 'www', 'north wind', 'northwind.bamboohr.com', '-northwind', 'https://northwind.bamboohr.com/careers'])
  await assert.rejects(fetchAts({provider_key: 'bamboohr', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(bamboohrUrl('https://Northwind.bamboohr.com/careers/41'), {sub: SUB, job_id: '41'});
 assert.deepEqual(bamboohrUrl('https://northwind.bamboohr.com/careers'), {sub: SUB, job_id: null});
 assert.deepEqual(bamboohrUrl('https://northwind.bamboohr.com/jobs/view.php?id=12'), {sub: SUB, job_id: '12'});
 assert.equal(bamboohrUrl('https://www.bamboohr.com/careers/41'), null);
 assert.equal(bamboohrUrl('https://northwind.bamboohr.com/home'), null);
 assert.equal(bamboohrUrl('http://northwind.bamboohr.com/careers'), null);
});

// ---------- JazzHR ----------
const JZ = 'northwind';
const jzJob = ({code, title = `Controls Engineer ${code}`, status = 'Open', host = `${JZ}.applytojob.com`, city = 'Toledo', state = 'OH', country = 'United States', type = 'Full Time', description = `<p>Program robot cells &amp; PLCs ${code}.</p>`, id = `job_20261020120000_${String(code).toUpperCase().padEnd(16, 'X')}`}) => `		<job>
			<id><![CDATA[${id}]]></id>
			<internalcode><![CDATA[]]></internalcode>
			<status><![CDATA[${status}]]></status>
			<title><![CDATA[${title}]]></title>
			<department><![CDATA[Engineering]]></department>
			<url><![CDATA[${code === null ? '' : `https://${host}/apply/${code}/Controls-Engineer`}]]></url>
			<city><![CDATA[${city}]]></city>
			<state><![CDATA[${state}]]></state>
			<country><![CDATA[${country}]]></country>
			<postalcode><![CDATA[43604]]></postalcode>
			<description><![CDATA[${description}]]></description>
			<type><![CDATA[${type}]]></type>
			<experience><![CDATA[Mid Level]]></experience>
			<buttons><![CDATA[<script type="text/javascript" src="//app.jazz.co/widgets/buttons/create/${JZ}/${code}"></script>]]></buttons>
		</job>`;
const jzFeed = jobs => `<?xml version="1.0" encoding="utf-8"?>
<jobs>
	<publisher>JazzHR</publisher>
	<publisherurl>http://app.jazz.co</publisherurl>
	<lastBuildDate>Thu, 29 Oct 2026 21:00:25 GMT</lastBuildDate>
	<company><![CDATA[Northwind Robotics & Co]]></company>
${jobs.map(jzJob).join('\n')}
</jobs>
`;
function jazzNet(feed) {
 const log = [];
 const transport = async (u, init) => {
  log.push({url: u, redirect: init.redirect, accept: init.headers.Accept});
  assert.equal(u, `https://app.jazz.co/feeds/export/jobs/${JZ}`);assert.equal(init.redirect, 'manual');
  return typeof feed === 'function' ? feed() : xml(feed);
 };
 return {transport, log};
}
const northwindJazz = {provider_key: 'jazzhr', tenant_key: JZ, public_jobs_url: `https://${JZ}.applytojob.com/apply`};

test('JazzHR reads the whole board, bodies included, from one feed', async () => {
 const {transport, log} = jazzNet(jzFeed([{code: 'aB3dE5fG7h'}, {code: 'hU6r3M', city: '', state: '', country: 'Multiple Countries', type: 'Temporary'}, {code: 'X108Psc9Ko', host: 'careers.northwind.example'}, {code: 'zZ9yY8xX7w', status: 'On Hold'}]));
 const jobs = await fetchAts(northwindJazz, {}, transport);
 assert.equal(log.length, 1, 'one feed request, no detail requests');
 assert.deepEqual(jobs.map(j => [j.external_job_id, j.location, j.url, j.employment_type]), [
  ['aB3dE5fG7h', 'Toledo, OH, United States', `https://${JZ}.applytojob.com/apply/aB3dE5fG7h`, 'Full-time'],
  ['hU6r3M', 'Multiple Countries', `https://${JZ}.applytojob.com/apply/hU6r3M`, 'Temporary'],
  // A board on the employer's own careers domain still has its applytojob.com URL.
  ['X108Psc9Ko', 'Toledo, OH, United States', `https://${JZ}.applytojob.com/apply/X108Psc9Ko`, 'Full-time']]);
 const [first] = jobs;
 assert.deepEqual([first.title, first.description, first.source_posted_at, first.source_posted_at_confidence, first.salary_min], ['Controls Engineer aB3dE5fG7h', 'Program robot cells & PLCs aB3dE5fG7h.', null, 'unknown', null]);
 assert.deepEqual([first.raw_payload.site_name, first.raw_payload.feed_id, first.raw_payload.description], ['Northwind Robotics & Co', 'job_20261020120000_AB3DE5FG7HXXXXXX', undefined]);
 // Listing mode reads the same complete feed; slice hydration needs no request.
 assert.equal((await fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'aB3dE5fG7h'}])).transport, {listing: true}))[0].description, 'Program robot cells & PLCs aB3dE5fG7h.');
 assert.deepEqual((await fetchAtsDetails(northwindJazz, jobs, noNetwork)).jobs, jobs);
});

test('JazzHR skips jobs without a code or title and fails closed on feeds it does not understand', async () => {
 assert.deepEqual(await fetchAts(northwindJazz, {}, jazzNet(jzFeed([])).transport), []);
 const kept = await fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'aB3dE5fG7h'}, {code: null}, {code: 'qW2eR4tY6u', title: ''}])).transport);
 assert.deepEqual(kept.map(j => j.external_job_id), ['aB3dE5fG7h']);
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: null}])).transport), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'a.b'}])).transport), /ats_job_identity_missing/);
 // The same code twice (its URL is built from the code) is one posting.
 assert.equal((await fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'aB3dE5fG7h'}, {code: 'aB3dE5fG7h', host: 'careers.northwind.example'}])).transport)).length, 1);
 // A cut-off feed, an HTML page and an unknown tenant.
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'aB3dE5fG7h'}]).slice(0, -12)).transport), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(() => html('<html><body>JazzHR - Inactive Career Page</body></html>')).transport), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(() => html('', 404)).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindJazz, {}, jazzNet(() => redirect('https://evil.example/feed')).transport), /ats_career_site_unverified/);
 const big = jazzhrFeed(jzFeed([{code: 'aB3dE5fG7h', description: `<p>${'robot '.repeat(20000)}</p>`}]));
 assert.equal(big.rows.length, 1);
 assert.ok((await fetchAts(northwindJazz, {}, jazzNet(jzFeed([{code: 'aB3dE5fG7h', description: `<p>${'robot '.repeat(20000)}</p>`}])).transport))[0].description.length <= BODY_MAX_CHARS);
});

test('JazzHR tenants and links', async () => {
 assert.deepEqual((({feed, board_url}) => ({feed, board_url}))(jazzhrBoard('Northwind')), {feed: `https://app.jazz.co/feeds/export/jobs/${JZ}`, board_url: `https://${JZ}.applytojob.com/apply`});
 for (const tenant_key of ['', 'app', 'www', 'north wind', 'northwind.applytojob.com', 'northwind/jobs'])
  await assert.rejects(fetchAts({provider_key: 'jazzhr', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(jazzhrUrl(`https://${JZ}.applytojob.com/apply/aB3dE5fG7h/Controls-Engineer`), {sub: JZ, code: 'aB3dE5fG7h'});
 assert.deepEqual(jazzhrUrl(`https://${JZ}.applytojob.com/apply/jobs/`), {sub: JZ, code: null});
 assert.deepEqual(jazzhrUrl(`https://${JZ}.applytojob.com/`), {sub: JZ, code: null});
 assert.deepEqual(jazzhrUrl(`https://app.jazz.co/feeds/export/jobs/${JZ}`), {sub: JZ, code: null});
 assert.equal(jazzhrUrl('https://app.applytojob.com/notfound.html'), null);
 assert.equal(jazzhrUrl(`https://${JZ}.applytojob.com/app/share/aB3dE5fG7h`), null);
});

// ---------- Paycor Recruiting ----------
const CLIENT = '8a7882675331402e015338cb04a80363';
const pcId = n => `8a78839e75e27c1401761f6963${String(n).padStart(6, '0')}`;
const pcEntry = ({n, title = `Field Service Technician ${n}`, id = pcId(n), salary = '$60,000 - $70,000 per year', published = '2026-10-05T22:44:37Z'}) => `  <entry>
    <title>${title}</title>
    <link rel="alternate" href="https://www.northwind.example/careers?gnk=job&amp;gni=${id}" />
    <category term="Field Service" />
    <author>
      <name>United States Novi MI 48375</name>
    </author>
    <id>${id}</id>
    <updated>2026-10-14T16:20:10Z</updated>
    <published>${published}</published>
    <summary type="html">&lt;div&gt;&lt;b&gt;Service robot fleets&lt;/b&gt; &amp;amp; train customers ${n}.&amp;nbsp;&lt;/div&gt;&lt;ul&gt;&lt;li&gt;Travel 50%&lt;/li&gt;&lt;/ul&gt;</summary>
    <newton:openings>1</newton:openings>
    <newton:department>Field Service</newton:department>
    <newton:location>Novi</newton:location>
    <newton:priority>Normal</newton:priority>
    <newton:country>United States</newton:country>
    <newton:state>MI</newton:state>
    <newton:postal_code>48375</newton:postal_code>
    ${salary ? `<newton:salary>${salary}</newton:salary>` : '<newton:salary />'}
    <newton:job_target_apply_url>https://api.recruitingbypaycor.com/v1/jobs/${id}/apply</newton:job_target_apply_url>
  </entry>`;
const pcFeed = entries => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:newton="http://www.newtonsoftware.com" version="1.0">
  <title>Paycor Recruiting Feed</title>
  <generator>Northwind Robotics &amp; Co</generator>
${entries.map(pcEntry).join('\n')}
</feed>
`;
function paycorNet(feed) {
 const log = [];
 const transport = async (u, init) => {
  log.push(u);
  assert.equal(u, `https://recruitingbypaycor.com/career/CareerAtomFeed.action?clientId=${CLIENT}`);assert.equal(init.redirect, 'manual');
  return typeof feed === 'function' ? feed() : html(feed);
 };
 return {transport, log};
}
const northwindPaycor = {provider_key: 'paycor', tenant_key: CLIENT.toUpperCase(), public_jobs_url: `https://recruitingbypaycor.com/career/CareerHome.action?clientId=${CLIENT}`};

test('Paycor reads the whole career page, bodies included, from its Atom feed', async () => {
 const {transport, log} = paycorNet(pcFeed([{n: 1}, {n: 2, salary: null, published: '2016-07-15T16:11:44Z'}]));
 const jobs = await fetchAts(northwindPaycor, {}, transport);
 assert.equal(log.length, 1);
 const [first, second] = jobs;
 assert.deepEqual([first.external_job_id, first.title, first.location, first.url], [pcId(1), 'Field Service Technician 1', 'Novi, MI, United States', `https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${CLIENT}&id=${pcId(1)}`]);
 assert.equal(first.description, 'Service robot fleets & train customers 1. Travel 50%');
 // `published` is a reused requisition's creation time: a low-confidence date.
 assert.deepEqual([second.source_posted_at, second.source_posted_at_confidence, second.source_posted_at_precision, second.source_updated_at], ['2016-07-15T16:11:44.000Z', 'low', 'instant', '2026-10-14T16:20:10.000Z']);
 // The salary text stays in raw_payload; the employer's embedding link is never used.
 assert.deepEqual([first.salary_min, first.raw_payload.salary_text, first.raw_payload.site_name, JSON.stringify(first).includes('northwind.example')], [null, '$60,000 - $70,000 per year', 'Northwind Robotics & Co', false]);
 assert.deepEqual((await fetchAtsDetails(northwindPaycor, jobs, noNetwork)).jobs, jobs);
});

test('Paycor skips entries without an ID or title and fails closed on feeds it does not understand', async () => {
 assert.deepEqual(await fetchAts(northwindPaycor, {}, paycorNet(pcFeed([])).transport), []);
 assert.deepEqual((await fetchAts(northwindPaycor, {}, paycorNet(pcFeed([{n: 1}, {n: 2, id: ''}, {n: 3, title: ''}])).transport)).map(j => j.external_job_id), [pcId(1)]);
 await assert.rejects(fetchAts(northwindPaycor, {}, paycorNet(pcFeed([{n: 1, id: ''}])).transport), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindPaycor, {}, paycorNet(pcFeed([{n: 1, id: '../x'}])).transport), /ats_job_identity_missing/);
 await assert.rejects(fetchAts(northwindPaycor, {}, paycorNet(pcFeed([{n: 1}]).slice(0, -10)).transport), /ats_invalid_inventory/);
 await assert.rejects(fetchAts(northwindPaycor, {}, paycorNet(() => html('<!DOCTYPE html><html><title>Paycor Recruiting, A Paychex Company</title></html>', 404)).transport), /ats_career_site_unverified/);
 await assert.rejects(fetchAts(northwindPaycor, {}, paycorNet(() => html('<html><body>Maintenance</body></html>')).transport), /ats_invalid_inventory/);
 assert.equal(paycorFeed(pcFeed([{n: 1}])).company, 'Northwind Robotics & Co');
});

test('Paycor tenants and links', async () => {
 assert.equal(paycorBoard(CLIENT.toUpperCase()).board_url, `https://recruitingbypaycor.com/career/CareerHome.action?clientId=${CLIENT}`);
 for (const tenant_key of ['', 'northwind', CLIENT.slice(1), `${CLIENT}0`, `${CLIENT.slice(0, 31)}g`])
  await assert.rejects(fetchAts({provider_key: 'paycor', tenant_key}, {}, noNetwork), /unsupported_or_unresolved_ats/, tenant_key);
 assert.deepEqual(paycorUrl(`https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${CLIENT}&id=${pcId(1)}&source=&lang=en`), {client_id: CLIENT, job_id: pcId(1)});
 assert.deepEqual(paycorUrl(`https://recruitingbypaycor.com/career/CareerHome.action?clientId=${CLIENT.toUpperCase()}`), {client_id: CLIENT, job_id: null});
 assert.deepEqual(paycorUrl(`https://newton.newtonsoftware.com/career/CareerHome.action?clientId=${CLIENT}`), {client_id: CLIENT, job_id: null});
 assert.equal(paycorUrl('https://recruitingbypaycor.com/home/my-job'), null);
 assert.equal(paycorUrl(`https://hcm.paycor.com/career/CareerHome.action?clientId=${CLIENT}`), null);
});
