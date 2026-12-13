// Answer-sheet validation and deterministic answer selection.
//
// Everything person-specific comes from the injected answer sheet (the runtime keeps it in
// career.person_workspace.config.application_answers). Nothing in this module knows a real person.
// The functions here are pure so they can be unit tested without a browser. The question rules live in
// neon/functions/src/applygo-mcp/application-questions.mjs, shared with the ApplyGo question bank.

import {isHumanVerificationQuestion} from './safety.mjs';
import {DEMOGRAPHIC_CATEGORIES,QUESTION_RULES,TEXT_RULES,demographicCategory,bankAnswer} from '../../neon/functions/src/applygo-mcp/application-questions.mjs';
export {DEMOGRAPHIC_CATEGORIES,QUESTION_RULES,TEXT_RULES,demographicCategory,bankAnswer,questionKey} from '../../neon/functions/src/applygo-mcp/application-questions.mjs';

export const ANSWER_SHEET_VERSION=1;

// Decline / prefer-not options, tried in this order before any truthful fallback.
export const DECLINE_PATTERNS=[
 /prefer not/i,/not declared/i,/decline/i,/(do not|don.?t|not) wish/i,/choose not/i,
 /not to (answer|disclose|self)/i,/do not want to (answer|disclose)/i,/rather not/i,/i don.?t want to answer/i
];

const PLACEHOLDER=/^\s*(select( one| an option)?\.*|choose\.*|--+|please select\.*|)\s*$/i;
const YES=[/^\s*yes\b/i,/^\s*i (am|do|have|will|can|accept|agree|acknowledge|consent)\b(?!\s+not)/i,/\bi accept\b|\bi agree\b|\backnowledge\b|\bconsent\b/i];
const NO=[/^\s*no\b/i,/^\s*i (am|do|have|will|can)( not|n.?t)\b/i,/^\s*none\b/i];

const isBool=v=>v===true||v===false;

export function cleanOptions(options){return (options||[]).map(o=>String(o??'').replace(/\s+/g,' ').trim()).filter(o=>!PLACEHOLDER.test(o));}

// Match a wanted value (string, string[], RegExp or RegExp[]) against option labels: exact, then prefix, then substring.
export function matchOption(options,wanted){
 const opts=cleanOptions(options);
 for(const w of [].concat(wanted)){
  if(w==null||w==='')continue;
  if(w instanceof RegExp){const hit=opts.find(o=>w.test(o));if(hit)return hit;continue;}
  const s=String(w).trim().toLowerCase();
  const hit=opts.find(o=>o.toLowerCase()===s)||opts.find(o=>o.toLowerCase().startsWith(s))||opts.find(o=>o.toLowerCase().includes(s));
  if(hit)return hit;
 }
 return null;
}

export function boolOption(options,value){return matchOption(options,value?YES:NO);}

// Decline-first demographics: a decline option always wins; otherwise the configured truthful
// fallback (string or ordered list) is used; otherwise the question needs a human when required.
export function resolveDemographic(category,options,sheet,{required=false}={}){
 const opts=cleanOptions(options);
 const cfg=sheet?.demographics||{};
 if(cfg.decline_first!==false){const d=matchOption(opts,DECLINE_PATTERNS);if(d)return {category,option:d,via:'decline'};}
 const fb=cfg.fallbacks?.[category];
 if(fb!=null&&fb!==''){const f=matchOption(opts,fb);if(f)return {category,option:f,via:'fallback'};}
 if(cfg.decline_first===false){const d=matchOption(opts,DECLINE_PATTERNS);if(d)return {category,option:d,via:'decline'};}
 return {category,option:null,via:required?'needs_human':'skip',reason:required?`demographic_${category}_no_option`:undefined};
}

// Choose an option for a closed question (select, radio group, listbox, checkbox group).
// Returns {kind, option, key?, reason?}. kind: human_question | demographic | question_bank | rule | none.
// An interview answer for this exact question (sheet.question_bank_answers) wins over the generic rules
// when it matches an option; demographics stay decline-first.
export function chooseOption(label,options,sheet,{required=false,extraLabel=''}={}){
 const text=`${label||''} ${extraLabel||''}`.trim();
 if(isHumanVerificationQuestion(text))return {kind:'human_question',option:null,reason:'human_verification_question'};
 const cat=demographicCategory(text);
 if(cat){const r=resolveDemographic(cat,options,sheet,{required});return {kind:'demographic',option:r.option,via:r.via,key:cat,reason:r.reason};}
 const qb=bankAnswer(label,sheet);
 if(qb!==undefined){const option=isBool(qb)?boolOption(options,qb):matchOption(options,qb);if(option)return {kind:'question_bank',option};}
 for(const rule of QUESTION_RULES){
  if(!rule.re.test(text))continue;
  const v=rule.answer(sheet||{});
  if(v===undefined||v===null)return {kind:'none',option:null,key:rule.key,reason:required?`no_answer_for_${rule.key}`:undefined};
  const option=isBool(v)?boolOption(options,v):matchOption(options,v);
  return {kind:'rule',option,key:rule.key,reason:option?undefined:(required?`no_matching_option_for_${rule.key}`:undefined)};
 }
 return {kind:'none',option:null,reason:required?'unanswered_required':undefined};
}

// Text defaults for empty free-text questions. An interview answer (question_bank_answers) wins, then the
// sheet's text_answers (label substring -> answer), then the shared TEXT_RULES.
export function textDefault(label,sheet){
 const l=String(label||'').replace(/\s+/g,' ').trim();
 if(!l||!sheet)return undefined;
 if(isHumanVerificationQuestion(l))return undefined;
 const qb=bankAnswer(l,sheet);
 if(qb!==undefined)return isBool(qb)?(qb?'Yes':'No'):Array.isArray(qb)?qb.join(', '):qb;
 for(const [k,v] of Object.entries(sheet.text_answers||{}))if(k&&l.toLowerCase().includes(k.toLowerCase()))return v;
 for(const r of TEXT_RULES)if(r.re.test(l)){const v=r.answer(sheet);if(v!=null&&v!=='')return v;}
 return undefined;
}

export function nationalPhoneDigits(phone){
 let d=String(phone||'').replace(/\D/g,'');
 if(d.length===11&&d.startsWith('1'))d=d.slice(1);
 return d;
}

// Validate and normalize an answer sheet. Throws with a list of problems; never echoes values.
export function validateAnswerSheet(input){
 const problems=[];
 if(!input||typeof input!=='object')throw new Error('answer sheet must be an object');
 const s=structuredClone(input);
 if(s.schema_version!==ANSWER_SHEET_VERSION)problems.push(`schema_version must be ${ANSWER_SHEET_VERSION}`);
 for(const k of ['first_name','last_name','email'])if(!s.identity?.[k])problems.push(`identity.${k} is required`);
 if(s.identity?.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.identity.email))problems.push('identity.email is not an email address');
 for(const k of ['password','passwords','credentials','accounts'])if(k in s)problems.push(`${k} does not belong in the answer sheet; use the credential store`);
 const fb=s.demographics?.fallbacks||{};
 for(const k of Object.keys(fb))if(!DEMOGRAPHIC_CATEGORIES.some(([c])=>c===k))problems.push(`demographics.fallbacks.${k} is not a known category`);
 if(problems.length)throw new Error('invalid answer sheet: '+problems.join('; '));
 s.identity.full_name=s.identity.full_name||[s.identity.preferred_name||s.identity.first_name,s.identity.last_name].join(' ');
 s.identity.phone_digits=nationalPhoneDigits(s.identity.phone);
 s.demographics={decline_first:true,fallbacks:{},...(s.demographics||{})};
 return s;
}

// Reject answers that violate the sheet's style policy (for example a ban on certain dashes).
export function checkAnswerStyle(values,sheet){
 const banned=sheet?.style?.forbidden_substrings||[];
 const bad=[];
 for(const [k,v] of Object.entries(values||{}))for(const b of banned)if(b&&String(v).includes(b))bad.push(k);
 return [...new Set(bad)];
}
