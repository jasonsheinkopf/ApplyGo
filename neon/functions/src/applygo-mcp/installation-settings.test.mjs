import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeInstallationSettings,effectiveSettings,readInstallationSettings,updateInstallationSettings,readSweepPlan,
 normalizeSweepPolicy,normalizeCostAlerts,normalizeWatchdogTasks,INSTALLATION_DEFAULTS,SETTING_KEYS} from './installation-settings.mjs';

// An in-memory stand-in for career.meta, person, person_workspace and change_log, playing the statements the
// module sends. Fictional people only.
function fakeDb({meta={},workspaces=[],people=[],defaultPerson=null}={}){
 const state={meta:new Map(Object.entries(meta).map(([k,v])=>[k,{key:k,value:v,updated_at:'2026-12-01T00:00:00Z'}])),workspaces:workspaces.map(w=>({...w})),people,changes:[]};
 const db=(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  if(q.startsWith('select key,value,updated_at from career.meta where key=any(?::text[])'))return [...state.meta.values()].filter(r=>values[0].includes(r.key)).sort((a,b)=>a.key<b.key?-1:1).map(r=>({...r}));
  if(q==='select career.default_person_id() as owner_id')return [{owner_id:defaultPerson}];
  if(q==='select career.default_person_id() as default_person_id')return [{default_person_id:defaultPerson}];
  if(q.startsWith('select id,full_name from career.person where id=?'))return people.filter(p=>p.id===values[0]);
  if(q.startsWith('select id from career.person where id=?'))return people.filter(p=>p.id===values[0]).map(p=>({id:p.id}));
  if(q.startsWith('select person_id,active,config from career.person_workspace where person_id=any(?::text[])'))return state.workspaces.filter(w=>values[0].includes(w.person_id)).sort((a,b)=>a.person_id<b.person_id?-1:1);
  if(q.startsWith('select person_id,config from career.person_workspace where active order by person_id'))return state.workspaces.filter(w=>w.active).sort((a,b)=>a.person_id<b.person_id?-1:1);
  if(q.startsWith('select person_id,config from career.person_workspace where person_id=? for update'))return state.workspaces.filter(w=>w.person_id===values[0]);
  if(q.startsWith('delete from career.meta where key=?')){state.meta.delete(values[0]);return [];}
  if(q.startsWith('insert into career.meta(key,value,updated_at)')){state.meta.set(values[0],{key:values[0],value:values[1].json,updated_at:'2026-12-13T00:00:00Z'});return [];}
  if(q.startsWith("update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{search}',?,true)")){
   const w=state.workspaces.find(x=>x.person_id===values[1]);w.config={...(w.config||{}),search:values[0].json};return [];
  }
  if(q.startsWith('insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)')){state.changes.push(values);return [];}
  throw new Error('unexpected query '+q);
 };
 db.json=x=>({json:x});
 return {db,state};
}
const owner={id:null,person_ids:['alex','blair'],role:'owner'};

test('the defaults are the product defaults and match migration 036',()=>{
 assert.deepEqual(INSTALLATION_DEFAULTS.sweep_policy,{max_runs_per_day:2,min_run_gap_hours:10,concurrency:6});
 assert.deepEqual([...INSTALLATION_DEFAULTS.cost_alerts.thresholds_usd],[20,30,40]);
 assert.equal(INSTALLATION_DEFAULTS.cost_alerts.spike_gb,15);
 const sql=readFileSync(new URL('../../../migrations/036_routine_policy_in_database.sql',import.meta.url),'utf8');
 assert.match(sql,/\('sweep_policy', '\{"max_runs_per_day": 2, "min_run_gap_hours": 10, "concurrency": 6\}'::jsonb\)/);
 assert.match(sql,/\('cost_alerts', '\{"thresholds_usd": \[20, 30, 40\], "spike_gb": 15\}'::jsonb\)/);
 assert.match(sql,/on conflict \(key\) do nothing;/);
});

test('migration 036 reads the watchdog titles from meta, names no task and writes no person data',()=>{
 const sql=readFileSync(new URL('../../../migrations/036_routine_policy_in_database.sql',import.meta.url),'utf8');
 const code=sql.split('\n').filter(l=>!l.trim().startsWith('--')).join('\n');
 assert.match(code,/CREATE OR REPLACE FUNCTION career\.log_applygo_watchdog_reenable\(p_task_title text\)/);
 assert.match(code,/where m\.key = 'watchdog_tasks'/);
 assert.match(code,/raise notice 'no watchdog tasks configured[^']*';\s+return null;/);
 assert.doesNotMatch(code,/ApplyGo (Exploit|Explore|ATS Coverage|System Repair|Reliability Watchdog)/);
 assert.match(code,/create or replace function career\.scheduled_sweep_person_ids\(\)/);
 assert.doesNotMatch(code,/\b(delete|truncate|drop table|alter table)\b/i);
 // The only rows written are the two product defaults in meta.
 assert.equal((code.match(/insert into/gi)||[]).length,2);
 assert.match(code,/insert into career\.change_log/);
});

test('settings are validated to their documented shapes before any write',()=>{
 const ok=normalizeInstallationSettings({settings:{sweep_policy:{max_runs_per_day:3},cost_alerts:{thresholds_usd:[40,20,20]},watchdog_tasks:['Daily search',{title:'Repair',id:'task-1'}],application_log_sheet_id:'sheet_ABCDEFGHIJ',default_timezone:'UTC',default_person_id:'alex'},scheduled_sweep:{blair:true}},owner);
 assert.deepEqual(ok.settings.sweep_policy,{max_runs_per_day:3,min_run_gap_hours:10,concurrency:6});
 assert.deepEqual(ok.settings.cost_alerts,{thresholds_usd:[20,40],spike_gb:15});
 assert.deepEqual(ok.settings.watchdog_tasks,[{title:'Daily search'},{title:'Repair',id:'task-1'}]);
 assert.deepEqual(ok.scheduled_sweep,{blair:true});
 const bad=(a,re)=>assert.throws(()=>normalizeInstallationSettings(a,owner),re);
 bad({},/installation_settings_required/);
 bad({settings:{run_cap:2}},/unknown_installation_setting/);
 bad({settings:{sweep_policy:{max_runs_per_day:-1}}},/invalid_installation_setting/);
 bad({settings:{sweep_policy:{concurrency:17}}},/invalid_installation_setting/);
 bad({settings:{sweep_policy:{max_runs_per_day:1.5}}},/invalid_installation_setting/);
 bad({settings:{sweep_policy:{cap:2}}},/invalid_installation_setting/);
 bad({settings:{cost_alerts:{thresholds_usd:[]}}},/invalid_installation_setting/);
 bad({settings:{cost_alerts:{spike_gb:0}}},/invalid_installation_setting/);
 bad({settings:{application_log_sheet_id:'short'}},/invalid_installation_setting/);
 bad({settings:{watchdog_tasks:['A','a']}},/invalid_installation_setting/);
 bad({settings:{default_timezone:'Not/AZone'}},/invalid_installation_setting/);
 bad({settings:{default_person_id:'casey'}},/person_not_authorized/);
 bad({scheduled_sweep:{casey:true}},/person_not_authorized/);
 bad({scheduled_sweep:{alex:'yes'}},/invalid_scheduled_sweep/);
 assert.deepEqual(normalizeWatchdogTasks([]),[]);
 assert.deepEqual(normalizeSweepPolicy({},{concurrency:4}),{max_runs_per_day:2,min_run_gap_hours:10,concurrency:4});
 assert.deepEqual(normalizeCostAlerts({spike_gb:5}),{thresholds_usd:[20,30,40],spike_gb:5});
});

test('effective values fall back to the defaults when a key is missing or malformed',()=>{
 const e=effectiveSettings([]);
 assert.deepEqual(e,{sweep_policy:{max_runs_per_day:2,min_run_gap_hours:10,concurrency:6},cost_alerts:{thresholds_usd:[20,30,40],spike_gb:15},application_log_sheet_id:null,watchdog_tasks:[],default_person_id:null,default_timezone:null});
 const f=effectiveSettings([{key:'sweep_policy',value:{max_runs_per_day:'lots'}},{key:'watchdog_tasks',value:'x'},{key:'default_timezone',value:'Nowhere/Here'},{key:'cost_alerts',value:{spike_gb:4}}]);
 assert.deepEqual(f.sweep_policy,INSTALLATION_DEFAULTS.sweep_policy);
 assert.deepEqual(f.watchdog_tasks,[]);
 assert.equal(f.default_timezone,null);
 assert.deepEqual(f.cost_alerts,{thresholds_usd:[20,30,40],spike_gb:4});
});

test('the read lists only the grant\'s people and names the owner only when the grant covers them',async()=>{
 const {db}=fakeDb({meta:{sweep_policy:{max_runs_per_day:1,min_run_gap_hours:12,concurrency:3}},defaultPerson:'alex',people:[{id:'alex',full_name:'Alex Example'}],
  workspaces:[{person_id:'alex',active:true,config:{search:{scheduled_sweep:true}}},{person_id:'blair',active:true,config:{}},{person_id:'casey',active:true,config:{search:{scheduled_sweep:true}}}]});
 const r=await readInstallationSettings(db,{person_id:'alex'},owner);
 assert.deepEqual(r.effective.sweep_policy,{max_runs_per_day:1,min_run_gap_hours:12,concurrency:3});
 assert.deepEqual(r.owner,{person_id:'alex',full_name:'Alex Example'});
 assert.deepEqual(r.scheduled_sweep.people.map(p=>p.person_id),['alex','blair']);
 assert.deepEqual(r.scheduled_sweep.swept,['alex']);
 assert.equal(r.stored.cost_alerts,null);
 assert.match(r.watchdog.note,/checks nothing/);
 const viewer=await readInstallationSettings(db,{person_id:'blair'},{person_ids:['blair'],role:'viewer'});
 assert.equal(viewer.owner.person_id,null);
 assert.match(viewer.owner.note,/not one of the people/);
});

test('an update writes only what changed, logs each change and is a no-op when repeated',async()=>{
 const {db,state}=fakeDb({meta:{sweep_policy:{...INSTALLATION_DEFAULTS.sweep_policy},application_log_sheet_id:'sheet_OLDOLDOLDOLD'},people:[{id:'alex'},{id:'blair'}],
  workspaces:[{person_id:'alex',active:true,config:{timezone:'UTC'}},{person_id:'blair',active:true,config:{search:{note:'keep'}}}]});
 const args={person_id:'alex',request_id:'s1',settings:{sweep_policy:{max_runs_per_day:3},watchdog_tasks:[{title:'Daily search'}],application_log_sheet_id:null,default_person_id:'alex'},scheduled_sweep:{alex:true,blair:false}};
 const r=await updateInstallationSettings(db,args,owner);
 assert.equal(r.action,'updated');
 assert.deepEqual(r.changed_settings.sort(),['application_log_sheet_id','default_person_id','sweep_policy','watchdog_tasks']);
 assert.deepEqual(r.scheduled_sweep_changes,[{person_id:'alex',scheduled_sweep:true}],'blair was already not swept');
 assert.deepEqual(state.meta.get('sweep_policy').value,{max_runs_per_day:3,min_run_gap_hours:10,concurrency:6});
 assert.ok(!state.meta.has('application_log_sheet_id'));
 assert.deepEqual(state.workspaces[0].config,{timezone:'UTC',search:{scheduled_sweep:true}},'other config keys are kept');
 assert.equal(r.change_log_rows,5);
 assert.ok(state.changes.every(v=>v[0]==='alex'));
 const again=await updateInstallationSettings(db,{...args,request_id:'s2'},owner);
 assert.equal(again.action,'unchanged');assert.equal(again.change_log_rows,0);
});

test('an unknown default person is refused',async()=>{
 const {db}=fakeDb({people:[{id:'alex'}],workspaces:[]});
 await assert.rejects(updateInstallationSettings(db,{person_id:'alex',settings:{default_person_id:'blair'}},owner),e=>e.message==='person_not_found'&&e.status===404);
});

test('the sweep plan lists every active person marked for the sweep, in order, with the effective policy',async()=>{
 const {db}=fakeDb({meta:{cost_alerts:{thresholds_usd:[10],spike_gb:5}},defaultPerson:'blair',
  workspaces:[{person_id:'blair',active:true,config:{search:{scheduled_sweep:true}}},{person_id:'alex',active:true,config:{search:{scheduled_sweep:true}}},{person_id:'casey',active:false,config:{search:{scheduled_sweep:true}}},{person_id:'drew',active:true,config:{search:{scheduled_sweep:'true'}}}]});
 const plan=await readSweepPlan(db);
 assert.deepEqual(plan,{contract:'sweep_plan_v1',person_ids:['alex','blair'],default_person_id:'blair',sweep_policy:{max_runs_per_day:2,min_run_gap_hours:10,concurrency:6},cost_alerts:{thresholds_usd:[10],spike_gb:5}});
 assert.deepEqual(SETTING_KEYS,['sweep_policy','cost_alerts','application_log_sheet_id','watchdog_tasks','default_person_id','default_timezone']);
});

test('the MCP function answers the sweep plan on its internal route before any person check',()=>{
 const src=readFileSync(new URL('./index.ts',import.meta.url),'utf8');
 const plan=src.indexOf("body?.op==='sweep_plan'"),person=src.indexOf('const personId=');
 assert.ok(plan>0&&plan<person);
 assert.ok(src.indexOf("req.headers.get('authorization')!==`Bearer ${internalToken}`")<plan,'only after the internal token check');
});
