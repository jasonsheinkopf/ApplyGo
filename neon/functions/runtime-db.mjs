// Canonical ApplyGo database selection for the Neon Functions host.
//
// Every handler in src/ imports this module (../../runtime-db.mjs). The mode and connection
// come from the deployment's own environment:
//   APPLYGO_RUNTIME_MODE    'neon' (default) | 'frozen' (writer freeze: career calls answer 503)
//   APPLYGO_DATABASE_URL    connection to the canonical database (required)
//   APPLYGO_DATABASE_NAME   expected database name, default 'applygo_production'
// The Neon-injected DATABASE_URL is never used: it targets the branch's default database,
// which is not guaranteed to be the canonical one. Anything missing or unexpected fails
// closed with 503 before a query runs. A config-only redeploy changes the mode.
import postgres from 'postgres';

const DEFAULT_DATABASE = 'applygo_production';
const MODES = ['neon', 'frozen'];
const pools = new Map();
let state = null;
const unavailable = (message) => Object.assign(new Error(message), {status: 503});

export function resolveRuntime(env = process.env) {
  const mode = String(env.APPLYGO_RUNTIME_MODE || 'neon').trim();
  if (!MODES.includes(mode)) throw unavailable('applygo_runtime_misconfigured');
  const url = String(env.APPLYGO_DATABASE_URL || '').trim();
  const expected = String(env.APPLYGO_DATABASE_NAME || DEFAULT_DATABASE).trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw unavailable('applygo_runtime_misconfigured'); }
  let name = '';
  try { name = decodeURIComponent(parsed.pathname.replace(/^\//, '')); } catch { /* rejected below */ }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname.endsWith('.neon.tech') || !expected || name !== expected)
    throw unavailable('applygo_runtime_misconfigured');
  return {mode, url};
}

export async function refreshDatabase() {
  try {
    state = resolveRuntime();
  } catch (e) {
    state = null;
    throw e;
  }
  return state.mode;
}

export function database() {
  if (!state) throw unavailable('applygo_runtime_unavailable');
  if (state.mode === 'frozen') throw unavailable('applygo_maintenance');
  let pool = pools.get(state.url);
  if (!pool) {
    // Pooled Neon endpoint: no prepared statements; small pool per isolate (Neon runtime limits).
    pool = postgres(state.url, {prepare: false, max: 4, idle_timeout: 20, connect_timeout: 10, ssl: 'require'});
    pools.set(state.url, pool);
  }
  return pool;
}

export const backend = () => state?.mode ?? 'unknown';

// Drop-in replacement for a postgres.js client that always targets the canonical database.
export const sql = new Proxy(function () {}, {
  apply: (_target, _this, args) => database()(...args),
  get: (_target, property) => {
    const db = database(), value = db[property];
    return typeof value === 'function' ? value.bind(db) : value;
  },
});

// Named-argument RPC call with the `{data,error}` result shape (functions.test.mjs pins it).
export async function rpc(name, args = {}, options = {}) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name) || Object.keys(args).some(k => !/^p_[a-z0-9_]+$/.test(k))) return {data: null, error: {code: 'rpc_not_allowed'}};
  const keys = Object.keys(args);
  const values = keys.map(k => (options.json || []).includes(k) ? sql.json(args[k]) : args[k]);
  const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})`;
  try {
    if (options.set) return {data: await sql.unsafe(`select * from ${call}`, values), error: null};
    const [row] = await sql.unsafe(`select ${call} as data`, values);
    return {data: row?.data ?? null, error: null};
  } catch (e) {
    if (e?.status) throw e;
    return {data: null, error: {code: e?.code || 'rpc_failed', message: e?.message}};
  }
}
