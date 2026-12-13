import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';

// Jobs API: the recommended résumé base is read cheaply from the job snapshot; any well-formed base key passes.
test('the jobs view returns recommended_resume and resume_reason from the job snapshot',async()=>{
 const queries=[];
 const sql=async()=>[{person_id:'fixture'}];
 sql.unsafe=async(query)=>{queries.push(query);return [{id:'j1',recommended_resume:'teaching',resume_reason:'Curriculum ownership'}]};
 const result=await dashboardData(sql,'fake-hash','fixture','jobs',0,{});
 assert.equal(result.recent_jobs[0].recommended_resume,'teaching');
 assert.match(queries[0],/case when j\.description_snapshot->>'_recommended_resume' ~ '\^\[a-z\]\[a-z0-9_-\]\{0,39\}\$' then j\.description_snapshot->>'_recommended_resume' end recommended_resume/);
 assert.doesNotMatch(queries[0],/'engineering'|'teaching'/,'no fixed base names');
 assert.match(queries[0],/nullif\(left\(j\.description_snapshot->>'_resume_reason',200\),''\) resume_reason/);
});

// Built desktop dashboard: the final jobCard after every build transform.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function desktop(){
 const elements=new Map(),element=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',className:'',value:'',focus(){},remove(){}});return elements.get(id)};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:element,querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},fetch:async()=>({ok:true,status:200,json:async()=>({}),text:async()=>'{}'})});
 vm.runInContext(js,c);
 return x=>{c.input=x;return vm.runInContext('jobCard(input)',c)};
}
test('desktop job card shows the resume badge for any well-formed base key',()=>{
 const card=desktop(),base={id:'j1',company:'Acme',title:'Engineer',fit_score:80};
 assert.match(card({...base,recommended_resume:'teaching',resume_reason:'Runs "workshops" <live>'}),/<span class="resume-pill" title="Runs &quot;workshops&quot; &lt;live&gt;">Resume: Teaching<\/span>/);
 assert.match(card({...base,recommended_resume:'engineering'}),/<span class="resume-pill">Resume: Engineering<\/span>/);
 assert.match(card({...base,recommended_resume:'product_design'}),/<span class="resume-pill">Resume: Product design<\/span>/);
 for(const value of [undefined,null,'','Sales','two words','<b>x</b>','x'.repeat(41)])assert.doesNotMatch(card({...base,recommended_resume:value}),/resume-pill|Resume:/,String(value));
 assert.match(html,/\.resume-pill\{/);
});
test('desktop Jobs card keeps the stored resume PDF link after every build transform',()=>{
 const card=desktop(),base={id:'j1',company:'Acme',title:'Engineer',fit_score:80};
 assert.match(card({...base,resume_pdf_stored:true}),/<a class="resume-link" href="#" data-resume-job="j1"[^>]*>📄 Resume PDF<\/a>/);
 assert.doesNotMatch(card(base),/resume-link/);
});
