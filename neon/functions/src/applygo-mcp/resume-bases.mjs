// Résumé bases and per-job tailoring (neon/migrations/035_resume_bases_in_database.sql).
//
// Each résumé base (for example one per career direction) is stored here in the structure the builder uses
// (apply/resume/masters.mjs). With Google Drive (get_drive_folders, drive-folders.mjs), each base also has a
// master Google Doc in the person's Résumé templates folder: the person and the agent both edit that Doc, it
// is the source of truth for wording, and the agent saves it with save_resume_base, recording the Doc id and
// the Drive revision it read. Without Drive, the stored base is the only copy and save_resume_base takes no
// Doc. A change to the content, the headline rule, the Doc id or the revision bumps the base's version.
//
// Per-job tailoring (a headline, one lead highlight, keep_highlights, or a whole content document) is a
// career.resume_version row for the job. When the built PDF is stored, save_resume_tailoring records its
// storage key and sha256 with the base version and Doc revision it was built from, and copies the key onto
// the job (description_snapshot._resume_pdf_*) for the dashboard link.
//
// The contact line is not stored with a base: it comes from career.person (full name, email, phone, links,
// location; phone and location from migration 035).
//
// The writes run inside the MCP writer transaction (service.ts), which holds the global writer lock; each
// one locks what it changes, writes only when something changed and leaves one change_log row when it does.

export const RESUME_BASE_CONTRACT='resume_base_v1';
export const RESUME_TAILORING_CONTRACT='resume_tailoring_v1';
export const RESUME_BASE_KEY_RE=/^[a-z][a-z0-9_-]{0,39}$/;
// The section titles and kinds the template knows (the keys of TITLE_IDS in apply/resume/masters.mjs; a test keeps them equal).
export const RESUME_SECTION_TITLES=['HIGHLIGHTS','KEY HIGHLIGHTS','SUMMARY','PROFILE','EXPERIENCE','SKILLS','PROJECTS','SELECTED PROJECTS','EDUCATION'];
export const RESUME_SECTION_KINDS=['labeled','roles','plain'];
export const RESUME_BASE_LIMITS={label:80,headline:200,sections:12,items:60,content_json:90000,rule_title:120,joiner:10,focus:20,phrase:120,match:30,pattern:200,
 revision:200,bases:50,tailoring_json:60000,keep_highlights:20,lead:600,pdf_key:500};
const PROFILE_LINK_ORDER=['linkedin','github','website','portfolio','scholar'];
const RESUME_BUCKET_DEFAULT='applygo-resumes';
const DOC_ID_RE=/^[A-Za-z0-9_-]{10,200}$/;
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE=/^[0-9a-f]{64}$/;
const BUCKET_RE=/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const SAFE_KEY=/^[A-Za-z0-9][A-Za-z0-9._\/ -]{0,499}$/;

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const oneLine=v=>String(v).normalize('NFKC').replace(/\s+/g,' ').trim();
export const canonicalJson=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?`[${x.map(canonicalJson).join(',')}]`:`{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(',')}}`;
const same=(a,b)=>canonicalJson(a??null)===canonicalJson(b??null);
const missingTable=e=>e?.code==='42P01'||e?.code==='42703';
const unavailable=()=>fail('resume_bases_unavailable',{action:'Apply neon/migrations/035_resume_bases_in_database.sql to this database, then retry.'},409);

export function normalizeResumeBaseKey(value,field='base_key'){
 const v=typeof value==='string'?value.trim():'';
 if(!RESUME_BASE_KEY_RE.test(v))fail('invalid_resume_base_key',{field,action:'A base key is 1-40 lower-case letters, digits, _ or -, starting with a letter (for example engineering).'});
 return v;
}
// A bare Google Drive id, or the id from a docs.google.com / drive.google.com link: a file or Doc link
// (/d/<id>, ?id=<id>), or with folder true a folder link (/folders/<id>, ?id=<id>).
export function driveItemId(value,{folder=false}={}){
 if(typeof value!=='string')return null;
 const v=value.trim();if(DOC_ID_RE.test(v))return v;
 let u;try{u=new URL(v);}catch{return null;}
 if(u.protocol!=='https:'||!['docs.google.com','drive.google.com'].includes(u.hostname))return null;
 const id=u.pathname.match(folder?/\/folders\/([A-Za-z0-9_-]+)/:/\/d\/([A-Za-z0-9_-]+)/)?.[1]||u.searchParams.get('id')||'';
 return DOC_ID_RE.test(id)?id:null;
}
// A bare Google Doc id, or the id from a docs.google.com / drive.google.com link.
export const masterDocId=value=>driveItemId(value);

// The structured base: {headline, skills_first, sections: [{title, kind, items}]}. Item text is checked
// in full by the builder (apply/resume/masters.mjs validateMasters); here the shape and size are bounded.
export function normalizeBaseContent(content){
 if(!isObject(content))fail('invalid_resume_base_content',{action:'content is {headline, skills_first?, sections: [{title, kind, items}]}.'});
 const unknown=Object.keys(content).find(k=>!['headline','skills_first','sections'].includes(k));
 if(unknown)fail('invalid_resume_base_content',{field:`content.${unknown}`,allowed:['headline','skills_first','sections']});
 const headline=typeof content.headline==='string'?oneLine(content.headline):'';
 if(!headline||headline.length>RESUME_BASE_LIMITS.headline)fail('invalid_resume_base_content',{field:'content.headline',max_length:RESUME_BASE_LIMITS.headline});
 if(content.skills_first!=null&&typeof content.skills_first!=='boolean')fail('invalid_resume_base_content',{field:'content.skills_first'});
 const s=content.sections;
 if(!Array.isArray(s)||!s.length||s.length>RESUME_BASE_LIMITS.sections)fail('invalid_resume_base_content',{field:'content.sections',max_items:RESUME_BASE_LIMITS.sections});
 const sections=s.map((sec,i)=>{
  const field=`content.sections[${i}]`;
  if(!isObject(sec))fail('invalid_resume_base_content',{field});
  const title=typeof sec.title==='string'?sec.title.trim().toUpperCase():'';
  if(!RESUME_SECTION_TITLES.includes(title))fail('invalid_resume_base_section',{field:`${field}.title`,allowed:RESUME_SECTION_TITLES});
  if(!RESUME_SECTION_KINDS.includes(sec.kind))fail('invalid_resume_base_section',{field:`${field}.kind`,allowed:RESUME_SECTION_KINDS});
  if(!Array.isArray(sec.items)||!sec.items.length||sec.items.length>RESUME_BASE_LIMITS.items)fail('invalid_resume_base_section',{field:`${field}.items`,max_items:RESUME_BASE_LIMITS.items});
  return {title,kind:sec.kind,items:sec.items};
 });
 const out={headline,skills_first:content.skills_first===true,sections};
 if(JSON.stringify(out).length>RESUME_BASE_LIMITS.content_json)fail('resume_base_too_large',{max_json_chars:RESUME_BASE_LIMITS.content_json},413);
 return out;
}

// {title, joiner?, focus?: {<family>: phrase | {phrase, match?: [pattern]}, default?: phrase}}. A family
// without match patterns matches its own name; patterns are case-insensitive JavaScript regular expressions.
export function normalizeHeadlineRule(rule){
 if(rule==null)return null;
 const bad=(field,extra={})=>fail('invalid_headline_rule',{field,...extra,action:'headline_rule is {title, joiner?, focus?: {<family>: phrase or {phrase, match: [pattern]}, default?: phrase}}.'});
 if(!isObject(rule))bad('headline_rule');
 const unknown=Object.keys(rule).find(k=>!['title','joiner','focus'].includes(k));
 if(unknown)bad(`headline_rule.${unknown}`);
 const title=typeof rule.title==='string'?oneLine(rule.title):'';
 if(!title||title.length>RESUME_BASE_LIMITS.rule_title)bad('headline_rule.title',{max_length:RESUME_BASE_LIMITS.rule_title});
 const out={title};
 if(rule.joiner!=null){if(typeof rule.joiner!=='string'||!rule.joiner.length||rule.joiner.length>RESUME_BASE_LIMITS.joiner)bad('headline_rule.joiner');out.joiner=rule.joiner;}
 if(rule.focus!=null){
  if(!isObject(rule.focus)||Object.keys(rule.focus).length>RESUME_BASE_LIMITS.focus)bad('headline_rule.focus',{max_items:RESUME_BASE_LIMITS.focus});
  out.focus={};
  for(const [family,value] of Object.entries(rule.focus)){
   const field=`headline_rule.focus.${family}`;
   if(!RESUME_BASE_KEY_RE.test(family))bad(field,{action:'Family names are 1-40 lower-case letters, digits, _ or -.'});
   const phrase=v=>{const p=typeof v==='string'?oneLine(v):'';if(!p||p.length>RESUME_BASE_LIMITS.phrase)bad(field,{max_length:RESUME_BASE_LIMITS.phrase});return p;};
   if(typeof value==='string'){out.focus[family]=phrase(value);continue;}
   if(!isObject(value)||Object.keys(value).some(k=>!['phrase','match'].includes(k)))bad(field);
   const entry={phrase:phrase(value.phrase)};
   if(value.match!=null){
    if(family==='default')bad(field,{action:'default is used when no family matches; it takes no match patterns.'});
    if(!Array.isArray(value.match)||!value.match.length||value.match.length>RESUME_BASE_LIMITS.match)bad(`${field}.match`,{max_items:RESUME_BASE_LIMITS.match});
    entry.match=value.match.map(p=>{
     if(typeof p!=='string'||!p.trim()||p.length>RESUME_BASE_LIMITS.pattern)bad(`${field}.match`,{max_length:RESUME_BASE_LIMITS.pattern});
     try{new RegExp(p,'i');}catch{bad(`${field}.match`,{pattern:p.slice(0,60),action:'Each match pattern must be a valid regular expression.'});}
     return p;
    });
   }
   out.focus[family]=entry;
  }
 }
 return out;
}

export function normalizeSaveResumeBase(a){
 const out={base_key:normalizeResumeBaseKey(a.base_key)};
 if(a.label!==undefined){
  if(a.label===null)out.label=null;
  else{const v=typeof a.label==='string'?oneLine(a.label):'';if(!v||v.length>RESUME_BASE_LIMITS.label)fail('invalid_resume_base_label',{max_length:RESUME_BASE_LIMITS.label});out.label=v;}
 }
 if(a.master_doc_id!==undefined){
  if(a.master_doc_id===null)out.master_doc_id=null;
  else{const id=masterDocId(a.master_doc_id);if(!id)fail('invalid_master_doc_id',{action:'Pass the Google Doc id, or a docs.google.com link to it.'});out.master_doc_id=id;}
 }
 if(a.master_doc_revision!==undefined){
  if(a.master_doc_revision===null)out.master_doc_revision=null;
  else{const v=typeof a.master_doc_revision==='string'?a.master_doc_revision.trim():'';if(!v||v.length>RESUME_BASE_LIMITS.revision||/\s/.test(v))fail('invalid_master_doc_revision',{action:'Pass the Drive revision id (or the Doc revisionId) you read, at most 200 characters.'});out.master_doc_revision=v;}
 }
 if(a.content!==undefined)out.content=normalizeBaseContent(a.content);
 if(a.headline_rule!==undefined)out.headline_rule=normalizeHeadlineRule(a.headline_rule);
 if(a.active!==undefined){if(typeof a.active!=='boolean')fail('invalid_active');out.active=a.active;}
 if(Object.keys(out).length===1)fail('resume_base_update_empty',{action:'Pass at least one of label, master_doc_id, master_doc_revision, content, headline_rule or active.'});
 return out;
}

export function normalizeResumeBasesRead(a){
 for(const k of ['include_content','include_inactive'])if(a[k]!=null&&typeof a[k]!=='boolean')fail(`invalid_${k}`);
 return {base_key:a.base_key==null?null:normalizeResumeBaseKey(a.base_key),include_content:a.include_content===true||a.base_key!=null,include_inactive:a.include_inactive===true};
}

// The contact line under the name: email, phone, the profile links without their scheme, then location.
export function contactParts(person){
 const parts=[];
 if(person?.email)parts.push(person.email);
 if(typeof person?.phone==='string'&&person.phone.trim())parts.push(person.phone.trim());
 const links=isObject(person?.links)?person.links:{};
 const keys=[...PROFILE_LINK_ORDER.filter(k=>links[k]),...Object.keys(links).filter(k=>!PROFILE_LINK_ORDER.includes(k)&&links[k]).sort()];
 for(const k of keys)if(typeof links[k]==='string')parts.push(links[k].replace(/^https?:\/\//i,'').replace(/^www\./i,'').replace(/\/+$/,''));
 if(typeof person?.location==='string'&&person.location.trim())parts.push(person.location.trim());
 return parts;
}

// Base keys named by a ranking_policy.resume_routing rule, for people who have no stored bases yet.
// Accepts {bases: [...]}, {default: key, rules: [{base|resume: key}]} and {<key>: "when to use it"}.
export function routingKeys(routing){
 const keys=new Set(),add=v=>{if(typeof v==='string'&&RESUME_BASE_KEY_RE.test(v.trim()))keys.add(v.trim());};
 if(Array.isArray(routing)){for(const x of routing)isObject(x)?(add(x.base),add(x.resume)):add(x);return [...keys];}
 if(!isObject(routing))return [];
 for(const list of ['bases','versions','resumes'])if(Array.isArray(routing[list]))routing[list].forEach(add);
 add(routing.default);
 if(Array.isArray(routing.rules))for(const r of routing.rules)if(isObject(r)){add(r.base);add(r.resume);}
 for(const [k,v] of Object.entries(routing))if(!['bases','versions','resumes','default','rules','notes','description'].includes(k)&&(typeof v==='string'||isObject(v)))add(k);
 return [...keys];
}

// The résumé base keys a recommendation may name: the person's active bases; without any, the keys their
// ranking_policy.resume_routing names; without those, any well-formed key.
export async function allowedResumeKeys(db,person){
 try{
  const rows=await db`select base_key from career.resume_base where person_id=${person} and active order by base_key`;
  if(rows.length)return {source:'resume_base',keys:rows.map(r=>r.base_key)};
 }catch(e){if(!missingTable(e))throw e;}
 const [p]=await db`select ranking_policy->'resume_routing' as routing from career.job_search_profile where person_id=${person} and active order by version desc limit 1`;
 const keys=routingKeys(p?.routing);
 return keys.length?{source:'resume_routing',keys}:{source:'none',keys:[]};
}
export async function assertResumeKey(db,person,key){
 if(key==null)return;
 const allowed=await allowedResumeKeys(db,person);
 if(allowed.source!=='none'&&!allowed.keys.includes(key))fail('invalid_recommended_resume',{allowed:allowed.keys,allowed_from:allowed.source,received:String(key).slice(0,40),
  action:'Set recommended_resume to one of the person\'s résumé base keys (get_resume_bases), or omit it.'});
}

const baseView=(r,withContent)=>({base_key:r.base_key,label:r.label??null,active:r.active,version:r.version,master_doc_id:r.master_doc_id??null,
 master_doc_url:r.master_doc_id?`https://docs.google.com/document/d/${r.master_doc_id}/edit`:null,master_doc_revision:r.master_doc_revision??null,
 synced_at:r.synced_at??null,updated_at:r.updated_at??null,...(withContent?{content:r.content,headline_rule:r.headline_rule??null}:{section_count:Array.isArray(r.content?.sections)?r.content.sections.length:0})});

export async function readResumeBases(sql,a){
 const f=normalizeResumeBasesRead(a),p=a.person_id;
 let rows;
 try{
  rows=await sql`select base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active,synced_at,updated_at from career.resume_base
   where person_id=${p} and (${f.include_inactive} or active) and (${f.base_key}::text is null or base_key=${f.base_key}) order by base_key limit ${RESUME_BASE_LIMITS.bases}`;
 }catch(e){if(missingTable(e))unavailable();throw e;}
 if(f.base_key&&!rows.length)fail('resume_base_not_found',{base_key:f.base_key,action:'List the bases with get_resume_bases, or create this one with save_resume_base.'},404);
 const [person]=await sql`select full_name,email,phone,location,links from career.person where id=${p}`;
 const out={contract:RESUME_BASE_CONTRACT,person_id:p,
  contact:{full_name:person?.full_name??null,email:person?.email??null,phone:person?.phone??null,location:person?.location??null,links:isObject(person?.links)?person.links:{},parts:contactParts(person)},
  bases:rows.map(r=>baseView(r,f.include_content))};
 if(!rows.length&&!f.base_key){
  const allowed=await allowedResumeKeys(sql,p);
  out.routing_keys=allowed.source==='resume_routing'?allowed.keys:[];
  out.next_action='No résumé bases are stored. Check get_drive_folders. With Drive: read each master Google Doc in the person\'s Résumé templates folder and save it with save_resume_base (master_doc_id, master_doc_revision). Without Drive: draft each base from the registered résumés and the person\'s evidence, show it to the person, and save it with save_resume_base without a Doc (playbooks/applications/resume-generation.md).';
 }
 return out;
}

export async function saveResumeBase(tx,a){
 const p=a.person_id,r=normalizeSaveResumeBase(a);
 let row;
 try{[row]=await tx`select base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active from career.resume_base where person_id=${p} and base_key=${r.base_key} for update`;}
 catch(e){if(missingTable(e))unavailable();throw e;}
 const source=`save_resume_base ${a.request_id}`.slice(0,500);
 if(!row){
  if(!r.content)fail('resume_base_content_required',{action:'A new base needs content {headline, skills_first?, sections}.'});
  const [created]=await tx`insert into career.resume_base(person_id,base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active,synced_at)
   values(${p},${r.base_key},${r.label??null},${r.master_doc_id??null},${r.master_doc_revision??null},${tx.json(r.content)},${r.headline_rule?tx.json(r.headline_rule):null},1,${r.active??true},${r.master_doc_revision?new Date():null})
   returning base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active,synced_at,updated_at`;
  await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
   values(${p},'resume_base',${r.base_key},'resume_base_created',${`Résumé base ${r.base_key} created (version 1${r.master_doc_id?', linked to its master Doc':''})`},${source})`;
  return {contract:RESUME_BASE_CONTRACT,person_id:p,action:'created',changed_fields:Object.keys(r).filter(k=>k!=='base_key'),base:baseView(created,false),change_log_rows:1};
 }
 const changed=['label','master_doc_id','master_doc_revision','content','headline_rule','active'].filter(k=>k in r&&!same(r[k],row[k]));
 if(!changed.length)return {contract:RESUME_BASE_CONTRACT,person_id:p,action:'unchanged',changed_fields:[],base:baseView(row,false),change_log_rows:0};
 const bump=changed.some(k=>['content','headline_rule','master_doc_id','master_doc_revision'].includes(k));
 const next={...row,...Object.fromEntries(changed.map(k=>[k,r[k]]))};
 const [updated]=await tx`update career.resume_base set label=${next.label??null},master_doc_id=${next.master_doc_id??null},master_doc_revision=${next.master_doc_revision??null},
   content=${tx.json(next.content)},headline_rule=${next.headline_rule?tx.json(next.headline_rule):null},active=${next.active},version=${bump?row.version+1:row.version},
   synced_at=case when ${Boolean(r.master_doc_revision)} then now() else synced_at end,updated_at=now()
  where person_id=${p} and base_key=${r.base_key}
  returning base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active,synced_at,updated_at`;
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'resume_base',${r.base_key},'resume_base_updated',${`Résumé base ${r.base_key}: ${changed.join(', ')}${bump?` (version ${row.version+1})`:''}`.slice(0,500)},${source})`;
 return {contract:RESUME_BASE_CONTRACT,person_id:p,action:'updated',changed_fields:changed,version_bumped:bump,base:baseView(updated,false),change_log_rows:1};
}

// The per-job entry: {headline?, lead?: [label, text], keep_highlights?} or {content: <content document>}.
export function normalizeTailoring(t){
 if(!isObject(t))fail('invalid_resume_tailoring',{action:'tailoring is {headline?, lead?: [label, text], keep_highlights?} or {content: <applygo.resume.content/v1 document>}.'});
 const unknown=Object.keys(t).find(k=>!['headline','lead','keep_highlights','content'].includes(k));
 if(unknown)fail('invalid_resume_tailoring',{field:`tailoring.${unknown}`,allowed:['headline','lead','keep_highlights','content']});
 const out={};
 if(t.content!=null){
  if(Object.keys(t).length>1)fail('invalid_resume_tailoring',{action:'A content document stands alone: put the headline and lead inside it.'});
  if(!isObject(t.content)||t.content.schema!=='applygo.resume.content/v1')fail('invalid_resume_tailoring',{field:'tailoring.content',action:'Give a applygo.resume.content/v1 document (apply/resume/content.mjs).'});
  out.content=t.content;
 }
 if(t.headline!=null){const v=typeof t.headline==='string'?oneLine(t.headline):'';if(!v||v.length>RESUME_BASE_LIMITS.headline)fail('invalid_resume_tailoring',{field:'tailoring.headline',max_length:RESUME_BASE_LIMITS.headline});out.headline=v;}
 if(t.lead!=null){
  const l=t.lead;
  if(!Array.isArray(l)||l.length!==2||l.some(x=>typeof x!=='string'||!oneLine(x)||x.length>RESUME_BASE_LIMITS.lead))fail('invalid_resume_tailoring',{field:'tailoring.lead',action:'lead is [label, text].'});
  out.lead=l.map(oneLine);
 }
 if(t.keep_highlights!=null){if(!Number.isInteger(t.keep_highlights)||t.keep_highlights<0||t.keep_highlights>RESUME_BASE_LIMITS.keep_highlights)fail('invalid_resume_tailoring',{field:'tailoring.keep_highlights'});out.keep_highlights=t.keep_highlights;}
 if(JSON.stringify(out).length>RESUME_BASE_LIMITS.tailoring_json)fail('resume_tailoring_too_large',{max_json_chars:RESUME_BASE_LIMITS.tailoring_json},413);
 return out;
}

export function normalizeTailoringRead(a){
 if(typeof a.job_id!=='string'||!UUID_RE.test(a.job_id))fail('invalid_job_id');
 return {job_id:a.job_id.toLowerCase()};
}

export function normalizeSaveTailoring(a){
 const {job_id}=normalizeTailoringRead(a);
 const out={job_id,base_key:normalizeResumeBaseKey(a.base_key),tailoring:a.tailoring===undefined?undefined:normalizeTailoring(a.tailoring),pdf:null};
 if(a.pdf!=null){
  const d=a.pdf;
  if(!isObject(d)||Object.keys(d).some(k=>!['bucket','key','sha256','base_version'].includes(k)))fail('invalid_resume_pdf',{allowed:['bucket','key','sha256','base_version']});
  const key=typeof d.key==='string'?d.key.trim():'';
  if(!SAFE_KEY.test(key)||key.includes('..')||!key.startsWith(`${a.person_id}/`)||!/\.pdf$/i.test(key)||key.length>RESUME_BASE_LIMITS.pdf_key)
   fail('invalid_resume_pdf',{field:'pdf.key',action:'The storage key under the person\'s own prefix, for example <person_id>/<job_id>/Resume.pdf.'});
  const sha=typeof d.sha256==='string'?d.sha256.toLowerCase():'';
  if(!SHA256_RE.test(sha))fail('invalid_resume_pdf',{field:'pdf.sha256',action:'64 hex characters (sha256sum of the stored PDF).'});
  const bucket=d.bucket==null?RESUME_BUCKET_DEFAULT:d.bucket;
  if(typeof bucket!=='string'||!BUCKET_RE.test(bucket))fail('invalid_resume_pdf',{field:'pdf.bucket'});
  if(!Number.isInteger(d.base_version)||d.base_version<1)fail('invalid_resume_pdf',{field:'pdf.base_version',action:'The base version the PDF was built from (the builder prints it as source.base_version).'});
  out.pdf={bucket,key,sha256:sha,base_version:d.base_version};
 }
 if(out.tailoring===undefined&&!out.pdf)fail('resume_tailoring_required',{action:'Pass tailoring (use {} to build the base as it is), pdf, or both.'});
 return out;
}

const tailoringView=r=>r?{resume_version_id:r.id,job_id:r.job_id,base_key:r.base_key,tailoring:r.tailoring,status:r.status,base_version:r.base_version??null,
 master_doc_revision:r.master_doc_revision??null,pdf:r.pdf_key?{bucket:r.pdf_bucket,key:r.pdf_key,sha256:r.pdf_sha256,built_at:r.built_at}:null,created_at:r.created_at}:null;

async function latestTailoring(db,person,job){
 return (await db`select id::text as id,job_id::text as job_id,base_key,tailoring,status,base_version,master_doc_revision,pdf_bucket,pdf_key,pdf_sha256,built_at,created_at
  from career.resume_version where person_id=${person} and job_id=${job}::uuid and tailoring is not null order by created_at desc,id desc limit 1`)[0]||null;
}

export async function readResumeTailoring(sql,a){
 const {job_id}=normalizeTailoringRead(a),p=a.person_id;
 let row;
 try{row=await latestTailoring(sql,p,job_id);}catch(e){if(missingTable(e))unavailable();throw e;}
 const out={contract:RESUME_TAILORING_CONTRACT,person_id:p,job_id,tailoring:tailoringView(row)};
 if(row){
  const [base]=await sql`select version,active,master_doc_revision from career.resume_base where person_id=${p} and base_key=${row.base_key}`;
  out.base={base_key:row.base_key,current_version:base?.version??null,active:base?.active??false,
   pdf_is_current:Boolean(row.pdf_key&&base&&row.base_version===base.version)};
 }
 return out;
}

export async function saveResumeTailoring(tx,a){
 const p=a.person_id,r=normalizeSaveTailoring(a);
 const [job]=await tx`select id::text as id from career.job_posting where id=${r.job_id}::uuid and person_id=${p} for update`;
 if(!job)fail('job_person_mismatch',{},403);
 let base;
 try{[base]=await tx`select base_key,version,active,master_doc_revision from career.resume_base where person_id=${p} and base_key=${r.base_key}`;}
 catch(e){if(missingTable(e))unavailable();throw e;}
 if(!base||!base.active)fail('resume_base_not_found',{base_key:r.base_key,action:'Use one of the person\'s active bases (get_resume_bases).'},404);
 const latest=await latestTailoring(tx,p,r.job_id);
 const tailoring=r.tailoring??(latest&&latest.base_key===r.base_key?latest.tailoring:undefined);
 if(tailoring===undefined)fail('resume_tailoring_required',{action:'No tailoring is stored for this job and base yet; pass tailoring with the pdf.'});
 if(r.pdf&&r.pdf.base_version!==base.version)fail('resume_base_changed',{base_key:r.base_key,built_from_version:r.pdf.base_version,current_version:base.version,
  action:'The base changed after this PDF was built. Rebuild the PDF from the current base, store it, then record it.'},409);
 const source=`save_resume_tailoring ${a.request_id}`.slice(0,500);
 const sameEntry=latest&&latest.base_key===r.base_key&&same(latest.tailoring,tailoring);
 // Unchanged: the same entry, and either no PDF given or the same PDF already recorded.
 if(sameEntry&&(!r.pdf||(latest.pdf_key===r.pdf.key&&latest.pdf_sha256===r.pdf.sha256&&latest.base_version===r.pdf.base_version)))
  return {contract:RESUME_TAILORING_CONTRACT,person_id:p,action:'unchanged',tailoring:tailoringView(latest),change_log_rows:0};
 let row,action;
 // A PDF for the latest entry that has none yet is recorded on that row; anything else is a new version.
 if(sameEntry&&r.pdf&&!latest.pdf_key){
  [row]=await tx`update career.resume_version set status='built',base_version=${base.version},master_doc_revision=${base.master_doc_revision??null},
    pdf_bucket=${r.pdf.bucket},pdf_key=${r.pdf.key},pdf_sha256=${r.pdf.sha256},built_at=now()
   where id=${latest.id}::uuid returning id::text as id,job_id::text as job_id,base_key,tailoring,status,base_version,master_doc_revision,pdf_bucket,pdf_key,pdf_sha256,built_at,created_at`;
  action='pdf_recorded';
 }else{
  [row]=await tx`insert into career.resume_version(person_id,job_id,version_name,base_key,base_version,master_doc_revision,tailoring,status,pdf_bucket,pdf_key,pdf_sha256,built_at)
   values(${p},${r.job_id}::uuid,${`tailored:${r.base_key}`},${r.base_key},${base.version},${base.master_doc_revision??null},${tx.json(tailoring)},${r.pdf?'built':'draft'},
    ${r.pdf?.bucket??null},${r.pdf?.key??null},${r.pdf?.sha256??null},${r.pdf?new Date():null})
   returning id::text as id,job_id::text as job_id,base_key,tailoring,status,base_version,master_doc_revision,pdf_bucket,pdf_key,pdf_sha256,built_at,created_at`;
  action=r.pdf?'created_with_pdf':'created';
 }
 if(r.pdf){
  // The dashboard signs a link for the stored key on demand; a presigned fallback link for an older PDF is dropped.
  await tx`update career.job_posting set description_snapshot=(coalesce(description_snapshot,'{}'::jsonb)-'_resume_pdf_url'-'_resume_pdf_expires_at')||${tx.json({
   _resume_pdf_bucket:r.pdf.bucket,_resume_pdf_key:r.pdf.key,_resume_pdf_sha256:r.pdf.sha256,_resume_pdf_built_at:new Date(row.built_at).toISOString(),
   _resume_base_key:r.base_key,_resume_base_version:base.version,_resume_version_id:row.id})} where id=${r.job_id}::uuid and person_id=${p}`;
 }
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'resume_version',${row.id},${r.pdf?'resume_pdf_recorded':'resume_tailoring_saved'},${`Résumé for job ${r.job_id} from base ${r.base_key} version ${base.version}${r.pdf?', PDF stored':''}`.slice(0,500)},${source})`;
 return {contract:RESUME_TAILORING_CONTRACT,person_id:p,action,tailoring:tailoringView(row),change_log_rows:1};
}
