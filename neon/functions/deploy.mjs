// Deploy the ApplyGo Neon Functions to one Neon branch through the Neon API.
// Run by .github/workflows/deploy-neon-functions.yml; see docs/development/deploy-functions.md.
//
//   node neon/functions/deploy.mjs --functions all|applygomcp,dashboardapi,... [--hydrator-trigger none|enable|disable]
//
// Environment (never printed):
//   NEON_API_KEY                 required
//   NEON_PROJECT_ID              Neon project; when empty, the only project the key can see
//   NEON_BRANCH                  branch name, default main
//   APPLYGO_DATABASE_NAME        canonical database, default applygo_production
//   APPLYGO_NEON_DATABASE_ROLE   runtime role for the generated connection, default applygo_runtime
//   APPLYGO_NEON_DATABASE_URL    optional explicit connection string (else fetched from the Neon API)
//   APPLYGO_NEON_INTERNAL_TOKEN  optional relay->MCP shared secret (else derived from NEON_API_KEY)
//   APPLYGO_HYDRATOR_TOKEN       optional bearer for manual hydrator runs
//   APPLYGO_RUNTIME_MODE         neon (default) | frozen
//   APPLYGO_PARALLEL_SEARCH_URL  optional Parallel Search MCP endpoint for applygomcp (default https://search.parallel.ai/mcp)
//   APPLYGO_PARALLEL_API_KEY     optional Parallel API key for applygomcp (raises the free Search MCP limits)
//   APPLYGO_GITHUB_REPOSITORY, APPLYGO_GITHUB_REPOSITORY_ID, APPLYGO_GITHUB_OWNER, APPLYGO_GITHUB_OWNER_ID
//                                the one repository whose workflows githubrelay trusts; required to deploy
//                                githubrelay. The workflow sets them from the GitHub context (this repository).
import {createHmac} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync, appendFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {resolveRuntime} from './runtime-db.mjs';

const API = 'https://console.neon.tech/api/v2';
export const ORDER = ['applygomcp', 'dashboardapi', 'atshydrator', 'githubrelay'];
export const TRIGGER_NAME = 'applygo-ats-hydrator';
export const TRIGGER_CRON = '17 * * * *';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inActions = process.env.GITHUB_ACTIONS === 'true';
const mask = (value) => { if (inActions && value) console.log(`::add-mask::${value}`); };

export function selectFunctions(input) {
  if (input === 'none') return [];
  const wanted = !input || input === 'all' ? ORDER : String(input).split(',').map((s) => s.trim()).filter(Boolean);
  for (const slug of wanted) if (!ORDER.includes(slug)) throw new Error(`unknown function ${slug}`);
  return ORDER.filter((slug) => wanted.includes(slug));
}

// Neon connection strings may carry channel_binding, which postgres.js would forward as a
// server setting; TLS stays required through sslmode and the client's ssl option.
export function normalizeDatabaseUrl(uri) {
  const u = new URL(uri);
  u.searchParams.delete('channel_binding');
  if (!u.searchParams.get('sslmode')) u.searchParams.set('sslmode', 'require');
  return u.toString();
}

// Stable relay->MCP secret without storing another GitHub secret: both functions are deployed
// with the same derivation. Rotating NEON_API_KEY requires redeploying applygomcp and githubrelay.
export const deriveInternalToken = (apiKey, projectId, branchId) =>
  createHmac('sha256', apiKey).update(`applygo-internal-token:v1:${projectId}:${branchId}`).digest('base64url');

// The relay's trusted repository and owner, as `owner/name` plus GitHub's numeric IDs.
export const GITHUB_IDENTITY_ENV = ['APPLYGO_GITHUB_REPOSITORY', 'APPLYGO_GITHUB_REPOSITORY_ID', 'APPLYGO_GITHUB_OWNER', 'APPLYGO_GITHUB_OWNER_ID'];
export function githubIdentity(env) {
  const values = Object.fromEntries(GITHUB_IDENTITY_ENV.map((name) => [name, String(env[name] || '').trim()]));
  const missing = GITHUB_IDENTITY_ENV.filter((name) => !values[name]);
  if (missing.length) throw new Error(`githubrelay needs ${missing.join(', ')} (the deploy workflow sets them from the GitHub context)`);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(values.APPLYGO_GITHUB_REPOSITORY)) throw new Error('APPLYGO_GITHUB_REPOSITORY must look like owner/name');
  if (!values.APPLYGO_GITHUB_REPOSITORY.startsWith(`${values.APPLYGO_GITHUB_OWNER}/`)) throw new Error('APPLYGO_GITHUB_REPOSITORY must start with APPLYGO_GITHUB_OWNER/');
  for (const name of ['APPLYGO_GITHUB_REPOSITORY_ID', 'APPLYGO_GITHUB_OWNER_ID'])
    if (!/^[0-9]+$/.test(values[name])) throw new Error(`${name} must be GitHub's numeric ID`);
  return values;
}

export function environmentFor(slug, c) {
  const db = {APPLYGO_DATABASE_URL: c.databaseUrl, APPLYGO_DATABASE_NAME: c.databaseName, APPLYGO_RUNTIME_MODE: c.runtimeMode};
  if (slug === 'applygomcp') return {...db, APPLYGO_INTERNAL_TOKEN: c.internalToken, ...(c.mcpUrl ? {APPLYGO_PUBLIC_MCP_URL: c.mcpUrl} : {}),
    ...(c.parallelSearchUrl ? {APPLYGO_PARALLEL_SEARCH_URL: c.parallelSearchUrl} : {}), ...(c.parallelApiKey ? {APPLYGO_PARALLEL_API_KEY: c.parallelApiKey} : {})};
  if (slug === 'dashboardapi') return db;
  if (slug === 'atshydrator') return {...db, ...(c.hydratorToken ? {APPLYGO_HYDRATOR_TOKEN: c.hydratorToken} : {})};
  if (slug === 'githubrelay') return {APPLYGO_INTERNAL_TOKEN: c.internalToken, APPLYGO_MCP_INTERNAL_URL: `${c.mcpUrl}/internal/github-tool`, ...githubIdentity(c.github || {})};
  throw new Error(`unknown function ${slug}`);
}

export const baseUrl = (invocationUrl) => String(invocationUrl || '').replace(/\/+$/, '');

class NeonApi {
  constructor(key) { this.key = key; }
  async request(method, path, {body, form, allow = []} = {}) {
    for (let attempt = 1; ; attempt++) {
      const headers = {authorization: `Bearer ${this.key}`, accept: 'application/json'};
      if (body) headers['content-type'] = 'application/json';
      const res = await fetch(API + path, {method, headers, body: form || (body ? JSON.stringify(body) : undefined)});
      if (res.ok || allow.includes(res.status)) {
        const text = await res.text();
        return {status: res.status, data: text ? JSON.parse(text) : null};
      }
      const detail = (await res.text()).slice(0, 300).replace(/postgres(?:ql)?:\/\/\S+/g, '<redacted>');
      if (attempt < 4 && (res.status === 429 || res.status >= 500)) { await sleep(2000 * attempt); continue; }
      throw new Error(`Neon API ${method} ${path.replace(/\?.*$/, '')} -> ${res.status}: ${detail}`);
    }
  }
}

async function resolveProject(api, configured) {
  if (configured) return configured;
  const {data} = await api.request('GET', '/projects?limit=10');
  if (data.projects?.length !== 1) throw new Error('NEON_PROJECT_ID is not set and the API key does not see exactly one project');
  return data.projects[0].id;
}

async function getFunction(api, p, b, slug) {
  const {status, data} = await api.request('GET', `/projects/${p}/branches/${b}/functions/${slug}`, {allow: [404]});
  return status === 404 ? null : data.function;
}

async function deploy(api, p, b, slug, {zip, environment}) {
  const form = new FormData();
  if (zip) form.append('zip', new Blob([readFileSync(zip)], {type: 'application/zip'}), 'function.zip');
  form.append('runtime', 'nodejs24');
  form.append('environment', JSON.stringify(environment));
  const {data} = await api.request('POST', `/projects/${p}/branches/${b}/functions/${slug}/deployments`, {form});
  const id = data.deployment.id;
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    const fn = await getFunction(api, p, b, slug);
    const current = fn?.current_deployment;
    if (current?.id === id && current.status === 'completed') return {fn, deployment: current};
    if (current?.id === id && current.status === 'failed') throw new Error(`${slug} deployment ${id} failed: ${current.error || 'no reason given'}`);
    if (Date.now() > deadline) throw new Error(`${slug} deployment ${id} did not complete within 5 minutes`);
    await sleep(3000);
  }
}

async function hydratorTrigger(api, p, b, action) {
  const {data} = await api.request('GET', `/projects/${p}/branches/${b}/triggers`);
  let trigger = (data.triggers || []).find((t) => t.name === TRIGGER_NAME);
  if (action === 'enable') {
    if (!trigger) {
      trigger = (await api.request('POST', `/projects/${p}/branches/${b}/triggers`, {body: {type: 'schedule', function_slug: 'atshydrator', name: TRIGGER_NAME, schedule: {cron: TRIGGER_CRON}, function_path: '/', enabled: true}})).data.trigger;
    } else if (!trigger.enabled || trigger.schedule?.cron !== TRIGGER_CRON) {
      trigger = (await api.request('PATCH', `/projects/${p}/branches/${b}/triggers/${trigger.trigger_id}`, {body: {type: 'schedule', enabled: true, schedule: {cron: TRIGGER_CRON}}})).data.trigger;
    }
  } else if (action === 'disable' && trigger?.enabled) {
    trigger = (await api.request('PATCH', `/projects/${p}/branches/${b}/triggers/${trigger.trigger_id}`, {body: {type: 'schedule', enabled: false}})).data.trigger;
  }
  return trigger ? {name: trigger.name, enabled: trigger.enabled, cron: trigger.schedule?.cron, next_run_at: trigger.next_run_at} : {name: TRIGGER_NAME, enabled: false, exists: false};
}

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };

async function main() {
  const env = process.env;
  if (!env.NEON_API_KEY) throw new Error('NEON_API_KEY is required');
  const slugs = selectFunctions(arg('--functions', 'all'));
  const triggerAction = arg('--hydrator-trigger', 'none');
  if (!['none', 'enable', 'disable'].includes(triggerAction)) throw new Error('--hydrator-trigger must be none, enable or disable');
  // Checked before anything is deployed, so a relay is never shipped without its trusted repository.
  const github = slugs.includes('githubrelay') ? githubIdentity(env) : {};
  const api = new NeonApi(env.NEON_API_KEY);
  const project = await resolveProject(api, env.NEON_PROJECT_ID);
  const branchName = env.NEON_BRANCH || 'main';
  const branches = (await api.request('GET', `/projects/${project}/branches`)).data.branches || [];
  const branch = branches.find((x) => x.name === branchName);
  if (!branch) throw new Error(`branch ${branchName} not found`);
  const databaseName = env.APPLYGO_DATABASE_NAME || 'applygo_production';
  const databases = (await api.request('GET', `/projects/${project}/branches/${branch.id}/databases`)).data.databases || [];
  if (!databases.some((d) => d.name === databaseName)) throw new Error(`database ${databaseName} not found on branch ${branchName}`);

  let databaseUrl = env.APPLYGO_NEON_DATABASE_URL;
  if (!databaseUrl) {
    const role = env.APPLYGO_NEON_DATABASE_ROLE || 'applygo_runtime';
    const q = new URLSearchParams({branch_id: branch.id, database_name: databaseName, role_name: role, pooled: 'true'});
    databaseUrl = (await api.request('GET', `/projects/${project}/connection_uri?${q}`)).data.uri;
  }
  mask(databaseUrl);
  try { mask(decodeURIComponent(new URL(databaseUrl).password)); } catch { /* validated below */ }
  databaseUrl = normalizeDatabaseUrl(databaseUrl);
  mask(databaseUrl);
  const runtimeMode = env.APPLYGO_RUNTIME_MODE || 'neon';
  resolveRuntime({APPLYGO_DATABASE_URL: databaseUrl, APPLYGO_DATABASE_NAME: databaseName, APPLYGO_RUNTIME_MODE: runtimeMode});
  const internalToken = env.APPLYGO_NEON_INTERNAL_TOKEN || deriveInternalToken(env.NEON_API_KEY, project, branch.id);
  mask(internalToken);
  if (env.APPLYGO_HYDRATOR_TOKEN) mask(env.APPLYGO_HYDRATOR_TOKEN);

  const {buildFunction} = await import('./build.mjs');
  const work = mkdtempSync(join(tmpdir(), 'applygo-neon-deploy-'));
  if (env.APPLYGO_PARALLEL_API_KEY) mask(env.APPLYGO_PARALLEL_API_KEY);
  const context = {databaseUrl, databaseName, runtimeMode, internalToken, hydratorToken: env.APPLYGO_HYDRATOR_TOKEN || '', mcpUrl: '',
    parallelSearchUrl: env.APPLYGO_PARALLEL_SEARCH_URL || '', parallelApiKey: env.APPLYGO_PARALLEL_API_KEY || '', github};
  const results = {};
  try {
    const existingMcp = await getFunction(api, project, branch.id, 'applygomcp');
    context.mcpUrl = baseUrl(existingMcp?.invocation_url);
    if (slugs.includes('githubrelay') && !slugs.includes('applygomcp') && !context.mcpUrl) throw new Error('deploy applygomcp before githubrelay');
    for (const slug of slugs) {
      const file = await buildFunction(slug, work);
      const zip = join(work, `${slug}.zip`);
      execFileSync('zip', ['-q', '-j', zip, file]);
      let {fn, deployment} = await deploy(api, project, branch.id, slug, {zip, environment: environmentFor(slug, context)});
      if (slug === 'applygomcp' && baseUrl(fn.invocation_url) !== context.mcpUrl) {
        // First deploy: the public URL is known only now. Redeploy with the bundle too: a
        // config-only deployment left the warm isolate serving the first environment (#1380).
        context.mcpUrl = baseUrl(fn.invocation_url);
        ({fn, deployment} = await deploy(api, project, branch.id, slug, {zip, environment: environmentFor(slug, context)}));
      }
      results[slug] = {url: baseUrl(fn.invocation_url), deployment: deployment.id, status: deployment.status, environment: deployment.environment || []};
      console.log(`${slug}: deployment ${deployment.id} ${deployment.status} at ${results[slug].url}`);
    }
    for (const slug of ORDER) if (!results[slug]) {
      const fn = await getFunction(api, project, branch.id, slug);
      if (fn) results[slug] = {url: baseUrl(fn.invocation_url), deployment: fn.active_deployment?.id ?? null, status: 'unchanged', environment: fn.active_deployment?.environment || []};
    }
    const trigger = await hydratorTrigger(api, project, branch.id, triggerAction);
    const summary = {project, branch: branchName, branch_id: branch.id, database: databaseName, functions: results, hydrator_trigger: trigger};
    const out = arg('--result', join(dirname(fileURLToPath(import.meta.url)), '..', '.functions', 'deploy-result.json'));
    execFileSync('mkdir', ['-p', dirname(out)]);
    writeFileSync(out, JSON.stringify(summary, null, 2));
    console.log(`hydrator trigger: ${JSON.stringify(trigger)}`);
    if (env.GITHUB_STEP_SUMMARY) {
      const rows = Object.entries(results).map(([slug, r]) => `| \`${slug}\` | ${r.url} | ${r.deployment ?? '-'} | ${r.status} | ${r.environment.join(', ')} |`);
      appendFileSync(env.GITHUB_STEP_SUMMARY, ['### Neon Functions', '', `Branch \`${branchName}\`, database \`${databaseName}\`.`, '', '| Slug | URL | Deployment | Status | Env names |', '|---|---|---|---|---|', ...rows, '', `Hydrator trigger: ${trigger.exists === false ? 'not created' : `${trigger.enabled ? 'enabled' : 'disabled'} (${trigger.cron})`}`, ''].join('\n'));
    }
    if (env.GITHUB_OUTPUT) for (const [slug, r] of Object.entries(results)) appendFileSync(env.GITHUB_OUTPUT, `${slug}_url=${r.url}\n`);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((e) => { console.error(`::error::${String(e?.message || e).replace(/postgres(?:ql)?:\/\/\S+/g, '<redacted>')}`); process.exit(1); });
}
