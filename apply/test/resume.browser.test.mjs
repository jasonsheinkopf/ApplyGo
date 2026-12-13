// Real Chromium PDF tests for the resume template, builder and QA gate, on fictional fixtures.
// Requires playwright and the template font (Calibri or its metric twin Carlito, Debian/Ubuntu
// package fonts-crosextra-carlito). CI's browser job installs both; set
// APPLYGO_APPLY_REQUIRE_BROWSER=1 to fail instead of skipping when playwright is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {loadPlaywright} from './helpers.mjs';
import {launchBrowser,runApplication} from '../index.mjs';
import {buildResume,writeResumeFiles,createChromiumPdfRenderer,countPdfPages,pdfinfoPages,pdfTextBox,renderTemplateHtml,contentFromMasters,
 fitTemplate,OnePageError,qaResume,qaResumeFile,TEMPLATE,templateFingerprint,scaledTemplate,textWidthPt,buildTailoredResume,sha256} from '../resume/index.mjs';

const pw=await loadPlaywright();
if(!pw&&process.env.APPLYGO_APPLY_REQUIRE_BROWSER==='1')throw new Error('playwright is required for resume browser tests');
const skip=pw?false:'playwright not installed';

const load=async n=>JSON.parse(await readFile(new URL(`./fixtures/${n}`,import.meta.url),'utf8'));
let browser,render;
test.before(async()=>{if(skip)return;browser=await launchBrowser();render=createChromiumPdfRenderer({browser,textWidthPt:textWidthPt()}).withOverflow;});
test.after(async()=>{if(browser)await browser.close();});

const fixtureContent=async()=>contentFromMasters(await load('resume-masters.fixture.json'),{entry:(await load('resume-tailor.fixture.json'))['example-fde']});
// The fixture content padded with fictional low-priority bullets so it overflows one page.
async function longContent(extraPerRole,{priority=9}={}){
 const c=await fixtureContent();
 for(const r of c.sections.find(s=>s.id==='experience').items)
  for(let i=0;i<extraPerRole;i++)r.bullets.push({text:`Maintained the shared Python and SQL tooling used by the data team, with tests and documentation for release ${i}.`,priority});
 return c;
}

test('short content renders to one page untouched and passes the QA gate',{skip},async()=>{
 const r=await buildResume({content:await fixtureContent(),browser});
 assert.equal(r.pages,1);
 assert.equal(r.attempts.filter(a=>!a.scale).length,1,'one fit render; page-fill renders are extra');
 assert.deepEqual(r.dropped,[]);
 assert.equal(countPdfPages(r.pdf),1);
 const info=await pdfinfoPages(r.pdf);
 if(info!=null)assert.equal(info,1);
 assert.ok(r.qa.ok,JSON.stringify(r.qa.issues));
 assert.ok(r.manifest.fonts.length&&r.manifest.fonts.every(f=>TEMPLATE.pdf_fonts.test(f)),`template fonts only: ${r.manifest.fonts}`);
 assert.deepEqual(r.manifest.overflow,[]);
 const box=await pdfTextBox(r.pdf);
 if(box){
  const m=TEMPLATE.margins_pt;
  assert.ok(box.xMin>=m.left-1.5&&box.yMin>=m.top-1.5&&box.xMax<=612-m.right+1.5,`text inside the margins: ${JSON.stringify(box)}`);
 }
});

test('long content is trimmed to one page by dropping the lowest-priority bullets only',{skip},async()=>{
 const c=await longContent(22);
 const r=await buildResume({content:c,browser});
 assert.equal(r.pages,1);
 assert.ok(r.dropped.length>0,'the padded resume overflowed, so content was dropped');
 assert.ok(r.dropped.every(d=>d.kind==='bullet'&&d.priority===9),'only filler bullets went');
 const kept=r.manifest.content.sections.find(s=>s.id==='experience').items.flatMap(x=>x.bullets.map(b=>b.text));
 for(const t of (await fixtureContent()).sections.find(s=>s.id==='experience').items.flatMap(x=>x.bullets.map(b=>b.text)))assert.ok(kept.includes(t));
 const info=await pdfinfoPages(r.pdf);
 if(info!=null)assert.equal(info,1);
 assert.ok(r.qa.ok,JSON.stringify(r.qa.issues));
 // Type size and margins never change: the manifest carries the template fingerprint unchanged.
 assert.deepEqual(r.manifest.template.sizes_pt,{...TEMPLATE.sizes_pt});
});

test('pure-JS page count matches pdfinfo on a multi-page Chromium PDF',{skip},async()=>{
 const {pdf}=await render(renderTemplateHtml(await longContent(20)));
 const n=countPdfPages(pdf);
 assert.ok(n>1,`expected an overflowing render, got ${n}`);
 const info=await pdfinfoPages(pdf);
 if(info!=null)assert.equal(n,info);
});

test('content that cannot fit without dropping required content fails loudly',{skip},async()=>{
 await assert.rejects(fitTemplate(await longContent(20,{priority:1}).then(c=>{for(const r of c.sections.find(s=>s.id==='experience').items)for(const b of r.bullets)b.required=true;return c;}),{toPdf:render}),
  e=>e instanceof OnePageError&&e.pages>1&&/required content/.test(e.message));
});

test('QA gate rejects a two-page PDF, an off-template font and a missing manifest; the apply engine refuses to submit them',{skip},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-resume-'));
 const good=await buildResume({content:await fixtureContent(),browser});
 const paths=await writeResumeFiles(good,{out:dir,name:'good'});
 assert.ok((await qaResumeFile({path:paths.pdf})).ok);
 // A two-page render recorded with an honest manifest still fails on page count.
 const {pdf:twoPages}=await render(renderTemplateHtml(await longContent(20)));
 const two=await qaResume({pdf:twoPages,manifest:{...good.manifest,pages:countPdfPages(twoPages),pdf_sha256:sha256(twoPages)}});
 assert.ok(two.issues.some(i=>i.check==='page_count'));
 // A fallback font (the template font replaced) fails the font check.
 const {pdf:serif}=await render(renderTemplateHtml(await fixtureContent()).replace(/font-family:"Calibri","Carlito"/,'font-family:"DejaVu Serif",serif'));
 const font=await qaResume({pdf:serif,manifest:{...good.manifest,pdf_sha256:sha256(serif)}});
 assert.deepEqual(font.issues.map(i=>i.check),['fonts']);
 // Submit refusal end to end: no form is opened for a resume that fails QA.
 await writeFile(join(dir,'two.pdf'),twoPages);
 const answers=await load('answers.fixture.json');
 for(const path of [join(dir,'two.pdf'),join(dir,'missing.pdf')]){
  const r=await runApplication({spec:{url:'https://boards.greenhouse.io/example/jobs/1',resume_path:path},answers,submit:true,browser,outDir:dir});
  assert.equal(r.status,'needs_human:resume_qa_failed',path);
  assert.deepEqual(r.screenshots,[]);
 }
});

test('profile and spec resumes render through the same template',{skip},async()=>{
 const r=await buildTailoredResume({profile:await load('resume-profile.fixture.json'),spec:await load('resume-spec.fixture.json'),browser});
 assert.equal(r.pages,1);
 assert.ok(r.qa.ok,JSON.stringify(r.qa.issues));
 assert.deepEqual(r.manifest.template,templateFingerprint(scaledTemplate(r.manifest.template.scale)));
});
