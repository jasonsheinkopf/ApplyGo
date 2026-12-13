// Review queue, review loop, screening pack loading and import, run metrics, application recording and Gmail intake against fake clients.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {commitDecisions,pullPending,reviewFor} from './review-queue.mjs';
import {reviewLoop} from './review-loop.mjs';
import {funnelMetrics,readiness,reasonCategory} from './run-metrics.mjs';
import {applicationEvents} from './applications.mjs';
import {lifecycleCalls,noiseCheckpoint} from './gmail-intake.mjs';
import {compilePolicy} from './screen-rules.mjs';
import {toolError} from '../sweep/parallel-sweep.mjs';
import {fileURLToPath} from 'node:url';
import {loadScreeningPolicy,loadDiscoveryFilters} from './screening.mjs';
import {importScreening,importPlan} from './import-screening.mjs';

const policy=compilePolicy(JSON.parse(readFileSync(new URL('./fixtures/screening-rules.example.json',import.meta.url),'utf8')));
const fakeClient=handler=>{const calls=[];return {calls,async call(name,args){calls.push({name,args});return handler(name,args,calls);}};};
const row=(id,title,extra={})=>({id,company:'Example Corp',title,location:'Elmstead, NWV',source_posted_at:new Date(Date.now()-2*864e5).toISOString(),description:'',description_snapshot:{_ats_ingest_run_id:'run-old'},...extra});

test('pullPending pages pending rows into queue items',async()=>{
 const rows=Array.from({length:150},(_,i)=>row(`job-${i}`,'AI Engineer'));
 const c=fakeClient((name,args)=>({rows:rows.slice(args.offset,args.offset+args.limit)}));
 const q=await pullPending(c,{personId:'p1',runId:'run-1'});
 assert.equal(q.length,150);assert.equal(c.calls.length,2);assert.ok(c.calls.every(x=>x.args.pending_only===true));
 assert.equal(q[0].run,'run-old');
});

test('commitDecisions batches, stays idempotent and falls back to the ingest run',async()=>{
 const queue=[{id:'a',age:1,run:'run-old'},{id:'b',age:2,run:'run-old'},{id:'c',age:3}];
 const decisions={a:{stage:'light_screen',outcome:'rejected',reason:'Role family: x.'},b:{stage:'deep_review',outcome:'recommended',reason:'Pick.',fit:90}};
 const c=fakeClient((name,args)=>{
  if(args.run_id==='run-1'&&args.reviews.length>1)throw toolError({code:'review_job_not_in_run'});
  if(args.run_id==='run-1'&&args.reviews[0].job_id==='b')throw toolError({code:'review_job_not_in_run'});
  return {replayed:false,result:{reviewed:args.reviews.map(r=>({job_id:r.job_id,outcome:r.outcome}))}};
 });
 const r=await commitDecisions(c,{personId:'p1',runId:'run-1',queue,decisions});
 assert.deepEqual(r.committed.sort(),['a','b']);assert.deepEqual(r.remaining.map(x=>x.id),['c']);
 assert.deepEqual(r.recommended.map(x=>x.job_id),['b']);
 assert.deepEqual(c.calls.map(x=>[x.args.run_id,x.args.reviews.map(y=>y.job_id).join()]),[['run-1','a,b'],['run-1','a'],['run-1','b'],['run-old','b']]);
 const again=fakeClient(()=>({reviewed:[]}));
 await commitDecisions(again,{personId:'p1',runId:'run-1',queue:queue.slice(0,1),decisions});
 assert.equal(again.calls[0].args.request_id,c.calls[1].args.request_id,'same input, same request ID');
 assert.equal(reviewFor({id:'x',age:4},{stage:'light_screen',outcome:'rejected',reason:'r',rule:'neg_plc'}).selection_dimensions.operator_rule,'neg_plc');
 assert.deepEqual(reviewFor({id:'x',age:4},{stage:'deep_review',outcome:'recommended',fit:82,reason:'r',tags:['teaching']}).selection_dimensions.tags,['teaching'],'override tags reach the review');
 assert.equal('tags' in reviewFor({id:'x',age:4},{stage:'deep_review',outcome:'recommended',fit:82,reason:'r'}).selection_dimensions,false);
});

test('reviewLoop stops for review, finishes, or reports a closed run',async()=>{
 const pending=[row('j1','PLC Controls Engineer'),row('j2','Manufacturing AI Engineer')];
 const client=fakeClient((name,args)=>name==='get_run_ingestion'?{rows:args.offset?[]:pending}:{reviewed:args.reviews.map(r=>({job_id:r.job_id,outcome:r.outcome}))});
 const logs=[];
 const r=await reviewLoop({client,personId:'p1',runId:'run-1',policy,hold:1,sweep:async()=>({run_id:'run-1',outcome:'sources_remaining',sources_remaining:4}),log:m=>logs.push(m)});
 assert.equal(r.stop,'review_needed');assert.equal(r.undecided.length,1);
 assert.ok(logs.some(l=>/^UNDECIDED j2 /.test(l)));
 assert.ok(client.calls.some(x=>x.name==='review_candidates_batch'&&x.args.reviews[0].job_id==='j1'));
 const done=await reviewLoop({client:fakeClient(()=>({rows:[]})),personId:'p1',policy,sweep:async()=>({run_id:'run-2',outcome:'sources_complete',sources_remaining:0}),log:()=>{}});
 assert.deepEqual([done.stop,done.runId],['done','run-2']);
 const closed=await reviewLoop({client:fakeClient(()=>({rows:[]})),personId:'p1',policy,sweep:async()=>({run_id:'run-3',outcome:'run_closed'}),log:()=>{}});
 assert.equal(closed.stop,'run_closed');
});

test('funnel metrics reconcile and close guards hold',()=>{
 const snap=(stage,outcome,reason='')=>({description_snapshot:{_ats_review_stage:stage,_ats_review_outcome:outcome,_ats_review_reason:reason}});
 const rows=[snap('hard_filter','rejected','Geography: x'),snap('hard_filter','rejected','Freshness: y'),snap('light_screen','rejected','Role family: z'),snap('light_screen','deferred'),snap('deep_review','deferred'),snap('deep_review','recommended')];
 const f=funnelMetrics(rows,{prefilter_rejected_count:3,prefilter_rejected_by_reason:{freshness_cap_exceeded_v1:3}},{manualRecommended:1,manualSources:12});
 const m=Object.fromEntries(f.metrics.map(([s,c])=>[s,c]));
 assert.deepEqual(m,{retrieved:10,hard_filter:5,light_screen:3,deep_review:3,official_verify:2,recommended:2,persisted:2});
 assert.deepEqual(f.metrics[1][2],{freshness_cap_exceeded_v1:3,geography:1,freshness:1});
 assert.equal(reasonCategory('Role family: x'),'role_family');
 assert.deepEqual(readiness({totals:{pending_review_count:0,candidate_count:6}},6),{ready:true,blockers:[]});
 assert.deepEqual(readiness({in_progress_sources:[1],unattempted_source_ids:[1,2],totals:{pending_review_count:2,candidate_count:7}},6).blockers,['in_progress_sources=1','unattempted_sources=2','pending_reviews=2','row_count_mismatch=6/7']);
 // A chain whose source already recorded a failed slice is accounted, as on the server.
 assert.deepEqual(readiness({in_progress_sources:[{source_id:'nv',next_cursor:'c1'}],unattempted_source_ids:[],totals:{pending_review_count:0,candidate_count:2}},2),{ready:true,blockers:[]});
 const verified=funnelMetrics([snap('hard_filter','rejected','Geography: x'),snap('official_verify','recommended')],{});
 assert.deepEqual(Object.fromEntries(verified.metrics.map(([s,c])=>[s,c])),{retrieved:2,hard_filter:1,light_screen:1,deep_review:1,official_verify:1,recommended:1,persisted:1});
});

test('only confirmed submissions become applied events',()=>{
 const ok={job_id:'j1',status:'submitted',submitted_at:'2026-10-16T01:00:00Z',company:'Example Corp',title:'FDE',platform:'greenhouse',confirmation_text:'Thank you for applying.'};
 const [e]=applicationEvents('p1',[ok]);
 assert.deepEqual([e.event_type,e.source_type,e.source_external_id,e.request_id],['applied','apply_engine','greenhouse:j1','apply_engine:j1:applied:v1']);
 for(const bad of [{...ok,status:'dry_run_complete'},{...ok,status:'captcha_blocked'},{...ok,confirmation_text:''}])
  assert.throws(()=>applicationEvents('p1',[ok,bad]),/unconfirmed_submissions_refused/);
});

test('Gmail intake calls are stable per message',()=>{
 const {event,checkpoint}=lifecycleCalls('p1',{message_id:'m1',at:'2026-10-16T00:00:00Z',job_id:'j1',company:'Example Corp',title:'FDE',event_type:'rejected',basis:'company_and_role_named_in_email'});
 assert.deepEqual([event.request_id,event.source_type,event.source_external_id],['gmail:m1:rejected:v1','gmail','m1']);
 const cp=checkpoint({id:'app-1'});
 assert.deepEqual([cp.status,cp.classification,cp.evidence.operation_request_ids,cp.evidence.application_id],['processed','application_rejection',['gmail:m1:rejected:v1'],'app-1']);
 assert.throws(()=>lifecycleCalls('p1',{message_id:'m1'}),/lifecycle_at_required/);
 assert.equal(noiseCheckpoint('p1',{message_id:'m2',reason:'newsletter'}).status,'ignored');
});

test('the screening pack and discovery filters come from get_screening_rules, a local file overrides them',async()=>{
 const pack=JSON.parse(readFileSync(new URL('./fixtures/screening-rules.example.json',import.meta.url),'utf8'));
 const stored=(screening_rules,discovery_filters)=>fakeClient(name=>{assert.equal(name,'get_screening_rules');return {version:4,screening_rules,discovery_filters};});
 const none=await loadScreeningPolicy({client:stored(null,null),personId:'alex'});
 assert.deepEqual([none.source,none.policy.rules.length],['none',0]);assert.match(none.note,/^NO_SCREENING_RULES: .*every job goes to review/);
 const db=await loadScreeningPolicy({client:stored(pack,null),personId:'alex'});
 assert.deepEqual([db.source,db.version,db.policy.rules.length,db.note],['database',4,pack.rules.length,null]);
 const file=await loadScreeningPolicy({file:fileURLToPath(new URL('./fixtures/screening-rules.example.json',import.meta.url))});
 assert.equal(file.source,'file');
 await assert.rejects(loadScreeningPolicy({client:stored(null,null)}),/person_id_required/);
 await assert.rejects(loadDiscoveryFilters({client:stored(pack,null),personId:'alex'}),/filters_missing/);
 const f=await loadDiscoveryFilters({client:stored(null,{text_any:['\\bAI\\b'],location_any:['Northwind']}),personId:'alex'});
 assert.equal(f.source,'database');assert.ok(f.filters.text_any[0].test('AI engineer'));
});

test('import-screening is a dry run by default, writes once with --apply and skips unchanged values',async()=>{
 const pack=JSON.parse(readFileSync(new URL('./fixtures/screening-rules.example.json',import.meta.url),'utf8'));
 const filters={text_any:['\\bAI\\b']};
 let db={version:3,screening_rules:null,discovery_filters:null};
 const client=fakeClient((name,args)=>{
  if(name==='get_screening_rules')return db;
  assert.equal(name,'update_screening_rules');
  db={version:db.version+1,screening_rules:args.screening_rules??db.screening_rules,discovery_filters:args.discovery_filters??db.discovery_filters};
  return {replayed:false,result:{action:'updated',version:db.version}};
 });
 const files={screening_rules:{file:'p.json',value:pack},discovery_filters:{file:'f.json',value:filters}};
 const logs=[];
 const dry=await importScreening({client,personId:'alex',files,log:m=>logs.push(m)});
 assert.equal(dry.applied,false);assert.equal(client.calls.length,1);
 assert.ok(logs.some(l=>l.startsWith('IMPORT screening_rules {"label"')));assert.ok(logs.includes('DRY_RUN: rerun with --apply to save these values'));
 assert.ok(!logs.join('\n').includes('Northwind Valley'),'the pack itself is never printed');
 const applied=await importScreening({client,personId:'alex',files,apply:true,log:()=>{}});
 assert.equal(applied.applied,true);
 const call=client.calls.find(x=>x.name==='update_screening_rules');
 assert.deepEqual([call.args.person_id,call.args.requested_by,Boolean(call.args.request_id)],['alex','owner',true]);
 assert.deepEqual(db.screening_rules,pack);
 const rerun=await importScreening({client,personId:'alex',files,apply:true,log:()=>{}});
 assert.equal(rerun.applied,false);assert.equal(client.calls.filter(x=>x.name==='update_screening_rules').length,1);
 assert.deepEqual(importPlan({screening_rules:{file:'x',value:null},discovery_filters:{file:'y',value:null}},db),{screening_rules:{action:'no_file',file:'x'},discovery_filters:{action:'no_file',file:'y'}});
 assert.throws(()=>importPlan({screening_rules:{file:'x',value:{schema_version:2}},discovery_filters:{file:'y',value:null}},db),/schema_version/);
});
