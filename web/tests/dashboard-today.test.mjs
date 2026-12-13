import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {dashboardData,VIEWS} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {todayView,todaySince,TODAY_LIMITS,APPROVAL_SCAN_LIMIT} from '../../neon/functions/src/applygo-dashboard-api/today.mjs';
import {FEEDBACK_REASONS,feedbackReasonText,APPROVAL_DAILY_LIMIT} from '../../neon/functions/src/applygo-dashboard-api/approval.mjs';
import {inlineScripts,scriptHash} from '../../scripts/build/add-csp.mjs';

// Today view, Pass/Invalid reason codes and Approve to apply (migration 015).
const fn=resolve('neon/functions/src/applygo-dashboard-api');
async function handler(rpcResult){
 const calls=[],dir=mkdtempSync(join(tmpdir(),'applygo-today-'));
 const src=readFileSync(join(fn,'index.ts'),'utf8')
  .replace(/import \{ rpc, refreshDatabase, sql \} from "\.\.\/\.\.\/runtime-db\.mjs";/,'const {rpc,refreshDatabase,sql}=globalThis.__todayStub;')
  .replace(/"\.\/([a-z-]+)\.mjs"/g,(_,n)=>JSON.stringify(pathToFileURL(join(fn,n+'.mjs')).href));
 assert.match(src,/__todayStub/);
 let serve;globalThis.Deno={serve:f=>{serve=f}};
 globalThis.__todayStub={refreshDatabase:async()=>{},sql:async()=>[],rpc:async(name,args)=>{calls.push({name,args});return rpcResult(name,args)}};
 writeFileSync(join(dir,'index.mjs'),stripTypeScriptTypes(src,{mode:'transform'}));
 try{await import(pathToFileURL(join(dir,'index.mjs')).href+'?'+Math.random())}finally{rmSync(dir,{recursive:true,force:true})}
 const post=async(body,token='device-token')=>{const r=await serve(new Request('https://api.example/',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)}));return {status:r.status,body:await r.json()}};
 return {post,calls};
}
const job='4b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f14';
const ok=data=>({data,error:null});

test('a reason chip sends its code and note to the reason RPC; no code keeps the original RPC',async()=>{
 const {post,calls}=await handler((name,a)=>ok({ok:true,feedback_type:a.p_feedback_type,reason_code:a.p_reason_code??null}));
 let r=await post({action:'job_feedback',person_id:'owner',job_id:job,feedback_type:'pass',reason_code:'too_senior',note:' Staff level ',reason:'Too senior: Staff level'});
 assert.deepEqual([r.status,r.body.reason_code],[200,'too_senior']);
 assert.equal(calls[0].name,'applygo_dashboard_job_feedback_with_reason_for_device');
 assert.deepEqual(Object.keys(calls[0].args),['p_device_hash','p_person_id','p_job_id','p_feedback_type','p_reason_code','p_note']);
 assert.deepEqual([calls[0].args.p_reason_code,calls[0].args.p_note,calls[0].args.p_person_id],['too_senior','Staff level','owner']);
 assert.match(calls[0].args.p_device_hash,/^[0-9a-f]{64}$/);
 r=await post({action:'job_feedback',person_id:'owner',job_id:job,feedback_type:'invalid',reason_code:'stale_closed'});
 assert.equal(calls[1].args.p_note,null);
 r=await post({action:'job_feedback',person_id:'owner',job_id:job,feedback_type:'pass',reason:'free text only'});
 assert.equal(calls[2].name,'applygo_dashboard_job_feedback_for_device');assert.equal(calls[2].args.p_reason,'free text only');
});
test('unknown codes and a code on Applied are refused before the database',async()=>{
 const {post,calls}=await handler(()=>ok({ok:true}));
 for(const body of [{feedback_type:'pass',reason_code:'not_a_code'},{feedback_type:'pass',reason_code:'constructor'},{feedback_type:'applied',reason_code:'other'}])
  assert.deepEqual(await post({action:'job_feedback',person_id:'owner',job_id:job,...body}),{status:400,body:{error:'invalid_reason_code'}},JSON.stringify(body));
 assert.equal(calls.length,0);
});
test('before migration 015 is applied a coded reason falls back to the original RPC with readable text',async()=>{
 const {post,calls}=await handler(name=>name.endsWith('_with_reason_for_device')?{data:null,error:{code:'42883',message:'function does not exist'}}:ok({ok:true}));
 const r=await post({action:'job_feedback',person_id:'owner',job_id:job,feedback_type:'pass',reason_code:'pay_too_low',note:'Below range'});
 assert.equal(r.status,200);assert.deepEqual(calls.map(c=>c.name),['applygo_dashboard_job_feedback_with_reason_for_device','applygo_dashboard_job_feedback_for_device']);
 assert.equal(calls[1].args.p_reason,'Pay too low: Below range');
});
test('apply_approval maps to the approval RPC and reports the daily limit clearly',async()=>{
 const results={owner:ok({ok:true,decision:'approve',approved_today:2,daily_limit:5}),full:ok({ok:false,error:'daily_approval_limit',approved_today:5,daily_limit:5}),
  closed:ok({ok:false,error:'job_not_actionable'}),missing:ok({ok:false,error:'job_not_found'}),other:ok(null)};
 const {post,calls}=await handler((name,a)=>results[a.p_person_id]);
 let r=await post({action:'apply_approval',person_id:'owner',job_id:job,decision:'approve'});
 assert.deepEqual([r.status,r.body.approved_today],[200,2]);
 assert.equal(calls[0].name,'applygo_dashboard_apply_approval_for_device');
 assert.deepEqual(Object.keys(calls[0].args),['p_device_hash','p_person_id','p_job_id','p_decision']);
 r=await post({action:'apply_approval',person_id:'full',job_id:job,decision:'approve'});
 assert.equal(r.status,429);assert.equal(r.body.error,'daily_approval_limit');assert.match(r.body.message,/at most 5 jobs per day/);
 assert.equal((await post({action:'apply_approval',person_id:'closed',job_id:job,decision:'not_now'})).status,409);
 assert.equal(calls.at(-1).args.p_decision,'not_now');
 assert.equal((await post({action:'apply_approval',person_id:'missing',job_id:job,decision:'approve'})).status,404);
 assert.deepEqual(await post({action:'apply_approval',person_id:'other',job_id:job,decision:'approve'}),{status:401,body:{error:'device_not_authorized'}});
 const before=calls.length;
 assert.deepEqual(await post({action:'apply_approval',person_id:'owner',job_id:job,decision:'approve'},''),{status:401,body:{error:'device_authorization_required'}});
 for(const body of [{decision:'yes'},{decision:'constructor'},{decision:''},{decision:'approve',job_id:'x'}])
  assert.equal((await post({action:'apply_approval',person_id:'owner',job_id:job,...body})).status,400,JSON.stringify(body));
 assert.equal(calls.length,before,'malformed or unauthenticated approvals never reach the database');
});
test('apply_approval: an owner grant approves, a viewer grant gets 403 owner_required, an inactive grant 401 (migration 029)',async()=>{
 // The stub stands in for the database after 029: owner grant -> ok, viewer grant -> owner_required, inactive grant -> null.
 const grants={owner:{role:'owner',active:true},viewer:{role:'viewer',active:true},lapsed:{role:'owner',active:false}};
 const {post,calls}=await handler((name,a)=>{const g=grants[a.p_person_id];
  return ok(!g?.active?null:g.role==='owner'?{ok:true,already:false,decision:a.p_decision,approved_today:1,daily_limit:5}:{ok:false,error:'owner_required'})});
 assert.deepEqual([(await post({action:'apply_approval',person_id:'owner',job_id:job,decision:'approve'})).status],[200]);
 for(const decision of ['approve','not_now']){
  const r=await post({action:'apply_approval',person_id:'viewer',job_id:job,decision});
  assert.equal(r.status,403,decision);assert.equal(r.body.error,'owner_required');assert.equal(r.body.ok,false);
  assert.match(r.body.message,/owner device/);
 }
 assert.deepEqual(await post({action:'apply_approval',person_id:'lapsed',job_id:job,decision:'approve'}),{status:401,body:{error:'device_not_authorized'}});
 assert.ok(calls.every(c=>c.name==='applygo_dashboard_apply_approval_for_device'),'the database decides; the API adds no second check');
});
test('job feedback: an owner grant saves, a viewer grant gets 403 owner_required, an inactive grant 401 (migration 030)',async()=>{
 // The stub stands in for the database after 030 (both feedback RPCs): owner -> ok, viewer -> owner_required, inactive -> null.
 const grants={owner:{role:'owner',active:true},viewer:{role:'viewer',active:true},lapsed:{role:'owner',active:false}};
 const {post,calls}=await handler((name,a)=>{const g=grants[a.p_person_id];
  return ok(!g?.active?null:g.role==='owner'?{ok:true,feedback_type:a.p_feedback_type}:{ok:false,error:'owner_required'})});
 const bodies=[{feedback_type:'pass',reason:'Too senior'},{feedback_type:'pass',reason_code:'too_senior'},{feedback_type:'invalid',reason_code:'stale_closed'},{feedback_type:'applied',reason:''}];
 for(const body of bodies){
  assert.equal((await post({action:'job_feedback',person_id:'owner',job_id:job,...body})).status,200,JSON.stringify(body));
  const r=await post({action:'job_feedback',person_id:'viewer',job_id:job,...body});
  assert.equal(r.status,403,JSON.stringify(body));assert.equal(r.body.error,'owner_required');assert.equal(r.body.ok,false);
  assert.match(r.body.message,/owner device/);
  assert.deepEqual(await post({action:'job_feedback',person_id:'lapsed',job_id:job,...body}),{status:401,body:{error:'device_not_authorized'}});
 }
 assert.deepEqual([...new Set(calls.map(c=>c.name))].sort(),['applygo_dashboard_job_feedback_for_device','applygo_dashboard_job_feedback_with_reason_for_device'],'the database decides; the API adds no second check');
 const missing=await handler(()=>ok({ok:false,error:'job_not_found'}));
 assert.deepEqual(await missing.post({action:'job_feedback',person_id:'owner',job_id:job,feedback_type:'pass'}),{status:404,body:{ok:false,error:'job_not_found'}},'other errors keep their body');
});
test('profiles carry the device grant role so the page can hide Approve for a viewer',async()=>{
 const seen=[];const sql=async(strings,...values)=>{const q=strings.join('?');seen.push(q);
  return q.includes('dashboard_access')?[{person_id:'alex',full_name:'Alex',role:'viewer'}]:[]};
 sql.unsafe=async()=>[];
 const data=await dashboardData(sql,'device','alex','gaps',0,{});
 assert.match(seen.find(q=>q.includes('dashboard_access')),/w\.active,a\.role\s/);
 assert.equal(data.profiles[0].role,'viewer');
});
test('reason labels and the readable reason text match the SQL function',()=>{
 const migration=readFileSync('neon/migrations/015_dashboard_feedback_reasons_and_apply_approval.sql','utf8');
 for(const [code,label] of Object.entries(FEEDBACK_REASONS)){assert.match(migration,new RegExp(`when '${code}' then '${label.replace('/','\\/')}'`));assert.match(migration,new RegExp(`'${code}'[,)]`))}
 assert.equal(feedbackReasonText('location',' Onsite only '),'Location: Onsite only');
 assert.equal(feedbackReasonText('other',''),'Other');assert.equal(feedbackReasonText('',' note '),'note');
 assert.equal(APPROVAL_DAILY_LIMIT,5);
});

// The migration: additive, person-checked, exact snapshot keys and a server-side daily limit.
const neonSql=readFileSync('neon/migrations/015_dashboard_feedback_reasons_and_apply_approval.sql','utf8');
test('the migration is additive',()=>{
 assert.doesNotMatch(neonSql,/\bdrop\s+(table|view|function|index|column)/i);
 assert.match(neonSql,/alter table career\.job_feedback add column if not exists reason_code text;/);
 assert.doesNotMatch(neonSql,/create or replace function public\.applygo_dashboard_job_feedback_for_device\(/,'the original feedback function is unchanged');
 for(const sig of ['applygo_dashboard_job_feedback_with_reason_for_device(text,text,uuid,text,text,text)','applygo_dashboard_apply_approval_for_device(text,text,uuid,text)']){
  assert.ok(neonSql.includes(`revoke all on function public.${sig} from public`),sig);
  assert.ok(neonSql.includes(`grant execute on function public.${sig} to applygo_runtime`),sig);
 }
});
test('the approval function requires device and grant, locks per person and writes the agreed keys',()=>{
 const body=neonSql.slice(neonSql.indexOf('create or replace function public.applygo_dashboard_apply_approval_for_device'));
 assert.match(body,/security definer/);assert.match(body,/set search_path to 'career', 'public', 'pg_temp'/);
 assert.match(body,/d\.credential_hash=p_device_hash and d\.active=true and p_person_id=any\(d\.person_ids\)/);
 assert.match(body,/a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true/);
 assert.match(body,/pg_advisory_xact_lock\(hashtextextended\('applygo_apply_approval:'\|\|p_person_id,0\)\)/);
 assert.match(body,/where id=p_job_id and person_id=p_person_id\s+for update/);
 assert.match(body,/c_daily_limit constant integer := 5;/);assert.match(body,/'daily_approval_limit'/);
 assert.match(body,/jsonb_build_object\('_apply_approved_at',v_now,'_apply_approved_by',v_label\)/);
 assert.match(body,/jsonb_build_object\('_apply_rejected_at',v_now\)/);
 assert.match(body,/coalesce\(lower\(v_job\.status\),''\)<>'recommended'/);
});

// Migration 029: only an active owner grant may approve; everything else is 015's function unchanged.
const sql029=readFileSync('neon/migrations/029_dashboard_owner_role_for_approval.sql','utf8');
const approvalFn=t=>{const i=t.indexOf('create or replace function public.applygo_dashboard_apply_approval_for_device');return t.slice(i,t.indexOf('$function$;',i)+11)};
test('029 adds only the owner check to the 015 approval function',()=>{
 const before=approvalFn(neonSql),after=approvalFn(sql029);
 const check=after.match(/\n  -- Approving to apply \(or withdrawing an approval\)[\s\S]*?return jsonb_build_object\('ok',false,'error','owner_required'\);\n  end if;/)?.[0];
 assert.ok(check,'the owner check is present');
 assert.match(check,/a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true and a\.role='owner'/);
 assert.equal(after.replace(check,''),before,'signature, settings and the rest of the body are 015 unchanged');
 assert.ok(after.indexOf(check)>after.indexOf('return null;'),'no device or no active grant still returns null first (401)');
 assert.ok(after.indexOf(check)<after.indexOf('pg_advisory_xact_lock'),'a viewer is refused before any lock or write');
});
test('029 keeps grants and changes no feedback function',()=>{
 const sig='applygo_dashboard_apply_approval_for_device(text,text,uuid,text)';
 assert.ok(sql029.includes(`revoke all on function public.${sig} from public`));
 for(const role of ['anon','authenticated'])assert.ok(sql029.includes(`revoke all on function public.${sig} from ${role}`),role);
 for(const role of ['service_role','applygo_runtime'])assert.ok(sql029.includes(`grant execute on function public.${sig} to ${role}`),role);
 assert.doesNotMatch(sql029.replace(approvalFn(sql029),''),/\b(drop|alter|insert|update|delete)\s+(table|function|view|into|from|career\.)/i,'no schema or row changes outside the function');
 assert.doesNotMatch(sql029,/create or replace function public\.applygo_dashboard_job_feedback/);
 assert.equal((sql029.match(/create or replace function/g)||[]).length,1);
});

// Migration 030: every other dashboard write needs an active owner grant too. Each function is its source body plus
// one inserted block, placed after the device (and grant) check and before any lock or write.
const sql030=readFileSync('neon/migrations/030_dashboard_owner_role_for_writes.sql','utf8');
const fnText=(t,name)=>{const i=t.indexOf('create or replace function public.'+name+'(');assert.ok(i>=0,name);return t.slice(i,t.indexOf('$function$;',i)+11)};
const inserted=(before,after)=>{const b=before.split('\n'),a=after.split('\n');let p=0;while(p<b.length&&b[p]===a[p])p++;let s=0;while(s<b.length-p&&b[b.length-1-s]===a[a.length-1-s])s++;
 assert.deepEqual([...a.slice(0,p),...a.slice(a.length-s)],b,'only whole lines are inserted');return a.slice(p,a.length-s).join('\n')+'\n'};
const OWNER=/if not exists \(\n    select 1 from career\.dashboard_access a\n    where a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true and a\.role='owner'\n  \) then\n    return jsonb_build_object\('ok',false,'error','owner_required'\);\n  end if;\n$/;
const WRITES030=[
 ['applygo_dashboard_job_feedback_for_device','neon/migrations/010_dashboard_applied_feedback.sql','(text,text,uuid,text,text)'],
 ['applygo_dashboard_promote_job_for_device','neon/migrations/021_dashboard_near_miss_promote.sql','(text,text,uuid,text)'],
 ['applygo_dashboard_network_action_for_device','neon/migrations/013_dashboard_networking.sql','(text,text,text,uuid,uuid,uuid)']];
test('030 adds only the owner check to the feedback, promote and networking functions',()=>{
 for(const [name,source] of WRITES030){
  const before=fnText(readFileSync(source,'utf8'),name),after=fnText(sql030,name),block=inserted(before,after);
  assert.match(block,OWNER,name+': the owner check ends the inserted block');
  assert.doesNotMatch(block,/\b(insert|update|delete|perform)\b/i,name+': the check writes nothing');
  const at=after.indexOf(block);
  assert.ok(at>after.indexOf('return null;'),name+': no device still returns null first (401)');
  assert.ok(at<after.indexOf(' for update'),name+': a viewer is refused before any row lock or write');
  if(name==='applygo_dashboard_job_feedback_for_device'){
   // The feedback function checked only the device; it now also needs the active grant (null, as for no device).
   assert.match(block,/^  -- [\s\S]*\n  if not exists \(\n    select 1 from career\.dashboard_access a\n    where a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true\n  \) then\n    return null;\n  end if;\n  if not exists/);
  }else assert.equal((block.match(/if not exists/g)||[]).length,1,name+': the existing device and grant check is kept as it was');
 }
});
test('030 keeps grants and leaves the reason wrapper and the approval function alone',()=>{
 for(const [name,,args] of WRITES030){
  const sig=name+args;
  assert.ok(sql030.includes(`revoke all on function public.${sig} from public`),sig);
  for(const role of ['anon','authenticated'])assert.ok(sql030.includes(`revoke all on function public.${sig} from ${role}`),sig+' '+role);
  for(const role of ['service_role','applygo_runtime'])assert.ok(sql030.includes(`grant execute on function public.${sig} to ${role}`),sig+' '+role);
 }
 assert.equal((sql030.match(/create or replace function/g)||[]).length,3);
 assert.doesNotMatch(sql030,/create or replace function public\.applygo_dashboard_(job_feedback_with_reason|apply_approval)_for_device/);
 let rest=sql030;for(const [name] of WRITES030)rest=rest.replace(fnText(sql030,name),'');
 assert.doesNotMatch(rest,/\b(drop|alter|insert|update|delete)\s+(table|function|view|into|from|career\.)/i,'no schema or row changes outside the functions');
 assert.deepEqual(readdirSync('neon/migrations').filter(f=>f.startsWith('030_')),['030_dashboard_owner_role_for_writes.sql']);
});

// The Today view: person-scoped queries, ordering, limits and per-section failure isolation.
test('todaySince accepts only a recent past timestamp',()=>{
 const now=Date.parse('2026-10-18T12:00:00Z');
 assert.equal(todaySince('2026-10-17T08:00:00Z',now),'2026-10-17T08:00:00.000Z');
 for(const v of ['','nope','2026-01-01T00:00:00Z','2026-10-19T12:00:00Z',null,'x'.repeat(50)])assert.equal(todaySince(v,now),null,String(v));
});
test('the Today view queries only the authorized person and keeps other sections when one fails',async()=>{
 const seen=[];
 const sql=async(strings,...values)=>{const q=strings.join('?');seen.push({q,values});
  if(q.includes('dashboard_access'))return [{person_id:'second',full_name:'Second'}];
  if(q.includes('v_network_outreach_due'))throw Error('view missing');
  if(q.includes('applygo_dashboard_search_status'))return [{data:{state:'running'}}];
  if(q.includes('person_workspace'))return [{policy:{enabled:false}}];
  if(q.includes('network_contact'))return [{queued:4,due_today:1,invited:2}];
  return []};
 sql.unsafe=async(q,values)=>{seen.push({q,values});
  if(q.includes('application_event'))return [{id:'a1',stage:'interview',job:{company:'Acme'},artifacts:null,answered:false,total_count:3,needs_count:2}];
  if(q.includes("_apply_approved_at','') is null")&&q.includes('is_new'))return [{id:'j1',fit_score:91,is_new:true,total_count:7,new_count:2}];
  if(q.includes('count(*)::int n'))return [{n:2}];
  return []};
 const data=await dashboardData(sql,'device','second','today',0,{since:'2026-10-17T08:00:00Z',today:'2026-10-18'});
 const t=data.today;
 assert.ok(VIEWS.has('today'));
 assert.deepEqual([t.replies.total,t.replies.rows[0].stage,t.replies.rows[0].links.posting],[3,'interview',null]);
 assert.deepEqual([t.approvals.total,t.approvals.new_since_last_visit,t.approvals.approved_today,t.approvals.remaining_today,t.approvals.daily_limit],[7,2,2,3,5]);
 assert.equal('total_count' in t.approvals.rows[0],false);
 assert.equal(t.networking,null,'a failed networking query leaves only that section empty');
 assert.deepEqual([t.status.search_status.state,t.status.applying_paused],['running',true]);
 for(const {q,values} of seen.filter(x=>!x.q.includes('dashboard_access')))assert.equal(values[0],'second',q.slice(0,80));
 assert.match(seen.find(x=>x.q.includes('last_event_type')).q,/lower\(coalesce\(a\.status,''\)\)<>'withdrawn'/,'a withdrawn application leaves Replies');
 assert.deepEqual([t.replies.needs_response,'needs_count' in t.replies.rows[0]],[2,false]);
 const repliesQ=seen.find(x=>x.q.includes('last_event_type')).q;
 assert.match(repliesQ,/filter \(where lower\(coalesce\(ev\.event_type,''\)\)<>'owner_replied'\) over\(\) needs_count/,'an owner reply is not counted as needing a response');
 assert.match(repliesQ,/order by \(lower\(coalesce\(ev\.event_type,''\)\)='owner_replied'\),/,'answered applications sort after the rest');
 const approvals=seen.find(x=>x.q.includes('is_new')).q;
 assert.match(approvals,/order by \(j\.fit_score>=85\) desc nulls last,\(\$2::timestamptz is not null and j\.discovered_at>\$2::timestamptz\) desc/);
 assert.match(approvals,/limit \$3/);assert.equal(seen.find(x=>x.q.includes('is_new')).values[2],APPROVAL_SCAN_LIMIT,'warned jobs are set aside before the 10-row page');
 assert.ok(t.approvals.rows.length<=TODAY_LIMITS.approvals);
 assert.ok(TODAY_LIMITS.approvals<=10);
});

// The full dashboard: Today is the default view, More holds the ops views, approval controls and the CSP.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function dashboard(){
 const requests=[],c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',hash:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:()=>({innerHTML:'',textContent:''}),querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},
  fetch:async(url,init)=>{requests.push({url,init});return {ok:true,status:200,json:async()=>({ok:true,decision:'approve',approved_today:3})}}});
 vm.runInContext(js,c);return {c,requests};
}
test('Today is the default view and the ops views sit under More',()=>{
 const {c}=dashboard();
 assert.equal(vm.runInContext('view',c),'today');
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(Object.keys(views))',c)),['today','jobs','near_misses','applications','networking','stats','timeline','companies','sourcing','sources','gaps','improvements','system']);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(MORE_VIEWS)',c)),['sourcing','sources','gaps','improvements','system']);
});
test('approval controls follow the job state and escape the device label',()=>{
 const {c}=dashboard();const card=x=>{c.x=x;return vm.runInContext('approvalControls(x)',c)};
 assert.equal(card({id:'j1',status:'live'}),'');
 const pending=card({id:'j"1',status:'recommended'});
 assert.match(pending,/data-approval="pending"/);assert.match(pending,/data-approve-job="j&quot;1" data-decision="approve">Approve to apply</);assert.match(pending,/data-decision="not_now">Not now</);
 const approved=card({id:'j1',status:'Recommended',apply_approved_at:'2026-10-18T01:00:00Z',apply_approved_by:'<b>Mac</b>'});
 assert.match(approved,/✓ Approved to apply/);assert.match(approved,/&lt;b&gt;Mac&lt;\/b&gt;/);assert.doesNotMatch(approved,/data-decision="approve"/);
 assert.match(card({id:'j1',status:'recommended',apply_rejected_at:'2026-10-18T01:00:00Z'}),/data-approval="not_now">.*Not now.*data-decision="approve"/);
 c.x={id:'j1',company:'Acme',title:'Engineer',status:'recommended',fit_score:90};
 assert.match(vm.runInContext('jobCard(x)',c),/data-approval="pending"/,'Jobs cards show the controls');
});
test('a viewer device sees the approval state but no Approve or Not now buttons (migration 029)',()=>{
 const {c}=dashboard();const card=x=>{c.x=x;return vm.runInContext('approvalControls(x)',c)};
 vm.runInContext("person='alex';data={profiles:[{person_id:'alex',full_name:'Alex',role:'viewer'},{person_id:'blair',full_name:'Blair',role:'owner'}]}",c);
 const pending=card({id:'j1',status:'recommended'});
 assert.match(pending,/data-approval="view_only"/);assert.match(pending,/approving needs an owner device/);assert.doesNotMatch(pending,/data-approve-job/);
 const approved=card({id:'j1',status:'recommended',apply_approved_at:'2026-10-18T01:00:00Z'});
 assert.match(approved,/✓ Approved to apply/);assert.doesNotMatch(approved,/data-approve-job/);
 assert.doesNotMatch(card({id:'j1',status:'recommended',apply_rejected_at:'2026-10-18T01:00:00Z'}),/data-approve-job/);
 vm.runInContext("person='blair'",c);assert.match(card({id:'j1',status:'recommended'}),/data-approval="pending".*data-decision="approve"/);
 vm.runInContext("person='alex';data={profiles:[{person_id:'alex',full_name:'Alex'}]}",c);
 assert.match(card({id:'j1',status:'recommended'}),/data-decision="approve"/,'no role (an older API) keeps the buttons');
 assert.equal(vm.runInContext('APPROVE_ERRORS.owner_required',c),'Only an owner device can approve. This device is paired as a viewer.');
});
test('a viewer device sees jobs, near misses and networking without any write buttons (migration 030)',()=>{
 const {c}=dashboard();
 const viewer=()=>vm.runInContext("person='alex';data={profiles:[{person_id:'alex',full_name:'Alex',role:'viewer'},{person_id:'blair',full_name:'Blair',role:'owner'}]}",c);
 const render=()=>{c.x={id:'j1',company:'Acme',title:'Engineer',status:'recommended',fit_score:90,manual_submit_reason:'Captcha'};
  c.appRow={id:'a1',job:{id:'j1'},outreach:[{contact_id:'c1',job_id:'j1',full_name:'Ann',contact_status:'accepted',next_step:'send_applied_heads_up'}]};
  return {job:vm.runInContext('jobCard(x)',c),today:vm.runInContext('todayJob(x)',c),near:vm.runInContext('nearMissCard(x)',c),outreach:vm.runInContext('outreachRows(appRow)',c),
   net:vm.runInContext("data.network={today:'2026-10-18',status_counts:{},invite_queue:[{contact_id:'c2',full_name:'Bo',note_draft:'Hi Bo',legacy_draft:false}],invite_queue_total:1,invited:[{contact_id:'c3',full_name:'Cy'}],invited_total:1,companies_to_search:[]};renderNetworking()",c)}};
 const WRITE=/data-(applied|pass|invalid|promote|dismiss)-job|data-net-action|data-approve-job/;
 viewer();let v=render();
 for(const [k,html] of Object.entries(v))assert.doesNotMatch(html,WRITE,k);
 for(const k of ['job','today','near'])assert.match(v[k],/data-view-only>View only</,k);
 assert.match(v.outreach,/Ann/);assert.match(v.net,/Copy note/,'copying a note is not a write');assert.match(v.net,/data-invited-row="c3"/);
 vm.runInContext("person='blair'",c);let o=render();
 assert.match(o.job,/data-applied-job="j1".*data-pass-job="j1".*data-invalid-job="j1"/);assert.match(o.today,/data-applied-job="j1"/);
 assert.match(o.near,/data-promote-job="j1".*data-dismiss-job="j1"/);assert.match(o.outreach,/data-net-action="network_mark_heads_up"/);
 assert.match(o.net,/network_mark_invited/);assert.match(o.net,/network_mark_accepted/);assert.doesNotMatch(o.job+o.near,/data-view-only/);
 vm.runInContext("person='alex';data={profiles:[{person_id:'alex',full_name:'Alex'}]}",c);
 assert.match(render().job,/data-pass-job/,'no role (an older API) keeps the buttons');
 assert.equal(vm.runInContext('NET_ERRORS.owner_required',c),'Only an owner device can update networking. This device is paired as a viewer.');
 assert.match(js,/throw Error\(d\.message\|\|d\.error\|\|'Could not save feedback\.'\)/,'the 403 message reaches the modal');
});
test('the Today renderer escapes rows, orders sections and shows the daily quota',()=>{
 const {c}=dashboard();
 c.__d={generated_at:'2026-10-18T00:00:00Z',today:{as_of:'2026-10-18T00:00:00Z',
  replies:{total:1,rows:[{id:'a1',stage:'interview',job:{company:'<i>Co</i>',title:'Role',url:'javascript:alert(1)'},last_event_type:'interview_requested',last_event_at:'2026-10-17T00:00:00Z',last_event_summary:'<script>x</script>'}]},
  approvals:{total:12,new_since_last_visit:1,approved_today:2,daily_limit:5,rows:[{id:'j1',company:'Acme',title:'Eng',status:'recommended',fit_score:90,is_new:true}],approved:[]},
  manual_submit:{total:0,rows:[]},networking:null,status:{applying_paused:true}}};
 const page=vm.runInContext('data=__d;renderToday()',c);
 assert.ok(page.indexOf('todayReplies')<page.indexOf('todayApprovals')&&page.indexOf('todayApprovals')<page.indexOf('todaySubmit')&&page.indexOf('todaySubmit')<page.indexOf('todayNetwork')&&page.indexOf('todayNetwork')<page.indexOf('todayStatus'));
 assert.doesNotMatch(page,/<i>Co|<script>x|javascript:/);assert.match(page,/&lt;i&gt;Co&lt;\/i&gt;/);
 assert.match(page,/Interview requested/);assert.match(page,/Approved today 2\/5/);assert.match(page,/1 new since last visit/);
 assert.match(page,/Showing 1 of 12 jobs awaiting approval/);assert.match(page,/<span class="new-pill">New<\/span>/);
 assert.match(page,/Not available right now/);assert.match(page,/Applying paused/);
 assert.match(vm.runInContext('data={today:null};renderToday()',c),/Today is not available yet/);
 c.__d.today.replies={total:2,needs_response:1,rows:[c.__d.today.replies.rows[0],{id:'a2',stage:'interview',answered:true,job:{company:'Northstar Robotics',title:'FDE'},last_event_type:'owner_replied',last_event_at:'2026-10-23T12:31:06Z'}]};
 const answered=vm.runInContext('data=__d;renderToday()',c);
 assert.match(answered,/1 needs a response<\/span><span class="pill">1 answered/);assert.match(answered,/You replied/);
});
test('approving posts the decision and moves the job to the approved list',async()=>{
 const {c,requests}=dashboard();
 vm.runInContext("token='t';person='owner';renderPage=()=>{};data={today:{approvals:{total:2,approved_today:2,daily_limit:5,new_since_last_visit:1,rows:[{id:'j1',company:'A',title:'B',status:'recommended',is_new:true},{id:'j2',company:'C',title:'D',status:'recommended'}],approved:[]}}}",c);
 c.button={dataset:{approveJob:'j1',decision:'approve'},textContent:'Approve to apply',disabled:false};
 await vm.runInContext('approveJob(button)',c);
 assert.deepEqual(JSON.parse(requests[0].init.body),{action:'apply_approval',person_id:'owner',job_id:'j1',decision:'approve'});
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify([data.today.approvals.rows.map(x=>x.id),data.today.approvals.approved.map(x=>x.id),data.today.approvals.approved_today,data.today.approvals.total,data.today.approvals.new_since_last_visit])',c)),[['j2'],['j1'],3,1,0]);
});
test('Pass feedback sends the reason code, the note and readable reason text',async()=>{
 const {c,requests}=dashboard();
 vm.runInContext("token='t';person='owner';renderPage=()=>{};load=async()=>{};closeModal=()=>{};data={recent_jobs:[{id:'j1'}]};document.getElementById=()=>({disabled:false,textContent:''})",c);
 await vm.runInContext("feedback('pass','j1',{reason_code:'company_not_fit',note:' culture '})",c);
 assert.deepEqual(JSON.parse(requests[0].init.body),{action:'job_feedback',person_id:'owner',job_id:'j1',feedback_type:'pass',reason:'Company not a fit: culture',reason_code:'company_not_fit',note:'culture'});
 await vm.runInContext("feedback('invalid','j1',{reason_code:'bogus',note:''})",c);
 assert.deepEqual(JSON.parse(requests[1].init.body),{action:'job_feedback',person_id:'owner',job_id:'j1',feedback_type:'invalid',reason:''});
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(Object.keys(FEEDBACK_REASONS))',c)),Object.keys(FEEDBACK_REASONS));
});

// Content-Security-Policy and Permissions-Policy.
test('the built page carries a CSP meta whose script hash matches its only inline script',()=>{
 for(const path of ['dist/index.html','dist/full.html']){
  const page=readFileSync(path,'utf8'),csp=page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
  assert.ok(csp,path);const scripts=inlineScripts(page);assert.equal(scripts.length,1);
  assert.ok(csp.includes(`script-src 'self' ${scriptHash(scripts[0])}`),path);
  assert.doesNotMatch(csp.match(/script-src[^;]*/)[0],/unsafe-inline|unsafe-eval/);
  assert.match(csp,/default-src 'none'/);assert.match(csp,/object-src 'none'/);assert.match(csp,/base-uri 'none'/);
  assert.ok(page.indexOf('Content-Security-Policy')<page.indexOf('<script'),'the policy precedes every script');
 }
});
test('vercel.json sends Permissions-Policy and the header-only frame-ancestors policy',()=>{
 const headers=Object.fromEntries(JSON.parse(readFileSync('vercel.json','utf8')).headers[0].headers.map(h=>[h.key,h.value]));
 assert.match(headers['Permissions-Policy'],/camera=\(\)/);assert.match(headers['Permissions-Policy'],/geolocation=\(\)/);assert.match(headers['Permissions-Policy'],/clipboard-write=\(self\)/);
 assert.match(headers['Content-Security-Policy'],/frame-ancestors 'none'/);
 assert.doesNotMatch(headers['Content-Security-Policy'],/script-src/,'script hashes are build-specific and live in the page meta');
});
