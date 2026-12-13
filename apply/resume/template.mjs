// The one resume template, the product's default layout: Calibri, an 18pt navy name over a bold headline and a 9pt contact line,
// navy 10pt section headings, 9pt bullets with bold labels, bold 10pt role lines with italic gray
// dates right-aligned at the text margin, single spacing, US Letter with 0.5in top/bottom and 43pt
// left/right margins. Every number lives in TEMPLATE; content never carries formatting.
//
// The layout is fixed. The one-page fit (./fit.mjs) removes low-priority content instead of
// shrinking type or margins, so every resume has the same layout.

import {normalizeContent,SECTION_TITLES} from './content.mjs';

export const TEMPLATE=Object.freeze({
 id:'classic',
 version:1,
 page:Object.freeze({size:'Letter',width_pt:612,height_pt:792}),
 margins_pt:Object.freeze({top:36,bottom:36,left:43,right:43}),
 // Calibri where installed; Carlito is its metric-compatible open twin (fonts-crosextra-carlito).
 font_stack:Object.freeze(['Calibri','Carlito']),
 // Embedded PDF font names allowed by the QA gate. Anything else means a fallback font was used.
 pdf_fonts:/^(Calibri|Carlito)(-(Bold|Italic|BoldItalic|Regular))?$/,
 line_height:1.22, // Calibri/Carlito single spacing (ascent + descent + line gap)
 sizes_pt:Object.freeze({name:18,headline:11,contact:9,section:10,role:10,dates:9,body:9,education:10}),
 colors:Object.freeze({text:'#000000',accent:'#1F3A5F',dates:'#444444'}),
 spacing_pt:Object.freeze({contact_after:6,section_before:6,section_after:1,role_before:3,education_after:2}),
 // Bullet marker 12-13pt in, text at 30pt. In the reference layout the 11pt list glyph makes the first
 // line of each bullet taller than its wrapped lines; lead_pt reproduces that extra space.
 bullet:Object.freeze({marker_left_pt:12,text_left_pt:24,dot_pt:3,lead_pt:2.5}),
});

// Fill the page: when the content fits with room to spare, the builder re-renders at a larger
// type scale (sizes and vertical spacing grow together; page, margins, fonts and colors never change)
// and keeps the largest scale that still fits on one page. 1.111 is a 10pt body.
export const FILL_SCALES=Object.freeze([1.111,1.056,1]);
const r2=n=>Math.round(n*100)/100;
export function scaledTemplate(scale=1,t=TEMPLATE){
 if(!FILL_SCALES.includes(scale))throw new Error(`unsupported template scale ${scale}`);
 if(scale===1)return t;
 const mul=o=>Object.freeze(Object.fromEntries(Object.entries(o).map(([k,v])=>[k,r2(v*scale)])));
 return Object.freeze({...t,scale,sizes_pt:mul(t.sizes_pt),spacing_pt:mul(t.spacing_pt),bullet:Object.freeze({...t.bullet,dot_pt:r2(t.bullet.dot_pt*scale),lead_pt:r2(t.bullet.lead_pt*scale)})});
}

// What the QA gate compares against the manifest: the values that make a resume "the template".
export function templateFingerprint(t=TEMPLATE){
 return {id:t.id,version:t.version,scale:t.scale||1,page:{...t.page},margins_pt:{...t.margins_pt},font_stack:[...t.font_stack],line_height:t.line_height,sizes_pt:{...t.sizes_pt},colors:{...t.colors}};
}

export function escapeHtml(s){
 return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

const e=escapeHtml;
const labeled=it=>`<li>${it.label?`<b>${e(it.label)}:</b> `:''}${e(it.text)}</li>`;

function sectionHtml(s){
 const title=`<h2>${SECTION_TITLES[s.id]}</h2>`;
 if(s.id==='summary')return `<section class="summary">${title}${s.items.map(it=>`<p>${e(it.text)}</p>`).join('')}</section>`;
 if(s.id==='experience')return `<section class="experience">${title}${s.items.map(r=>
  `<div class="role"><div class="role-head"><span class="role-title">${e(r.heading)}</span>${r.dates?`<span class="dates">${e(r.dates)}</span>`:''}</div>`+
  `<ul>${r.bullets.map(b=>`<li>${e(b.text)}</li>`).join('')}</ul></div>`).join('')}</section>`;
 if(s.id==='education')return `<section class="education">${title}${s.items.map(it=>
  `<div class="edu"><span class="edu-text">${e(it.text)}</span>${it.dates?`<span class="dates">${e(it.dates)}</span>`:''}</div>`).join('')}</section>`;
 return `<section class="${s.id}">${title}<ul>${s.items.map(labeled).join('')}</ul></section>`;
}

export function templateCss(t=TEMPLATE){
 const {margins_pt:m,sizes_pt:z,colors:c,spacing_pt:sp,bullet:bl}=t;
 const fonts=t.font_stack.map(f=>`"${f}"`).join(',');
 return `@page{size:${t.page.size};margin:${m.top}pt ${m.right}pt ${m.bottom}pt ${m.left}pt}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:${fonts};font-size:${z.body}pt;line-height:${t.line_height};color:${c.text};overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}
header{text-align:center;margin:0 0 ${sp.contact_after}pt}
h1{font-size:${z.name}pt;font-weight:bold;color:${c.accent};margin:0;line-height:${t.line_height}}
.headline{font-size:${z.headline}pt;font-weight:bold;margin:0}
.contact{font-size:${z.contact}pt;margin:0}
h2{font-size:${z.section}pt;font-weight:bold;color:${c.accent};margin:${sp.section_before}pt 0 ${sp.section_after}pt;text-transform:uppercase}
section:first-of-type h2{margin-top:0}
p{margin:0}
ul{list-style:none;margin:0;padding:0}
li{position:relative;padding:${bl.lead_pt}pt 0 0 ${bl.text_left_pt}pt;margin:0}
li::before{content:"";position:absolute;left:${bl.marker_left_pt}pt;top:${(bl.lead_pt+(z.body*t.line_height-bl.dot_pt)/2).toFixed(2)}pt;width:${bl.dot_pt}pt;height:${bl.dot_pt}pt;border-radius:50%;background:${c.text}}
.role+.role{margin-top:${sp.role_before}pt}
.role-head,.edu{display:flex;justify-content:space-between;align-items:baseline;gap:12pt}
.role-title{font-size:${z.role}pt;font-weight:bold;min-width:0}
.edu{font-size:${z.education}pt;font-weight:bold;margin:0 0 ${sp.education_after}pt}
.edu:last-child{margin-bottom:0}
.edu-text{min-width:0}
.dates{font-size:${z.dates}pt;font-style:italic;font-weight:normal;color:${c.dates};white-space:nowrap;flex:none}`;
}

// Deterministic HTML for one resume. Content is validated and normalized first.
export function renderTemplateHtml(content,{title=null,normalized=false,template=TEMPLATE}={}){
 const c=normalized?content:normalizeContent(content);
 const h=c.header;
 const head=`<header><h1>${e(h.name)}</h1>${h.headline?`<p class="headline">${e(h.headline)}</p>`:''}${h.contact.length?`<p class="contact">${h.contact.map(e).join(' | ')}</p>`:''}</header>`;
 return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="generator" content="applygo-resume ${template.id}/${template.version}"><title>${e(title||h.name)}</title>
<style>
${templateCss(template)}
</style></head>
<body>
${head}
${c.sections.map(sectionHtml).join('\n')}
</body></html>
`;
}
