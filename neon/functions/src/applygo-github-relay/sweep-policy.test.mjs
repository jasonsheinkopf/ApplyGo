import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SWEEP_AUDIENCE, SWEEP_PLAN_OP, SWEEP_TOOLS, isSweepToken, sweepClaimsError, sweepRequestError} from './sweep-policy.mjs';

const repo = 'owner-placeholder/ApplyGo';
const claims = (extra = {}) => ({aud: SWEEP_AUDIENCE, workflow_ref: `${repo}/.github/workflows/applygo-ats-sweep.yml@refs/heads/main`, event_name: 'schedule', ref: 'refs/heads/main', ...extra});
const tool = (name, args = {}) => ({op: 'applygo_tool', person_id: 'person-placeholder', tool: name, arguments: args});

test('only the sweep workflow on main, from schedule or manual dispatch, holds a sweep identity', () => {
  assert.equal(sweepClaimsError(claims(), repo), null);
  assert.equal(sweepClaimsError(claims({event_name: 'workflow_dispatch'}), repo), null);
  assert.equal(sweepClaimsError(claims({event_name: 'issues'}), repo), 'wrong_event');
  assert.equal(sweepClaimsError(claims({event_name: 'pull_request'}), repo), 'wrong_event');
  assert.equal(sweepClaimsError(claims({ref: 'refs/heads/feature'}), repo), 'wrong_ref');
  assert.equal(sweepClaimsError(claims({workflow_ref: `${repo}/.github/workflows/applygo-ats-sweep.yml@refs/heads/feature`}), repo), 'wrong_workflow');
  assert.equal(sweepClaimsError(claims({workflow_ref: `${repo}/.github/workflows/applygo-agent-control-relay.yml@refs/heads/main`}), repo), 'wrong_workflow');
  // A token naming both audiences could cross between the mailbox and sweep paths.
  assert.equal(sweepClaimsError(claims({aud: [SWEEP_AUDIENCE, 'applygo-agent-control']}), repo), 'ambiguous_audience');
  assert.equal(isSweepToken({aud: 'applygo-agent-control'}), false);
  assert.equal(isSweepToken({aud: [SWEEP_AUDIENCE]}), true);
});

test('a sweep identity reaches only the deterministic sweep tools', () => {
  assert.deepEqual([...SWEEP_TOOLS].sort(), ['enqueue_worker_issue', 'get_run', 'get_run_ingestion', 'get_state', 'ingest_ats_sources', 'record_search_method', 'review_candidates_batch', 'start_search_run']);
  for (const name of ['upsert_job_posting', 'upsert_candidate_decision', 'complete_search_run', 'record_application_event', 'update_search_preferences', 'upsert_funnel_metric'])
    assert.equal(sweepRequestError(tool(name)), 'sweep_tool_not_allowed', name);
  assert.equal(sweepRequestError({op: 'bootstrap', person_id: 'p', worker: 'search'}), 'sweep_op_not_allowed');
  assert.equal(sweepRequestError(tool('get_run', {run_id: 'r'})), null);
  assert.equal(sweepRequestError(tool('ingest_ats_sources', {run_id: 'r', source_ids: ['s']})), null);
});

test('scheduled reviews can only be HARD FILTER rejections, never recommendations', () => {
  const review = (extra) => ({job_id: 'j', stage: 'hard_filter', outcome: 'rejected', reason: 'Explicit policy gate.', ...extra});
  assert.equal(sweepRequestError(tool('review_candidates_batch', {run_id: 'r', reviews: [review()]})), null);
  assert.equal(sweepRequestError(tool('review_candidates_batch', {run_id: 'r', reviews: [review(), review({outcome: 'recommended'})]})), 'sweep_reviews_reject_only');
  assert.equal(sweepRequestError(tool('review_candidates_batch', {run_id: 'r', reviews: [review({outcome: 'deferred'})]})), 'sweep_reviews_reject_only');
  assert.equal(sweepRequestError(tool('review_candidates_batch', {run_id: 'r', reviews: [review({stage: 'deep_review'})]})), 'sweep_reviews_reject_only');
  assert.equal(sweepRequestError(tool('review_candidates_batch', {run_id: 'r', reviews: []})), 'sweep_reviews_required');
});

test('run start is limited to the frozen sweep and method rows to reasoned deferrals', () => {
  assert.equal(sweepRequestError(tool('start_search_run', {summary: {ingestion_contract: 'ats_ingest_v1'}})), null);
  assert.equal(sweepRequestError(tool('start_search_run', {summary: {}})), 'sweep_run_contract_required');
  assert.equal(sweepRequestError(tool('record_search_method', {details: {execution_status: 'deferred', reason: 'unsupported_or_unresolved_ats'}})), null);
  // The legacy ingest-through-record_search_method compatibility path stays closed to the sweep.
  assert.equal(sweepRequestError(tool('record_search_method', {details: {operation: 'ingest_ats_sources', execution_status: 'deferred'}})), 'sweep_method_must_be_deferral');
  assert.equal(sweepRequestError(tool('record_search_method', {details: {execution_status: 'attempted'}})), 'sweep_method_must_be_deferral');
});

test('the relay keeps sweep and mailbox identities separate and checks sweep requests before forwarding', () => {
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  assert.match(source, /audience: \[audience, SWEEP_AUDIENCE\]/);
  assert.match(source, /if \(sweep\) \{[\s\S]*sweepClaimsError[\s\S]*\} else \{[\s\S]*expected\.workflowRef[\s\S]*'issues'/);
  const check = source.indexOf('sweepRequestError(payload)'), forward = source.indexOf('await callCurrentApplyGo(payload)');
  assert.ok(check > 0 && forward > check, 'sweep requests are refused before any upstream call');
});

test('the sweep may ask for its plan, which the relay forwards only for a sweep identity', () => {
  assert.equal(SWEEP_PLAN_OP, 'sweep_plan');
  assert.equal(sweepRequestError({op: 'sweep_plan'}), null);
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  assert.match(source, /payload\.op === SWEEP_PLAN_OP && identity\.caller === 'ats_sweep'\s*\? await callSweepPlan\(\)/);
  assert.match(source, /body: JSON\.stringify\(\{ op: SWEEP_PLAN_OP \}\)/);
});
