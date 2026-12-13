// Career evidence writes for onboarding (#1465): save_career_evidence lets an assistant that has only the
// ApplyGo connector (ChatGPT or Claude, with no database connector) persist what it learns from résumés and
// interviews into the career tables (docs/database/identity-evidence.md, playbooks/setup/evidence-capture.md).
//
// The pure parts (request normalization, duplicate matching, merge planning) are exported for tests.
// saveCareerEvidence runs them inside the MCP writer transaction (service.ts), which already holds the global
// writer lock, so "look for a match, then insert" cannot race another writer. Every row is read and written
// with the authorized person_id; an id of another person's row is reported as not found and nothing is written.

export const CAREER_EVIDENCE_CONTRACT='career_evidence_v1';
export const EVIDENCE_LIMITS={records:25,json:60000,short:300,text:4000,statement:1000,list_items:30,list_item:200,steps:12,step:1000,skills_per_claim:15,ref:40};
export const EVIDENCE_CONFIDENCE=['verified','supported','estimated','uncertain'];
export const EVIDENCE_STRENGTHS=['direct','strong','contextual'];
export const EVIDENCE_SOURCE_TYPES=['resume','interview','conversation','linkedin','document','other'];
export const FACT_ISSUE_STATUSES=['open','resolved'];
// Only these confidence levels may back a résumé-safe claim (playbooks/setup/evidence-capture.md).
export const RESUME_SAFE_CONFIDENCE=['verified','supported'];

// Field types: s short text, t long text, st claim statement, d date, l list, steps long list, b boolean,
// n number, c confidence, fs fact-issue status. `match` lists the duplicate key: eq fields must be equal
// after normalization; compat fields must be equal or missing on one side.
export const EVIDENCE_KINDS={
 education:{table:'education',prefix:'edu',required:['institution'],fields:{institution:'s',degree:'s',field:'s',specialization:'s',start_date:'d',end_date:'d',honors:'l',confidence:'c'},match:[['institution','eq'],['degree','compat'],['field','compat']]},
 experience:{table:'experience',prefix:'exp',required:['organization','title'],fields:{organization:'s',title:'s',alternate_titles:'l',start_date:'d',end_date:'d',is_current:'b',domain:'s',summary:'t',confidence:'c'},match:[['organization','eq'],['title','eq'],['start_date','compat']]},
 project:{table:'project',prefix:'proj',required:['name'],fields:{name:'s',categories:'l',status:'s',summary:'t',confidence:'c'},match:[['name','eq']]},
 publication:{table:'publication',prefix:'pub',required:['title'],fields:{title:'s',venue:'s',role:'s',topic:'s',authors:'l',confidence:'c'},match:[['title','eq']]},
 skill:{table:'skill',numeric:true,required:['name'],fields:{name:'s',category:'s',skill_type:'s',confidence:'c',notes:'t',aliases:'l'},match:[['name','eq']]},
 claim:{table:'claim',prefix:'claim',required:['statement'],fields:{statement:'st',claim_type:'s',confidence:'c',resume_safe:'b',source_note:'t'},links:['experience','project','education','publication'],match:[['statement','eq']]},
 metric:{table:'metric',numeric:true,required:['name'],fields:{name:'s',value_numeric:'n',value_text:'s',unit:'s',timeframe:'s',confidence:'c',interpretation:'t'},links:['claim','experience','project'],match:[['name','eq'],['timeframe','compat'],['claim_id','compat'],['experience_id','compat'],['project_id','compat']]},
 interview_story:{table:'interview_story',prefix:'story',required:['title'],fields:{title:'s',situation:'t',task:'t',actions:'steps',result:'t',keywords:'l'},match:[['title','eq']]},
 fact_issue:{table:'fact_issue',numeric:true,required:['topic','detail'],fields:{topic:'s',detail:'t',status:'fs',resolved_value:'t'},match:[['topic','eq'],['detail','eq']]}
};
const RAW_DATA_KINDS=['education','experience','project','publication','interview_story'];
const UPDATED_AT_KINDS=['education','experience','project','publication','claim','fact_issue'];
const LIST_TYPES=['l','steps'];
const DATE_RE=/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const REF_RE=/^[a-z0-9][a-z0-9_-]{0,39}$/;
const TEXT_ID_RE=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const clean=v=>v.normalize('NFKC').replace(/\s+/g,' ').trim();
// The duplicate key form of a text: case, spacing and trailing punctuation do not matter.
export const evidenceKey=v=>v==null?'':clean(String(v)).toLowerCase().replace(/[\s.;,!]+$/,'');

function scalar(type,value,where){
 const max={s:EVIDENCE_LIMITS.short,t:EVIDENCE_LIMITS.text,st:EVIDENCE_LIMITS.statement}[type];
 if(max){
  if(typeof value!=='string'||!clean(value))fail('invalid_evidence_field',{...where,action:'Give non-empty text.'});
  const v=type==='s'?clean(value):value.normalize('NFKC').trim();
  if(v.length>max)fail('evidence_field_too_long',{...where,max_length:max});
  return v;
 }
 if(type==='d'){if(typeof value!=='string'||!DATE_RE.test(value.trim()))fail('invalid_evidence_date',{...where,action:'Use YYYY, YYYY-MM or YYYY-MM-DD; mark a current role with is_current=true.'});return value.trim();}
 if(type==='b'){if(typeof value!=='boolean')fail('invalid_evidence_field',{...where,action:'Use true or false.'});return value;}
 if(type==='n'){if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>1e15)fail('invalid_evidence_field',{...where,action:'Give a finite number; put ranges or words in value_text.'});return value;}
 if(type==='c'){if(!EVIDENCE_CONFIDENCE.includes(value))fail('invalid_evidence_confidence',{...where,allowed:EVIDENCE_CONFIDENCE});return value;}
 if(type==='fs'){if(!FACT_ISSUE_STATUSES.includes(value))fail('invalid_fact_issue_status',{...where,allowed:FACT_ISSUE_STATUSES});return value;}
 const [items,max2]=type==='steps'?[EVIDENCE_LIMITS.steps,EVIDENCE_LIMITS.step]:[EVIDENCE_LIMITS.list_items,EVIDENCE_LIMITS.list_item];
 if(!Array.isArray(value)||value.length>items)fail('invalid_evidence_list',{...where,max_items:items});
 return mergeList([],value.map(x=>{
  if(typeof x!=='string'||!clean(x))fail('invalid_evidence_list',{...where,action:'List items are non-empty text.'});
  const v=clean(x);if(v.length>max2)fail('evidence_field_too_long',{...where,max_length:max2});return v;
 }));
}
// Union of two lists, first spelling kept, case-insensitive.
export function mergeList(a,b){
 const out=[...(a||[])],seen=new Set(out.map(evidenceKey));
 for(const x of b||[]){const k=evidenceKey(x);if(k&&!seen.has(k)){seen.add(k);out.push(x);}}
 return out;
}

function recordId(spec,value,where){
 const ok=spec.numeric?typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)||Number.isSafeInteger(value)&&value>0:typeof value==='string'&&TEXT_ID_RE.test(value);
 if(!ok)fail('invalid_evidence_id',{...where,action:'Pass the id exactly as get_career_evidence returned it, or omit it to match or create.'});
 return String(value);
}

// Validates a whole save_career_evidence request before anything is read or written.
export function normalizeEvidenceRequest(a){
 if(!Array.isArray(a.records)||!a.records.length||a.records.length>EVIDENCE_LIMITS.records)fail('invalid_records',{min_items:1,max_items:EVIDENCE_LIMITS.records,action:'Send 1-25 records per call; split a large résumé into several calls.'});
 if(JSON.stringify(a.records).length>EVIDENCE_LIMITS.json)fail('career_evidence_too_large',{max_json_chars:EVIDENCE_LIMITS.json,action:'Send fewer records per call.'},413);
 let source=null;
 if(a.source!=null){
  if(!isObject(a.source))fail('invalid_evidence_source',{action:'source is {name, source_type, locator?}.'});
  const extra=Object.keys(a.source).filter(k=>!['name','source_type','locator'].includes(k));
  if(extra.length)fail('unknown_evidence_field',{field:`source.${extra[0]}`});
  if(!EVIDENCE_SOURCE_TYPES.includes(a.source.source_type))fail('invalid_evidence_source_type',{allowed:EVIDENCE_SOURCE_TYPES});
  source={name:scalar('s',a.source.name,{field:'source.name'}),source_type:a.source.source_type,locator:a.source.locator==null?null:scalar('s',a.source.locator,{field:'source.locator'})};
 }
 const refs=new Map();
 const records=a.records.map((raw,index)=>{
  if(!isObject(raw))fail('invalid_evidence_record',{index});
  const spec=EVIDENCE_KINDS[raw.kind];
  if(!spec)fail('invalid_evidence_kind',{index,allowed:Object.keys(EVIDENCE_KINDS)});
  const linkKeys=(spec.links||[]).flatMap(l=>[`${l}_id`,`${l}_ref`]);
  const allowed=['kind','id','ref',...Object.keys(spec.fields),...linkKeys,...(raw.kind==='claim'?['skills']:[])];
  const unknown=Object.keys(raw).find(k=>!allowed.includes(k));
  if(unknown)fail('unknown_evidence_field',{index,kind:raw.kind,field:unknown,allowed});
  const r={index,kind:raw.kind,id:null,ref:null,values:{},links:{},skills:[]};
  if(raw.id!=null)r.id=recordId(spec,raw.id,{index,field:'id'});
  if(raw.ref!=null){
   if(typeof raw.ref!=='string'||!REF_RE.test(raw.ref))fail('invalid_evidence_ref',{index,action:'ref is a short lowercase label (a-z, 0-9, _ or -, at most 40) that later records in this call can point to.'});
   if(refs.has(raw.ref))fail('duplicate_evidence_ref',{index,ref:raw.ref});
   refs.set(raw.ref,raw.kind);r.ref=raw.ref;
  }
  for(const [field,type] of Object.entries(spec.fields))if(raw[field]!=null)r.values[field]=scalar(type,raw[field],{index,field});
  if(!r.id)for(const field of spec.required)if(r.values[field]==null)fail('evidence_field_required',{index,kind:raw.kind,field});
  if(raw.kind==='metric'&&!r.id&&r.values.value_numeric==null&&r.values.value_text==null)fail('evidence_field_required',{index,kind:'metric',field:'value_numeric',action:'Give value_numeric or value_text.'});
  for(const l of spec.links||[]){
   const id=raw[`${l}_id`],ref=raw[`${l}_ref`];
   if(id!=null&&ref!=null)fail('evidence_link_ambiguous',{index,field:l,action:`Give ${l}_id or ${l}_ref, not both.`});
   if(id!=null)r.links[l]={id:recordId(EVIDENCE_KINDS[l],id,{index,field:`${l}_id`})};
   if(ref!=null){
    if(refs.get(ref)!==l||ref===r.ref)fail('evidence_ref_not_found',{index,field:`${l}_ref`,action:`${l}_ref must name the ref of an earlier ${l} record in this call.`});
    r.links[l]={ref};
   }
  }
  if(raw.skills!=null){
   if(!Array.isArray(raw.skills)||raw.skills.length>EVIDENCE_LIMITS.skills_per_claim)fail('invalid_claim_skills',{index,max_items:EVIDENCE_LIMITS.skills_per_claim});
   const seen=new Set();
   for(const s of raw.skills){
    const item=typeof s==='string'?{name:s}:s;
    if(!isObject(item)||Object.keys(item).some(k=>!['name','evidence_strength','notes'].includes(k)))fail('invalid_claim_skills',{index,action:'Each skill is a name or {name, evidence_strength?, notes?}.'});
    const name=scalar('s',item.name,{index,field:'skills.name'}),key=evidenceKey(name);
    if(item.evidence_strength!=null&&!EVIDENCE_STRENGTHS.includes(item.evidence_strength))fail('invalid_evidence_strength',{index,allowed:EVIDENCE_STRENGTHS});
    if(seen.has(key))continue;seen.add(key);
    r.skills.push({name,evidence_strength:item.evidence_strength||'direct',notes:item.notes==null?null:scalar('t',item.notes,{index,field:'skills.notes'})});
   }
  }
  if(r.id&&!Object.keys(r.values).length&&!Object.keys(r.links).length&&!r.skills.length)fail('evidence_update_empty',{index,action:'Give at least one field to change.'});
  return r;
 });
 return {records,source};
}

// Existing rows of one kind that are the same fact as `values` (duplicate check). Skills also match on aliases.
export function findDuplicates(kind,values,rows){
 const spec=EVIDENCE_KINDS[kind];
 return rows.filter(row=>{
  if(kind==='skill'){
   const names=new Set([evidenceKey(row.name),...(row.aliases||[]).map(evidenceKey)]);
   return [values.name,...(values.aliases||[])].some(n=>n!=null&&names.has(evidenceKey(n)));
  }
  return spec.match.every(([field,mode])=>{
   const a=evidenceKey(values[field]),b=evidenceKey(row[field]);
   return mode==='eq'?a!==''&&a===b:a===''||b===''||a===b;
  });
 });
}

// What to change on `row` so it also holds `values`. Lists are merged; a field that identified the match keeps
// its stored spelling unless the row was named by id (an explicit correction).
export function planEvidenceUpdate(kind,row,values,{explicit=false}={}){
 const spec=EVIDENCE_KINDS[kind],patch={},changed=[],warnings=[];
 const keep=explicit?[]:spec.match.filter(([,m])=>m==='eq').map(([f])=>f);
 for(const [field,value] of Object.entries(values)){
  if(field==='aliases')continue;
  if(keep.includes(field)||kind==='skill'&&field==='name'&&!explicit)continue;
  const column=kind==='skill'&&field==='name'?'canonical_name':field;
  if(LIST_TYPES.includes(spec.fields[field])){
   const cap=spec.fields[field]==='steps'?EVIDENCE_LIMITS.steps:EVIDENCE_LIMITS.list_items;
   let merged=mergeList(row[field]||[],value);
   if(merged.length>cap){warnings.push({field,dropped:merged.length-cap});merged=merged.slice(0,cap);}
   if(merged.length!==(row[field]||[]).length){patch[column]=merged;changed.push(field);}
   continue;
  }
  if(row[field]!==value&&!(field==='value_numeric'&&row[field]!=null&&Number(row[field])===value)){patch[column]=value;changed.push(field);}
 }
 if(kind==='skill'&&patch.canonical_name)patch.normalized_name=evidenceKey(patch.canonical_name);
 return {patch,changed,warnings};
}

// The column values for a new row of `kind` (person_id and id are added by the caller).
export function newEvidenceRow(kind,values){
 const row={};
 for(const [field,value] of Object.entries(values)){
  if(field==='aliases')continue;
  if(kind==='skill'&&field==='name'){row.canonical_name=value;row.normalized_name=evidenceKey(value);continue;}
  row[field]=value;
 }
 if(kind==='claim'&&row.resume_safe==null)row.resume_safe=false;
 if(kind==='fact_issue'&&row.status==null)row.status='open';
 return row;
}

// Résumé safety (playbooks/setup/evidence-capture.md): only a verified or supported claim may be résumé-safe.
export function resumeSafeRefusal(index,claim){
 if(claim.resume_safe===true&&!RESUME_SAFE_CONFIDENCE.includes(claim.confidence||'supported'))
  fail('resume_safe_requires_support',{index,confidence:claim.confidence,action:'Mark the claim resume_safe only when its confidence is verified or supported; otherwise leave resume_safe false.'});
}

// Existing rows of the person, per kind, with the column names the matcher uses.
const LOADERS={
 education:(tx,p)=>tx`select id::text as id,institution,degree,field,specialization,start_date,end_date,honors,confidence from career.education where person_id=${p} order by created_at,id`,
 experience:(tx,p)=>tx`select id::text as id,organization,title,alternate_titles,start_date,end_date,is_current,domain,summary,confidence from career.experience where person_id=${p} order by created_at,id`,
 project:(tx,p)=>tx`select id::text as id,name,categories,status,summary,confidence from career.project where person_id=${p} order by created_at,id`,
 publication:(tx,p)=>tx`select id::text as id,title,venue,role,topic,authors,confidence from career.publication where person_id=${p} order by created_at,id`,
 skill:(tx,p)=>tx`select s.id::text as id,s.canonical_name as name,s.category,s.skill_type,s.confidence,s.notes,coalesce(array_agg(a.alias order by a.id) filter (where a.id is not null),'{}') as aliases
  from career.skill s left join career.skill_alias a on a.skill_id=s.id where s.person_id=${p} group by s.id order by s.id`,
 claim:(tx,p)=>tx`select id::text as id,statement,claim_type,confidence,resume_safe,source_note,experience_id,project_id,education_id,publication_id from career.claim where person_id=${p} order by created_at,id`,
 metric:(tx,p)=>tx`select id::text as id,name,value_numeric,value_text,unit,timeframe,confidence,interpretation,claim_id,experience_id,project_id from career.metric where person_id=${p} order by id`,
 interview_story:(tx,p)=>tx`select id::text as id,title,situation,task,actions,result,keywords from career.interview_story where person_id=${p} order by id`,
 fact_issue:(tx,p)=>tx`select id::text as id,topic,detail,status,resolved_value from career.fact_issue where person_id=${p} order by id`
};

const label=(kind,v)=>kind==='experience'?`${v.title} at ${v.organization}`:kind==='education'?[v.degree,v.institution].filter(Boolean).join(', '):String(v.name??v.title??v.statement??v.topic??'').slice(0,120);

// save_career_evidence: match-or-create each record in order, all in the caller's transaction.
export async function saveCareerEvidence(tx,a,{uuid=()=>crypto.randomUUID()}={}){
 const p=a.person_id,{records,source}=normalizeEvidenceRequest(a);
 const kinds=new Set(records.flatMap(r=>[r.kind,...Object.keys(r.links),...(r.skills.length?['skill']:[])]));
 const rows={};
 for(const kind of kinds)rows[kind]=[...await LOADERS[kind](tx,p)];
 let sourceRow=null;
 if(source){
  [sourceRow]=await tx`insert into career.source(person_id,name,source_type,locator) values(${p},${source.name},${source.source_type},${source.locator})
   on conflict (person_id,name) do update set source_type=excluded.source_type,locator=coalesce(excluded.locator,career.source.locator) returning id::text as id,name`;
 }
 const provenance={saved_by:'save_career_evidence',request_id:a.request_id,...(sourceRow?{source_id:sourceRow.id,source_name:sourceRow.name}:{})};
 const table=kind=>tx('career.'+EVIDENCE_KINDS[kind].table);
 const byRef=new Map(),results=[],warnings=[],log=[];
 const ownRow=(kind,id,index,field)=>{
  const row=rows[kind].find(x=>x.id===id);
  if(!row)fail('evidence_not_found_for_person',{index,field,kind,action:'Use an id get_career_evidence returned for this person, or omit it.'},404);
  return row;
 };
 async function ensureSkill(name,index){
  const [found]=findDuplicates('skill',{name},rows.skill);
  if(found)return found;
  const row=newEvidenceRow('skill',{name});
  const [created]=await tx`insert into ${table('skill')} ${tx({person_id:p,...row})} returning id::text as id`;
  const view={id:created.id,name,aliases:[],confidence:'supported'};rows.skill.push(view);
  results.push({index,kind:'skill',id:created.id,action:'created',via:'claim_skills'});
  log.push({kind:'skill',id:created.id,type:'evidence_created',summary:`Created skill: ${name}`});
  return view;
 }
 for(const r of records){
  const spec=EVIDENCE_KINDS[r.kind];
  const values={...r.values};
  for(const [l,link] of Object.entries(r.links))values[`${l}_id`]=link.ref?byRef.get(link.ref):ownRow(l,link.id,r.index,`${l}_id`).id;
  let target=null,matches=[];
  if(r.id)target=ownRow(r.kind,r.id,r.index,'id');
  else{matches=findDuplicates(r.kind,values,rows[r.kind]);target=matches[0]||null;}
  let id,action,changed=[];
  if(target){
   const plan=planEvidenceUpdate(r.kind,target,values,{explicit:!!r.id});
   // Checked when the change touches résumé safety, so an older row with a legacy confidence value can still be linked or extended.
   if(r.kind==='claim'&&('confidence' in plan.patch||'resume_safe' in plan.patch))resumeSafeRefusal(r.index,{...target,...plan.patch});
   for(const w of plan.warnings)warnings.push({index:r.index,...w});
   id=target.id;changed=plan.changed;action=changed.length?'updated':'unchanged';
   if(changed.length){
    const patch={...plan.patch,...(UPDATED_AT_KINDS.includes(r.kind)?{updated_at:new Date()}:{})};
    await tx`update ${table(r.kind)} set ${tx(patch)} where id=${id} and person_id=${p}`;
    for(const [column,value] of Object.entries(plan.patch))if(column!=='normalized_name')target[column==='canonical_name'?'name':column]=value;
   }
  }else{
   const row=newEvidenceRow(r.kind,values);
   if(r.kind==='claim'){resumeSafeRefusal(r.index,row);if(row.source_note==null&&sourceRow)row.source_note=sourceRow.name;}
   if(RAW_DATA_KINDS.includes(r.kind))row.raw_data=tx.json(provenance);
   if(!spec.numeric)row.id=`${spec.prefix}-${uuid()}`;
   const [created]=await tx`insert into ${table(r.kind)} ${tx({person_id:p,...row})} returning id::text as id`;
   id=created.id;action='created';
   rows[r.kind].push({...values,...row,id,aliases:r.kind==='skill'?[]:undefined});
   log.push({kind:r.kind,id,type:'evidence_created',summary:`Created ${r.kind.replace('_',' ')}: ${label(r.kind,values)}`});
  }
  if(r.kind==='skill'&&r.values.aliases?.length){
   const own=rows.skill.find(x=>x.id===id);
   const fresh=r.values.aliases.filter(x=>![own.name,...(own.aliases||[])].some(y=>evidenceKey(y)===evidenceKey(x)));
   for(const alias of fresh)await tx`insert into career.skill_alias(skill_id,alias,normalized_alias) values(${id},${alias},${evidenceKey(alias)}) on conflict (skill_id,normalized_alias) do nothing`;
   if(fresh.length){own.aliases=[...(own.aliases||[]),...fresh];changed=[...changed,'aliases'];}
  }
  const linked=[];
  for(const s of r.skills){
   const skill=await ensureSkill(s.name,r.index);
   const [link]=await tx`insert into career.claim_skill(claim_id,skill_id,evidence_strength,notes) values(${id},${skill.id},${s.evidence_strength},${s.notes})
    on conflict (claim_id,skill_id) do update set evidence_strength=excluded.evidence_strength,notes=coalesce(excluded.notes,career.claim_skill.notes)
    returning skill_id::text as skill_id,(xmax=0) as inserted`;
   linked.push({skill_id:link.skill_id,name:skill.name});
   if(link.inserted&&action!=='created'&&!changed.includes('skills'))changed=[...changed,'skills'];
  }
  if(action!=='created'&&changed.length){
   action='updated';
   log.push({kind:r.kind,id,type:'evidence_updated',summary:`Updated ${r.kind.replace('_',' ')} ${label(r.kind,target)}: ${changed.join(', ')}`});
  }
  if(r.ref)byRef.set(r.ref,id);
  results.push({index:r.index,kind:r.kind,id,action,...(r.ref?{ref:r.ref}:{}),...(changed.length?{changed_fields:changed}:{}),...(matches.length>1?{also_matches:matches.slice(1).map(x=>x.id)}:{}),...(linked.length?{skills:linked}:{})});
 }
 // The correction trail (playbooks/setup/evidence-capture.md): one change_log row per created or changed record.
 const context=`save_career_evidence ${a.request_id}${sourceRow?` (source: ${sourceRow.name})`:''}`.slice(0,500);
 for(const e of log)await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context) values(${p},${e.kind},${e.id},${e.type},${e.summary.slice(0,500)},${context})`;
 const count=action=>results.filter(x=>x.action===action).length;
 return {contract:CAREER_EVIDENCE_CONTRACT,person_id:p,counts:{created:count('created'),updated:count('updated'),unchanged:count('unchanged')},
  records:results,...(sourceRow?{source:sourceRow}:{}),...(warnings.length?{warnings}:{}),change_log_rows:log.length};
}
