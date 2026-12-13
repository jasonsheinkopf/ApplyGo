// Current-architecture pages must not describe the retired Supabase backend as current.
//
// ApplyGo runs on Neon (database, functions, storage) and Vercel. The older Supabase
// backend is retired, but some pages still tell its history. This check keeps the pages a
// newcomer reads first honest.
//
// Pages checked (CURRENT_ARCHITECTURE_PAGES): README.md, START_HERE.md, AGENTS.md,
// docs/getting-started/** and docs/architecture/**.
//
// A line is flagged when its prose names a retired term (Supabase, Edge Function, pg_cron)
// and nothing marks it as history. Marker convention, from widest to narrowest:
//
// 1. Region: `<!-- docs-status: historical -->` starts a historical region, which runs until
//    `<!-- docs-status: current -->` or the end of the file. Put it at the top of a page to
//    mark the whole page historical.
// 2. Section: a heading whose text contains "historical", "legacy" or "retired"
//    (for example `## Supabase vs Neon (historical)`) marks that section, up to the next
//    heading of the same or a higher level.
// 3. Line: a line that itself says what it describes is past, with one of the words in
//    LINE_MARKER (retired, legacy, historical, history, older, formerly, previously,
//    no longer), is allowed.
//
// Not claims, so ignored: inline code spans, link targets, repository paths such as
// supabase/functions/... and identifiers such as APPLYGO_SUPABASE_URL or
// supabase_functions_vault. Fenced code blocks (including Mermaid diagrams) are checked,
// apart from paths and identifiers, because a diagram is a claim about what runs.
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';

export const RETIRED_TERMS = /\bsupabase\b|\bedge[ -]functions?\b|\bpg_cron\b/i;
export const SECTION_MARKER = /\b(historical|legacy|retired)\b/i;
export const LINE_MARKER = /\b(retired|legacy|historical|history|older|formerly|previously|no longer)\b/i;
const REGION_START = /<!--\s*docs-status:\s*historical\s*-->/i;
const REGION_END = /<!--\s*docs-status:\s*current\s*-->/i;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, {withFileTypes: true}).flatMap((x) => (x.isDirectory() ? walk(join(dir, x.name)) : [join(dir, x.name)]));
}

export function currentArchitecturePages(root = '.') {
  const top = ['README.md', 'START_HERE.md', 'AGENTS.md'].map((f) => join(root, f)).filter((f) => existsSync(f));
  const docs = ['docs/getting-started', 'docs/architecture'].flatMap((d) => walk(join(root, d))).filter((f) => f.endsWith('.md'));
  return [...top, ...docs.sort()];
}

// Remove the parts of a line that name Supabase without claiming it is the running backend.
function stripNonClaims(line, inFence) {
  let s = line;
  if (!inFence) s = s.replace(/`[^`]*`/g, ' ').replace(/\]\([^)]*\)/g, ']');
  return s
    // Repository paths are lowercase; "Supabase/PostgreSQL" in prose is still a claim.
    .replace(/(?<![\w.-])supabase\/[^\s)`'"|]*/g, ' ')
    .replace(/\b\w*_supabase\w*|\bsupabase_\w+/gi, ' ');
}

// Returns [{line, text}] for every line that presents a retired term as current.
export function findRetiredBackendClaims(text) {
  const findings = [];
  let fence = null; // the fence string while inside a fenced block
  let region = false;
  let sectionLevel = 0; // level of the open historical heading, 0 when none
  text.split(/\r?\n/).forEach((line, i) => {
    if (REGION_START.test(line)) region = true;
    if (REGION_END.test(line)) region = false;
    const f = line.match(/^\s*(```+|~~~+)/);
    if (f) {
      if (!fence) fence = f[1];
      else if (line.trim().startsWith(fence)) fence = null;
      return;
    }
    if (!fence) {
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        const level = h[1].length;
        if (sectionLevel && level <= sectionLevel) sectionLevel = 0;
        if (!sectionLevel && SECTION_MARKER.test(h[2])) sectionLevel = level;
      }
    }
    if (region || sectionLevel) return;
    if (!RETIRED_TERMS.test(stripNonClaims(line, Boolean(fence)))) return;
    if (LINE_MARKER.test(line)) return;
    findings.push({line: i + 1, text: line.trim()});
  });
  return findings;
}

export function checkCurrentArchitecturePages(root = '.') {
  return currentArchitecturePages(root).flatMap((file) =>
    findRetiredBackendClaims(readFileSync(file, 'utf8')).map((f) => `${file}:${f.line}: ${f.text.slice(0, 160)}`));
}
