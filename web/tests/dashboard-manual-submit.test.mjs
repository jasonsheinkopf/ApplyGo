import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';

// Jobs API: the operator-written snapshot keys pass through, bounded, without changing filters or order.
test('the jobs view returns manual_submit_reason and manual_submit_at from the job snapshot',async()=>{
 const queries=[];
 const sql=async()=>[{person_id:'fixture'}];
 sql.unsafe=async(query)=>{queries.push(query);return [
  {id:'j1',manual_submit_reason:'CAPTCHA at submit',manual_submit_at:'2026-10-12T09:00:00Z'},
  {id:'j2',manual_submit_reason:null,manual_submit_at:null}]};
 const result=await dashboardData(sql,'fake-hash','fixture','jobs',0,{});
 assert.deepEqual(result.recent_jobs.map(j=>[j.manual_submit_reason,j.manual_submit_at]),[['CAPTCHA at submit','2026-10-12T09:00:00Z'],[null,null]]);
 assert.match(queries[0],/nullif\(left\(j\.description_snapshot->>'_manual_submit_reason',200\),''\) manual_submit_reason/);
 assert.match(queries[0],/j\.description_snapshot->>'_manual_submit_at' manual_submit_at/);
 // The keys never filter or order the Jobs list; only the opt-in Needs-your-submit drill-down ($6, #1370) filters on them.
 const unguarded=queries[0].replace(/and \(not \$6::boolean or \([^]*?\)\)\n/,'');
 assert.doesNotMatch(unguarded,/where[\s\S]*_manual_submit|order by[^`]*_manual_submit/,'the keys never filter or order jobs');
});

// Built desktop dashboard: the final jobCard and renderJobs after every build transform.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function desktop(){
 const elements=new Map(),element=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',className:'',value:'',focus(){},remove(){}});return elements.get(id)};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:element,querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},fetch:async()=>({ok:true,status:200,json:async()=>({}),text:async()=>'{}'})});
 vm.runInContext(js,c);
 return {card:x=>{c.input=x;return vm.runInContext('jobCard(input)',c)},jobs:list=>{c.input=list;return vm.runInContext('data={recent_jobs:input};jobAge="all";renderJobs()',c)}};
}
test('desktop job card shows the escaped needs-your-submit badge and reason only when a reason is set',()=>{
 const {card}=desktop(),base={id:'j1',company:'Acme',title:'Engineer',fit_score:80};
 const shown=card({...base,recommended_resume:'teaching',manual_submit_reason:'Workday "account" <needed>'});
 assert.match(shown,/<span class="submit-pill" title="Workday &quot;account&quot; &lt;needed&gt;">Needs your submit<\/span><span class="submit-reason">Workday &quot;account&quot; &lt;needed&gt;<\/span>/);
 assert.ok(shown.indexOf('resume-pill')<shown.indexOf('submit-pill'),'the badge sits next to the resume badge');
 for(const value of [undefined,null,'','   '])assert.doesNotMatch(card({...base,manual_submit_reason:value}),/submit-pill|Needs your submit/,String(value));
 assert.match(html,/\.submit-pill\{/);
});
test('desktop Jobs header counts the shown jobs that need a submit',()=>{
 const {jobs}=desktop(),job=(id,reason)=>({id,company:'Acme',title:'Role '+id,fit_score:80,discovered_at:new Date().toISOString(),manual_submit_reason:reason});
 assert.match(jobs([job('1','CAPTCHA at submit'),job('2'),job('3','Human-verification questions')]),/<span class="pill submit-count">2 need your submit<\/span> <span class="pill">3 shown<\/span>/);
 assert.match(jobs([job('1','CAPTCHA at submit'),job('2')]),/>1 needs your submit</);
 assert.doesNotMatch(jobs([job('1'),job('2','')]),/submit-count|your submit/);
});
