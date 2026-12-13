import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import {scanText} from './check-private-data.mjs';
import {checkCurrentArchitecturePages} from './check-retired-backend.mjs';
function walk(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(x=>x.isDirectory()?walk(join(dir,x.name)):[join(dir,x.name)])}
const docs=['README.md','AGENTS.md',...walk('docs'),...walk('playbooks'),...walk('agents')].filter(x=>x.endsWith('.md'));
const broken=[];
for(const file of docs){const body=readFileSync(file,'utf8');for(const m of body.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)){const target=m[1].split('#')[0];if(!target||/^[a-z]+:|^\/\//i.test(target))continue;if(!existsSync(resolve(dirname(file),target)))broken.push(`${file}: ${target}`)}}
assert.deepEqual(broken,[],'Broken relative documentation links');
// #1467: current-architecture pages do not present the retired Supabase backend as current.
// Pages: README.md, START_HERE.md, AGENTS.md, docs/getting-started/**, docs/architecture/**.
// Mark history with a `<!-- docs-status: historical -->` ... `<!-- docs-status: current -->` region
// (at the top: the whole page), a heading containing historical/legacy/retired (that section),
// or a line that itself says retired/legacy/older/historical. Details: scripts/checks/check-retired-backend.mjs.
assert.deepEqual(checkCurrentArchitecturePages(),[],'Current-architecture pages describe the retired Supabase backend as current; mark history as described in scripts/checks/check-retired-backend.mjs');
const t=JSON.parse(readFileSync('docs/automation/task-templates.json','utf8'));
assert.equal(t.schema_version,3);
assert.deepEqual(t.tasks.map(x=>[x.key,x.minute]),[['job_search_funnel',20],['gmail_lifecycle_leads',35],['funnel_repair',50]]);
assert.equal(new Set(t.tasks.map(x=>x.key)).size,3);
assert.deepEqual(scanText(JSON.stringify(t,null,1)),[],'task templates hold no personal or installation data');
assert.doesNotMatch(JSON.stringify(t),/\b(Asia|America|Europe|Australia|Africa|Pacific)\\?\/[A-Z]/,'task templates name no fixed timezone');
assert.match(t.common_prompt,/\{repository\}/);
assert.match(t.tasks[0].prompt,/ingest_ats_sources/);
assert.match(t.tasks[0].prompt,/BEFORE filters/);
// Production run source scope has one canonical definition (playbooks/search/source-coverage.md).
assert.match(t.tasks[0].prompt,/source_coverage\.unaccounted_source_ids/);
assert.match(t.tasks[0].prompt,/full watched supported API assignment/);
assert.match(t.tasks[0].prompt,/SAME existing running sweep/);
const scopeDoc=readFileSync('playbooks/search/source-coverage.md','utf8');
assert.match(scopeDoc,/api_scope="full_watchlist"/);
assert.match(scopeDoc,/0, 12, 80/);
assert.match(scopeDoc,/next invocation resumes it automatically/);
// #123: screening before more retrieval is enforced by the server, not only by prompts.
assert.match(scopeDoc,/review_backlog_blocks_ingestion/);
assert.doesNotMatch(t.tasks[0].prompt,/12 sources = 8 \\+ 4/);
assert.match(t.common_prompt,/never automatically re-enable/);
// #120: one operating contract for all three missions; pauses are report-only.
assert.match(t.common_prompt,/playbooks\/search\/source-coverage\.md/);
for(const file of ['playbooks/search/scheduled-job-search.md','playbooks/applications/gmail-lifecycle-intake.md','playbooks/maintenance/funnel-repair.md'])assert.match(readFileSync(file,'utf8'),/requires: \[[^\]]*applygo\.source-coverage/,`${file} must require the shared sweep contract`);
const contractFiles=['AGENTS.md','playbooks/shared.md','playbooks/search/source-coverage.md','playbooks/search/production-search.md','playbooks/search/scheduled-job-search.md','playbooks/applications/gmail-lifecycle-intake.md','playbooks/maintenance/funnel-repair.md','docs/automation/scheduled-tasks.md','docs/automation/applygo-mcp.md','docs/automation/task-templates.json','neon/seeds/seed_playbooks.sql'];
const contradictions=[/re-?enable (it|them|the task|an unexpectedly)/i,/12 = 8 \+ 4/,/12 sources = 8/,/future rotations/i,/assigned rotation batch/i,/ingest every (active|watched)/i];
for(const file of contractFiles){const body=readFileSync(file,'utf8');for(const re of contradictions)assert.doesNotMatch(body,re,`${file} contradicts the shared operating contract (${re})`);}
// #1461: playbooks are grouped by job; every folder has a README and the top index lists every playbook.
const index=readFileSync('playbooks/README.md','utf8');
for(const dir of readdirSync('playbooks',{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name)){
 assert.ok(existsSync(`playbooks/${dir}/README.md`),`playbooks/${dir}/ needs a README.md`);
 for(const f of readdirSync(`playbooks/${dir}`).filter(f=>f.endsWith('.md')&&f!=='README.md'))
  assert.ok(index.includes(`(${dir}/${f})`),`playbooks/README.md must list ${dir}/${f}`);
}
// The old agents/ paths are one-line redirect stubs only, never a second copy of a playbook.
for(const f of walk('agents').filter(f=>f.endsWith('.md')&&!f.endsWith('README.md'))){
 const body=readFileSync(f,'utf8');
 assert.match(body,/^Moved to \[`playbooks\/[\w/.-]+\.md`\]\([^)]+\)\. This stub will be removed in the next release\.\n$/,`${f} must stay a one-line redirect stub`);
}
console.log(`Checked ${docs.length} documentation files and three portable task templates`);
