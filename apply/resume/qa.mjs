// Resume QA gate. The apply engine runs it before any submit (apply/index.mjs) and refuses to submit
// a resume that fails. A resume passes only when:
//   - the PDF exists, is a PDF, and has exactly one US Letter page (pure-JS page tree, cross-checked
//     with pdfinfo when installed);
//   - every embedded font is the template font (Calibri or Carlito), so no fallback font was used;
//   - its manifest (written by the builder next to the PDF) names the current template, its layout
//     fingerprint (margins, sizes, colors, fonts) equals the template's, and its SHA-256 equals the
//     PDF's, so the file is exactly what the builder rendered;
//   - the final content has a name and no empty section, role or text, and nothing overflowed the
//     text column;
//   - when pdftotext is installed, all text sits inside the template margins.

import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {countPdfPages,pdfinfoPages} from './pdf.mjs';
import {TEMPLATE,templateFingerprint,scaledTemplate,FILL_SCALES} from './template.mjs';
import {validateContent} from './content.mjs';

export const MANIFEST_SCHEMA='applygo.resume.manifest/v1';
const MARGIN_TOLERANCE_PT=1.5;

export const sha256=buf=>createHash('sha256').update(buf).digest('hex');

// Base font names of every font the PDF embeds or references, without the subset prefix.
export function pdfFontNames(pdf){
 const s=Buffer.from(pdf).toString('latin1');
 const names=new Set();
 for(const m of s.matchAll(/\/(?:FontName|BaseFont)\s*\/([^\s/<>[\]()%]+)/g))names.add(m[1].replace(/^[A-Z]{6}\+/,''));
 return [...names].sort();
}

export function pdfMediaBoxes(pdf){
 const s=Buffer.from(pdf).toString('latin1');
 return [...s.matchAll(/\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g)].map(m=>m.slice(1,5).map(Number));
}

// Bounding box of all words on page 1 from poppler's pdftotext, or null when it is not installed.
export async function pdfTextBox(pdf){
 const dir=await mkdtemp(join(tmpdir(),'applygo-resume-qa-'));
 const path=join(dir,'check.pdf');
 try{
  await writeFile(path,pdf);
  const out=await new Promise((resolve,reject)=>execFile('pdftotext',['-bbox','-f','1','-l','1',path,'-'],{maxBuffer:8<<20},(err,stdout)=>{
   if(err&&err.code==='ENOENT')return resolve(null);
   if(err)return reject(err);
   resolve(stdout);
  }));
  if(out==null)return null;
  const words=[...out.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
   .filter(m=>/\S/.test(m[5].replace(/​/g,''))).map(m=>m.slice(1,5).map(Number));
  if(!words.length)return {words:0};
  return {words:words.length,xMin:Math.min(...words.map(w=>w[0])),yMin:Math.min(...words.map(w=>w[1])),xMax:Math.max(...words.map(w=>w[2])),yMax:Math.max(...words.map(w=>w[3]))};
 }finally{await rm(dir,{recursive:true,force:true});}
}

const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function contentIssues(content,add){
 try{validateContent(content);}catch(e){add('content_invalid',String(e.message).slice(0,300));return;}
 if(!String(content.header?.name||'').trim())add('content_empty','header has no name');
 for(const s of content.sections){
  if(!s.items.length)add('empty_section',`${s.id} has no items`);
  for(const it of s.items){
   if(s.id==='experience'&&!(it.bullets||[]).length)add('empty_section',`role "${it.heading}" has no bullets`);
  }
 }
}

// pdf: Buffer or null. manifest: the builder's manifest object or null. Never throws on bad input;
// returns {ok, issues: [{check, detail}], pages, fonts}.
export async function qaResume({pdf,manifest,template=TEMPLATE,pdfinfo=pdfinfoPages,textBox=pdfTextBox}={}){
 const issues=[];
 const add=(check,detail)=>issues.push({check,detail});
 const result=extra=>({ok:issues.length===0,issues,...extra});
 if(!pdf||!pdf.length){add('pdf_missing','no resume PDF');return result({pages:null,fonts:[]});}
 pdf=Buffer.from(pdf);
 if(pdf.subarray(0,5).toString('latin1')!=='%PDF-'){add('not_a_pdf','the resume file is not a PDF');return result({pages:null,fonts:[]});}
 let pages=null;
 try{pages=countPdfPages(pdf);}catch(e){add('page_count',String(e.message));}
 if(pages!=null&&pages!==1)add('page_count',`${pages} pages; a resume must be exactly one page`);
 try{const info=await pdfinfo(pdf);if(info!=null&&info!==pages)add('page_count',`pdfinfo reports ${info} pages`);}catch(e){add('page_count','pdfinfo failed: '+String(e.message).slice(0,120));}
 const {width_pt:W,height_pt:H}=template.page;
 const boxes=pdfMediaBoxes(pdf);
 if(!boxes.length||boxes.some(b=>Math.abs(b[2]-b[0]-W)>1||Math.abs(b[3]-b[1]-H)>1))add('page_size',`page is not ${template.page.size} (${W}x${H}pt): ${JSON.stringify(boxes.slice(0,2))}`);
 const fonts=pdfFontNames(pdf);
 if(!fonts.length)add('fonts','no embedded fonts found');
 const bad=fonts.filter(f=>!template.pdf_fonts.test(f));
 if(bad.length)add('fonts',`non-template fonts ${bad.join(', ')} (install Calibri or Carlito: fonts-crosextra-carlito)`);
 if(!manifest||typeof manifest!=='object')add('manifest_missing','no builder manifest; build the resume with apply/resume/cli.mjs build');
 else{
  if(manifest.schema!==MANIFEST_SCHEMA)add('manifest_schema',`manifest schema is ${manifest.schema}`);
  const scale=manifest.template?.scale??1,allowed=FILL_SCALES.includes(scale)&&(template.scale||1)===1;
  if(!(sameJson(manifest.template,templateFingerprint(template))||(allowed&&sameJson(manifest.template,templateFingerprint(scaledTemplate(scale,template))))))add('template_mismatch',`manifest template ${manifest.template?.id}/${manifest.template?.version} does not match ${template.id}/${template.version} (fonts, sizes or margins differ); rebuild the resume`);
  if(manifest.pdf_sha256!==sha256(pdf))add('pdf_mismatch','the PDF is not the file the builder rendered (SHA-256 differs)');
  if(manifest.pages!==1)add('page_count',`manifest records ${manifest.pages} pages`);
  if(Array.isArray(manifest.overflow)&&manifest.overflow.length)add('overflow',`text overflows the column: ${manifest.overflow.slice(0,3).join('; ')}`);
  if(manifest.content)contentIssues(manifest.content,add);else add('content_missing','manifest has no content');
 }
 let box=null;
 try{box=await textBox(pdf);}catch(e){add('margins','pdftotext failed: '+String(e.message).slice(0,120));}
 if(box&&box.words===0)add('content_empty','the PDF has no text');
 else if(box){
  const m=template.margins_pt,t=MARGIN_TOLERANCE_PT;
  const out=[];
  if(box.xMin<m.left-t)out.push(`left ${box.xMin.toFixed(1)}pt`);
  if(box.xMax>W-m.right+t)out.push(`right ${(W-box.xMax).toFixed(1)}pt`);
  if(box.yMin<m.top-t)out.push(`top ${box.yMin.toFixed(1)}pt`);
  if(box.yMax>H-m.bottom+t)out.push(`bottom ${(H-box.yMax).toFixed(1)}pt`);
  if(out.length)add('margins',`text outside the template margins (${m.top}/${m.right}/${m.bottom}/${m.left}pt): ${out.join(', ')}`);
 }
 return result({pages,fonts,...(box?{text_box:box}:{})});
}

// Default manifest path for a resume PDF: <name>.pdf -> <name>.resume.json.
export const manifestPathFor=pdfPath=>String(pdfPath).replace(/\.pdf$/i,'')+'.resume.json';

// QA for files on disk. Missing or unreadable files are QA failures, not exceptions.
export async function qaResumeFile({path,manifestPath=null,...opts}={}){
 if(!path)return {ok:false,issues:[{check:'pdf_missing','detail':'no resume_path in the job spec'}],pages:null,fonts:[]};
 let pdf=null,manifest=null;
 try{pdf=await readFile(path);}catch(e){return {ok:false,issues:[{check:'pdf_missing',detail:`resume file unreadable (${e.code||e.message})`}],pages:null,fonts:[]};}
 try{manifest=JSON.parse(await readFile(manifestPath||manifestPathFor(path),'utf8'));}catch{manifest=null;}
 return qaResume({pdf,manifest,...opts});
}

export class ResumeQaError extends Error{
 constructor(result){super('resume QA failed: '+result.issues.map(i=>`${i.check} (${i.detail})`).join('; '));this.name='ResumeQaError';this.issues=result.issues;}
}

export async function assertResumeQa(args){
 const r=await qaResume(args);
 if(!r.ok)throw new ResumeQaError(r);
 return r;
}
