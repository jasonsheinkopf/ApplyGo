#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {chmod, mkdir, open, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import process from 'node:process';

export const VALID_REVIEW_STAGES=new Set(['hard_filter','light_screen','deep_review']);
export const RESOURCE_ERRORS=new Set(['WORKER_RESOURCE_LIMIT','worker_resource_limit','http_546','546']);
export const PERMANENT_SOURCE_ERRORS=new Set(['source_not_in_person_api_universe','unsupported_or_unresolved_ats','source_not_assigned_to_run']);

export function stable(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(stable).join(',')}]`;
 return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}
const digest=value=>createHash('sha256').update(typeof value==='string'?value:stable(value)).digest('hex').slice(0,24);
export function requestId(runId,tool,args){return `operator:${runId}:${tool}:${digest(args)}`.slice(0,200);}
export function errorCode(error){
 return String(error?.code||error?.details?.code||error?.message||'unknown_error').match(/[A-Za-z0-9_]+/)?.[0]||'unknown_error';
}
export async function readJson(path,fallback=null){
 try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error?.code==='ENOENT')return fallback;throw error;}
}
export async function writeSecureJson(path,value){
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 const tmp=`${path}.${process.pid}.tmp`;
 await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600});
 await chmod(tmp,0o600);await rename(tmp,path);await chmod(path,0o600);
}
export async function withFileLock(path,fn,{waitMs=50,attempts=100,staleMs=120_000}={}){
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 let handle;
 for(let i=0;i<attempts;i++)try{handle=await open(path,'wx',0o600);break;}catch(error){
  if(error?.code!=='EEXIST'||i===attempts-1)throw error;
  // A crashed holder leaves the lock behind; reclaim it once it is clearly stale.
  const age=await stat(path).then(x=>Date.now()-x.mtimeMs).catch(()=>0);
  if(age>staleMs){await unlink(path).catch(()=>{});continue;}
  await new Promise(r=>setTimeout(r,waitMs));
 }
 try{return await fn();}finally{await handle?.close();await unlink(path).catch(()=>{});}
}
export async function refreshConfig(configPath,{fetchImpl=fetch,now=Date.now}={}){
 const lock=`${configPath}.lock`;
 return withFileLock(lock,async()=>{
  const before=await readJson(configPath);
  if(!before)throw new Error('operator_config_missing');
  await chmod(configPath,0o600);
  if(before.access_token&&Number(before.expires_at||0)>now()+60_000)return before;
  const form=new URLSearchParams({grant_type:'refresh_token',client_id:before.client_id,refresh_token:before.refresh_token});
  const response=await fetchImpl(before.token_url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:form});
  if(!response.ok){
   const after=await readJson(configPath);
   if(after?.refresh_token&&after.refresh_token!==before.refresh_token)return after;
   throw Object.assign(new Error('token_refresh_failed'),{status:response.status,code:(await response.json().catch(()=>({}))).error||'token_refresh_failed'});
  }
  const token=await response.json();
  const next={...before,access_token:token.access_token,refresh_token:token.refresh_token,expires_at:now()+Number(token.expires_in||3600)*1000};
  await writeSecureJson(configPath,next);return next;
 });
}
function unwrap(payload){
 if(payload?.error)throw Object.assign(new Error(payload.error.message||'mcp_error'),{code:payload.error.data?.code||payload.error.code,details:payload.error.data,status:payload.error.data?.status});
 const result=payload?.result;
 if(result?.isError){
  const raw=result.structuredContent?.error||result.content?.find(x=>x.type==='text')?.text||'mcp_tool_error';
  throw Object.assign(new Error(typeof raw==='string'?raw:raw.message||'mcp_tool_error'),{code:result.structuredContent?.error_code||raw.code,details:result.structuredContent?.error_data||raw});
 }
 if(result?.structuredContent)return result.structuredContent;
 const text=result?.content?.find(x=>x.type==='text')?.text;
 if(text)try{return JSON.parse(text);}catch{return {text};}
 return result;
}
export class McpClient{
 // timeoutMs bounds one request so a stalled server cannot hang a sweep; ingest calls can run about 7 minutes.
 constructor(configPath,{fetchImpl=fetch,timeoutMs=450_000}={}){this.configPath=configPath;this.fetchImpl=fetchImpl;this.timeoutMs=timeoutMs;this.sequence=0;}
 async call(name,args){return unwrap(await this.request('tools/call',{name,arguments:args}));}
 async listTools(){return (unwrap(await this.request('tools/list',{}))||{}).tools||[];}
 // One JSON-RPC request with a fresh access token; a 401 forces one refresh and one resend.
 async request(method,params){
  let config=await refreshConfig(this.configPath,{fetchImpl:this.fetchImpl});
  const send=()=>this.fetchImpl(config.mcp_url,{method:'POST',headers:{authorization:`Bearer ${config.access_token}`,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:++this.sequence,method,params}),signal:AbortSignal.timeout(this.timeoutMs)});
  let response=await send();
  if(response.status===401){config={...config,expires_at:0};await writeSecureJson(this.configPath,config);config=await refreshConfig(this.configPath,{fetchImpl:this.fetchImpl});response=await send();}
  if(!response.ok)throw Object.assign(new Error(`http_${response.status}`),{status:response.status,code:response.status===546?'WORKER_RESOURCE_LIMIT':`http_${response.status}`});
  return response.json();
 }
}
export function packSources(sources,budget=500,maxSources=8){
 const result=[];let batch=[],used=0;
 for(const source of sources){
  const size=Math.max(1,Number(source.estimated_postings||1));
  if(size>budget){if(batch.length)result.push({source_ids:batch.map(x=>x.id)});batch=[];used=0;result.push({source_ids:[source.id],slice_size:Math.min(500,budget)});continue;}
  if(batch.length&&(batch.length>=maxSources||used+size>budget)){result.push({source_ids:batch.map(x=>x.id)});batch=[];used=0;}
  batch.push(source);used+=size;
 }
 if(batch.length)result.push({source_ids:batch.map(x=>x.id)});
 return result;
}
export const MIN_SLICE_SIZE=25;
export const halveSliceSize=size=>Math.max(1,Math.floor(Number(size)/2));
// Pay gate. The canonical floor is compensation.range_max_min_usd (a stated range passes when its
// maximum is at least this). A regional override can only lower the bar for its region, and region
// matching is free text, so the deterministic floor is the lowest of the base and every override:
// it rejects only a range below every applicable floor. A legacy hard_filters.min_base_salary joins
// the same minimum.
export function payFloor(profile,policy={}){
 const amounts=[],add=v=>{if(v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))&&Number(v)>0)amounts.push(Number(v));};
 const comp=profile?.compensation;
 if(comp&&comp.range_max_min_usd!=null){add(comp.range_max_min_usd);for(const r of Array.isArray(comp.regional_overrides)?comp.regional_overrides:[])if(r&&r.range_max_min_usd!=null)add(r.range_max_min_usd);}
 add(policy?.min_base_salary);
 return amounts.length?Math.min(...amounts):null;
}
// A stated annual USD maximum, or null. Missing pay never rejects: a null/blank maximum (Number(null)
// is 0), another currency, or a value too small to be annual (an hourly figure) is not comparable.
export function statedSalaryMax(job){
 const raw=job?.salary_max;
 if(raw===null||raw===undefined||raw==='')return null;
 const value=Number(raw),currency=String(job.salary_currency??'').trim().toUpperCase();
 if(!Number.isFinite(value)||value<10000)return null;
 if(currency&&currency!=='USD')return null;
 return value;
}
export function deterministicDecision(job,preferences,{now=Date.now()}={}){
 const profile=preferences?.profile||preferences||{}, strategy=preferences?.search_strategy||preferences?.strategy||{};
 const experience=profile.experience_filters||{}, policy=profile.hard_filters||profile.ranking_policy?.hard_filters||{};
 const freshness=profile.freshness||strategy.freshness_policy||{}, terminal=new Set(['applied','response','replied','interview','offer','rejected','withdrawn','invalid','duplicate','expired']);
 if(terminal.has(String(job.status||'').toLowerCase())||job.application_status)return {stage:'hard_filter',outcome:'rejected',reason:'Already applied or terminal canonical lifecycle state.'};
 const maxYears=Number(experience.max_required_years??policy.max_required_years),required=Number(job.required_years_min);
 if(Number.isFinite(maxYears)&&Number.isFinite(required)&&required>maxYears)return {stage:'hard_filter',outcome:'rejected',reason:`Explicit required experience ${required} exceeds canonical maximum ${maxYears}.`};
 const floor=payFloor(profile,policy),salaryMax=statedSalaryMax(job);
 if(floor!==null&&salaryMax!==null&&salaryMax<floor)return {stage:'hard_filter',outcome:'rejected',reason:`Authoritative salary maximum ${salaryMax} is below canonical floor ${floor}${job.description_snapshot?._salary_source==='description'?' (range stated in the posting description)':''}.`};
 // Location is free text ("San Francisco, California, United States", "Remote - US"), so it is
 // never an unambiguous hard filter here; location decisions stay with the explicit review queue.
 const families=profile.target_role_families||profile.role_families||strategy.target_role_families||strategy.role_families||policy.role_families||[];
 if(Array.isArray(families)&&families.length&&job.role_family&&!families.map(x=>String(x).toLowerCase()).includes(String(job.role_family).toLowerCase()))return {stage:'hard_filter',outcome:'rejected',reason:'Canonical role family is outside the configured target families.'};
 const maxAge=Number(freshness.max_age_days??strategy.max_age_days??policy.max_age_days),posted=Date.parse(job.source_posted_at||job.posted_at||'');
 if(Number.isFinite(maxAge)&&Number.isFinite(posted)&&now-posted>maxAge*86_400_000)return {stage:'hard_filter',outcome:'rejected',reason:`Authoritative posting age exceeds the canonical ${maxAge}-day freshness limit.`};
 return null;
}
function explicitReview(entry){
 const d=entry?.decision;if(!d)return null;
 if(!VALID_REVIEW_STAGES.has(d.stage))throw new Error('invalid_review_stage');
 if(!['rejected','deferred','recommended'].includes(d.outcome)||!String(d.reason||'').trim())throw new Error('invalid_explicit_decision');
 return {job_id:entry.job.id,stage:d.stage,outcome:d.outcome,reason:d.reason,fit_score:d.fit_score,selection_dimensions:d.selection_dimensions||{}};
}
export async function submitReview(client,{personId,runId,job,review}){
 if(!VALID_REVIEW_STAGES.has(review.stage))throw new Error('invalid_review_stage');
 const args={person_id:personId,run_id:runId,reviews:[review]};
 args.request_id=requestId(runId,'review_candidates_batch',args);
 try{return await client.call('review_candidates_batch',args);}catch(error){
  if(errorCode(error)!=='review_job_not_in_run')throw error;
  const ingestRun=job.description_snapshot?._ats_ingest_run_id;
  if(!ingestRun||ingestRun===runId)throw error;
  const retry={...args,run_id:ingestRun};retry.request_id=requestId(ingestRun,'review_candidates_batch',retry);
  return client.call('review_candidates_batch',retry);
 }
}
export async function drainBacklog(client,{personId,runId,preferences,queuePath,pageSize=50}){
 const queue=await readJson(queuePath,{run_id:runId,items:[]});
 if(queue.run_id!==runId)queue.items=[];
 const byId=new Map(queue.items.map(x=>[x.job.id,x]));
 let offset=0,reviewed=0;const pending=[];
 for(;;){
  const page=await client.call('get_run_ingestion',{person_id:personId,run_id:runId,pending_only:true,limit:pageSize,offset});
  const rows=page.rows||[];if(!rows.length)break;
  pending.push(...rows);
  if(rows.length<pageSize)break;offset+=rows.length;
 }
 for(const job of pending){
  const prior=byId.get(job.id),auto=deterministicDecision(job,preferences);
  const review=auto?{job_id:job.id,...auto,selection_dimensions:{deterministic:true}}:explicitReview(prior);
  if(review){await submitReview(client,{personId,runId,job,review});reviewed++;byId.delete(job.id);}
  else byId.set(job.id,{job});
 }
 const items=[...byId.values()];await writeSecureJson(queuePath,{run_id:runId,items});
 return {reviewed,undecided:items.length};
}
export async function deferSource(client,{personId,runId,sourceId,reason}){
 const args={person_id:personId,run_id:runId,method_key:'direct_ats_watchlist',company_job_source_id:sourceId,candidates_seen:0,new_jobs:0,error_count:1,details:{execution_status:'deferred',reason}};
 args.request_id=requestId(runId,'record_search_method',args);
 return client.call('record_search_method',args);
}
export async function ingestBatch(client,{personId,runId,batch,state}){
 const sourceId=batch.source_ids[0],saved=state.sources?.[sourceId]||{};
 let size=saved.slice_size||batch.slice_size,cursor=saved.cursor??null;
 for(;;){
  const args={person_id:personId,run_id:runId,source_ids:batch.source_ids};
  if(size){args.source_slice_size=size;if(cursor)args.source_cursor=cursor;}
  args.request_id=requestId(runId,'ingest_ats_sources',args);
  try{
   const result=await client.call('ingest_ats_sources',args),data=result.result||result;
   state.sources??={};
   if(size){
    state.sources[sourceId]={slice_size:size,cursor:data.next_cursor,complete:!!data.complete};
    if(!data.complete)return {continue:true,result:data};
   }else for(const id of batch.source_ids)state.sources[id]={complete:true};
   return {complete:true,result:data};
  }catch(error){
   const code=errorCode(error);
   if(RESOURCE_ERRORS.has(code)||error?.status===546){
    if(batch.source_ids.length>1)return {retry_individually:true};
    if((size||500)<=MIN_SLICE_SIZE)throw Object.assign(new Error('slice_floor_reached'),{code:'slice_floor_reached'});
    size=halveSliceSize(size||500);state.sources??={};state.sources[sourceId]={slice_size:size,cursor,complete:false};continue;
   }
   if(PERMANENT_SOURCE_ERRORS.has(code)){await deferSource(client,{personId,runId,sourceId,reason:code});state.sources??={};state.sources[sourceId]={complete:true,deferred:true,reason:code};return {deferred:true,code};}
   if(code==='review_backlog_blocks_ingestion')return {backlog:true};
   throw error;
  }
 }
}
export function closePlan(runId,ingestion,status='completed',reason=null){
 const counts=ingestion?.totals||{};
 const summary={operator_sweep:{counts,reason}};
 return {tool:'complete_search_run',arguments:{run_id:runId,status,summary}};
}
export async function runOnce({client,configPath,statePath,queuePath,close=false,log=console.log}){
 const config=await readJson(configPath);if(!config?.person_id||!config?.run_id)throw new Error('operator_scope_required');
 const {person_id:personId,run_id:runId}=config;
 const state=await readJson(statePath,{run_id:runId,sources:{}});if(state.run_id!==runId)Object.assign(state,{run_id:runId,sources:{}});
 const [canonical,preferences,run]=await Promise.all([
  client.call('get_state',{person_id:personId,limit:1,offset:0}),
  client.call('get_search_preferences',{person_id:personId,limit:1,offset:0}),
  client.call('get_run',{person_id:personId,run_id:runId,limit:1,offset:0})
 ]);
 void canonical;
 let drained=await drainBacklog(client,{personId,runId,preferences,queuePath});
 if(drained.undecided){log(`STOP: UNDECIDED ${drained.undecided}`);await writeSecureJson(statePath,state);return {stop:'undecided',...drained};}
 const ids=run.source_coverage?.unaccounted_source_ids||run.unaccounted_source_ids||[];
 if(!ids.length){
  const ingestion=await client.call('get_run_ingestion',{person_id:personId,run_id:runId,limit:1,offset:0});
  const plan=closePlan(runId,ingestion,config.close_status||'completed',config.close_reason||null);
  log('NO_SOURCES_LEFT');log(`COUNTS ${JSON.stringify(plan.arguments.summary.operator_sweep.counts)}`);log(`CALL ${JSON.stringify(plan)}`);
  if(close){const args={person_id:personId,...plan.arguments};args.request_id=requestId(runId,'complete_search_run',args);await client.call('complete_search_run',args);}
  return {stop:'no_sources',plan};
 }
 const estimates=config.source_estimates||{};
 const sources=ids.filter(id=>!state.sources?.[id]?.complete).map(id=>({id,estimated_postings:estimates[id]||1}));
 for(const batch of packSources(sources,Number(config.posting_budget||500))){
  const outcome=await ingestBatch(client,{personId,runId,batch,state});await writeSecureJson(statePath,state);
  if(outcome.retry_individually){for(const id of batch.source_ids){const one=await ingestBatch(client,{personId,runId,batch:{source_ids:[id],slice_size:500},state});await writeSecureJson(statePath,state);if(one.backlog)break;}continue;}
  if(outcome.backlog){drained=await drainBacklog(client,{personId,runId,preferences,queuePath});if(drained.undecided){log(`STOP: UNDECIDED ${drained.undecided}`);return {stop:'undecided',...drained};}}
 }
 const after=await client.call('get_run',{person_id:personId,run_id:runId,limit:1,offset:0});
 const remaining=after.source_coverage?.unaccounted_source_ids||[];
 if(!remaining.length)return runOnce({client,configPath,statePath,queuePath,close,log});
 log(`STOP: error sources_remaining_${remaining.length}`);return {stop:'remaining',remaining};
}
function option(name){const i=process.argv.indexOf(name);return i<0?null:process.argv[i+1];}
if(import.meta.url===`file://${process.argv[1]}`){
 const configPath=resolve(option('--config')||process.env.APPLYGO_OPERATOR_CONFIG||'.applygo-operator/config.json');
 const statePath=resolve(option('--state')||'.applygo-operator/state.json');
 const queuePath=resolve(option('--queue')||'.applygo-operator/queue.json');
 runOnce({client:new McpClient(configPath),configPath,statePath,queuePath,close:process.argv.includes('--close')}).catch(error=>{console.error(`STOP: error ${errorCode(error)}`);process.exitCode=1;});
}
