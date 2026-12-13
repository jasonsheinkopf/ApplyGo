// Listing prefilter (listing_prefilter_v1). A per-person rule over the three
// fields every ATS listing carries without a body: title and location.
//
// Two modes (configured by the owner with update_listing_prefilter):
//   report  (shadow): ingestion records what the rule WOULD reject on genuinely
//           new postings and persists them exactly as before.
//   enforce: a genuinely new posting whose TITLE fails the rule (title_exclude
//           matches, or title_include is configured and nothing matches, with
//           title_keep still protecting hybrid titles) is not inserted. It is
//           recorded in career.search_prefilter_decision like a freshness
//           rejection (reason listing_title_excluded_v1 or
//           listing_title_not_included_v1, gate listing_prefilter_v1) and counted
//           as a HARD FILTER exit. The location rule stays report-only in both
//           modes: free-text location is not authoritative enough for an
//           irreversible rejection (docs/architecture/pre-persistence-hard-filters.md).
// Postings matching an existing canonical job are never evaluated.
//
// Configured on the active career.job_search_profile.source_policy:
//   "listing_prefilter": {
//     "mode": "report",   // or "enforce"
//     "title_include":   ["engineer", "\\bai\\b", ...],  // keep only if one matches (empty: no title rule)
//     "title_exclude":   ["\\bintern\\b", "technician", ...], // reject if one matches
//     "location_include":["california", "remote", ...], // keep if one matches; blank location is kept
//     "title_keep":      ["\\bai\\b.*engineer", ...]  // optional: a matching title passes both title rules
//   }
// Patterns are JavaScript regular expressions, matched case-insensitively.
// title_keep protects hybrid titles (for example "Manufacturing AI Engineer")
// from a broad title_exclude word such as "manufacturing"; location still applies.
export const LISTING_PREFILTER_VERSION = 'listing_prefilter_v1';
export const LISTING_PREFILTER_MODES = new Set(['report', 'enforce']);
// Ledger reason codes for enforced title verdicts. location_not_included is never enforced.
export const LISTING_ENFORCED_REASONS = {title_excluded: 'listing_title_excluded_v1', title_not_included: 'listing_title_not_included_v1'};
const MAX_PATTERNS = 200, MAX_PATTERN_LENGTH = 300;
const LISTS = ['title_include', 'title_exclude', 'location_include', 'title_keep'];

// Returns {active:true, mode, ...compiled lists}, {active:false, reason} for a
// present but unusable config, or null when no config is present.
export function listingPrefilterPolicy(config) {
  if (config == null) return null;
  const off = reason => ({active: false, version: LISTING_PREFILTER_VERSION, reason});
  if (typeof config !== 'object' || Array.isArray(config)) return off('invalid_policy');
  if (config.mode === 'off') return null;
  if (!LISTING_PREFILTER_MODES.has(config.mode)) return off('unsupported_mode');
  const policy = {active: true, version: LISTING_PREFILTER_VERSION, mode: config.mode, sources: {}};
  for (const key of LISTS) {
    const list = config[key] ?? [];
    if (!Array.isArray(list) || list.length > MAX_PATTERNS) return off('invalid_policy');
    const compiled = [];
    for (const pattern of list) {
      if (typeof pattern !== 'string' || !pattern || pattern.length > MAX_PATTERN_LENGTH) return off('invalid_policy');
      try { compiled.push(new RegExp(pattern, 'i')); } catch { return off('invalid_pattern'); }
    }
    policy[key] = compiled;
    policy.sources[key] = list.slice();
  }
  // title_keep only narrows the other rules, so on its own it is still an empty policy.
  if (!policy.title_include.length && !policy.title_exclude.length && !policy.location_include.length) return off('empty_policy');
  return policy;
}

// {keep:true} or {keep:false, reason}. Missing evidence never rejects: a blank
// title fails only an include list, and a blank location is always kept.
export function listingVerdict(job, policy) {
  const title = String(job?.title ?? '').trim();
  const location = String(job?.location ?? '').trim();
  const kept = Boolean(title) && (policy.title_keep ?? []).some(re => re.test(title));
  if (!kept && policy.title_include.length && !policy.title_include.some(re => re.test(title))) return {keep: false, reason: 'title_not_included'};
  if (!kept && policy.title_exclude.some(re => re.test(title))) return {keep: false, reason: 'title_excluded'};
  if (location && policy.location_include.length && !policy.location_include.some(re => re.test(location))) return {keep: false, reason: 'location_not_included'};
  return {keep: true};
}

// The ledger reason code when the policy enforces this verdict, else null.
export function enforcedListingReason(verdict, policy) {
  if (!policy?.active || policy.mode !== 'enforce' || verdict?.keep !== false) return null;
  return LISTING_ENFORCED_REASONS[verdict.reason] ?? null;
}

// Canonical text of everything enforcement depends on; its hash is the ledger's
// policy_fingerprint. Location patterns are left out because they never enforce.
export function listingEnforcementFingerprintText(policy) {
  const s = policy?.sources || {};
  return JSON.stringify([LISTING_PREFILTER_VERSION, policy?.mode ?? null, s.title_include ?? [], s.title_exclude ?? [], s.title_keep ?? []]);
}

// Receipt block for one source (or slice): counts over genuinely new postings.
// In enforce mode `rejected` counts the verdicts sent to the ledger (the
// receipt's prefilter_rejected_count also includes postings that fell back to
// persistence when the ledger write failed, see prefilter_fallback_count).
export function emptyListingPrefilterReceipt(policy) {
  if (!policy.active) return {version: policy.version, mode: 'off', reason: policy.reason};
  const receipt = {version: policy.version, mode: policy.mode, evaluated: 0, would_reject: 0, by_reason: {}};
  if (policy.mode === 'enforce') receipt.enforced = 0;
  return receipt;
}

export function recordListingVerdict(receipt, verdict, enforced = false) {
  receipt.evaluated++;
  if (!verdict.keep) {
    receipt.would_reject++;
    receipt.by_reason[verdict.reason] = (receipt.by_reason[verdict.reason] || 0) + 1;
    if (enforced) receipt.enforced = (receipt.enforced || 0) + 1;
  }
}

// Sums slice receipts; an inactive or missing block contributes nothing.
export function sumListingPrefilterReceipts(receipts) {
  const active = receipts.filter(r => r && r.mode && r.mode !== 'off');
  if (!active.length) return receipts.find(Boolean) ?? null;
  const total = {version: active[0].version, mode: active[0].mode, evaluated: 0, would_reject: 0, by_reason: {}};
  if (active.some(r => r.enforced !== undefined)) total.enforced = 0;
  for (const r of active) {
    total.evaluated += r.evaluated || 0;
    total.would_reject += r.would_reject || 0;
    if (r.enforced !== undefined) total.enforced += r.enforced || 0;
    for (const [reason, n] of Object.entries(r.by_reason || {})) total.by_reason[reason] = (total.by_reason[reason] || 0) + Number(n);
  }
  return total;
}
