// Installation settings: get_installation_settings, update_installation_settings and the sweep plan
// the GitHub relay reads.
//
// Installation-wide policy lives in career.meta (neon/migrations/036_routine_policy_in_database.sql), never in
// GitHub variables, private files or scheduled-task prompts. Each key has one documented JSON shape, checked
// here before it is written:
//
//   sweep_policy              {max_runs_per_day, min_run_gap_hours, concurrency}
//   cost_alerts               {thresholds_usd: [..], spike_gb}
//   application_log_sheet_id  "<spreadsheet ID>"
//   watchdog_tasks            [{title, id?}]
//   default_person_id         "<person_id>"          (migration 028)
//   default_timezone          "<IANA time zone>"     (migration 028)
//
// Which people the scheduled sweep covers is per person: person_workspace.config.search.scheduled_sweep.
// INSTALLATION_DEFAULTS are product defaults, the same for every installation; migration 036 stores the same
// values on a fresh install, and a read falls back to them when a key is missing.

export const INSTALLATION_SETTINGS_CONTRACT='installation_settings_v1';
export const SWEEP_PLAN_CONTRACT='sweep_plan_v1';
export const INSTALLATION_DEFAULTS=Object.freeze({
 sweep_policy:Object.freeze({max_runs_per_day:2,min_run_gap_hours:10,concurrency:6}),
 cost_alerts:Object.freeze({thresholds_usd:Object.freeze([20,30,40]),spike_gb:15})
});
export const SETTING_KEYS=['sweep_policy','cost_alerts','application_log_sheet_id','watchdog_tasks','default_person_id','default_timezone'];
export const SETTING_LIMITS={max_runs_per_day:24,min_run_gap_hours:168,concurrency:16,thresholds:10,threshold_usd:100000,spike_gb:10000,
 watchdog_tasks:20,task_text:200,rationale:1000,actor:200,scheduled_sweep:50};

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const SHEET_ID_RE=/^[A-Za-z0-9_-]{10,200}$/;
const PERSON_ID_RE=/^[a-z0-9][a-z0-9_-]{0,63}$/;
const TZ_RE=/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/;

function number(v,field,{min,max,integer=false}){
 if(typeof v!=='number'||!Number.isFinite(v)||(integer&&!Number.isInteger(v))||v<min||v>max)
  fail('invalid_installation_setting',{field,expected:`${integer?'an integer':'a number'} from ${min} to ${max}`});
 return v;
}
function onlyKeys(v,field,keys){
 if(!isObject(v))fail('invalid_installation_setting',{field,expected:`an object with ${keys.join(', ')}`});
 const extra=Object.keys(v).filter(k=>!keys.includes(k));
 if(extra.length)fail('invalid_installation_setting',{field,unknown:extra,allowed:keys});
}
// A partial object is completed from `current` (the stored value, else the default).
export function normalizeSweepPolicy(v,current=INSTALLATION_DEFAULTS.sweep_policy){
 onlyKeys(v,'sweep_policy',Object.keys(INSTALLATION_DEFAULTS.sweep_policy));
 const out={...INSTALLATION_DEFAULTS.sweep_policy,...(isObject(current)?current:{})};
 if(v.max_runs_per_day!==undefined)out.max_runs_per_day=number(v.max_runs_per_day,'sweep_policy.max_runs_per_day',{min:0,max:SETTING_LIMITS.max_runs_per_day,integer:true});
 if(v.min_run_gap_hours!==undefined)out.min_run_gap_hours=number(v.min_run_gap_hours,'sweep_policy.min_run_gap_hours',{min:0,max:SETTING_LIMITS.min_run_gap_hours});
 if(v.concurrency!==undefined)out.concurrency=number(v.concurrency,'sweep_policy.concurrency',{min:1,max:SETTING_LIMITS.concurrency,integer:true});
 return {max_runs_per_day:out.max_runs_per_day,min_run_gap_hours:out.min_run_gap_hours,concurrency:out.concurrency};
}
export function normalizeCostAlerts(v,current=INSTALLATION_DEFAULTS.cost_alerts){
 onlyKeys(v,'cost_alerts',Object.keys(INSTALLATION_DEFAULTS.cost_alerts));
 const out={...INSTALLATION_DEFAULTS.cost_alerts,...(isObject(current)?current:{})};
 if(v.thresholds_usd!==undefined){
  if(!Array.isArray(v.thresholds_usd)||!v.thresholds_usd.length||v.thresholds_usd.length>SETTING_LIMITS.thresholds)
   fail('invalid_installation_setting',{field:'cost_alerts.thresholds_usd',expected:`1-${SETTING_LIMITS.thresholds} positive dollar amounts`});
  out.thresholds_usd=[...new Set(v.thresholds_usd.map(x=>number(x,'cost_alerts.thresholds_usd',{min:0.01,max:SETTING_LIMITS.threshold_usd})))].sort((a,b)=>a-b);
 }
 if(v.spike_gb!==undefined)out.spike_gb=number(v.spike_gb,'cost_alerts.spike_gb',{min:0.01,max:SETTING_LIMITS.spike_gb});
 return {thresholds_usd:[...out.thresholds_usd],spike_gb:out.spike_gb};
}
const shortText=(v,field)=>{
 const s=typeof v==='string'?v.replace(/\s+/g,' ').trim():'';
 if(!s||s.length>SETTING_LIMITS.task_text)fail('invalid_installation_setting',{field,expected:`1-${SETTING_LIMITS.task_text} characters`});
 return s;
};
export function normalizeWatchdogTasks(v){
 if(!Array.isArray(v)||v.length>SETTING_LIMITS.watchdog_tasks)fail('invalid_installation_setting',{field:'watchdog_tasks',expected:`a list of at most ${SETTING_LIMITS.watchdog_tasks} tasks`});
 const seen=new Set();
 return v.map((t,i)=>{
  const task=typeof t==='string'?{title:t}:t;
  onlyKeys(task,`watchdog_tasks[${i}]`,['title','id']);
  const out={title:shortText(task.title,`watchdog_tasks[${i}].title`)};
  if(task.id!=null)out.id=shortText(task.id,`watchdog_tasks[${i}].id`);
  const key=out.title.toLowerCase();
  if(seen.has(key))fail('invalid_installation_setting',{field:`watchdog_tasks[${i}].title`,expected:'each title once'});
  seen.add(key);
  return out;
 });
}
export function validTimeZone(tz){
 if(typeof tz!=='string'||!TZ_RE.test(tz))return false;
 try{new Intl.DateTimeFormat('en-US',{timeZone:tz});return true;}catch{return false;}
}

// update_installation_settings arguments: settings {key: value | null} (null removes the stored key, so the
// default applies) and scheduled_sweep {person_id: boolean}. People must be in the caller's grant.
export function normalizeInstallationSettings(a,grant=null){
 const settings={},sweep={};
 if(a.settings===undefined&&a.scheduled_sweep===undefined)fail('installation_settings_required',{action:'Pass settings and/or scheduled_sweep.',allowed:SETTING_KEYS});
 if(a.settings!==undefined){
  if(!isObject(a.settings)||!Object.keys(a.settings).length)fail('invalid_installation_settings',{allowed:SETTING_KEYS});
  for(const [k,v] of Object.entries(a.settings)){
   if(!SETTING_KEYS.includes(k))fail('unknown_installation_setting',{setting:k,allowed:SETTING_KEYS});
   if(v===null){settings[k]=null;continue;}
   if(k==='sweep_policy')settings[k]=normalizeSweepPolicy(v,{});
   else if(k==='cost_alerts')settings[k]=normalizeCostAlerts(v,{});
   else if(k==='application_log_sheet_id'){if(typeof v!=='string'||!SHEET_ID_RE.test(v.trim()))fail('invalid_installation_setting',{field:k,expected:'a spreadsheet ID (10-200 letters, digits, _ or -)'});settings[k]=v.trim();}
   else if(k==='watchdog_tasks')settings[k]=normalizeWatchdogTasks(v);
   else if(k==='default_person_id'){
    if(typeof v!=='string'||!PERSON_ID_RE.test(v))fail('invalid_installation_setting',{field:k,expected:'a person_id'});
    if(grant&&!grant.person_ids.includes(v))fail('person_not_authorized',{field:k},403);
    settings[k]=v;
   }
   else if(k==='default_timezone'){if(!validTimeZone(v))fail('invalid_installation_setting',{field:k,expected:'an IANA time zone name such as UTC'});settings[k]=v;}
  }
 }
 if(a.scheduled_sweep!==undefined){
  if(!isObject(a.scheduled_sweep)||!Object.keys(a.scheduled_sweep).length||Object.keys(a.scheduled_sweep).length>SETTING_LIMITS.scheduled_sweep)
   fail('invalid_scheduled_sweep',{expected:'{"<person_id>": true | false}'});
  for(const [p,v] of Object.entries(a.scheduled_sweep)){
   if(!PERSON_ID_RE.test(p)||typeof v!=='boolean')fail('invalid_scheduled_sweep',{person_id:p,expected:'{"<person_id>": true | false}'});
   if(grant&&!grant.person_ids.includes(p))fail('person_not_authorized',{field:'scheduled_sweep',person_id:p},403);
   sweep[p]=v;
  }
 }
 const text=(v,field,max)=>{
  if(v==null)return null;
  const s=typeof v==='string'?v.replace(/\s+/g,' ').trim():'';
  if(!s||s.length>max)fail(`invalid_${field}`,{max_length:max});
  return s;
 };
 return {settings,scheduled_sweep:sweep,requested_by:text(a.requested_by,'requested_by',SETTING_LIMITS.actor),rationale:text(a.rationale,'rationale',SETTING_LIMITS.rationale)};
}

// The effective value of every key: what is stored when it has the documented shape, else the default.
export function effectiveSettings(rows){
 const stored=new Map(rows.map(r=>[r.key,r.value]));
 const safe=(fn,v,fallback)=>{try{return fn(v);}catch{return fallback;}};
 const s=stored.get('sweep_policy'),c=stored.get('cost_alerts'),w=stored.get('watchdog_tasks'),sheet=stored.get('application_log_sheet_id'),
  dp=stored.get('default_person_id'),tz=stored.get('default_timezone');
 return {
  sweep_policy:s===undefined?{...INSTALLATION_DEFAULTS.sweep_policy}:safe(v=>normalizeSweepPolicy(v,{}),s,{...INSTALLATION_DEFAULTS.sweep_policy}),
  cost_alerts:c===undefined?{...INSTALLATION_DEFAULTS.cost_alerts,thresholds_usd:[...INSTALLATION_DEFAULTS.cost_alerts.thresholds_usd]}:safe(v=>normalizeCostAlerts(v,{}),c,{...INSTALLATION_DEFAULTS.cost_alerts,thresholds_usd:[...INSTALLATION_DEFAULTS.cost_alerts.thresholds_usd]}),
  application_log_sheet_id:typeof sheet==='string'&&SHEET_ID_RE.test(sheet)?sheet:null,
  watchdog_tasks:w===undefined?[]:safe(normalizeWatchdogTasks,w,[]),
  default_person_id:typeof dp==='string'?dp:null,
  default_timezone:validTimeZone(tz)?tz:null
 };
}

const iso=v=>v==null?null:new Date(v).toISOString();
const scheduled=config=>config?.search?.scheduled_sweep===true;

async function settingRows(db){
 return db`select key,value,updated_at from career.meta where key=any(${SETTING_KEYS}::text[]) order by key`;
}
function storedView(rows){
 const byKey=new Map(rows.map(r=>[r.key,r]));
 return Object.fromEntries(SETTING_KEYS.map(k=>{const r=byKey.get(k);return [k,r?{value:r.value,updated_at:iso(r.updated_at)}:null];}));
}

// get_installation_settings: stored values, the effective values routines use, the defaults, the owner and
// who the scheduled sweep covers, limited to the people of the caller's grant.
export async function readInstallationSettings(sql,a,grant){
 const people=grant?.person_ids||[a.person_id];
 const rows=await settingRows(sql);
 const effective=effectiveSettings(rows);
 const [{owner_id}]=await sql`select career.default_person_id() as owner_id`;
 const owners=owner_id&&people.includes(owner_id)?await sql`select id,full_name from career.person where id=${owner_id}`:[];
 const workspaces=await sql`select person_id,active,config from career.person_workspace where person_id=any(${people}::text[]) order by person_id`;
 const sweepPeople=workspaces.map(w=>({person_id:w.person_id,active:w.active===true,scheduled_sweep:scheduled(w.config)}));
 return {contract:INSTALLATION_SETTINGS_CONTRACT,stored:storedView(rows),effective,
  defaults:{sweep_policy:{...INSTALLATION_DEFAULTS.sweep_policy},cost_alerts:{...INSTALLATION_DEFAULTS.cost_alerts,thresholds_usd:[...INSTALLATION_DEFAULTS.cost_alerts.thresholds_usd]}},
  owner:owners[0]?{person_id:owners[0].id,full_name:owners[0].full_name??null}:{person_id:null,full_name:null,
   note:owner_id?'The installation owner is not one of the people this connection may use.':'No owner set: set default_person_id with update_installation_settings.'},
  scheduled_sweep:{people:sweepPeople,swept:sweepPeople.filter(p=>p.active&&p.scheduled_sweep).map(p=>p.person_id),
   note:'The scheduled job-board sweep covers each active person with scheduled_sweep true; a APPLYGO_SWEEP_PERSON_IDS secret or variable, when set, overrides this list.'},
  watchdog:effective.watchdog_tasks.length?{tasks:effective.watchdog_tasks}:{tasks:[],note:'No watchdog tasks configured: the watchdog checks nothing. Set watchdog_tasks to the titles of the scheduled tasks to report on.'},
  allowed_settings:SETTING_KEYS};
}

const short=v=>{const s=JSON.stringify(v);return s.length>200?s.slice(0,197)+'...':s;};
const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);

// update_installation_settings inside the writer transaction. A key set to its stored value is unchanged;
// every change leaves one change_log row on the calling person.
export async function updateInstallationSettings(tx,a,grant=null){
 const r=normalizeInstallationSettings(a,grant);
 const rows=await tx`select key,value,updated_at from career.meta where key=any(${SETTING_KEYS}::text[]) order by key for update`;
 const before=new Map(rows.map(x=>[x.key,x.value]));
 const changed=[],log=[];
 for(const [k,v] of Object.entries(r.settings)){
  if(k==='default_person_id'&&v!==null){
   const [p]=await tx`select id from career.person where id=${v}`;
   if(!p)fail('person_not_found',{field:k},404);
  }
  if(v===null){
   if(!before.has(k))continue;
   await tx`delete from career.meta where key=${k}`;
   changed.push(k);log.push({entity:k,type:'cleared',summary:`Installation setting ${k} cleared (default applies)`});
   continue;
  }
  if(before.has(k)&&same(before.get(k),v))continue;
  await tx`insert into career.meta(key,value,updated_at) values(${k},${tx.json(v)},now()) on conflict (key) do update set value=excluded.value,updated_at=now()`;
  changed.push(k);log.push({entity:k,type:'updated',summary:`Installation setting ${k}: ${before.has(k)?short(before.get(k)):'unset'} -> ${short(v)}`});
 }
 const sweepChanges=[];
 for(const [p,v] of Object.entries(r.scheduled_sweep)){
  const [w]=await tx`select person_id,config from career.person_workspace where person_id=${p} for update`;
  if(!w)fail('person_workspace_not_found',{person_id:p},404);
  if(scheduled(w.config)===v)continue;
  const search={...(isObject(w.config?.search)?w.config.search:{}),scheduled_sweep:v};
  await tx`update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{search}',${tx.json(search)},true),updated_at=now() where person_id=${p}`;
  sweepChanges.push({person_id:p,scheduled_sweep:v});
  log.push({entity:`scheduled_sweep:${p}`,type:'updated',summary:`Scheduled sweep ${v?'covers':'no longer covers'} ${p}`});
 }
 const context=['update_installation_settings',r.requested_by,r.rationale].filter(Boolean).join(': ').slice(0,500);
 for(const e of log)await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context) values(${a.person_id},'installation_setting',${e.entity},${e.type},${e.summary.slice(0,500)},${context})`;
 const after=await tx`select key,value,updated_at from career.meta where key=any(${SETTING_KEYS}::text[]) order by key`;
 return {contract:INSTALLATION_SETTINGS_CONTRACT,action:log.length?'updated':'unchanged',changed_settings:changed,scheduled_sweep_changes:sweepChanges,
  stored:storedView(after),effective:effectiveSettings(after),change_log_rows:log.length};
}

// The scheduled sweep's plan for the GitHub relay (internal route, no person scope): every active person
// marked scheduled_sweep, in person_id order, and the effective sweep_policy.
export async function readSweepPlan(sql){
 const rows=await settingRows(sql);
 const effective=effectiveSettings(rows);
 // Same rule as career.scheduled_sweep_person_ids() (migration 036), read here so it works before 036 too.
 const workspaces=await sql`select person_id,config from career.person_workspace where active order by person_id`;
 const [{default_person_id}]=await sql`select career.default_person_id() as default_person_id`;
 return {contract:SWEEP_PLAN_CONTRACT,person_ids:workspaces.filter(w=>scheduled(w.config)).map(w=>w.person_id),default_person_id:default_person_id||null,
  sweep_policy:effective.sweep_policy,cost_alerts:effective.cost_alerts};
}
