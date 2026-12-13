// Workday (<tenant>.wd<N>.myworkdayjobs.com) multi-step apply flow.
// Steps: account create / verify / sign in, then My Information, My Experience, Application Questions,
// Voluntary Disclosures, Self Identify and Review. Controls are keyed by data-automation-id; dropdowns are
// buttons with aria-haspopup="listbox" whose options render as [role=option] in a popup.
// Account passwords are generated per tenant, kept only in the injected credential store (the encrypted
// per-person vault from ../lib/vault.mjs for real runs), registered with the masking logger before use,
// and never returned.
import {generatePassword} from '../lib/vault.mjs';
import {chooseOption,textDefault,matchOption,boolOption} from '../lib/answers.mjs';
import {bodyText} from '../lib/fill.mjs';

const esc=s=>String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const IN_FLOW='[data-automation-id^="formField-legalName"], [data-automation-id="applyFlowMyInfoPage"], [data-automation-id="applyFlowMyExpPage"], [data-automation-id="applyFlowReviewPage"], [data-automation-id$="QuestionsPage"]';
const CONFIRM=/application submitted|successfully submitted|thank you for applying|we.ve received|has been submitted/i;
const VERIFY_NEEDED=/verify your (email|account)|account (is )?not (yet )?verified|activate your account|verification email/i;

export function tenantOf(spec){
 if(spec.tenant)return String(spec.tenant);
 try{return new URL(spec.url).hostname.split('.')[0];}catch{return 'workday';}
}

const loc=(p,id)=>p.locator(`[id="${id}"]`);
const exists=async(p,sel)=>(await p.locator(sel).count())>0;

async function pageId(p){
 return p.evaluate(()=>[...document.querySelectorAll('[data-automation-id^="applyFlow"]')].map(e=>e.getAttribute('data-automation-id')).find(x=>/Page$/.test(x)&&x!=='applyFlowPage')||'');
}

async function text(ctx,id,v){if(v==null||v==='')return;const l=loc(ctx.page,id);if(!await l.count())return;await l.fill('');await l.fill(String(v));ctx.log('filled',{field:id});}

async function openList(ctx,id){
 const p=ctx.page;await p.keyboard.press('Escape');
 const b=loc(p,id);await b.scrollIntoViewIfNeeded();
 for(let i=0;i<3;i++){if((await b.getAttribute('aria-expanded'))!=='true')await b.click();await ctx.pause(600);const t=await p.locator('[role="option"]:visible').allInnerTexts();if(t.length)return t.map(s=>s.replace(/\s+/g,' ').trim());}
 return [];
}

// Pick a dropdown option; `choose` gets option texts and returns the one to click (or null).
async function pick(ctx,id,choose){
 const p=ctx.page;const texts=await openList(ctx,id);const want=choose(texts);
 if(!want){await p.keyboard.press('Escape');return null;}
 const o=p.locator('[role="option"]:visible').filter({hasText:new RegExp('^\\s*'+esc(want)+'\\s*$')}).first();
 await o.scrollIntoViewIfNeeded();await o.click();await ctx.pause(400);
 ctx.log('selected',{field:id,option:want.slice(0,60)});
 return want;
}

async function promptPick(ctx,id,typed,want){
 const p=ctx.page;const l=loc(p,id);if(!await l.count())return null;
 await l.click();await l.fill('');await p.keyboard.type(String(typed),{delay:20});await p.keyboard.press('Enter');await ctx.pause(1200);
 const opts=p.locator('[data-automation-id="promptOption"]:visible');
 if(await opts.count()){let o=opts.filter({hasText:want||typed}).first();if(!await o.count())o=opts.first();const t=(await o.innerText()).trim();await o.click();await ctx.pause(500);await p.keyboard.press('Escape');ctx.log('prompt',{field:id,option:t.slice(0,60)});return t;}
 await p.keyboard.press('Tab');return 'typed';
}

async function radioByLabel(ctx,field,want){
 const lab=field.locator('label').filter({hasText:new RegExp('^\\s*'+esc(want)+'\\s*$')}).first();
 if(!await lab.count())return false;
 const id=await lab.getAttribute('for');
 if(id)await loc(ctx.page,id).check({force:true});else await lab.click({force:true});
 return true;
}

// Explicit answer for a question whose label contains q.
async function answer(ctx,q,a){
 const p=ctx.page;
 const f=p.locator('[data-automation-id^="formField-"]').filter({has:p.locator('label,legend',{hasText:q})}).first();
 if(!await f.count())return false;
 if(await f.locator('input[type=radio]').count()){const labels=await f.locator('label').allInnerTexts();const o=a===true||a===false?boolOption(labels,a):matchOption(labels,a);return o?radioByLabel(ctx,f,o):false;}
 const btn=f.locator('button[aria-haspopup="listbox"]').first();
 if(await btn.count()){const id=await btn.getAttribute('id');return !!(await pick(ctx,id,t=>a===true||a===false?boolOption(t,a):matchOption(t,a)));}
 if(await f.locator('input[type=checkbox]').count()){if(a!==false)await f.locator('input[type=checkbox]').first().check({force:true});return true;}
 const ta=f.locator('textarea, input[type=text]').first();
 if(await ta.count()){await ta.fill(String(a));return true;}
 return false;
}

// Sheet-driven defaults for every visible unanswered dropdown, radio group and text field.
async function defaults(ctx){
 const p=ctx.page;let n=0;
 const items=await p.locator('[data-automation-id^="formField-"]').evaluateAll(fs=>fs.filter(f=>f.offsetParent).map(f=>{
  const label=(f.querySelector('label,legend')?.innerText||'').replace(/\s+/g,' ').trim();
  const btn=f.querySelector('button[aria-haspopup="listbox"]');
  const radios=[...f.querySelectorAll('input[type=radio]')];
  const t=f.querySelector('textarea, input[type=text]');
  return {fid:f.getAttribute('data-automation-id'),label,required:/\*/.test(label)||!!f.querySelector('[aria-required="true"],[required]'),
   list:btn&&/^\s*select one\s*$/i.test(btn.innerText)?btn.id:null,
   radio:radios.length&&!radios.some(r=>r.checked)?radios.map(r=>(document.querySelector(`label[for="${r.id}"]`)?.innerText||'').trim()):null,
   text:t&&!t.value&&!t.getAttribute('aria-haspopup')&&!t.closest('[data-automation-id*="date"]')&&!t.closest('[data-automation-id="formField-source"]')?t.id:null};
 }));
 for(const it of items){
  if(it.list||it.radio||it.text){const d0=chooseOption(it.label,[],ctx.sheet);if(d0.kind==='human_question')ctx.block('needs_human:human_verification_question',{question:it.label.slice(0,120)});}
  if(it.list){
   let d=null;
   const got=await pick(ctx,it.list,t=>{d=chooseOption(it.label,t,ctx.sheet,{required:it.required});return d.option;});
   if(got){n++;if(d.kind==='demographic')ctx.log('demographic',{category:d.key,via:d.via});}
   else if(it.required)ctx.unanswered.push({question:it.label.slice(0,120),reason:d?.reason||'unanswered_required'});
  }else if(it.radio){
   const d=chooseOption(it.label,it.radio,ctx.sheet,{required:it.required});
   if(d.option&&await radioByLabel(ctx,p.locator(`[data-automation-id="${it.fid}"]`),d.option))n++;
   else if(it.required)ctx.unanswered.push({question:it.label.slice(0,120),reason:d.reason||'unanswered_required'});
  }else if(it.text){
   const v=textDefault(it.label,ctx.sheet);
   if(v!=null){await loc(p,it.text).fill(String(v));ctx.log('text_default',{question:it.label.slice(0,60)});n++;}
   else if(it.required)ctx.unanswered.push({question:it.label.slice(0,120),reason:'no_text_default'});
  }
 }
 return n;
}

async function defaultPasses(ctx,max=3){for(let i=0;i<max;i++){await ctx.pause(500);if(!(await defaults(ctx)))break;}}

// Checkbox groups (race multi-select, disability status) resolved decline-first.
async function checkboxDemographic(ctx,fieldId,category){
 const p=ctx.page;const f=p.locator(`[data-automation-id="${fieldId}"]`);
 if(!await f.count())return;
 const items=await f.locator('input[type=checkbox]').evaluateAll(es=>es.map(e=>({id:e.id,c:e.checked,l:(document.querySelector(`label[for="${e.id}"]`)?.innerText||'').trim()})));
 if(!items.length||items.some(i=>i.c))return;
 const label=(await f.locator('label,legend').first().innerText().catch(()=>''))||category;
 const d=chooseOption(`${category} ${label}`,items.map(i=>i.l),ctx.sheet,{required:true});
 const it=d.option&&items.find(i=>i.l===d.option);
 if(!it){ctx.unanswered.push({question:label.slice(0,120),reason:d.reason||`demographic_${category}_no_option`});return;}
 await loc(p,it.id).check({force:true});
 ctx.log('demographic',{category:d.key,via:d.via});
}

async function howDidYouHear(ctx){
 const p=ctx.page;const f=p.locator('[data-automation-id="formField-source"]');
 if(!await f.count())return;
 const pref=[ctx.sheet.preferences?.how_did_you_hear,/company'?s? (web)?site|career(s)? (site|page|website)|corporate website|^website$/i,/job board|online job/i,/^other$/i,/other/i].filter(Boolean);
 const btn=f.locator('button[aria-haspopup="listbox"]');
 if(await btn.count()){await pick(ctx,await btn.first().getAttribute('id'),t=>matchOption(t,pref)||t[0]);return;}
 if(await f.locator('[data-automation-id="selectedItem"]').count())return;
 const inp=f.locator('input').first();if(!await inp.count()||!(await inp.isVisible()))return;
 await inp.click();await ctx.pause(800);
 for(let lvl=0;lvl<3;lvl++){
  const opts=(await p.locator('[data-automation-id="promptOption"]:visible').allInnerTexts()).map(s=>s.trim()).filter(Boolean);
  if(!opts.length)break;
  const want=matchOption(opts,pref)||opts[0];
  await p.locator('[data-automation-id="promptOption"]:visible').filter({hasText:new RegExp('^\\s*'+esc(want)+'\\s*$')}).first().click();
  ctx.log('source',{option:want.slice(0,60)});await ctx.pause(800);
  if(await f.locator('[data-automation-id="selectedItem"]').count())break;
 }
 await p.keyboard.press('Escape');
}

async function startApply(ctx){
 const p=ctx.page;
 for(const sel of ['[data-automation-id="continueButton"]','[data-automation-id="adventureButton"]']){if(await exists(p,sel)){await p.locator(sel).first().click();await ctx.pause(4000);break;}}
 const man=p.locator('[data-automation-id="applyManually"]').first();
 if(await man.count()){await man.click();await ctx.pause(4000);}
}

async function account(ctx){
 const p=ctx.page,store=ctx.credentialStore,tenant=tenantOf(ctx.spec);
 let verifiedOnce=false;
 for(let k=0;k<6;k++){
  if(await exists(p,IN_FLOW))return;
  const create=await exists(p,'[data-automation-id="verifyPassword"]');
  const pw=await exists(p,'[data-automation-id="password"]');
  if(!create&&!pw)return;
  let rec=await store.get(tenant);
  if(rec?.password)ctx.addSecret(rec.password);
  if(create&&!rec?.created){
   const password=rec?.password||generatePassword();
   ctx.addSecret(password);
   rec={email:ctx.sheet.identity.email,password,created:false};
   await store.set(tenant,rec);
   await p.fill('[data-automation-id="email"]',rec.email);
   await p.fill('[data-automation-id="password"]',password);
   await p.fill('[data-automation-id="verifyPassword"]',password);
   const cb=p.locator('[data-automation-id="createAccountCheckbox"]');if(await cb.count())await cb.check({force:true});
   await p.locator('[data-automation-id="createAccountSubmitButton"]').first().click({force:true});
   await ctx.pause(6000);
   await store.set(tenant,{...rec,created:true,created_at:new Date().toISOString()});
   ctx.log('workday_account_created',{tenant});
   continue;
  }
  if(create&&rec){const sl=p.locator('[data-automation-id="signInLink"]');if(await sl.count()){await sl.first().click();await ctx.pause(2000);continue;}}
  if(pw&&!rec)ctx.block('needs_human:workday_account_without_credentials',{tenant});
  if(pw&&rec){
   await p.fill('[data-automation-id="email"]',rec.email);
   await p.fill('[data-automation-id="password"]',rec.password);
   await p.locator('[data-automation-id="signInSubmitButton"]').first().click({force:true});
   await ctx.pause(6000);
   const t=await bodyText(p);
   if(VERIFY_NEEDED.test(t.slice(0,3000))&&!(await exists(p,IN_FLOW))){
    if(verifiedOnce)ctx.block('needs_human:workday_account_verification',{tenant});
    const v=await ctx.requestEmailVerification({kind:'link',purpose:'workday_account_verification'});
    if(!v.link)ctx.block('needs_human:workday_account_verification',{tenant});
    verifiedOnce=true;
    await p.goto(v.link,{waitUntil:'domcontentloaded'});await ctx.pause(3000);
    await store.set(tenant,{...rec,verified:true,verified_at:new Date().toISOString()});
    await p.goto(ctx.spec.url,{waitUntil:'domcontentloaded'});await ctx.pause(3000);
    await startApply(ctx);
    continue;
   }
   if(/incorrect|invalid (email|password|credentials)|wrong password/i.test(t.slice(0,3000))&&!(await exists(p,IN_FLOW)))ctx.block('needs_human:workday_sign_in_failed',{tenant});
   const cont=p.locator('[data-automation-id="continueButton"], [data-automation-id="applyManually"]').first();
   if(await cont.count()){await cont.click();await ctx.pause(4000);}
   continue;
  }
  return;
 }
}

const monthYear=s=>{const m=String(s||'').match(/^(\d{4})-(\d{2})/);return m?m[2]+m[1]:'';};

async function myInfo(ctx){
 const p=ctx.page,s=ctx.sheet,a=s.address||{};
 await p.keyboard.press('Escape');
 await howDidYouHear(ctx);
 const prev=p.locator('[data-automation-id="formField-candidateIsPreviousWorker"]');
 if(await prev.count()&&typeof s.conflicts?.previously_employed==='boolean')await radioByLabel(ctx,prev,s.conflicts.previously_employed?'Yes':'No');
 if(await exists(p,'[id="country--country"]')&&/select/i.test(await loc(p,'country--country').innerText())&&a.country)await pick(ctx,'country--country',t=>matchOption(t,a.country));
 await text(ctx,'name--legalName--firstName',s.identity.first_name);
 await text(ctx,'name--legalName--lastName',s.identity.last_name);
 await text(ctx,'address--addressLine1',a.line1);
 await text(ctx,'address--city',a.city);
 if(await exists(p,'[id="address--countryRegion"]')&&a.region)await pick(ctx,'address--countryRegion',t=>matchOption(t,a.region));
 await text(ctx,'address--postalCode',a.postal_code);
 await text(ctx,'address--regionSubdivision1',a.county);
 if(await exists(p,'[id="phoneNumber--phoneType"]'))await pick(ctx,'phoneNumber--phoneType',t=>matchOption(t,[s.identity.phone_type||'Mobile','Mobile','Cell']));
 await text(ctx,'phoneNumber--phoneNumber',s.identity.phone_digits);
 for(const [q,v] of Object.entries(ctx.spec.myinfo||{}))if(!(await answer(ctx,q,v)))ctx.log('answer_not_applied',{question:q.slice(0,80)});
}

async function myExperience(ctx){
 const p=ctx.page,s=ctx.sheet;
 const fi=p.locator('input[type=file]').first();
 if(ctx.spec.resume_path&&await fi.count()&&!(await exists(p,'[data-automation-id="file-upload-successful"]'))){await fi.setInputFiles(ctx.spec.resume_path);ctx.log('uploaded',{field:'resume'});await ctx.pause(4000);}
 await text(ctx,'socialNetworkAccounts--linkedInAccount',s.links?.linkedin);
 const jobs=s.experience||[];let ji=0;
 for(const jt of await p.locator('[id$="--jobTitle"]').evaluateAll(es=>es.map(e=>e.id))){
  const base=jt.replace(/--jobTitle$/,'');if(await loc(p,jt).inputValue())continue;
  const j=jobs[ji++];if(!j){ctx.unanswered.push({question:'work experience',reason:'no_experience_in_answer_sheet'});break;}
  await text(ctx,jt,j.title);await text(ctx,`${base}--companyName`,j.company);await text(ctx,`${base}--location`,j.location);
  const cw=loc(p,`${base}--currentlyWorkHere`);if(j.current&&await cw.count()&&!(await cw.isChecked()))await cw.check({force:true});
  await ctx.pause(300);
  const sm=loc(p,`${base}--startDate-dateSectionMonth-input`);if(await sm.count()&&j.start){await sm.focus();await p.keyboard.type(monthYear(j.start),{delay:40});}
  const em=loc(p,`${base}--endDate-dateSectionMonth-input`);if(!j.current&&await em.count()&&j.end){await em.focus();await p.keyboard.type(monthYear(j.end),{delay:40});}
  await text(ctx,`${base}--roleDescription`,j.description);
 }
 const edus=s.education||[];let ei=0;
 const degree=async(base,e)=>{if(await exists(p,`[id="${base}--degree"]`))await pick(ctx,`${base}--degree`,t=>matchOption(t,[e.degree,e.degree_level].filter(Boolean)));};
 for(const sn of await p.locator('[id$="--schoolName"]').evaluateAll(es=>es.map(e=>e.id))){
  const base=sn.replace(/--schoolName$/,'');if(await loc(p,sn).inputValue())continue;
  const e=edus[ei++];if(!e)break;
  await text(ctx,sn,e.school);await degree(base,e);
  if(await exists(p,`[id="${base}--fieldOfStudy"]`)&&e.field_of_study)await promptPick(ctx,`${base}--fieldOfStudy`,e.field_of_study,e.field_of_study);
  const fy=loc(p,`${base}--firstYearAttended-dateSectionYear-input`);if(await fy.count()&&e.start_year){await fy.focus();await p.keyboard.type(String(e.start_year),{delay:40});}
  const ly=loc(p,`${base}--lastYearAttended-dateSectionYear-input`);if(await ly.count()&&e.end_year){await ly.focus();await p.keyboard.type(String(e.end_year),{delay:40});}
 }
 for(const sid of await p.locator('[id$="--school"]').evaluateAll(es=>es.map(e=>e.id))){
  const base=sid.replace(/--school$/,'');if(await loc(p,sid).inputValue())continue;
  const e=edus[ei++];if(!e)break;
  await promptPick(ctx,sid,e.school,e.school);await degree(base,e);
  if(await exists(p,`[id="${base}--fieldOfStudy"]`)&&e.field_of_study)await promptPick(ctx,`${base}--fieldOfStudy`,e.field_of_study,e.field_of_study);
 }
}

async function questionsPage(ctx,map){
 for(const [q,a] of Object.entries(map||{}))if(!(await answer(ctx,q,a)))ctx.log('answer_not_applied',{question:q.slice(0,80)});
 await defaultPasses(ctx,4);
}

async function disclosures(ctx){
 const p=ctx.page;
 for(const [q,a] of Object.entries(ctx.spec.disclosures||{}))if(!(await answer(ctx,q,a)))ctx.log('answer_not_applied',{question:q.slice(0,80)});
 await defaultPasses(ctx,3);
 await checkboxDemographic(ctx,'formField-ethnicityMulti','race');
 if(ctx.sheet.consents?.accept_application_terms===true){
  for(const cb of await p.locator('[data-automation-id^="formField-"]').filter({hasText:/consent|agree|terms|acknowledge/i}).locator('input[type=checkbox]').all())if(!(await cb.isChecked()))await cb.check({force:true});
 }
}

async function selfIdentify(ctx){
 const p=ctx.page;
 const nm=p.locator('[data-automation-id="formField-name"] input[type=text], input[data-automation-id="name"]').first();
 if(await nm.count()&&!(await nm.inputValue()))await nm.fill(ctx.sheet.identity.full_name);
 const dt=p.locator('[data-automation-id="dateSectionMonth-input"]').first();
 if(await dt.count()&&!(await dt.inputValue())){const d=new Date();await dt.focus();await p.keyboard.type(String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0')+d.getFullYear(),{delay:40});}
 await defaultPasses(ctx,3);
 await checkboxDemographic(ctx,'formField-disabilityStatus','disability');
}

async function next(ctx){
 const p=ctx.page;
 await p.locator('[data-automation-id="pageFooterNextButton"]').click();
 await ctx.pause(3000);
 const errs=await p.locator('[data-automation-id="errorMessage"]:visible, [data-automation-id="errorHeading"]:visible, [role="alert"]:visible').allInnerTexts();
 return errs.map(s=>s.replace(/\s+/g,' ').trim()).filter(s=>s&&!/success/i.test(s));
}

async function fill(ctx){
 const p=ctx.page;
 await startApply(ctx);
 await ctx.checkVerification('workday_start');
 await account(ctx);
 let last='',repeats=0;
 for(let step=0;step<14;step++){
  let pid=await pageId(p);
  for(let w=0;w<10&&!pid;w++){await ctx.pause(1000);pid=await pageId(p);}
  ctx.log('workday_page',{page:pid});
  await ctx.checkVerification(pid||'workday_unknown');
  if(pid===last){if(++repeats>1)ctx.block('needs_human:workday_stuck',{page:pid});}else repeats=0;
  last=pid;
  if(pid==='applyFlowMyInfoPage')await myInfo(ctx);
  else if(pid==='applyFlowMyExpPage')await myExperience(ctx);
  else if(/QuestionsPage$/.test(pid))await questionsPage(ctx,ctx.spec.questions);
  else if(pid==='applyFlowVoluntaryDisclosuresPage')await disclosures(ctx);
  else if(pid==='applyFlowSelfIdentifyPage')await selfIdentify(ctx);
  else if(pid==='applyFlowReviewPage'){ctx.log('workday_review_reached',{});return;}
  else ctx.block('needs_human:workday_unknown_page',{page:pid||'none'});
  if(ctx.unanswered.length)ctx.block('needs_human:unanswered_required',{page:pid,questions:ctx.unanswered.map(u=>u.question)});
  const errs=await next(ctx);
  if(errs.length)ctx.block('needs_human:workday_validation',{page:pid,errors:errs.slice(0,5).map(e=>e.slice(0,160))});
 }
 ctx.block('needs_human:workday_too_many_steps',{});
}

async function submit(ctx){
 const p=ctx.page;
 await p.locator('[data-automation-id="pageFooterNextButton"]').click();
 await ctx.pause(8000);
 return {confirmed:CONFIRM.test(await bodyText(p))};
}

export default {platform:'workday',matches:u=>/myworkdayjobs\.com|myworkdaysite\.com|\.wd\d+\./i.test(u),fill,submit,checkMissing:false,tenantOf,loadDelayMs:4000};
