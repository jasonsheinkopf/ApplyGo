// Résumé content from the person's résumé bases and per-job tailoring. The bases live in the person's
// ApplyGo database (career.resume_base, read with get_resume_bases; ./database.mjs assembles them into the
// "masters" object below), each synced from a master Google Doc in the person's own Drive. A person keeps
// one or more bases (for example one per career direction); a tailoring entry picks a base, sets the
// headline and adds one lead highlight. This module only maps the bases onto the content model
// (./content.mjs): it never rewrites master text, and it derives drop priorities from position when an
// item has none. `--masters <file>` on the CLI reads the same object from a file (tests, one-off runs).
//
// Masters object (schema_version 1):
// {"schema_version": 1, "name": "...", "contact": "a | b | c",
//  "masters": {"<base>": {"headline": "...", "skills_first": false, "headline_rule": {...}?, "version": 3?, "master_doc_revision": "..."?,
//   "sections": [
//    {"title": "HIGHLIGHTS", "kind": "labeled", "items": [["Label", "text"], ...]},
//    {"title": "EXPERIENCE", "kind": "roles",   "items": [["Title | Employer", "Mon YYYY – Present", ["bullet", ...]], ...]},
//    {"title": "SKILLS",     "kind": "labeled", "items": [...]},
//    {"title": "PROJECTS",   "kind": "labeled", "items": [...]},
//    {"title": "EDUCATION",  "kind": "roles",   "items": [["Degree | School", "YYYY", []], ...]}]}},
//  "headline_rule": {...}?}
// Tailoring entry: {"base": "<base>", "headline": "...", "lead": ["Label", "text"], "keep_highlights": 4}
// A "headline_rule" (./headline.mjs) on the base, or one for every base at the top level, replaces a
// tailored headline with the person's real title plus a focus phrase for the job's family.
//
// An item may also be an object with explicit fields, e.g. {"label", "text", "priority", "required"}
// or, for roles, {"heading", "dates", "bullets": [{"text", "priority"}], "priority"}; explicit values
// win over the positional defaults.

import {CONTENT_SCHEMA,validateContent} from './content.mjs';
import {headlineFor,headlineFamilies} from './headline.mjs';

export const TITLE_IDS={HIGHLIGHTS:'highlights','KEY HIGHLIGHTS':'highlights',SUMMARY:'summary',PROFILE:'summary',EXPERIENCE:'experience',
 SKILLS:'skills',PROJECTS:'projects','SELECTED PROJECTS':'projects',EDUCATION:'education'};
const KINDS=new Set(['labeled','roles','plain']);

export class MastersError extends Error{constructor(m){super(m);this.name='MastersError';}}

const clamp=n=>Math.max(1,Math.min(9,n));
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj[k]!=null).map(k=>[k,obj[k]]));

export function validateMasters(masters){
 const errors=[];
 if(!masters||typeof masters!=='object'||masters.schema_version!==1)throw new MastersError('masters: schema_version must be 1');
 for(const k of ['name','contact'])if(!String(masters[k]||'').trim())errors.push(`${k} is required`);
 const bases=masters.masters;
 if(!bases||typeof bases!=='object'||!Object.keys(bases).length)errors.push('masters must be a non-empty object');
 for(const [key,base] of Object.entries(bases||{})){
  if(!String(base?.headline||'').trim())errors.push(`masters.${key}.headline is required`);
  if(!Array.isArray(base?.sections)||!base.sections.length){errors.push(`masters.${key}.sections must be a non-empty list`);continue;}
  base.sections.forEach((s,i)=>{
   const path=`masters.${key}.sections[${i}]`;
   if(!KINDS.has(s?.kind))errors.push(`${path}.kind must be one of labeled, roles, plain`);
   if(!TITLE_IDS[String(s?.title||'').toUpperCase().trim()])errors.push(`${path}.title "${s?.title}" is not a template section (${Object.keys(TITLE_IDS).join(', ')})`);
   if(!Array.isArray(s?.items)||!s.items.length)errors.push(`${path}.items must be a non-empty list`);
  });
 }
 checkRule(masters.headline_rule,'headline_rule',errors);
 for(const [key,base] of Object.entries(bases||{}))checkRule(base?.headline_rule,`masters.${key}.headline_rule`,errors);
 if(errors.length)throw new MastersError('invalid masters: '+errors.join('; '));
 return masters;
}

function checkRule(rule,path,errors){
 if(rule==null)return;
 if(typeof rule!=='object'||!String(rule.title||'').trim()){errors.push(`${path}.title is required`);return;}
 if(rule.focus==null)return;
 const okValue=v=>typeof v==='string'||(v&&typeof v==='object'&&typeof v.phrase==='string'&&(v.match==null||(Array.isArray(v.match)&&v.match.every(p=>typeof p==='string'))));
 if(typeof rule.focus!=='object'||Object.values(rule.focus).some(v=>!okValue(v))){errors.push(`${path}.focus must map families to a phrase or {phrase, match: [pattern]}`);return;}
 try{headlineFamilies(rule);}catch(e){errors.push(`${path}.focus has an invalid match pattern (${e.message})`);}
}

// The headline rule for a base: its own, else the one for every base.
export const ruleFor=(masters,key)=>masters.masters?.[key]?.headline_rule??masters.headline_rule??null;

function sectionItems(id,kind,items){
 return items.map((raw,i)=>{
  if(id==='experience'){
   const role=Array.isArray(raw)?{heading:raw[0],dates:raw[1]||'',bullets:raw[2]||[]}:raw;
   return {...pick(role,['priority','required']),heading:role.heading,dates:role.dates||'',
    bullets:(role.bullets||[]).map((b,k)=>typeof b==='string'?{text:b,priority:clamp(2+k+i)}:{priority:clamp(2+k+i),...b})};
  }
  if(id==='education'){
   const e=Array.isArray(raw)?{text:raw[0],dates:raw[1]||''}:typeof raw==='string'?{text:raw}:raw;
   return {text:e.text,...(e.dates?{dates:e.dates}:{}),required:e.required??true,...pick(e,['priority'])};
  }
  const base={highlights:2,summary:2,skills:3,projects:5}[id];
  const it=Array.isArray(raw)?(kind==='labeled'?{label:raw[0],text:raw[1]}:{text:raw[0]}):typeof raw==='string'?{text:raw}:raw;
  return {...it,priority:it.priority??clamp(base+i)};
 });
}

// Masters + base key (or tailoring entry) -> content model. Throws MastersError on bad input.
export function contentFromMasters(masters,{base=null,entry=null}={}){
 validateMasters(masters);
 const key=entry?.base||base||Object.keys(masters.masters)[0];
 const m=masters.masters[key];
 if(!m)throw new MastersError(`unknown base ${key}`);
 const sections=[];
 const seen=new Set();
 for(const s of m.sections){
  const id=TITLE_IDS[s.title.toUpperCase().trim()];
  if(seen.has(id))throw new MastersError(`base ${key} has two ${id} sections`);
  seen.add(id);
  if(id==='experience'&&s.kind!=='roles')throw new MastersError(`base ${key}: EXPERIENCE must be kind roles`);
  sections.push({id,items:sectionItems(id,s.kind,s.items)});
 }
 const content={
  schema:CONTENT_SCHEMA,
  header:{name:masters.name,headline:m.headline,contact:String(masters.contact).split('|').map(x=>x.trim()).filter(Boolean)},
  skills_first:m.skills_first===true,
  sections,
  source:{kind:'masters',base:key,...(Number.isInteger(m.version)?{base_version:m.version}:{}),...(m.master_doc_revision?{master_doc_revision:String(m.master_doc_revision)}:{})},
 };
 if(entry){
  if(entry.headline!=null){
   if(!String(entry.headline).trim())throw new MastersError('entry.headline must be non-empty');
   content.header.headline=headlineFor(entry.headline,ruleFor(masters,key));
  }
  if(entry.lead!=null){
   const lead=entry.lead;
   if(!(Array.isArray(lead)&&lead.length===2&&lead.every(x=>String(x).trim())))throw new MastersError('lead must be [label, text]');
   const hl=sections.find(s=>s.id==='highlights');
   if(!hl)throw new MastersError('a lead needs a HIGHLIGHTS section');
   const keep=Number.isInteger(entry.keep_highlights)?entry.keep_highlights:4;
   hl.items=[{label:lead[0],text:lead[1],priority:1,required:true,tailored:true},...hl.items.slice(0,keep)];
  }
 }
 validateContent(content);
 return content;
}

// Every base as content, for traceToSource: tailored content may draw on any base.
export function masterSources(masters){
 validateMasters(masters);
 return Object.keys(masters.masters).map(base=>contentFromMasters(masters,{base}));
}
