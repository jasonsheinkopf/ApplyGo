// A person's screening rules and discovery filters: get_screening_rules and update_screening_rules.
//
// Both live on the person's active career.job_search_profile row, so they are versioned with it:
//   screening_rules            the ordered screening pack (column added by neon/migrations/034); {} = none
//   source_policy.discovery    the discovery filters startup-leads.mjs reads; absent = none
// Every change bumps job_search_profile.version, keeps the previous value in career.strategy_change
// (change_category owner_screening_rules / owner_discovery_filters) and leaves one career.change_log row.
//
// The pack is validated here with compilePolicy, the same function the operator screening engine
// (scripts/operator/screen-rules.mjs) runs, so a pack the server stores is one the engine can run.
// The server only compiles the patterns; it never runs them against jobs.
//
// Pack (schema_version 1):
// {schema_version: 1, label?, preferred_days?: number, flags?,
//  tags?: [{field: 'title'|'location'|'company'|'desc', pattern, flags?, text}],
//  rules: [Rule, ...]}                 // evaluated in order; the first rule that fires decides
// Rule is a pattern rule or a builtin:
//  pattern rule: {id, action: 'hard_filter'|'light_screen'|'review', reason?, tag?,
//                 when: Condition | [Condition, ...]}            // any listed condition
//  Condition:    {title_any?, title_all?, title_none?, desc_any?, desc_none?, location_any?, location_none?,
//                 company_any?}  each a regex string or a list of regex strings
//                 (`_all` needs every pattern, `_any` at least one, `_none` none of them).
//  builtin:      {id, builtin: 'freshness', max_age_days, reason}
//                {id, builtin: 'geography', allow, wide, non_us, us?, split?, wide_none?, reason}
//                {id, builtin: 'experience_years', min_years, max_years?, pattern?, soft_context?, soft_window?, action?, reason}
// A pack-level `default` ({action, reason}) decides items no rule matched; without one they go to review.
// scripts/operator/screen-rules.mjs documents what each builtin does.
//
// Discovery filters: {text_any: [regex...], location_any?, exclude_any?, exclude_company_any?,
//  getro_networks?: [network id...], getro_queries?: [term...]} (patterns are case-insensitive).

export const SCREENING_CONTRACT='screening_rules_v1';
export const SCREENING_LIMITS={pack_json:200000,rules:500,filters_json:50000,patterns:200,pattern_length:2000,getro_items:50,getro_item:120};
export const DISCOVERY_LISTS=['text_any','location_any','exclude_any','exclude_company_any'];
export const DISCOVERY_KEYS=[...DISCOVERY_LISTS,'getro_networks','getro_queries'];

const fail=(message,details,status=400)=>{throw Object.assign(new Error(message),{status,...(details?{details}:{})});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const canonicalJson=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?`[${x.map(canonicalJson).join(',')}]`:`{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(',')}}`;

// ---- The pack validator (shared with scripts/operator/screen-rules.mjs) ----------------------------
export const ACTIONS=new Set(['hard_filter','light_screen','review']);
const BUILTINS=new Set(['freshness','geography','experience_years']);
const COND_KEYS=['title_any','title_all','title_none','desc_any','desc_none','location_any','location_none','company_any'];

// A pattern is a regex string (rule flags apply) or {pattern, flags} for its own flags.
const compileOne=(src,flags,path)=>{
 if(src&&typeof src==='object'){flags=src.flags??flags;src=src.pattern;}
 if(typeof src!=='string'||!src)throw new Error(`${path}: pattern must be a non-empty string`);
 try{return new RegExp(src,flags);}catch(e){throw new Error(`${path}: invalid pattern (${e.message})`);}
};
const compileList=(v,flags,path)=>(Array.isArray(v)?v:[v]).map((s,i)=>compileOne(s,flags,`${path}[${i}]`));

function compileCondition(c,flags,path){
 if(!c||typeof c!=='object')throw new Error(`${path}: condition must be an object`);
 const unknown=Object.keys(c).filter(k=>!COND_KEYS.includes(k));
 if(unknown.length)throw new Error(`${path}: unknown condition keys ${unknown.join(',')}`);
 const out={};
 for(const k of COND_KEYS)if(c[k]!=null)out[k]=compileList(c[k],flags,`${path}.${k}`);
 if(!Object.keys(out).length)throw new Error(`${path}: empty condition`);
 return out;
}

// Raw pack -> compiled policy. Throws an Error naming the first problem (path and reason).
export function compilePolicy(pack){
 if(!pack||pack.schema_version!==1)throw new Error('policy: schema_version must be 1');
 if(!Array.isArray(pack.rules)||!pack.rules.length)throw new Error('policy: rules must be a non-empty array');
 const flags=pack.flags??'i';
 const ids=new Set();
 const rules=pack.rules.map((r,i)=>{
  const path=`rules[${i}]${r?.id?`(${r.id})`:''}`;
  if(!r?.id)throw new Error(`${path}: id is required`);
  if(ids.has(r.id))throw new Error(`${path}: duplicate id`);ids.add(r.id);
  const f=r.flags??flags;
  if(r.builtin){
   if(!BUILTINS.has(r.builtin))throw new Error(`${path}: unknown builtin ${r.builtin}`);
   const b={...r};
   if(r.builtin==='freshness'){if(!(r.max_age_days>0))throw new Error(`${path}: max_age_days must be positive`);}
   if(r.builtin==='geography'){
    b.allow=compileList(r.allow,f,`${path}.allow`);b.wide=compileOne(r.wide,r.wide_flags??'',`${path}.wide`);
    b.non_us=compileOne(r.non_us,r.non_us_flags??'',`${path}.non_us`);
    b.us=compileOne(r.us??'United States|\\bUSA?\\b|U\\.S\\.',r.us_flags??'',`${path}.us`);
    b.split=r.split?compileOne(r.split,r.split_flags??'',`${path}.split`):null;
    b.wide_none=r.wide_none?compileOne(r.wide_none,r.wide_none_flags??'',`${path}.wide_none`):null;
   }
   if(r.builtin==='experience_years'){
    if(!(Number.isInteger(r.min_years)&&r.min_years>0))throw new Error(`${path}: min_years must be a positive integer`);
    b.soft_context=compileOne(r.soft_context??'preferred|nice to have|bonus',f,`${path}.soft_context`);
    b.pattern=r.pattern?compileOne(r.pattern,'gi',`${path}.pattern`):null;
    if(b.pattern&&!b.pattern.global)b.pattern=new RegExp(b.pattern.source,b.pattern.flags+'g');
    b.soft_window=r.soft_window??[250,40];
    b.action=r.action??'hard_filter';
   }
   if(!r.reason)throw new Error(`${path}: reason is required`);
   if(b.action&&!ACTIONS.has(b.action))throw new Error(`${path}: invalid action`);
   return b;
  }
  if(!ACTIONS.has(r.action))throw new Error(`${path}: action must be hard_filter, light_screen or review`);
  if(r.action!=='review'&&!r.reason)throw new Error(`${path}: reason is required for a rejection`);
  const when=(Array.isArray(r.when)?r.when:[r.when]).map((c,j)=>compileCondition(c,f,`${path}.when[${j}]`));
  return {...r,when};
 });
 const tags=(pack.tags||[]).map((t,i)=>({field:t.field||'location',re:compileOne(t.pattern,t.flags??flags,`tags[${i}]`),text:t.text}));
 if(pack.default&&!ACTIONS.has(pack.default.action))throw new Error('policy: default.action is invalid');
 return {label:pack.label||null,preferred_days:pack.preferred_days??null,rules,tags,default:pack.default||null};
}

// The policy used when a person has no stored pack: no rule fires, so every job goes to review.
export const EMPTY_POLICY=Object.freeze({label:null,preferred_days:null,rules:[],tags:[],default:null});

// ---- Discovery filters (shared with scripts/operator/startup-leads.mjs) ----------------------------
// Raw filters -> {text_any, location_any, exclude_any, exclude_company_any} as RegExp lists (case-insensitive).
export function compileDiscoveryFilters(raw){
 const list=k=>{const v=raw?.[k]??[];if(!Array.isArray(v)||!v.every(x=>typeof x==='string'&&x))throw new Error(`filters_invalid: ${k} must be a list of regular expressions`);
  return v.map((x,i)=>{try{return new RegExp(x,'i');}catch(e){throw new Error(`filters_invalid: ${k}[${i}] is not a valid pattern (${e.message})`);}});};
 const f=Object.fromEntries(DISCOVERY_LISTS.map(k=>[k,list(k)]));
 if(!f.text_any.length)throw new Error('filters_invalid: text_any needs at least one pattern');
 return f;
}

// ---- update_screening_rules --------------------------------------------------------------------
function checkPack(pack){
 if(!isObject(pack))fail('invalid_screening_rules',{action:'Pass the pack as a JSON object, or null to remove the stored pack.'});
 if(JSON.stringify(pack).length>SCREENING_LIMITS.pack_json)fail('invalid_screening_rules',{max_json_length:SCREENING_LIMITS.pack_json});
 if(Array.isArray(pack.rules)&&pack.rules.length>SCREENING_LIMITS.rules)fail('invalid_screening_rules',{max_rules:SCREENING_LIMITS.rules});
 try{compilePolicy(pack);}catch(e){fail('invalid_screening_rules',{problem:String(e.message).slice(0,300),action:'Fix the named rule or pattern and send the whole pack again.'});}
 return pack;
}
function checkFilters(filters){
 if(!isObject(filters))fail('invalid_discovery_filters',{action:'Pass the filters as a JSON object, or null to remove the stored filters.'});
 const unknown=Object.keys(filters).filter(k=>!DISCOVERY_KEYS.includes(k));
 if(unknown.length)fail('invalid_discovery_filters',{unknown_keys:unknown.map(k=>k.slice(0,40)),allowed:DISCOVERY_KEYS});
 if(JSON.stringify(filters).length>SCREENING_LIMITS.filters_json)fail('invalid_discovery_filters',{max_json_length:SCREENING_LIMITS.filters_json});
 for(const k of DISCOVERY_LISTS){
  const v=filters[k];
  if(v==null)continue;
  if(!Array.isArray(v)||v.length>SCREENING_LIMITS.patterns||v.some(p=>typeof p!=='string'||p.length>SCREENING_LIMITS.pattern_length))
   fail('invalid_discovery_filters',{field:k,max_items:SCREENING_LIMITS.patterns,max_length:SCREENING_LIMITS.pattern_length});
 }
 for(const k of ['getro_networks','getro_queries']){
  const v=filters[k];
  if(v==null)continue;
  if(!Array.isArray(v)||v.length>SCREENING_LIMITS.getro_items||v.some(x=>typeof x!=='string'||!x.trim()||x.length>SCREENING_LIMITS.getro_item))
   fail('invalid_discovery_filters',{field:k,max_items:SCREENING_LIMITS.getro_items,max_length:SCREENING_LIMITS.getro_item});
 }
 try{compileDiscoveryFilters(filters);}catch(e){fail('invalid_discovery_filters',{problem:String(e.message).slice(0,300)});}
 return filters;
}

// Validates update_screening_rules. Each given value replaces the stored one whole; null removes it.
export function normalizeScreeningUpdate(a){
 const has=k=>a[k]!==undefined;
 if(!has('screening_rules')&&!has('discovery_filters'))fail('screening_change_required',{allowed:['screening_rules','discovery_filters']});
 const requested_by=typeof a.requested_by==='string'?a.requested_by.trim():'';
 const rationale=typeof a.rationale==='string'?a.rationale.trim():'';
 if(!requested_by||!rationale||requested_by.length>200||rationale.length>1000)fail('owner_change_audit_required');
 const out={requested_by,rationale};
 if(has('screening_rules'))out.screening_rules=a.screening_rules===null?null:checkPack(a.screening_rules);
 if(has('discovery_filters'))out.discovery_filters=a.discovery_filters===null?null:checkFilters(a.discovery_filters);
 return out;
}

const storedPack=v=>isObject(v)&&Object.keys(v).length?v:null;
const storedFilters=v=>isObject(v)&&Object.keys(v).length?v:null;

// What changes on the stored row. A value equal to the stored one (same JSON, any key order) is not written.
export function planScreeningUpdate(row,request){
 const before={screening_rules:storedPack(row?.screening_rules),discovery_filters:storedFilters(row?.source_policy?.discovery)};
 const changed=[];
 for(const k of ['screening_rules','discovery_filters'])if(k in request&&canonicalJson(request[k])!==canonicalJson(before[k]))changed.push(k);
 const sourcePolicy=isObject(row?.source_policy)?{...row.source_policy}:{};
 if(changed.includes('discovery_filters')){if(request.discovery_filters)sourcePolicy.discovery=request.discovery_filters;else delete sourcePolicy.discovery;}
 const rules=changed.includes('screening_rules')?(request.screening_rules||{}):(isObject(row?.screening_rules)?row.screening_rules:{});
 return {before,changed,screening_rules:rules,source_policy:sourcePolicy};
}

// What a reader is told about the stored values, without repeating them.
export function screeningSummary(pack,filters){
 return {
  screening_rules:pack?{label:pack.label??null,rule_count:Array.isArray(pack.rules)?pack.rules.length:0,tag_count:Array.isArray(pack.tags)?pack.tags.length:0,default_action:pack.default?.action??null}:null,
  discovery_filters:filters?Object.fromEntries(DISCOVERY_KEYS.filter(k=>Array.isArray(filters[k])).map(k=>[k,filters[k].length])):null,
 };
}
export function screeningNotes(pack,filters){
 const notes=[];
 if(!pack)notes.push('No screening rules are stored: nothing is screened out automatically and every saved job goes to review. Save a pack with update_screening_rules.');
 if(!filters)notes.push('No discovery filters are stored: startup-leads.mjs needs them (or --filters <file>). Save them with update_screening_rules discovery_filters.');
 return notes;
}

// A missing column means migration 034 is not applied yet: say so instead of a bare database error.
async function guarded(run){
 try{return await run();}
 catch(e){
  if(e?.code==='42703')fail('screening_rules_unavailable',{action:'Apply neon/migrations/034_screening_rules_in_database.sql to this database, then retry.'},409);
  throw e;
 }
}

// get_screening_rules: the stored pack and discovery filters (each null when none) with the profile version.
export async function readScreeningRules(sql,a){
 const p=a.person_id;
 const [row]=await guarded(()=>sql`select version,screening_rules,source_policy->'discovery' as discovery_filters,updated_at from career.job_search_profile where person_id=${p} and active order by version desc limit 1`);
 const pack=storedPack(row?.screening_rules),filters=storedFilters(row?.discovery_filters);
 return {contract:SCREENING_CONTRACT,person_id:p,version:row?.version??null,updated_at:row?.updated_at?new Date(row.updated_at).toISOString():null,
  screening_rules:pack,discovery_filters:filters,summary:screeningSummary(pack,filters),notes:screeningNotes(pack,filters)};
}

// update_screening_rules inside the writer transaction.
export async function updateScreeningRules(tx,a){
 const p=a.person_id,request=normalizeScreeningUpdate(a);
 const [row]=await guarded(()=>tx`select version,screening_rules,source_policy from career.job_search_profile where person_id=${p} and active for update`);
 if(!row)fail('search_profile_not_found',{action:'Create the person\'s search profile first (playbooks/setup/search-preferences.md).'},404);
 const plan=planScreeningUpdate(row,request);
 const after={screening_rules:'screening_rules' in request?request.screening_rules:plan.before.screening_rules,discovery_filters:'discovery_filters' in request?request.discovery_filters:plan.before.discovery_filters};
 if(!plan.changed.length)return {contract:SCREENING_CONTRACT,person_id:p,action:'unchanged',changed:[],version:row.version,summary:screeningSummary(after.screening_rules,after.discovery_filters),change_log_rows:0};
 const [profile]=await tx`update career.job_search_profile set version=version+1,screening_rules=${tx.json(plan.screening_rules)},source_policy=${tx.json(plan.source_policy)},updated_at=now()
  where person_id=${p} and active returning version,updated_at`;
 if(!profile)fail('search_profile_not_found',null,404);
 const audits=[];
 for(const k of plan.changed){
  const category=k==='screening_rules'?'owner_screening_rules':'owner_discovery_filters';
  const target=k==='screening_rules'?'job_search_profile.screening_rules':'job_search_profile.source_policy.discovery';
  const [audit]=await tx`insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
   values (${p},${category},${target},${tx.json({version:row.version,[k]:plan.before[k]})},${tx.json({version:profile.version,[k]:request[k],requested_by:request.requested_by})},${request.rationale},'confirmed',false,false)
   returning id::text,created_at`;
  audits.push(audit);
  const s=screeningSummary(k==='screening_rules'?request[k]:null,k==='discovery_filters'?request[k]:null)[k];
  const what=request[k]==null?`Removed ${k.replace('_',' ')}`:k==='screening_rules'?`Saved screening rules (${s.rule_count} rules)`:`Saved discovery filters (${Object.entries(s).map(([x,n])=>`${x} ${n}`).join(', ')})`;
  await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
   values(${p},'job_search_profile',${p},${`${k}_updated`},${`${what}; profile version ${profile.version}`.slice(0,500)},${`update_screening_rules ${a.request_id||''}`.trim().slice(0,500)})`;
 }
 return {contract:SCREENING_CONTRACT,person_id:p,action:'updated',changed:plan.changed,version:profile.version,
  summary:screeningSummary(after.screening_rules,after.discovery_filters),audit:audits,change_log_rows:plan.changed.length};
}
