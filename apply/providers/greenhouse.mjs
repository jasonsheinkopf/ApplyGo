// Greenhouse (boards.greenhouse.io embed / job-boards.greenhouse.io) application forms.
// Quirks: react-select inputs for country and many questions (options have ids react-select-<id>-option-N),
// question ids like question_123, EEO radio groups or react-selects, an emailed security code after
// the first submit on some boards, and on new-style boards an education block (school--0, degree--0 and
// discipline--0 searchable combos, start-year--0 and end-year--0 number inputs) and a required Location (City)
// autocomplete that suggests nothing until you type.
import {questions,findQuestion,setText,pickCombo,answerByLabel,applyDefaults,clickButton,fillCode,bodyText,byKey,locationDefault} from '../lib/fill.mjs';
import {matchOption} from '../lib/answers.mjs';
import {isAnswered} from '../lib/discovery.mjs';

const CONFIRM=/thank you for applying|application (has been )?(received|submitted)|we.ve received your application|thanks for applying/i;
const NEEDS_CODE=/verification code was sent|security code|enter the (\d+-character )?code/i;

async function fill(ctx){
 const {sheet,spec}=ctx;const id=sheet.identity;
 let qs=await questions(ctx.page);
 const text=async(needle,v)=>{if(v==null||v==='')return;const q=findQuestion(qs,needle);if(q&&q.visible&&!q.value)await setText(ctx,q,v);};
 await text('first_name',id.preferred_name||id.first_name);
 await text('last_name',id.last_name);
 await text('email',id.email);
 const country=findQuestion(qs,'country');
 if(country&&country.kind==='combo'&&!country.singleValue)await pickCombo(ctx,country,{typed:sheet.address?.country_short||'United States',choose:t=>matchOption(t,[sheet.address?.country_short||'United States',sheet.address?.country].filter(Boolean))||t[0]});
 qs=await questions(ctx.page);
 await text('phone',id.phone);
 const resume=qs.find(q=>q.kind==='file'&&/resume/i.test(q.id+q.name+q.label));
 if(resume&&spec.resume_path){await byKey(ctx.page,resume.key).setInputFiles(spec.resume_path);ctx.log('uploaded',{field:'resume'});await ctx.pause(1500);}
 const cover=qs.find(q=>q.kind==='file'&&/cover/i.test(q.id+q.name+q.label));
 if(cover&&spec.cover_letter_path)await byKey(ctx.page,cover.key).setInputFiles(spec.cover_letter_path);
 qs=await questions(ctx.page);
 for(const [lab,v] of [['LinkedIn',sheet.links?.linkedin],['GitHub',sheet.links?.github],['Website',sheet.links?.website||sheet.links?.github]])await text(lab,v);
 // Explicit job answers: {<field id or label substring>: value}
 for(const [k,v] of Object.entries({...(spec.answers||{}),...(spec.questions||{})}))await answerByLabel(ctx,k,v);
 // Explicit react-select picks: {<input id>: <option text>}
 for(const [k,v] of Object.entries(spec.selects||{})){const q=findQuestion(await questions(ctx.page),k);if(q)await pickCombo(ctx,q,{typed:v,choose:t=>matchOption(t,v)});}
 await education(ctx);
 // New-style boards: a required "Location (City)" autocomplete, unless spec.selects names it.
 await locationDefault(ctx,{named:Object.keys(spec.selects||{})});
 await applyDefaults(ctx);
}

// The first education entry from the sheet. A combo takes only a suggestion that matches the sheet's value;
// with none it stays empty for missing_required.
async function education(ctx){
 const ed=(ctx.sheet.education||[])[0];if(!ed)return;
 const qs=await questions(ctx.page);
 const field=id=>qs.find(x=>x.id===id&&x.visible&&!x.honeypot&&!isAnswered(x));
 for(const [id,v] of [['school--0',ed.school],['degree--0',ed.degree],['discipline--0',ed.field_of_study]]){
  const q=field(id);
  if(q&&q.kind==='combo'&&v)await pickCombo(ctx,q,{typed:v,choose:t=>matchOption(t,v)});
 }
 for(const [id,v] of [['start-year--0',ed.start_year],['end-year--0',ed.end_year]]){const q=field(id);if(q&&v!=null&&v!=='')await setText(ctx,q,String(v));}
}

async function submit(ctx){
 const p=ctx.page;
 await clickButton(p,/submit/i);
 await ctx.pause(8000);
 let t=await bodyText(p);
 if(NEEDS_CODE.test(t)&&!CONFIRM.test(t)){
  await ctx.checkVerification('before_code');
  const {code}=await ctx.requestEmailVerification({kind:'code',purpose:'greenhouse_security_code'});
  if(!code)ctx.block('needs_human:email_verification_link_not_supported',{purpose:'greenhouse_security_code'});
  await fillCode(p,code);
  await ctx.pause(600);
  await clickButton(p,/submit/i);
  await ctx.pause(10000);
  t=await bodyText(p);
 }
 return {confirmed:CONFIRM.test(t)};
}

export default {platform:'greenhouse',matches:u=>/greenhouse\.io/i.test(u),fill,submit};
