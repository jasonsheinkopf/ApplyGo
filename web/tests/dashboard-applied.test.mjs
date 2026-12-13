import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

// The dashboard API handler, type-stripped, with the database boundary replaced by a recording stub.
const fn=resolve('neon/functions/src/applygo-dashboard-api');
async function handler(rpcResult){
 const calls=[],dir=mkdtempSync(join(tmpdir(),'applygo-applied-'));
 let src=readFileSync(join(fn,'index.ts'),'utf8')
  .replace(/import \{ rpc, refreshDatabase, sql \} from "\.\.\/\.\.\/runtime-db\.mjs";/,'const {rpc,refreshDatabase,sql}=globalThis.__appliedStub;')
  .replace(/"\.\/(dashboard-data|device-seen|networking|approval|resume-link|job-tag-write)\.mjs"/g,(_,n)=>JSON.stringify(pathToFileURL(join(fn,n+'.mjs')).href));
 assert.match(src,/__appliedStub/);
 let serve;globalThis.Deno={serve:f=>{serve=f}};
 globalThis.__appliedStub={refreshDatabase:async()=>{},sql:async()=>[],rpc:async(name,args)=>{calls.push({name,args});return {data:rpcResult(args),error:null}}};
 writeFileSync(join(dir,'index.mjs'),stripTypeScriptTypes(src,{mode:'transform'}));
 try{await import(pathToFileURL(join(dir,'index.mjs')).href)}finally{rmSync(dir,{recursive:true,force:true})}
 const post=async(body,token='device-token')=>{const r=await serve(new Request('https://api.example/',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)}));return {status:r.status,body:await r.json()}};
 return {post,calls};
}
const job='0b6f1d6e-3c7a-4d2b-9f1e-2a5c8d7e6f10',base={action:'job_feedback',person_id:'owner',job_id:job};

test('the API accepts applied, still rejects unknown types and never calls the RPC for them',async()=>{
 const {post,calls}=await handler(a=>({ok:true,already_applied:false,feedback_type:a.p_feedback_type,application_id:'app-1'}));
 for(const type of ['interview','offer','','APPLIED ']){
  const r=await post({...base,feedback_type:type});
  if(type==='APPLIED '){assert.equal(r.status,200);continue}
  assert.deepEqual([r.status,r.body.error],[400,'invalid_feedback_request'],type);
 }
 assert.equal(calls.length,1,'only the normalized applied request reached the database');
 assert.equal(calls[0].name,'applygo_dashboard_job_feedback_for_device');
 assert.equal(calls[0].args.p_feedback_type,'applied');
 assert.equal(calls[0].args.p_person_id,'owner');
 assert.match(calls[0].args.p_device_hash,/^[0-9a-f]{64}$/);
 assert.notEqual(calls[0].args.p_device_hash,'device-token','only the credential hash reaches the database');
 const r=await post({...base,feedback_type:'applied',reason:'Applied via referral'});
 assert.deepEqual([r.status,r.body.ok,r.body.feedback_type],[200,true,'applied']);
 assert.equal(calls[1].args.p_reason,'Applied via referral');
});
test('applied without a device token, by an unauthorized device or for a missing job is refused',async()=>{
 const {post,calls}=await handler(a=>a.p_person_id==='other'?null:{ok:false,error:'job_not_found'});
 assert.deepEqual(await post({...base,feedback_type:'applied'},''),{status:401,body:{error:'device_authorization_required'}});
 assert.equal(calls.length,0);
 assert.deepEqual(await post({...base,person_id:'other',feedback_type:'applied'}),{status:401,body:{error:'device_not_authorized'}});
 assert.equal((await post({...base,feedback_type:'applied'})).status,404);
 assert.equal((await post({...base,job_id:'not-a-uuid',feedback_type:'applied'})).status,400);
});
test('a repeated applied click is a successful no-op response',async()=>{
 const {post}=await handler(()=>({ok:true,already_applied:true,application_id:'app-1',application_status:'response'}));
 const r=await post({...base,feedback_type:'applied'});
 assert.deepEqual([r.status,r.body.ok,r.body.already_applied],[200,true,true]);
});

// Built desktop dashboard: Applied button, confirm modal and request body.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function dashboard(){
 const elements=new Map(),requests=[];
 const element=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',className:'',value:'',focus(){},remove(){elements.delete(id)}});return elements.get(id)};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,
  setTimeout,clearTimeout,location:{search:'',href:'https://dashboard.example/',reload(){}},
  localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:element,querySelectorAll(){return []},body:{insertAdjacentHTML(_,markup){element('feedbackModal').innerHTML=markup}}},history:{replaceState(){}},
  fetch:async(url,init)=>{requests.push({url,init});return {ok:true,status:200,json:async()=>({ok:true}),text:async()=>'{}'}}});
 vm.runInContext(js,c);return {c,elements,requests};
}
test('each job card offers Applied next to Pass and Invalid with an escaped job id',()=>{
 const {c}=dashboard();c.input={id:'j"1',company:'Acme',title:'Engineer',fit_score:80};
 const card=vm.runInContext('jobCard(input)',c);
 assert.match(card,/<button class="action applied" data-applied-job="j&quot;1">Applied<\/button><button class="action pass" data-pass-job="j&quot;1">Pass<\/button>/);
 assert.match(card,/data-invalid-job="j&quot;1">Invalid</);
 assert.match(html,/\.applied\{border:1px solid #2b7650;background:#174a32;color:#fff\}/);
 assert.match(html,/data-applied-job\]'\)\.forEach\(b=>b\.onclick=\(\)=>openApplied\(b\.dataset\.appliedJob\)\)/);
});
test('Applied saves in one click with no confirmation and removes the card',async()=>{
 const {c,elements,requests}=dashboard();
 vm.runInContext("token='t';person='owner';data={recent_jobs:[{id:'j1',company:'Acme <b>',title:'Engineer'},{id:'j2',company:'Other',title:'Role'}]};renderPage=()=>{};load=async()=>{}",c);
 await vm.runInContext("openApplied('j1')",c);
 assert.equal(elements.get('feedbackModal'),undefined);
 assert.equal(requests.length,1);
 assert.deepEqual(JSON.parse(requests[0].init.body),{action:'job_feedback',person_id:'owner',job_id:'j1',feedback_type:'applied',reason:''});
 assert.equal(requests[0].init.headers.Authorization,'Bearer t');
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(data.recent_jobs.map(x=>x.id))',c)),['j2']);
});
