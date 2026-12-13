import test from 'node:test';
import assert from 'node:assert/strict';
import {findOverlap,keepOverrides,jobRows} from './keep-recommended.mjs';
import {recordArgs,pendingSourceIds} from './manual-pages.mjs';

const RUN='11111111-2222-3333-4444-555555555555',SRC='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('overlap matches queue rows to recommended jobs by URL and keeps their fit', () => {
 const queue=[{id:'abcdef12-0000-0000-0000-000000000000',url:'https://jobs.example.com/1',company:'Example',title:'AI Engineer'},{id:'ffff0000-0000-0000-0000-000000000000',url:'https://jobs.example.com/2'}];
 const rec=jobRows({result:{rows:[{url:'https://jobs.example.com/1',fit_score:'82',notes:'Strong fit.'}]}});
 const overlap=findOverlap(queue,rec);
 assert.equal(overlap.length,1);
 const ov=keepOverrides(overlap,{other:'LS:keep me'});
 assert.deepEqual(ov.abcdef12,{stage:'deep_review',outcome:'recommended',fit:82,reason:'Strong fit.'});
 assert.equal(ov.other,'LS:keep me');
});

test('a read page is recorded as attempted with a stable request ID', () => {
 const a=recordArgs({person:'alex',run:RUN,page:{source_id:SRC,company:'Example',candidates_seen:12,new_jobs:1,note:'Read the board.'},checkedAt:'2026-01-01T00:00:00Z'});
 assert.equal(a.request_id,'manual-11111111-aaaaaaaa');
 assert.equal(a.details.execution_status,'attempted');
 assert.equal(a.strong_matches,1);
 assert.equal('skip_reason' in a.details,false);
});

test('a skipped page carries its skip reason', () => {
 const a=recordArgs({person:'alex',run:RUN,page:{source_id:SRC,skip_reason:'checked_within_24h'}});
 assert.equal(a.details.execution_status,'skipped');
 assert.equal(a.details.skip_reason,'checked_within_24h');
 assert.equal(a.candidates_seen,0);
});

test('invalid IDs are refused and pending IDs are read from get_run', () => {
 assert.throws(()=>recordArgs({person:'alex',run:'nope',page:{source_id:SRC}}),/run_id_invalid/);
 assert.throws(()=>recordArgs({person:'alex',run:RUN,page:{source_id:'x'}}),/source_id_invalid/);
 assert.deepEqual(pendingSourceIds({source_coverage:{manual_unaccounted_source_ids:[SRC]}}),[SRC]);
});
