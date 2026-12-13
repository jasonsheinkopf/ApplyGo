#!/usr/bin/env node
// Two-session hydration/apply interleaving check for identity recovery (#122).
//
// A transactional SQL regression cannot hold two sessions, so this builds a
// disposable database (all migrations + seeds), commits a small collapsed
// group, and drives a "hydration" session and an "apply" session through three
// bounded interleavings:
//   1. hydration commits a new source date between plan and apply
//      -> apply with the reviewed (old) hash is refused, nothing written;
//   2. hydration's update is in flight when apply starts
//      -> apply waits on the snapshot lock, then refuses the old hash;
//   3. apply holds its locks when hydration arrives
//      -> hydration waits (lock timeout), apply creates exactly the reviewed
//         values, hydration succeeds after apply commits.
//
// Usage: APPLYGO_VERIFY_DATABASE_URL=postgres://postgres@localhost:5432/postgres \
//          node scripts/verify/verify-identity-recovery-concurrency.mjs
// Local disposable servers only: the resolved driver host is checked before
// any connection is opened.

import {readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';

const root = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(import.meta.url);
let postgres;
try { postgres = require(process.env.APPLYGO_POSTGRES_MODULE || 'postgres'); } catch {
  console.error('The postgres client is required: npm install --no-save postgres@3.4.9 (or set APPLYGO_POSTGRES_MODULE).');
  process.exit(2);
}
postgres = postgres.default || postgres;
const baseUrl = process.env.APPLYGO_VERIFY_DATABASE_URL;
if (!baseUrl) { console.error('APPLYGO_VERIFY_DATABASE_URL is required (local disposable PostgreSQL).'); process.exit(2); }

// Check the host the driver will actually use (URL, PGHOST, defaults), not the URL text.
const isLocal = h => ['localhost', '127.0.0.1', '::1'].includes(h) || String(h).startsWith('/');
function client(url, opts = {}) {
  const c = postgres(url, {max: 1, onnotice: () => {}, ...opts});
  const hosts = [].concat(c.options.host || []);
  if (!hosts.length || !hosts.every(isLocal)) {
    console.error(`Refusing non-local database host(s): ${hosts.join(', ')}. This check creates and drops databases.`);
    process.exit(2);
  }
  return c;
}

const dbName = `applygo_recovery_${randomBytes(4).toString('hex')}`;
const admin = client(baseUrl);
const dbUrl = new URL(baseUrl); dbUrl.pathname = `/${dbName}`;
const results = [];
let setup, A, H;

async function waitForLockWait(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const [r] = await setup`select wait_event_type from pg_stat_activity where pid = ${pid}`;
    if (r?.wait_event_type === 'Lock') return true;
    await new Promise(res => setTimeout(res, 50));
  }
  return false;
}

async function main() {
  await admin.unsafe(`create database ${dbName}`);
  setup = client(dbUrl.toString());
  await setup.unsafe('create extension if not exists pgcrypto');
  const files = readdirSync(join(root, 'neon/migrations')).filter(f => f.endsWith('.sql')).sort().map(f => `neon/migrations/${f}`);
  for (const f of [...files, 'neon/seeds/seed.sql', 'neon/seeds/seed_playbooks.sql']) await setup.unsafe(readFileSync(join(root, f), 'utf8'));

  // Committed fixture: one collapsed CoreWeave-like group (J holds posting 3's content).
  const person = 'recovery_conc', base = 'https://cw.test/careers/job?gh_jid=';
  await setup`insert into career.person(id, full_name) values (${person}, 'Recovery concurrency')`;
  const [co] = await setup`insert into career.company(canonical_name, normalized_name) values ('CW Concurrency', 'cw_concurrency') returning id`;
  const [src] = await setup`insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode) values (${co.id}, 'greenhouse', 'cw-conc', 'official_page') returning id`;
  for (const n of [1, 2, 3])
    await setup`insert into career.ats_job_snapshot(job_source_id, company_id, provider_key, external_job_id, title, location, url, active, source_posted_at)
                values (${src.id}, ${co.id}, 'greenhouse', ${String(n)}, ${'Engineer ' + n}, 'NJ', ${base + n}, true, '2026-09-01T00:00:00Z')`;
  await setup`insert into career.job_posting(person_id, company, title, location, url, status, company_id, job_source_id, external_job_id, job_identity_key)
              values (${person}, 'CW Concurrency', 'Engineer 3', 'NJ', ${base + 1}, 'shadow_candidate', ${co.id}, ${src.id}, '1', md5('external|' || ${src.id}::text || '|1'))`;

  A = client(dbUrl.toString());
  H = client(dbUrl.toString());
  const plan = async () => (await A`select career.plan_identity_recovery(${person}, ${src.id}) as p`)[0].p;
  const counts = async () => (await setup`select (select count(*) from career.job_posting)::int as jobs, (select count(*) from career.identity_recovery_action)::int as actions`)[0];
  const hydrate = (c, date) => c`update career.ats_job_snapshot set source_posted_at = ${date}, last_seen_at = now() where job_source_id = ${src.id} and external_job_id = '2'`;
  const refused = async (p, label) => {
    await assert.rejects(p, e => /identity_recovery_plan_changed/.test(e.message), label);
  };
  const check = async (name, fn) => {
    try { await fn(); results.push({name, ok: true}); console.log(`  ok   ${name}`); }
    catch (e) { results.push({name, ok: false, error: e.message}); console.log(`  FAIL ${name}\n       ${e.message}`); }
  };

  await check('1. hydration commits between plan and apply: old hash refused, nothing written', async () => {
    const h1 = (await plan()).plan_hash, before = await counts();
    await hydrate(H, '2026-09-15T00:00:00Z');
    await refused(A`select career.apply_identity_recovery(${person}, ${src.id}, ${h1})`, 'old hash must be refused');
    assert.deepEqual(await counts(), before);
  });

  await check('2. hydration in flight when apply starts: apply waits on the snapshot lock, then refuses the old hash', async () => {
    const h1 = (await plan()).plan_hash, before = await counts();
    const [{pid}] = await A`select pg_backend_pid() as pid`;
    let applied;
    await H.begin(async tx => {
      await hydrate(tx, '2026-09-20T00:00:00Z');
      applied = A`select career.apply_identity_recovery(${person}, ${src.id}, ${h1})`.execute();
      assert.ok(await waitForLockWait(pid), 'apply must block behind the uncommitted hydration update');
    });
    await refused(applied, 'after hydration commits the reviewed hash no longer matches');
    assert.deepEqual(await counts(), before);
  });

  await check('3. apply holds its locks: hydration waits, apply creates exactly the reviewed values', async () => {
    const p = await plan(), h1 = p.plan_hash;
    const reviewed = p.actions.find(x => x.action === 'create_sibling' && x.external_job_id === '2').snapshot.source_posted_at;
    await A.begin(async tx => {
      await tx`select career.apply_identity_recovery(${person}, ${src.id}, ${h1})`;
      await assert.rejects(H.begin(async t => { await t`set local lock_timeout = '500ms'`; await hydrate(t, '2026-10-01T00:00:00Z'); }),
        e => e.code === '55P03', 'hydration must wait while apply holds the snapshot lock');
    });
    await hydrate(H, '2026-10-01T00:00:00Z');
    const [row] = await setup`select to_char(source_posted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') as d from career.job_posting
                              where person_id = ${person} and job_source_id = ${src.id} and external_job_id = '2'`;
    assert.equal(row.d, reviewed.slice(0, 19), 'the created posting carries the reviewed source date');
    const [snap] = await setup`select to_char(source_posted_at at time zone 'UTC', 'YYYY-MM-DD') as d from career.ats_job_snapshot where job_source_id = ${src.id} and external_job_id = '2'`;
    assert.equal(snap.d, '2026-10-01', 'hydration proceeds after apply commits');
  });
}

try { await main(); } catch (e) { results.push({name: 'harness', ok: false, error: e.stack || e.message}); console.error(e); }
finally {
  for (const c of [A, H, setup]) if (c) await c.end({timeout: 5}).catch(() => {});
  await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(e => console.error('drop failed', e.message));
  await admin.end({timeout: 5}).catch(() => {});
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${failed ? 'FAILED' : 'PASSED'}: ${results.length - failed}/${results.length} interleavings`);
  process.exitCode = failed ? 1 : 0;
}
