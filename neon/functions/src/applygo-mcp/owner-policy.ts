// Owner-approved preference writes (role families, salary gate, listing prefilter,
// application answers, auto-apply policy). Each one is person-scoped, owner-only (service.ts validate),
// versioned where the target is versioned, and audited in career.strategy_change.
// Nothing here can touch experience/negative filters, geography, work authorization,
// freshness or the prefilter_freshness flag.
import {error} from './db.ts';
import {listingPrefilterPolicy} from './listing-prefilter.mjs';
import {APPLY_GATE_SPECS,APPLY_GATE_KEYS,gateValueProblem,resolveApplyGates} from './apply-gates.mjs';
import {QUESTION_KEY_RE} from './application-questions.mjs';

const fail=(message:string,details?:any):never=>{throw Object.assign(new Error(message),{status:400,...(details?{details}:{})});};
const isObject=(v:any)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const same=(x:any,y:any)=>JSON.stringify(x??null)===JSON.stringify(y??null);

export function normalizeAudit(a:any,code='owner_change_audit_required') {
 const requested_by=typeof a.requested_by==='string'?a.requested_by.trim():'';
 const rationale=typeof a.rationale==='string'?a.rationale.trim():'';
 if(!requested_by||!rationale||requested_by.length>200||rationale.length>1000)error(code);
 return {requested_by,rationale};
}

// ---- Role families -------------------------------------------------------------
// A stored family is a plain string or an object {name, notes?, priority?, ...}.
export const ROLE_FAMILY_LIMITS={max_families:40,max_exceptions:20,name:160,notes:2000,priority_max:9};
export const familyName=(f:any):string=>typeof f==='string'?f.trim():isObject(f)&&typeof f.name==='string'?f.name.trim():'';
const familyKey=(f:any)=>familyName(f).toLowerCase();

function normalizeFamily(v:any) {
 const L=ROLE_FAMILY_LIMITS;
 if(typeof v==='string'){const name=v.trim();if(!name||name.length>L.name)error('invalid_role_families');return name;}
 if(!isObject(v))error('invalid_role_families');
 for(const k of Object.keys(v))if(!['name','notes','priority'].includes(k))fail('invalid_role_families',{unknown_field:k.slice(0,40),allowed:['name','notes','priority']});
 const name=typeof v.name==='string'?v.name.trim():'';
 if(!name||name.length>L.name)error('invalid_role_families');
 const out:any={name};
 if(v.notes!==undefined){
  if(v.notes===null)out.notes=null;
  else{const n=typeof v.notes==='string'?v.notes.trim():'';if(!n||n.length>L.notes)fail('invalid_role_families',{field:'notes',max_length:L.notes});out.notes=n;}
 }
 if(v.priority!==undefined){
  if(v.priority!==null&&!(Number.isInteger(v.priority)&&v.priority>=0&&v.priority<=L.priority_max))fail('invalid_role_families',{field:'priority',minimum:0,maximum:L.priority_max});
  out.priority=v.priority;
 }
 return out;
}

export function normalizeSearchPreferences(a:any) {
 const L=ROLE_FAMILY_LIMITS;
 const mode=a.mode??'replace';
 if(!['replace','merge'].includes(mode))error('invalid_mode');
 if(!Array.isArray(a.role_families)||!a.role_families.length||a.role_families.length>L.max_families)error('invalid_role_families');
 const role_families=a.role_families.map(normalizeFamily);
 if(new Set(role_families.map(familyKey)).size!==role_families.length)error('invalid_role_families');
 // role_exceptions is always the complete ranked list. replace needs it (unchanged contract);
 // merge keeps the stored list when it is omitted.
 let role_exceptions:string[]|null=null;
 if(a.role_exceptions!==undefined||mode==='replace'){
  if(!Array.isArray(a.role_exceptions)||a.role_exceptions.length>L.max_exceptions)error('invalid_role_exceptions');
  role_exceptions=a.role_exceptions.map((v:any)=>typeof v==='string'?v.trim():'');
  if(role_exceptions!.some(v=>!v||v.length>L.name)||new Set(role_exceptions!.map(v=>v.toLowerCase())).size!==role_exceptions!.length)error('invalid_role_exceptions');
 }
 // The original error code is kept for existing clients.
 const audit=normalizeAudit(a,'search_preference_audit_required');
 return {mode,role_families,role_exceptions,...audit};
}

// Applies normalized input to the stored list. A string naming a stored family keeps
// that family exactly (notes and priority included). An object updates only the fields
// it names (null clears one) and keeps every other stored field.
export function mergeRoleFamilies(current:any,input:any[],mode:string) {
 const stored=Array.isArray(current)?current:[];
 const apply=(prev:any,inp:any)=>{
  if(typeof inp==='string')return prev!==undefined?prev:inp;
  const out:any=isObject(prev)?{...prev}:{};
  out.name=inp.name;
  for(const k of ['notes','priority'])if(k in inp){if(inp[k]===null)delete out[k];else out[k]=inp[k];}
  return out;
 };
 const find=(list:any[],f:any)=>list.findIndex(x=>familyKey(x)===familyKey(f));
 let next:any[];
 if(mode==='merge'){
  next=stored.slice();
  for(const inp of input){const i=find(next,inp);if(i>=0)next[i]=apply(next[i],inp);else next.push(apply(undefined,inp));}
 } else next=input.map(inp=>{const i=find(stored,inp);return apply(i>=0?stored[i]:undefined,inp);});
 if(next.length>ROLE_FAMILY_LIMITS.max_families)fail('too_many_role_families',{maximum:ROLE_FAMILY_LIMITS.max_families});
 const names=(list:any[])=>new Map(list.map(f=>[familyKey(f),f]));
 const before=names(stored),after=names(next);
 const changes={added:[] as string[],updated:[] as string[],removed:[] as string[],unchanged:0};
 for(const [k,f] of after){if(!before.has(k))changes.added.push(familyName(f));else if(!same(before.get(k),f))changes.updated.push(familyName(f));else changes.unchanged++;}
 for(const [k,f] of before)if(!after.has(k))changes.removed.push(familyName(f));
 return {role_families:next,changes};
}

export async function updateSearchPreferences(tx:any,a:any) {
 const next=normalizeSearchPreferences(a);
 const [current]=await tx`select * from career.job_search_profile where person_id=${a.person_id} and active for update`;
 if(!current)error('search_profile_not_found',404);
 const merged=mergeRoleFamilies(current.role_families,next.role_families,next.mode);
 const exceptions=next.role_exceptions??current.ranking_policy?.role_exceptions??null;
 const before={version:current.version,role_families:current.role_families,role_exceptions:current.ranking_policy?.role_exceptions||[]};
 const ranking=next.role_exceptions===null?(current.ranking_policy||{}):{...(current.ranking_policy||{}),role_exceptions:next.role_exceptions};
 const [profile]=await tx`
  update career.job_search_profile
  set version=version+1,role_families=${tx.json(merged.role_families)},ranking_policy=${tx.json(ranking)},updated_at=now()
  where person_id=${a.person_id} and active
  returning person_id,version,role_families,ranking_policy->'role_exceptions' as role_exceptions,
            experience_filters,negative_filters,updated_at
 `;
 if(!profile)error('search_profile_not_found',404);
 const [audit]=await tx`
  insert into career.strategy_change(
   person_id,change_category,target_key,before_value,after_value,rationale,
   confidence,auto_applied,requires_user_approval
  ) values (
   ${a.person_id},'owner_search_preference','job_search_profile.role_preferences',
   ${tx.json(before)},${tx.json({version:profile.version,mode:next.mode,role_families:profile.role_families,role_exceptions:profile.role_exceptions??exceptions,changes:merged.changes,requested_by:next.requested_by})},
   ${next.rationale},'confirmed',false,false
  ) returning id::text,created_at
 `;
 return {profile,mode:next.mode,changes:merged.changes,audit};
}

// ---- Salary gate (job_search_profile.compensation) ------------------------------
// Compensation is reviewed by agents from this JSON; nothing evaluates it before
// persistence (docs/architecture/pre-persistence-hard-filters.md). Only these keys
// can change here; hard_default_min_usd and every other hard filter stay as stored.
export const HARD_FILTER_FIELDS=['range_max_min_usd','target_base_usd','regional_overrides','range_gate_rule','missing_salary_rule','notes'];
export const HARD_FILTER_LIMITS={max_usd:1000000,max_regions:10,region:80,region_note:300,rule:600,notes:1000,history:20};
const usd=(v:any,field:string)=>{if(!(Number.isInteger(v)&&v>=0&&v<=HARD_FILTER_LIMITS.max_usd))fail('invalid_'+field,{minimum:0,maximum:HARD_FILTER_LIMITS.max_usd});return v;};
const text=(v:any,field:string,max:number)=>{const t=typeof v==='string'?v.replace(/\s+/g,' ').trim():'';if(!t||t.length>max)fail('invalid_'+field,{max_length:max});return t;};

export function normalizeHardFilters(a:any) {
 const L=HARD_FILTER_LIMITS,out:any={};
 if(a.range_max_min_usd!==undefined)out.range_max_min_usd=usd(a.range_max_min_usd,'range_max_min_usd');
 if(a.target_base_usd!==undefined)out.target_base_usd=usd(a.target_base_usd,'target_base_usd');
 if(a.regional_overrides!==undefined){
  if(!Array.isArray(a.regional_overrides)||a.regional_overrides.length>L.max_regions)fail('invalid_regional_overrides',{max_items:L.max_regions});
  const seen=new Set<string>();
  out.regional_overrides=a.regional_overrides.map((r:any)=>{
   if(!isObject(r))fail('invalid_regional_overrides');
   for(const k of Object.keys(r))if(!['region','range_max_min_usd','target_base_usd','note'].includes(k))fail('invalid_regional_overrides',{unknown_field:k.slice(0,40),allowed:['region','range_max_min_usd','target_base_usd','note']});
   const o:any={region:text(r.region,'regional_overrides',L.region)};
   if(seen.has(o.region.toLowerCase()))fail('invalid_regional_overrides',{duplicate_region:o.region});seen.add(o.region.toLowerCase());
   if(r.range_max_min_usd!=null)o.range_max_min_usd=usd(r.range_max_min_usd,'regional_overrides');
   if(r.target_base_usd!=null)o.target_base_usd=usd(r.target_base_usd,'regional_overrides');
   if(r.note!=null)o.note=text(r.note,'regional_overrides',L.region_note);
   if(o.range_max_min_usd===undefined&&o.target_base_usd===undefined)fail('invalid_regional_overrides',{region:o.region,action:'Give range_max_min_usd and/or target_base_usd for each region.'});
   return o;
  });
 }
 for(const [k,max] of [['range_gate_rule',L.rule],['missing_salary_rule',L.rule],['notes',L.notes]] as [string,number][])if(a[k]!==undefined)out[k]=text(a[k],k,max);
 if(!Object.keys(out).length)fail('hard_filter_change_required',{allowed:HARD_FILTER_FIELDS});
 return {fields:out,...normalizeAudit(a)};
}

const dollars=(n:number)=>'$'+n.toLocaleString('en-US');
// The rule texts restate the threshold; when only the number changes, regenerate them so
// reviewers never read a stale amount. The prior text stays in policy_history.
export function planCompensation(current:any,fields:any) {
 const comp=isObject(current)?current:{};
 const want={...fields};
 if(want.range_max_min_usd!==undefined&&want.range_max_min_usd!==comp.range_max_min_usd){
  const amount=dollars(want.range_max_min_usd);
  const regional=(want.regional_overrides??comp.regional_overrides??[]).some((r:any)=>r.range_max_min_usd!==undefined);
  if(want.range_gate_rule===undefined)want.range_gate_rule=`Pass compensation when the authoritative posted salary range maximum is at least ${amount}, even when the range minimum is below ${amount}.${regional?' A regional_overrides entry with its own range_max_min_usd replaces this threshold for postings in that region.':''}`;
  if(want.missing_salary_rule===undefined)want.missing_salary_rule=`A posting with no stated salary is acceptable and must not be rejected for pay. When a range is stated, its maximum must be at least ${amount}${regional?' (or the matching regional override)':''}.`;
 }
 const previous:any={},changed:string[]=[];
 const next:any={...comp};
 for(const [k,v] of Object.entries(want))if(!same(comp[k],v)){previous[k]=comp[k]??null;next[k]=v;changed.push(k);}
 return {next,previous,changed};
}

export async function updateHardFilters(tx:any,a:any) {
 const {fields,requested_by,rationale}=normalizeHardFilters(a);
 const [current]=await tx`select person_id,version,compensation from career.job_search_profile where person_id=${a.person_id} and active for update`;
 if(!current)error('search_profile_not_found',404);
 const plan=planCompensation(current.compensation,fields);
 if(!plan.changed.length)return {changed:false,changed_fields:[],profile:{person_id:current.person_id,version:current.version,compensation:current.compensation}};
 const history=Array.isArray(plan.next.policy_history)?plan.next.policy_history:[];
 plan.next.policy_history=[...history,{by:requested_by,changed_at:new Date().toISOString(),previous:plan.previous}].slice(-HARD_FILTER_LIMITS.history);
 const [profile]=await tx`
  update career.job_search_profile set version=version+1,compensation=${tx.json(plan.next)},updated_at=now()
  where person_id=${a.person_id} and active
  returning person_id,version,compensation,updated_at
 `;
 if(!profile)error('search_profile_not_found',404);
 const after:any={version:profile.version,requested_by};for(const k of plan.changed)after[k]=plan.next[k];
 const [audit]=await tx`
  insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
  values (${a.person_id},'owner_hard_filter','job_search_profile.compensation',${tx.json({version:current.version,...plan.previous})},${tx.json(after)},${rationale},'confirmed',false,false)
  returning id::text,created_at
 `;
 return {changed:true,changed_fields:plan.changed,profile,audit};
}

// ---- Listing prefilter (source_policy.listing_prefilter, listing_prefilter_v1) ---
export const LISTING_LISTS=['title_include','title_exclude','location_include','title_keep'];
export const LISTING_LIMITS={patterns:200,pattern_length:300};
function patterns(v:any,where:string) {
 if(!Array.isArray(v)||v.length>LISTING_LIMITS.patterns)fail('invalid_listing_prefilter',{field:where,max_items:LISTING_LIMITS.patterns});
 return v.map((p:any)=>{
  if(typeof p!=='string'||!p.trim()||p.length>LISTING_LIMITS.pattern_length)fail('invalid_listing_prefilter',{field:where,max_length:LISTING_LIMITS.pattern_length});
  try{new RegExp(p,'i');}catch{fail('invalid_listing_pattern',{field:where,pattern:p.slice(0,80)});}
  return p;
 });
}
export function normalizeListingPrefilter(a:any) {
 const out:any={set:{},add:{},remove:{}};
 if(a.mode!==undefined&&!['report','enforce','off'].includes(a.mode))fail('invalid_mode',{allowed:['report','enforce','off']});
 out.mode=a.mode;
 for(const op of ['set','add','remove']){
  if(a[op]===undefined)continue;
  if(!isObject(a[op]))fail('invalid_listing_prefilter',{field:op});
  for(const [k,v] of Object.entries(a[op])){
   if(!LISTING_LISTS.includes(k))fail('invalid_listing_prefilter',{field:`${op}.${k.slice(0,40)}`,allowed:LISTING_LISTS});
   out[op][k]=patterns(v,`${op}.${k}`);
  }
 }
 for(const k of LISTING_LISTS)if(out.set[k]&&(out.add[k]||out.remove[k]))fail('invalid_listing_prefilter',{field:k,action:'Use set alone, or add/remove, for one list.'});
 if(out.mode===undefined&&![out.set,out.add,out.remove].some(o=>Object.keys(o).length))fail('listing_prefilter_change_required',{allowed:['mode','set','add','remove']});
 return {...out,...normalizeAudit(a)};
}
// Order: set replaces a list; remove drops exact patterns; add appends missing ones.
export function planListingPrefilter(current:any,patch:any) {
 const base=isObject(current)?current:{};
 const next:any={...base};
 const changes:any={};
 if(patch.mode!==undefined&&patch.mode!==base.mode){next.mode=patch.mode;changes.mode={from:base.mode??null,to:patch.mode};}
 for(const k of LISTING_LISTS){
  const had:string[]=Array.isArray(base[k])?base[k]:[];
  let list=patch.set[k]?[...new Set<string>(patch.set[k])]:had.slice();
  const c:any={};
  if(patch.remove[k]){const drop=new Set(patch.remove[k]);c.removed=list.filter(p=>drop.has(p));c.not_found=patch.remove[k].filter((p:string)=>!list.includes(p));list=list.filter(p=>!drop.has(p));}
  if(patch.add[k]){c.added=[];for(const p of patch.add[k])if(!list.includes(p)){list.push(p);c.added.push(p);}}
  if(patch.set[k]){c.added=list.filter(p=>!had.includes(p));c.removed=had.filter(p=>!list.includes(p));}
  if(list.length>LISTING_LIMITS.patterns)fail('invalid_listing_prefilter',{field:k,max_items:LISTING_LIMITS.patterns});
  if(!same(had,list)||patch.set[k]||patch.add[k]||patch.remove[k]){
   if(list.length||k in base||patch.set[k])next[k]=list;
   changes[k]={...c,count:list.length};
  }
 }
 if(next.mode===undefined)fail('listing_prefilter_mode_required',{action:'Pass mode=report (or enforce) when creating a listing prefilter.'});
 if(next.mode!=='off'){
  const policy:any=listingPrefilterPolicy(next);
  if(!policy?.active)fail('invalid_listing_prefilter',{reason:policy?.reason??'invalid_policy'});
 }
 return {next,changes,changed:!same(base,next)};
}

export async function updateListingPrefilter(tx:any,a:any) {
 const patch=normalizeListingPrefilter(a);
 const [current]=await tx`select person_id,version,source_policy from career.job_search_profile where person_id=${a.person_id} and active for update`;
 if(!current)error('search_profile_not_found',404);
 const sourcePolicy=isObject(current.source_policy)?current.source_policy:{};
 const plan=planListingPrefilter(sourcePolicy.listing_prefilter,patch);
 if(!plan.changed)return {changed:false,changes:plan.changes,profile:{person_id:current.person_id,version:current.version,listing_prefilter:sourcePolicy.listing_prefilter??null}};
 // Only the listing_prefilter key changes; prefilter_freshness and the rest of source_policy are kept.
 const [profile]=await tx`
  update career.job_search_profile set version=version+1,source_policy=${tx.json({...sourcePolicy,listing_prefilter:plan.next})},updated_at=now()
  where person_id=${a.person_id} and active
  returning person_id,version,source_policy->'listing_prefilter' as listing_prefilter,updated_at
 `;
 if(!profile)error('search_profile_not_found',404);
 const [audit]=await tx`
  insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
  values (${a.person_id},'owner_listing_prefilter','job_search_profile.source_policy.listing_prefilter',
   ${tx.json({version:current.version,listing_prefilter:sourcePolicy.listing_prefilter??null})},
   ${tx.json({version:profile.version,listing_prefilter:plan.next,changes:plan.changes,requested_by:patch.requested_by})},
   ${patch.rationale},'confirmed',false,false)
  returning id::text,created_at
 `;
 return {changed:true,changes:plan.changes,profile,audit};
}

// ---- Application answers (person_workspace.config.application_answers) ----------
// A shallow merge of top-level keys. Credential-like keys are refused at any depth,
// and results carry values only for the keys this call changed.
export const ANSWER_LIMITS={keys:25,key:80,string:4000,value_json:8000,depth:4,items:50,sheet_json:100000};
const ANSWER_KEY=/^[a-z][a-z0-9_]{0,79}$/;
const CREDENTIAL_KEY=/password|passwd|passphrase|passcode|secret|token|credential|api_?key|private_?key|access_?key|cookie|social_security|security_(question|answer)|(^|_)(pwd|pin|otp|totp|mfa|ssn|session|auth|accounts?)(_|$)/;
export const isCredentialKey=(k:string)=>CREDENTIAL_KEY.test(k.toLowerCase().replace(/[^a-z0-9]+/g,'_'));
const SECRET_VALUE=/-----BEGIN [A-Z ]*PRIVATE KEY-----/;
function checkAnswerValue(v:any,path:string,depth:number):void {
 const L=ANSWER_LIMITS;
 if(v===null||typeof v==='boolean')return;
 if(typeof v==='number'){if(!Number.isFinite(v))fail('invalid_application_answer',{key:path});return;}
 if(typeof v==='string'){if(v.length>L.string)fail('invalid_application_answer',{key:path,max_length:L.string});if(SECRET_VALUE.test(v))fail('credential_value_not_allowed',{key:path});return;}
 if(depth>=L.depth)fail('invalid_application_answer',{key:path,max_depth:L.depth});
 if(Array.isArray(v)){if(v.length>L.items)fail('invalid_application_answer',{key:path,max_items:L.items});v.forEach((x,i)=>checkAnswerValue(x,`${path}[${i}]`,depth+1));return;}
 if(isObject(v)){
  const keys=Object.keys(v);if(keys.length>L.items)fail('invalid_application_answer',{key:path,max_items:L.items});
  for(const k of keys){
   if(!k.trim()||k.length>200)fail('invalid_application_answer',{key:path});
   if(isCredentialKey(k))fail('credential_key_not_allowed',{key:`${path}.${k.slice(0,60)}`});
   checkAnswerValue(v[k],`${path}.${k}`,depth+1);
  }
  return;
 }
 fail('invalid_application_answer',{key:path});
}
// question_bank_answers maps question-bank keys (application-questions.mjs questionKey) to interview answers.
// Unlike other keys it merges per entry (null removes one entry), so answers given over several sessions add up.
// Bank keys come from question labels, so only unmistakable secret words are refused in them.
export const QUESTION_BANK_ANSWERS='question_bank_answers';
const BANK_SECRET_KEY=/password|passwd|passphrase|passcode|secret|token|api_?key|private_?key|social_security|(^|_)ssn(_|$)/;
function checkBankAnswers(v:any) {
 const L=ANSWER_LIMITS;
 if(v===null)return;
 if(!isObject(v))fail('invalid_question_bank_answers',{action:'Pass question_bank_answers as {<bank key>: answer}; null removes one answer.'});
 const keys=Object.keys(v);
 if(!keys.length||keys.length>L.items)fail('invalid_question_bank_answers',{min_keys:1,max_keys:L.items});
 for(const k of keys){
  if(!QUESTION_KEY_RE.test(k))fail('invalid_question_bank_key',{key:k.slice(0,60),pattern:'^[a-z0-9][a-z0-9_]{0,99}$'});
  if(BANK_SECRET_KEY.test(k))fail('credential_key_not_allowed',{key:`${QUESTION_BANK_ANSWERS}.${k.slice(0,60)}`});
  const x=v[k];
  if(Array.isArray(x)?x.length>L.items||x.some((i:any)=>typeof i!=='string'||i.length>L.string):!(x===null||typeof x==='boolean'||typeof x==='string'||(typeof x==='number'&&Number.isFinite(x))))
   fail('invalid_application_answer',{key:`${QUESTION_BANK_ANSWERS}.${k.slice(0,60)}`,allowed:'string, number, boolean, string[] or null'});
  checkAnswerValue(x,`${QUESTION_BANK_ANSWERS}.${k}`,1);
 }
}
export function normalizeApplicationAnswers(a:any) {
 const L=ANSWER_LIMITS;
 if(!isObject(a.answers))fail('invalid_answers',{action:'Pass answers as an object of top-level keys; null removes a key.'});
 const keys=Object.keys(a.answers);
 if(!keys.length||keys.length>L.keys)fail('invalid_answers',{min_keys:1,max_keys:L.keys});
 for(const k of keys){
  if(!ANSWER_KEY.test(k))fail('invalid_application_answer_key',{key:k.slice(0,60),pattern:'^[a-z][a-z0-9_]{0,79}$'});
  if(isCredentialKey(k))fail('credential_key_not_allowed',{key:k});
  if(k===QUESTION_BANK_ANSWERS){checkBankAnswers(a.answers[k]);continue;}
  checkAnswerValue(a.answers[k],k,0);
  if(JSON.stringify(a.answers[k]).length>L.value_json)fail('invalid_application_answer',{key:k,max_json_length:L.value_json});
 }
 return {answers:a.answers,...normalizeAudit(a)};
}
export function planApplicationAnswers(current:any,answers:any) {
 const sheet=isObject(current)?current:{};
 const next:any={...sheet},before:any={},after:any={};
 const changed:string[]=[],removed:string[]=[],unchanged:string[]=[];
 for(const [k,v] of Object.entries(answers)){
  if(k===QUESTION_BANK_ANSWERS&&isObject(v)){
   // Per-entry merge; before/after carry only the entries this call changed.
   const had=isObject(sheet[k])?sheet[k]:{},merged:any={...had},b:any={},n:any={};
   for(const [e,x] of Object.entries(v as any)){
    if(x===null){if(Object.hasOwn(had,e)){b[e]=had[e];delete merged[e];}continue;}
    if(Object.hasOwn(had,e)&&same(had[e],x))continue;
    b[e]=Object.hasOwn(had,e)?had[e]:null;n[e]=x;merged[e]=x;
   }
   if(!Object.keys(b).length){unchanged.push(k);continue;}
   before[k]=b;after[k]=n;
   if(Object.keys(merged).length)next[k]=merged;else delete next[k];
   (Object.keys(merged).length?changed:removed).push(k);
   continue;
  }
  const had=Object.hasOwn(sheet,k);
  if(v===null){if(had){before[k]=sheet[k];delete next[k];removed.push(k);}else unchanged.push(k);continue;}
  if(had&&same(sheet[k],v)){unchanged.push(k);continue;}
  before[k]=had?sheet[k]:null;after[k]=v;next[k]=v;changed.push(k);
 }
 if(JSON.stringify(next).length>ANSWER_LIMITS.sheet_json)fail('application_answers_too_large',{max_json_length:ANSWER_LIMITS.sheet_json});
 return {next,before,after,changed,removed,unchanged};
}

export async function updateApplicationAnswers(tx:any,a:any) {
 const {answers,requested_by,rationale}=normalizeApplicationAnswers(a);
 const [ws]=await tx`select person_id,config from career.person_workspace where person_id=${a.person_id} and active for update`;
 if(!ws)error('person_workspace_inactive',403);
 const plan=planApplicationAnswers(ws.config?.application_answers,answers);
 const view={changed_keys:plan.changed,removed_keys:plan.removed,unchanged_keys:plan.unchanged,before:plan.before,after:plan.after};
 if(!plan.changed.length&&!plan.removed.length)return {person_id:a.person_id,changed:false,...view};
 const [row]=await tx`
  update career.person_workspace
  set config=jsonb_set(coalesce(config,'{}'::jsonb),'{application_answers}',${tx.json(plan.next)}::jsonb,true),updated_at=now()
  where person_id=${a.person_id} and active
  returning person_id,updated_at
 `;
 if(!row)error('person_workspace_inactive',403);
 const [audit]=await tx`
  insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
  values (${a.person_id},'owner_application_answers','person_workspace.config.application_answers',
   ${tx.json(plan.before)},${tx.json({...plan.after,_removed_keys:plan.removed,_requested_by:requested_by})},
   ${rationale},'confirmed',false,false)
  returning id::text,created_at
 `;
 return {person_id:a.person_id,changed:true,...view,updated_at:row.updated_at,audit};
}

// ---- Auto-apply policy (person_workspace.config.auto_apply) --------------------
// The owner's stored submit decision and careful-apply gates that lease_application_task reads on
// every lease. Merges into the existing object, so keys this tool does not own are kept. The
// enabled_*/disabled_* stamps record the last on/off transition; until is stored as given (an ISO
// timestamp, or null to clear it) and is not enforced by the lease. Gates are stored flat next to
// enabled (apply-gates.mjs has the specs); a gate passed as null is removed, so its default applies.
const ISO_TIMESTAMP=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
export function normalizeAutoApplyGates(g:any) {
 if(!isObject(g)||!Object.keys(g).length)fail('invalid_gates',{action:'Pass gates as an object of gate keys, each set to a value or null to reset it to its default.',allowed:APPLY_GATE_KEYS});
 const out:any={},problems:any[]=[];
 for(const [k,v] of Object.entries(g)){
  if(!(APPLY_GATE_SPECS as any)[k]){problems.push({key:k,problem:'unknown_gate'});continue;}
  if(v===null){out[k]=null;continue;}
  const problem=gateValueProblem(k,v);
  if(problem)problems.push({key:k,problem});else out[k]=v;
 }
 if(problems.length)fail('invalid_gates',{problems,allowed:APPLY_GATE_SPECS});
 return out;
}
export function normalizeAutoApply(a:any) {
 const hasEnabled=a.enabled!==undefined;
 if(hasEnabled&&typeof a.enabled!=='boolean')fail('invalid_enabled',{action:'Pass enabled=true to turn auto-apply on or enabled=false to pause it.'});
 const hasUntil=a.until!==undefined;
 let until:string|null=null;
 if(hasUntil&&a.until!==null){
  const t=typeof a.until==='string'?a.until.trim():'';
  if(!ISO_TIMESTAMP.test(t)||!Number.isFinite(Date.parse(t)))fail('invalid_until',{action:'Pass an ISO 8601 timestamp with a time zone, such as 2026-11-01T00:00:00Z, or null to clear it.'});
  until=new Date(t).toISOString();
 }
 const gates=a.gates!==undefined?normalizeAutoApplyGates(a.gates):null;
 if(!hasEnabled&&!hasUntil&&!gates)fail('auto_apply_change_required',{action:'Pass enabled, until or gates.'});
 return {enabled:hasEnabled?a.enabled as boolean:undefined,hasEnabled,hasUntil,until,gates,...normalizeAudit(a)};
}
export function planAutoApply(current:any,input:any,at:string) {
 const policy=isObject(current)?current:{};
 const previous_enabled=policy.enabled===true;
 const hasEnabled=input.hasEnabled??typeof input.enabled==='boolean';
 const transition=hasEnabled&&policy.enabled!==input.enabled;
 const untilChanged=input.hasUntil&&!same(policy.until,input.until);
 const gateChanges=Object.entries(input.gates||{}).filter(([k,v])=>v===null?policy[k]!==undefined:!same(policy[k],v));
 if(!transition&&!untilChanged&&!gateChanges.length)return {changed:false,previous_enabled,next:policy,changed_gates:[]};
 const next:any={...policy};
 if(hasEnabled)next.enabled=input.enabled;
 if(input.hasUntil)next.until=input.until;
 for(const [k,v] of gateChanges){if(v===null)delete next[k];else next[k]=v;}
 next.updated_at=at;next.updated_by=input.requested_by;
 if(transition){
  if(input.enabled){next.enabled_at=at;next.enabled_by=input.requested_by;}
  else{next.disabled_at=at;next.disabled_by=input.requested_by;next.disabled_reason=input.rationale;}
 }
 return {changed:true,previous_enabled,next,changed_gates:gateChanges.map(([k])=>k)};
}

export async function updateAutoApply(tx:any,a:any) {
 const input=normalizeAutoApply(a);
 const [ws]=await tx`select person_id,config->'auto_apply' as auto_apply,now() as now from career.person_workspace where person_id=${a.person_id} and active for update`;
 if(!ws)error('person_workspace_inactive',403);
 const plan=planAutoApply(ws.auto_apply,input,new Date(ws.now).toISOString());
 if(!plan.changed)return {person_id:a.person_id,changed:false,previous_enabled:plan.previous_enabled,auto_apply:ws.auto_apply??null,effective_gates:resolveApplyGates(ws.auto_apply).gates};
 const [row]=await tx`
  update career.person_workspace
  set config=jsonb_set(coalesce(config,'{}'::jsonb),'{auto_apply}',${tx.json(plan.next)}::jsonb,true),updated_at=now()
  where person_id=${a.person_id} and active
  returning person_id,updated_at,config->'auto_apply' as auto_apply
 `;
 if(!row)error('person_workspace_inactive',403);
 const [audit]=await tx`
  insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
  values (${a.person_id},'owner_auto_apply','person_workspace.config.auto_apply',
   ${tx.json({auto_apply:ws.auto_apply??null})},${tx.json({auto_apply:plan.next,requested_by:input.requested_by})},
   ${input.rationale},'confirmed',false,false)
  returning id::text,created_at
 `;
 return {person_id:a.person_id,changed:true,previous_enabled:plan.previous_enabled,changed_gates:plan.changed_gates,auto_apply:row.auto_apply,effective_gates:resolveApplyGates(row.auto_apply).gates,updated_at:row.updated_at,audit};
}
