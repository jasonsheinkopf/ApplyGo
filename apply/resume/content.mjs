// Resume content model: what the tailoring step produces. It holds words and priorities only; the
// template (./template.mjs) owns every font, size, color, margin and the section order.
//
// {schema: 'applygo.resume.content/v1',
//  header: {name, headline?, contact: [string]},          // contact parts are joined with " | "
//  skills_first?: boolean,                                 // the one order switch: Skills before Experience
//  sections: [
//   {id: 'summary',    items: [{text}]},
//   {id: 'highlights', items: [{label?, text}]},
//   {id: 'experience', items: [{heading: 'Title | Employer', dates?, bullets: [{text}]}]},
//   {id: 'skills',     items: [{label, text}]},
//   {id: 'projects',   items: [{label?, text}]},
//   {id: 'education',  items: [{text, dates?}]}]}
//
// Every section, item, role and bullet may carry `priority` (1 = keep longest, 9 = drop first) and
// `required: true` (never dropped). Items may carry `tailored: true` when the text was written for
// this job rather than copied from the master (see traceToSource). Unknown fields and section ids are
// errors, so a tailoring step cannot invent a section the template does not know.

export const CONTENT_SCHEMA='applygo.resume.content/v1';
export const SECTION_IDS=Object.freeze(['summary','highlights','experience','skills','projects','education']);
export const SECTION_TITLES=Object.freeze({summary:'SUMMARY',highlights:'HIGHLIGHTS',experience:'EXPERIENCE',skills:'SKILLS',projects:'PROJECTS',education:'EDUCATION'});
// Sections that stay on the page when present (experience must always be present). The others can
// be dropped whole by the one-page fit unless the content marks them required.
export const REQUIRED_SECTIONS=Object.freeze(['experience','skills','education']);
// Default priority of a whole optional section (higher drops sooner; an item at the same priority
// goes first). Projects go before the summary, the summary before the highlights.
export const SECTION_DROP_PRIORITY=Object.freeze({projects:6,summary:4,highlights:3});
export const DEFAULT_PRIORITY=5;
// New prose per resume (headline aside): at most this many items marked tailored.
export const MAX_TAILORED_ITEMS=2;

const ITEM_FIELDS={
 summary:['text'],highlights:['label','text'],skills:['label','text'],projects:['label','text'],education:['text','dates'],
 experience:['heading','dates','bullets'],
};
const COMMON_ITEM=['priority','required','tailored','id'];

const isText=v=>typeof v==='string'&&v.trim().length>0;

export function validateContent(content){
 const errors=[];
 const err=m=>errors.push(m);
 if(!content||typeof content!=='object')throw new Error('resume content must be an object');
 if(content.schema!==CONTENT_SCHEMA)err(`schema must be ${CONTENT_SCHEMA}`);
 for(const k of Object.keys(content))if(!['schema','header','skills_first','sections','job','source'].includes(k))err(`unknown field ${k}`);
 const h=content.header;
 if(!h||typeof h!=='object')err('header is required');
 else{
  if(!isText(h.name))err('header.name is required');
  if(h.headline!=null&&!isText(h.headline))err('header.headline must be a non-empty string');
  if(h.contact!=null&&!(Array.isArray(h.contact)&&h.contact.every(isText)))err('header.contact must be an array of non-empty strings');
  for(const k of Object.keys(h))if(!['name','headline','contact'].includes(k))err(`unknown field header.${k}`);
 }
 if(content.skills_first!=null&&typeof content.skills_first!=='boolean')err('skills_first must be a boolean');
 const prio=(v,path)=>{if(v!=null&&!(Number.isInteger(v)&&v>=1&&v<=9))err(`${path}.priority must be an integer 1-9`);};
 const flag=(v,path,name)=>{if(v!=null&&typeof v!=='boolean')err(`${path}.${name} must be a boolean`);};
 if(!Array.isArray(content.sections)||!content.sections.length)err('sections must be a non-empty array');
 const seen=new Set();
 let tailored=0;
 (content.sections||[]).forEach((s,i)=>{
  const path=`sections[${i}]`;
  if(!SECTION_IDS.includes(s?.id)){err(`${path}.id must be one of ${SECTION_IDS.join(', ')}`);return;}
  if(seen.has(s.id))err(`duplicate section ${s.id}`);
  seen.add(s.id);
  for(const k of Object.keys(s))if(!['id','items','priority','required'].includes(k))err(`unknown field ${path}.${k}`);
  prio(s.priority,path);flag(s.required,path,'required');
  if(!Array.isArray(s.items)||!s.items.length){err(`${path} (${s.id}) must have at least one item`);return;}
  s.items.forEach((it,j)=>{
   const ip=`${s.id}[${j}]`;
   if(!it||typeof it!=='object'){err(`${ip} must be an object`);return;}
   for(const k of Object.keys(it))if(![...ITEM_FIELDS[s.id],...COMMON_ITEM].includes(k))err(`unknown field ${ip}.${k}`);
   prio(it.priority,ip);flag(it.required,ip,'required');flag(it.tailored,ip,'tailored');
   if(it.tailored)tailored++;
   if(s.id==='experience'){
    if(!isText(it.heading))err(`${ip}.heading is required`);
    if(it.dates!=null&&typeof it.dates!=='string')err(`${ip}.dates must be a string`);
    if(!Array.isArray(it.bullets)||!it.bullets.length)err(`${ip}.bullets must be a non-empty array`);
    (it.bullets||[]).forEach((b,k)=>{
     const bp=`${ip}.bullets[${k}]`;
     if(!b||typeof b!=='object'||!isText(b.text)){err(`${bp}.text is required`);return;}
     for(const key of Object.keys(b))if(!['text',...COMMON_ITEM].includes(key))err(`unknown field ${bp}.${key}`);
     prio(b.priority,bp);flag(b.required,bp,'required');flag(b.tailored,bp,'tailored');
     if(b.tailored)tailored++;
    });
   }else{
    if(!isText(it.text))err(`${ip}.text is required`);
    if(s.id==='skills'&&!isText(it.label))err(`${ip}.label is required`);
    if(it.label!=null&&!isText(it.label))err(`${ip}.label must be a non-empty string`);
    if(it.dates!=null&&typeof it.dates!=='string')err(`${ip}.dates must be a string`);
   }
  });
 });
 if(Array.isArray(content.sections)&&!seen.has('experience'))err('section experience is required');
 if(tailored>MAX_TAILORED_ITEMS)err(`at most ${MAX_TAILORED_ITEMS} items may be tailored (found ${tailored})`);
 for(const t of allText(content))if(/--/.test(t.text))err(`double hyphen in ${t.path}`);
 if(errors.length)throw new Error('invalid resume content: '+errors.join('; '));
 return content;
}

// Sections in the template's order (Skills moves ahead of Experience when skills_first is set).
export function orderedSections(content){
 const order=[...SECTION_IDS];
 if(content.skills_first){order.splice(order.indexOf('skills'),1);order.splice(order.indexOf('experience'),0,'skills');}
 return [...content.sections].sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id));
}

// Deep copy in template order with every default filled in, so trimming and rendering never guess.
// One date style on every resume: abbreviated months ("Jul 2020"), an en dash between
// endpoints and "Present" for open roles, whatever style the masters were written in.
const MONTHS={jan:'Jan',feb:'Feb',mar:'Mar',apr:'Apr',may:'May',jun:'Jun',jul:'Jul',aug:'Aug',sep:'Sep',oct:'Oct',nov:'Nov',dec:'Dec'};
export function normalizeDates(dates){
 if(!dates)return '';
 return String(dates).trim()
  .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?=\s+\d{4})/gi,m=>MONTHS[m.slice(0,3).toLowerCase()])
  .replace(/\s*(?:-{1,2}|–|—|\bto\b)\s*/gi,' – ')
  .replace(/\b(present|current|now)\b/gi,'Present');
}
export function normalizeContent(content){
 validateContent(content);
 const p=v=>v??DEFAULT_PRIORITY;
 return {
  schema:CONTENT_SCHEMA,
  header:{name:content.header.name,headline:content.header.headline||null,contact:[...(content.header.contact||[])]},
  skills_first:content.skills_first===true,
  sections:orderedSections(content).map(s=>({
   id:s.id,
   required:s.required??REQUIRED_SECTIONS.includes(s.id),
   priority:s.priority??SECTION_DROP_PRIORITY[s.id]??DEFAULT_PRIORITY,
   items:s.items.map(it=>s.id==='experience'
    ?{heading:it.heading,dates:normalizeDates(it.dates),required:it.required??true,priority:p(it.priority),tailored:it.tailored===true,
      bullets:it.bullets.map(b=>({text:b.text,required:b.required===true,priority:p(b.priority),tailored:b.tailored===true}))}
    :{...(it.label!=null?{label:it.label}:{}),text:it.text,...(it.dates?{dates:normalizeDates(it.dates)}:{}),required:it.required===true,priority:p(it.priority),tailored:it.tailored===true}),
  })),
 };
}

// Every text node with a readable path.
export function allText(content){
 const out=[];
 const h=content.header||{};
 if(h.name)out.push({path:'header.name',text:h.name});
 if(h.headline)out.push({path:'header.headline',text:h.headline});
 (h.contact||[]).forEach((c,i)=>out.push({path:`header.contact[${i}]`,text:c}));
 for(const s of content.sections||[])(s.items||[]).forEach((it,j)=>{
  const ip=`${s.id}[${j}]`;
  if(it.heading)out.push({path:`${ip}.heading`,text:it.heading});
  if(it.dates)out.push({path:`${ip}.dates`,text:it.dates});
  if(it.label)out.push({path:`${ip}.label`,text:it.label});
  if(it.text)out.push({path:`${ip}.text`,text:it.text,tailored:it.tailored===true});
  (it.bullets||[]).forEach((b,k)=>out.push({path:`${ip}.bullets[${k}]`,text:b.text,tailored:b.tailored===true}));
 });
 return out;
}

// A tailoring step selects, orders and prioritizes master text; it does not rewrite it. Every item
// of `content` must appear verbatim in one of the `sources` (the person's master content), except the
// headline and items marked tailored. Returns {ok, issues}.
export function traceToSource(content,sources){
 const list=Array.isArray(sources)?sources:[sources];
 const known={items:new Set(),labels:new Set(),roles:new Set(),bullets:new Set(),header:new Set()};
 const norm=s=>String(s).replace(/\s+/g,' ').trim();
 for(const src of list){
  for(const c of src.header?.contact||[])known.header.add(norm(c));
  if(src.header?.name)known.header.add(norm(src.header.name));
  for(const s of src.sections||[])for(const it of s.items||[]){
   if(s.id==='experience'){
    known.roles.add(norm(it.heading)+'\u0000'+norm(it.dates||''));
    for(const b of it.bullets||[])known.bullets.add(norm(b.text));
   }else{
    known.items.add(s.id+'\u0000'+norm(it.text));
    if(it.label)known.labels.add(s.id+'\u0000'+norm(it.label)+'\u0000'+norm(it.text));
   }
  }
 }
 const issues=[];
 const add=(path,kind,detail)=>issues.push({path,kind,detail});
 if(!known.header.has(norm(content.header?.name||'')))add('header.name','untraceable','name differs from the master');
 (content.header?.contact||[]).forEach((c,i)=>{if(!known.header.has(norm(c)))add(`header.contact[${i}]`,'untraceable','contact part not in the master');});
 for(const s of content.sections||[])(s.items||[]).forEach((it,j)=>{
  const ip=`${s.id}[${j}]`;
  if(s.id==='experience'){
   if(!known.roles.has(norm(it.heading)+'\u0000'+norm(it.dates||'')))add(`${ip}.heading`,'untraceable','role heading or dates differ from the master');
   (it.bullets||[]).forEach((b,k)=>{if(!b.tailored&&!known.bullets.has(norm(b.text)))add(`${ip}.bullets[${k}]`,'rewritten_text','bullet is not verbatim master text (mark it tailored or copy it exactly)');});
  }else if(!it.tailored){
   const ok=it.label?known.labels.has(s.id+'\u0000'+norm(it.label)+'\u0000'+norm(it.text)):known.items.has(s.id+'\u0000'+norm(it.text));
   if(!ok)add(ip,'rewritten_text',`${s.id} item is not verbatim master text (mark it tailored or copy it exactly)`);
  }
 });
 return {ok:issues.length===0,issues};
}

export class ContentTraceError extends Error{
 constructor(result){super('resume content does not trace to the master: '+result.issues.map(i=>`${i.path} ${i.kind}`).join('; '));this.name='ContentTraceError';this.issues=result.issues;}
}

export function assertTraceToSource(content,sources){
 const r=traceToSource(content,sources);
 if(!r.ok)throw new ContentTraceError(r);
 return r;
}
