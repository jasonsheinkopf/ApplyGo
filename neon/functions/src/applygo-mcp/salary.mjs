// Deterministic salary extraction from posting text (salary_text_v1).
//
// Most Greenhouse, Workday and Lever postings carry no structured salary, but
// pay-transparency laws (California, Colorado, New York, Washington) make the
// employer state a range in the description. This module reads that range so
// the owner's pay gate (stated range maximum >= compensation.range_max_min_usd)
// can apply. It never guesses: anything ambiguous returns null, and a null
// salary is never a reason to reject a posting.
//
// Accepted shapes (after markup, entities and dashes are normalized):
//   $120,000 - $160,000      $120K–$160K      $120-160K      USD 120,000 - 160,000
//   120,000 to 160,000 USD   between $120,000 and $160,000   $55-$70 per hour
//   $55.00/hr - $70.00/hr    up to $150k (max only)          base salary: $150,000
// A range needs a currency marker ($, USD, £, €, CAD, ...) on either amount; a
// single amount needs "up to" or a salary/compensation/pay label before it.
// Hourly amounts are annualized at 2,080 hours; monthly/weekly/daily amounts
// are ignored. Amounts with a million/billion suffix ($5M ARR, $10-20 million)
// and amounts whose own clause names equity, bonus, commission, OTE,
// relocation, stipends, 401(k), revenue or funding are ignored.
//
// Choosing among several stated ranges (documented rule, in order):
//   1. Only USD amounts are comparable. When none is USD but another currency
//      is stated, the result records that currency with comparable=false.
//   2. Ranges whose label (the text since the previous amount or sentence)
//      names one of the person's location terms win (the `locations` option:
//      location-terms.mjs reads them from career.job_search_profile.geography;
//      a state brings its postal code and large metros); then ranges labelled
//      "base"; otherwise every remaining range. With no location terms no
//      location is preferred.
//   3. Among the chosen ranges, one range is returned as is. Several ranges
//      (geographic tiers, levels) return their envelope: the lowest minimum and
//      the highest maximum, so a floor check rejects only when every stated
//      range is below the floor. An envelope whose maximum is more than four
//      times its minimum is ambiguous and returns null.
// Hourly and annual ranges are never mixed in one result (null instead).
import {mentionsLocation} from './location-terms.mjs';
export const SALARY_PARSER_VERSION = 'salary_text_v1';
export const HOURS_PER_YEAR = 2080;
const ANNUAL_MIN = 15000, ANNUAL_MAX = 2000000, HOURLY_MIN = 7, HOURLY_MAX = 500, MAX_SPREAD = 4;

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', minus: '-', euro: '€', pound: '£', dollar: '$'};
export function salaryText(value) {
  let text = String(value ?? '');
  // Twice: Greenhouse bodies arrive entity-encoded (&lt;p&gt;), sometimes double-encoded.
  for (let i = 0; i < 2; i++) text = text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    const l = e.toLowerCase();
    if (l.startsWith('#')) { const n = Number.parseInt(l.slice(l[1] === 'x' ? 2 : 1), l[1] === 'x' ? 16 : 10); return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    return ENTITIES[l] ?? m;
  });
  return text.replace(/<[^>]*>/g, ' ').replace(/[‐-―−﹘﹣－]/g, '-').replace(/[  -​ ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const CODE = '(?:USD|CAD|AUD|GBP|EUR|SGD|NZD|CHF|INR|JPY)';
const SYMBOL = '(?:US\\$|C\\$|CA\\$|A\\$|AU\\$|S\\$|NZ\\$|\\$|£|€|¥|₹)';
const NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d{1,7}(?:\\.\\d{1,2})?)';
const SUFFIX = '(?:\\s?(k|thousand|m|mm|million|b|bn|billion)(?![a-z]))?';
const PER = '(?:\\s*(?:/|per|an|a)\\s*(hour|hr|year|yr|annum|month|mo|week|wk|day))?';
// Named groups per side: code, symbol, number, suffix, period, trailing code.
const side = p => `(?:(?<${p}code>${CODE})\\s?)?(?<${p}sym>${SYMBOL})?\\s?(?<${p}num>${NUM.slice(1, -1)})${SUFFIX.replace('(k|', `(?<${p}suf>k|`)}${PER.replace('(hour|', `(?<${p}per>hour|`)}(?:\\s?(?<${p}tail>${CODE})(?![a-z]))?`;
const RANGE = new RegExp(`(?<![\\w.,$])${side('a')}\\s*(?:-|to|and|through)\\s*${side('b')}(?![\\w%])`, 'gi');
const SINGLE = new RegExp(`(?<![\\w.,$])${side('a')}(?![\\w%])`, 'gi');

const PERIOD = {hour: 'hour', hr: 'hour', year: 'year', yr: 'year', annum: 'year', month: 'other', mo: 'other', week: 'other', wk: 'other', day: 'other'};
const SYMBOL_CURRENCY = {'us$': 'USD', '$': 'USD', 'c$': 'CAD', 'ca$': 'CAD', 'a$': 'AUD', 'au$': 'AUD', 's$': 'SGD', 'nz$': 'NZD', '£': 'GBP', '€': 'EUR', '¥': 'JPY', '₹': 'INR'};
// Words that make an amount something other than base pay when they share its clause.
const NOT_PAY = /\b(equity|stock|rsus?|options?|bonus(es)?|commissions?|ote|on[- ]target|sign[- ]?on|signing|relocation|stipends?|allowance|reimburse\w*|401\s?\(?k\)?|match(ing)?|tuition|revenue|arr|funding|raised|valuation|series [a-f]|investors?|customers?|budget|grant|prize|referral)\b/i;
// Words right after an amount that make it something else ("$20,000 in equity", "$5M ARR").
const NOT_PAY_AFTER = /^\s*(?:\(?usd\)?\s*)?(?:in|of|worth of)?\s*(?:equity|stock|rsus?|options|bonus|sign|relocation|stipend|commission|ote|arr|revenue|funding|in funding|valuation|annual recurring)/i;
const SALARY_LABEL = /\b(salary|salaries|compensation|pay|wage|wages|base|rate|range|ote)\b/i;
const BASE = /\bbase\b/i;
const FOREIGN_MARKERS = /\b(cad|canadian dollars?|aud|australian dollars?|sgd|nzd)\b/i;

function value(num, suffix) {
  const n = Number(String(num).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const s = (suffix || '').toLowerCase();
  if (!s) return n;
  if (s === 'k' || s === 'thousand') return n * 1000;
  return NaN; // million/billion: never a salary
}
function currencyOf(g, p, text) {
  const code = (g[`${p}code`] || g[`${p}tail`] || '').toUpperCase();
  const sym = (g[`${p}sym`] || '').toLowerCase();
  if (code) return code;
  if (!sym) return null;
  const c = SYMBOL_CURRENCY[sym] ?? null;
  // A bare "$" in a posting that talks about another dollar is not provably USD.
  if (sym === '$' && FOREIGN_MARKERS.test(text) && !/\b(usd|us\$|u\.s\. dollars?)\b/i.test(text)) return 'UNKNOWN';
  return c;
}

// Clause before an amount: from the previous amount, sentence end or 200 chars back.
function labelBefore(text, start, floor) {
  const from = Math.max(floor, start - 200);
  const before = text.slice(from, start);
  const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('; '), before.lastIndexOf('! '), before.lastIndexOf('? '));
  return cut >= 0 ? before.slice(cut + 2) : before;
}

function candidate(text, m, kind, floor, locations) {
  const g = m.groups;
  const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
  if (NOT_PAY_AFTER.test(after) || /^\s*(?:million|billion|mm|bn)\b/i.test(after) || /^\s*%/.test(after)) return null;
  const label = labelBefore(text, m.index, floor);
  if (NOT_PAY.test(label)) return null;
  let lo = value(g.anum, g.asuf), hi = kind === 'range' ? value(g.bnum, g.bsuf) : lo;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  // "$120-160K": a suffix on the second amount only applies to both.
  if (kind === 'range' && !g.asuf && g.bsuf && /^k|thousand/i.test(g.bsuf) && lo < 1000) lo *= 1000;
  let ca = currencyOf(g, 'a', text), cb = kind === 'range' ? currencyOf(g, 'b', text) : ca;
  // A bare "$" takes the code written on the other amount ("$120,000 - $150,000 CAD").
  const bare = p => (g[`${p}sym`] || '') === '$' && !g[`${p}code`] && !g[`${p}tail`];
  if (kind === 'range' && bare('a') && !bare('b') && cb) ca = cb;
  if (kind === 'range' && bare('b') && !bare('a') && ca) cb = ca;
  if (ca && cb && ca !== cb) return null;
  const currency = ca || cb;
  if (!currency) {
    // A range with no currency marker at all is a count, a year span or a score.
    return null;
  }
  const periodWord = (g.bper || g.aper || (/^\s*(?:per|an|a|\/)\s*(hour|hr)\b|^\s*hourly\b/i.test(after) ? 'hour' : /^\s*(?:per|a|\/)\s*(year|yr|annum)\b|^\s*(annually|yearly)\b/i.test(after) ? 'year' : /^\s*(?:per|a|\/)\s*(month|mo|week|wk|day)\b|^\s*(monthly|weekly|daily)\b/i.test(after) ? 'month' : '') || '').toLowerCase();
  let period = PERIOD[periodWord] ?? null;
  if (period === 'other') return null;
  if (!period && /\bhourly\b|\bper hour\b/i.test(label)) period = 'hour';
  if (!period) period = hi >= ANNUAL_MIN ? 'year' : (hi >= HOURLY_MIN && hi <= HOURLY_MAX && /\b(hour|hourly|hr)\b/i.test(after + ' ' + label) ? 'hour' : null);
  if (!period) return null;
  if (lo > hi) return null;
  if (period === 'hour' && (lo < HOURLY_MIN || hi > HOURLY_MAX)) return null;
  if (period === 'year' && (lo < ANNUAL_MIN || hi > ANNUAL_MAX)) return null;
  const factor = period === 'hour' ? HOURS_PER_YEAR : 1;
  const min = Math.round(lo * factor), max = Math.round(hi * factor);
  if (kind === 'range' && max / min > MAX_SPREAD) return null;
  const lower = label.toLowerCase();
  return {kind, min, max, currency, period, location: mentionsLocation(label, locations), base: BASE.test(lower), labelled: SALARY_LABEL.test(label),
    start: m.index, end: m.index + m[0].length, snippet: text.slice(Math.max(m.index - 60, 0), m.index + m[0].length).trim().slice(-160)};
}

// Returns null, or {parser, min, max, currency, comparable, period, basis, ranges_found, snippet}.
// comparable is true only for USD; min may be null for an "up to" amount.
// `locations` are the person's location terms (location-terms.mjs locationTerms); [] prefers none.
export function parseSalaryText(input, {locations = []} = {}) {
  const text = salaryText(input);
  if (!text || !/\d/.test(text)) return null;
  const found = [];
  let last = 0;
  for (const m of text.matchAll(RANGE)) {
    const c = candidate(text, m, 'range', last, locations);
    last = m.index + m[0].length;
    if (c) found.push(c);
  }
  const taken = [...text.matchAll(RANGE)].map(m => [m.index, m.index + m[0].length]);
  last = 0;
  for (const m of text.matchAll(SINGLE)) {
    if (taken.some(([s, e]) => m.index < e && m.index + m[0].length > s)) { last = m.index + m[0].length; continue; }
    const label = labelBefore(text, m.index, last);
    last = m.index + m[0].length;
    const upTo = /\bup to\s*$/i.test(label);
    if (!upTo && !/\b(salary|compensation|pay|wage|base)\b[^$\d]{0,40}$/i.test(label)) continue;
    if (/\b(starting|from|minimum|at least)\b[^$\d]{0,15}$/i.test(label)) continue;
    const c = candidate(text, m, 'single', 0, locations);
    if (!c) continue;
    if (upTo) c.min = null;
    found.push(c);
  }
  if (!found.length) return null;
  const usd = found.filter(c => c.currency === 'USD');
  if (!usd.length) {
    const other = found.filter(c => c.currency !== 'UNKNOWN');
    if (!other.length) return null;
    const c = other[0];
    return {parser: SALARY_PARSER_VERSION, min: c.min, max: c.max, currency: c.currency, comparable: false, period: c.period, basis: 'non_usd', ranges_found: found.length, snippet: c.snippet};
  }
  // A full range outranks an "up to" or labelled single amount.
  const ranges = usd.some(c => c.kind === 'range') ? usd.filter(c => c.kind === 'range') : usd;
  let chosen = ranges.filter(c => c.location), basis = 'location';
  if (!chosen.length) { chosen = ranges.filter(c => c.base); basis = 'base'; }
  if (!chosen.length) { chosen = ranges; basis = ranges.length > 1 ? 'envelope' : ranges[0].kind === 'single' ? 'single' : 'stated'; }
  else if (chosen.length > 1) basis += '_envelope';
  if (new Set(chosen.map(c => c.period)).size > 1) return null;
  const mins = chosen.map(c => c.min).filter(v => v != null);
  const min = mins.length === chosen.length ? Math.min(...mins) : null;
  const max = Math.max(...chosen.map(c => c.max));
  if (min != null && max / min > MAX_SPREAD) return null;
  return {parser: SALARY_PARSER_VERSION, min, max, currency: 'USD', comparable: true, period: chosen[0].period, basis, ranges_found: found.length, snippet: chosen[0].snippet};
}

// What ingestion writes for one posting (`prior` is the matched job_posting row or null):
//   provider: the posting carries a structured salary; it wins, as before.
//   derived:  write salary_min/max/currency from the description (USD only), or
//             clear a value an earlier description supplied that no longer parses.
//   keep:     leave the row's salary columns as they are.
// A row whose salary came from the provider is never overwritten by text.
// `evidence` (when the text parsed) is stored as description_snapshot._salary_parse.
// `locations` are the person's location terms, passed to parseSalaryText.
const present = v => v !== null && v !== undefined && v !== '';
export function descriptionSalaryFill(job, prior, {locations = []} = {}) {
  if (present(job?.salary_min) || present(job?.salary_max)) return {mode: 'provider'};
  const parsed = parseSalaryText(job?.description, {locations});
  const evidence = parsed ? {parser: parsed.parser, basis: parsed.basis, period: parsed.period, currency: parsed.currency, comparable: parsed.comparable, min: parsed.min, max: parsed.max, ranges_found: parsed.ranges_found, snippet: parsed.snippet} : undefined;
  const fromText = prior?.description_snapshot?._salary_source === 'description';
  const priorHasSalary = !!prior && (present(prior.salary_min) || present(prior.salary_max));
  if (parsed?.comparable && (!priorHasSalary || fromText)) return {mode: 'derived', salary_min: parsed.min, salary_max: parsed.max, salary_currency: 'USD', evidence};
  if (fromText) return {mode: 'derived', salary_min: null, salary_max: null, salary_currency: null, evidence};
  return {mode: 'keep', evidence};
}
