// Per-job tailoring spec applied to a base profile. Tailoring selects, orders and emphasizes
// profile content; it never rewrites a profile bullet. Only `headline` and `lead_highlight.text`
// are new prose, and both go through the fact check.
//
// {schema_version: 1,
//  job?: {company?, title?},
//  headline?: string,                                   // defaults to profile.headline
//  lead_highlight?: {text, evidence: [profile ids]},     // must cite the bullets/facts it summarizes
//  emphasis?: [tag],                                     // bullets with these tags rise within each role
//  bullet_order?: {[roleId]: [bulletId]},                // explicit order, wins over emphasis
//  exclude_bullets?: [bulletId],
//  skills_order?: [skill group],
//  allow_drop?: boolean}                                 // one-page fit may drop lowest-priority bullets

import {validateProfile,findBullet,profileEvidence} from './profile.mjs';

export function validateSpec(spec,profile){
 const errors=[];
 if(!spec||typeof spec!=='object')throw new Error('tailoring spec must be an object');
 if(spec.schema_version!==1)errors.push('schema_version must be 1');
 const evidenceIds=new Set(profileEvidence(profile).map(x=>x.id));
 if(spec.headline!=null&&(typeof spec.headline!=='string'||!spec.headline.trim()))errors.push('headline must be a non-empty string');
 if(spec.lead_highlight!=null){
  const lh=spec.lead_highlight;
  if(typeof lh?.text!=='string'||!lh.text.trim())errors.push('lead_highlight.text is required');
  if(!Array.isArray(lh?.evidence)||!lh.evidence.length)errors.push('lead_highlight.evidence must cite at least one profile bullet or fact');
  for(const id of lh?.evidence||[])if(!evidenceIds.has(id))errors.push(`lead_highlight.evidence cites unknown id ${id}`);
 }
 const roles=new Map(profile.experience.map(e=>[e.id,e]));
 for(const [roleId,order] of Object.entries(spec.bullet_order||{})){
  const role=roles.get(roleId);
  if(!role){errors.push(`bullet_order names unknown role ${roleId}`);continue;}
  for(const b of order)if(!role.bullets.some(x=>x.id===b))errors.push(`bullet_order.${roleId} names unknown bullet ${b}`);
 }
 for(const b of spec.exclude_bullets||[])if(!findBullet(profile,b))errors.push(`exclude_bullets names unknown bullet ${b}`);
 const groups=new Set((profile.skills||[]).map(g=>g.group));
 for(const g of spec.skills_order||[])if(!groups.has(g))errors.push(`skills_order names unknown skill group ${g}`);
 if(spec.allow_drop!=null&&typeof spec.allow_drop!=='boolean')errors.push('allow_drop must be a boolean');
 if(errors.length)throw new Error('invalid tailoring spec: '+errors.join('; '));
 return spec;
}

// Build the resume document model. Every text node records where it came from so the fact check
// can trace it: {source: 'profile', ref} is copied verbatim, {source: 'spec', evidence} is new prose.
export function tailorResume(profile,spec){
 validateProfile(profile);
 validateSpec(spec,profile);
 const emphasis=new Set(spec.emphasis||[]);
 const excluded=new Set(spec.exclude_bullets||[]);
 const protectedIds=new Set(spec.lead_highlight?.evidence||[]);
 const headline=spec.headline
  ?{text:spec.headline,source:'spec',field:'headline',evidence:[]}
  :profile.headline?{text:profile.headline,source:'profile',ref:'headline'}:null;
 const lead=spec.lead_highlight?{text:spec.lead_highlight.text,source:'spec',field:'lead_highlight',evidence:[...spec.lead_highlight.evidence]}:null;
 const experience=profile.experience.map(role=>{
  const explicit=spec.bullet_order?.[role.id]||[];
  const rank=b=>{const i=explicit.indexOf(b.id);return i>=0?i:explicit.length;};
  const score=b=>(b.tags||[]).filter(t=>emphasis.has(t)).length;
  const bullets=role.bullets
   .map((b,i)=>({b,i}))
   .filter(({b})=>!excluded.has(b.id))
   .sort((x,y)=>rank(x.b)-rank(y.b)||score(y.b)-score(x.b)||(x.b.priority??5)-(y.b.priority??5)||x.i-y.i)
   .map(({b})=>({id:b.id,text:b.text,source:'profile',ref:b.id,priority:b.priority??5,protected:protectedIds.has(b.id)}));
  return {id:role.id,organization:role.organization,title:role.title,location:role.location||null,start:role.start,end:role.end||null,bullets};
 });
 const groups=profile.skills||[];
 const order=spec.skills_order||[];
 const skills=[...groups].sort((a,b)=>{const ia=order.indexOf(a.group),ib=order.indexOf(b.group);return (ia<0?order.length:ia)-(ib<0?order.length:ib);})
  .map(g=>({group:g.group,items:[...g.items]}));
 return {
  identity:{...profile.identity,links:[...(profile.identity.links||[])]},
  headline,lead,experience,
  education:(profile.education||[]).map(e=>({...e})),
  skills,
  allow_drop:spec.allow_drop===true,
  job:spec.job||null,
 };
}

// Tailored document -> content model (./content.mjs), so profile/spec resumes use the same template
// and one-page fit as every other resume. Bullets the lead highlight cites are required; without
// allow_drop every bullet is required, so an overflowing resume fails instead of losing content.
export function contentFromTailoredDoc(doc){
 const id=doc.identity;
 const sections=[];
 if(doc.lead)sections.push({id:'highlights',items:[{text:doc.lead.text,priority:1,required:true,tailored:true}]});
 sections.push({id:'experience',items:doc.experience.map(r=>({
  heading:`${r.title} | ${r.organization}${r.location?`, ${r.location}`:''}`,
  dates:`${r.start} – ${r.end||'Present'}`,
  bullets:r.bullets.map(b=>({text:b.text,priority:b.priority,required:b.protected||!doc.allow_drop})),
 }))});
 if(doc.skills.length)sections.push({id:'skills',items:doc.skills.map(g=>({label:g.group,text:g.items.join(', '),required:!doc.allow_drop}))});
 if(doc.education.length)sections.push({id:'education',items:doc.education.map(x=>({text:`${x.credential} | ${x.institution}${x.details?`, ${x.details}`:''}`,...(x.year?{dates:String(x.year)}:{}),required:true}))});
 return {
  schema:'applygo.resume.content/v1',
  header:{name:id.name,...(doc.headline?{headline:doc.headline.text}:{}),contact:[id.location,id.email,id.phone,...(id.links||[])].filter(Boolean)},
  sections,
  job:doc.job||null,
  source:{kind:'profile_spec'},
 };
}
