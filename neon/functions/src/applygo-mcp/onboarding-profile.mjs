// Profile fields and the onboarding checkpoint for onboarding with only the ApplyGo connector (#1465).
//
// update_person_profile edits the person's own profile columns in career.person (an allow-list: name,
// email, phone, location, headline options, core narrative, career threads, work authorization, links). phone
// and location are the contact line of the person's résumés (migration 035); location is only the place shown
// there. Where to search, remote and pay preferences are search policy (playbooks/setup/search-preferences.md),
// not profile fields, and are not taken here.
// save_onboarding_checkpoint keeps the "done / now / next" onboarding progress (AGENTS.md "Onboarding") in
// career.person_workspace.config.onboarding, set with jsonb_set so the other config keys (answer sheet,
// auto-apply policy, question bank) are never touched. get_onboarding_progress reads the checkpoint back with
// live counts of the person's evidence rows and registered base résumés, so a new session can resume.
//
// The writes run inside the MCP writer transaction (service.ts), which holds the global writer lock; each one
// locks its row, writes only when something changed and leaves one change_log row when it does.

export const PERSON_PROFILE_CONTRACT='person_profile_v1';
export const ONBOARDING_CHECKPOINT_CONTRACT='onboarding_checkpoint_v1';
export const PROFILE_FIELDS=['full_name','email','phone','location','headline_options','core_narrative','career_threads','work_authorization','links'];
export const PROFILE_LINK_KEYS=['linkedin','github','website','portfolio','scholar'];
export const PROFILE_LIMITS={full_name:200,email:254,phone:40,location:120,url:500,narrative:4000,
 lists:{headline_options:{items:10,item:200},career_threads:{items:15,item:300},work_authorization:{items:10,item:200}}};
// The AGENTS.md onboarding steps, in order. `tools` names the ApplyGo tools that do each step without a database connector.
export const ONBOARDING_STEPS=[
 {step:'upload_resumes',title:'Upload résumés',tools:['register_base_resume','get_base_resumes']},
 {step:'deconstruct',title:'Deconstruct them into the career tables',tools:['save_career_evidence','get_career_evidence','update_person_profile']},
 {step:'interviews',title:'Interviews on each role and project',tools:['save_career_evidence']},
 {step:'requirements',title:'Requirements: pay, location or remote, work authorization, direction',tools:['update_hard_filters','update_listing_prefilter','update_person_profile']},
 {step:'job_types',title:'Job types: propose, then the person confirms',tools:['update_search_preferences']},
 {step:'search_setup',title:'Search setup: companies, boards, first search, schedule',tools:['resolve_company_ats','start_search_run']},
 {step:'dashboard',title:'Dashboard',tools:[]},
 {step:'apply',title:'Apply: tailored résumés, approved jobs only',tools:['update_auto_apply','update_application_answers']},
 {step:'email',title:'Optional job-search email',tools:[]}
];
export const ONBOARDING_STEP_KEYS=ONBOARDING_STEPS.map(s=>s.step);
export const ONBOARDING_STEP_STATUSES=['pending','in_progress','done','skipped'];
export const CHECKPOINT_LIMITS={note:500,next_action:500};

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const oneLine=v=>v.normalize('NFKC').replace(/\s+/g,' ').trim();
// A phone number as it is written on a résumé: digits with an optional leading +, spaces, dots, dashes,
// parentheses and an extension ("x 12" or "ext. 12"); 7 to 20 digits.
const PHONE=/^\+?[0-9(][0-9 ().\-]*(?:\s*(?:x|ext\.?)\s*[0-9]{1,6})?$/i;
const EMAIL=/^[^\s@<>()[\]",;:]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

function shortText(value,field,max){
 if(typeof value!=='string'||!oneLine(value))fail('invalid_profile_field',{field,action:'Give non-empty text.'});
 const v=oneLine(value);
 if(v.length>max)fail('profile_field_too_long',{field,max_length:max});
 return v;
}
// An https link with a real host name and no user name or password in it.
export function profileUrl(value,field){
 if(typeof value!=='string')fail('invalid_profile_url',{field,action:'Give an https:// link.'});
 const v=value.trim();
 if(!v||v.length>PROFILE_LIMITS.url)fail('invalid_profile_url',{field,max_length:PROFILE_LIMITS.url});
 let u;try{u=new URL(v);}catch{fail('invalid_profile_url',{field,action:'Give a full https:// link.'});}
 if(u.protocol!=='https:'||u.username||u.password||!u.hostname.includes('.')||/[\s\u0000-\u001f]/.test(v))fail('invalid_profile_url',{field,action:'Only https:// links to a public host name, without a user name or password.'});
 return v;
}

// Validates update_person_profile before anything is read. Returns {values, links} where links is
// {set:{key:url}, remove:[key]} (merged into the stored links; keys not named are kept).
export function normalizeProfileUpdate(a){
 const f=a.fields;
 if(!isObject(f)||!Object.keys(f).length)fail('profile_update_empty',{allowed:PROFILE_FIELDS,action:'Give at least one profile field to change.'});
 const unknown=Object.keys(f).find(k=>!PROFILE_FIELDS.includes(k));
 if(unknown)fail('unknown_profile_field',{field:unknown,allowed:PROFILE_FIELDS,action:'Where to search, remote and pay preferences are search policy (playbooks/setup/search-preferences.md), not profile fields. location here is only the place shown on the résumé contact line.'});
 const values={};let links=null;
 for(const [field,raw] of Object.entries(f)){
  if(field==='full_name'){if(raw==null)fail('profile_field_required',{field});values.full_name=shortText(raw,field,PROFILE_LIMITS.full_name);continue;}
  if(field==='email'){
   if(raw==null){values.email=null;continue;}
   const v=typeof raw==='string'?raw.trim():'';
   if(v.length>PROFILE_LIMITS.email||!EMAIL.test(v))fail('invalid_profile_email',{field,action:'Give one email address, or null to clear it.'});
   values.email=v;continue;
  }
  if(field==='phone'){
   if(raw==null){values.phone=null;continue;}
   const v=typeof raw==='string'?oneLine(raw):'';
   const digits=v.replace(/(?:x|ext\.?)\s*[0-9]+$/i,'').replace(/[^0-9]/g,'').length;
   if(!v||v.length>PROFILE_LIMITS.phone||!PHONE.test(v)||digits<7||digits>20)fail('invalid_profile_phone',{field,max_length:PROFILE_LIMITS.phone,action:'Give one phone number as it should appear on a résumé (digits, +, spaces, dashes, dots, parentheses), or null to clear it.'});
   values.phone=v;continue;
  }
  if(field==='location'){
   if(raw==null){values.location=null;continue;}
   values.location=shortText(raw,field,PROFILE_LIMITS.location);continue;
  }
  if(field==='core_narrative'){
   if(raw==null){values.core_narrative=null;continue;}
   const v=typeof raw==='string'?raw.normalize('NFKC').trim():'';
   if(!v)fail('invalid_profile_field',{field,action:'Give non-empty text, or null to clear it.'});
   if(v.length>PROFILE_LIMITS.narrative)fail('profile_field_too_long',{field,max_length:PROFILE_LIMITS.narrative});
   values.core_narrative=v;continue;
  }
  if(field==='links'){
   if(!isObject(raw)||!Object.keys(raw).length)fail('invalid_profile_links',{allowed:PROFILE_LINK_KEYS,action:'links is {key: https URL or null}; null removes that link.'});
   const bad=Object.keys(raw).find(k=>!PROFILE_LINK_KEYS.includes(k));
   if(bad)fail('unknown_profile_link',{field:`links.${bad}`,allowed:PROFILE_LINK_KEYS});
   links={set:{},remove:[]};
   for(const [k,v] of Object.entries(raw))v==null?links.remove.push(k):links.set[k]=profileUrl(v,`links.${k}`);
   continue;
  }
  // A list field replaces the stored list (the read shows the current one); null or [] clears it.
  const cap=PROFILE_LIMITS.lists[field];
  if(raw==null){values[field]=[];continue;}
  if(!Array.isArray(raw)||raw.length>cap.items)fail('invalid_profile_list',{field,max_items:cap.items});
  const out=[],seen=new Set();
  for(const item of raw){
   const v=shortText(item,field,cap.item),k=v.toLowerCase();
   if(!seen.has(k)){seen.add(k);out.push(v);}
  }
  values[field]=out;
 }
 return {values,links};
}

const sameList=(a,b)=>JSON.stringify(a||[])===JSON.stringify(b||[]);
const sortedLinks=o=>Object.fromEntries(Object.entries(o||{}).sort(([x],[y])=>x<y?-1:x>y?1:0));

// What to write on the stored person row. An unchanged value is not written.
export function planProfileUpdate(row,{values,links}){
 const patch={},changed=[];
 for(const [field,value] of Object.entries(values)){
  const same=Array.isArray(value)?sameList(row[field],value):(row[field]??null)===value;
  if(!same){patch[field]=value;changed.push(field);}
 }
 if(links){
  const stored=isObject(row.links)?row.links:{};
  const merged={...stored,...links.set};
  for(const k of links.remove)delete merged[k];
  if(JSON.stringify(sortedLinks(merged))!==JSON.stringify(sortedLinks(stored))){patch.links=merged;changed.push('links');}
 }
 return {patch,changed};
}

export function profileView(row){
 return {full_name:row.full_name,email:row.email??null,phone:row.phone??null,location:row.location??null,headline_options:row.headline_options||[],core_narrative:row.core_narrative??null,
  career_threads:row.career_threads||[],work_authorization:row.work_authorization||[],links:isObject(row.links)?row.links:{}};
}
// Profile fields still empty, for the next onboarding question.
export function profileMissing(view){
 return PROFILE_FIELDS.filter(f=>f==='links'?!Object.keys(view.links).length:Array.isArray(view[f])?!view[f].length:view[f]==null||view[f]==='');
}

// update_person_profile inside the writer transaction.
export async function updatePersonProfile(tx,a){
 const p=a.person_id,request=normalizeProfileUpdate(a);
 const [row]=await tx`select full_name,email,phone,location,work_authorization,links,headline_options,core_narrative,career_threads from career.person where id=${p} for update`;
 if(!row)fail('person_not_found',{},404);
 const {patch,changed}=planProfileUpdate(row,request);
 if(!changed.length)return {contract:PERSON_PROFILE_CONTRACT,person_id:p,action:'unchanged',changed_fields:[],profile:profileView(row),change_log_rows:0};
 const columns={...patch,...('links' in patch?{links:tx.json(patch.links)}:{}),updated_at:new Date()};
 await tx`update career.person set ${tx(columns)} where id=${p}`;
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'person',${p},'profile_updated',${`Updated profile: ${changed.join(', ')}`.slice(0,500)},${`update_person_profile ${a.request_id}`.slice(0,500)})`;
 return {contract:PERSON_PROFILE_CONTRACT,person_id:p,action:'updated',changed_fields:changed,profile:profileView({...row,...patch}),change_log_rows:1};
}

// Validates save_onboarding_checkpoint. A step's note is kept when omitted and cleared with null.
export function normalizeCheckpoint(a){
 const out={steps:[],next_action:undefined};
 if(a.steps!=null){
  if(!Array.isArray(a.steps)||a.steps.length>ONBOARDING_STEPS.length)fail('invalid_onboarding_steps',{max_items:ONBOARDING_STEPS.length});
  const seen=new Set();
  a.steps.forEach((s,index)=>{
   if(!isObject(s))fail('invalid_onboarding_step',{index,action:'Each step is {step, status, note?}.'});
   const extra=Object.keys(s).find(k=>!['step','status','note'].includes(k));
   if(extra)fail('unknown_onboarding_step_field',{index,field:extra,allowed:['step','status','note']});
   if(!ONBOARDING_STEP_KEYS.includes(s.step))fail('unknown_onboarding_step',{index,step:s.step,allowed:ONBOARDING_STEP_KEYS});
   if(seen.has(s.step))fail('duplicate_onboarding_step',{index,step:s.step});seen.add(s.step);
   if(!ONBOARDING_STEP_STATUSES.includes(s.status))fail('invalid_onboarding_status',{index,step:s.step,allowed:ONBOARDING_STEP_STATUSES});
   const item={step:s.step,status:s.status};
   if(s.note===null)item.note=null;
   else if(s.note!==undefined)item.note=shortText(s.note,`steps[${index}].note`,CHECKPOINT_LIMITS.note);
   out.steps.push(item);
  });
 }
 if(a.next_action===null)out.next_action=null;
 else if(a.next_action!==undefined)out.next_action=shortText(a.next_action,'next_action',CHECKPOINT_LIMITS.next_action);
 if(!out.steps.length&&out.next_action===undefined)fail('onboarding_checkpoint_empty',{allowed_steps:ONBOARDING_STEP_KEYS,action:'Give at least one step or next_action.'});
 return out;
}

// The stored checkpoint with the request applied. Steps not named, and any other key, are kept.
export function mergeCheckpoint(stored,request,now=new Date().toISOString()){
 const base=isObject(stored)?stored:{},steps={...(isObject(base.steps)?base.steps:{})},changed=[];
 for(const s of request.steps){
  const prev=isObject(steps[s.step])?steps[s.step]:{};
  const note=s.note===undefined?prev.note??null:s.note;
  if(prev.status===s.status&&(prev.note??null)===note)continue;
  steps[s.step]={status:s.status,note,updated_at:now};changed.push(s.step);
 }
 const next_action=request.next_action===undefined?base.next_action??null:request.next_action;
 const nextChanged=(base.next_action??null)!==next_action;
 if(!changed.length&&!nextChanged)return {checkpoint:base,changed,next_action_changed:false};
 return {checkpoint:{...base,contract:ONBOARDING_CHECKPOINT_CONTRACT,steps,next_action,updated_at:now},changed,next_action_changed:nextChanged};
}

// The "done / now / next" display (AGENTS.md). The step in progress is "now"; with none, the first pending one.
export function onboardingChecklist(checkpoint){
 const stored=isObject(checkpoint?.steps)?checkpoint.steps:{};
 const rows=ONBOARDING_STEPS.map((s,i)=>{const e=isObject(stored[s.step])?stored[s.step]:{};
  return {n:i+1,step:s.step,title:s.title,status:ONBOARDING_STEP_STATUSES.includes(e.status)?e.status:'pending',note:e.note??null,updated_at:e.updated_at??null,tools:s.tools};});
 const anyNow=rows.some(r=>r.status==='in_progress');
 let firstPending=!anyNow;
 for(const r of rows){
  r.display=r.status==='done'?'done':r.status==='skipped'?'skip':r.status==='in_progress'?'now':firstPending?'now':'next';
  if(r.status==='pending')firstPending=false;
 }
 const text=['ApplyGo onboarding',...rows.map(r=>`${r.display.padEnd(6)}${r.n}. ${r.title}${r.note?` (${r.note})`:''}`)].join('\n');
 return {steps:rows,text,complete:rows.every(r=>['done','skipped'].includes(r.status))};
}

// save_onboarding_checkpoint inside the writer transaction.
export async function saveOnboardingCheckpoint(tx,a){
 const p=a.person_id,request=normalizeCheckpoint(a);
 const [ws]=await tx`select config->'onboarding' as onboarding from career.person_workspace where person_id=${p} and active for update`;
 if(!ws)fail('person_workspace_inactive',{},403);
 const {checkpoint,changed,next_action_changed}=mergeCheckpoint(ws.onboarding,request);
 const view=onboardingChecklist(checkpoint);
 if(!changed.length&&!next_action_changed)return {contract:ONBOARDING_CHECKPOINT_CONTRACT,person_id:p,action:'unchanged',changed_steps:[],next_action:checkpoint.next_action??null,checklist:view,change_log_rows:0};
 await tx`update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{onboarding}',${tx.json(checkpoint)}::jsonb,true),updated_at=now() where person_id=${p} and active`;
 const summary=`Onboarding checkpoint: ${[...changed.map(s=>`${s} ${checkpoint.steps[s].status}`),...(next_action_changed?['next action']:[])].join(', ')}`;
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'person_workspace',${p},'onboarding_checkpoint_saved',${summary.slice(0,500)},${`save_onboarding_checkpoint ${a.request_id}`.slice(0,500)})`;
 return {contract:ONBOARDING_CHECKPOINT_CONTRACT,person_id:p,action:'updated',changed_steps:changed,next_action:checkpoint.next_action??null,checklist:view,change_log_rows:1};
}

// get_onboarding_progress: the checkpoint, the profile and live counts, read only.
export async function readOnboardingProgress(sql,a){
 const p=a.person_id;
 const [[ws],[person],[counts]]=await Promise.all([
  sql`select onboarding_status,config->'onboarding' as onboarding from career.person_workspace where person_id=${p}`,
  sql`select full_name,email,phone,location,work_authorization,links,headline_options,core_narrative,career_threads,updated_at from career.person where id=${p}`,
  sql`select
   (select count(*)::int from career.source where person_id=${p} and source_type='resume') as base_resumes,
   (select count(*)::int from career.education where person_id=${p}) as education,
   (select count(*)::int from career.experience where person_id=${p}) as experience,
   (select count(*)::int from career.project where person_id=${p}) as project,
   (select count(*)::int from career.publication where person_id=${p}) as publication,
   (select count(*)::int from career.skill where person_id=${p}) as skill,
   (select count(*)::int from career.claim where person_id=${p}) as claim,
   (select count(*)::int from career.claim where person_id=${p} and resume_safe) as resume_safe_claims,
   (select count(*)::int from career.metric where person_id=${p}) as metric,
   (select count(*)::int from career.interview_story where person_id=${p}) as interview_story,
   (select count(*)::int from career.fact_issue where person_id=${p}) as fact_issue,
   (select count(*)::int from career.fact_issue where person_id=${p} and status='open') as open_fact_issues,
   (select max(version)::int from career.job_search_profile where person_id=${p} and active) as search_profile_version`
 ]);
 const checkpoint=isObject(ws?.onboarding)?ws.onboarding:null;
 const profile=person?profileView(person):null;
 const {search_profile_version,...rest}=counts||{};
 return {contract:ONBOARDING_CHECKPOINT_CONTRACT,person_id:p,onboarding_status:ws?.onboarding_status??null,
  checkpoint:checkpoint?{next_action:checkpoint.next_action??null,updated_at:checkpoint.updated_at??null}:null,
  checklist:onboardingChecklist(checkpoint),counts:rest,search_profile_version:search_profile_version??null,
  profile,profile_missing:profile?profileMissing(profile):PROFILE_FIELDS};
}
