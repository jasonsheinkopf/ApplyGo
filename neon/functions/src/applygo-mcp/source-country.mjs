// Source country filter (source_country_v1). An opt-in, per-source restriction
// on the structured country a provider publishes for each posting, configured on
// the source row itself:
//
//   career.company_job_source.query_defaults.country_include = ["United States", "CA", ...]
//
// Entries are English country names or ISO 3166-1 alpha-2 codes; each must
// resolve to one code or the whole config is unusable (the filter is then off and
// every posting persists, with the reason on the receipt). Like SmartRecruiters'
// query_defaults.country or Workday's applied_facets it narrows what one board
// contributes for every person who ingests it; it is source configuration, not a
// person's preference, and nothing about any person is coded here.
//
// Only adapters that publish a structured country set `source_countries` on a
// normalized posting (today Ashby: address.postalAddress.addressCountry plus each
// secondaryLocations[].address.postalAddress.addressCountry). Free-text location
// is never read. A posting is rejected only when every structured country it
// lists resolves to a code and none of them is included. Missing evidence keeps
// the posting: no structured country, a value that is not a recognizable country
// (Ashby boards use "Global", for example), or an adapter without the field.
// Remote postings are judged by their structured country like any other: a remote
// role anchored to an excluded country is still in that country, and a remote
// role without one is unknown and kept. `remote` is recorded in the evidence.
//
// Only genuinely new postings (no canonical match) are evaluated, so an existing
// job keeps its prior decision and review state (ats-ingestion.ts).
export const SOURCE_COUNTRY_GATE_VERSION = 'source_country_v1';
export const SOURCE_COUNTRY_REASON = 'source_country_not_included_v1';
// Providers whose normalized postings carry `source_countries`.
export const STRUCTURED_COUNTRY_PROVIDERS = new Set(['ashby']);
const MAX_ENTRIES = 300, MAX_ENTRY_LENGTH = 100;

// Common spellings ICU region names do not produce. Keys are normalized names.
const ALIASES = {
  'us': 'US', 'usa': 'US', 'u s': 'US', 'u s a': 'US', 'united states of america': 'US', 'america': 'US',
  'uk': 'GB', 'u k': 'GB', 'britain': 'GB', 'great britain': 'GB', 'england': 'GB', 'scotland': 'GB', 'wales': 'GB', 'northern ireland': 'GB',
  'south korea': 'KR', 'korea': 'KR', 'republic of korea': 'KR', 'korea republic of': 'KR',
  'hong kong': 'HK', 'hong kong sar': 'HK', 'macau': 'MO', 'macao': 'MO',
  'czech republic': 'CZ', 'turkey': 'TR', 'turkiye': 'TR', 'ivory coast': 'CI', 'holland': 'NL', 'uae': 'AE',
  'mainland china': 'CN', 'burma': 'MM', 'democratic republic of the congo': 'CD', 'republic of the congo': 'CG', 'peoples republic of china': 'CN', 'russian federation': 'RU', 'viet nam': 'VN',
};
// Region codes ICU names that are not countries.
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'UN', 'ZZ', 'QO', 'XA', 'XB']);

export function normalizeCountryName(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[.'’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '');
}
let byName = null, codes = null;
function tables() {
  if (byName) return;
  byName = new Map(Object.entries(ALIASES)); codes = new Set();
  const names = new Intl.DisplayNames(['en'], {type: 'region', fallback: 'none'});
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    if (NOT_COUNTRIES.has(code)) continue;
    let name;
    try { name = names.of(code); } catch { continue; }
    if (!name || name === code) continue;
    // Deprecated codes (DD, YU, UK, ...) canonicalize to their successor and are not separate countries.
    if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
    codes.add(code);
    // "Myanmar (Burma)" is also reachable as "Myanmar".
    for (const key of [normalizeCountryName(name), normalizeCountryName(name.replace(/\s*\(.*\)\s*$/, ''))]) if (key && !byName.has(key)) byName.set(key, code);
  }
  for (const code of Object.values(ALIASES)) codes.add(code);
}
// ISO 3166-1 alpha-2 code for a country name or code, or null when unrecognized.
export function countryCode(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_ENTRY_LENGTH) return null;
  tables();
  const raw = value.trim();
  if (/^[A-Za-z]{2}$/.test(raw) && codes.has(raw.toUpperCase()) && !ALIASES[raw.toLowerCase()]) return raw.toUpperCase();
  return byName.get(normalizeCountryName(raw)) ?? null;
}

// null when the source has no country_include; {active:false, version, reason}
// for a present but unusable value; otherwise the active policy.
export function sourceCountryPolicy(queryDefaults) {
  const list = queryDefaults && typeof queryDefaults === 'object' && !Array.isArray(queryDefaults) ? queryDefaults.country_include : undefined;
  if (list === undefined || list === null) return null;
  const off = reason => ({active: false, version: SOURCE_COUNTRY_GATE_VERSION, reason});
  if (!Array.isArray(list) || list.length > MAX_ENTRIES) return off('invalid_policy');
  if (!list.length) return off('empty_policy');
  const include = new Set();
  for (const entry of list) {
    const code = countryCode(entry);
    if (!code) return off('unrecognized_country');
    include.add(code);
  }
  return {active: true, version: SOURCE_COUNTRY_GATE_VERSION, include, codes: [...include].sort()};
}
// Canonical text of everything a verdict depends on; its hash is the ledger's
// policy_fingerprint. Scoped to the source, since the policy lives on it.
export function sourceCountryFingerprintText(policy, sourceId) {
  return JSON.stringify([SOURCE_COUNTRY_GATE_VERSION, String(sourceId), policy?.codes ?? []]);
}

// {keep:true, reason} or {keep:false, codes}. Unknown evidence always keeps.
export function sourceCountryVerdict(job, policy) {
  const countries = job?.source_countries;
  if (!Array.isArray(countries) || !countries.length) return {keep: true, reason: 'no_structured_country'};
  const resolved = countries.map(countryCode);
  if (resolved.some(c => !c)) return {keep: true, reason: 'country_unrecognized'};
  if (resolved.some(c => policy.include.has(c))) return {keep: true, reason: 'country_included'};
  return {keep: false, codes: [...new Set(resolved)].sort()};
}

// Receipt block for one source (or slice): counts over genuinely new postings.
// `rejected` counts verdicts; ingestion adds `enforced`, the ledger rows written
// (a failed ledger write persists the postings instead: prefilter_fallback_count).
export function emptySourceCountryReceipt(policy, providerKey) {
  if (!policy.active) return {version: policy.version, active: false, reason: policy.reason};
  if (!STRUCTURED_COUNTRY_PROVIDERS.has(providerKey)) return {version: policy.version, active: false, reason: 'adapter_has_no_structured_country'};
  return {version: policy.version, active: true, country_include: policy.codes, evaluated: 0, rejected: 0, kept: {country_included: 0, no_structured_country: 0, country_unrecognized: 0}};
}
export function recordSourceCountryVerdict(receipt, verdict) {
  receipt.evaluated++;
  if (verdict.keep) receipt.kept[verdict.reason] = (receipt.kept[verdict.reason] || 0) + 1;
  else receipt.rejected++;
}
// Sums slice receipts; inactive or missing blocks contribute nothing.
export function sumSourceCountryReceipts(receipts) {
  const active = receipts.filter(r => r?.active);
  if (!active.length) return receipts.find(Boolean) ?? null;
  const total = {...active[active.length - 1], evaluated: 0, rejected: 0, kept: {}};
  if (active.some(r => r.enforced !== undefined)) total.enforced = 0;
  for (const r of active) {
    total.evaluated += r.evaluated || 0;
    total.rejected += r.rejected || 0;
    if (r.enforced !== undefined) total.enforced += r.enforced || 0;
    for (const [reason, n] of Object.entries(r.kept || {})) total.kept[reason] = (total.kept[reason] || 0) + Number(n);
  }
  return total;
}
