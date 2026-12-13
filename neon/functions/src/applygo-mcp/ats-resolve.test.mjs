// resolve_company_ats / promote_known_ats_boards: identity rules, Parallel Search transport,
// verification through fetchAts, and the idempotent write path through callTool. No network:
// every ATS API, employer page and the Parallel endpoint is a fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {normalizeWorkdayTenant, sourceCandidate, candidateFromUrl, assessIdentity, pageLinksBoard, employerDomain, displayName, nameKey, planPromotion,
 searchResultUrls, parallelConfig, parallelSearch, verifyBoard, resolveCompany, normalizeResolveInput, normalizePromoteInput, PARALLEL_SEARCH_DEFAULT_URL, getPage} from './ats-resolve.mjs';

// ---------- fixture network ----------
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json', ...headers}});
const html = body => new Response(body, {headers: {'Content-Type': 'text/html'}});
const ashbyJobs = (tenant, n, text) => ({jobs: Array.from({length: n}, (_, i) => ({id: `${tenant}-${i}`, title: `Engineer ${i}`, jobUrl: `https://jobs.ashbyhq.com/${tenant}/${i}`, descriptionHtml: typeof text === 'function' ? text(i) : text}))});
const leverJobs = (tenant, n, text) => Array.from({length: n}, (_, i) => ({id: `${tenant}-${i}`, text: `Role ${i}`, hostedUrl: `https://jobs.lever.co/${tenant}/${i}`, descriptionPlain: text}));
const workdayPage = (total, n) => ({total, jobPostings: Array.from({length: n}, (_, i) => ({title: `Engineer ${i}`, externalPath: `/job/Fresno-CA/Engineer-${i}_R${1000 + i}`, locationsText: 'Fresno, CA'}))});
function parallelResponse(urls, {sse = false} = {}) {
 const result = {content: [{type: 'text', text: JSON.stringify({search_id: 's1', results: urls.map(url => ({url, title: 'Careers', excerpts: ['Open roles']}))})}], isError: false};
 const message = {jsonrpc: '2.0', id: 2, result};
 return sse ? new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {headers: {'Content-Type': 'text/event-stream'}}) : json(message);
}
// routes: [predicate(url, init) -> Response | Promise<Response>]; unmatched URLs fail loudly.
function net(routes) {
 const calls = [];
 const transport = async (input, init = {}) => {
  const url = String(input);
  calls.push({url, init});
  for (const [match, respond] of routes) if (typeof match === 'string' ? url.startsWith(match) : match.test(url)) return respond(url, init);
  throw new Error(`unexpected fetch ${url}`);
 };
 return {transport, calls};
}
const parallelRoute = (onSearch) => [PARALLEL_SEARCH_DEFAULT_URL, (url, init) => {
 const body = JSON.parse(init.body);
 if (body.method === 'initialize') return json({jsonrpc: '2.0', id: body.id, result: {protocolVersion: '2025-06-18', capabilities: {tools: {}}}}, 200, {'Mcp-Session-Id': 'sess-1'});
 if (body.method === 'notifications/initialized') return new Response(null, {status: 202});
 if (body.method === 'tools/call') return onSearch(body.params.arguments, init);
 throw new Error('unexpected rpc');
}];

// ---------- pure helpers ----------
test('Workday tenant keys from official_page rows normalize to <tenant>.<wdN>/<site>', () => {
 assert.equal(normalizeWorkdayTenant('bdx.wd1:EXTERNAL_CAREER_SITE_USA'), 'bdx.wd1/EXTERNAL_CAREER_SITE_USA');
 assert.equal(normalizeWorkdayTenant('crowdstrike.wd5.myworkdayjobs.com:crowdstrikecareers'), 'crowdstrike.wd5/crowdstrikecareers');
 assert.equal(normalizeWorkdayTenant('parsons.wd5.myworkdayjobs.com/Search'), 'parsons.wd5/Search');
 assert.equal(normalizeWorkdayTenant('Alation.WD503/ExternalSite'), 'alation.wd503/ExternalSite');
 for (const bad of ['bah', 'External', 'Wisk_Careers', 'cognex', 'nxp', 'globalhr/REC_RTX_Ext_Gateway', '']) assert.equal(normalizeWorkdayTenant(bad), null, bad);
 // The URL wins over a malformed stored tenant; a stored colon form is repaired when the URL is missing.
 assert.deepEqual((({provider, tenant, board_url}) => ({provider, tenant, board_url}))(sourceCandidate({id: 's1', provider_key: 'workday', tenant_key: 'bah', public_jobs_url: 'https://bah.wd1.myworkdayjobs.com/en-US/BAH_Jobs/', retrieval_mode: 'official_page'})),
  {provider: 'workday', tenant: 'bah.wd1/BAH_Jobs', board_url: 'https://bah.wd1.myworkdayjobs.com/BAH_Jobs'});
 assert.equal(sourceCandidate({id: 's2', provider_key: 'workday', tenant_key: 'bdx.wd1:EXTERNAL', public_jobs_url: null, retrieval_mode: 'official_page'}).tenant, 'bdx.wd1/EXTERNAL');
 assert.equal(sourceCandidate({id: 's3', provider_key: 'official_site', tenant_key: 'kla-careers', public_jobs_url: 'https://kla.wd1.myworkdayjobs.com/Search', retrieval_mode: 'official_page'}).tenant, 'kla.wd1/Search');
 assert.equal(sourceCandidate({id: 's4', provider_key: 'workday', tenant_key: 'biotechne', public_jobs_url: 'https://biotechne.wd5.myworkdayjobs.com/', retrieval_mode: 'official_page'}).status, 'unparsed');
 assert.equal(candidateFromUrl('https://acme.teamtailor.com/jobs', 'input').status, 'unsupported_provider');
 assert.deepEqual((({provider, tenant, board_url}) => ({provider, tenant, board_url}))(candidateFromUrl('https://apply.workable.com/acme/', 'input')), {provider: 'workable', tenant: 'acme', board_url: 'https://apply.workable.com/acme/'});
});

test('names and domains: display names drop legal suffixes, directory and ATS websites give no domain', () => {
 assert.equal(displayName('BD (Becton, Dickinson and Company)'), 'BD');
 assert.equal(displayName('NXP USA, Inc.'), 'NXP USA');
 assert.equal(nameKey('Thinking Machines Lab'), 'thinkingmachines');
 assert.equal(nameKey('Cognex Corporation'), 'cognex');
 assert.deepEqual(employerDomain('https://www.boozallen.com/'), {domain: 'boozallen.com', label: 'boozallen'});
 assert.deepEqual(employerDomain('https://careers.example.co.uk/jobs'), {domain: 'example.co.uk', label: 'example'});
 for (const site of ['https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers', 'https://jobs.gem.com/realm-labs', 'https://www.builtinsf.com/company/alpharun', null, 'not a url']) assert.equal(employerDomain(site), null, String(site));
});

test('identity: a name resemblance alone is rejected (ClearML is not greenhouse:clear)', () => {
 const company = {id: 'c', canonical_name: 'ClearML', website: 'https://clear.ml'};
 const verdict = assessIdentity({company, domain: employerDomain(company.website), candidate: {provider: 'greenhouse', tenant: 'clear', origin: 'search'},
  postings: [{title: 'Member Experience', description: 'Clear communication skills'}, {title: 'Engineer', description: 'Build CLEAR identity products'}], metadataNames: ['Clear']});
 assert.equal(verdict.accepted, false);
 assert.ok(verdict.reasons.includes('no_employer_identity_evidence'));
 // The same rule rejects a board whose name merely contains the employer's name.
 const rational = assessIdentity({company: {canonical_name: 'Rational', website: 'https://rational.example'}, domain: employerDomain('https://rational.example'),
  candidate: {provider: 'ashby', tenant: 'rational-dynamics', origin: 'search'}, postings: [{description: 'Rational Dynamics builds robots'}, {description: 'Join Rational Dynamics'}]});
 assert.equal(rational.accepted, false);
});

test('identity: shared or investor boards are rejected even when the employer page links them', () => {
 const company = {canonical_name: 'Manhattan Labs', website: 'https://manhattanlabs.co/'};
 const postings = Array.from({length: 10}, (_, i) => ({description: i === 0 ? 'Manhattan Labs (manhattanlabs.co) is hiring' : `Portfolio company ${i}`}));
 const verdict = assessIdentity({company, domain: employerDomain(company.website), candidate: {provider: 'ashby', tenant: 'Pear-VC', origin: 'recorded_source'}, postings, careersLinked: true});
 assert.equal(verdict.accepted, false);
 assert.deepEqual(verdict.reasons, ['possible_shared_or_other_employer_board']);
});

test('identity: accepted evidence paths', () => {
 const domain = employerDomain('https://www.northwind.example');
 const company = {canonical_name: 'Northwind Robotics', website: 'https://www.northwind.example'};
 const accept = extra => assessIdentity({company, domain, candidate: {provider: 'ashby', tenant: 'other-slug', origin: 'search'}, ...extra});
 assert.deepEqual(accept({postings: [{description: 'Apply at northwind.example'}, {description: 'See northwind.example/benefits'}]}).evidence, ['postings_cite_employer_domain']);
 assert.deepEqual(accept({metadataNames: ['631 Northwind Robotics_United States']}).evidence, ['board_metadata_names_employer']);
 assert.deepEqual(accept({metadataNames: ['Northwind Robotics, Inc.']}).evidence, ['board_metadata_names_employer']);
 assert.deepEqual(accept({metadataNames: ['Northwind Robotics Careers']}).evidence, ['board_metadata_names_employer']);
 assert.equal(accept({metadataNames: ['Northwind Robotics Academy']}).accepted, false, 'a longer name is another employer');
 const one = name => ({canonical_name: name});
 assert.equal(assessIdentity({company: one('Emerson'), domain: null, candidate: {provider: 'workday', tenant: 'emerson.wd5/Emerson_College_Staff', origin: 'directory'}, metadataNames: ['Emerson College']}).accepted, false);
 assert.equal(assessIdentity({company: one('Google'), domain: null, candidate: {provider: 'workday', tenant: 'google.wd501/gocjobs', origin: 'directory'}, metadataNames: ['Google Operations Center']}).accepted, false);
 assert.equal(accept({careersLinked: true}).accepted, false, 'a careers link to a board that is not single-employer is not enough');
 assert.deepEqual(assessIdentity({company, domain, candidate: {provider: 'ashby', tenant: 'northwind', origin: 'search'}, careersLinked: true}).evidence, ['employer_careers_page_links_board']);
 assert.deepEqual(assessIdentity({company, domain, candidate: {provider: 'gem', tenant: 'northwind-io', origin: 'recorded_source'}}).evidence, ['recorded_source_and_tenant_matches']);
 assert.equal(assessIdentity({company, domain, candidate: {provider: 'gem', tenant: 'northwind-io', origin: 'search'}}).accepted, false, 'a searched tenant that matches the name still needs corroboration');
});

test('careers page link detection is exact on provider and tenant', () => {
 const page = '<a href="https://job-boards.greenhouse.io/acme">Jobs</a><script src="https:\\/\\/boards.greenhouse.io\\/embed\\/job_board\\/js?for=acmeembed"></script> https://acme.wd5.myworkdayjobs.com/en-US/Acme_Careers/job/x';
 assert.equal(pageLinksBoard(page, {provider: 'greenhouse', tenant: 'acme'}), true);
 assert.equal(pageLinksBoard(page, {provider: 'greenhouse', tenant: 'acmeembed'}), true);
 assert.equal(pageLinksBoard(page, {provider: 'greenhouse', tenant: 'acm'}), false);
 assert.equal(pageLinksBoard(page, {provider: 'workday', tenant: 'acme.wd5/Acme_Careers'}), true);
 assert.equal(pageLinksBoard(page, {provider: 'workday', tenant: 'acme.wd5/Other'}), false);
 assert.equal(pageLinksBoard(page, {provider: 'lever', tenant: 'acme'}), false);
});

test('promotion plan: convert a same-board row in place, deactivate malformed duplicates, never take another company\'s board', () => {
 const selected = {provider: 'workday', tenant: 'bah.wd1/BAH_Jobs'};
 const sources = [
  {id: 'old', provider_key: 'workday', tenant_key: 'bah', public_jobs_url: 'https://bah.wd1.myworkdayjobs.com/en-US/BAH_Jobs/', retrieval_mode: 'official_page', active: true},
  {id: 'site', provider_key: 'official_site', tenant_key: 'bah-site', public_jobs_url: 'https://careers.boozallen.com', retrieval_mode: 'web_discovery', active: true},
 ];
 const created = planPromotion({sources, selected, owner: null});
 assert.equal(created.action, 'created');assert.equal(created.tenant_key, 'bah.wd1/BAH_Jobs');assert.deepEqual(created.demote.map(s => s.id), ['old']);
 const same = [{id: 'same', provider_key: 'workday', tenant_key: 'BAH.wd1/BAH_Jobs', public_jobs_url: null, retrieval_mode: 'official_page', active: true}];
 assert.deepEqual((({action, tenant_key, converted_source_id}) => ({action, tenant_key, converted_source_id}))(planPromotion({sources: same, selected, owner: null})), {action: 'converted_in_place', tenant_key: 'BAH.wd1/BAH_Jobs', converted_source_id: 'same'});
 assert.equal(planPromotion({sources, selected, owner: {id: 'x', company_id: 'other'}}).action, 'board_owned_by_other_company');
 assert.equal(planPromotion({sources: [...sources, {id: 'api', provider_key: 'ashby', tenant_key: 'bah', retrieval_mode: 'public_api', active: true}], selected, owner: null}).action, 'conflicts_with_active_public_api');
});

test('input validation: exactly one company identifier, bounded http(s) candidate URLs, batch dry run by default', () => {
 assert.throws(() => normalizeResolveInput({}), /company_or_company_id_required/);
 assert.throws(() => normalizeResolveInput({company: 'A', company_id: '00000000-0000-4000-8000-000000000001'}), /company_or_company_id_required/);
 assert.throws(() => normalizeResolveInput({company_id: 'nope'}), /invalid_company_id/);
 assert.throws(() => normalizeResolveInput({company: 'A', candidate_urls: ['javascript:alert(1)']}), /invalid_candidate_urls/);
 assert.deepEqual(normalizeResolveInput({company: '  Acme   Robotics '}), {company_id: null, company: 'acme robotics', candidate_urls: [], use_search: true, dry_run: false});
 assert.deepEqual(normalizePromoteInput({}), {dry_run: true, limit: 10, offset: 0});
 assert.throws(() => normalizePromoteInput({limit: 41}), /invalid_limit/);
});

test('Parallel config comes from the environment, https only, with an optional Bearer key', () => {
 assert.deepEqual(parallelConfig(() => undefined), {url: PARALLEL_SEARCH_DEFAULT_URL, apiKey: null});
 const env = {APPLYGO_PARALLEL_SEARCH_URL: 'https://search.example/mcp', APPLYGO_PARALLEL_API_KEY: 'k'};
 assert.deepEqual(parallelConfig(k => env[k]), {url: 'https://search.example/mcp', apiKey: 'k'});
 assert.equal(parallelConfig(k => ({APPLYGO_PARALLEL_SEARCH_URL: 'http://insecure.example/mcp'})[k]).url, PARALLEL_SEARCH_DEFAULT_URL);
});

test('Parallel Search: one sequential MCP exchange with session, Bearer key and session_id; SSE results parse', async () => {
 let searched = null;
 const {transport, calls} = net([parallelRoute((args, init) => { searched = {args, auth: init.headers.Authorization, session: init.headers['Mcp-Session-Id']}; return parallelResponse(['https://jobs.lever.co/fabrikam', 'https://fabrikam.example/careers'], {sse: true}); })]);
 const urls = await parallelSearch({objective: 'o', search_queries: ['fabrikam careers job board'], session_id: 'applygo-ats-r1'}, {transport, config: {url: PARALLEL_SEARCH_DEFAULT_URL, apiKey: 'secret'}});
 assert.deepEqual(urls, ['https://jobs.lever.co/fabrikam', 'https://fabrikam.example/careers']);
 assert.deepEqual(calls.map(c => JSON.parse(c.init.body).method), ['initialize', 'notifications/initialized', 'tools/call']);
 assert.deepEqual(searched, {args: {objective: 'o', search_queries: ['fabrikam careers job board'], session_id: 'applygo-ats-r1'}, auth: 'Bearer secret', session: 'sess-1'});
 assert.deepEqual(searchResultUrls({content: [{type: 'text', text: 'see https://jobs.ashbyhq.com/x, and https://jobs.ashbyhq.com/x.'}]}), ['https://jobs.ashbyhq.com/x']);
 const down = net([[PARALLEL_SEARCH_DEFAULT_URL, () => json({error: 'busy'}, 503)]]);
 await assert.rejects(parallelSearch({objective: 'o', search_queries: ['q'], session_id: 's'}, {transport: down.transport, config: {url: PARALLEL_SEARCH_DEFAULT_URL}}), /parallel_search_http_503/);
});

test('verification uses the fetchAts listing; a Workday board at the listing cap needs facets', async () => {
 const ok = net([['https://api.ashbyhq.com/posting-api/job-board/acme', () => json(ashbyJobs('acme', 3, 'x'))]]);
 assert.deepEqual((({status, posting_count}) => ({status, posting_count}))(await verifyBoard({provider: 'ashby', tenant: 'acme'}, {transport: ok.transport})), {status: 'verified', posting_count: 3});
 const gone = net([['https://api.ashbyhq.com/', () => json({}, 404)]]);
 assert.equal((await verifyBoard({provider: 'ashby', tenant: 'gone'}, {transport: gone.transport})).status, 'not_found');
 const big = net([['https://big.wd1.myworkdayjobs.com/wday/cxs/big/Jobs/jobs', () => json(workdayPage(2000, 20))]]);
 const v = await verifyBoard({provider: 'workday', tenant: 'big.wd1/Jobs'}, {transport: big.transport});
 assert.equal(v.status, 'needs_facets');assert.equal(v.posting_count, 2000);assert.equal(big.calls.length, 1);
});

// ---------- resolveCompany with fixture networks ----------
test('a known official_page board URL verifies without search; a malformed Workday tenant is repaired from its URL', async () => {
 const company = {id: 'co-contoso', canonical_name: 'Contoso Devices, Inc.', website: 'https://contosodevices.example'};
 const sources = [{id: 'src-old', company_id: 'co-contoso', provider_key: 'workday', tenant_key: 'contoso', public_jobs_url: 'https://contoso.wd5.myworkdayjobs.com/en-US/Contoso_Careers/', retrieval_mode: 'official_page', active: true}];
 const {transport, calls} = net([
  ['https://contoso.wd5.myworkdayjobs.com/wday/cxs/contoso/Contoso_Careers/jobs', () => json(workdayPage(2, 2))],
  ['https://contoso.wd5.myworkdayjobs.com/wday/cxs/contoso/Contoso_Careers/job/', () => json({jobPostingInfo: {title: 'Engineer 0', jobDescription: '<p>Build devices</p>'}, hiringOrganization: {name: 'Contoso Devices'}})],
 ]);
 const r = await resolveCompany({company, sources, useSearch: true, transport});
 assert.equal(r.verified, true);assert.equal(r.search.used, false, 'no search once a recorded board verifies');assert.equal(r.search_provider, undefined);
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.posting_count, r.selected.origin], ['workday', 'contoso.wd5/Contoso_Careers', 2, 'recorded_source']);
 assert.deepEqual(r.selected.identity.evidence, ['board_metadata_names_employer']);
 assert.ok(!calls.some(c => c.url.startsWith(PARALLEL_SEARCH_DEFAULT_URL)));
});

test('a false-positive search hit is rejected by the identity check and nothing is selected', async () => {
 const company = {id: 'co-clearml', canonical_name: 'ClearML', website: 'https://clear.ml'};
 const {transport} = net([
  parallelRoute(() => parallelResponse(['https://job-boards.greenhouse.io/clear', 'https://clear.ml/careers'])),
  ['https://boards-api.greenhouse.io/v1/boards/clear/jobs', () => json({jobs: [{id: 1, title: 'Member Experience Associate', absolute_url: 'https://job-boards.greenhouse.io/clear/jobs/1', location: {name: 'NYC'}}]})],
  ['https://boards-api.greenhouse.io/v1/boards/clear', () => json({name: 'CLEAR', content: ''})],
  ['https://clear.ml', () => html('<a href="/careers">Careers</a>')],
 ]);
 const r = await resolveCompany({company, sources: [], transport, requestId: 'lane:ats:1'});
 assert.equal(r.verified, false);assert.equal(r.outcome, 'unverified');
 assert.equal(r.search_provider, 'parallel');assert.equal(r.search.ok, true);
 assert.deepEqual(r.candidates.map(c => [c.provider, c.tenant, c.status, c.origin]), [['greenhouse', 'clear', 'identity_rejected', 'search']]);
 assert.ok(r.reasons.some(x => x.startsWith('greenhouse:clear:')));
});

test('a Parallel failure degrades gracefully: non-search candidates still run and the result says search was unavailable', async () => {
 const company = {id: 'co-f', canonical_name: 'Fabrikam', website: 'https://fabrikam.example'};
 const {transport} = net([
  [PARALLEL_SEARCH_DEFAULT_URL, () => { throw new TypeError('fetch failed'); }],
  ['https://api.ashbyhq.com/posting-api/job-board/fabrikam-old', () => json({}, 404)],
  ['https://fabrikam.example', () => html('')],
 ]);
 const r = await resolveCompany({company, sources: [], candidateUrls: ['https://jobs.ashbyhq.com/fabrikam-old'], transport});
 assert.equal(r.verified, false);
 assert.deepEqual(r.candidates.map(c => [c.tenant, c.status]), [['fabrikam-old', 'not_found']]);
 assert.deepEqual([r.search.used, r.search.ok, r.search.degraded, r.search.error], [true, false, true, 'parallel_search_unreachable']);
 assert.ok(r.reasons.includes('search_unavailable:parallel_search_unreachable'));
});

test('a Parallel hit that the employer\'s own postings corroborate is selected with search_provider parallel', async () => {
 const company = {id: 'co-f', canonical_name: 'Fabrikam', website: 'https://www.fabrikam.example'};
 const {transport} = net([
  parallelRoute(args => { assert.equal(args.search_queries.length, 3); assert.ok(args.objective.includes('fabrikam.example')); return parallelResponse(['https://jobs.lever.co/fabrikam-hq/abc', 'https://jobs.ashbyhq.com/someone-else']); }),
  ['https://api.lever.co/v0/postings/fabrikam-hq', () => json(leverJobs('fabrikam-hq', 4, 'Fabrikam (fabrikam.example) builds tools.'))],
 ]);
 const r = await resolveCompany({company, sources: [], transport});
 assert.equal(r.verified, true);assert.equal(r.search_provider, 'parallel');
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.origin, r.selected.posting_count], ['lever', 'fabrikam-hq', 'search', 4]);
 assert.ok(r.selected.identity.evidence.includes('postings_cite_employer_domain'));
});

// ---------- callTool: the write path, dry run and replay ----------
const require = createRequire(import.meta.url);
let ts;
try { ts = require(process.env.APPLYGO_TYPESCRIPT || 'typescript'); } catch (e) {
 if (e.code !== 'MODULE_NOT_FOUND') throw e;
 const strip = require('node:module').stripTypeScriptTypes;
 if (!strip) throw new Error('Use Node 24+ or set APPLYGO_TYPESCRIPT to a pinned TypeScript install.');
 ts = {ScriptTarget: {ES2022: 0}, ModuleKind: {ES2022: 0}, transpileModule: source => ({outputText: strip(source, {mode: 'transform'})})};
}
const folder = join(tmpdir(), 'applygo-mcp-ats-resolve');mkdirSync(folder, {recursive: true});
const tsModules = ['service', 'control', 'catalog', 'completion', 'errors', 'ats-ingestion', 'lead-intake', 'owner-policy'];
for (const name of tsModules) {
 let source = readFileSync(new URL(`./${name}.ts`, import.meta.url), 'utf8');
 for (const dep of [...tsModules, 'db']) source = source.replaceAll(`'./${dep}.ts'`, `'./${dep}.mjs'`);
 writeFileSync(join(folder, `${name}.mjs`), ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022}}).outputText);
}
for (const name of ['ats-fetch', 'agency-feeds', 'hr-suite-boards', 'icims-boards', 'successfactors-boards', 'hosted-boards', 'small-employer-boards', 'listing-prefilter', 'source-country', 'lead-email', 'ats-resolve', 'outreach', 'email-outreach', 'apply-gates', 'salary', 'location-terms', 'application-questions', 'compensation-hold', 'job-tags', 'career-evidence', 'resume-upload', 'onboarding-profile', 'setup-records', 'screening-pack', 'networking-settings', 'installation-settings', 'recommendation-policy', 'resume-bases','drive-folders']) writeFileSync(join(folder, `${name}.mjs`), readFileSync(new URL(`./${name}.mjs`, import.meta.url), 'utf8'));
writeFileSync(join(folder, 'db.mjs'), `import {createHash} from 'node:crypto';
export const sql=(...args)=>globalThis.__atsStore.query(...args);
sql.begin=fn=>globalThis.__atsStore.begin(fn);sql.json=x=>x;
export const backend=()=>'test';export const hash=async t=>createHash('sha256').update(t).digest('hex');
export const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})};`);
const service = await import(join(folder, 'service.mjs'));
const owner = {id: 'grant-1', role: 'owner', person_ids: ['person-a']};
const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2', C3 = '00000000-0000-4000-8000-0000000000c3';

function store() {
 let n = 0;
 let s = {ops: [], attempts: [], companies: [
  {id: C1, canonical_name: 'Northwind Robotics', normalized_name: 'northwind robotics', website: 'https://www.northwind.example', active: true},
  {id: C2, canonical_name: 'Contoso Devices, Inc.', normalized_name: 'contoso devices, inc.', website: 'https://contosodevices.example', active: true},
  {id: C3, canonical_name: 'Gone Board Co', normalized_name: 'gone board co', website: null, active: true}],
 watches: [{person_id: 'person-a', company_id: C1, active: true}, {person_id: 'person-a', company_id: C2, active: true}, {person_id: 'person-a', company_id: C3, active: true}],
 sources: [
  {id: 'src-nw', company_id: C1, provider_key: 'ashby', tenant_key: 'northwind', public_jobs_url: 'https://jobs.ashbyhq.com/northwind', retrieval_mode: 'official_page', active: true, priority: 80, metadata: {}, last_error: 'public API could not be retrieved via web client'},
  {id: 'src-ct', company_id: C2, provider_key: 'workday', tenant_key: 'contoso', public_jobs_url: 'https://contoso.wd5.myworkdayjobs.com/en-US/Contoso_Careers/', retrieval_mode: 'official_page', active: true, priority: 80, metadata: {}, last_error: null},
  {id: 'src-gone', company_id: C3, provider_key: 'ashby', tenant_key: 'goneboard', public_jobs_url: 'https://jobs.ashbyhq.com/goneboard', retrieval_mode: 'official_page', active: true, priority: 50, metadata: {}, last_error: null}],
 issues: [{fingerprint: `ats_resolution:person-a:${C1}`, status: 'in_progress', resolution: null}]};
 const writes = [];
 const query = async (strings, ...v) => {
  const q = strings.join('?');
  if (q.includes('from career.person_workspace')) return v[0] === 'person-a' ? [{person_id: 'person-a'}] : [];
  if (q.includes('pg_advisory_xact_lock') || q.includes('set local statement_timeout') || q.includes('set local lock_timeout')) return [];
  if (q.includes('select input_hash,result from career.mcp_operation')) { const o = s.ops.find(o => o.person_id === v[0] && o.tool === v[1] && o.request_id === v[2]); return o ? [o] : []; }
  if (q.includes('insert into career.mcp_operation')) { writes.push('mcp_operation'); s.ops.push({person_id: v[0], tool: v[1], request_id: v[2], input_hash: v[3], result: structuredClone(v[5])}); return []; }
  if (q.includes('from career.company c where')) {
   const c = s.companies.find(c => q.includes('c.id=') ? c.id === v[1] : c.normalized_name === v[1]);
   return c ? [{...c, watched: s.watches.some(w => w.person_id === v[0] && w.company_id === c.id && w.active)}] : [];
  }
  if (q.includes('select count(*)::int as total from career.person_company_watch')) return [{total: scope(v[0]).length}];
  if (q.includes('from career.person_company_watch w join career.company c')) return scope(v[0]).slice(v[3], v[3] + v[2]).map(c => structuredClone(c));
  if (q.includes('where company_id=any(')) return s.sources.filter(x => v[0].includes(x.company_id)).map(x => structuredClone(x));
  if (q.includes('from career.company_job_source where company_id=')) return s.sources.filter(x => x.company_id === v[0]).map(x => structuredClone(x));
  if (q.includes("s.retrieval_mode='public_api' and s.provider_key=")) return s.sources.filter(x => x.active && x.retrieval_mode === 'public_api' && x.provider_key === v[0] && x.tenant_key.toLowerCase() === v[1].toLowerCase() && x.company_id !== v[2]).slice(0, 1);
  if (q.includes('insert into career.company_job_source')) {
   writes.push('company_job_source');
   let x = s.sources.find(x => x.company_id === v[0] && x.provider_key === v[1] && x.tenant_key === v[2]);
   if (!x) { x = {id: `src-new-${++n}`, company_id: v[0], provider_key: v[1], tenant_key: v[2], metadata: {}, priority: 0}; s.sources.push(x); }
   Object.assign(x, {public_jobs_url: v[3] ?? x.public_jobs_url, discovery_method: v[5] ?? x.discovery_method, active: v[6], priority: Math.max(x.priority, v[7]), last_verified_at: v[8] ?? x.last_verified_at, last_error: v[10], metadata: {...x.metadata, ...v[11]}, retrieval_mode: v[12]});
   return [structuredClone(x)];
  }
  if (q.includes('select status from career.worker_issue where fingerprint')) return s.issues.filter(i => i.fingerprint === v[0]).map(i => ({status: i.status}));
  if (q.includes('insert into career.worker_issue_attempt')) { writes.push('worker_issue_attempt'); const a = {id: `att-${++n}`, worker_key: v[0], outcome: v[1], notes: v[3], evidence: v[4], fingerprint: v[5]}; s.attempts.push(a); return [a]; }
  if (q.includes('update career.worker_issue')) { const i = s.issues.find(i => i.fingerprint === v.at(-1)); if (v[0] === 'resolved') Object.assign(i, {status: 'resolved', resolution: v.find(x => x && typeof x === 'object' && x.method)}); return []; }
  throw new Error('unexpected query ' + q);
 };
 query.json = x => x;
 const scope = person => s.companies.filter(c => s.watches.some(w => w.person_id === person && w.company_id === c.id && w.active)
  && s.sources.some(x => x.company_id === c.id && x.active && x.retrieval_mode !== 'public_api' && /(greenhouse\.io|ashbyhq\.com|lever\.co|gem\.com|smartrecruiters\.com|myworkdayjobs\.com)/i.test(x.public_jobs_url || ''))
  && !s.sources.some(x => x.company_id === c.id && x.active && x.retrieval_mode === 'public_api')).sort((a, b) => a.canonical_name.localeCompare(b.canonical_name));
 const st = {query, writes, state: () => s, begin: async fn => { const before = structuredClone(s); try { return await fn(query); } catch (e) { s = before; throw e; } }};
 globalThis.__atsStore = st;
 return st;
}
const fixtureNet = () => net([
 ['https://api.ashbyhq.com/posting-api/job-board/northwind', () => json(ashbyJobs('northwind', 3, i => `Northwind Robotics builds arms. Apply at northwind.example (${i}).`))],
 ['https://api.ashbyhq.com/posting-api/job-board/goneboard', () => json({}, 404)],
 ['https://contoso.wd5.myworkdayjobs.com/wday/cxs/contoso/Contoso_Careers/jobs', () => json(workdayPage(2, 2))],
 ['https://contoso.wd5.myworkdayjobs.com/wday/cxs/contoso/Contoso_Careers/job/', () => json({jobPostingInfo: {title: 'Engineer 0', jobDescription: 'Build devices'}, hiringOrganization: {name: 'Contoso Devices'}})],
 [/^https:\/\/(www\.)?northwind\.example|^https:\/\/contosodevices\.example/, () => html('<p>About us</p>')],
 parallelRoute(() => parallelResponse([])),
]);
const withNet = async (network, fn) => { const prior = globalThis.fetch; globalThis.fetch = network.transport; try { return await fn(); } finally { globalThis.fetch = prior; } };

test('resolve_company_ats: schema, owner-only, and an open-world annotation', () => {
 const t = service.tools.find(x => x.name === 'resolve_company_ats');
 assert.deepEqual(t.inputSchema.required, ['person_id', 'request_id']);
 assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['candidate_urls', 'company', 'company_id', 'dry_run', 'person_id', 'request_id', 'use_search']);
 assert.equal(t.annotations.openWorldHint, true);assert.equal(t.annotations.readOnlyHint, false);
 const p = service.tools.find(x => x.name === 'promote_known_ats_boards');
 assert.deepEqual(Object.keys(p.inputSchema.properties).sort(), ['dry_run', 'limit', 'offset', 'person_id', 'request_id']);
 assert.throws(() => service.validate('resolve_company_ats', {person_id: 'person-a', request_id: 'r', company: 'X'}, {...owner, role: 'viewer'}), /owner_access_required/);
 assert.throws(() => service.validate('resolve_company_ats', {person_id: 'person-a', request_id: 'r'}, owner), /company_or_company_id_required/);
 assert.throws(() => service.validate('resolve_company_ats', {person_id: 'person-a', request_id: 'r', company: 'X', candidate_urls: Array(11).fill('https://a.example')}, owner), /invalid_candidate_urls/);
 assert.throws(() => service.validate('promote_known_ats_boards', {person_id: 'person-b', request_id: 'r'}, owner), /person_not_authorized/);
 assert.equal(service.tools.find(x => x.name === 'upsert_company_job_source').annotations.openWorldHint, false);
});

test('resolve_company_ats: a verified known board converts the official_page row in place and resolves the open issue', async () => {
 const st = store();
 const {result, replayed} = await withNet(fixtureNet(), () => service.callTool('resolve_company_ats', {person_id: 'person-a', request_id: 'lane:ats:1:nw', company: 'Northwind Robotics'}, owner));
 assert.equal(replayed, false);
 assert.deepEqual([result.verified, result.action, result.provider, result.tenant, result.posting_count], [true, 'converted_in_place', 'ashby', 'northwind', 3]);
 assert.ok(result.identity_evidence.includes('postings_cite_employer_domain'));
 const s = st.state(), src = s.sources.find(x => x.id === 'src-nw');
 assert.deepEqual([src.retrieval_mode, src.active, src.discovery_method, src.last_error], ['public_api', true, 'resolve_company_ats', null]);
 assert.equal(src.metadata.ats_resolution.contract, 'ats_resolve_v1');assert.ok(src.last_verified_at);
 assert.equal(s.sources.length, 3, 'converted in place, no duplicate row');
 assert.deepEqual([s.issues[0].status, s.issues[0].resolution.method], ['resolved', 'resolve_company_ats']);
 assert.deepEqual(s.attempts.map(a => [a.worker_key, a.outcome]), [['resolve_company_ats', 'resolved']]);
 assert.deepEqual(result.issue, {fingerprint: `ats_resolution:person-a:${C1}`, previous_status: 'in_progress', status: 'resolved'});
});

test('resolve_company_ats: identical replay returns the committed result without network or writes; changed input is refused', async () => {
 const st = store();
 const args = {person_id: 'person-a', request_id: 'lane:ats:2:ct', company_id: C2};
 const first = await withNet(fixtureNet(), () => service.callTool('resolve_company_ats', args, owner));
 assert.deepEqual([first.result.action, first.result.tenant, first.result.deactivated_source_ids], ['created', 'contoso.wd5/Contoso_Careers', ['src-ct']]);
 const s = st.state();
 assert.deepEqual(s.sources.filter(x => x.company_id === C2).map(x => [x.tenant_key, x.retrieval_mode, x.active]), [['contoso', 'official_page', false], ['contoso.wd5/Contoso_Careers', 'public_api', true]]);
 assert.equal(s.sources.find(x => x.id === 'src-ct').metadata.superseded.reason, 'same_board_promoted_to_public_api');
 const writesBefore = st.writes.length;
 const offline = net([]);
 const again = await withNet(offline, () => service.callTool('resolve_company_ats', args, owner));
 assert.equal(again.replayed, true);assert.deepEqual(again.result, first.result);
 assert.equal(offline.calls.length, 0, 'a replay does not touch the network');assert.equal(st.writes.length, writesBefore);
 await assert.rejects(withNet(offline, () => service.callTool('resolve_company_ats', {...args, use_search: false}, owner)), /request_id_reused_with_different_input/);
});

test('resolve_company_ats: dry_run reports the plan and writes nothing, not even a receipt', async () => {
 const st = store();
 const before = structuredClone(st.state());
 const {result} = await withNet(fixtureNet(), () => service.callTool('resolve_company_ats', {person_id: 'person-a', request_id: 'dry-1', company_id: C2, dry_run: true}, owner));
 assert.deepEqual([result.dry_run, result.verified, result.action, result.would_deactivate_source_ids], [true, true, 'would_create', ['src-ct']]);
 assert.deepEqual(st.writes, []);assert.deepEqual(st.state(), before);
});

test('resolve_company_ats: an unverified company changes no source or issue and says why', async () => {
 const st = store();
 const {result} = await withNet(fixtureNet(), () => service.callTool('resolve_company_ats', {person_id: 'person-a', request_id: 'gone-1', company_id: C3, use_search: false}, owner));
 assert.deepEqual([result.verified, result.action, result.outcome], [false, 'none', 'unverified']);
 assert.deepEqual(result.reasons, ['ashby:goneboard:not_found']);
 assert.deepEqual(st.writes, ['mcp_operation'], 'only the request receipt');
 await assert.rejects(withNet(fixtureNet(), () => service.callTool('resolve_company_ats', {person_id: 'person-a', request_id: 'x', company: 'Unknown Co'}, owner)), /company_not_found/);
});

test('promote_known_ats_boards: dry run by default over every known-board company, then one transactional apply', async () => {
 const st = store();
 const dry = await withNet(fixtureNet(), () => service.callTool('promote_known_ats_boards', {person_id: 'person-a', request_id: 'backfill-1'}, owner));
 assert.equal(dry.result.dry_run, true);assert.deepEqual(st.writes, []);
 assert.equal(dry.result.total_candidates, 3);
 assert.deepEqual(dry.result.companies.map(c => [c.name, c.action]), [['Contoso Devices, Inc.', 'would_create'], ['Gone Board Co', 'none'], ['Northwind Robotics', 'would_convert_in_place']]);
 assert.deepEqual(dry.result.counts, {would_create: 1, none: 1, would_convert_in_place: 1});
 const applied = await withNet(fixtureNet(), () => service.callTool('promote_known_ats_boards', {person_id: 'person-a', request_id: 'backfill-2', dry_run: false}, owner));
 assert.deepEqual(applied.result.counts, {created: 1, none: 1, converted_in_place: 1});
 assert.equal(applied.result.next_offset, 1);assert.equal(applied.result.more, false);
 const s = st.state();
 assert.equal(s.sources.filter(x => x.active && x.retrieval_mode === 'public_api').length, 2);
 const after = await withNet(fixtureNet(), () => service.callTool('promote_known_ats_boards', {person_id: 'person-a', request_id: 'backfill-3'}, owner));
 assert.deepEqual(after.result.companies.map(c => c.name), ['Gone Board Co'], 'promoted companies leave the backfill set');
});

test('employer page redirects are checked hop by hop and never reach internal hosts', async () => {
  const seen = [];
  const hop = (location) => ({status: 302, ok: false, headers: {get: (k) => k.toLowerCase() === 'location' ? location : null}});
  const page = {status: 200, ok: true, text: async () => '<a href="https://jobs.ashbyhq.com/acme">Jobs</a>'};
  const routes = {
    'https://acme.example/careers': hop('https://www.acme.example/jobs'),
    'https://www.acme.example/jobs': page,
    'https://evil.example/': hop('http://169.254.169.254/latest/meta-data'),
    'https://loop.example/': hop('https://loop.example/'),
  };
  const transport = async (url, init) => { seen.push(url); assert.equal(init.redirect, 'manual'); return routes[url]; };
  const deadline = Date.now() + 5000;
  assert.match(await getPage(transport, 'https://acme.example/careers', deadline), /ashbyhq/);
  assert.equal(await getPage(transport, 'https://evil.example/', deadline), null);
  assert.equal(seen.some(u => u.includes('169.254')), false);
  assert.equal(await getPage(transport, 'https://loop.example/', deadline), null);
  assert.equal(seen.filter(u => u === 'https://loop.example/').length, 4);
  assert.equal(await getPage(transport, 'http://10.0.0.1/', deadline), null);
});

test('a Dover careers page verifies through its page record: the employer name and domain tie it to the company', async () => {
 const page = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', job = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
 const route = name => net([
  [`https://app.dover.io/api/v1/careers-page/${page}/jobs`, () => json({count: 1, next: null, results: [{id: job, title: 'Software Engineer - AI', locations: [], is_published: true}]})],
  [`https://app.dover.io/api/v1/careers-page/${page}`, () => json({id: page, slug: 'northwind', name, primary_domain: name === 'Northwind' ? 'northwind.example' : 'other.example'})],
  ['https://northwind.example', () => html('<a href="/go/work-here">Careers</a>')],
 ]);
 const company = {id: 'co-northwind', canonical_name: 'Northwind', website: 'https://northwind.example'};
 const url = `https://app.dover.com/Northwind/careers/${page.toUpperCase()}`;
 assert.deepEqual([candidateFromUrl(url, 'candidate_url').provider, candidateFromUrl(url, 'candidate_url').tenant], ['dover', page]);
 const ok = await resolveCompany({company, sources: [], candidateUrls: [url], useSearch: false, transport: route('Northwind').transport});
 assert.equal(ok.verified, true);
 assert.deepEqual([ok.selected.provider, ok.selected.tenant, ok.selected.posting_count], ['dover', page, 1]);
 assert.ok(ok.selected.identity.evidence.includes('board_metadata_names_employer'));
 const other = await resolveCompany({company, sources: [], candidateUrls: [url], useSearch: false, transport: route('Contoso Learning').transport});
 assert.equal(other.verified, false);assert.equal(other.candidates[0].status, 'identity_rejected');
 assert.equal(pageLinksBoard(`<a href="https://app.dover.com/northwind/careers/${page}">Jobs</a>`, {provider: 'dover', tenant: page}), true);
 assert.equal(pageLinksBoard('<a href="https://app.dover.com/northwind/careers/2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e">Jobs</a>', {provider: 'dover', tenant: page}), false);
});

test('a Rippling board verifies through one posting detail that names the employer', async () => {
 const job = '3c4d5e6f-7a8b-4c3d-ae4f-5a6b7c8d9eaf';
 const route = companyName => net([
  ['https://ats.rippling.com/api/v2/board/northwind-careers/jobs?page=0', () => json({items: [{id: job, name: 'Applied AI Engineer', locations: []}], page: 0, pageSize: 20, totalItems: 1, totalPages: 1})],
  [`https://ats.rippling.com/api/v2/board/northwind-careers/jobs/${job}`, () => json({uuid: job, name: 'Applied AI Engineer', companyName, description: {company: `<p>${companyName} builds tutors.</p>`}})],
  ['https://northwind.example', () => html('<a href="/jobs">Jobs</a>')],
 ]);
 const company = {id: 'co-northwind', canonical_name: 'Northwind', website: 'https://northwind.example'};
 const url = 'https://ats.rippling.com/northwind-careers/jobs';
 const ok = await resolveCompany({company, sources: [], candidateUrls: [url], useSearch: false, transport: route('Northwind').transport});
 assert.equal(ok.verified, true);assert.deepEqual([ok.selected.provider, ok.selected.tenant], ['rippling', 'northwind-careers']);
 assert.ok(ok.selected.identity.evidence.includes('board_metadata_names_employer'));
 assert.equal(pageLinksBoard('<a href="https://ats.rippling.com/northwind-careers/jobs">Jobs</a>', {provider: 'rippling', tenant: 'northwind-careers'}), true);
 assert.equal(pageLinksBoard('<a href="https://northwind.pinpointhq.com/">Jobs</a>', {provider: 'pinpoint', tenant: 'northwind'}), true);
});

test('a Manatal board verifies through its career-page record; a WordPress feed verifies when its host is the employer\'s domain', async () => {
 const api = 'https://www.careers-page.com/api/v1.0/c/northwind-staffing/';
 const manatal = name => net([
  [`${api}jobs/`, () => json({count: 1, next: null, previous: null, results: [{id: 1, hash: 'NW0001XY', position_name: 'Bilingual Coordinator', description: '<p>Coordinate orders.</p>', location_display: 'Torrance, California, United States'}]})],
  [api, () => json({name, website: name === 'NORTHWIND STAFFING, INC.' ? 'https://northwind-staffing.example/' : 'https://contoso.example/', is_job_listing_enabled: true})],
  ['https://northwind-staffing.example', () => html('<a href="/contact">Contact</a>')],
 ]);
 const company = {id: 'co-nw', canonical_name: 'Northwind Staffing, Inc.', website: 'https://www.northwind-staffing.example'};
 const board = 'https://www.careers-page.com/northwind-staffing';
 const ok = await resolveCompany({company, sources: [], candidateUrls: [board], useSearch: false, transport: manatal('NORTHWIND STAFFING, INC.').transport});
 assert.equal(ok.verified, true);assert.deepEqual([ok.selected.provider, ok.selected.tenant, ok.selected.posting_count], ['manatal', 'northwind-staffing', 1]);
 assert.ok(ok.selected.identity.evidence.includes('board_metadata_names_employer') && ok.selected.identity.evidence.includes('postings_cite_employer_domain'));
 const other = await resolveCompany({company: {...company, canonical_name: 'Fabrikam Talent', website: 'https://fabrikam.example'}, sources: [], candidateUrls: [board], useSearch: false, transport: manatal('Contoso Staffing').transport});
 assert.equal(other.candidates[0].status, 'identity_rejected');
 assert.equal(pageLinksBoard('<a href="https://www.careers-page.com/northwind-staffing">Open jobs</a>', {provider: 'manatal', tenant: 'northwind-staffing'}), true);
 assert.equal(pageLinksBoard('<a href="https://www.careers-page.com/northwind-staffing-2">Open jobs</a>', {provider: 'manatal', tenant: 'northwind-staffing'}), false);

 // WordPress RSS: verification reads at most three feed pages; the feed host is on the employer's domain.
 const rssItem = n => `<item><title>Role ${n}</title><link>https://jobs.northwind-staffing.example/job/${n}/</link><pubDate>${new Date(Date.now() - n * 60000).toUTCString()}</pubDate><content:encoded><![CDATA[<p>Role ${n}</p>]]></content:encoded></item>`;
 const feed = net([[/^https:\/\/jobs\.northwind-staffing\.example\/feed\//, url => new Response(`<?xml version="1.0"?><rss version="2.0"><channel>${rssItem(Number(new URL(url).searchParams.get('paged') || 1))}</channel></rss>`, {headers: {'Content-Type': 'application/rss+xml'}})],
  ['https://www.northwind-staffing.example', () => html('<p>Northwind Staffing</p>')]]);
 const url = 'https://jobs.northwind-staffing.example/feed/?post_type=job_listing';
 const rss = await resolveCompany({company, sources: [], candidateUrls: [url], useSearch: false, transport: feed.transport});
 assert.equal(rss.verified, true);assert.deepEqual([rss.selected.provider, rss.selected.tenant, rss.selected.posting_count], ['wordpress_rss', 'jobs.northwind-staffing.example/job_listing', 3]);
 assert.deepEqual(rss.selected.identity.evidence, ['board_on_employer_domain']);
 assert.equal(feed.calls.filter(c => c.url.includes('/feed/')).length, 3);
 // The same feed is not another employer's board, even when their names resemble the host.
 const stranger = await resolveCompany({company: {id: 'co-x', canonical_name: 'Northwind Staffing Partners', website: 'https://nwsp.example'}, sources: [], candidateUrls: [url], useSearch: false, transport: feed.transport});
 assert.equal(stranger.verified, false);assert.equal(stranger.candidates[0].status, 'identity_rejected');
 // A recorded REST source on the employer's domain is a candidate through boardUrl.
 assert.deepEqual((({provider, tenant, board_url}) => ({provider, tenant, board_url}))(sourceCandidate({id: 's9', provider_key: 'wordpress_jobs', tenant_key: 'northwind-staffing.example/job?search=japanese', public_jobs_url: null, retrieval_mode: 'official_page'})),
  {provider: 'wordpress_jobs', tenant: 'northwind-staffing.example/job?search=japanese', board_url: 'https://northwind-staffing.example/wp-json/wp/v2/job?search=japanese'});
});

test('a recorded UKG Pro board verifies on its recorded host and an employer page linking it ties it to the company', async () => {
 const board = '7c1e2d3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f', base = `https://fabrikam.rec.pro.ukg.net/FAB1000FABI/JobBoard/${board}`;
 const opp = n => ({Id: `0b5c3a3e-0000-4000-8000-00000000000${n}`, Title: `Buyer ${n}`, Locations: [], PostedDate: '2026-10-21T18:30:00.000Z', BriefDescription: `Fabrikam Instruments buys components ${n}.`});
 const {transport, calls} = net([
  [`${base}/JobBoardView/LoadSearchResults`, () => json({opportunities: [opp(1), opp(2)], totalCount: 2})],
  ['https://www.fabrikam.example', () => html(`<a href="${base}/?o=postedDateDesc">Open positions</a>`)],
 ]);
 const company = {id: 'co-fab', canonical_name: 'Fabrikam Instruments, Inc.', website: 'https://www.fabrikam.example'};
 // A legacy row: only the tenant alias in tenant_key, the board in its URL.
 const sources = [{id: 'src-ukg', company_id: 'co-fab', provider_key: 'ukg_pro', tenant_key: 'FAB1000FABI', public_jobs_url: `${base}/?o=postedDateDesc&q=`, retrieval_mode: 'official_page', active: true}];
 const r = await resolveCompany({company, sources, useSearch: false, transport});
 assert.equal(r.verified, true);
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.board_url, r.selected.posting_count], ['ukg_pro', `FAB1000FABI/${board}`, base, 2]);
 assert.deepEqual(r.selected.identity.evidence, ['employer_careers_page_links_board']);
 assert.ok(calls.every(c => !c.url.includes('OpportunityDetail')), 'verification reads the listing only');
 assert.equal(pageLinksBoard(`<a href="https://recruiting.ultipro.com/fab1000fabi/JobBoard/${board}">Jobs</a>`, {provider: 'ukg_pro', tenant: `FAB1000FABI/${board}`}), true);
 assert.equal(pageLinksBoard(`<a href="https://recruiting.ultipro.com/FAB1000FABI/JobBoard/${board.replace('7c1e', '8c1e')}">Jobs</a>`, {provider: 'ukg_pro', tenant: `FAB1000FABI/${board}`}), false);
});

test('ADP boards: the MyJobs client name is board metadata; legacy Workforce Now rows become wfn:<cid> candidates', async () => {
 const myjobs = 'https://myjobs.adp.com/public/staffing/v1';
 const route = clientName => net([
  [`${myjobs}/career-site/northwindcareers`, () => json({domain: 'northwindcareers', name: 'External', clientName, orgoid: 'G3NWR0B0T1CS0001', isMyJobsEnabled: true, supportedLanguages: []})],
  [`${myjobs}/job-requisitions`, (url, init) => json(init.headers['Accept-Language'] === 'en-US' ? {count: 1, jobRequisitions: [{reqId: '5001200000001', jobTitle: 'Demand Planner', requisitionLocations: []}]} : {count: 0, jobRequisitions: []})],
  ['https://www.northwind-robotics.example', () => html('<p>Careers</p>')],
 ]);
 const company = {id: 'co-nwr', canonical_name: 'Northwind Robotics America, Inc.', website: 'https://www.northwind-robotics.example'};
 const board = 'https://myjobs.adp.com/northwindcareers/cx';
 const ok = await resolveCompany({company, sources: [], candidateUrls: [board], useSearch: false, transport: route('Northwind Robotics America').transport});
 assert.equal(ok.verified, true);assert.deepEqual([ok.selected.provider, ok.selected.tenant, ok.selected.posting_count], ['adp_recruiting', 'northwindcareers', 1]);
 assert.deepEqual(ok.selected.identity.evidence, ['board_metadata_names_employer']);
 const other = await resolveCompany({company, sources: [], candidateUrls: [board], useSearch: false, transport: route('Contoso Precision').transport});
 assert.equal(other.candidates[0].status, 'identity_rejected');
 const cid = '4f1d2c3b-5a69-4788-9a0b-1c2d3e4f5a6b', wfn = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?ccId=19000101_000001&cid=${cid}&lang=en_US&type=MP`;
 assert.deepEqual((({provider, tenant}) => ({provider, tenant}))(sourceCandidate({id: 's1', provider_key: 'adp_recruiting', tenant_key: `northwind-ccid-19000101_000001-cid-${cid}`, public_jobs_url: wfn, retrieval_mode: 'official_page'})), {provider: 'adp_recruiting', tenant: `wfn:${cid}`});
 assert.equal(pageLinksBoard(`<a href="${wfn.replace('&amp;', '&')}">Jobs</a>`, {provider: 'adp_recruiting', tenant: `wfn:${cid}`}), true);
 assert.equal(pageLinksBoard('<a href="https://myjobs.adp.com/northwindcareers/cx">Jobs</a>', {provider: 'adp_recruiting', tenant: 'northwindcareers'}), true);
 assert.equal(pageLinksBoard('<a href="https://myjobs.adp.com/northwindcareers2/cx">Jobs</a>', {provider: 'adp_recruiting', tenant: 'northwindcareers'}), false);
});

test('a Jibe career site verifies when its host is on the employer\'s domain', async () => {
 const row = n => ({data: {req_id: String(60000 + n), title: `Inventory Analyst ${n}`, full_location: 'Peachtree City, Georgia', posted_date: '2026-10-20T16:04:00+0000', hiring_organization: 'Tailspin Electronics', description: '<p>Own cycle counts.</p>'}});
 const {transport} = net([
  ['https://careers.tailspin.example/api/jobs', () => json({jobs: [row(1), row(2)], totalCount: 2})],
  ['https://www.tailspin.example', () => html('<p>Tailspin</p>')],
 ]);
 const company = {id: 'co-ts', canonical_name: 'Tailspin Electronics Corporation of America', website: 'https://www.tailspin.example'};
 const r = await resolveCompany({company, sources: [], candidateUrls: ['https://careers.tailspin.example/api/jobs'], useSearch: false, transport});
 assert.equal(r.verified, true);
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.board_url, r.selected.posting_count], ['jibe', 'careers.tailspin.example', 'https://careers.tailspin.example/jobs', 2]);
 assert.ok(r.selected.identity.evidence.includes('board_on_employer_domain'));
 // The same site is not another employer's board.
 const stranger = await resolveCompany({company: {id: 'co-x', canonical_name: 'Contoso Precision', website: 'https://contoso.example'}, sources: [], candidateUrls: ['https://careers.tailspin.example/api/jobs'], useSearch: false, transport});
 assert.equal(stranger.verified, false);
});

test('an iCIMS portal verifies through its portal name; a legacy row keeps its company filter', async () => {
 const portal = 'uscareers-northwind', base = `https://${portal}.icims.com`;
 const searchPage = (name, selected) => `<html><head><meta name="description" content="View all current positions at Northwind Group across all categories and locations."/></head>
<body><div class="iCIMS_MainWrapper iCIMS_ListingsPage"><select name="searchPositionType"><option value="">(All)</option><option value="24216" ${selected ? 'selected="selected"' : ''}>${name}</option></select>
<h2 class="iCIMS_SubHeader iCIMS_SubHeader_Jobs">Search Results Page 1 of 1 </h2><ul class="iCIMS_JobsTable">
<li class="iCIMS_JobCardItem"><span class="sr-only field-label">Job Locations</span>
<span >US-MI-Novi</span><a href="${base}/jobs/5100/field-service-technician/job?in_iframe=1" class="iCIMS_Anchor" title="5100 - Field Service Technician"><h3 >Field Service Technician</h3></a></li>
</ul></div></body></html>`;
 const route = name => net([
  [`${base}/jobs/search`, url => html(searchPage(name, new URL(url).searchParams.get('searchPositionType') === '24216'))],
  ['https://www.northwind-robotics.example', () => html('<p>Careers</p>')],
 ]);
 const company = {id: 'co-nwr', canonical_name: 'Northwind Robotics Michigan, Inc.', website: 'https://www.northwind-robotics.example'};
 // A legacy official-page row: the portal in tenant_key, the company filter only in its URL.
 const sources = [{id: 'src-icims', company_id: 'co-nwr', provider_key: 'icims', tenant_key: portal, public_jobs_url: `${base}/jobs/search?searchPositionType=24216&ss=1`, retrieval_mode: 'official_page', active: true}];
 const r = await resolveCompany({company, sources, useSearch: false, transport: route('Northwind Robotics Michigan, Inc.').transport});
 assert.equal(r.verified, true);
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.board_url, r.selected.posting_count], ['icims', `${portal}?searchPositionType=24216`, `${base}/jobs/search?ss=1&searchPositionType=24216`, 1]);
 assert.deepEqual(r.selected.identity.evidence, ['board_metadata_names_employer']);
 // The same filtered portal under another company's name is not this employer's board.
 const other = await resolveCompany({company, sources, useSearch: false, transport: route('Contoso Precision, Inc.').transport});
 assert.equal(other.verified, false);
 assert.equal(pageLinksBoard(`<a href="${base}/jobs/search?ss=1&amp;searchPositionType=24216">Jobs</a>`, {provider: 'icims', tenant: `${portal}?searchPositionType=24216`}), true);
 assert.equal(pageLinksBoard(`<a href="${base}/jobs/search?ss=1&amp;searchPositionType=24217">Jobs</a>`, {provider: 'icims', tenant: `${portal}?searchPositionType=24216`}), false);
 assert.equal(pageLinksBoard(`<a href="${base}/jobs/intro">Jobs</a>`, {provider: 'icims', tenant: portal}), true);
 assert.equal(pageLinksBoard(`<a href="https://${portal}2.icims.com/jobs">Jobs</a>`, {provider: 'icims', tenant: portal}), false);
});

test('a SuccessFactors career site verifies from its recorded row or a Unify job link on the employer\'s domain', async () => {
 const host = 'careers.northwind-robotics.example';
 const page = `<!DOCTYPE html>\n<html class="html5" xml:lang="en-US" lang="en-US"><head><title>Northwind Robotics Jobs  | Northwind Robotics</title><script src="/platform/js/j2w/min/j2w.core.min.js"></script><script>j2w.init({});</script></head>
<body><span class="paginationLabel" aria-label="Results 1 – 1">Results <b>1 – 1</b> of <b>1</b></span><table><tbody><tr class="data-row"><td><a href="/robotics/job/Novi-Field-Service-Technician-MI/1300100/" class="jobTitle-link">Field Service Technician</a><span class="jobLocation">Novi, MI, US</span></td></tr></tbody></table></body></html>`;
 const unify = `<!DOCTYPE html>\n<html class="html5" xml:lang="en-US" lang="en-US"><head><title>Northwind Robotics Jobs  | Northwind</title><script>j2w.init({});</script><script src="/platform/js/j2w/min/j2w.searchResultsUnify.min.js"></script></head><body></body></html>`;
 const {transport, calls} = net([
  [`https://${host}/robotics/search/`, () => html(page)],
  [`https://${host}/search/`, () => html(unify)],
  [`https://${host}/services/recruiting/v1/jobs`, () => json({jobSearchResult: [{response: {id: '149752', unifiedStandardTitle: 'Field Service Technician', unifiedUrlTitle: 'Field-Service-Technician', jobLocationShort: ['Novi, MI, USA, ']}}], totalJobs: 1})],
  ['https://www.northwind-robotics.example', () => html('<p>Careers</p>')],
 ]);
 const company = {id: 'co-nwr', canonical_name: 'Northwind Robotics, Inc.', website: 'https://www.northwind-robotics.example'};
 // A legacy official-page row keyed by the career site (and brand path) it records.
 const sources = [{id: 'src-sf', company_id: 'co-nwr', provider_key: 'successfactors', tenant_key: `${host}/robotics`, public_jobs_url: `https://${host}/robotics/`, retrieval_mode: 'official_page', active: true}];
 const r = await resolveCompany({company, sources, useSearch: false, transport});
 assert.equal(r.verified, true);
 assert.deepEqual([r.selected.provider, r.selected.tenant, r.selected.board_url, r.selected.posting_count], ['successfactors', `${host}/robotics`, `https://${host}/robotics/search/`, 1]);
 assert.deepEqual(r.selected.identity.evidence.sort(), ['board_metadata_names_employer', 'board_on_employer_domain', 'recorded_source_and_tenant_matches']);
 // A Unify job link names the site by itself; the resolver reads the site before trusting it.
 const linked = await resolveCompany({company, sources: [], candidateUrls: [`https://${host}/job/Field-Service-Technician/149752-en_US/`], useSearch: false, transport});
 assert.deepEqual([linked.verified, linked.selected?.tenant, linked.selected?.posting_count], [true, host, 1]);
 assert.ok(calls.some(c => c.url === `https://${host}/services/recruiting/v1/jobs` && c.init.method === 'POST'));
 // The same site is not another employer's board.
 const stranger = await resolveCompany({company: {id: 'co-x', canonical_name: 'Contoso Precision', website: 'https://contoso.example'}, sources: [], candidateUrls: [`https://${host}/job/Field-Service-Technician/149752-en_US/`], useSearch: false, transport});
 assert.equal(stranger.verified, false);
 assert.equal(pageLinksBoard(`<a href="https://${host}/robotics/">Careers</a>`, {provider: 'successfactors', tenant: `${host}/robotics`}), true);
 assert.equal(pageLinksBoard(`<a href="https://${host}/cryo/">Careers</a>`, {provider: 'successfactors', tenant: `${host}/robotics`}), false);
 assert.equal(pageLinksBoard(`<a href="https://${host}">Careers</a>`, {provider: 'successfactors', tenant: host}), true);
 assert.equal(pageLinksBoard(`<a href="https://${host}.evil.example/">Careers</a>`, {provider: 'successfactors', tenant: host}), false);
 // A legacy SuccessFactors portal host says nothing about who the employer is.
 assert.equal(employerDomain('https://career4.successfactors.com/career?company=NWR'), null);
});

test('hosted boards (Workable, Jobvite, Paylocity, Paycom): employer pages link them, and their hosts name no employer', () => {
 assert.equal(pageLinksBoard('<a href="https://apply.workable.com/northwind-robotics/">Jobs</a>', {provider: 'workable', tenant: 'northwind-robotics'}), true);
 assert.equal(pageLinksBoard('<a href="https://apply.workable.com/northwind-robotics-two/">Jobs</a>', {provider: 'workable', tenant: 'northwind-robotics'}), false);
 assert.equal(pageLinksBoard('<iframe src="https://jobs.jobvite.com/northwind/jobs?nl=0"></iframe>', {provider: 'jobvite', tenant: 'northwind'}), true);
 const guid = '0b5c3a3e-7d2f-4c1a-9e8b-1234567890ab', key = '0A1B2C3D4E5F60718293A4B5C6D7E8F9';
 assert.equal(pageLinksBoard(`<a href="https://recruiting.paylocity.com/Recruiting/Jobs/All/${guid.toUpperCase()}/Northwind">Careers</a>`, {provider: 'paylocity', tenant: guid}), true);
 assert.equal(pageLinksBoard(`<a href="https://www.paycomonline.net/v4/ats/web.php/jobs?clientkey=${key}">Careers</a>`, {provider: 'paycom', tenant: key}), true);
 assert.equal(pageLinksBoard(`<a href="https://www.paycomonline.net/v4/ats/web.php/portal/${key}/career-page">Careers</a>`, {provider: 'paycom', tenant: key}), true);
 for (const site of ['https://apply.workable.com/northwind/', 'https://jobs.jobvite.com/northwind', `https://recruiting.paylocity.com/Recruiting/Jobs/All/${guid}`, `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/career-page`])
  assert.equal(employerDomain(site), null, site);
});

test('small-employer boards (BambooHR, JazzHR, Paycor): employer pages link them, and their hosts name no employer', () => {
 assert.equal(pageLinksBoard('<script src="https://northwind.bamboohr.com/js/embed.js"></script>', {provider: 'bamboohr', tenant: 'northwind'}), true);
 assert.equal(pageLinksBoard('<a href="https://northwind-labs.bamboohr.com/careers">Jobs</a>', {provider: 'bamboohr', tenant: 'northwind'}), false);
 assert.equal(pageLinksBoard('<a href="https://northwind.applytojob.com/apply">Jobs</a>', {provider: 'jazzhr', tenant: 'northwind'}), true);
 assert.equal(pageLinksBoard('<script src="//app.jazz.co/widgets/basic/create/northwind"></script>', {provider: 'jazzhr', tenant: 'northwind'}), true);
 const client = '8a7882675331402e015338cb04a80363';
 assert.equal(pageLinksBoard(`<iframe src="https://recruitingbypaycor.com/career/iframe.action?clientId=${client.toUpperCase()}"></iframe>`, {provider: 'paycor', tenant: client}), true);
 assert.equal(pageLinksBoard(`<a href="https://recruitingbypaycor.com/career/CareerHome.action?clientId=${client.slice(0, 31)}0">Jobs</a>`, {provider: 'paycor', tenant: client}), false);
 for (const site of ['https://northwind.bamboohr.com/careers', 'https://northwind.applytojob.com/apply', `https://recruitingbypaycor.com/career/CareerHome.action?clientId=${client}`])
  assert.equal(employerDomain(site), null, site);
 assert.deepEqual((({provider, tenant, board_url}) => ({provider, tenant, board_url}))(candidateFromUrl('https://northwind.bamboohr.com/careers/41', 'input')), {provider: 'bamboohr', tenant: 'northwind', board_url: 'https://northwind.bamboohr.com/careers'});
});
