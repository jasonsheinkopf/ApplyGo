import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
 VALID_REVIEW_STAGES,closePlan,deterministicDecision,drainBacklog,halveSliceSize,ingestBatch,payFloor,statedSalaryMax,
 packSources,refreshConfig,requestId,submitReview,withFileLock,writeSecureJson
} from './sweep-runner.mjs';

const scope={personId:'person-placeholder',runId:'run-placeholder'};
class FakeMcp{
 constructor(handler){this.handler=handler;this.calls=[];}
 async call(name,args){this.calls.push({name,args});return this.handler(name,args,this.calls);}
}

test('refresh is locked, private, and reloads a token rotated by another process',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-operator-')),path=join(dir,'config.json');
 await writeSecureJson(path,{token_url:'https://example.invalid/token',client_id:'client',access_token:'old-access',refresh_token:'old-refresh',expires_at:0});
 const rotated={token_url:'https://example.invalid/token',client_id:'client',access_token:'other-access',refresh_token:'other-refresh',expires_at:9999999999999};
 const result=await refreshConfig(path,{fetchImpl:async()=>{
  await writeSecureJson(path,rotated);
  return {ok:false,status:400,json:async()=>({error:'invalid_grant'})};
 },now:()=>1000});
 assert.equal(result.access_token,'other-access');
 assert.equal((await stat(path)).mode&0o777,0o600);
 assert.doesNotMatch(await readFile(path,'utf8'),/Bearer|authorization/i);
});

test('run-scoped request ids are stable, input-sensitive and isolated between runs',()=>{
 const a=requestId('run-a','ingest_ats_sources',{source_ids:['one'],cursor:null});
 assert.equal(a,requestId('run-a','ingest_ats_sources',{cursor:null,source_ids:['one']}));
 assert.notEqual(a,requestId('run-b','ingest_ats_sources',{source_ids:['one'],cursor:null}));
 assert.notEqual(a,requestId('run-a','ingest_ats_sources',{source_ids:['two'],cursor:null}));
 assert.match(a,/^operator:run-a:ingest_ats_sources:/);
});

test('small sources pack to a posting budget and huge boards are sliced alone',()=>{
 assert.deepEqual(packSources([
  {id:'a',estimated_postings:20},{id:'b',estimated_postings:30},{id:'huge',estimated_postings:900},{id:'c',estimated_postings:40}
 ],100),[
  {source_ids:['a','b']},{source_ids:['huge'],slice_size:100},{source_ids:['c']}
 ]);
 assert.equal(halveSliceSize(500),250);assert.equal(halveSliceSize(1),1);
});

test('resource limits halve a persisted slice and a restart resumes its cursor',async()=>{
 let attempt=0;
 const fake=new FakeMcp(async(name,args)=>{
  assert.equal(name,'ingest_ats_sources');attempt++;
  if(attempt===1)throw Object.assign(new Error('limit'),{status:546,code:'WORKER_RESOURCE_LIMIT'});
  if(attempt===2)return {complete:false,next_cursor:'job-250'};
  assert.equal(args.source_cursor,'job-250');assert.equal(args.source_slice_size,250);
  return {complete:true,next_cursor:null};
 });
 const state={sources:{}};
 let result=await ingestBatch(fake,{...scope,batch:{source_ids:['large'],slice_size:500},state});
 assert.equal(result.continue,true);assert.deepEqual(state.sources.large,{slice_size:250,cursor:'job-250',complete:false});
 result=await ingestBatch(fake,{...scope,batch:{source_ids:['large'],slice_size:500},state});
 assert.equal(result.complete,true);assert.equal(state.sources.large.complete,true);
 assert.ok(fake.calls.every(c=>c.args.request_id.includes('run-placeholder')));
});

test('backlog pages pending rows, commits explicit decisions and queues undecided work',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-queue-')),queue=join(dir,'queue.json');
 await writeSecureJson(queue,{run_id:scope.runId,items:[
  {job:{id:'decided'},decision:{stage:'light_screen',outcome:'deferred',reason:'Explicit operator decision.'}}
 ]});
 let reads=0;
 const fake=new FakeMcp(async(name,args)=>{
  if(name==='get_run_ingestion'){
   reads++;return {rows:reads===1?[
    {id:'decided',status:'shadow_candidate',description_snapshot:{_ats_ingest_run_id:scope.runId}},
    {id:'undecided',status:'shadow_candidate',description_snapshot:{_ats_ingest_run_id:scope.runId}}
   ]:[]};
  }
  if(name==='review_candidates_batch')return {reviewed_count:1};
  throw new Error('unexpected '+name);
 });
 const result=await drainBacklog(fake,{...scope,preferences:{profile:{}},queuePath:queue,pageSize:50});
 assert.deepEqual(result,{reviewed:1,undecided:1});
 const saved=JSON.parse(await readFile(queue,'utf8'));assert.equal(saved.items[0].job.id,'undecided');
 const review=fake.calls.find(c=>c.name==='review_candidates_batch').args.reviews[0];
 assert.ok(VALID_REVIEW_STAGES.has(review.stage));assert.equal(review.stage,'light_screen');
});

test('deterministic pre-screen uses canonical role-family and freshness policy',()=>{
 const preferences={profile:{target_role_families:['product'],freshness:{max_age_days:7}}};
 assert.equal(deterministicDecision({role_family:'sales'},preferences)?.stage,'hard_filter');
 assert.match(deterministicDecision({role_family:'product',source_posted_at:'2025-01-01'},preferences,{now:Date.parse('2025-01-10')})?.reason,/freshness/);
 assert.equal(deterministicDecision({role_family:'product',source_posted_at:'2025-01-09'},preferences,{now:Date.parse('2025-01-10')}),null);
});

test('free-text locations are never hard-filtered deterministically',()=>{
 const preferences={profile:{hard_filters:{allowed_locations:['California','Remote - US']}}};
 assert.equal(deterministicDecision({location:'San Francisco, California, United States'},preferences),null);
 assert.equal(deterministicDecision({location:'US Remote'},preferences),null);
});

test('a stale lock left by a crashed process is reclaimed',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'operator-lock-')),lock=join(dir,'config.json.lock');
 await writeFile(lock,'');
 assert.equal(await withFileLock(lock,async()=>'ran',{waitMs:1,attempts:5,staleMs:0}),'ran');
});

test('a board that keeps hitting the resource limit stops at the slice floor',async()=>{
 const client={calls:0,async call(){this.calls++;throw Object.assign(new Error('limit'),{code:'WORKER_RESOURCE_LIMIT',status:546});}};
 const state={sources:{}};
 await assert.rejects(ingestBatch(client,{...scope,batch:{source_ids:['huge'],slice_size:100},state}),/slice_floor_reached/);
 assert.ok(client.calls<=4,'halving stops instead of retrying forever');
});

test('review retries against the candidate ingest run after run-membership rejection',async()=>{
 const fake=new FakeMcp(async(name,args,calls)=>{
  if(calls.length===1)throw Object.assign(new Error('review_job_not_in_run'),{code:'review_job_not_in_run'});
  assert.equal(args.run_id,'ingest-run');return {reviewed_count:1};
 });
 const job={id:'job',description_snapshot:{_ats_ingest_run_id:'ingest-run'}};
 await submitReview(fake,{...scope,job,review:{job_id:'job',stage:'hard_filter',outcome:'rejected',reason:'Explicit hard-policy failure.'}});
 assert.equal(fake.calls.length,2);assert.notEqual(fake.calls[0].args.request_id,fake.calls[1].args.request_id);
});

test('permanent source errors record a reasoned same-run deferral',async()=>{
 const fake=new FakeMcp(async(name,args,calls)=>{
  if(calls.length===1)throw Object.assign(new Error('unsupported'),{code:'source_not_in_person_api_universe'});
  assert.equal(name,'record_search_method');assert.equal(args.details.execution_status,'deferred');return {ok:true};
 });
 const result=await ingestBatch(fake,{...scope,batch:{source_ids:['unsupported']},state:{sources:{}}});
 assert.equal(result.deferred,true);assert.equal(fake.calls[1].args.company_job_source_id,'unsupported');
 assert.deepEqual(result.code,'source_not_in_person_api_universe');
 assert.match(fake.calls[1].args.request_id,/run-placeholder/);
});

test('close-out is dry-run by default and preserves exact ingestion counts',()=>{
 const plan=closePlan('run-placeholder',{totals:{new:3,changed:2,pending_review_count:0}});
 assert.equal(plan.tool,'complete_search_run');assert.equal(plan.arguments.status,'completed');
 assert.deepEqual(plan.arguments.summary.operator_sweep.counts,{new:3,changed:2,pending_review_count:0});
 const partial=closePlan('run-placeholder',{totals:{new:1}},'partial','operator_budget');
 assert.equal(partial.arguments.status,'partial');assert.equal(partial.arguments.summary.operator_sweep.reason,'operator_budget');
});

test('pay gate: the canonical compensation floor applies to a stated maximum, never to missing pay',()=>{
 const preferences={profile:{compensation:{range_max_min_usd:150000}}};
 const pay=deterministicDecision({salary_min:'110000',salary_max:'140000',salary_currency:'USD',description_snapshot:{_salary_source:'description'}},preferences);
 assert.equal(pay?.stage,'hard_filter');assert.match(pay.reason,/140000 is below canonical floor 150000 \(range stated in the posting description\)/);
 assert.equal(deterministicDecision({salary_max:150000},preferences),null,'exactly the floor passes');
 assert.equal(deterministicDecision({salary_min:100000,salary_max:200000},preferences),null,'a range reaching the floor passes');
 for(const job of [{salary_max:null},{salary_max:''},{},{salary_min:90000,salary_max:null},{salary_max:70,salary_currency:'USD'},{salary_max:90000,salary_currency:'GBP'}])
  assert.equal(deterministicDecision(job,preferences),null,JSON.stringify(job));
});

test('pay gate: the deterministic floor is the lowest of the base and regional overrides',()=>{
 assert.equal(payFloor({compensation:{range_max_min_usd:150000,regional_overrides:[{region:'Southern California',range_max_min_usd:130000},{region:'NYC',target_base_usd:180000}]}}),130000);
 assert.equal(payFloor({compensation:{target_base_usd:100000}}),null,'no gate configured');
 assert.equal(payFloor({},{min_base_salary:120000}),120000,'legacy key');
 assert.equal(payFloor({compensation:{range_max_min_usd:0}}),null,'a zero gate is no gate');
 const regional={profile:{compensation:{range_max_min_usd:150000,regional_overrides:[{region:'Outside California',range_max_min_usd:130000}]}}};
 assert.equal(deterministicDecision({salary_max:140000},regional),null,'a regional floor could still pass it: left to review');
 assert.equal(deterministicDecision({salary_max:120000},regional)?.stage,'hard_filter');
 assert.equal(statedSalaryMax({salary_max:'125000.00',salary_currency:'usd'}),125000);
});
