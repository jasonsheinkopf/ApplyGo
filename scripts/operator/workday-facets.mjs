// Workday location facets for large boards (engineering-company-first lane).
//
// Workday CXS serves at most 2,000 postings per query, so ingestion refuses a
// board at or above that total (`ats_inventory_truncated`) unless the source
// sets `query_defaults.applied_facets`. Large employers (aerospace, medical
// devices, industrial automation) usually exceed it, and most of their postings
// are outside any one person's allowed geography anyway. This helper reads the
// board's own facet tree and picks the location values that match the person's
// geography, so an operator can save a verified `applied_facets` object instead
// of guessing facet IDs.
//
//   node scripts/operator/workday-facets.mjs <tenant>.<wdN>/<site> --person <id> [--no-remote]
//       Location terms come from the person's search geography (get_state profile.geography, read with
//       location-terms.mjs: places, state names and codes, large metros of a named state). US-wide remote
//       values are kept when the geography mentions remote (--no-remote drops them).
//   node scripts/operator/workday-facets.mjs <tenant>.<wdN>/<site> --terms "<place>,<place>" [--remote]
//       Explicit location terms instead of a person's geography.
//
// A value is picked when it names one of the terms and no other US state, and is not outside the US (a
// non-US country-region code such as "XX-YY-..." or a country name the terms do not include). Remote values
// are picked when they are US-wide or pinned to a state the terms name. Nothing about any person is coded here.
//
// Prints {tenant_key, terms, remote, total_unfaceted, total_faceted, facet_param, picked, query_defaults}.
// Network use is a public, unauthenticated CXS POST plus, with --person, one ApplyGo read; nothing is written.
import process from 'node:process';
import {STATES, locationTerms, mentionsLocation} from '../../neon/functions/src/applygo-mcp/location-terms.mjs';

const STATE_NAMES = Object.keys(STATES);
const STATE_CODES = Object.values(STATES);
// US territories: a value pinned to one is not US-wide.
const TERRITORIES = ['puerto rico', 'guam', 'american samoa', 'virgin islands', 'northern mariana islands', 'minor outlying islands'];
const TERRITORY_CODES = ['PR', 'GU', 'AS', 'VI', 'MP'];
// A Workday country-region prefix for a country other than the US ("XX-YY-CITY").
const FOREIGN_PREFIX = /^(?!US-)[A-Z]{2}-[A-Z]{2,3}\b/;
// Country names that mark a value as outside the US unless the terms name that country.
const COUNTRIES = /\b(Canada|Mexico|Costa Rica|Australia|United Kingdom|UK|Ireland|India|China|Japan|Singapore|Germany|France|Spain|Italy|Netherlands|Poland|Israel|Brazil|Argentina|Philippines)\b/i;
const REMOTE = /remote|home office/i, US = /\b(US|USA|U\.S\.|United States)\b|^US-/i;
const codeRe = code => new RegExp(`(^|[\\s,(/-])${code}([\\s,)/-]|$)`);

// State names, codes and territories a value names.
export function namedStates(d) {
  const lower = String(d).toLowerCase();
  const names = [...STATE_NAMES, ...TERRITORIES].filter(n => new RegExp(`\\b${n}\\b`).test(lower));
  const codes = [...STATE_CODES, ...TERRITORY_CODES].filter(c => codeRe(c).test(d));
  return [...names, ...codes.map(c => c.toLowerCase())];
}

// Picks a value for the terms. `terms` are lowercase location phrases (location-terms.mjs).
export function locationMatcher({terms, remote = false}) {
  if (!Array.isArray(terms) || !terms.length) throw new Error('location_terms_required: pass --person <id> (the person\'s geography) or --terms "<place>,<place>"');
  const inTerms = s => terms.includes(String(s).toLowerCase());
  const foreign = d => FOREIGN_PREFIX.test(d) || (COUNTRIES.test(d) && !inTerms(d.match(COUNTRIES)[0]));
  const otherState = d => namedStates(d).some(s => !inTerms(s));
  return d => {
    if (foreign(d)) return false;
    if (mentionsLocation(d, terms) && !otherState(d)) return true;
    return Boolean(remote && REMOTE.test(d) && US.test(d) && !otherState(d));
  };
}

// The person's location terms and remote choice from their stored geography.
export function termsFromGeography(geography) {
  return {terms: locationTerms(geography || {}), remote: /\bremote\b/i.test(JSON.stringify(geography || {}))};
}

// Leaf facet groups: groups whose values carry IDs rather than nested groups.
// Workday nests "locations" under "locationMainGroup" on many boards.
export function leafFacetGroups(facets) {
  const out = [];
  const walk = list => {
    for (const f of list || []) {
      const values = Array.isArray(f.values) ? f.values : [];
      if (f.facetParameter && values.some(v => v && v.id && !Array.isArray(v.values))) out.push(f);
      walk(values.filter(v => Array.isArray(v?.values)));
    }
  };
  walk(facets);
  return out;
}

const PREFERRED = [/^locations$/i, /Region_State|State_Region|RegionState|state/i, /^location/i];

// Returns {facet_param, values:[{id, descriptor, count}], applied_facets} or null
// when the board exposes no location facet with a matching value.
export function selectLocationFacets(facets, match) {
  if (typeof match !== 'function') throw new Error('location matcher required (locationMatcher)');
  const groups = leafFacetGroups(facets);
  for (const re of PREFERRED) {
    const group = groups.find(g => re.test(g.facetParameter));
    if (!group) continue;
    const values = group.values.filter(v => v?.id && typeof v.descriptor === 'string' && match(v.descriptor));
    if (values.length) {
      return {
        facet_param: group.facetParameter,
        values: values.map(v => ({id: v.id, descriptor: v.descriptor, count: v.count ?? null})),
        applied_facets: {[group.facetParameter]: values.map(v => v.id)},
      };
    }
  }
  return null;
}

export function workdayCxsUrl(tenantKey) {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})\/([a-z0-9][a-z0-9_-]{0,99})$/i.exec(String(tenantKey || '').trim());
  if (!m) throw new Error('tenant_key must be <tenant>.<wdN>/<site>');
  return `https://${m[1].toLowerCase()}.${m[2].toLowerCase()}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}/jobs`;
}

async function listing(url, appliedFacets, transport) {
  const response = await transport(url, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body: JSON.stringify({appliedFacets, limit: 20, offset: 0, searchText: ''}), signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`workday_http_${response.status}`);
  return response.json();
}

export async function planWorkdayFacets(tenantKey, {terms, remote = false, transport = fetch} = {}) {
  const match = locationMatcher({terms, remote});
  const url = workdayCxsUrl(tenantKey);
  const first = await listing(url, {}, transport);
  const picked = selectLocationFacets(first.facets, match);
  if (!picked) return {tenant_key: tenantKey, total_unfaceted: first.total, error: 'no_matching_location_facet'};
  const faceted = await listing(url, picked.applied_facets, transport);
  return {
    tenant_key: tenantKey, terms, remote, total_unfaceted: first.total, total_faceted: faceted.total,
    under_cap: Number(faceted.total) < 2000, facet_param: picked.facet_param,
    picked: picked.values.map(v => `${v.descriptor} (${v.count})`),
    query_defaults: {applied_facets: picked.applied_facets},
  };
}

const USAGE = 'usage: node scripts/operator/workday-facets.mjs <tenant>.<wdN>/<site> (--person <id> [--no-remote] | --terms "<place>,<place>" [--remote])';

async function main(argv) {
  const [tenantKey] = argv;
  const arg = name => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1] ?? null; };
  if (!tenantKey || tenantKey.startsWith('--')) throw new Error(USAGE);
  let terms, remote;
  if (arg('--terms')) {
    terms = arg('--terms').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    remote = argv.includes('--remote');
  } else {
    const {requirePerson, configPath} = await import('./session.mjs');
    const {McpToolClient} = await import('../sweep/parallel-sweep.mjs');
    const personId = requirePerson(argv);
    const state = await new McpToolClient(configPath(argv)).call('get_state', {person_id: personId});
    ({terms, remote} = termsFromGeography(state?.profile?.geography));
    if (!terms.length) throw new Error('no_geography: the person\'s search profile names no place; pass --terms "<place>,<place>"');
  }
  if (argv.includes('--no-remote')) remote = false;
  console.log(JSON.stringify(await planWorkdayFacets(tenantKey, {terms, remote}), null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2)).catch(e => { console.error(`STOP: ${e.message}`); process.exitCode = 1; });
