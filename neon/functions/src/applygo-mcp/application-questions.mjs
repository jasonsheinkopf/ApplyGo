// Application question rules and the per-person question bank.
//
// One pure module shared by the apply engine (apply/lib/answers.mjs), the ApplyGo MCP question-bank
// tools and the operator harvester, so "does the answer sheet answer this question?" has one answer.
// The bank lives in career.person_workspace.config.application_question_bank (docs/automation/auto-apply.md,
// "Application question bank"). Nothing here knows a real person; every value comes from the injected sheet.

export const QUESTION_BANK_VERSION=1;
export const QUESTION_BANK_LIMITS={questions:600,per_call:200,label:500,variants:10,options:40,option:200,input_options:1000,jobs:5,providers:10,key:100,json:1000000};
export const QUESTION_TYPES=['text','textarea','select','multi_select','boolean','number','date','location','file','other'];
export const QUESTION_CATEGORIES=['work_authorization','compensation','availability_location','experience_skills','language','motivation','other','demographic'];

// Demographic categories. The first matching category wins, so specific ones come first.
export const DEMOGRAPHIC_CATEGORIES=[
 ['hispanic_latino',/hispanic|latin[oax]/i],
 ['gender_identity',/transgender|gender identity/i],
 ['sexual_orientation',/sexual orientation/i],
 ['race',/\brace\b|ethnicit|ethnic (group|background|origin)|ethnicity/i],
 ['gender',/\bgender\b|\bsex\b(?!ual)/i],
 ['veteran',/veteran|military status|armed forces status/i],
 ['disability',/disabilit/i]
];

const get=(o,path)=>path.split('.').reduce((v,k)=>v==null?undefined:v[k],o);
const isBool=v=>v===true||v===false;
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const present=v=>v!==undefined&&v!==null&&v!=='';

// Closed questions answered from the sheet. Order matters: combined/specific wording first.
// Each rule returns a boolean (mapped to Yes/No-style options), a string (matched as option text), or undefined.
export const QUESTION_RULES=[
 {key:'authorized_without_sponsorship',re:/(authori[sz]ed|eligible|legally (able|permitted)).{0,80}without.{0,30}sponsor/i,
  answer:s=>isBool(get(s,'work_authorization.authorized_us'))&&isBool(get(s,'work_authorization.requires_sponsorship'))?s.work_authorization.authorized_us&&!s.work_authorization.requires_sponsorship:undefined},
 {key:'requires_sponsorship',re:/sponsor/i,answer:s=>get(s,'work_authorization.requires_sponsorship')},
 {key:'authorized_us',re:/authori[sz]ed to work|legally (authori[sz]ed|eligible|able|permitted)|right to work|eligible to work|work authori[sz]ation/i,answer:s=>get(s,'work_authorization.authorized_us')},
 {key:'other_citizenship',re:/permanent resident status in a country outside|citizen of (any )?(another|other) country|dual citizen/i,answer:s=>get(s,'work_authorization.other_citizenship')},
 {key:'us_person',re:/u\.?s\.? person|protected (individual|person)|export control|\bitar\b|\bear\b/i,answer:s=>get(s,'work_authorization.us_person')},
 {key:'us_citizen',re:/u\.?s\.? citizen|citizen of the united states|united states citizen|permanent resident of the united states|green card/i,answer:s=>get(s,'work_authorization.us_citizen')},
 {key:'adult',re:/18 years|age of (18|majority)|at least 18/i,answer:s=>get(s,'eligibility.over_18')},
 {key:'previously_applied',re:/applied for any (other )?(role|position|job)|previously applied|applied (to|with) .{0,60}(before|past|previously)/i,answer:s=>get(s,'conflicts.previously_applied')},
 {key:'related_to_employee',re:/relative|related to (any|an)|family member|immediate family|know anyone who works|spouse|domestic partner/i,answer:s=>get(s,'conflicts.related_to_employee')},
 {key:'previously_employed',re:/previously (been )?(worked|employed)|ever (worked|been employed)|former (employee|worker)|current(ly)? employ(ed)? (by|at)|worked (for|at) .{0,60} before|previous worker/i,answer:s=>get(s,'conflicts.previously_employed')},
 {key:'restrictive_agreement',re:/non-?compete|non-?solicit|bound by any agreement|commitments to another|restrictive covenant/i,answer:s=>get(s,'conflicts.restrictive_agreement')},
 {key:'government_official',re:/government official|public official|government (employee|employment)|department of defense|\bdod\b|politically exposed/i,answer:s=>get(s,'conflicts.government_official')},
 {key:'outside_business',re:/secondary .{0,20}employment|outside (employment|business)|business activit|board of (directors|advisors)|ownership|own,? (or )?control/i,answer:s=>get(s,'conflicts.outside_business')},
 {key:'ip_disclosure',re:/intellectual property|patents?|trademarks?|copyrights?/i,answer:s=>get(s,'conflicts.ip_to_disclose')},
 {key:'license_or_clearance',re:/security clearance|active clearance|\bclearance\b/i,answer:s=>get(s,'eligibility.security_clearance')},
 {key:'currently_enrolled',re:/currently enrolled|current(ly)? a student/i,answer:s=>get(s,'eligibility.currently_enrolled')},
 {key:'highest_education',re:/highest (level of )?(education|degree)/i,answer:s=>get(s,'preferences.highest_education')},
 {key:'background_check',re:/background check|drug (screen|test)|criminal/i,answer:s=>get(s,'preferences.background_check_consent')},
 {key:'relocate',re:/relocat/i,answer:s=>get(s,'preferences.willing_to_relocate')},
 {key:'travel',re:/travel/i,answer:s=>get(s,'preferences.willing_to_travel')},
 {key:'onsite',re:/on-?site|in (the )?office|commut|hybrid/i,answer:s=>get(s,'preferences.onsite_ok')},
 {key:'ai_policy',re:/artificial intelligence|\bai tools?\b|\bai\b.{0,20}policy/i,answer:s=>get(s,'consents.ai_tools_policy')},
 {key:'terms',re:/consent|acknowledge|agree|certify|attest|i accept|privacy (notice|policy)|terms/i,answer:s=>get(s,'consents.accept_application_terms')}
];

// Free-text defaults, tried in order after the sheet's text_answers; the first non-empty value wins.
export const TEXT_RULES=[
 {key:'linkedin',re:/linkedin/i,answer:s=>s.links?.linkedin},
 {key:'github',re:/github/i,answer:s=>s.links?.github},
 {key:'website',re:/website|portfolio|personal (site|url)/i,answer:s=>s.links?.website||s.links?.github},
 {key:'salary',re:/salary|compensation|pay expectation|desired pay/i,answer:s=>s.preferences?.salary_expectation},
 // Availability only: a date part ("Start date year", "End date month") belongs to an education or employment entry.
 {key:'start_date',re:/^(?!.*\b(year|month|day)\b).*(start date|available to start|earliest (date|start)|notice period)/i,answer:s=>s.preferences?.start_date},
 {key:'citizenship',re:/countr(y|ies) (where you have|of) citizenship|country of citizenship|citizenship/i,answer:s=>(s.work_authorization?.citizenships||[]).join(', ')||undefined},
 {key:'current_employer',re:/current (company|employer)|most recent (company|employer)/i,answer:s=>s.current_employer},
 {key:'how_did_you_hear',re:/how did you (hear|learn|find)/i,answer:s=>s.preferences?.how_did_you_hear},
 {key:'location',re:/^(current )?(location|city)\b|where are you (currently )?(located|based)/i,answer:s=>s.location_display},
 {key:'pronouns',re:/pronoun/i,answer:s=>s.identity?.pronouns}
];

export function demographicCategory(label){
 const l=String(label||'');
 for(const [cat,re] of DEMOGRAPHIC_CATEGORIES)if(re.test(l))return cat;
 return null;
}

// Deterministic bank key: lowercase ASCII words joined by "_", without punctuation (apostrophes and dots inside
// a word such as "U.S." are dropped), "(optional)"/"(required)" markers, required asterisks or a few filler
// words, capped at a word boundary. Labels that differ only in
// case, punctuation, a trailing "?" or those markers collide on purpose.
const FILLER=new Set(['a','an','the','please','kindly']);
export const QUESTION_KEY_RE=/^[a-z0-9][a-z0-9_]{0,99}$/;
export function questionKey(label){
 const words=String(label??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  .replace(/[([](optional|required)[)\]]/g,' ').replace(/['\u2018\u2019`]|(?<=[a-z0-9])\.(?=[a-z0-9])/g,'').replace(/[^a-z0-9]+/g,' ')
  .trim().split(' ').filter(w=>w&&!FILLER.has(w));
 let key='';
 for(const w of words){if(key.length+(key?1:0)+w.length>QUESTION_BANK_LIMITS.key)break;key+=(key?'_':'')+w;}
 return key||(words[0]||'').slice(0,QUESTION_BANK_LIMITS.key);
}

// Interview grouping. Demographic questions are declined by the engine and need no interview.
const CATEGORY_RULES=[
 ['work_authorization',/sponsor|visa\b|authori[sz]|eligib|right to work|citizen|permanent resident|green card|work permit|clearance|export control|u\.?s\.? person/i],
 ['compensation',/salary|compensation|\bpay\b|pay (range|expectation)|wage|hourly rate|equity|base (pay|salary)/i],
 ['language',/\blanguages?\b|fluen|bilingual|\bspeak\b|proficiency in (english|spanish|french|german|japanese|mandarin|chinese|korean|portuguese)/i],
 ['availability_location',/relocat|located|location|based in|where .{0,40}(live|work from|reside)|reside|commut|on-?site|in[- ](the )?office|hybrid|remote|time ?zone|travel|start date|earliest|notice period|availab|country|city|state\b/i],
 ['experience_skills',/years|experience|proficien|familiar|skill|degree|education|universit|school|certif|licen[cs]e|built|shipped|worked (with|on)|portfolio|github|publication/i],
 ['motivation',/\bwhy\b|tell us|describe|what (excites|interests|motivates|draws)|cover letter|additional information|anything else/i]
];
export function questionCategory(label,type=null){
 if(demographicCategory(label))return 'demographic';
 const l=String(label||'');
 for(const [cat,re] of CATEGORY_RULES)if(re.test(l))return cat;
 return type==='textarea'?'motivation':'other';
}

const CLOSED_TYPES=new Set(['select','multi_select','boolean']),FREE_TYPES=new Set(['text','textarea','number','date','location']);

// An explicit interview answer for this label, from sheet.question_bank_answers[questionKey(label)].
export function bankAnswer(label,sheet){
 const qb=sheet?.question_bank_answers;if(!isObject(qb))return undefined;
 const v=qb[questionKey(label)];return present(v)?v:undefined;
}

// How the sheet answers one question, mirroring the engine: closed questions use question_bank_answers then
// QUESTION_RULES (first match); free text uses question_bank_answers, text_answers, then TEXT_RULES. An unknown
// type tries both. Returns {answered_by, value} or null.
export function questionAnswer(label,sheet,{type=null}={}){
 const s=sheet||{},text=String(label||'').replace(/\s+/g,' ').trim();
 if(!text)return null;
 const qb=bankAnswer(text,s);if(qb!==undefined)return {answered_by:'question_bank_answers',value:qb};
 if(!FREE_TYPES.has(type))for(const r of QUESTION_RULES)if(r.re.test(text)){const v=r.answer(s);if(present(v))return {answered_by:`rule:${r.key}`,value:v};break;}
 if(CLOSED_TYPES.has(type))return null;
 for(const [k,v] of Object.entries(s.text_answers||{}))if(k&&present(v)&&text.toLowerCase().includes(k.toLowerCase()))return {answered_by:`text_answers:${k}`,value:v};
 for(const r of TEXT_RULES)if(r.re.test(text)){const v=r.answer(s);if(present(v))return {answered_by:`text_rule:${r.key}`,value:v};}
 return null;
}

// record_application_questions input -> clean questions (one per key). Throws a 400 with details; never echoes values.
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean=v=>String(v).replace(/\s+/g,' ').trim();
export function normalizeHarvest(a){
 const L=QUESTION_BANK_LIMITS;
 const fail=(message,details={})=>{throw Object.assign(new Error(message),{status:400,details});};
 if(typeof a.job_id!=='string'||!UUID_RE.test(a.job_id))fail('invalid_job_id',{action:'Pass the job_id of one of this person\'s jobs.'});
 const provider=typeof a.provider==='string'?a.provider.trim().toLowerCase():'';
 if(!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(provider))fail('invalid_provider',{action:'Name the ATS, for example greenhouse, ashby or lever.'});
 if(!Array.isArray(a.questions))fail('invalid_questions');
 if(a.questions.length>L.per_call)fail('too_many_questions',{max_items:L.per_call});
 const byKey=new Map();
 a.questions.forEach((q,index)=>{
  if(!isObject(q))fail('invalid_question',{index});
  const label=typeof q.label==='string'?clean(q.label):'';
  if(!label||label.length>L.label)fail('invalid_question_label',{index,max_length:L.label});
  const key=questionKey(label);if(!key)fail('invalid_question_label',{index,action:'A label needs at least one letter or digit.'});
  if(q.type!=null&&typeof q.type!=='string')fail('invalid_question_type',{index});
  if(q.required!=null&&typeof q.required!=='boolean')fail('invalid_question_required',{index});
  if(q.demographic!=null&&typeof q.demographic!=='boolean')fail('invalid_question_demographic',{index});
  if(q.options!=null&&(!Array.isArray(q.options)||q.options.length>L.input_options||q.options.some(o=>typeof o!=='string')))fail('invalid_question_options',{index,max_items:L.input_options});
  for(const k of Object.keys(q))if(!['label','type','required','options','demographic'].includes(k))fail('invalid_question',{index,unknown_field:k.slice(0,40)});
  const type=QUESTION_TYPES.includes(q.type)?q.type:'other';
  const options=[...new Set((q.options||[]).map(o=>clean(o).slice(0,L.option)).filter(Boolean))];
  const prev=byKey.get(key);
  if(prev){prev.required=prev.required||q.required===true;prev.demographic=prev.demographic||q.demographic===true;prev.options=[...new Set([...prev.options,...options])];return;}
  byKey.set(key,{key,label,type,required:q.required===true,demographic:q.demographic===true,options});
 });
 return {job_id:a.job_id.toLowerCase(),provider,questions:[...byKey.values()]};
}

const emptyBank=()=>({schema_version:QUESTION_BANK_VERSION,questions:{}});
// Merge one job's harvested questions into a bank. seen_count counts distinct jobs (a re-harvest of the
// same job does not inflate it); the bank keeps at most `questions` entries and `json` characters,
// dropping the least-seen (then least recently seen) questions first.
export function mergeQuestionBank(current,{job_id,provider,questions},now=new Date().toISOString(),limits=QUESTION_BANK_LIMITS){
 const L=limits;
 const bank=isObject(current)&&current.schema_version===QUESTION_BANK_VERSION&&isObject(current.questions)?structuredClone(current):emptyBank();
 const added=[],updated=[];
 for(const q of questions){
  const category=q.demographic?'demographic':questionCategory(q.label,q.type);
  let e=bank.questions[q.key];
  if(!e){e=bank.questions[q.key]={key:q.key,label:q.label,variants:[],type:q.type,options:[],required_seen:false,seen_count:0,providers:[],jobs:[],first_seen:now,last_seen:now,category};added.push(q.key);}
  else updated.push(q.key);
  if(!e.jobs.includes(job_id)){e.seen_count=(e.seen_count||0)+1;e.jobs=[job_id,...e.jobs].slice(0,L.jobs);}
  if(q.label!==e.label&&!e.variants.includes(q.label)&&e.variants.length<L.variants)e.variants.push(q.label);
  if(!e.type||e.type==='other')e.type=q.type;
  e.options=[...new Set([...(e.options||[]),...q.options])].slice(0,L.options);
  e.required_seen=e.required_seen||q.required;
  if(!e.providers.includes(provider)&&e.providers.length<L.providers)e.providers.push(provider);
  e.last_seen=now;
  if(e.category!=='demographic')e.category=category;
 }
 const order=Object.values(bank.questions).sort((x,y)=>(x.seen_count-y.seen_count)||String(x.last_seen).localeCompare(String(y.last_seen))||x.key.localeCompare(y.key));
 const dropped=[];
 while(order.length>L.questions)dropped.push(order.shift().key);
 for(const k of dropped)delete bank.questions[k];
 while(order.length>1&&JSON.stringify(bank).length>L.json){const k=order.shift().key;dropped.push(k);delete bank.questions[k];}
 bank.updated_at=now;
 const gone=new Set(dropped);
 return {bank,added:added.filter(k=>!gone.has(k)),updated,dropped};
}

// get_application_question_bank: each question with whether the current sheet answers it, sorted by seen_count.
// Demographic questions count separately and are listed only with include_demographic (the engine declines them).
export const QUESTION_BANK_STATUSES=['unanswered','answered','all'];
export function questionBankView(bank,sheet,{status='unanswered',include_demographic=false,limit=100,offset=0}={}){
 const entries=Object.values(isObject(bank?.questions)?bank.questions:{});
 const rows=entries.map(e=>{
  if(e.category==='demographic')return {...e,answered:true,answered_by:'demographic'};
  let hit=null;for(const l of [e.label,...(e.variants||[])])if((hit=questionAnswer(l,sheet,{type:e.type})))break;
  return {...e,answered:!!hit,answered_by:hit?.answered_by??null};
 });
 const counted=rows.filter(r=>r.category!=='demographic');
 const counts={total:rows.length,demographic:rows.length-counted.length,answered:counted.filter(r=>r.answered).length,unanswered:counted.filter(r=>!r.answered).length,
  required_unanswered:counted.filter(r=>!r.answered&&r.required_seen).length};
 const matching=rows.filter(r=>(include_demographic||r.category!=='demographic')&&(status==='all'||(status==='answered')===r.answered))
  .sort((x,y)=>(y.seen_count-x.seen_count)||(Number(y.required_seen)-Number(x.required_seen))||x.key.localeCompare(y.key));
 return {schema_version:QUESTION_BANK_VERSION,status,include_demographic,counts,total_matching:matching.length,limit,offset,updated_at:bank?.updated_at??null,items:matching.slice(offset,offset+limit)};
}
