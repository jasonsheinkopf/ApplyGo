// Installation setup records (#1462, #1465): get_setup_progress, record_setup_step, record_install_error and
// resolve_install_error.
//
// The setup checklist's progress and the installation error log live in the installation's own database
// (neon/migrations/031_installation_setup_records.sql), never in git, so any session can resume setup where it
// stopped and see what failed. Both tables are installation-level: any owner grant of the installation may
// write them, viewers may read them. Rows hold step names, statuses, error codes and short messages; anything
// that looks like a credential is redacted before it is written.
//
// SETUP_STEPS is the checklist in AGENTS.md ("Setup checklist"), in order, with the same state keys. A key
// that is not in the list is refused with the allowed list, so a typo never creates a stray step.

export const SETUP_RECORDS_CONTRACT='setup_records_v1';
export const SETUP_STEPS=[
 {key:'explain',title:'What ApplyGo is, costs, repo access',minutes:5},
 {key:'accounts',title:'Accounts and connectors',minutes:10},
 {key:'database',title:'Database',minutes:5},
 {key:'secrets',title:'Keys and secrets',minutes:5},
 {key:'functions',title:'Functions',minutes:10},
 {key:'dashboard',title:'Dashboard',minutes:5},
 {key:'connector',title:'ApplyGo connector',minutes:5},
 {key:'setup_test',title:'Setup test',minutes:2}
];
export const SETUP_STEP_KEYS=SETUP_STEPS.map(s=>s.key);
export const SETUP_STATUSES=['pending','in_progress','done','skipped','blocked','failed'];
// A finished step: the checklist moves past it.
export const SETUP_FINISHED=['done','skipped'];
export const SETUP_LIMITS={detail_json:4000,context_json:4000,message:2000,code:120,component:60,actor:80,resolution:1000,errors:200,errors_default:50,depth:4};

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPONENT_RE=/^[a-z][a-z0-9_.-]{0,59}$/;
const CODE_RE=/^[A-Za-z0-9][A-Za-z0-9_.:\/-]{0,119}$/;
const DEFAULT_ACTOR='applygo-mcp';

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};

// ---- secret redaction ----
// Error messages and details are copied from tool output, so they can carry a connection string or a token.
// These patterns replace the secret part with <redacted>; the rest of the text stays readable.
const SECRET_KEY_RE=/^(?:.*[_-])?(password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|authorization|cookie|dsn|database_?url|connection_?string)$/i;
const SECRET_PATTERNS=[
 // user:password@ in a URL (connection strings)
 [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@]+:)[^\s@\/]+@/gi,(m,a)=>`${a}<redacted>@`],
 [/\b(bearer|basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi,(m,a)=>`${a} <redacted>`],
 // well-known token prefixes (Neon, GitHub, OpenAI-style, Slack, GitLab), AWS key ids, JWTs
 [/\b(?:npg_|ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|sk-|sk_live_|xox[abprs]-|glpat-)[A-Za-z0-9_-]{8,}/g,()=>'<redacted>'],
 [/\bAKIA[0-9A-Z]{16}\b/g,()=>'<redacted>'],
 [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,()=>'<redacted>'],
 // password=..., token: ..., api_key=...
 [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,(m,a)=>`${a}<redacted>`],
 // long random-looking strings: 32+ letters and digits with both in them
 [/\b[A-Za-z0-9]{32,}\b/g,m=>/\d/.test(m)&&/[A-Za-z]/.test(m)?'<redacted>':m]
];
export function redactText(s){
 let out=String(s),n=0;
 for(const [re,fn] of SECRET_PATTERNS)out=out.replace(re,(...m)=>{const v=fn(...m);if(v!==m[0])n++;return v;});
 return {text:out,redacted:n};
}
// Redacts string values (and every value under a secret-looking key) in a JSON object, depth-limited.
export function redactObject(value,depth=0){
 let n=0;
 const walk=(v,d,key)=>{
  if(key!=null&&SECRET_KEY_RE.test(key)&&v!=null&&v!==''&&typeof v!=='boolean'){n++;return '<redacted>';}
  if(typeof v==='string'){const r=redactText(v);n+=r.redacted;return r.text;}
  if(v===null||typeof v==='number'||typeof v==='boolean')return v;
  if(d>=SETUP_LIMITS.depth)fail('setup_record_too_deep',{max_depth:SETUP_LIMITS.depth});
  if(Array.isArray(v))return v.map(x=>walk(x,d+1,null));
  if(typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,walk(x,d+1,k)]));
  fail('invalid_setup_record_value');
 };
 return {value:walk(value,depth,null),redacted:n};
}

function jsonObject(v,field,max){
 if(v==null)return null;
 if(typeof v!=='object'||Array.isArray(v))fail(`invalid_${field}`,{action:`${field} is a JSON object.`});
 const r=redactObject(v);
 if(JSON.stringify(r.value).length>max)fail(`${field}_too_large`,{max_json_chars:max},413);
 return r;
}
function actor(v,field){
 if(v==null)return DEFAULT_ACTOR;
 const s=typeof v==='string'?v.replace(/\s+/g,' ').trim():'';
 if(!s||s.length>SETUP_LIMITS.actor)fail(`invalid_${field}`,{max_length:SETUP_LIMITS.actor});
 return redactText(s).text.slice(0,SETUP_LIMITS.actor);
}
export function normalizeStepKey(v,{optional=false}={}){
 if(v==null&&optional)return null;
 const k=typeof v==='string'?v.trim().toLowerCase():'';
 if(!SETUP_STEP_KEYS.includes(k))fail('unknown_setup_step',{allowed:SETUP_STEP_KEYS,action:'Use a step key from the AGENTS.md setup checklist.'});
 return k;
}

export function normalizeSetupStep(a){
 const step=normalizeStepKey(a.step);
 if(!SETUP_STATUSES.includes(a.status))fail('invalid_setup_status',{allowed:SETUP_STATUSES});
 const d=a.detail===undefined?undefined:a.detail===null?{value:{},redacted:0}:jsonObject(a.detail,'detail',SETUP_LIMITS.detail_json);
 return {step,status:a.status,detail:d?d.value:undefined,redacted:d?.redacted||0,updated_by:actor(a.updated_by,'updated_by')};
}

export function normalizeInstallError(a){
 const step=normalizeStepKey(a.step,{optional:true});
 const component=typeof a.component==='string'?a.component.trim().toLowerCase().replace(/[\s/]+/g,'_'):'';
 if(!COMPONENT_RE.test(component))fail('invalid_error_component',{action:'A short lower-case name such as database, functions, dashboard, connector, github, neon or vercel (letters, digits, _ . -; at most 60).'});
 const code=typeof a.code==='string'?a.code.trim().replace(/\s+/g,'_'):'';
 if(!CODE_RE.test(code))fail('invalid_error_code',{action:'A short code such as HTTP_401, 42P01 or deploy_failed (letters, digits, _ . : / -; at most 120).'});
 const raw=typeof a.message==='string'?a.message.replace(/\s+/g,' ').trim():'';
 if(!raw)fail('invalid_error_message');
 if(raw.length>SETUP_LIMITS.message)fail('error_message_too_long',{max_length:SETUP_LIMITS.message},413);
 const m=redactText(raw),c=jsonObject(a.context,'context',SETUP_LIMITS.context_json);
 return {step,component,code,message:m.text.slice(0,SETUP_LIMITS.message),context:c?c.value:{},redacted:m.redacted+(c?.redacted||0),recorded_by:actor(a.recorded_by,'recorded_by')};
}

export function normalizeResolveError(a){
 if(typeof a.error_id!=='string'||!UUID_RE.test(a.error_id))fail('invalid_error_id',{action:'Use an id from get_setup_progress open_errors.'});
 const raw=typeof a.resolution==='string'?a.resolution.replace(/\s+/g,' ').trim():'';
 if(!raw||raw.length>SETUP_LIMITS.resolution)fail('invalid_resolution',{max_length:SETUP_LIMITS.resolution,action:'Say in one or two sentences what fixed it.'});
 const r=redactText(raw);
 return {error_id:a.error_id.toLowerCase(),resolution:r.text.slice(0,SETUP_LIMITS.resolution),redacted:r.redacted,resolved_by:actor(a.resolved_by,'resolved_by')};
}

export function normalizeProgressRead(a){
 if(a.include_resolved!=null&&typeof a.include_resolved!=='boolean')fail('invalid_include_resolved');
 return {include_resolved:a.include_resolved===true,limit:Math.min(a.limit||SETUP_LIMITS.errors_default,SETUP_LIMITS.errors)};
}

// A missing table means migration 031 is not applied yet: say so instead of a bare database error.
async function guarded(run){
 try{return await run();}
 catch(e){
  if(e?.code==='42P01')fail('setup_records_unavailable',{action:'Apply neon/migrations/031_installation_setup_records.sql to this database, then retry. Until then keep progress in .applygo/setup-state.json (AGENTS.md).'},409);
  throw e;
 }
}

const iso=v=>v==null?null:new Date(v).toISOString();
export function stepView(row){
 return {key:row.step_key,status:row.status,detail:row.detail||{},attempts:row.attempts??0,started_at:iso(row.started_at),completed_at:iso(row.completed_at),updated_at:iso(row.updated_at),updated_by:row.updated_by??null};
}
export function errorView(row){
 return {id:row.id,step:row.step_key??null,component:row.component,code:row.code,message:row.message,context:row.context||{},occurrences:row.occurrences??1,
  occurred_at:iso(row.occurred_at),last_occurred_at:iso(row.last_occurred_at),recorded_by:row.recorded_by??null,
  resolved_at:iso(row.resolved_at),resolved_by:row.resolved_by??null,resolution:row.resolution??null};
}

// The checklist in order, with the "done / now / next" display AGENTS.md asks for. Pure, for tests.
export function setupProgress(rows,openErrors=[]){
 const byKey=new Map(rows.map(r=>[r.step_key,r]));
 const openByStep=new Map();
 for(const e of openErrors)if(e.step_key)openByStep.set(e.step_key,(openByStep.get(e.step_key)||0)+1);
 const steps=SETUP_STEPS.map((s,i)=>{
  const row=byKey.get(s.key);
  return {number:i+1,title:s.title,minutes:s.minutes,...(row?stepView(row):{key:s.key,status:'pending',detail:{},attempts:0,started_at:null,completed_at:null,updated_at:null,updated_by:null}),open_errors:openByStep.get(s.key)||0};
 });
 const remaining=steps.filter(s=>!SETUP_FINISHED.includes(s.status));
 const now=remaining[0]||null,next=remaining[1]||null;
 const display=steps.map(s=>{
  const label=SETUP_FINISHED.includes(s.status)?(s.status==='skipped'?'skip':'done'):s===now?'now':s===next?'next':'';
  const notes=[...(['blocked','failed','in_progress'].includes(s.status)?[s.status.replace('_',' ')]:[]),...(s.open_errors?[`${s.open_errors} open error${s.open_errors>1?'s':''}`]:[])];
  return `${label.padEnd(5)} ${s.number}. ${s.title}${notes.length?` (${notes.join(', ')})`:''}`;
 });
 return {steps,complete:remaining.length===0,now:now?.key||null,next:next?.key||null,
  done_count:steps.length-remaining.length,total:steps.length,minutes_left:remaining.reduce((t,s)=>t+s.minutes,0),display,
  other_steps:rows.filter(r=>!SETUP_STEP_KEYS.includes(r.step_key)).map(stepView)};
}

export async function readSetupProgress(sql,a){
 const f=normalizeProgressRead(a);
 return guarded(async()=>{
  const rows=await sql`select step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by from career.setup_step order by step_key`;
  const open=await sql`select id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution from career.install_error where resolved_at is null order by last_occurred_at desc,id limit ${f.limit}`;
  const [{n}]=await sql`select count(*)::int as n from career.install_error where resolved_at is null`;
  const resolved=f.include_resolved?await sql`select id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution from career.install_error where resolved_at is not null order by resolved_at desc,id limit ${f.limit}`:null;
  return {contract:SETUP_RECORDS_CONTRACT,...setupProgress(rows,open),open_error_count:n,open_errors:open.map(errorView),...(resolved?{resolved_errors:resolved.map(errorView)}:{}),
   allowed_steps:SETUP_STEP_KEYS,allowed_statuses:SETUP_STATUSES};
 });
}

const sameJson=(x,y)=>JSON.stringify(sortKeys(x))===JSON.stringify(sortKeys(y));
function sortKeys(v){return v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortKeys(v[k])])):Array.isArray(v)?v.map(sortKeys):v;}

// record_setup_step inside the writer transaction. The trigger from migration 031 sets updated_at, started_at,
// completed_at and attempts. Omitting detail keeps the stored one; null clears it.
export async function recordSetupStep(tx,a){
 const r=normalizeSetupStep(a);
 return guarded(async()=>{
  const [prior]=await tx`select step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by from career.setup_step where step_key=${r.step} for update`;
  const detail=r.detail===undefined?(prior?.detail||{}):r.detail;
  let row,action;
  if(prior&&prior.status===r.status&&sameJson(prior.detail||{},detail)){row=prior;action='unchanged';}
  else if(prior){[row]=await tx`update career.setup_step set status=${r.status},detail=${tx.json(detail)},updated_by=${r.updated_by} where step_key=${r.step} returning step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by`;action='updated';}
  else{[row]=await tx`insert into career.setup_step(step_key,status,detail,updated_by) values(${r.step},${r.status},${tx.json(detail)},${r.updated_by}) returning step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by`;action='created';}
  const steps=await tx`select step_key,status from career.setup_step`;
  const finished=new Set(steps.filter(s=>SETUP_FINISHED.includes(s.status)).map(s=>s.step_key));
  const remaining=SETUP_STEP_KEYS.filter(k=>!finished.has(k));
  return {contract:SETUP_RECORDS_CONTRACT,action,previous_status:prior?.status||'pending',step:stepView(row),redacted:r.redacted,
   now:remaining[0]||null,next:remaining[1]||null,complete:remaining.length===0};
 });
}

// record_install_error inside the writer transaction. An open error with the same step, component and code is
// counted again (occurrences, last_occurred_at, latest message and context) instead of adding a row.
export async function recordInstallError(tx,a){
 const r=normalizeInstallError(a);
 return guarded(async()=>{
  const [same]=await tx`select id::text as id from career.install_error where resolved_at is null and component=${r.component} and code=${r.code} and step_key is not distinct from ${r.step} order by last_occurred_at desc limit 1 for update`;
  let row,action;
  if(same){[row]=await tx`update career.install_error set occurrences=occurrences+1,last_occurred_at=now(),message=${r.message},context=${tx.json(r.context)},recorded_by=${r.recorded_by} where id=${same.id}::uuid returning id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution`;action='repeated';}
  else{[row]=await tx`insert into career.install_error(step_key,component,code,message,context,recorded_by) values(${r.step},${r.component},${r.code},${r.message},${tx.json(r.context)},${r.recorded_by}) returning id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution`;action='recorded';}
  const [{n}]=await tx`select count(*)::int as n from career.install_error where resolved_at is null`;
  return {contract:SETUP_RECORDS_CONTRACT,action,error:errorView(row),redacted:r.redacted,open_error_count:n};
 });
}

// resolve_install_error inside the writer transaction. Resolving twice keeps the first resolution.
export async function resolveInstallError(tx,a){
 const r=normalizeResolveError(a);
 return guarded(async()=>{
  const [prior]=await tx`select id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution from career.install_error where id=${r.error_id}::uuid for update`;
  if(!prior)fail('install_error_not_found',{action:'Use an id from get_setup_progress open_errors.'},404);
  let row=prior,action='already_resolved';
  if(!prior.resolved_at){[row]=await tx`update career.install_error set resolved_at=now(),resolved_by=${r.resolved_by},resolution=${r.resolution} where id=${r.error_id}::uuid returning id::text as id,step_key,component,code,message,context,occurrences,occurred_at,last_occurred_at,recorded_by,resolved_at,resolved_by,resolution`;action='resolved';}
  const [{n}]=await tx`select count(*)::int as n from career.install_error where resolved_at is null`;
  return {contract:SETUP_RECORDS_CONTRACT,action,error:errorView(row),redacted:action==='resolved'?r.redacted:0,open_error_count:n};
 });
}
