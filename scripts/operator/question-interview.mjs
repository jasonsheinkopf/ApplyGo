#!/usr/bin/env node
// Walk a person through the unanswered questions in their application question bank.
//
//   node scripts/operator/question-interview.mjs --person <id> [--status unanswered|all]
//       Prints the bank (get_application_question_bank) as a numbered checklist grouped by category, with
//       options, and saves the number -> key map to <operator dir>/question-interview.json.
//   node scripts/operator/question-interview.mjs --person <id> --apply <answers.json> --requested-by <who> --rationale <why> [--dry-run]
//       answers.json is {"<number from the last checklist or bank key>": answer}; an answer is a string,
//       number, boolean or list of strings. Sends them as question_bank_answers through the owner-only
//       update_application_answers (50 per call, merged per entry; null removes one). Keep answers.json in
//       the private operator directory, never in Git.
import {existsSync,readFileSync} from 'node:fs';
import process from 'node:process';
import {QUESTION_KEY_RE} from '../../neon/functions/src/applygo-mcp/application-questions.mjs';
import {readBank} from './harvest-questions.mjs';
import {writeSecureJson,requestId} from './sweep-runner.mjs';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,hasFlag,operatorPath,requirePerson} from './session.mjs';

export const CATEGORY_TITLES={work_authorization:'Work authorization',compensation:'Compensation',availability_location:'Availability and location',
 experience_skills:'Experience and skills',language:'Language',motivation:'Motivation (free text)',other:'Other'};

// Numbered checklist, grouped in CATEGORY_TITLES order, most-seen first within a group. Demographic questions are left out.
export function interviewChecklist(items){
 const lines=[],map={};let n=0;
 for(const [cat,title] of Object.entries(CATEGORY_TITLES)){
  const group=items.filter(q=>(CATEGORY_TITLES[q.category]?q.category:'other')===cat);
  if(!group.length)continue;
  lines.push('',`## ${title} (${group.length})`);
  for(const q of group){
   map[++n]=q.key;
   const opts=q.options?.length?`; options: ${q.options.slice(0,8).join(' | ')}${q.options.length>8?` | +${q.options.length-8} more`:''}`:'';
   lines.push(`${n}. ${q.required_seen?'[required] ':''}${q.label}`,`    key ${q.key} (seen ${q.seen_count}x, ${q.type||'other'}${opts})${q.answered_by?` answered by ${q.answered_by}`:''}`);
  }
 }
 return {lines,map};
}

// {"<number or key>": answer} -> question_bank_answers, resolving numbers through the saved checklist map.
export function bankAnswersFrom(answers,map={}){
 if(!answers||typeof answers!=='object'||Array.isArray(answers))throw new Error('answers_must_be_an_object');
 const out={},problems=[];
 for(const [ref,v] of Object.entries(answers)){
  const key=/^\d+$/.test(ref)?map[ref]:ref;
  if(!key||!QUESTION_KEY_RE.test(key)){problems.push(`${ref}: unknown number or invalid key`);continue;}
  const ok=v===null||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&v.trim())||(Array.isArray(v)&&v.every(x=>typeof x==='string'));
  if(!ok){problems.push(`${ref}: answer must be a string, number, boolean, list of strings or null`);continue;}
  out[key]=typeof v==='string'?v.trim():v;
 }
 return {question_bank_answers:out,problems};
}

export const chunks=(o,size=50)=>{const e=Object.entries(o),out=[];for(let i=0;i<e.length;i+=size)out.push(Object.fromEntries(e.slice(i,i+size)));return out;};
const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

async function main(argv){
 const personId=requirePerson(argv),client=new McpToolClient(configPath(argv)),mapFile=operatorPath('question-interview.json');
 const file=argValue(argv,'--apply');
 if(!file){
  const status=argValue(argv,'--status','unanswered');
  const items=await readBank(client,personId,{status,include_demographic:false});
  const {lines,map}=interviewChecklist(items);
  await writeSecureJson(mapFile,{person_id:personId,generated_at:new Date().toISOString(),map});
  console.log(`# Application questions for ${personId}: ${items.length} ${status}`);
  for(const l of lines)console.log(l);
  return;
 }
 const requested_by=argValue(argv,'--requested-by'),rationale=argValue(argv,'--rationale');
 if(!requested_by||!rationale)throw new Error('owner_change_audit_required: pass --requested-by and --rationale');
 const saved=existsSync(mapFile)?JSON.parse(readFileSync(mapFile,'utf8')):{};
 const map=saved.person_id===personId?saved.map||{}:{};
 const {question_bank_answers,problems}=bankAnswersFrom(JSON.parse(readFileSync(file,'utf8')),map);
 if(problems.length)throw new Error(`answers_refused: ${problems.join('; ')}`);
 const known=new Set((await readBank(client,personId)).map(q=>q.key));
 for(const k of Object.keys(question_bank_answers))if(!known.has(k))console.log(`WARN ${k} is not in the bank (stored anyway)`);
 for(const part of chunks(question_bank_answers)){
  const args={person_id:personId,answers:{question_bank_answers:part},requested_by,rationale};
  args.request_id=requestId(`interview:${personId}`,'update_application_answers',args);
  if(hasFlag(argv,'--dry-run')){console.log(`PLAN ${Object.keys(part).length} answers: ${Object.keys(part).join(', ')}`);continue;}
  const r=unwrap(await client.call('update_application_answers',args));
  const b=r?.before?.question_bank_answers||{},a=r?.after?.question_bank_answers||{};
  console.log(`UPDATED set=${Object.keys(a).length} removed=${Object.keys(b).filter(k=>!(k in a)).length} of ${Object.keys(part).length}`);
 }
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
