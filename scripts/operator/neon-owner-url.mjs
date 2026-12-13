#!/usr/bin/env node
// Owner connection for `node neon/migrate.mjs upgrade`, resolved through the Neon API v2.
// Run by .github/workflows/neon-upgrade.yml; see docs/development/schema-evolution.md#from-github-actions.
//
//   node scripts/operator/neon-owner-url.mjs (--github-env | --out <file>) [--backup-branch | --rehearsal]
//
// Environment:
//   NEON_API_KEY                        required, never printed
//   NEON_PROJECT_ID                     Neon project; when empty, the only project the key can see
//   NEON_BRANCH                         branch name, default main
//   APPLYGO_MIGRATION_TARGET_DATABASE   database name, default applygo_production
//   GITHUB_RUN_ID                       optional; added to the name of a branch this creates
//
// Steps: find the branch by name, read the database's owner role (so no role name is configured),
// then ask Neon for that role's direct (non-pooled) connection URI.
//   --backup-branch  first creates `pre-upgrade-<UTC timestamp>[-run<id>]` from the branch, with no
//                    compute: the rollback point. Prints its name and id.
//   --rehearsal      creates `upgrade-rehearsal-<UTC timestamp>[-run<id>]` from the branch WITH a
//                    read_write compute, waits for Neon to finish creating it, and returns the URI for
//                    that new branch instead, so the configured branch is left untouched.
//
// The URI goes only to $GITHUB_ENV as APPLYGO_MIGRATION_TARGET_URL (after `::add-mask::` for it and
// its password) or to a 0600 file. It is never printed and never part of an error: errors name the
// step and the HTTP status only. Branch names and ids also go to $GITHUB_OUTPUT when it is set
// (target_branch, backup_branch, rehearsal_branch, each with a matching *_id), as each is known.
import {appendFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';

export const API = 'https://console.neon.tech/api/v2';
export const BACKUP_PREFIX = 'pre-upgrade';
export const REHEARSAL_PREFIX = 'upgrade-rehearsal';
// Neon operation states. A branch is ready once every operation its creation started is done.
const DONE = new Set(['finished', 'skipped']);
const FAILED = new Set(['failed', 'error', 'cancelling', 'cancelled']);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class StepError extends Error {
  constructor(step, detail, status) {
    super(`${step}: ${detail}`);
    this.step = step;
    if (status !== undefined) this.status = status;
  }
}

// A minimal Neon API client. Reads retry on 429 and 5xx; a create is sent once, so a retry can
// never make a second branch. Response bodies are never copied into errors.
export function neonApi(key, {fetchImpl = globalThis.fetch, sleep = defaultSleep, base = API} = {}) {
  return async function request(step, method, path, {body, allow = []} = {}) {
    for (let attempt = 1; ; attempt++) {
      const headers = {authorization: `Bearer ${key}`, accept: 'application/json'};
      if (body) headers['content-type'] = 'application/json';
      let res;
      try {
        res = await fetchImpl(base + path, {method, headers, body: body ? JSON.stringify(body) : undefined});
      } catch {
        throw new StepError(step, 'request to the Neon API failed');
      }
      if (res.ok || allow.includes(res.status)) {
        let data = null;
        try { const text = await res.text(); data = text ? JSON.parse(text) : null; }
        catch { throw new StepError(step, `unreadable Neon API response (HTTP ${res.status})`, res.status); }
        return {status: res.status, data};
      }
      if (method === 'GET' && attempt < 4 && (res.status === 429 || res.status >= 500)) { await sleep(2000 * attempt); continue; }
      throw new StepError(step, `Neon API returned HTTP ${res.status}`, res.status);
    }
  };
}

export async function resolveProject(request, configured) {
  if (configured) return configured;
  const {data} = await request('resolve project', 'GET', '/projects?limit=10');
  if (data?.projects?.length !== 1) throw new StepError('resolve project', 'NEON_PROJECT_ID is not set and the API key does not see exactly one project');
  return data.projects[0].id;
}

// GET /projects/{project}/branches, narrowed with `search` and matched exactly by name.
export async function resolveBranch(request, project, name) {
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({search: name});
    if (cursor) q.set('cursor', cursor);
    const {data} = await request('resolve branch', 'GET', `/projects/${encodeURIComponent(project)}/branches?${q}`);
    const branch = (data?.branches || []).find((b) => b.name === name);
    if (branch) return {id: branch.id, name: branch.name};
    cursor = data?.pagination?.next || '';
    if (!cursor || !(data?.branches || []).length) break;
  }
  throw new StepError('resolve branch', 'no branch has the configured name (NEON_BRANCH)');
}

// GET /projects/{project}/branches/{branch}/databases/{database} -> database.owner_name
export async function databaseOwner(request, project, branchId, database) {
  const step = 'read database owner';
  const {status, data} = await request(step, 'GET',
    `/projects/${encodeURIComponent(project)}/branches/${encodeURIComponent(branchId)}/databases/${encodeURIComponent(database)}`, {allow: [404]});
  if (status === 404) throw new StepError(step, 'Neon API returned HTTP 404: no database with the configured name on that branch', 404);
  const owner = data?.database?.owner_name;
  if (!owner) throw new StepError(step, `the database has no owner role in the response (HTTP ${status})`, status);
  return owner;
}

// Neon connection strings may carry channel_binding, which postgres.js would forward as a server
// setting; TLS stays required through sslmode (same rule as neon/functions/deploy.mjs).
export function normalizeUri(uri) {
  const u = new URL(uri);
  u.searchParams.delete('channel_binding');
  if (!u.searchParams.get('sslmode')) u.searchParams.set('sslmode', 'require');
  return u.toString();
}

// GET /projects/{project}/connection_uri?...&pooled=false -> {uri}
export async function ownerUri(request, project, {branchId, endpointId, database, role}) {
  const step = 'get connection URI';
  const q = new URLSearchParams({branch_id: branchId, database_name: database, role_name: role, pooled: 'false'});
  if (endpointId) q.set('endpoint_id', endpointId);
  const {data} = await request(step, 'GET', `/projects/${encodeURIComponent(project)}/connection_uri?${q}`);
  let u;
  try { u = new URL(normalizeUri(data?.uri)); } catch { throw new StepError(step, 'the response holds no valid connection URI'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new StepError(step, 'the response holds no PostgreSQL connection URI');
  if (u.hostname.includes('-pooler.')) throw new StepError(step, 'Neon returned a pooled host; upgrade needs a direct connection');
  if (decodeURIComponent(u.pathname.slice(1)) !== database) throw new StepError(step, 'the connection URI names a different database');
  if (/[\r\n]/.test(u.toString())) throw new StepError(step, 'the connection URI holds a line break');
  return u.toString();
}

// `<prefix>-YYYYMMDDTHHMMSSZ`, plus `-run<id>` inside GitHub Actions.
export function branchName(prefix, {now = new Date(), runId = ''} = {}) {
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const run = /^[0-9]+$/.test(String(runId)) ? `-run${runId}` : '';
  return `${prefix}-${stamp}${run}`;
}

// Polls every operation the create started until each is done, within a bounded time.
export async function waitForOperations(request, project, operations, {timeoutMs = 300000, intervalMs = 3000, sleep = defaultSleep, clock = Date.now} = {}) {
  const step = 'wait for branch';
  const pending = new Map((operations || []).filter((o) => o?.id && !DONE.has(o.status)).map((o) => [o.id, o.status]));
  const deadline = clock() + timeoutMs;
  while (pending.size) {
    for (const id of [...pending.keys()]) {
      const {data} = await request(step, 'GET', `/projects/${encodeURIComponent(project)}/operations/${encodeURIComponent(id)}`);
      const status = data?.operation?.status;
      if (DONE.has(status)) pending.delete(id);
      else if (FAILED.has(status)) throw new StepError(step, `a Neon operation ended as ${status}`);
    }
    if (!pending.size) break;
    if (clock() >= deadline) throw new StepError(step, `Neon did not finish creating the branch within ${Math.round(timeoutMs / 1000)} s`);
    await sleep(intervalMs);
  }
}

// POST /projects/{project}/branches. With compute: one read_write endpoint, and its id is returned.
// onCreated runs before the wait, so a branch is reported even when Neon never finishes it.
export async function createBranch(request, project, {parentId, name, compute = false, wait = {}, onCreated = () => {}}) {
  const step = compute ? 'create rehearsal branch' : 'create backup branch';
  const body = {branch: {parent_id: parentId, name}};
  if (compute) body.endpoints = [{type: 'read_write'}];
  const {data} = await request(step, 'POST', `/projects/${encodeURIComponent(project)}/branches`, {body});
  const branch = data?.branch;
  if (!branch?.id) throw new StepError(step, 'the response holds no branch id');
  const endpoint = compute ? (data.endpoints || []).find((e) => e.type === 'read_write') || (data.endpoints || [])[0] : null;
  const created = {id: branch.id, name: branch.name || name, endpointId: endpoint?.id || ''};
  onCreated(created);
  if (compute && !endpoint?.id) throw new StepError(step, 'the response holds no compute endpoint');
  await waitForOperations(request, project, data.operations, wait);
  return created;
}

export async function resolveOwnerConnection({request, project: configuredProject, branch: branchNameIn = 'main', database = 'applygo_production',
  backup = false, rehearsal = false, runId = '', now = new Date(), wait = {}, log = () => {}, onBranch = () => {}}) {
  if (backup && rehearsal) throw new StepError('options', 'a rehearsal never creates a backup branch; pass only one of them');
  const project = await resolveProject(request, configuredProject);
  const source = await resolveBranch(request, project, branchNameIn);
  log(`target branch: ${source.name} (${source.id})`);
  onBranch('target', source);
  // Read before anything is created, so a wrong database name creates no branch.
  const role = await databaseOwner(request, project, source.id, database);
  const result = {project, branch: source, backup: null, rehearsal: null};
  if (backup) {
    result.backup = await createBranch(request, project, {parentId: source.id, name: branchName(BACKUP_PREFIX, {now, runId}), wait,
      onCreated: (b) => { log(`backup branch: ${b.name} (${b.id}), created from ${source.name} as the rollback point`); onBranch('backup', b); }});
  }
  if (rehearsal) {
    result.rehearsal = await createBranch(request, project, {parentId: source.id, name: branchName(REHEARSAL_PREFIX, {now, runId}), compute: true, wait,
      onCreated: (b) => { log(`rehearsal branch: ${b.name} (${b.id}), created from ${source.name}, which this run does not change`); onBranch('rehearsal', b); }});
    log('rehearsal branch is ready');
  }
  const target = result.rehearsal || source;
  result.uri = await ownerUri(request, project, {branchId: target.id, endpointId: result.rehearsal?.endpointId, database, role});
  return result;
}

// Mask lines only inside GitHub Actions; elsewhere the URI never reaches the terminal.
export function maskCommands(uri, {actions}) {
  if (!actions) return [];
  const lines = [`::add-mask::${uri}`];
  try { const p = decodeURIComponent(new URL(uri).password); if (p) lines.push(`::add-mask::${p}`); } catch { /* validated before */ }
  return lines;
}

export function parseArgs(argv) {
  const opts = {githubEnv: false, out: '', backup: false, rehearsal: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--github-env') opts.githubEnv = true;
    else if (a === '--backup-branch') opts.backup = true;
    else if (a === '--rehearsal') opts.rehearsal = true;
    else if (a === '--out' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.out = argv[++i];
    else throw new StepError('options', 'usage: neon-owner-url.mjs (--github-env | --out <file>) [--backup-branch | --rehearsal]');
  }
  if (opts.githubEnv === Boolean(opts.out)) throw new StepError('options', 'pass exactly one of --github-env and --out <file>');
  if (opts.backup && opts.rehearsal) throw new StepError('options', 'a rehearsal never creates a backup branch; pass only one of them');
  return opts;
}

export async function main({argv = process.argv.slice(2), env = process.env, fetchImpl = globalThis.fetch, sleep = defaultSleep,
  now = new Date(), stdout = (s) => process.stdout.write(s + '\n'), wait = {}} = {}) {
  const opts = parseArgs(argv);
  if (!env.NEON_API_KEY) throw new StepError('options', 'NEON_API_KEY is required');
  if (opts.githubEnv && !env.GITHUB_ENV) throw new StepError('options', '--github-env needs GITHUB_ENV (run inside GitHub Actions)');
  const request = neonApi(env.NEON_API_KEY, {fetchImpl, sleep});
  const output = (pairs) => {
    if (!env.GITHUB_OUTPUT) return;
    appendFileSync(env.GITHUB_OUTPUT, Object.entries(pairs).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, '')}\n`).join(''));
  };
  const result = await resolveOwnerConnection({request, project: env.NEON_PROJECT_ID, branch: env.NEON_BRANCH || 'main',
    database: env.APPLYGO_MIGRATION_TARGET_DATABASE || 'applygo_production', backup: opts.backup, rehearsal: opts.rehearsal,
    runId: env.GITHUB_RUN_ID || '', now, wait, log: (line) => stdout(`neon-owner-url: ${line}`),
    onBranch: (kind, b) => output({[`${kind}_branch`]: b.name, [`${kind}_branch_id`]: b.id})});
  for (const line of maskCommands(result.uri, {actions: env.GITHUB_ACTIONS === 'true'})) stdout(line);
  if (opts.githubEnv) {
    appendFileSync(env.GITHUB_ENV, `APPLYGO_MIGRATION_TARGET_URL=${result.uri}\n`);
    stdout('neon-owner-url: APPLYGO_MIGRATION_TARGET_URL is set for the next steps (direct owner connection, masked)');
  } else {
    writeFileSync(resolve(opts.out), result.uri + '\n', {mode: 0o600});
    stdout(`neon-owner-url: direct owner connection written to ${opts.out}`);
  }
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    // StepError messages hold only a step and a status. Anything else is reduced to a fixed line.
    console.error(`::error::${e instanceof StepError ? e.message : 'neon-owner-url: unexpected failure'}`);
    process.exit(1);
  });
}
