import test from 'node:test';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {planVersions,versionBody,promptName,isRepoPrompt,sha256,manifestCandidates} from './langfuse-sync.mjs';

const v=(key,text,time='2026-10-18T00:00:00Z')=>({source_key:key,text,source_time:time,note:key});

test('prompt names stay what they were before the move to playbooks/', () => {
 assert.equal(promptName('playbooks/shared.md'),'applygo/agents/shared');
 assert.equal(promptName('playbooks/search/funnel-stage-integrity.md'),'applygo/agents/funnel-stage-integrity');
 assert.equal(promptName('playbooks/routines/discovery.md'),'applygo/agents/chatgpt/discovery');
 assert.equal(promptName('playbooks/routines/morning-shortlist.md'),'applygo/agents/chatgpt/morning-shortlist');
 assert.equal(promptName('playbooks/routines/job-search-funnel.md'),'applygo/routines/job-search-funnel');
 assert.equal(promptName('playbooks/routines/preamble-shell.md'),'applygo/routines/common');
 assert.equal(promptName('playbooks/routines/preamble-connector.md'),'applygo/routines/preamble-connector');
 // Older commits still carry the old paths.
 assert.equal(promptName('agents/funnel-stage-integrity.md'),'applygo/agents/funnel-stage-integrity');
 assert.equal(promptName('docs/automation/routines/common.md'),'applygo/routines/common');
 assert.ok(isRepoPrompt('playbooks/shared.md'));
 assert.ok(isRepoPrompt('playbooks/outreach/email-outreach.md'));
 assert.ok(!isRepoPrompt('playbooks/README.md'));
 assert.ok(!isRepoPrompt('playbooks/routines/README.md'));
 assert.ok(!isRepoPrompt('agents/shared.md'),'the redirect stubs are not prompts');
 assert.ok(!isRepoPrompt('playbooks/routines/sub/x.md'));
 assert.ok(!isRepoPrompt('docs/getting-started/install.md'));
});

test('every playbook has its own prompt name', () => {
 const files=execFileSync('git',['ls-files','playbooks'],{encoding:'utf8'}).trim().split('\n').filter(isRepoPrompt);
 const names=files.map(promptName);
 assert.equal(new Set(names).size,names.length,'two playbooks map to one Langfuse prompt');
});

test('a first sync plans every distinct version, oldest first', () => {
 const plan=planVersions([], [v('a','one'),v('b','two'),v('c','two'),v('d','three')]);
 assert.deepEqual(plan.map(x=>x.source_key),['a','b','d']);
 assert.equal(plan[0].sha256,sha256('one'));
});

test('a re-run adds only versions Langfuse does not have', () => {
 const existing=[{config:{source_key:'a',sha256:sha256('one')}},{config:{source_key:'b',sha256:sha256('two')}}];
 assert.deepEqual(planVersions(existing,[v('a','one'),v('b','two')]),[]);
 assert.deepEqual(planVersions(existing,[v('a','one'),v('b','two'),v('e','four')]).map(x=>x.source_key),['e']);
 // Same text as the current version under a new key: nothing to add.
 assert.deepEqual(planVersions(existing,[v('f','two')]),[]);
});

test('a standing manifest entry is keyed by content', async () => {
 const {writeFileSync,mkdtempSync}=await import('node:fs');
 const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const dir=mkdtempSync(join(tmpdir(),'lf-'));
 writeFileSync(join(dir,'pack.json'),'{"rules":[]}');
 writeFileSync(join(dir,'m.json'),JSON.stringify([{name:'applygo/screening/pack',versions:[{file:join(dir,'pack.json')}]}]));
 const [p]=manifestCandidates(join(dir,'m.json'),'2026-11-08T05:00:00Z');
 assert.equal(p.versions[0].source_key,`sha256:${sha256('{"rules":[]}').slice(0,16)}`);
 assert.equal(p.versions[0].source_time,'2026-11-08T05:00:00Z');
 // Unchanged file on the next sync: nothing to add.
 const existing=[{config:{source_key:p.versions[0].source_key,sha256:sha256('{"rules":[]}')}}];
 assert.deepEqual(planVersions(existing,p.versions),[]);
});

test('only the newest version is labeled production and the source is recorded', () => {
 const [c]=planVersions([], [v('git:abc:playbooks/shared.md','text','2026-10-18T10:00:00+09:00')]);
 const body=versionBody('applygo/agents/shared',c,{isNewest:true});
 assert.deepEqual(body.labels,['production']);
 assert.equal(body.type,'text');
 assert.equal(body.config.source_time,'2026-10-18T10:00:00+09:00');
 assert.equal(versionBody('x',c,{isNewest:false}).labels.length,0);
});
