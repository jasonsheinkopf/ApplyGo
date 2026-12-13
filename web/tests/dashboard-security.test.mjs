import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html=readFileSync('dist/index.html','utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function context(){
 const elements=new Map();
 const element=id=>{if(!elements.has(id))elements.set(id,{innerHTML:'',textContent:'',className:''});return elements.get(id)};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,
 location:{search:'',href:'https://dashboard.example/',reload(){}},
 localStorage:{getItem(){return null},setItem(){},removeItem(){}},
 sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
 document:{getElementById:element,querySelectorAll(){return []}},history:{replaceState(){}}});
 vm.runInContext(js,c);return {c,elements};
}
test('an unpaired browser displays no private records',()=>{
 const {elements}=context();assert.match(elements.get('app').innerHTML,/Authorize this device/);assert.doesNotMatch(elements.get('app').innerHTML,/job-title|sankey/);
});
test('initial profile selection is resolved by authorized backend state',()=>{
 const {c}=context();assert.equal(vm.runInContext('person',c),'');assert.doesNotMatch(js,/load\('[^']+'\)|person='[^']+'/,'no person ID is hard-coded as the default');
});
test('untrusted titles and active URL schemes cannot execute in job cards',()=>{
 const {c}=context();c.input={id:'x',company:'<img src=x onerror=alert(1)>',title:'Role',url:'javascript:alert(1)',fit_score:90};
 const card=vm.runInContext('jobCard(input)',c);assert.doesNotMatch(card,/<img|href="javascript:/);assert.match(card,/&lt;img/);
 for(const url of ['data:text/html,<script>alert(1)</script>','javascript:alert(1)','file:///etc/passwd']){c.url=url;assert.equal(vm.runInContext('safeUrl(url)',c),'')}
 c.url='https://jobs.example.com/123';assert.equal(vm.runInContext('safeUrl(url)',c),c.url);
});
test('documentation demo has no live credentials or fetch paths and conserves totals',()=>{
 const demo=readFileSync('.demo/index.html','utf8');assert.doesNotMatch(demo,/fetch\(|localStorage|sessionStorage|Authorization:/);assert.match(demo,/SAMPLE DATA/);
 const {stats:s}=JSON.parse(readFileSync('examples/dashboard-demo.json','utf8'));
 assert.equal(s.rated_total,s.recommended_open+s.passed+s.invalid+s.applied_from_rated);
 assert.equal(s.applied,s.applied_from_rated+s.historical_applications);
 assert.equal(s.applied,s.waiting+s.response+s.rejected+s.ghosted);
});
