import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  DEFAULT_THRESHOLDS, PRICES, STATE_VERSION, alertMessages, billingPeriod, evaluate, fetchProject, monthlyCost, parseSpikeGb, parseThresholds,
  projectUsage, reportLines, run, stepSummary, transferJump, usableBaseline, usageFromProject,
} from './neon-cost-check.mjs';

const HOUR = 3_600_000;
const PROJECT_ID = 'example-project-123456';
const API_KEY = 'neon-test-key';
// December has 31 days; the reference numbers in costs.md are from a December.
const PERIOD = {consumption_period_start: '2026-12-01T00:00:00Z', consumption_period_end: '2027-01-01T00:00:00Z'};
const NOW = Date.parse('2026-12-11T00:00:00Z'); // 10 days into the period
const project = (transferGb, cuHours, extra = {}) => ({
  id: PROJECT_ID, name: 'applygo', ...PERIOD,
  data_transfer_bytes: Math.round(transferGb * 1e9), compute_time_seconds: Math.round(cuHours * 3600), ...extra,
});
const state = (hoursAgo, transferGb, cuHours, extra = {}) => ({
  version: STATE_VERSION, at: new Date(NOW - hoursAgo * HOUR).toISOString(), period_start: '2026-12-01T00:00:00.000Z',
  transfer_gb: transferGb, compute_cu_hours: cuHours, alerted: [], ...extra,
});
const close = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≈ ${expected}`);

test('monthly cost follows the costs.md formula', () => {
  close(monthlyCost({transferGb: 300, computeCuHours: 65}), 65 * 0.106 + 3); // transfer inside the included 500 GB
  close(monthlyCost({transferGb: 700, computeCuHours: 100}), 200 * 0.10 + 100 * 0.106 + 3);
  close(monthlyCost({transferGb: 0, computeCuHours: 0}), PRICES.storageUsd);
});

test('thresholds and spike limit parse with safe defaults', () => {
  assert.deepEqual(parseThresholds(undefined), [...DEFAULT_THRESHOLDS]);
  assert.deepEqual(parseThresholds(''), [20, 30, 40]);
  assert.deepEqual(parseThresholds(' 50, 15,15 ,25.5'), [15, 25.5, 50]);
  for (const bad of ['abc', '20,-1', '0', ',,'])
    assert.throws(() => parseThresholds(bad), /APPLYGO_COST_THRESHOLDS/);
  assert.equal(parseSpikeGb(undefined), 15);
  assert.equal(parseSpikeGb('7.5'), 7.5);
  assert.throws(() => parseSpikeGb('-3'), /APPLYGO_COST_SPIKE_GB/);
});

test('billing period comes from Neon, else the UTC calendar month', () => {
  const usage = usageFromProject(project(1, 1));
  assert.deepEqual(billingPeriod(NOW, usage), {start: Date.parse('2026-12-01T00:00:00Z'), end: Date.parse('2027-01-01T00:00:00Z')});
  assert.deepEqual(billingPeriod(Date.parse('2026-02-14T05:00:00Z'), {}), {start: Date.parse('2026-02-01T00:00:00Z'), end: Date.parse('2026-03-01T00:00:00Z')});
  assert.deepEqual(billingPeriod(NOW, {periodStart: 'garbage', periodEnd: null}).start, Date.parse('2026-12-01T00:00:00Z'));
});

test('usage counters are read from the project object and validated', () => {
  const u = usageFromProject(project(12.5, 40));
  close(u.transferGb, 12.5);
  close(u.computeCuHours, 40);
  assert.throws(() => usageFromProject({}), /counters/);
  assert.throws(() => usageFromProject({data_transfer_bytes: -1, compute_time_seconds: 3}), /counters/);
});

test('without a baseline the projection uses the period average', () => {
  const usage = usageFromProject(project(100, 20)); // 10 of 31 days
  const period = billingPeriod(NOW, usage);
  const p = projectUsage(usage, {now: NOW, period, baseline: null});
  assert.equal(p.method, 'period_average');
  close(p.transferGb, 310);
  close(p.computeCuHours, 62);
  // Hour one of the period counts as a full day instead of extrapolating ×744.
  const early = projectUsage(usageFromProject(project(1, 0.5)), {now: Date.parse('2026-12-01T01:00:00Z'), period, baseline: null});
  close(early.transferGb, 31);
});

test('with a baseline the projection uses the recent rate', () => {
  const usage = usageFromProject(project(100, 20));
  const period = billingPeriod(NOW, usage);
  const baseline = usableBaseline(state(24, 90, 18), {now: NOW, period});
  assert.equal(baseline.hours, 24);
  const p = projectUsage(usage, {now: NOW, period, baseline});
  assert.equal(p.method, 'last_change');
  close(p.transferGb, 100 + 10 * 21); // 21 days left at 10 GB/day
  close(p.computeCuHours, 20 + 2 * 21);
  // Too fresh, too old, another period or another version: no baseline.
  assert.equal(usableBaseline(state(2, 90, 18), {now: NOW, period}), null);
  assert.equal(usableBaseline(state(100, 90, 18), {now: NOW, period}), null);
  assert.equal(usableBaseline(state(24, 90, 18, {period_start: '2026-11-01T00:00:00.000Z'}), {now: NOW, period}), null);
  assert.equal(usableBaseline(state(24, 90, 18, {version: 99}), {now: NOW, period}), null);
  assert.equal(usableBaseline(null, {now: NOW, period}), null);
});

test('transfer jump is scaled to 24 hours', () => {
  assert.equal(transferJump({transferGb: 10}, null), null);
  close(transferJump({transferGb: 30}, {hours: 12, transferGb: 20}), 20);
  close(transferJump({transferGb: 20}, {hours: 24, transferGb: 25}), 0);
});

test('reference-installation numbers stay quiet', () => {
  // About 10 GB/day and 2.1 CU-hours/day: about $10 a month.
  const r = evaluate({usage: usageFromProject(project(100, 21)), now: NOW, previous: state(24, 90, 18.9)});
  assert.ok(r.projectedUsd > 9 && r.projectedUsd < 12, String(r.projectedUsd));
  assert.deepEqual(r.crossed, []);
  assert.equal(r.spike, false);
  assert.equal(r.alert, false);
});

test('each threshold alerts once per billing period', () => {
  // 60 CU-hours in 10 days → 186 projected → about $22.7: crosses $20.
  const first = evaluate({usage: usageFromProject(project(100, 60)), now: NOW});
  assert.deepEqual(first.crossed, [20]);
  assert.deepEqual(first.newAlerts, [20]);
  assert.equal(first.alert, true);
  assert.deepEqual(first.state.alerted, [20]);
  // Next day, still over $20: no repeat.
  const next = evaluate({usage: usageFromProject(project(110, 66)), now: NOW + 24 * HOUR, previous: first.state});
  assert.deepEqual(next.crossed, [20]);
  assert.deepEqual(next.newAlerts, []);
  assert.equal(next.alert, false);
  // A busy day pushes the projection past $30 and $40 at once: both new.
  const busy = evaluate({usage: usageFromProject(project(120, 106)), now: NOW + 48 * HOUR, previous: next.state});
  assert.deepEqual(busy.newAlerts, [30, 40]);
  assert.deepEqual(busy.state.alerted, [20, 30, 40]);
  // A new billing period forgets the old alerts.
  const january = {...project(5, 8), consumption_period_start: '2027-01-01T00:00:00Z', consumption_period_end: '2027-02-01T00:00:00Z'};
  const jan = evaluate({usage: usageFromProject(january), now: Date.parse('2027-01-02T00:00:00Z'), previous: busy.state});
  assert.deepEqual(jan.state.alerted, jan.crossed);
});

test('custom thresholds and a transfer spike alert', () => {
  const r = evaluate({usage: usageFromProject(project(130, 21)), now: NOW, previous: state(24, 100, 18.9), thresholds: [5], spikeGb: 15});
  assert.deepEqual(r.newAlerts, [5]);
  close(r.jumpGb, 30);
  assert.equal(r.spike, true);
  const messages = alertMessages(r);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /jumped 30\.0 GB in 24 hours/);
});

test('output is public-log safe: amounts only, no project identifiers', () => {
  const r = evaluate({usage: usageFromProject(project(130, 60)), now: NOW, previous: state(24, 100, 54)});
  const text = [...reportLines(r), ...alertMessages(r), stepSummary(r), JSON.stringify(r.state)].join('\n');
  assert.doesNotMatch(text, new RegExp(PROJECT_ID));
  assert.doesNotMatch(text, /applygo"|neon-test-key/);
  assert.match(stepSummary(r), /## ApplyGo cost check: ALERT/);
  assert.deepEqual(Object.keys(r.state).sort(), ['alerted', 'at', 'compute_cu_hours', 'period_start', 'transfer_gb', 'version']);
});

// ---------- network layer with a fake fetch ----------

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({url, auth: init?.headers?.authorization});
    const path = url.replace('https://console.neon.tech/api/v2', '');
    const answer = routes[path];
    const next = Array.isArray(answer) ? answer.shift() : answer;
    if (next === undefined) return {ok: false, status: 404, json: async () => ({})};
    if (next instanceof Error) throw next;
    if (typeof next === 'number') return {ok: false, status: next, json: async () => ({message: `secret ${PROJECT_ID}`})};
    return {ok: true, status: 200, json: async () => next};
  };
  return {impl, calls};
}
const noWait = async () => {};

test('fetchProject reads the configured project or the only visible one', async () => {
  const one = fakeFetch({[`/projects/${PROJECT_ID}`]: {project: project(1, 2)}});
  const p = await fetchProject({apiKey: API_KEY, projectId: PROJECT_ID, fetchImpl: one.impl, wait: noWait});
  assert.equal(p.data_transfer_bytes, 1e9);
  assert.equal(one.calls[0].auth, `Bearer ${API_KEY}`);

  const only = fakeFetch({'/projects?limit=10': {projects: [{id: PROJECT_ID}]}, [`/projects/${PROJECT_ID}`]: {project: project(1, 2)}});
  const seen = [];
  await fetchProject({apiKey: API_KEY, projectId: '', fetchImpl: only.impl, wait: noWait, onProjectId: (id) => seen.push(id)});
  assert.deepEqual(seen, [PROJECT_ID]);

  const two = fakeFetch({'/projects?limit=10': {projects: [{id: 'a'}, {id: 'b'}]}});
  await assert.rejects(fetchProject({apiKey: API_KEY, fetchImpl: two.impl, wait: noWait}), /exactly one project/);
});

test('API errors retry, then fail without leaking the project ID', async () => {
  const flaky = fakeFetch({[`/projects/${PROJECT_ID}`]: [503, new Error('reset'), {project: project(1, 2)}]});
  const p = await fetchProject({apiKey: API_KEY, projectId: PROJECT_ID, fetchImpl: flaky.impl, wait: noWait});
  assert.ok(p);
  assert.equal(flaky.calls.length, 3);
  const denied = fakeFetch({[`/projects/${PROJECT_ID}`]: 401});
  await assert.rejects(fetchProject({apiKey: API_KEY, projectId: PROJECT_ID, fetchImpl: denied.impl, wait: noWait}), (e) => {
    assert.equal(e.message, 'Neon API read project: HTTP 401');
    return true;
  });
});

test('run: not set up, quiet, alert and failure paths in Actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'applygo-cost-'));
  try {
    const summary = join(dir, 'summary.md'), statePath = join(dir, 'state', 'cost.json');
    writeFileSync(summary, '');
    const env = {GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, NEON_API_KEY: API_KEY, NEON_PROJECT_ID: PROJECT_ID};
    const capture = () => { const lines = []; return {lines, log: (l) => lines.push(l)}; };

    const skipped = capture();
    assert.equal(await run({env: {GITHUB_ACTIONS: 'true'}, log: skipped.log, fetchImpl: () => assert.fail('no call')}), 0);
    assert.match(skipped.lines[0], /^::notice title=Cost check not set up::/);

    const quiet = capture();
    const q = fakeFetch({[`/projects/${PROJECT_ID}`]: {project: project(90, 18.9)}});
    assert.equal(await run({env, now: NOW - 24 * HOUR, fetchImpl: q.impl, wait: noWait, statePath, log: quiet.log}), 0);
    assert.ok(!quiet.lines.some((l) => l.startsWith('::error')));
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).transfer_gb, 90);

    const loud = capture();
    const l = fakeFetch({[`/projects/${PROJECT_ID}`]: {project: project(130, 60)}});
    assert.equal(await run({env, now: NOW, fetchImpl: l.impl, wait: noWait, statePath, log: loud.log}), 1);
    assert.ok(loud.lines.some((x) => x.startsWith('::error title=ApplyGo cost alert::Projected Neon cost')));
    assert.ok(loud.lines.some((x) => x.includes('jumped 40.0 GB in 24 hours')));
    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).alerted, [20, 30, 40]);
    assert.match(readFileSync(summary, 'utf8'), /ApplyGo cost check: ALERT/);
    const logged = [...quiet.lines, ...loud.lines].filter((x) => !x.startsWith('::add-mask::')).join('\n');
    assert.doesNotMatch(logged, new RegExp(PROJECT_ID));

    const broken = capture();
    const b = fakeFetch({[`/projects/${PROJECT_ID}`]: 403});
    assert.equal(await run({env, now: NOW, fetchImpl: b.impl, wait: noWait, statePath, log: broken.log}), 2);
    assert.equal(broken.lines.at(-1), '::error title=Cost check failed::Neon API read project: HTTP 403');

    const badConfig = capture();
    assert.equal(await run({env: {...env, APPLYGO_COST_THRESHOLDS: 'lots'}, now: NOW, fetchImpl: q.impl, wait: noWait, log: badConfig.log}), 2);
    assert.match(badConfig.lines.at(-1), /APPLYGO_COST_THRESHOLDS/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
