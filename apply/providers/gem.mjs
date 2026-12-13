// Gem (jobs.gem.com/<org>/<id>).
// Quirks: inputs carry no stable ids or names, so everything is matched by visible label text; location
// is an autocomplete that needs a suggestion picked; the submit button reads "Apply without saving".
import {questions,setText,pickCombo,answerByLabel,applyDefaults,clickButton,bodyText,byKey} from '../lib/fill.mjs';

const CONFIRM=/thank you|submitted|received your application|application received/i;

async function fill(ctx){
 const {sheet,spec,page}=ctx;const id=sheet.identity;
 let qs=await questions(page);
 const text=async(re,v)=>{if(!v)return;const q=qs.find(x=>x.visible&&x.kind==='text'&&!x.value&&re.test(x.label));if(q)await setText(ctx,q,v);};
 await text(/^first name/i,id.preferred_name||id.first_name);
 await text(/^last name/i,id.last_name);
 await text(/^email/i,id.email);
 await text(/^phone/i,id.phone);
 await text(/linkedin/i,sheet.links?.linkedin);
 await text(/github/i,sheet.links?.github);
 const loc=qs.find(x=>x.visible&&(x.kind==='combo'||x.kind==='text')&&/^location|where are you (located|based)/i.test(x.label));
 if(loc&&sheet.location_display)await pickCombo(ctx,{...loc,id:''},{typed:sheet.location_display,choose:t=>t[0]||null})||await setText(ctx,loc,sheet.location_display);
 const resume=qs.find(q=>q.kind==='file');
 if(resume&&spec.resume_path){await byKey(page,resume.key).setInputFiles(spec.resume_path);ctx.log('uploaded',{field:'resume'});await ctx.pause(3000);}
 for(const [k,v] of Object.entries({...(spec.answers||{}),...(spec.questions||{})}))await answerByLabel(ctx,k,v);
 await applyDefaults(ctx);
}

async function submit(ctx){
 await clickButton(ctx.page,/apply without saving|submit application|^submit$|^apply$/i);
 await ctx.pause(10000);
 return {confirmed:CONFIRM.test(await bodyText(ctx.page))};
}

export default {platform:'gem',matches:u=>/jobs\.gem\.com/i.test(u),fill,submit};
