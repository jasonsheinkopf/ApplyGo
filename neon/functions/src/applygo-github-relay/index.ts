import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.2.10'
import { SWEEP_AUDIENCE, SWEEP_PLAN_OP, isSweepToken, sweepClaimsError, sweepRequestError } from './sweep-policy.mjs'

const githubIssuer = 'https://token.actions.githubusercontent.com'
const githubJwks = createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'))
const audience = 'applygo-agent-control'
// The one GitHub repository whose workflows may call this relay. Set at deploy time from the
// deploying workflow's GitHub context (neon/functions/deploy.mjs); never hard-coded. When any
// value is missing the relay refuses every call (fail closed) and says which variable to set.
const IDENTITY_ENV = {
  repository: 'APPLYGO_GITHUB_REPOSITORY',
  repositoryId: 'APPLYGO_GITHUB_REPOSITORY_ID',
  owner: 'APPLYGO_GITHUB_OWNER',
  ownerId: 'APPLYGO_GITHUB_OWNER_ID',
} as const
type Expected = { repository: string, repositoryId: string, owner: string, ownerId: string, workflowRef: string }
const expectedIdentity = (): { expected: Expected | null, missing: string[] } => {
  const values = Object.fromEntries(
    Object.entries(IDENTITY_ENV).map(([key, name]) => [key, (Deno.env.get(name) || '').trim()]),
  ) as Record<keyof typeof IDENTITY_ENV, string>
  const missing = Object.entries(IDENTITY_ENV).filter(([key]) => !values[key as keyof typeof IDENTITY_ENV]).map(([, name]) => name)
  if (!missing.length && !values.repository.startsWith(`${values.owner}/`)) missing.push(`${IDENTITY_ENV.repository} (must start with ${IDENTITY_ENV.owner}/)`)
  if (missing.length) return { expected: null, missing }
  return {
    expected: { ...values, workflowRef: `${values.repository}/.github/workflows/applygo-agent-control-relay.yml@refs/heads/main` },
    missing,
  }
}
const identityNotConfigured = (missing: string[]) => ({
  error: 'github_identity_not_configured',
  missing,
  action: 'Redeploy with the Deploy Neon functions workflow, which sets these from its GitHub context.',
})

// The applygo-mcp internal tool route and its shared secret, set by neon/functions/deploy.mjs.
const internalToken = Deno.env.get('APPLYGO_INTERNAL_TOKEN')
const mcpToolUrl = Deno.env.get('APPLYGO_MCP_INTERNAL_URL') || ''
if (!mcpToolUrl || !internalToken) throw new Error('APPLYGO_MCP_INTERNAL_URL and APPLYGO_INTERNAL_TOKEN are required')

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
    },
  })

const text = (value: unknown, max = 200) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}

const verifyGithubOidc = async (req: Request, expected: Expected) => {
  const authorization = req.headers.get('authorization') || ''
  if (!authorization.startsWith('Bearer ')) throw new Error('missing_oidc_token')
  const token = authorization.slice('Bearer '.length)

  const { payload } = await jwtVerify(token, githubJwks, {
    issuer: githubIssuer,
    audience: [audience, SWEEP_AUDIENCE],
    algorithms: ['RS256'],
  })

  if (payload.repository !== expected.repository) throw new Error('wrong_repository')
  if (String(payload.repository_id || '') !== expected.repositoryId) throw new Error('wrong_repository_id')
  if (payload.repository_owner !== expected.owner) throw new Error('wrong_owner')
  if (String(payload.repository_owner_id || '') !== expected.ownerId) throw new Error('wrong_owner_id')
  // The scheduled ATS sweep (#1334) has its own audience, workflow and tool allowlist.
  const sweep = isSweepToken(payload)
  if (sweep) {
    const refusal = sweepClaimsError(payload, expected.repository)
    if (refusal) throw new Error(refusal)
  } else {
    if (payload.workflow_ref !== expected.workflowRef) throw new Error('wrong_workflow')
    if (payload.event_name !== 'issues') throw new Error('wrong_event')
    if (payload.ref !== 'refs/heads/main') throw new Error('wrong_ref')
  }

  return {
    actor: text(payload.actor, 120),
    run_id: text(payload.run_id, 120),
    workflow_sha: text(payload.workflow_sha, 80),
    caller: sweep ? 'ats_sweep' : 'control_mailbox',
  }
}

const callCurrentApplyGo = async (payload: Record<string, unknown>) => {
  const personId = text(payload.person_id, 80)
  const tool = text(payload.tool, 120)
  const args = object(payload.arguments)
  if (!personId || !tool) return { status: 400, body: { error: 'person_and_tool_required' } }
  if (args.person_id != null && args.person_id !== personId) return { status: 400, body: { error: 'person_mismatch' } }

  const response = await fetch(mcpToolUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${internalToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      person_id: personId,
      tool,
      arguments: { ...args, person_id: personId },
    }),
  })
  const responseText = await response.text()
  let body: unknown
  try {
    body = JSON.parse(responseText)
  } catch {
    body = { error: 'invalid_applygo_mcp_response', status: response.status }
  }
  return { status: response.status, body }
}

// The scheduled sweep's plan: which people it covers and its sweep_policy, read by applygo-mcp
// from the database. No person scope: the answer is what tells the sweep whom to run.
const callSweepPlan = async () => {
  const response = await fetch(mcpToolUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: SWEEP_PLAN_OP }),
  })
  const responseText = await response.text()
  let body: unknown
  try {
    body = JSON.parse(responseText)
  } catch {
    body = { error: 'invalid_applygo_mcp_response', status: response.status }
  }
  return { status: response.status, body }
}

// The legacy agent-control operations (bootstrap and the other non-tool ops) were served by a
// function of the retired backend. Every such op is answered 501 with the replacement.
const callControl = async (_payload: Record<string, unknown>) => ({
  status: 501,
  body: { error: 'control_surface_not_available', action: 'Use op applygo_tool with the equivalent ApplyGo MCP tool.' },
})

Deno.serve(async (req: Request) => {
  const url = new URL(req.url)
  const { expected, missing } = expectedIdentity()
  if (req.method === 'GET' && url.searchParams.get('op') === 'health') {
    if (!expected) return json({ ok: false, service: 'applygo-github-relay', ...identityNotConfigured(missing) }, 503)
    return json({
      ok: true,
      service: 'applygo-github-relay',
      auth: 'github_actions_oidc',
      audience,
      sweep_audience: SWEEP_AUDIENCE,
      repository: expected.repository,
      raw_sql: false,
      schema_scope: 'career',
    })
  }

  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const length = Number(req.headers.get('content-length') || 0)
  if (length > 100_000) return json({ error: 'payload_too_large' }, 413)

  if (!expected) {
    console.error(`applygo-github-relay refusing all calls: ${missing.join(', ')} not set`)
    return json(identityNotConfigured(missing), 503)
  }

  let identity: Awaited<ReturnType<typeof verifyGithubOidc>>
  try {
    identity = await verifyGithubOidc(req, expected)
  } catch (error) {
    console.error('applygo-github-relay auth failure', error)
    return json({ error: 'unauthorized' }, 401)
  }
  try {
    const payload = object(await req.json().catch(() => ({})))
    if (identity.caller === 'ats_sweep') {
      const refusal = sweepRequestError(payload)
      if (refusal) return json({ relay: 'github_oidc', identity, error: refusal }, 403)
    }
    const result = payload.op === 'applygo_tool'
      ? await callCurrentApplyGo(payload)
      : payload.op === SWEEP_PLAN_OP && identity.caller === 'ats_sweep'
        ? await callSweepPlan()
        : await callControl(payload)
    return json({
      relay: 'github_oidc',
      identity,
      upstream_status: result.status,
      result: result.body,
    }, result.status)
  } catch (error) {
    // Authentication already passed; this is an upstream transport failure (retryable).
    console.error('applygo-github-relay upstream failure', error)
    return json({ relay: 'github_oidc', identity, error: 'relay_upstream_failed' }, 502)
  }
})

