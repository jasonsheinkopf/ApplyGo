import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createManifest,
  generateInstallationId,
  loadOrCreateManifest,
  recordStepResult,
  saveManifest,
} from './installation-manifest.mjs';

const sequenceRandom = (...hexValues) => {
  const values = [...hexValues];
  return () => Buffer.from(values.shift(), 'hex');
};

test('generates exactly six lowercase hexadecimal characters from cryptographic bytes', () => {
  assert.equal(generateInstallationId(() => Buffer.from([0x0a, 0xbc, 0xde])), '0abcde');
  assert.throws(() => generateInstallationId(() => Buffer.alloc(2)), /exactly 3 bytes/);
});

test('restart reuses the saved identity without checking availability or generating again', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'applygo-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'manifest.json');
  let availabilityChecks = 0;
  const first = await loadOrCreateManifest({
    path,
    random: sequenceRandom('a7c92f'),
    checkVercelProjectName: async (name) => {
      availabilityChecks += 1;
      assert.equal(name, 'applygo-a7c92f');
      return { available: true, provider_checked: true };
    },
  });
  const second = await loadOrCreateManifest({
    path,
    random: () => { throw new Error('must not generate on restart'); },
    checkVercelProjectName: async () => { throw new Error('must not recheck on restart'); },
  });
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.manifest.installation_id, 'a7c92f');
  assert.equal(availabilityChecks, 1);
});

test('provider-confirmed collisions retry within a bound and persist only the chosen identity', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'applygo-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'manifest.json');
  const names = [];
  const result = await loadOrCreateManifest({
    path,
    random: sequenceRandom('000001', '000002', '000003'),
    maxAttempts: 3,
    checkVercelProjectName: async (name) => {
      names.push(name);
      return { available: name.endsWith('000003'), provider_checked: true };
    },
  });
  assert.deepEqual(names, ['applygo-000001', 'applygo-000002', 'applygo-000003']);
  assert.equal(result.collision_attempts, 2);
  assert.equal(result.manifest.installation_id, '000003');
  assert.equal(JSON.parse(await readFile(path, 'utf8')).installation_id, '000003');
});

test('unverified availability fails closed and exhausted attempts report blocked state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'applygo-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(
    loadOrCreateManifest({
      path: join(directory, 'unverified.json'),
      random: sequenceRandom('000001'),
      checkVercelProjectName: async () => ({ available: true }),
    }),
    (error) => error.code === 'availability_unverified',
  );
  await assert.rejects(
    loadOrCreateManifest({
      path: join(directory, 'exhausted.json'),
      random: sequenceRandom('000001', '000002'),
      maxAttempts: 2,
      checkVercelProjectName: async () => ({ available: false, provider_checked: true }),
    }),
    (error) => error.code === 'installation_name_exhausted' && error.state === 'blocked' && error.attempts === 2,
  );
});

test('partial provisioning survives restart and success requires verified readback', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'applygo-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'manifest.json');
  const created = createManifest('a7c92f', () => '2026-10-10T00:00:00.000Z');
  const partial = recordStepResult(created, 'neon_database', {
    status: 'succeeded',
    verified: true,
    resourceRefs: { neon: { project_ref: 'project-ref', branch_ref: 'branch-ref', database_name: 'applygo' } },
    secretRefs: { neon_database_url: 'vault:applygo_runtime_database_url' },
    now: () => '2026-10-10T00:01:00.000Z',
  });
  const failed = recordStepResult(partial, 'vercel_dashboard', {
    status: 'failed',
    errorCode: 'provider_timeout',
    now: () => '2026-10-10T00:02:00.000Z',
  });
  await saveManifest(path, failed);
  const restarted = await loadOrCreateManifest({
    path,
    checkVercelProjectName: async () => { throw new Error('not called'); },
  });
  assert.equal(restarted.manifest.steps.neon_database.status, 'succeeded');
  assert.equal(restarted.manifest.steps.vercel_dashboard.status, 'failed');
  assert.equal(restarted.manifest.steps.vercel_dashboard.attempts, 1);
  assert.equal(restarted.manifest.resources.vercel.confirmed_url, null);
  assert.equal(restarted.manifest.secret_refs.neon_database_url, 'vault:applygo_runtime_database_url');
  assert.throws(
    () => recordStepResult(created, 'vercel_dashboard', { status: 'succeeded', verified: false }),
    /verified readback/,
  );
});

test('desired Vercel name stays distinct from provider-confirmed URL', () => {
  const manifest = createManifest('a7c92f');
  const completed = recordStepResult(manifest, 'vercel_dashboard', {
    status: 'succeeded',
    verified: true,
    resourceRefs: {
      vercel: {
        project_ref: 'project-ref',
        confirmed_url: 'https://applygo-a7c92f.example.invalid',
      },
    },
  });
  assert.equal(completed.desired.vercel_project_name, 'applygo-a7c92f');
  assert.equal(completed.resources.vercel.confirmed_url, 'https://applygo-a7c92f.example.invalid');
});
