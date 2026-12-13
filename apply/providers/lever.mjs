// Lever (jobs.lever.co/<org>/<id>/apply).
// Quirks: resume upload #resume-upload-input (parses into fields, so fill after upload), fields keyed by
// name (name, email, phone, location, org, urls[LinkedIn]), custom cards cards[<uuid>][fieldN], EEO
// selects eeo[gender|race|veteran|disability] and surveysResponses radios. Lever commonly shows an
// hCaptcha challenge on submit; that returns captcha_blocked.
import {questions,findQuestion,setText,answerByLabel,applyDefaults,clickButton,bodyText,byKey,answerQuestion} from '../lib/fill.mjs';

const CONFIRM=/thank you|application (has been )?(received|submitted)|we.ve received/i;

async function fill(ctx){
 const {sheet,spec,page}=ctx;const id=sheet.identity;
 let qs=await questions(page);
 const resume=findQuestion(qs,'resume-upload-input')||qs.find(q=>q.kind==='file');
 if(resume&&spec.resume_path){await byKey(page,resume.key).setInputFiles(spec.resume_path);ctx.log('uploaded',{field:'resume'});await ctx.pause(5000);}
 qs=await questions(page);
 const std={name:id.full_name,email:id.email,phone:id.phone,location:sheet.location_display,org:sheet.current_employer,
  'urls[LinkedIn]':sheet.links?.linkedin,'urls[GitHub]':sheet.links?.github,'urls[Portfolio]':sheet.links?.website};
 for(const [n,v] of Object.entries(std)){if(!v)continue;const q=qs.find(x=>x.name===n);if(q&&!q.honeypot)await setText(ctx,q,v);}
 // Explicit job values by field name: text/radio/check/select maps, then label-based answers.
 for(const map of ['text','radio','check','select'])for(const [n,v] of Object.entries(spec[map]||{})){
  const q=(await questions(page)).find(x=>x.name===n);
  if(!q||!(await answerQuestion(ctx,q,v)))ctx.block('needs_human:question_not_found',{question:n.slice(0,80)});
 }
 for(const [k,v] of Object.entries({...(spec.answers||{}),...(spec.questions||{})}))await answerByLabel(ctx,k,v);
 await applyDefaults(ctx);
}

async function submit(ctx){
 await clickButton(ctx.page,/submit application|^submit$/i);
 await ctx.pause(12000);
 return {confirmed:CONFIRM.test(await bodyText(ctx.page))};
}

export default {platform:'lever',matches:u=>/lever\.co/i.test(u),fill,submit};
