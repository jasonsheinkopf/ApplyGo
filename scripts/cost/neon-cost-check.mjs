#!/usr/bin/env node
// Daily Neon cost check with automatic price alerts (#1466). See docs/getting-started/costs.md.
//
// Reads the Neon project's usage counters for the current billing period through the Neon API,
// projects the month with the formula in costs.md and reports which dollar thresholds the
// projection crosses, plus any 24-hour transfer jump over the spike limit. Run daily by
// .github/workflows/applygo-cost-check.yml; a new alert fails that run, so GitHub emails the owner.
//
//   node scripts/cost/neon-cost-check.mjs [--state <file>]
//
// Environment (never printed):
//   NEON_API_KEY               required
//   NEON_PROJECT_ID            Neon project; when empty, the only project the key can see
//   APPLYGO_COST_THRESHOLDS    projected monthly dollars that alert, default 20,30,40
//   APPLYGO_COST_SPIKE_GB      24-hour transfer jump that alerts, in GB, default 15
//   APPLYGO_COST_STATE_FILE    the previous reading (same as --state); optional
//
// Output is safe for a public log: dollars, GB and CU-hours only, never project IDs or names.
// The state file holds the same numbers, the billing period start and the thresholds already
// alerted this period, so each threshold alerts once a month.
//
// Exit codes: 0 no new alert (or not set up), 1 new alert, 2 the check itself failed.
import {readFileSync, writeFileSync, appendFileSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import process from 'node:process';

const API = 'https://console.neon.tech/api/v2';
const HOUR = 3_600_000;
const GB = 1e9;
export const STATE_VERSION = 1;
// Neon Launch plan prices used in docs/getting-started/costs.md (check current Neon pricing).
export const PRICES = Object.freeze({includedTransferGb: 500, transferUsdPerGb: 0.10, computeUsdPerCuHour: 0.106, storageUsd: 3});
export const DEFAULT_THRESHOLDS = Object.freeze([20, 30, 40]);
export const DEFAULT_SPIKE_GB = 15;
// A previous reading is a usable 24-hour baseline only when it is this old.
export const BASELINE_MIN_HOURS = 6;
export const BASELINE_MAX_HOURS = 72;

// ---------- pure math ----------

// monthly cost ≈ max(0, transfer_GB − 500) × 0.10 + compute_CU_hours × 0.106 + ~3
export function monthlyCost({transferGb, computeCuHours}, prices = PRICES) {
  return Math.max(0, transferGb - prices.includedTransferGb) * prices.transferUsdPerGb
    + computeCuHours * prices.computeUsdPerCuHour
    + prices.storageUsd;
}

export function parseThresholds(value) {
  if (value == null || String(value).trim() === '') return [...DEFAULT_THRESHOLDS];
  const parts = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  const numbers = parts.map(Number);
  if (!numbers.length || numbers.some((n) => !Number.isFinite(n) || n <= 0))
    throw new Error('APPLYGO_COST_THRESHOLDS must be positive dollar amounts separated by commas, for example 20,30,40');
  return [...new Set(numbers)].sort((a, b) => a - b);
}

export function parseSpikeGb(value) {
  if (value == null || String(value).trim() === '') return DEFAULT_SPIKE_GB;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error('APPLYGO_COST_SPIKE_GB must be a positive number of GB');
  return n;
}

const toMs = (value) => { const t = Date.parse(value ?? ''); return Number.isFinite(t) ? t : null; };

// The billing period from Neon's consumption period, else the current UTC calendar month.
export function billingPeriod(now, {periodStart, periodEnd} = {}) {
  const start = toMs(periodStart), end = toMs(periodEnd);
  if (start != null && end != null && start < end && start <= now) return {start, end};
  const d = new Date(now);
  return {start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)};
}

// The usage counters on Neon's project object; they reset at the start of each billing period.
export function usageFromProject(project) {
  const transfer = Number(project?.data_transfer_bytes), compute = Number(project?.compute_time_seconds);
  if (!Number.isFinite(transfer) || !Number.isFinite(compute) || transfer < 0 || compute < 0)
    throw new Error('Neon project has no usable data_transfer_bytes / compute_time_seconds counters');
  return {
    transferGb: transfer / GB,
    computeCuHours: compute / 3600,
    periodStart: project.consumption_period_start ?? null,
    periodEnd: project.consumption_period_end ?? null,
  };
}

// A previous reading from the same billing period, old enough to measure a day's change.
export function usableBaseline(previous, {now, period}) {
  if (!previous || previous.version !== STATE_VERSION) return null;
  const at = toMs(previous.at), start = toMs(previous.period_start);
  if (at == null || start !== period.start) return null;
  const hours = (now - at) / HOUR;
  if (hours < BASELINE_MIN_HOURS || hours > BASELINE_MAX_HOURS) return null;
  if (!Number.isFinite(previous.transfer_gb) || !Number.isFinite(previous.compute_cu_hours)) return null;
  return {hours, transferGb: previous.transfer_gb, computeCuHours: previous.compute_cu_hours};
}

// Projects the period's end usage. With a baseline, the recent rate (as the operator cycle does);
// without one, the period-to-date average, counting at least one day so hour one does not explode.
export function projectUsage(usage, {now, period, baseline}) {
  const remainingHours = Math.max(0, (period.end - now) / HOUR);
  if (baseline && usage.transferGb >= baseline.transferGb && usage.computeCuHours >= baseline.computeCuHours) {
    const perHour = (current, before) => (current - before) / baseline.hours;
    return {
      method: 'last_change',
      transferGb: usage.transferGb + perHour(usage.transferGb, baseline.transferGb) * remainingHours,
      computeCuHours: usage.computeCuHours + perHour(usage.computeCuHours, baseline.computeCuHours) * remainingHours,
    };
  }
  const elapsedHours = Math.max(24, (now - period.start) / HOUR);
  const totalHours = Math.max(elapsedHours, (period.end - period.start) / HOUR);
  const factor = totalHours / elapsedHours;
  return {method: 'period_average', transferGb: usage.transferGb * factor, computeCuHours: usage.computeCuHours * factor};
}

// The transfer change over the last reading, scaled to 24 hours; null without a baseline.
export function transferJump(usage, baseline) {
  if (!baseline) return null;
  return Math.max(0, usage.transferGb - baseline.transferGb) * (24 / baseline.hours);
}

export function evaluate({usage, now, previous = null, thresholds = DEFAULT_THRESHOLDS, spikeGb = DEFAULT_SPIKE_GB, prices = PRICES}) {
  const period = billingPeriod(now, usage);
  const baseline = usableBaseline(previous, {now, period});
  const projected = projectUsage(usage, {now, period, baseline});
  const projectedUsd = monthlyCost(projected, prices);
  const crossed = thresholds.filter((t) => projectedUsd >= t);
  const samePeriod = previous?.version === STATE_VERSION && toMs(previous.period_start) === period.start;
  const alreadyAlerted = samePeriod && Array.isArray(previous.alerted) ? previous.alerted.filter(Number.isFinite) : [];
  const newAlerts = crossed.filter((t) => !alreadyAlerted.includes(t));
  const jumpGb = transferJump(usage, baseline);
  const spike = jumpGb != null && jumpGb > spikeGb;
  return {
    period,
    usage: {transferGb: usage.transferGb, computeCuHours: usage.computeCuHours},
    projected,
    projectedUsd,
    thresholds,
    crossed,
    newAlerts,
    spikeGb,
    jumpGb,
    spike,
    alert: newAlerts.length > 0 || spike,
    state: {
      version: STATE_VERSION,
      at: new Date(now).toISOString(),
      period_start: new Date(period.start).toISOString(),
      transfer_gb: round(usage.transferGb, 3),
      compute_cu_hours: round(usage.computeCuHours, 3),
      alerted: [...new Set([...alreadyAlerted, ...crossed])].sort((a, b) => a - b),
    },
  };
}

// ---------- public-log-safe output ----------

const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;
const usd = (n) => `$${n.toFixed(2)}`;
const gb = (n) => `${n.toFixed(1)} GB`;
const cuh = (n) => `${n.toFixed(1)} CU-hours`;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const methodText = (m) => (m === 'last_change' ? 'from the change since the last check' : 'from the average so far this period');

export function alertMessages(report) {
  const out = [];
  for (const t of report.newAlerts)
    out.push(`Projected Neon cost ${usd(report.projectedUsd)} this month crosses your ${usd(t)} alert (${gb(report.projected.transferGb)} transfer, ${cuh(report.projected.computeCuHours)} projected).`);
  if (report.spike)
    out.push(`Neon transfer jumped ${gb(report.jumpGb)} in 24 hours (alert above ${gb(report.spikeGb)}). Find the cause before the next sweep; see docs/getting-started/costs.md.`);
  return out;
}

export function reportLines(report) {
  return [
    `Billing period ${day(report.period.start)} to ${day(report.period.end)} (UTC).`,
    `So far: ${gb(report.usage.transferGb)} transfer, ${cuh(report.usage.computeCuHours)} compute.`,
    `Projected for the period (${methodText(report.projected.method)}): ${gb(report.projected.transferGb)} transfer, ${cuh(report.projected.computeCuHours)} compute, about ${usd(report.projectedUsd)}.`,
    `Alert thresholds: ${report.thresholds.map(usd).join(', ')}; crossed: ${report.crossed.length ? report.crossed.map(usd).join(', ') : 'none'}; new this run: ${report.newAlerts.length ? report.newAlerts.map(usd).join(', ') : 'none'}.`,
    report.jumpGb == null
      ? `24-hour transfer change: not measured yet (needs the previous day's reading).`
      : `24-hour transfer change: ${gb(report.jumpGb)} (alert above ${gb(report.spikeGb)}).`,
  ];
}

export function stepSummary(report) {
  const status = report.alert ? 'ALERT' : 'OK';
  const rows = [
    ['Transfer so far', gb(report.usage.transferGb)],
    ['Compute so far', cuh(report.usage.computeCuHours)],
    ['Projected transfer', gb(report.projected.transferGb)],
    ['Projected compute', cuh(report.projected.computeCuHours)],
    ['Projected monthly cost', usd(report.projectedUsd)],
    ['Thresholds', report.thresholds.map(usd).join(', ')],
    ['Crossed', report.crossed.length ? report.crossed.map(usd).join(', ') : 'none'],
    ['24-hour transfer change', report.jumpGb == null ? 'not measured yet' : gb(report.jumpGb)],
  ];
  return [
    `## ApplyGo cost check: ${status}`,
    '',
    `Billing period ${day(report.period.start)} to ${day(report.period.end)} (UTC), projected ${methodText(report.projected.method)}.`,
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    '',
    ...alertMessages(report).map((m) => `- **${m}**`),
    'Formula: max(0, transfer GB − 500) × $0.10 + CU-hours × $0.106 + about $3 storage. See docs/getting-started/costs.md.',
    '',
  ].join('\n');
}

// ---------- Neon API (thin, injectable fetch) ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Errors never carry the project ID, the key or the response body.
export async function neonGet(path, {apiKey, fetchImpl = fetch, label, retries = 3, wait = sleep}) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(API + path, {headers: {authorization: `Bearer ${apiKey}`, accept: 'application/json'}});
    } catch {
      if (attempt <= retries) { await wait(2000 * attempt); continue; }
      throw new Error(`Neon API ${label}: network error`);
    }
    if (res.ok) return res.json();
    if (attempt <= retries && (res.status === 429 || res.status >= 500)) { await wait(2000 * attempt); continue; }
    throw new Error(`Neon API ${label}: HTTP ${res.status}`);
  }
}

export async function fetchProject({apiKey, projectId, fetchImpl = fetch, wait, onProjectId = () => {}}) {
  let id = String(projectId || '').trim();
  if (!id) {
    const data = await neonGet('/projects?limit=10', {apiKey, fetchImpl, wait, label: 'list projects'});
    if (data?.projects?.length !== 1) throw new Error('NEON_PROJECT_ID is not set and the API key does not see exactly one project');
    id = data.projects[0].id;
  }
  onProjectId(id);
  const data = await neonGet(`/projects/${encodeURIComponent(id)}`, {apiKey, fetchImpl, wait, label: 'read project'});
  return data?.project;
}

// ---------- CLI ----------

function readState(path) {
  if (!path) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

export async function run({env = process.env, now = Date.now(), fetchImpl = fetch, wait, statePath, log = console.log} = {}) {
  const inActions = env.GITHUB_ACTIONS === 'true';
  const apiKey = String(env.NEON_API_KEY || '').trim();
  if (!apiKey) {
    log(inActions
      ? '::notice title=Cost check not set up::Skipped: set the NEON_API_KEY secret (docs/getting-started/costs.md).'
      : 'Cost check not set up: NEON_API_KEY is empty.');
    return 0;
  }
  let report;
  try {
    const thresholds = parseThresholds(env.APPLYGO_COST_THRESHOLDS);
    const spikeGb = parseSpikeGb(env.APPLYGO_COST_SPIKE_GB);
    const project = await fetchProject({
      apiKey, projectId: env.NEON_PROJECT_ID, fetchImpl, wait,
      onProjectId: (id) => { if (inActions) log(`::add-mask::${id}`); },
    });
    report = evaluate({usage: usageFromProject(project), now, previous: readState(statePath), thresholds, spikeGb});
  } catch (e) {
    const message = String(e?.message || e).replace(/[\r\n]+/g, ' ');
    log(inActions ? `::error title=Cost check failed::${message}` : `Cost check failed: ${message}`);
    return 2;
  }
  for (const line of reportLines(report)) log(line);
  if (statePath) {
    mkdirSync(dirname(statePath), {recursive: true});
    writeFileSync(statePath, `${JSON.stringify(report.state)}\n`);
  }
  if (inActions && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, stepSummary(report));
  for (const m of alertMessages(report)) log(inActions ? `::error title=ApplyGo cost alert::${m}` : `ALERT: ${m}`);
  return report.alert ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const i = process.argv.indexOf('--state');
  const statePath = i > 0 ? process.argv[i + 1] : process.env.APPLYGO_COST_STATE_FILE || '';
  run({statePath}).then((code) => { process.exitCode = code; });
}
