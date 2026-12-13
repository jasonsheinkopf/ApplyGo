import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import {pathToFileURL} from 'node:url';
import {dashboardData,VIEWS} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {nearMissReason,nearMissRow,NEAR_MISS_SQL,NEAR_MISS_MIN_FIT,GEOGRAPHY_SQL,nearMissLocationTerms} from '../../neon/functions/src/applygo-dashboard-api/near-misses.mjs';
import {locationTerms} from '../../neon/functions/src/applygo-mcp/location-terms.mjs';
import {PROMOTE_ERROR_STATUS} from '../../neon/functions/src/applygo-dashboard-api/approval.mjs';

// Near Misses: held-back high-fit jobs with a readable reason, Move to Jobs (migration 021) and Dismiss.
const NOW=Date.parse('2026-10-25T12:00:00Z'),DAY=86400000,ago=d=>new Date(NOW-d*DAY).toISOString();
// A search geography that names California, in the free-text shape profiles use.
const CA=locationTerms({allowed:['California','US remote'],preferred:['Bay Area']});
const reason=(notes,over={},terms=CA)=>nearMissReason({notes,fit_score:82,posted_at:ago(20),location:'San Francisco, CA',...over},NOW,terms);

test('reasons are short labels taken from the review note and the posting age',()=>{
 assert.equal(reason('anything',{posted_at:ago(349)}),'Stale (349 days)');
 assert.equal(reason('Freshness: official Lever posting created 2026-03-30 (the feed has no posting date)',{posted_at:null}),'Stale (209 days)','a quoted creation date counts');
 assert.equal(reason('Hard domain: securities clearing fintech (sales/FDE).'),'Judgment call (see note)','no domain is special-cased');
 assert.equal(reason('Geography: New York City, NY; policy allows California or US remote from California only.',{location:'New York City, NY'}),'Relocation');
 assert.equal(reason('Field work mainly in Chicago, so California-based employment is not established.'),'Relocation');
 assert.equal(reason('Hybrid role; the employer excludes California applicants.'),'Relocation','a note that excludes one of the person\'s places');
 assert.equal(reason('Outside the location rule.'),'Relocation');
 assert.equal(reason('Strong match.',{location:'Austin, TX'}),'Relocation');
 assert.equal(reason('Strong match.',{location:'Austin, TX; San Francisco, CA'}),'Judgment call (see note)','a California option is not a relocation');
 assert.equal(reason('Strong match.',{location:'Remote - US'}),'Judgment call (see note)');
 assert.equal(reason('Explicit seniority gate: posting requires 6+ years of software engineering experience.'),'Asks 6+ years');
 assert.equal(reason('Requires 3+ years and 8+ years in leadership.'),'Asks 8+ years');
 assert.equal(reason('Objective gate: seniority title ("Staff AI Systems Engineer") is above the early-career target.'),'Seniority');
 assert.equal(reason('Recommendation QA: field deployment and robot operations; not an AI/software role.'),'Outside target roles');
 assert.equal(reason('Example company application cap: 9 applications in the last 90 days.'),'Company application cap');
 assert.equal(reason('Recommendation QA: Owner passes Example roles after their rejection.'),'You usually pass on this company');
 assert.equal(reason('Already applied: Example FDE applied 2026-08-02 and rejected.'),'Already applied');
 assert.equal(reason('Eligibility requires a degree completed within the last 6 months; a new grad role.'),'Eligibility: graduation date');
 assert.equal(reason('No authoritative numeric compensation in the posting, so the compensation hard gate cannot be verified.'),'Salary not posted');
 assert.equal(reason('Strong agent fit at a large company held to 85. Fit 80.',{fit_score:80}),'Old 85/90 fit bar');
 assert.equal(reason('Good fit.',{fit_score:78,posted_at:ago(40)}),'Older than 14 days (40), fit under 80');
 assert.equal(reason('Good fit.',{fit_score:78,posted_at:ago(10)}),'Judgment call (see note)');
});
test('the Relocation label follows the person\'s own geography; without one the location is not compared',()=>{
 for(const terms of [[],locationTerms({}),locationTerms({allowed:['US remote']})]){
  assert.equal(reason('Strong match.',{location:'Austin, TX'},terms),'Judgment call (see note)','no geography: no location rule');
  assert.equal(reason('Hybrid role; the employer excludes California applicants.',{},terms),'Judgment call (see note)');
  assert.equal(reason('Field work requires relocation.',{},terms),'Relocation','a note that says relocation still counts');
 }
 const tx=locationTerms({allowed:['Austin, TX','Remote']});
 assert.equal(reason('Strong match.',{location:'Austin, TX'},tx),'Judgment call (see note)');
 assert.equal(reason('Strong match.',{location:'San Francisco, CA'},tx),'Relocation');
 assert.equal(reason('Strong match.',{location:'Dallas, Texas'},locationTerms({allowed:['Texas']})),'Judgment call (see note)','a state brings its metros');
 assert.equal(reason('Strong match.',{location:'Multiple Locations'},tx),'Judgment call (see note)','a vague location is not a place');
 assert.equal(reason('Strong match.',{location:'Remote - Canada'},tx),'Judgment call (see note)');
 assert.equal(reason('Strong match.',{location:'Lisbon, Portugal'},locationTerms({preferred:['Lisbon']})),'Judgment call (see note)');
 assert.equal(reason('Strong match.',{location:'Porto, Portugal'},locationTerms({preferred:['Lisbon']})),'Relocation');
 assert.equal(nearMissRow({id:'j',notes:'Strong match.',location:'Austin, TX',posted_at:ago(3)},NOW,CA).reason,'Relocation');
 assert.equal(nearMissRow({id:'j',notes:'Strong match.',location:'Austin, TX',posted_at:ago(3)},NOW).reason,'Judgment call (see note)');
 const source=readFileSync('neon/functions/src/applygo-dashboard-api/near-misses.mjs','utf8');
 assert.doesNotMatch(source,/california|fintech/i,'no place or domain is hard-coded');
});

test('the person\'s geography is read from their active profile; a failed read compares no location',async()=>{
 assert.equal(GEOGRAPHY_SQL,'select p.geography from career.job_search_profile p where p.person_id=$1 and p.active order by p.version desc limit 1');
 const seen=[],sql={unsafe:async(q,values)=>{seen.push({q,values});return [{geography:{allowed:['Colorado']}}]}};
 const terms=await nearMissLocationTerms(sql,'blair');
 assert.deepEqual(seen,[{q:GEOGRAPHY_SQL,values:['blair']}]);assert.ok(terms.includes('colorado')&&terms.includes('denver'));
 assert.deepEqual(await nearMissLocationTerms({unsafe:async()=>[]},'alex'),[],'no profile: no terms');
 const error=console.error;console.error=()=>{};
 try{assert.deepEqual(await nearMissLocationTerms({unsafe:async()=>{throw new Error('boom')}},'alex'),[])}finally{console.error=error}
});

test('a row keeps the first note line, bounded, and drops the raw notes',()=>{
 const r=nearMissRow({id:'j',notes:'Line one  with   spaces\nolder history',fit_score:80,posted_at:ago(3)},NOW);
 assert.deepEqual([r.note,r.notes,r.reason],['Line one with spaces',undefined,'Judgment call (see note)']);
 assert.equal(nearMissRow({id:'j',notes:'x'.repeat(400)},NOW).note.length,278);
});
test('the query is person-bound, shadow-only, fit 75+, live, and reads excluded employers from the profile',()=>{
 assert.equal(NEAR_MISS_MIN_FIT,75);
 assert.match(NEAR_MISS_SQL,/^j\.person_id=\$1 and j\.status in \('shadow_candidate','shadow_near_miss','shadow_rejected'\)/);
 assert.match(NEAR_MISS_SQL,/j\.fit_score>=75/);assert.match(NEAR_MISS_SQL,/j\.last_seen_at>=now\(\)-interval '7 days'/);
 assert.match(NEAR_MISS_SQL,/career\.job_search_profile p/);assert.match(NEAR_MISS_SQL,/employer exclusion:/);
 assert.match(NEAR_MISS_SQL,/feedback_type in \('pass','invalid','applied'\)/,'dismissed jobs leave the list');
 assert.match(NEAR_MISS_SQL,/coalesce\(j\.description_snapshot->>'_policy_excluded_at',''\)=''/,'jobs archived by a strict person policy stay out');
 assert.match(NEAR_MISS_SQL,/lower\(btrim\(aj\.title\)\)=lower\(btrim\(j\.title\)\)/,'the same company and title already applied is hidden');
 const source=readFileSync('neon/functions/src/applygo-dashboard-api/near-misses.mjs','utf8');
 assert.doesNotMatch(source,/spacex/i,'no person-specific employer is hard-coded');
});

function stub(rows,geography){
 const seen=[];
 const sql=async(strings,...values)=>{seen.push({q:strings.join('?'),values});return [{person_id:'owner',full_name:'Owner'}]};
 sql.unsafe=async(q,values)=>{seen.push({q,values});if(q===GEOGRAPHY_SQL)return geography?[{geography}]:[];if(q.includes('count(*)::int n'))return [{n:rows.length}];if(q.includes('order by j.fit_score desc'))return rows.map(r=>({...r,total_count:rows.length}));return []};
 return {sql,seen};
}
test('the near_misses view lists rows with reasons and a badge count; Today carries the count too',async()=>{
 assert.ok(VIEWS.has('near_misses'));
 const {sql,seen}=stub([{id:'a',company:'Example',title:'FDE',fit_score:88,notes:'Explicit seniority: requires 6+ years.',posted_at:ago(5)}]);
 const d=await dashboardData(sql,'h','owner','near_misses',0);
 assert.deepEqual([d.near_misses.length,d.near_misses[0].reason,d.near_miss_count,d.pagination.total],[1,'Asks 6+ years',1,1]);
 const q=seen.find(s=>s.q.includes('order by j.fit_score desc'));assert.deepEqual(q.values,['owner',26,0,null]);
 assert.deepEqual(seen.find(s=>s.q===GEOGRAPHY_SQL).values,['owner'],'the geography is the authorized person\'s');
 const away=[{id:'b',company:'Example',title:'FDE',fit_score:88,notes:'Strong match.',location:'Austin, TX',posted_at:ago(5)}];
 assert.equal((await dashboardData(stub(away,{allowed:['Colorado']}).sql,'h','owner','near_misses',0)).near_misses[0].reason,'Relocation');
 assert.equal((await dashboardData(stub(away,{allowed:['Austin, TX']}).sql,'h','owner','near_misses',0)).near_misses[0].reason,'Judgment call (see note)');
 assert.equal((await dashboardData(stub(away).sql,'h','owner','near_misses',0)).near_misses[0].reason,'Judgment call (see note)','no geography: no location rule');
 assert.equal((await dashboardData(stub([{id:'a'},{id:'b'}]).sql,'h','owner','gaps',0)).near_miss_count,undefined,'other views skip the count');
 assert.equal((await dashboardData(stub([{id:'a'}]).sql,'h','owner','jobs',0)).near_miss_count,undefined);
 const failing=stub([]);failing.sql.unsafe=async q=>{if(q.includes('count(*)::int n'))throw new Error('boom');return []};
 assert.equal((await dashboardData(failing.sql,'h','owner','near_misses',1)).near_miss_count,null,'a failed count never fails the view');
});

const fn=resolve('neon/functions/src/applygo-dashboard-api');
async function handler(rpcResult){
 const calls=[],dir=mkdtempSync(join(tmpdir(),'applygo-near-'));
 const src=readFileSync(join(fn,'index.ts'),'utf8')
  .replace(/import \{ rpc, refreshDatabase, sql \} from "\.\.\/\.\.\/runtime-db\.mjs";/,'const {rpc,refreshDatabase,sql}=globalThis.__nearStub;')
  .replace(/"\.\/([a-z-]+)\.mjs"/g,(_,n)=>JSON.stringify(pathToFileURL(join(fn,n+'.mjs')).href));
 let serve;globalThis.Deno={serve:f=>{serve=f}};
 globalThis.__nearStub={refreshDatabase:async()=>{},sql:async()=>[],rpc:async(name,args)=>{calls.push({name,args});return rpcResult(name,args)}};
 writeFileSync(join(dir,'index.mjs'),stripTypeScriptTypes(src,{mode:'transform'}));
 try{await import(pathToFileURL(join(dir,'index.mjs')).href+'?'+Math.random())}finally{rmSync(dir,{recursive:true,force:true})}
 const post=async(body,token='device-token')=>{const r=await serve(new Request('https://api.example/',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)}));return {status:r.status,body:await r.json()}};
 return {post,calls};
}
const job='4b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f14',ok=data=>({data,error:null});
test('near_miss_promote calls the promote RPC with a bounded reason and maps errors',async()=>{
 const results={owner:ok({ok:true,status:'recommended',resume_requested:true}),held:ok({ok:false,error:'job_not_held'}),gone:ok({ok:false,error:'job_not_found'}),
  applied:ok({ok:false,error:'already_applied'}),other:ok(null)};
 const {post,calls}=await handler((name,a)=>results[a.p_person_id]);
 let r=await post({action:'near_miss_promote',person_id:'owner',job_id:job,reason:'  worth a try '+'x'.repeat(600)});
 assert.deepEqual([r.status,r.body.status],[200,'recommended']);
 assert.equal(calls[0].name,'applygo_dashboard_promote_job_for_device');
 assert.deepEqual(Object.keys(calls[0].args),['p_device_hash','p_person_id','p_job_id','p_reason']);
 assert.equal(calls[0].args.p_reason.length,500);assert.match(calls[0].args.p_reason,/^worth a try/);
 await post({action:'near_miss_promote',person_id:'owner',job_id:job});assert.equal(calls[1].args.p_reason,null);
 assert.equal((await post({action:'near_miss_promote',person_id:'held',job_id:job})).status,409);
 assert.equal((await post({action:'near_miss_promote',person_id:'gone',job_id:job})).status,404);
 assert.match((await post({action:'near_miss_promote',person_id:'applied',job_id:job})).body.message,/already applied/);
 assert.deepEqual(await post({action:'near_miss_promote',person_id:'other',job_id:job}),{status:401,body:{error:'device_not_authorized'}});
 const before=calls.length;
 assert.equal((await post({action:'near_miss_promote',person_id:'owner',job_id:job},'')).status,401);
 assert.equal((await post({action:'near_miss_promote',person_id:'owner',job_id:'x'})).status,400);
 assert.equal((await post({action:'near_miss_promote',person_id:'',job_id:job})).status,400);
 assert.equal(calls.length,before,'malformed or unauthenticated requests never reach the database');
 assert.deepEqual(PROMOTE_ERROR_STATUS,{job_not_found:404,job_not_held:409,already_applied:409,owner_required:403});
});
test('near_miss_promote: an owner grant moves the job, a viewer grant gets 403 owner_required, an inactive grant 401 (migration 030)',async()=>{
 // The stub stands in for the database after 030: owner grant -> ok, viewer grant -> owner_required, inactive grant -> null.
 const grants={owner:{role:'owner',active:true},viewer:{role:'viewer',active:true},lapsed:{role:'owner',active:false}};
 const {post,calls}=await handler((name,a)=>{const g=grants[a.p_person_id];
  return ok(!g?.active?null:g.role==='owner'?{ok:true,status:'recommended',resume_requested:true}:{ok:false,error:'owner_required'})});
 assert.equal((await post({action:'near_miss_promote',person_id:'owner',job_id:job})).status,200);
 const r=await post({action:'near_miss_promote',person_id:'viewer',job_id:job,reason:'worth a look'});
 assert.deepEqual([r.status,r.body.ok,r.body.error],[403,false,'owner_required']);assert.match(r.body.message,/owner device/);
 assert.deepEqual(await post({action:'near_miss_promote',person_id:'lapsed',job_id:job}),{status:401,body:{error:'device_not_authorized'}});
 assert.ok(calls.every(c=>c.name==='applygo_dashboard_promote_job_for_device'),'the database decides; the API adds no second check');
});
test('before migration 021 is applied Move to Jobs reports it is not enabled',async()=>{
 const {post}=await handler(()=>({data:null,error:{code:'42883',message:'function does not exist'}}));
 assert.deepEqual(await post({action:'near_miss_promote',person_id:'owner',job_id:job}),{status:503,body:{error:'promote_unavailable',message:'Move to Jobs is not enabled yet.'}});
});

const neonSql=readFileSync('neon/migrations/021_dashboard_near_miss_promote.sql','utf8');
test('migration 021 is additive and least-privilege',()=>{
 assert.doesNotMatch(neonSql,/\b(drop|truncate|delete\s+from|alter\s+table)\b/i);
 const sig='applygo_dashboard_promote_job_for_device(text,text,uuid,text)';
 assert.ok(neonSql.includes(`revoke all on function public.${sig} from public`));
 assert.ok(neonSql.includes(`grant execute on function public.${sig} to applygo_runtime`));
});
test('the promote function checks device and grant, moves only held jobs and logs who, when and why',()=>{
 const body=neonSql.slice(neonSql.indexOf('create or replace function public.applygo_dashboard_promote_job_for_device'));
 assert.match(body,/security definer/);assert.match(body,/set search_path to 'career', 'public', 'pg_temp'/);
 assert.match(body,/d\.credential_hash=p_device_hash and d\.active=true and p_person_id=any\(d\.person_ids\)/);
 assert.match(body,/a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true/);
 assert.match(body,/where id=p_job_id and person_id=p_person_id\s+for update/);
 assert.match(body,/not like 'shadow%' or v_job\.fit_score is null/);assert.match(body,/'already_applied'/);
 for(const key of ['_promoted_at','_promoted_by','_promotion_reason','_promoted_from_status','_promoted_via','_resume_requested_at'])assert.ok(body.includes(`'${key}'`),key);
 assert.match(body,/set status='recommended'/);assert.match(body,/'Moved to Jobs from Near Misses '/);
});
test('the built dashboard has the Near Misses tab, its badge and both actions',()=>{
 if(!existsSync('dist/index.html'))return;
 const html=readFileSync('dist/index.html','utf8');
 for(const s of ["near_misses:'Near Misses'","view==='near_misses'?renderNearMisses()","action:'near_miss_promote'",'data-dismiss-job','function tabCount(k)'])assert.ok(html.includes(s),s);
});
