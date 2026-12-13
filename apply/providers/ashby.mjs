// Ashby (jobs.ashbyhq.com/<org>/<id>/application).
// Quirks: system fields _systemfield_name/_systemfield_email/_systemfield_resume, questions inside
// [class*="_fieldEntry"] blocks, Yes/No as buttons, location autocomplete combos, date pickers without ids,
// radio groups whose id prefix changes per load (match by name suffix) and whose inputs are transparent
// (the label is what shows), required marked by an asterisk the stylesheet draws rather than the required
// attribute, and conditional questions that appear a moment after an earlier answer. Ashby scores
// submissions with an invisible reCAPTCHA and may reject them as spam; that becomes captcha_blocked, never a retry.
import {questions,findQuestion,setText,answerByLabel,answerButtons,applyDefaults,clickButton,bodyText,byKey,pickChoice,settle,noteGap,locationDefault} from '../lib/fill.mjs';
import {isAnswered} from '../lib/discovery.mjs';
import {chooseOption,matchOption} from '../lib/answers.mjs';

const CONFIRM=/thank you|application (has been )?(received|submitted)|successfully submitted/i;
const ENTRY='[class*="_fieldEntry"]';
const DEFAULT_PASSES=3;

async function fill(ctx){
 const {sheet,spec,page}=ctx;const id=sheet.identity;
 let qs=await questions(page);
 const name=findQuestion(qs,'_systemfield_name');if(name)await setText(ctx,name,id.full_name);
 const email=findQuestion(qs,'_systemfield_email');if(email)await setText(ctx,email,id.email);
 const resume=findQuestion(qs,'_systemfield_resume')||qs.find(q=>q.kind==='file');
 if(resume&&spec.resume_path){await byKey(page,resume.key).setInputFiles(spec.resume_path);ctx.log('uploaded',{field:'resume'});await ctx.pause(3000);}
 qs=await questions(page);
 const phone=qs.find(q=>q.visible&&q.kind==='text'&&/phone/i.test(q.label+q.type));if(phone&&!phone.value&&id.phone)await setText(ctx,phone,id.phone);
 for(const [lab,v] of [['LinkedIn',sheet.links?.linkedin],['GitHub',sheet.links?.github]]){const q=findQuestion(qs,lab);if(q&&q.kind==='text'&&q.visible&&!q.value&&v)await setText(ctx,q,v);}
 const answers=Object.entries({...(spec.answers||{}),...(spec.questions||{})});
 const notApplied=[];
 for(const [k,v] of answers)if(!(await answerByLabel(ctx,k,v)))notApplied.push([k,v]);
 // Date pickers: {<label substring>: 'MM/DD/YYYY'}
 for(const [q,d] of Object.entries(spec.dates||{})){const inp=page.locator(ENTRY).filter({has:page.locator('label',{hasText:q})}).first().locator('input').first();await inp.click();await page.keyboard.type(d,{delay:30});await page.keyboard.press('Enter');await ctx.pause(400);await page.keyboard.press('Escape');ctx.log('date',{question:q.slice(0,60)});}
 // Autocomplete combos: {<label substring>: <text to type>}, first suggestion wins
 for(const [q,txt] of Object.entries(spec.combos||{})){const inp=page.locator(ENTRY).filter({has:page.locator('label',{hasText:q})}).first().locator('input[type=text], input[role=combobox], input:not([type])').first();await inp.click();await inp.fill('');await page.keyboard.type(txt,{delay:30});await ctx.pause(1500);const o=page.locator('[role=option]').first();if(!await o.count())ctx.block('needs_human:no_combo_option',{question:q.slice(0,80)});await o.click();ctx.log('combo',{question:q.slice(0,60)});}
 // Radio groups by name suffix: {<name suffix>: <option label>}
 for(const [suf,lab] of Object.entries(spec.radios||{})){const g=(await questions(page)).find(x=>x.kind==='radio'&&x.name.endsWith(suf));const o=g&&matchOption(g.options.map(x=>x.label),lab);if(!o)ctx.block('needs_human:radio_option_not_found',{question:suf});await pickChoice(ctx,g,o);}
 // A pick can reveal a conditional question a moment later: let the page settle before looking for more.
 await settle(page);
 for(const [k,v] of notApplied)await answerByLabel(ctx,k,v);
 for(const [q,a] of Object.entries(spec.yesno||{})){
  if(await answerButtons(ctx,q,a))continue;
  await settle(page);
  if(!(await answerButtons(ctx,q,a)))ctx.block('needs_human:question_not_found',{question:q.slice(0,80)});
 }
 await locationDefault(ctx,{named:Object.keys(spec.combos||{})});
 // Defaults until no new question appears (bounded): each answer may reveal another question.
 let seen=await questionSignature(page);
 for(let pass=0;pass<DEFAULT_PASSES;pass++){
  await yesNoDefaults(ctx);
  await applyDefaults(ctx);
  await settle(page);
  const now=await questionSignature(page);
  if(now===seen)break;
  seen=now;
 }
 for(const gap of requiredRadioGaps(await questions(page),ctx.sheet))noteGap(ctx,gap.question,gap.reason);
}

// The visible questions on the page, to tell whether a pass revealed a new one.
async function questionSignature(page){
 const qs=(await questions(page)).filter(q=>q.visible&&!q.honeypot).map(q=>q.key);
 const yn=(await buttonQuestions(page)).map(x=>x.label);
 return qs.join(',')+'|'+yn.join(',');
}

// Required radio groups still unanswered after the defaults, with the reason the sheet gives. The sheet
// decides; nothing here picks an option. Pure, so it is tested without a browser.
export function requiredRadioGaps(qs,sheet){
 return qs.filter(q=>q.kind==='radio'&&q.required&&q.visible&&!q.honeypot&&!isAnswered(q)).map(q=>{
  const d=chooseOption(q.label,q.options.map(o=>o.label||o.value),sheet,{required:true});
  return {question:(q.label||q.name).slice(0,120),reason:d.reason||'unanswered_required'};
 });
}

// Visible Yes/No button questions. Required when the heading carries an asterisk, typed or drawn by the
// stylesheet, or a required class.
function buttonQuestions(page){
 return page.locator(ENTRY).evaluateAll(es=>es.filter(e=>e.offsetParent).map(e=>{
  const head=e.querySelector('label,legend');
  const drawn=!!head&&['::after','::before'].some(p=>/\*/.test(getComputedStyle(head,p).content||''));
  return {label:(head?.innerText||'').replace(/\s+/g,' ').trim(),
   btns:[...e.querySelectorAll('button')].map(b=>({t:b.innerText.trim(),on:b.getAttribute('aria-pressed')==='true'||/_active|selected/i.test(b.className)})),
   required:/\*/.test(e.innerText.split('\n')[0]||'')||drawn||/(^|[\s_-])required/i.test(String(head?.className||''))};
 }).filter(x=>x.btns.length===2&&x.btns.some(b=>/^yes$/i.test(b.t))));
}

// Unanswered Yes/No button questions answered from the sheet rules.
async function yesNoDefaults(ctx){
 for(const it of (await buttonQuestions(ctx.page)).filter(x=>!x.btns.some(b=>b.on))){
  const d=chooseOption(it.label,it.btns.map(b=>b.t),ctx.sheet,{required:it.required});
  if(d.kind==='human_question')ctx.block('needs_human:human_verification_question',{question:it.label.slice(0,120)});
  if(d.option)await answerButtons(ctx,it.label,d.option);
  else if(it.required)noteGap(ctx,it.label,d.reason);
 }
}

// Required Yes/No button questions still unpressed. They have no input, so the generic pre-submit check
// cannot see them; the engine adds these to missing_required.
async function missingButtons(page){
 return (await buttonQuestions(page)).filter(x=>x.required&&!x.btns.some(b=>b.on)).map(x=>x.label.slice(0,120));
}

async function submit(ctx){
 await clickButton(ctx.page,/submit application|^submit$/i);
 await ctx.pause(10000);
 return {confirmed:CONFIRM.test(await bodyText(ctx.page))};
}

export default {platform:'ashby',matches:u=>/ashbyhq\.com/i.test(u),fill,submit,missingExtra:missingButtons};
