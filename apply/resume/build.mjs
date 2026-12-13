// Resume builder: content model -> one-page PDF in the template, plus the HTML it was rendered from
// and a manifest the QA gate checks. The builder fails loudly instead of producing a resume that
// would not pass QA (more than one page, a fallback font, overflowing text, content that does not
// trace to the master).

import {writeFile,mkdir,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {normalizeContent,assertTraceToSource} from './content.mjs';
import {TEMPLATE,templateFingerprint,scaledTemplate,FILL_SCALES,renderTemplateHtml} from './template.mjs';
import {fitTemplate} from './fit.mjs';
import {createChromiumPdfRenderer,countPdfPages} from './pdf.mjs';
import {qaResume,ResumeQaError,MANIFEST_SCHEMA,sha256,pdfFontNames} from './qa.mjs';

export const textWidthPt=(t=TEMPLATE)=>t.page.width_pt-t.margins_pt.left-t.margins_pt.right;

// content: the content model. sources: master content (one document or a list) the content must
// trace to; pass it whenever the content was written by a tailoring step. toPdf: optional renderer
// (tests); otherwise Chromium through Playwright, launched here or taken from `browser`.
export async function buildResume({content,sources=null,toPdf=null,browser=null,countPages=countPdfPages,title=null,now=()=>new Date(),qa=qaResume,fill=true}){
 normalizeContent(content);
 if(sources)assertTraceToSource(content,sources);
 const own=toPdf?null:createChromiumPdfRenderer({browser,textWidthPt:textWidthPt()});
 const render=toPdf||own.withOverflow;
 try{
  let fit=await fitTemplate(content,{toPdf:render,countPages,title}),template=TEMPLATE;
  // Fill: nothing had to be dropped, so try a larger type scale and keep the largest that still fits.
  if(fill&&!fit.dropped.length)for(const scale of FILL_SCALES.filter(x=>x>1)){
   const t=scaledTemplate(scale);
   const html=renderTemplateHtml(fit.content,{title,normalized:true,template:t});
   const out=await render(html);
   const pdf=Buffer.isBuffer(out)||out instanceof Uint8Array?Buffer.from(out):Buffer.from(out.pdf),overflow=Array.isArray(out?.overflow)?out.overflow:[];
   const pages=await countPages(pdf);
   fit.attempts.push({pages,dropped:0,scale});
   if(pages===1&&!overflow.length){fit={...fit,html,pdf,overflow};template=t;break;}
  }
  const manifest={
   schema:MANIFEST_SCHEMA,
   created_at:now().toISOString(),
   template:templateFingerprint(template),
   pdf_sha256:sha256(fit.pdf),
   pdf_bytes:fit.pdf.length,
   pages:fit.pages,
   fonts:pdfFontNames(fit.pdf),
   overflow:fit.overflow,
   renders:fit.attempts.length,
   dropped:fit.dropped,
   source:content.source||null,
   job:content.job||null,
   content:fit.content,
  };
  const check=await qa({pdf:fit.pdf,manifest,template});
  if(!check.ok)throw new ResumeQaError(check);
  return {html:fit.html,pdf:fit.pdf,manifest,qa:check,pages:fit.pages,dropped:fit.dropped,attempts:fit.attempts};
 }finally{if(own)await own.close();}
}

// Write <name>.pdf, <name>.html and <name>.resume.json (mode 0600: they hold resume content).
export async function writeResumeFiles(result,{out,name}){
 await mkdir(out,{recursive:true});
 const paths={pdf:join(out,`${name}.pdf`),html:join(out,`${name}.html`),manifest:join(out,`${name}.resume.json`)};
 await writeFile(paths.pdf,result.pdf);
 await writeFile(paths.html,result.html);
 await writeFile(paths.manifest,JSON.stringify(result.manifest,null,1)+'\n');
 for(const p of Object.values(paths))await chmod(p,0o600);
 return paths;
}
