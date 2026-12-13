import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData,pageRows,pageNumber,countedPage,totalPages,PAGE_SIZE} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {touchDashboardDevice} from '../../neon/functions/src/applygo-dashboard-api/device-seen.mjs';
const rows=Array.from({length:927},(_,id)=>({id,company:'Fixture '+id,source_health:'healthy'}));
test('last_seen is credential-scoped, active-only and throttled to five minutes',async()=>{
 const queries=[];
 const sql=async(strings,...values)=>{queries.push({query:strings.join('?'),values});return [{id:'device'}]};
 assert.equal(await touchDashboardDevice(sql,'fixture-hash'),true);
 assert.deepEqual(queries[0].values,['fixture-hash']);
 assert.match(queries[0].query,/update career\.dashboard_device/);
 assert.match(queries[0].query,/where credential_hash=\?/);
 assert.match(queries[0].query,/and active/);
 assert.match(queries[0].query,/last_seen_at < now\(\) - interval '5 minutes'/);
 assert.equal(await touchDashboardDevice(async()=>[],'unchanged'),false);
});
test('the API never touches an unauthorized device and records only completed views',()=>{
 const source=readFileSync('neon/functions/src/applygo-dashboard-api/index.ts','utf8');
 const authorization=source.indexOf('if(!data)return J({error:"device_not_authorized"},401)');
 const touch=source.indexOf('await touchDashboardDevice(sql,deviceHash)');
 const response=source.indexOf('return J(data)',touch);
 assert.ok(authorization>=0&&touch>authorization&&response>touch);
 assert.match(source,/const deviceHash=await hash\(token\)/);
});

test('page bounds reject malformed input and preserve every row across pages',()=>{
 for(const value of ['-1','1.5','NaN','100001','Infinity'])assert.equal(pageNumber(value),null);
 assert.equal(pageNumber(null),0);
 const seen=[];for(let p=0;p<Math.ceil(rows.length/PAGE_SIZE);p++){const page=pageRows(rows,p);assert.ok(page.rows.length<=25);seen.push(...page.rows);assert.equal(page.has_more,p<37)}
 assert.deepEqual(seen,rows);
});
test('jobs never call the full snapshot or sourcing and use a database limit',async()=>{
 const queries=[];
 const sql=async(strings,...values)=>{queries.push(strings.join('?'));return [{person_id:'fixture'}]};
 sql.unsafe=async(query,values)=>{queries.push(query);assert.deepEqual(values,['fixture',60,26,25,false,false,null]);return rows.slice(25,51).map(x=>({...x,total_count:'927'}))};
 const result=await dashboardData(sql,'fake-hash','fixture','jobs',1,{age:'60',sort:'fit'});
 assert.equal(result.recent_jobs.length,25);assert.equal(result.pagination.has_more,true);
 assert.equal(result.pagination.total,927);assert.equal(result.pagination.total_pages,38);assert.equal(result.pagination.recommended,undefined);
 assert.ok(result.recent_jobs.every(j=>!('total_count' in j)),'the window count never leaks into job rows');
 assert.match(queries[1],/count\(\*\) over\(\) total_count/);assert.match(queries[1],/not \$5::boolean or coalesce\(lower\(j\.status\),''\)<>'recommended'/);
 assert.match(queries[1],/limit \$3 offset \$4/);assert.match(queries[1],/j\.salary_min,j\.salary_max,j\.salary_currency/);assert.match(queries[1],/dashboard_job_link_verified/);
 assert.doesNotMatch(queries.join(' '),/snapshot_for_device|sourcing_stats/);
 assert.equal(result.sourcing,undefined);
});
test('jobs totals use the same filters and the mobile request may exclude recommended jobs',async()=>{
 const sql=async()=>[{person_id:'fixture'}];let seen;
 sql.unsafe=async(query,values)=>{seen=values;return rows.slice(0,7).map(x=>({...x,total_count:7}))};
 const result=await dashboardData(sql,'fake-hash','fixture','jobs',0,{age:'all',recommended:'exclude'});
 assert.deepEqual(seen,['fixture',null,26,0,true,false,null]);
 assert.deepEqual(result.pagination,{page:0,page_size:25,total:7,total_pages:1,has_more:false,recommended:'excluded'});
 sql.unsafe=async()=>[];
 assert.equal((await dashboardData(sql,'fake-hash','fixture','jobs',0,{})).pagination.total,0,'an empty first page is a known zero');
 const past=await dashboardData(sql,'fake-hash','fixture','jobs',9,{});
 assert.equal(past.pagination.total,null,'a page past the end leaves the total unknown');assert.equal(past.pagination.total_pages,null);
});
test('counted pages report exact totals and page counts',()=>{
 assert.deepEqual(countedPage([{id:1,total_count:'179'}],7),{rows:[{id:1}],total:179,total_pages:8,has_more:false});
 assert.equal(totalPages(0),0);assert.equal(totalPages(25),1);assert.equal(totalPages(26),2);assert.equal(totalPages(null),null);
 assert.equal(pageRows(rows,0).total_pages,38);
});
test('applications, gaps and improvements return a filtered total',async()=>{
 for(const [view,key] of [['applications','applications'],['gaps','open_gaps'],['improvements','recent_strategy_changes']]){
  const queries=[];
  const sql=async(strings)=>{const q=strings.join('?');queries.push(q);if(q.includes('dashboard_access'))return [{person_id:'fixture'}];if(q.includes('pipeline_stats'))return [{data:{application_stage_history:[]}}];return rows.slice(0,26).map(x=>({...x,total_count:'179'}))};
  sql.unsafe=async(query,values)=>{queries.push(query);assert.deepEqual(values,['fixture',26,0]);return rows.slice(0,26).map(x=>({...x,total_count:'179'}))};
  const result=await dashboardData(sql,'hash','fixture',view,0);
  assert.equal(result[key].length,25);assert.equal(result.pagination.total,179);assert.equal(result.pagination.total_pages,8);assert.equal(result.pagination.has_more,true);
  assert.ok(result[key].every(x=>!('total_count' in x)));assert.match(queries[1],/count\(\*\) over\(\) total_count/);
 }
});
test('authorization fails closed before reading private data',async()=>{
 let calls=0;const sql=async()=>{calls++;return [{person_id:'fixture'}]};
 assert.equal(await dashboardData(sql,'hash','another','jobs',0),null);assert.equal(calls,1);
 assert.equal(await dashboardData(async()=>[],'revoked',null,'jobs',0),null);
});
test('sourcing omits both ledgers; company filters run across all 927 records before paging',async()=>{
 const sql=async(strings)=>strings.join('').includes('dashboard_access')?[{person_id:'fixture'}]:[{data:{summary:{watched_companies:927},companies_7d:rows,source_log:rows}}];
 const sourcing=await dashboardData(sql,'hash',null,'sourcing',0);
 assert.equal(sourcing.sourcing.companies_7d,undefined);assert.equal(sourcing.sourcing.source_log,undefined);
 const company=await dashboardData(sql,'hash',null,'companies',0,{query:'Fixture 926',filter:'healthy'});
 assert.deepEqual(company.sourcing.companies_7d,[rows[926]]);assert.equal(company.pagination.total,1);
 assert.equal(company.sourcing.source_log,undefined);
});
test('browser starts with one view (Today) only, caps rendering, and ignores a stale response',async()=>{
 const elements=new Map();const element=id=>{if(!elements.has(id))elements.set(id,{innerHTML:'',textContent:'',className:'',append(){}});return elements.get(id)};
 const requests=[];const pending=[];
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,AbortController,TextEncoder,performance,clearTimeout,setTimeout,
 location:{search:'',href:'https://fixture.invalid/'},history:{replaceState(){}},
 localStorage:{getItem(k){return k==='applygo_device_token'?'fixture':null},removeItem(){}},
 sessionStorage:{getItem(){return null},setItem(){}},
 document:{getElementById:element,createElement(){return {}},querySelectorAll(){return []}},
 fetch(url){requests.push(url);return new Promise(resolve=>pending.push(resolve))}});
 const js=readFileSync('dist/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];vm.runInContext(js,c);
 assert.equal(requests.length,1);assert.match(requests[0],/^\/api\/dashboard\?/);assert.equal(new URL(requests[0],c.location.href).searchParams.get('view'),'today');
 c.fixture={recent_jobs:rows.map(x=>({...x,fit_score:90,discovered_at:new Date().toISOString()})),selected_person_id:'fixture',profiles:[]};
 vm.runInContext('view="jobs";data=fixture; jobAge="all"',c);assert.equal((vm.runInContext('renderJobs()',c).match(/class="card job"/g)||[]).length,25);
 vm.runInContext('data={...fixture,pagination:{page:1,page_size:25,total:179,total_pages:8,has_more:true}};pageIndex=1',c);
 assert.match(vm.runInContext('pagination()',c),/Page 2 of 8 · Showing 26–50 of 179 jobs/);
 vm.runInContext('data={...fixture,pagination:{page:1,page_size:25,total:null,has_more:true}}',c);
 assert.match(vm.runInContext('pagination()',c),/>Page 2</,'an unknown total falls back to the page number');
 vm.runInContext('data={recent_jobs:[],pagination:{page:0,page_size:25,total:0,has_more:false}};pageIndex=0',c);
 assert.match(vm.runInContext('pagination()',c),/>0 jobs</);
 vm.runInContext('data=fixture;pageIndex=0',c);
 vm.runInContext('view="companies";load("fixture")',c);assert.equal(new URL(requests[1],c.location.href).searchParams.get('view'),'companies');
 pending[1]({ok:true,status:200,text:async()=>JSON.stringify({selected_person_id:'fixture',profiles:[],sourcing:{companies_7d:[],company_histogram_7d:[]}})});
 await new Promise(resolve=>setImmediate(resolve));assert.notEqual(elements.get('app').className,'error section',elements.get('app').textContent);
 pending[0]({ok:true,status:200,text:async()=>JSON.stringify({selected_person_id:'WRONG',profiles:[]})});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(vm.runInContext('person',c),'fixture');
 vm.runInContext('view="setup";load("fixture")',c);assert.equal(new URL(requests[2],c.location.href).searchParams.get('view'),'jobs');
});
