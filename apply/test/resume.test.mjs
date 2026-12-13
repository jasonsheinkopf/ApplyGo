// Resume pipeline tests without a browser. Run by `npm run check`. Fictional fixture data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
 validateProfile,validateSpec,tailorResume,factCheck,FactCheckError,buildResumeHtml,buildTailoredResume,contentFromTailoredDoc,
 validateContent,normalizeContent,traceToSource,assertTraceToSource,ContentTraceError,contentFromMasters,masterSources,MastersError,
 TEMPLATE,templateFingerprint,renderTemplateHtml,fitTemplate,nextDrop,droppableUnits,OnePageError,buildResume,writeResumeFiles,
 qaResume,qaResumeFile,ResumeQaError,pdfFontNames,manifestPathFor,MANIFEST_SCHEMA,sha256,countPdfPages,headlineFamily,
} from '../resume/index.mjs';
import {parseArgs,loadContent} from '../resume/cli.mjs';
import {fileURLToPath} from 'node:url';
import {contactParts} from '../../neon/functions/src/applygo-mcp/resume-bases.mjs';

const load=async n=>JSON.parse(await readFile(new URL(`./fixtures/${n}`,import.meta.url),'utf8'));
const profile=()=>load('resume-profile.fixture.json');
const spec=()=>load('resume-spec.fixture.json');
const masters=()=>load('resume-masters.fixture.json');
const tailorEntries=()=>load('resume-tailor.fixture.json');

// Minimal PDF with n Letter pages in Chromium's uncompressed page-tree shape, embedding `fonts`.
const fakePdf=(n,{fonts=['AAAAAA+Carlito-Regular','BAAAAA+Carlito-Bold'],box='0 0 612 792'}={})=>Buffer.from(`%PDF-1.4\n1 0 obj\n<</Type /Pages\n/Count ${n}\n/Kids [${Array.from({length:n},(_,i)=>`${i+3} 0 R`).join(' ')}]>>\nendobj\n`+
 Array.from({length:n},(_,i)=>`${i+3} 0 obj\n<</Type /Page\n/Parent 1 0 R\n/MediaBox [${box}]>>\nendobj\n`).join('')+
 fonts.map((f,i)=>`${n+3+i} 0 obj\n<</Type /FontDescriptor\n/FontName /${f}>>\nendobj\n`).join('')+'%%EOF\n','latin1');

// Page estimate from the rendered HTML: a fixed number of lines per page. Stands in for Chromium so
// the fit logic is tested deterministically.
function estimatingRenderer({linesPerPage=40}={}){
 const calls=[];
 const toPdf=async html=>{
  calls.push(html);
  const count=re=>(html.match(re)||[]).length;
  const lines=4+count(/<li>/g)*1.2+count(/<h2>/g)*1.5+count(/class="role"/g)+count(/class="edu"/g);
  return fakePdf(Math.max(1,Math.ceil(lines/linesPerPage)));
 };
 return {toPdf,calls};
}

// QA without poppler, so fake PDFs are judged on the pure-JS checks only.
const qaNoPoppler=args=>qaResume({...args,pdfinfo:async()=>null,textBox:async()=>null});

// A content document with `extra` fictional low-priority bullets per role.
async function longContent(extra){
 const c=contentFromMasters(await masters(),{entry:(await tailorEntries())['example-fde']});
 for(const r of c.sections.find(s=>s.id==='experience').items)
  for(let i=0;i<extra;i++)r.bullets.push({text:`Maintained shared Python tooling for the data team, release ${i}.`,priority:9});
 return c;
}

test('profile and spec validation reject malformed input and unknown references',async()=>{
 const p=await profile();
 assert.equal(validateProfile(p),p);
 assert.throws(()=>validateProfile({schema_version:1,identity:{},experience:[]}),/identity.name is required.*experience must be a non-empty array/);
 const dup=structuredClone(p);dup.experience[1].bullets[0].id='lumen-pipeline';
 assert.throws(()=>validateProfile(dup),/duplicate id lumen-pipeline/);
 assert.throws(()=>validateSpec({schema_version:1,lead_highlight:{text:'Did things.'}},p),/must cite at least one/);
 assert.throws(()=>validateSpec({schema_version:1,lead_highlight:{text:'x',evidence:['nope']}},p),/unknown id nope/);
 assert.throws(()=>validateSpec({schema_version:1,bullet_order:{'role-lumen':['copper-cost']}},p),/unknown bullet copper-cost/);
 assert.throws(()=>validateSpec({schema_version:1,skills_order:['Cooking']},p),/unknown skill group Cooking/);
});

test('tailoring orders bullets by explicit order, then emphasis, then priority, and never rewrites them',async()=>{
 const p=await profile();
 const d=tailorResume(p,await spec());
 assert.equal(d.headline.source,'spec');
 assert.deepEqual(d.experience[1].bullets.map(b=>b.id),['copper-streaming','copper-cost','copper-docs']);
 assert.deepEqual(d.experience[0].bullets.map(b=>b.id),['lumen-pipeline','lumen-warehouse','lumen-mentor','lumen-oncall']);
 assert.deepEqual(d.skills.map(g=>g.group),['Data','Languages','Practice']);
 for(const r of d.experience)for(const b of r.bullets)assert.equal(b.text,p.experience.find(e=>e.id===r.id).bullets.find(x=>x.id===b.id).text);
 assert.ok(d.experience[0].bullets[0].protected,'lead-highlight evidence is protected from drops');
 assert.equal(tailorResume(p,{schema_version:1}).headline.source,'profile');
});

test('fact check passes the fixture spec',async()=>{
 const r=factCheck(tailorResume(await profile(),await spec()),await profile());
 assert.deepEqual(r.issues,[]);
 assert.ok(r.ok);
});

test('fact check fails a spec that adds an unsupported metric',async()=>{
 const p=await profile();
 const s=await spec();
 s.lead_highlight.text='Cut failed pipeline runs by 65% across 120 sources at Lumen Orchard Analytics.';
 const r=factCheck(tailorResume(p,s),p);
 assert.equal(r.ok,false);
 assert.deepEqual(r.issues.map(i=>[i.path,i.kind]),[['lead_highlight','unsupported_number']]);
 assert.match(r.issues[0].detail,/65 is not in cited evidence lumen-pipeline/);
 assert.throws(()=>buildResumeHtml({profile:p,spec:s}),e=>e instanceof FactCheckError&&/unsupported_number/.test(e.message));
 s.lead_highlight.text='Cut failed pipeline runs by 40% across 150 sources.';
 assert.match(factCheck(tailorResume(p,s),p).issues[0].detail,/150 is not in cited evidence/);
 s.lead_highlight={text:'Cut failed runs by 40% and taught data literacy to 150 students each year.',evidence:['lumen-pipeline','maple-curriculum']};
 assert.ok(factCheck(tailorResume(p,s),p).ok);
});

test('fact check flags invented tools, titles and employers in spec prose',async()=>{
 const p=await profile();
 const kinds=s=>factCheck(tailorResume(p,{schema_version:1,...s}),p).issues.map(i=>`${i.kind}:${i.detail}`);
 assert.deepEqual(kinds({headline:'Senior Data Engineer with Kubernetes and Spark'}),['unsupported_tool:spark','unsupported_tool:kubernetes']);
 assert.deepEqual(kinds({headline:'Staff Data Engineer'}),['unsupported_term:Staff']);
 assert.deepEqual(kinds({lead_highlight:{text:'Rebuilt ingestion at Globex in python and terraform.',evidence:['lumen-pipeline']}}),['unsupported_tool:terraform','unsupported_term:Globex']);
 assert.deepEqual(kinds({headline:'Data Engineer for python, airflow and dbt pipelines'}),[]);
});

test('fact check catches altered profile text and banned patterns',async()=>{
 const p=await profile();
 const d=tailorResume(p,await spec());
 d.experience[0].bullets[1].text='Moved 12 reporting marts to dbt.';
 d.experience[1].title='Chief Data Wrangler';
 const r=factCheck(d,p);
 assert.deepEqual(r.issues.map(i=>[i.path,i.kind]),[
  ['experience.role-lumen.lumen-warehouse','altered_profile_text'],
  ['experience.role-copper','altered_profile_text'],
  ['experience.role-copper','banned_pattern'],
 ]);
 assert.match(r.issues[2].detail,/retired wording "Chief Data Wrangler"; use "Senior Data Engineer"/);
 const s={schema_version:1,headline:'Data Engineer -- Python'};
 assert.deepEqual(factCheck(tailorResume(p,s),p).issues.map(i=>`${i.kind}:${i.detail}`),['banned_pattern:double hyphen']);
});

test('content model: validation rejects sections, fields and formatting the template does not own',async()=>{
 const c=contentFromMasters(await masters(),{base:'eng'});
 assert.equal(validateContent(c),c);
 const bad=(f,re)=>{const x=structuredClone(c);f(x);assert.throws(()=>validateContent(x),re);};
 bad(x=>{x.sections.push({id:'leadership',items:[{text:'Led things.'}]});},/sections\[\d\]\.id must be one of/);
 bad(x=>{x.sections[0].items[0].font='Arial';},/unknown field highlights\[0\]\.font/);
 bad(x=>{x.header.font_size=8;},/unknown field header\.font_size/);
 bad(x=>{x.style={font:'Arial'};},/unknown field style/);
 bad(x=>{x.sections=x.sections.filter(s=>s.id!=='experience');},/section experience is required/);
 bad(x=>{x.sections.push(structuredClone(x.sections[0]));},/duplicate section highlights/);
 bad(x=>{x.sections[0].items[0].text='Shipped models -- fast.';},/double hyphen/);
 bad(x=>{x.sections[0].items.forEach(i=>{i.tailored=true;});},/at most 2 items may be tailored/);
 bad(x=>{x.sections[0].items[0].priority=0;},/priority must be an integer 1-9/);
 bad(x=>{x.sections.find(s=>s.id==='experience').items[0].bullets=[];},/bullets must be a non-empty array/);
 bad(x=>{x.sections.find(s=>s.id==='skills').items=[];},/must have at least one item/);
 // The template owns the order: sections come out in template order whatever order they arrive in.
 const shuffled=structuredClone(c);shuffled.sections.reverse();
 assert.deepEqual(normalizeContent(shuffled).sections.map(s=>s.id),['highlights','experience','skills','education']);
 assert.deepEqual(normalizeContent({...shuffled,skills_first:true}).sections.map(s=>s.id),['highlights','skills','experience','education']);
});

test('masters converter maps the private masters file onto the content model without rewriting it',async()=>{
 const m=await masters();
 const before=structuredClone(m);
 const c=contentFromMasters(m,{entry:(await tailorEntries())['example-fde']});
 assert.deepEqual(m,before,'masters are not mutated');
 assert.equal(c.header.headline,'Forward Deployed Engineer');
 assert.deepEqual(c.header.contact,['avery.quill@example.test','github.com/example-avery','Springfield, OR']);
 const hl=c.sections.find(s=>s.id==='highlights').items;
 assert.deepEqual(hl[0],{label:'In the field with customers',text:'Installed and debugged sensor kits with customer engineering teams, then shipped the fixes.',priority:1,required:true,tailored:true});
 assert.equal(hl.length,5,'lead plus keep_highlights (4)');
 assert.deepEqual(hl.slice(1).map(i=>i.label),m.masters.eng.sections[0].items.slice(0,4).map(i=>i[0]));
 const roles=c.sections.find(s=>s.id==='experience').items;
 assert.deepEqual(roles.map(r=>[r.heading,r.dates]),m.masters.eng.sections[2].items.map(r=>[r[0],r[1]]));
 assert.deepEqual(roles[0].bullets.map(b=>b.text),m.masters.eng.sections[2].items[0][2]);
 // Positional priorities: later bullets and older roles drop first.
 assert.deepEqual(roles.map(r=>r.bullets.map(b=>b.priority)),[[2,3],[3]]);
 assert.deepEqual(c.sections.find(s=>s.id==='education').items,[{text:'M.S., Computer Science | Example State University',dates:'2022',required:true}]);
 const teach=contentFromMasters(m,{entry:(await tailorEntries())['example-trainer']});
 assert.equal(teach.skills_first,true);
 assert.deepEqual(normalizeContent(teach).sections.map(s=>s.id),['highlights','skills','experience','education']);
 assert.throws(()=>contentFromMasters(m,{base:'missing'}),MastersError);
 assert.throws(()=>contentFromMasters(m,{entry:{base:'eng',lead:['only one']}}),/lead must be \[label, text\]/);
 assert.throws(()=>contentFromMasters(m,{entry:{base:'eng',headline:'AI -- Engineer'}}),/double hyphen/);
 const odd=structuredClone(m);odd.masters.eng.sections[0].title='AWARDS';
 assert.throws(()=>contentFromMasters(odd,{base:'eng'}),/"AWARDS" is not a template section/);
 assert.throws(()=>contentFromMasters({...m,schema_version:2}),/schema_version must be 1/);
});

test('trace check: tailored content may select and reorder master text but not rewrite it',async()=>{
 const m=await masters();
 const sources=masterSources(m);
 const c=contentFromMasters(m,{entry:(await tailorEntries())['example-fde']});
 assert.deepEqual(traceToSource(c,sources),{ok:true,issues:[]});
 const reordered=structuredClone(c);
 const exp=reordered.sections.find(s=>s.id==='experience');exp.items[0].bullets.reverse();exp.items[0].bullets[0].priority=1;
 assert.ok(traceToSource(reordered,sources).ok);
 const rewritten=structuredClone(c);
 rewritten.sections.find(s=>s.id==='experience').items[0].bullets[0].text='Built the forecasting pipeline and cut costs by 90%.';
 rewritten.sections.find(s=>s.id==='experience').items[1].dates='2018 - 2023';
 rewritten.sections.find(s=>s.id==='skills').items[0].text='Python, Rust, Go';
 assert.deepEqual(traceToSource(rewritten,sources).issues.map(i=>[i.path,i.kind]),[
  ['skills[0]','rewritten_text'],['experience[0].bullets[0]','rewritten_text'],['experience[1].heading','untraceable']]);
 assert.throws(()=>assertTraceToSource(rewritten,sources),ContentTraceError);
 // The headline and items marked tailored are new prose by design.
 const marked=structuredClone(rewritten);
 marked.sections.find(s=>s.id==='experience').items[0].bullets[0].tailored=true;
 assert.deepEqual(traceToSource(marked,sources).issues.map(i=>i.path),['skills[0]','experience[1].heading']);
});

test('template HTML is deterministic, escaped, and carries only the template\'s formatting',async()=>{
 const c=contentFromMasters(await masters(),{entry:(await tailorEntries())['example-fde']});
 const html=renderTemplateHtml(c);
 assert.equal(html,renderTemplateHtml(structuredClone(c)));
 const golden=await readFile(new URL('./fixtures/resume-golden.html',import.meta.url),'utf8');
 assert.equal(html,golden,'regenerate apply/test/fixtures/resume-golden.html only for an intended template change');
 const m=TEMPLATE.margins_pt;
 assert.match(html,new RegExp(`@page\\{size:Letter;margin:${m.top}pt ${m.right}pt ${m.bottom}pt ${m.left}pt\\}`));
 assert.match(html,/font-family:"Calibri","Carlito"/);
 assert.match(html,/font-size:9pt/);
 assert.match(html,/color:#1F3A5F/);
 // Section order is the template's: Experience before Skills, no invented sections.
 assert.deepEqual([...html.matchAll(/<h2>([A-Z]+)<\/h2>/g)].map(x=>x[1]),['HIGHLIGHTS','EXPERIENCE','SKILLS','EDUCATION']);
 const evil=structuredClone(c);evil.sections.find(s=>s.id==='experience').items[0].bullets[0].text='Shipped <script>alert(1)</script> & more.';
 assert.match(renderTemplateHtml(evil),/Shipped &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; more\./);
 assert.equal(TEMPLATE.sizes_pt.body,9,'the template body size matches the reference resume');
 assert.ok(Object.isFrozen(TEMPLATE)&&Object.isFrozen(TEMPLATE.margins_pt));
});

test('drop order: highest priority number first, small units before whole sections, later before earlier, required never',async()=>{
 const c=normalizeContent({schema:'applygo.resume.content/v1',header:{name:'Avery Quill'},sections:[
  {id:'highlights',items:[{text:'Lead.',required:true},{text:'Second.',priority:6},{text:'Third.',priority:6}]},
  {id:'experience',items:[
   {heading:'A | One',bullets:[{text:'a1',priority:2},{text:'a2',priority:8},{text:'a3',required:true,priority:9}]},
   {heading:'B | Two',bullets:[{text:'b1',priority:9}]},
  ]},
  {id:'projects',items:[{text:'P1.',priority:6}]},
  {id:'education',items:[{text:'M.S.'}]},
 ]});
 const order=[];
 let u;
 while((u=nextDrop(c))){order.push(`${u.kind}:${u.label}`);const [si,i,j]=u.pos;const s=c.sections[si];
  if(u.kind==='section')c.sections.splice(si,1);else if(u.kind==='bullet')s.items[i].bullets.splice(j,1);else s.items.splice(i,1);}
 // b1 (priority 9) is a role's last bullet and a3 is required, so a2 (8) goes first. Then at 6:
 // items before the projects section, later item first. Highlights hold a required item, so that
 // section is never dropped whole. Required content stays.
 assert.deepEqual(order,['bullet:a2','item:Third.','item:Second.','section:projects','bullet:a1']);
 assert.deepEqual(droppableUnits(c),[]);
 assert.deepEqual(c.sections.map(s=>s.id),['highlights','experience','education']);
 assert.deepEqual(c.sections[1].items.map(r=>r.bullets.map(b=>b.text)),[['a3'],['b1']]);
});

test('one-page fit: short content renders once untouched; long content is trimmed lowest priority first',async()=>{
 const short=contentFromMasters(await masters(),{entry:(await tailorEntries())['example-fde']});
 const r1=estimatingRenderer();
 const fit=await fitTemplate(short,{toPdf:r1.toPdf});
 assert.equal(fit.pages,1);assert.equal(r1.calls.length,1);assert.deepEqual(fit.dropped,[]);
 assert.deepEqual(fit.content,normalizeContent(short));
 const long=await longContent(12);
 const before=structuredClone(long);
 const r2=estimatingRenderer();
 const fit2=await fitTemplate(long,{toPdf:r2.toPdf});
 assert.equal(fit2.pages,1);
 assert.deepEqual(long,before,'input content is not mutated');
 assert.ok(fit2.dropped.length>0);
 assert.ok(fit2.dropped.every(d=>d.priority===9&&d.kind==='bullet'),'only the priority-9 filler went');
 assert.equal(r2.calls.length,fit2.dropped.length+1,'one render per drop');
 assert.ok(fit2.attempts.slice(0,-1).every(a=>a.pages>1));
 const kept=fit2.content.sections.find(s=>s.id==='experience').items.flatMap(r=>r.bullets.map(b=>b.text));
 for(const t of short.sections.find(s=>s.id==='experience').items.flatMap(r=>r.bullets.map(b=>b.text)))assert.ok(kept.includes(t),`master bullet kept: ${t}`);
 assert.equal(fit2.content.sections.find(s=>s.id==='highlights').items[0].tailored,true,'the required lead stays');
});

test('one-page fit fails loudly when only required content is left',async()=>{
 const c=await longContent(30);
 for(const s of c.sections){s.required=true;for(const it of s.items){it.required=true;for(const b of it.bullets||[])b.required=true;}}
 await assert.rejects(fitTemplate(c,{toPdf:estimatingRenderer().toPdf}),e=>{
  assert.ok(e instanceof OnePageError);
  assert.ok(e.pages>1);
  assert.equal(e.attempts.length,1,'nothing droppable, so no second render');
  assert.match(e.message,/without dropping required content.*remaining highlights\(5 items\), experience\(32\+31 bullets\)/);
  return true;
 });
 await assert.rejects(fitTemplate(await longContent(1),{toPdf:async()=>fakePdf(2)}),OnePageError);
});

test('builder writes a PDF, HTML and a manifest the QA gate accepts',async()=>{
 const c=await longContent(12);
 const r=await buildResume({content:c,toPdf:estimatingRenderer().toPdf,qa:qaNoPoppler,now:()=>new Date('2026-10-18T00:00:00Z')});
 assert.equal(r.pages,1);assert.ok(r.qa.ok);
 assert.equal(r.manifest.schema,MANIFEST_SCHEMA);
 assert.deepEqual(r.manifest.template,templateFingerprint());
 assert.equal(r.manifest.pdf_sha256,sha256(r.pdf));
 assert.deepEqual(r.manifest.fonts,['Carlito-Bold','Carlito-Regular']);
 assert.equal(r.manifest.dropped.length,r.dropped.length);
 const dir=await mkdtemp(join(tmpdir(),'applygo-resume-'));
 const paths=await writeResumeFiles(r,{out:dir,name:'example'});
 assert.equal(paths.manifest,manifestPathFor(paths.pdf));
 assert.equal((await stat(paths.pdf)).mode&0o777,0o600,'resume files are private');
 const onDisk=await qaResumeFile({path:paths.pdf,pdfinfo:async()=>null,textBox:async()=>null});
 assert.deepEqual(onDisk.issues,[]);
 // The builder refuses to hand back a resume that fails QA (for example a fallback font).
 await assert.rejects(buildResume({content:c,toPdf:async()=>fakePdf(1,{fonts:['DejaVuSans']}),qa:qaNoPoppler}),e=>e instanceof ResumeQaError&&/non-template fonts DejaVuSans/.test(e.message));
 // Content that does not trace to the masters is refused before rendering.
 let renders=0;
 const bad=structuredClone(c);bad.sections.find(s=>s.id==='skills').items[0].text='Python, Rust';
 await assert.rejects(buildResume({content:bad,sources:masterSources(await masters()),toPdf:async()=>{renders++;return fakePdf(1);}}),ContentTraceError);
 assert.equal(renders,0);
});

test('QA gate rejects a missing, multi-page, off-template or altered resume',async()=>{
 const c=contentFromMasters(await masters(),{base:'eng'});
 const good=await buildResume({content:c,toPdf:estimatingRenderer().toPdf,qa:qaNoPoppler});
 const checks=async args=>(await qaNoPoppler({pdf:good.pdf,manifest:good.manifest,...args})).issues.map(i=>i.check);
 assert.deepEqual(await checks({}),[]);
 assert.deepEqual(await checks({pdf:null}),['pdf_missing']);
 assert.deepEqual(await checks({pdf:Buffer.from('hello')}),['not_a_pdf']);
 const two=fakePdf(2);
 assert.deepEqual(await checks({pdf:two,manifest:{...good.manifest,pdf_sha256:sha256(two)}}),['page_count']);
 assert.deepEqual(await checks({pdf:fakePdf(1,{box:'0 0 595 842'}),manifest:{...good.manifest,pdf_sha256:sha256(fakePdf(1,{box:'0 0 595 842'}))}}),['page_size']);
 const arial=fakePdf(1,{fonts:['AAAAAA+ArialMT','Calibri']});
 assert.deepEqual(await checks({pdf:arial,manifest:{...good.manifest,pdf_sha256:sha256(arial)}}),['fonts']);
 assert.deepEqual(await checks({manifest:null}),['manifest_missing']);
 assert.deepEqual(await checks({pdf:Buffer.concat([good.pdf,Buffer.from('\n')])}),['pdf_mismatch']);
 assert.deepEqual(await checks({manifest:{...good.manifest,template:{...good.manifest.template,margins_pt:{top:20,bottom:20,left:20,right:20}}}}),['template_mismatch']);
 const empty=structuredClone(good.manifest);empty.content.sections[0].items=[];
 assert.deepEqual(await checks({manifest:empty}),['content_invalid']);
 assert.deepEqual(await checks({manifest:{...good.manifest,overflow:['span.role-title: A very long heading']}}),['overflow']);
 // Margins from pdftotext when it is installed.
 const outside=await qaResume({pdf:good.pdf,manifest:good.manifest,pdfinfo:async()=>null,textBox:async()=>({words:10,xMin:20,yMin:40,xMax:560,yMax:700})});
 assert.deepEqual(outside.issues.map(i=>i.check),['margins']);
 assert.match(outside.issues[0].detail,/left 20\.0pt/);
 // Files on disk: a missing file is a failure, not an exception.
 assert.deepEqual((await qaResumeFile({path:'/nonexistent/resume.pdf'})).issues.map(i=>i.check),['pdf_missing']);
 assert.deepEqual((await qaResumeFile({path:null})).issues.map(i=>i.check),['pdf_missing']);
 assert.deepEqual(pdfFontNames(arial),['ArialMT','Calibri']);
});

test('profile and spec resumes use the same template and builder',async()=>{
 const p=await profile();
 const doc=tailorResume(p,await spec());
 const c=contentFromTailoredDoc(doc);
 assert.equal(validateContent(c),c);
 const exp=c.sections.find(s=>s.id==='experience').items;
 assert.equal(exp[0].heading,'Senior Data Engineer | Lumen Orchard Analytics, Remote');
 assert.equal(exp[0].dates,'2022 – Present');
 assert.ok(exp.every(r=>r.bullets.every(b=>b.required)),'without allow_drop no bullet may be dropped');
 assert.deepEqual(c.sections.find(s=>s.id==='highlights').items,[{text:doc.lead.text,priority:1,required:true,tailored:true}]);
 const {html}=buildResumeHtml({profile:p,spec:await spec()});
 assert.match(html,/<title>Avery Quill - Example Corp<\/title>/);
 assert.match(html,/font-family:"Calibri","Carlito"/);
 let renders=0;
 const toPdf=async()=>{renders++;return fakePdf(1);};
 const r=await buildTailoredResume({profile:p,spec:await spec(),toPdf,qa:qaNoPoppler});
 assert.equal(r.pages,1);assert.equal(renders,2,'one fit render plus one page-fill render');assert.equal(r.manifest.template.scale,1.111);assert.ok(r.factCheck.ok);
 const bad=await spec();bad.headline='Principal Data Engineer';
 renders=0;
 await assert.rejects(buildTailoredResume({profile:p,spec:bad,toPdf,qa:qaNoPoppler}),FactCheckError);
 assert.equal(renders,0,'nothing is rendered when the fact check fails');
 // An overflowing profile resume without allow_drop fails instead of losing bullets.
 await assert.rejects(buildTailoredResume({profile:p,spec:await spec(),toPdf:async()=>fakePdf(2),qa:qaNoPoppler}),OnePageError);
});

test('pure-JS page count reads the page tree and refuses unreadable PDFs',()=>{
 assert.equal(countPdfPages(fakePdf(1)),1);
 assert.equal(countPdfPages(fakePdf(3)),3);
 assert.throws(()=>countPdfPages(Buffer.from('hello')),/not a PDF/);
 assert.throws(()=>countPdfPages(Buffer.from('%PDF-1.7\n<</Type /ObjStm>>\n')),/could not read the PDF page tree/);
});

test('resume CLI argument parsing',()=>{
 assert.deepEqual(parseArgs(['--profile','p.json','--spec','s.json','--name','Example Corp']),
  {command:'build',out:'.applygo-apply/resumes',name:'Example_Corp',htmlOnly:false,profile:'p.json',spec:'s.json',input:'profile'});
 assert.equal(parseArgs(['build','--person','alex','--job','00000000-0000-4000-8000-000000000001']).input,'masters');
 assert.equal(parseArgs(['build','--person','alex','--base','eng']).input,'masters');
 assert.equal(parseArgs(['build','--content','c.json','--person','alex']).input,'content');
 assert.equal(parseArgs(['build','--masters','m.json','--tailor','t.json','--job','acme']).input,'masters');
 assert.equal(parseArgs(['build','--content','c.json','--masters','m.json']).input,'content');
 assert.equal(parseArgs(['content','--masters','m.json','--base','eng']).command,'content');
 assert.deepEqual(parseArgs(['qa','--pdf','r.pdf']),{command:'qa',out:'.applygo-apply/resumes',name:'resume',htmlOnly:false,pdf:'r.pdf'});
 assert.throws(()=>parseArgs(['--spec','s.json']),/--profile and --spec are required together/);
 assert.throws(()=>parseArgs(['build','--masters','m.json']),/needs --job or --base/);
 assert.throws(()=>parseArgs(['build','--person','alex']),/needs --job or --base/);
 assert.throws(()=>parseArgs(['build','--masters','m.json','--job','x']),/--job needs --person/);
 assert.throws(()=>parseArgs(['build','--content','c.json','--profile','p.json','--spec','s.json']),/exactly one input/);
 assert.throws(()=>parseArgs(['content','--content','c.json']),/content needs --person or --masters/);
 assert.throws(()=>parseArgs(['qa']),/qa needs --pdf/);
 assert.throws(()=>parseArgs(['--bogus']),/unknown argument/);
});

// A stand-in for the ApplyGo MCP session: answers get_resume_bases and get_resume_tailoring the way the
// tools do, from the fictional fixture masters.
// The person's profile as career.person holds it; the server builds the contact parts with contactParts.
const PROFILE={full_name:'Avery Quill',email:'avery.quill@example.test',phone:'+1 555 010 0199',location:'Springfield, OR',links:{github:'https://github.com/example-avery'}};
async function fakeClient({tailoring=null,rule=null}={}){
 const m=await masters(),calls=[];
 const bases=Object.entries(m.masters).map(([base_key,b],i)=>({base_key,label:null,active:true,version:i+2,master_doc_id:'fixtureDoc0123456789',master_doc_revision:`rev-${base_key}`,
  content:{headline:b.headline,skills_first:b.skills_first===true,sections:b.sections},headline_rule:rule}));
 return {calls,call:async(tool,args)=>{
  calls.push([tool,args]);
  if(tool==='get_resume_bases')return {contract:'resume_base_v1',person_id:args.person_id,bases,
   contact:{...PROFILE,parts:contactParts(PROFILE)}};
  if(tool==='get_resume_tailoring')return {contract:'resume_tailoring_v1',person_id:args.person_id,job_id:args.job_id,tailoring:tailoring&&{base_key:tailoring.base,tailoring:tailoring.entry}};
  throw new Error('unexpected tool '+tool);
 }};
}
test('the builder reads bases, contact and the job tailoring from the database, with --masters/--tailor files as overrides',async()=>{
 const job='00000000-0000-4000-8000-000000000001';
 const {base,...entry}=(await tailorEntries())['example-fde'];
 const client=await fakeClient({tailoring:{base,entry}});
 const {content}=await loadContent(parseArgs(['build','--person','alex','--job',job]),{client});
 assert.deepEqual(client.calls.map(c=>c[0]),['get_resume_bases','get_resume_tailoring']);
 assert.deepEqual(client.calls[0][1],{person_id:'alex',include_content:true});
 assert.equal(content.header.name,'Avery Quill');
 assert.deepEqual(content.header.contact,['avery.quill@example.test','+1 555 010 0199','github.com/example-avery','Springfield, OR'],'the contact line comes from the person profile, phone and location included');
 assert.match(renderTemplateHtml(content),/avery\.quill@example\.test \| \+1 555 010 0199 \| github\.com\/example-avery \| Springfield, OR/);
 assert.equal(content.header.headline,'Forward Deployed Engineer');
 assert.deepEqual(content.source,{kind:'masters',base:'eng',base_version:2,master_doc_revision:'rev-eng'},'the build records the base version and Doc revision');
 assert.deepEqual(content.job,{key:job});
 const fromFiles=(await loadContent(parseArgs(['build','--masters',fileURLToPath(new URL('./fixtures/resume-masters.fixture.json',import.meta.url)),'--tailor',fileURLToPath(new URL('./fixtures/resume-tailor.fixture.json',import.meta.url)),'--job','example-fde']),{client:{call:()=>assert.fail('no database call')}})).content;
 assert.deepEqual(fromFiles.sections,content.sections,'the same tailoring from files builds the same content');
 // A stored content document is checked against every base, and the headline follows the base rule.
 const doc=contentFromMasters(await masters(),{base:'eng'});doc.header.headline='Developer Relations Engineer';delete doc.source;
 const rule={title:'Applied AI Engineer',focus:{educator:{phrase:'& Technical Trainer',match:['developer relations','teach']}}};
 const r=await loadContent(parseArgs(['build','--person','alex','--job',job]),{client:await fakeClient({tailoring:{base:'eng',entry:{content:doc}},rule})});
 assert.equal(r.content.header.headline,'Applied AI Engineer & Technical Trainer');
 assert.equal(r.sources.length,2);
 // Nothing stored yet: a clear stop, never another person's or a built-in résumé.
 await assert.rejects(loadContent(parseArgs(['build','--person','alex','--job',job]),{client:await fakeClient()}),/no tailoring is stored for job/);
 const empty={call:async t=>t==='get_resume_bases'?{bases:[],contact:{full_name:'Avery Quill',parts:['a@example.test']}}:assert.fail()};
 await assert.rejects(loadContent(parseArgs(['build','--person','alex','--base','eng']),{client:empty}),/no résumé bases are stored/);
});

test('resume dates render in one style whatever the masters used', async () => {
  const {normalizeDates} = await import('../resume/content.mjs');
  assert.equal(normalizeDates('July 2020 - June 2023'), 'Jul 2020 – Jun 2023');
  assert.equal(normalizeDates('Jun 2023 – Aug 2023'), 'Jun 2023 – Aug 2023');
  assert.equal(normalizeDates('Sept. 2019 to present'), 'Sep 2019 – Present');
  assert.equal(normalizeDates('Nov 2024 — current'), 'Nov 2024 – Present');
  assert.equal(normalizeDates('2009-2020'), '2009 – 2020');
  assert.equal(normalizeDates(''), '');
});

test('page fill keeps the largest type scale that still fits and QA accepts it',async()=>{
 const p=await profile();
 // 10pt body overflows to two pages, 9.5pt fits: the builder must land on scale 1.056.
 const toPdf=async html=>fakePdf(/font-size:10pt;line-height/.test(html)?2:1);
 const r=await buildTailoredResume({profile:p,spec:await spec(),toPdf,qa:qaNoPoppler});
 assert.equal(r.manifest.template.scale,1.056);
 assert.equal(r.manifest.template.sizes_pt.body,9.5);
 assert.equal(r.qa.ok,true);
});

test('headline_rule turns a job-title headline into the real title plus a focus phrase for the person\'s own families',async()=>{
 const m=structuredClone(await masters());
 const entry=(await tailorEntries())['example-fde'];
 assert.equal(contentFromMasters(m,{entry}).header.headline,'Forward Deployed Engineer','no rule: the entry headline is kept');
 m.headline_rule={title:'Applied AI Engineer',focus:{
  customer:{phrase:'Customer-Facing AI',match:['forward[- ]?deploy','solutions? engineer']},
  educator:{phrase:'& Technical Trainer',match:['developer relations','train(ing|er)\\b']},
  default:'Agents & Evals'}};
 assert.equal(contentFromMasters(m,{entry}).header.headline,'Applied AI Engineer · Customer-Facing AI');
 assert.equal(contentFromMasters(m,{entry:{...entry,headline:'Developer Relations Engineer'}}).header.headline,'Applied AI Engineer & Technical Trainer');
 assert.equal(contentFromMasters(m,{entry:{...entry,headline:'Machine Learning Engineer'}}).header.headline,'Applied AI Engineer · Agents & Evals');
 // A family without patterns matches its own name; a base's own rule wins over the top-level one.
 m.masters.eng.headline_rule={title:'Data Engineer',focus:{data_platform:'Platform'}};
 assert.equal(contentFromMasters(m,{entry:{...entry,headline:'Data Platform Lead'}}).header.headline,'Data Engineer · Platform');
 assert.equal(contentFromMasters(m,{entry:{...entry,headline:'Analyst'}}).header.headline,'Data Engineer','no match and no default: the title alone');
 // No built-in families: without a rule nothing is rewritten, and a bad pattern is refused.
 assert.equal(headlineFamily('Forward Deployed Engineer',null),'default');
 m.masters.eng.headline_rule={title:'Data Engineer',focus:{x:{phrase:'X',match:['(']}}};
 assert.throws(()=>contentFromMasters(m,{base:'eng'}),/invalid match pattern/);
});
