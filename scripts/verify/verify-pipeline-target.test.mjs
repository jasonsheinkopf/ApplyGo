import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const client = process.env.APPLYGO_POSTGRES_MODULE || require.resolve('postgres');
const harness = fileURLToPath(new URL('./verify-pipeline.mjs', import.meta.url));
const run = (url, host) => spawnSync(process.execPath, [harness], {
  encoding: 'utf8', timeout: 5000,
  env: {...process.env, PGHOST: host, APPLYGO_VERIFY_DATABASE_URL: url, APPLYGO_POSTGRES_MODULE: client},
});

test('socket-style URL cannot conceal a remote driver destination inherited from PGHOST', async () => {
  const url = 'postgres:///postgres?host=/tmp';
  const result = run(url, 'example.invalid');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Refusing non-local resolved database host/);
  assert.doesNotMatch(result.stdout, /Disposable database/);
});

test('multi-host PGHOST is refused if even one resolved destination is remote', () => {
  const result = run('postgres:///postgres?host=/tmp', 'localhost,example.invalid');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Refusing non-local resolved database host/);
  assert.doesNotMatch(result.stdout, /Disposable database/);
});

test('an explicit remote URL is refused before loading the database phase', () => {
  const result = run('postgres://example.invalid/postgres', 'localhost');
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Refusing non-local database host/);
  assert.doesNotMatch(result.stdout, /Disposable database/);
});
