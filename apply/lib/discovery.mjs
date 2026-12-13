// Field discovery and verification snapshots, collected inside the page.
// Every discovered control gets a stable data-applygo-key attribute so the runner can act on
// elements that have no id (Ashby date pickers, Gem inputs, radio groups with per-load ids).

import {isHoneypot} from './safety.mjs';

// Runs in the browser. Keep it self-contained.
function collectFields(rootSelector){
 const root=rootSelector?document.querySelector(rootSelector):document;
 if(!root)return [];
 let seq=Number(document.documentElement.getAttribute('data-applygo-seq')||0);
 const norm=s=>String(s||'').replace(/\s+/g,' ').trim();
 const rendered=e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return !!(e.offsetParent||cs.position==='fixed')&&cs.visibility!=='hidden'&&cs.display!=='none'&&r.width>0&&r.height>0;};
 const visible=e=>rendered(e)&&Number(getComputedStyle(e).opacity)!==0;
 const onScreen=e=>{const r=e.getBoundingClientRect();return !(r.right<0||r.bottom<0||r.left>innerWidth*3);};
 const labelEl=e=>(e.id&&document.querySelector(`label[for="${CSS.escape(e.id)}"]`))||e.closest('label');
 // Custom radios and checkboxes (Ashby and others) keep the real input rendered but transparent and show
 // its label instead. Such a control counts as visible when its label is visible and on screen; a trap
 // control whose label is hidden or off screen stays hidden.
 const controlVisible=(e,radioLike)=>{
  if(visible(e))return true;
  if(!radioLike||!rendered(e)||e.closest('[aria-hidden="true"]'))return false;
  const l=labelEl(e);return !!l&&visible(l)&&onScreen(l);
 };
 // A required marker: a trailing * in the text, a * drawn by CSS (Ashby's _required class adds ::after),
 // or a class that says required.
 const starred=el=>{
  if(!el)return false;
  if(/\*\s*$/.test(norm(el.innerText)))return true;
  const cls=String(el.className||'');if(/(^|[\s_-])required/i.test(cls)&&!/not[-_]?required|optional/i.test(cls))return true;
  for(const p of ['::after','::before']){const c=getComputedStyle(el,p).content;if(c&&c!=='none'&&c!=='normal'&&/\*/.test(c))return true;}
  return false;
 };
 const container=e=>e.closest('[data-automation-id^="formField-"],fieldset,[class*="_fieldEntry"],.application-question,.custom-question,li,[class*="field"],[class*="question"]')||e.parentElement;
 const textOf=el=>{if(!el)return '';const c=el.cloneNode(true);c.querySelectorAll('input,select,textarea,option,[role="listbox"],[role="option"]').forEach(x=>x.remove());return norm(c.innerText||c.textContent);};
 const ownLabel=e=>{
  if(e.getAttribute('aria-label'))return norm(e.getAttribute('aria-label'));
  const lb=e.getAttribute('aria-labelledby');if(lb){const t=lb.split(/\s+/).map(id=>document.getElementById(id)).filter(Boolean).map(x=>norm(x.innerText)).join(' ');if(t)return t;}
  if(e.id){const l=document.querySelector(`label[for="${CSS.escape(e.id)}"]`);if(l)return norm(l.innerText);}
  const wrap=e.closest('label');if(wrap)return textOf(wrap);
  return '';
 };
 // The question heading of a control's container: a fieldset legend, else the first label-like element
 // that is not an option label.
 const groupHead=e=>{
  const fs=e.closest('fieldset');if(fs){const lg=fs.querySelector('legend');if(lg)return lg;}
  const c=container(e);if(!c)return null;
  const own=new Set([...c.querySelectorAll('input')].map(i=>i.id).filter(Boolean));
  return [...c.querySelectorAll('label,legend,[class*="label"],[class*="title"],p,span')].find(x=>!(x.htmlFor&&own.has(x.htmlFor))&&!x.querySelector('input')&&norm(x.innerText).length>1)||null;
 };
 const groupLabel=e=>{
  const head=groupHead(e);if(head)return norm(head.innerText);
  const c=container(e);return c?norm((c.innerText||'').split('\n')[0]):'';
 };
 // Required: the attributes, or a * on the question. A radio or checkbox takes it from its group heading;
 // another control from its own label, or from the heading when it has no label of its own or sits in an
 // Ashby _fieldEntry (one question per entry).
 const markedRequired=(e,radioLike,label,gLabel)=>{
  if(e.required||e.getAttribute('aria-required')==='true')return true;
  if(radioLike)return /\*/.test(gLabel)||starred(groupHead(e));
  if(/\*\s*$/.test(label))return true;
  const own=labelEl(e);if(own&&starred(own))return true;
  return (!own||!!e.closest('[class*="_fieldEntry"]'))&&starred(groupHead(e));
 };
 const out=[];
 root.querySelectorAll('input,select,textarea,button[aria-haspopup="listbox"]').forEach(e=>{
  const type=(e.tagName==='SELECT'?'select':e.tagName==='TEXTAREA'?'textarea':e.tagName==='BUTTON'?'listbox':(e.getAttribute('type')||'text')).toLowerCase();
  if(['hidden','submit','button','image','reset'].includes(type))return;
  if(e.name==='g-recaptcha-response'||e.name==='h-captcha-response'||e.name==='cf-turnstile-response')return;
  let key=e.getAttribute('data-applygo-key');if(!key){key='k'+(++seq);e.setAttribute('data-applygo-key',key);}
  const r=e.getBoundingClientRect();
  const combo=e.getAttribute('role')==='combobox'||!!e.closest('[class*="select__control"]');
  const c=container(e);
  const singleValue=combo&&c?norm(c.querySelector('[class*="single-value"],[class*="singleValue"]')?.innerText):'';
  const radioLike=type==='radio'||type==='checkbox';
  const label=radioLike?ownLabel(e):(ownLabel(e)||groupLabel(e));
  const gLabel=radioLike?groupLabel(e):'';
  out.push({key,tag:e.tagName.toLowerCase(),type,combo,id:e.id||'',name:e.getAttribute('name')||'',
   label,groupLabel:gLabel,placeholder:e.getAttribute('placeholder')||'',
   required:markedRequired(e,radioLike,label,gLabel),
   value:type==='password'?(e.value?'[masked]':''):type==='listbox'?norm(e.innerText):(e.value||''),
   singleValue,checked:!!e.checked,visible:controlVisible(e,radioLike),ariaHidden:!!e.closest('[aria-hidden="true"]'),
   tabIndex:e.tabIndex,className:String(e.className||''),offscreen:r.right<0||r.bottom<0||r.left>innerWidth*3,
   options:type==='select'?[...e.options].map(o=>norm(o.textContent)):undefined,
   automationId:e.getAttribute('data-automation-id')||'',
   fieldId:e.closest('[data-automation-id^="formField-"]')?.getAttribute('data-automation-id')||''});
 });
 document.documentElement.setAttribute('data-applygo-seq',String(seq));
 return out;
}

export async function discoverFields(page,rootSelector=null){
 const fields=await page.evaluate(collectFields,rootSelector);
 return fields.map(f=>({...f,honeypot:isHoneypot(f)}));
}

// Group discovered fields into questions: radio/checkbox groups by name, everything else by key.
export function groupQuestions(fields){
 const groups=new Map();const out=[];
 for(const f of fields){
  if(f.type==='radio'||f.type==='checkbox'){
   const gk=f.type+':'+(f.name||f.fieldId||f.key);
   let g=groups.get(gk);
   if(!g){g={kind:f.type,key:gk,name:f.name,label:f.groupLabel||f.label,required:false,visible:false,honeypot:false,options:[],fieldId:f.fieldId};groups.set(gk,g);out.push(g);}
   g.options.push({key:f.key,id:f.id,label:f.label||f.value,value:f.value,checked:f.checked});
   g.required=g.required||f.required;g.visible=g.visible||f.visible;g.honeypot=g.honeypot||f.honeypot;
   continue;
  }
  out.push({kind:f.combo?'combo':f.type==='select'?'select':f.type==='listbox'?'listbox':f.type==='file'?'file':'text',...f});
 }
 return out;
}

export function isAnswered(q){
 if(q.kind==='radio'||q.kind==='checkbox')return q.options.some(o=>o.checked);
 if(q.kind==='combo')return !!(q.singleValue||q.value);
 if(q.kind==='select')return !!q.value;
 if(q.kind==='listbox')return !!q.value&&!/^select one$|^select$/i.test(q.value);
 return !!q.value;
}

// Required, visible, non-trap questions still empty (a combo whose input and chosen value are both empty
// counts). Pure, so it is tested without a browser.
export function missingFromQuestions(qs){
 return qs.filter(q=>q.required&&q.visible&&!q.honeypot&&q.kind!=='file'&&!isAnswered(q)).map(q=>(q.label||q.name||q.id||q.key).slice(0,120));
}

export async function missingRequired(page,rootSelector=null){
 return missingFromQuestions(groupQuestions(await discoverFields(page,rootSelector)));
}

// Runs in the browser: CAPTCHA widgets and interstitial text in the main document.
function collectWidgets(){
 const vis=e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none';};
 const w=[];
 const add=(kind,sel)=>document.querySelectorAll(sel).forEach(e=>{const r=e.getBoundingClientRect();w.push({kind,visible:vis(e),width:r.width,height:r.height,invisible:e.getAttribute('data-size')==='invisible'});});
 add('recaptcha','.g-recaptcha');add('hcaptcha','.h-captcha');add('turnstile','.cf-turnstile');add('arkose','#arkose,[data-arkose]');add('recaptcha_badge','.grecaptcha-badge');
 return {widgets:w,text:(document.body?.innerText||'').slice(0,6000),url:location.href};
}

export async function verificationSnapshot(page){
 const base=await page.evaluate(collectWidgets).catch(()=>({widgets:[],text:'',url:page.url()}));
 const frames=[];
 for(const fr of page.frames()){
  if(fr===page.mainFrame())continue;
  let box=null;try{const el=await fr.frameElement();box=await el.boundingBox();if(box&&!(await el.isVisible()))box=null;}catch{}
  frames.push({src:fr.url(),visible:!!box,width:box?.width||0,height:box?.height||0});
 }
 return {...base,frames};
}
