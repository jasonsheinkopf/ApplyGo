import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {tagList,tagFilter,withTags,tagResult,RAW_TAGS_SQL,REMOTE_LOCATION_SQL,tagMatchSql} from '../../neon/functions/src/applygo-dashboard-api/job-tags.mjs';

const STORED=[{key:'agentic',label:'Agentic',description:'agents'},{key:'physical-ai',label:'Physical AI',description:'devices'},{key:'teaching',label:'Teaching',description:'education'}];

// A fake database: the device grant, the person's stored tag list, and canned rows for every list query.
function fakeSql({jobTags=STORED,rows=[]}={}){
 const seen=[];
 const sql=async(strings,...values)=>{const q=strings.join('?');seen.push({q,values});
  if(q.includes('from career.dashboard_access'))return [{person_id:'owner',full_name:'Owner'}];
  if(q.includes("ranking_policy->'job_tags'"))return [{job_tags:jobTags}];
  return [];};
 sql.unsafe=async(q,values)=>{seen.push({q,values});return q.includes('count(*)::int')?[{n:0}]:rows.map(r=>({...r,total_count:String(rows.length)}))};
 return {sql,seen};
}

test('the tag list is read leniently and only listed keys are shown or accepted as a filter',()=>{
 assert.deepEqual(tagList([...STORED,{key:'Bad Key',label:'x'},{key:'teaching',label:'dup'},{key:'nolabel'}]).map(t=>t.key),['remote','agentic','physical-ai','teaching']);
 assert.deepEqual(tagList(null).map(t=>[t.key,t.label,t.builtin]),[['remote','Remote',true]],'Remote is built in for everyone');
 assert.deepEqual(tagList(STORED)[1],{key:'agentic',label:'Agentic',description:'agents'},'own tags carry their description for the edit dialog');
 const list=tagList(STORED);
 assert.equal(tagFilter('teaching',list),'teaching');
 assert.equal(tagFilter('sales',list),null);
 assert.equal(tagFilter('teaching,agentic,sales,teaching',list),'agentic,teaching','several keys: unknown dropped, list order, no repeats');
 assert.equal(tagFilter(' , ',list),null);
 assert.deepEqual(withTags([{id:1,raw_tags:['teaching','removed','agentic']},{id:2,raw_tags:null}],list),[{id:1,tags:['agentic','teaching']},{id:2,tags:[]}]);
 const r=tagResult({today:{approvals:{rows:[{raw_tags:['agentic']}],approved:[]},manual_submit:null}},list);
 assert.deepEqual(r.today.approvals.rows[0].tags,['agentic']);
});

test('Jobs filters by a tag in SQL and labels every row',async()=>{
 const {sql,seen}=fakeSql({rows:[{id:'j1',company:'Example',title:'Educator',status:'recommended',raw_tags:['teaching','physical-ai']}]});
 const d=await dashboardData(sql,'h','owner','jobs',0,{tag:'teaching'});
 assert.deepEqual(d.job_tags.map(t=>t.label),['Remote','Agentic','Physical AI','Teaching']);
 assert.equal(d.tag_filter,'teaching');
 assert.deepEqual(d.tag_filters,['teaching']);
 assert.deepEqual(d.recent_jobs[0].tags,['physical-ai','teaching']);
 assert.ok(!('raw_tags' in d.recent_jobs[0]));
 const q=seen.find(x=>x.q.includes('from career.job_posting j left join'));
 assert.match(q.q,/@> to_jsonb\(string_to_array\(\$7::text,','\)\)/);
 assert.equal(q.values[6],'teaching');
});

test('an unknown tag is ignored, and views without job lists carry no tags',async()=>{
 const a=fakeSql({rows:[{id:'j1',raw_tags:['agentic']}]});
 const d=await dashboardData(a.sql,'h','owner','jobs',0,{tag:'sales'});
 assert.equal(d.tag_filter,null);
 assert.equal(a.seen.find(x=>x.q.includes('from career.job_posting j left join')).values[6],null);
 const g=await dashboardData(fakeSql().sql,'h','owner','gaps',0,{tag:'teaching'});
 assert.equal(g.job_tags,undefined);assert.equal(g.tag_filter,undefined);
});

test('a person with no tags gets an empty list and unfiltered jobs',async()=>{
 const d=await dashboardData(fakeSql({jobTags:null,rows:[{id:'j1',raw_tags:['agentic']}]}).sql,'h','owner','jobs',0,{tag:'agentic'});
 assert.deepEqual([d.job_tags.map(t=>t.key),d.tag_filter,d.recent_jobs[0].tags],[['remote'],null,[]]);
});

test('Near Misses and Today narrow their job lists by the tag',async()=>{
 const n=fakeSql({rows:[{id:'n1',company:'Example',title:'Trainer',fit_score:80,notes:'Requires 6+ years.',raw_tags:['teaching']}]});
 const nm=await dashboardData(n.sql,'h','owner','near_misses',0,{tag:'teaching'});
 assert.deepEqual(nm.near_misses[0].tags,['teaching']);
 assert.equal(n.seen.find(x=>x.q.includes('order by j.fit_score desc')).values[3],'teaching');
 const t=fakeSql();
 const td=await dashboardData(t.sql,'h','owner','today',0,{tag:'agentic'});
 assert.equal(td.tag_filter,'agentic');
 const lists=t.seen.filter(x=>x.q.includes("string_to_array($"));
 assert.ok(lists.length>=3,'awaiting, approved and needs-submit queries are all narrowed');
 assert.ok(lists.every(x=>x.values.includes('agentic')));
});

test('several checked tags filter together: only jobs with every checked tag',async()=>{
 const STORED4=[...STORED,{key:'remote',label:'Remote',description:'anywhere in the U.S.'}];
 const {sql,seen}=fakeSql({jobTags:STORED4,rows:[{id:'j1',raw_tags:['remote','teaching']}]});
 const d=await dashboardData(sql,'h','owner','jobs',0,{tag:'remote,teaching'});
 assert.equal(d.tag_filter,'remote,teaching');
 assert.deepEqual(d.tag_filters,['remote','teaching']);
 assert.equal(d.job_tags.filter(t=>t.key==='remote').length,1,'a stored remote tag merges into the built-in one');
 assert.equal(seen.find(x=>x.q.includes('from career.job_posting j left join')).values[6],'remote,teaching');
 const n=fakeSql({jobTags:STORED4});
 const nm=await dashboardData(n.sql,'h','owner','near_misses',0,{tag:'remote,teaching,unknown'});
 assert.equal(nm.tag_filter,'remote,teaching');
 const none=await dashboardData(fakeSql({jobTags:STORED4}).sql,'h','owner','jobs',0,{tag:'unknown'});
 assert.equal(none.tag_filter,null);assert.deepEqual(none.tag_filters,[]);
});

test('Remote comes from the job\'s own location, or a reviewer stamp, in both the label and the filter',()=>{
 assert.match(REMOTE_LOCATION_SQL,/coalesce\(j\.location,''\) ~\* '\\mremote\\M'/);
 assert.match(REMOTE_LOCATION_SQL,/!~\* '\\m\(no\|non\|not\)\[- \]\?remote\\M'/,'"not remote" does not count');
 assert.ok(RAW_TAGS_SQL.includes(REMOTE_LOCATION_SQL)&&tagMatchSql('$7').includes(REMOTE_LOCATION_SQL));
 assert.match(RAW_TAGS_SQL,/description_snapshot->'_tags'/,'a stamped remote key still counts');
 const list=tagList(STORED);
 assert.deepEqual(withTags([{raw_tags:['teaching','remote','remote']}],list)[0].tags,['remote','teaching']);
});

// The "+ Add tag" flow in the real page script: open the dialog, add, edit and remove (confirmed in the page),
// the 8-tag limit, a refusal from the server, the toast, and a viewer device without the control.
const page=readFileSync('dist/index.html','utf8'),js=page.match(/<script>([\s\S]*?)<\/script>/)[1];
function dashboard(answer){
 const listeners=[],segments=new Map(),stubs=new Map(),requests=[],timers=[];
 const el=id=>{if(!stubs.has(id))stubs.set(id,{id,value:'',disabled:false,textContent:'',innerHTML:'',onclick:null,dataset:{},remove(){segments.delete(id);stubs.delete(id)},addEventListener(){}});return stubs.get(id)};
 const document={addEventListener:(t,f)=>listeners.push([t,f]),querySelectorAll:()=>[],
  getElementById(id){if(id==='page'||id==='app'||id==='authbar')return el(id);for(const h of segments.values()){const m=h.match(new RegExp(`id="${id}"[^>]*>`));if(m){const x=el(id);if(x.value===''&&/ value="([^"]*)"/.test(m[0]))x.value=m[0].match(/ value="([^"]*)"/)[1].replace(/&amp;/g,'&');if(/ disabled/.test(m[0]))x.disabled=true;return x}}return null},
  body:{insertAdjacentHTML(_p,h){const id=h.match(/id="([^"]+)"/)[1];for(const k of [...stubs.keys()])if(!['page','app','authbar'].includes(k))stubs.delete(k);segments.set(id,h)}}};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,Map,JSON,RegExp,console,TextEncoder,performance,AbortController,Error,Promise,
  setTimeout:(f,ms)=>{timers.push([f,ms]);return timers.length},clearTimeout(){},
  location:{search:'',hash:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document,history:{replaceState(){}},navigator:{},
  fetch:async(url,init)=>{requests.push({url,init});const body=init?.body?JSON.parse(init.body):null;const [status,json]=answer(body,url);return {ok:status<300,status,json:async()=>json,text:async()=>JSON.stringify(json)}}});
 vm.runInContext(js,c);
 // A click on an element carrying these data attributes, through the page's delegated click handlers.
 const click=dataset=>{const target={dataset,closest(sel){return sel.split(',').some(p=>{const a=p.trim().match(/^\[data-([a-z-]+)\]$/);return a&&Object.hasOwn(dataset,a[1].replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))})?target:null}};for(const [t,f] of listeners)if(t==='click')f({target,preventDefault(){}})};
 const html=id=>segments.get(id)||'';
 return {c,click,html,el:id=>document.getElementById(id)||el(id),requests,timers,segments};
}
const OWN=[{key:'agentic',label:'Agentic',description:'Builds AI agents.'}];
const REMOTE={key:'remote',label:'Remote',description:'Fully remote work.',builtin:true};
const state=(over='')=>`token='t';person='alex';view='jobs';data={profiles:[{person_id:'alex',full_name:'Alex',role:'owner'}],job_tags:${JSON.stringify([REMOTE,...OWN])},tag_filters:[],recent_jobs:[{id:'j1',company:'Example',title:'Trainer',location:'Remote',tags:['remote']}],pagination:{page:0,page_size:25}};${over}`;

test('the tag row shows the built-in Remote filter, then + Add tag for an owner only',()=>{
 const {c}=dashboard(()=>[200,{}]);
 vm.runInContext(state(),c);
 const bar=vm.runInContext('tagBar()',c);
 assert.match(bar,/data-job-tag="" aria-pressed="true">All<\/button><button type="button" class="tag-chip " data-job-tag="remote" aria-pressed="false">Remote<\/button><button type="button" class="tag-chip " data-job-tag="agentic"[^>]*>Agentic<\/button><button type="button" class="tag-chip tag-add" data-tag-manage aria-haspopup="dialog">\+ Add tag<\/button>/);
 vm.runInContext("data.profiles[0].role='viewer'",c);
 assert.doesNotMatch(vm.runInContext('tagBar()',c),/Add tag/,'a viewer device cannot change tags');
 assert.match(vm.runInContext('tagBar()',c),/data-job-tag="remote"/);
});

test('add, edit and remove a tag from the dialog: saved through the dashboard API, confirmed in the page, with a toast',async()=>{
 let tags=[REMOTE,...OWN];
 const {c,click,html,el,requests,timers}=dashboard(body=>{
  if(!body)return [200,{}];
  if(body.action==='job_tag_add'){tags=[...tags,{key:'teaching',label:body.label,description:body.description}];return [200,{ok:true,op:'add',key:'teaching',job_tags:tags}]}
  if(body.action==='job_tag_edit'){tags=tags.map(t=>t.key===body.key?{...t,label:body.label,description:body.description}:t);return [200,{ok:true,op:'edit',key:body.key,job_tags:tags}]}
  if(body.action==='job_tag_remove'){tags=tags.filter(t=>t.key!==body.key);return [200,{ok:true,op:'remove',key:body.key,job_tags:tags}]}
  return [400,{}];});
 vm.runInContext(state(),c);
 click({tagManage:''});
 const dialog=html('feedbackModal');
 assert.match(dialog,/role="dialog"/);assert.match(dialog,/<h4>Add a tag<\/h4>/);
 assert.match(dialog,/<b>Remote<\/b><div class="meta">Built in for everyone: the job's location or posting says it is fully remote\. Always on\.<\/div><\/div><\/div>/,'Remote has no edit or remove buttons');
 assert.match(dialog,/data-tag-edit="agentic">Edit<\/button><button type="button" class="cancel" data-tag-remove="agentic">Remove<\/button>/);
 assert.match(dialog,/Your agent tags new and recommended jobs with it on its next review\./);
 // Empty fields and the built-in name are caught before any request.
 el('modalSubmit').onclick();assert.equal(el('modalError').textContent,'Give the tag a short name.');
 el('tagLabel').value='Remote';el('tagDescription').value='x';el('modalSubmit').onclick();
 assert.match(el('modalError').textContent,/built in for everyone/);assert.equal(requests.length,0);
 el('tagLabel').value='  Teaching ';el('tagDescription').value='Jobs where teaching or training others is a core part of the role';
 el('modalSubmit').onclick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(JSON.parse(requests[0].init.body),{action:'job_tag_add',label:'Teaching',description:'Jobs where teaching or training others is a core part of the role',person_id:'alex'});
 assert.equal(requests[0].init.method,'POST');assert.equal(requests[0].init.headers.Authorization,'Bearer t');
 assert.equal(html('feedbackModal'),'','the dialog closes');
 assert.match(html('toast'),/role="status"/);
 assert.match(html('toast'),/Tag “Teaching” saved\. Your agent applies it to new and recommended jobs on its next scheduled run\. You can edit or remove your tags anytime with \+ Add tag\./);
 assert.ok(timers.some(([,ms])=>ms===9000),'the toast goes away by itself');
 assert.match(el('page').innerHTML,/data-job-tag="teaching"[^>]*>Teaching<\/button>/,'the new filter chip shows at once');
 // Edit: the form is filled in, the key is kept.
 click({tagEdit:'teaching'});
 assert.match(html('feedbackModal'),/<h4>Edit Teaching<\/h4>/);assert.equal(el('tagLabel').value,'Teaching');assert.match(html('feedbackModal'),/>Save changes</);
 el('tagLabel').value='Training';el('modalSubmit').onclick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(JSON.parse(requests[1].init.body),{action:'job_tag_edit',key:'teaching',label:'Training',description:'Jobs where teaching or training others is a core part of the role',person_id:'alex'});
 assert.match(html('toast'),/Tag “Training” updated\./);
 // Remove asks inside the dialog first (no confirm()); Keep it goes back without a request.
 click({tagRemove:'teaching'});
 assert.match(html('feedbackModal'),/role="alertdialog"/);assert.match(html('feedbackModal'),/Remove the tag <b>Training<\/b>\?/);
 assert.doesNotMatch(html('feedbackModal'),/id="tagLabel"/);
 el('tagConfirmNo').onclick();assert.match(html('feedbackModal'),/<h4>Add a tag<\/h4>/);assert.equal(requests.length,2);
 click({tagRemove:'teaching'});el('tagConfirmYes').onclick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(JSON.parse(requests[2].init.body),{action:'job_tag_remove',key:'teaching',person_id:'alex'});
 assert.match(html('toast'),/Tag “Training” removed\./);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(data.job_tags.map(t=>t.key))',c)),['remote','agentic']);
 assert.doesNotMatch(js,/\bconfirm\(/,'no browser confirm()');
});

test('the dialog holds at 8 tags and shows a refusal from the server in place',async()=>{
 const eight=Array.from({length:8},(_,i)=>({key:'t'+i,label:'T'+i,description:'x'}));
 const {c,click,html,el,requests}=dashboard(()=>[409,{ok:false,error:'job_tag_exists',message:'You already have a tag with that name.'}]);
 vm.runInContext(state(`data.job_tags=${JSON.stringify([REMOTE,...eight])}`),c);
 click({tagManage:''});
 assert.match(html('feedbackModal'),/You have 8 tags, the most allowed\. Remove one to add another\./);
 assert.match(html('feedbackModal'),/id="tagLabel" maxlength="24" placeholder="Teaching" value="" disabled/);
 assert.match(html('feedbackModal'),/id="modalSubmit" disabled/);
 click({tagEdit:'t0'});assert.doesNotMatch(html('feedbackModal'),/the most allowed/,'editing is still allowed at the limit');
 vm.runInContext(state(),c);click({tagManage:''});
 el('tagLabel').value='Ops';el('tagDescription').value='Operations work.';el('modalSubmit').onclick();await new Promise(r=>setImmediate(r));
 assert.equal(requests.length,1);assert.equal(el('modalError').textContent,'You already have a tag with that name.');
 assert.equal(el('modalSubmit').disabled,false,'the person can correct and retry');assert.match(html('feedbackModal'),/role="dialog"/);
});
