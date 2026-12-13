import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, statSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  main, branchName, normalizeUri, parseArgs, maskCommands, neonApi, resolveBranch, databaseOwner,
  waitForOperations, StepError, BACKUP_PREFIX, REHEARSAL_PREFIX,
} from './neon-owner-url.mjs';

// Fictional project, branches and credentials only.
const PROJECT = 'proj-fictional-1';
const MAIN = {id: 'br-main-0001', name: 'main'};
const OTHER = {id: 'br-alex-0002', name: 'main-old'};
const PASSWORD = 'Pw-fictional-0123456789abcdef';
const SOURCE_URI = `postgresql://owner_alex:${PASSWORD}@ep-quiet-lake-0001.region-1.aws.neon.tech/applygo_production?sslmode=require&channel_binding=require`;
const REHEARSAL_URI = `postgresql://owner_alex:${PASSWORD}@ep-rehearsal-0003.region-1.aws.neon.tech/applygo_production?sslmode=require&channel_binding=require`;
const NOW = new Date('2026-03-04T05:06:07.890Z');

const json = (status, body) => ({ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body))});

// A fake Neon API v2. `over` replaces single routes; every call is recorded.
function fakeNeon(over = {}) {
  const calls = [];
  const opPolls = new Map();
  const routes = {
    listProjects: () => json(200, {projects: [{id: PROJECT}]}),
    listBranches: (u) => json(200, {branches: [OTHER, MAIN].filter((b) => b.name.includes(u.searchParams.get('search') || '')), pagination: {}}),
    getDatabase: () => json(200, {database: {id: 1, branch_id: MAIN.id, name: 'applygo_production', owner_name: 'owner_alex'}}),
    connectionUri: (u) => json(200, {uri: u.searchParams.get('branch_id') === MAIN.id ? SOURCE_URI : REHEARSAL_URI}),
    createBranch: (u, body) => json(201, {
      branch: {id: body.endpoints ? 'br-rehearsal-0003' : 'br-backup-0004', name: body.branch.name, parent_id: body.branch.parent_id},
      endpoints: body.endpoints ? [{id: 'ep-rehearsal-0003', type: 'read_write', host: 'ep-rehearsal-0003.region-1.aws.neon.tech'}] : [],
      operations: body.endpoints
        ? [{id: 'op-branch', action: 'create_branch', status: 'running'}, {id: 'op-compute', action: 'start_compute', status: 'scheduling'}]
        : [{id: 'op-backup', action: 'create_branch', status: 'finished'}],
    }),
    getOperation: (u, body, id) => {
      const n = (opPolls.get(id) || 0) + 1; opPolls.set(id, n);
      return json(200, {operation: {id, status: n >= 2 ? 'finished' : 'running'}});
    },
    ...over,
  };
  async function fetchImpl(url, init) {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({method: init.method, path: u.pathname.replace('/api/v2', ''), query: Object.fromEntries(u.searchParams), body, auth: init.headers.authorization});
    const p = u.pathname.replace('/api/v2', '');
    let m;
    if (init.method === 'GET' && p === '/projects') return routes.listProjects(u);
    if (init.method === 'GET' && p === `/projects/${PROJECT}/branches`) return routes.listBranches(u);
    if (init.method === 'POST' && p === `/projects/${PROJECT}/branches`) return routes.createBranch(u, body);
    if (init.method === 'GET' && (m = p.match(/^\/projects\/[^/]+\/branches\/([^/]+)\/databases\/([^/]+)$/))) return routes.getDatabase(u, body, m[1], m[2]);
    if (init.method === 'GET' && p === `/projects/${PROJECT}/connection_uri`) return routes.connectionUri(u);
    if (init.method === 'GET' && (m = p.match(/^\/projects\/[^/]+\/operations\/([^/]+)$/))) return routes.getOperation(u, body, m[1]);
    return json(404, {message: 'not found'});
  }
  return {calls, fetchImpl};
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'neon-owner-url-test-'));
  const githubEnv = join(dir, 'env'), githubOutput = join(dir, 'output');
  writeFileSync(githubEnv, ''); writeFileSync(githubOutput, '');
  return {dir, githubEnv, githubOutput, cleanup: () => rmSync(dir, {recursive: true, force: true})};
}

async function run({argv = ['--github-env'], over, envExtra = {}, actions = true} = {}) {
  const box = sandbox();
  const neon = fakeNeon(over);
  const out = [];
  const env = {NEON_API_KEY: 'key-fictional', NEON_PROJECT_ID: PROJECT, NEON_BRANCH: 'main', APPLYGO_MIGRATION_TARGET_DATABASE: 'applygo_production',
    GITHUB_ENV: box.githubEnv, GITHUB_OUTPUT: box.githubOutput, GITHUB_RUN_ID: '4242', ...(actions ? {GITHUB_ACTIONS: 'true'} : {}), ...envExtra};
  let result, error;
  try {
    result = await main({argv, env, fetchImpl: neon.fetchImpl, sleep: async () => {}, now: NOW, stdout: (s) => out.push(s), wait: {intervalMs: 0}});
  } catch (e) { error = e; }
  const files = {env: readFileSync(box.githubEnv, 'utf8'), output: readFileSync(box.githubOutput, 'utf8')};
  box.cleanup();
  return {result, error, out, files, calls: neon.calls};
}

const secretsIn = (text) => [SOURCE_URI, REHEARSAL_URI, PASSWORD, normalizeUri(SOURCE_URI), normalizeUri(REHEARSAL_URI)].filter((s) => text.includes(s));

test('resolves the branch by name, reads the owner role and asks for a direct connection', async () => {
  const {result, error, calls, files} = await run();
  assert.equal(error, undefined);
  assert.deepEqual(result.branch, MAIN);
  const db = calls.find((c) => c.path.includes('/databases/'));
  assert.equal(db.path, `/projects/${PROJECT}/branches/${MAIN.id}/databases/applygo_production`);
  const uri = calls.find((c) => c.path.endsWith('/connection_uri'));
  assert.deepEqual(uri.query, {branch_id: MAIN.id, database_name: 'applygo_production', role_name: 'owner_alex', pooled: 'false'});
  assert.equal(calls.every((c) => c.auth === 'Bearer key-fictional'), true);
  assert.equal(calls.some((c) => c.method === 'POST'), false, 'a plain run creates no branch');
  // channel_binding is dropped for postgres.js; sslmode stays.
  assert.equal(files.env, `APPLYGO_MIGRATION_TARGET_URL=${normalizeUri(SOURCE_URI)}\n`);
  assert.doesNotMatch(files.env, /channel_binding/);
  assert.match(files.output, /^target_branch=main$/m);
  assert.match(files.output, /^target_branch_id=br-main-0001$/m);
});

test('the URI appears in stdout only inside ::add-mask:: commands, and never without Actions', async () => {
  const inActions = await run();
  const leaked = inActions.out.filter((l) => secretsIn(l).length && !l.startsWith('::add-mask::'));
  assert.deepEqual(leaked, []);
  assert.ok(inActions.out.includes(`::add-mask::${normalizeUri(SOURCE_URI)}`));
  assert.ok(inActions.out.includes(`::add-mask::${PASSWORD}`));
  // Mask commands come before anything else could use the value.
  assert.ok(inActions.out.findIndex((l) => l.startsWith('::add-mask::')) < inActions.out.findIndex((l) => l.includes('is set for the next steps')));

  const box = sandbox();
  const file = join(box.dir, 'target-url');
  const local = await run({argv: ['--out', file], actions: false, envExtra: {GITHUB_ENV: '', GITHUB_OUTPUT: ''}});
  assert.equal(local.error, undefined);
  assert.deepEqual(local.out.filter((l) => secretsIn(l).length), []);
  box.cleanup();
  assert.deepEqual(maskCommands(SOURCE_URI, {actions: false}), []);
});

test('--out writes the URI to a private file only', async () => {
  const box = sandbox();
  const file = join(box.dir, 'target-url');
  const neon = fakeNeon();
  const out = [];
  await main({argv: ['--out', file], env: {NEON_API_KEY: 'k', NEON_PROJECT_ID: PROJECT}, fetchImpl: neon.fetchImpl, sleep: async () => {}, now: NOW, stdout: (s) => out.push(s)});
  assert.equal(readFileSync(file, 'utf8'), normalizeUri(SOURCE_URI) + '\n');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(out.filter((l) => secretsIn(l).length), []);
  box.cleanup();
});

test('a missing branch fails at "resolve branch" and creates nothing', async () => {
  const {error, calls, out, files} = await run({envExtra: {NEON_BRANCH: 'does-not-exist'}, argv: ['--github-env', '--backup-branch']});
  assert.ok(error instanceof StepError);
  assert.equal(error.step, 'resolve branch');
  assert.equal(calls.some((c) => c.method === 'POST'), false);
  assert.equal(files.env, '');
  assert.deepEqual(out.filter((l) => secretsIn(l).length), []);
});

test('the branch match is exact, not the first search hit, and follows pagination', async () => {
  let page = 0;
  const request = neonApi('k', {fetchImpl: fakeNeon({
    listBranches: (u) => (page++ === 0
      ? json(200, {branches: [OTHER], pagination: {next: 'cursor-2'}})
      : (assert.equal(u.searchParams.get('cursor'), 'cursor-2'), json(200, {branches: [MAIN], pagination: {}}))),
  }).fetchImpl, sleep: async () => {}});
  assert.deepEqual(await resolveBranch(request, PROJECT, 'main'), MAIN);
});

test('a missing database fails at "read database owner" with HTTP 404 and creates nothing', async () => {
  const {error, calls, files} = await run({argv: ['--github-env', '--rehearsal'], over: {getDatabase: () => json(404, {message: 'database not found'})}});
  assert.equal(error.step, 'read database owner');
  assert.equal(error.status, 404);
  assert.equal(calls.some((c) => c.method === 'POST'), false, 'checked before any branch is created');
  assert.equal(files.env, '');
});

test('a database without owner_name is refused', async () => {
  const request = neonApi('k', {fetchImpl: fakeNeon({getDatabase: () => json(200, {database: {name: 'applygo_production'}})}).fetchImpl});
  await assert.rejects(databaseOwner(request, PROJECT, MAIN.id, 'applygo_production'), (e) => e.step === 'read database owner');
});

test('errors name the step and HTTP status only, never the response body or the URI', async () => {
  const body = {message: `boom ${SOURCE_URI}`};
  for (const over of [{connectionUri: () => json(403, body)}, {listBranches: () => json(401, body)}, {createBranch: () => json(409, body)}]) {
    const {error, out} = await run({argv: ['--github-env', '--backup-branch'], over});
    assert.ok(error instanceof StepError);
    assert.match(error.message, /^[A-Za-z ]+: Neon API returned HTTP \d{3}$/);
    assert.deepEqual(secretsIn(error.message), []);
    assert.deepEqual(out.filter((l) => secretsIn(l).length), []);
  }
  const thrown = await run({over: {connectionUri: () => { throw new Error(`connect failed ${SOURCE_URI}`); }}});
  assert.equal(thrown.error.message, 'get connection URI: request to the Neon API failed');
});

test('reads retry on 5xx and 429; a branch create is sent once', async () => {
  let n = 0;
  const ok = await run({over: {listBranches: () => (++n < 3 ? json(n === 1 ? 503 : 429) : json(200, {branches: [MAIN]}))}});
  assert.equal(ok.error, undefined);
  assert.equal(n, 3);
  let posts = 0;
  const failed = await run({argv: ['--github-env', '--backup-branch'], over: {createBranch: () => (posts++, json(503))}});
  assert.equal(failed.error.step, 'create backup branch');
  assert.equal(posts, 1);
});

test('a pooled or mismatched URI from Neon is refused without being shown', async () => {
  const pooled = SOURCE_URI.replace('ep-quiet-lake-0001.', 'ep-quiet-lake-0001-pooler.');
  const a = await run({over: {connectionUri: () => json(200, {uri: pooled})}});
  assert.equal(a.error.step, 'get connection URI');
  assert.ok(!a.error.message.includes(PASSWORD));
  const b = await run({over: {connectionUri: () => json(200, {uri: SOURCE_URI.replace('/applygo_production', '/other_db')})}});
  assert.equal(b.error.step, 'get connection URI');
  assert.equal(a.files.env + b.files.env, '');
});

test('backup naming uses the UTC time and the run id', () => {
  assert.equal(branchName(BACKUP_PREFIX, {now: NOW, runId: '4242'}), 'pre-upgrade-20260304T050607Z-run4242');
  assert.equal(branchName(BACKUP_PREFIX, {now: NOW}), 'pre-upgrade-20260304T050607Z');
  assert.equal(branchName(BACKUP_PREFIX, {now: NOW, runId: 'x; rm'}), 'pre-upgrade-20260304T050607Z');
  assert.equal(branchName(REHEARSAL_PREFIX, {now: NOW, runId: '7'}), 'upgrade-rehearsal-20260304T050607Z-run7');
});

test('--backup-branch creates a branch with no compute from the target branch, prints it, and connects to the target', async () => {
  const {result, error, calls, out, files} = await run({argv: ['--github-env', '--backup-branch']});
  assert.equal(error, undefined);
  const post = calls.find((c) => c.method === 'POST');
  assert.deepEqual(post.body, {branch: {parent_id: MAIN.id, name: 'pre-upgrade-20260304T050607Z-run4242'}});
  assert.equal(post.body.endpoints, undefined);
  assert.deepEqual({name: result.backup.name, id: result.backup.id}, {name: 'pre-upgrade-20260304T050607Z-run4242', id: 'br-backup-0004'});
  assert.ok(out.some((l) => l.includes('backup branch: pre-upgrade-20260304T050607Z-run4242 (br-backup-0004)')));
  assert.match(files.output, /^backup_branch=pre-upgrade-20260304T050607Z-run4242$/m);
  assert.match(files.output, /^backup_branch_id=br-backup-0004$/m);
  assert.equal(calls.find((c) => c.path.endsWith('/connection_uri')).query.branch_id, MAIN.id);
  // The owner role is read before the backup is created.
  assert.ok(calls.findIndex((c) => c.path.includes('/databases/')) < calls.findIndex((c) => c.method === 'POST'));
});

test('--rehearsal creates a branch with a read_write compute, waits for it, and connects to it, not the target', async () => {
  const {result, error, calls, out, files} = await run({argv: ['--github-env', '--rehearsal']});
  assert.equal(error, undefined);
  const posts = calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 1, 'no backup branch in rehearsal mode');
  assert.deepEqual(posts[0].body, {branch: {parent_id: MAIN.id, name: 'upgrade-rehearsal-20260304T050607Z-run4242'}, endpoints: [{type: 'read_write'}]});
  // Both operations are polled until finished, and only then is the URI requested.
  const ops = calls.filter((c) => c.path.includes('/operations/'));
  assert.deepEqual([...new Set(ops.map((c) => c.path.split('/').pop()))].sort(), ['op-branch', 'op-compute']);
  const uriIndex = calls.findIndex((c) => c.path.endsWith('/connection_uri'));
  assert.ok(calls.findLastIndex((c) => c.path.includes('/operations/')) < uriIndex);
  assert.deepEqual(calls[uriIndex].query, {branch_id: 'br-rehearsal-0003', endpoint_id: 'ep-rehearsal-0003', database_name: 'applygo_production', role_name: 'owner_alex', pooled: 'false'});
  assert.equal(result.uri, normalizeUri(REHEARSAL_URI));
  assert.equal(files.env, `APPLYGO_MIGRATION_TARGET_URL=${normalizeUri(REHEARSAL_URI)}\n`);
  assert.ok(out.some((l) => l.includes('rehearsal branch: upgrade-rehearsal-20260304T050607Z-run4242 (br-rehearsal-0003)')));
  assert.match(files.output, /^rehearsal_branch=upgrade-rehearsal-20260304T050607Z-run4242$/m);
  assert.match(files.output, /^rehearsal_branch_id=br-rehearsal-0003$/m);
  assert.doesNotMatch(files.output, /^backup_branch=/m);
  assert.deepEqual(out.filter((l) => secretsIn(l).length && !l.startsWith('::add-mask::')), []);
});

test('a rehearsal branch whose operation fails, or never finishes, stops before connecting but is still reported', async () => {
  const failed = await run({argv: ['--github-env', '--rehearsal'], over: {getOperation: (u, b, id) => json(200, {operation: {id, status: 'failed'}})}});
  assert.equal(failed.error.step, 'wait for branch');
  assert.equal(failed.calls.some((c) => c.path.endsWith('/connection_uri')), false);
  assert.match(failed.files.output, /^rehearsal_branch_id=br-rehearsal-0003$/m);
  assert.equal(failed.files.env, '');

  let t = 0;
  const request = neonApi('k', {fetchImpl: fakeNeon({getOperation: (u, b, id) => json(200, {operation: {id, status: 'running'}})}).fetchImpl});
  await assert.rejects(
    waitForOperations(request, PROJECT, [{id: 'op-x', status: 'running'}], {timeoutMs: 1000, intervalMs: 300, sleep: async (ms) => { t += ms; }, clock: () => t}),
    (e) => e.step === 'wait for branch' && /within 1 s/.test(e.message));
});

test('operations already finished at create are not polled', async () => {
  const neon = fakeNeon();
  await waitForOperations(neonApi('k', {fetchImpl: neon.fetchImpl}), PROJECT, [{id: 'op-1', status: 'finished'}, {id: 'op-2', status: 'skipped'}]);
  assert.equal(neon.calls.length, 0);
});

test('options: exactly one destination, and backup and rehearsal never together', () => {
  assert.deepEqual(parseArgs(['--github-env', '--rehearsal']), {githubEnv: true, out: '', backup: false, rehearsal: true});
  assert.throws(() => parseArgs([]), StepError);
  assert.throws(() => parseArgs(['--github-env', '--out', 'f']), StepError);
  assert.throws(() => parseArgs(['--github-env', '--backup-branch', '--rehearsal']), StepError);
  assert.throws(() => parseArgs(['--github-env', '--role', 'x']), StepError);
});

test('an empty NEON_PROJECT_ID uses the only project the key can see', async () => {
  const one = await run({envExtra: {NEON_PROJECT_ID: ''}});
  assert.equal(one.error, undefined);
  assert.equal(one.calls[0].path, '/projects');
  assert.equal(one.result.project, PROJECT);
  const two = await run({envExtra: {NEON_PROJECT_ID: ''}, over: {listProjects: () => json(200, {projects: [{id: 'a'}, {id: 'b'}]})}});
  assert.equal(two.error.step, 'resolve project');
});
