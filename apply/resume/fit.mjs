// One-page guarantee for the fixed template: render, count the PDF's pages, and while it is longer
// than one page remove the lowest-priority content and render again. Type size, spacing and margins
// never change. When nothing droppable is left, throw OnePageError naming what is still on the page.
//
// Drop order (deterministic):
//  1. The unit with the highest priority number goes first (9 before 1).
//  2. At equal priority, a single bullet or item goes before a whole role, and a role before a whole
//     section.
//  3. At equal priority and size, the unit later on the page goes first.
// A unit is droppable when it is not `required` and dropping it leaves its parent non-empty: a role
// keeps at least one bullet and a section keeps at least one item unless the whole section is
// dropped. Required sections (experience, skills, education by default) and sections holding a
// required item are never dropped whole.

import {normalizeContent} from './content.mjs';
import {renderTemplateHtml} from './template.mjs';
import {countPdfPages} from './pdf.mjs';

export class OnePageError extends Error{
 constructor(pages,attempts,content){
  const left=content.sections.map(s=>`${s.id}(${s.id==='experience'?s.items.map(r=>r.bullets.length).join('+')+' bullets':s.items.length+' items'})`).join(', ');
  super(`resume does not fit on one page without dropping required content: ${pages} pages after ${attempts.length} renders and ${attempts.at(-1)?.dropped??0} drops; remaining ${left}. Shorten or re-prioritize the content (mark less important items with a higher priority number, or required: false).`);
  this.name='OnePageError';this.pages=pages;this.attempts=attempts;
 }
}

const SIZE_RANK={bullet:0,item:0,role:1,section:2};

// Every droppable unit of a normalized content document, in no particular order.
export function droppableUnits(content){
 const units=[];
 content.sections.forEach((s,si)=>{
  // Roles default to required (they stay unless a role is marked otherwise), so for experience only
  // required bullets count; experience is a required section anyway.
  const holdsRequired=s.items.some(it=>(s.id!=='experience'&&it.required)||(it.bullets||[]).some(b=>b.required));
  if(!s.required&&!holdsRequired)units.push({kind:'section',priority:s.priority,pos:[si],label:s.id});
  if(s.id==='experience'){
   s.items.forEach((r,ri)=>{
    if(!r.required&&s.items.length>1)units.push({kind:'role',priority:r.priority,pos:[si,ri],label:r.heading});
    if(r.bullets.length>1)r.bullets.forEach((b,bi)=>{if(!b.required)units.push({kind:'bullet',priority:b.priority,pos:[si,ri,bi],label:b.text});});
   });
  }else if(s.items.length>1){
   s.items.forEach((it,ii)=>{if(!it.required)units.push({kind:'item',priority:it.priority,pos:[si,ii],label:it.label?`${it.label}: ${it.text}`:it.text});});
  }
 });
 return units;
}

const laterFirst=(a,b)=>{
 for(let i=0;i<Math.max(a.length,b.length);i++){
  const x=a[i]??-1,y=b[i]??-1;
  if(x!==y)return y-x;
 }
 return 0;
};

// The unit the fit drops next, or null when nothing is droppable.
export function nextDrop(content){
 const units=droppableUnits(content);
 units.sort((a,b)=>b.priority-a.priority||SIZE_RANK[a.kind]-SIZE_RANK[b.kind]||laterFirst(a.pos,b.pos));
 return units[0]||null;
}

// Remove one unit from a normalized document in place. Returns a record of what was dropped.
export function applyDrop(content,unit){
 const [si,i,j]=unit.pos;
 const s=content.sections[si];
 if(unit.kind==='section')content.sections.splice(si,1);
 else if(unit.kind==='role'||unit.kind==='item')s.items.splice(i,1);
 else s.items[i].bullets.splice(j,1);
 return {kind:unit.kind,section:s.id,priority:unit.priority,text:String(unit.label).slice(0,120)};
}

async function measure(toPdf,html,countPages){
 const out=await toPdf(html);
 const pdf=Buffer.isBuffer(out)||out instanceof Uint8Array?Buffer.from(out):Buffer.from(out.pdf);
 const pages=await countPages(pdf);
 if(!Number.isInteger(pages)||pages<1)throw new Error(`invalid page count ${pages}`);
 return {pdf,pages,overflow:Array.isArray(out?.overflow)?out.overflow:[]};
}

// content: the content model (normalized here). toPdf(html) resolves to PDF bytes, or to
// {pdf, overflow} when the renderer also reports horizontal overflow.
export async function fitTemplate(content,{toPdf,countPages=countPdfPages,render=renderTemplateHtml,title=null,maxRenders=200}={}){
 if(typeof toPdf!=='function')throw new Error('fitTemplate needs toPdf(html) => PDF bytes');
 const work=normalizeContent(content);
 const attempts=[];
 const dropped=[];
 for(;;){
  const html=render(work,{title,normalized:true});
  const m=await measure(toPdf,html,countPages);
  attempts.push({pages:m.pages,dropped:dropped.length});
  if(m.pages===1)return {html,pdf:m.pdf,pages:1,overflow:m.overflow,attempts,dropped,content:work};
  if(attempts.length>=maxRenders)throw new OnePageError(m.pages,attempts,work);
  const unit=nextDrop(work);
  if(!unit)throw new OnePageError(m.pages,attempts,work);
  dropped.push(applyDrop(work,unit));
 }
}
