import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findRetiredBackendClaims, checkCurrentArchitecturePages, currentArchitecturePages} from './check-retired-backend.mjs';

const lines = (text) => findRetiredBackendClaims(text).map((f) => f.line);

test('prose that presents Supabase, Edge Functions or pg_cron as current is flagged', () => {
  assert.deepEqual(lines([
    '# Overview',
    'Supabase stores canonical career state.',
    'A deterministic Edge Function hydrates the feeds.',
    'The hydrator runs from pg_cron.',
    '- **Production database:** Supabase/PostgreSQL.',
    'Neon stores canonical career state.',
  ].join('\n')), [2, 3, 4, 5]);
});

test('a line that says it describes the past is allowed', () => {
  assert.deepEqual(lines([
    'Supabase is the retired older backend.',
    'Installations on the legacy Supabase path keep working.',
    'This is history: Supabase hosted the functions.',
    'Supabase hosted the functions.',
  ].join('\n')), [4]);
});

test('a heading marked historical, legacy or retired covers its section up to the next heading of the same or higher level', () => {
  assert.deepEqual(lines([
    '# Supabase vs Neon (historical)',
    'Supabase is the canonical backend.',
    '## Details',
    'The dashboard calls Supabase.',
    '# Setup',
    'Connect a Supabase project.',
    '## Legacy functions',
    'Deploy with the Supabase CLI.',
    '## Now',
    'Supabase hosts the API.',
  ].join('\n')), [6, 10]);
});

test('docs-status region markers cover a whole page or a span', () => {
  assert.deepEqual(lines('<!-- docs-status: historical -->\n# Old page\nSupabase is canonical.\n'), []);
  assert.deepEqual(lines([
    'Intro.',
    '<!-- docs-status: historical -->',
    'Supabase is canonical.',
    '# A heading does not end the region',
    'Supabase hosts the API.',
    '<!-- docs-status: current -->',
    'Supabase hosts the API.',
  ].join('\n')), [7]);
});

test('paths, identifiers, inline code and link targets are not claims', () => {
  assert.deepEqual(lines([
    'Function sources live in supabase/functions/applygo-mcp/ today.',
    'Set `APPLYGO_SUPABASE_URL` only on old installs.',
    'The manifest key APPLYGO_SUPABASE_URL and supabase_functions_vault stay.',
    'See [the hydrator](../supabase-notes.md) for details.',
    'Run `supabase functions deploy` there.',
  ].join('\n')), []);
});

test('fenced code and Mermaid diagrams are checked, and a # line inside a fence is not a heading', () => {
  assert.deepEqual(lines([
    '```mermaid',
    'flowchart LR',
    '  V --> A[Supabase applygo-dashboard-api]',
    '```',
    '```text',
    'supabase/',
    '  migrations and functions',
    '# legacy comment inside a fence',
    'SUPABASE current authoritative production state',
    '```',
  ].join('\n')), [3, 9]);
});

test('the check walks only the current-architecture pages and reports file and line', () => {
  const root = mkdtempSync(join(tmpdir(), 'retired-backend-'));
  try {
    for (const d of ['docs/getting-started', 'docs/architecture/deep', 'docs/course']) mkdirSync(join(root, d), {recursive: true});
    writeFileSync(join(root, 'README.md'), '# ApplyGo\nNeon stores state.\n');
    writeFileSync(join(root, 'START_HERE.md'), 'Supabase hosts the functions.\n');
    writeFileSync(join(root, 'docs/architecture/deep/map.md'), '# Map\n\nThe Supabase database is canonical.\n');
    writeFileSync(join(root, 'docs/getting-started/old.md'), '<!-- docs-status: historical -->\nSupabase is canonical.\n');
    writeFileSync(join(root, 'docs/course/chapter.md'), 'Supabase is canonical.\n');
    assert.deepEqual(currentArchitecturePages(root).map((f) => f.slice(root.length + 1)).sort(),
      ['README.md', 'START_HERE.md', 'docs/architecture/deep/map.md', 'docs/getting-started/old.md']);
    const found = checkCurrentArchitecturePages(root).map((f) => f.slice(root.length + 1).replace(/: .*/, ''));
    assert.deepEqual(found.sort(), ['START_HERE.md:1', 'docs/architecture/deep/map.md:3']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('the repository pages pass', () => {
  assert.deepEqual(checkCurrentArchitecturePages(), []);
});
