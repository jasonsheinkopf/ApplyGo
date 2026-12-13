// Location terms from a person's search geography (career.job_search_profile.geography, active row).
//
// The geography is free text in a jsonb whose shape differs between people ({allowed, preferred,
// regions, ...}). Every string value at any depth is read, except under keys that list places to
// avoid (excluded, blocked, not_allowed, ...). Each string is split into clauses (",", ";", "(",
// ". "); a clause with a negation ("not", "no", "except", "outside", ...) is dropped. The rest is
// split on connectors ("or", "and", "in", "from", "/", ...) into place phrases, and words about work
// mode or scope (remote, hybrid, only, any, US, nationwide, ...) are dropped, so a phrase is left
// only when it names a place. A US state name also brings its postal code, and for the states in
// METROS a few large metro areas, so "California" matches "San Francisco Bay Area" or "Irvine, CA".
// Country-wide words (US, USA, United States) are never terms: they cannot tell one US range or
// location from another.
//
// Used by the salary parser (salary.mjs: which stated range to prefer) and the dashboard's Near
// Misses labels (applygo-dashboard-api/near-misses.mjs). Nothing about any person is coded here.

export const STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE',
  nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC',
  'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA',
  washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};
const STATE_OF_CODE = Object.fromEntries(Object.entries(STATES).map(([name, code]) => [code, name]));

// Large metro areas and their common short forms, added when a geography names the state.
export const METROS = {
  CA: ['calif', 'bay area', 'sf bay area', 'san francisco bay area', 'san francisco', 'sf', 'silicon valley', 'san jose', 'oakland',
    'berkeley', 'palo alto', 'mountain view', 'sunnyvale', 'santa clara', 'redwood city', 'san mateo', 'menlo park',
    'los angeles', 'la', 'pasadena', 'long beach', 'santa monica', 'el segundo', 'torrance', 'orange county', 'irvine',
    'costa mesa', 'san diego', 'sacramento'],
  NY: ['new york city', 'nyc', 'manhattan', 'brooklyn'],
  WA: ['seattle', 'bellevue', 'redmond', 'kirkland', 'tacoma', 'spokane'],
  MA: ['boston', 'cambridge', 'somerville', 'waltham'],
  TX: ['austin', 'dallas', 'houston', 'san antonio', 'fort worth', 'plano'],
  CO: ['denver', 'boulder', 'colorado springs'],
  IL: ['chicago', 'evanston'],
  GA: ['atlanta'],
  PA: ['philadelphia', 'pittsburgh'],
  OR: ['portland'],
  FL: ['miami', 'tampa', 'orlando'],
  NC: ['raleigh', 'durham', 'charlotte', 'research triangle'],
  MI: ['detroit', 'ann arbor'],
  MN: ['minneapolis', 'saint paul'],
  UT: ['salt lake city'],
  AZ: ['phoenix', 'tempe', 'scottsdale'],
  VA: ['arlington', 'reston'],
  NJ: ['newark', 'jersey city', 'princeton'],
  DC: ['washington dc', 'washington d.c'],
};
const ALIASES = new Set(Object.values(METROS).flat());

const SKIP_KEY = /exclu|block|deny|disallow|avoid|reject|never|^not_|_not_/i;
const NEGATION = /\b(not|no|never|except|excluding|exclude[sd]?|outside|avoid|without)\b/i;
const CLAUSE = /[,;()[\]{}]|\.\s/;
const CONNECTOR = /[/|+&:]|\s-\s|\b(?:or|and|in|from|within|near|around|across|via|e\.g|i\.e|incl|including)\b/i;
const STOP_PHRASES = /\b(united states( of america)?|north america|on[- ]site|in[- ]office|time ?zones?|work from home|home[- ]based)\b/gi;
const STOP = new Set(('remote remotely hybrid onsite office offices only any all anywhere everywhere city cities based prefer preferred '
  + 'ok okay open to the a an of us usa u.s u.s.a america american worldwide global globally nationwide international country countrywide '
  + 'state states statewide metro metropolitan greater area areas region regions regional location locations willing relocate relocation '
  + 'commute commutable distance miles mi km hours pst pt est et cst ct mst mt utc gmt friendly first required flexible full fully '
  + 'work working wfh eligible eligibility authorized authorization residents resident citizens allowed ideally plus also either '
  + 'major large top tier hub hubs day days week weeks month months per').split(' '));
const MAX_TERMS = 200, MAX_TEXT = 2000;

function strings(value, out, depth = 0) {
  if (out.length >= MAX_TERMS || depth > 6 || value == null) return out;
  if (typeof value === 'string') out.push(value.slice(0, MAX_TEXT));
  else if (Array.isArray(value)) for (const v of value) strings(v, out, depth + 1);
  else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!SKIP_KEY.test(k)) strings(v, out, depth + 1);
  return out;
}

function phrases(text) {
  const out = [];
  for (const clause of String(text).split(CLAUSE)) {
    if (NEGATION.test(clause)) continue;
    for (const piece of clause.split(CONNECTOR)) {
      if (!piece) continue;
      const raw = piece.toLowerCase().replace(/\s+/g, ' ').trim().replace(/^[.'"\s-]+|[.'"\s-]+$/g, '');
      if (!raw) continue;
      if (ALIASES.has(raw) || STATES[raw]) { out.push(raw); continue; }
      const words = raw.replace(STOP_PHRASES, ' ').split(/\s+/).map(w => w.replace(/^[.'"-]+|[.'"-]+$/g, '')).filter(w => w && !STOP.has(w) && !/^\d+$/.test(w));
      const phrase = words.join(' ');
      if (phrase.length >= 2 && /\p{L}/u.test(phrase)) out.push(phrase);
    }
  }
  return out;
}

// The person's location terms: lowercase phrases, unique, in first-seen order. [] for no geography.
export function locationTerms(geography) {
  const terms = new Set();
  const add = t => { if (terms.size < MAX_TERMS) terms.add(t); };
  for (const text of strings(geography, [])) for (const phrase of phrases(text)) {
    add(phrase);
    // A two-letter phrase is a postal code unless it is a metro short form ("LA" is Los Angeles here).
    const code = STATES[phrase] ?? (phrase.length === 2 && !ALIASES.has(phrase) && STATE_OF_CODE[phrase.toUpperCase()] ? phrase.toUpperCase() : null);
    if (!code) continue;
    add(code.toLowerCase());
    add(STATE_OF_CODE[code]);
    for (const metro of METROS[code] ?? []) add(metro);
  }
  return [...terms];
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const compiled = new Map();
// A two-letter term (a postal code, "SF", "LA") matches only in capitals; longer terms match in any case.
// Both match whole words only.
function matcher(terms) {
  const key = terms.join('\u0000');
  let m = compiled.get(key);
  if (m) return m;
  const short = terms.filter(t => t.length <= 2).map(t => escape(t.toUpperCase()));
  const long = terms.filter(t => t.length > 2).map(escape);
  m = {
    short: short.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${short.join('|')})(?![\\p{L}\\p{N}])`, 'u') : null,
    long: long.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${long.join('|')})(?![\\p{L}\\p{N}])`, 'iu') : null,
  };
  if (compiled.size > 100) compiled.clear();
  compiled.set(key, m);
  return m;
}

// True when the text names one of the terms.
export function mentionsLocation(text, terms) {
  if (!Array.isArray(terms) || !terms.length || !text) return false;
  const s = String(text), m = matcher(terms);
  return Boolean(m.short?.test(s) || m.long?.test(s));
}

// Every place this module knows (state names, postal codes, metros): a location naming one is a place.
const KNOWN_PLACES = [...Object.keys(STATES), ...Object.values(STATES).map(c => c.toLowerCase()), ...ALIASES];
// True when a free-text job location names a place: it has a "City, Region" comma or names a known place.
// "Multiple locations", "United States" or "Hybrid" are not places.
export function namesPlace(location) {
  const s = String(location ?? '').trim();
  if (!s) return false;
  return /\p{L}{2,}.*,\s*\p{L}{2,}/u.test(s) || mentionsLocation(s, KNOWN_PLACES);
}
