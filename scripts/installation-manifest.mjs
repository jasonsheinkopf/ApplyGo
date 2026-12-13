import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MANIFEST_SCHEMA_VERSION = 1;
export const INSTALLATION_STEPS = Object.freeze([
  'neon_database',
  'supabase_functions_vault',
  'vercel_dashboard',
  'client_connections',
]);

const HEX_ID = /^[0-9a-f]{6}$/;
const STEP_STATES = new Set(['pending', 'succeeded', 'failed']);
const SECRET_REFERENCE = /^(vault|env|provider-secret):[a-z0-9][a-z0-9._/-]*$/i;

function freshSteps() {
  return Object.fromEntries(INSTALLATION_STEPS.map((key) => [
    key,
    { status: 'pending', attempts: 0, verified_at: null, error_code: null },
  ]));
}

export function generateInstallationId(random = randomBytes) {
  const value = random(3);
  if (!Buffer.isBuffer(value) && !(value instanceof Uint8Array)) {
    throw new TypeError('random source must return bytes');
  }
  if (value.length !== 3) throw new TypeError('random source must return exactly 3 bytes');
  return Buffer.from(value).toString('hex');
}

export function createManifest(installationId, now = () => new Date().toISOString()) {
  if (!HEX_ID.test(installationId)) throw new TypeError('installation id must be six lowercase hex characters');
  const createdAt = now();
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    installation_id: installationId,
    created_at: createdAt,
    updated_at: createdAt,
    desired: { vercel_project_name: `applygo-${installationId}` },
    resources: {
      neon: { project_ref: null, branch_ref: null, database_name: null },
      supabase: { project_ref: null },
      vercel: { project_ref: null, confirmed_url: null },
    },
    secret_refs: {},
    steps: freshSteps(),
  };
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new TypeError('manifest must be an object');
  if (manifest.schema_version !== MANIFEST_SCHEMA_VERSION) throw new TypeError('unsupported manifest schema');
  if (!HEX_ID.test(manifest.installation_id || '')) throw new TypeError('invalid installation id');
  if (manifest.desired?.vercel_project_name !== `applygo-${manifest.installation_id}`) {
    throw new TypeError('desired Vercel project name does not match installation id');
  }
  if (manifest.resources?.vercel?.confirmed_url && !/^https:\/\//.test(manifest.resources.vercel.confirmed_url)) {
    throw new TypeError('confirmed Vercel URL must use https');
  }
  if (!manifest.secret_refs || Object.values(manifest.secret_refs).some((value) => typeof value !== 'string' || !SECRET_REFERENCE.test(value))) {
    throw new TypeError('secret_refs must contain opaque reference names only');
  }
  for (const key of INSTALLATION_STEPS) {
    const step = manifest.steps?.[key];
    if (!step || !STEP_STATES.has(step.status) || !Number.isInteger(step.attempts) || step.attempts < 0) {
      throw new TypeError(`invalid setup step: ${key}`);
    }
    if (step.status === 'succeeded' && !step.verified_at) {
      throw new TypeError(`succeeded step lacks verification: ${key}`);
    }
  }
  return manifest;
}

export async function saveManifest(path, manifest) {
  validateManifest(manifest);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

export async function loadManifest(path) {
  const body = await readFile(path, 'utf8');
  return validateManifest(JSON.parse(body));
}

export async function loadOrCreateManifest({
  path,
  checkVercelProjectName,
  maxAttempts = 8,
  random = randomBytes,
  now = () => new Date().toISOString(),
}) {
  try {
    return { manifest: await loadManifest(path), reused: true, collision_attempts: 0 };
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (typeof checkVercelProjectName !== 'function') {
    throw new TypeError('checkVercelProjectName is required for a new manifest');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 64) {
    throw new TypeError('maxAttempts must be between 1 and 64');
  }

  let collisions = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const manifest = createManifest(generateInstallationId(random), now);
    const result = await checkVercelProjectName(manifest.desired.vercel_project_name);
    if (!result || typeof result.available !== 'boolean' || result.provider_checked !== true) {
      const error = new Error('Vercel availability was not confirmed by the provider');
      error.code = 'availability_unverified';
      throw error;
    }
    if (!result.available) {
      collisions += 1;
      continue;
    }
    await saveManifest(path, manifest);
    return { manifest, reused: false, collision_attempts: collisions };
  }
  const error = new Error(`No available Vercel project name after ${maxAttempts} provider-confirmed attempts`);
  error.code = 'installation_name_exhausted';
  error.state = 'blocked';
  error.attempts = maxAttempts;
  throw error;
}

export function recordStepResult(manifest, stepKey, {
  status,
  verified = false,
  errorCode = null,
  resourceRefs = {},
  secretRefs = {},
  now = () => new Date().toISOString(),
}) {
  validateManifest(manifest);
  if (!INSTALLATION_STEPS.includes(stepKey)) throw new TypeError('unknown setup step');
  if (!STEP_STATES.has(status) || status === 'pending') throw new TypeError('result status must be succeeded or failed');
  if (status === 'succeeded' && verified !== true) throw new TypeError('success requires verified readback');

  const next = structuredClone(manifest);
  next.steps[stepKey] = {
    status,
    attempts: manifest.steps[stepKey].attempts + 1,
    verified_at: status === 'succeeded' ? now() : null,
    error_code: status === 'failed' ? String(errorCode || 'unspecified_failure') : null,
  };
  for (const [provider, refs] of Object.entries(resourceRefs)) {
    if (!next.resources[provider] || !refs || typeof refs !== 'object') throw new TypeError('unknown resource provider');
    for (const [key, value] of Object.entries(refs)) {
      if (!(key in next.resources[provider]) || (value !== null && typeof value !== 'string')) {
        throw new TypeError('invalid resource reference');
      }
      next.resources[provider][key] = value;
    }
  }
  for (const [key, value] of Object.entries(secretRefs)) {
    if (typeof value !== 'string' || !SECRET_REFERENCE.test(value)) {
      throw new TypeError('secret reference must be an opaque name');
    }
    next.secret_refs[key] = value;
  }
  next.updated_at = now();
  return validateManifest(next);
}
