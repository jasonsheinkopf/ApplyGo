#!/usr/bin/env node
// Parallel, schedulable ATS sweep (#1334). See docs/automation/parallel-sweep.md.
//
// Starts or continues one person's frozen ats_ingest_v1 run, splits the
// remaining assigned API sources into slices and ingests them with bounded
// concurrency. Every ingest call is its own applygo-mcp invocation, so each
// source gets the full edge CPU/memory budget; persistence stays serialized by
// the server's writer lock. Saved candidates are screened by deterministic
// rules only: a rule can reject at HARD FILTER, everything else is held
// pending for a reviewer. Nothing is recommended and the run is never closed
// here: deep review, the manual lane and completion stay with the Job Search
// Funnel mission.
import {createHash} from 'node:crypto';
import {appendFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import process from 'node:process';
import {deterministicDecision, stable, McpClient} from '../operator/sweep-runner.mjs';

export const SWEEP_CONTRACT = 'parallel_sweep_v1';
export const DEFAULT_CONCURRENCY = 6;
export const MAX_CONCURRENCY = 16;
// Mirrors the server: ats-ingestion.ts MAX_PENDING_REVIEWS_BEFORE_FETCH and SOURCE_SLICE_MAX.
export const MAX_PENDING_REVIEWS_BEFORE_FETCH = 25;
// The server lets each declared review worker hold 25 pending candidates (ingest_ats_sources
// parallel_workers, at most 8). The sweep declares the reviewer capacity behind it, not its fetch
// concurrency: the scheduled reviewer clears a batch of this size in one cycle, so 6 workers
// (150 pending) let a sweep cover far more sources before it holds for review.
export const DEFAULT_REVIEW_WORKERS = 6;
export const MAX_REVIEW_WORKERS = 8;
export const FIRST_SLICE_SIZE = 500;
export const MIN_SLICE_SIZE = 25;
export const REVIEW_BATCH_SIZE = 25;
export const PAGE_SIZE = 100;
const RESOURCE_CODES = new Set(['WORKER_RESOURCE_LIMIT', 'worker_resource_limit', 'http_546']);
// Same permanent classes as the operator runner: record a reasoned deferral, never zero jobs.
const PERMANENT_SOURCE_ERRORS = new Set(['source_not_in_person_api_universe', 'unsupported_or_unresolved_ats']);
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
// A source whose retrieval outran the server's per-call retrieval budget.
// Workday and SmartRecruiters fetch one detail per posting, so a board of more
// than a few hundred postings cannot hydrate in one call; like a resource
// limit, the answer is a smaller slice, never the same call again.
export const RETRIEVAL_TIMEOUT_ERRORS = new Set(['ats_inventory_timeout']);
const receiptError = (r) => r?.source_results?.[0]?.error ?? null;

// ---------- request identity ----------
const digest = (value) => createHash('sha256').update(stable(value)).digest('hex').slice(0, 24);
// Stable per run, tool and input; `salt` distinguishes a deliberate re-attempt.
export function requestId(runId, tool, args, salt = '') {
  const {request_id: _, ...input} = args;
  return `sweep:${runId}:${tool}:${digest(input)}${salt ? `:${salt}` : ''}`.slice(0, 200);
}
// Write tools answer {result, replayed}; reads answer the data itself.
export const writeResult = (r) => (r && typeof r === 'object' && 'replayed' in r && 'result' in r ? r.result : r);

// ---------- errors and transports ----------
export function toolError({code, status = null, details = null, retryable = false, message = null}) {
  return Object.assign(new Error(message || code), {code, status, details, retryable});
}
export const errorCode = (e) => String(e?.code || e?.message || 'unknown_error').match(/[A-Za-z0-9_]+/)?.[0] || 'unknown_error';
export const isResourceLimit = (e) => e?.status === 546 || RESOURCE_CODES.has(errorCode(e));

// GitHub Actions transport: OIDC (audience applygo-ats-sweep) -> applygo-github-relay
// -> applygo-mcp/internal/github-tool. No secret is stored in GitHub.
export const SWEEP_AUDIENCE = 'applygo-ats-sweep';
// A Neon Functions invocation URL: https://<branch_id>-<slug>.compute.<cell>.<region>.aws.neon.tech
export const NEON_FUNCTION_URL = /^https:\/\/[a-z0-9-]+\.compute\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/;
export class RelayClient {
  // relayUrl: the Neon Functions relay (`githubrelay`) invocation URL.
  constructor({relayUrl, env = process.env, fetchImpl = fetch, now = Date.now}) {
    const url = String(relayUrl || '').trim().replace(/\/+$/, '');
    if (!NEON_FUNCTION_URL.test(url)) throw new Error('relay_url_invalid');
    if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) throw new Error('github_oidc_unavailable');
    Object.assign(this, {url, env, fetchImpl, now, cached: null});
  }
  async token() {
    if (this.cached && this.cached.expires > this.now() + 60_000) return this.cached.value;
    const u = new URL(this.env.ACTIONS_ID_TOKEN_REQUEST_URL);
    u.searchParams.set('audience', SWEEP_AUDIENCE);
    const response = await this.fetchImpl(u, {headers: {authorization: `bearer ${this.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`}});
    if (!response.ok) throw toolError({code: 'github_oidc_token_failed', status: response.status, retryable: RETRYABLE_STATUS.has(response.status)});
    const value = (await response.json()).value;
    let expires = this.now() + 4 * 60_000;
    try { expires = JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8')).exp * 1000 || expires; } catch { /* keep the short default */ }
    this.cached = {value, expires};
    return value;
  }
  async call(tool, args) {
    let response;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json'},
        body: JSON.stringify({op: 'applygo_tool', person_id: args.person_id, tool, arguments: args}),
        // Longer than one edge invocation can run; a retry reuses the request_id, so it is idempotent.
        signal: AbortSignal.timeout(this.timeoutMs ?? 420_000),
      });
    } catch (e) {
      if (e?.code && e?.retryable !== undefined) throw e;
      throw toolError({code: e?.name === 'TimeoutError' ? 'relay_timeout' : 'relay_network_error', retryable: true});
    }
    const status = response.status;
    const body = await response.json().catch(() => null);
    if (status === 546) throw toolError({code: 'WORKER_RESOURCE_LIMIT', status});
    const inner = body?.result;
    if (response.ok && inner?.ok === true) return inner.result;
    const code = inner?.error || body?.error || `http_${status}`;
    throw toolError({code, status, details: inner?.details || null, retryable: inner?.retryable === true || RETRYABLE_STATUS.has(status)});
  }
  // The sweep plan from the database: the people the scheduled sweep covers and the installation's
  // sweep_policy (applygo-mcp installation-settings.mjs, through the relay's sweep_plan op).
  async plan() {
    let response;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json'},
        body: JSON.stringify({op: 'sweep_plan'}),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      if (e?.code && e?.retryable !== undefined) throw e;
      throw toolError({code: e?.name === 'TimeoutError' ? 'relay_timeout' : 'relay_network_error', retryable: true});
    }
    const body = await response.json().catch(() => null);
    const inner = body?.result;
    if (response.ok && inner?.ok === true && inner.result) return inner.result;
    throw toolError({code: inner?.error || body?.error || `http_${response.status}`, status: response.status, retryable: RETRYABLE_STATUS.has(response.status)});
  }
}
// Local operator transport: the OAuth MCP endpoint through the operator runner's client.
export class McpToolClient {
  constructor(configPath) { this.inner = new McpClient(configPath); }
  // The local plan comes from get_installation_settings for one person of this session's grant; only
  // people of that grant are listed, so a local run names its people with --person.
  async plan(personId) {
    if (!personId) throw toolError({code: 'person_required_for_local_plan'});
    const s = await this.call('get_installation_settings', {person_id: personId});
    return {person_ids: s?.scheduled_sweep?.swept || [], sweep_policy: s?.effective?.sweep_policy || null};
  }
  async call(tool, args) {
    try { return await this.inner.call(tool, args); } catch (e) {
      let failure = null;
      try { failure = JSON.parse(e.message); } catch { /* not a tool failure body */ }
      if (failure?.error) throw toolError({code: failure.error, status: e.status || null, details: failure.details || null, retryable: failure.retryable === true});
      throw toolError({code: errorCode(e), status: e.status || null, retryable: RETRYABLE_STATUS.has(e.status)});
    }
  }
}
// Same request_id on every attempt, so a retry after an ambiguous failure is idempotent.
export async function callWithRetry(client, tool, args, {attempts = 4, sleep = defaultSleep, baseMs = 1000} = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await client.call(tool, args); } catch (e) {
      if (!e?.retryable || isResourceLimit(e) || attempt >= attempts) throw e;
      await sleep(Math.min(baseMs * 2 ** (attempt - 1), 15_000));
    }
  }
}
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- planning ----------
// Contiguous, order-preserving slices; the same input always yields the same plan.
export function planSlices(ids, count) {
  const n = Math.max(1, Math.min(ids.length || 1, Math.floor(Number(count) || 1)));
  const size = Math.ceil(ids.length / n), slices = [];
  for (let i = 0; i < ids.length; i += size) slices.push(ids.slice(i, i + size));
  return slices;
}
// At most `concurrency` workers; each takes the next slice and runs it to the end.
export async function runPool(items, concurrency, worker) {
  let next = 0;
  const lanes = Array.from({length: Math.max(1, Math.min(concurrency, items.length))}, async (_, lane) => {
    while (next < items.length) { const index = next++; await worker(items[index], index, lane); }
  });
  await Promise.all(lanes);
}

// ---------- deterministic screening ----------
// Freshness is decided only here, by the run's frozen prefilter policy and the
// same verdict as ats-ingestion.ts freshnessVerdict(): a high-confidence
// provider publication date strictly older than the cap (plus the day-precision
// grace) at the run's own frozen clock. The operator rules' own freshness keys
// are dropped because they do not check date confidence.
const DAY_MS = 86_400_000, DAY_PRECISION_GRACE_DAYS = 2, FRESHNESS_REASON = 'freshness_cap_exceeded_v1';
const policyFingerprint = (f) => createHash('sha256').update(JSON.stringify([f.gate_version, f.person_id, f.enabled, f.freshness_days])).digest('hex');
export function freshnessGate(run, personId, profile) {
  const p = run?.summary?.prefilter_policy, off = (reason) => ({active: false, reason});
  if (!p || p.contract !== 'prefilter_policy_v1' || p.gate_version !== 'prefilter_freshness_v1' || p.person_id !== personId) return off('policy_not_frozen');
  if (p.enabled !== true || !Number.isInteger(p.freshness_days) || p.freshness_days < 1 || p.freshness_days > 3650) return off('disabled');
  if (policyFingerprint(p) !== p.policy_fingerprint) return off('policy_fingerprint_invalid');
  const clock = Date.parse(p.frozen_at);
  if (!Number.isFinite(clock) || clock !== new Date(run.started_at).getTime()) return off('policy_clock_invalid');
  // Still the owner's current policy, exactly as the server re-checks it at every ingest.
  const current = {gate_version: p.gate_version, person_id: personId, enabled: profile?.source_policy?.prefilter_freshness === true && profile?.freshness_days === p.freshness_days, freshness_days: profile?.freshness_days};
  if (!current.enabled || policyFingerprint(current) !== p.policy_fingerprint) return off('policy_changed_since_freeze');
  return {active: true, freshness_days: p.freshness_days, clock_ms: clock};
}
// A JSON transport gives an ISO string; an in-process call gives a Date.
const postedMs = (job) => (job?.source_posted_at instanceof Date ? job.source_posted_at.getTime() : typeof job?.source_posted_at === 'string' ? Date.parse(job.source_posted_at) : NaN);
export function freshnessVerdict(job, gate) {
  const confidence = job?.description_snapshot?._ats_source_posted_at_confidence ?? job?.source_posted_at_confidence;
  const posted = postedMs(job);
  if (!gate?.active || confidence !== 'high') return 'unknown';
  if (!Number.isFinite(posted)) return 'unknown';
  const grace = job.source_posted_at_precision === 'day' || posted % DAY_MS === 0 ? DAY_PRECISION_GRACE_DAYS : 0;
  return gate.clock_ms - posted > (gate.freshness_days + grace) * DAY_MS ? 'stale' : 'fresh';
}
function withoutFreshness(profile, strategy) {
  const {freshness: _f, ...p} = profile || {};
  const hard = p.hard_filters ? (({max_age_days: _, ...h}) => h)(p.hard_filters) : undefined;
  const {freshness_policy: _p, max_age_days: _m, ...s} = strategy || {};
  return {profile: {...p, ...(hard ? {hard_filters: hard} : {})}, search_strategy: s};
}
// A HARD FILTER rejection when an explicit rule applies, otherwise null (hold for a reviewer).
export function sweepDecision(job, {gate, profile, strategy, clockMs}) {
  const base = deterministicDecision(job, withoutFreshness(profile, strategy), {now: clockMs});
  if (base) return {...base, rule: 'operator_hard_filter_v1'};
  if (freshnessVerdict(job, gate) === 'stale') {
    const age = Math.floor((gate.clock_ms - postedMs(job)) / DAY_MS);
    return {stage: 'hard_filter', outcome: 'rejected', rule: FRESHNESS_REASON, reason: `High-confidence provider publication date is ${age} days old at the run's frozen clock, beyond the ${gate.freshness_days}-day freshness cap (${FRESHNESS_REASON}).`};
  }
  return null;
}

// ---------- held-item drain ----------
// One drain at a time; callers that arrive while one is queued share it.
export class Drainer {
  constructor(fn) { this.fn = fn; this.tail = Promise.resolve(); this.queued = null; }
  request() {
    if (this.queued) return this.queued;
    const run = this.tail.catch(() => {}).then(() => { if (this.queued === run) this.queued = null; return this.fn(); });
    this.queued = run; this.tail = run;
    return run;
  }
}
async function pendingRows(ctx) {
  const rows = [], seen = new Set(); let offset = 0, totals = null;
  for (;;) {
    const page = await callWithRetry(ctx.client, 'get_run_ingestion', {person_id: ctx.personId, run_id: ctx.runId, pending_only: true, limit: PAGE_SIZE, offset}, ctx.retry);
    totals = page.totals || totals;
    // Offset paging while other lanes insert pending rows can repeat a row across pages; a repeated job in
    // one review batch is refused (duplicate_review_job) and would end the whole sweep, so keep one per id.
    for (const row of page.rows || []) if (!seen.has(row.id)) { seen.add(row.id); rows.push(row); }
    if (!page.rows?.length || page.rows.length < PAGE_SIZE) break;
    offset += page.rows.length;
  }
  return {rows, totals};
}
async function submitRejections(ctx, reviews) {
  const send = (batch) => {
    const args = {person_id: ctx.personId, run_id: ctx.runId, reviews: batch};
    args.request_id = requestId(ctx.runId, 'review_candidates_batch', args);
    return callWithRetry(ctx.client, 'review_candidates_batch', args, ctx.retry);
  };
  for (let i = 0; i < reviews.length; i += REVIEW_BATCH_SIZE) {
    const batch = reviews.slice(i, i + REVIEW_BATCH_SIZE);
    try { await send(batch); } catch (e) {
      // #1335: a multi-row batch can fail validation where each row alone succeeds.
      if (batch.length === 1 || errorCode(e) !== 'database_validation_failed') throw e;
      for (const one of batch) await send([one]);
    }
  }
}
// Every drain re-evaluates every pending row: the verdict depends only on the
// row and the run's frozen rules, so a row reopened by a material change gets
// a fresh verdict (and, through its content hash, a fresh request_id).
async function drainOnce(ctx) {
  const {rows} = await pendingRows(ctx);
  const reviews = [];
  for (const job of rows) {
    const decision = sweepDecision(job, ctx.rules);
    if (!decision) continue;
    reviews.push({job_id: job.id, stage: decision.stage, outcome: decision.outcome, reason: decision.reason,
      selection_dimensions: {deterministic: true, rule: decision.rule, sweep_contract: SWEEP_CONTRACT, content_hash: job.description_snapshot?._ats_content_hash ?? null}});
  }
  await submitRejections(ctx, reviews);
  ctx.counts.rejected += reviews.length;
  return {pending: rows.length - reviews.length, rejected: reviews.length};
}

// ---------- one source ----------
async function deferSource(ctx, sourceId, reason) {
  const args = {person_id: ctx.personId, run_id: ctx.runId, method_key: 'direct_ats_watchlist', company_job_source_id: sourceId, candidates_seen: 0, new_jobs: 0, error_count: 1, details: {execution_status: 'deferred', reason, sweep_contract: SWEEP_CONTRACT}};
  args.request_id = requestId(ctx.runId, 'record_search_method', args);
  return callWithRetry(ctx.client, 'record_search_method', args, ctx.retry);
}
const persistedCandidates = (r) => [...(r?.source_results || []), ...(r?.source_slices || [])].reduce((sum, s) => sum + (s.persisted_candidate_count ?? (s.candidate_ids || []).length), 0);
export async function ingestSource(ctx, sourceId) {
  const started = ctx.now(), stat = {source_id: sourceId, status: 'pending', calls: 0, slices: 0, resource_limits: 0, retrieval_timeouts: 0, slice_size: null, ms: 0, server_ms: null};
  const open = ctx.inProgress.get(sourceId);
  let size = open?.slice_size ?? null, cursor = open?.next_cursor ?? null, failedRetries = 0, backlogWaits = 0, mismatches = 0;
  const done = (status, extra = {}) => Object.assign(stat, {status, slice_size: size, ms: ctx.now() - started}, extra);
  // Whole board -> FIRST_SLICE_SIZE -> halves down to MIN_SLICE_SIZE; false at the floor.
  const shrink = () => {
    if (!size) { size = FIRST_SLICE_SIZE; return true; }
    if (size <= MIN_SLICE_SIZE) return false;
    size = Math.max(MIN_SLICE_SIZE, Math.floor(size / 2)); return true;
  };
  for (;;) {
    // Long sliced boards check the budget between slices, not only between sources.
    if (!ctx.stopReason && ctx.deadline && ctx.now() > ctx.deadline) ctx.stop('time_budget');
    if (ctx.stopReason) return done('not_finished', {stop: ctx.stopReason});
    const args = {person_id: ctx.personId, run_id: ctx.runId, source_ids: [sourceId], parallel_workers: ctx.reviewWorkers};
    if (size) { args.source_slice_size = size; if (cursor) args.source_cursor = cursor; }
    args.request_id = requestId(ctx.runId, 'ingest_ats_sources', args, failedRetries ? `retry${failedRetries}` : '');
    stat.calls++;
    let result;
    try { result = writeResult(await callWithRetry(ctx.client, 'ingest_ats_sources', args, ctx.retry)); } catch (e) {
      const code = errorCode(e);
      if (isResourceLimit(e)) {
        // Big board: slice it, then halve the slice until it fits one invocation.
        stat.resource_limits++;
        if (!shrink()) return done('failed', {error: 'slice_floor_reached'});
        continue;
      }
      if (code === 'review_backlog_blocks_ingestion') {
        const drained = await ctx.drainer.request();
        if (drained.pending > ctx.reviewAllowance) { ctx.stop('held_for_review'); return done('not_finished', {stop: 'held_for_review'}); }
        if (++backlogWaits > 10) return done('not_finished', {error: code});
        continue;
      }
      if (code === 'source_slice_cursor_mismatch' && ++mismatches <= 2) { cursor = e.details?.expected_next_cursor ?? null; continue; }
      if (PERMANENT_SOURCE_ERRORS.has(code)) { await deferSource(ctx, sourceId, code); return done('deferred', {error: code}); }
      if (code === 'search_run_already_closed') { ctx.stop('run_closed'); return done('not_finished', {stop: 'run_closed'}); }
      // Transport or unknown failure: the source stays unaccounted for the next invocation.
      return done('error', {error: code});
    }
    if (persistedCandidates(result) > 0) await ctx.drainer.request();
    if (result.slice_contract) {
      stat.slices++;
      if (result.complete) return done('succeeded', {server_ms: serverMs(result)});
      if (result.retry_same_cursor) {
        // A slice that timed out is retried smaller from the same cursor.
        if (RETRIEVAL_TIMEOUT_ERRORS.has(receiptError(result))) {
          stat.retrieval_timeouts++;
          if (!shrink()) return done('failed', {error: 'slice_floor_reached', server_ms: serverMs(result)});
          cursor = result.next_cursor; continue;
        }
        // The failed slice is recorded (unknown coverage); one fresh attempt from the same cursor.
        if (failedRetries++ >= 1) return done('failed', {error: result.source_results?.[0]?.error || 'slice_failed', server_ms: serverMs(result)});
        cursor = result.next_cursor; continue;
      }
      failedRetries = 0; cursor = result.next_cursor; continue;
    }
    const receipt = result.source_results?.find((s) => s.source_id === sourceId);
    // A whole board too large to hydrate in one call's budget is sliced.
    if (receipt?.result_status === 'failed' && RETRIEVAL_TIMEOUT_ERRORS.has(receipt.error)) {
      stat.retrieval_timeouts++;
      shrink(); continue;
    }
    if (receipt?.result_status === 'failed' && failedRetries++ < 1) continue;
    return done(receipt?.result_status === 'succeeded' ? 'succeeded' : 'failed', {server_ms: serverMs(result), ...(receipt?.error ? {error: receipt.error} : {})});
  }
}
const serverMs = (r) => {
  const t = (r?.source_results?.[0] || r?.source_slices?.[0])?.timing;
  return t ? (t.retrieval_ms || 0) + (t.persist_ms || 0) : null;
};

// ---------- one person ----------
const percentile = (values, p) => {
  const v = [...values].sort((x, y) => x - y);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))] : null;
};
export function timingSummary(stats, wallMs, slowest = 10) {
  const ms = stats.filter((s) => s.calls).map((s) => s.ms);
  return {wall_ms: wallMs, sources_timed: ms.length, source_ms_sum: ms.reduce((a, b) => a + b, 0), p50_ms: percentile(ms, 0.5), p90_ms: percentile(ms, 0.9), max_ms: ms.length ? Math.max(...ms) : null,
    slowest_sources: [...stats].filter((s) => s.calls).sort((a, b) => b.ms - a.ms || a.source_id.localeCompare(b.source_id)).slice(0, slowest).map(({source_id, ms, server_ms, slices, status}) => ({source_id, ms, server_ms, slices, status}))};
}
// One start request per invocation. Retries inside the invocation reuse it, so
// they are idempotent. The server, not the request_id, decides start versus
// resume: it resumes the person's running ats_ingest_v1 sweep, whoever started
// it, and inserts a new run only when none is running. A day-scoped key would
// replay the day's first answer and pin every later firing to a run that may
// have closed since (#1374).
export const invocationKey = (env = process.env, now = Date.now) =>
  (env.GITHUB_RUN_ID ? `gha-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT || 1}` : `local-${new Date(now()).toISOString()}`);
// Run cap: a scheduled sweep may continue an open full-watchlist run at any
// time, but starts a new one only when fewer than maxPerDay runs started since
// 00:00 UTC and the newest started at least minGapHours ago. 0 disables a limit.
export const DEFAULT_RUN_CAP = Object.freeze({maxPerDay: 2, minGapHours: 10});
const isFullSweep = (r) => r?.summary?.ingestion_contract === 'ats_ingest_v1' && r?.summary?.source_assignment?.api_scope === 'full_watchlist';
export function runCapDecision(recentRuns, {nowMs, maxPerDay = DEFAULT_RUN_CAP.maxPerDay, minGapHours = DEFAULT_RUN_CAP.minGapHours} = {}) {
  // get_state returns the person's five newest runs; without them the cap cannot be checked, so never start blind.
  if (!Array.isArray(recentRuns)) return {allowed: false, reason: 'recent_runs_unavailable'};
  const runs = recentRuns.filter(isFullSweep).map((r) => ({...r, ms: Date.parse(r.started_at)})).filter((r) => Number.isFinite(r.ms)).sort((a, b) => b.ms - a.ms);
  if (runs.some((r) => r.status === 'running')) return {allowed: true, reason: 'resume_open_run'};
  const dayStart = Math.floor(nowMs / 86_400_000) * 86_400_000;
  const today = runs.filter((r) => r.ms >= dayStart), newest = runs[0];
  const base = {runs_today: today.length, newest_started_at: newest ? new Date(newest.ms).toISOString() : null};
  const waits = [];
  if (maxPerDay > 0 && today.length >= maxPerDay) waits.push(['daily_cap', dayStart + 86_400_000]);
  if (minGapHours > 0 && newest && nowMs - newest.ms < minGapHours * 3_600_000) waits.push(['min_gap', newest.ms + minGapHours * 3_600_000]);
  if (!waits.length) return {...base, allowed: true, reason: 'new_run_allowed'};
  const [reason, at] = waits.reduce((a, b) => (b[1] > a[1] ? b : a));
  return {...base, allowed: false, reason: waits.length > 1 ? waits.map((w) => w[0]).join('+') : reason, next_allowed_at: new Date(at).toISOString()};
}
const capNumber = (value, fallback) => (value === undefined || value === null || value === '' ? fallback : Math.max(0, Number(value)) || 0);
const policyNumber = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback);
// The run cap: an environment variable overrides the database's sweep_policy, which overrides the default.
export const runCapFromEnv = (env = process.env, policy = null) => ({
  maxPerDay: capNumber(env.APPLYGO_SWEEP_MAX_RUNS_PER_DAY, policyNumber(policy?.max_runs_per_day, DEFAULT_RUN_CAP.maxPerDay)),
  minGapHours: capNumber(env.APPLYGO_SWEEP_MIN_RUN_GAP_HOURS, policyNumber(policy?.min_run_gap_hours, DEFAULT_RUN_CAP.minGapHours)),
});
// Who to sweep and how: --person or APPLYGO_SWEEP_PERSON_IDS when given, else the database plan's people
// (active, config.search.scheduled_sweep); concurrency and run cap from options or env, else the plan's
// sweep_policy, else the defaults. `source` says where the people came from (never who they are).
export function resolveSweepSettings({personOption = null, env = process.env, plan = null, options = {}} = {}) {
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const given = list(personOption ?? env.APPLYGO_SWEEP_PERSON_IDS);
  const people = given.length ? given : Array.isArray(plan?.person_ids) ? plan.person_ids.filter((x) => typeof x === 'string' && x) : [];
  const policy = plan?.sweep_policy || null;
  const concurrencyGiven = options.concurrency ?? env.APPLYGO_SWEEP_CONCURRENCY;
  const concurrency = concurrencyGiven != null && String(concurrencyGiven).trim() !== '' ? Number(concurrencyGiven) : policyNumber(policy?.concurrency, DEFAULT_CONCURRENCY);
  return {people, source: given.length ? 'override' : plan ? 'database' : 'none', concurrency, runCap: runCapFromEnv(env, policy)};
}
export async function runSweep({client, personId, runId = null, concurrency = DEFAULT_CONCURRENCY, reviewWorkers = DEFAULT_REVIEW_WORKERS, sliceCount = null, maxMinutes = 110, deadlineAt = null, startKey = invocationKey(), runCap = DEFAULT_RUN_CAP, now = Date.now, sleep = defaultSleep, log = () => {}}) {
  if (!personId) throw new Error('person_id_required');
  concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(Number(concurrency) || DEFAULT_CONCURRENCY)));
  reviewWorkers = Math.max(1, Math.min(MAX_REVIEW_WORKERS, Math.floor(Number(reviewWorkers) || DEFAULT_REVIEW_WORKERS)));
  // One budget per invocation: main passes deadlineAt so later people cannot run past the job timeout;
  // a missing or non-numeric max_minutes falls back to the default instead of disabling the budget.
  const minutes = Number(maxMinutes) > 0 ? Number(maxMinutes) : 110;
  const started = now(), deadline = Number.isFinite(deadlineAt) ? deadlineAt : started + minutes * 60_000, retry = {sleep};
  let state = null;
  if (!runId) {
    state = await callWithRetry(client, 'get_state', {person_id: personId, limit: 1, offset: 0}, retry);
    const cap = runCapDecision(state.recent_runs, {nowMs: now(), ...runCap});
    if (!cap.allowed) {
      // Public-log safe: the person is named only by the caller's SWEEP line label.
      log(`RUN_CAP ${JSON.stringify(cap)}`);
      return {contract: SWEEP_CONTRACT, person_id: personId, run_id: null, concurrency, review_workers: reviewWorkers, outcome: 'run_cap_deferred', run_cap: cap};
    }
    const args = {person_id: personId, summary: {ingestion_contract: 'ats_ingest_v1', started_by: SWEEP_CONTRACT}};
    // Start or resume: the server resumes a still-running sweep and never inserts a duplicate.
    args.request_id = `sweep:start:${personId}:${startKey}`.slice(0, 200);
    runId = writeResult(await callWithRetry(client, 'start_search_run', args, retry)).search_run.id;
  }
  const [run] = await Promise.all([
    callWithRetry(client, 'get_run', {person_id: personId, run_id: runId, limit: 1, offset: 0}, retry),
    state ? null : callWithRetry(client, 'get_state', {person_id: personId, limit: 1, offset: 0}, retry).then((x) => { state = x; }),
  ]);
  if (run.person_id !== personId) throw new Error('run_person_mismatch');
  const report = {contract: SWEEP_CONTRACT, person_id: personId, run_id: runId, concurrency, review_workers: reviewWorkers, outcome: null};
  if (run.status !== 'running') return {...report, outcome: 'run_closed', run_status: run.status};
  const profile = state.profile || {}, strategy = state.strategy?.config || {};
  const ctx = {
    client, personId, runId, now, deadline, retry, stopReason: null, reviewWorkers, reviewAllowance: MAX_PENDING_REVIEWS_BEFORE_FETCH * reviewWorkers,
    rules: {gate: freshnessGate(run, personId, profile), profile, strategy, clockMs: new Date(run.started_at).getTime()},
    inProgress: new Map((run.api_ingestion?.in_progress_sources || []).map((s) => [s.source_id, s])),
    counts: {rejected: 0},
    stop(reason) { if (!this.stopReason) this.stopReason = reason; },
  };
  ctx.drainer = new Drainer(() => drainOnce(ctx));
  report.freshness_gate = ctx.rules.gate.active ? 'active' : ctx.rules.gate.reason;

  let drained = await ctx.drainer.request();
  const remainingOf = (r) => {
    const unattempted = r.api_ingestion?.unattempted_source_ids || [];
    const unaccounted = r.source_coverage?.unaccounted_source_ids;
    // Deferred sources are accounted by their method row; only sources still owed are ingested.
    const owed = Array.isArray(unaccounted) ? unattempted.filter((id) => unaccounted.includes(id)) : unattempted;
    return [...owed.filter((id) => ctx.inProgress.has(id)), ...owed.filter((id) => !ctx.inProgress.has(id))];
  };
  const ids = remainingOf(run), stats = [];
  report.sources_at_start = ids.length;
  if (drained.pending > ctx.reviewAllowance) ctx.stop('held_for_review');
  const slices = planSlices(ids, sliceCount || concurrency * 4);
  report.slices = ids.length ? slices.length : 0;
  log(`run ${runId}: ${ids.length} sources in ${report.slices} slices, concurrency ${concurrency}`);
  await runPool(ids.length ? slices : [], concurrency, async (slice) => {
    for (const id of slice) {
      if (!ctx.stopReason && now() > deadline) ctx.stop('time_budget');
      if (ctx.stopReason) { stats.push({source_id: id, status: 'not_started', calls: 0, ms: 0}); continue; }
      stats.push(await ingestSource(ctx, id));
    }
  });
  drained = await ctx.drainer.request();

  const after = await callWithRetry(client, 'get_run', {person_id: personId, run_id: runId, limit: 1, offset: 0}, retry);
  const remaining = after.status === 'running' ? remainingOf(after).length : 0;
  const byStatus = {};
  for (const s of stats) byStatus[s.status] = (byStatus[s.status] || 0) + 1;
  Object.assign(report, {
    outcome: after.status !== 'running' ? 'run_closed' : remaining ? (ctx.stopReason || 'sources_remaining') : drained.pending ? 'held_for_review' : 'sources_complete',
    sources_remaining: remaining, source_status: byStatus,
    rejected_hard_filter: ctx.counts.rejected, held_for_review: drained.pending,
    pending_review_count: after.api_ingestion?.totals?.pending_review_count ?? null,
    timing: timingSummary(stats, now() - started),
    server_timing: after.api_ingestion?.timing ? (({slowest_sources: _, ...t}) => t)(after.api_ingestion.timing) : null,
  });
  if (drained.pending) {
    // The held items are this run's pending rows (get_run_ingestion pending_only=true);
    // one stable queue entry tells the reviewer they are waiting.
    const args = {person_id: personId, fingerprint: `applygo-parallel-sweep-held:${runId}`, issue_type: 'sweep_review_held', source_worker: 'parallel_sweep', priority: 60,
      subject: `Parallel sweep holds ${drained.pending} candidates for review`,
      description: `Run ${runId} has ${drained.pending} saved candidates that no deterministic rule can decide. Review them with get_run_ingestion(pending_only=true) and review_candidates_batch; the next sweep continues the same run.`,
      entity_type: 'search_run', entity_key: runId, source_run_kind: 'search_run', source_run_id: runId,
      evidence: {held_for_review: drained.pending, sources_remaining: remaining, sweep_contract: SWEEP_CONTRACT}};
    args.request_id = requestId(runId, 'enqueue_worker_issue', args);
    await callWithRetry(client, 'enqueue_worker_issue', args, retry);
  }
  return report;
}

// ---------- CLI ----------
function option(name, fallback = null) { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; }
// Actions logs and step summaries are public on a public repository or fork, so what the sweep
// prints names no person: `person` is the 1-based position in the list swept (the database plan, in
// person_id order, or APPLYGO_SWEEP_PERSON_IDS when set). Counts, outcomes, run IDs and opaque source IDs only.
export function publicReport(report, index) {
  const {person_id: _, timing, ...rest} = report || {};
  return {person: index + 1, ...rest, timing: timing ? {...timing, slowest_sources: (timing.slowest_sources || []).map(({source_id, ms, status}) => ({source_id, ms, status}))} : undefined};
}
export function stepSummary(reports) {
  const lines = ['| Run | Outcome | Sources at start | Remaining | Rejected | Held | Wall | p90 source |', '|---|---|---|---|---|---|---|---|'];
  for (const r of reports) lines.push(`| ${r.run_id || '-'} | ${r.outcome}${r.run_cap ? ` (${r.run_cap.reason}${r.run_cap.next_allowed_at ? `, next ${r.run_cap.next_allowed_at}` : ''})` : ''} | ${r.sources_at_start ?? '-'} | ${r.sources_remaining ?? '-'} | ${r.rejected_hard_filter ?? '-'} | ${r.held_for_review ?? '-'} | ${r.timing ? Math.round(r.timing.wall_ms / 1000) + ' s' : '-'} | ${r.timing?.p90_ms != null ? Math.round(r.timing.p90_ms / 1000) + ' s' : '-'} |`);
  return lines.join('\n') + '\n';
}
async function main() {
  const transport = option('--transport', process.env.APPLYGO_SWEEP_TRANSPORT || 'relay');
  const client = transport === 'relay'
    ? new RelayClient({relayUrl: option('--relay-url', process.env.APPLYGO_RELAY_URL)})
    : new McpToolClient(resolve(option('--config', process.env.APPLYGO_OPERATOR_CONFIG || '.applygo-operator/config.json')));
  const personOption = option('--person');
  const firstGiven = String(personOption ?? process.env.APPLYGO_SWEEP_PERSON_IDS ?? '').split(',')[0].trim();
  // The plan is read even when people are given, for the sweep_policy; a relay or database without it
  // still sweeps the given people with the default policy.
  let plan = null;
  try { plan = transport === 'relay' ? await client.plan() : await client.plan(firstGiven); } catch (e) {
    if (!firstGiven) throw toolError({code: 'sweep_plan_unavailable', message: `sweep_plan_unavailable (${errorCode(e)}): deploy the current applygomcp and githubrelay, or set APPLYGO_SWEEP_PERSON_IDS`});
    console.log(`SWEEP_PLAN unavailable (${errorCode(e)}); using the given people and the default sweep policy`);
  }
  const resolved = resolveSweepSettings({personOption, plan, options: {concurrency: option('--concurrency')}});
  const people = resolved.people;
  // Person IDs from the database are not GitHub secrets: mask them too, in case any later line names one.
  if (process.env.GITHUB_ACTIONS === 'true') for (const id of people) console.log(`::add-mask::${id}`);
  // Public-log safe: a count and where the list came from, never the IDs.
  console.log(`SWEEP_PLAN ${JSON.stringify({people: people.length, people_from: resolved.source, concurrency: resolved.concurrency, run_cap: resolved.runCap})}`);
  if (!people.length) {
    console.log('NO_PEOPLE nobody is marked for the scheduled sweep: set scheduled_sweep with update_installation_settings (docs/automation/parallel-sweep.md)');
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::notice title=Nobody to sweep::No active person has scheduled_sweep set in the database (docs/automation/parallel-sweep.md).');
    return;
  }
  const settings = {concurrency: resolved.concurrency, sliceCount: Number(option('--slices', process.env.APPLYGO_SWEEP_SLICES || 0)) || null, reviewWorkers: Number(option('--review-workers', process.env.APPLYGO_SWEEP_REVIEW_WORKERS || DEFAULT_REVIEW_WORKERS)), maxMinutes: Number(option('--max-minutes', process.env.APPLYGO_SWEEP_MAX_MINUTES || 110)), runCap: resolved.runCap};
  const reports = [];
  let failed = false;
  // People run one after another with fresh scope; one person's failure never blocks the next.
  const minutes = settings.maxMinutes > 0 ? settings.maxMinutes : 110, deadlineAt = Date.now() + minutes * 60_000;
  for (const personId of people) {
    try { reports.push(await runSweep({client, personId, runId: people.length === 1 ? option('--run-id') : null, ...settings, deadlineAt, log: (m) => console.log(m)})); } catch (e) {
      failed = true; reports.push({person_id: personId, outcome: 'error', error: errorCode(e)});
    }
    // Machine-readable for the operator: person label, outcome, run_cap, run_id and counts.
    console.log(`SWEEP ${JSON.stringify(publicReport(reports[reports.length - 1], reports.length - 1))}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, stepSummary(reports));
  if (failed) process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`STOP: error ${errorCode(e)}`); process.exitCode = 1; });
