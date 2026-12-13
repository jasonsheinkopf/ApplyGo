// ApplyGo resumes: one template, one content model, one builder, one QA gate.
//
//   content model (./content.mjs)  what the tailoring step produces: words and priorities only
//   template (./template.mjs)      every font, size, color, margin and the section order
//   fit (./fit.mjs)                one page by dropping lowest-priority content, never by shrinking
//   builder (./build.mjs)          content -> PDF + HTML + manifest; fails loudly
//   QA gate (./qa.mjs)             the apply engine refuses to submit a resume that fails it
//
// Content comes from the person's résumé bases and per-job tailoring, read from their ApplyGo database
// (./masters.mjs, ./database.mjs), from a profile and tailoring spec with a claim-level fact check
// (./tailor.mjs, ./factcheck.mjs), or directly from a tailoring step that writes the content model.

import {tailorResume,contentFromTailoredDoc} from './tailor.mjs';
import {assertFactCheck} from './factcheck.mjs';
import {renderTemplateHtml} from './template.mjs';
import {buildResume} from './build.mjs';

export {validateProfile,profileEvidence} from './profile.mjs';
export {validateSpec,tailorResume,contentFromTailoredDoc} from './tailor.mjs';
export {factCheck,assertFactCheck,FactCheckError,bannedPatternIssues,TOOL_LEXICON} from './factcheck.mjs';
export {CONTENT_SCHEMA,SECTION_IDS,SECTION_TITLES,REQUIRED_SECTIONS,SECTION_DROP_PRIORITY,DEFAULT_PRIORITY,MAX_TAILORED_ITEMS,
 validateContent,normalizeContent,orderedSections,allText,traceToSource,assertTraceToSource,ContentTraceError} from './content.mjs';
export {contentFromMasters,masterSources,validateMasters,MastersError} from './masters.mjs';
export {mastersFromDatabase,loadFromDatabase} from './database.mjs';
export {headlineFor,headlineFamily,headlineFamilies} from './headline.mjs';
export {TEMPLATE,templateFingerprint,scaledTemplate,FILL_SCALES,templateCss,renderTemplateHtml,escapeHtml} from './template.mjs';
export {fitTemplate,nextDrop,applyDrop,droppableUnits,OnePageError} from './fit.mjs';
export {buildResume,writeResumeFiles,textWidthPt} from './build.mjs';
export {qaResume,qaResumeFile,assertResumeQa,ResumeQaError,pdfFontNames,pdfMediaBoxes,pdfTextBox,manifestPathFor,MANIFEST_SCHEMA,sha256} from './qa.mjs';
export {countPdfPages,pdfinfoPages,createChromiumPdfRenderer} from './pdf.mjs';

// Profile + spec -> fact-checked template HTML without a browser (no page guarantee).
export function buildResumeHtml({profile,spec}){
 const doc=tailorResume(profile,spec);
 const factCheck=assertFactCheck(doc,profile);
 const content=contentFromTailoredDoc(doc);
 return {html:renderTemplateHtml(content,{title:[profile.identity.name,spec.job?.company].filter(Boolean).join(' - ')}),doc,content,factCheck};
}

// Profile + spec -> fact-checked one-page PDF in the template. Throws FactCheckError before
// rendering when a claim does not trace to the profile, and OnePageError when required content
// cannot fit on one page.
export async function buildTailoredResume({profile,spec,toPdf=null,browser=null,qa}){
 const doc=tailorResume(profile,spec);
 const factCheck=assertFactCheck(doc,profile);
 const content=contentFromTailoredDoc(doc);
 const r=await buildResume({content,toPdf,browser,title:[profile.identity.name,spec.job?.company].filter(Boolean).join(' - '),...(qa?{qa}:{})});
 return {...r,doc,factCheck};
}
