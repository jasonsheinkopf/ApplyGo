import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {dashboardData,VIEWS} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {jobNetwork,applicationOutreach,networkingView,networkToday,outreachSummary,NETWORK_ACTIONS,NETWORK_ERROR_STATUS,NETWORK_STATUSES,OUTREACH_CONTRACT} from '../../neon/functions/src/applygo-dashboard-api/networking.mjs';
import {OUTREACH_CONTRACT as MCP_OUTREACH_CONTRACT,scanOutreachText} from '../../neon/functions/src/applygo-mcp/outreach.mjs';

// Alumni networking on the dashboard (#1377): API actions, person-scoped reads, the write RPC and the clients.
const fn=resolve('neon/functions/src/applygo-dashboard-api');
async function handler(rpcResult){
 const calls=[],dir=mkdtempSync(join(tmpdir(),'applygo-network-'));
 const src=readFileSync(join(fn,'index.ts'),'utf8')
  .replace(/import \{ rpc, refreshDatabase, sql \} from "\.\.\/\.\.\/runtime-db\.mjs";/,'const {rpc,refreshDatabase,sql}=globalThis.__networkStub;')
  .replace(/"\.\/(dashboard-data|device-seen|networking|approval|resume-link|job-tag-write)\.mjs"/g,(_,n)=>JSON.stringify(pathToFileURL(join(fn,n+'.mjs')).href));
 assert.match(src,/__networkStub/);
 let serve;globalThis.Deno={serve:f=>{serve=f}};
 globalThis.__networkStub={refreshDatabase:async()=>{},sql:async()=>[],rpc:async(name,args)=>{calls.push({name,args});return {data:rpcResult(args),error:null}}};
 writeFileSync(join(dir,'index.mjs'),stripTypeScriptTypes(src,{mode:'transform'}));
 try{await import(pathToFileURL(join(dir,'index.mjs')).href+'?'+Math.random())}finally{rmSync(dir,{recursive:true,force:true})}
 const post=async(body,token='device-token')=>{const r=await serve(new Request('https://api.example/',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)}));return {status:r.status,body:await r.json()}};
 return {post,calls};
}
const contact='1b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f11',app='2b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f12',job='3b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f13';

test('network actions map to the RPC with the hashed credential and the selected person only',async()=>{
 const {post,calls}=await handler(a=>({ok:true,action:a.p_action,already:false,contact_id:a.p_contact_id}));
 assert.deepEqual(NETWORK_ACTIONS,{network_mark_invited:'invited',network_mark_accepted:'accepted',network_mark_heads_up:'heads_up'});
 for(const [action,expected] of Object.entries(NETWORK_ACTIONS)){
  const body={action,person_id:'owner',contact_id:contact,...(expected==='heads_up'?{application_id:app,job_id:job}:{application_id:app,job_id:job})};
  const r=await post(body);assert.deepEqual([r.status,r.body.ok,r.body.action],[200,true,expected]);
  const c=calls.at(-1);assert.equal(c.name,'applygo_dashboard_network_action_for_device');
  assert.equal(c.args.p_person_id,'owner');assert.equal(c.args.p_contact_id,contact);assert.equal(c.args.p_action,expected);
  assert.match(c.args.p_device_hash,/^[0-9a-f]{64}$/);assert.notEqual(c.args.p_device_hash,'device-token');
  // Only a heads-up carries an application and job; invited/accepted never write them.
  assert.equal(c.args.p_application_id,expected==='heads_up'?app:null);assert.equal(c.args.p_job_id,expected==='heads_up'?job:null);
 }
 assert.deepEqual(Object.keys(calls[0].args),['p_device_hash','p_person_id','p_action','p_contact_id','p_application_id','p_job_id']);
});
test('malformed or unauthenticated network requests never reach the database',async()=>{
 const {post,calls}=await handler(()=>({ok:true}));
 assert.deepEqual(await post({action:'network_mark_invited',person_id:'owner',contact_id:contact},''),{status:401,body:{error:'device_authorization_required'}});
 for(const body of [{action:'network_mark_invited',person_id:'',contact_id:contact},{action:'network_mark_invited',person_id:'owner',contact_id:'not-a-uuid'},
   {action:'network_mark_heads_up',person_id:'owner',contact_id:contact},{action:'network_mark_heads_up',person_id:'owner',contact_id:contact,application_id:'x'}])
  assert.deepEqual(await post(body),{status:400,body:{error:'invalid_network_request'}},JSON.stringify(body));
 assert.deepEqual(await post({action:'network_mark_heads_up',person_id:'owner',contact_id:contact,application_id:app,job_id:'nope'}),{status:400,body:{error:'invalid_job_id'}});
 assert.deepEqual(await post({action:'network_mark_met',person_id:'owner',contact_id:contact}),{status:400,body:{error:'unsupported_action'}});
 assert.deepEqual(await post({action:'constructor',person_id:'owner',contact_id:contact}),{status:400,body:{error:'unsupported_action'}});
 assert.equal(calls.length,0);
});
test('an unauthorized device, another person\'s contact or a stage conflict is refused with the right status',async()=>{
 const results={other:null,missing:{ok:false,error:'contact_not_found'},app:{ok:false,error:'application_not_found'},stage:{ok:false,error:'invalid_contact_status',contact_status:'skipped'},
  connected:{ok:false,error:'contact_not_connected'},company:{ok:false,error:'contact_not_at_company'},mismatch:{ok:false,error:'application_job_mismatch'},odd:{ok:false,error:'unsupported_network_action'}};
 const {post}=await handler(a=>results[a.p_person_id]);
 const call=person=>post({action:'network_mark_heads_up',person_id:person,contact_id:contact,application_id:app});
 assert.deepEqual(await call('other'),{status:401,body:{error:'device_not_authorized'}});
 for(const [person,status] of [['missing',404],['app',404],['stage',409],['connected',409],['company',409],['mismatch',409],['odd',400]]){
  const r=await call(person);assert.equal(r.status,status,person);assert.equal(r.body.error,results[person].error);
 }
 assert.deepEqual(await call('stage'),{status:409,body:results.stage},'errors without a message keep their body');
});
test('network actions: an owner grant writes, a viewer grant gets 403 owner_required, an inactive grant 401 (migration 030)',async()=>{
 // The stub stands in for the database after 030: owner grant -> ok, viewer grant -> owner_required, inactive grant -> null.
 const grants={owner:{role:'owner',active:true},viewer:{role:'viewer',active:true},lapsed:{role:'owner',active:false}};
 const {post,calls}=await handler(a=>{const g=grants[a.p_person_id];return !g?.active?null:g.role==='owner'?{ok:true,action:a.p_action,already:false}:{ok:false,error:'owner_required'}});
 for(const action of Object.keys(NETWORK_ACTIONS)){
  const body=person=>({action,person_id:person,contact_id:contact,application_id:app,job_id:job});
  assert.equal((await post(body('owner'))).status,200,action);
  const r=await post(body('viewer'));
  assert.deepEqual([r.status,r.body.ok,r.body.error],[403,false,'owner_required'],action);
  assert.match(r.body.message,/owner device/);
  assert.deepEqual(await post(body('lapsed')),{status:401,body:{error:'device_not_authorized'}},action);
 }
 assert.equal(NETWORK_ERROR_STATUS.owner_required,403);
 assert.ok(calls.every(c=>c.name==='applygo_dashboard_network_action_for_device'),'the database decides; the API adds no second check');
});

// Fake postgres.js tagged-template client that records every statement and its parameters.
function fakeSql(handlers={}){
 const seen=[];
 const sql=async(strings,...values)=>{const q=strings.join('$');seen.push({q,values});
  if(q.includes('from career.dashboard_access'))return values[0]==='device'?[{person_id:'owner',full_name:'Owner'},{person_id:'second',full_name:'Second'}]:[];
  for(const [needle,rows] of Object.entries(handlers))if(q.includes(needle))return typeof rows==='function'?rows(values):rows;
  return []};
 sql.unsafe=async(q,values)=>{seen.push({q,values});return handlers.unsafe?handlers.unsafe(q,values):[]};
 return {sql,seen};
}
test('the networking view is person-scoped, authorized like every view and bounded',async()=>{
 assert.ok(VIEWS.has('networking'));
 const {sql,seen}=fakeSql({
  "status='queued' and planned_send_date":[{contact_id:'c1',full_name:'Sample One',note_draft:'Hello',planned_send_date:'2026-10-14',outreach:null,total_count:'61'},
   {contact_id:'c0',full_name:'Sample Zero',note_draft:'Hi there',planned_send_date:'2026-10-14',outreach:{contract:'outreach_first_contact_v1',hook_type:'alumni',needs_post_check:true,followup_dm:'Thanks!',hook_evidence:[{kind:'education',snippet:'Same program'}]},total_count:'61'},
   {contact_id:'c9',full_name:'Sample Nine',note_draft:null,planned_send_date:'2026-10-14',outreach:{contract:'outreach_first_contact_v1',hook_type:'alumni',needs_post_check:true,followup_dm:'Old follow-up',hook_evidence:[{kind:'education',snippet:'Same program'}]},total_count:'61'}],
  'group by status':[{status:'queued',n:61},{status:'invited',n:4}],
  "status='invited'":[{contact_id:'c2',full_name:'Sample Two',invited_at:'2026-10-01T00:00:00Z',outreach:null,total_count:'4'}],
  'v_network_companies_to_search':[{company:'Example Co',fit_jobs:'3',best_fit:'91.0',has_application:true}],
  'v_network_outreach_due':[{n:2}]});
 assert.equal(await dashboardData(sql,'unknown-device','owner','networking',0),null);
 assert.equal(seen.length,1,'an unauthorized device runs no networking query');
 assert.equal(await dashboardData(sql,'device','stranger','networking',0),null,'a person without a grant is refused');
 seen.length=0;
 const r=await dashboardData(sql,'device','second','networking',0,{today:'not-a-date'});
 assert.equal(r.selected_person_id,'second');
 const reads=seen.filter(x=>!x.q.includes('dashboard_access'));
 assert.equal(reads.length,5);
 for(const x of reads){assert.equal(x.values[0],'second','every read is bound to the selected person');assert.match(x.q,/person_id=\$/)}
 assert.ok(reads.every(x=>!/insert|update|delete/i.test(x.q)),'reads never write');
 const n=r.network;
 assert.equal(n.today,new Date().toISOString().slice(0,10));
 assert.deepEqual(Object.keys(n.status_counts),NETWORK_STATUSES);
 assert.deepEqual([n.status_counts.queued,n.status_counts.invited,n.status_counts.met,n.contacts_total],[61,4,0,65]);
 assert.deepEqual([n.invite_queue_total,n.invited_total,n.heads_up_due],[61,4,2]);
 assert.ok(n.invite_queue.every(x=>!('total_count' in x))&&n.invited.every(x=>!('total_count' in x)));
 // A note without the first-contact record predates the contract and is flagged; a recorded draft carries its hook.
 assert.deepEqual([n.invite_queue[0].legacy_draft,n.invite_queue[0].outreach],[true,null]);
 assert.deepEqual([n.invite_queue[1].legacy_draft,n.invite_queue[1].outreach.hook_type,n.invite_queue[1].outreach.needs_post_check,n.invite_queue[1].outreach.followup_dm],[false,'alumni',true,'Thanks!']);
 assert.ok(n.invited.every(x=>!('legacy_draft' in x)));
 // Notes are written at send time: a queued contact without a note says so and shows no leftover hook or follow-up.
 assert.deepEqual(n.invite_queue.map(x=>x.write_at_send_time),[false,false,true]);
 assert.deepEqual([n.invite_queue[2].legacy_draft,n.invite_queue[2].outreach,n.invite_queue[2].note_draft],[false,null,null]);
 assert.match(reads.find(x=>x.q.includes("status='queued'")).q,/metadata->'outreach' outreach/);
 assert.deepEqual(n.companies_to_search,[{company:'Example Co',fit_jobs:3,best_fit:91,has_application:true}]);
 const queueQuery=reads.find(x=>x.q.includes("status='queued'"));assert.equal(queueQuery.values[1],n.today);assert.match(queueQuery.q,/limit \$/);assert.equal(queueQuery.values[2],50);
 assert.equal(reads.find(x=>x.q.includes('v_network_companies_to_search')).values[1],20,'top 20 companies');
});
test('outreach summaries keep only the contract fields and https evidence links',()=>{
 assert.equal(OUTREACH_CONTRACT,MCP_OUTREACH_CONTRACT,'the dashboard reads what record_outreach_draft writes');
 for(const bad of [null,undefined,'x',{},{contract:'other'}])assert.equal(outreachSummary(bad),null);
 const s=outreachSummary({contract:OUTREACH_CONTRACT,hook_type:'post',needs_post_check:false,followup_dm:'  ',connection_note:'Hi',warnings:['generic_praise'],
  hook_evidence:[{kind:'post',snippet:'Post on evals',url:'https://example.com/p',observed_at:'2026-10-01'},{kind:'profile',snippet:'x',url:'javascript:alert(1)'},null]});
 assert.deepEqual(s,{hook_type:'post',needs_post_check:false,followup_dm:null,evidence:[{kind:'post',snippet:'Post on evals',url:'https://example.com/p'},{kind:'profile',snippet:'x',url:null}]});
 assert.equal(outreachSummary({contract:OUTREACH_CONTRACT,hook_type:'alumni'}).needs_post_check,true,'missing flag means a post check is still owed');
});
test('the invite-queue day follows the browser within a day of the server and falls back to UTC',()=>{
 const now=Date.parse('2026-10-15T03:00:00Z');
 assert.equal(networkToday('2026-10-14',now),'2026-10-14');assert.equal(networkToday('2026-10-16',now),'2026-10-16');
 for(const bad of ['2026-10-12','2026-02-30','2026-1-5','',null,"2026-10-14' or '1"])assert.equal(networkToday(bad,now),'2026-10-15',String(bad));
});
test('job cards get counts and contacts only for listed jobs of the selected person; a failure keeps the jobs',async()=>{
 const contacts=Array.from({length:15},(_,i)=>({contact_id:'c'+i,name:'Sample '+i,headline:'Engineer',status:i?'invited':'accepted',linkedin_url:'https://example.com/p/'+i,extra:'dropped'}));
 const {sql,seen}=fakeSql({v_job_contacts:[{job_id:'j1',contacts_total:'15',contacts_connected:'1',contacts_pending:'14',contacts_queued:'0',contacts}]});
 const jobs=[{id:'j1'},{id:'j2'}];
 await jobNetwork(sql,'owner',jobs);
 assert.deepEqual(seen[0].values,['owner',['j1','j2']]);assert.match(seen[0].q,/person_id=\$ and contacts_total>0 and job_id=any\(\$::uuid\[\]\)/);
 assert.deepEqual([jobs[0].network.total,jobs[0].network.connected,jobs[0].network.pending,jobs[0].network.queued],[15,1,14,0]);
 assert.equal(jobs[0].network.contacts.length,12);assert.deepEqual(Object.keys(jobs[0].network.contacts[0]),['contact_id','name','headline','status','linkedin_url']);
 assert.equal(jobs[1].network,undefined);
 const none=fakeSql();await jobNetwork(none.sql,'owner',[]);assert.equal(none.seen.length,0,'no query without jobs');
 const broken=async()=>{throw new Error('relation does not exist')},kept=[{id:'j1'}],errors=console.error;console.error=()=>{};
 try{await jobNetwork(broken,'owner',kept)}finally{console.error=errors}
 assert.deepEqual(kept,[{id:'j1'}]);
});
test('applications get outreach rows for their own ids, heads-up first',async()=>{
 const {sql,seen}=fakeSql({v_network_outreach_due:[
  {application_id:'a1',job_id:'j1',contact_id:'c3',full_name:'Zed',contact_status:'queued',next_step:'send_connection_invite_now'},
  {application_id:'a1',job_id:'j1',contact_id:'c1',full_name:'Bea',contact_status:'invited',next_step:'wait_for_connection'},
  {application_id:'a1',job_id:'j1',contact_id:'c2',full_name:'Cy',contact_status:'accepted',next_step:'send_applied_heads_up'}]});
 const apps=[{id:'a1'},{id:'a2'}];
 await applicationOutreach(sql,'owner',apps);
 assert.deepEqual(seen[0].values,['owner',['a1','a2']]);assert.match(seen[0].q,/person_id=\$ and application_id=any/);
 assert.deepEqual(apps[0].outreach.map(x=>x.next_step),['send_applied_heads_up','send_connection_invite_now','wait_for_connection']);
 assert.ok(apps[0].outreach.every(x=>!('application_id' in x)));assert.deepEqual(apps[1].outreach,[]);
});
test('the jobs and applications views attach networking data after their own person-scoped query',async()=>{
 const {sql,seen}=fakeSql({unsafe:(q)=>q.includes('from career.job_posting j')?[{id:'j1',total_count:1}]:[{id:'a1',total_count:1}],pipeline_stats:[{data:{}}],
  v_job_contacts:[{job_id:'j1',contacts_total:2,contacts_connected:2,contacts_pending:0,contacts_queued:0,contacts:[]}],v_network_outreach_due:[]});
 const jobs=await dashboardData(sql,'device','second','jobs',0,{age:'all'});
 assert.equal(jobs.recent_jobs[0].network.connected,2);
 assert.equal(seen.find(x=>x.q.includes('v_job_contacts')).values[0],'second');
 const apps=await dashboardData(sql,'device','second','applications',0);
 assert.deepEqual(apps.applications[0].outreach,[]);assert.equal(seen.find(x=>x.q.includes('v_network_outreach_due')).values[0],'second');
});

// The SQL write function: additive and person-checked on every write.
const neonSql=readFileSync('neon/migrations/013_dashboard_networking.sql','utf8');
test('the networking migration is additive and person-agnostic',()=>{
 assert.doesNotMatch(neonSql,/\bdrop\s+(table|view|function|index|column)/i);assert.doesNotMatch(neonSql,/person_id text not null default/i,'a reusable migration names no person');
 for(const t of ['network_contact','network_touch','network_company_search'])assert.match(neonSql,new RegExp(`create table if not exists career\\.${t} \\(`));
 for(const v of ['v_job_contacts','v_network_outreach_due','v_network_companies_to_search'])assert.match(neonSql,new RegExp(`to_regclass\\('career\\.${v}'\\) is null`));
 assert.match(neonSql,/revoke all on function public\.applygo_dashboard_network_action_for_device\(text,text,text,uuid,uuid,uuid\) from public/);
});
test('the write function requires the device and the person grant, and scopes contact, application and job',()=>{
 const body=neonSql.slice(neonSql.indexOf('create or replace function public.applygo_dashboard_network_action_for_device'));
 assert.match(body,/security definer/);assert.match(body,/set search_path to 'career', 'public', 'pg_temp'/);
 assert.match(body,/d\.credential_hash=p_device_hash and d\.active=true and p_person_id=any\(d\.person_ids\)/);
 assert.match(body,/a\.token_hash=p_device_hash and a\.person_id=p_person_id and a\.active=true/);
 assert.match(body,/where id=p_contact_id and person_id=p_person_id\s+for update/);
 assert.match(body,/join career\.job_posting j on j\.id=a\.job_id and j\.person_id=p_person_id\s+where a\.id=p_application_id and a\.person_id=p_person_id/);
 assert.match(body,/'connect_note',v_contact\.note_draft,'sent',now\(\)/);
 assert.match(body,/set status='invited',invited_at=now\(\)/);assert.match(body,/set status='accepted',accepted_at=now\(\)/);
 assert.match(body,/'applied_heads_up','sent',now\(\)/);assert.match(body,/set status=case when status='met' then 'met' else 'messaged' end,last_touch_at=now\(\)/);
});

// Clients: escaping, the heads-up button only for connected contacts, and the POST bodies.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function dashboard(){
 const requests=[],c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:()=>({innerHTML:'',textContent:''}),querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},
  fetch:async(url,init)=>{requests.push({url,init});return {ok:true,status:200,json:async()=>({ok:true,already:false})}}});
 vm.runInContext(js,c);return {c,requests};
}
test('the job card badge and outreach rows escape contact data and link only http(s) profiles',()=>{
 const {c}=dashboard();
 c.job={id:'j"1',company:'Acme',title:'Engineer',network:{total:3,connected:1,pending:1,queued:1,contacts:[{contact_id:'c1',name:'<b>Ann</b>',headline:'Lead "x"',status:'accepted',linkedin_url:'javascript:alert(1)'},{contact_id:'c2',name:'Bo',status:'invited',linkedin_url:'https://example.com/bo'}]}};
 const card=vm.runInContext('jobCard(job)',c);
 assert.match(card,/<details class="people" data-people-job="j&quot;1"><summary><span class="people-label">People you know<\/span><span class="people-count">1 connected · 1 pending · 1 queued<\/span>/);
 assert.match(card,/<span class="net-name">&lt;b&gt;Ann&lt;\/b&gt;<\/span>/);assert.doesNotMatch(card,/javascript:/);
 assert.match(card,/<a class="net-name" href="https:\/\/example.com\/bo" target="_blank" rel="noreferrer">Bo ↗<\/a>/);assert.match(card,/\+1 more/);
 assert.equal(vm.runInContext("contactsBadge({id:'x'})",c),'');
 c.appRow={id:'a1',job:{id:'j9'},outreach:[{contact_id:'c1',job_id:'j9',full_name:'Ann',contact_status:'accepted',next_step:'send_applied_heads_up'},{contact_id:'c2',full_name:'Bo',contact_status:'invited',next_step:'wait_for_connection'}]};
 const rows=vm.runInContext('outreachRows(appRow)',c);
 assert.equal((rows.match(/data-net-action=/g)||[]).length,1,'only the connected contact offers the heads-up mark');
 assert.match(rows,/data-net-action="network_mark_heads_up" data-contact="c1" data-application="a1" data-job="j9">Mark heads-up sent</);
 assert.match(rows,/Wait for connection/);
});
test('desktop mark actions post the selected person and update the view in place',async()=>{
 const {c,requests}=dashboard();
 vm.runInContext("token='t';person='second';view='networking';renderPage=()=>{};data={network:{status_counts:{queued:2,invited:1,accepted:0},invite_queue:[{contact_id:'c1',note_draft:'Hi'}],invite_queue_total:2,invited:[{contact_id:'c2'}],invited_total:1},applications:[{id:'a1',outreach:[{contact_id:'c3'}]}]}",c);
 const button=(set)=>({dataset:set,textContent:'Mark',disabled:false});
 await vm.runInContext('networkAction',c)(button({netAction:'network_mark_invited',contact:'c1'}));
 await vm.runInContext('networkAction',c)(button({netAction:'network_mark_accepted',contact:'c2'}));
 await vm.runInContext('networkAction',c)(button({netAction:'network_mark_heads_up',contact:'c3',application:'a1',job:'j1'}));
 assert.deepEqual(requests.map(r=>JSON.parse(r.init.body)),[{action:'network_mark_invited',person_id:'second',contact_id:'c1'},{action:'network_mark_accepted',person_id:'second',contact_id:'c2'},
  {action:'network_mark_heads_up',person_id:'second',contact_id:'c3',application_id:'a1',job_id:'j1'}]);
 assert.ok(requests.every(r=>r.init.method==='POST'&&r.init.headers.Authorization==='Bearer t'));
 const state=JSON.parse(vm.runInContext('JSON.stringify(data)',c));
 assert.deepEqual(state.network.status_counts,{queued:1,invited:1,accepted:1});assert.deepEqual(state.network.invite_queue,[]);
 assert.deepEqual(state.network.invited.map(x=>x.contact_id),['c1']);assert.deepEqual(state.applications[0].outreach,[]);
});
test('invite rows show the hook, evidence, post-check flag and follow-up, and hide copy for old drafts',async()=>{
 const {c}=dashboard();
 const row=x=>vm.runInContext(`(()=>{data={network:{today:'2026-10-18',status_counts:{},invite_queue:[${JSON.stringify(x)}],invite_queue_total:1,invited:[],invited_total:0,companies_to_search:[]}};return renderNetworking()})()`,c);
 const fresh=row({contact_id:'c1',full_name:'Ann',note_draft:'Hi Ann',legacy_draft:false,outreach:{hook_type:'post',needs_post_check:false,followup_dm:'Thanks <b>Ann</b>',evidence:[{kind:'post',snippet:'Post "x"',url:'https://example.com/p'},{kind:'profile',snippet:'y',url:'javascript:alert(1)'}]}});
 assert.match(fresh,/<span class="net-hook">Hook: Their post<\/span>/);assert.match(fresh,/<a class="net-evidence" href="https:\/\/example.com\/p" target="_blank" rel="noreferrer" title="Post &quot;x&quot;">post ↗<\/a>/);
 assert.doesNotMatch(fresh,/javascript:/);assert.doesNotMatch(fresh,/data-post-check/);assert.match(fresh,/data-copy-note="c1">Copy note/);
 assert.match(fresh,/<details class="net-followup"><summary>Follow-up DM after they accept<\/summary><div class="note-draft" data-followup="c1">Thanks &lt;b&gt;Ann&lt;\/b&gt;<\/div><button class="secondary net-copy" data-copy-followup="c1">Copy follow-up<\/button>/);
 const check=row({contact_id:'c2',full_name:'Bo',note_draft:'Hi Bo',legacy_draft:false,outreach:{hook_type:'alumni',needs_post_check:true,followup_dm:null,evidence:[]}});
 assert.match(check,/data-post-check>Needs post check/);assert.doesNotMatch(check,/net-followup/);
 const legacy=row({contact_id:'c3',full_name:'Cy',note_draft:'Old note',legacy_draft:true,outreach:null});
 assert.match(legacy,/data-legacy-draft>Old draft · rewrite before sending/);assert.doesNotMatch(legacy,/data-copy-note/,'an old draft is shown but not offered for copy');
 assert.match(legacy,/data-net-action="network_mark_invited"/);
 const sendTime=row({contact_id:'c4',full_name:'Di',note_draft:null,legacy_draft:false,write_at_send_time:true,outreach:null});
 assert.match(sendTime,/data-write-at-send-time>Write at send time</);assert.doesNotMatch(sendTime,/data-copy-note|No note drafted|net-followup/);
 assert.match(sendTime,/data-net-action="network_mark_invited" data-contact="c4">Mark invited/,'Mark invited stays available');
 assert.doesNotMatch(row({contact_id:'c5',full_name:'Ed',note_draft:'Hi Ed',legacy_draft:false,outreach:null}),/data-write-at-send-time/);
});
test('copy uses the Clipboard API with a textarea fallback, and nothing automates LinkedIn',()=>{
 assert.match(js,/navigator\.clipboard\.writeText\(value\)/);assert.match(js,/document\.execCommand\('copy'\)/);
 assert.doesNotMatch(js,/fetch\([^)]*linkedin/i);
});
test('the demo fixture uses fictional contacts on example.com only',()=>{
 const demo=readFileSync('examples/dashboard-demo.json','utf8'),urls=[...demo.matchAll(/"linkedin_url": "([^"]+)"/g)].map(m=>m[1]);
 assert.ok(urls.length>=10);assert.ok(urls.every(u=>u.startsWith('https://example.com/sample-profiles/')));
 assert.doesNotMatch(demo,/linkedin\.com/i);
 // Demo drafts follow the first-contact rules too (playbooks/outreach/network-outreach.md).
 const sample=JSON.parse(demo).network;
 for(const c of [...sample.invite_queue,...sample.invited])for(const text of [c.note_draft,c.outreach?.followup_dm].filter(Boolean))assert.deepEqual(scanOutreachText(text),[],text);
 assert.ok(sample.invite_queue.filter(c=>c.note_draft).every(c=>c.note_draft.length<=300&&c.outreach?.hook_type));
 const built=readFileSync('.demo/index.html','utf8');assert.doesNotMatch(built.match(/<script>([\s\S]*?)<\/script>/)[1],/fetch\(/);
 assert.match(built,/function networkAction\(b\)\{applyNetworkResult/);
});
