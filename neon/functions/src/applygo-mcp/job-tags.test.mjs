import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeJobTagDefinitions,jobTagsFromPolicy,normalizeJobTagAssignment,tagKeyFromLabel,JOB_TAG_LIMITS,BUILTIN_JOB_TAGS,builtinJobTagsIn,stampJobTagChanges,jobTagRecheckSince,saveJobTags} from './job-tags.mjs';

const defs=normalizeJobTagDefinitions([
 {label:'Agentic',description:'Builds or deploys AI agents.'},
 {label:'Physical AI',description:'AI working with vehicles, devices, robots or other engineered systems.'},
 {key:'teaching',label:'Education',description:'Teaching, training, enablement or developer education is a core part of the job.'}
]);

test('a tag list derives keys from labels and keeps given keys',()=>{
 assert.deepEqual(defs.map(t=>t.key),['agentic','physical-ai','teaching']);
 assert.equal(tagKeyFromLabel('  AI / ML Ops! '),'ai-ml-ops');
 assert.deepEqual(normalizeJobTagDefinitions([]),[]);
});

test('a tag list refuses duplicates, bad keys, long labels, missing descriptions and unknown fields',()=>{
 const bad=[
  [{label:'A',description:'x'},{label:'a',description:'y'}],
  [{label:'A',description:'x',key:'Has Space'}],
  [{label:'x'.repeat(JOB_TAG_LIMITS.label+1),description:'x'}],
  [{label:'A'}],
  [{label:'A',description:'x',color:'red'}],
  [{label:'A',description:'x',changed_at:'2026-01-01T00:00:00Z'}],
  Array.from({length:JOB_TAG_LIMITS.max_tags+1},(_,i)=>({label:'T'+i,description:'x'})),
  'not a list'
 ];
 for(const list of bad)assert.throws(()=>normalizeJobTagDefinitions(list),{message:'invalid_job_tags'});
});

test('stored lists are read leniently',()=>{
 assert.deepEqual(jobTagsFromPolicy(null),[]);
 assert.deepEqual(jobTagsFromPolicy({job_tags:[{key:'ok',label:'OK'},{key:'Bad Key',label:'x'},{key:'ok',label:'dup'},'x']}).map(t=>t.key),['ok']);
});

test('an assignment accepts keys or labels, dedupes and keeps the list order',()=>{
 assert.deepEqual(normalizeJobTagAssignment(['teaching','Physical AI','agentic','teaching'],defs),['agentic','physical-ai','teaching']);
 assert.deepEqual(normalizeJobTagAssignment([],defs),[]);
 assert.equal(normalizeJobTagAssignment(undefined,defs),null);
});

test('an assignment refuses tags outside the person\'s list and names the allowed keys',()=>{
 assert.throws(()=>normalizeJobTagAssignment(['agentic','sales'],defs),e=>e.message==='invalid_job_tags'&&e.status===400&&e.details.unknown[0]==='sales'&&e.details.allowed.includes('teaching'));
 assert.throws(()=>normalizeJobTagAssignment(['agentic'],[]),e=>/update_job_tags/.test(e.details.action));
 assert.throws(()=>normalizeJobTagAssignment('agentic',defs),{message:'invalid_job_tags'});
});

test('Remote is built in: a person\'s own list cannot define it, and an entry for it is merged rather than refused',()=>{
 assert.deepEqual(BUILTIN_JOB_TAGS.map(t=>[t.key,t.label,t.builtin]),[['remote','Remote',true]]);
 const list=[{label:'Remote',description:'mine'},{key:'remote',label:'Work from home',description:'x'},{label:'Agentic',description:'agents'}];
 assert.deepEqual(normalizeJobTagDefinitions(list).map(t=>t.key),['agentic']);
 assert.deepEqual(builtinJobTagsIn(list),['remote']);assert.deepEqual(builtinJobTagsIn([{label:'Agentic'}]),[]);
 const nine=[{label:'Remote',description:'x'},...Array.from({length:JOB_TAG_LIMITS.max_tags},(_,i)=>({label:'T'+i,description:'x'}))];
 assert.equal(normalizeJobTagDefinitions(nine).length,JOB_TAG_LIMITS.max_tags,'Remote does not count toward the limit');
 assert.deepEqual(jobTagsFromPolicy({job_tags:[{key:'remote',label:'Remote',description:'old'},{key:'agentic',label:'Agentic'}]}).map(t=>t.key),['agentic'],'a stored remote tag is left to the built-in one');
 assert.deepEqual(normalizeJobTagAssignment(['agentic','Remote'],defs),['remote','agentic'],'the built-in key or label is always accepted, first');
 assert.deepEqual(normalizeJobTagAssignment(['remote'],[]),['remote'],'even for a person with no tags of their own');
});

test('changed_at is stamped on a new tag or a changed description, and the re-check point follows it',()=>{
 const before=[{key:'agentic',label:'Agentic',description:'agents',changed_at:'2026-10-01T00:00:00.000Z'},{key:'teaching',label:'Teaching',description:'teach'}];
 const next=[{key:'agentic',label:'Agents',description:'agents'},{key:'teaching',label:'Teaching',description:'teaching is core'},{key:'ops',label:'Ops',description:'ops'}];
 const now='2026-12-01T00:00:00.000Z',out=stampJobTagChanges(next,before,now);
 assert.deepEqual(out.map(t=>t.changed_at),['2026-10-01T00:00:00.000Z',now,now],'a rename keeps the stamp; a new description or key gets now');
 assert.deepEqual(jobTagsFromPolicy({job_tags:[{key:'a',label:'A',changed_at:'not a date'}]})[0].changed_at,undefined);
 assert.equal(jobTagRecheckSince(out,new Set(['agentic','teaching'])),now);
 assert.equal(jobTagRecheckSince([before[0]],new Set()),'2026-10-01T00:00:00.000Z');
 assert.equal(jobTagRecheckSince([before[1]],new Set(['teaching'])),null,'an old unstamped tag that jobs carry needs nothing');
 assert.equal(jobTagRecheckSince([before[1]],new Set()),'','an old unstamped tag that no job carries: re-check jobs never checked');
 assert.equal(jobTagRecheckSince([],new Set()),null);
});

test('saveJobTags plans a one-tag change under the row lock and audits it',async()=>{
 const queries=[];let policy={job_tags:[{key:'agentic',label:'Agentic',description:'agents',changed_at:'2026-10-01T00:00:00.000Z'}]};
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('for update'))return [{version:2,ranking_policy:policy}];
  if(q.includes('update career.job_search_profile')){policy=values[0];return [{version:3}]}
  if(q.includes('strategy_change'))return [{id:'s1',created_at:'x'}];
  return [];};tx.json=x=>x;
 const r=await saveJobTags(tx,'alex',before=>[...before,{label:'Teaching',description:'Teaching is core.'}],{requested_by:'dashboard',rationale:'Added from the dashboard.',source:'dashboard job_tag_add'},new Date('2026-12-01T00:00:00Z'));
 assert.deepEqual([r.version,r.added_keys,r.job_tags.map(t=>t.key)],[3,['teaching'],['agentic','teaching']]);
 assert.deepEqual(policy.job_tags.map(t=>t.changed_at),['2026-10-01T00:00:00.000Z','2026-12-01T00:00:00.000Z']);
 assert.deepEqual(queries.find(x=>x.q.includes('change_log')).values.slice(2),['Job tags: added teaching','dashboard job_tag_add']);
 await assert.rejects(saveJobTags(tx,'alex',before=>[...before,...Array.from({length:8},(_,i)=>({label:'T'+i,description:'x'}))],{requested_by:'d',rationale:'r'}),{message:'invalid_job_tags'});
});
