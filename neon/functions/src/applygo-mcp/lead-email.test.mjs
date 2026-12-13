// Parser fixtures for "These jobs are for ApplyGo" lead emails (#1339).
// Every fixture body is fictional and sanitized; no real email is stored in Git.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseLeadEmail, detectAts, leadJobIdentity, normalizeCompanies, extractLeadBlock, boardUrl, SUPPORTED_PROVIDERS} from './lead-email.mjs';
import {providers} from './ats-fetch.mjs';

const fixture = name => readFileSync(new URL(`./test-fixtures/lead-emails/${name}`, import.meta.url), 'utf8');
const pick = c => ({name: c.name, ats_provider: c.ats_provider, tenant: c.tenant, board_url: c.board_url, careers_url: c.careers_url});

test('the supported list is exactly the providers ingestion can read', () => {
  assert.deepEqual([...SUPPORTED_PROVIDERS].sort(), [...providers].sort());
});

test('bold headers with bullet fields: supported boards, custom forms and Teamtailor', () => {
  const r = parseLeadEmail(fixture('bullets.txt'));
  assert.equal(r.format, 'prose');
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Example Co', ats_provider: 'ashby', tenant: 'exampleco', board_url: 'https://jobs.ashbyhq.com/exampleco', careers_url: 'https://example.test/careers'},
    {name: 'Northwind Robotics', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://northwind.test/jobs'},
    {name: 'Fabrikam Labs', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://fabrikam.test/careers'},
    {name: 'Contoso Devices', ats_provider: 'greenhouse', tenant: 'contosodevices', board_url: 'https://boards.greenhouse.io/contosodevices', careers_url: 'https://contoso.test/careers'},
  ]);
  const [example, northwind, fabrikam, contoso] = r.companies;
  assert.equal(example.location, 'San Francisco HQ; hybrid');
  assert.deepEqual(example.roles, ['Developer Relations Engineer', 'Solutions Engineer']);
  assert.equal(example.pay, 'pay unverified, likely in band');
  assert.equal(example.notes, 'strong overlap with teaching background');
  assert.equal(example.description, 'developer tools for robot fleets');
  assert.deepEqual(example.job_urls, []);
  assert.equal(northwind.ats_claim, 'custom');
  assert.equal(fabrikam.ats_claim, 'teamtailor');
  // A job-level board URL yields the tenant and is also returned as a job URL.
  assert.deepEqual(contoso.job_urls, ['https://job-boards.greenhouse.io/contosodevices/jobs/4012345007']);
  assert.equal(contoso.jobs[0].external_job_id, '4012345007');
  // The sign-off is not a company note.
  assert.equal(contoso.notes, null);
});

test('numbered one-line entries: Lever, Workday job URL and Dover', () => {
  const r = parseLeadEmail(fixture('numbered.txt'));
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Tailspin Analytics', ats_provider: 'lever', tenant: 'tailspin', board_url: 'https://jobs.lever.co/tailspin', careers_url: 'https://tailspin.test/careers'},
    {name: 'Adatum Health', ats_provider: 'workday', tenant: 'adatum.wd5/AdatumCareers', board_url: 'https://adatum.wd5.myworkdayjobs.com/AdatumCareers', careers_url: 'https://adatum.test/join'},
    {name: 'Litware Learning', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://litware.test/careers'},
  ]);
  assert.equal(r.companies[0].location, 'Palo Alto');
  assert.deepEqual(r.companies[0].roles, ['ML Engineer, Evaluation', 'Applied Scientist']);
  assert.equal(r.companies[1].pay, '$140k-$170k');
  assert.equal(r.companies[1].jobs[0].external_job_id, 'R-10442');
  assert.equal(r.companies[2].ats_claim, 'dover');
  assert.equal(r.companies[2].notes, null);
});

test('Company: blocks separated by --- with a separate Board line', () => {
  const r = parseLeadEmail(fixture('company-blocks.txt'));
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Wingtip Systems', ats_provider: 'smartrecruiters', tenant: 'WingtipSystems', board_url: 'https://jobs.smartrecruiters.com/WingtipSystems', careers_url: 'https://wingtip.test/careers'},
    {name: 'Proseware Automation', ats_provider: 'gem', tenant: 'proseware', board_url: 'https://jobs.gem.com/proseware', careers_url: 'https://proseware.test/careers'},
    // A named provider without a board URL has no tenant: it still needs resolution.
    {name: 'Woodgrove Sensors', ats_provider: 'ashby', tenant: null, board_url: null, careers_url: 'https://woodgrove.test/careers'},
  ]);
  assert.equal(r.companies[0].notes, 'posts infrequently; check monthly');
});

test('daily digest: direct job URLs with Posted and Salary; a job without a company stays unassigned', () => {
  const r = parseLeadEmail(fixture('digest.txt'));
  assert.equal(r.format, 'digest');
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Example Co', ats_provider: 'ashby', tenant: 'exampleco', board_url: 'https://jobs.ashbyhq.com/exampleco', careers_url: null},
    {name: 'Northwind Robotics', ats_provider: 'greenhouse', tenant: 'northwindrobotics', board_url: 'https://boards.greenhouse.io/northwindrobotics', careers_url: null},
  ]);
  assert.deepEqual(r.companies[0].jobs, [{url: 'https://jobs.ashbyhq.com/exampleco/3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f', provider: 'ashby', tenant: 'exampleco', external_job_id: '3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f', title: 'Developer Advocate', posted: '2026-10-12', salary: '$150,000 – $180,000'}]);
  assert.equal(r.companies[1].jobs[0].title, 'Robotics Educator');
  assert.equal(r.companies[0].notes, null);
  // "Platform Engineer — Remote" names no company; a tenant slug is never promoted to a company name.
  assert.equal(r.unassigned_jobs.length, 1);
  assert.equal(r.unassigned_jobs[0].tenant, 'unlabeled');
  assert.ok(r.warnings.includes('jobs_without_company:1'));
});

test('a corrected digest with LinkedIn job links names companies from "Title — Company — Location" lines', () => {
  const r = parseLeadEmail(fixture('digest-linkedin.txt'));
  assert.equal(r.format, 'digest');
  assert.deepEqual(r.companies.map(c => [c.name, c.ats_provider, c.roles[0]]), [['Northwind Robotics', 'unknown', 'Applied AI Engineer'], ['Contoso', 'unknown', 'Machine Learning Engineer, Search Quality'], ['Fabrikam Medical', 'unknown', 'Software Engineer - AI Engineer II/III']]);
  // A LinkedIn page is discovery evidence only, never a job URL; the companies go to ATS resolution.
  assert.ok(r.companies.every(c => c.jobs.length === 0 && c.board_url === null));
  // "Forward Deployed Engineer — Remote" names no company, and no title is ever taken as one.
  assert.ok(!r.companies.some(c => /engineer/i.test(c.name)));
});

test('a applygo-leads JSON block wins over the prose and gets the same URL rules', () => {
  const r = parseLeadEmail(fixture('json-block.txt'));
  assert.equal(r.format, 'json_block');
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Example Co', ats_provider: 'ashby', tenant: 'exampleco', board_url: 'https://jobs.ashbyhq.com/exampleco', careers_url: 'https://example.test/careers'},
    {name: 'Fabrikam Labs', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://fabrikam.test/careers'},
  ]);
  assert.deepEqual(r.companies[0].jobs[0], {url: 'https://jobs.ashbyhq.com/exampleco/3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f', provider: 'ashby', tenant: 'exampleco', external_job_id: '3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f', title: 'Developer Advocate', posted: '2026-10-12', salary: '$150k-$180k'});
  assert.equal(r.companies[1].ats_claim, 'custom');
});

test('an invalid JSON block falls back to the prose and says so', () => {
  const body = 'Lead\n\n**Example Co**\n- Board: https://jobs.ashbyhq.com/exampleco\n\n```applygo-leads\n{"schema":"applygo_leads_v1","companies":[\n```\n';
  const r = parseLeadEmail(body);
  assert.equal(r.format, 'prose');
  assert.ok(r.warnings.includes('lead_block_json_invalid'));
  assert.equal(r.companies[0].tenant, 'exampleco');
  assert.equal(extractLeadBlock('```applygo-leads\n{"schema":"other","companies":[]}\n```').error, 'lead_block_schema_invalid');
  assert.equal(extractLeadBlock('no block').found, false);
});

test('URL detection covers every supported provider and maps unsupported hosts to a named claim', () => {
  const cases = [
    ['https://boards.greenhouse.io/acme', 'greenhouse', 'acme', 'board'],
    ['https://job-boards.greenhouse.io/acme/jobs/123456', 'greenhouse', 'acme', 'job'],
    ['https://boards.greenhouse.io/embed/job_board?for=acme', 'greenhouse', 'acme', 'board'],
    ['https://boards-api.greenhouse.io/v1/boards/acme/jobs', 'greenhouse', 'acme', 'board'],
    ['https://jobs.ashbyhq.com/acme', 'ashby', 'acme', 'board'],
    ['https://jobs.ashbyhq.com/acme/3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f/application', 'ashby', 'acme', 'job'],
    ['https://jobs.lever.co/acme', 'lever', 'acme', 'board'],
    ['https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE', 'dayforce', 'wafna/USACAREERSITE', 'board'],
    ['https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/5351', 'dayforce', 'wafna/USACAREERSITE', 'job'],
    ['https://jobs.gem.com/acme', 'gem', 'acme', 'board'],
    ['https://jobs.smartrecruiters.com/Acme/744000012345678-developer-advocate', 'smartrecruiters', 'Acme', 'job'],
    ['https://acme.wd1.myworkdayjobs.com/External', 'workday', 'acme.wd1/External', 'board'],
    ['https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/Engineer_JR-77', 'workday', 'acme.wd1/External', 'job'],
  ];
  for (const [url, provider, tenant, kind] of cases) {
    const d = detectAts(url);
    assert.deepEqual([d?.provider, d?.tenant, d?.kind, d?.supported], [provider, tenant, kind, true], url);
  }
  assert.equal(detectAts('https://jobs.smartrecruiters.com/Acme/744000012345678-developer-advocate').external_job_id, '744000012345678');
  // Dover boards are named by careers-page UUID; a job link names only the slug and stays unresolved.
  const doverPage = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
  for (const url of [`https://app.dover.com/Acme/careers/${doverPage.toUpperCase()}`, `https://app.dover.io/careers/${doverPage}`, `https://app.dover.io/api/v1/careers-page/${doverPage}/jobs`])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.tenant, detectAts(url)?.kind, detectAts(url)?.board_url], ['dover', doverPage, 'board', `https://app.dover.com/careers/${doverPage}`], url);
  assert.deepEqual([detectAts('https://app.dover.com/apply/Acme/1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d').provider, detectAts('https://app.dover.com/apply/Acme/1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d').supported], ['dover', false]);
  assert.equal(boardUrl('dover', 'acme'), null);
  const rip = detectAts('https://ats.rippling.com/en-US/northwind-careers/jobs/3C4D5E6F-7A8B-4C3D-AE4F-5A6B7C8D9EAF');
  assert.deepEqual([rip.provider, rip.tenant, rip.kind, rip.external_job_id, rip.board_url], ['rippling', 'northwind-careers', 'job', '3c4d5e6f-7a8b-4c3d-ae4f-5a6b7c8d9eaf', 'https://ats.rippling.com/northwind-careers/jobs']);
  assert.deepEqual([detectAts('https://ats.rippling.com/northwind-careers/jobs').kind, detectAts('https://www.rippling.com/careers').supported], ['board', false]);
  const pin = detectAts('https://northwind.pinpointhq.com/en/postings/6f7a8b9c-0d1e-4f6a-9b7c-8d9eafb0c1d2');
  assert.deepEqual([pin.provider, pin.tenant, pin.kind, pin.board_url], ['pinpoint', 'northwind', 'board', 'https://northwind.pinpointhq.com']);
  for (const [url, provider] of [['https://app.jobvite.com/CompanyJobs/Careers.aspx?c=qRlaVfw1', 'jobvite'], ['https://app.dover.com/jobs/acme', 'dover'], ['https://apply.workable.com/j/AB12CD34EF', 'workable'], ['https://acme.teamtailor.com/jobs', 'teamtailor'], ['https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001', 'paylocity'], ['https://job-boards.eu.greenhouse.io/acme', 'greenhouse_eu'], ['https://jobs.eu.lever.co/acme', 'lever_eu']])
    assert.deepEqual([detectAts(url).provider, detectAts(url).supported], [provider, false], url);
  for (const url of ['https://example.test/careers', 'not a url', 'ftp://jobs.lever.co/acme', 'https://boards.greenhouse.io/', 'https://boards.greenhouse.io/embed/job_board'])
    assert.equal(detectAts(url), null, url);
  assert.equal(boardUrl('workday', 'acme.wd1/External'), null);
});

test('pre-parsed companies never take a tenant from a declared provider name', () => {
  const r = normalizeCompanies([
    {name: 'Example Co', ats: 'ashby', tenant: 'exampleco'},
    {name: 'Contoso Devices', board_url: 'https://boards.greenhouse.io/contosodevices'},
    {name: ''},
    'not an object',
  ]);
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Example Co', ats_provider: 'ashby', tenant: null, board_url: null, careers_url: null},
    {name: 'Contoso Devices', ats_provider: 'greenhouse', tenant: 'contosodevices', board_url: 'https://boards.greenhouse.io/contosodevices', careers_url: null},
  ]);
  assert.deepEqual(r.warnings, ['company_2_missing_name', 'company_3_not_object']);
});

test('two different boards for one company are ambiguous and left for resolution', () => {
  const r = parseLeadEmail('**Example Co**\n- ATS: https://jobs.ashbyhq.com/exampleco\n- Board: https://boards.greenhouse.io/exampleco\n');
  assert.deepEqual(pick(r.companies[0]), {name: 'Example Co', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: null});
  assert.equal(r.companies[0].ats_claim, 'conflicting_boards');
});

test('Manatal boards and WordPress job endpoints are recognized; a self-hosted feed in a lead goes to resolution', () => {
  const job = detectAts('https://www.careers-page.com/Northwind-Staffing/job/NW0001XY');
  assert.deepEqual([job.provider, job.tenant, job.kind, job.external_job_id, job.url, job.board_url], ['manatal', 'northwind-staffing', 'job', 'NW0001XY', 'https://www.careers-page.com/northwind-staffing/job/NW0001XY', 'https://www.careers-page.com/northwind-staffing']);
  assert.deepEqual(leadJobIdentity('https://careers-page.com/northwind-staffing/job/NW0001XY/'), {provider: 'manatal', tenant: 'northwind-staffing', external_job_id: 'NW0001XY', url: 'https://www.careers-page.com/northwind-staffing/job/NW0001XY'});
  assert.deepEqual([detectAts('https://www.careers-page.com/api/v1.0/c/northwind-staffing/jobs/?page=2').tenant, detectAts('https://www.careers-page.com/northwind-staffing').kind], ['northwind-staffing', 'board']);
  assert.equal(detectAts('https://www.careers-page.com/api/v2/other'), null);
  const rest = detectAts('https://Jobs.Northwind-Staffing.example/wp-json/wp/v2/job?search=Japanese%20Bilingual&per_page=5');
  assert.deepEqual([rest.provider, rest.tenant, rest.kind, rest.self_hosted, rest.board_url], ['wordpress_jobs', 'jobs.northwind-staffing.example/job?search=japanese+bilingual', 'board', true, 'https://jobs.northwind-staffing.example/wp-json/wp/v2/job?search=japanese+bilingual']);
  const rss = detectAts('https://www.northwind-staffing.example/feed/?post_type=job_listing&paged=3');
  assert.deepEqual([rss.provider, rss.tenant, rss.board_url], ['wordpress_rss', 'www.northwind-staffing.example/job_listing', 'https://www.northwind-staffing.example/feed/?post_type=job_listing']);
  // WordPress job pages name no requisition the sweep can match; insecure or malformed endpoints are not boards.
  for (const url of ['https://www.northwind-staffing.example/job/063406/', 'http://www.northwind-staffing.example/feed/?post_type=job_listing', 'https://www.northwind-staffing.example/feed/',
    'https://10.0.0.1/wp-json/wp/v2/job', 'https://www.northwind-staffing.example/wp-json/wp/v2/job?search=%3Cscript%3E'])
    assert.equal(detectAts(url), null, url);
  assert.equal(leadJobIdentity('https://jobs.northwind-staffing.example/wp-json/wp/v2/job'), null);
  assert.equal(boardUrl('wordpress_rss', 'www.northwind-staffing.example/job_listing?s=japanese'), 'https://www.northwind-staffing.example/feed/?post_type=job_listing&s=japanese');
  assert.deepEqual([boardUrl('manatal', 'northwind-staffing'), boardUrl('wordpress_jobs', '127.0.0.1/job'), boardUrl('manatal', 'Northwind_Staffing')], ['https://www.careers-page.com/northwind-staffing', null, null]);
  // Any host can serve a WordPress feed: a lead never creates a source from one, only a resolution item carrying its URL.
  const r = parseLeadEmail('**Northwind Staffing**\n- Board: https://www.northwind-staffing.example/feed/?post_type=job_listing\n- Roles: Bilingual Coordinator\n');
  assert.deepEqual(pick(r.companies[0]), {name: 'Northwind Staffing', ats_provider: 'unknown', tenant: null, board_url: 'https://www.northwind-staffing.example/feed/?post_type=job_listing', careers_url: null});
  assert.equal(r.companies[0].ats_claim, 'wordpress_rss');
  const m = parseLeadEmail('**Northwind Staffing**\n- Board: https://www.careers-page.com/northwind-staffing\n');
  assert.deepEqual(pick(m.companies[0]), {name: 'Northwind Staffing', ats_provider: 'manatal', tenant: 'northwind-staffing', board_url: 'https://www.careers-page.com/northwind-staffing', careers_url: null});
});

test('prose without company fields yields no leads', () => {
  const r = parseLeadEmail('Hey — nothing concrete today.\n\n1. Remember to check the conference list next week.\n\n— Muse');
  assert.deepEqual(r.companies, []);
  assert.deepEqual(r.unassigned_jobs, []);
});

test('#1359: a trailing parenthetical is stripped from the name and a dash inside it never splits the name', () => {
  const r = parseLeadEmail(fixture('parenthetical.txt'));
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Acme', ats_provider: 'ashby', tenant: 'acmelabs', board_url: 'https://jobs.ashbyhq.com/acmelabs', careers_url: 'https://acme.test/careers'},
    {name: 'Globex', ats_provider: 'lever', tenant: 'globex', board_url: 'https://jobs.lever.co/globex', careers_url: null},
    // An unclosed "(" is never cut inside: the tail is a description.
    {name: 'Initech', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://initech.test/jobs'},
  ]);
  const [acme, globex, initech] = r.companies;
  assert.equal(acme.description, 'Physical AI — robotic labs');
  assert.equal(acme.location, null);
  assert.equal(globex.location, 'Austin, TX');
  assert.equal(globex.description, 'warehouse automation');
  assert.equal(initech.description, 'Series B robotics; hiring');
  // The same rules apply to a bold header and an explicit "Company:" line.
  assert.equal(parseLeadEmail('**Acme** (Physical AI — robotic labs)\n- Board: https://jobs.ashbyhq.com/acmelabs\n').companies[0].name, 'Acme');
  assert.equal(parseLeadEmail('Company: Acme (Physical AI — robotic labs)\nBoard: https://jobs.ashbyhq.com/acmelabs\n').companies[0].name, 'Acme');
});

test('#1359: a bare company-name line followed by labeled bullets parses; TriNet Hire is a named unsupported ATS', () => {
  const r = parseLeadEmail(fixture('bare-name.txt'));
  assert.equal(r.format, 'prose');
  assert.deepEqual(r.companies.map(pick), [
    {name: 'Example Labs Inc', ats_provider: 'unknown', tenant: null, board_url: null, careers_url: 'https://app.trinethire.com/companies/12345-example-labs-inc/jobs/999-applied-ml-engineer'},
  ]);
  const [lab] = r.companies;
  assert.equal(lab.ats_claim, 'trinet');
  assert.equal(lab.location, 'Palo Alto, CA');
  assert.deepEqual(lab.roles, ['Applied ML Engineer (Full-time)']);
  assert.equal(lab.pay, 'verified $150,000–$200,000 base');
  assert.equal(lab.notes, null, 'neither the greeting nor the sign-off is a note');
  assert.deepEqual(detectAts('https://app.trinethire.com/companies/12345-example-labs-inc/jobs'), {provider: 'trinet', supported: false, url: 'https://app.trinethire.com/companies/12345-example-labs-inc/jobs'});
  // A bare line needs a labeled bullet directly under it: a sentence or an unlabeled list is not a company.
  assert.deepEqual(parseLeadEmail('Thanks for the list\n- remember the conference\n').companies, []);
  assert.deepEqual(parseLeadEmail('Please look at these.\n- Careers: https://example.test/careers\n').companies, []);
});

// #1367: a lead's job URL names the requisition in the form the ATS sweep stores it.
test('leadJobIdentity returns provider, tenant and the sweep external ID only for one exact supported posting', () => {
  const uuid = '0F1E2D3C-4B5A-4968-8776-A5B4C3D2E1F0';
  assert.deepEqual(leadJobIdentity(`https://jobs.ashbyhq.com/examplelabs/${uuid}`),
    {provider: 'ashby', tenant: 'examplelabs', external_job_id: uuid.toLowerCase(), url: `https://jobs.ashbyhq.com/examplelabs/${uuid}`});
  assert.equal(leadJobIdentity(`https://jobs.ashbyhq.com/examplelabs/${uuid}/application?utm_source=x`).external_job_id, uuid.toLowerCase());
  assert.equal(leadJobIdentity(`https://jobs.lever.co/examplelabs/${uuid}`).external_job_id, uuid.toLowerCase());
  assert.deepEqual(leadJobIdentity('https://boards.greenhouse.io/contosodevices/jobs/4012345'), {provider: 'greenhouse', tenant: 'contosodevices', external_job_id: '4012345', url: 'https://boards.greenhouse.io/contosodevices/jobs/4012345'});
  assert.equal(leadJobIdentity('https://job-boards.greenhouse.io/embed/job_app?for=contosodevices&token=4012345').external_job_id, '4012345');
  assert.equal(leadJobIdentity('https://jobs.smartrecruiters.com/ExampleLabs/744000012345678-staff-engineer').external_job_id, '744000012345678');
  assert.deepEqual(leadJobIdentity('https://examplelabs.wd5.myworkdayjobs.com/en-US/External/job/Remote-US/Staff-Engineer_JR2026001'),
    {provider: 'workday', tenant: 'examplelabs.wd5/External', external_job_id: 'JR2026001', url: 'https://examplelabs.wd5.myworkdayjobs.com/en-US/External/job/Remote-US/Staff-Engineer_JR2026001'});
  // Board roots, unsupported hosts and non-URLs name no requisition.
  for (const url of ['https://jobs.ashbyhq.com/examplelabs', 'https://boards.greenhouse.io/contosodevices', 'https://examplelabs.teamtailor.com/jobs/123-staff-engineer', 'https://apply.workable.com/examplelabs/',
    'https://careers.example.test/jobs/123', 'not a url', 'https://jobs.ashbyhq.com/examplelabs/not-a-uuid'])
    assert.equal(leadJobIdentity(url), null, url);
});

test('Dayforce identity requires namespace, exact site and numeric posting ID',()=>{
 const job=detectAts('https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/5351');
 assert.equal(job.external_job_id,'5351');assert.equal(job.board_url,'https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE');
 assert.equal(boardUrl('dayforce','wafna/USACAREERSITE'),job.board_url);
 for(const url of ['https://jobs.dayforcehcm.com/en-US/wafna','https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/../other','https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/abc']) assert.equal(detectAts(url)?.supported,false,url);
});

test('ADP MyJobs and Workforce Now, UKG Pro and Jibe URLs map to their provider and canonical tenant', () => {
  const cid = '4f1d2c3b-5a69-4788-9a0b-1c2d3e4f5a6b', board = '7c1e2d3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f', opp = '0b5c3a3e-0000-4000-8000-000000000001';
  const pickAts = d => [d?.provider, d?.tenant, d?.kind, d?.supported, d?.board_url];
  assert.deepEqual(pickAts(detectAts('https://myjobs.adp.com/NorthwindCareers/cx/job-listing?c=2201234&d=External')), ['adp_recruiting', 'northwindcareers', 'board', true, 'https://myjobs.adp.com/northwindcareers/cx']);
  assert.deepEqual(leadJobIdentity('https://myjobs.adp.com/northwindcareers/cx/job-details?reqId=5001200000001&lang=en_US'),
    {provider: 'adp_recruiting', tenant: 'northwindcareers', external_job_id: '5001200000001', url: 'https://myjobs.adp.com/northwindcareers/cx/job-details?reqId=5001200000001'});
  const wfn = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid.toUpperCase()}&ccId=19000101_000001&lang=en_US&selectedMenuKey=CareerCenter`;
  assert.deepEqual(pickAts(detectAts(wfn)), ['adp_recruiting', `wfn:${cid}`, 'board', true, `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=19000101_000001&lang=en_US`]);
  // A non-default ccId belongs to the tenant; the cloud host stays in board_url, which the source records.
  const cloud = detectAts(`https://workforcenow.cloud.adp.com/mascsr/default/mdf/recruitment/recruitment.html?ccid=9200012345678_2&cid=${cid}&jobId=9201100000001_1&lang=en_US`);
  assert.deepEqual([cloud.tenant, cloud.kind, cloud.external_job_id, new URL(cloud.board_url).hostname], [`wfn:${cid}/9200012345678_2`, 'job', '9201100000001_1', 'workforcenow.cloud.adp.com']);
  assert.equal(cloud.url, `https://workforcenow.cloud.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=9200012345678_2&jobId=9201100000001_1&lang=en_US`);
  // ADP shapes without a public listing API are a named unsupported claim.
  for (const url of ['https://recruiting.adp.com/srccar/public/RTI.home?c=1101234&d=ExternalCareerSite', 'https://workforcenow.adp.com/', 'https://myjobs.adp.com/public/staffing/v1/career-site/x'])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.supported], ['adp_recruiting', false], url);
  // UKG Pro: <alias>/<board id>; the host (any of the three families) stays in board_url.
  assert.deepEqual(pickAts(detectAts(`https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${board.toUpperCase()}/?o=postedDateDesc&q=`)), ['ukg_pro', `FAB1000FABI/${board}`, 'board', true, `https://recruiting2.ultipro.com/FAB1000FABI/JobBoard/${board}`]);
  assert.deepEqual(leadJobIdentity(`https://fabrikam.rec.pro.ukg.net/FAB1000FABI/JobBoard/${board}/OpportunityDetail?opportunityId=${opp.toUpperCase()}`),
    {provider: 'ukg_pro', tenant: `FAB1000FABI/${board}`, external_job_id: opp, url: `https://fabrikam.rec.pro.ukg.net/FAB1000FABI/JobBoard/${board}/OpportunityDetail?opportunityId=${opp}`});
  for (const url of ['https://recruiting.ultipro.com/FAB1000FABI/JobBoard/', 'https://FABRIKAM.rec.pro.ukg.net/FAB1000FABI', `https://recruiting.ultipro.com/FAB1000FABI/JobBoard/${board}/OpportunityDetail?opportunityId=x`])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.supported], ['ukg_pro', false], url);
  // A UKG tenant does not name its host, so there is no board URL without the recorded one.
  assert.deepEqual([boardUrl('ukg_pro', `FAB1000FABI/${board}`), boardUrl('adp_recruiting', 'northwindcareers'), boardUrl('adp_recruiting', 'wfn:bad'), boardUrl('jibe', 'careers.tailspin.example'), boardUrl('jibe', '127.0.0.1')],
    [null, 'https://myjobs.adp.com/northwindcareers/cx', null, 'https://careers.tailspin.example/jobs', null]);
  // Jibe: only the listing endpoint is a signal, and it goes to resolution like a WordPress feed.
  const jibe = detectAts('https://Careers.Tailspin.example/api/jobs?page=1&limit=10');
  assert.deepEqual([jibe.provider, jibe.tenant, jibe.kind, jibe.self_hosted, jibe.board_url], ['jibe', 'careers.tailspin.example', 'board', true, 'https://careers.tailspin.example/jobs']);
  for (const url of ['https://careers.tailspin.example/jobs/60001', 'http://careers.tailspin.example/api/jobs', 'https://10.0.0.1/api/jobs', 'https://careers.tailspin.example/api/jobs/60001'])
    assert.equal(detectAts(url), null, url);
  assert.equal(leadJobIdentity('https://careers.tailspin.example/api/jobs'), null);
  const r = parseLeadEmail('**Tailspin Electronics**\n- Board: https://careers.tailspin.example/api/jobs\n');
  assert.deepEqual([r.companies[0].ats_provider, r.companies[0].ats_claim, r.companies[0].board_url], ['unknown', 'jibe', 'https://careers.tailspin.example/jobs']);
  // An explicit claim with no URL is a supported provider still needing resolution.
  for (const [line, provider] of [['ATS: Jibe', 'jibe'], ['ATS: UKG (UltiPro)', 'ukg_pro'], ['ATS: ADP', 'adp_recruiting']]) {
    const claimed = parseLeadEmail(`**Tailspin Electronics**\n- ${line}\n- Careers: https://www.tailspin.example/careers\n`).companies[0];
    assert.deepEqual([claimed.ats_provider, claimed.tenant], [provider, null], line);
  }
  const m = parseLeadEmail(`**Fabrikam Instruments**\n- Board: https://recruiting.ultipro.com/FAB1000FABI/JobBoard/${board}\n`);
  assert.deepEqual(pick(m.companies[0]), {name: 'Fabrikam Instruments', ats_provider: 'ukg_pro', tenant: `FAB1000FABI/${board}`, board_url: `https://recruiting.ultipro.com/FAB1000FABI/JobBoard/${board}`, careers_url: null});
});

test('iCIMS portal pages and job links map to the portal tenant; other iCIMS hosts stay unsupported', () => {
  const pickAts = d => [d?.provider, d?.tenant, d?.kind, d?.supported, d?.board_url];
  // Any portal page is the board; a visitor's search and session parameters are dropped.
  for (const url of ['https://careers-northwind.icims.com/', 'https://Careers-Northwind.icims.com/jobs/intro?hashed=-435623457', 'https://careers-northwind.icims.com/jobs/search?ss=1&searchKeyword=welder&in_iframe=1'])
    assert.deepEqual(pickAts(detectAts(url)), ['icims', 'careers-northwind', 'board', true, 'https://careers-northwind.icims.com/jobs/search?ss=1'], url);
  // A searchPositionType names one company of a shared portal and stays in the tenant.
  assert.deepEqual(pickAts(detectAts('https://uscareers-northwind.icims.com/jobs/search?searchPositionType=24216&ss=1')),
    ['icims', 'uscareers-northwind?searchPositionType=24216', 'board', true, 'https://uscareers-northwind.icims.com/jobs/search?ss=1&searchPositionType=24216']);
  // A job link names its job ID; the URL is the slug-free posting page the sweep stores.
  assert.deepEqual(leadJobIdentity('https://careers-northwind.icims.com/jobs/5100/field-service-technician/job?in_iframe=1'),
    {provider: 'icims', tenant: 'careers-northwind', external_job_id: '5100', url: 'https://careers-northwind.icims.com/jobs/5100/job'});
  for (const url of ['https://social.icims.com/job/Technician-Job-US-MI-Novi-48889877.html', 'https://www.icims.com/', 'http://careers-northwind.icims.com/jobs', 'https://careers-northwind.icims.com/jobs/search?searchPositionType=all'])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.supported], ['icims', false], url);
  assert.deepEqual([boardUrl('icims', 'careers-northwind'), boardUrl('icims', 'careers-northwind?searchPositionType=24216'), boardUrl('icims', 'www'), boardUrl('icims', 'careers northwind')],
    ['https://careers-northwind.icims.com/jobs/search?ss=1', 'https://careers-northwind.icims.com/jobs/search?ss=1&searchPositionType=24216', null, null]);
  assert.ok(SUPPORTED_PROVIDERS.includes('icims') && providers.includes('icims'));
  // A lead naming an iCIMS portal creates a supported board; "ATS: iCIMS" alone queues resolution.
  const r = parseLeadEmail('**Northwind Robotics**\n- Board: https://careers-northwind.icims.com/jobs/search?ss=1\n');
  assert.deepEqual(pick(r.companies[0]), {name: 'Northwind Robotics', ats_provider: 'icims', tenant: 'careers-northwind', board_url: 'https://careers-northwind.icims.com/jobs/search?ss=1', careers_url: null});
  const claimed = parseLeadEmail('**Northwind Robotics**\n- ATS: iCIMS\n- Careers: https://www.northwind.example/careers\n').companies[0];
  assert.deepEqual([claimed.ats_provider, claimed.tenant], ['icims', null]);
});

test('SuccessFactors: only links that name a career site by themselves are recognized, and they go to resolution', () => {
  const pickAts = d => [d?.provider, d?.tenant, d?.kind, d?.supported, d?.self_hosted, d?.board_url];
  // A Unify job page names its job ID and locale; the job search service names the site.
  const job = detectAts('https://Careers.Northwind.example/job/Field-Service-Technician/149752-en_US');
  assert.deepEqual(pickAts(job), ['successfactors', 'careers.northwind.example', 'job', true, true, 'https://careers.northwind.example/search/']);
  assert.deepEqual([job.external_job_id, job.url], ['149752', 'https://careers.northwind.example/job/Field-Service-Technician/149752-en_US/']);
  assert.deepEqual(pickAts(detectAts('https://careers.northwind.example/job/Servicetechniker/149752-de_DE/')), ['successfactors', 'careers.northwind.example?locale=de_DE', 'job', true, true, 'https://careers.northwind.example/search/?locale=de_DE']);
  assert.deepEqual(pickAts(detectAts('https://careers.northwind.example/services/recruiting/v1/jobs')), ['successfactors', 'careers.northwind.example', 'board', true, true, 'https://careers.northwind.example/search/']);
  assert.deepEqual(leadJobIdentity('https://careers.northwind.example/job/Field-Service-Technician/149752-en_US/'),
    {provider: 'successfactors', tenant: 'careers.northwind.example', external_job_id: '149752', url: 'https://careers.northwind.example/job/Field-Service-Technician/149752-en_US/'});
  // A classic job page looks like any site's job link; a legacy portal stays an unsupported claim.
  assert.equal(detectAts('https://careers.northwind.example/job/Novi-Field-Service-Technician-MI-48375/1300100/'), null);
  assert.deepEqual([detectAts('https://career8.successfactors.com/sfcareer/jobreqcareer?jobId=664&company=northwind')?.provider, detectAts('https://career8.successfactors.com/sfcareer/jobreqcareer?jobId=664&company=northwind')?.supported], ['successfactors', false]);
  assert.equal(detectAts('http://careers.northwind.example/job/x/149752-en_US/'), null);
  assert.deepEqual([boardUrl('successfactors', 'careers.northwind.example/robotics'), boardUrl('successfactors', 'SCOA'), boardUrl('successfactors', 'localhost')], ['https://careers.northwind.example/robotics/search/', null, null]);
  assert.ok(SUPPORTED_PROVIDERS.includes('successfactors') && providers.includes('successfactors'));
  // The career site is on the employer's domain: a lead naming it creates no source by itself.
  const r = parseLeadEmail('**Northwind Robotics**\n- Job: https://careers.northwind.example/job/Field-Service-Technician/149752-en_US/\n').companies[0];
  assert.deepEqual([r.ats_provider, r.ats_claim, r.tenant, r.board_url, r.jobs[0].external_job_id], ['unknown', 'successfactors', null, 'https://careers.northwind.example/search/', '149752']);
  const claimed = parseLeadEmail('**Northwind Robotics**\n- ATS: SuccessFactors\n- Careers: https://www.northwind.example/careers\n').companies[0];
  assert.deepEqual([claimed.ats_provider, claimed.tenant], ['successfactors', null]);
});

test('Workable, Jobvite, Paylocity and Paycom links map to their board tenants; links that name no board stay unsupported claims', () => {
  const pickAts = d => [d?.provider, d?.tenant, d?.kind, d?.supported, d?.board_url];
  assert.deepEqual(pickAts(detectAts('https://apply.workable.com/Northwind-Robotics/')), ['workable', 'northwind-robotics', 'board', true, 'https://apply.workable.com/northwind-robotics/']);
  assert.deepEqual(leadJobIdentity('https://apply.workable.com/northwind-robotics/j/ab12cd34ef/apply'),
    {provider: 'workable', tenant: 'northwind-robotics', external_job_id: 'AB12CD34EF', url: 'https://apply.workable.com/northwind-robotics/j/AB12CD34EF/'});
  assert.deepEqual(pickAts(detectAts('https://northwind.workable.com/')), ['workable', 'northwind', 'board', true, 'https://apply.workable.com/northwind/']);
  assert.deepEqual(leadJobIdentity('https://jobs.jobvite.com/northwind/job/oNw0000fw'), {provider: 'jobvite', tenant: 'northwind', external_job_id: 'oNw0000fw', url: 'https://jobs.jobvite.com/northwind/job/oNw0000fw'});
  assert.deepEqual(pickAts(detectAts('https://jobs.jobvite.com/northwind/search?q=engineer')), ['jobvite', 'northwind', 'board', true, 'https://jobs.jobvite.com/northwind/jobs']);
  const guid = '0b5c3a3e-7d2f-4c1a-9e8b-1234567890ab';
  assert.deepEqual(pickAts(detectAts(`https://recruiting.paylocity.com/Recruiting/Jobs/All/${guid.toUpperCase()}/Northwind-Robotics-LLC`)), ['paylocity', guid, 'board', true, `https://recruiting.paylocity.com/Recruiting/Jobs/All/${guid}`]);
  const key = '0A1B2C3D4E5F60718293A4B5C6D7E8F9';
  assert.deepEqual(leadJobIdentity(`https://www.paycomonline.net/v4/ats/web.php/portal/${key.toLowerCase()}/jobs/300001`), {provider: 'paycom', tenant: key, external_job_id: '300001', url: `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/jobs/300001`});
  assert.deepEqual(pickAts(detectAts(`https://www.paycomonline.net/v4/ats/web.php/jobs?clientkey=${key}`)), ['paycom', key, 'board', true, `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/career-page`]);
  // Links that name no board: a bare Workable job link, a Paylocity posting, Jobvite and Paycom service pages.
  for (const [url, provider] of [['https://apply.workable.com/j/AB12CD34EF', 'workable'], ['https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001', 'paylocity'],
    ['https://app.jobvite.com/CompanyJobs/Careers.aspx?c=qRlaVfw1', 'jobvite'], ['https://www.paycomonline.net/v4/ee/web.php/app/login', 'paycom']])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.supported], [provider, false], url);
  for (const p of ['workable', 'jobvite', 'paylocity', 'paycom']) assert.ok(SUPPORTED_PROVIDERS.includes(p) && providers.includes(p), p);
  assert.deepEqual([boardUrl('workable', 'api'), boardUrl('paylocity', 'northwind'), boardUrl('paycom', key.toLowerCase())], [null, null, `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/career-page`]);
  // A lead naming one of these boards creates a public_api source like any supported board.
  const r = parseLeadEmail('**Northwind Robotics**\n- Board: https://apply.workable.com/northwind-robotics/\n').companies[0];
  assert.deepEqual([r.ats_provider, r.tenant, r.board_url], ['workable', 'northwind-robotics', 'https://apply.workable.com/northwind-robotics/']);
  const claimed = parseLeadEmail('**Northwind Robotics**\n- ATS: Paycom\n- Careers: https://www.northwind.example/careers\n').companies[0];
  assert.deepEqual([claimed.ats_provider, claimed.tenant], ['paycom', null]);
});

test('BambooHR, JazzHR and Paycor links map to their board tenants; links that name no board stay unsupported claims', () => {
  const pickAts = d => [d?.provider, d?.tenant, d?.kind, d?.supported, d?.board_url];
  assert.deepEqual(pickAts(detectAts('https://Northwind.bamboohr.com/careers')), ['bamboohr', 'northwind', 'board', true, 'https://northwind.bamboohr.com/careers']);
  assert.deepEqual(leadJobIdentity('https://northwind.bamboohr.com/careers/41?source=aWQ9MTE%3D'), {provider: 'bamboohr', tenant: 'northwind', external_job_id: '41', url: 'https://northwind.bamboohr.com/careers/41'});
  assert.deepEqual(pickAts(detectAts('https://northwind.applytojob.com/apply')), ['jazzhr', 'northwind', 'board', true, 'https://northwind.applytojob.com/apply']);
  assert.deepEqual(leadJobIdentity('https://northwind.applytojob.com/apply/aB3dE5fG7h/Controls-Engineer?source=LinkedIn'), {provider: 'jazzhr', tenant: 'northwind', external_job_id: 'aB3dE5fG7h', url: 'https://northwind.applytojob.com/apply/aB3dE5fG7h'});
  const client = '8a7882675331402e015338cb04a80363', job = '8a78839e75e27c1401761f6963000001';
  assert.deepEqual(pickAts(detectAts(`https://recruitingbypaycor.com/career/CareerHome.action?clientId=${client.toUpperCase()}`)), ['paycor', client, 'board', true, `https://recruitingbypaycor.com/career/CareerHome.action?clientId=${client}`]);
  assert.deepEqual(leadJobIdentity(`https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${client}&id=${job}&source=&lang=en`),
    {provider: 'paycor', tenant: client, external_job_id: job, url: `https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${client}&id=${job}`});
  // Links that name no board: the vendors' own sites and apps.
  for (const [url, provider] of [['https://www.bamboohr.com/careers', 'bamboohr'], ['https://northwind.bamboohr.com/home', 'bamboohr'], ['https://app.applytojob.com/notfound.html', 'jazzhr'],
    ['https://recruitingbypaycor.com/home/my-job', 'paycor'], ['https://hcm.paycor.com/signin', 'paycor']])
    assert.deepEqual([detectAts(url)?.provider, detectAts(url)?.supported], [provider, false], url);
  for (const p of ['bamboohr', 'jazzhr', 'paycor']) assert.ok(SUPPORTED_PROVIDERS.includes(p) && providers.includes(p), p);
  assert.deepEqual([boardUrl('bamboohr', 'www'), boardUrl('jazzhr', 'Northwind'), boardUrl('paycor', 'northwind')], [null, 'https://northwind.applytojob.com/apply', null]);
  // A lead naming one of these boards creates a public_api source like any supported board.
  const r = parseLeadEmail('**Northwind Robotics**\n- Board: https://northwind.applytojob.com/apply\n').companies[0];
  assert.deepEqual([r.ats_provider, r.tenant, r.board_url], ['jazzhr', 'northwind', 'https://northwind.applytojob.com/apply']);
  for (const [claim, provider] of [['JazzHR', 'jazzhr'], ['Paycor', 'paycor'], ['BambooHR', 'bamboohr']]) {
    const claimed = parseLeadEmail(`**Northwind Robotics**\n- ATS: ${claim}\n- Careers: https://www.northwind.example/careers\n`).companies[0];
    assert.deepEqual([claimed.ats_provider, claimed.tenant], [provider, null], claim);
  }
});
