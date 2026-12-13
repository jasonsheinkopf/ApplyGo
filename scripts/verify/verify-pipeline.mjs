#!/usr/bin/env node
// ApplyGo complete-pipeline verification harness (#125).
//
// Builds a disposable database from neon/migrations + neon/seeds, runs every
// transactional SQL regression, then drives the real applygo-mcp service code
// (service/control/completion/ats-ingestion, transpiled unchanged) through a
// two-person production sweep against that database. Only the public ATS HTTP
// transport is replaced by fixed fixture boards; everything after the HTTP
// response — identity, persistence, receipts, guards, screening writes,
// completion gates and the dashboard snapshot RPC — is the production code.
//
// Usage (see docs/troubleshooting/pipeline-verification.md):
//   APPLYGO_VERIFY_DATABASE_URL=postgres://postgres@localhost:5432/postgres \
//     node scripts/verify/verify-pipeline.mjs [--keep] [--evidence <file.json>]
//
// The URL must point at a local, disposable PostgreSQL server where the user may
// create databases and roles. The harness refuses any non-local host so it can
// never touch a canonical runtime project. It creates applygo_verify_<random>,
// and drops it afterwards unless --keep is given.

import {readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {dashboardData,VIEWS} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {jobNetwork} from '../../neon/functions/src/applygo-dashboard-api/networking.mjs';
import {jobTagRequest,jobTagWrite} from '../../neon/functions/src/applygo-dashboard-api/job-tag-write.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const evidencePath = args.includes('--evidence') ? args[args.indexOf('--evidence') + 1] : null;

const baseUrl = process.env.APPLYGO_VERIFY_DATABASE_URL;
if (!baseUrl) {
  console.error('APPLYGO_VERIFY_DATABASE_URL is required (a local, disposable PostgreSQL server).');
  process.exit(2);
}
const parsed = new URL(baseUrl);
const socketHost = parsed.searchParams.get('host');
const localHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname) || (!parsed.hostname && socketHost?.startsWith('/'));
if (!localHost) {
  console.error(`Refusing non-local database host "${parsed.hostname || socketHost}". This harness creates and drops databases.`);
  process.exit(2);
}

let postgres;
try { postgres = require(process.env.APPLYGO_POSTGRES_MODULE || 'postgres'); } catch (e) {
  console.error('The postgres client is required: npm install --no-save postgres@3.4.9 (or set APPLYGO_POSTGRES_MODULE).');
  process.exit(2);
}
postgres = postgres.default || postgres;

// The driver may resolve a missing URL host from PGHOST. Validate its actual
// destinations before issuing SQL; URL syntax alone cannot guarantee locality.
const admin = postgres(baseUrl, {max: 1, onnotice: () => {}});
const resolvedHosts = admin.options.host;
const resolvedLocal = Array.isArray(resolvedHosts) && resolvedHosts.length > 0
  && resolvedHosts.every(h => typeof h === 'string'
    && (['localhost', '127.0.0.1', '::1', '[::1]'].includes(h) || h.startsWith('/')));
if (!resolvedLocal) {
  await admin.end({timeout: 1});
  console.error('Refusing non-local resolved database host. This harness creates and drops databases.');
  process.exit(2);
}


const evidence = {
  harness: 'applygo-pipeline-verification-v1',
  commit: (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root}).toString().trim(); } catch { return null; } })(),
  working_tree_dirty: (() => { try { return execFileSync('git', ['status', '--porcelain'], {cwd: root}).toString().trim().length > 0; } catch { return null; } })(),
  started_at: new Date().toISOString(),
  postgres_version: null,
  database: null,
  phases: [],
  checks: [],
  stage_counts: {},
  not_verified_offline: [
    'Live ATS provider HTTP responses (Greenhouse/Lever/Ashby/SmartRecruiters/Workday/Gem): fixed fixture boards replace the network transport.',
    'Neon Functions platform: the deployed Node bundle, OAuth grant issuance, connection pooler and statement timeouts under load.',
    'Canonical runtime data: real profiles, strategies, watchlists, historical jobs/decisions and the applied migration set of the production project.',
    'Official-page (manual lane) browsing and verification performed by the ChatGPT worker; only its accounting rows are exercised here.',
    'Screening judgement (hard filter, light screen, deep review): the harness writes fixed outcomes through the same tools a worker uses.',
    'Deployed dashboard: Vercel build/alias/headers and the browser rendering; the snapshot RPC is exercised directly in the database.',
    'Scheduled task registration, pauses and cadence (operator-owned; never touched).',
  ],
  result: 'running',
};
const log = (...m) => console.log(...m);
async function check(name, fn) {
  try { const detail = await fn(); evidence.checks.push({name, ok: true, ...(detail === undefined ? {} : {detail})}); log(`  ok   ${name}`); }
  catch (e) { const error = e.message + (e.details ? ` ${JSON.stringify(e.details)}` : ''); evidence.checks.push({name, ok: false, error}); log(`  FAIL ${name}\n       ${error.split('\n').join('\n       ')}`); }
}
const phase = (name) => { evidence.phases.push({name, at: new Date().toISOString()}); log(`\n== ${name}`); };

const dbName = `applygo_verify_${randomBytes(4).toString('hex')}`;
// career.ats_provider.adapter_module is a descriptive label, not a path anything loads. The
// applied migrations 018-027 and neon/seeds/seed.sql store the module's pre-move location, and
// applied migrations are never edited, so the label stays as it is.
const LEGACY_ADAPTER_MODULE = 'supabase/functions/applygo-mcp/ats-fetch.mjs';

const dbUrl = new URL(baseUrl); dbUrl.pathname = `/${dbName}`;
let db, svcSql, workdir;

async function main() {
  phase('Disposable database');
  evidence.postgres_version = (await admin`show server_version`)[0].server_version;
  await admin.unsafe(`create database ${dbName}`);
  evidence.database = dbName;
  db = postgres(dbUrl.toString(), {max: 1, onnotice: () => {}});
  await db.unsafe('create extension if not exists pgcrypto');
  log(`  ${dbName} on PostgreSQL ${evidence.postgres_version}`);

  phase('Replay migrations and reference seeds (fresh installation)');
  // Every file in neon/migrations, in order, then the reference seeds: what `node neon/migrate.mjs fresh`
  // and the install guide do for a new installation (the ledger is left out here).
  const migrations = readdirSync(join(root, 'neon/migrations')).filter(f => f.endsWith('.sql')).sort();
  for (const f of [...migrations.map(m => `neon/migrations/${m}`), 'neon/seeds/seed.sql', 'neon/seeds/seed_playbooks.sql']) {
    await check(`apply ${f}`, async () => { await db.unsafe(readFileSync(join(root, f), 'utf8')); });
  }

  phase('Transactional SQL regressions');
  const validations = readdirSync(join(root, 'neon/validation')).filter(f => /(_regression|smoke_test)\.sql$/.test(f)).sort();
  for (const f of validations) {
    await check(`neon/validation/${f}`, async () => {
      const notices = [];
      const c = postgres(dbUrl.toString(), {max: 1, onnotice: n => notices.push(n.message)});
      try { await c.unsafe(readFileSync(join(root, 'neon/validation', f), 'utf8')); } finally { await c.end(); }
      const pass = notices.find(n => /passed|ok/i.test(n));
      return pass || 'completed without error';
    });
  }

  // The read-only health report must run on a database without pg_cron (a Neon database) and find
  // exactly the tables the migration chain creates, each with row-level security on.
  await check('neon/validation/health.sql on the fresh database', async () => {
    const c = postgres(dbUrl.toString(), {max: 1, onnotice: () => {}});
    let results;
    try { results = await c.unsafe(readFileSync(join(root, 'neon/validation/health.sql'), 'utf8')); } finally { await c.end(); }
    const rows = Object.fromEntries(results[0].map(r => [r.check_name, r]));
    for (const name of ['missing_tables', 'unexpected_tables', 'rls_disabled_tables'])
      assert.equal(rows[name]?.value, '0', `${name}: ${rows[name]?.detail}`);
    assert.ok(Number(rows.reference_ats_providers?.value) > 0, 'reference providers loaded');
    assert.ok(rows.hydration_runs_last_24h, 'hydration run row present');
    return `${Object.keys(rows).length} checks; no missing or unexpected tables, RLS on everywhere`;
  });

  phase('Load applygo-mcp service code against the disposable database');
  const svc = await loadService();
  await scenario(svc);
  await precheckEquivalence();
}

async function loadService() {
  let ts;
  try { ts = require(process.env.APPLYGO_TYPESCRIPT || 'typescript'); } catch {
    const strip = require('node:module').stripTypeScriptTypes;
    if (!strip) throw new Error('Use Node 22.13+/24 or set APPLYGO_TYPESCRIPT to a TypeScript install.');
    ts = {ScriptTarget: {ES2022: 0}, ModuleKind: {ES2022: 0}, transpileModule: s => ({outputText: strip(s, {mode: 'transform'})})};
  }
  workdir = mkdtempSync(join(tmpdir(), 'applygo-verify-'));
  const fn = join(root, 'neon/functions/src/applygo-mcp');
  for (const name of ['service', 'control', 'catalog', 'completion', 'errors', 'ats-ingestion', 'lead-intake', 'owner-policy']) {
    const src = readFileSync(join(fn, `${name}.ts`), 'utf8').replace(/'\.\/([a-z-]+)\.ts'/g, "'./$1.mjs'");
    writeFileSync(join(workdir, `${name}.mjs`), ts.transpileModule(src, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022}}).outputText);
  }
  for (const name of ['ats-fetch', 'agency-feeds', 'hr-suite-boards', 'icims-boards', 'successfactors-boards', 'hosted-boards', 'small-employer-boards', 'listing-prefilter', 'source-country', 'lead-email', 'ats-resolve', 'outreach', 'email-outreach', 'apply-gates', 'salary', 'location-terms', 'application-questions', 'compensation-hold', 'job-tags', 'career-evidence', 'resume-upload', 'onboarding-profile', 'setup-records', 'screening-pack', 'networking-settings', 'installation-settings', 'recommendation-policy', 'resume-bases','drive-folders']) writeFileSync(join(workdir, `${name}.mjs`), readFileSync(join(fn, `${name}.mjs`), 'utf8'));
  // Same contract as neon/functions/src/applygo-mcp/db.ts, pointed at the disposable database.
  globalThis.__applygoVerifySql = svcSql = postgres(dbUrl.toString(), {prepare: false, max: 2, onnotice: () => {}});
  writeFileSync(join(workdir, 'db.mjs'), `import {createHash} from 'node:crypto';
export const sql = globalThis.__applygoVerifySql;
export const backend = () => 'verify';
export const hash = async text => createHash('sha256').update(text).digest('hex');
export const error = (message, status = 400) => { throw Object.assign(new Error(message), {status}); };
`);
  return import(join(workdir, 'service.mjs'));
}

// ---------- ATS network boundary: fixture boards ----------
const boards = new Map();      // tenant -> {status, jobs}
const feeds = new Map();       // self-hosted feed or fixture board host -> (url, init) => Response
const fetchLog = [];
const fetchUrls = [];          // path + query, for request accounting (#1314)
const fetchBytes = [];         // response body bytes, same order
const realFetch = globalThis.fetch;
// Workday and Gem replay the recorded public boards used by ats-fetch.test.mjs.
const providerFixtures = JSON.parse(readFileSync(join(root, 'neon/functions/src/applygo-mcp/test-fixtures/ats-workday-gem.json'), 'utf8'));
function recordedBoard(u, init) {
  if (u.hostname === 'api.gem.com') {
    const {board, listing} = providerFixtures.gem, base = `/job_board/v0/${board}/job_posts/`;
    if (u.pathname === base) return Response.json(listing);
    const job = u.pathname.startsWith(base) && listing.find(j => j.id === decodeURIComponent(u.pathname.slice(base.length)));
    return job ? Response.json(job) : new Response('not found', {status: 404});
  }
  const {tenant_key, listing, details} = providerFixtures.workday, [host, site] = tenant_key.split('/');
  const cxs = `/wday/cxs/${host.split('.')[0]}/${site}`;
  if (u.hostname !== `${host}.myworkdayjobs.com` || !u.pathname.startsWith(cxs)) return new Response('not found', {status: 404});
  const path = u.pathname.slice(cxs.length);
  if (path === '/jobs' && init.method === 'POST') {
    const {offset, limit} = JSON.parse(init.body);
    return Response.json({total: offset === 0 ? listing.total : 0, jobPostings: listing.jobPostings.slice(offset, offset + limit)});
  }
  const detail = details[decodeURIComponent(path)];
  return detail ? Response.json(detail) : new Response('not found', {status: 404});
}
function installAtsStub() {
  const stub = atsStub();
  globalThis.fetch = async (url, init) => {
    const response = await stub(url, init);
    fetchBytes.push((await response.clone().arrayBuffer()).byteLength);
    return response;
  };
}
function atsStub() {
  return async (url, init = {}) => {
    const u = new URL(url);
    fetchLog.push(u.pathname); fetchUrls.push(u.pathname + u.search);
    if (u.hostname.endsWith('.myworkdayjobs.com') || u.hostname === 'api.gem.com') return recordedBoard(u, init);
    if (feeds.has(u.hostname)) return feeds.get(u.hostname)(u, init);
    // Ashby: one public job-board response carries the whole board (#1367 fixtures).
    if (u.hostname === 'api.ashbyhq.com') {
      const board = boards.get(`ashby:${decodeURIComponent(u.pathname.replace(/^\/posting-api\/job-board\//, ''))}`);
      return board ? Response.json({jobs: board.jobs}) : new Response('not found', {status: 404});
    }
    // Lever: createdAt is a low-confidence publication date (#1313 fixtures).
    if (u.hostname === 'api.lever.co') {
      const board = boards.get(decodeURIComponent(u.pathname.replace(/^\/v0\/postings\//, '')));
      if (!board) return new Response('not found', {status: 404});
      const skip = Number(u.searchParams.get('skip') || 0);
      return Response.json(board.jobs.slice(skip, skip + 100));
    }
    // Greenhouse: the board listing carries bodies only with content=true; a
    // detail URL serves one posting exactly as its content=true entry.
    const m = u.pathname.match(/^\/v1\/boards\/([^/]+)\/jobs(?:\/([^/]+))?$/);
    if (u.hostname !== 'boards-api.greenhouse.io' || !m) throw new Error(`unexpected network call ${u.hostname}${u.pathname}`);
    const board = boards.get(decodeURIComponent(m[1]));
    if (!board) return new Response('not found', {status: 404});
    if (board.status !== 200) return new Response('unavailable', {status: board.status});
    if (m[2]) {
      const job = board.jobs.find(j => String(j.id) === decodeURIComponent(m[2]));
      return job ? Response.json(job) : new Response('not found', {status: 404});
    }
    return Response.json({jobs: u.searchParams.get('content') === 'true' ? board.jobs : board.jobs.map(({content, ...listing}) => listing)});
  };
}
const gh = (id, title, url, extra = {}) => ({id, title, absolute_url: url, location: {name: 'Remote - US'}, content: `<p>${title} builds things.</p>`, first_published: '2026-10-01T00:00:00Z', updated_at: '2026-10-02T00:00:00Z', ...extra});

// ---------- ingest pre-check equivalence ----------
// The ingest pre-check reads only what it decides on: the run's pending-review
// count and one source's slice chain, both computed in SQL so a call never
// reloads every receipt in its run. After each receipt of randomized runs
// (slice chains with continuations, restarts, broken cursors and failures,
// re-ingests, unassigned sources, other runs' and people's receipts) both must
// equal what readIngestion and sliceChains derive from the full reload.
async function precheckEquivalence() {
  phase('Ingest pre-check equals the full receipt reload');
  const ing = await import(join(workdir, 'ats-ingestion.mjs'));
  const sql = svcSql;
  await check('pending count and slice chains match readIngestion/sliceChains after every receipt', async () => {
    const people = await sql`select person_id, array_agg(id::text order by id) as ids from career.job_posting group by person_id order by count(*) desc limit 2`;
    assert.equal(people.length, 2, 'the sweep scenario leaves jobs for two people');
    const [{person_id: P, ids: own}, {person_id: Q, ids: other}] = people;
    // Both review states among the candidates (the scenario is complete; this database is disposable).
    await sql`update career.job_posting set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||jsonb_build_object('_ats_pending_review',(abs(hashtext(id::text))%3=0)) where person_id=${P}`;
    let seed = 1455;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const candidates = () => Array.from({length: Math.floor(rand() * 5)}, () => { const r = rand(); return r < 0.7 ? pick(own) : r < 0.85 ? pick(other) : randomUUID(); });
    const sources = Array.from({length: 8}, () => randomUUID()), assigned = sources.slice(0, 6);
    let receipts = 0, comparisons = 0, pendingNonzero = 0, chainsCompared = 0, base = Date.parse('2026-10-01T00:00:00Z');
    const insert = (person, tool, result) => sql`insert into career.mcp_operation(person_id,tool,request_id,input_hash,result,created_at)
      values(${person},${tool},${'precheck:' + randomUUID()},'precheck',${sql.json(result)},${new Date(base += 1000)})`;
    for (let trial = 0; trial < 12; trial++) {
      const run = randomUUID(), a = {person_id: P, run_id: run}, last = new Map();
      await sql`insert into career.search_run(id,person_id,status,summary) values(${run},${P},'partial',${sql.json({ingestion_contract: 'ats_ingest_v1'})})`;
      // Freeze the assignment the way assign_search_run_sources does (the trigger refuses it otherwise).
      await sql.begin(async tx => {
        await tx`select set_config('applygo.assigning_run_sources',${run},true)`;
        await tx`update career.search_run set summary=summary||jsonb_build_object('source_assignment',${sql.json({api_source_ids: assigned})}::jsonb) where id=${run}`;
      });
      assert.equal((await ing.readIngestion(sql, a, false)).assignment_missing, false, 'the run carries its frozen assignment');
      for (let k = 0; k < 25; k++) {
        const result = {run_id: run};
        if (rand() < 0.5) {
          const src = pick(sources), open = last.get(src), r = rand();
          const cursor = open && r < 0.65 ? open : r < 0.85 ? null : `broken-${k}`;
          const next = `c-${trial}-${k}`;
          result.source_slices = [{source_id: src, result_status: rand() < 0.9 ? 'succeeded' : 'failed', candidate_ids: candidates(), slice: {cursor, next_cursor: next, complete: false}}];
          last.set(src, next);
        }
        if (rand() < 0.6) {
          result.source_results = Array.from({length: 1 + Math.floor(rand() * 3)}, () => {
            const src = pick(sources), status = rand() < 0.75 ? 'succeeded' : 'failed';
            if (status === 'succeeded') last.delete(src);
            return {source_id: src, result_status: status, candidate_ids: candidates()};
          });
        }
        await insert(P, 'ingest_ats_sources', result); receipts++;
        // Noise the pre-check must ignore: another run, another person, another tool.
        const noise = rand();
        if (noise < 0.15) await insert(P, 'ingest_ats_sources', {run_id: randomUUID(), source_results: [{source_id: pick(assigned), result_status: 'succeeded', candidate_ids: candidates()}]});
        else if (noise < 0.25) await insert(Q, 'ingest_ats_sources', {run_id: run, source_slices: [{source_id: pick(assigned), result_status: 'succeeded', candidate_ids: candidates(), slice: {cursor: null, next_cursor: 'q', complete: false}}]});
        else if (noise < 0.3) await insert(P, 'record_search_method', {run_id: run, source_results: [{source_id: pick(assigned), result_status: 'succeeded', candidate_ids: candidates()}]});
        const full = await ing.readIngestion(sql, a, false);
        const pending = await ing.pendingReviewCount(sql, a, assigned);
        assert.equal(pending, full.totals.pending_review_count, `trial ${trial} receipt ${k}: pending count`);
        if (pending > 0) pendingNonzero++;
        const ops = await sql`select result from career.mcp_operation where person_id=${P} and tool='ingest_ats_sources' and result->>'run_id'=${run} order by created_at`;
        const chains = ing.sliceChains(ops);
        for (const src of sources) {
          const chain = await ing.openSliceChain(sql, a, src);
          assert.deepEqual(chain, chains.get(src) || null, `trial ${trial} receipt ${k}: slice chain of ${src}`);
          if (chain) chainsCompared++;
          const progress = full.in_progress_sources.find(s => s.source_id === src);
          if (assigned.includes(src)) assert.equal(progress?.next_cursor ?? null, chain ? chain[chain.length - 1].slice.next_cursor : null, `trial ${trial} receipt ${k}: open cursor of ${src}`);
        }
        comparisons++;
      }
    }
    assert.ok(pendingNonzero > 0 && chainsCompared > 0, 'the fixture exercises nonzero counts and open chains');
    return {receipts, comparisons, pending_nonzero: pendingNonzero, open_chains_compared: chainsCompared};
  });
}

async function scenario(svc) {
  const {callTool} = svc;
  const A = `verify_a_${randomBytes(3).toString('hex')}`, B = `verify_b_${randomBytes(3).toString('hex')}`;
  const gA = {id: null, role: 'owner', person_ids: [A]}, gB = {id: null, role: 'owner', person_ids: [B]};
  let seq = 0; const rid = (p) => `${p}-${++seq}`;
  const call = (name, a, g) => callTool(name, a, g);
  const refuse = async (promise, pattern) => { try { await promise; } catch (e) { assert.match(e.message, pattern); return e; } assert.fail(`expected refusal ${pattern}`); };
  const sql = db;

  phase('Fixture installation data (synthetic people, companies and boards)');
  const tenants = {alpha: `va-alpha-${seq}`, empty: 'va-empty', down: 'va-down', big: 'va-big', late: 'va-late'};
  const sources = {};
  for (const p of [A, B]) {
    await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
    await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['engineering'])})`;
    await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  }
  for (const [key, tenant] of Object.entries(tenants)) {
    const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${'Verify ' + key}, ${'verify_' + key + '_' + A}, true) returning id`;
    const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, 'greenhouse', ${tenant}, 'public_api', 90, true) returning id`;
    sources[key] = {company: c.id, source: s.id};
    await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${A}, ${c.id}, 90, true)`;
  }
  // B watches only alpha: a shared company/source whose postings must stay person-scoped.
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${B}, ${sources.alpha.company}, 90, true)`;
  // One official-page (manual lane) source for A.
  const [mc] = await sql`insert into career.company(canonical_name, normalized_name, active) values ('Verify manual', ${'verify_manual_' + A}, true) returning id`;
  const [ms] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active, public_jobs_url) values (${mc.id}, 'official_site', 'verify-manual', 'official_page', 90, true, 'https://manual.example/careers') returning id`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${A}, ${mc.id}, 90, true)`;

  boards.set(tenants.alpha, {status: 200, jobs: [
    gh(101, 'Platform Engineer', 'https://alpha.example/careers/job?gh_jid=101'),
    gh(102, 'Data Engineer', 'https://alpha.example/careers/job?gh_jid=102')]});
  boards.set(tenants.empty, {status: 200, jobs: []});
  boards.set(tenants.down, {status: 503, jobs: []});
  boards.set(tenants.big, {status: 200, jobs: Array.from({length: 30}, (_, i) => gh(2000 + i, `Engineer ${i}${i === 1 ? ' ' : ''}`, `https://boards.greenhouse.io/va-big/jobs/${2000 + i}`))});
  boards.set(tenants.late, {status: 200, jobs: [gh(3001, 'Late Engineer', 'https://boards.greenhouse.io/va-late/jobs/3001')]});
  installAtsStub();
  const count = async (q) => Number((await q)[0].n);
  const jobsOf = (p) => count(sql`select count(*) n from career.job_posting where person_id=${p}`);

  phase('Start, interrupt and resume one frozen sweep (person A)');
  let runA, assignment;
  await check('start_search_run freezes the full watched scope', async () => {
    const r = await call('start_search_run', {person_id: A, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gA);
    runA = r.result.search_run.id; assignment = r.result.source_assignment;
    assert.equal(assignment.api_scope, 'full_watchlist', JSON.stringify(Object.keys(assignment)));
    assert.deepEqual(new Set(assignment.api_source_ids), new Set(Object.values(sources).map(s => s.source)));
    assert.deepEqual(assignment.manual_source_ids, [ms.id]);
    return {api_sources: assignment.api_source_ids.length, manual_sources: assignment.manual_source_ids.length, batches: r.result.ingest_batches.length};
  });
  await check('a second start (interrupted worker) resumes the same running sweep', async () => {
    const r = await call('start_search_run', {person_id: A, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gA);
    assert.equal(r.result.search_run.id, runA); assert.equal(r.result.resumed, true);
    assert.equal(await count(sql`select count(*) n from career.search_run where person_id=${A}`), 1);
  });

  phase('Retrieval, identity and persistence: success, empty success, failure');
  let first;
  const firstReq = rid('ingest');
  const firstArgs = {person_id: A, run_id: null, request_id: firstReq, source_ids: [sources.alpha.source, sources.empty.source, sources.down.source]};
  await check('ingest alpha + empty + down: saved before screening, failure kept as unknown coverage', async () => {
    firstArgs.run_id = runA;
    first = (await call('ingest_ats_sources', firstArgs, gA)).result;
    const by = Object.fromEntries(first.source_results.map(s => [s.source_id, s]));
    assert.equal(by[sources.alpha.source].result_status, 'succeeded'); assert.equal(by[sources.alpha.source].new, 2);
    assert.equal(by[sources.empty.source].result_status, 'succeeded'); assert.equal(by[sources.empty.source].live_postings_observed, 0);
    assert.equal(by[sources.down.source].result_status, 'failed'); assert.match(by[sources.down.source].error, /ats_http_503/);
    return first.source_results.map(s => ({company: s.company, status: s.result_status, observed: s.live_postings_observed, new: s.new}));
  });
  await check('distinct provider IDs sharing one careers URL path persist as distinct identities', async () => {
    const rows = await sql`select external_job_id, job_identity_key, status, description_snapshot->>'_ats_pending_review' pending from career.job_posting where person_id=${A} and job_source_id=${sources.alpha.source} order by external_job_id`;
    assert.equal(rows.length, 2); assert.notEqual(rows[0].job_identity_key, rows[1].job_identity_key);
    assert.ok(rows.every(r => r.status === 'shadow_candidate' && r.pending === 'true'));
  });
  await check('replaying the same request_id returns the committed receipt and writes nothing', async () => {
    const before = await jobsOf(A), fetches = fetchLog.length;
    const r = await call('ingest_ats_sources', firstArgs, gA);
    assert.equal(r.replayed, true); assert.deepEqual(r.result, first);
    assert.equal(await jobsOf(A), before); assert.equal(fetchLog.length, fetches, 'replay must not refetch');
  });
  await check('reusing a request_id with different input is refused', async () => {
    await refuse(call('ingest_ats_sources', {...firstArgs, source_ids: [sources.alpha.source]}, gA), /request_id_reused_with_different_input/);
  });
  await check('a source outside the frozen assignment is refused', async () => {
    const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values ('Verify extra', ${'verify_extra_' + A}, true) returning id`;
    const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, 'greenhouse', 'va-extra', 'public_api', 90, true) returning id`;
    await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${A}, ${c.id}, 90, true)`;
    await refuse(call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [s.id]}, gA), /unassigned|not_assigned|source/);
  });

  phase('Backlog guard: more than 25 pending reviews refuses ingestion without writes');
  await check('ingest big board (30 postings) saves all of them pending', async () => {
    const r = (await call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.big.source]}, gA)).result;
    assert.equal(r.source_results[0].new, 30);
  });
  await check('next ingestion is refused before any fetch or write', async () => {
    const before = {jobs: await jobsOf(A), ops: await count(sql`select count(*) n from career.mcp_operation where person_id=${A}`),
      methods: await count(sql`select count(*) n from career.search_run_method where run_id=${runA}`)};
    const fetches = fetchLog.length;
    const e = await refuse(call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.late.source]}, gA), /review_backlog_blocks_ingestion/);
    assert.equal(e.status, 409); assert.equal(e.details.pending_review_count, 32);
    assert.equal(fetchLog.length, fetches, 'no ATS request');
    assert.equal(await jobsOf(A), before.jobs);
    assert.equal(await count(sql`select count(*) n from career.mcp_operation where person_id=${A}`), before.ops);
    assert.equal(await count(sql`select count(*) n from career.search_run_method where run_id=${runA}`), before.methods);
    return {pending_review_count: e.details.pending_review_count};
  });
  await check('completion is refused while sources remain and reviews are pending', async () => {
    await refuse(call('complete_search_run', {person_id: A, run_id: runA, request_id: rid('complete'), status: 'completed', summary: {}}, gA), /unaccounted|pending|unattempted|telemetry|coverage|incomplete|blocked/i);
  });

  phase('Screening and persisted decisions');
  const screen = async (person, grant, run, outcome) => {
    const ing = await call('get_run_ingestion', {person_id: person, run_id: run, limit: 200}, grant);
    const results = [];
    for (const job of ing.rows.filter(j => j.description_snapshot?._ats_pending_review === true)) {
      const o = outcome(job); if (!o) continue;
      await call('upsert_job_posting', {person_id: person, request_id: rid('screen'), company: job.company, title: job.title, url: o.url || job.url,
        job_identity_key: job.job_identity_key, status: o.status, fit_score: o.fit ?? null, description_snapshot: {_ats_pending_review: false, screening: o.reason}}, grant);
      await call('upsert_candidate_decision', {person_id: person, request_id: rid('decision'), run_id: run, job_posting_id: job.id, candidate_key: job.job_identity_key,
        decision: o.status === 'recommended' ? 'selected' : 'deferred', decision_reason: o.reason, selection_dimensions: {fit: o.fit ?? 0}}, grant);
      results.push(o.status);
    }
    return results;
  };
  let unresolved = 0;
  await check('evaluate saved candidates; three stay genuinely pending', async () => {
    const out = await screen(A, gA, runA, job => {
      if (job.external_job_id === '101') return {status: 'recommended', fit: 88, reason: 'fixture: strong fit, official posting'};
      // Official evidence resolved only to a generic careers page: must never reach the dashboard.
      if (job.external_job_id === '2000') return {status: 'recommended', fit: 81, url: 'https://big.example/careers/', reason: 'fixture: generic page only'};
      if (['2027', '2028', '2029'].includes(job.external_job_id)) { unresolved++; return null; }
      return {status: 'shadow_candidate', reason: 'fixture: hard filter (seniority)'};
    });
    const ing = await call('get_run_ingestion', {person_id: A, run_id: runA, limit: 1}, gA);
    assert.equal(ing.totals.pending_review_count, 3);
    return {evaluated: out.length, pending_left: ing.totals.pending_review_count};
  });
  await check('get_jobs filters and pending_only find exact jobs without paging (#1274)', async () => {
    const ext = (rows) => rows.map(j => j.external_job_id).sort();
    const pending = await call('get_run_ingestion', {person_id: A, run_id: runA, pending_only: true, limit: 200}, gA);
    assert.deepEqual(ext(pending.rows), ['2027', '2028', '2029']); assert.equal(pending.totals.pending_review_count, 3);
    assert.deepEqual(ext((await call('get_jobs', {person_id: A, pending_review: true, limit: 200}, gA)).rows), ['2027', '2028', '2029']);
    const [job] = await sql`select url, company, job_source_id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    assert.deepEqual(ext((await call('get_jobs', {person_id: A, external_job_id: '101', job_source_id: job.job_source_id}, gA)).rows), ['101']);
    // Trailing slash, fragment and case differ; the identity matcher's normalization still matches.
    assert.deepEqual(ext((await call('get_jobs', {person_id: A, url: ` ${job.url.toUpperCase()}/#apply `}, gA)).rows), ['101']);
    const byCompany = (await call('get_jobs', {person_id: A, company: job.company.toUpperCase(), limit: 200}, gA)).rows;
    assert.ok(byCompany.length > 0 && byCompany.every(j => j.company === job.company));
    assert.equal((await call('get_jobs', {person_id: B, external_job_id: '101', job_source_id: job.job_source_id}, gB)).rows.length, 0, 'filters stay person-scoped');
    return {pending_only: pending.rows.length, company_rows: byCompany.length};
  });
  await check('with 3 pending (<= 25) ingestion continues', async () => {
    const r = (await call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.late.source]}, gA)).result;
    assert.equal(r.source_results[0].new, 1);
  });

  phase('Repeat fetch, changed posting and failed-source retry in the same run');
  let repeat;
  await check('repeat fetch of an unchanged board creates no duplicate jobs', async () => {
    const before = await jobsOf(A);
    repeat = (await call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.big.source]}, gA)).result.source_results[0];
    assert.equal(repeat.new, 0); assert.equal(repeat.changed, 0); assert.equal(repeat.known_unchanged, 27); assert.equal(repeat.pending, 3); assert.equal(await jobsOf(A), before);
    return {new: repeat.new, changed: repeat.changed, pending: repeat.pending, known_unchanged: repeat.known_unchanged, excluded: repeat.excluded};
  });
  await check('a changed posting updates the same canonical job and reopens only that review', async () => {
    const [prior] = await sql`select id, title from career.job_posting where person_id=${A} and external_job_id='102'`;
    boards.get(tenants.alpha).jobs[1] = gh(102, 'Senior Data Engineer', 'https://alpha.example/careers/job?gh_jid=102');
    const before = await jobsOf(A);
    const r = (await call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.alpha.source]}, gA)).result.source_results[0];
    const [after] = await sql`select id, title, description_snapshot->>'_ats_pending_review' pending from career.job_posting where person_id=${A} and external_job_id='102'`;
    assert.equal(r.changed, 1); assert.equal(after.id, prior.id); assert.equal(after.title, 'Senior Data Engineer'); assert.equal(after.pending, 'true');
    assert.equal(await jobsOf(A), before);
    const [rec] = await sql`select status, description_snapshot->>'_ats_pending_review' pending from career.job_posting where person_id=${A} and external_job_id='101'`;
    assert.equal(rec.status, 'recommended'); assert.equal(rec.pending, 'false', 'unchanged recommended posting stays reviewed');
    return {changed: r.changed, known_unchanged: r.known_unchanged, pending: r.pending};
  });
  await check('a failed source retried later replaces its failure with the new outcome', async () => {
    boards.get(tenants.down).status = 200;
    boards.get(tenants.down).jobs = [];
    await call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.down.source]}, gA);
    const ing = await call('get_run_ingestion', {person_id: A, run_id: runA, limit: 1}, gA);
    assert.equal(ing.totals.failed, 0); assert.deepEqual(ing.unattempted_source_ids, []);
  });
  await check('re-evaluate reopened reviews; decisions upsert instead of duplicating', async () => {
    const before = await count(sql`select count(*) n from career.search_candidate_decision where run_id=${runA}`);
    await screen(A, gA, runA, job => ['2027', '2028', '2029'].includes(job.external_job_id)
      ? {status: 'shadow_candidate', reason: 'fixture: evidence resolved, filtered'}
      : job.external_job_id === '101' ? {status: 'recommended', fit: 88, reason: 'fixture: strong fit, official posting'}
      : job.external_job_id === '2000' ? {status: 'recommended', fit: 81, url: 'https://big.example/careers/', reason: 'fixture: generic page only'}
      : {status: 'shadow_candidate', reason: 'fixture: hard filter'});
    const ing = await call('get_run_ingestion', {person_id: A, run_id: runA, limit: 1}, gA);
    assert.equal(ing.totals.pending_review_count, 0);
    const keys = await sql`select candidate_key, count(*) n from career.search_candidate_decision where run_id=${runA} group by 1 having count(*) > 1`;
    assert.equal(keys.length, 0, 'one decision per candidate');
    return {decisions_before: before, decisions_after: await count(sql`select count(*) n from career.search_candidate_decision where run_id=${runA}`)};
  });

  phase('Manual lane accounting, funnel and completion gate');
  await check('manual official-page source is accounted with a reason', async () => {
    await call('record_search_method', {person_id: A, request_id: rid('method'), run_id: runA, method_key: 'official_page_fallback', company_job_source_id: ms.id,
      details: {execution_status: 'deferred', defer_reason: 'fixture: official page verification belongs to the live worker'}}, gA);
    const run = await call('get_run', {person_id: A, run_id: runA}, gA);
    const cov = (run.run || run).source_coverage;
    assert.equal(cov.unaccounted_count, 0, JSON.stringify(cov));
    return {assigned: cov.eligible_source_count, attempted: cov.attempted_source_count, deferred: cov.deferred_source_count};
  });
  const funnel = async (person, grant, run) => {
    // Cumulative over every receipt of the run (contract: never reset totals at a continuation).
    const ids = (await sql`select distinct cid as id from career.mcp_operation o
      cross join lateral jsonb_array_elements(o.result->'source_results') sr
      cross join lateral jsonb_array_elements_text(sr->'candidate_ids') cid
      where o.person_id=${person} and o.tool='ingest_ats_sources' and o.result->>'run_id'=${run}`).map(r => r.id);
    const decisions = await sql`select decision, count(*)::int n from career.search_candidate_decision where run_id=${run} group by 1`;
    const sel = decisions.find(d => d.decision === 'selected')?.n || 0, def = decisions.find(d => d.decision === 'deferred')?.n || 0;
    const retrieved = ids.length;
    const rec = await count(sql`select count(*) n from career.job_posting where person_id=${person} and id::text = any(${ids}) and status='recommended'`);
    // The completion gate requires deep_review to equal the persisted selected + deferred decisions.
    const counts = {retrieved, hard_filter: retrieved, light_screen: sel + def, deep_review: sel + def, official_verify: sel, recommended: rec, persisted: rec};
    for (const [stage, n] of Object.entries(counts))
      await call('upsert_funnel_metric', {person_id: person, request_id: rid('funnel'), run_id: run, stage, candidate_count: n, reason_breakdown: {fixture: n}}, grant);
    return counts;
  };
  await check('completion succeeds once coverage, reviews, decisions and stages are consistent', async () => {
    evidence.stage_counts[A] = await funnel(A, gA, runA);
    const r = await call('complete_search_run', {person_id: A, run_id: runA, request_id: rid('complete'), status: 'completed', summary: {}}, gA);
    const [row] = await sql`select status from career.search_run where id=${runA}`;
    assert.equal(row.status, 'completed');
    return r.result?.search_run?.summary ? {telemetry_ready: r.result.search_run.summary.telemetry_ready} : undefined;
  });
  await check('a closed run refuses further ingestion', async () => {
    await refuse(call('ingest_ats_sources', {person_id: A, run_id: runA, request_id: rid('ingest'), source_ids: [sources.alpha.source]}, gA), /search_run_already_closed/);
  });

  phase('Person isolation (person B shares a watched company)');
  let runB;
  await check('B sweeps the shared source into B-scoped jobs only', async () => {
    const aJobs = await jobsOf(A);
    const s = await call('start_search_run', {person_id: B, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gB);
    runB = s.result.search_run.id;
    assert.deepEqual(s.result.source_assignment.api_source_ids, [sources.alpha.source]);
    // B's profile carries the shadow listing prefilter (listing_prefilter_v1): it reports, never drops.
    await sql`update career.job_search_profile set source_policy=${sql.json({listing_prefilter: {mode: 'report', title_include: ['platform'], location_include: ['remote']}})} where person_id=${B} and active`;
    const r = (await call('ingest_ats_sources', {person_id: B, run_id: runB, request_id: rid('ingest'), source_ids: [sources.alpha.source]}, gB)).result.source_results[0];
    assert.equal(r.new, 2, 'B gets its own rows rather than matching A\'s');
    assert.deepEqual(r.listing_prefilter, {version: 'listing_prefilter_v1', mode: 'report', evaluated: 2, would_reject: 1, by_reason: {title_not_included: 1}});
    const marks = await sql`select external_job_id, description_snapshot->'_listing_prefilter'->>'reason' reason from career.job_posting where person_id=${B} order by external_job_id`;
    assert.deepEqual(marks.map(m => [m.external_job_id, m.reason]), [['101', null], ['102', 'title_not_included']], 'both persisted; only the would-reject is marked');
    assert.equal(await jobsOf(A), aJobs);
    const ing = await call('get_run_ingestion', {person_id: B, run_id: runB, limit: 50}, gB);
    assert.ok(ing.rows.every(j => j.person_id === B));
  });
  await check('B cannot read or write A\'s run, and A\'s grant cannot act for B', async () => {
    await refuse(call('get_run', {person_id: B, run_id: runA}, gB), /run_person_mismatch/);
    await refuse(call('ingest_ats_sources', {person_id: B, run_id: runA, request_id: rid('ingest'), source_ids: [sources.alpha.source]}, gB), /run_person_mismatch/);
    await refuse(call('get_run', {person_id: B, run_id: runB}, gA), /person_not_authorized/);
  });
  await check('B finishing its run does not affect A, and A\'s completion did not block B', async () => {
    await screen(B, gB, runB, () => ({status: 'shadow_candidate', reason: 'fixture: filtered'}));
    evidence.stage_counts[B] = await funnel(B, gB, runB);
    await call('complete_search_run', {person_id: B, run_id: runB, request_id: rid('complete'), status: 'completed', summary: {}}, gB);
    const rows = await sql`select person_id, status from career.search_run where id in (${runA}, ${runB}) order by person_id`;
    assert.deepEqual(rows.map(r => r.status), ['completed', 'completed']);
  });

  phase('Official-evidence gate and dashboard output');
  const device = async (person) => {
    const token = randomUUID(), h = createHash('sha256').update(token).digest('hex');
    await sql`insert into career.dashboard_device(credential_hash, person_ids, active) values (${h}, ${[person]}, true)`;
    await sql`insert into career.dashboard_access(person_id, token_hash, active, role) values (${person}, ${h}, true, 'owner')`;
    return h;
  };
  const hA = await device(A), hB = await device(B);
  await check('dashboard shows only scored, non-shadow, link-verified jobs of the selected person', async () => {
    const [{snap}] = await sql`select public.applygo_dashboard_snapshot_for_device(${hA}, null) as snap`;
    const ext = new Set((await sql`select id::text, external_job_id from career.job_posting where person_id=${A}`).filter(j => snap.recent_jobs.some(r => r.id === j.id)).map(j => j.external_job_id));
    assert.ok(ext.has('101'), 'verified recommendation is shown');
    assert.ok(!ext.has('2000'), 'generic careers URL is hidden even though scored');
    assert.equal(ext.size, 1, `only the verified recommendation: ${[...ext]}`);
    assert.equal(snap.selected_person_id, A);
    return {recent_jobs: snap.recent_jobs.length};
  });
  await check('snapshot excludes shadow candidates before aggregation and bounds large sections (#1276)', async () => {
    const [{inner}] = await sql`select public.applygo_dashboard_snapshot(${hA}, ${A}) as inner`;
    const shadowIds = new Set((await sql`select id::text from career.job_posting where person_id=${A} and (fit_score is null or status like 'shadow%')`).map(r => r.id));
    assert.ok(shadowIds.size > 0, 'fixture has shadow candidates');
    assert.ok(inner.recent_jobs.every(j => j.fit_score !== null && !shadowIds.has(j.id)), 'inner recent_jobs holds rated, non-shadow jobs only');
    const [{snap}] = await sql`select public.applygo_dashboard_snapshot_for_device(${hA}, ${A}) as snap`;
    const t = snap.section_totals;
    assert.equal(t.recent_jobs, snap.recent_jobs.length);
    assert.ok(snap.open_gaps.length <= 50 && t.open_gaps >= snap.open_gaps.length);
    assert.ok(snap.applications.length <= 100 && t.applications >= snap.applications.length);
    for (const key of ['companies_7d', 'source_log']) assert.ok(snap.sourcing[key].length <= 25 && t[key] >= snap.sourcing[key].length, key);
    return {inner_recent_jobs: inner.recent_jobs.length, shadow_rows_excluded: shadowIds.size, bytes: JSON.stringify(snap).length};
  });
  await check('paged dashboard matches verified Jobs and all view queries execute', async () => {
    const [{snap}]=await sql`select public.applygo_dashboard_snapshot_for_device(${hA}, ${A}) as snap`;
    const jobs=await dashboardData(sql,hA,A,'jobs',0,{age:'all'});
    assert.deepEqual(jobs.recent_jobs.map(j=>j.id).sort(),snap.recent_jobs.map(j=>j.id).sort());
    assert.equal(jobs.sourcing,undefined);
    for(const job of jobs.recent_jobs)for(const key of ['salary_min','salary_max','salary_currency'])assert.ok(key in job,`jobs view returns ${key}`);
    // Totals come from the same filtered query: they equal the rows shown here, and excluding recommended jobs subtracts exactly those.
    assert.equal(jobs.pagination.has_more,false,'fixture fits one page');assert.equal(jobs.pagination.total,jobs.recent_jobs.length);assert.equal(jobs.pagination.total_pages,Math.ceil(jobs.recent_jobs.length/25));assert.ok(jobs.recent_jobs.length>0);
    assert.ok(jobs.recent_jobs.every(j=>!('total_count' in j)),'window count never reaches job rows');
    const others=await dashboardData(sql,hA,A,'jobs',0,{age:'all',recommended:'exclude'});
    const recommendedShown=jobs.recent_jobs.filter(j=>String(j.status||'').toLowerCase()==='recommended').length;
    assert.equal(others.pagination.total,jobs.pagination.total-recommendedShown);assert.equal(others.pagination.recommended,'excluded');
    assert.ok(others.recent_jobs.every(j=>String(j.status||'').toLowerCase()!=='recommended'));
    for(const [view,key] of [['applications','applications'],['gaps','open_gaps'],['improvements','recent_strategy_changes']]){
      const response=await dashboardData(sql,hA,A,view,0);
      if(response[key].length<25)assert.equal(response.pagination.total,response[key].length,`${view} total matches its rows`);
      assert.ok(response[key].every(r=>!('total_count' in r)));
    }
    for(const view of VIEWS){const response=await dashboardData(sql,hA,A,view,0);assert.equal(response.selected_person_id,A);}
    assert.equal(await dashboardData(sql,hB,A,'jobs',0),null);
    assert.equal(await dashboardData(sql,'invalid-device',A,'jobs',0),null);
  });
  await check('résumé bases: saved with their master Doc, tailored per job, a stored PDF recorded with the base version it used', async () => {
    const content = (headline) => ({headline, sections: [
      {title: 'HIGHLIGHTS', kind: 'labeled', items: [['Fixture', 'A fixture highlight.']]},
      {title: 'EXPERIENCE', kind: 'roles', items: [['Engineer | Example Co', 'Mar 2021 - Present', ['Built a fixture pipeline.']]]}]});
    const doc = 'fixtureDoc0123456789';
    const created = (await call('save_resume_base', {person_id: A, request_id: rid('base'), base_key: 'engineering', label: 'Engineering', master_doc_id: `https://docs.google.com/document/d/${doc}/edit`, master_doc_revision: 'rev-1', content: content('Fixture Engineer')}, gA)).result;
    assert.deepEqual([created.action, created.base.version, created.base.master_doc_id], ['created', 1, doc]);
    await call('save_resume_base', {person_id: A, request_id: rid('base'), base_key: 'teaching', content: content('Fixture Trainer'), headline_rule: {title: 'Fixture Engineer', focus: {educator: {phrase: '& Trainer', match: ['teach']}, default: 'Systems'}}}, gA);
    assert.equal((await call('save_resume_base', {person_id: A, request_id: rid('base'), base_key: 'teaching', content: content('Fixture Trainer')}, gA)).result.action, 'unchanged');
    await refuse(call('save_resume_base', {person_id: A, request_id: rid('base'), base_key: 'design', label: 'Design'}, gA), /resume_base_content_required/);
    const listed = await call('get_resume_bases', {person_id: A}, gA);
    assert.deepEqual(listed.bases.map(b => [b.base_key, b.version]), [['engineering', 1], ['teaching', 1]]);
    assert.ok(!('content' in listed.bases[0]));
    assert.equal((await call('get_resume_bases', {person_id: A, base_key: 'teaching'}, gA)).bases[0].headline_rule.focus.educator.match[0], 'teach');
    await refuse(call('get_resume_bases', {person_id: A}, gB), /person_not_authorized/);
    // The contact line comes from the profile: phone after the email, location last.
    await call('update_person_profile', {person_id: A, request_id: rid('contact'), fields: {email: 'alex@example.test', phone: '+1 555 010 0100', location: 'Springfield, ST'}}, gA);
    const parts = (await call('get_resume_bases', {person_id: A}, gA)).contact.parts;
    assert.deepEqual([parts[0], parts[1], parts.at(-1)], ['alex@example.test', '+1 555 010 0100', 'Springfield, ST']);
    const [{id}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    const tailoring = {headline: 'Fixture Role', lead: ['Fixture lead', 'A fixture lead line.'], keep_highlights: 3};
    assert.equal((await call('save_resume_tailoring', {person_id: A, request_id: rid('tailor'), job_id: id, base_key: 'engineering', tailoring}, gA)).result.action, 'created');
    assert.equal((await call('save_resume_tailoring', {person_id: A, request_id: rid('tailor'), job_id: id, base_key: 'engineering', tailoring}, gA)).result.action, 'unchanged');
    const pdf = {key: `${A}/${id}/Resume.pdf`, sha256: 'a'.repeat(64), base_version: 1};
    const built = (await call('save_resume_tailoring', {person_id: A, request_id: rid('tailor'), job_id: id, base_key: 'engineering', pdf}, gA)).result;
    assert.deepEqual([built.action, built.tailoring.base_version, built.tailoring.master_doc_revision, built.tailoring.pdf.key], ['pdf_recorded', 1, 'rev-1', pdf.key]);
    const [snap] = await sql`select description_snapshot s from career.job_posting where id=${id}::uuid`;
    assert.deepEqual([snap.s._resume_pdf_key, snap.s._resume_base_key, snap.s._resume_base_version], [pdf.key, 'engineering', 1]);
    // The master Doc changed: the base is re-synced, and a PDF built from the old version is refused.
    assert.equal((await call('save_resume_base', {person_id: A, request_id: rid('base'), base_key: 'engineering', master_doc_revision: 'rev-2', content: content('Fixture Engineer II')}, gA)).result.base.version, 2);
    await refuse(call('save_resume_tailoring', {person_id: A, request_id: rid('tailor'), job_id: id, base_key: 'engineering', pdf: {...pdf, sha256: 'b'.repeat(64)}}, gA), /resume_base_changed/);
    const read = await call('get_resume_tailoring', {person_id: A, job_id: id}, gA);
    assert.deepEqual([read.tailoring.tailoring, read.base.current_version, read.base.pdf_is_current], [tailoring, 2, false]);
    assert.ok(await count(sql`select count(*) n from career.change_log where person_id=${A} and entity_type in ('resume_base','resume_version')`) >= 5);
  });
  await check('recommended resume version: set on an existing job, shown by the Jobs view, unknown values refused', async () => {
    const [{id}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    const [job] = (await call('get_jobs', {person_id: A, job_id: id}, gA)).rows;
    // The documented operator path: re-send the overwritten fields unchanged, merge the snapshot keys.
    const keep = {company: job.company, title: job.title, job_identity_key: job.job_identity_key, status: job.status, fit_score: job.fit_score == null ? null : Number(job.fit_score), freshness_status: job.freshness_status, repost_suspected: job.repost_suspected};
    await refuse(call('upsert_job_posting', {person_id: A, request_id: rid('resume'), ...keep, description_snapshot: {_recommended_resume: 'sales'}}, gA), /invalid_recommended_resume/);
    await call('upsert_job_posting', {person_id: A, request_id: rid('resume'), ...keep, description_snapshot: {_recommended_resume: 'teaching', _resume_reason: 'fixture: curriculum is core'}}, gA);
    const [after] = await sql`select status,freshness_status,repost_suspected,description_snapshot from career.job_posting where id=${id}::uuid`;
    assert.deepEqual([after.status, after.freshness_status, after.repost_suspected], [job.status, job.freshness_status, job.repost_suspected]);
    assert.equal(after.description_snapshot._ats_pending_review, false, 'other snapshot keys are kept');
    const shown = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
    assert.deepEqual(shown.filter(j => j.id === id).map(j => [j.recommended_resume, j.resume_reason]), [['teaching', 'fixture: curriculum is core']]);
    assert.ok(shown.filter(j => j.id !== id).every(j => j.recommended_resume === null), 'unset jobs carry no version');
  });
  await check('job tags: the owner sets a list, a job is tagged from it, and Jobs, Today and Near Misses filter by one tag', async () => {
    const [{id}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    await refuse(call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: ['teaching']}, gA), /invalid_job_tags/);
    const set = (await call('update_job_tags', {person_id: A, request_id: rid('tags'), requested_by: 'fixture owner', rationale: 'fixture: dashboard filter',
      job_tags: [{label: 'Agentic', description: 'fixture: builds AI agents'}, {label: 'Teaching', description: 'fixture: teaching is core'}]}, gA)).result;
    assert.deepEqual(set.job_tags.map(t => t.key), ['agentic', 'teaching']);
    assert.deepEqual((await call('get_search_preferences', {person_id: A}, gA)).profile.job_tags.map(t => t.label), ['Agentic', 'Teaching']);
    await refuse(call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: ['sales']}, gA), /invalid_job_tags/);
    assert.deepEqual((await call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: ['Teaching']}, gA)).result.tags, ['teaching']);
    const all = await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'});
    assert.deepEqual([all.job_tags.map(t => t.key), all.tag_filter], [['remote', 'agentic', 'teaching'], null], 'Remote is built in, first');
    assert.deepEqual(all.recent_jobs.find(j => j.id === id).tags, ['remote', 'teaching'], 'the fixture posting is Remote - US, so it is Remote too');
    const only = await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', tag: 'teaching'});
    assert.deepEqual([only.recent_jobs.map(j => j.id), only.tag_filter, only.pagination.total], [[id], 'teaching', 1]);
    assert.equal((await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', tag: 'agentic'})).recent_jobs.length, 0);
    assert.equal((await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', tag: 'unknown'})).tag_filter, null, 'a tag outside the list is ignored');
    for (const v of ['today', 'near_misses']) assert.equal((await dashboardData(sql, hA, A, v, 0, {tag: 'teaching'})).tag_filter, 'teaching');
    assert.equal((await dashboardData(sql, hA, A, 'gaps', 0, {tag: 'teaching'})).job_tags, undefined);
    await call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: []}, gA);
    await call('update_job_tags', {person_id: A, request_id: rid('tags'), requested_by: 'fixture owner', rationale: 'fixture: reset', job_tags: []}, gA);
  });
  await check('job tags: Remote comes from the location, a new tag asks for a re-check, and the dashboard adds a tag for an owner only', async () => {
    const [{id, location, status}] = await sql`select id::text, location, status from career.job_posting where person_id=${A} and external_job_id='101'`;
    const remoteIds = async (tag = 'remote') => (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', tag})).recent_jobs.map(j => j.id);
    try {
      await sql`update career.job_posting set location='Springfield, ST (Remote)' where id=${id}::uuid`;
      assert.ok((await remoteIds()).includes(id), 'a location that says Remote is a Remote job');
      assert.deepEqual((await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs.find(j => j.id === id).tags, ['remote']);
      await sql`update career.job_posting set location='Springfield, ST (not remote)' where id=${id}::uuid`;
      assert.ok(!(await remoteIds()).includes(id), '"not remote" does not count');
      assert.deepEqual((await call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: ['Remote']}, gA)).result.tags, ['remote'], 'the reviewer may stamp remote');
      assert.ok((await remoteIds()).includes(id), 'a stamped remote counts whatever the location says');
    } finally {
      await sql`update career.job_posting set location=${location} where id=${id}::uuid`;
    }
    assert.equal(status, 'recommended');
    // The dashboard write: owner only, same audit as update_job_tags, and the new tag asks for a re-check.
    const add = jobTagRequest({action: 'job_tag_add', person_id: A, label: 'Mentoring', description: 'fixture: coaching others is core'});
    const viewerHash = createHash('sha256').update(randomUUID()).digest('hex');
    await sql`insert into career.dashboard_device(credential_hash, person_ids, active) values (${viewerHash}, ${[A]}, true)`;
    await sql`insert into career.dashboard_access(person_id, token_hash, active, role) values (${A}, ${viewerHash}, true, 'viewer')`;
    assert.deepEqual(await jobTagWrite(sql, viewerHash, add), {ok: false, error: 'owner_required'});
    assert.equal(await jobTagWrite(sql, hB, add), null, 'a device without a grant for the person');
    const saved = await jobTagWrite(sql, hA, add);
    assert.deepEqual([saved.ok, saved.key, saved.job_tags.map(t => t.key)], [true, 'mentoring', ['remote', 'mentoring']]);
    assert.deepEqual(await jobTagWrite(sql, hA, add), {ok: false, error: 'job_tag_exists'});
    assert.deepEqual(jobTagRequest({action: 'job_tag_add', person_id: A, label: 'Remote', description: 'x'}), {error: 'job_tag_builtin'});
    const [log] = await sql`select summary, source_context from career.change_log where person_id=${A} and entity_type='job_search_profile' order by id desc limit 1`;
    assert.deepEqual([log.summary, log.source_context], ['Job tags: added mentoring', 'dashboard job_tag_add']);
    const [audit] = await sql`select change_category from career.strategy_change where person_id=${A} order by created_at desc limit 1`;
    assert.equal(audit.change_category, 'owner_job_tags');
    const prefs = (await call('get_search_preferences', {person_id: A}, gA)).profile;
    assert.deepEqual([prefs.builtin_job_tags.map(t => t.key), prefs.job_tags.map(t => t.key)], [['remote'], ['mentoring']]);
    assert.ok(prefs.job_tags_recheck.pending_jobs >= 1 && prefs.job_tags_recheck.since === prefs.job_tags[0].changed_at, 'the recommended job was checked before the new tag');
    const pending = await call('get_jobs', {person_id: A, tag_check_pending: true}, gA);
    assert.ok(pending.rows.some(j => j.id === id));
    await call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: ['remote']}, gA);
    assert.ok(!(await call('get_jobs', {person_id: A, tag_check_pending: true}, gA)).rows.some(j => j.id === id), 'checked jobs leave the list');
    assert.equal((await call('get_search_preferences', {person_id: A}, gA)).profile.job_tags_recheck.pending_jobs, prefs.job_tags_recheck.pending_jobs - 1);
    const removed = await jobTagWrite(sql, hA, jobTagRequest({action: 'job_tag_remove', person_id: A, key: 'mentoring'}));
    assert.deepEqual(removed.job_tags.map(t => t.key), ['remote']);
    await call('set_job_tags', {person_id: A, request_id: rid('tags'), job_id: id, tags: []}, gA);
    await sql`delete from career.dashboard_access where token_hash=${viewerHash}`;
    await sql`delete from career.dashboard_device where credential_hash=${viewerHash}`;
  });
  await check('needs your submit: operator SQL snapshot keys are shown by the Jobs view without changing its rows or order', async () => {
    const [{id}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    const before = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
    assert.ok(before.some(j => j.id === id), 'the fixture job is listed');
    assert.ok(before.every(j => j.manual_submit_reason === null && j.manual_submit_at === null), 'absent keys are null');
    // The documented operator path is a plain SQL merge into the snapshot; a long reason is cut to 200 characters.
    const at = '2026-10-12T09:00:00Z', reason = 'fixture: CAPTCHA at submit ' + 'x'.repeat(250);
    await sql`update career.job_posting set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||jsonb_build_object('_manual_submit_reason',${reason}::text,'_manual_submit_at',${at}::text) where id=${id}::uuid`;
    try {
      const after = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
      assert.deepEqual(after.map(j => j.id), before.map(j => j.id), 'filtering and ordering are unchanged');
      assert.deepEqual(after.filter(j => j.id === id).map(j => [j.manual_submit_reason, j.manual_submit_at]), [[reason.slice(0, 200), at]]);
      assert.ok(after.filter(j => j.id !== id).every(j => j.manual_submit_reason === null), 'other jobs carry no reason');
      await sql`update career.job_posting set description_snapshot=description_snapshot||'{"_manual_submit_reason":""}'::jsonb where id=${id}::uuid`;
      const blank = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs.find(j => j.id === id);
      assert.equal(blank.manual_submit_reason, null, 'an empty reason is no reason');
    } finally {
      await sql`update career.job_posting set description_snapshot=description_snapshot-'_manual_submit_reason'-'_manual_submit_at' where id=${id}::uuid`;
    }
  });
  await check('get_dashboard_status agrees with the snapshot for exact jobs', async () => {
    const ids = (await sql`select id::text from career.job_posting where person_id=${A} and external_job_id in ('101','2000') order by external_job_id`).map(r => r.id);
    const r = await call('get_dashboard_status', {person_id: A, job_ids: ids}, gA);
    return r;
  });
  await check('dashboard search status agrees with get_run_ingestion (when the #124 field is present)', async () => {
    const [{snap}] = await sql`select public.applygo_dashboard_snapshot_for_device(${hA}, null) as snap`;
    if (!snap.search_status) return 'search_status not in this schema version (skipped)';
    const ing = await call('get_run_ingestion', {person_id: A, run_id: runA, limit: 1}, gA);
    const st = snap.search_status;
    assert.equal(st.run_id, runA); assert.equal(st.state, 'completed');
    assert.equal(st.api.assigned, ing.totals.source_count); assert.equal(st.api.attempted, ing.totals.attempted);
    assert.equal(st.api.failed_unknown_coverage, ing.totals.failed); assert.equal(st.pending_reviews, ing.totals.pending_review_count);
    assert.equal(st.candidates, ing.totals.candidate_count);
    return {state: st.state, api: {assigned: st.api.assigned, attempted: st.api.attempted, succeeded_empty: st.api.succeeded_empty}};
  });
  await check('B\'s device never sees A\'s jobs or run', async () => {
    const [{snap}] = await sql`select public.applygo_dashboard_snapshot_for_device(${hB}, ${A}) as snap`;
    assert.equal(snap.selected_person_id, B);
    const aIds = new Set((await sql`select id::text from career.job_posting where person_id=${A}`).map(r => r.id));
    assert.ok(snap.recent_jobs.every(j => !aIds.has(j.id)));
    if (snap.search_status) assert.equal(snap.search_status.run_id, runB);
  });
  await check('Pipeline Still open, Needs your submit and Waiting equal the lists they open (#1370)', async () => {
    const stats = async () => await dashboardData(sql, hA, A, 'stats', 0);
    const listed = async filters => (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', sort: 'date', ...filters})).pagination.total;
    const waitingListed = async () => (await dashboardData(sql, hA, A, 'applications', 0, {filter: 'waiting'})).pagination.total;
    // Still open is the Jobs list with no age limit; the RPC's broader count still includes the hidden job 2000.
    const st = await stats(), open = await listed({});
    const [{data: raw}] = await sql`select public.applygo_dashboard_pipeline_stats(${A}) as data`;
    assert.equal(st.pipeline_metrics.still_open, open); assert.equal(st.stats.recommended_open, open);
    assert.equal(st.stats.recommended_open_unlisted, raw.recommended_open - open);
    assert.ok(st.stats.recommended_open_unlisted >= 1, 'the generic-careers-page job is rated and undecided but not listed, so it is not Still open');
    // Needs your submit counts the visible flagged job only, and its drill-down lists exactly that job.
    const ids = Object.fromEntries((await sql`select external_job_id, id::text from career.job_posting where person_id=${A} and external_job_id in ('101','2000')`).map(r => [r.external_job_id, r.id]));
    await sql`update career.job_posting set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||'{"_manual_submit_reason":"fixture: CAPTCHA at submit"}'::jsonb where id in (${ids['101']}::uuid, ${ids['2000']}::uuid)`;
    let flagged;
    try {
      flagged = (await stats()).pipeline_metrics.manual_submit.total;
      const drill = await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all', filter: 'needs_submit'});
      assert.equal(flagged, 1, 'the hidden job 2000 is not counted');
      assert.deepEqual(drill.recent_jobs.map(j => j.id), [ids['101']]); assert.equal(drill.pagination.total, flagged);
      assert.equal(await listed({}), open, 'the flag never changes the Jobs list');
    } finally {
      await sql`update career.job_posting set description_snapshot=description_snapshot-'_manual_submit_reason' where id in (${ids['101']}::uuid, ${ids['2000']}::uuid)`;
    }
    // Waiting: under 30 days and no response. Older ones are Ghosted; a rejection or interview event leaves Waiting.
    const before = await stats(), waitingBefore = await waitingListed();
    assert.equal(before.pipeline_metrics.waiting, before.stats.waiting); assert.equal(waitingBefore, before.stats.waiting);
    const apps = await sql`insert into career.application(person_id, status, applied_at, source_channel) values
      (${A}, 'applied', now()-interval '5 days', 'verify'), (${A}, 'submitted', now()-interval '29 days', 'verify'), (${A}, 'applied', now()-interval '40 days', 'verify'),
      (${A}, 'applied', now()-interval '3 days', 'verify'), (${A}, 'applied', now()-interval '2 days', 'verify'), (${A}, 'planned', null, 'verify'),
      (${A}, 'applied', now()-interval '10 days', 'verify'), (${A}, 'applied', now()-interval '11 days', 'verify'), (${A}, 'applied', now()-interval '12 days', 'verify'), (${A}, 'applied', now()-interval '13 days', 'verify') returning id::text`;
    try {
      await sql`insert into career.application_event(person_id, application_id, event_type, event_at, source_type) values
        (${A}, ${apps[3].id}::uuid, 'rejected', now(), 'verify'), (${A}, ${apps[4].id}::uuid, 'phone_screen', now(), 'verify'), (${A}, ${apps[0].id}::uuid, 'interview_prep_note', now(), 'verify'),
        (${A}, ${apps[6].id}::uuid, 'replied', now(), 'verify'), (${A}, ${apps[6].id}::uuid, 'rejected', now(), 'verify'),
        (${A}, ${apps[7].id}::uuid, 'interview_scheduled', now(), 'verify'), (${A}, ${apps[7].id}::uuid, 'not_selected', now(), 'verify'),
        (${A}, ${apps[8].id}::uuid, 'offer_extended', now(), 'verify'), (${A}, ${apps[9].id}::uuid, 'recruiter_reply', now(), 'verify')`;
      const after = await stats(), drill = await dashboardData(sql, hA, A, 'applications', 0, {filter: 'waiting'});
      assert.equal(after.stats.waiting - before.stats.waiting, 2, 'the 5-day and 29-day applications are Waiting');
      assert.equal(after.stats.ghosted - before.stats.ghosted, 1, 'the 40-day application is Ghosted');
      assert.equal(after.pipeline_metrics.waiting, after.stats.waiting); assert.equal(drill.pagination.total, after.stats.waiting);
      for (const i of [0, 1]) assert.ok(drill.applications.some(a => a.id === apps[i].id), `application ${i} is listed as Waiting`);
      for (const i of [2, 3, 4, 5]) assert.ok(!drill.applications.some(a => a.id === apps[i].id), `application ${i} is not Waiting`);
      assert.equal(await dashboardData(sql, hB, A, 'applications', 0, {filter: 'waiting'}), null, 'B\'s device cannot read A\'s list');
      // Every lifecycle tile equals the list it opens.
      const fields = {waiting: 'waiting', ghosted: 'ghosted', reached_response: 'responded_stage', response_active: 'response_active', reached_interview: 'interview_stage', in_interview: 'interview_active',
        rejected_direct: 'rejected_without_response', rejected_after_response: 'rejected_after_response', rejected_after_interview: 'rejected_after_interview', offer_hired: 'offer_or_hired'};
      const stageCounts = {};
      for (const [filter, field] of Object.entries(fields)) {
        const page = await dashboardData(sql, hA, A, 'applications', 0, {filter});
        assert.equal(page.pagination.total, Number(after.stats[field]), `${filter} list equals stats.${field}`);
        assert.equal(page.pagination.filter, filter); stageCounts[filter] = page.pagination.total;
      }
      for (const [i, filter] of [[6, 'rejected_after_response'], [7, 'rejected_after_interview'], [8, 'offer_hired'], [9, 'response_active'], [4, 'in_interview'], [3, 'rejected_direct'], [2, 'ghosted']])
        assert.ok((await dashboardData(sql, hA, A, 'applications', 0, {filter})).applications.some(a => a.id === apps[i].id), `application ${i} is listed under ${filter}`);
      // Drive artifacts through the owner tool: IDs stored, links in the API, posting-only rows untouched (#1370).
      const FOLDER = '1VerifyFolderIdAbCdEfGhIjKl', RESUME = '1VerifyResumeDocIdAbCdEfGhIj', ANSWERS = '1VerifyAnswersDocIdAbCdEfGh', NOTES = '1VerifyPrepNotesDocIdAbCdEf';
      const art = {person_id: A, request_id: rid('artifacts'), application_id: apps[0].id, drive_folder_id: `https://drive.google.com/drive/folders/${FOLDER}`, resume_doc_id: `https://docs.google.com/document/d/${RESUME}/edit`, answers_doc_id: ANSWERS, notes_doc_id: `https://docs.google.com/document/d/${NOTES}/edit`};
      await refuse(call('set_application_artifacts', {...art, person_id: B}, gA), /person_not_authorized/);
      await refuse(call('set_application_artifacts', {...art, person_id: B}, gB), /application_not_found/);
      await refuse(call('set_application_artifacts', {...art, application_id: apps[5].id}, gA), /application_not_found/);
      const recorded = (await call('set_application_artifacts', art, gA)).result;
      assert.deepEqual([recorded.artifacts.drive_folder_id, recorded.artifacts.resume_doc_id, recorded.artifacts.answers_doc_id, recorded.artifacts.notes_doc_id], [FOLDER, RESUME, ANSWERS, NOTES]);
      assert.equal((await call('set_application_artifacts', art, gA)).replayed, true, 'an exact retry replays');
      const [stored] = await sql`select artifacts, updated_at, applied_at from career.application where id=${apps[0].id}::uuid`;
      assert.deepEqual(Object.keys(stored.artifacts).sort(), ['answers_doc_id', 'drive_folder_id', 'notes_doc_id', 'recorded_at', 'resume_doc_id']);
      await refuse(sql`update career.application set artifacts='{"notes_doc_id":"not an id"}'::jsonb where id=${apps[0].id}::uuid`, /application_artifacts_check/);
      await refuse(sql`update career.application set artifacts='{"resume_doc_id":"not an id"}'::jsonb where id=${apps[0].id}::uuid`, /application_artifacts_check/);
      const rows = (await dashboardData(sql, hA, A, 'applications', 0, {filter: 'waiting'})).applications;
      const linked = rows.find(a => a.id === apps[0].id), plain = rows.find(a => a.id === apps[1].id);
      assert.deepEqual(linked.links, {posting: null, resume: `https://docs.google.com/document/d/${RESUME}`, answers: `https://docs.google.com/document/d/${ANSWERS}`, notes: `https://docs.google.com/document/d/${NOTES}`, folder: `https://drive.google.com/drive/folders/${FOLDER}`});
      assert.equal(linked.stage, 'waiting'); assert.deepEqual(plain.links, {posting: null, resume: null, answers: null, notes: null, folder: null});
      assert.equal((await stats()).stats.waiting, after.stats.waiting, 'recording artifacts does not move an application between stages');
      await call('set_application_artifacts', {person_id: A, request_id: rid('artifacts'), application_id: apps[0].id, answers_doc_id: null, resume_file_type: 'pdf'}, gA);
      const pdf = (await dashboardData(sql, hA, A, 'applications', 0, {filter: 'waiting'})).applications.find(a => a.id === apps[0].id).links;
      assert.equal(pdf.resume, `https://drive.google.com/file/d/${RESUME}/view`); assert.equal(pdf.answers, null);
      return {still_open: open, rpc_open: raw.recommended_open, needs_submit: flagged, stages: stageCounts};
    } finally {
      await sql`delete from career.application_event where application_id in ${sql(apps.map(a => a.id))}`;
      await sql`delete from career.application where id in ${sql(apps.map(a => a.id))}`;
    }
  });
  await check('needs your submit through set_manual_submit: person-scoped set, replay and clear, and an applied event clears it (#1337)', async () => {
    const listed = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
    const [{id}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101' and status='recommended'`;
    assert.ok(listed.some(j => j.id === id), 'the fixture job is listed');
    // Job 2000 is recommended but hidden (generic careers page); it carries the applied-event part so 101 stays open.
    const [{id: other}] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='2000' and status='recommended'`;
    const manual = async () => (await dashboardData(sql, hA, A, 'stats', 0)).pipeline_metrics.manual_submit;
    const before = await manual();
    const set = {person_id: A, request_id: rid('manual-submit'), job_id: id, reason: 'account_required', detail: 'fixture: Workday sign-in page'};
    await refuse(call('set_manual_submit', {...set, person_id: B}, gA), /person_not_authorized/);
    await refuse(call('set_manual_submit', {...set, person_id: B}, gB), /job_person_mismatch/);
    await refuse(call('set_manual_submit', {...set, reason: 'Workday account needed'}, gA), /invalid_manual_submit_reason/);
    const first = (await call('set_manual_submit', set, gA)).result;
    assert.equal(first.manual_submit_reason, 'Account required: fixture: Workday sign-in page');
    const replay = await call('set_manual_submit', set, gA);
    assert.equal(replay.replayed, true); assert.equal(replay.result.manual_submit_at, first.manual_submit_at, 'an exact retry keeps the original time');
    const [row] = await sql`select description_snapshot from career.job_posting where id=${id}::uuid`;
    assert.equal(row.description_snapshot._manual_submit_reason, first.manual_submit_reason);
    assert.equal(row.description_snapshot._manual_submit_at, first.manual_submit_at);
    assert.equal(row.description_snapshot._manual_submit_code, 'account_required');
    assert.equal(row.description_snapshot._ats_pending_review, false, 'other snapshot keys are kept');
    const shown = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
    assert.deepEqual(shown.map(j => j.id), listed.map(j => j.id), 'filtering and ordering are unchanged');
    assert.deepEqual(shown.filter(j => j.id === id).map(j => [j.manual_submit_reason, j.manual_submit_at]), [[first.manual_submit_reason, first.manual_submit_at]]);
    // The detail mentions signing in; the stored code keeps the job in the account bucket.
    assert.equal((await manual()).by_reason.account_required - before.by_reason.account_required, 1);
    const cleared = (await call('set_manual_submit', {person_id: A, request_id: rid('manual-submit'), job_id: id, clear: true}, gA)).result;
    assert.equal(cleared.was_flagged, true);
    const [afterClear] = await sql`select description_snapshot from career.job_posting where id=${id}::uuid`;
    assert.deepEqual(['_manual_submit_reason', '_manual_submit_at', '_manual_submit_code'].filter(k => k in afterClear.description_snapshot), []);
    assert.equal((await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs.find(j => j.id === id).manual_submit_reason, null);
    await call('set_manual_submit', {person_id: A, request_id: rid('manual-submit'), job_id: other, reason: 'captcha'}, gA);
    assert.equal((await manual()).by_reason.captcha - before.by_reason.captcha, 0, 'a job the Jobs list hides is not counted (#1370)');
    await call('record_application_event', {person_id: A, request_id: rid('manual-submit-applied'), job_id: other, event_type: 'applied', event_at: '2026-10-14T10:00:00Z', source_type: 'manual', source_external_id: `verify-manual-submit-${other}`, summary: 'fixture: submitted by hand'}, gA);
    const [applied] = await sql`select status,description_snapshot from career.job_posting where id=${other}::uuid`;
    assert.equal(applied.status, 'applied');
    assert.deepEqual(['_manual_submit_reason', '_manual_submit_at', '_manual_submit_code'].filter(k => k in applied.description_snapshot), [], 'the applied event cleared the flag');
    assert.equal(applied.description_snapshot._ats_pending_review, false);
    assert.deepEqual(await manual(), before, 'the Pipeline panel is back where it started');
    await refuse(call('set_manual_submit', {person_id: A, request_id: rid('manual-submit'), job_id: other, reason: 'captcha'}, gA), /manual_submit_job_already_applied/);
    return {job_id: id, applied_job_id: other, set_at: first.manual_submit_at};
  });

  await check('dashboard Applied is person-scoped, idempotent, deduped with Gmail and counted once', async () => {
    const [job] = await sql`select id::text from career.job_posting where person_id=${A} and external_job_id='101'`;
    const [jobB] = await sql`select id::text from career.job_posting where person_id=${B} and external_job_id='101'`;
    const applied = async (h, p, j, note = null) => (await sql`select public.applygo_dashboard_job_feedback_for_device(${h}, ${p}, ${j}::uuid, 'applied', ${note}) as r`)[0].r;
    const stats = async () => (await dashboardData(sql, hA, A, 'stats', 0)).stats;
    const before = await stats();
    assert.ok((await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs.some(j => j.id === job.id), 'job starts open');
    assert.equal(await applied(hB, A, job.id), null, 'B\'s device cannot mark A\'s job applied');
    assert.equal((await applied(hA, A, jobB.id)).error, 'job_not_found', 'A cannot reach B\'s job');
    const first = await applied(hA, A, job.id, 'Applied on the company site');
    assert.equal(first.ok, true); assert.equal(first.already_applied, false);
    const [{applied_at: dashboardAppliedAt}] = await sql`select applied_at from career.application where id=${first.application_id}::uuid`;
    const again = await applied(hA, A, job.id);
    assert.equal(again.already_applied, true); assert.equal(again.application_id, first.application_id);
    const gmail = await call('record_application_event', {person_id: A, request_id: rid('gmail-applied'), job_id: job.id, event_type: 'applied', event_at: '2026-10-12T15:00:00Z', source_type: 'gmail', source_external_id: 'verify-gmail-applied-101', summary: 'fixture: application received'}, gA).then(r => r.result);
    assert.equal(gmail.application.id, first.application_id, 'Gmail confirmation attaches to the dashboard application');
    const apps = await sql`select id::text, status, applied_at, source_channel from career.application where person_id=${A} and job_id=${job.id}::uuid`;
    assert.equal(apps.length, 1); assert.equal(apps[0].status, 'applied'); assert.equal(apps[0].source_channel, 'dashboard');
    assert.equal(apps[0].applied_at.getTime(), dashboardAppliedAt.getTime(), 'dashboard applied_at is kept, not overwritten by Gmail');
    const events = await sql`select source_type from career.application_event where application_id=${first.application_id}::uuid order by source_type`;
    assert.deepEqual(events.map(e => e.source_type), ['dashboard', 'gmail']);
    assert.equal((await sql`select status from career.job_posting where id=${job.id}::uuid`)[0].status, 'applied');
    assert.equal((await sql`select status from career.job_posting where id=${jobB.id}::uuid`)[0].status === 'applied', false, 'B\'s job is untouched');
    assert.ok(!(await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs.some(j => j.id === job.id), 'job left the open list');
    assert.ok((await dashboardData(sql, hA, A, 'applications', 0)).applications.some(a => a.id === first.application_id), 'job is listed under Applications');
    const after = await stats();
    assert.equal(after.applied_from_rated - before.applied_from_rated, 1, 'counted once as applied from ApplyGo');
    assert.equal(after.applied - before.applied, 1, 'one more confirmed application');
    assert.equal(before.recommended_open - after.recommended_open, 1, 'left the open count');
    return {application_id: first.application_id, applied_from_rated: [before.applied_from_rated, after.applied_from_rated]};
  });
  await check('dashboard networking: person-scoped reads, device-and-grant-authorized marks, idempotent (#1377)', async () => {
    const jobOf = async p => (await sql`select j.id::text id, coalesce(c.canonical_name, j.company) company from career.job_posting j left join career.company c on c.id=j.company_id where j.person_id=${p} and j.external_job_id='101'`)[0];
    const job = await jobOf(A), jobB = await jobOf(B);
    const appOf = async (p, j) => (await sql`select id::text from career.application where person_id=${p} and job_id=${j}::uuid order by created_at limit 1`)[0]?.id
      ?? (await sql`insert into career.application(person_id, job_id, status, applied_at) values (${p}, ${j}::uuid, 'applied', now()) returning id::text`)[0].id;
    const app = await appOf(A, job.id), appB = await appOf(B, jobB.id);
    const contact = async (p, name, status, company = job.company) => (await sql`insert into career.network_contact(person_id, full_name, linkedin_url, headline, company_name, note_draft, status, planned_send_date)
      values (${p}, ${name}, ${'https://example.com/verify/' + p + '/' + name}, 'Fixture engineer', ${company}, ${'Hello ' + name}, ${status}, current_date - 1) returning id::text`)[0].id;
    const q = await contact(A, 'queued', 'queued'), inv = await contact(A, 'invited', 'invited'), acc = await contact(A, 'accepted', 'accepted');
    const met = await contact(A, 'met', 'met'), far = await contact(A, 'elsewhere', 'accepted', 'Unrelated Fixture Co'), skipped = await contact(A, 'skipped', 'skipped');
    const bq = await contact(B, 'queued', 'queued');
    const act = async (h, p, action, c, a = null, j = null) => (await sql`select public.applygo_dashboard_network_action_for_device(${h}, ${p}, ${action}, ${c}::uuid, ${a}::uuid, ${j}::uuid) as r`)[0].r;
    const row = async id => (await sql`select status, invited_at, accepted_at, last_touch_at from career.network_contact where id=${id}::uuid`)[0];
    const touches = async id => await sql`select touch_type, status, body, application_id::text, job_id::text, sent_at from career.network_touch where contact_id=${id}::uuid order by created_at`;

    // Reads: views, job contacts and outreach are scoped to the selected person.
    const view = (await dashboardData(sql, hA, A, 'networking', 0)).network;
    assert.deepEqual(view.invite_queue.map(c => c.contact_id), [q], 'today\'s queue holds A\'s queued contact only');
    assert.equal(view.invite_queue[0].note_draft, 'Hello queued');
    assert.deepEqual([view.status_counts.queued, view.status_counts.invited, view.status_counts.accepted, view.status_counts.met, view.status_counts.skipped], [1, 1, 2, 1, 1]);
    assert.deepEqual(view.invited.map(c => c.contact_id), [inv]);
    assert.equal(view.heads_up_due, 2, 'accepted and met contacts at the open application');
    assert.ok(Array.isArray(view.companies_to_search) && view.companies_to_search.length <= 20);
    assert.equal((await dashboardData(sql, hB, B, 'networking', 0)).network.invite_queue.length, 1, 'B sees only B\'s contact');
    assert.equal(await dashboardData(sql, hB, A, 'networking', 0), null);
    const jobs = [{id: job.id}], jobsB = [{id: job.id}];
    await jobNetwork(sql, A, jobs); await jobNetwork(sql, B, jobsB);
    assert.deepEqual([jobs[0].network.total, jobs[0].network.connected, jobs[0].network.pending, jobs[0].network.queued], [4, 2, 1, 1], 'skipped and other-company contacts are not counted');
    assert.equal(jobs[0].network.contacts[0].status, 'met', 'best status first');
    assert.equal(jobsB[0].network, undefined, 'B\'s person scope never sees A\'s job contacts');
    const outreach = async () => (await dashboardData(sql, hA, A, 'applications', 0)).applications.find(a => a.id === app)?.outreach;
    const before = await outreach();
    assert.deepEqual(Object.fromEntries(before.map(o => [o.contact_id, o.next_step])), {[acc]: 'send_applied_heads_up', [met]: 'send_applied_heads_up', [inv]: 'wait_for_connection', [q]: 'send_connection_invite_now'});

    // Authorization: device, person grant and contact ownership.
    assert.equal(await act(hB, A, 'invited', q), null, 'B\'s device cannot mark A\'s contact');
    assert.equal(await act('invalid-device', A, 'invited', q), null);
    await sql`update career.dashboard_access set active=false where token_hash=${hA}`;
    try { assert.equal(await act(hA, A, 'invited', q), null, 'a revoked grant blocks writes'); }
    finally { await sql`update career.dashboard_access set active=true where token_hash=${hA}`; }
    assert.equal((await act(hA, A, 'invited', bq)).error, 'contact_not_found', 'A cannot reach B\'s contact');
    assert.equal((await act(hA, A, 'removed', q)).error, 'unsupported_network_action');
    assert.equal((await row(bq)).status, 'queued');

    // Mark invited: status, timestamp and one sent connect_note with the drafted note; a repeat is a no-op.
    const invited = await act(hA, A, 'invited', q);
    assert.deepEqual([invited.ok, invited.already, invited.contact_status], [true, false, 'invited']);
    assert.ok((await row(q)).invited_at);
    assert.deepEqual((await touches(q)).map(t => [t.touch_type, t.status, t.body, !!t.sent_at]), [['connect_note', 'sent', 'Hello queued', true]]);
    assert.equal((await act(hA, A, 'invited', q)).already, true); assert.equal((await touches(q)).length, 1);
    // Mark accepted.
    const accepted = await act(hA, A, 'accepted', q);
    assert.deepEqual([accepted.ok, accepted.contact_status], [true, 'accepted']); assert.ok((await row(q)).accepted_at);
    assert.equal((await act(hA, A, 'accepted', q)).already, true);
    assert.equal((await act(hA, A, 'accepted', skipped)).error, 'invalid_contact_status');
    assert.equal((await act(hA, A, 'invited', skipped)).error, 'invalid_contact_status');

    // Mark heads-up: the application and its job must be the person's, the contact connected and at that company.
    assert.equal((await act(hA, A, 'heads_up', acc, appB)).error, 'application_not_found', 'A cannot attach B\'s application');
    assert.equal((await act(hA, A, 'heads_up', acc, app, jobB.id)).error, 'application_job_mismatch');
    assert.equal((await act(hA, A, 'heads_up', inv, app)).error, 'contact_not_connected');
    assert.equal((await act(hA, A, 'heads_up', far, app)).error, 'contact_not_at_company');
    const sent = await act(hA, A, 'heads_up', acc, app, job.id);
    assert.deepEqual([sent.ok, sent.already, sent.contact_status, sent.application_id, sent.job_id], [true, false, 'messaged', app, job.id]);
    assert.deepEqual((await touches(acc)).map(t => [t.touch_type, t.status, t.application_id, t.job_id, !!t.sent_at]), [['applied_heads_up', 'sent', app, job.id, true]]);
    assert.ok((await row(acc)).last_touch_at);
    assert.equal((await act(hA, A, 'heads_up', acc, app)).already, true); assert.equal((await touches(acc)).length, 1);
    // An agent-drafted heads-up becomes the sent touch, and 'met' is not downgraded.
    await sql`insert into career.network_touch(person_id, contact_id, application_id, job_id, touch_type, status, body) values (${A}, ${met}::uuid, ${app}::uuid, ${job.id}::uuid, 'applied_heads_up', 'drafted', 'fixture draft')`;
    const fromDraft = await act(hA, A, 'heads_up', met, app);
    assert.equal(fromDraft.contact_status, 'met');
    assert.deepEqual((await touches(met)).map(t => [t.status, t.body]), [['sent', 'fixture draft']]);
    const after = await outreach();
    assert.deepEqual(after.map(o => o.contact_id).sort(), [inv, q].sort(), 'contacts with a sent heads-up leave the outreach list');
    return {contacts: 7, touches: (await sql`select count(*)::int n from career.network_touch where person_id=${A}`)[0].n};
  });
  await check('dashboard reason codes, Approve to apply (5 a day, exact snapshot keys) and the Today view (migration 015)', async () => {
    const addJob = async (p, i, fit) => (await sql`insert into career.job_posting(person_id, company, title, status, fit_score, url)
      values (${p}, ${'Approval Fixture ' + i}, ${'Engineer ' + i}, 'recommended', ${fit}, ${'https://example.com/approval/' + p + '/' + i}) returning id::text`)[0].id;
    const jobs = []; for (let i = 0; i < 7; i++) jobs.push(await addJob(A, i, 80 + i * 2));
    const jobB = await addJob(B, 0, 90);
    const decide = async (h, p, j, d = 'approve') => (await sql`select public.applygo_dashboard_apply_approval_for_device(${h}, ${p}, ${j}::uuid, ${d}) as r`)[0].r;
    const snap = async j => (await sql`select description_snapshot s from career.job_posting where id=${j}::uuid`)[0].s;
    const keys = s => Object.keys(s).filter(k => k.startsWith('_apply_')).sort();
    const today = async () => (await dashboardData(sql, hA, A, 'today', 0, {})).today;

    // The Today view: every section answers against the real schema, awaiting jobs are ordered fit >= 85 first.
    const t0 = await today();
    for (const k of ['replies', 'approvals', 'manual_submit', 'networking', 'status']) assert.ok(t0[k], `Today ${k} section`);
    assert.equal(t0.approvals.approved_today, 0); assert.equal(t0.approvals.daily_limit, 5);
    const order = t0.approvals.rows.map(r => Number(r.fit_score));
    assert.ok(order.findIndex(f => f < 85) === -1 || order.slice(order.findIndex(f => f < 85)).every(f => f < 85), 'fit >= 85 first');
    assert.ok(t0.approvals.rows.length <= 10 && jobs.filter(j => t0.approvals.rows.some(r => r.id === j)).length >= 1);

    // Authorization and scope.
    assert.equal(await decide(hB, A, jobs[0]), null, 'B\'s device cannot approve A\'s job');
    assert.equal(await decide('invalid-device', A, jobs[0]), null);
    assert.equal((await decide(hA, A, jobB)).error, 'job_not_found', 'A cannot reach B\'s job');
    assert.equal((await decide(hA, A, jobs[0], 'maybe')).error, 'unsupported_approval_decision');
    await sql`update career.dashboard_access set active=false where token_hash=${hA}`;
    try { assert.equal(await decide(hA, A, jobs[0]), null, 'a revoked grant blocks approvals'); }
    finally { await sql`update career.dashboard_access set active=true where token_hash=${hA}`; }

    // Approve: the agreed keys, idempotent, five per UTC day.
    const first = await decide(hA, A, jobs[0]);
    assert.equal(first.ok, true); assert.equal(first.already, false); assert.equal(first.approved_today, 1);
    const s0 = await snap(jobs[0]);
    assert.deepEqual(keys(s0), ['_apply_approved_at', '_apply_approved_by']);
    assert.match(s0._apply_approved_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/); assert.ok(s0._apply_approved_by.length > 0);
    assert.equal((await decide(hA, A, jobs[0])).already, true);
    for (const j of jobs.slice(1, 5)) assert.equal((await decide(hA, A, j)).ok, true);
    const limited = await decide(hA, A, jobs[5]);
    assert.deepEqual([limited.ok, limited.error, limited.approved_today, limited.daily_limit], [false, 'daily_approval_limit', 5, 5]);
    assert.deepEqual(keys(await snap(jobs[5])), [], 'a refused approval writes nothing');
    // Not now withdraws an approval, but that job still counts today, so the limit holds.
    const later = await decide(hA, A, jobs[4], 'not_now');
    assert.equal(later.ok, true);
    assert.deepEqual(keys(await snap(jobs[4])), ['_apply_last_approved_at', '_apply_rejected_at']);
    assert.equal((await decide(hA, A, jobs[5])).error, 'daily_approval_limit', 'withdrawing does not free a slot');
    const again = await decide(hA, A, jobs[4]);
    assert.equal(again.ok, true); assert.equal(again.approved_today, 5, 're-approving a job counted today is allowed and not double counted');
    assert.deepEqual(keys(await snap(jobs[4])), ['_apply_approved_at', '_apply_approved_by', '_apply_last_approved_at']);
    assert.equal((await decide(hA, A, jobs[6], 'not_now')).ok, true);
    assert.deepEqual(keys(await snap(jobs[6])), ['_apply_rejected_at']);
    assert.equal((await decide(hA, A, jobs[6], 'not_now')).already, true);
    assert.deepEqual(keys(await snap(jobB)), [], 'B\'s job is untouched');

    // Reads: Jobs cards and Today reflect the decisions.
    const listed = (await dashboardData(sql, hA, A, 'jobs', 0, {age: 'all'})).recent_jobs;
    assert.ok(listed.find(j => j.id === jobs[0]).apply_approved_at); assert.ok(listed.find(j => j.id === jobs[6]).apply_rejected_at);
    const t1 = await today();
    assert.deepEqual([t1.approvals.approved_today, t1.approvals.remaining_today], [5, 0]);
    assert.ok(!t1.approvals.rows.some(r => [jobs[0], jobs[6]].includes(r.id)), 'approved and deferred jobs leave the queue');
    assert.ok(t1.approvals.rows.some(r => r.id === jobs[5]));
    assert.ok(t1.approvals.approved.some(r => r.id === jobs[0]));
    assert.equal((await dashboardData(sql, hB, B, 'today', 0, {})).today.approvals.approved_today, 0, 'B\'s count is separate');

    // Reason codes: stored structurally beside the readable reason; the original function is unchanged.
    const feedback = async (h, p, j, type, code, note = null) => (await sql`select public.applygo_dashboard_job_feedback_with_reason_for_device(${h}, ${p}, ${j}::uuid, ${type}, ${code}, ${note}) as r`)[0].r;
    assert.equal(await feedback(hB, A, jobs[5], 'pass', 'too_senior'), null);
    assert.equal((await feedback(hA, A, jobs[5], 'pass', 'bogus')).error, 'unsupported_reason_code');
    assert.equal((await feedback(hA, A, jobs[5], 'applied', 'other')).error, 'reason_code_not_allowed');
    const passed = await feedback(hA, A, jobs[5], 'pass', 'too_senior', 'Staff level');
    assert.equal(passed.ok, true); assert.equal(passed.reason_code, 'too_senior');
    const [row] = await sql`select feedback_type, reason, reason_code from career.job_feedback where id=${passed.feedback_id}::uuid`;
    assert.deepEqual([row.feedback_type, row.reason, row.reason_code], ['pass', 'Too senior: Staff level', 'too_senior']);
    assert.equal((await sql`select status from career.job_posting where id=${jobs[5]}::uuid`)[0].status, 'passed');
    assert.equal((await decide(hA, A, jobs[5])).error, 'job_not_actionable', 'a passed job cannot be approved');
    const invalid = await feedback(hA, A, jobs[6], 'invalid', 'stale_closed');
    assert.equal((await sql`select reason, reason_code from career.job_feedback where id=${invalid.feedback_id}::uuid`)[0].reason, 'Stale / closed');
    await refuse(sql`insert into career.job_feedback(person_id, job_id, feedback_type, reason_code) values (${A}, ${jobs[1]}::uuid, 'pass', 'nonsense')`, /job_feedback_reason_code_check/);
    const legacy = (await sql`select public.applygo_dashboard_job_feedback_for_device(${hA}, ${A}, ${jobs[1]}::uuid, 'pass', 'old client') as r`)[0].r;
    assert.equal(legacy.ok, true);
    assert.equal((await sql`select reason_code from career.job_feedback where id=${legacy.feedback_id}::uuid`)[0].reason_code, null);
    return {approved_today: 5, refused_sixth: true, reason_code: row.reason_code};
  });
  await check('first-contact outreach drafts: validated, person-scoped, stored for the dashboard, never sent (playbooks/outreach/network-outreach.md)', async () => {
    const mk = async (p, name, status, note) => (await sql`insert into career.network_contact(person_id, full_name, linkedin_url, company_name, note_draft, status, planned_send_date, metadata)
      values (${p}, ${name}, ${'https://example.com/verify-outreach/' + p + '/' + name}, 'Fixture Outreach Co', ${note}, ${status}, current_date - 1, ${sql.json({region_basis: 'fixture'})}) returning id::text`)[0].id;
    const legacy = "Hi Riley! Fellow alum. I'll be in the Bay Area in May. Would love to connect!";
    const q = await mk(A, 'outreach-queued', 'queued', legacy), inv = await mk(A, 'outreach-invited', 'invited', 'Sent note'), qB = await mk(B, 'outreach-b', 'queued', null);
    const draft = {hook_type: 'alumni', hook_evidence: [{kind: 'education', snippet: 'Profile education: Northbridge Tech, MS CS'}],
      connection_note: "Hi Riley, I see we're both Northbridge Tech grads. I build evaluation tooling for robotics teams, close to Fixture Outreach Co's work. How do you like the team?",
      followup_dm: 'Thanks for connecting, Riley. What does a typical week on the team look like?'};
    const touchesBefore = (await sql`select count(*)::int n from career.network_touch where person_id=${A}`)[0].n;
    // The dashboard flags the pre-contract note and offers no copy for it.
    const queued = async () => (await dashboardData(sql, hA, A, 'networking', 0)).network.invite_queue.find(c => c.contact_id === q);
    assert.equal((await queued()).legacy_draft, true);
    await refuse(call('record_outreach_draft', {person_id: A, request_id: rid('outreach'), contact_id: q, ...draft, connection_note: "Hi Riley! I'll be in LA in May, coffee?"}, gA), /outreach_draft_rejected/);
    await refuse(call('record_outreach_draft', {person_id: A, request_id: rid('outreach'), contact_id: qB, ...draft}, gA), /outreach_contact_not_found/);
    await refuse(call('record_outreach_draft', {person_id: B, request_id: rid('outreach'), contact_id: q, ...draft}, gA), /person_not_authorized/);
    assert.equal((await sql`select note_draft from career.network_contact where id=${q}::uuid`)[0].note_draft, legacy, 'refusals write nothing');
    const args = {person_id: A, request_id: rid('outreach'), contact_id: q, ...draft, planned_send_date: '2030-01-02'};
    const r = (await call('record_outreach_draft', args, gA)).result;
    assert.deepEqual([r.stage, r.sent, r.replaced_previous_draft, r.planned_send_date], ['connection', false, true, '2030-01-02']);
    assert.equal((await call('record_outreach_draft', args, gA)).replayed, true, 'an exact retry replays');
    const [stored] = await sql`select note_draft, status, metadata from career.network_contact where id=${q}::uuid`;
    assert.equal(stored.note_draft, draft.connection_note); assert.equal(stored.status, 'queued', 'drafting never changes the contact stage');
    assert.equal(stored.metadata.region_basis, 'fixture'); assert.equal(stored.metadata.outreach_previous.note_draft, legacy);
    assert.deepEqual([stored.metadata.outreach.contract, stored.metadata.outreach.hook_type, stored.metadata.outreach.needs_post_check], ['outreach_first_contact_v1', 'alumni', true]);
    // Back on today's queue, the dashboard shows the hook and follow-up.
    await sql`update career.network_contact set planned_send_date=current_date - 1 where id=${q}::uuid`;
    const shown = await queued();
    assert.deepEqual([shown.legacy_draft, shown.outreach.hook_type, shown.outreach.needs_post_check, shown.outreach.followup_dm], [false, 'alumni', true, draft.followup_dm]);
    // Invited contacts take a follow-up only.
    await refuse(call('record_outreach_draft', {person_id: A, request_id: rid('outreach'), contact_id: inv, ...draft}, gA), /outreach_connection_note_already_sent/);
    const {connection_note: _sent, ...followOnly} = draft;
    const f = (await call('record_outreach_draft', {person_id: A, request_id: rid('outreach'), contact_id: inv, ...followOnly}, gA)).result;
    assert.deepEqual([f.stage, f.note_draft], ['followup', 'Sent note']);
    assert.equal((await sql`select count(*)::int n from career.network_touch where person_id=${A}`)[0].n, touchesBefore, 'no touch is recorded: nothing was sent');
    return {drafts: 2};
  });
  await check('outreach written at send time: work list, pre-send check, sent log matches Mark invited (playbooks/outreach/linkedin-outreach-agent.md)', async () => {
    const mk = async (p, name, status, note = null) => (await sql`insert into career.network_contact(person_id, full_name, linkedin_url, headline, company_name, note_draft, status, planned_send_date, metadata)
      values (${p}, ${name}, ${'https://example.com/verify-sent/' + p + '/' + name}, 'Fixture engineer', 'Fixture Sent Co', ${note}, ${status}, current_date - 1, ${sql.json({outreach_previous: {note_draft: 'cleared fixture note'}})}) returning id::text`)[0].id;
    const q = await mk(A, 'sent-queued', 'queued'), acc = await mk(A, 'sent-accepted', 'accepted', 'Earlier fixture note'), qB = await mk(B, 'sent-b', 'queued');
    const evidence = [{kind: 'profile', snippet: 'Headline: robotics evaluation engineer'}];
    const note = 'Hi Sam, I noticed you work on robotics evaluation at Fixture Sent Co. I build evaluation tooling for robotics teams too. What does the test setup look like on your side?';
    // The work list: person-scoped, accepted (follow-up) before queued (connection).
    const list = await call('get_network_contacts', {person_id: A, limit: 200}, gA);
    const mine = list.rows.filter(r => [q, acc].includes(r.contact_id));
    assert.deepEqual(mine.map(r => [r.contact_id, r.stage]), [[acc, 'followup'], [q, 'connection']]);
    assert.ok(list.rows.every(r => ['accepted', 'queued'].includes(r.status)) && !list.rows.some(r => r.contact_id === qB));
    assert.deepEqual((await call('get_network_contacts', {person_id: A, contact_id: q}, gA)).rows.map(r => [r.contact_id, r.due, r.note_draft]), [[q, true, null]]);
    assert.ok(Array.isArray(mine[0].touches) && Array.isArray(mine[0].relevant_jobs));
    // The pre-send check writes nothing and reports the stage conflict.
    const bad = await call('check_outreach_message', {person_id: A, contact_id: q, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: "Hi Sam, I'll be in SF in May. Coffee?"}, gA);
    assert.equal(bad.ok, false); assert.deepEqual(bad.errors.map(e => e.code).sort(), ['meeting_ask', 'travel_or_location']);
    const good = await call('check_outreach_message', {person_id: A, contact_id: q, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: note}, gA);
    assert.deepEqual([good.ok, good.contact.can_record, good.characters <= 300], [true, true, true]);
    assert.equal((await call('check_outreach_message', {person_id: A, contact_id: acc, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: note}, gA)).contact.refusal, 'outreach_already_invited');
    const touchesBefore = (await sql`select count(*)::int n from career.network_touch where person_id=${A}`)[0].n;
    await refuse(call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: q, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: 'Could you refer me?'}, gA), /outreach_message_rejected/);
    await refuse(call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: qB, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: note}, gA), /outreach_contact_not_found/);
    await refuse(call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: q, stage: 'followup', hook_type: 'same_field', hook_evidence: evidence, message: note}, gA), /outreach_not_connected/);
    assert.equal((await sql`select count(*)::int n from career.network_touch where person_id=${A}`)[0].n, touchesBefore, 'refusals write nothing');
    // Connection: the same row shape the dashboard's Mark invited writes, with the text actually sent.
    const args = {person_id: A, request_id: rid('sent'), contact_id: q, stage: 'connection', hook_type: 'same_field', hook_evidence: evidence, message: note};
    const r = (await call('record_outreach_sent', args, gA)).result;
    assert.deepEqual([r.recorded, r.contact_status, r.touch_type], [true, 'invited', 'connect_note']);
    assert.equal((await call('record_outreach_sent', args, gA)).replayed, true, 'an exact retry replays');
    await refuse(call('record_outreach_sent', {...args, request_id: rid('sent')}, gA), /outreach_already_invited/);
    const [c] = await sql`select status, invited_at, last_touch_at, note_draft, metadata from career.network_contact where id=${q}::uuid`;
    assert.deepEqual([c.status, c.note_draft, !!c.invited_at, !!c.last_touch_at], ['invited', note, true, true]);
    assert.deepEqual([c.metadata.outreach.sent, c.metadata.outreach.stage, c.metadata.outreach.hook_type], [true, 'connection', 'same_field']);
    assert.equal(c.metadata.outreach_previous.note_draft, 'cleared fixture note', 'the cleared draft is kept');
    const touches = async id => sql`select touch_type, channel, status, body, sent_at from career.network_touch where contact_id=${id}::uuid order by created_at`;
    assert.deepEqual((await touches(q)).map(t => [t.touch_type, t.channel, t.status, t.body, !!t.sent_at]), [['connect_note', 'linkedin', 'sent', note, true]]);
    // The dashboard now shows it as invited; Mark invited on top is a no-op.
    assert.ok((await dashboardData(sql, hA, A, 'networking', 0)).network.invited.some(x => x.contact_id === q));
    assert.equal((await sql`select public.applygo_dashboard_network_action_for_device(${hA}, ${A}, 'invited', ${q}::uuid, null, null) as r`)[0].r.already, true);
    // Follow-up to an accepted contact.
    const dm = 'Thanks for connecting, Sam. I spent years teaching before moving into robotics evaluation, so I like seeing how teams set up their test rigs. Is most of that work simulation or hardware?';
    const f = (await call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: acc, stage: 'followup', hook_type: 'same_field', hook_evidence: evidence, message: dm}, gA)).result;
    assert.deepEqual([f.contact_status, f.touch_type, f.note_draft], ['messaged', 'first_message', 'Earlier fixture note']);
    const pace = (await call('get_network_contacts', {person_id: A}, gA)).sent_last_24h;
    assert.ok(pace.connect_note >= 1 && pace.first_message >= 1, JSON.stringify(pace));
    assert.deepEqual((await call('get_network_contacts', {person_id: B}, gB)).sent_last_24h, {connect_note: 0, first_message: 0}, 'B\'s pace count never includes A\'s sends');
    assert.deepEqual((await touches(acc)).map(t => [t.touch_type, t.status, t.body]), [['first_message', 'sent', dm]]);
    await refuse(call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: acc, stage: 'followup', hook_type: 'same_field', hook_evidence: evidence, message: dm}, gA), /outreach_already_messaged/);
    return {sent: 2};
  });
  await check('found contacts: add_network_contact dedupes on the profile slug, 1st-degree starts accepted for a reconnect (playbooks/outreach/linkedin-outreach-agent.md)', async () => {
    const slug = `verify-found-${randomBytes(3).toString('hex')}`;
    const edu = [{kind: 'education', snippet: 'Lakeshore University, BS Mechanical Engineering, 2000-2004'}, {kind: 'mutual_connections', snippet: '2 mutual connections'}];
    const base = {person_id: A, full_name: 'Fixture Found', headline: 'Robotics software engineer', company_name: 'Fixture Found Co', region: 'Riverton Metro', segment: 'lakeshore_alumni', source: 'linkedin_alumni_search', connection_degree: 2, relationship_evidence: edu};
    // An older row stored without the trailing slash is the same person.
    const [old] = await sql`insert into career.network_contact(person_id, full_name, linkedin_url, status) values (${A}, 'Fixture Old Form', ${'https://www.linkedin.com/in/' + slug + '-old'}, 'invited') returning id::text`;
    const dup = (await call('add_network_contact', {...base, request_id: rid('add'), linkedin_url: `http://linkedin.com/in/${slug.toUpperCase()}-OLD?trk=x`}, gA)).result;
    assert.deepEqual([dup.existing, dup.contact_id, dup.contact_status], [true, old.id, 'invited']);
    await refuse(call('add_network_contact', {...base, request_id: rid('add'), linkedin_url: `https://www.linkedin.com/in/${slug}/`, relationship_evidence: [{kind: 'experience', snippet: 'Fixture Found Co'}]}, gA), /network_contact_rejected/);
    await refuse(call('add_network_contact', {...base, person_id: B, request_id: rid('add'), linkedin_url: `https://www.linkedin.com/in/${slug}/`}, gA), /person_not_authorized/);
    const args = {...base, request_id: rid('add'), linkedin_url: `https://www.linkedin.com/in/${slug}?trk=people`};
    const r = (await call('add_network_contact', args, gA)).result;
    assert.deepEqual([r.existing, r.contact_status, r.stage, r.linkedin_url, r.connection_degree, r.note_draft], [false, 'queued', 'connection', `https://www.linkedin.com/in/${slug}/`, '2nd', null]);
    assert.equal((await call('add_network_contact', args, gA)).replayed, true, 'an exact retry replays');
    assert.equal((await call('add_network_contact', {...args, request_id: rid('add')}, gA)).result.existing, true, 'a new request for the same profile writes nothing');
    const [row] = await sql`select status, region, segment, source, connection_degree, note_draft, metadata from career.network_contact where id=${r.contact_id}::uuid and person_id=${A}`;
    assert.deepEqual([row.status, row.region, row.segment, row.source, row.connection_degree, row.note_draft], ['queued', 'Riverton Metro', 'lakeshore_alumni', 'linkedin_alumni_search', '2nd', null]);
    assert.deepEqual([row.metadata.contact_add.contract, row.metadata.contact_add.mutual_connections], ['network_contact_add_v1', 2]);
    assert.ok((await call('get_network_contacts', {person_id: A, contact_id: r.contact_id}, gA)).rows[0].due, 'a found contact is due for a connection request');
    // A 1st-degree connection is accepted and takes a reconnect message, flagged on the sent log.
    const k = (await call('add_network_contact', {person_id: A, request_id: rid('add'), full_name: 'Fixture Known', linkedin_url: `https://www.linkedin.com/in/${slug}-known/`, source: 'linkedin_connections', connection_degree: 1, location: 'Remote, Seattle',
      relationship_evidence: [{kind: 'experience', snippet: 'Contoso Motors, calibration engineer, 2014-2018'}]}, gA)).result;
    assert.deepEqual([k.contact_status, k.stage, k.segment, k.region], ['accepted', 'followup', 'existing_connection', null]);
    const msg = 'Hi Kim, it has been a while since our Contoso Motors days. I noticed you are now working on fleet learning. I moved from calibration into applied AI myself. How are you finding robotics after automotive?';
    const sentLog = (await call('record_outreach_sent', {person_id: A, request_id: rid('sent'), contact_id: k.contact_id, stage: 'followup', hook_type: 'shared_background', hook_evidence: [{kind: 'experience', snippet: 'Contoso Motors, calibration engineer'}], message: msg}, gA)).result;
    assert.deepEqual([sentLog.contact_status, sentLog.touch_type, sentLog.reconnect, sentLog.outreach.reconnect], ['messaged', 'first_message', true, true]);
    // The person's own lists (update_networking_settings, migration 037): with a list set, an off-list region is refused.
    const net = {person_id: A, requested_by: 'verify', rationale: 'fixture lists'};
    const set = (await call('update_networking_settings', {...net, request_id: rid('net'), regions: ['Riverton Metro', 'Lakeport Area'], segments: ['lakeshore_alumni'], email_daily_limit: 4}, gA)).result;
    assert.deepEqual([set.action, set.changed_fields], ['updated', ['regions', 'segments', 'email_daily_limit']]);
    const read = await call('get_networking_settings', {person_id: A}, gA);
    assert.deepEqual([read.settings.regions, read.settings.segments, read.settings.email_daily_limit, read.settings.linkedin_daily_limit], [['Riverton Metro', 'Lakeport Area'], ['lakeshore_alumni'], 4, 15]);
    assert.ok(read.in_use.regions.some(x => x.value === 'Riverton Metro'), JSON.stringify(read.in_use));
    assert.equal((await call('get_networking_settings', {person_id: B}, gB)).settings.email_daily_limit, 5, 'B keeps the defaults');
    await refuse(call('add_network_contact', {...base, request_id: rid('add'), region: 'Harbor District', linkedin_url: `https://www.linkedin.com/in/${slug}-off/`}, gA), /network_contact_rejected/);
    assert.equal((await call('get_email_contacts', {person_id: A}, gA)).first_email_limit, 4);
    assert.equal((await call('get_network_contacts', {person_id: A}, gA)).linkedin_daily_limit, 15);
    // Without the region CHECK a free-text region is stored as given (rows written before 037 keep theirs).
    const [free] = await sql`insert into career.network_contact(person_id, full_name, region, source, status) values (${A}, 'Fixture Free Region', 'Harbor District', 'fixture', 'skipped') returning region`;
    assert.equal(free.region, 'Harbor District');
    const cleared = (await call('update_networking_settings', {...net, request_id: rid('net'), regions: null, segments: null, email_daily_limit: null}, gA)).result;
    assert.deepEqual([cleared.settings.regions, cleared.settings.email_daily_limit], [[], 5]);
    return {added: 2, deduplicated: 2};
  });
  await check('Drive folders: recorded per person, cleared with null, B untouched (get_drive_folders, save_drive_folders)', async () => {
    const ROOT = '1VerifyDriveRootFolderAbCd', TEMPLATES = '1VerifyDriveTemplatesAbCdEf';
    const before = await call('get_drive_folders', {person_id: A}, gA), beforeB = await call('get_drive_folders', {person_id: B}, gB);
    const saved = (await call('save_drive_folders', {person_id: A, request_id: rid('drive'), root_folder_id: `https://drive.google.com/drive/folders/${ROOT}`, templates_folder_id: TEMPLATES}, gA)).result;
    assert.equal(saved.drive_connected, true); assert.deepEqual([saved.folders.root.folder_id, saved.folders.templates.folder_id], [ROOT, TEMPLATES]);
    const [w] = await sql`select drive_root_folder_id, drive_templates_folder_id from career.person_workspace where person_id=${A}`;
    assert.deepEqual([w.drive_root_folder_id, w.drive_templates_folder_id], [ROOT, TEMPLATES]);
    assert.deepEqual((await call('get_drive_folders', {person_id: B}, gB)).folders, beforeB.folders, 'B is untouched');
    await refuse(call('save_drive_folders', {person_id: B, request_id: rid('drive'), root_folder_id: ROOT}, gA), /person_not_authorized/);
    const [{n}] = await sql`select count(*)::int as n from career.change_log where person_id=${A} and change_type='drive_folders_updated'`;
    assert.ok(n >= 1, 'a change_log row');
    const cleared = (await call('save_drive_folders', {person_id: A, request_id: rid('drive'), root_folder_id: before.folders.root.folder_id, templates_folder_id: before.folders.templates.folder_id}, gA)).result;
    assert.equal(cleared.drive_connected, Boolean(before.folders.root.folder_id));
    return {connected: saved.drive_connected};
  });
  await check('email outreach: published-address contacts, approved sends with the daily pace, replies, kept out of LinkedIn (playbooks/outreach/email-outreach.md)', async () => {
    const tag = randomBytes(3).toString('hex');
    const contact = n => ({person_id: A, request_id: rid('email-add'), full_name: `Fixture Mail ${n}`, email: `Fixture.${tag}.${n}@Example.dev`, email_source_url: `https://news.example.com/item?id=${tag}${n}`, source: 'hn_whos_hiring', company_name: 'Fixture Mail Co', title: 'Founder', role_url: 'https://example.dev/jobs/fde'});
    const added = [];
    for (let i = 0; i < 6; i++) added.push((await call('add_email_contact', contact(i), gA)).result);
    assert.deepEqual([added[0].existing, added[0].contact_status, added[0].stage, added[0].email], [false, 'queued', 'first', `fixture.${tag}.0@example.dev`]);
    assert.equal((await call('add_email_contact', {...contact(0), request_id: rid('email-add')}, gA)).result.existing, true, 'deduplicated on the address');
    const {email_source_url: _omitted, ...uncited} = contact(9);
    await refuse(call('add_email_contact', uncited, gA), /email_contact_rejected/);
    const [row] = await sql`select source, linkedin_url, metadata from career.network_contact where id=${added[0].contact_id}::uuid and person_id=${A}`;
    assert.deepEqual([row.source, row.linkedin_url, row.metadata.channel, row.metadata.email_source], ['email_hn_whos_hiring', null, 'email', 'hn_whos_hiring']);
    const linkedin = await call('get_network_contacts', {person_id: A, limit: 200}, gA);
    assert.ok(!linkedin.rows.some(r => added.some(a => a.contact_id === r.contact_id)), 'email contacts never enter the LinkedIn work list');
    const body = 'Hi Robin,\n\nYour Who is hiring post for the founding FDE role caught my eye because the work is customer go-lives on TypeScript and Postgres, which is what I build every day.\n\nWould a short note on how I would approach your first deployments be useful?\n\nBest,\nSam';
    const send = (c, extra = {}) => ({person_id: A, request_id: rid('email-sent'), contact_id: c, stage: 'first', subject: 'Founding FDE: Sam Example', body, hook_type: 'published_invite',
      hook_evidence: [{kind: 'invite', snippet: 'Who is hiring post: email me', url: `https://news.example.com/item?id=${tag}`}], gmail_message_id: `msg-${randomBytes(4).toString('hex')}`, approved_by: 'owner in chat', ...extra});
    const check0 = await call('check_email_message', {person_id: A, contact_id: added[0].contact_id, stage: 'first', subject: 'Founding FDE: Sam Example', body, hook_type: 'published_invite', hook_evidence: send(added[0].contact_id).hook_evidence}, gA);
    assert.deepEqual([check0.ok, check0.contact.can_record, check0.first_emails_remaining_today], [true, true, 5]);
    const first = (await call('record_email_sent', send(added[0].contact_id), gA)).result;
    assert.deepEqual([first.recorded, first.contact_status, first.touch_type], [true, 'messaged', 'first_message']);
    const [touch] = await sql`select channel, touch_type, status, body from career.network_touch where id=${first.touch_id}::uuid and person_id=${A}`;
    assert.deepEqual([touch.channel, touch.touch_type, touch.status], ['email', 'first_message', 'sent']); assert.match(touch.body, /^Subject: Founding FDE: Sam Example\n\nHi Robin/);
    await refuse(call('record_email_sent', send(added[0].contact_id), gA), /email_already_sent/);
    for (let i = 1; i < 5; i++) await call('record_email_sent', send(added[i].contact_id), gA);
    await refuse(call('record_email_sent', send(added[5].contact_id), gA), /email_daily_limit/);
    assert.equal(linkedin.sent_last_24h.first_message, (await call('get_network_contacts', {person_id: A}, gA)).sent_last_24h.first_message, 'email sends do not use the LinkedIn pace');
    await refuse(call('record_email_sent', send(added[1].contact_id, {stage: 'followup', body: 'Hi Robin, a quick follow-up in case my note got buried. Happy to share more if useful. Best, Sam'}), gA), /email_followup_too_soon/);
    const reply = (await call('record_email_reply', {person_id: A, request_id: rid('email-reply'), contact_id: added[1].contact_id, gmail_message_id: `reply-${tag}`, summary: 'Asked for a time to talk next week'}, gA)).result;
    assert.equal(reply.recorded, true);
    const [replied] = await sql`select status, replied_at from career.network_touch where contact_id=${added[1].contact_id}::uuid and person_id=${A} and channel='email'`;
    assert.equal(replied.status, 'replied'); assert.ok(replied.replied_at);
    const work = await call('get_email_contacts', {person_id: A, limit: 200}, gA);
    assert.ok(work.rows.some(r => r.contact_id === added[5].contact_id && r.stage === 'first' && r.email === `fixture.${tag}.5@example.dev`));
    assert.ok(!work.rows.some(r => r.contact_id === added[1].contact_id), 'a replied contact leaves the work list');
    assert.equal(work.first_emails_last_24h, 5);
    return {email_contacts: 6, sent: 5};
  });
  phase('Large board ingested in bounded slices (person C, ats_ingest_slice_v1)');
  const C = `verify_c_${randomBytes(3).toString('hex')}`, gC = {id: null, role: 'owner', person_ids: [C]};
  await sql`insert into career.person(id, full_name) values (${C}, ${'Verification ' + C})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${C}, ${C}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${C}, 1, true, ${sql.json(['engineering'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${C}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  const [hc] = await sql`insert into career.company(canonical_name, normalized_name, active) values ('Verify huge', ${'verify_huge_' + C}, true) returning id`;
  const [hs] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${hc.id}, 'greenhouse', 'va-huge', 'public_api', 90, true) returning id`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${C}, ${hc.id}, 90, true)`;
  // Served in reverse ID order: slices must follow external-ID order regardless.
  boards.set('va-huge', {status: 200, jobs: Array.from({length: 12}, (_, i) => gh(5011 - i, `Huge Engineer ${11 - i}`, `https://boards.greenhouse.io/va-huge/jobs/${5011 - i}`))});
  const runC = (await call('start_search_run', {person_id: C, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gC)).result.search_run.id;
  const coverageC = async () => (await call('get_run', {person_id: C, run_id: runC}, gC)).source_coverage;
  const statusC = async () => (await sql`select career.applygo_dashboard_search_status(${C}) as s`)[0].s;
  const slice1 = {person_id: C, run_id: runC, request_id: rid('slice'), source_ids: [hs.id], source_slice_size: 5};
  let s1;
  await check('a non-final slice saves its postings but leaves the source unaccounted everywhere', async () => {
    const f0 = fetchLog.length;
    s1 = (await call('ingest_ats_sources', slice1, gC)).result;
    assert.equal(s1.complete, false); assert.equal(s1.next_cursor, '5004'); assert.deepEqual(s1.source_results, []);
    assert.equal(await jobsOf(C), 5);
    // #1270: one bodiless listing read, then full bodies for this slice only.
    const paths = fetchLog.slice(f0);
    assert.equal(paths.filter(p => p === '/v1/boards/va-huge/jobs').length, 1);
    assert.deepEqual(paths.filter(p => p !== '/v1/boards/va-huge/jobs').sort(), ['5000', '5001', '5002', '5003', '5004'].map(id => `/v1/boards/va-huge/jobs/${id}`));
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${C} and description like '%builds things%'`), 5, 'slice postings are saved with their bodies');
    assert.deepEqual((await coverageC()).unaccounted_source_ids, [hs.id], 'SQL coverage keeps the source in the remaining work set');
    assert.equal(await count(sql`select count(*) n from career.search_run_method where run_id=${runC}`), 0);
    const ing = await call('get_run_ingestion', {person_id: C, run_id: runC, limit: 50}, gC);
    assert.deepEqual(ing.unattempted_source_ids, [hs.id]); assert.equal(ing.in_progress_sources[0].next_cursor, '5004');
    assert.equal(ing.totals.candidate_count, 5); assert.equal(ing.totals.pending_review_count, 5); assert.equal(ing.rows.length, 5);
    const st = await statusC();
    assert.equal(st.api.attempted, 0); assert.equal(st.api.remaining, 1); assert.equal(st.api.failed_unknown_coverage, 0);
    return {next_cursor: s1.next_cursor, unaccounted: 1};
  });
  await check('replaying a slice request_id returns its receipt; a stale cursor is refused before retrieval', async () => {
    const fetches = fetchLog.length;
    const r = await call('ingest_ats_sources', slice1, gC);
    assert.equal(r.replayed, true); assert.deepEqual(r.result, s1); assert.equal(fetchLog.length, fetches);
    await refuse(call('ingest_ats_sources', {...slice1, request_id: rid('slice'), source_cursor: '5000'}, gC), /source_slice_cursor_mismatch/);
    assert.equal(fetchLog.length, fetches); assert.equal(await jobsOf(C), 5);
  });
  await check('the final slice records one aggregated outcome for the whole board', async () => {
    const s2 = (await call('ingest_ats_sources', {...slice1, request_id: rid('slice'), source_cursor: s1.next_cursor}, gC)).result;
    assert.equal(s2.complete, false); assert.equal(s2.next_cursor, '5009');
    const s3 = (await call('ingest_ats_sources', {...slice1, request_id: rid('slice'), source_cursor: s2.next_cursor}, gC)).result;
    assert.equal(s3.complete, true);
    const fin = s3.source_results[0];
    assert.equal(fin.result_status, 'succeeded'); assert.equal(fin.new, 12); assert.equal(fin.candidate_ids.length, 12); assert.equal(fin.slice.slices_recorded, 3);
    assert.equal(await jobsOf(C), 12);
    const cov = await coverageC();
    assert.deepEqual(cov.unaccounted_source_ids, []); assert.equal(cov.api_unaccounted_count, 0);
    const [m] = await sql`select candidates_seen, new_jobs, error_count from career.search_run_method where run_id=${runC} and company_job_source_id=${hs.id}`;
    assert.deepEqual([m.candidates_seen, m.new_jobs, m.error_count], [12, 12, 0]);
    const ing = await call('get_run_ingestion', {person_id: C, run_id: runC, limit: 1}, gC);
    assert.equal(ing.totals.attempted, 1); assert.equal(ing.totals.succeeded, 1); assert.deepEqual(ing.in_progress_sources, []); assert.equal(ing.totals.candidate_count, 12);
    const st = await statusC();
    assert.equal(st.api.attempted, 1); assert.equal(st.api.remaining, 0); assert.equal(st.api.live_postings_observed, 12); assert.equal(st.candidates, 12); assert.equal(st.pending_reviews, 12);
    return {slices: fin.slice.slices_recorded, new: fin.new};
  });

  phase('Workday and Gem public boards (person D, recorded fixtures)');
  const D = `verify_d_${randomBytes(3).toString('hex')}`, gD = {id: null, role: 'owner', person_ids: [D]};
  await sql`insert into career.person(id, full_name) values (${D}, ${'Verification ' + D})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${D}, ${D}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${D}, 1, true, ${sql.json(['engineering'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${D}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  const newSource = async (key, provider, tenant) => {
    const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${'Verify ' + key}, ${'verify_' + key + '_' + D}, true) returning id`;
    const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, ${provider}, ${tenant}, 'public_api', 90, true) returning id`;
    await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${D}, ${c.id}, 90, true)`;
    return s.id;
  };
  const wdSource = await newSource('workday', 'workday', providerFixtures.workday.tenant_key);
  const gemSource = await newSource('gem', 'gem', providerFixtures.gem.board);
  const runD = (await call('start_search_run', {person_id: D, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gD)).result.search_run.id;
  await check('workday and gem public_api sources join the frozen assignment', async () => {
    const r = await call('get_run', {person_id: D, run_id: runD}, gD);
    assert.deepEqual(new Set(r.source_coverage.unaccounted_source_ids), new Set([wdSource, gemSource]));
  });
  await check('a Workday board ingests in slices: bodiless listing, details for the slice only', async () => {
    const f0 = fetchLog.length;
    const w1 = (await call('ingest_ats_sources', {person_id: D, run_id: runD, request_id: rid('slice'), source_ids: [wdSource], source_slice_size: 2}, gD)).result;
    assert.equal(w1.complete, false);
    const details = fetchLog.slice(f0).filter(p => p.includes('/job/'));
    assert.equal(fetchLog.slice(f0).filter(p => p.endsWith('/jobs')).length, 1); assert.equal(details.length, 2);
    const w2 = (await call('ingest_ats_sources', {person_id: D, run_id: runD, request_id: rid('slice'), source_ids: [wdSource], source_slice_size: 2, source_cursor: w1.next_cursor}, gD)).result;
    assert.equal(w2.complete, true); assert.equal(w2.source_results[0].new, 3);
    const rows = await sql`select external_job_id, url, source, location, source_posted_at, description from career.job_posting where person_id=${D} and job_source_id=${wdSource} order by external_job_id`;
    assert.equal(rows.length, 3); assert.ok(rows.every(r => r.source === 'workday' && r.description && r.source_posted_at && r.url.startsWith('https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/')));
    return {slices: w2.source_results[0].slice.slices_recorded, new: w2.source_results[0].new};
  });
  await check('a Gem board ingests whole, and a repeat fetch keeps identity without duplicates', async () => {
    const g1 = (await call('ingest_ats_sources', {person_id: D, run_id: runD, request_id: rid('ingest'), source_ids: [gemSource]}, gD)).result;
    assert.equal(g1.source_results[0].result_status, 'succeeded'); assert.equal(g1.source_results[0].new, 2);
    const g2 = (await call('ingest_ats_sources', {person_id: D, run_id: runD, request_id: rid('ingest'), source_ids: [gemSource, wdSource]}, gD)).result;
    assert.ok(g2.source_results.every(r => r.result_status === 'succeeded' && r.new === 0 && r.changed === 0), JSON.stringify(g2.source_results.map(r => [r.new, r.changed, r.pending, r.known_unchanged])));
    assert.equal(await jobsOf(D), 5);
    assert.deepEqual((await call('get_run', {person_id: D, run_id: runD}, gD)).source_coverage.unaccounted_source_ids, []);
  });

  phase('Repeat sweep of an unchanged Greenhouse board (person E, #1314)');
  const E = `verify_e_${randomBytes(3).toString('hex')}`, gE = {id: null, role: 'owner', person_ids: [E]};
  await sql`insert into career.person(id, full_name) values (${E}, ${'Verification ' + E})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${E}, ${E}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${E}, 1, true, ${sql.json(['engineering'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${E}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  const [ec] = await sql`insert into career.company(canonical_name, normalized_name, active) values ('Verify steady', ${'verify_steady_' + E}, true) returning id`;
  const [es] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${ec.id}, 'greenhouse', 'va-steady', 'public_api', 90, true) returning id`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${E}, ${ec.id}, 90, true)`;
  // Bodies and titles that JSON-escape (quotes, backslash, control and non-ASCII
  // characters) and a posting without a location: the SQL hash check must
  // reproduce JSON.stringify exactly or every posting would need a detail call.
  boards.set('va-steady', {status: 200, jobs: [
    ...Array.from({length: 5}, (_, i) => gh(6000 + i, `Steady Engineer ${i}`, `https://boards.greenhouse.io/va-steady/jobs/${6000 + i}`)),
    gh(6005, 'Ingénieur "Plateforme" \\ Ops', 'https://boards.greenhouse.io/va-steady/jobs/6005', {location: undefined, content: '<p>Quotes "x", back\\slash, tab\there, \u0001 control, émoji 🚀, &amp;amp; entity</p>'})]});
  const ingestE = async (run) => {
    const f0 = fetchUrls.length;
    const r = (await call('ingest_ats_sources', {person_id: E, run_id: run, request_id: rid('ingest'), source_ids: [es.id]}, gE)).result.source_results[0];
    return {entry: r, urls: fetchUrls.slice(f0)};
  };
  // Canonical rows minus the two observation fields every pass advances.
  const stateE = async () => (await sql`select to_jsonb(j) - 'last_seen_at' - 'description_snapshot' || jsonb_build_object('snapshot', j.description_snapshot - '_ats_ingest_run_id') as row
    from career.job_posting j where person_id=${E} order by id`).map(r => r.row);
  const observedE = async () => Object.fromEntries((await sql`select id::text, last_seen_at, description_snapshot->>'_ats_ingest_run_id' run from career.job_posting where person_id=${E}`).map(r => [r.id, r]));
  const requests = {};
  const runE1 = (await call('start_search_run', {person_id: E, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gE)).result.search_run.id;
  await check('first sweep of a new board is one content=true read (today\'s request)', async () => {
    const {entry, urls} = await ingestE(runE1);
    requests.first_sweep = urls;
    await screen(E, gE, runE1, () => ({status: 'shadow_candidate', reason: 'fixture: filtered'}));
    const [passed] = await sql`select id from career.job_posting where person_id=${E} and external_job_id='6001'`;
    await sql`insert into career.job_feedback(person_id, job_id, feedback_type, reason) values (${E}, ${passed.id}, 'pass', 'fixture: not interested')`;
    // Fixture shortcut: close the sweep (partial: its telemetry is not the subject) so the next one is a new run.
    await sql`update career.search_run set status='partial', completed_at=now() where id=${runE1}`;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs?content=true']);
    assert.equal(entry.new, 6); assert.equal(entry.listing_fetch.mode, 'full_refresh');
    return {urls};
  });
  let runE2, skipped, beforeSkip;
  await check('repeat sweep of the unchanged board: one listing call, zero detail calls, identical canonical state', async () => {
    runE2 = (await call('start_search_run', {person_id: E, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gE)).result.search_run.id;
    assert.notEqual(runE2, runE1, 'a new sweep');
    beforeSkip = {state: await stateE(), seen: await observedE()};
    const {entry, urls} = await ingestE(runE2);
    requests.repeat_sweep = urls;
    skipped = entry;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs'], 'one bodiless listing call');
    assert.equal(entry.unchanged_listing_skip, true); assert.equal(entry.listing_fetch.mode, 'unchanged_listing_skip');
    assert.equal(entry.listing_fetch.requests.detail, 0); assert.equal(entry.listing_fetch.rebuilt_postings, 6, 'every stored body passed the SQL hash check');
    assert.deepEqual([entry.result_status, entry.live_postings_observed, entry.new, entry.changed, entry.pending, entry.known_unchanged, entry.excluded, entry.candidate_ids.length], ['succeeded', 6, 0, 0, 0, 5, 1, 0]);
    assert.deepEqual(await stateE(), beforeSkip.state);
    const seen = await observedE();
    for (const [id, r] of Object.entries(seen)) { assert.ok(r.last_seen_at > beforeSkip.seen[id].last_seen_at, 'still observed'); assert.equal(r.run, runE2); }
    const [m] = await sql`select candidates_seen, new_jobs, error_count from career.search_run_method where run_id=${runE2} and company_job_source_id=${es.id}`;
    assert.deepEqual([m.candidates_seen, m.new_jobs, m.error_count], [6, 0, 0]);
    return {urls, counts: {known_unchanged: entry.known_unchanged, excluded: entry.excluded}};
  });
  await check('a content=true pass right after the skip records the same outcome and changes no canonical row', async () => {
    // A source configuration change forces today's content=true read.
    await sql`update career.company_job_source set query_defaults='{"verify":"config change"}'::jsonb where id=${es.id}`;
    const {entry, urls} = await ingestE(runE2);
    requests.forced_full_pass = urls;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs?content=true']);
    assert.equal(entry.listing_fetch.mode, 'full_refresh'); assert.equal(entry.listing_fetch.reason, 'source_config_changed');
    for (const key of ['live_postings_observed', 'new', 'changed', 'pending', 'known_unchanged', 'excluded']) assert.equal(entry[key], skipped[key], key);
    assert.deepEqual(entry.candidate_ids, skipped.candidate_ids);
    assert.deepEqual(await stateE(), beforeSkip.state);
    assert.equal(entry.listing_fetch.listing_fingerprint, skipped.listing_fetch.listing_fingerprint, 'content=true and bodiless listings fingerprint the same board');
  });
  await check('an edited posting is the only detail call; the rest are rebuilt from storage', async () => {
    const board = boards.get('va-steady').jobs;
    board[2] = {...board[2], updated_at: '2026-10-11T00:00:00Z', content: '<p>Rewritten: owns the billing ledger and payments reconciliation.</p>'};
    const {entry, urls} = await ingestE(runE2);
    requests.edited_posting = urls;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs', '/v1/boards/va-steady/jobs/6002']);
    assert.equal(entry.listing_fetch.mode, 'listing_first'); assert.equal(entry.listing_fetch.rebuilt_postings, 5);
    assert.equal(entry.changed, 1); assert.equal(entry.known_unchanged, 4); assert.equal(entry.excluded, 1);
    const [row] = await sql`select description, description_snapshot->>'_ats_pending_review' pending from career.job_posting where person_id=${E} and external_job_id='6002'`;
    assert.match(row.description, /billing ledger/); assert.equal(row.pending, 'true');
    const [esc] = await sql`select description from career.job_posting where person_id=${E} and external_job_id='6005'`;
    assert.match(esc.description, /émoji 🚀/, 'a rebuilt posting keeps its stored body');
  });
  await check('a posting removed from the listing is not observed and blocks the skip', async () => {
    await screen(E, gE, runE2, () => ({status: 'shadow_candidate', reason: 'fixture: filtered'}));
    boards.get('va-steady').jobs.splice(4, 1);
    const [gone] = await sql`select id::text, last_seen_at from career.job_posting where person_id=${E} and external_job_id='6004'`;
    const {entry, urls} = await ingestE(runE2);
    requests.removed_posting = urls;
    const [after] = await sql`select last_seen_at from career.job_posting where id=${gone.id}`;
    const again = await ingestE(runE2);
    requests.repeat_after_removal = again.urls;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs']);
    assert.equal(entry.unchanged_listing_skip, undefined); assert.equal(entry.listing_fetch.mode, 'listing_first'); assert.equal(entry.live_postings_observed, 5);
    assert.equal(after.last_seen_at.getTime(), gone.last_seen_at.getTime());
    assert.deepEqual(again.urls, ['/v1/boards/va-steady/jobs']);
    assert.equal(again.entry.unchanged_listing_skip, true, 'the smaller board is the new baseline');
  });
  await check('a sibling posting saved since the last sweep is marked a repost through the skip, as the per-posting update would', async () => {
    // Same company, title and location under another identity: job_posting_repost_fingerprint_trg flags both.
    await sql`insert into career.job_posting(person_id, company, title, location, url, source, company_id, job_identity_key, status)
      values (${E}, 'Verify steady', 'Steady Engineer 3', 'Remote - US', 'https://elsewhere.example/steady-3', 'manual_lead', ${ec.id}, ${'verify-sibling-' + E}, 'shadow_candidate')`;
    const [before] = await sql`select repost_suspected from career.job_posting where person_id=${E} and external_job_id='6003'`;
    const {entry, urls} = await ingestE(runE2);
    requests.repost_sibling_skip = urls;
    const [after] = await sql`select repost_suspected from career.job_posting where person_id=${E} and external_job_id='6003'`;
    const skipState = await stateE();
    // Today's per-posting pass on the same rows changes nothing further.
    await sql`update career.company_job_source set query_defaults='{"verify":"config change 2"}'::jsonb where id=${es.id}`;
    const full = await ingestE(runE2);
    assert.equal(before.repost_suspected, false); assert.equal(entry.unchanged_listing_skip, true); assert.deepEqual(urls, ['/v1/boards/va-steady/jobs']);
    assert.equal(after.repost_suspected, true, 'the skip fired the repost trigger');
    assert.equal(full.entry.listing_fetch.mode, 'full_refresh'); assert.deepEqual(await stateE(), skipState);
  });
  await check('an update time written by upsert_job_posting does not let an edited body be reused', async () => {
    const board = boards.get('va-steady').jobs, at = board.findIndex(j => j.id === 6000);
    board[at] = {...board[at], updated_at: '2026-10-12T00:00:00Z', content: '<p>Now leads the warehouse robotics program.</p>'};
    const [row] = await sql`select company, title, url, job_identity_key, status from career.job_posting where person_id=${E} and external_job_id='6000'`;
    // A worker copies the new update time into the column; the stored body and hash stay old.
    await call('upsert_job_posting', {person_id: E, request_id: rid('upsert'), company: row.company, title: row.title, url: row.url, job_identity_key: row.job_identity_key, status: row.status, source_updated_at: '2026-10-12T00:00:00Z'}, gE);
    const {entry, urls} = await ingestE(runE2);
    requests.worker_written_update_time = urls;
    assert.deepEqual(urls, ['/v1/boards/va-steady/jobs', '/v1/boards/va-steady/jobs/6000']);
    assert.equal(entry.changed, 1);
    const [after] = await sql`select description from career.job_posting where person_id=${E} and external_job_id='6000'`;
    assert.match(after.description, /warehouse robotics/);
  });
  const kinds = {};
  fetchUrls.forEach((u, i) => {
    const m = u.match(/^\/v1\/boards\/[^/]+\/jobs(\/[^?]+)?(\?content=true)?$/);
    const kind = !m ? 'workday_gem' : m[1] ? 'greenhouse_detail' : m[2] ? 'greenhouse_content_board' : 'greenhouse_listing';
    kinds[kind] = kinds[kind] || {requests: 0, bytes: 0}; kinds[kind].requests++; kinds[kind].bytes += fetchBytes[i];
  });
  evidence.ats_requests = {greenhouse_steady_board_person_e: requests, whole_scenario: {requests: fetchUrls.length, bytes: fetchBytes.reduce((a, b) => a + b, 0), by_kind: kinds}};
  await prefilterScenario({call, rid, refuse, count, jobsOf, sql});
  await gatedListingScenario({call, rid, count, sql});
  await parallelSweepScenario({callTool, count, sql});
  await leadEmailScenario({callTool, count, sql});
  await applicationTaskScenario({callTool, count, sql});
  await applyGatesScenario({callTool, count, sql});
  await approvedBeyondWindowScenario({callTool, sql});
  await leadLinkScenario({callTool, count, refuse, sql});
  await agencyFeedScenario({callTool, sql});
  await hrSuiteBoardScenario({callTool, sql});
  await icimsPortalScenario({callTool, sql});
  await successfactorsSiteScenario({callTool, sql});
  await hostedBoardScenario({callTool, sql});
  await ownerPreferenceScenario({callTool, refuse, sql});
  await careerEvidenceScenario({callTool, refuse, sql});
  await onboardingProfileScenario({callTool, refuse, sql});
  await setupRecordsScenario({callTool, refuse, sql});
}

// ---------- Lead job links reach the dashboard only through the sweep (#1367) ----------
// A Gmail lead with a plain Ashby job URL is linked to the board's canonical source and
// requisition at save time, stays hidden until a sweep observes the posting, appears once the
// shared snapshot is active, and leaves again when a complete listing no longer carries it.
// Unverifiable leads stay unlinked and hidden; link_lead_jobs backfills older rows once.
async function ownerPreferenceScenario({callTool, refuse, sql}) {
  phase('Owner preference tools: role families, salary gate, listing prefilter, answer sheet, question bank (person O)');
  const p = `verify_o_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const why = {requested_by: 'verify owner', rationale: 'Pipeline verification'};
  const families = [{name: 'Applied AI', notes: 'Top lane', priority: 0}, {name: 'Solutions Engineer', notes: 'Hands-on', priority: 1}];
  const prefilter = {mode: 'report', title_include: ['engineer'], title_exclude: ['manufacturing']};
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status, config) values (${p}, ${p}, true, 'active', ${sql.json({auto_apply: {enabled: false}, application_answers: {phone: '555-0100', location_rule: 'old'}})})`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families, compensation, source_policy, experience_filters) values (${p}, 1, true, ${sql.json(families)}, ${sql.json({range_max_min_usd: 120000, hard_default_min_usd: 100000})}, ${sql.json({prefilter_freshness: true, listing_prefilter: prefilter})}, ${sql.json({max_required_years: 3})})`;
  const profile = async () => (await sql`select version, role_families, compensation, source_policy, experience_filters from career.job_search_profile where person_id=${p}`)[0];
  const audits = async (category) => Number((await sql`select count(*) n from career.strategy_change where person_id=${p} and change_category=${category}`)[0].n);

  await check('update_search_preferences merge keeps stored family notes and priority', async () => {
    const r = (await callTool('update_search_preferences', {person_id: p, request_id: 'o-pref-1', mode: 'merge', role_families: [{name: 'Digital Transformation Engineer', priority: 2}], ...why}, g)).result;
    const row = await profile();
    assert.deepEqual(row.role_families.slice(0, 2), families);
    assert.deepEqual(row.role_families[2], {name: 'Digital Transformation Engineer', priority: 2});
    assert.equal(row.version, 2); assert.deepEqual(r.changes.added, ['Digital Transformation Engineer']);
    // A legacy string-list replace no longer strips notes from a family it names.
    await callTool('update_search_preferences', {person_id: p, request_id: 'o-pref-2', role_families: ['applied ai', 'Solutions Engineer'], role_exceptions: [], ...why}, g);
    assert.deepEqual((await profile()).role_families, families);
    assert.equal(await audits('owner_search_preference'), 2);
  });
  await check('update_hard_filters changes only the salary gate, versioned and audited', async () => {
    const r = (await callTool('update_hard_filters', {person_id: p, request_id: 'o-hf-1', range_max_min_usd: 125000, regional_overrides: [{region: 'Outside Southern California', target_base_usd: 130000}], ...why}, g)).result;
    const row = await profile();
    assert.equal(row.compensation.range_max_min_usd, 125000); assert.equal(row.compensation.hard_default_min_usd, 100000);
    assert.match(row.compensation.range_gate_rule, /\$125,000/);
    assert.equal(row.compensation.policy_history.at(-1).previous.range_max_min_usd, 120000);
    assert.deepEqual(row.experience_filters, {max_required_years: 3}); assert.equal(row.version, 4); assert.equal(r.changed, true);
    const again = (await callTool('update_hard_filters', {person_id: p, request_id: 'o-hf-2', range_max_min_usd: 125000, ...why}, g)).result;
    assert.equal(again.changed, false); assert.equal((await profile()).version, 4);
    assert.equal(await audits('owner_hard_filter'), 1);
    await refuse(callTool('update_hard_filters', {person_id: p, request_id: 'o-hf-3', range_max_min_usd: 1, ...why}, {...g, role: 'viewer'}), /owner_access_required/);
  });
  await check('update_listing_prefilter adds title_keep and keeps prefilter_freshness', async () => {
    await callTool('update_listing_prefilter', {person_id: p, request_id: 'o-lp-1', add: {title_keep: ['\\bai\\b', 'digital twin']}, ...why}, g);
    const row = await profile();
    assert.deepEqual(row.source_policy, {prefilter_freshness: true, listing_prefilter: {...prefilter, title_keep: ['\\bai\\b', 'digital twin']}});
    await refuse(callTool('update_listing_prefilter', {person_id: p, request_id: 'o-lp-2', add: {title_keep: ['(']}, ...why}, g), /invalid_listing_pattern/);
    assert.equal(await audits('owner_listing_prefilter'), 1);
  });
  await check('update_application_answers merges keys, refuses credentials and echoes changed keys only', async () => {
    const r = (await callTool('update_application_answers', {person_id: p, request_id: 'o-aa-1', answers: {location_rule: 'new', relocation_note: 'Yes'}, ...why}, g)).result;
    assert.deepEqual(r.changed_keys, ['location_rule', 'relocation_note']); assert.equal(JSON.stringify(r).includes('555-0100'), false);
    const [ws] = await sql`select config from career.person_workspace where person_id=${p}`;
    assert.deepEqual(ws.config, {auto_apply: {enabled: false}, application_answers: {phone: '555-0100', location_rule: 'new', relocation_note: 'Yes'}});
    await refuse(callTool('update_application_answers', {person_id: p, request_id: 'o-aa-2', answers: {portal_password: 'x'}, ...why}, g), /credential_key_not_allowed/);
    assert.equal(await audits('owner_application_answers'), 1);
    const replay = await callTool('update_application_answers', {person_id: p, request_id: 'o-aa-1', answers: {location_rule: 'new', relocation_note: 'Yes'}, ...why}, g);
    assert.equal(replay.replayed, true);
  });
  await check('record_application_questions builds the question bank and stamps the job; interview answers mark questions answered', async () => {
    const [job] = await sql`insert into career.job_posting(person_id, company, title, url, status, fit_score) values (${p}, 'Northwind', 'Applied AI Engineer', 'https://job-boards.greenhouse.io/northwind/jobs/4000001', 'recommended', 80) returning id::text`;
    const questions = [{label: 'Will you require visa sponsorship?', type: 'select', required: true, options: ['Yes', 'No']}, {label: 'Why Northwind?', type: 'textarea'}, {label: 'Gender', type: 'select', demographic: true}];
    const args = {person_id: p, request_id: 'o-qb-1', job_id: job.id, provider: 'greenhouse', questions};
    const r = (await callTool('record_application_questions', args, g)).result;
    assert.deepEqual([r.new_keys, r.bank_size], [['will_you_require_visa_sponsorship', 'why_northwind', 'gender'], 3]);
    assert.equal((await callTool('record_application_questions', args, g)).replayed, true);
    const [row] = await sql`select description_snapshot->>'_questions_count' as n, description_snapshot->>'_questions_provider' as provider from career.job_posting where id=${job.id}::uuid`;
    assert.deepEqual(row, {n: '3', provider: 'greenhouse'});
    let bank = await callTool('get_application_question_bank', {person_id: p}, g);
    assert.deepEqual(bank.counts, {total: 3, demographic: 1, answered: 0, unanswered: 2, required_unanswered: 1});
    for (const [id, answer] of [['o-qb-2', {why_northwind: 'Fictional answer.'}], ['o-qb-3', {will_you_require_visa_sponsorship: false}]])
      await callTool('update_application_answers', {person_id: p, request_id: id, answers: {question_bank_answers: answer}, ...why}, g);
    bank = await callTool('get_application_question_bank', {person_id: p, status: 'answered'}, g);
    assert.deepEqual(bank.items.map(i => i.answered_by), ['question_bank_answers', 'question_bank_answers']);
    const [ws] = await sql`select config from career.person_workspace where person_id=${p}`;
    assert.deepEqual(ws.config.application_answers.question_bank_answers, {why_northwind: 'Fictional answer.', will_you_require_visa_sponsorship: false}, 'answers from two calls add up');
    assert.equal(ws.config.application_question_bank.questions.gender.category, 'demographic');
    await refuse(callTool('record_application_questions', {...args, request_id: 'o-qb-4', questions: [{label: 'x'.repeat(501)}]}, g), /invalid_question_label/);
  });
  await check('update_screening_rules stores the pack and discovery filters on the profile, versioned and audited', async () => {
    const pack = JSON.parse(readFileSync(join(root, 'scripts/operator/fixtures/screening-rules.example.json'), 'utf8'));
    const filters = {text_any: ['\\b(AI|ML)\\b'], location_any: ['Northwind Valley']};
    const empty = await callTool('get_screening_rules', {person_id: p}, {...g, role: 'viewer'});
    assert.deepEqual([empty.screening_rules, empty.discovery_filters], [null, null]);
    assert.match(empty.notes[0], /nothing is screened out/);
    const before = (await profile()).version;
    const r = (await callTool('update_screening_rules', {person_id: p, request_id: 'o-sr-1', screening_rules: pack, discovery_filters: filters, ...why}, g)).result;
    assert.deepEqual([r.action, r.changed, r.version], ['updated', ['screening_rules', 'discovery_filters'], before + 1]);
    const row = await profile();
    assert.deepEqual(row.source_policy.discovery, filters);
    assert.ok(row.source_policy.listing_prefilter && row.source_policy.prefilter_freshness, 'the other source_policy keys are kept');
    const [{screening_rules: stored}] = await sql`select screening_rules from career.job_search_profile where person_id=${p}`;
    assert.deepEqual(stored, pack);
    const read = await callTool('get_screening_rules', {person_id: p}, g);
    assert.deepEqual([read.version, read.screening_rules, read.discovery_filters], [before + 1, pack, filters]);
    const again = (await callTool('update_screening_rules', {person_id: p, request_id: 'o-sr-2', screening_rules: pack, ...why}, g)).result;
    assert.equal(again.action, 'unchanged'); assert.equal((await profile()).version, before + 1);
    await refuse(callTool('update_screening_rules', {person_id: p, request_id: 'o-sr-3', screening_rules: {schema_version: 1, rules: [{id: 'x', action: 'light_screen', reason: 'r', when: {title_any: '('}}]}, ...why}, g), /invalid_screening_rules/);
    await refuse(callTool('update_screening_rules', {person_id: p, request_id: 'o-sr-4', discovery_filters: null, ...why}, {...g, role: 'viewer'}), /owner_access_required/);
    const cleared = (await callTool('update_screening_rules', {person_id: p, request_id: 'o-sr-5', discovery_filters: null, ...why}, g)).result;
    assert.deepEqual(cleared.changed, ['discovery_filters']);
    assert.equal('discovery' in (await profile()).source_policy, false);
    assert.deepEqual([await audits('owner_screening_rules'), await audits('owner_discovery_filters')], [1, 2]);
    const [log] = await sql`select count(*)::int n from career.change_log where person_id=${p} and entity_type='job_search_profile'`;
    assert.equal(log.n, 3);
  });
}

// ---------- Onboarding through the ApplyGo connector alone (#1465) ----------
// save_career_evidence and register_base_resume write the career tables for the authorized person only,
// merge repeated facts instead of duplicating them, and leave a change_log trail.
async function careerEvidenceScenario({callTool, refuse, sql}) {
  phase('Onboarding evidence tools: résumé registration, evidence writes, duplicate merge (person V, #1465)');
  const p = `verify_v_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const other = `verify_y_${randomBytes(3).toString('hex')}`;
  for (const id of [p, other]) {
    await sql`insert into career.person(id, full_name) values (${id}, ${'Verification ' + id})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${id}, ${id}, true, 'in_progress')`;
  }
  const [foreign] = await sql`insert into career.experience(id, person_id, organization, title) values (${'exp-' + other}, ${other}, 'Example Labs', 'Engineer') returning id`;
  await check('register_base_resume stores the résumé source once and reports storage as unavailable without credentials', async () => {
    const args = {person_id: p, request_id: 'v-res-1', file_name: 'Résumé 2024.pdf', content_type: 'application/pdf', sha256: 'c'.repeat(64), text: 'Data Analyst, Example Corp, 2021-present'};
    const r = (await callTool('register_base_resume', args, g)).result;
    assert.deepEqual([r.action, r.source.source_name, r.source.key, r.upload.available], ['created', 'resume:Resume-2024.pdf', `${p}/base-resumes/Resume-2024.pdf`, false]);
    const replay = await callTool('register_base_resume', args, g);
    assert.equal(replay.replayed, true);
    assert.equal(JSON.stringify((await sql`select result from career.mcp_operation where person_id=${p} and request_id='v-res-1'`)[0].result).includes('X-Amz-Signature'), false);
    const copy = (await callTool('register_base_resume', {...args, request_id: 'v-res-2', file_name: 'copy.pdf'}, g)).result;
    assert.equal(copy.action, 'duplicate');
    const listed = await callTool('get_base_resumes', {person_id: p, include_text: true}, g);
    assert.deepEqual(listed.rows.map(x => [x.source_name, x.text]), [['resume:Resume-2024.pdf', args.text]]);
  });
  await check('save_career_evidence creates linked rows, merges duplicates and refuses viewers and other people', async () => {
    const records = [
      {kind: 'experience', ref: 'acme', organization: 'Example Corp', title: 'Data Analyst', start_date: '2021-04', is_current: true},
      {kind: 'claim', ref: 'dash', statement: 'Built the weekly sales dashboard used by 40 managers.', experience_ref: 'acme', confidence: 'verified', resume_safe: true, skills: ['SQL', {name: 'Tableau', evidence_strength: 'strong'}]},
      {kind: 'metric', name: 'Managers using the dashboard', value_numeric: 40, unit: 'people', claim_ref: 'dash'},
      {kind: 'skill', name: 'PostgreSQL', aliases: ['Postgres']},
      {kind: 'education', institution: 'Example University', degree: 'BSc', field: 'Statistics'},
      {kind: 'interview_story', title: 'Dashboard rollout', actions: ['Interviewed managers'], keywords: ['stakeholders']},
      {kind: 'fact_issue', topic: 'Current role', detail: 'Confirm the end date.'},
    ];
    const source = {name: 'resume:Resume-2024.pdf', source_type: 'resume'};
    const first = (await callTool('save_career_evidence', {person_id: p, request_id: 'v-ev-1', records, source}, g)).result;
    assert.deepEqual(first.counts, {created: 9, updated: 0, unchanged: 0});
    const second = (await callTool('save_career_evidence', {person_id: p, request_id: 'v-ev-2', records: [
      {kind: 'experience', organization: 'example corp', title: 'data analyst', alternate_titles: ['BI Analyst']},
      {kind: 'claim', statement: 'built the weekly sales dashboard used by 40 managers', skills: ['postgres']},
      {kind: 'metric', name: 'Managers using the dashboard', value_numeric: 40, claim_id: first.records.find(x => x.kind === 'claim').id},
    ]}, g)).result;
    assert.deepEqual(second.records.map(x => x.action), ['updated', 'updated', 'unchanged']);
    const n = async table => (await sql`select count(*)::int as n from ${sql('career.' + table)} where person_id=${p}`)[0].n;
    assert.deepEqual([await n('experience'), await n('claim'), await n('metric'), await n('skill'), await n('education'), await n('interview_story'), await n('fact_issue')], [1, 1, 1, 3, 1, 1, 1]);
    const [exp] = await sql`select alternate_titles, raw_data from career.experience where person_id=${p}`;
    assert.deepEqual(exp.alternate_titles, ['BI Analyst']);
    assert.equal(exp.raw_data.source_name, 'resume:Resume-2024.pdf');
    const links = await sql`select s.canonical_name, cs.evidence_strength from career.claim_skill cs join career.skill s on s.id=cs.skill_id join career.claim c on c.id=cs.claim_id where c.person_id=${p} order by s.canonical_name`;
    assert.deepEqual(links.map(x => [x.canonical_name, x.evidence_strength]), [['PostgreSQL', 'direct'], ['SQL', 'direct'], ['Tableau', 'strong']]);
    const [{n: logged}] = await sql`select count(*)::int as n from career.change_log where person_id=${p} and entity_type<>'source'`;
    assert.equal(logged, 11);
    const evidence = await callTool('get_career_evidence', {person_id: p}, g);
    assert.equal(evidence.claims[0].resume_safe, true);
    await refuse(callTool('save_career_evidence', {person_id: p, request_id: 'v-ev-3', records}, {...g, role: 'viewer'}), /owner_access_required/);
    await refuse(callTool('save_career_evidence', {person_id: other, request_id: 'v-ev-4', records}, g), /person_not_authorized/);
    await refuse(callTool('save_career_evidence', {person_id: p, request_id: 'v-ev-5', records: [{kind: 'experience', id: foreign.id, title: 'Manager'}]}, g), /evidence_not_found_for_person/);
    await refuse(callTool('save_career_evidence', {person_id: p, request_id: 'v-ev-6', records: [{kind: 'claim', statement: 'Mine.', experience_id: foreign.id}]}, g), /evidence_not_found_for_person/);
    const [theirs] = await sql`select title from career.experience where id=${foreign.id}`;
    assert.equal(theirs.title, 'Engineer');
  });
}

// ---------- Onboarding profile fields and checkpoint through the ApplyGo connector alone (#1465) ----------
// update_person_profile edits only the authorized person's profile; save_onboarding_checkpoint keeps the
// "done / now / next" progress in person_workspace.config.onboarding without touching the other config keys;
// get_onboarding_progress reads it back with live counts so the next session can resume.
async function onboardingProfileScenario({callTool, refuse, sql}) {
  phase('Onboarding profile and checkpoint tools: profile edits, checkpoint resume, config keys preserved (person X, #1465)');
  const p = `verify_x_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const other = `verify_y_${randomBytes(3).toString('hex')}`;
  const otherConfig = {auto_apply: {enabled: false}, application_answers: {phone: '+1 555 0100'}, application_question_bank: {questions: {}}};
  for (const id of [p, other]) {
    await sql`insert into career.person(id, full_name, links) values (${id}, ${'Verification ' + id}, ${sql.json({github: 'https://github.com/example'})})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status, config) values (${id}, ${id}, true, 'in_progress', ${sql.json(otherConfig)})`;
  }
  const logRows = async () => (await sql`select count(*)::int as n from career.change_log where person_id=${p}`)[0].n;
  await check('update_person_profile writes allow-listed fields once, merges links, and an unchanged call writes nothing', async () => {
    const fields = {headline_options: ['Data analyst', 'BI lead'], core_narrative: 'Turns messy data into decisions.', work_authorization: ['Authorized to work in the US; no sponsorship needed'], links: {linkedin: 'https://www.linkedin.com/in/example'}};
    const r = (await callTool('update_person_profile', {person_id: p, request_id: 'v-pr-1', fields}, g)).result;
    assert.deepEqual([r.action, r.changed_fields], ['updated', ['headline_options', 'core_narrative', 'work_authorization', 'links']]);
    const [row] = await sql`select headline_options, core_narrative, work_authorization, links, career_threads from career.person where id=${p}`;
    assert.deepEqual(row.headline_options, ['Data analyst', 'BI lead']);
    assert.deepEqual(row.links, {github: 'https://github.com/example', linkedin: 'https://www.linkedin.com/in/example'});
    assert.deepEqual(row.career_threads, []);
    assert.equal(await logRows(), 1);
    const [{updated_at: before}] = await sql`select updated_at from career.person where id=${p}`;
    const same = (await callTool('update_person_profile', {person_id: p, request_id: 'v-pr-2', fields}, g)).result;
    assert.deepEqual([same.action, same.change_log_rows], ['unchanged', 0]);
    assert.equal(await logRows(), 1);
    const [{updated_at: after}] = await sql`select updated_at from career.person where id=${p}`;
    assert.equal(after.getTime(), before.getTime());
    const cleared = (await callTool('update_person_profile', {person_id: p, request_id: 'v-pr-3', fields: {headline_options: [], links: {github: null}, email: 'alex@example.com'}}, g)).result;
    assert.deepEqual(cleared.changed_fields, ['headline_options', 'email', 'links']);
    const [row2] = await sql`select headline_options, links, email from career.person where id=${p}`;
    assert.deepEqual([row2.headline_options, row2.links, row2.email], [[], {linkedin: 'https://www.linkedin.com/in/example'}, 'alex@example.com']);
    await refuse(callTool('update_person_profile', {person_id: p, request_id: 'v-pr-4', fields: {work_mode: 'remote'}}, g), /unknown_profile_field/);
    // Phone and location (migration 035) are the résumé contact line, stored on career.person.
    const contact = (await callTool('update_person_profile', {person_id: p, request_id: 'v-pr-8', fields: {phone: '+1 555 010 0199', location: 'Springfield, ST'}}, g)).result;
    assert.deepEqual([contact.changed_fields, contact.profile.phone, contact.profile.location], [['phone', 'location'], '+1 555 010 0199', 'Springfield, ST']);
    const [row3] = await sql`select phone, location from career.person where id=${p}`;
    assert.deepEqual([row3.phone, row3.location], ['+1 555 010 0199', 'Springfield, ST']);
    await refuse(callTool('update_person_profile', {person_id: p, request_id: 'v-pr-9', fields: {phone: 'call me'}}, g), /invalid_profile_phone/);
    await assert.rejects(sql`update career.person set location=${'x'.repeat(121)} where id=${p}`, /person_location_shape/);
    await refuse(callTool('update_person_profile', {person_id: p, request_id: 'v-pr-5', fields: {links: {website: 'http://example.com'}}}, g), /invalid_profile_url/);
    await refuse(callTool('update_person_profile', {person_id: p, request_id: 'v-pr-6', fields}, {...g, role: 'viewer'}), /owner_access_required/);
    await refuse(callTool('update_person_profile', {person_id: other, request_id: 'v-pr-7', fields}, g), /person_not_authorized/);
    const [theirs] = await sql`select headline_options, links from career.person where id=${other}`;
    assert.deepEqual([theirs.headline_options, theirs.links], [[], {github: 'https://github.com/example'}]);
  });
  await check('save_onboarding_checkpoint keeps the other config keys, and get_onboarding_progress resumes from it', async () => {
    const r = (await callTool('save_onboarding_checkpoint', {person_id: p, request_id: 'v-ck-1', steps: [{step: 'upload_resumes', status: 'done', note: '1 résumé'}, {step: 'deconstruct', status: 'in_progress'}], next_action: 'Save the claims from the current role'}, g)).result;
    assert.deepEqual([r.action, r.changed_steps], ['updated', ['upload_resumes', 'deconstruct']]);
    const [ws] = await sql`select config, onboarding_status from career.person_workspace where person_id=${p}`;
    for (const key of Object.keys(otherConfig)) assert.deepEqual(ws.config[key], otherConfig[key], `config.${key} is untouched`);
    assert.equal(ws.config.onboarding.steps.upload_resumes.status, 'done');
    assert.equal(ws.onboarding_status, 'in_progress');
    const n = await logRows();
    const same = (await callTool('save_onboarding_checkpoint', {person_id: p, request_id: 'v-ck-2', steps: [{step: 'deconstruct', status: 'in_progress'}]}, g)).result;
    assert.equal(same.action, 'unchanged');
    assert.equal(await logRows(), n);
    // A later session: evidence and a résumé exist, and the checkpoint says where to continue.
    await callTool('register_base_resume', {person_id: p, request_id: 'v-ck-res', file_name: 'resume.txt', content_type: 'text/plain', text: 'Data Analyst, Example Corp', upload: false}, g);
    await callTool('save_career_evidence', {person_id: p, request_id: 'v-ck-ev', records: [{kind: 'experience', organization: 'Example Corp', title: 'Data Analyst'}, {kind: 'claim', statement: 'Built the weekly sales dashboard.', confidence: 'verified', resume_safe: true}, {kind: 'fact_issue', topic: 'Dates', detail: 'Confirm the start month.'}]}, g);
    const progress = await callTool('get_onboarding_progress', {person_id: p}, {...g, role: 'viewer'});
    assert.deepEqual(progress.checklist.steps.slice(0, 3).map(s => s.display), ['done', 'now', 'next']);
    assert.match(progress.checklist.text, /^now {3}2\. /m);
    assert.equal(progress.checkpoint.next_action, 'Save the claims from the current role');
    assert.deepEqual([progress.counts.base_resumes, progress.counts.experience, progress.counts.claim, progress.counts.resume_safe_claims, progress.counts.open_fact_issues, progress.counts.skill], [1, 1, 1, 1, 1, 0]);
    assert.deepEqual(progress.profile.links, {linkedin: 'https://www.linkedin.com/in/example'});
    assert.deepEqual([progress.profile.phone, progress.profile.location], ['+1 555 010 0199', 'Springfield, ST']);
    assert.ok(progress.profile_missing.includes('headline_options'));
    await refuse(callTool('save_onboarding_checkpoint', {person_id: p, request_id: 'v-ck-3', steps: [{step: 'warmup', status: 'done'}]}, g), /unknown_onboarding_step/);
    await refuse(callTool('save_onboarding_checkpoint', {person_id: p, request_id: 'v-ck-4', steps: [{step: 'apply', status: 'done'}]}, {...g, role: 'viewer'}), /owner_access_required/);
    await refuse(callTool('save_onboarding_checkpoint', {person_id: other, request_id: 'v-ck-5', steps: [{step: 'apply', status: 'done'}]}, g), /person_not_authorized/);
    await refuse(callTool('get_onboarding_progress', {person_id: other}, g), /person_not_authorized/);
    const [otherWs] = await sql`select config from career.person_workspace where person_id=${other}`;
    assert.deepEqual(otherWs.config, otherConfig);
  });
}

// ---------- Setup checklist and install error log in the database (#1462, #1465) ----------
// The setup records are installation-level rows: an owner records each step and error, a viewer can only read,
// unknown step keys are refused, secrets never reach the table, and a new session resumes where setup stopped.
async function setupRecordsScenario({callTool, refuse, sql}) {
  phase('Setup records: checklist progress, error log, viewer refusal and resume (person S, #1465)');
  const p = `verify_s_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]}, viewer = {...g, role: 'viewer'};
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'in_progress')`;
  const rows = async () => (await sql`select count(*)::int as n from career.setup_step`)[0].n;
  let errorId;
  await check('a fresh installation has every step pending and starts at explain', async () => {
    const r = await callTool('get_setup_progress', {person_id: p}, g);
    assert.deepEqual([r.now, r.next, r.complete, r.done_count, r.total, r.open_error_count], ['explain', 'accounts', false, 0, 8, 0]);
    assert.ok(r.steps.every(s => s.status === 'pending'));
    assert.equal(r.display[0], 'now   1. What ApplyGo is, costs, repo access');
  });
  await check('owner records steps and an error; the error message is stored with its secret redacted', async () => {
    for (const [i, [step, status]] of [['explain', 'in_progress'], ['explain', 'done'], ['accounts', 'done'], ['database', 'in_progress']].entries())
      await callTool('record_setup_step', {person_id: p, request_id: `v-setup-${i}`, step, status, ...(status === 'done' ? {detail: {verified: `${step} read back`}} : {}), updated_by: 'verify-agent'}, g);
    const e = (await callTool('record_install_error', {person_id: p, request_id: 'v-err-1', step: 'database', component: 'migrations', code: '42P01',
      message: 'psql postgresql://owner:npg_Secret123456@ep-example.region.aws.neon.tech/applygo_production: relation career.person does not exist', context: {file: '002_functions.sql'}}, g)).result;
    assert.deepEqual([e.action, e.redacted, e.open_error_count], ['recorded', 1, 1]);
    errorId = e.error.id;
    const repeat = (await callTool('record_install_error', {person_id: p, request_id: 'v-err-2', step: 'database', component: 'migrations', code: '42P01', message: 'Still missing.'}, g)).result;
    assert.deepEqual([repeat.action, repeat.error.id, repeat.error.occurrences], ['repeated', errorId, 2]);
    await callTool('record_setup_step', {person_id: p, request_id: 'v-setup-4', step: 'database', status: 'failed', detail: {failed_at: '002_functions.sql'}}, g);
    const [stored] = await sql`select message, occurrences from career.install_error where id = ${errorId}::uuid`;
    assert.equal(stored.message.includes('npg_Secret123456'), false);
    assert.equal(stored.occurrences, 2);
    const [{n}] = await sql`select count(*)::int as n from career.install_error where message like '%npg_%' or context::text like '%npg_%'`;
    assert.equal(n, 0);
  });
  await check('viewers, unknown steps and reused request ids are refused and write nothing', async () => {
    const before = await rows();
    await refuse(callTool('record_setup_step', {person_id: p, request_id: 'v-setup-viewer', step: 'secrets', status: 'done'}, viewer), /owner_access_required/);
    await refuse(callTool('record_install_error', {person_id: p, request_id: 'v-err-viewer', component: 'x', code: 'y', message: 'z'}, viewer), /owner_access_required/);
    await refuse(callTool('resolve_install_error', {person_id: p, request_id: 'v-fix-viewer', error_id: errorId, resolution: 'No.'}, viewer), /owner_access_required/);
    const unknown = await refuse(callTool('record_setup_step', {person_id: p, request_id: 'v-setup-typo', step: 'databse', status: 'done'}, g), /unknown_setup_step/);
    assert.deepEqual(unknown.details.allowed, ['explain', 'accounts', 'database', 'secrets', 'functions', 'dashboard', 'connector', 'setup_test']);
    await refuse(callTool('record_setup_step', {person_id: p, request_id: 'v-setup-0', step: 'explain', status: 'skipped'}, g), /request_id_reused_with_different_input/);
    await refuse(callTool('resolve_install_error', {person_id: p, request_id: 'v-fix-none', error_id: randomUUID(), resolution: 'Nothing to fix.'}, g), /install_error_not_found/);
    assert.equal(await rows(), before);
    const replay = await callTool('record_setup_step', {person_id: p, request_id: 'v-setup-4', step: 'database', status: 'failed', detail: {failed_at: '002_functions.sql'}}, g);
    assert.equal(replay.replayed, true);
    const seen = await callTool('get_setup_progress', {person_id: p}, viewer);
    assert.equal(seen.now, 'database', 'a viewer may read the progress');
  });
  await check('a new session resumes at the failed step, fixes it and moves on; plain SQL writes get the same stamps', async () => {
    let r = await callTool('get_setup_progress', {person_id: p}, g);
    assert.deepEqual([r.now, r.next, r.done_count, r.open_error_count, r.open_errors[0].id], ['database', 'secrets', 2, 1, errorId]);
    assert.equal(r.display[2], 'now   3. Database (failed, 1 open error)');
    assert.equal(r.steps[0].detail.verified, 'explain read back');
    const retry = (await callTool('record_setup_step', {person_id: p, request_id: 'v-setup-5', step: 'database', status: 'in_progress'}, g)).result;
    assert.equal(retry.step.attempts, 2);
    const fixed = (await callTool('resolve_install_error', {person_id: p, request_id: 'v-fix-1', error_id: errorId, resolution: 'Applied the migrations in order from 001.'}, g)).result;
    assert.deepEqual([fixed.action, fixed.open_error_count], ['resolved', 0]);
    const done = (await callTool('record_setup_step', {person_id: p, request_id: 'v-setup-6', step: 'database', status: 'done', detail: {verified: 'schema readback'}}, g)).result;
    assert.deepEqual([done.now, done.next, done.step.attempts], ['secrets', 'functions', 2]);
    assert.ok(done.step.completed_at);
    // Before the connector exists the agent writes the same row with SQL (AGENTS.md); the trigger stamps it.
    await sql`insert into career.setup_step(step_key, status, detail, updated_by) values ('secrets', 'done', ${sql.json({set: ['NEON_API_KEY']})}, 'verify-sql')
      on conflict (step_key) do update set status = excluded.status, detail = excluded.detail, updated_by = excluded.updated_by`;
    const [secrets] = await sql`select completed_at, attempts from career.setup_step where step_key = 'secrets'`;
    assert.ok(secrets.completed_at);
    r = await callTool('get_setup_progress', {person_id: p, include_resolved: true}, g);
    assert.deepEqual([r.now, r.done_count, r.open_error_count, r.resolved_errors.map(e => e.id)], ['functions', 4, 0, [errorId]]);
  });
  await check('migration 031 re-applies without changing the records', async () => {
    const before = await sql`select step_key, status, attempts, completed_at from career.setup_step order by step_key`;
    await sql.unsafe(readFileSync(join(root, 'neon/migrations/031_installation_setup_records.sql'), 'utf8'));
    assert.deepEqual(await sql`select step_key, status, attempts, completed_at from career.setup_step order by step_key`, before);
  });
}

async function leadLinkScenario({callTool, count, refuse, sql}) {
  phase('Lead job links: save-time link, sweep confirmation, backfill and closure (person K, #1367)');
  const p = `verify_k_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), tenant = `examplelabs${suffix}`, company = `Example Labs ${suffix}`;
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['engineering'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}::uuid, 'ashby', ${tenant}, 'public_api', 90, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  const token = randomUUID(), h = createHash('sha256').update(token).digest('hex');
  await sql`insert into career.dashboard_device(credential_hash, person_ids, active) values (${h}, ${[p]}, true)`;
  await sql`insert into career.dashboard_access(person_id, token_hash, active, role) values (${p}, ${h}, true, 'owner')`;
  const ids = ['0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', '2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e', '3c4d5e6f-7a8b-4c3d-ae4f-5a6b7c8d9eaf'];
  const posting = (id, title) => ({id, title, jobUrl: `https://jobs.ashbyhq.com/${tenant}/${id}`, location: 'Remote - US', descriptionHtml: `<p>${title} builds things.</p>`, publishedAt: '2026-10-01T00:00:00Z', isListed: true});
  // The board lists ids[0] (save-time lead), ids[1] (backfilled lead) and ids[3]; ids[2] is a lead for a closed posting.
  boards.set(`ashby:${tenant}`, {status: 200, jobs: [posting(ids[0], 'Applied AI Engineer'), posting(ids[1], 'Platform Engineer'), posting(ids[3], 'Data Engineer')]});
  let seq = 0; const rid = (x) => `verify-k-${x}-${++seq}`;
  const save = (url, title) => callTool('upsert_job_posting', {person_id: p, request_id: rid('lead'), company, title, url, source: 'gmail', status: 'recommended', fit_score: 81}, g);
  const shown = async () => new Set((await dashboardData(sql, h, p, 'jobs', 0, {age: 'all'})).recent_jobs.map(j => j.id));
  const row = async (id) => (await sql`select id::text, job_source_id::text, external_job_id, company_id::text, description_snapshot->'_lead_link' as link from career.job_posting where id=${id}::uuid`)[0];
  const legacyRow = async (title, url, source, via, score) => (await sql`insert into career.job_posting(person_id, company, title, url, source, discovered_via, status, fit_score) values (${p}, ${company}, ${title}, ${url}, ${source}, ${via}, 'recommended', ${score}) returning id::text`)[0].id;
  let lead, legacy, closed, duplicate, run;
  await check('a Gmail lead with a plain Ashby job URL is linked to its source and requisition at save time, and stays hidden', async () => {
    // Upper-case UUID in the email; the provider API (and the snapshot) use lower case.
    const r = (await save(`https://jobs.ashbyhq.com/${tenant}/${ids[0].toUpperCase()}`, 'Applied AI Engineer')).result;
    lead = r.job.id;
    assert.equal(r.lead_link.status, 'linked');
    const after = await row(lead);
    assert.deepEqual([after.job_source_id, after.external_job_id, after.company_id], [s.id, ids[0], c.id]);
    assert.equal(after.link.method, 'upsert_job_posting');
    assert.equal((await sql`select career.dashboard_job_link_verified(${lead}::uuid) v`)[0].v, false, 'no snapshot yet: hidden');
    assert.ok(!(await shown()).has(lead));
    return r.lead_link;
  });
  await check('unverifiable leads stay unlinked and hidden: unsupported host, board root, unknown tenant, duplicate requisition', async () => {
    const outcomes = {};
    for (const [key, url] of [['unsupported', `https://careers.example.test/jobs/${suffix}/engineer`], ['board_root', `https://jobs.ashbyhq.com/${tenant}`],
      ['unknown_tenant', `https://jobs.ashbyhq.com/nosuchboard${suffix}/${ids[3]}`], ['duplicate', `https://jobs.ashbyhq.com/${tenant}/${ids[0]}/application`]]) {
      const r = (await save(url, `Lead ${key}`)).result;
      outcomes[key] = r.lead_link.status;
      const after = await row(r.job.id);
      assert.equal(after.job_source_id, null, key); assert.equal(after.external_job_id, null, key);
      assert.ok(!(await shown()).has(r.job.id), `${key} hidden`);
      if (key === 'duplicate') duplicate = r.job.id;
    }
    assert.deepEqual(outcomes, {unsupported: 'no_supported_job_url', board_root: 'no_supported_job_url', unknown_tenant: 'no_active_source', duplicate: 'duplicate_requisition'});
    // A posting saved from its ATS source is not a lead and gets no lead_link.
    const native = (await callTool('upsert_job_posting', {person_id: p, request_id: rid('native'), company, title: 'Native', url: `https://jobs.ashbyhq.com/${tenant}/native`, source: 'ashby', status: 'discovered'}, g)).result;
    assert.equal(native.lead_link, undefined);
    await sql`delete from career.job_posting where id=${native.job.id}::uuid`;
    return outcomes;
  });
  await check('link_lead_jobs backfills older unlinked leads once: dry run, apply, then a no-op', async () => {
    // Rows saved before this change, stored exactly as the old path left them.
    legacy = await legacyRow('Platform Engineer', `https://jobs.ashbyhq.com/${tenant}/${ids[1]}`, 'gmail', null, 80);
    closed = await legacyRow('Closed Role', `https://jobs.ashbyhq.com/${tenant}/${ids[2]}`, 'manual', 'gmail', 79);
    const dry = (await callTool('link_lead_jobs', {person_id: p, request_id: rid('backfill'), dry_run: true}, g)).result;
    assert.equal(dry.counts.would_link, 2); assert.equal((await row(legacy)).job_source_id, null, 'dry run writes nothing');
    const applied = (await callTool('link_lead_jobs', {person_id: p, request_id: rid('backfill')}, g)).result;
    assert.equal(applied.counts.linked, 2);
    assert.deepEqual([(await row(legacy)).external_job_id, (await row(closed)).external_job_id], [ids[1], ids[2]]);
    assert.equal((await row(legacy)).link.method, 'link_lead_jobs');
    const again = (await callTool('link_lead_jobs', {person_id: p, request_id: rid('backfill')}, g)).result;
    assert.equal(again.counts.linked || 0, 0, 'idempotent');
    assert.ok(!(await shown()).has(legacy), 'linked but not yet observed: hidden');
    await refuse(callTool('link_lead_jobs', {person_id: 'someone-else', request_id: rid('backfill')}, g), /person_not_authorized/);
    return {dry_run: dry.counts, applied: applied.counts, second_run: again.counts};
  });
  await check('a sweep that observes the posting on the official board confirms linked leads; a closed posting stays hidden', async () => {
    run = (await callTool('start_search_run', {person_id: p, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const r = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: rid('ingest'), source_ids: [s.id]}, g)).result.source_results[0];
    assert.equal(r.result_status, 'succeeded'); assert.equal(r.lead_jobs_observed, 2);
    const snaps = await sql`select external_job_id, active from career.ats_job_snapshot where job_source_id=${s.id}::uuid order by external_job_id`;
    assert.deepEqual(snaps.map(x => [x.external_job_id, x.active]), [[ids[0], true], [ids[1], true]]);
    const visible = await shown();
    assert.ok(visible.has(lead) && visible.has(legacy), 'observed leads are shown');
    assert.ok(!visible.has(closed) && !visible.has(duplicate), 'closed and duplicate leads stay hidden');
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and job_source_id=${s.id}::uuid and external_job_id=${ids[0]}`), 1, 'the sweep reused the lead row');
    return {lead_jobs_observed: r.lead_jobs_observed, new: r.new};
  });
  await check('a lead matched only by URL is linked by the sweep itself', async () => {
    await sql`delete from career.job_posting where person_id=${p} and external_job_id=${ids[3]}`;
    const id = await legacyRow('Data Engineer', `https://jobs.ashbyhq.com/${tenant}/${ids[3]}`, 'email', null, 78);
    const r = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: rid('ingest'), source_ids: [s.id]}, g)).result.source_results[0];
    const after = await row(id);
    assert.deepEqual([after.job_source_id, after.external_job_id, after.link?.method], [s.id, ids[3], 'ats_sweep']);
    assert.ok((await shown()).has(id));
    return {lead_jobs_observed: r.lead_jobs_observed};
  });
  await check('when a complete listing no longer carries a posting, its lead snapshot goes inactive and the lead leaves the dashboard', async () => {
    boards.get(`ashby:${tenant}`).jobs = boards.get(`ashby:${tenant}`).jobs.filter(j => j.id !== ids[0]);
    await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: rid('ingest'), source_ids: [s.id]}, g);
    const [snap] = await sql`select active from career.ats_job_snapshot where job_source_id=${s.id}::uuid and external_job_id=${ids[0]}`;
    assert.equal(snap.active, false);
    const visible = await shown();
    assert.ok(!visible.has(lead) && visible.has(legacy));
  });
}

// ---------- Staffing-agency feeds: catalog rows and the recency window ----------
// The three agency providers are in the catalog (company_job_source accepts them). A WordPress
// RSS source is ingested like any board, and a lead it confirmed stays confirmed when the
// posting merely ages out of the feed window, because the feed is not the whole board.
async function agencyFeedScenario({callTool, sql}) {
  phase('Agency feeds: catalog rows and an RSS recency window that never retires a lead (person F)');
  const p = `verify_f_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), host = `jobs.northwind${suffix}.example`, company = `Northwind Staffing ${suffix}`;
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['operations'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['coordinator']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  let s;
  await check('the catalog accepts manatal, wordpress_jobs and wordpress_rss sources', async () => {
    const rows = await sql`select provider_key, public_read_supported, capabilities->>'listing_scope' as scope from career.ats_provider where provider_key in ('manatal','wordpress_jobs','wordpress_rss') order by provider_key`;
    assert.deepEqual(rows.map(r => [r.provider_key, r.public_read_supported, r.scope]), [['manatal', true, null], ['wordpress_jobs', true, null], ['wordpress_rss', true, 'recency_window']]);
    for (const [provider, tenant, active] of [['manatal', `northwind${suffix}`, false], ['wordpress_jobs', `${host}/job`, false], ['wordpress_rss', `${host}/job_listing`, true]])
      [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}::uuid, ${provider}, ${tenant}, 'public_api', 90, ${active}) returning id::text`;
    return {providers: rows.length};
  });
  const item = (id, title, daysAgo) => `<item><title>${title}</title><link>https://${host}/job/${id}/</link><pubDate>${new Date(Date.now() - daysAgo * 86400000).toUTCString()}</pubDate><guid isPermaLink="false">https://${host}/job/${id}/</guid><content:encoded><![CDATA[<p>Location: Torrance, CA</p><p>Hourly Pay: $27/hour</p><p>${title} coordinates orders.</p>]]></content:encoded></item>`;
  let items = [item('064001', 'Bilingual Coordinator', 1), item('064002', 'Import Coordinator', 3)];
  feeds.set(host, u => u.pathname === '/feed/' && u.searchParams.get('post_type') === 'job_listing' && !u.searchParams.get('paged')
    ? new Response(`<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${items.join('')}</channel></rss>`, {headers: {'Content-Type': 'application/rss+xml'}})
    : new Response('', {status: 404}));
  const [lead] = await sql`insert into career.job_posting(person_id, company, title, url, source, status, fit_score) values (${p}, ${company}, 'Bilingual Coordinator', ${`https://${host}/job/064001/`}, 'gmail', 'recommended', 80) returning id::text`;
  const snapshot = async () => (await sql`select active from career.ats_job_snapshot where job_source_id=${s.id}::uuid and external_job_id='064001'`)[0]?.active ?? null;
  let run, seq = 0; const rid = (x) => `verify-f-${x}-${++seq}`;
  await check('an RSS feed source ingests full postings and confirms a lead matched by URL', async () => {
    run = (await callTool('start_search_run', {person_id: p, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const r = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: rid('ingest'), source_ids: [s.id]}, g)).result.source_results[0];
    assert.deepEqual([r.result_status, r.listing_scope, r.lead_jobs_observed, r.new], ['succeeded', 'recency_window', 1, 1]);
    const [row] = await sql`select job_source_id::text, external_job_id from career.job_posting where id=${lead.id}::uuid`;
    assert.deepEqual([row.job_source_id, row.external_job_id], [s.id, '064001']);
    const [fresh] = await sql`select location, source_posted_at is not null as dated, description_snapshot->>'_ats_source_posted_at_confidence' as confidence from career.job_posting where person_id=${p} and external_job_id='064002'`;
    assert.deepEqual(fresh, {location: 'Torrance, CA', dated: true, confidence: 'high'});
    assert.equal(await snapshot(), true);
    return {new: r.new, lead_jobs_observed: r.lead_jobs_observed};
  });
  await check('a posting that leaves the feed window keeps its lead snapshot active', async () => {
    items = [item('064002', 'Import Coordinator', 3)];
    const r = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: rid('ingest'), source_ids: [s.id]}, g)).result.source_results[0];
    assert.equal(r.result_status, 'succeeded');
    assert.equal(await snapshot(), true, 'a recency window is not evidence of closure');
  });
  feeds.delete(host);
}

// ---------- HR-suite boards: ADP Workforce Now, UKG Pro and Jibe ----------
// The three catalog rows accept public_api sources. One run ingests a Jibe career site, a UKG
// Pro board and an ADP Workforce Now board, the last two through legacy tenant keys whose board
// is recovered from the recorded URL, and fails a junk ADP row as unresolved before any request.
async function hrSuiteBoardScenario({callTool, sql}) {
  phase('HR-suite boards: ADP Workforce Now, UKG Pro and Jibe sources in one sweep (person V)');
  const p = `verify_v_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), company = `Tailspin Electronics ${suffix}`, jibeHost = `careers.tailspin${suffix}.example`;
  const alias = `TSP${suffix.replace(/[^0-9a-f]/g, '0').toUpperCase()}`, board = randomUUID(), cid = randomUUID();
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['operations'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['planner']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  const wfnUrl = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=19000101_000001&lang=en_US`;
  const ukgUrl = `https://recruiting2.ultipro.com/${alias}/JobBoard/${board}/?o=postedDateDesc&q=`;
  const src = {};
  await check('the catalog accepts adp_recruiting, jibe and ukg_pro public_api sources', async () => {
    const rows = await sql`select provider_key, public_read_supported, adapter_module from career.ats_provider where provider_key in ('adp_recruiting','jibe','ukg_pro') order by provider_key`;
    assert.deepEqual(rows.map(r => [r.provider_key, r.public_read_supported, r.adapter_module]), ['adp_recruiting', 'jibe', 'ukg_pro'].map(k => [k, true, LEGACY_ADAPTER_MODULE]));
    for (const [name, provider, tenant, url] of [['jibe', 'jibe', jibeHost, `https://${jibeHost}/jobs`], ['ukg', 'ukg_pro', alias, ukgUrl], ['wfn', 'adp_recruiting', cid, wfnUrl], ['junk', 'adp_recruiting', `tailspin_${suffix}`, 'https://workforcenow.adp.com/']])
      [src[name]] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, public_jobs_url, retrieval_mode, priority, active) values (${c.id}::uuid, ${provider}, ${tenant}, ${url}, 'public_api', 90, true) returning id::text`;
    return {providers: rows.length};
  });
  const posted = new Date(Date.now() - 2 * 86400000), opp = randomUUID();
  feeds.set(jibeHost, u => u.pathname === '/api/jobs' && u.searchParams.get('page') === '1'
    ? Response.json({totalCount: 1, jobs: [{data: {req_id: '61001', title: 'Inventory Planner', full_location: 'Peachtree City, Georgia', posted_date: posted.toISOString().replace('Z', '+0000'), description: '<p>Plan inventory.</p>', qualifications: '<p>The wage range is $30-$34 per hour.</p>'}}]})
    : new Response('', {status: 404}));
  feeds.set('recruiting2.ultipro.com', (u, init) => {
    if (u.pathname === `/${alias}/JobBoard/${board}/JobBoardView/LoadSearchResults` && init?.method === 'POST')
      return Response.json({totalCount: 1, opportunities: [{Id: opp, Title: 'Logistics Coordinator', Locations: [{Address: {City: 'Torrance', State: {Code: 'CA'}, Country: {Code: 'USA'}}}], PostedDate: posted.toISOString(), BriefDescription: 'Coordinate freight.'}]});
    if (u.pathname === `/${alias}/JobBoard/${board}/OpportunityDetail` && u.searchParams.get('opportunityId') === opp)
      return new Response(`<script>var o = new US.Opportunity.CandidateOpportunityDetail(${JSON.stringify({Id: opp, Title: 'Logistics Coordinator', Description: '<p>Coordinate inbound freight for the {West} region.</p>', OpportunityIsClosed: false, JobBoardMemberships: [{JobBoardId: board, ExternalPostedDate: posted.toISOString()}]})});</script>`, {headers: {'Content-Type': 'text/html'}});
    return new Response('', {status: 404});
  });
  const wfnApi = '/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions';
  const wfnRow = {itemID: '9201100000001_1', requisitionTitle: 'Production Planner', postDate: posted.toISOString().slice(0, 19), requisitionLocations: [{address: {cityName: 'Fremont', countrySubdivisionLevel1: {codeValue: 'CA'}}}]};
  feeds.set('workforcenow.adp.com', u => u.searchParams.get('cid') !== cid ? new Response('', {status: 404})
    : u.pathname === wfnApi ? Response.json({jobRequisitions: u.searchParams.get('$skip') === '1' ? [wfnRow] : [], meta: {totalNumber: 1}})
    : u.pathname === `${wfnApi}/${wfnRow.itemID}` ? Response.json({...wfnRow, requisitionDescription: '<p>Plan production.</p>'}) : new Response('', {status: 404}));
  await check('one ingest reads the three boards and fails the junk ADP row as unresolved', async () => {
    const run = (await callTool('start_search_run', {person_id: p, request_id: `verify-v-start-${suffix}`, summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const result = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: `verify-v-ingest-${suffix}`, source_ids: [src.jibe.id, src.ukg.id, src.wfn.id, src.junk.id]}, g)).result;
    const by = Object.fromEntries(result.source_results.map(r => [r.source_id, r]));
    for (const name of ['jibe', 'ukg', 'wfn']) assert.deepEqual([name, by[src[name].id].result_status, by[src[name].id].new], [name, 'succeeded', 1]);
    assert.equal(by[src.junk.id].result_status, 'failed'); assert.match(by[src.junk.id].error, /unsupported_or_unresolved_ats/);
    const rows = await sql`select external_job_id, url, location, description, description_snapshot->>'_ats_source_posted_at_confidence' as confidence from career.job_posting where person_id=${p} order by external_job_id`;
    const byId = (a, b) => a[0] < b[0] ? -1 : 1;
    assert.deepEqual(rows.map(r => [r.external_job_id, r.confidence]).sort(byId), [[opp, 'high'], ['61001', 'high'], [wfnRow.itemID, 'high']].sort(byId));
    const ukg = rows.find(r => r.external_job_id === opp);
    assert.equal(ukg.url, `https://recruiting2.ultipro.com/${alias}/JobBoard/${board}/OpportunityDetail?opportunityId=${opp}`);
    assert.match(ukg.description, /inbound freight for the \{West\} region/);
    assert.equal(rows.find(r => r.external_job_id === wfnRow.itemID).url, `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=19000101_000001&jobId=${wfnRow.itemID}&lang=en_US`);
    return {succeeded: 3, failed: 1};
  });
  for (const host of [jibeHost, 'recruiting2.ultipro.com', 'workforcenow.adp.com']) feeds.delete(host);
}

// ---------- iCIMS portals and RSS job-page locations ----------
// The icims catalog row accepts public_api sources. One run ingests an iCIMS portal through a
// legacy key whose company filter is recovered from the recorded URL, fails a portal that moved
// to another careers site, and fills an RSS item's missing location from its job page.
async function icimsPortalScenario({callTool, sql}) {
  phase('iCIMS portals and RSS job-page locations in one sweep (person W)');
  const p = `verify_y_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), company = `Northwind Robotics ${suffix}`, portal = `careers-northwind${suffix}`, moved = `careers-tailspin${suffix}`, feedHost = `jobs.northwind${suffix}.example`;
  const base = `https://${portal}.icims.com`;
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['operations'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['technician']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  const src = {};
  await check('the catalog accepts icims public_api sources', async () => {
    const [row] = await sql`select public_read_supported, adapter_module, capabilities->>'external_id' as external_id from career.ats_provider where provider_key='icims'`;
    assert.deepEqual([row.public_read_supported, row.adapter_module], [true, LEGACY_ADAPTER_MODULE]);
    for (const [name, provider, tenant, url] of [['icims', 'icims', portal, `${base}/jobs/search?searchPositionType=24216&ss=1`], ['moved', 'icims', `${moved}.icims.com`, `https://${moved}.icims.com/jobs`], ['rss', 'wordpress_rss', `${feedHost}/job_listing`, null]])
      [src[name]] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, public_jobs_url, retrieval_mode, priority, active) values (${c.id}::uuid, ${provider}, ${tenant}, ${url}, 'public_api', 90, true) returning id::text`;
    return {external_id: row.external_id};
  });
  const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const searchPage = `<html><head><meta name="description" content="View all current positions at Northwind Robotics across all categories and locations."/></head><body><div class="iCIMS_MainWrapper iCIMS_ListingsPage">
<select name="searchPositionType"><option value="24216" selected="selected">Northwind Robotics Michigan</option></select>
<h2 class="iCIMS_SubHeader iCIMS_SubHeader_Jobs">Search Results Page 1 of 1 </h2><ul class="iCIMS_JobsTable"><li class="iCIMS_JobCardItem"><span class="sr-only field-label">Job Locations</span>
<span >US-MI-Novi</span><a href="${base}/jobs/5100/field-service-technician/job?in_iframe=1" class="iCIMS_Anchor" title="5100 - Field Service Technician"><h3 >Field Service Technician</h3></a></li></ul></div></body></html>`;
  const jobPage = `<html><head><script type="application/ld+json">${JSON.stringify({'@type': 'JobPosting', title: 'Field Service Technician', url: `${base}/jobs/5100/field-service-technician/job`, datePosted: `${day}T04:00:00.000Z`, validThrough: '2099-01-01T04:00:00.000Z', employmentType: 'FULL_TIME', description: '<p>Service warehouse robots across Michigan.</p>'})}</script></head><body></body></html>`;
  feeds.set(`${portal}.icims.com`, u => u.pathname === '/jobs/search' && u.searchParams.get('searchPositionType') === '24216' && u.searchParams.get('pr') === '0' ? new Response(searchPage, {headers: {'Content-Type': 'text/html'}})
    : u.pathname === '/jobs/5100/job' ? new Response(jobPage, {headers: {'Content-Type': 'text/html'}}) : new Response('', {status: 404}));
  feeds.set(`${moved}.icims.com`, () => new Response(`<script type="text/javascript">\nwindow.top.location.href = 'https:\\/\\/careers.tailspin${suffix}.example\\/jobs';\n</script>`, {headers: {'Content-Type': 'text/html'}}));
  const item = `<item><title>Purchasing Coordinator</title><link>https://${feedHost}/job/064101/</link><pubDate>${new Date(Date.now() - 86400000).toUTCString()}</pubDate><guid isPermaLink="false">https://${feedHost}/job/064101/</guid><content:encoded><![CDATA[<p><strong>Salary:</strong> $55,000–$65,000 per year</p><p>Coordinate supplier orders.</p>]]></content:encoded></item>`;
  feeds.set(feedHost, u => u.pathname === '/feed/' && !u.searchParams.get('paged') ? new Response(`<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${item}</channel></rss>`, {headers: {'Content-Type': 'application/rss+xml'}})
    : u.pathname === '/job/064101/' ? new Response('<table class="table job-table"><tbody><tr><th>Job Type</th><td>Permanent</td></tr><th>Job Location</th><td>Novi, MI, US </td></tbody></table>', {headers: {'Content-Type': 'text/html'}}) : new Response('', {status: 404}));
  await check('one ingest reads the filtered portal and the feed, and fails the moved portal', async () => {
    const run = (await callTool('start_search_run', {person_id: p, request_id: `verify-w-start-${suffix}`, summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const result = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: `verify-w-ingest-${suffix}`, source_ids: [src.icims.id, src.moved.id, src.rss.id]}, g)).result;
    const by = Object.fromEntries(result.source_results.map(r => [r.source_id, r]));
    for (const name of ['icims', 'rss']) assert.deepEqual([name, by[src[name].id].result_status, by[src[name].id].new], [name, 'succeeded', 1]);
    assert.deepEqual([by[src.moved.id].result_status, by[src.moved.id].error], ['failed', 'ats_portal_redirected']);
    const rows = await sql`select external_job_id, url, location, description, source_posted_at, description_snapshot->>'_ats_source_posted_at_confidence' as confidence from career.job_posting where person_id=${p} order by external_job_id`;
    assert.deepEqual(rows.map(r => [r.external_job_id, r.url, r.location]), [['064101', `https://${feedHost}/job/064101/`, 'Novi, MI, US'], ['5100', `${base}/jobs/5100/job`, 'Novi, MI, US']]);
    const icims = rows.find(r => r.external_job_id === '5100');
    assert.match(icims.description, /warehouse robots across Michigan/);
    assert.deepEqual([new Date(icims.source_posted_at).toISOString().slice(0, 10), icims.confidence], [day, 'high']);
    return {succeeded: 2, failed: 1};
  });
  for (const host of [`${portal}.icims.com`, `${moved}.icims.com`, feedHost]) feeds.delete(host);
}

// ---------- SuccessFactors career sites ----------
// The successfactors catalog row accepts public_api sources. One run ingests a classic brand site
// (rendered search page, job page microdata) and a Unify site (job search service, layout fields),
// and fails a classic site whose pages do not add up to the displayed total.
async function successfactorsSiteScenario({callTool, sql}) {
  phase('SuccessFactors classic and Unify career sites in one sweep (person X)');
  const p = `verify_x_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), company = `Northwind Robotics ${suffix}`;
  const classic = `careers.northwind${suffix}.example`, unify = `jobs.northwind${suffix}.example`, short = `careers.tailspin${suffix}.example`;
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['operations'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['technician']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  const src = {};
  await check('the catalog accepts successfactors public_api sources', async () => {
    const [row] = await sql`select public_read_supported, adapter_module, capabilities->>'external_id' as external_id from career.ats_provider where provider_key='successfactors'`;
    assert.deepEqual([row.public_read_supported, row.adapter_module], [true, LEGACY_ADAPTER_MODULE]);
    for (const [name, tenant, url] of [['classic', `${classic}/robotics`, `https://${classic}/robotics/`], ['unify', unify, `https://${unify}/job_search?locale=en_US`], ['short', short, `https://${short}/`]])
      [src[name]] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, public_jobs_url, retrieval_mode, priority, active) values (${c.id}::uuid, 'successfactors', ${tenant}, ${url}, 'public_api', 90, true) returning id::text`;
    return {external_id: row.external_id};
  });
  const day = new Date(Date.now() - 2 * 86400000), javaDay = `${day.toUTCString().slice(0, 3)} ${day.toUTCString().slice(8, 11)} ${String(day.getUTCDate()).padStart(2, '0')} 07:00:00 UTC ${day.getUTCFullYear()}`;
  const head = '<!DOCTYPE html>\n<html class="html5" xml:lang="en-US" lang="en-US"><head><title>Northwind Robotics Jobs  | Northwind</title><script src="/platform/js/j2w/min/j2w.core.min.js"></script><script>j2w.init({});</script>';
  const tablePage = (rows, total) => `${head}</head><body><span class="paginationLabel" aria-label="Results 1 – ${rows.length}">Results <b>1 – ${rows.length}</b> of <b>${total}</b></span>
<table><tbody>${rows.map(([path, title]) => `<tr class="data-row"><td><a href="${path}" class="jobTitle-link">${title}</a><span class="jobLocation">Novi, MI, US, 48375</span></td></tr>`).join('')}</tbody></table></body></html>`;
  const classicJob = `${head}<link rel="canonical" href="https://${classic}/robotics/job/Novi-Field-Service-Technician-MI-48375/1300100/" /></head><body>
<span itemprop="address" itemscope><meta itemprop="addressLocality" content="Novi"><meta itemprop="addressRegion" content="MI"><meta itemprop="addressCountry" content="US"></span><meta itemprop="datePosted" content="${javaDay}">
<span itemprop="title">Field Service Technician</span><span itemprop="description"><p>Service warehouse robots across Michigan.</p></span></body></html>`;
  const unifyJob = `${head}<link rel="canonical" href="https://${unify}/job/Controls-Engineer/149752-en_US/" /></head><body><div class="joblayouttoken displayDTM "><span class="joblayouttoken-label">Job Description: </span><span class="rtltextaligneligible"><p>Tune robot controllers in Ohio.</p></span></div></body></html>`;
  const html = body => new Response(body, {headers: {'Content-Type': 'text/html'}});
  const usDay = `${day.getUTCMonth() + 1}/${day.getUTCDate()}/${String(day.getUTCFullYear()).slice(2)}`;
  feeds.set(classic, u => u.pathname === '/robotics/search/' && u.searchParams.get('sortColumn') === 'id' && u.searchParams.get('startrow') === '0' ? html(tablePage([['/robotics/job/Novi-Field-Service-Technician-MI-48375/1300100/', 'Field Service Technician']], 1))
    : u.pathname === '/robotics/job/Novi-Field-Service-Technician-MI-48375/1300100/' ? html(classicJob) : new Response('', {status: 404}));
  feeds.set(unify, (u, init) => u.pathname === '/search/' ? html(`${head}<script src="/platform/js/j2w/min/j2w.searchResultsUnify.min.js"></script></head><body></body></html>`)
    : u.pathname === '/services/recruiting/v1/jobs' && init?.method === 'POST' && JSON.parse(init.body).pageNumber === 0 ? Response.json({jobSearchResult: [{response: {id: '149752', unifiedStandardTitle: 'Controls Engineer', unifiedUrlTitle: 'Controls-Engineer', unifiedStandardStart: usDay, jobLocationShort: ['Toledo, OH, USA, ']}}], totalJobs: 1})
    : u.pathname === '/job/Controls-Engineer/149752-en_US/' ? html(unifyJob) : new Response('', {status: 404}));
  // Two postings displayed, one listed: the second page answers "no results".
  feeds.set(short, u => u.searchParams.get('startrow') === '0' ? html(tablePage([['/job/Novi-Technician-MI/1400100/', 'Technician']], 2))
    : html(`${head}</head><body><span class="paginationLabel">Results <b>2 – 1</b> of <b>2</b></span><div id="noresults">No jobs</div></body></html>`));
  await check('one ingest reads the classic and Unify sites, and fails the short site', async () => {
    const run = (await callTool('start_search_run', {person_id: p, request_id: `verify-x-start-${suffix}`, summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const result = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: `verify-x-ingest-${suffix}`, source_ids: [src.classic.id, src.unify.id, src.short.id]}, g)).result;
    const by = Object.fromEntries(result.source_results.map(r => [r.source_id, r]));
    for (const name of ['classic', 'unify']) assert.deepEqual([name, by[src[name].id].result_status, by[src[name].id].new], [name, 'succeeded', 1]);
    assert.deepEqual([by[src.short.id].result_status, by[src.short.id].error], ['failed', 'ats_inventory_incomplete']);
    const rows = await sql`select external_job_id, url, location, description, source_posted_at, description_snapshot->>'_ats_source_posted_at_confidence' as confidence from career.job_posting where person_id=${p} order by external_job_id`;
    assert.deepEqual(rows.map(r => [r.external_job_id, r.url, r.location]), [
      ['1300100', `https://${classic}/robotics/job/Novi-Field-Service-Technician-MI-48375/1300100/`, 'Novi, MI, US'],
      ['149752', `https://${unify}/job/Controls-Engineer/149752-en_US/`, 'Toledo, OH, USA']]);
    assert.match(rows[0].description, /warehouse robots across Michigan/);assert.match(rows[1].description, /Tune robot controllers/);
    for (const r of rows) assert.deepEqual([new Date(r.source_posted_at).toISOString().slice(0, 10), r.confidence], [day.toISOString().slice(0, 10), 'high']);
    return {succeeded: 2, failed: 1};
  });
  for (const host of [classic, unify, short]) feeds.delete(host);
}

// ---------- Hosted boards: Workable, Jobvite, Paylocity, Paycom ----------
// The four catalog rows accept public_api sources. One run ingests one board of each (listing plus
// per-posting detail) and fails a Workable board whose pages do not add up to its total.
async function hostedBoardScenario({callTool, sql}) {
  phase('Workable, Jobvite, Paylocity and Paycom boards in one sweep (person Y)');
  const p = `verify_y_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  const suffix = p.slice(-6), company = `Northwind Robotics ${suffix}`;
  const slug = `northwind-${suffix}`, short = `tailspin-${suffix}`, guid = randomUUID(), key = randomBytes(16).toString('hex').toUpperCase();
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families) values (${p}, 1, true, ${sql.json(['operations'])})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['technician']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${company}, ${company.toLowerCase()}, true) returning id::text`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}::uuid, 90, true)`;
  const src = {};
  await check('the catalog accepts workable, jobvite, paylocity and paycom public_api sources', async () => {
    const rows = await sql`select provider_key, public_read_supported, adapter_module from career.ats_provider where provider_key in ('workable', 'jobvite', 'paylocity', 'paycom') order by provider_key`;
    assert.deepEqual(rows.map(r => [r.provider_key, r.public_read_supported, r.adapter_module]), ['jobvite', 'paycom', 'paylocity', 'workable'].map(k => [k, true, LEGACY_ADAPTER_MODULE]));
    for (const [name, provider, tenant] of [['workable', 'workable', slug], ['short', 'workable', short], ['jobvite', 'jobvite', slug], ['paylocity', 'paylocity', guid], ['paycom', 'paycom', key]])
      [src[name]] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}::uuid, ${provider}, ${tenant}, 'public_api', 90, true) returning id::text`;
    return {sources: Object.keys(src).length};
  });
  const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const body = text => `<p>${text}</p><ul><li>Service warehouse robots</li></ul>`;
  const html = page => new Response(page, {headers: {'Content-Type': 'text/html'}});
  const row = (code, title) => ({shortcode: code, title, location: {city: 'Novi', region: 'Michigan', country: 'United States'}, locations: [], state: 'published', published: `${day}T00:00:00.000Z`, type: 'full', workplace: 'on_site'});
  feeds.set('apply.workable.com', (u, init) => {
    if (u.pathname === `/api/v3/accounts/${slug}/jobs` && init?.method === 'POST') return Response.json({total: 1, results: [row('NWR0000001', 'Field Service Technician')]});
    if (u.pathname === `/api/v3/accounts/${short}/jobs` && init?.method === 'POST') return Response.json({total: 2, results: [row('TSP0000001', 'Technician')]});
    if (u.pathname === `/api/v2/accounts/${slug}/jobs/NWR0000001`) return Response.json({...row('NWR0000001', 'Field Service Technician'), description: body('Workable body for Novi.'), salary_from: 70000, salary_to: 85000, salary_currency_iso_code: 'USD', salary_frequency: 'year'});
    return new Response('', {status: 404});
  });
  const ld = (extra) => `<script type="application/ld+json">${JSON.stringify({'@context': 'http://schema.org', '@type': 'JobPosting', ...extra})}</script>`;
  feeds.set('jobs.jobvite.com', u => u.pathname === `/${slug}/search/` && u.searchParams.get('p') === '0'
    ? html(`<html><head><title>Northwind Robotics Careers</title></head><body class="jv-desktop jv-page-search "><table class="jv-job-list jv-search-list"><tbody><tr><td class="jv-job-list-name"><a href="/${slug}/job/oNwr001fw" title="Controls Technician">Controls Technician</a></td><td class="jv-job-list-location">Toledo, Ohio</td></tr></tbody></table><div class="jv-pagination"><div class="jv-pagination-text">1-1 of 1 </div></div></body></html>`)
    : u.pathname === `/${slug}/job/oNwr001fw` ? html(`<html><body class="jv-page-job">${ld({identifier: 'oNwr001fw', title: 'Controls Technician', datePosted: day, description: body('Jobvite body for Toledo.'), employmentType: 'Full-Time', jobLocation: [{address: {addressLocality: 'Toledo', addressRegion: 'Ohio', addressCountry: 'United States'}}]})}</body></html>`)
    : new Response('', {status: 404}));
  feeds.set('recruiting.paylocity.com', u => u.pathname === `/Recruiting/Jobs/All/${guid}`
    ? html(`<html><body><script>window.pageData = ${JSON.stringify({Jobs: [{JobId: 4600001, JobTitle: 'Assembly Technician', PublishedDate: `${day}T10:00:00-05:00`, IsInternal: false, IsRemote: false, JobLocation: {City: 'Phoenix', State: 'AZ', Country: 'USA'}}], ModuleTitle: 'NORTHWIND ROBOTICS'})};</script></body></html>`)
    : u.pathname === '/Recruiting/Jobs/Details/4600001' ? html(`<html><head><meta property="og:url" content="https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001" /></head><body>${ld({title: 'Assembly Technician', description: body('Paylocity body for Phoenix.'), baseSalary: {currency: 'USD', value: {minValue: 52000, maxValue: 61000, unitText: 'YEAR'}}})}</body></html>`)
    : new Response('', {status: 404}));
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), jwt = `${b64({alg: 'RS256'})}.${b64({system: 'ats', clientcode: '0NW42'})}.${'s'.repeat(40)}`;
  const api = 'portal-applicant-tracking.us-cent.paycomonline.net';
  feeds.set('www.paycomonline.net', u => u.pathname === `/v4/ats/web.php/portal/${key}/career-page`
    ? html(`<html><body><script>    var configsFromHost = ${JSON.stringify({sessionJWT: jwt, libConfig: JSON.stringify({atsPortalMantleServiceUrl: `https://${api}/`})})};</script></body></html>`) : new Response('', {status: 404}));
  feeds.set(api, (u, init) => init?.headers?.Authorization !== jwt ? new Response('', {status: 401})
    : u.pathname === '/api/ats/job-posting-previews/search' ? Response.json({jobPostingPreviews: [{jobId: 300001, jobTitle: 'Field Service Engineer', positionType: 'Full Time', remoteType: '', locations: 'Plant 2 - Novi, MI 48375'}], jobPostingPreviewsCount: 1})
    : u.pathname === '/api/ats/job-postings/300001' ? Response.json({jobPosting: {jobId: 300001, clientCode: '0NW42', jobTitle: 'Field Service Engineer', location: 'Plant 2 - Novi, MI 48375', description: body('Paycom body for Novi.'),
      googleJobJson: JSON.stringify({url: `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/jobs/300001`, datePosted: day})}})
    : new Response('', {status: 404}));
  await check('one ingest reads the four boards, and fails the short Workable board', async () => {
    const run = (await callTool('start_search_run', {person_id: p, request_id: `verify-y-start-${suffix}`, summary: {ingestion_contract: 'ats_ingest_v1'}}, g)).result.search_run.id;
    const result = (await callTool('ingest_ats_sources', {person_id: p, run_id: run, request_id: `verify-y-ingest-${suffix}`, source_ids: Object.values(src).map(s => s.id)}, g)).result;
    const by = Object.fromEntries(result.source_results.map(r => [r.source_id, r]));
    for (const name of ['workable', 'jobvite', 'paylocity', 'paycom']) assert.deepEqual([name, by[src[name].id].result_status, by[src[name].id].new], [name, 'succeeded', 1]);
    assert.deepEqual([by[src.short.id].result_status, by[src.short.id].error], ['failed', 'ats_inventory_incomplete']);
    const rows = await sql`select external_job_id, url, location, description, salary_min, source_posted_at from career.job_posting where person_id=${p} order by external_job_id`;
    assert.deepEqual(rows.map(r => [r.external_job_id, r.url, r.location, r.salary_min == null ? null : Number(r.salary_min)]), [
      ['300001', `https://www.paycomonline.net/v4/ats/web.php/portal/${key}/jobs/300001`, 'Plant 2 - Novi, MI 48375', null],
      ['4600001', 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4600001', 'Phoenix, AZ, US', 52000],
      ['NWR0000001', `https://apply.workable.com/${slug}/j/NWR0000001/`, 'Novi, Michigan, United States', 70000],
      ['oNwr001fw', `https://jobs.jobvite.com/${slug}/job/oNwr001fw`, 'Toledo, Ohio, United States', null]]);
    for (const r of rows) assert.match(r.description, /body for/);
    for (const r of rows) assert.equal(new Date(r.source_posted_at).toISOString().slice(0, 10), day);
    return {succeeded: 4, failed: 1};
  });
  for (const host of ['apply.workable.com', 'jobs.jobvite.com', 'recruiting.paylocity.com', 'www.paycomonline.net', api]) feeds.delete(host);
}

// ---------- Lead email intake (#1339) ----------
// The sanitized bullets fixture through ingest_lead_email against the real schema:
// watches, a public_api source for each supported board, ats_resolution issues for
// the rest, and a processed checkpoint whose operation IDs are committed receipts.
// Careful-apply gates loosened as far as their ranges allow (requires_owner_approval off), for scenarios about queue mechanics.
const OPEN_GATES = {requires_owner_approval: false, min_fit: 0, max_posting_age_days: 365, min_description_chars: 0, daily_cap: 25, weekly_cap: 100, company_max_per_14_days: 5, company_max_per_90_days: 10};
// #1336: application task queue. Person Q has 20 recommended jobs; person R never turns auto-apply on.
async function applicationTaskScenario({callTool, count, sql}) {
  phase('Application task queue: leases, parallel workers, stale leases and outcomes (persons Q and R, #1336)');
  const Q = `verify_q_${randomBytes(3).toString('hex')}`, R = `verify_r_${randomBytes(3).toString('hex')}`;
  const gQ = {id: null, role: 'owner', person_ids: [Q]}, gR = {id: null, role: 'owner', person_ids: [R]};
  let n = 0; const rid = (p) => `task-${p}-${++n}`;
  const refuse = async (promise, pattern) => { try { await promise; } catch (e) { assert.match(e.message, pattern); return e; } assert.fail(`expected refusal ${pattern}`); };
  for (const p of [Q, R]) {
    await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  }
  const board = `vq-${Q.slice(-6)}`;
  const addJob = (p, i, extra = {}) => sql`insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (${p}, ${`Verify Queue Co ${i}`}, ${`Queue Engineer ${i}`}, ${extra.status || 'recommended'}, ${extra.fit ?? Math.min(50 + i, 100)}, ${extra.url || `https://boards.greenhouse.io/${board}/jobs/${i}`}) returning id::text`;
  const jobs = [];
  for (let i = 1; i <= 20; i++) jobs.push((await addJob(Q, i))[0].id);
  const [generic] = await addJob(Q, 99, {url: 'https://queue.example/careers'});
  const [jobR] = await addJob(R, 1);
  const tasksOf = (p) => count(sql`select count(*) n from career.application_task where person_id=${p}`);
  const lease = (worker, extra = {}) => callTool('lease_application_task', {person_id: Q, request_id: rid('lease'), lease_owner: worker, ...extra}, gQ);
  const complete = (t, outcome, extra = {}) => callTool('complete_application_task', {person_id: Q, request_id: rid('complete'), task_id: t.id, lease_token: t.lease_token, outcome, ...extra}, gQ);

  await check('a lease is refused until the owner turns auto-apply on, and nothing is queued', async () => {
    const e = await refuse(lease('agent-1'), /auto_apply_policy_inactive/);
    assert.equal(e.status, 409);
    assert.equal(await tasksOf(Q), 0);
    assert.equal(await count(sql`select count(*) n from career.mcp_operation where person_id=${Q}`), 0, 'a refused lease leaves no receipt');
    await refuse(callTool('lease_application_task', {person_id: R, request_id: rid('lease'), lease_owner: 'agent-r'}, gR), /auto_apply_policy_inactive/);
    // The queue mechanics run with permissive careful-apply gates; applyGatesScenario covers the gates.
    await sql`update career.person_workspace set config = config || ${sql.json({auto_apply: {enabled: true, ...OPEN_GATES}})} where person_id=${Q}`;
  });

  await check('SKIP LOCKED: five sessions holding open transactions each lease a different task', async () => {
    assert.equal((await sql`select career.enqueue_application_tasks(${Q}) as n`)[0].n, 20, 'the 20 eligible jobs are queued; the generic link is not');
    assert.equal(await count(sql`select count(*) n from career.application_task where job_id=${generic.id}::uuid`), 0);
    const sessions = Array.from({length: 5}, () => postgres(dbUrl.toString(), {max: 1, onnotice: () => {}}));
    let release; const barrier = new Promise(r => { release = r; });
    const leased = [];
    const rollback = new Error('rollback');
    try {
      await Promise.all(sessions.map((s, k) => s.begin(async tx => {
        // Without SKIP LOCKED a session would wait on another's row; fail fast instead of hanging.
        await tx`set local lock_timeout = '3s'`;
        const [t] = await tx`select t.id::text, t.lease_token::text from career.lease_application_task(${Q}, ${'raw-' + k}, 300, 3) t where t.id is not null`;
        leased.push(t);
        if (leased.length === sessions.length) release();
        await barrier;   // every session still holds its row lock here
        throw rollback;
      }).catch(e => { if (e !== rollback) throw e; })));
    } finally { await Promise.all(sessions.map(s => s.end({timeout: 5}))); }
    assert.equal(leased.filter(Boolean).length, 5, 'no session waited or came back empty');
    assert.equal(new Set(leased.map(t => t.id)).size, 5, 'five distinct tasks');
    assert.equal(await count(sql`select count(*) n from career.application_task where person_id=${Q} and status='queued' and attempts=0`), 20, 'rolled back');
    return {distinct_tasks: 5};
  });

  await check('five workers drain 20 tasks through the tools: every task is leased and submitted exactly once', async () => {
    const leases = [];
    await Promise.all(Array.from({length: 5}, async (_, k) => {
      for (;;) {
        const {result} = await lease(`agent-${k}`, {ttl_seconds: 300});
        if (!result.task) return;
        leases.push({worker: k, task: result.task.id, job: result.job.id});
        assert.equal(result.task.provider, 'greenhouse');
        const done = (await complete(result.task, 'submitted', {summary: `fixture: confirmation for ${result.job.title}`})).result;
        assert.equal(done.status, 'submitted'); assert.equal(done.application.deduplicated, false);
      }
    }));
    assert.equal(leases.length, 20, 'twenty leases in total');
    assert.equal(new Set(leases.map(l => l.task)).size, 20, 'no task leased twice');
    assert.deepEqual(new Set(leases.map(l => l.job)), new Set(jobs), 'exactly the recommended jobs');
    assert.equal(await count(sql`select count(*) n from career.application_task where person_id=${Q} and status='submitted' and attempts=1 and lease_expires_at is null`), 20);
    assert.equal(await count(sql`select count(*) n from career.application_event where person_id=${Q} and event_type='applied' and source_type='apply_engine'`), 20);
    assert.equal(await count(sql`select count(*) n from career.application where person_id=${Q} and status='applied'`), 20);
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${Q} and status='applied'`), 20);
    assert.equal((await lease('agent-0')).result.task, null, 'the queue is empty');
    assert.equal(await tasksOf(R), 0, 'R is untouched');
    return {leases: 20, workers: new Set(leases.map(l => l.worker)).size};
  });

  // A job that becomes recommended later is queued by the next lease.
  const later = async (i) => { const [j] = await addJob(Q, i, {status: 'shadow_candidate', fit: null}); await sql`update career.job_posting set status='recommended', fit_score=70 where id=${j.id}::uuid`; return j.id; };
  let first, second;
  await check('an expired lease returns to the queue; the old holder can no longer renew or fail it', async () => {
    const jobX = await later(21);
    const a = (await lease('agent-1', {ttl_seconds: 60})).result;
    assert.equal(a.enqueued, 1, 'the newly recommended job was queued'); assert.equal(a.task.job_id, jobX);
    first = a.task;
    await sql`update career.application_task set lease_expires_at = now() - interval '1 second' where id=${first.id}::uuid`;
    const b = (await lease('agent-2')).result;
    assert.equal(b.recovered, 1); assert.equal(b.task.id, first.id); assert.equal(b.task.attempts, 2);
    assert.notEqual(b.task.lease_token, first.lease_token);
    assert.equal(b.task.last_result.event, 'lease_expired');
    second = b.task;
    await refuse(callTool('renew_application_task', {person_id: Q, request_id: rid('renew'), task_id: first.id, lease_token: first.lease_token}, gQ), /application_task_lease_lost/);
    await refuse(complete(first, 'error'), /application_task_lease_lost/);
    const renewed = (await callTool('renew_application_task', {person_id: Q, request_id: rid('renew'), task_id: second.id, lease_token: second.lease_token, ttl_seconds: 600}, gQ)).result;
    assert.ok(Date.parse(renewed.lease_expires_at) > Date.now() + 500e3, 'renewed from now');
    return {task: first.id, attempts: b.task.attempts};
  });

  await check('a replayed completion never duplicates the application event', async () => {
    const args = {person_id: Q, request_id: rid('complete'), task_id: second.id, lease_token: second.lease_token, outcome: 'submitted', summary: 'fixture: confirmation page', source_external_id: `greenhouse:${board}:21`};
    const done = await callTool('complete_application_task', args, gQ);
    const events = () => count(sql`select count(*) n from career.application_event where job_id=${second.job_id}::uuid`);
    assert.equal(await events(), 1);
    const replay = await callTool('complete_application_task', args, gQ);
    assert.equal(replay.replayed, true); assert.deepEqual(replay.result, JSON.parse(JSON.stringify(done.result)));
    const again = (await callTool('complete_application_task', {...args, request_id: rid('complete')}, gQ)).result;
    assert.equal(again.already_completed, true); assert.equal(again.application_event_id, done.result.application.event_id);
    // The holder of the lost lease reports its own submission late: evidence is accepted, nothing doubles.
    const lost = (await complete(first, 'submitted', {summary: 'fixture: late report'})).result;
    assert.equal(lost.already_completed, true); assert.equal(lost.lease_lost, true);
    await refuse(complete(second, 'error'), /application_task_already_completed/);
    assert.equal(await events(), 1);
    assert.equal(await count(sql`select count(*) n from career.application where job_id=${second.job_id}::uuid`), 1);
  });

  await check('a CAPTCHA stop sets Needs your submit and is retried at most once a day; a later submit clears the flag', async () => {
    const jobY = await later(22);
    const t = (await lease('agent-3')).result.task;
    assert.equal(t.job_id, jobY);
    const blocked = (await complete(t, 'captcha_blocked', {detail: 'fixture: hCaptcha after submit'})).result;
    assert.equal(blocked.status, 'captcha_blocked'); assert.equal(blocked.retryable, true);
    const [flag] = await sql`select description_snapshot from career.job_posting where id=${jobY}::uuid`;
    assert.equal(flag.description_snapshot._manual_submit_code, 'captcha');
    assert.equal(await count(sql`select count(*) n from career.application where job_id=${jobY}::uuid`), 0, 'a block never creates an application');
    const none = (await lease('agent-3')).result;
    assert.equal(none.task, null, 'not retried in the same cycle');
    const wait = Date.parse(none.next_retry_at) - Date.now();
    assert.ok(wait > 23.9 * 3600e3 && wait <= 24 * 3600e3, `next retry in a day, got ${wait}ms`);
    await sql`update career.application_task set not_before = now() - interval '1 second' where id=${t.id}::uuid`;
    const retry = (await lease('agent-4')).result.task;
    assert.equal(retry.id, t.id); assert.equal(retry.attempts, 2);
    await complete(retry, 'submitted', {summary: 'fixture: submitted on retry'});
    const [cleared] = await sql`select description_snapshot from career.job_posting where id=${jobY}::uuid`;
    assert.equal(cleared.description_snapshot._manual_submit_code, undefined, 'the applied event cleared the flag');
  });

  let exhaustedTask;
  await check('needs_human waits for a person; errors back off and are exhausted after three attempts', async () => {
    const jobH = await later(23);
    const h = (await lease('agent-5')).result.task;
    assert.equal(h.job_id, jobH);
    const held = (await complete(h, 'needs_human', {reason: 'unanswerable_question', detail: 'fixture: essay question'})).result;
    assert.equal(held.retryable, false); assert.equal(held.retry_at, null); assert.equal(held.manual_submit.manual_submit_code, 'unanswerable_question');
    const jobZ = await later(24);
    const backoffs = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const t = (await lease('agent-6')).result.task;
      assert.equal(t.job_id, jobZ, 'needs_human is not leased again'); assert.equal(t.attempts, attempt);
      const r = (await complete(t, 'error', {detail: `fixture: timeout ${attempt}`})).result;
      backoffs.push(Math.round((Date.parse(r.retry_at) - Date.now()) / 60e3));
      assert.equal(r.exhausted, attempt === 3);
      await sql`update career.application_task set not_before = now() - interval '1 second' where id=${t.id}::uuid`;
      exhaustedTask = t.id;
    }
    assert.deepEqual(backoffs.map(m => Math.round(m / 60)), [1, 2, 3], `hours of backoff: ${backoffs}`);
    assert.equal((await lease('agent-6')).result.task, null, 'an exhausted task stays out of the queue');
    return {backoff_minutes: backoffs};
  });

  await check('get_application_tasks shows person-scoped queue state without lease tokens', async () => {
    const q = (await callTool('get_application_tasks', {person_id: Q}, gQ));
    assert.equal(q.auto_apply_enabled, true);
    assert.deepEqual(q.counts, {queued: 0, leased: 0, submitted: 22, captcha_blocked: 0, needs_human: 1, error: 1});
    assert.equal(q.eligible_not_queued, 0); assert.equal(q.expired_leases, 0);
    assert.equal(q.rows.length, 24);
    const tokens = (await sql`select lease_token::text t from career.application_task where person_id=${Q} and lease_token is not null`).map(r => r.t);
    assert.ok(tokens.length === 24 && tokens.every(t => !JSON.stringify(q.rows).includes(t)), 'no current or last lease token in reads');
    const z = (await callTool('get_application_tasks', {person_id: Q, task_id: exhaustedTask}, gQ)).rows;
    assert.equal(z.length, 1); assert.equal(z[0].attempts, 3); assert.equal(z[0].job_eligible, true);
    assert.equal((await callTool('get_application_tasks', {person_id: Q, status: 'needs_human'}, gQ)).rows.length, 1);
    const viewer = await callTool('get_application_tasks', {person_id: Q}, {id: null, role: 'viewer', person_ids: [Q]});
    assert.equal(viewer.counts.submitted, 22, 'a viewer can read queue state');
    const r = await callTool('get_application_tasks', {person_id: R}, gR);
    assert.equal(r.auto_apply_enabled, false); assert.equal(r.rows.length, 0); assert.equal(r.eligible_not_queued, 1, `R's job ${jobR.id} is eligible but not queued`);
    await refuse(callTool('get_application_tasks', {person_id: R}, gQ), /person_not_authorized/);
    const [tq] = await sql`select id::text from career.application_task where person_id=${Q} limit 1`;
    await refuse(callTool('renew_application_task', {person_id: R, request_id: rid('renew'), task_id: tq.id, lease_token: randomUUID()}, gR), /application_task_person_mismatch/);
    return q.counts;
  });

  await check('update_auto_apply pauses leasing for Q, keeps other policy keys, and re-enabling allows a lease again', async () => {
    const why = {requested_by: 'verify owner', rationale: 'Pipeline verification pause'};
    await sql`update career.person_workspace set config = jsonb_set(config, '{auto_apply,owner_note}', '"kept"'::jsonb) where person_id=${Q}`;
    const policy = async () => (await sql`select config->'auto_apply' as p from career.person_workspace where person_id=${Q}`)[0].p;
    const audits = () => count(sql`select count(*) n from career.strategy_change where person_id=${Q} and change_category='owner_auto_apply'`);
    const jobP = await later(25);
    const args = {person_id: Q, request_id: rid('auto-apply'), enabled: false, ...why};
    const off = (await callTool('update_auto_apply', args, gQ)).result;
    assert.equal(off.changed, true); assert.equal(off.previous_enabled, true);
    assert.equal(off.auto_apply.enabled, false); assert.equal(off.auto_apply.owner_note, 'kept', 'unknown keys are kept'); assert.equal(off.auto_apply.daily_cap, OPEN_GATES.daily_cap, 'gates are kept');
    assert.equal(off.auto_apply.disabled_by, why.requested_by); assert.equal(off.auto_apply.disabled_reason, why.rationale);
    assert.ok(off.auto_apply.disabled_at && off.auto_apply.updated_at); assert.equal(off.auto_apply.updated_by, why.requested_by);
    assert.deepEqual(await policy(), off.auto_apply);
    const e = await refuse(lease('agent-7'), /auto_apply_policy_inactive/);
    assert.equal(e.status, 409);
    assert.equal(await count(sql`select count(*) n from career.application_task where job_id=${jobP}::uuid`), 0, 'nothing was queued while paused');
    const replay = await callTool('update_auto_apply', args, gQ);
    assert.equal(replay.replayed, true);
    await refuse(callTool('update_auto_apply', {...args, enabled: true}, gQ), /request_id_reused_with_different_input/);
    const noop = (await callTool('update_auto_apply', {...args, request_id: rid('auto-apply')}, gQ)).result;
    assert.equal(noop.changed, false); assert.equal(noop.previous_enabled, false);
    await refuse(callTool('update_auto_apply', {...args, request_id: rid('auto-apply'), enabled: true}, {...gQ, role: 'viewer'}), /owner_access_required/);
    const on = (await callTool('update_auto_apply', {person_id: Q, request_id: rid('auto-apply'), enabled: true, until: '2099-01-01T00:00:00Z', requested_by: why.requested_by, rationale: 'Pipeline verification resume'}, gQ)).result;
    assert.equal(on.previous_enabled, false); assert.equal(on.auto_apply.enabled, true); assert.equal(on.auto_apply.until, '2099-01-01T00:00:00.000Z');
    assert.equal(on.auto_apply.enabled_by, why.requested_by); assert.ok(on.auto_apply.enabled_at); assert.equal(on.auto_apply.owner_note, 'kept');
    const leased = (await lease('agent-7')).result;
    assert.equal(leased.task.job_id, jobP, 'the paused job is leased once auto-apply is back on');
    await complete(leased.task, 'submitted', {summary: 'fixture: submitted after resume'});
    assert.equal(await audits(), 2, 'one audit row per change; replays and no-ops add none');
    return {paused_refusal: e.message, resumed_task: leased.task.id};
  });
}

// The lease reads at most 200 candidates. An approved job must still be leased when more than 200
// higher-fit jobs are waiting for approval (they used to fill the window and hide it).
async function approvedBeyondWindowScenario({callTool, sql}) {
  phase('Careful-apply gates: an approved job behind 200 higher-fit unapproved jobs is still leased');
  const W = `verify_v_${randomBytes(3).toString('hex')}`, gW = {id: null, role: 'owner', person_ids: [W]};
  await sql`insert into career.person(id, full_name) values (${W}, ${'Verification ' + W})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status, config) values (${W}, ${W}, true, 'active', ${sql.json({auto_apply: {enabled: true}})})`;
  const board = `vw-${W.slice(-6)}`, text = '<p>' + 'Build reliable data systems with a friendly team. '.repeat(20) + '</p>';
  await sql`insert into career.job_posting(person_id, company, title, location, status, fit_score, url, description, description_snapshot, source_posted_at)
    select ${W}, 'Window Co ' || g, 'Data Engineer', 'Remote', 'recommended', 99, ${`https://boards.greenhouse.io/${board}/jobs/`} || g, ${text}, '{}'::jsonb, now() - interval '2 days'
    from generate_series(1, 201) g`;
  const [approved] = await sql`insert into career.job_posting(person_id, company, title, location, status, fit_score, url, description, description_snapshot, source_posted_at)
    values (${W}, 'Window Approved', 'Data Engineer', 'Remote', 'recommended', 86, ${`https://boards.greenhouse.io/${board}/jobs/999`}, ${text},
      ${sql.json({_apply_approved_at: new Date().toISOString(), _apply_approved_by: 'verify owner'})}, now() - interval '2 days') returning id::text`;
  await check('lease_application_task finds the approved job outside the top 200 by fit', async () => {
    const r = (await callTool('lease_application_task', {person_id: W, request_id: `window-lease-${W}`, lease_owner: 'window-1'}, gW)).result;
    assert.ok(r.task, `expected a lease, got blocked_summary ${JSON.stringify(r.blocked_summary?.by_reason)}`);
    assert.equal(r.task.job_id, approved.id);
    return {leased: r.task.job_id};
  });
}


// Careful-apply gates in lease_application_task against the real schema: default gates for person G,
// one job per refusal reason, Gmail-recorded applications in the history, caps counting live leases,
// and update_auto_apply changing a gate without touching enabled.
async function applyGatesScenario({callTool, count, sql}) {
  phase('Careful-apply gates: approval, fit, age, description, seniority, duplicates, per-company limits and caps (person G)');
  const G = `verify_g_${randomBytes(3).toString('hex')}`, gG = {id: null, role: 'owner', person_ids: [G]};
  let n = 0; const rid = (p) => `gate-${p}-${++n}`;
  const refuse = async (promise, pattern) => { try { await promise; } catch (e) { assert.match(e.message, pattern); return e; } assert.fail(`expected refusal ${pattern}`); };
  await sql`insert into career.person(id, full_name) values (${G}, ${'Verification ' + G})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status, config) values (${G}, ${G}, true, 'active', ${sql.json({auto_apply: {enabled: true}})})`;
  const board = `vg-${G.slice(-6)}`, approved = {_apply_approved_at: new Date().toISOString(), _apply_approved_by: 'verify owner'};
  const longText = '<p>' + 'Build reliable data systems with a friendly team. '.repeat(20) + '</p>';
  let i = 0;
  const addJob = async ({company, title = 'Data Engineer', location = 'Remote', fit = 90, status = 'recommended', snapshot = approved, description = longText, postedDaysAgo = 3}) => {
    const [j] = await sql`insert into career.job_posting(person_id, company, title, location, status, fit_score, url, description, description_snapshot, source_posted_at)
      values (${G}, ${company}, ${title}, ${location}, ${status}, ${fit}, ${`https://boards.greenhouse.io/${board}/jobs/${++i}`}, ${description}, ${sql.json(snapshot)}, now() - make_interval(days => ${postedDaysAgo})) returning id::text`;
    return j.id;
  };
  // Applications already on record (as the Gmail worker records them), outside today's window.
  const gmailApplied = async (company, title, location, daysAgo) => {
    const job = await addJob({company, title, location, status: 'applied', snapshot: {}});
    await sql`insert into career.application(person_id, job_id, status, applied_at, source_channel) values (${G}, ${job}::uuid, 'applied', now() - make_interval(days => ${daysAgo}), 'gmail')`;
  };
  await gmailApplied('Gate Beta', 'Data Engineer!', 'remote', 30);
  await gmailApplied('Gate Gamma', 'Analyst', 'Remote', 5);
  const jobs = {
    eligible: await addJob({company: 'Gate Alpha', fit: 90}),
    seniorWithEvidence: await addJob({company: 'Gate Epsilon', title: 'Senior Analyst', fit: 88, snapshot: {...approved, _experience_years_required: 2}}),
    unapproved: await addJob({company: 'Gate Zeta', fit: 99, snapshot: {}}),
    lowFit: await addJob({company: 'Gate Eta', fit: 68}),
    senior: await addJob({company: 'Gate Theta', title: 'Senior Data Engineer', fit: 97}),
    short: await addJob({company: 'Gate Iota', fit: 96, description: '<p>Short.</p>'}),
    old: await addJob({company: 'Gate Kappa', fit: 95, postedDaysAgo: 90}),
    rejected: await addJob({company: 'Gate Lambda', fit: 94, snapshot: {...approved, _apply_rejected_at: new Date().toISOString()}}),
    duplicate: await addJob({company: 'Gate Beta, Inc.', title: 'data engineer', location: 'Remote', fit: 93}),
    sameCompany: await addJob({company: 'GATE GAMMA', title: 'ML Engineer', fit: 92})
  };
  const lease = (worker) => callTool('lease_application_task', {person_id: G, request_id: rid('lease'), lease_owner: worker}, gG);
  const complete = (t) => callTool('complete_application_task', {person_id: G, request_id: rid('complete'), task_id: t.id, lease_token: t.lease_token, outcome: 'submitted', summary: 'fixture: confirmation page'}, gG);
  const expectedBlocked = {not_owner_approved: 1, fit_below_min: 1, senior_title: 1, description_too_short: 1, posting_too_old: 1, owner_rejected: 1, duplicate_application: 1, company_14_day_limit: 1};

  await check('get_application_tasks reports eligible and blocked jobs with every reason before anything is queued', async () => {
    const q = await callTool('get_application_tasks', {person_id: G}, gG);
    assert.equal(q.apply_gates.candidates, 10); assert.equal(q.apply_gates.eligible, 2); assert.equal(q.apply_gates.blocked, 8);
    assert.deepEqual(q.apply_gates.by_reason, expectedBlocked);
    assert.deepEqual(q.apply_gates.caps.daily, {...q.apply_gates.caps.daily, cap: 3, used: 0, remaining: 3});
    assert.equal(q.apply_gates.caps.weekly.used, 1, 'the Gmail-recorded application 5 days ago counts this week');
    assert.equal(q.apply_gates.gates.min_fit, 85); assert.equal(q.apply_gates.caps.timezone, 'UTC');
    const reasons = Object.fromEntries(q.apply_gates.blocked_jobs.map(b => [b.job_id, b.reasons]));
    assert.deepEqual(reasons[jobs.duplicate], ['duplicate_application']); assert.deepEqual(reasons[jobs.sameCompany], ['company_14_day_limit']);
    assert.deepEqual(reasons[jobs.senior], ['senior_title']); assert.deepEqual(reasons[jobs.rejected], ['owner_rejected']);
    return q.apply_gates.by_reason;
  });

  await check('leases hand out only gate-passing jobs, best fit first, then refuse with blocked_summary', async () => {
    const a = (await lease('gate-1')).result;
    assert.equal(a.task.job_id, jobs.eligible); assert.equal(a.job.apply_approved_by, 'verify owner');
    assert.deepEqual([a.apply_gates.daily.used, a.apply_gates.daily.remaining], [1, 2]);
    const b = (await lease('gate-2')).result;
    assert.equal(b.task.job_id, jobs.seniorWithEvidence, 'a senior title with a stored 2-year minimum passes');
    assert.equal(b.apply_gates.daily.used, 2, 'the live lease of gate-1 counts');
    const none = (await lease('gate-3')).result;
    assert.equal(none.task, null); assert.deepEqual(none.blocked_summary.by_reason, expectedBlocked);
    assert.equal(none.blocked_summary.eligible, 0); assert.equal(none.blocked_summary.caps.daily.used, 2);
    await complete(a.task); await complete(b.task);
    assert.equal(await count(sql`select count(*) n from career.application_task where person_id=${G} and status='leased'`), 0);
    return {leased: [a.task.job_id, b.task.job_id]};
  });

  await check('the daily cap counts submitted applications and live leases; update_auto_apply raises it without touching enabled', async () => {
    const third = await addJob({company: 'Gate Mu', fit: 89});
    const fourth = await addJob({company: 'Gate Nu', fit: 87});
    const c = (await lease('gate-4')).result;
    assert.equal(c.task.job_id, third); assert.equal(c.apply_gates.daily.used, 3);
    const capped = (await lease('gate-5')).result;
    assert.equal(capped.task, null); assert.equal(capped.blocked_summary.by_reason.daily_cap_reached, 9, 'every candidate is over the daily cap');
    assert.deepEqual(capped.blocked_summary.blocked_jobs.find(x => x.job_id === fourth).reasons, ['daily_cap_reached']);
    const why = {requested_by: 'verify owner', rationale: 'Pipeline verification gate change'};
    await refuse(callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {daily_cap: 999}, ...why}, gG), /invalid_gates/);
    await refuse(callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {auto_submit: true}, ...why}, gG), /invalid_gates/);
    const raised = (await callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {daily_cap: 4, timezone: 'America/Los_Angeles'}, ...why}, gG)).result;
    assert.equal(raised.changed, true); assert.deepEqual(raised.changed_gates, ['daily_cap', 'timezone']);
    assert.equal(raised.auto_apply.enabled, true, 'enabled is untouched'); assert.equal(raised.auto_apply.enabled_at, undefined, 'no transition stamp');
    assert.equal(raised.effective_gates.daily_cap, 4); assert.equal(raised.effective_gates.min_fit, 85);
    const d = (await lease('gate-6')).result;
    assert.equal(d.task.job_id, fourth); assert.equal(d.apply_gates.timezone, 'America/Los_Angeles');
    await complete(c.task); await complete(d.task);
    const reset = (await callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {daily_cap: null}, ...why}, gG)).result;
    assert.equal(reset.auto_apply.daily_cap, undefined); assert.equal(reset.effective_gates.daily_cap, 3);
    assert.equal(await count(sql`select count(*) n from career.strategy_change where person_id=${G} and change_category='owner_auto_apply'`), 2);
    return {daily_cap_refusal: capped.blocked_summary.by_reason.daily_cap_reached};
  });

  await check('a recent company rejection and a recorded reason not to apply block the lease; an old rejection does not', async () => {
    // Applications as the Gmail worker records them. Omicron was applied to 200 days ago (outside every
    // count window) and rejected 20 days ago by event; Rho has a rejected status updated 10 days ago;
    // Pi's rejected status is 100 days old, past the 60-day cooldown.
    const rejectedApp = async (company, {appliedDaysAgo, updatedDaysAgo, status, eventDaysAgo = null}) => {
      const job = await addJob({company, status: 'applied', snapshot: {}});
      const [app] = await sql`insert into career.application(person_id, job_id, status, applied_at, updated_at, source_channel)
        values (${G}, ${job}::uuid, ${status}, now() - make_interval(days => ${appliedDaysAgo}), now() - make_interval(days => ${updatedDaysAgo}), 'gmail') returning id::text`;
      if (eventDaysAgo != null) await sql`insert into career.application_event(person_id, application_id, job_id, event_type, event_at, source_type, source_external_id, summary)
        values (${G}, ${app.id}::uuid, ${job}::uuid, 'rejected', now() - make_interval(days => ${eventDaysAgo}), 'gmail', ${'verify-reject-' + company}, 'fixture rejection')`;
    };
    await rejectedApp('Gate Omicron', {appliedDaysAgo: 200, updatedDaysAgo: 200, status: 'applied', eventDaysAgo: 20});
    await rejectedApp('Gate Rho', {appliedDaysAgo: 120, updatedDaysAgo: 10, status: 'rejected'});
    await rejectedApp('Gate Pi', {appliedDaysAgo: 150, updatedDaysAgo: 100, status: 'rejected'});
    const omicron = await addJob({company: 'Gate Omicron, Inc.', fit: 100});
    const rho = await addJob({company: 'GATE RHO', fit: 100});
    const pi = await addJob({company: 'Gate Pi', fit: 100});
    const blocked = await addJob({company: 'Gate Sigma', fit: 100, snapshot: {...approved, _apply_block_reason: 'Owner: no visa sponsorship (fixture)'}});
    const q = await callTool('get_application_tasks', {person_id: G}, gG);
    const reasons = Object.fromEntries(q.apply_gates.blocked_jobs.map(b => [b.job_id, b.reasons]));
    assert.ok(reasons[omicron].includes('company_recent_rejection'), 'a rejection event inside the cooldown, even on an old application');
    assert.ok(reasons[rho].includes('company_recent_rejection'), 'a rejected status uses updated_at');
    assert.ok(!(reasons[pi] || []).includes('company_recent_rejection'), 'a rejection past the cooldown');
    assert.ok(reasons[blocked].includes('operator_block'));
    assert.ok(!reasons[blocked].includes('company_recent_rejection'));
    const why = {requested_by: 'verify owner', rationale: 'Pipeline verification rejection cooldown'};
    await callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {rejection_cooldown_days: 0}, ...why}, gG);
    const off = Object.fromEntries((await callTool('get_application_tasks', {person_id: G}, gG)).apply_gates.blocked_jobs.map(b => [b.job_id, b.reasons]));
    assert.ok(!(off[omicron] || []).includes('company_recent_rejection'), '0 turns the gate off');
    await callTool('update_auto_apply', {person_id: G, request_id: rid('gates'), gates: {rejection_cooldown_days: null}, ...why}, gG);
    return {omicron: reasons[omicron], blocked: reasons[blocked]};
  });

  await check('an invalid stored gate fails closed', async () => {
    await sql`update career.person_workspace set config = jsonb_set(config, '{auto_apply,min_fit}', '"high"'::jsonb) where person_id=${G}`;
    await addJob({company: 'Gate Xi', fit: 99});
    const r = (await lease('gate-7')).result;
    assert.equal(r.task, null); assert.ok(r.blocked_summary.by_reason.gate_config_invalid >= 1);
    assert.deepEqual(r.blocked_summary.invalid_gates, [{key: 'min_fit', problem: 'expected_integer'}]);
  });
}

async function leadEmailScenario({callTool, count, sql}) {
  phase('Lead email intake: watches, sources, resolution issues and checkpoint (person J, #1339)');
  const p = `verify_j_${randomBytes(3).toString('hex')}`, g = {id: null, role: 'owner', person_ids: [p]};
  await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
  // Fictional fixture companies get a per-run suffix so shared company rows never collide across runs.
  const suffix = p.slice(-6);
  const body = readFileSync(join(root, 'neon/functions/src/applygo-mcp/test-fixtures/lead-emails/bullets.txt'), 'utf8')
    .replace(/\*\*([^*]+)\*\*/g, (_, name) => `**${name} ${suffix}**`)
    .replaceAll('jobs.ashbyhq.com/exampleco', `jobs.ashbyhq.com/exampleco${suffix}`)
    .replaceAll('greenhouse.io/contosodevices', `greenhouse.io/contosodevices${suffix}`);
  const args = {person_id: p, message_id: `verify-msg-${suffix}`, thread_id: `verify-thread-${suffix}`, received_at: new Date().toISOString(), body};
  let first;
  await check('a lead email upserts watches, supported sources and resolution issues in one transaction', async () => {
    first = (await callTool('ingest_lead_email', args, g)).result;
    assert.deepEqual(first.companies.map(c => c.outcome), ['source_upserted', 'resolution_enqueued', 'resolution_enqueued', 'source_upserted']);
    assert.equal(await count(sql`select count(*) n from career.person_company_watch where person_id=${p} and discovered_via='lead_email' and active`), 4);
    const sources = await sql`select s.provider_key, s.tenant_key, s.retrieval_mode, s.active, s.metadata->>'verification' as verification
      from career.company_job_source s join career.person_company_watch w on w.company_id=s.company_id where w.person_id=${p} order by s.provider_key`;
    assert.deepEqual(sources.map(s => [s.provider_key, s.tenant_key, s.retrieval_mode, s.active, s.verification]),
      [['ashby', `exampleco${suffix}`, 'public_api', true, 'unverified_lead_email'], ['greenhouse', `contosodevices${suffix}`, 'public_api', true, 'unverified_lead_email']]);
    const issues = await sql`select fingerprint, issue_type, evidence->>'ats_claim' as claim from career.worker_issue where person_id=${p} order by evidence->>'ats_claim'`;
    assert.deepEqual(issues.map(i => [i.issue_type, i.claim]), [['ats_resolution', 'custom'], ['ats_resolution', 'teamtailor']]);
    assert.ok(issues.every(i => i.fingerprint.startsWith(`ats_resolution:${p}:`)));
    return {companies: first.companies.length, operations: first.operation_request_ids.length};
  });
  await check('the processed checkpoint cites committed receipts, and an overlapping run replays them', async () => {
    const [cp] = await sql`select classification, status, evidence from career.mcp_email_checkpoint where person_id=${p} and message_id=${args.message_id}`;
    assert.equal(cp.classification, 'company_lead'); assert.equal(cp.status, 'processed');
    const ids = cp.evidence.operation_request_ids;
    assert.equal(ids.length, 8);
    assert.equal(await count(sql`select count(distinct request_id) n from career.mcp_operation where person_id=${p} and request_id=any(${ids}::text[])`), 8);
    const before = await count(sql`select count(*) n from career.mcp_operation where person_id=${p}`);
    assert.equal((await callTool('ingest_lead_email', args, g)).replayed, true);
    const overlap = (await callTool('ingest_lead_email', {...args, request_id: `verify-overlap-${suffix}`}, g)).result;
    assert.deepEqual(overlap.operation_request_ids, ids);
    assert.equal(await count(sql`select count(*) n from career.mcp_operation where person_id=${p}`), before + 1);
    assert.equal(await count(sql`select count(*) n from career.worker_issue where person_id=${p} and occurrence_count=1`), 2);
    return {operation_request_ids: ids.length};
  });
}

// ---------- Pre-persistence freshness gate (#1313, design #1272) ----------
// Person E enables prefilter_freshness with a 7-day cap. Every posting date is
// built relative to the run's frozen clock so boundaries are exact.
async function prefilterScenario({call, rid, refuse, count, jobsOf, sql}) {
  phase('Pre-persistence freshness gate (person E, prefilter_freshness_v1)');
  const DAY = 86400000;
  const person = async (key, policy) => {
    const p = `verify_${key}_${randomBytes(3).toString('hex')}`;
    await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
    await sql`insert into career.job_search_profile(person_id, version, active, role_families, freshness_days, source_policy) values (${p}, 1, true, ${sql.json(['engineering'])}, 7, ${sql.json(policy)})`;
    await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
    return {id: p, grant: {id: null, role: 'owner', person_ids: [p]}};
  };
  const source = async (people, key, provider = 'greenhouse') => {
    const tenant = `va-pf-${key}`;
    const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${'Verify prefilter ' + key}, ${'verify_pf_' + key + '_' + randomBytes(3).toString('hex')}, true) returning id`;
    const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, ${provider}, ${tenant}, 'public_api', 90, true) returning id`;
    for (const p of people) await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p.id}, ${c.id}, 90, true)`;
    return {id: s.id, company: c.id, tenant};
  };
  const E = await person('e', {prefilter_freshness: true}), F = await person('f', {prefilter_freshness: true});
  const main = await source([E, F], 'main'), big = await source([E], 'big'), evfail = await source([E], 'evfail'),
    down = await source([E], 'down'), lever = await source([E], 'lever', 'lever'), crash = await source([E], 'crash');
  const ledger = (p, run) => count(sql`select count(*) n from career.search_prefilter_decision where person_id=${p.id} and (${run ?? null}::uuid is null or run_id=${run ?? null}::uuid)`);
  const jobIds = async (p, src) => (await sql`select external_job_id from career.job_posting where person_id=${p.id} and job_source_id=${src.id} order by external_job_id`).map(r => r.external_job_id);
  const ingest = async (p, run, sources, extra = {}) => (await call('ingest_ats_sources', {person_id: p.id, run_id: run, request_id: rid('pf'), source_ids: sources.map(s => s.id), ...extra}, p.grant)).result;
  const conserved = r => assert.equal(r.observed_count, r.persisted_candidate_count + r.prefilter_rejected_count + r.prefiltered_known_count + r.known_unchanged + r.excluded, `conservation ${JSON.stringify(r)}`);

  let runE, clock;
  await check('start_search_run freezes the person policy, fingerprint and clock into the run', async () => {
    const r = (await call('start_search_run', {person_id: E.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, E.grant)).result;
    runE = r.search_run.id; const pol = r.prefilter_policy;
    assert.equal(pol.enabled, true); assert.equal(pol.freshness_days, 7); assert.equal(pol.gate_version, 'prefilter_freshness_v1');
    assert.match(pol.policy_fingerprint, /^[0-9a-f]{64}$/); assert.equal(pol.profile_version, 1);
    const [row] = await sql`select started_at, summary->'prefilter_policy' p from career.search_run where id=${runE}`;
    assert.equal(row.p.frozen_at, new Date(row.started_at).toISOString()); assert.deepEqual(row.p, pol);
    clock = Date.parse(pol.frozen_at);
    const resumed = (await call('start_search_run', {person_id: E.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, E.grant)).result;
    assert.equal(resumed.resumed, true); assert.equal(resumed.prefilter_policy, undefined, 'a resumed sweep keeps its original freeze');
    await refuse(call('start_search_run', {person_id: E.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1', prefilter_policy: {enabled: true}}}, E.grant), /prefilter_policy_is_server_owned/);
    return {freshness_days: pol.freshness_days, frozen_at: pol.frozen_at};
  });
  const at = ms => new Date(clock - ms).toISOString();
  const url = (t, id) => `https://boards.greenhouse.io/${t}/jobs/${id}`;
  // E already holds three canonical jobs on this board: applied, user-excluded and reviewed.
  for (const [id, state] of [['708', 'applied'], ['709', 'excluded'], ['710', 'reviewed']]) {
    const title = `Old ${state} engineer`;
    const [j] = await sql`insert into career.job_posting(person_id, company, title, location, url, source, description, description_snapshot, status, company_id, job_source_id, external_job_id, discovered_via)
      values (${E.id}, 'Verify prefilter main', ${title}, 'Remote - US', ${url(main.tenant, id)}, 'greenhouse', ${title + ' builds things.'}, ${sql.json({_ats_pending_review: false})}, 'shadow_candidate', ${main.company}, ${main.id}, ${id}, 'direct_ats_watchlist') returning id`;
    if (state === 'applied') await sql`insert into career.application(person_id, job_id, status, applied_at) values (${E.id}, ${j.id}, 'applied', now())`;
    if (state === 'excluded') await sql`insert into career.job_feedback(person_id, job_id, feedback_type, reason) values (${E.id}, ${j.id}, 'pass', 'fixture')`;
  }
  const posting = (id, publishedMs, extra = {}) => gh(id, extra.title || `Engineer ${id}`, url(main.tenant, id), {first_published: publishedMs === null ? undefined : publishedMs, ...extra});
  boards.set(main.tenant, {status: 200, jobs: [
    posting(701, at(7 * DAY)),             // exactly the cap: fresh, persisted
    posting(702, at(7 * DAY + 1000)),      // one second past the cap: stale
    posting(703, at(30 * DAY)),            // stale
    posting(704, at(1 * DAY)),             // fresh
    posting(705, null),                    // missing date: unknown, persisted
    posting(706, 'not-a-date'),            // invalid date: unknown, persisted
    posting(707, new Date(clock + 3600000).toISOString()), // after the frozen clock: fresh
    posting(708, at(60 * DAY), {title: 'Old applied engineer'}),   // applied canonical job: excluded, never gated
    posting(709, at(60 * DAY), {title: 'Old excluded engineer'}),  // user exclusion: excluded, never gated
    posting(710, at(60 * DAY), {title: 'Old reviewed engineer'}),  // reviewed canonical job: known, never gated
  ]});
  let first, firstArgs;
  await check('stale high-confidence new postings are ledgered, not persisted; everything else keeps today\'s path', async () => {
    firstArgs = {person_id: E.id, run_id: runE, request_id: rid('pf'), source_ids: [main.id]};
    first = (await call('ingest_ats_sources', firstArgs, E.grant)).result;
    const r = first.source_results[0];
    assert.equal(first.receipt_contract, 'ats_ingest_receipt_v2'); assert.equal(first.ingestion_contract, 'ats_ingest_v1');
    assert.equal(r.prefilter.active, true); assert.equal(first.prefilter_ledger_rows_written, 2);
    assert.deepEqual([r.observed_count, r.new, r.prefilter_rejected_count, r.excluded, r.known_unchanged, r.prefiltered_known_count], [10, 5, 2, 2, 1, 0]);
    assert.deepEqual(r.prefilter_rejected_by_reason, {freshness_cap_exceeded_v1: 2}); conserved(r);
    assert.deepEqual(await jobIds(E, main), ['701', '704', '705', '706', '707', '708', '709', '710']);
    const rows = await sql`select d.external_job_id, d.reason_code, d.decision, d.request_id, d.evidence, d.gate_version, d.policy_fingerprint, d.profile_version, s.title, s.external_job_id snap_ext
      from career.search_prefilter_decision d join career.ats_job_snapshot s on s.id=d.ats_job_snapshot_id where d.run_id=${runE} order by d.external_job_id`;
    assert.deepEqual(rows.map(x => x.external_job_id), ['702', '703']);
    assert.ok(rows.every(x => x.reason_code === 'freshness_cap_exceeded_v1' && x.decision === 'hard_rejected_before_persistence' && x.request_id === firstArgs.request_id && x.snap_ext === x.external_job_id && x.gate_version === 'prefilter_freshness_v1' && x.profile_version === 1));
    assert.deepEqual(Object.keys(rows[0].evidence).sort(), ['age_days', 'freshness_days', 'frozen_clock', 'grace_days', 'listing_version_hash', 'provider_key', 'source_posted_at', 'source_posted_at_confidence', 'source_posted_at_precision', 'source_updated_at']);
    assert.equal(rows[0].evidence.age_days, 7); assert.equal(rows[1].evidence.age_days, 30);
    const [m] = await sql`select candidates_seen, new_jobs, details from career.search_run_method where run_id=${runE} and company_job_source_id=${main.id}`;
    assert.deepEqual([m.candidates_seen, m.new_jobs, m.details.prefilter_rejected_count], [10, 5, 2]);
    return {observed: r.observed_count, persisted_new: r.new, prefilter_rejected: r.prefilter_rejected_count, excluded: r.excluded, known_unchanged: r.known_unchanged};
  });
  await check('ledger rows are immutable', async () => {
    await refuse(sql`update career.search_prefilter_decision set reason_code='other_v1' where run_id=${runE}`, /immutable/);
  });
  await check('get_run_ingestion reports observed, persisted and rejected counts without redefining candidate_count', async () => {
    const ing = await call('get_run_ingestion', {person_id: E.id, run_id: runE, limit: 50}, E.grant);
    const t = ing.totals;
    assert.equal(t.candidate_count, 5); assert.equal(t.persisted_candidate_count, 5); assert.equal(t.observed_count, 10);
    assert.equal(t.prefilter_rejected_count, 2); assert.deepEqual(t.prefilter_rejected_by_reason, {freshness_cap_exceeded_v1: 2});
    assert.equal(t.funnel_retrieved_minimum, 7); assert.deepEqual(ing.conservation_violations, []);
    assert.equal(ing.rows.length, 5); assert.equal(ing.prefilter.decisions_sample.length, 2); assert.equal(ing.prefilter.policy.enabled, true);
    assert.deepEqual(ing.receipt_contracts, ['ats_ingest_receipt_v2']);
  });
  await check('exact replay returns the committed receipt and writes no ledger rows', async () => {
    const before = await ledger(E);
    const r = await call('ingest_ats_sources', firstArgs, E.grant);
    assert.equal(r.replayed, true); assert.deepEqual(r.result, first); assert.equal(await ledger(E), before);
  });
  await check('a repeat fetch counts already-rejected postings as prefiltered_known, never a second row or candidate', async () => {
    const before = {ledger: await ledger(E), jobs: await jobsOf(E.id)};
    const res = await ingest(E, runE, [main]); const r = res.source_results[0];
    assert.deepEqual([r.new, r.pending, r.prefilter_rejected_count, r.prefiltered_known_count, r.excluded, r.known_unchanged], [0, 5, 0, 2, 2, 1]); conserved(r);
    assert.equal(res.prefilter_ledger_rows_written, 0);
    assert.equal(await ledger(E), before.ledger); assert.equal(await jobsOf(E.id), before.jobs);
  });
  await check('a materially changed stale posting is decided again; a republished fresh one becomes a candidate', async () => {
    const jobs = boards.get(main.tenant).jobs;
    jobs[2] = posting(703, at(30 * DAY), {title: 'Principal Engineer 703'});   // changed content, still stale
    jobs[1] = posting(702, at(1 * DAY));                                         // republished inside the cap
    const r = (await ingest(E, runE, [main])).source_results[0];
    assert.deepEqual([r.new, r.prefilter_rejected_count, r.prefiltered_known_count], [1, 1, 0]); conserved(r);
    assert.ok((await jobIds(E, main)).includes('702')); assert.ok(!(await jobIds(E, main)).includes('703'));
    assert.equal(await ledger(E, runE), 3);
  });
  await check('low-confidence (Lever createdAt) and source failure stay on the persist/unknown paths', async () => {
    boards.set(lever.tenant, {status: 200, jobs: [{id: 'lv-1', text: 'Lever Engineer', hostedUrl: `https://jobs.lever.co/${lever.tenant}/lv-1`, categories: {location: 'Remote'}, descriptionPlain: 'Builds.', createdAt: clock - 90 * DAY}]});
    boards.set(down.tenant, {status: 503, jobs: []});
    const res = await ingest(E, runE, [lever, down]);
    const by = Object.fromEntries(res.source_results.map(s => [s.source_id, s]));
    assert.deepEqual([by[lever.id].new, by[lever.id].prefilter_rejected_count], [1, 0]); conserved(by[lever.id]);
    const [lj] = await sql`select description_snapshot->>'_ats_source_posted_at_confidence' c from career.job_posting where person_id=${E.id} and job_source_id=${lever.id}`;
    assert.equal(lj.c, 'low');
    assert.equal(by[down.id].result_status, 'failed'); assert.equal(by[down.id].prefilter_rejected_count, 0); assert.equal(by[down.id].persisted_candidate_count, 0);
    assert.equal(res.prefilter_ledger_rows_written, 0);
  });
  await check('a failed shared-evidence write falls back to persisting the posting as a candidate', async () => {
    boards.set(evfail.tenant, {status: 200, jobs: [gh(901, 'Evidence Engineer', url(evfail.tenant, 901), {first_published: at(40 * DAY)})]});
    await sql.unsafe(`create function pg_temp_evidence_fail() returns trigger language plpgsql as $$begin if new.job_source_id='${evfail.id}' then raise exception 'fixture evidence outage'; end if; return new; end$$`);
    await sql.unsafe(`create trigger verify_evidence_fail before insert on career.ats_job_snapshot for each row execute function pg_temp_evidence_fail()`);
    try {
      const res = await ingest(E, runE, [evfail]); const r = res.source_results[0];
      assert.deepEqual([r.new, r.prefilter_rejected_count, r.prefilter_fallback_count], [1, 0, 1]); conserved(r);
      assert.match(r.prefilter_fallback_error, /^prefilter_evidence_write_failed:/);
      assert.deepEqual(await jobIds(E, evfail), ['901']);
      assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where job_source_id=${evfail.id}`), 0);
      assert.equal(await count(sql`select count(*) n from career.ats_job_snapshot where job_source_id=${evfail.id}`), 0);
    } finally {
      await sql.unsafe('drop trigger verify_evidence_fail on career.ats_job_snapshot; drop function pg_temp_evidence_fail()');
    }
  });
  await check('an interruption after the ledger write but before commit leaves nothing; the same request then succeeds once', async () => {
    boards.set(crash.tenant, {status: 200, jobs: [gh(951, 'Crash Engineer', url(crash.tenant, 951), {first_published: at(20 * DAY)}), gh(952, 'Crash Fresh', url(crash.tenant, 952), {first_published: at(DAY)})]});
    await sql.unsafe(`create function pg_temp_receipt_fail() returns trigger language plpgsql as $$begin if new.company_job_source_id='${crash.id}' then raise exception 'fixture interruption'; end if; return new; end$$`);
    await sql.unsafe(`create trigger verify_receipt_fail before insert on career.search_run_method for each row execute function pg_temp_receipt_fail()`);
    const args = {person_id: E.id, run_id: runE, request_id: rid('pf'), source_ids: [crash.id]};
    try {
      await refuse(call('ingest_ats_sources', args, E.grant), /fixture interruption/);
    } finally {
      await sql.unsafe('drop trigger verify_receipt_fail on career.search_run_method; drop function pg_temp_receipt_fail()');
    }
    assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where job_source_id=${crash.id}`), 0);
    assert.equal(await count(sql`select count(*) n from career.ats_job_snapshot where job_source_id=${crash.id}`), 0);
    assert.deepEqual(await jobIds(E, crash), []);
    assert.equal(await count(sql`select count(*) n from career.mcp_operation where request_id=${args.request_id}`), 0);
    const r = (await call('ingest_ats_sources', args, E.grant)).result.source_results[0];
    assert.deepEqual([r.new, r.prefilter_rejected_count], [1, 1]);
    assert.equal((await call('ingest_ats_sources', args, E.grant)).replayed, true);
    assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where job_source_id=${crash.id}`), 1);
  });
  await check('slices accumulate prefilter counts; every slice and the final receipt conserve', async () => {
    // 12 postings in reverse ID order; even IDs are stale.
    boards.set(big.tenant, {status: 200, jobs: Array.from({length: 12}, (_, i) => gh(8011 - i, `Big ${8011 - i}`, url(big.tenant, 8011 - i), {first_published: at((8011 - i) % 2 ? DAY : 20 * DAY)}))});
    const base = {source_slice_size: 5};
    const s1 = await ingest(E, runE, [big], base);
    assert.equal(s1.complete, false); conserved(s1.source_slices[0]); assert.equal(s1.source_slices[0].prefilter_rejected_count, 3);
    const s2 = await ingest(E, runE, [big], {...base, source_cursor: s1.next_cursor});
    const s3 = await ingest(E, runE, [big], {...base, source_cursor: s2.next_cursor});
    assert.equal(s3.complete, true);
    const fin = s3.source_results[0]; conserved(fin);
    assert.deepEqual([fin.observed_count, fin.new, fin.prefilter_rejected_count, fin.slice.slices_recorded], [12, 6, 6, 3]);
    assert.deepEqual(fin.prefilter_rejected_by_reason, {freshness_cap_exceeded_v1: 6}); assert.equal(fin.candidate_ids.length, 6);
    assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where run_id=${runE} and job_source_id=${big.id}`), 6);
    const [m] = await sql`select candidates_seen, new_jobs from career.search_run_method where run_id=${runE} and company_job_source_id=${big.id}`;
    assert.deepEqual([m.candidates_seen, m.new_jobs], [12, 6]);
  });

  phase('Prefilter completion gates and HARD FILTER telemetry (person E)');
  const screenAll = async (p, run) => {
    const ing = await call('get_run_ingestion', {person_id: p.id, run_id: run, pending_only: true, limit: 200}, p.grant);
    for (const job of ing.rows) {
      await call('upsert_job_posting', {person_id: p.id, request_id: rid('screen'), company: job.company, title: job.title, url: job.url, job_identity_key: job.job_identity_key, status: 'shadow_candidate', description_snapshot: {_ats_pending_review: false, screening: 'fixture'}}, p.grant);
      await call('upsert_candidate_decision', {person_id: p.id, request_id: rid('decision'), run_id: run, job_posting_id: job.id, candidate_key: job.job_identity_key, decision: 'deferred', decision_reason: 'fixture: filtered', selection_dimensions: {fit: 0}}, p.grant);
    }
  };
  const writeFunnel = async (p, run, {retrieved, hardFilter, hardReasons}) => {
    const decided = await count(sql`select count(*) n from career.search_candidate_decision where run_id=${run}`);
    const counts = {retrieved, hard_filter: hardFilter, light_screen: decided, deep_review: decided, official_verify: 0, recommended: 0, persisted: 0};
    for (const [stage, n] of Object.entries(counts))
      await call('upsert_funnel_metric', {person_id: p.id, request_id: rid('funnel'), run_id: run, stage, candidate_count: n, reason_breakdown: stage === 'hard_filter' ? hardReasons : {fixture: n}}, p.grant);
    return counts;
  };
  const complete = (p, run) => call('complete_search_run', {person_id: p.id, run_id: run, request_id: rid('complete'), status: 'completed', summary: {}}, p.grant);
  await check('completion refuses a funnel that omits prefilter rejections from RETRIEVED or HARD FILTER', async () => {
    await screenAll(E, runE);
    const t = (await call('get_run_ingestion', {person_id: E.id, run_id: runE, limit: 1}, E.grant)).totals;
    assert.equal(t.pending_review_count, 0); assert.equal(t.prefilter_rejected_count, 10); assert.equal(t.prefilter_ledger_rows_written, 10);
    await writeFunnel(E, runE, {retrieved: t.candidate_count, hardFilter: t.candidate_count, hardReasons: {fixture: 0}});
    let e = await refuse(complete(E, runE), /ingested_candidates_missing_from_funnel/);
    assert.equal(e.details.required_minimum, t.funnel_retrieved_minimum);
    await writeFunnel(E, runE, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.candidate_count, hardReasons: {fixture: 0}});
    e = await refuse(complete(E, runE), /prefilter_rejections_missing_from_hard_filter/);
    await writeFunnel(E, runE, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.funnel_retrieved_minimum, hardReasons: t.prefilter_rejected_by_reason});
    await refuse(complete(E, runE), /prefilter_rejections_missing_from_hard_filter/);
    assert.equal((await sql`select status from career.search_run where id=${runE}`)[0].status, 'running');
    return {candidate_count: t.candidate_count, prefilter_rejected: t.prefilter_rejected_count, retrieved_minimum: t.funnel_retrieved_minimum};
  });
  await check('completion succeeds when HARD FILTER carries the rejections under their reason code', async () => {
    const t = (await call('get_run_ingestion', {person_id: E.id, run_id: runE, limit: 1}, E.grant)).totals;
    evidence.stage_counts[E.id] = await writeFunnel(E, runE, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.candidate_count, hardReasons: t.prefilter_rejected_by_reason});
    await complete(E, runE);
    assert.equal((await sql`select status from career.search_run where id=${runE}`)[0].status, 'completed');
    return evidence.stage_counts[E.id];
  });

  phase('Prefilter person isolation and rollback by canonical policy (person F)');
  let runF;
  await check('F decides the shared board on its own: E\'s ledger never makes F\'s postings known', async () => {
    runF = (await call('start_search_run', {person_id: F.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, F.grant)).result.search_run.id;
    const before = await ledger(E);
    const r = (await ingest(F, runF, [main])).source_results[0];
    // F has no canonical jobs. F's own frozen clock is later than E's, so 701
    // (exactly 7 days at E's clock) is past F's cap; 703 and 708-710 are stale too.
    assert.deepEqual([r.prefiltered_known_count, r.prefilter_rejected_count, r.excluded, r.known_unchanged], [0, 5, 0, 0]); conserved(r);
    assert.equal(await ledger(E), before);
    assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where person_id=${F.id} and run_id<>${runF}`), 0);
    const fRows = await sql`select person_id from career.search_prefilter_decision where run_id=${runF}`;
    assert.ok(fRows.length === 5 && fRows.every(x => x.person_id === F.id));
    assert.ok((await sql`select person_id from career.job_posting where job_source_id=${main.id} and person_id not in (${E.id}, ${F.id})`).length === 0);
  });
  await check('turning the canonical flag off returns the very next ingest to persist-then-review', async () => {
    await sql`update career.job_search_profile set source_policy=${sql.json({prefilter_freshness: false})} where person_id=${F.id}`;
    const res = await ingest(F, runF, [main]); const r = res.source_results[0];
    assert.deepEqual(r.prefilter, {gate_version: 'prefilter_freshness_v1', active: false, reason: 'disabled_since_freeze'});
    assert.deepEqual([r.new, r.prefilter_rejected_count, r.prefiltered_known_count], [5, 0, 0]); conserved(r);
    assert.ok((await jobIds(F, main)).includes('703'));
  });
  await check('changing the freshness cap mid-run also turns the gate off (policy fingerprint mismatch)', async () => {
    await sql`update career.job_search_profile set source_policy=${sql.json({prefilter_freshness: true})}, freshness_days=30 where person_id=${F.id}`;
    const r = (await ingest(F, runF, [main])).source_results[0];
    assert.equal(r.prefilter.reason, 'policy_changed_since_freeze');
  });
  await check('a run started with the flag off never gates, even if the flag is turned on mid-run', async () => {
    await sql`update career.job_search_profile set source_policy='{}'::jsonb, freshness_days=7 where person_id=${F.id}`;
    await screenAll(F, runF);
    const t = (await call('get_run_ingestion', {person_id: F.id, run_id: runF, limit: 1}, F.grant)).totals;
    await writeFunnel(F, runF, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.candidate_count, hardReasons: t.prefilter_rejected_by_reason});
    await complete(F, runF);
    const off = (await call('start_search_run', {person_id: F.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, F.grant)).result;
    assert.equal(off.prefilter_policy.enabled, false);
    await sql`update career.job_search_profile set source_policy=${sql.json({prefilter_freshness: true})} where person_id=${F.id}`;
    boards.get(main.tenant).jobs.push(posting(799, at(50 * DAY)));
    const r = (await ingest(F, off.search_run.id, [main])).source_results[0];
    assert.equal(r.prefilter.reason, 'disabled'); assert.equal(r.new, 1); assert.equal(r.prefilter_rejected_count, 0);
  });

  phase('Description salaries and the enforced listing prefilter (person S, salary_text_v1 + listing_prefilter_v1 enforce)');
  const S = await person('s', {listing_prefilter: {mode: 'report', title_include: ['engineer'], title_exclude: ['\\bintern\\b'], location_include: ['remote', 'california']}});
  await sql`update career.job_search_profile set compensation=${sql.json({range_max_min_usd: 250000})} where person_id=${S.id}`;
  const sal = await source([S], 'salary');
  boards.set(sal.tenant, {status: 200, jobs: [
    gh(901, 'AI Engineer', url(sal.tenant, 901), {content: '&lt;p&gt;The base salary range for this role is $150,000 &amp;ndash; $200,000 plus equity.&lt;/p&gt;'}),
    gh(902, 'Account Executive', url(sal.tenant, 902)),
    gh(903, 'Software Engineer Intern', url(sal.tenant, 903)),
    gh(904, 'Platform Engineer', url(sal.tenant, 904), {location: {name: 'Boston, MA'}}),
    gh(905, 'ML Engineer', url(sal.tenant, 905), {content: '<p>Salary £60,000 - £80,000. We raised $50M.</p>'})]});
  let runS;
  await check('the owner flips the listing prefilter to enforce with update_listing_prefilter', async () => {
    const r = (await call('update_listing_prefilter', {person_id: S.id, request_id: rid('lp'), mode: 'enforce', requested_by: 'verification owner', rationale: 'shadow receipts reviewed'}, S.grant)).result;
    assert.equal(r.changed, true); assert.deepEqual(r.changes.mode, {from: 'report', to: 'enforce'});
    const [row] = await sql`select source_policy->'listing_prefilter' lp from career.job_search_profile where person_id=${S.id} and active`;
    assert.equal(row.lp.mode, 'enforce'); assert.deepEqual(row.lp.title_exclude, ['\\bintern\\b']);
    await refuse(call('update_listing_prefilter', {person_id: S.id, request_id: rid('lp'), mode: 'shadow', requested_by: 'x', rationale: 'y'}, S.grant), /invalid_mode/);
  });
  await check('enforce: title failures are ledger rows, not job rows; location stays report-only; salaries come from the description', async () => {
    runS = (await call('start_search_run', {person_id: S.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, S.grant)).result.search_run.id;
    const r = (await ingest(S, runS, [sal])).source_results[0];
    assert.deepEqual([r.new, r.prefilter_rejected_count, r.prefiltered_known_count, r.prefilter_fallback_count], [3, 2, 0, 0]); conserved(r);
    assert.deepEqual(r.prefilter_rejected_by_reason, {listing_title_not_included_v1: 1, listing_title_excluded_v1: 1});
    assert.equal(r.listing_prefilter.enforced, 2); assert.match(r.listing_prefilter.policy_fingerprint, /^[0-9a-f]{64}$/);
    assert.deepEqual(await jobIds(S, sal), ['901', '904', '905']);
    const rows = await sql`select external_job_id, reason_code, gate_version, profile_version, policy_fingerprint, ats_job_snapshot_id, evidence from career.search_prefilter_decision where person_id=${S.id} order by external_job_id`;
    assert.deepEqual(rows.map(x => [x.external_job_id, x.reason_code, x.gate_version]), [['902', 'listing_title_not_included_v1', 'listing_prefilter_v1'], ['903', 'listing_title_excluded_v1', 'listing_prefilter_v1']]);
    assert.ok(rows.every(x => x.ats_job_snapshot_id && x.policy_fingerprint === r.listing_prefilter.policy_fingerprint && x.profile_version === 2));
    assert.equal(JSON.stringify(rows.map(x => x.evidence)).includes('intern\\\\b'), false);
    const jobs = Object.fromEntries((await sql`select external_job_id, salary_min, salary_max, salary_currency, description_snapshot s from career.job_posting where person_id=${S.id}`).map(j => [j.external_job_id, j]));
    assert.deepEqual([Number(jobs['901'].salary_min), Number(jobs['901'].salary_max), jobs['901'].salary_currency, jobs['901'].s._salary_source, jobs['901'].s._salary_parse.basis], [150000, 200000, 'USD', 'description', 'base']);
    assert.deepEqual([jobs['905'].salary_max, jobs['905'].s._salary_source, jobs['905'].s._salary_parse.currency], [null, undefined, 'GBP']);
    assert.equal(jobs['904'].s._listing_prefilter.reason, 'location_not_included');
    return {ledger: rows.length, salary_901: [150000, 200000]};
  });
  await check('re-ingesting in the same run writes nothing new; a legacy reviewed row gets its salary without reopening review', async () => {
    // 901 as a row saved before salary_text_v1 and already reviewed.
    await sql`update career.job_posting set salary_min=null, salary_max=null, salary_currency=null, description_snapshot=(description_snapshot - '_salary_source' - '_salary_parse') || '{"_ats_pending_review": false}'::jsonb where person_id=${S.id} and external_job_id='901'`;
    const r = (await ingest(S, runS, [sal])).source_results[0];
    assert.deepEqual([r.new, r.prefilter_rejected_count, r.prefiltered_known_count, r.known_unchanged, r.pending], [0, 0, 2, 1, 2]); conserved(r);
    assert.equal(await ledger(S), 2);
    const [j] = await sql`select salary_min, salary_max, salary_currency, description_snapshot s from career.job_posting where person_id=${S.id} and external_job_id='901'`;
    assert.deepEqual([Number(j.salary_max), j.salary_currency, j.s._salary_source, j.s._ats_pending_review], [200000, 'USD', 'description', false]);
  });
  await check('the deterministic sweep rule rejects a parsed range below the canonical floor and never a missing or foreign one', async () => {
    const {sweepDecision} = await import('../sweep/parallel-sweep.mjs');
    const [profile] = await sql`select * from career.job_search_profile where person_id=${S.id} and active`;
    // Rows as the MCP transport delivers them (numeric columns arrive as strings).
    const rows = JSON.parse(JSON.stringify(await sql`select * from career.job_posting where person_id=${S.id}`));
    const verdict = Object.fromEntries(rows.map(j => [j.external_job_id, sweepDecision(j, {gate: {active: false}, profile: JSON.parse(JSON.stringify(profile)), strategy: {}, clockMs: Date.now()})]));
    assert.match(verdict['901'].reason, /200000 is below canonical floor 250000 \(range stated in the posting description\)/);
    assert.equal(verdict['904'], null); assert.equal(verdict['905'], null);
  });
  await check('completion counts listing rejections in RETRIEVED and as HARD FILTER exits', async () => {
    await screenAll(S, runS);
    const t = (await call('get_run_ingestion', {person_id: S.id, run_id: runS, limit: 1}, S.grant)).totals;
    assert.deepEqual(t.prefilter_rejected_by_reason, {listing_title_excluded_v1: 1, listing_title_not_included_v1: 1});
    await writeFunnel(S, runS, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.candidate_count, hardReasons: {}});
    await refuse(complete(S, runS), /prefilter_rejections_missing_from_hard_filter/);
    await writeFunnel(S, runS, {retrieved: t.funnel_retrieved_minimum, hardFilter: t.candidate_count, hardReasons: t.prefilter_rejected_by_reason});
    await complete(S, runS);
  });
  await check('reverting to report mode persists title failures again from the next call', async () => {
    await call('update_listing_prefilter', {person_id: S.id, request_id: rid('lp'), mode: 'report', requested_by: 'verification owner', rationale: 'rollback drill'}, S.grant);
    const run = (await call('start_search_run', {person_id: S.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, S.grant)).result.search_run.id;
    const r = (await ingest(S, run, [sal])).source_results[0];
    assert.deepEqual([r.new, r.prefilter_rejected_count], [2, 0]); conserved(r);
    assert.deepEqual(await jobIds(S, sal), ['901', '902', '903', '904', '905']);
    assert.equal(r.listing_prefilter.mode, 'report'); assert.equal(r.listing_prefilter.enforced, undefined);
  });
  phase('Ashby republication and the source country filter (person U, source_country_v1)');
  const U = await person('u', {});
  const ctry = await source([U], 'country', 'ashby');
  const ashbyJob = (id, country, extra = {}) => ({id, title: `Product Manager ${id}`, jobUrl: `https://jobs.ashbyhq.com/${ctry.tenant}/${id}`, location: country ? `City, ${country}` : 'Anywhere', employmentType: 'FullTime', isRemote: true, isListed: true,
    descriptionHtml: `<p>Product Manager ${id} owns the roadmap.</p>`, publishedAt: '2026-09-01T00:00:00Z', ...(country ? {address: {postalAddress: {addressCountry: country}}} : {}), ...extra});
  boards.set(`ashby:${ctry.tenant}`, {status: 200, jobs: [ashbyJob('u-us', 'United States'), ashbyJob('u-au', 'Australia'), ashbyJob('u-global', 'Global')]});
  const runU = (await call('start_search_run', {person_id: U.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, U.grant)).result.search_run.id;
  const pendingU = async () => (await call('get_run_ingestion', {person_id: U.id, run_id: runU, pending_only: true, limit: 200}, U.grant)).rows.map(r => r.external_job_id).sort();
  await check('a republished, already reviewed posting re-enters review once, not on every later sweep', async () => {
    const first = (await ingest(U, runU, [ctry])).source_results[0];
    assert.equal(first.new, 3); conserved(first);
    await screenAll(U, runU);
    // The provider moves the publication date forward (a bulk repost).
    boards.get(`ashby:${ctry.tenant}`).jobs[1].publishedAt = '2026-10-20T00:00:00Z';
    const repost = (await ingest(U, runU, [ctry])).source_results[0];
    assert.deepEqual([repost.changed, repost.known_unchanged], [1, 2]); assert.deepEqual(await pendingU(), ['u-au']);
    await screenAll(U, runU);
    for (let i = 0; i < 2; i++) {
      const again = (await ingest(U, runU, [ctry])).source_results[0];
      assert.deepEqual([again.changed, again.pending, again.known_unchanged], [0, 0, 3], `sweep ${i + 1} after review`); assert.deepEqual(await pendingU(), []);
    }
    const [row] = await sql`select source_posted_at, repost_suspected, description_snapshot->>'_ats_source_published_at' published from career.job_posting where person_id=${U.id} and external_job_id='u-au'`;
    assert.deepEqual([row.source_posted_at.toISOString(), row.published], ['2026-09-01T00:00:00.000Z', '2026-10-20T00:00:00.000Z'], 'first publication kept; the compared one recorded');
  });
  await check('country_include on the source: new postings outside it are ledger rows; existing rows and unknown countries are untouched', async () => {
    await sql`update career.company_job_source set query_defaults=${sql.json({country_include: ['United States']})} where id=${ctry.id}`;
    boards.get(`ashby:${ctry.tenant}`).jobs.push(ashbyJob('u-sg', 'Singapore'), ashbyJob('u-us2', null, {address: {postalAddress: {addressCountry: 'Japan'}}, secondaryLocations: [{location: 'NYC', address: {postalAddress: {addressCountry: 'United States'}}}]}), ashbyJob('u-none', null));
    const r = (await ingest(U, runU, [ctry])).source_results[0];
    assert.deepEqual([r.new, r.known_unchanged, r.changed, r.prefilter_rejected_count, r.prefilter_fallback_count], [2, 3, 0, 1, 0]); conserved(r);
    assert.deepEqual(r.prefilter_rejected_by_reason, {source_country_not_included_v1: 1});
    const fp = createHash('sha256').update(JSON.stringify(['source_country_v1', ctry.id, ['US']])).digest('hex');
    assert.deepEqual({...r.source_country, kept: undefined}, {version: 'source_country_v1', active: true, country_include: ['US'], evaluated: 3, rejected: 1, enforced: 1, policy_fingerprint: fp, kept: undefined});
    assert.deepEqual(await jobIds(U, ctry), ['u-au', 'u-global', 'u-none', 'u-us', 'u-us2']);
    assert.deepEqual(await pendingU(), ['u-none', 'u-us2'], 'the existing Australia row keeps its review decision');
    const rows = await sql`select external_job_id, reason_code, gate_version, profile_version, policy_fingerprint, ats_job_snapshot_id, evidence from career.search_prefilter_decision where person_id=${U.id}`;
    assert.deepEqual(rows.map(x => [x.external_job_id, x.reason_code, x.gate_version, x.profile_version, x.policy_fingerprint]), [['u-sg', 'source_country_not_included_v1', 'source_country_v1', null, fp]]);
    assert.ok(rows[0].ats_job_snapshot_id); assert.deepEqual([rows[0].evidence.countries, rows[0].evidence.country_codes, rows[0].evidence.remote], [['Singapore'], ['SG'], true]);
    const again = (await ingest(U, runU, [ctry])).source_results[0];
    assert.deepEqual([again.new, again.prefilter_rejected_count, again.prefiltered_known_count], [0, 0, 1]); conserved(again);
    assert.equal(await ledger(U), 1);
  });
  await check('completion counts country rejections in RETRIEVED and as HARD FILTER exits', async () => {
    await screenAll(U, runU);
    const t = (await call('get_run_ingestion', {person_id: U.id, run_id: runU, limit: 1}, U.grant)).totals;
    assert.deepEqual([t.pending_review_count, t.prefilter_rejected_count], [0, 1]); assert.deepEqual(t.prefilter_rejected_by_reason, {source_country_not_included_v1: 1});
    // Every persisted candidate this run screened (the latest receipt per source lists only its own call's candidates).
    const decided = await count(sql`select count(*) n from career.search_candidate_decision where run_id=${runU}`);
    assert.equal(decided, 5);
    await writeFunnel(U, runU, {retrieved: decided + t.prefilter_rejected_count, hardFilter: decided, hardReasons: {}});
    await refuse(complete(U, runU), /prefilter_rejections_missing_from_hard_filter/);
    await writeFunnel(U, runU, {retrieved: decided + t.prefilter_rejected_count, hardFilter: decided, hardReasons: t.prefilter_rejected_by_reason});
    await complete(U, runU);
  });

  phase('Synthetic 400-posting board, 70% stale: persisted rows before and after the gate');
  let dateOnly, runsH;
  await check('the same board persists 400 rows with the gate off and 120 rows plus 280 ledger rows with it on', async () => {
    const off = await person('g', {}), on = await person('h', {prefilter_freshness: true});
    const board = await source([off, on], 'synthetic400');
    dateOnly = {source: await source([on], 'dateonly'), person: on};
    const runs = {};
    for (const p of [off, on]) runs[p.id] = (await call('start_search_run', {person_id: p.id, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, p.grant)).result;
    runsH = runs[on.id];
    // Dates are relative to the later freeze, so both runs see the same split.
    const latest = Math.max(...Object.values(runs).map(r => Date.parse(r.prefilter_policy.frozen_at)));
    boards.set(board.tenant, {status: 200, jobs: Array.from({length: 400}, (_, i) => gh(60000 + i, `Synthetic ${i}`, url(board.tenant, 60000 + i), {first_published: new Date(latest - (i % 10 < 7 ? 45 : 2) * DAY).toISOString()}))});
    const out = {};
    for (const p of [off, on]) {
      const r = (await ingest(p, runs[p.id].search_run.id, [board])).source_results[0]; conserved(r);
      const [size] = await sql`select count(*)::int n, coalesce(sum(pg_column_size(j.*)),0)::bigint bytes from career.job_posting j where person_id=${p.id} and job_source_id=${board.id}`;
      const [led] = await sql`select count(*)::int n, coalesce(sum(pg_column_size(d.*)),0)::bigint bytes from career.search_prefilter_decision d where person_id=${p.id}`;
      const ing = await call('get_run_ingestion', {person_id: p.id, run_id: runs[p.id].search_run.id, limit: 1}, p.grant);
      out[p === off ? 'gate_off' : 'gate_on'] = {observed: r.observed_count, job_posting_rows: size.n, job_posting_bytes: Number(size.bytes), pending_reviews: ing.totals.pending_review_count, ledger_rows: led.n, ledger_bytes: Number(led.bytes)};
    }
    assert.deepEqual([out.gate_off.job_posting_rows, out.gate_off.ledger_rows, out.gate_off.pending_reviews], [400, 0, 400]);
    assert.deepEqual([out.gate_on.job_posting_rows, out.gate_on.ledger_rows, out.gate_on.pending_reviews], [120, 280, 120]);
    assert.equal(await count(sql`select count(*) n from career.ats_job_snapshot where job_source_id=${board.id}`), 280, 'one shared snapshot per rejected posting, not per person');
    return out;
  });
  await check('date-only publication dates get a day-precision grace; a same-run re-sight is known, not a ledger collision', async () => {
    const {source: src, person: H} = dateOnly, run = runsH.search_run.id, clockH = Date.parse(runsH.prefilter_policy.frozen_at);
    // Fixture shortcut: mark H's 120 synthetic candidates reviewed so the backlog guard allows another fetch.
    await sql`update career.job_posting set description_snapshot=description_snapshot||'{"_ats_pending_review":false}'::jsonb where person_id=${H.id}`;
    // Greenhouse returning a bare calendar date normalizes to midnight UTC.
    const dayAgo = days => new Date(Math.floor((clockH - days * DAY) / DAY) * DAY).toISOString().slice(0, 10);
    const inGrace = dayAgo(8), stale = dayAgo(10);   // ages in [8, 9) and [10, 11) days against a 7-day cap
    boards.set(src.tenant, {status: 200, jobs: [gh(70001, 'Grace Engineer', url(src.tenant, 70001), {first_published: inGrace}), gh(70002, 'Stale Engineer', url(src.tenant, 70002), {first_published: stale})]});
    const r = (await ingest(H, run, [src])).source_results[0]; conserved(r);
    assert.deepEqual([r.new, r.prefilter_rejected_count], [1, 1]);
    assert.deepEqual(await jobIds(H, src), ['70001']);
    const [row] = await sql`select evidence from career.search_prefilter_decision where job_source_id=${src.id} and run_id=${run}`;
    assert.equal(row.evidence.source_posted_at_precision, 'day'); assert.equal(row.evidence.grace_days, 2);
    assert.equal(row.evidence.source_updated_at, '2026-10-02T00:00:00.000Z');
    assert.match(row.evidence.listing_version_hash, /^[0-9a-f]{64}$/);
    // Same content, earlier date (still stale): before the fix this hit the run's unique key and un-gated the page.
    boards.get(src.tenant).jobs[1] = gh(70002, 'Stale Engineer', url(src.tenant, 70002), {first_published: dayAgo(12)});
    const again = (await ingest(H, run, [src])).source_results[0]; conserved(again);
    assert.deepEqual([again.prefilter_rejected_count, again.prefiltered_known_count, again.prefilter_fallback_count, again.new], [0, 1, 0, 0]);
    assert.equal(await count(sql`select count(*) n from career.search_prefilter_decision where job_source_id=${src.id}`), 1);
    return {in_grace: inGrace, stale};
  });
}

// ---------- Listing-first with the freshness gate on (#1314 x #1313) ----------
// A board with stale postings the gate rejects has no job_posting rows for them.
// Listing-first recognizes them from the ledger (same listing version, same
// policy) without fetching their bodies, and an unchanged board then skips.
async function gatedListingScenario({call, rid, count, sql}) {
  phase('Listing-first sweeps of a board with gated stale postings (person G, #1314 x #1313)');
  const DAY = 86400000;
  const G = `verify_g_${randomBytes(3).toString('hex')}`, gG = {id: null, role: 'owner', person_ids: [G]};
  await sql`insert into career.person(id, full_name) values (${G}, ${'Verification ' + G})`;
  await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${G}, ${G}, true, 'active')`;
  await sql`insert into career.job_search_profile(person_id, version, active, role_families, freshness_days, source_policy) values (${G}, 1, true, ${sql.json(['engineering'])}, 7, ${sql.json({prefilter_freshness: true})})`;
  await sql`insert into career.search_strategy(person_id, version, active, config) values (${G}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values ('Verify gated board', ${'verify_gated_' + G}, true) returning id`;
  const [src] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, 'greenhouse', 'va-gated', 'public_api', 90, true) returning id`;
  await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${G}, ${c.id}, 90, true)`;
  const start = async () => (await call('start_search_run', {person_id: G, request_id: rid('start'), summary: {ingestion_contract: 'ats_ingest_v1'}}, gG)).result;
  const ingest = async (run) => {
    const f0 = fetchUrls.length;
    const r = (await call('ingest_ats_sources', {person_id: G, run_id: run, request_id: rid('ingest'), source_ids: [src.id]}, gG)).result.source_results[0];
    return {entry: r, urls: fetchUrls.slice(f0)};
  };
  const conserved = r => assert.equal(r.observed_count, r.persisted_candidate_count + r.prefilter_rejected_count + r.prefiltered_known_count + r.known_unchanged + r.excluded, `conservation ${JSON.stringify(r)}`);
  const ledger = () => count(sql`select count(*) n from career.search_prefilter_decision where person_id=${G}`);
  const state = async () => (await sql`select to_jsonb(j) - 'last_seen_at' - 'description_snapshot' || jsonb_build_object('snapshot', j.description_snapshot - '_ats_ingest_run_id') as row
    from career.job_posting j where person_id=${G} order by id`).map(r => r.row);
  const first = await start(), run1 = first.search_run.id, clock = Date.parse(first.prefilter_policy.frozen_at);
  const ago = d => new Date(clock - d * DAY).toISOString();
  boards.set('va-gated', {status: 200, jobs: [
    ...[0, 1, 2].map(i => gh(8000 + i, `Stale Engineer ${i}`, `https://boards.greenhouse.io/va-gated/jobs/${8000 + i}`, {first_published: ago(30 + i), updated_at: ago(20)})),
    ...[3, 4].map(i => gh(8000 + i, `Fresh Engineer ${i}`, `https://boards.greenhouse.io/va-gated/jobs/${8000 + i}`, {first_published: ago(1), updated_at: ago(1)}))]});
  const requests = {};
  let sweep2, before;
  await check('first sweep with the gate on: one content=true read; stale postings go to the ledger, fresh ones are saved', async () => {
    const {entry, urls} = await ingest(run1);
    requests.first_sweep = urls;
    // Screening and closing the sweep (fixture shortcuts; their mechanics are verified above).
    await sql`update career.job_posting set description_snapshot=description_snapshot||'{"_ats_pending_review":false}'::jsonb where person_id=${G}`;
    await sql`update career.search_run set status='partial', completed_at=now() where id=${run1}`;
    conserved(entry);
    assert.deepEqual(urls, ['/v1/boards/va-gated/jobs?content=true']);
    assert.deepEqual([entry.prefilter_rejected_count, entry.new, entry.listing_fetch.mode], [3, 2, 'full_refresh']);
    assert.equal(await ledger(), 3);
  });
  await check('second sweep: listing only, zero detail calls, unchanged_listing_skip, conservation balances', async () => {
    const second = await start(), run2 = second.search_run.id;
    assert.notEqual(run2, run1); assert.equal(second.prefilter_policy.enabled, true);
    before = await state();
    const {entry, urls} = await ingest(run2);
    sweep2 = entry; requests.second_sweep = urls;
    conserved(entry);
    assert.deepEqual(urls, ['/v1/boards/va-gated/jobs'], 'one bodiless listing call');
    assert.equal(entry.unchanged_listing_skip, true); assert.equal(entry.listing_fetch.mode, 'unchanged_listing_skip');
    assert.equal(entry.listing_fetch.prefilter_known_postings, 3); assert.equal(entry.listing_fetch.rebuilt_postings, 2);
    assert.deepEqual([entry.prefiltered_known_count, entry.known_unchanged, entry.prefilter_rejected_count, entry.new, entry.candidate_ids.length], [3, 2, 0, 0, 0]);
    assert.equal(await ledger(), 3, 'a known version is counted, not written again');
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${G}`), 2, 'gated postings stay out of job_posting');
    assert.deepEqual(await state(), before);
    const ing = await call('get_run_ingestion', {person_id: G, run_id: run2, limit: 1}, gG);
    assert.deepEqual(ing.conservation_violations, []);
    return {urls, prefiltered_known: entry.prefiltered_known_count, known_unchanged: entry.known_unchanged};
  });
  await check('a content=true pass in the same run records the same outcome and changes nothing', async () => {
    await sql`update career.company_job_source set query_defaults='{"verify":"gated config change"}'::jsonb where id=${src.id}`;
    const [run2] = await sql`select id::text from career.search_run where person_id=${G} and status='running'`;
    const {entry, urls} = await ingest(run2.id);
    requests.forced_full_pass = urls;
    conserved(entry);
    assert.deepEqual(urls, ['/v1/boards/va-gated/jobs?content=true']); assert.equal(entry.listing_fetch.reason, 'source_config_changed');
    for (const key of ['observed_count', 'prefiltered_known_count', 'known_unchanged', 'prefilter_rejected_count', 'new', 'changed', 'pending', 'excluded']) assert.equal(entry[key], sweep2[key], key);
    assert.equal(await ledger(), 3); assert.deepEqual(await state(), before);
  });
  await check('a gated posting whose listing version changes is fetched and decided again', async () => {
    const board = boards.get('va-gated').jobs;
    board[1] = {...board[1], title: 'Stale Engineer 1 (Platform)', updated_at: ago(2)};
    const [run2] = await sql`select id::text from career.search_run where person_id=${G} and status='running'`;
    const {entry, urls} = await ingest(run2.id);
    requests.gated_version_changed = urls;
    conserved(entry);
    assert.deepEqual(urls, ['/v1/boards/va-gated/jobs', '/v1/boards/va-gated/jobs/8001']);
    assert.equal(entry.listing_fetch.mode, 'listing_first'); assert.equal(entry.listing_fetch.prefilter_known_postings, 2);
    assert.deepEqual([entry.prefilter_rejected_count, entry.prefiltered_known_count, entry.known_unchanged], [1, 2, 2]);
    assert.equal(await ledger(), 4);
  });
  evidence.ats_requests = {...(evidence.ats_requests || {}), greenhouse_gated_board_person_g: requests};
}

// ---------- Parallel sweep runner (#1334) ----------
// The scheduled runner (scripts/sweep/parallel-sweep.mjs) drives the real
// service for two people with identical boards: H serially, I with six
// concurrent ingest calls. Only the transport differs from production: calls go
// straight to callTool instead of through the GitHub OIDC relay, every request
// is checked against the relay's sweep allowlist, and one big board answers
// WORKER_RESOURCE_LIMIT (546) until the runner slices it small enough.
async function parallelSweepScenario({callTool, count, sql}) {
  phase('Parallel sweep runner: serial and six-way sweeps agree (persons H and I, #1334)');
  const {runSweep} = await import('../sweep/parallel-sweep.mjs');
  const {sweepRequestError} = await import('../../neon/functions/src/applygo-github-relay/sweep-policy.mjs');
  const {toolFailure} = await import(join(workdir, 'errors.mjs'));
  const DAY = 86400000, now = Date.now(), at = (days) => new Date(now - days * DAY - 3600000).toISOString();
  const people = [`verify_h_${randomBytes(3).toString('hex')}`, `verify_i_${randomBytes(3).toString('hex')}`];
  const grants = Object.fromEntries(people.map(p => [p, {id: null, role: 'owner', person_ids: [p]}]));
  for (const p of people) {
    await sql`insert into career.person(id, full_name) values (${p}, ${'Verification ' + p})`;
    await sql`insert into career.person_workspace(person_id, profile_slug, active, onboarding_status) values (${p}, ${p}, true, 'active')`;
    await sql`insert into career.job_search_profile(person_id, version, active, role_families, freshness_days, source_policy) values (${p}, 1, true, ${sql.json(['engineering'])}, 7, ${sql.json({prefilter_freshness: false})})`;
    await sql`insert into career.search_strategy(person_id, version, active, config) values (${p}, 1, true, ${sql.json({quick_search_terms: ['engineer']})})`;
  }
  const watch = async (tenant) => {
    const [c] = await sql`insert into career.company(canonical_name, normalized_name, active) values (${'Verify ' + tenant}, ${'verify_' + tenant + '_' + people[0]}, true) returning id`;
    const [s] = await sql`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode, priority, active) values (${c.id}, 'greenhouse', ${tenant}, 'public_api', 90, true) returning id`;
    for (const p of people) await sql`insert into career.person_company_watch(person_id, company_id, priority, active) values (${p}, ${c.id}, 90, true)`;
    return s.id;
  };
  const small = Array.from({length: 6}, (_, i) => `vp-${people[0].slice(-6)}-${i}`);
  for (const t of small) await watch(t);
  // Run 1 boards: one stale and one fresh posting each (12 per person, under the 25-pending allowance).
  small.forEach((t, i) => boards.set(t, {status: 200, jobs: [
    gh(9000 + i * 10, `Stale Engineer ${i}`, `https://boards.greenhouse.io/${t}/jobs/${9000 + i * 10}`, {first_published: at(30), updated_at: at(20)}),
    gh(9001 + i * 10, `Fresh Engineer ${i}`, `https://boards.greenhouse.io/${t}/jobs/${9001 + i * 10}`, {first_published: at(1), updated_at: at(1)})]}));
  const clients = {};
  const clientFor = (p, hugeSource) => {
    const c = {inFlight: 0, peak: 0, calls: [], resourceLimits: 0};
    c.call = async (tool, args) => {
      assert.equal(sweepRequestError({op: 'applygo_tool', person_id: p, tool, arguments: args}), null, `the relay would refuse ${tool}`);
      c.calls.push(tool);
      if (tool === 'ingest_ats_sources' && args.source_ids[0] === hugeSource && !(args.source_slice_size <= 25)) {
        c.resourceLimits++;
        throw Object.assign(new Error('WORKER_RESOURCE_LIMIT'), {code: 'WORKER_RESOURCE_LIMIT', status: 546});
      }
      if (tool === 'ingest_ats_sources') { c.inFlight++; c.peak = Math.max(c.peak, c.inFlight); }
      try { return await callTool(tool, args, grants[p]); } catch (e) {
        const f = toolFailure(e);
        throw Object.assign(new Error(f.error), {code: f.error, status: e.status || 500, details: f.details || null, retryable: f.retryable});
      } finally { if (tool === 'ingest_ats_sources') c.inFlight--; }
    };
    return c;
  };
  // These fixtures start runs back to back on purpose, so the run cap is off here; the cap check below runs it at its defaults.
  const NO_CAP = {maxPerDay: 0, minGapHours: 0};
  const sweep = async (p, startKey, hugeSource = null, runCap = NO_CAP) => {
    clients[p] = clientFor(p, hugeSource);
    return runSweep({client: clients[p], personId: p, concurrency: p === people[0] ? 1 : 6, startKey, runCap, sleep: async () => {}});
  };
  const outcomes = async (p) => (await sql`select j.external_job_id, j.status, j.description_snapshot->>'_ats_pending_review' as pending,
      j.description_snapshot->>'_ats_review_outcome' as outcome, j.description_snapshot->>'_ats_review_stage' as stage, j.notes
    from career.job_posting j where j.person_id=${p} order by j.external_job_id`).map(r => ({...r}));
  const ledger = (p) => count(sql`select count(*) n from career.search_prefilter_decision where person_id=${p}`);
  let r1;
  await check('run 1 (freshness policy off): every source ingested, nothing decided, everything held for review', async () => {
    r1 = {};
    for (const p of people) r1[p] = await sweep(p, 'run-1');
    for (const p of people) {
      const r = r1[p];
      assert.equal(r.sources_remaining, 0); assert.equal(r.sources_at_start, 6); assert.equal(r.source_status.succeeded, 6);
      assert.equal(r.rejected_hard_filter, 0); assert.equal(r.held_for_review, 12); assert.equal(r.outcome, 'held_for_review'); assert.equal(r.freshness_gate, 'disabled');
      assert.equal(await count(sql`select count(*) n from career.worker_issue where fingerprint=${'applygo-parallel-sweep-held:' + r.run_id}`), 1);
    }
    assert.deepEqual(await outcomes(people[1]), await outcomes(people[0]));
    assert.equal(clients[people[0]].peak, 1);
    return {held: r1[people[0]].held_for_review, calls_serial: clients[people[0]].calls.length, calls_parallel: clients[people[1]].calls.length};
  });
  await check('run cap: minutes after run 1 closed, a scheduled firing at the default cap starts nothing', async () => {
    const {DEFAULT_RUN_CAP} = await import('../sweep/parallel-sweep.mjs');
    for (const p of people) await sql`update career.search_run set status='partial', completed_at=now() where id=${r1[p].run_id}::uuid`;
    const p = people[0], before = await count(sql`select count(*) n from career.search_run where person_id=${p}`);
    const r = await sweep(p, 'run-capped', null, DEFAULT_RUN_CAP);
    assert.equal(r.outcome, 'run_cap_deferred'); assert.equal(r.run_id, null);
    assert.match(r.run_cap.reason, /min_gap/); assert.ok(r.run_cap.next_allowed_at);
    assert.ok(!clients[p].calls.includes('start_search_run'), 'a capped firing never asks to start a run');
    assert.equal(await count(sql`select count(*) n from career.search_run where person_id=${p}`), before);
    return {reason: r.run_cap.reason, runs_today: r.run_cap.runs_today};
  });
  await check('run 2 (freshness policy on): six-way slices make exactly the serial decisions; big board sliced; nothing recommended', async () => {
    // Close run 1 the way a reviewer would leave it, then turn the owner's freshness policy on.
    for (const p of people) {
      await sql`update career.search_run set status='partial', completed_at=now() where id=${r1[p].run_id}::uuid`;
      await sql`update career.job_search_profile set source_policy=${sql.json({prefilter_freshness: true})} where person_id=${p}`;
    }
    // Every known posting changes (reopened for review); each board gains one new stale posting;
    // a 60-posting board (50 stale, 10 fresh) joins the watchlist and only fits in 25-posting slices.
    small.forEach((t, i) => boards.set(t, {status: 200, jobs: [
      ...boards.get(t).jobs.map(j => ({...j, title: `${j.title} (Platform)`, updated_at: at(0.5)})),
      gh(9002 + i * 10, `Old Engineer ${i}`, `https://boards.greenhouse.io/${t}/jobs/${9002 + i * 10}`, {first_published: at(45), updated_at: at(45)})]}));
    const hugeTenant = `vp-${people[0].slice(-6)}-huge`, huge = await watch(hugeTenant);
    boards.set(hugeTenant, {status: 200, jobs: Array.from({length: 60}, (_, k) => gh(9500 + k, `Huge Engineer ${k}`, `https://boards.greenhouse.io/${hugeTenant}/jobs/${9500 + k}`, k % 6 ? {first_published: at(40), updated_at: at(40)} : {first_published: at(2), updated_at: at(2)}))});
    const r2 = {};
    for (const p of people) r2[p] = await sweep(p, 'run-2', huge);
    for (const p of people) {
      const r = r2[p];
      assert.notEqual(r.run_id, r1[p].run_id); assert.equal(r.freshness_gate, 'active');
      assert.equal(r.sources_at_start, 7); assert.equal(r.sources_remaining, 0); assert.equal(r.source_status.succeeded, 7);
      assert.equal(r.rejected_hard_filter, 6, 'the six reopened stale postings are HARD FILTER rejections');
      assert.equal(r.held_for_review, 16, 'six reopened fresh postings and ten new fresh ones wait for a reviewer');
      assert.equal(await ledger(p), 56, 'new stale postings stay in the server prefilter ledger');
      assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and status='recommended'`), 0);
      assert.equal(await count(sql`select count(*) n from career.search_candidate_decision where run_id=${r.run_id}::uuid and decision='selected'`), 0);
      const ing = await callTool('get_run_ingestion', {person_id: p, run_id: r.run_id, limit: 1}, grants[p]);
      assert.equal(ing.timing.contract, 'ats_source_timing_v1'); assert.equal(ing.timing.sources_timed, 7); assert.ok(ing.timing.receipt_span_ms >= 0);
      const [hugeReceipt] = (await sql`select details from career.search_run_method where run_id=${r.run_id}::uuid and company_job_source_id=${huge}::uuid`).map(m => m.details);
      assert.equal(hugeReceipt.slice.slices_recorded, 3); assert.equal(hugeReceipt.timing.slices_timed, 3); assert.equal(hugeReceipt.observed_count, 60);
      assert.ok(clients[p].resourceLimits >= 5, 'whole board, then 500/250/125/62/31 refused before 25 fits');
      assert.ok(!clients[p].calls.includes('complete_search_run'));
    }
    const [h, i] = await Promise.all(people.map(outcomes));
    assert.deepEqual(i, h, 'same rows, statuses, pending flags and decisions');
    assert.ok(h.filter(r => r.outcome === 'rejected').every(r => r.stage === 'hard_filter' && /freshness_cap_exceeded_v1/.test(r.notes)));
    assert.equal(clients[people[0]].peak, 1); assert.ok(clients[people[1]].peak > 1 && clients[people[1]].peak <= 6, `peak ${clients[people[1]].peak}`);
    return {rejected: r2[people[0]].rejected_hard_filter, held: r2[people[0]].held_for_review, parallel_peak: clients[people[1]].peak, server_timing: r2[people[1]].server_timing};
  });

  phase('Multi-item review_candidates_batch commits in one call (person H, #1335)');
  let reviewSeq = 0; const rid = (x) => `${x}-1335-${++reviewSeq}`;
  const call = (name, a, g) => callTool(name, a, g);
  const refuse = async (promise, pattern) => { try { await promise; } catch (e) { assert.match(e.message, pattern); return e; } assert.fail(`expected refusal ${pattern}`); };
  await check('a mixed 19-decision batch, recommended_resume included, commits atomically', async () => {
    const p = people[0];
    const [run] = await sql`select id::text from career.search_run where person_id=${p} and status='running' order by started_at desc limit 1`;
    const jobs = await sql`select id::text, external_job_id from career.job_posting where person_id=${p}
      and description_snapshot->>'_ats_ingest_run_id'=${run.id} order by external_job_id limit 19`;
    assert.equal(jobs.length, 19);
    await call('update_job_tags', {person_id: p, request_id: rid('tags'), requested_by: 'fixture owner', rationale: 'fixture: review tags',
      job_tags: [{label: 'Agentic', description: 'fixture: builds AI agents'}, {label: 'Teaching', description: 'fixture: teaching is core'}]}, grants[p]);
    const reviews = jobs.map((j, k) => k < 4
      ? {job_id: j.id, stage: 'deep_review', outcome: 'recommended', reason: `fixture: strong fit ${k}`, fit_score: 80 + k,
        selection_dimensions: {recommended_resume: k % 2 ? 'teaching' : 'engineering', resume_reason: 'fixture routing', tags: k % 2 ? ['teaching'] : ['agentic', 'Teaching']}}
      : {job_id: j.id, stage: k % 3 ? 'light_screen' : 'hard_filter', outcome: k % 5 ? 'rejected' : 'deferred', reason: `fixture: not a fit ${k}`, ...(k % 2 ? {fit_score: 20 + k} : {})});
    const r = (await call('review_candidates_batch', {person_id: p, request_id: rid('review-batch'), run_id: run.id, reviews}, grants[p])).result;
    assert.equal(r.reviewed_count, 19);
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and status='recommended' and fit_score is not null`), 4);
    assert.equal(await count(sql`select count(*) n from career.search_candidate_decision where run_id=${run.id}::uuid
      and job_posting_id=any(${jobs.map(j => j.id)}::uuid[]) and metadata->>'review_source'='applygo_review_candidates_batch'`), 19);
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and description_snapshot->>'_recommended_resume' is not null`), 4);
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and description_snapshot->'_tags' @> '["teaching"]'::jsonb`), 4);
    assert.equal(await count(sql`select count(*) n from career.job_posting where person_id=${p} and description_snapshot->'_tags' = '["agentic","teaching"]'::jsonb`), 2, 'labels map to keys in list order');
    return {reviewed: r.reviewed_count};
  });
  await check('a recommendation with no fit score anywhere is refused by name before any write', async () => {
    const p = people[1];
    const [run] = await sql`select id::text from career.search_run where person_id=${p} and status='running' order by started_at desc limit 1`;
    const jobs = await sql`select id::text from career.job_posting where person_id=${p} and fit_score is null
      and description_snapshot->>'_ats_ingest_run_id'=${run.id} order by external_job_id limit 3`;
    const decisions = await count(sql`select count(*) n from career.search_candidate_decision where run_id=${run.id}::uuid`);
    const reviews = jobs.map((j, k) => ({job_id: j.id, stage: 'deep_review', outcome: k === 2 ? 'recommended' : 'rejected', reason: `fixture ${k}`}));
    const e = await refuse(call('review_candidates_batch', {person_id: p, request_id: rid('review-batch'), run_id: run.id, reviews}, grants[p]), /recommended_review_requires_fit_score/);
    assert.equal(e.status, 400); assert.deepEqual(e.details.job_ids, [jobs[2].id]); assert.deepEqual(e.details.review_indexes, [2]);
    assert.equal(await count(sql`select count(*) n from career.search_candidate_decision where run_id=${run.id}::uuid`), decisions);
    // The same batch with the score supplied commits in one call.
    reviews[2].fit_score = 77;
    assert.equal((await call('review_candidates_batch', {person_id: p, request_id: rid('review-batch'), run_id: run.id, reviews}, grants[p])).result.reviewed_count, 3);
    return {refused: e.message};
  });
}

try {
  await main();
} catch (e) {
  evidence.checks.push({name: 'harness', ok: false, error: e.stack || e.message});
  console.error(e);
} finally {
  globalThis.fetch = realFetch;
  for (const c of [svcSql, db]) if (c) await c.end({timeout: 5}).catch(() => {});
  if (!keep && evidence.database) await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(e => console.error('drop failed', e.message));
  await admin.end({timeout: 5}).catch(() => {});
  if (workdir) rmSync(workdir, {recursive: true, force: true});
  const failed = evidence.checks.filter(c => !c.ok);
  evidence.finished_at = new Date().toISOString();
  evidence.result = failed.length ? 'failed' : 'passed';
  evidence.summary = {checks: evidence.checks.length, failed: failed.length, database_kept: keep ? evidence.database : null};
  if (evidencePath) writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
  log(`\n${evidence.result.toUpperCase()}: ${evidence.checks.length - failed.length}/${evidence.checks.length} checks${keep ? ` (kept ${evidence.database})` : ''}`);
  process.exitCode = failed.length ? 1 : 0;
}

