// Shared form-filling primitives. Providers combine these with their own quirks.
import {discoverFields,groupQuestions,isAnswered} from './discovery.mjs';
import {chooseOption,textDefault,matchOption,boolOption,cleanOptions} from './answers.mjs';

export const byKey=(page,key)=>page.locator(`[data-applygo-key="${key}"]`);
const esc=s=>String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

export async function questions(page,root=null){return groupQuestions(await discoverFields(page,root));}

export function findQuestion(all,needle){
 const n=String(needle).toLowerCase();
 const qs=all.filter(q=>!q.honeypot);
 return qs.find(q=>q.id===needle||q.name===needle)
  ||qs.find(q=>q.name&&q.name.endsWith(needle)&&/[\[_-]/.test(q.name.slice(0,q.name.length-needle.length).slice(-1)))
  ||qs.find(q=>(q.label||'').toLowerCase().includes(n));
}

function optionFor(q,value){
 const labels=q.options.map(o=>o.label||o.value);
 if(value===true||value===false)return boolOption(labels,value);
 return matchOption(labels,value);
}

export async function setText(ctx,q,value){
 if(q.honeypot){ctx.log('honeypot_skipped',{field:q.id||q.name||q.key});return false;}
 const field=q.id||q.name||q.label?.slice(0,60);
 // A number input takes only a number; anything else is left for missing_required, never typed.
 if(q.type==='number'&&!/^\s*-?\d+(\.\d+)?\s*$/.test(String(value))){ctx.log('answer_not_numeric',{field});return false;}
 const l=byKey(ctx.page,q.key);
 try{await l.fill(String(value));}
 catch(e){ctx.log('fill_failed',{field,type:q.type,error:String(e?.message||e).split('\n')[0].slice(0,120)});return false;}
 ctx.log('filled',{field:q.id||q.name||q.label?.slice(0,60),type:q.type,value:q.type==='password'?'[masked]':undefined});
 return true;
}

export async function pickChoice(ctx,q,optionLabel){
 const o=q.options.find(x=>(x.label||x.value)===optionLabel)||q.options.find(x=>(x.label||'').replace(/\s+/g,' ').trim()===optionLabel);
 if(!o)return false;
 const lab=o.id?ctx.page.locator(`label[for="${o.id}"]`):null;
 if(lab&&await lab.count()&&await lab.first().isVisible())await lab.first().click();
 else await byKey(ctx.page,o.key).check({force:true});
 if(!(await byKey(ctx.page,o.key).isChecked()))await byKey(ctx.page,o.key).check({force:true});
 ctx.log('picked',{question:(q.label||q.name).slice(0,80),option:optionLabel.slice(0,60)});
 return true;
}

export async function pickSelect(ctx,q,optionLabel){
 const i=q.options.findIndex(o=>o===optionLabel);
 if(i<0)return false;
 await byKey(ctx.page,q.key).selectOption({index:i});
 ctx.log('selected',{question:(q.label||q.name).slice(0,80),option:optionLabel.slice(0,60)});
 return true;
}

async function visibleOptions(ctx,q){
 const scoped=q.id?ctx.page.locator(`[id^="react-select-${q.id}-option"]`):null;
 const loc=scoped&&await scoped.count()?scoped:ctx.page.locator('[role="option"]:visible');
 return {loc,texts:(await loc.allInnerTexts()).map(t=>t.replace(/\s+/g,' ').trim())};
}

// Autocomplete / react-select style input. `choose` receives the visible option texts.
export async function pickCombo(ctx,q,{typed='',choose}){
 const l=byKey(ctx.page,q.key);
 await l.click();
 if(typed){await l.fill('');await ctx.page.keyboard.type(String(typed),{delay:20});}
 let opts={texts:[]};
 for(let i=0;i<10;i++){await ctx.pause(300);opts=await visibleOptions(ctx,q);if(opts.texts.length)break;}
 const want=choose(opts.texts);
 if(!want){await ctx.page.keyboard.press('Escape');if(typed)await l.fill('').catch(()=>{});return null;}
 await opts.loc.filter({hasText:new RegExp('^\\s*'+esc(want)+'\\s*$')}).first().click();
 await ctx.pause(200);
 ctx.log('combo',{question:(q.label||q.id).slice(0,80),option:want.slice(0,60)});
 return want;
}

// A required Location autocomplete the job spec does not name (`named`: the spec's keys for that
// provider's combos): type the sheet's city and take the first suggestion that contains it, preferring one
// that also names the region. No match leaves it empty for missing_required.
export async function locationDefault(ctx,{named=[]}={}){
 const city=String(ctx.sheet.address?.city||'').trim();if(!city)return false;
 const q=(await questions(ctx.page)).find(x=>x.kind==='combo'&&x.visible&&!x.honeypot&&x.required&&/^\s*location\b/i.test(x.label||'')&&!isAnswered(x));
 if(!q||named.some(k=>/location/i.test(k)||k===q.id||(q.name&&k===q.name)))return false;
 const region=String(ctx.sheet.address?.region||'').trim().toLowerCase();
 return !!(await pickCombo(ctx,q,{typed:city,choose:t=>{
  const hits=t.filter(o=>o.toLowerCase().includes(city.toLowerCase()));
  return (region&&hits.find(o=>o.toLowerCase().includes(region)))||hits[0]||null;
 }}));
}

// Answer one question with an explicit value from the job spec. Booleans map to Yes/No options.
export async function answerQuestion(ctx,q,value){
 switch(q.kind){
  case 'text':case 'textarea':case 'email':case 'tel':case 'url':case 'number':return setText(ctx,q,value);
  case 'file':await byKey(ctx.page,q.key).setInputFiles(value);ctx.log('uploaded',{field:q.id||q.name});return true;
  case 'select':{const o=value===true||value===false?boolOption(q.options,value):matchOption(q.options,value);return o?pickSelect(ctx,q,o):false;}
  case 'radio':{const o=optionFor(q,value);return o?pickChoice(ctx,q,o):false;}
  case 'checkbox':{
   if(q.honeypot)return false;
   if(value===true&&q.options.length===1)return pickChoice(ctx,q,q.options[0].label||q.options[0].value);
   let ok=false;for(const v of [].concat(value)){const o=optionFor(q,v);if(o)ok=(await pickChoice(ctx,q,o))||ok;}return ok;}
  case 'combo':return !!(await pickCombo(ctx,q,{typed:value===true?'Yes':value===false?'No':value,choose:t=>value===true||value===false?boolOption(t,value):(matchOption(t,value)||t[0])}));
  default:return setText(ctx,q,value);
 }
}

// Yes/No button groups (Ashby) keyed by question text.
export async function answerButtons(ctx,label,value){
 const want=value===true?'Yes':value===false?'No':String(value);
 const box=ctx.page.locator('[class*="_fieldEntry"]:visible, fieldset:visible, [class*="question"]:visible, [data-automation-id^="formField-"]:visible').filter({hasText:label}).filter({has:ctx.page.locator('button')}).last();
 if(!await box.count())return false;
 const btn=box.locator('button').filter({hasText:new RegExp('^\\s*'+esc(want)+'\\s*$')}).first();
 if(!await btn.count())return false;
 await btn.click();ctx.log('button',{question:label.slice(0,80),option:want});return true;
}

export async function answerByLabel(ctx,needle,value,{root=null}={}){
 const qs=await questions(ctx.page,root);
 const q=findQuestion(qs.filter(x=>x.visible||x.kind==='file'),needle);
 if(q&&await answerQuestion(ctx,q,value))return true;
 if(await answerButtons(ctx,needle,value))return true;
 ctx.log('answer_not_applied',{question:String(needle).slice(0,80)});
 return false;
}

// Fill unanswered visible questions from the answer sheet: human-verification questions stop the run,
// demographics are decline-first, other closed questions follow sheet rules, free text uses text defaults.
export async function applyDefaults(ctx,{root=null,passes=2}={}){
 let changed=0;
 for(let pass=0;pass<passes;pass++){
  let n=0;
  for(const q of await questions(ctx.page,root)){
   if(!q.visible||q.honeypot||q.kind==='file'||q.kind==='listbox'||isAnswered(q))continue;
   const label=q.label||'';
   if(q.kind==='text'||q.kind==='textarea'||q.kind==='email'||q.kind==='tel'||q.kind==='url'){
    const d=chooseOption(label,[],ctx.sheet,{required:false});
    if(d.kind==='human_question'){ctx.block('needs_human:human_verification_question',{question:label.slice(0,120)});continue;}
    const v=textDefault(label,ctx.sheet);
    if(v!=null){if(await setText(ctx,q,v))n++;else noteUnanswered(ctx,q,{reason:q.type==='number'?'answer_not_numeric':'fill_failed'});}
    continue;
   }
   if(q.kind==='combo'){
    const d0=chooseOption(label,[],ctx.sheet);
    if(d0.kind==='human_question'){ctx.block('needs_human:human_verification_question',{question:label.slice(0,120)});continue;}
    if(!q.required&&d0.kind!=='demographic')continue;
    let decision=null;
    const got=await pickCombo(ctx,q,{choose:t=>{decision=chooseOption(label,t,ctx.sheet,{required:q.required});return decision.option;}});
    if(got)n++;else noteUnanswered(ctx,q,decision);
    continue;
   }
   const opts=q.kind==='select'?cleanOptions(q.options):q.options.map(o=>o.label||o.value);
   if(q.kind==='checkbox'&&opts.length===1){
    const d=chooseOption(`${label} ${opts[0]}`,['Yes','No'],ctx.sheet,{required:q.required});
    if(d.kind==='human_question'){ctx.block('needs_human:human_verification_question',{question:label.slice(0,120)});continue;}
    if(d.option==='Yes'){await pickChoice(ctx,q,q.options[0].label||q.options[0].value);n++;}
    else if(q.required&&d.option!=='No')noteUnanswered(ctx,q,d);
    continue;
   }
   const d=chooseOption(label,opts,ctx.sheet,{required:q.required,extraLabel:q.kind==='select'?q.name:''});
   if(d.kind==='human_question'){ctx.block('needs_human:human_verification_question',{question:label.slice(0,120)});continue;}
   if(d.option){const ok=q.kind==='select'?await pickSelect(ctx,q,d.option):await pickChoice(ctx,q,d.option);if(ok){n++;if(d.kind==='demographic')ctx.log('demographic',{category:d.key,via:d.via});}}
   else noteUnanswered(ctx,q,d);
  }
  changed+=n;if(!n)break;
 }
 return changed;
}

function noteUnanswered(ctx,q,d){
 if(!q.required)return;
 noteGap(ctx,q.label||q.name||q.id,d?.reason);
}

// Record an unanswered required question once, however many default passes see it.
export function noteGap(ctx,question,reason){
 const text=String(question||'').slice(0,120);
 if(!ctx.unanswered.some(u=>u.question===text))ctx.unanswered.push({question:text,reason:reason||'unanswered_required'});
}

// Wait until the page stops changing: a pick can reveal a conditional question a moment later. Resolves
// once no DOM change happened for `quietMs`, or after `maxMs`. Real time, not scaled by timeScale,
// because the page's own delays are real.
export async function settle(page,{quietMs=800,maxMs=4000}={}){
 await page.evaluate(({quietMs,maxMs})=>new Promise(resolve=>{
  let timer=null;const t0=Date.now();
  const done=()=>{obs.disconnect();clearTimeout(timer);clearTimeout(cap);resolve();};
  const obs=new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(done,quietMs);});
  obs.observe(document.body||document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
  timer=setTimeout(done,quietMs);
  const cap=setTimeout(done,Math.max(0,maxMs-(Date.now()-t0)));
 }),{quietMs,maxMs}).catch(()=>{});
}

export async function clickButton(page,re){
 const b=page.getByRole('button',{name:re}).last();
 if(await b.count()){await b.click();return true;}
 const i=page.locator('input[type=submit]').last();
 if(await i.count()){await i.click();return true;}
 return false;
}

export async function fillCode(page,code){
 const boxes=page.locator('input[maxlength="1"]:visible');
 if(await boxes.count()>=code.length){for(let k=0;k<code.length;k++)await boxes.nth(k).fill(code[k]);return true;}
 const one=page.locator('input[autocomplete="one-time-code"]:visible, input[name*="code" i]:visible, input[id*="code" i]:visible').first();
 if(await one.count()){await one.fill(code);return true;}
 const last=page.locator('input[type=text]:visible').last();
 if(await last.count()){await last.fill(code);return true;}
 return false;
}

export async function bodyText(page){return ((await page.locator('body').innerText().catch(()=>''))||'').replace(/\s+/g,' ');}
