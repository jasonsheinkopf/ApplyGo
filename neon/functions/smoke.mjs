// Harmless post-deploy checks for the ApplyGo Neon Functions. Reads only: no tool writes,
// no hydration run, no dashboard pairing. Prints statuses and counts, never response data or the person.
//
//   node neon/functions/smoke.mjs --result neon/.functions/deploy-result.json [--person <person_id>]
//
// Without --person the person reads use the installation's default person (career.default_person_id(),
// read through the MCP function's internal sweep_plan route); with none set they are skipped.
//
// Needs NEON_API_KEY (to re-derive the relay->MCP token, or APPLYGO_NEON_INTERNAL_TOKEN) and,
// inside GitHub Actions, id-token: write for the relay's OIDC rejection check.
import {readFileSync, appendFileSync} from 'node:fs';
import {deriveInternalToken} from './deploy.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const result = JSON.parse(readFileSync(arg('--result', 'neon/.functions/deploy-result.json'), 'utf8'));
// A comma-separated list uses its first person.
let person = String(arg('--person', '') || '').split(',')[0].trim();
const mask = (id) => { if (id && process.env.GITHUB_ACTIONS === 'true') console.log(`::add-mask::${id}`); };
// Logs and the run summary are public on a public fork: the person is never printed (masked too).
mask(person);
const url = (slug) => result.functions[slug]?.url;
const checks = [];
// A new deployment can take a short while to replace warm isolates, so each check retries
// for about a minute before it counts as failed.
const check = async (name, fn) => {
  let last;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try { checks.push({name, ok: true, detail: await fn()}); return; }
    catch (e) { last = e; if (attempt < 6) await new Promise((r) => setTimeout(r, 10_000)); }
  }
  checks.push({name, ok: false, detail: String(last?.message || last).slice(0, 200)});
};
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const call = (target, init = {}) => fetch(target, {...init, signal: AbortSignal.timeout(60_000)});

if (url('applygomcp')) {
  const mcp = url('applygomcp');
  await check('applygomcp GET /health', async () => {
    const r = await call(`${mcp}/health`); const b = await r.json();
    expect(r.status === 200 && b.backend === 'neon', `status ${r.status}, backend ${b.backend}`);
    return `200 backend=${b.backend}`;
  });
  await check('applygomcp OAuth metadata names the Neon URL', async () => {
    const r = await call(`${mcp}/.well-known/oauth-protected-resource`); const b = await r.json();
    expect(r.status === 200 && b.resource === mcp, `status ${r.status}, resource ${b.resource}`);
    return '200 resource matches';
  });
  await check('applygomcp tools/list without a grant is refused', async () => {
    const r = await call(`${mcp}/`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})});
    expect(r.status === 401 && (r.headers.get('www-authenticate') || '').includes(mcp), `status ${r.status}`);
    return '401 with Neon resource_metadata';
  });
  const token = process.env.APPLYGO_NEON_INTERNAL_TOKEN || deriveInternalToken(process.env.NEON_API_KEY, result.project, result.branch_id);
  if (!person) {
    await check('applygomcp sweep plan (default person and sweep policy from the database)', async () => {
      const r = await call(`${mcp}/internal/github-tool`, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify({op: 'sweep_plan'})});
      const b = await r.json();
      expect(r.status === 200 && b.ok === true && b.result?.sweep_policy, `status ${r.status}, error ${b.error || '-'}`);
      person = typeof b.result.default_person_id === 'string' ? b.result.default_person_id : '';
      mask(person);
      return `200 people_swept=${b.result.person_ids.length} default_person=${person ? 'set' : 'none (person reads skipped)'}`;
    });
  }
  if (person) {
    const tool = async (name) => {
      const r = await call(`${mcp}/internal/github-tool`, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify({person_id: person, tool: name, arguments: {}})});
      const b = await r.json();
      expect(r.status === 200 && b.ok === true, `status ${r.status}, error ${b.error || '-'}`);
      return b.result;
    };
    await check('applygomcp get_capabilities (tool catalog) for the smoke person', async () => {
      const c = await tool('get_capabilities');
      expect(c.backend === 'neon' && c.raw_sql === false, `backend ${c.backend}`);
      return `backend=neon tools=${c.tools.length}`;
    });
    await check('applygomcp get_state for the smoke person', async () => {
      const s = await tool('get_state');
      return `ok keys=${Object.keys(s || {}).length}`;
    });
  }
}

if (url('dashboardapi')) {
  const d = url('dashboardapi');
  await check('dashboardapi OPTIONS', async () => { const r = await call(d, {method: 'OPTIONS'}); expect(r.status === 204, `status ${r.status}`); return '204'; });
  await check('dashboardapi GET without device token', async () => {
    const r = await call(`${d}/?view=jobs`); const b = await r.json();
    expect(r.status === 401 && b.error === 'device_authorization_required', `status ${r.status} ${b.error}`);
    return '401 device_authorization_required';
  });
  await check('dashboardapi GET with an unknown device token (database read path)', async () => {
    const r = await call(`${d}/?view=jobs`, {headers: {authorization: 'Bearer applygo-smoke-unknown-device'}}); const b = await r.json();
    expect(r.status === 401 && b.error === 'device_not_authorized', `status ${r.status} ${b.error}`);
    return '401 device_not_authorized';
  });
}

if (url('githubrelay')) {
  const relay = url('githubrelay');
  await check('githubrelay health', async () => {
    const r = await call(`${relay}/?op=health`); const b = await r.json();
    expect(r.status === 200 && b.audience === 'applygo-agent-control' && b.sweep_audience === 'applygo-ats-sweep', `status ${r.status} ${b.error || ''}`);
    const repository = process.env.APPLYGO_GITHUB_REPOSITORY;
    expect(!repository || b.repository === repository, 'trusts a different repository than this workflow');
    return repository ? '200 audiences unchanged, trusts this repository' : '200 audiences unchanged';
  });
  await check('githubrelay refuses a POST without OIDC', async () => {
    const r = await call(relay, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
    expect(r.status === 401, `status ${r.status}`); return '401';
  });
  const {ACTIONS_ID_TOKEN_REQUEST_URL: tokenUrl, ACTIONS_ID_TOKEN_REQUEST_TOKEN: tokenAuth} = process.env;
  if (tokenUrl && tokenAuth) {
    await check('githubrelay dry run: a real GitHub OIDC token from this workflow is verified and refused (wrong workflow)', async () => {
      const u = new URL(tokenUrl); u.searchParams.set('audience', 'applygo-ats-sweep');
      const oidc = (await (await call(u, {headers: {authorization: `bearer ${tokenAuth}`}})).json()).value;
      const r = await call(relay, {method: 'POST', headers: {authorization: `Bearer ${oidc}`, 'content-type': 'application/json'}, body: JSON.stringify({op: 'applygo_tool', person_id: person || 'none', tool: 'get_run', arguments: {}})});
      expect(r.status === 401, `status ${r.status}`); return '401 (only the sweep workflow on main is accepted)';
    });
  }
}

if (url('atshydrator')) {
  const h = url('atshydrator');
  await check('atshydrator GET', async () => { const r = await call(h); expect(r.status === 405, `status ${r.status}`); return '405'; });
  await check('atshydrator POST without trigger header or token', async () => {
    const r = await call(h, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
    expect(r.status === 401, `status ${r.status}`); return '401 (no hydration run)';
  });
}

for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Smoke checks', '', '| Check | Result |', '|---|---|', ...checks.map((c) => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'}: ${c.detail} |`), ''].join('\n'));
if (!checks.length || checks.some((c) => !c.ok)) process.exit(1);
