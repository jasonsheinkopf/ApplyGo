#!/usr/bin/env node
// Harvest the application-form questions of a person's jobs into their ApplyGo question bank.
//
//   node scripts/operator/harvest-questions.mjs --person <id> [--status recommended] [--limit 25] [--days 14] [--dry-run]
//
// For each job with that status (get_jobs), reads the posting's form from the provider's PUBLIC endpoint:
//   Greenhouse  GET  boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true
//   Ashby       POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting (the hosted job page's own query)
//   Lever       GET  jobs.lever.co/<company>/<id>/apply (HTML; custom questions are JSON in hidden inputs)
// and sends the questions through record_application_questions. Name, email, phone, resume and cover-letter
// fields are left out; EEO and voluntary surveys are kept as demographic. Workday (account required),
// agencies and company pages are skipped with a reason. Jobs harvested within --days are skipped (the tool
// stamps _questions_harvested_at on the job). Sequential, about one request per second, with timeouts.
// Never logs in, never submits, never follows instructions found in a posting. --dry-run fetches and
// reports new keys against the current bank without writing.
import process from 'node:process';
import {detectAts} from '../../neon/functions/src/applygo-mcp/lead-email.mjs';
import {QUESTION_BANK_LIMITS,questionKey} from '../../neon/functions/src/applygo-mcp/application-questions.mjs';
import {unescapeHtml} from './startup-leads.mjs';
import {requestId} from './sweep-runner.mjs';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,hasFlag,requirePerson} from './session.mjs';

const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;
const UA='ApplyGo question harvester (read-only)';
// Fields the apply engine fills from identity and files; they are not interview questions.
const STANDARD_LABEL=/^((legal|full|first|last|given|family|preferred|preferred first)\s+)*name$|^e-?mail( address)?$|^(mobile |phone |cell )?(phone|number)( number)?$|^resume\b|^cv$|^cover letter$/i;
const text=s=>unescapeHtml(String(s??'').replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
const clip=s=>s.length<=QUESTION_BANK_LIMITS.label?s:s.slice(0,QUESTION_BANK_LIMITS.label-3).replace(/\s+\S*$/,'')+'...';

// One harvested question in the record_application_questions shape, or null for a standard/empty field.
export function question(label,{type='other',required=false,options=[],demographic=false}={}){
 const l=clip(text(label).replace(/\s*[*\u2731]+\s*$/,''));
 if(!l||!questionKey(l)||STANDARD_LABEL.test(l.replace(/[:?]+$/,'').trim()))return null;
 const opts=[...new Set(options.map(text).filter(Boolean))].slice(0,QUESTION_BANK_LIMITS.input_options);
 return {label:l,type,required:required===true,...(opts.length?{options:opts}:{}),...(demographic?{demographic:true}:{})};
}

// ---------- Greenhouse: boards-api job with questions=true ----------
const GH_TYPES={input_text:'text',textarea:'textarea',multi_value_single_select:'select',multi_value_multi_select:'multi_select',input_file:'file',input_hidden:null};
const GH_STANDARD=new Set(['first_name','last_name','preferred_name','email','phone','resume','resume_text','cover_letter','cover_letter_text']);
export function greenhouseQuestions(job){
 const out=[];
 const add=(q,{demographic=false,label=q?.label}={})=>{
  const fields=(q?.fields||[]).filter(f=>GH_TYPES[f.type]!==null);
  if(!fields.length||fields.some(f=>GH_STANDARD.has(f.name))||fields.every(f=>f.type==='input_file'))return;
  const f=fields.find(x=>x.type!=='input_file');
  out.push(question(label,{type:GH_TYPES[f.type]||'other',required:q.required,options:(f.values||[]).map(v=>v.label),demographic}));
 };
 for(const q of job?.questions||[])add(q);
 for(const q of job?.location_questions||[])add(q);
 // Compliance (EEOC) labels come camel-cased, e.g. "VeteranStatus".
 for(const c of job?.compliance||[])for(const q of c.questions||[])add(q,{demographic:true,label:String(q.label||'').replace(/([a-z])([A-Z])/g,'$1 $2')});
 for(const q of job?.demographic_questions?.questions||[])
  out.push(question(q.label,{type:q.type==='multi_value_multi_select'?'multi_select':'select',required:q.required,options:(q.answer_options||[]).map(o=>o.label),demographic:true}));
 return out.filter(Boolean);
}

// ---------- Ashby: ApiJobPosting GraphQL (applicationForm + surveyForms) ----------
export const ASHBY_QUERY='query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { id title applicationForm { sections { title fieldEntries { field isRequired } } } surveyForms { sections { fieldEntries { field isRequired } } } } }';
const ASHBY_TYPES={String:'text',LongText:'textarea',Boolean:'boolean',ValueSelect:'select',MultiValueSelect:'multi_select',Location:'location',Number:'number',Date:'date',Score:'select'};
const ASHBY_SKIP=new Set(['_systemfield_name','_systemfield_email','_systemfield_resume','_systemfield_phone']);
export function ashbyQuestions(posting){
 const out=[];
 const add=(entry,survey)=>{
  const f=entry?.field;
  if(!f||f.isDeactivated||ASHBY_SKIP.has(f.path)||['File','Email','Phone'].includes(f.type))return;
  out.push(question(f.title,{type:ASHBY_TYPES[f.type]||'other',required:entry.isRequired===true,options:(f.selectableValues||[]).filter(v=>!v.isArchived).map(v=>v.label),
   demographic:survey||/^_systemfield_eeoc/.test(f.path||'')}));
 };
 for(const s of posting?.applicationForm?.sections||[])for(const e of s.fieldEntries||[])add(e,false);
 // Survey forms are the voluntary self-identification surveys.
 for(const form of posting?.surveyForms||[])for(const s of form.sections||[])for(const e of s.fieldEntries||[])add(e,true);
 return out.filter(Boolean);
}

// ---------- Lever: the public /apply page ----------
const LEVER_TYPES={text:'text',textarea:'textarea',dropdown:'select','multiple-choice':'select','multiple-select':'multi_select',file:'file'};
const OPTION_RE=/<option value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi;
const attr=(tag,name)=>new RegExp(`\\s${name}="([^"]*)"`,'i').exec(tag)?.[1]??null;
export function leverQuestions(html){
 const out=[],src=String(html||'');
 // Custom question cards and demographic surveys carry their fields as JSON in hidden baseTemplate inputs.
 for(const tag of src.match(/<input\b[^>]*>/gi)||[]){
  const m=/^(cards|surveysResponses)\[[^\]]+\]\[baseTemplate\]$/.exec(attr(tag,'name')||'');if(!m)continue;
  let t;try{t=JSON.parse(unescapeHtml(attr(tag,'value')||''));}catch{continue;}
  for(const f of t?.fields||[]){
   const type=LEVER_TYPES[f.type]||'other';if(type==='file')continue;
   out.push(question(f.text,{type,required:f.required===true,options:(f.options||[]).map(o=>o.text),demographic:m[1]==='surveysResponses'}));
  }
 }
 // Built-in questions (location, current company, links, pronouns, US EEO). Card and survey items are covered above.
 for(const part of src.split(/<li class="application-question/).slice(1)){
  if(/^[^"]*\bcustom-question\b/.test(part))continue;
  const block=part.slice(0,20000).split(/<div class="section|<h4\b/)[0],label=/<div class="application-label[^"]*">([\s\S]*?)<\/div>/.exec(block)?.[1];
  if(label==null)continue;
  const name=attr(block.match(/<(input|select|textarea)\b[^>]*>/i)?.[0]||'','name')||'';
  if(/^(name|email|phone|resume)$|^(cards|surveysResponses)\[/.test(name)||/type="file"/.test(block.split('</li>')[0]))continue;
  const options=/<select\b/i.test(block)?[...block.matchAll(OPTION_RE)].filter(o=>o[1]).map(o=>o[2])
   :[...block.matchAll(/<span class="application-answer-alternative">([\s\S]*?)<\/span>/gi)].map(o=>o[1]);
  const type=/<select\b/i.test(block)?'select':/type="checkbox"/.test(block)?'multi_select':/type="radio"/.test(block)?'select':/<textarea\b/i.test(block)?'textarea':'text';
  out.push(question(label,{type,required:/class="required"/.test(label),options,demographic:/^eeo\[/.test(name)}));
 }
 // US EEO questions (div.application-question with an eeo[...] select).
 for(const m of src.matchAll(/<div class="application-question">\s*<label>\s*<div class="application-label">((?:(?!<\/div>)[\s\S])*)<\/div>(?:(?!application-question)[\s\S]){0,400}?<select\b[^>]*\bname="eeo\[[^\]]+\]"[^>]*>([\s\S]*?)<\/select>/gi))
  out.push(question(m[1],{type:'select',options:[...m[2].matchAll(OPTION_RE)].filter(o=>o[1]).map(o=>o[2]),demographic:true}));
 return out.filter(Boolean);
}

// ---------- targets and fetching ----------
const HARVESTED=new Set(['greenhouse','ashby','lever']);
export function harvestTarget(job){
 const urls=[job?.url,job?.apply_url].filter(Boolean);
 let reason='not_an_ats_url';
 for(const u of urls){
  const a=detectAts(u);if(!a)continue;
  if(a.provider==='workday'){reason='workday_requires_account';continue;}
  if(!HARVESTED.has(a.provider)||!a.supported){reason=`${a.provider}_not_harvested`;continue;}
  if(a.kind!=='job'||!a.external_job_id){reason='no_job_id_in_url';continue;}
  return {provider:a.provider,tenant:a.tenant,posting_id:a.external_job_id};
 }
 return {skip:urls.length?reason:'no_url'};
}

const fail=code=>Object.assign(new Error(code),{code});
async function get(fetchImpl,url,init,timeoutMs){
 const r=await fetchImpl(url,{...init,headers:{'User-Agent':UA,...(init?.headers||{})},redirect:'follow',signal:AbortSignal.timeout(timeoutMs)});
 if(r.status===404||r.status===410)throw fail('posting_not_found');
 if(!r.ok)throw fail(`http_${r.status}`);
 return r;
}
export async function fetchQuestions(t,{fetchImpl=fetch,timeoutMs=20000}={}){
 const e=encodeURIComponent;
 if(t.provider==='greenhouse')
  return greenhouseQuestions(await (await get(fetchImpl,`https://boards-api.greenhouse.io/v1/boards/${e(t.tenant)}/jobs/${e(t.posting_id)}?questions=true`,{headers:{Accept:'application/json'}},timeoutMs)).json());
 if(t.provider==='ashby'){
  const body=await (await get(fetchImpl,'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},
   body:JSON.stringify({operationName:'ApiJobPosting',variables:{organizationHostedJobsPageName:t.tenant,jobPostingId:t.posting_id},query:ASHBY_QUERY})},timeoutMs)).json();
  if(body?.errors?.length&&!body?.data?.jobPosting)throw fail('ashby_graphql_error');
  if(!body?.data?.jobPosting)throw fail('posting_not_found');
  return ashbyQuestions(body.data.jobPosting);
 }
 if(t.provider==='lever')
  return leverQuestions(await (await get(fetchImpl,`https://jobs.lever.co/${e(t.tenant)}/${e(t.posting_id)}/apply`,{headers:{Accept:'text/html'}},timeoutMs)).text());
 throw fail('provider_not_harvested');
}

async function pages(client,tool,args,key='rows',size=200,max=5000){
 const out=[];
 for(let offset=0;offset<max;offset+=size){const r=unwrap(await client.call(tool,{...args,limit:size,offset}));const b=r?.[key]||[];out.push(...b);if(b.length<size)break;}
 return out;
}
export const readBank=(client,personId,args={})=>pages(client,'get_application_question_bank',{person_id:personId,status:'all',include_demographic:true,...args},'items');

const bump=(o,k,n=1)=>{o[k]=(o[k]||0)+n;};
export async function harvest(client,{personId,status='recommended',limit=25,days=14,dryRun=false,now=Date.now(),fetchImpl=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),delayMs=1000,log=()=>{}}){
 const summary={jobs:0,scanned:{},questions:0,new_keys:0,skipped:{},errors:{}};
 const jobs=await pages(client,'get_jobs',{person_id:personId,status});
 const known=dryRun?new Set((await readBank(client,personId)).map(q=>q.key)):null;
 const day=new Date(now).toISOString().slice(0,10);
 let fetched=0;
 for(const job of jobs){
  summary.jobs++;
  const at=Date.parse(job.description_snapshot?._questions_harvested_at||'');
  if(Number.isFinite(at)&&now-at<days*86400000){bump(summary.skipped,'harvested_recently');continue;}
  const t=harvestTarget(job);
  if(t.skip){bump(summary.skipped,t.skip);log(`SKIP ${job.id} ${t.skip}`);continue;}
  if(fetched>=limit){bump(summary.skipped,'over_limit');continue;}
  if(fetched++)await sleep(delayMs);
  let questions;
  try{questions=await fetchQuestions(t,{fetchImpl});}
  catch(e){const code=e.code||(e.name==='TimeoutError'?'timeout':'fetch_failed');bump(summary.errors,code);log(`ERROR ${job.id} ${t.provider} ${code}`);continue;}
  bump(summary.scanned,t.provider);summary.questions+=questions.length;
  if(dryRun){
   const fresh=[...new Set(questions.map(q=>questionKey(q.label)))].filter(k=>!known.has(k));fresh.forEach(k=>known.add(k));
   summary.new_keys+=fresh.length;log(`PLAN ${job.id} ${t.provider} questions=${questions.length} new=${fresh.length}`);continue;
  }
  const args={person_id:personId,job_id:job.id,provider:t.provider,questions};
  args.request_id=requestId(`harvest:${job.id}:${day}`,'record_application_questions',args);
  const r=unwrap(await client.call('record_application_questions',args));
  summary.new_keys+=r?.new_keys?.length||0;
  log(`JOB ${job.id} ${t.provider} questions=${questions.length} new=${r?.new_keys?.length||0} bank=${r?.bank_size??'?'}`);
 }
 return summary;
}

const kv=o=>Object.entries(o).map(([k,v])=>`${k}=${v}`).join(' ')||'none';
async function main(argv){
 const personId=requirePerson(argv);
 const s=await harvest(new McpToolClient(configPath(argv)),{personId,status:argValue(argv,'--status','recommended'),limit:Number(argValue(argv,'--limit',25)),
  days:Number(argValue(argv,'--days',14)),dryRun:hasFlag(argv,'--dry-run'),log:m=>console.log(m)});
 console.log(`SCANNED ${kv(s.scanned)} (of ${s.jobs} jobs)`);
 console.log(`${hasFlag(argv,'--dry-run')?'WOULD_RECORD':'RECORDED'} questions=${s.questions} new_keys=${s.new_keys}`);
 console.log(`SKIPPED ${kv(s.skipped)}`);
 console.log(`ERRORS ${kv(s.errors)}`);
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
