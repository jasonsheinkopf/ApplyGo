import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { applygoSearchStatusView: view } = require('../search-status.js');
const now = Date.parse('2026-10-07T12:00:00Z');
const base = {
  person_id: 'p', run_id: 'r', status: 'running', state: 'running_resumable', coverage_tracked: true,
  started_at: '2026-10-07T10:00:00Z', last_activity_at: '2026-10-07T11:30:00Z', completed_at: null,
  api: { assigned: 12, attempted: 8, succeeded: 7, succeeded_with_jobs: 5, succeeded_empty: 2, failed_unknown_coverage: 1, remaining: 4,
         failed_sources: [{ source_id: 's3', company: 'Acme <b>', error: 'ats_retrieval_failed' }] },
  manual: { assigned: 0, unaccounted: 0, deferred: 0 },
  candidates: 9, pending_reviews: 3, backlog_guard: { max_pending_reviews_before_fetch: 25, blocking_ingestion: false },
  decisions: { selected: 2, deferred: 4 }, coverage_complete: false,
};
const line = (v, label) => v.lines.find(l => l.label === label);

test('no run', () => {
  assert.equal(view(null, now).metric.value, 'No run');
  assert.equal(view({ state: 'none' }, now).title, 'No search run yet');
});

test('resumable running sweep is in progress, not stale', () => {
  const v = view(base, now);
  assert.equal(v.metric.value, 'In progress');
  assert.equal(v.metric.tone, 'good');
  assert.equal(v.title, 'Running · resumable');
});

test('running sweep with no recent activity is flagged idle', () => {
  const v = view({ ...base, last_activity_at: '2026-10-06T12:00:00Z' }, now);
  assert.equal(v.metric.tone, 'warn');
  assert.match(v.metric.sub, /idle/);
});

test('empty successes, failures and remaining sources are separate', () => {
  const v = line(view(base, now), 'ATS sources');
  assert.match(v.value, /8\/12 attempted/);
  assert.match(v.value, /5 with jobs/);
  assert.match(v.value, /2 empty \(checked, no postings\)/);
  assert.match(v.value, /1 failed \(coverage unknown\)/);
  assert.match(v.value, /4 remaining/);
  assert.equal(v.tone, 'warn');
  assert.deepEqual(view(base, now).failed, ['Acme <b>']);
});

test('pending reviews, backlog guard and persisted decisions', () => {
  let v = view(base, now);
  assert.match(line(v, 'Saved candidates').value, /9 · 3 pending reviews/);
  assert.equal(line(v, 'Backlog guard'), undefined);
  assert.match(line(v, 'Persisted decisions').value, /2 selected · 4 deferred/);
  assert.equal(line(v, 'Deep review decisions'), undefined, 'decision rows are not labelled as completed deep reviews');
  v = view({ ...base, pending_reviews: 26, backlog_guard: { max_pending_reviews_before_fetch: 25, blocking_ingestion: true } }, now);
  assert.match(line(v, 'Backlog guard').value, /25 or fewer/);
});

test('closed runs: completed, partial, blocked, failed', () => {
  const closed = { ...base, remaining: 0, completed_at: '2026-10-07T11:45:00Z' };
  const done = view({ ...closed, status: 'completed', state: 'completed', coverage_complete: true }, now);
  assert.equal(done.metric.value, 'Completed');
  assert.equal(done.metric.tone, 'good');
  const gap = view({ ...closed, status: 'completed', state: 'completed', coverage_complete: false }, now);
  assert.equal(gap.metric.tone, 'warn');
  assert.match(gap.metric.sub, /coverage incomplete/);
  for (const state of ['partial', 'blocked', 'failed']) {
    const v = view({ ...closed, status: state, state }, now);
    assert.equal(v.metric.tone, 'warn');
    assert.equal(v.metric.value.toLowerCase(), state);
  }
});

test('legacy runs do not claim ATS coverage', () => {
  const v = view({ ...base, state: 'running', coverage_tracked: false, api: null }, now);
  assert.match(line(v, 'ATS sources').value, /not tracked/);
  assert.deepEqual(v.failed, []);
});

test('manual official-page lane accounting', () => {
  const v = view({ ...base, manual: { assigned: 4, unaccounted: 1, deferred: 1, deferred_missing_reason: 0 } }, now);
  assert.match(line(v, 'Official pages').value, /4 assigned · 1 unaccounted · 1 deferred/);
});

test('renderer escapes view-model strings and keeps a fallback', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const fn = html.slice(html.indexOf('function renderSystem()'), html.indexOf('\n', html.indexOf('function renderSystem()')));
  assert.match(fn, /typeof applygoSearchStatusView==='function'&&data\.search_status/);
  assert.match(fn, /esc\(l\.value\)/);
  assert.match(fn, /esc\(v\.failed\.join/);
  assert.match(html, /\/\*@applygo:search-status\*\//);
});

test('deferred-only decisions are persisted decisions, not deep reviews', () => {
  const v = view({ ...base, decisions: { deferred: 7 } }, now);
  assert.match(line(v, 'Persisted decisions').value, /^0 selected · 7 deferred$/);
  assert.ok(!v.lines.some(l => /deep review/i.test(l.label + l.value)));
});

test('sources accounted never claims the run can close', () => {
  const v = view({ ...base, state: 'running_sources_accounted', outstanding: [] , api: { ...base.api, remaining: 0, failed_unknown_coverage: 0 } }, now);
  assert.equal(v.title, 'Running · all sources accounted');
  assert.ok(!/close/i.test(v.title + v.metric.sub));
  assert.equal(line(v, 'Still open'), undefined);
});

test('outstanding manual work is shown while running; failed sources stay unknown coverage', () => {
  const v = view({ ...base, state: 'running_resumable', outstanding: ['manual_sources_unaccounted', 'manual_deferrals_missing_reason', 'api_sources_failed_unknown_coverage'] }, now);
  assert.equal(line(v, 'Still open').value, 'official pages unaccounted · official-page deferrals without a reason');
  assert.match(line(v, 'ATS sources').value, /1 failed \(coverage unknown\)/);
});
