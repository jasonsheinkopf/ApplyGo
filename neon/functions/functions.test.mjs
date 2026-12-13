// Node-side tests for the Neon Functions builds of the shared ApplyGo handlers.
// Each test runs the real esbuild bundle (the artifact that is deployed), with postgres.js
// replaced by an in-memory fake and global fetch replaced by fixtures. No network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {buildFunction, bundle, FUNCTIONS} from './build.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'applygo-neon-functions-'));
const aliases = {postgres: join(here, 'test-fixtures', 'fake-postgres.mjs')};
const DB_URL = 'postgresql://applygo_runtime:fixture@ep-fixture-pooler.c-0.region.aws.neon.tech/applygo_production?sslmode=require';
const MCP_URL = 'https://br-fixture-applygomcp.compute.fixture.neon.tech';
const INTERNAL = 'fixture-internal-token';
// Example installation identity (made-up IDs); the deploy sets these from the GitHub context.
const REPO = 'your-github-owner/ApplyGo';
const IDENTITY = {APPLYGO_GITHUB_REPOSITORY: REPO, APPLYGO_GITHUB_REPOSITORY_ID: '100000001', APPLYGO_GITHUB_OWNER: 'your-github-owner', APPLYGO_GITHUB_OWNER_ID: '100000002'};

// ---- fake database ----
const fakeDb = globalThis.__applygoFakeDb = {clients: [], calls: [], answer: () => []};
const resetDb = (answer = () => []) => { fakeDb.calls.length = 0; fakeDb.answer = answer; };

// ---- environment (read per request, except the relay's upstream URLs, read at load) ----
const baseEnv = {
  APPLYGO_DATABASE_URL: DB_URL,
  APPLYGO_PUBLIC_MCP_URL: MCP_URL,
  APPLYGO_INTERNAL_TOKEN: INTERNAL,
  APPLYGO_MCP_INTERNAL_URL: `${MCP_URL}/internal/github-tool`,
  APPLYGO_HYDRATOR_TOKEN: 'fixture-hydrator-token',
  ...IDENTITY,
};
const setEnv = (overrides = {}) => {
  for (const key of ['APPLYGO_RUNTIME_MODE', 'APPLYGO_DATABASE_NAME', 'DATABASE_URL', ...Object.keys(baseEnv)]) delete process.env[key];
  Object.assign(process.env, baseEnv);
  for (const [key, value] of Object.entries(overrides)) value === undefined ? delete process.env[key] : process.env[key] = value;
};
setEnv();

// ---- fake network: GitHub JWKS and the MCP internal route ----
const {publicKey, privateKey} = await generateKeyPair('RS256');
const jwk = {...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig'};
const upstream = [];
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const routed = globalThis.__applygoFakeNet?.(url, init);
  if (routed) return routed;
  if (url === 'https://token.actions.githubusercontent.com/.well-known/jwks') return Response.json({keys: [jwk]});
  if (url === `${MCP_URL}/internal/github-tool`) {
    upstream.push({url, init});
    return Response.json({ok: true, tool: JSON.parse(init.body).tool, result: {fixture: true}});
  }
  throw new Error(`unexpected fetch ${url}`);
};

const files = {};
for (const slug of Object.keys(FUNCTIONS)) files[slug] = await buildFunction(slug, out, {aliases});
const load = async (slug) => (await import(pathToFileURL(files[slug]).href)).default;
const mcp = await load('applygomcp');
const dashboard = await load('dashboardapi');
const relay = await load('githubrelay');
const hydratorModule = await import(pathToFileURL(files.atshydrator).href);
const hydrator = hydratorModule.default;
const serviceFile = await bundle(join(here, 'src', 'applygo-mcp', 'service.ts'), join(out, 'service', 'index.mjs'), aliases);
const service = await import(pathToFileURL(serviceFile).href);
const runtimeFile = await bundle(join(here, 'runtime-db.mjs'), join(out, 'runtime', 'index.mjs'), aliases);
const runtime = await import(pathToFileURL(runtimeFile).href);
test.after(() => rmSync(out, {recursive: true, force: true}));

const rpcRequest = (method, params, token = 'grant-token') => new Request(`${MCP_URL}/`, {
  method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
  body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
});
const workspaceDb = (query) => query.includes('select person_id from career.person_workspace') ? [{person_id: 'person-a'}] : [];
const grantDb = (query) => query.includes('from career.mcp_grant') ? [{id: 'g', person_ids: ['person-a'], role: 'owner', expires_at: null}] : workspaceDb(query);

// ---------------- runtime database selection ----------------
test('the canonical database comes only from APPLYGO_DATABASE_URL and must be applygo_production on Neon', () => {
  assert.deepEqual(runtime.resolveRuntime({APPLYGO_DATABASE_URL: DB_URL}), {mode: 'neon', url: DB_URL});
  assert.equal(runtime.resolveRuntime({APPLYGO_DATABASE_URL: DB_URL, APPLYGO_RUNTIME_MODE: 'frozen'}).mode, 'frozen');
  const refused = [
    {},
    {DATABASE_URL: DB_URL},
    {APPLYGO_DATABASE_URL: DB_URL.replace('/applygo_production', '/neondb')},
    {APPLYGO_DATABASE_URL: DB_URL.replace('/applygo_production', '/')},
    {APPLYGO_DATABASE_URL: 'postgresql://u:p@db.example.supabase.co/applygo_production'},
    {APPLYGO_DATABASE_URL: 'postgresql://u:p@ep-x.neon.tech.evil.invalid/applygo_production'},
    {APPLYGO_DATABASE_URL: 'https://ep-x.neon.tech/applygo_production'},
    {APPLYGO_DATABASE_URL: DB_URL, APPLYGO_RUNTIME_MODE: 'supabase'},
    {APPLYGO_DATABASE_URL: 'not a url'},
  ];
  for (const env of refused) assert.throws(() => runtime.resolveRuntime(env), (e) => e.status === 503 && e.message === 'applygo_runtime_misconfigured', JSON.stringify(env));
});

test('the Node RPC adapter keeps the named-argument RPC contract', async () => {
  resetDb(() => [{data: 'ok'}]);
  await runtime.refreshDatabase();
  assert.deepEqual(await runtime.rpc('career_ats_finish_run', {p_run_id: 'r', p_details: {a: 1}}, {json: ['p_details']}), {data: 'ok', error: null});
  assert.equal(fakeDb.calls[0].query, 'select public.career_ats_finish_run(p_run_id => $1,p_details => $2) as data');
  assert.deepEqual(fakeDb.calls[0].values, ['r', {json: {a: 1}}]);
  await runtime.rpc('career_ats_active_sources', {p_limit: 8}, {set: true});
  assert.equal(fakeDb.calls[1].query, 'select * from public.career_ats_active_sources(p_limit => $1)');
  assert.deepEqual(await runtime.rpc('execute_sql', {query: 'select 1'}), {data: null, error: {code: 'rpc_not_allowed'}});
  assert.deepEqual(await runtime.rpc('bad name;', {}), {data: null, error: {code: 'rpc_not_allowed'}});
  const client = fakeDb.clients.find((c) => c.url === DB_URL);
  assert.equal(client.options.ssl, 'require');
  assert.equal(client.options.prepare, false);
});

// ---------------- applygo-mcp ----------------
test('MCP health reports the Neon backend with no-store headers and without a database query', async () => {
  setEnv(); resetDb();
  const res = await mcp.fetch(new Request(`${MCP_URL}/health`));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {service: 'ApplyGo MCP', version: '1.0.0', backend: 'neon', auth: 'oauth_pkce', raw_sql: false});
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(fakeDb.calls.length, 0);
});

test('MCP fails closed when the database configuration is missing, foreign or frozen', async () => {
  for (const env of [{APPLYGO_DATABASE_URL: undefined, DATABASE_URL: DB_URL}, {APPLYGO_DATABASE_URL: DB_URL.replace('applygo_production', 'neondb')}]) {
    setEnv(env); resetDb();
    const res = await mcp.fetch(rpcRequest('tools/list'));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), {error: 'applygo_service_failed'});
    assert.equal(fakeDb.calls.length, 0);
  }
  setEnv({APPLYGO_RUNTIME_MODE: 'frozen'}); resetDb(grantDb);
  assert.equal((await mcp.fetch(rpcRequest('tools/list'))).status, 503);
  assert.equal(fakeDb.calls.length, 0);
  setEnv();
});

test('MCP OAuth metadata and the 401 challenge advertise the Neon URL', async () => {
  setEnv(); resetDb();
  const meta = await (await mcp.fetch(new Request(`${MCP_URL}/.well-known/oauth-authorization-server`))).json();
  assert.equal(meta.issuer, MCP_URL);
  assert.equal(meta.token_endpoint, `${MCP_URL}/oauth/token`);
  const resource = await (await mcp.fetch(new Request(`${MCP_URL}/.well-known/oauth-protected-resource`))).json();
  assert.equal(resource.resource, MCP_URL);
  const denied = await mcp.fetch(new Request(`${MCP_URL}/`, {method: 'POST', body: '{}'}));
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), `Bearer resource_metadata="${MCP_URL}/.well-known/oauth-protected-resource"`);
  // The legacy Supabase path prefix still routes.
  assert.equal((await mcp.fetch(new Request(`${MCP_URL}/functions/v1/applygo-mcp/health`))).status, 200);
});

test('MCP tools/list over an OAuth grant returns exactly the shared tool catalog', async () => {
  setEnv(); resetDb(grantDb);
  const res = await mcp.fetch(rpcRequest('tools/list'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.result.tools, service.tools);
  assert.ok(body.result.tools.some((t) => t.name === 'get_state'));
  const grantQuery = fakeDb.calls.find((c) => c.query.includes('career.mcp_grant'));
  assert.equal(grantQuery.url, DB_URL);
  const init = await (await mcp.fetch(rpcRequest('initialize'))).json();
  assert.equal(init.result.serverInfo.name, 'applygo');
});

test('MCP get_capabilities over OAuth reports Neon and refuses raw SQL tools', async () => {
  setEnv(); resetDb(grantDb);
  const body = await (await mcp.fetch(rpcRequest('tools/call', {name: 'get_capabilities', arguments: {person_id: 'person-a'}}))).json();
  const data = JSON.parse(body.result.content[0].text);
  assert.equal(body.result.isError, false);
  assert.equal(data.backend, 'neon');
  assert.equal(data.raw_sql, false);
  assert.deepEqual(data.tools, service.tools.map((t) => t.name));
  const denied = await (await mcp.fetch(rpcRequest('tools/call', {name: 'execute_sql', arguments: {person_id: 'person-a', query: 'select 1'}}))).json();
  assert.equal(denied.result.isError, true);
});

test('MCP internal tool route needs APPLYGO_INTERNAL_TOKEN and keeps person scope', async () => {
  const internal = (body, token = INTERNAL) => new Request(`${MCP_URL}/internal/github-tool`, {
    method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify(body)});
  const body = {person_id: 'person-a', tool: 'get_capabilities', arguments: {}};
  setEnv(); resetDb(workspaceDb);
  assert.equal((await mcp.fetch(internal(body, 'wrong'))).status, 401);
  assert.equal((await mcp.fetch(internal({...body, arguments: {person_id: 'person-b'}}))).status, 400);
  const ok = await (await mcp.fetch(internal(body))).json();
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.result.person_ids, ['person-a']);
  assert.equal(ok.result.backend, 'neon');
  setEnv({APPLYGO_INTERNAL_TOKEN: ''});
  assert.equal((await mcp.fetch(internal(body, ''))).status, 401);
  setEnv();
});

test('MCP resolve_company_ats dry run on Node: Parallel Search endpoint and key from the environment, nothing written', async () => {
  const company = '00000000-0000-4000-8000-0000000000c1';
  setEnv({APPLYGO_PARALLEL_SEARCH_URL: 'https://search.fixture.example/mcp', APPLYGO_PARALLEL_API_KEY: 'fixture-parallel-key'});
  resetDb((query) => {
    if (query.includes('from career.company c where')) return [{id: company, canonical_name: 'Northwind Robotics', normalized_name: 'northwind robotics', website: 'https://www.northwind.example', watched: true}];
    if (query.includes('from career.company_job_source')) return [];
    return grantDb(query);
  });
  const seen = [];
  globalThis.__applygoFakeNet = (url, init) => {
    if (url === 'https://search.fixture.example/mcp') {
      const body = JSON.parse(init.body);
      seen.push({method: body.method, auth: init.headers.Authorization});
      if (body.method === 'notifications/initialized') return new Response(null, {status: 202});
      const result = body.method === 'initialize' ? {protocolVersion: '2025-06-18'} : {content: [{type: 'text', text: JSON.stringify({results: [{url: 'https://jobs.ashbyhq.com/northwind'}]})}]};
      return Response.json({jsonrpc: '2.0', id: body.id, result});
    }
    if (url.startsWith('https://api.ashbyhq.com/posting-api/job-board/northwind')) return Response.json({jobs: [{id: '1', title: 'Engineer', jobUrl: 'https://jobs.ashbyhq.com/northwind/1', descriptionHtml: 'Apply at northwind.example'}]});
    if (url.startsWith('https://www.northwind.example')) return new Response('<p>hi</p>');
    return null;
  };
  try {
    const body = await (await mcp.fetch(rpcRequest('tools/call', {name: 'resolve_company_ats', arguments: {person_id: 'person-a', request_id: 'neon-dry-1', company_id: company, dry_run: true}}))).json();
    assert.equal(body.result.isError, false, body.result.content[0].text);
    const data = JSON.parse(body.result.content[0].text).result;
    assert.deepEqual([data.verified, data.action, data.provider, data.tenant, data.search_provider], [true, 'would_create', 'ashby', 'northwind', 'parallel']);
    assert.deepEqual(seen.map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/call']);
    assert.ok(seen.every((x) => x.auth === 'Bearer fixture-parallel-key'));
    assert.ok(!fakeDb.calls.some((c) => /insert |update |mcp_operation/.test(c.query)), 'a dry run neither writes nor reads receipts');
    assert.ok(!body.result.content[0].text.includes('fixture-parallel-key'), 'the key never appears in a result');
  } finally { delete globalThis.__applygoFakeNet; setEnv(); }
});

// ---------------- applygo-dashboard-api ----------------
test('dashboard API keeps CORS, device-token boundary and maintenance responses', async () => {
  setEnv(); resetDb();
  const pre = await dashboard.fetch(new Request('https://d.invalid/', {method: 'OPTIONS'}));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  const unpaired = await dashboard.fetch(new Request('https://d.invalid/?view=jobs'));
  assert.equal(unpaired.status, 401);
  assert.deepEqual(await unpaired.json(), {error: 'device_authorization_required'});
  assert.equal((await dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', body: 'x'}))).status, 400);
  assert.equal((await dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', body: '{"action":"job_feedback"}'}))).status, 401);
  assert.equal(fakeDb.calls.length, 0);
  setEnv({APPLYGO_DATABASE_URL: undefined});
  const down = await dashboard.fetch(new Request('https://d.invalid/?view=jobs', {headers: {authorization: 'Bearer device'}}));
  assert.equal(down.status, 503);
  assert.deepEqual(await down.json(), {error: 'maintenance'});
  setEnv();
});

test('dashboard pairing calls the same RPC on the canonical database', async () => {
  setEnv(); resetDb((query) => query.includes('exchange_dashboard_pairing_code') ? [{data: {ok: true, device_id: 'd', person_ids: ['person-a'], pairing_expires_at: null}}] : []);
  const res = await dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', body: JSON.stringify({action: 'pair', code: 'fixture-code'})}));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.device_token, /^[A-Za-z0-9_-]{43}$/);
  const call = fakeDb.calls[0];
  assert.match(call.query, /^select public\.exchange_dashboard_pairing_code\(p_code_hash => \$1,p_device_hash => \$2,p_device_label => \$3,p_metadata => \$4\) as data$/);
  assert.equal(call.url, DB_URL);
});

test('dashboard approval: owner approves, a viewer grant answers 403 owner_required, an inactive grant 401', async () => {
  // Stands in for the approval RPC after migration 029, keyed by the device token's grant.
  const job = '4b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f14';
  const answers = {owner: {ok: true, already: false, decision: 'approve', approved_today: 1, daily_limit: 5}, viewer: {ok: false, error: 'owner_required'}, lapsed: null};
  let grant = 'owner';
  setEnv(); resetDb((query) => query.includes('applygo_dashboard_apply_approval_for_device') ? [{data: answers[grant]}] : []);
  const approve = (token) => dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', headers: {authorization: `Bearer ${token}`},
    body: JSON.stringify({action: 'apply_approval', person_id: 'person-a', job_id: job, decision: 'approve'})}));
  assert.equal((await approve('owner-device')).status, 200);
  grant = 'viewer';
  const viewer = await approve('viewer-device');
  assert.equal(viewer.status, 403);
  const body = await viewer.json();
  assert.equal(body.error, 'owner_required');
  assert.match(body.message, /owner device/);
  grant = 'lapsed';
  const lapsed = await approve('lapsed-device');
  assert.equal(lapsed.status, 401);
  assert.deepEqual(await lapsed.json(), {error: 'device_not_authorized'});
  assert.equal(fakeDb.calls.length, 3);
  for (const call of fakeDb.calls) {
    assert.match(call.query, /^select public\.applygo_dashboard_apply_approval_for_device\(p_device_hash => \$1,p_person_id => \$2,p_job_id => \$3,p_decision => \$4\) as data$/);
    assert.equal(call.url, DB_URL);
  }
});

test('dashboard writes (feedback, Move to Jobs, networking): owner writes, a viewer grant answers 403 owner_required, an inactive grant 401', async () => {
  // Stands in for the three write RPCs after migration 030, keyed by the device token's grant.
  const job = '4b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f14', contact = '1b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f11';
  const answers = {owner: {ok: true, already: false}, viewer: {ok: false, error: 'owner_required'}, lapsed: null};
  let grant = 'owner';
  setEnv(); resetDb((query) => /applygo_dashboard_(job_feedback|promote_job|network_action)_for_device/.test(query) ? [{data: answers[grant]}] : []);
  const bodies = [
    {action: 'job_feedback', person_id: 'person-a', job_id: job, feedback_type: 'pass', reason: 'Too senior'},
    {action: 'near_miss_promote', person_id: 'person-a', job_id: job},
    {action: 'network_mark_invited', person_id: 'person-a', contact_id: contact},
  ];
  const send = (body) => dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', headers: {authorization: 'Bearer device'}, body: JSON.stringify(body)}));
  for (const body of bodies) {
    grant = 'owner';
    assert.equal((await send(body)).status, 200, body.action);
    grant = 'viewer';
    const viewer = await send(body);
    assert.equal(viewer.status, 403, body.action);
    const answer = await viewer.json();
    assert.equal(answer.error, 'owner_required');
    assert.match(answer.message, /owner device/);
    grant = 'lapsed';
    const lapsed = await send(body);
    assert.equal(lapsed.status, 401, body.action);
    assert.deepEqual(await lapsed.json(), {error: 'device_not_authorized'});
  }
  assert.equal(fakeDb.calls.length, 9);
  assert.ok(fakeDb.calls.every((call) => call.url === DB_URL));
  assert.deepEqual([...new Set(fakeDb.calls.map((call) => call.query.match(/public\.(\w+)\(/)[1]))],
    ['applygo_dashboard_job_feedback_for_device', 'applygo_dashboard_promote_job_for_device', 'applygo_dashboard_network_action_for_device']);
});

test('dashboard job tags: the owner adds, edits and removes a tag; a viewer gets 403, an inactive grant 401, the limit 409', async () => {
  // A search profile with one tag of the person's own, and the device's grant keyed by its token.
  let grant = 'owner', policy = {job_tags: [{key: 'agentic', label: 'Agentic', description: 'Builds AI agents.'}]};
  setEnv(); resetDb((query, values) => {
    if (query.includes('from career.dashboard_access a')) return [{owner: grant === 'lapsed' ? null : grant === 'owner'}];
    if (query.includes('for update')) return [{version: 2, ranking_policy: policy}];
    if (query.includes('update career.job_search_profile')) { policy = values[0].json; return [{version: 3}]; }
    if (query.includes('insert into career.strategy_change')) return [{id: 's1', created_at: 'x'}];
    return [];
  });
  const send = (body, token = 'device') => dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', headers: {authorization: `Bearer ${token}`}, body: JSON.stringify({person_id: 'person-a', ...body})}));
  const add = await send({action: 'job_tag_add', label: 'Teaching', description: 'Jobs where teaching or training others is a core part of the role'});
  assert.equal(add.status, 200);
  const added = await add.json();
  assert.deepEqual([added.ok, added.op, added.key, added.job_tags.map((t) => t.key)], [true, 'add', 'teaching', ['remote', 'agentic', 'teaching']]);
  assert.equal(added.job_tags[0].builtin, true);
  assert.ok(fakeDb.calls.some((c) => c.query.includes('insert into career.change_log') && c.values.includes('dashboard job_tag_add')), 'change_log row');
  assert.ok(fakeDb.calls.some((c) => c.query.includes("'owner_job_tags'")), 'strategy_change audit');
  const edit = await send({action: 'job_tag_edit', key: 'teaching', label: 'Teaching', description: 'Teaching, training or enablement is core.'});
  assert.equal(edit.status, 200);
  assert.equal(policy.job_tags[1].description, 'Teaching, training or enablement is core.');
  const removed = await (await send({action: 'job_tag_remove', key: 'teaching'})).json();
  assert.deepEqual(removed.job_tags.map((t) => t.key), ['remote', 'agentic']);
  for (const [body, status, error] of [
    [{action: 'job_tag_add', label: 'Remote', description: 'x'}, 409, 'job_tag_builtin'],
    [{action: 'job_tag_remove', key: 'remote'}, 409, 'job_tag_builtin'],
    [{action: 'job_tag_add', label: 'agentic', description: 'x'}, 409, 'job_tag_exists'],
    [{action: 'job_tag_add', label: 'Teaching', description: ''}, 400, 'job_tag_description_required'],
    [{action: 'job_tag_add', label: 'x'.repeat(25), description: 'x'}, 400, 'job_tag_too_long'],
    [{action: 'job_tag_edit', key: 'gone', label: 'Gone', description: 'x'}, 404, 'job_tag_not_found'],
  ]) {
    const res = await send(body);
    assert.equal(res.status, status, error);
    const answer = await res.json();
    assert.equal(answer.error, error);
    assert.ok(answer.message);
  }
  policy = {job_tags: Array.from({length: 8}, (_, i) => ({key: `t${i}`, label: `T${i}`, description: 'x'}))};
  const full = await send({action: 'job_tag_add', label: 'Teaching', description: 'x'});
  assert.equal(full.status, 409);
  assert.match((await full.json()).message, /8 tags, the most allowed/);
  grant = 'viewer';
  const viewer = await send({action: 'job_tag_add', label: 'Ops', description: 'x'});
  assert.equal(viewer.status, 403);
  assert.match((await viewer.json()).message, /owner device/);
  grant = 'lapsed';
  assert.equal((await send({action: 'job_tag_add', label: 'Ops', description: 'x'})).status, 401);
  assert.equal((await dashboard.fetch(new Request('https://d.invalid/', {method: 'POST', body: JSON.stringify({action: 'job_tag_add', person_id: 'person-a', label: 'Ops', description: 'x'})}))).status, 401, 'no token');
});

// ---------------- applygo-github-relay ----------------
const sign = (claims, audience = 'applygo-ats-sweep') => new SignJWT({
  repository: REPO, repository_id: '100000001', repository_owner: 'your-github-owner', repository_owner_id: '100000002',
  workflow_ref: `${REPO}/.github/workflows/applygo-ats-sweep.yml@refs/heads/main`, event_name: 'schedule', ref: 'refs/heads/main',
  actor: 'fixture', run_id: '1', workflow_sha: 'abc', ...claims,
}).setProtectedHeader({alg: 'RS256', kid: 'fixture'}).setIssuer('https://token.actions.githubusercontent.com')
  .setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(privateKey);
const relayCall = async (token, body) => relay.fetch(new Request('https://r.invalid/', {
  method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify(body)}));
const sweepBody = {op: 'applygo_tool', person_id: 'person-a', tool: 'get_run', arguments: {run_id: 'run-1'}};

test('relay health is unchanged', async () => {
  const body = await (await relay.fetch(new Request('https://r.invalid/?op=health'))).json();
  assert.equal(body.audience, 'applygo-agent-control');
  assert.equal(body.sweep_audience, 'applygo-ats-sweep');
  assert.equal(body.repository, REPO);
});

test('relay trusts only the repository set at deploy time and fails closed without it', async () => {
  upstream.length = 0;
  for (const name of Object.keys(IDENTITY)) {
    setEnv({[name]: undefined});
    const health = await relay.fetch(new Request('https://r.invalid/?op=health'));
    assert.equal(health.status, 503);
    const body = await health.json();
    assert.equal(body.error, 'github_identity_not_configured');
    assert.deepEqual(body.missing, [name]);
    const res = await relayCall(await sign({}), sweepBody);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'github_identity_not_configured');
  }
  // A repository outside the configured owner is a misconfiguration, not a trusted identity.
  setEnv({APPLYGO_GITHUB_REPOSITORY: 'someone-else/ApplyGo'});
  assert.equal((await relayCall(await sign({repository: 'someone-else/ApplyGo', workflow_ref: 'someone-else/ApplyGo/.github/workflows/applygo-ats-sweep.yml@refs/heads/main'}), sweepBody)).status, 503);
  // Another installation's values move the trust with them.
  const other = {APPLYGO_GITHUB_REPOSITORY: 'other-owner/ApplyGo', APPLYGO_GITHUB_REPOSITORY_ID: '200000001', APPLYGO_GITHUB_OWNER: 'other-owner', APPLYGO_GITHUB_OWNER_ID: '200000002'};
  setEnv(other);
  assert.equal((await relayCall(await sign({}), sweepBody)).status, 401);
  const forOther = await sign({repository: 'other-owner/ApplyGo', repository_id: '200000001', repository_owner: 'other-owner', repository_owner_id: '200000002', workflow_ref: 'other-owner/ApplyGo/.github/workflows/applygo-ats-sweep.yml@refs/heads/main'});
  assert.equal((await relayCall(forOther, sweepBody)).status, 200);
  setEnv();
  assert.equal((await relayCall(forOther, sweepBody)).status, 401);
  assert.equal(upstream.length, 1);
});

test('relay accepts a valid sweep OIDC token and forwards to the Neon MCP internal route', async () => {
  upstream.length = 0;
  const res = await relayCall(await sign({}), sweepBody);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.identity.caller, 'ats_sweep');
  assert.deepEqual(body.result, {ok: true, tool: 'get_run', result: {fixture: true}});
  assert.equal(upstream.length, 1);
  assert.equal(upstream[0].init.headers.Authorization, `Bearer ${INTERNAL}`);
  assert.deepEqual(JSON.parse(upstream[0].init.body), {person_id: 'person-a', tool: 'get_run', arguments: {run_id: 'run-1', person_id: 'person-a'}});
});

test('relay keeps the OIDC audience, repository, workflow, event and ref checks', async () => {
  upstream.length = 0;
  const refused = [
    await sign({}, 'some-other-audience'),
    await sign({repository: 'someone/ApplyGo'}),
    await sign({repository_id: '1'}),
    await sign({repository_owner: 'someone'}),
    await sign({repository_owner_id: '1'}),
    await sign({workflow_ref: `${REPO}/.github/workflows/applygo-ats-sweep.yml@refs/heads/feature`}),
    await sign({event_name: 'push'}),
    await sign({ref: 'refs/heads/feature'}),
    await sign({}, 'applygo-agent-control'),
    'not-a-jwt',
  ];
  for (const token of refused) assert.equal((await relayCall(token, sweepBody)).status, 401);
  assert.equal((await relay.fetch(new Request('https://r.invalid/', {method: 'POST', body: '{}'}))).status, 401);
  assert.equal((await relayCall(await sign({}), {...sweepBody, tool: 'record_lead'})).status, 403);
  assert.equal(upstream.length, 0);
});

test('relay mailbox tokens reach applygo_tool; legacy agent-control ops answer 501 on Neon', async () => {
  upstream.length = 0;
  const mailbox = await sign({workflow_ref: `${REPO}/.github/workflows/applygo-agent-control-relay.yml@refs/heads/main`, event_name: 'issues'}, 'applygo-agent-control');
  const ok = await relayCall(mailbox, sweepBody);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).identity.caller, 'control_mailbox');
  const legacy = await relayCall(mailbox, {action: 'enqueue_worker_issue', person_id: 'person-a'});
  assert.equal(legacy.status, 501);
  assert.equal((await legacy.json()).result.error, 'control_surface_not_available');
  assert.equal(upstream.length, 1);
});

// ---------------- career-ats-hydrator ----------------
const trigger = (headers = {'x-neon-trigger-invocation-id': 'inv-1'}) => new Request('https://h.invalid/', {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: '{"data":{"scheduled_at":"2026-10-16T00:00:00Z"}}'});

test('hydrator refuses unauthenticated POSTs and keeps 405 for other methods', async () => {
  setEnv(); resetDb();
  assert.equal((await hydrator.fetch(new Request('https://h.invalid/'))).status, 405);
  assert.equal((await hydrator.fetch(trigger({}))).status, 401);
  assert.equal((await hydrator.fetch(trigger({authorization: 'Bearer wrong'}))).status, 401);
  setEnv({APPLYGO_HYDRATOR_TOKEN: ''});
  assert.equal((await hydrator.fetch(trigger({authorization: 'Bearer '}))).status, 401);
  assert.equal(fakeDb.calls.length, 0);
  setEnv();
});

test('hydrator skips while a recent run is still running', async () => {
  setEnv(); resetDb((query) => query.includes('from career.ats_hydration_run') ? [{running: 1}] : []);
  const res = await hydrator.fetch(trigger());
  assert.deepEqual(await res.json(), {ok: true, skipped: 'run_in_progress', scope: 'database'});
  assert.equal(fakeDb.calls.length, 1);
});

test('a scheduled trigger runs the shared hydration handler on the canonical database', async () => {
  setEnv(); resetDb((query) => {
    if (query.includes('from career.ats_hydration_run')) return [{running: 0}];
    if (query.includes('career_ats_start_run')) return [{data: 'run-1'}];
    if (query.includes('career_ats_active_sources')) return [];
    return [{data: null}];
  });
  const res = await hydrator.fetch(trigger());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {ok: true, run_id: 'run-1', status: 'completed', sources: 0, success: 0, errors: 0, postings: 0, persistence_mode: 'chunked', transient_retry: 1});
  assert.ok(fakeDb.calls.some((c) => c.query.startsWith('select public.career_ats_finish_run(')));
  assert.ok(fakeDb.calls.every((c) => c.url === DB_URL));
  // An operator token is accepted too.
  resetDb((query) => query.includes('from career.ats_hydration_run') ? [{running: 1}] : []);
  assert.equal((await (await hydrator.fetch(trigger({authorization: 'Bearer fixture-hydrator-token'}))).json()).skipped, 'run_in_progress');
});

test('hydrator answers 503 without hydrating when the database is not configured', async () => {
  setEnv({APPLYGO_DATABASE_URL: undefined}); resetDb();
  const res = await hydrator.fetch(trigger());
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), {error: 'applygo_runtime_misconfigured'});
  assert.equal(fakeDb.calls.length, 0);
  setEnv();
});

test('every npm: specifier in the shared sources matches neon/package.json', async () => {
  // buildFunction refuses mismatched pins; reaching here for all four slugs proves the pins agree.
  assert.deepEqual(Object.keys(files).sort(), ['applygomcp', 'atshydrator', 'dashboardapi', 'githubrelay']);
  for (const slug of Object.keys(FUNCTIONS)) assert.match(slug, /^[a-z0-9]{1,20}$/);
});

// ---------------- deploy helpers ----------------
test('deploy order, per-function environment and connection normalization', async () => {
  const deploy = await import('./deploy.mjs');
  assert.deepEqual(deploy.selectFunctions('all'), ['applygomcp', 'dashboardapi', 'atshydrator', 'githubrelay']);
  assert.deepEqual(deploy.selectFunctions('githubrelay,applygomcp'), ['applygomcp', 'githubrelay']);
  assert.deepEqual(deploy.selectFunctions('none'), []);
  assert.throws(() => deploy.selectFunctions('applygo-mcp'), /unknown function/);
  const normalized = deploy.normalizeDatabaseUrl('postgresql://u:p@ep-x-pooler.c-1.region.aws.neon.tech/applygo_production?sslmode=require&channel_binding=require');
  assert.equal(normalized, 'postgresql://u:p@ep-x-pooler.c-1.region.aws.neon.tech/applygo_production?sslmode=require');
  const context = {databaseUrl: DB_URL, databaseName: 'applygo_production', runtimeMode: 'neon', internalToken: 't', hydratorToken: '', mcpUrl: MCP_URL};
  assert.throws(() => deploy.environmentFor('githubrelay', context), /githubrelay needs APPLYGO_GITHUB_REPOSITORY, APPLYGO_GITHUB_REPOSITORY_ID, APPLYGO_GITHUB_OWNER, APPLYGO_GITHUB_OWNER_ID/);
  assert.deepEqual(deploy.environmentFor('githubrelay', {...context, github: IDENTITY}), {APPLYGO_INTERNAL_TOKEN: 't', APPLYGO_MCP_INTERNAL_URL: `${MCP_URL}/internal/github-tool`, ...IDENTITY});
  assert.deepEqual(deploy.githubIdentity({...IDENTITY, UNRELATED: 'x'}), IDENTITY);
  assert.throws(() => deploy.githubIdentity({...IDENTITY, APPLYGO_GITHUB_OWNER_ID: ''}), /needs APPLYGO_GITHUB_OWNER_ID/);
  assert.throws(() => deploy.githubIdentity({...IDENTITY, APPLYGO_GITHUB_REPOSITORY_ID: 'abc'}), /numeric ID/);
  assert.throws(() => deploy.githubIdentity({...IDENTITY, APPLYGO_GITHUB_OWNER: 'someone-else'}), /must start with APPLYGO_GITHUB_OWNER/);
  assert.throws(() => deploy.githubIdentity({...IDENTITY, APPLYGO_GITHUB_REPOSITORY: 'ApplyGo'}), /owner\/name/);
  for (const slug of ['applygomcp', 'dashboardapi', 'atshydrator']) assert.equal('APPLYGO_GITHUB_REPOSITORY' in deploy.environmentFor(slug, {...context, github: IDENTITY}), false);
  assert.equal(deploy.environmentFor('applygomcp', context).APPLYGO_PUBLIC_MCP_URL, MCP_URL);
  assert.equal('APPLYGO_PARALLEL_API_KEY' in deploy.environmentFor('applygomcp', context), false);
  const parallel = deploy.environmentFor('applygomcp', {...context, parallelSearchUrl: 'https://search.example/mcp', parallelApiKey: 'pk'});
  assert.deepEqual([parallel.APPLYGO_PARALLEL_SEARCH_URL, parallel.APPLYGO_PARALLEL_API_KEY], ['https://search.example/mcp', 'pk']);
  assert.equal('APPLYGO_PARALLEL_API_KEY' in deploy.environmentFor('dashboardapi', {...context, parallelApiKey: 'pk'}), false);
  assert.equal(deploy.environmentFor('dashboardapi', context).APPLYGO_DATABASE_URL, DB_URL);
  assert.equal('APPLYGO_HYDRATOR_TOKEN' in deploy.environmentFor('atshydrator', context), false);
  assert.equal(deploy.baseUrl('https://br-x-applygomcp.compute.c.neon.tech/'), 'https://br-x-applygomcp.compute.c.neon.tech');
  assert.equal(deploy.deriveInternalToken('k', 'p', 'b'), deploy.deriveInternalToken('k', 'p', 'b'));
  assert.notEqual(deploy.deriveInternalToken('k', 'p', 'b'), deploy.deriveInternalToken('k2', 'p', 'b'));
  assert.equal(deploy.TRIGGER_CRON, '17 * * * *');
});
