import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DOC, loadTools, renderTable, replaceTable, summary, SUMMARY_MAX} from './mcp-tools.mjs';

const tools = await loadTools();

test('the MCP tool reference lists every tool the server offers, as generated', () => {
  const doc = readFileSync(DOC, 'utf8');
  assert.equal(replaceTable(doc, renderTable(tools)), doc, 'Run: node scripts/docs/mcp-tools.mjs');
  for (const t of tools) assert.ok(doc.includes(`| \`${t.name}\` |`), `${t.name} is missing from the table`);
  assert.ok(tools.length > 50 && tools.some(t => t.name === 'get_capabilities'));
});

test('reads and writes are told apart by the read-only annotation', () => {
  const table = renderTable(tools);
  const [reads, writes] = table.split('### Writes');
  assert.match(reads, /\| `get_state` \|/);
  assert.doesNotMatch(reads, /\| `record_lead` \|/);
  assert.match(writes, /\| `record_lead` \| `lead_key`, `subject`, `description` \|/);
});

test('summaries keep the first sentence, drop issue numbers and stay short', () => {
  assert.equal(summary('Lease one job (#1336). Requires the policy.'), 'Lease one job.');
  assert.equal(summary('Tags (e.g. Agentic). More.'), 'Tags (e.g. Agentic).');
  assert.equal(summary('Read it: a.b and c. stage is x.'), 'Read it: a.b and c.');
  const long = summary(`Do a thing (${'detail '.repeat(40)}) with ${'many words '.repeat(40)}end.`);
  assert.ok(long.length <= SUMMARY_MAX + 2 && long.endsWith('…') && !long.includes('detail'));
});
