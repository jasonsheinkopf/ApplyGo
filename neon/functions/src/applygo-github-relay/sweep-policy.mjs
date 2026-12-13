// Scheduled parallel ATS sweep identity for applygo-github-relay (#1334).
//
// The sweep workflow authenticates with its own GitHub OIDC audience, so a
// sweep token can never pass the issue-mailbox path and a mailbox token can
// never pass this one. A sweep token reaches only the named ApplyGo tools a
// deterministic sweep needs. Two guards are enforced here, at the edge, not
// only in the runner:
// - a review from the scheduled path is a HARD FILTER rejection, never a
//   recommendation or any other judgment;
// - start_search_run may only start or resume the frozen ats_ingest_v1 sweep.
// Pure module: index.ts and node:test both import it.

export const SWEEP_AUDIENCE = 'applygo-ats-sweep';
export const SWEEP_WORKFLOW_PATH = '.github/workflows/applygo-ats-sweep.yml';
export const SWEEP_EVENTS = new Set(['schedule', 'workflow_dispatch']);
export const SWEEP_TOOLS = new Set([
  'get_state',
  'get_run',
  'get_run_ingestion',
  'start_search_run',
  'ingest_ats_sources',
  'review_candidates_batch',
  'record_search_method',
  'enqueue_worker_issue',
]);

const audiences = (payload) => (Array.isArray(payload?.aud) ? payload.aud : [payload?.aud]).filter(Boolean);
export const isSweepToken = (payload) => audiences(payload).includes(SWEEP_AUDIENCE);

// Claims of an already signature-verified token from the expected repository.
export function sweepClaimsError(payload, repository) {
  if (audiences(payload).length !== 1) return 'ambiguous_audience';
  if (payload.workflow_ref !== `${repository}/${SWEEP_WORKFLOW_PATH}@refs/heads/main`) return 'wrong_workflow';
  if (!SWEEP_EVENTS.has(payload.event_name)) return 'wrong_event';
  if (payload.ref !== 'refs/heads/main') return 'wrong_ref';
  return null;
}

const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);

// The sweep's one non-tool request: its plan (the people it covers and the installation's
// sweep_policy), which applygo-mcp reads from the database (installation-settings.mjs).
export const SWEEP_PLAN_OP = 'sweep_plan';

// Returns null when allowed, otherwise a stable refusal code.
export function sweepRequestError(body) {
  const request = object(body);
  if (request?.op === SWEEP_PLAN_OP) return null;
  if (!request || request.op !== 'applygo_tool') return 'sweep_op_not_allowed';
  const tool = typeof request.tool === 'string' ? request.tool.trim() : '';
  if (!SWEEP_TOOLS.has(tool)) return 'sweep_tool_not_allowed';
  const args = object(request.arguments) || {};
  if (tool === 'start_search_run' && object(args.summary)?.ingestion_contract !== 'ats_ingest_v1') return 'sweep_run_contract_required';
  if (tool === 'review_candidates_batch') {
    if (!Array.isArray(args.reviews) || !args.reviews.length) return 'sweep_reviews_required';
    // Deterministic rules only reject; anything needing judgment stays pending for a reviewer.
    if (args.reviews.some((r) => !object(r) || r.outcome !== 'rejected' || r.stage !== 'hard_filter')) return 'sweep_reviews_reject_only';
  }
  if (tool === 'record_search_method') {
    const details = object(args.details) || {};
    if (details.operation || details.execution_status !== 'deferred') return 'sweep_method_must_be_deferral';
  }
  return null;
}
