import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  DEFAULT_RUN_CAP, Drainer, publicReport, RelayClient, callWithRetry, freshnessGate, freshnessVerdict, invocationKey, planSlices, requestId, runCapDecision, runCapFromEnv, resolveSweepSettings, runPool, runSweep, stepSummary, sweepDecision,
} from './parallel-sweep.mjs';

const DAY = 86_400_000;
const PERSON = 'person-placeholder';
const STARTED = '2026-10-13T12:00:00.000Z', CLOCK = Date.parse(STARTED);
const ago = (days) => new Date(CLOCK - days * DAY + 3_600_000).toISOString(); // never midnight UTC: no day grace
const fingerprint = (f) => createHash('sha256').update(JSON.stringify([f.gate_version, f.person_id, f.enabled, f.freshness_days])).digest('hex');
const policy = (days = 7) => {
  const f = {gate_version: 'prefilter_freshness_v1', person_id: PERSON, enabled: true, freshness_days: days};
  return {contract: 'prefilter_policy_v1', ...f, policy_fingerprint: fingerprint(f), frozen_at: STARTED, profile_version: 1};
};
const profile = (days = 7) => ({freshness_days: days, source_policy: {prefilter_freshness: true}, role_families: ['engineering']});

// Deterministic pseudo-random latencies, so parallel calls interleave differently per seed.
function prng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// In-memory ApplyGo service with the server contracts the runner depends on:
// request_id replay, the 25-pending backlog guard, keyset slicing, resource
// limits on big boards, failed receipts, permanent source errors and reviews.
function fakeServer({sources, gate = true, seed = 1, prof = profile()}) {
  const rand = prng(seed);
  const s = {
    run: {id: 'run-1', person_id: PERSON, status: 'running', started_at: STARTED, summary: {ingestion_contract: 'ats_ingest_v1', source_assignment: {api_scope: 'full_watchlist', api_source_ids: Object.keys(sources)}, ...(gate ? {prefilter_policy: policy()} : {})}},
    jobs: new Map(), receipts: new Map(), chains: new Map(), deferred: new Set(), ops: new Map(), reviews: [], issues: [], calls: [],
    failOnce: new Set(Object.entries(sources).filter(([, b]) => b.failOnce).map(([id]) => id)),
    inFlight: 0, maxInFlight: 0, ingestCalls: 0, parallelWorkers: new Set(),
  };
  const pending = () => [...s.jobs.values()].filter((j) => j.description_snapshot._ats_pending_review);
  const fail = (code, status = 409, details = null) => { throw Object.assign(new Error(code), {code, status, details, retryable: false}); };
  const unaccounted = () => Object.keys(sources).filter((id) => !s.receipts.has(id) && !s.deferred.has(id));
  const unattempted = () => Object.keys(sources).filter((id) => !s.receipts.has(id));
  const persist = (sourceId, postings) => {
    const ids = [];
    for (const p of postings) {
      const id = `${sourceId}-${p.ext}`;
      if (s.jobs.has(id)) continue;
      s.jobs.set(id, {id, status: 'shadow_candidate', source_posted_at: p.posted, description_snapshot: {_ats_pending_review: true, _ats_source_posted_at_confidence: p.confidence || 'high', _ats_content_hash: `h-${id}`}});
      ids.push(id);
    }
    return ids;
  };
  const handlers = {
    start_search_run: () => ({result: {search_run: s.run, resumed: false}, replayed: false}),
    get_state: () => ({profile: prof, strategy: {config: {}}, recent_runs: [s.run]}),
    get_run: () => ({...s.run, source_coverage: {unaccounted_source_ids: unaccounted()},
      api_ingestion: {unattempted_source_ids: unattempted(), in_progress_sources: [...s.chains].map(([source_id, c]) => ({source_id, next_cursor: c.cursor, slice_size: c.size})), totals: {pending_review_count: pending().length}, timing: {contract: 'ats_source_timing_v1', sources_timed: s.receipts.size, slowest_sources: []}}}),
    get_run_ingestion: (a) => {
      const rows = pending().sort((x, y) => x.id.localeCompare(y.id));
      return {totals: {pending_review_count: rows.length}, rows: rows.slice(a.offset, a.offset + a.limit)};
    },
    review_candidates_batch: (a) => {
      for (const r of a.reviews) {
        assert.equal(r.outcome, 'rejected', 'the runner never recommends'); assert.equal(r.stage, 'hard_filter');
        const job = s.jobs.get(r.job_id); if (!job?.description_snapshot._ats_pending_review) fail('review_job_not_in_run');
        job.description_snapshot._ats_pending_review = false; s.reviews.push({job_id: r.job_id, stage: r.stage, outcome: r.outcome, reason: r.reason});
      }
      return {result: {reviewed_count: a.reviews.length}, replayed: false};
    },
    record_search_method: (a) => { s.deferred.add(a.company_job_source_id); return {result: {ok: true}, replayed: false}; },
    enqueue_worker_issue: (a) => { s.issues.push(a); return {result: {issue: {fingerprint: a.fingerprint}}, replayed: false}; },
    ingest_ats_sources: async (a) => {
      const [id] = a.source_ids, board = sources[id];
      if (s.run.status !== 'running') fail('search_run_already_closed');
      if (!a.source_ids.every((x) => x in sources)) fail('source_not_assigned_to_run', 403);
      s.parallelWorkers.add(a.parallel_workers ?? null);
      if (pending().length > 25 * (a.parallel_workers ?? 1)) fail('review_backlog_blocks_ingestion', 409, {pending_review_count: pending().length});
      if (board.permanent) fail('source_not_in_person_api_universe', 403);
      s.inFlight++; s.maxInFlight = Math.max(s.maxInFlight, s.inFlight); s.ingestCalls++;
      try {
        await new Promise((r) => setTimeout(r, Math.floor(rand() * 4)));
        const limit = board.limit ?? Infinity, size = a.source_slice_size;
        if ((size ?? board.postings.length) > limit) throw Object.assign(new Error('WORKER_RESOURCE_LIMIT'), {code: 'WORKER_RESOURCE_LIMIT', status: 546});
        const timing = {retrieval_ms: 10, persist_ms: 2};
        // Detail-hydrated boards (Workday, SmartRecruiters): more postings than
        // one retrieval budget can hydrate fail the source as a recorded receipt.
        if ((size ?? board.postings.length) > (board.detailBudget ?? Infinity)) {
          const r = {source_id: id, result_status: 'failed', error: 'ats_inventory_timeout', candidate_ids: [], timing};
          s.receipts.set(id, r); s.timeouts = (s.timeouts || 0) + 1;
          if (!size) return {result: {source_results: [r]}, replayed: false};
          return {result: {slice_contract: 'ats_ingest_slice_v1', complete: false, next_cursor: a.source_cursor ?? null, retry_same_cursor: true, source_results: [r], source_slices: []}, replayed: false};
        }
        if (s.failOnce.has(id) && !size) { s.failOnce.delete(id); const r = {source_id: id, result_status: 'failed', error: 'ats_http_503', candidate_ids: [], timing}; s.receipts.set(id, r); return {result: {source_results: [r]}, replayed: false}; }
        if (!size) {
          const r = {source_id: id, result_status: 'succeeded', candidate_ids: persist(id, board.postings), timing};
          r.persisted_candidate_count = r.candidate_ids.length; s.receipts.set(id, r);
          return {result: {source_results: [r]}, replayed: false};
        }
        const chain = s.chains.get(id);
        if ((a.source_cursor ?? null) !== (chain?.cursor ?? null)) fail('source_slice_cursor_mismatch', 409, {expected_next_cursor: chain?.cursor ?? null});
        const ordered = [...board.postings].sort((x, y) => (x.ext < y.ext ? -1 : 1));
        const start = a.source_cursor ? ordered.findIndex((p) => p.ext > a.source_cursor) : 0;
        const page = ordered.slice(start, start + size), complete = start + size >= ordered.length;
        const ids = persist(id, page), slice = {source_id: id, result_status: 'succeeded', candidate_ids: ids, persisted_candidate_count: ids.length, timing};
        if (complete) { s.chains.delete(id); s.receipts.set(id, slice); return {result: {slice_contract: 'ats_ingest_slice_v1', complete: true, next_cursor: null, source_results: [slice], source_slices: []}, replayed: false}; }
        s.chains.set(id, {cursor: page[page.length - 1].ext, size});
        return {result: {slice_contract: 'ats_ingest_slice_v1', complete: false, next_cursor: page[page.length - 1].ext, source_results: [], source_slices: [slice]}, replayed: false};
      } finally { s.inFlight--; }
    },
  };
  const client = {
    async call(tool, args) {
      s.calls.push(tool);
      if (args.request_id && s.ops.has(args.request_id)) {
        const old = s.ops.get(args.request_id);
        assert.equal(old.input, JSON.stringify({...args}), 'request_id reused with different input');
        return {result: old.result, replayed: true};
      }
      const out = await handlers[tool](args);
      if (args.request_id) s.ops.set(args.request_id, {input: JSON.stringify({...args}), result: out.result});
      return out;
    },
  };
  return {s, client};
}

// 40 boards: stale and fresh postings, two big boards that only fit sliced,
// one board that fails once, one permanently unsupported source.
function fixtureSources() {
  const sources = {};
  for (let i = 0; i < 40; i++) {
    const id = `src-${String(i).padStart(2, '0')}`;
    // Mostly stale postings; a few fresh (i % 5 === 0) or low-confidence (i % 10 === 3) ones need judgment.
    sources[id] = {postings: Array.from({length: 3 + (i % 4)}, (_, k) => ({ext: `${1000 + k}`, posted: ago(k === 0 && i % 5 === 0 ? 1 : 30 + k), confidence: k === 1 && i % 10 === 3 ? 'low' : 'high'}))};
  }
  sources['src-05'].postings = Array.from({length: 240}, (_, k) => ({ext: `${5000 + k}`, posted: ago(k % 60 ? 40 : 2)}));
  sources['src-05'].limit = 100;           // whole board and a 500 slice exceed one invocation
  sources['src-17'].postings = Array.from({length: 90}, (_, k) => ({ext: `${7000 + k}`, posted: ago(60)}));
  sources['src-17'].limit = 30;            // needs halving 500 -> 250 -> 125 -> 62 -> 31 -> 25
  sources['src-23'].failOnce = true;
  sources['src-31'].permanent = true;
  return sources;
}
const decisionsOf = (s) => Object.fromEntries([...s.reviews].sort((a, b) => a.job_id.localeCompare(b.job_id)).map((r) => [r.job_id, `${r.stage}/${r.outcome}/${r.reason}`]));
const heldOf = (s) => [...s.jobs.values()].filter((j) => j.description_snapshot._ats_pending_review).map((j) => j.id).sort();
const noSleep = async () => {};

test('parallel slices produce exactly the decisions and held set of a serial sweep', async () => {
  const serial = fakeServer({sources: fixtureSources(), seed: 7});
  const serialReport = await runSweep({client: serial.client, personId: PERSON, concurrency: 1, sleep: noSleep});
  for (const seed of [1, 2, 3]) {
    const parallel = fakeServer({sources: fixtureSources(), seed});
    const report = await runSweep({client: parallel.client, personId: PERSON, concurrency: 6, sleep: noSleep});
    assert.deepEqual(decisionsOf(parallel.s), decisionsOf(serial.s), `decisions differ for seed ${seed}`);
    assert.deepEqual(heldOf(parallel.s), heldOf(serial.s), `held set differs for seed ${seed}`);
    assert.equal(report.sources_remaining, 0); assert.equal(report.outcome, serialReport.outcome);
    assert.ok(parallel.s.maxInFlight > 1 && parallel.s.maxInFlight <= 6, `bounded concurrency, saw ${parallel.s.maxInFlight}`);
  }
  assert.equal(serial.s.maxInFlight, 1);
  assert.ok(Object.keys(decisionsOf(serial.s)).length > 100, 'stale postings were rejected');
  assert.ok(Object.values(decisionsOf(serial.s)).every((d) => d.startsWith('hard_filter/rejected/') && d.includes('freshness_cap_exceeded_v1')));
});

test('every assigned source is accounted: big boards sliced, a failed fetch retried once, unsupported deferred', async () => {
  const {s, client} = fakeServer({sources: fixtureSources(), seed: 4});
  const report = await runSweep({client, personId: PERSON, concurrency: 6, sleep: noSleep});
  assert.equal(report.sources_at_start, 40); assert.equal(report.sources_remaining, 0);
  assert.equal(s.receipts.get('src-05').result_status, 'succeeded'); assert.equal(s.jobs.has('src-05-5239'), true, 'last posting of the big board saved');
  assert.equal(s.receipts.get('src-17').result_status, 'succeeded'); assert.equal([...s.jobs.keys()].filter((k) => k.startsWith('src-17-')).length, 90);
  assert.equal(s.receipts.get('src-23').result_status, 'succeeded', 'one fresh attempt after a failed receipt');
  assert.ok(s.deferred.has('src-31'));
  assert.equal(report.source_status.deferred, 1); assert.equal(report.source_status.succeeded, 39);
  // Held items: low-confidence and fresh postings. Nothing is recommended or closed.
  assert.equal(report.held_for_review, heldOf(s).length); assert.ok(report.held_for_review > 0);
  assert.equal(report.outcome, 'held_for_review');
  assert.ok(!s.calls.includes('complete_search_run'));
  assert.equal(s.issues.length, 1); assert.equal(s.issues[0].fingerprint, 'applygo-parallel-sweep-held:run-1');
  // Wall time and per-source timing are reported; server timing comes from receipts.
  assert.ok(report.timing.wall_ms >= 0); assert.equal(report.timing.sources_timed, 40);
  assert.ok(report.timing.slowest_sources.length <= 10); assert.equal(report.server_timing.contract, 'ats_source_timing_v1');
});

test('the review backlog guard stops ingestion cleanly when held items exceed the allowance', async () => {
  // No frozen freshness policy: no rule can decide, so everything is held.
  const {s, client} = fakeServer({sources: fixtureSources(), gate: false, seed: 5});
  const report = await runSweep({client, personId: PERSON, concurrency: 6, reviewWorkers: 1, sleep: noSleep});
  assert.equal(s.reviews.length, 0, 'nothing is decided without a rule');
  assert.equal(report.outcome, 'held_for_review'); assert.ok(report.sources_remaining > 0);
  assert.ok(report.held_for_review > 25); assert.equal(report.freshness_gate, 'policy_not_frozen');
  assert.equal(s.issues.length, 1);
  // A rerun continues the same run without re-fetching or deciding anything.
  const calls = s.ingestCalls;
  const again = await runSweep({client, personId: PERSON, runId: 'run-1', concurrency: 6, reviewWorkers: 1, sleep: noSleep});
  assert.equal(again.outcome, 'held_for_review'); assert.equal(s.ingestCalls, calls, 'no fetch while the backlog is over the allowance');
});

test('a rerun resumes open slice chains from the server cursor and skips accounted sources', async () => {
  const sources = {big: {postings: Array.from({length: 60}, (_, k) => ({ext: `${100 + k}`, posted: ago(90)})), limit: 30}, small: {postings: [{ext: '1', posted: ago(90)}]}};
  const {s, client} = fakeServer({sources});
  s.receipts.set('small', {source_id: 'small', result_status: 'succeeded'});
  s.chains.set('big', {cursor: '119', size: 20});
  for (let k = 0; k < 20; k++) s.jobs.set(`big-${100 + k}`, {id: `big-${100 + k}`, description_snapshot: {_ats_pending_review: false}});
  const report = await runSweep({client, personId: PERSON, runId: 'run-1', concurrency: 6, sleep: noSleep});
  assert.equal(report.sources_at_start, 1); assert.equal(report.sources_remaining, 0);
  assert.equal(s.ingestCalls, 2, 'two 20-posting slices from cursor 119, no restart');
  assert.equal(report.outcome, 'sources_complete');
});

test('a closed run is never ingested into', async () => {
  const {s, client} = fakeServer({sources: fixtureSources()});
  s.run.status = 'completed';
  const report = await runSweep({client, personId: PERSON, runId: 'run-1', sleep: noSleep});
  assert.equal(report.outcome, 'run_closed'); assert.equal(s.ingestCalls, 0);
});

test('each invocation asks the server to start or resume; a later firing follows the currently open run', async () => {
  // Server model of start_search_run: resume the running sweep, insert only when none runs.
  const runs = [{id: 'run-a', person_id: PERSON, status: 'running', started_at: STARTED, summary: {ingestion_contract: 'ats_ingest_v1', source_assignment: {api_scope: 'full_watchlist'}}}];
  const ops = new Map(); let inserts = 0;
  const open = () => runs.find((r) => r.status === 'running');
  const client = {async call(tool, args) {
    if (args.request_id && ops.has(args.request_id)) return {result: ops.get(args.request_id), replayed: true};
    let result;
    if (tool === 'start_search_run') {
      let run = open(); const resumed = Boolean(run);
      if (!run) { run = {id: `run-${++inserts}`, person_id: PERSON, status: 'running', started_at: STARTED, summary: {ingestion_contract: 'ats_ingest_v1', source_assignment: {api_scope: 'full_watchlist'}}}; runs.push(run); }
      result = {search_run: run, resumed};
    } else if (tool === 'get_run') return {...runs.find((r) => r.id === args.run_id), source_coverage: {unaccounted_source_ids: []}, api_ingestion: {unattempted_source_ids: [], in_progress_sources: []}};
    else if (tool === 'get_state') return {profile: profile(), strategy: {config: {}}, recent_runs: [...runs].reverse()};
    else if (tool === 'get_run_ingestion') return {rows: [], totals: {pending_review_count: 0}};
    else throw new Error(`unexpected ${tool}`);
    if (args.request_id) ops.set(args.request_id, result);
    return {result, replayed: false};
  }};
  const first = await runSweep({client, personId: PERSON, startKey: 'gha-100-1', sleep: noSleep, now: () => CLOCK + 11 * 3_600_000});
  assert.equal(first.run_id, 'run-a', 'a run opened elsewhere is continued, not duplicated');
  // Later the same day the funnel closes run-a; the next firing starts a fresh sweep.
  runs[0].status = 'completed';
  const second = await runSweep({client, personId: PERSON, startKey: 'gha-101-1', sleep: noSleep, now: () => CLOCK + 11 * 3_600_000});
  assert.equal(second.run_id, 'run-1'); assert.equal(second.outcome, 'sources_complete');
  const third = await runSweep({client, personId: PERSON, startKey: 'gha-102-1', sleep: noSleep, now: () => CLOCK + 11 * 3_600_000});
  assert.equal(third.run_id, 'run-1', 'the open run is resumed'); assert.equal(inserts, 1, 'never a duplicate run');
  // A retry of the same invocation replays its own start, nothing more.
  assert.equal((await runSweep({client, personId: PERSON, startKey: 'gha-101-1', sleep: noSleep, now: () => CLOCK + 11 * 3_600_000})).run_id, 'run-1');
  assert.equal(invocationKey({GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2'}), 'gha-42-2');
  assert.equal(invocationKey({}, () => CLOCK), `local-${STARTED}`);
});

test('the time budget stops dispatching new sources and leaves the run resumable', async () => {
  const {s, client} = fakeServer({sources: fixtureSources()});
  let t = 0;
  const report = await runSweep({client, personId: PERSON, concurrency: 2, maxMinutes: 1, now: () => (t += 20_000), sleep: noSleep});
  assert.equal(report.outcome, 'time_budget'); assert.ok(report.sources_remaining > 0); assert.ok(report.source_status.not_started > 0);
  assert.equal(s.run.status, 'running');
});

test('slices are contiguous, cover every source once and are reproducible', () => {
  const ids = Array.from({length: 742}, (_, i) => `s${i}`);
  const slices = planSlices(ids, 24);
  assert.equal(slices.length, 24); assert.deepEqual(slices.flat(), ids); assert.deepEqual(planSlices(ids, 24), slices);
  assert.deepEqual(planSlices(['a', 'b'], 6), [['a'], ['b']]); assert.deepEqual(planSlices([], 6), []);
});

test('the pool never runs more than its concurrency', async () => {
  let active = 0, peak = 0;
  await runPool(Array.from({length: 30}, (_, i) => i), 6, async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 2)); active--; });
  assert.equal(peak, 6);
});

test('the drainer serializes drains and coalesces queued requests', async () => {
  let runs = 0, concurrent = 0, peak = 0;
  const d = new Drainer(async () => { runs++; concurrent++; peak = Math.max(peak, concurrent); await new Promise((r) => setTimeout(r, 5)); concurrent--; return runs; });
  const first = d.request();
  assert.equal(d.request(), first, 'a request before the drain starts shares it');
  await new Promise((r) => setTimeout(r, 1)); // the first drain is now running
  const later = [d.request(), d.request(), d.request()];
  assert.ok(later.every((p) => p === later[0]) && later[0] !== first, 'requests during a running drain share one queued drain');
  assert.deepEqual(await Promise.all([first, ...later]), [1, 2, 2, 2]);
  assert.equal(peak, 1); assert.equal(runs, 2);
});

test('freshness uses only the frozen, still-current policy and high-confidence dates', () => {
  const run = {started_at: STARTED, summary: {prefilter_policy: policy(7)}};
  const gate = freshnessGate(run, PERSON, profile(7));
  assert.equal(gate.active, true);
  const job = (posted, extra = {}) => ({source_posted_at: posted, description_snapshot: {_ats_source_posted_at_confidence: 'high'}, ...extra});
  assert.equal(freshnessVerdict(job(ago(8)), gate), 'stale');
  assert.equal(freshnessVerdict(job(new Date(CLOCK - 7 * DAY).toISOString()), gate), 'fresh', 'exactly the cap is not stale');
  // A midnight-UTC (day precision) date gets the server's two-day grace.
  assert.equal(freshnessVerdict(job('2026-10-05T00:00:00.000Z'), gate), 'fresh', '8.5 days is inside 7 + 2 days');
  assert.equal(freshnessVerdict(job('2026-10-04T00:00:00.000Z'), gate), 'stale', '9.5 days is beyond 7 + 2 days');
  assert.equal(freshnessVerdict(job(ago(90), {description_snapshot: {_ats_source_posted_at_confidence: 'low'}}), gate), 'unknown');
  assert.equal(freshnessVerdict(job('not a date'), gate), 'unknown');
  assert.equal(freshnessGate(run, PERSON, {...profile(7), freshness_days: 14}).reason, 'policy_changed_since_freeze');
  assert.equal(freshnessGate(run, PERSON, {...profile(7), source_policy: {}}).reason, 'policy_changed_since_freeze');
  assert.equal(freshnessGate(run, 'someone-else', profile(7)).reason, 'policy_not_frozen');
  assert.equal(freshnessGate({...run, started_at: '2026-10-12T00:00:00Z'}, PERSON, profile(7)).reason, 'policy_clock_invalid');
  assert.equal(freshnessGate({started_at: STARTED, summary: {prefilter_policy: {...policy(7), freshness_days: 30}}}, PERSON, profile(30)).reason, 'policy_fingerprint_invalid');
});

test('rules reject only on explicit policy and never recommend; legacy freshness keys are ignored', () => {
  const rules = {gate: {active: false}, profile: {freshness: {max_age_days: 1}, hard_filters: {max_age_days: 1}}, strategy: {max_age_days: 1}, clockMs: CLOCK};
  // An old low-confidence date is not rejected by the operator's unconfirmed freshness keys.
  assert.equal(sweepDecision({source_posted_at: ago(400), description_snapshot: {}}, rules), null);
  const applied = sweepDecision({status: 'applied'}, rules);
  assert.equal(applied.stage, 'hard_filter'); assert.equal(applied.outcome, 'rejected');
  const pay = sweepDecision({salary_max: 90000}, {...rules, profile: {ranking_policy: {hard_filters: {min_base_salary: 150000}}}});
  assert.match(pay.reason, /below canonical floor/);
  // The canonical compensation gate applies to a salary parsed from the description; missing pay never rejects.
  const comp = {...rules, profile: {compensation: {range_max_min_usd: 150000}}};
  assert.match(sweepDecision({salary_max: '140000', salary_currency: 'USD', description_snapshot: {_salary_source: 'description'}}, comp).reason, /below canonical floor 150000/);
  assert.equal(sweepDecision({salary_max: null, description_snapshot: {}}, comp), null);
  assert.equal(sweepDecision({salary_max: '160000', description_snapshot: {}}, comp), null);
  for (const d of [applied, pay]) assert.notEqual(d.outcome, 'recommended');
});

test('request ids are run-scoped, input-stable and salted only for deliberate re-attempts', () => {
  const a = requestId('run-a', 'ingest_ats_sources', {source_ids: ['x'], person_id: 'p'});
  assert.equal(a, requestId('run-a', 'ingest_ats_sources', {person_id: 'p', source_ids: ['x'], request_id: 'ignored'}));
  assert.notEqual(a, requestId('run-b', 'ingest_ats_sources', {source_ids: ['x'], person_id: 'p'}));
  assert.notEqual(a, requestId('run-a', 'ingest_ats_sources', {source_ids: ['x'], person_id: 'p'}, 'retry1'));
  assert.match(a, /^sweep:run-a:ingest_ats_sources:/);
});

test('transient failures retry with the same request id; deterministic ones do not', async () => {
  const seen = [];
  const flaky = {n: 0, async call(tool, args) { seen.push(args.request_id); if (++this.n < 3) throw Object.assign(new Error('x'), {code: 'applygo_operation_failed', retryable: true}); return {ok: true}; }};
  assert.deepEqual(await callWithRetry(flaky, 'get_run', {request_id: 'r1'}, {sleep: noSleep}), {ok: true});
  assert.deepEqual(seen, ['r1', 'r1', 'r1']);
  const hard = {n: 0, async call() { this.n++; throw Object.assign(new Error('x'), {code: 'database_validation_failed', retryable: false}); }};
  await assert.rejects(callWithRetry(hard, 'get_run', {}, {sleep: noSleep}), /x/); assert.equal(hard.n, 1);
  const limit = {n: 0, async call() { this.n++; throw Object.assign(new Error('x'), {code: 'WORKER_RESOURCE_LIMIT', status: 546, retryable: true}); }};
  await assert.rejects(callWithRetry(limit, 'ingest_ats_sources', {}, {sleep: noSleep})); assert.equal(limit.n, 1, 'a resource limit is resized, not retried unchanged');
});

test('the relay client uses a cached OIDC token and maps relay responses to tool results and errors', async () => {
  const requests = [];
  const exp = Math.floor(Date.parse('2026-10-13T12:10:00Z') / 1000);
  const jwt = `x.${Buffer.from(JSON.stringify({exp})).toString('base64url')}.y`;
  const replies = [
    {status: 200, body: {relay: 'github_oidc', upstream_status: 200, result: {ok: true, tool: 'get_run', result: {id: 'run-1'}}}},
    {status: 409, body: {relay: 'github_oidc', upstream_status: 409, result: {ok: false, tool: 'ingest_ats_sources', error: 'review_backlog_blocks_ingestion', retryable: false, details: {pending_review_count: 30}}}},
    {status: 546, body: {relay: 'github_oidc', upstream_status: 546, result: {error: 'invalid_applygo_mcp_response', status: 546}}},
    {status: 403, body: {relay: 'github_oidc', error: 'sweep_tool_not_allowed'}},
    {status: 503, body: null},
  ];
  const fetchImpl = async (url, init = {}) => {
    requests.push({url: String(url), init});
    if (String(url).startsWith('https://token.example')) return Response.json({value: jwt});
    const {status, body} = replies.shift();
    return new Response(body ? JSON.stringify(body) : 'gateway', {status});
  };
  const relayUrl = 'https://br-fixture-githubrelay.compute.c-0.region.aws.neon.tech';
  const client = new RelayClient({relayUrl, env: {ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example/req?x=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token'}, fetchImpl, now: () => Date.parse('2026-10-13T12:00:00Z')});
  assert.deepEqual(await client.call('get_run', {person_id: PERSON, run_id: 'run-1'}), {id: 'run-1'});
  await assert.rejects(client.call('ingest_ats_sources', {person_id: PERSON}), (e) => e.code === 'review_backlog_blocks_ingestion' && e.details.pending_review_count === 30 && !e.retryable);
  await assert.rejects(client.call('ingest_ats_sources', {person_id: PERSON}), (e) => e.code === 'WORKER_RESOURCE_LIMIT' && e.status === 546);
  await assert.rejects(client.call('complete_search_run', {person_id: PERSON}), (e) => e.code === 'sweep_tool_not_allowed' && !e.retryable);
  await assert.rejects(client.call('get_run', {person_id: PERSON}), (e) => e.code === 'http_503' && e.retryable);
  const tokenCalls = requests.filter((r) => r.url.startsWith('https://token.example'));
  assert.equal(tokenCalls.length, 1, 'token reused until close to expiry');
  assert.match(tokenCalls[0].url, /audience=applygo-ats-sweep/);
  const relay = requests.find((r) => r.url === relayUrl);
  assert.deepEqual(JSON.parse(relay.init.body), {op: 'applygo_tool', person_id: PERSON, tool: 'get_run', arguments: {person_id: PERSON, run_id: 'run-1'}});
  assert.equal(relay.init.headers.authorization, `Bearer ${jwt}`);
  assert.throws(() => new RelayClient({relayUrl, env: {}}), /github_oidc_unavailable/);
});

test('the relay client targets only a Neon Functions relay URL', () => {
  const env = {ACTIONS_ID_TOKEN_REQUEST_URL: 'x', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'y'};
  const neon = 'https://br-fixture-githubrelay.compute.c-0.ap-southeast-1.aws.neon.tech';
  assert.equal(new RelayClient({relayUrl: `${neon}/`, env}).url, neon);
  for (const relayUrl of ['', undefined, 'https://example.supabase.co', 'http://br-x-githubrelay.compute.c.neon.tech', 'https://evil.example', 'https://br-x.compute.c.neon.tech.evil.example', 'https://br-x-githubrelay.compute.c.neon.tech/path'])
    assert.throws(() => new RelayClient({relayUrl, env}), /relay_url_invalid/, relayUrl);
});

test('the step summary carries counts and timing only', () => {
  const md = stepSummary([{run_id: 'run-1', outcome: 'held_for_review', sources_at_start: 742, sources_remaining: 0, rejected_hard_filter: 600, held_for_review: 14, timing: {wall_ms: 3_600_000, p90_ms: 12_000}}, {person_id: PERSON, outcome: 'error'}]);
  assert.match(md, /\| run-1 \| held_for_review \| 742 \| 0 \| 600 \| 14 \| 3600 s \| 12 s \|/);
  assert.doesNotMatch(md, /person-placeholder/);
});

test('the SWEEP log line names no person: a position label, outcome, run_cap and run_id stay machine-readable', () => {
  const capped = {contract: 'parallel_sweep_v1', person_id: PERSON, run_id: null, outcome: 'run_cap_deferred', run_cap: {allowed: false, reason: 'min_gap', runs_today: 1, next_allowed_at: '2026-11-05T19:54:00.000Z'}};
  const line = publicReport(capped, 1);
  assert.deepEqual(line, {person: 2, contract: 'parallel_sweep_v1', run_id: null, outcome: 'run_cap_deferred', run_cap: capped.run_cap, timing: undefined});
  const done = publicReport({person_id: PERSON, run_id: 'run-1', outcome: 'sources_complete', timing: {wall_ms: 5, slowest_sources: [{source_id: 'src-1', ms: 4, server_ms: 3, slices: 1, status: 'succeeded'}]}}, 0);
  assert.deepEqual([done.person, done.run_id, done.outcome], [1, 'run-1', 'sources_complete']);
  assert.deepEqual(done.timing.slowest_sources, [{source_id: 'src-1', ms: 4, status: 'succeeded'}]);
  const error = publicReport({person_id: PERSON, outcome: 'error', error: 'relay_timeout'}, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(error)), {person: 1, outcome: 'error', error: 'relay_timeout'});
  for (const r of [line, done, error]) assert.doesNotMatch(JSON.stringify(r), /person-placeholder|person_id/);
});

test('a board that outruns the retrieval budget is sliced, and a timed-out slice is retried smaller', async () => {
  // Intuitive-sized SmartRecruiters board: 1,711 postings, ~600 details fit one call.
  const sources = {
    big: {postings: Array.from({length: 1711}, (_, k) => ({ext: `${100000 + k}`, posted: ago(90)})), detailBudget: 600},
    // Only 200 fit: 500 times out, then 250 times out, then 125 succeeds.
    tight: {postings: Array.from({length: 300}, (_, k) => ({ext: `${300000 + k}`, posted: ago(90)})), detailBudget: 200},
    small: {postings: [{ext: '1', posted: ago(90)}], detailBudget: 600},
  };
  const {s, client} = fakeServer({sources});
  const report = await runSweep({client, personId: PERSON, concurrency: 2, sleep: noSleep});
  assert.equal(report.sources_remaining, 0); assert.equal(report.source_status.succeeded, 3);
  for (const id of ['big', 'tight']) {
    assert.equal(s.receipts.get(id).result_status, 'succeeded');
    assert.equal([...s.jobs.keys()].filter((k) => k.startsWith(`${id}-`)).length, sources[id].postings.length, `${id}: every posting saved`);
  }
  // big: one whole-board timeout; tight: whole board, 500 and 250 time out.
  assert.equal(s.timeouts, 4);
});
test('a timeout at the slice floor fails the source instead of looping', async () => {
  const {s, client} = fakeServer({sources: {huge: {postings: Array.from({length: 100}, (_, k) => ({ext: `${k + 10}`, posted: ago(90)})), detailBudget: 10}}});
  const report = await runSweep({client, personId: PERSON, concurrency: 1, sleep: noSleep});
  assert.equal(report.source_status.failed, 1); assert.equal(s.receipts.get('huge').result_status, 'failed');
  // whole board, then 500, 250, 125, 62, 31, 25: seven attempts, then the floor.
  assert.equal(s.ingestCalls, 7);
});

test('the sweep declares its review workers so the server allowance scales with reviewer capacity', async () => {
  const held = async (reviewWorkers) => {
    const {s, client} = fakeServer({sources: fixtureSources(), gate: false, seed: 5});
    const report = await runSweep({client, personId: PERSON, concurrency: 6, reviewWorkers, sleep: noSleep});
    return {report, s};
  };
  const one = await held(1), six = await held(undefined);
  assert.deepEqual([...one.s.parallelWorkers], [1]);
  assert.deepEqual([...six.s.parallelWorkers], [6], 'default is 6 review workers');
  assert.equal(six.report.review_workers, 6);
  assert.ok(six.s.ingestCalls >= one.s.ingestCalls, 'a larger allowance never fetches less');
  const capped = await held(20);
  assert.deepEqual([...capped.s.parallelWorkers], [8], 'never above the server maximum of 8');
});

// ---------- run cap ----------
const NOW = Date.parse('2026-11-05T14:00:00.000Z');
const fullRun = (started_at, status = 'completed') => ({id: `r-${started_at}`, status, started_at, summary: {ingestion_contract: 'ats_ingest_v1', source_assignment: {api_scope: 'full_watchlist'}}});

test('the run cap always allows continuing an open full-watchlist run', () => {
  const runs = [fullRun('2026-11-05T13:30:00.000Z', 'running'), fullRun('2026-11-05T09:00:00.000Z'), fullRun('2026-11-05T05:00:00.000Z'), fullRun('2026-11-05T01:00:00.000Z')];
  assert.deepEqual(runCapDecision(runs, {nowMs: NOW}), {allowed: true, reason: 'resume_open_run'});
});

test('the run cap defers a new run within 10 hours of the newest start', () => {
  const d = runCapDecision([fullRun('2026-11-05T06:00:00.000Z')], {nowMs: NOW});
  assert.equal(d.allowed, false); assert.equal(d.reason, 'min_gap'); assert.equal(d.runs_today, 1);
  assert.equal(d.next_allowed_at, '2026-11-05T16:00:00.000Z');
  assert.equal(runCapDecision([fullRun('2026-11-05T03:59:00.000Z')], {nowMs: NOW}).allowed, true);
});

test('the run cap defers a third run in one UTC day and counts only today', () => {
  const two = ['2026-11-05T00:10:00.000Z', '2026-11-05T03:00:00.000Z'].map((t) => fullRun(t));
  const d = runCapDecision(two, {nowMs: NOW});
  assert.deepEqual([d.allowed, d.reason, d.runs_today, d.next_allowed_at], [false, 'daily_cap', 2, '2026-11-06T00:00:00.000Z']);
  // Runs from yesterday do not count toward today's cap.
  const yesterday = ['2026-11-04T09:00:00.000Z', '2026-11-04T20:57:00.000Z', '2026-11-05T03:00:00.000Z'].map((t) => fullRun(t));
  assert.deepEqual(runCapDecision(yesterday, {nowMs: NOW}), {allowed: true, reason: 'new_run_allowed', runs_today: 1, newest_started_at: '2026-11-05T03:00:00.000Z'});
  // Both limits hit: the later of the two times wins.
  const both = runCapDecision([fullRun('2026-11-05T00:10:00.000Z'), fullRun('2026-11-05T12:00:00.000Z')], {nowMs: NOW});
  assert.deepEqual([both.reason, both.next_allowed_at], ['daily_cap+min_gap', '2026-11-06T00:00:00.000Z']);
});

test('the run cap ignores other run kinds, fails closed without recent runs, and 0 disables a limit', () => {
  const lane = {...fullRun('2026-11-05T13:00:00.000Z', 'running'), summary: {ingestion_contract: 'lane_v1'}};
  assert.equal(runCapDecision([lane], {nowMs: NOW}).reason, 'new_run_allowed');
  assert.deepEqual(runCapDecision(undefined, {nowMs: NOW}), {allowed: false, reason: 'recent_runs_unavailable'});
  const recent = [fullRun('2026-11-05T13:00:00.000Z')];
  assert.equal(runCapDecision(recent, {nowMs: NOW, minGapHours: 0}).allowed, true);
  assert.deepEqual(runCapFromEnv({}), {...DEFAULT_RUN_CAP});
  assert.deepEqual(runCapFromEnv({APPLYGO_SWEEP_MAX_RUNS_PER_DAY: '0', APPLYGO_SWEEP_MIN_RUN_GAP_HOURS: '6'}), {maxPerDay: 0, minGapHours: 6});
  assert.deepEqual(runCapFromEnv({APPLYGO_SWEEP_MAX_RUNS_PER_DAY: 'junk'}), {maxPerDay: 0, minGapHours: 10});
});

test('a capped firing never calls start_search_run; an open run is continued', async () => {
  const calls = [];
  const client = {call: async (tool) => {
    calls.push(tool);
    if (tool === 'get_state') return {profile: {}, strategy: {config: {}}, recent_runs: [fullRun('2026-11-05T09:54:00.000Z')]};
    throw new Error(`unexpected ${tool}`);
  }};
  const logs = [];
  const report = await runSweep({client, personId: PERSON, now: () => NOW, sleep: noSleep, log: (m) => logs.push(m)});
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^RUN_CAP \{"runs_today":/);
  assert.doesNotMatch(logs.join('\n'), /person-placeholder|person_id/);
  assert.equal(report.outcome, 'run_cap_deferred'); assert.equal(report.run_cap.reason, 'min_gap'); assert.equal(report.run_id, null);
  assert.deepEqual(calls, ['get_state']);
  assert.match(stepSummary([report]), /run_cap_deferred \(min_gap, next 2026-11-05T19:54:00.000Z\)/);

  const {client: open, s} = fakeServer({sources: {a: {postings: []}}});
  const resumed = await runSweep({client: open, personId: PERSON, sleep: noSleep});
  assert.notEqual(resumed.outcome, 'run_cap_deferred');
  assert.ok(s.calls.includes('start_search_run'));
});

test('the people and the sweep policy come from the database plan; env and options override them', () => {
  const plan = {person_ids: ['alex', 'blair'], sweep_policy: {max_runs_per_day: 3, min_run_gap_hours: 6, concurrency: 4}};
  assert.deepEqual(resolveSweepSettings({env: {}, plan}), {people: ['alex', 'blair'], source: 'database', concurrency: 4, runCap: {maxPerDay: 3, minGapHours: 6}});
  // An empty variable (a workflow without the repository variable) is not an override.
  const empty = {APPLYGO_SWEEP_PERSON_IDS: '', APPLYGO_SWEEP_CONCURRENCY: '', APPLYGO_SWEEP_MAX_RUNS_PER_DAY: '', APPLYGO_SWEEP_MIN_RUN_GAP_HOURS: ''};
  assert.deepEqual(resolveSweepSettings({env: empty, plan}), {people: ['alex', 'blair'], source: 'database', concurrency: 4, runCap: {maxPerDay: 3, minGapHours: 6}});
  const env = {APPLYGO_SWEEP_PERSON_IDS: 'blair', APPLYGO_SWEEP_CONCURRENCY: '8', APPLYGO_SWEEP_MAX_RUNS_PER_DAY: '0'};
  assert.deepEqual(resolveSweepSettings({env, plan}), {people: ['blair'], source: 'override', concurrency: 8, runCap: {maxPerDay: 0, minGapHours: 6}});
  assert.deepEqual(resolveSweepSettings({personOption: 'alex', env, plan, options: {concurrency: '2'}}).people, ['alex']);
  assert.equal(resolveSweepSettings({personOption: 'alex', env, plan, options: {concurrency: '2'}}).concurrency, 2);
  // No plan (an older relay) and no people: nobody, with the product defaults.
  assert.deepEqual(resolveSweepSettings({env: {}, plan: null}), {people: [], source: 'none', concurrency: 6, runCap: {...DEFAULT_RUN_CAP}});
  // Nobody marked in the database sweeps nobody; it never falls back to a guessed person.
  assert.deepEqual(resolveSweepSettings({env: {}, plan: {person_ids: [], sweep_policy: null}}).people, []);
  assert.deepEqual(runCapFromEnv({}, {max_runs_per_day: 1, min_run_gap_hours: 0}), {maxPerDay: 1, minGapHours: 0});
});

test('the relay client reads the sweep plan with the sweep identity and no person', async () => {
  const requests = [];
  const plan = {contract: 'sweep_plan_v1', person_ids: ['alex'], sweep_policy: {max_runs_per_day: 2, min_run_gap_hours: 10, concurrency: 6}};
  const replies = [{status: 200, body: {relay: 'github_oidc', upstream_status: 200, result: {ok: true, op: 'sweep_plan', result: plan}}}, {status: 501, body: {relay: 'github_oidc', result: {error: 'control_surface_not_available'}}}];
  const fetchImpl = async (url, init = {}) => {
    requests.push({url: String(url), init});
    if (String(url).startsWith('https://token.example')) return Response.json({value: 'a.b.c'});
    const {status, body} = replies.shift();
    return new Response(JSON.stringify(body), {status});
  };
  const relayUrl = 'https://br-fixture-githubrelay.compute.c-0.region.aws.neon.tech';
  const client = new RelayClient({relayUrl, env: {ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example/req', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't'}, fetchImpl});
  assert.deepEqual(await client.plan(), plan);
  assert.deepEqual(JSON.parse(requests.find((r) => r.url === relayUrl).init.body), {op: 'sweep_plan'});
  await assert.rejects(client.plan(), (e) => e.code === 'control_surface_not_available');
});
