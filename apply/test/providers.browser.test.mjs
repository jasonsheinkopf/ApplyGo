// Browser tests against recorded-structure, fictional HTML fixtures served from 127.0.0.1.
// Requires playwright. CI's browser job installs it; set APPLYGO_APPLY_REQUIRE_BROWSER=1 to fail
// instead of skipping when it is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {startFixtureServer,fixtureAnswers,tempDir,fictionalResume,captureLogger,loadPlaywright} from './helpers.mjs';
import {runApplication,launchBrowser,memoryCredentialStore,openCredentialVault} from '../index.mjs';
import {createLogger} from '../lib/safety.mjs';
import {questions} from '../lib/fill.mjs';

const pw=await loadPlaywright();
if(!pw&&process.env.APPLYGO_APPLY_REQUIRE_BROWSER==='1')throw new Error('playwright is required for apply browser tests');
const skip=pw?false:'playwright not installed';

let server,browser,dir,resume,answers;
test.before(async()=>{
 if(skip)return;
 server=await startFixtureServer();browser=await launchBrowser();
 dir=await tempDir();resume=await fictionalResume(dir);answers=await fixtureAnswers();
});
test.after(async()=>{if(browser)await browser.close();if(server)await server.close();});

// The fixture resume is a stub file, so these form tests pass the resume QA gate explicitly. The gate
// itself is tested in engine.test.mjs (refusal) and resume.browser.test.mjs (real PDFs).
const passingResumeQa=async()=>({ok:true,issues:[]});

async function run(spec,opts={}){
 const cap=captureLogger(createLogger);
 let snapshot=null;
 const result=await runApplication({spec:{resume_path:resume,...spec},answers:opts.answers||answers,submit:!!opts.submit,browser,outDir:dir,timeScale:0.05,
  logger:cap.logger,emailVerification:opts.emailVerification,credentialStore:opts.credentialStore,emailTimeoutMs:5000,resumeQa:opts.resumeQa||passingResumeQa,
  inspect:opts.inspect?async page=>{snapshot=await opts.inspect(page);}:null});
 return {result,logs:cap.text(),snapshot};
}

const values=page=>page.evaluate(()=>{
 const o={};
 document.querySelectorAll('input,select,textarea').forEach(e=>{const k=e.id||e.name;if(!k||e.type==='file')return;
  if(e.type==='radio'||e.type==='checkbox'){if(e.checked)o[e.name||k]=(document.querySelector(`label[for="${e.id}"]`)?.innerText||e.value).trim();return;}
  o[k]=e.tagName==='SELECT'?e.options[e.selectedIndex]?.textContent:e.value;});
 document.querySelectorAll('.select__single-value').forEach(e=>{const i=e.closest('.select__control')?.querySelector('input');if(i)o[i.id]=e.textContent;});
 document.querySelectorAll('input[data-chosen]').forEach(i=>{o[i.id||i.name]=i.dataset.chosen;});
 return o;
});

test('greenhouse dry run maps fields, declines demographics first and leaves the honeypot empty',{skip},async()=>{
 const {result,snapshot}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-dry',
  answers:{question_1003:'A fictional reason for applying.'}},{inspect:values});
 assert.equal(result.status,'dry_run_complete',JSON.stringify(result));
 assert.equal(result.platform,'greenhouse');
 assert.equal(result.submitted_at,null);
 assert.ok(result.started_at&&result.finished_at);
 assert.ok(result.screenshots.some(s=>s.endsWith('gh-dry-filled.png')&&existsSync(s)));
 assert.equal(snapshot.first_name,'Avery');
 assert.equal(snapshot.last_name,'Quill');
 assert.equal(snapshot.email,'avery.quill@example.test');
 assert.equal(snapshot.country,'United States');
 assert.equal(snapshot.phone,'+1 555-010-0123');
 assert.equal(snapshot.question_1001,'https://www.linkedin.com/in/example-avery');
 assert.equal(snapshot.question_1002,'https://avery.example.test');
 assert.equal(snapshot.hp_website,'','honeypot must stay empty');
 assert.equal(snapshot.question_1003,'A fictional reason for applying.');
 assert.equal(snapshot.question_1004,'No','sponsorship from the answer sheet');
 assert.equal(snapshot.question_1005,'Yes','work authorization from the answer sheet');
 assert.equal(snapshot['job_application[gender]'],'Decline To Self Identify');
 assert.equal(snapshot['job_application[hispanic_ethnicity]'],'No','truthful fallback when no decline option exists');
 assert.equal(snapshot.veteran_status,"I don't wish to answer");
 assert.equal(snapshot['job_application[disability_status]'],'I do not want to answer');
 assert.equal(snapshot['candidate-location'],'Springfield, Oregon, United States','location default: the sheet city, preferring its region');
 assert.equal(snapshot['school--0'],'Example State University','education from the sheet');
 assert.equal(snapshot['degree--0'],"Master's Degree");
 assert.equal(snapshot['discipline--0'],'Computer Science');
 assert.equal(snapshot['start-year--0'],'2018');
 assert.equal(snapshot['end-year--0'],'2020');
 assert.equal(server.records.get('greenhouse-form'),undefined,'dry run never submits');
});

test('greenhouse education: no text in number inputs, no unmatched school; both are gaps, not a crash',{skip},async()=>{
 const a=structuredClone(answers);
 a.education=[{...a.education[0],school:'Unlisted Institute of Examples',start_year:undefined}];
 a.text_answers={'Start date year':'next spring'};
 const {result,snapshot}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-education',answers:{question_1003:'A fictional reason.'}},
  {answers:a,submit:true,inspect:values});
 assert.equal(result.status,'needs_human:missing_required',JSON.stringify(result));
 assert.ok(result.screenshots.some(p=>p.endsWith('gh-education-filled.png')),'the run reaches the filled screenshot');
 for(const q of ['School*','Start date year'])assert.ok(result.missing_required.includes(q),`${q} in ${JSON.stringify(result.missing_required)}`);
 assert.ok(!result.missing_required.includes('Location (City)*'));
 assert.ok(result.unanswered.some(u=>u.question==='Start date year'&&u.reason==='answer_not_numeric'),JSON.stringify(result.unanswered));
 assert.equal(snapshot['start-year--0'],'');
 assert.equal(snapshot['school--0'],'','no suggestion matched, so nothing was picked');
 assert.equal(snapshot['degree--0'],"Master's Degree");
 assert.equal(result.submitted_at,null);
});

test('greenhouse: a Location (City) search with no suggestion for the sheet city stays a gap; spec.selects still wins',{skip},async()=>{
 const a=structuredClone(answers);a.address.city='Shelbyville';
 const {result,snapshot}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-location',answers:{question_1003:'A fictional reason.'}},{answers:a,inspect:values});
 assert.equal(result.status,'needs_human:missing_required',JSON.stringify(result));
 assert.deepEqual(result.missing_required,['Location (City)*']);
 assert.equal(snapshot['candidate-location'],'');
 const named=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-location-spec',answers:{question_1003:'A fictional reason.'},
  selects:{'candidate-location':'Salem'}},{answers:a,inspect:values});
 assert.equal(named.result.status,'dry_run_complete',JSON.stringify(named.result));
 assert.equal(named.snapshot['candidate-location'],'Salem, Oregon, United States');
});

test('greenhouse submit hands the emailed security code to the hook and masks it in logs',{skip},async()=>{
 const calls=[];
 const {result,logs}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-submit',answers:{question_1003:'A fictional reason.'}},
  {submit:true,emailVerification:async req=>{calls.push(req);return {code:'FX12CD34'};}});
 assert.equal(result.status,'submitted',JSON.stringify(result));
 assert.ok(result.submitted_at);
 assert.equal(calls.length,1);
 assert.equal(calls[0].kind,'code');
 assert.equal(calls[0].email,'avery.quill@example.test');
 assert.equal(server.records.get('greenhouse-code')?.length,1);
 assert.doesNotMatch(logs,/FX12CD34/);
 assert.doesNotMatch(JSON.stringify(result),/FX12CD34/);
});

test('greenhouse without an email hook stops with needs_human instead of guessing',{skip},async()=>{
 const {result}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-nocode',answers:{question_1003:'A fictional reason.'}},{submit:true});
 assert.equal(result.status,'needs_human:email_verification_code');
});

test('a visible reCAPTCHA checkbox stops the run as captcha_blocked and is never clicked',{skip},async()=>{
 const before=server.records.get('greenhouse-form')?.length||0;
 const {result}=await run({url:`${server.base}/greenhouse.html?captcha=1`,platform:'greenhouse',tag:'gh-captcha',answers:{question_1003:'A fictional reason.'}},{submit:true});
 assert.equal(result.status,'captcha_blocked');
 assert.equal(result.reason,'recaptcha_checkbox');
 assert.equal(server.records.get('greenhouse-form')?.length||0,before,'blocked runs never submit');
});

test('workday creates an account, follows the emailed verify link, fills every step and submits; passwords never reach logs',{skip},async()=>{
 const store=memoryCredentialStore();const calls=[];
 const {result,logs}=await run({url:`${server.base}/workday.html`,platform:'workday',tenant:'examplecorp',tag:'wd-submit',
  questions:{'Why are you interested':'A fictional answer about the role.'}},
  {submit:true,credentialStore:store,emailVerification:async req=>{calls.push(req);return {link:`${server.base}/workday-verify.html`};}});
 assert.equal(result.status,'submitted',JSON.stringify(result));
 assert.equal(result.platform,'workday');
 assert.deepEqual(calls.map(c=>c.kind),['link']);
 const acct=await store.get('examplecorp');
 assert.ok(acct.created&&acct.verified&&acct.password.length>=16);
 assert.ok(!logs.includes(acct.password),'generated password must not appear in logs');
 assert.doesNotMatch(JSON.stringify(result),/password/i);
 const [sent]=server.records.get('workday-submit');
 assert.equal(sent.MyInfo['name--legalName--firstName'],'Avery');
 assert.equal(sent.MyInfo['address--countryRegion'],'Oregon');
 assert.equal(sent.MyInfo['phoneNumber--phoneType'],'Mobile');
 assert.equal(sent.MyInfo['phoneNumber--phoneNumber'],'5550100123');
 assert.equal(sent.MyInfo.source,'Company Website');
 assert.equal(sent.MyInfo.candidateIsPreviousWorker,'No');
 assert.equal(sent.MyExp['resume-file'],'uploaded');
 assert.equal(sent.MyExp['workExperience-1--jobTitle'],'Research Engineer');
 assert.equal(sent.MyExp['education-1--degree'],"Master's Degree");
 assert.equal(sent.Questions['q-sponsor'],'No');
 assert.equal(sent.Questions['q-auth'],'Yes');
 assert.equal(sent.Questions['q-relative'],'No');
 assert.equal(sent.Questions['q-salary'],'Open to discussing a competitive range');
 assert.equal(sent.Disclosures['q-gender'],'I do not wish to answer');
 assert.equal(sent.Disclosures['q-hispanic'],'No');
 assert.equal(sent.Disclosures['ethnicityMulti-0'],'Asian','race checkbox falls back truthfully when no decline option exists');
 assert.equal(sent.Disclosures['q-veteran'],'I do not wish to self-identify');
 assert.equal(sent.Disclosures.terms,'on');
 assert.equal(sent.SelfIdentify['si-name'],'Avery Quill');
 assert.equal(sent.SelfIdentify['disabilityStatus-2'],'I do not want to answer');
});

test('workday dry run stops at Review without submitting',{skip},async()=>{
 const before=server.records.get('workday-submit')?.length||0;
 const {result,snapshot}=await run({url:`${server.base}/workday.html`,platform:'workday',tenant:'examplecorp-dry',tag:'wd-dry',
  questions:{'Why are you interested':'A fictional answer.'}},
  {credentialStore:memoryCredentialStore(),emailVerification:async()=>({link:`${server.base}/workday-verify.html`}),
   inspect:p=>p.evaluate(()=>!!document.querySelector('[data-automation-id="applyFlowReviewPage"]'))});
 assert.equal(result.status,'dry_run_complete',JSON.stringify(result));
 assert.equal(snapshot,true);
 assert.equal(server.records.get('workday-submit')?.length||0,before);
});

test('an "are you human" question is never answered: needs_human:human_verification_question',{skip},async()=>{
 const {result,snapshot}=await run({url:`${server.base}/greenhouse.html?human=1`,platform:'greenhouse',tag:'gh-human',answers:{question_1003:'A fictional reason.'}},
  {submit:true,inspect:p=>p.evaluate(()=>document.getElementById('question_robot')?.value)});
 assert.equal(result.status,'needs_human:human_verification_question');
 assert.equal(snapshot,'');
 assert.equal(result.submitted_at,null);
});

test('missing required answers stop the run before submit',{skip},async()=>{
 const before=server.records.get('greenhouse-form')?.length||0;
 const {result}=await run({url:`${server.base}/greenhouse.html`,platform:'greenhouse',tag:'gh-missing'},{submit:true});
 assert.equal(result.status,'needs_human:missing_required');
 assert.ok(result.missing_required.some(q=>/interested/i.test(q)));
 assert.equal(result.submitted_at,null);
 assert.equal(server.records.get('greenhouse-form')?.length||0,before);
});

const OFFICE_NO='No, I am not located near an office';
const ashbySpec=tag=>({platform:'ashby',tag,radios:{'_team':'Research','_office':OFFICE_NO,'_updates':'By Email'},dates:{'Earliest start date':'01/15/2027'}});
const RELOCATE='Are you willing and able to relocate to Springfield?*';
// A sheet without the facts the form needs: no city or location, no relocation answer.
const thinAnswers=()=>{const a=structuredClone(answers);delete a.address.city;delete a.location_display;delete a.preferences.willing_to_relocate;return a;};

test('ashby maps system fields, yes/no buttons, radios, combos and decline-first demographics, then submits',{skip},async()=>{
 const {result}=await run({...ashbySpec('ashby-submit'),url:`${server.base}/ashby.html`},{submit:true});
 assert.equal(result.status,'submitted',JSON.stringify(result));
 assert.ok(result.notes.includes('passive_captcha_present'),'invisible reCAPTCHA badge is noted');
 const [sent]=server.records.get('ashby-form').slice(-1);
 assert.equal(sent._systemfield_name,'Avery Quill');
 assert.equal(sent._systemfield_email,'avery.quill@example.test');
 assert.equal(sent['9f2_phone'],'+1 555-010-0123');
 assert.equal(sent['9f2_linkedin'],'https://www.linkedin.com/in/example-avery');
 assert.equal(sent.yesno['Will you now or in the future require visa sponsorship?*'],'No');
 assert.equal(sent.yesno['Are you open to working on-site three days a week?*'],'Yes');
 assert.equal(sent['4d1e_team'],'Research');
 assert.equal(sent['7c41a2e0_9b3d_office'],OFFICE_NO);
 assert.equal(sent.yesno[RELOCATE],'Yes','the late conditional question is answered from the relocation rule');
 assert.equal(sent['2e9f6b10_51ac_updates'],'By Email');
 assert.equal(sent.date,'01/15/2027');
 assert.equal(sent['4d1e_location'],'Springfield, Oregon, United States','location default: the sheet city, preferring its region');
 assert.equal(sent['5b0d_window'],undefined,'the off-screen trap control stays untouched');
 assert.equal(sent.gender,'Decline to self-identify');
 assert.equal(sent.race,'Decline to self-identify');
 assert.equal(sent.eeo_veteran,'I am not a protected veteran','fallback used only because no decline option exists');
});

test('ashby: transparent radio groups and an asterisk drawn by CSS are found as required questions',{skip},async()=>{
 const {result,snapshot}=await run({platform:'ashby',tag:'ashby-discover',url:`${server.base}/ashby.html`,radios:{'_team':'Research'}},
  {answers:thinAnswers(),inspect:async p=>(await questions(p)).map(q=>({kind:q.kind,name:q.name||q.id,label:q.label,required:q.required,visible:q.visible,honeypot:q.honeypot}))});
 const byName=n=>snapshot.find(q=>q.name.endsWith(n));
 assert.deepEqual(byName('_office'),{kind:'radio',name:'7c41a2e0_9b3d_office',label:"Are you located near one of Example Corp's US offices?",required:true,visible:true,honeypot:false});
 assert.equal(byName('_updates').required,true);assert.equal(byName('_updates').visible,true);
 assert.equal(byName('4d1e_location').kind,'combo');assert.equal(byName('4d1e_location').required,true);
 assert.equal(byName('_window').visible,false,'the off-screen trap control stays hidden');
 assert.equal(byName('_window').honeypot,true);
 assert.equal(result.status,'needs_human:missing_required',JSON.stringify(result));
 for(const re of [/^Location$/,/US offices/,/receive updates/])assert.ok(result.missing_required.some(q=>re.test(q)),`${re} in ${JSON.stringify(result.missing_required)}`);
 assert.ok(!result.missing_required.some(q=>/contact window/i.test(q)));
 for(const re of [/US offices/,/receive updates/])assert.ok(result.unanswered.some(u=>re.test(u.question)&&u.reason==='unanswered_required'),`${re} in ${JSON.stringify(result.unanswered)}`);
 assert.equal(result.unanswered.filter(u=>/receive updates/.test(u.question)).length,1,'listed once across default passes');
});

test('ashby: required questions the sheet cannot answer stop the run before submit',{skip},async()=>{
 const before=server.records.get('ashby-form')?.length||0;
 const {result}=await run({platform:'ashby',tag:'ashby-gaps',url:`${server.base}/ashby.html`,radios:{'_team':'Research','_office':OFFICE_NO}},{answers:thinAnswers(),submit:true});
 assert.equal(result.status,'needs_human:missing_required',JSON.stringify(result));
 for(const q of ['Location','How would you prefer to receive updates about your application?*',RELOCATE])assert.ok(result.missing_required.includes(q),`${q} in ${JSON.stringify(result.missing_required)}`);
 assert.ok(result.unanswered.some(u=>u.question===RELOCATE&&u.reason==='no_answer_for_relocate'),JSON.stringify(result.unanswered));
 assert.equal(result.submitted_at,null);
 assert.equal(server.records.get('ashby-form')?.length||0,before,'never clicks Submit on an incomplete form');
});

test('ashby: a yes/no question that appears after a radio pick is found by spec.yesno',{skip},async()=>{
 const {result,snapshot}=await run({...ashbySpec('ashby-late'),url:`${server.base}/ashby.html`,yesno:{'willing and able to relocate':false}},
  {inspect:p=>p.evaluate(()=>Object.fromEntries([...document.querySelectorAll('._fieldEntry_f1')].map(f=>[f.querySelector('label').innerText,f.querySelector('button[aria-pressed=true]')?.innerText]).filter(([,v])=>v)))});
 assert.equal(result.status,'dry_run_complete',JSON.stringify(result));
 assert.equal(snapshot[RELOCATE],'No','the job spec answer wins over the relocation rule');
});

test('ashby spam rejection after submit is captcha_blocked, not a retry',{skip},async()=>{
 const before=server.records.get('ashby-form')?.length||0;
 const {result}=await run({...ashbySpec('ashby-spam'),combos:{'Location':'Springfield'},url:`${server.base}/ashby.html?spam=1`},{submit:true});
 assert.equal(result.status,'captcha_blocked');
 assert.equal(result.reason,'bot_score_rejected');
 assert.equal(server.records.get('ashby-form').length,before+1,'exactly one submit click');
});

test('lever fills named fields, cards and EEO selects; an hCaptcha challenge after submit returns captcha_blocked',{skip},async()=>{
 const {result,snapshot}=await run({url:`${server.base}/lever.html`,platform:'lever',tag:'lever',text:{'cards[c0ffee][field1]':'A fictional reason.'}},{inspect:values});
 assert.equal(result.status,'dry_run_complete',JSON.stringify(result));
 assert.equal(snapshot['lv-name'],'Avery Quill');
 assert.equal(snapshot['lv-loc'],'Springfield, OR');
 assert.equal(snapshot['lv-org'],'Example Labs');
 assert.equal(snapshot['lv-li'],'https://www.linkedin.com/in/example-avery');
 assert.equal(snapshot['cards[c0ffee][field0]'],'Yes','relocation from the answer sheet');
 assert.equal(snapshot['lv-g'],'Decline to self-identify');
 assert.equal(snapshot['lv-v'],'Decline to self-identify');
 const sub=await run({url:`${server.base}/lever.html`,platform:'lever',tag:'lever-submit',text:{'cards[c0ffee][field1]':'A fictional reason.'}},{submit:true});
 assert.equal(sub.result.status,'captcha_blocked');
 assert.equal(sub.result.reason,'hcaptcha_challenge');
 assert.ok(sub.result.submitted_at,'the submit click is recorded before the challenge appeared');
});

test('gem matches label-only inputs, picks a location suggestion and submits',{skip},async()=>{
 const {result}=await run({url:`${server.base}/gem.html`,platform:'gem',tag:'gem',questions:{'willing to travel':'Yes, travel up to 25% works for me.'}},{submit:true});
 assert.equal(result.status,'submitted',JSON.stringify(result));
 const [sent]=server.records.get('gem-form');
 assert.equal(sent['First name *'],'Avery');
 assert.equal(sent['Email *'],'avery.quill@example.test');
 assert.equal(sent['Location *'],'Springfield, Oregon, United States');
 assert.equal(sent.file,'uploaded');
 assert.equal(sent['g-sp'],'No');
});

test('gem: an "are you human" text question is never answered',{skip},async()=>{
 const {result,snapshot}=await run({url:`${server.base}/gem.html?human=1`,platform:'gem',tag:'gem-human',questions:{'willing to travel':'Yes.'}},
  {submit:true,inspect:p=>p.evaluate(()=>document.getElementById('human-q')?.value)});
 assert.equal(result.status,'needs_human:human_verification_question');
 assert.equal(snapshot,'');
});

test('gem: missing required answers stop the run before submit',{skip},async()=>{
 const {result}=await run({url:`${server.base}/gem.html`,platform:'gem',tag:'gem-missing'},{submit:true});
 assert.equal(result.status,'needs_human:missing_required');
 assert.ok(result.missing_required.some(q=>/travel/i.test(q)));
 assert.equal(result.submitted_at,null);
});

test('workday without a verify link stops with needs_human',{skip},async()=>{
 const {result}=await run({url:`${server.base}/workday.html`,platform:'workday',tenant:'examplecorp-noverify',tag:'wd-noverify'},{credentialStore:memoryCredentialStore()});
 assert.equal(result.status,'needs_human:email_verification_link');
});

test('workday stores its account in the encrypted per-person vault; the file holds no plaintext secret',{skip},async()=>{
 const path=join(dir,'vault.json');
 const vault=openCredentialVault({path,personId:'person-fixture',key:'fixture-only-vault-key-0001',keyring:async()=>null});
 const {result,logs}=await run({url:`${server.base}/workday.html`,platform:'workday',tenant:'examplecorp-vault',tag:'wd-vault',
  questions:{'Why are you interested':'A fictional answer about the role.'}},
  {credentialStore:vault,emailVerification:async()=>({link:`${server.base}/workday-verify.html`})});
 assert.equal(result.status,'dry_run_complete',JSON.stringify(result));
 assert.deepEqual(await vault.listTenants(),['examplecorp-vault']);
 const acct=await vault.get('examplecorp-vault');
 assert.ok(acct.created&&acct.verified&&acct.created_at&&acct.verified_at&&acct.password.length>=20);
 assert.ok(!logs.includes(acct.password),'generated password must not appear in logs');
 const raw=await readFile(path,'utf8');
 assert.ok(!raw.includes(acct.password)&&!raw.includes(acct.email),'vault file is encrypted');
 assert.equal((await stat(path)).mode&0o777,0o600);
});
