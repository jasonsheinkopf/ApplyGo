// PDF rendering and page counting. Rendering uses Chromium through Playwright (optional, as for the
// apply engine). Page counting is pure JS, with pdfinfo as an optional cross-check.

import {execFile} from 'node:child_process';
import {writeFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

// Count pages from the page tree. Works for uncompressed page dictionaries (Chromium/Skia output).
// Throws rather than guessing when the structure is not readable, so a fit never passes on a bad count.
export function countPdfPages(pdf){
 const s=Buffer.isBuffer(pdf)?pdf.toString('latin1'):String(pdf);
 if(!s.startsWith('%PDF-'))throw new Error('not a PDF');
 let root=0;
 for(const m of s.matchAll(/<<((?:(?!<<|>>)[\s\S])*?\/Type\s*\/Pages\b(?:(?!<<|>>)[\s\S])*?)>>/g)){
  const c=m[1].match(/\/Count\s+(\d+)/);
  if(c)root=Math.max(root,Number(c[1]));
 }
 const leaves=(s.match(/\/Type\s*\/Page(?![A-Za-z])/g)||[]).length;
 if(root>0)return root;
 if(leaves>0)return leaves;
 throw new Error('could not read the PDF page tree (compressed object streams?); use pdfinfo');
}

// Page count from poppler's pdfinfo, or null when pdfinfo is not installed.
export async function pdfinfoPages(pdf){
 const dir=await mkdtemp(join(tmpdir(),'applygo-resume-'));
 const path=join(dir,'check.pdf');
 try{
  await writeFile(path,pdf);
  const out=await new Promise((resolve,reject)=>execFile('pdfinfo',[path],(err,stdout)=>{
   if(err&&err.code==='ENOENT')return resolve(null);
   if(err)return reject(err);
   resolve(stdout);
  }));
  if(out==null)return null;
  const m=out.match(/^Pages:\s+(\d+)/m);
  if(!m)throw new Error('pdfinfo did not report a page count');
  return Number(m[1]);
 }finally{await rm(dir,{recursive:true,force:true});}
}

// Elements whose content is wider than their box, measured in print layout at the page's text width.
// Runs in the page.
const OVERFLOW_PROBE=()=>[...document.querySelectorAll('body *')]
 .filter(el=>el.scrollWidth>el.clientWidth+1&&getComputedStyle(el).display!=='inline')
 .map(el=>`${el.tagName.toLowerCase()}${el.className?'.'+el.className:''}: ${String(el.textContent).trim().slice(0,60)}`);

// Returns html => Promise<Buffer>. render.withOverflow(html) resolves to {pdf, overflow}, where
// overflow lists elements wider than the text column. Pass an existing Playwright browser, or one is
// launched lazily through the apply engine's launcher; call close() when done.
export function createChromiumPdfRenderer({browser=null,textWidthPt=null}={}){
 let own=null;
 const getBrowser=async()=>{
  if(browser)return browser;
  if(!own){const {launchBrowser}=await import('../index.mjs');own=await launchBrowser({headless:true});}
  return own;
 };
 const run=async(html,probe)=>{
  const b=await getBrowser();
  const page=await b.newPage(textWidthPt?{viewport:{width:Math.round(textWidthPt*96/72),height:1056}}:undefined);
  try{
   await page.emulateMedia({media:'print'});
   await page.setContent(html,{waitUntil:'load'});
   await page.evaluate(()=>document.fonts.ready.then(()=>true));
   const overflow=probe?await page.evaluate(OVERFLOW_PROBE):[];
   const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});
   return {pdf,overflow};
  }finally{await page.close();}
 };
 const render=async html=>(await run(html,false)).pdf;
 render.withOverflow=html=>run(html,true);
 render.close=async()=>{if(own){await own.close();own=null;}};
 return render;
}
