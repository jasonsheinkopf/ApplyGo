#!/usr/bin/env node
// One-time import of the old private résumé files into the person's ApplyGo database.
//
//   node scripts/operator/import-resume-masters.mjs --person <id> --masters <resume-masters.json>
//     [--tailor <resume-tailor.json>] [--job-map <keys.json>] [--doc <base>=<Doc id or link>[@<revision>]]... [--apply]
//
// Each base in the masters file becomes a résumé base (save_resume_base): its headline, skills_first and
// sections, and the file's headline_rule. --doc records the base's master Google Doc in the person's Drive
// (and, after @, the Drive revision the file matches); without it the base has no Doc yet, and the next
// résumé session links one (playbooks/applications/resume-generation.md). Each tailoring entry whose key is
// a job id, or maps to one in --job-map ({"<entry key>": "<job id>"}), becomes that job's tailoring
// (save_resume_tailoring); other entries are listed and skipped.
//
// The contact line is built from the person's profile (career.person). The file's phone number and location
// (the contact parts that are neither an email nor a link) are copied there with update_person_profile when
// the profile has none; a profile value that differs is kept and reported. The name is not imported. The plan
// reports whether the file's name and other contact parts differ from the profile, by count only.
//
// Dry run by default: reads the stored bases and prints the plan. --apply writes through the ApplyGo MCP
// tools (operator session from connect.mjs). Request ids come from the content, so re-running is safe.
// Never prints the résumé text.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import process from 'node:process';
import {argValue,hasFlag,requirePerson} from './session.mjs';
import {validateMasters} from '../../apply/resume/masters.mjs';
import {normalizeBaseContent,normalizeHeadlineRule,normalizeTailoring,masterDocId,canonicalJson,RESUME_BASE_KEY_RE}
 from '../../neon/functions/src/applygo-mcp/resume-bases.mjs';
import {normalizeProfileUpdate} from '../../neon/functions/src/applygo-mcp/onboarding-profile.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// The job families the builder used to know by name. A masters file written for them keeps the same
// matching when its focus phrases are plain strings: the import adds these patterns, in this order.
export const LEGACY_FOCUS_PATTERNS={
 educator:['educat|teach|train(ing|er)\\b|curriculum|(?<!machine |deep |reinforcement )learning|enablement|devrel|developer relations|evangel|advocate|instruct'],
 customer:['forward[- ]?deploy|deployed|deployment|solution|field|applications? engineer|customer|pre-?sales|sales engineer|implementation|consult'],
 systems:['test|validation|verification|v&v|hil|hardware-in|vehicle|automotive|autonom|robot|sensor|simulation|embedded|firmware|perception|edge'],
};

const requestId=(kind,key,payload)=>`import-${kind}-${key}-${createHash('sha256').update(canonicalJson(payload)).digest('hex').slice(0,16)}`;
const body=r=>r&&typeof r==='object'&&'replayed' in r&&r.result?r.result:r;

// The old top-level headline_rule, with plain-string legacy families given their old patterns and order.
export function convertHeadlineRule(rule){
 if(rule==null)return null;
 const focus=rule.focus&&typeof rule.focus==='object'?rule.focus:null;
 if(!focus)return normalizeHeadlineRule(rule);
 const legacy=Object.keys(LEGACY_FOCUS_PATTERNS).filter(k=>k in focus);
 const order=[...legacy,...Object.keys(focus).filter(k=>!legacy.includes(k)&&k!=='default'),...('default' in focus?['default']:[])];
 const out={};
 for(const k of order){
  const v=focus[k];
  out[k]=typeof v==='string'&&LEGACY_FOCUS_PATTERNS[k]?{phrase:v,match:LEGACY_FOCUS_PATTERNS[k]}:v;
 }
 return normalizeHeadlineRule({...rule,focus:out});
}

// --doc base=<id or link>[@revision], repeatable.
export function parseDocs(argv){
 const docs={};
 argv.forEach((a,i)=>{
  if(a!=='--doc')return;
  const v=String(argv[i+1]||''),eq=v.indexOf('=');
  if(eq<1)throw new Error('--doc takes <base>=<Doc id or link>[@<revision>]');
  const base=v.slice(0,eq),rest=v.slice(eq+1),at=rest.lastIndexOf('@');
  const id=masterDocId(at>0?rest.slice(0,at):rest);
  if(!id)throw new Error(`--doc ${base}: not a Google Doc id or link`);
  docs[base]={master_doc_id:id,...(at>0?{master_doc_revision:rest.slice(at+1)}:{})};
 });
 return docs;
}

// The old contact line "a | b | c" split into what the profile holds: emails and links are already profile
// fields; a part that is a valid phone number is the phone; any other part (text with no @ and no web
// address) is the location. Two candidates for one field are ambiguous and copy nothing.
const LINKISH=/^(https?:\/\/)?(www\.)?[^\s/@,]+\.[a-z]{2,}(\/\S*)?$/i;
export function contactFromMasters(line){
 const parts=String(line||'').split('|').map(x=>x.trim()).filter(Boolean);
 const phones=[],places=[];
 for(const part of parts){
  if(part.includes('@')||LINKISH.test(part))continue;
  let phone=null;try{phone=normalizeProfileUpdate({fields:{phone:part}}).values.phone;}catch{}
  if(phone){phones.push(phone);continue;}
  try{places.push(normalizeProfileUpdate({fields:{location:part}}).values.location);}catch{}
 }
 return {phone:phones.length===1?phones[0]:null,location:places.length===1?places[0]:null,
  ambiguous:[...(phones.length>1?['phone']:[]),...(places.length>1?['location']:[])]};
}

const sameParts=(a,b)=>{const n=s=>String(s).toLowerCase().replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/+$/,'').trim();const B=new Set(b.map(n));return a.filter(x=>!B.has(n(x)));};

// The calls to make, and what the plan reports. existing: get_resume_bases (include_content) for the person.
export function planImport({person,masters,tailor=null,docs={},jobMap={},existing=null}){
 validateMasters(masters);
 const unknownDoc=Object.keys(docs).find(b=>!Object.hasOwn(masters.masters,b));
 if(unknownDoc)throw new Error(`--doc names ${unknownDoc}, which is not a base in the masters file`);
 const rule=convertHeadlineRule(masters.headline_rule);
 const stored=new Map((existing?.bases||[]).map(b=>[b.base_key,b]));
 const bases=[],tailoring=[],skipped=[];
 for(const [key,m] of Object.entries(masters.masters)){
  if(!RESUME_BASE_KEY_RE.test(key))throw new Error(`base key ${key} is not 1-40 lower-case letters, digits, _ or - starting with a letter; rename it in the file first`);
  const args={person_id:person,base_key:key,content:normalizeBaseContent({headline:m.headline,skills_first:m.skills_first===true,sections:m.sections}),
   headline_rule:convertHeadlineRule(m.headline_rule)??rule,...(docs[key]||{})};
  const old=stored.get(key);
  const same=old&&canonicalJson(old.content)===canonicalJson(args.content)&&canonicalJson(old.headline_rule??null)===canonicalJson(args.headline_rule)
   &&(!docs[key]||(old.master_doc_id===docs[key].master_doc_id&&(docs[key].master_doc_revision==null||old.master_doc_revision===docs[key].master_doc_revision)));
  bases.push({base_key:key,action:!old?'create':same?'unchanged':'update',sections:args.content.sections.length,doc:Boolean(docs[key]),args:{...args,request_id:requestId('base',key,args)}});
 }
 for(const [key,entry] of Object.entries(tailor||{})){
  const job=UUID.test(key)?key:jobMap[key];
  if(!job||!UUID.test(job)){skipped.push({key,reason:'no job id (add it to --job-map)'});continue;}
  const base=entry?.base||Object.keys(masters.masters)[0];
  if(!Object.hasOwn(masters.masters,base)){skipped.push({key,reason:`base ${base} is not in the masters file`});continue;}
  const {base:_b,...rest}=entry||{};
  let t;try{t=normalizeTailoring(rest);}catch(e){skipped.push({key,reason:`${e.message}${e.details?.field?` (${e.details.field})`:''}`});continue;}
  const args={person_id:person,job_id:job.toLowerCase(),base_key:base,tailoring:t};
  tailoring.push({key,job_id:args.job_id,base_key:base,args:{...args,request_id:requestId('tailoring',args.job_id,args)}});
 }
 const profile=existing?.contact||null;
 // Phone and location: copied when the profile has none, kept (and reported) when it holds another value.
 const found=contactFromMasters(masters.contact),fields={},profileFields={};
 for(const k of ['phone','location']){
  const stored=profile?.[k]??null;
  profileFields[k]=!found[k]?(found.ambiguous.includes(k)?'ambiguous':'not_in_file'):stored==null||stored===''?'set':stored===found[k]?'same':'kept_profile_value';
  if(profileFields[k]==='set')fields[k]=found[k];
 }
 const profileUpdate=Object.keys(fields).length?{person_id:person,fields,request_id:requestId('profile','contact',{person,fields})}:null;
 const after={...(profile||{}),...fields};
 const contact=profile?{
  name_matches:String(profile.full_name||'').trim()===String(masters.name).trim(),
  parts_not_in_profile:sameParts(String(masters.contact).split('|').map(x=>x.trim()).filter(Boolean),[...(profile.parts||[]),...['phone','location'].map(k=>after[k]).filter(Boolean)]).length,
 }:null;
 return {bases,tailoring,skipped,contact,profile_fields:profileFields,profile_update:profileUpdate};
}

function report(plan,applied){
 const lines=[];
 for(const b of plan.bases)lines.push(`base ${b.base_key}: ${b.action}${b.doc?' (with master Doc)':' (no master Doc yet)'}, ${b.sections} sections${applied?` -> ${applied.bases[b.base_key]}`:''}`);
 for(const t of plan.tailoring)lines.push(`tailoring ${t.key} -> job ${t.job_id} (base ${t.base_key})${applied?` -> ${applied.tailoring[t.key]}`:''}`);
 for(const s of plan.skipped)lines.push(`skipped tailoring ${s.key}: ${s.reason}`);
 const said={set:'copied to the profile',same:'already in the profile',kept_profile_value:'differs from the profile; the profile value is kept',not_in_file:'not in the masters file',ambiguous:'more than one candidate in the masters file; set it with update_person_profile'};
 for(const k of ['phone','location'])if(plan.profile_fields?.[k])lines.push(`profile ${k}: ${plan.profile_fields[k]==='set'&&!applied?'will be copied to the profile':said[plan.profile_fields[k]]}${applied&&plan.profile_fields[k]==='set'?` -> ${applied.profile}`:''}`);
 if(plan.contact){
  if(!plan.contact.name_matches)lines.push('profile: full_name differs from the masters file name (the builder uses the profile; fix it with update_person_profile if needed)');
  if(plan.contact.parts_not_in_profile)lines.push(`profile: ${plan.contact.parts_not_in_profile} contact part(s) in the masters file are not in the profile email, phone, links or location (the builder uses the profile)`);
 }
 return lines.join('\n');
}

async function main(argv){
 const person=requirePerson(argv),mastersPath=argValue(argv,'--masters'),tailorPath=argValue(argv,'--tailor'),mapPath=argValue(argv,'--job-map');
 if(!mastersPath)throw new Error('usage: import-resume-masters.mjs --person <id> --masters <file> [--tailor <file>] [--job-map <file>] [--doc <base>=<doc>[@<revision>]]... [--apply]');
 const read=p=>JSON.parse(readFileSync(p,'utf8'));
 const {operatorClient}=await import('./mcp.mjs');
 const client=operatorClient(argv);
 const existing=body(await client.call('get_resume_bases',{person_id:person,include_content:true,include_inactive:true}));
 const plan=planImport({person,masters:read(mastersPath),tailor:tailorPath?read(tailorPath):null,docs:parseDocs(argv),jobMap:mapPath?read(mapPath):{},existing});
 if(!hasFlag(argv,'--apply')){console.log(report(plan,null));console.log('DRY RUN: nothing written. Re-run with --apply to write.');return;}
 const applied={bases:{},tailoring:{},profile:null};
 for(const b of plan.bases)applied.bases[b.base_key]=b.action==='unchanged'?'unchanged':body(await client.call('save_resume_base',b.args)).action;
 for(const t of plan.tailoring)applied.tailoring[t.key]=body(await client.call('save_resume_tailoring',t.args)).action;
 if(plan.profile_update)applied.profile=body(await client.call('update_person_profile',plan.profile_update)).action;
 console.log(report(plan,applied));
 const after=body(await client.call('get_resume_bases',{person_id:person}));
 console.log(`read back: ${after.bases.map(b=>`${b.base_key} v${b.version}`).join(', ')}`);
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.code||''} ${e.message}`.trim());process.exitCode=1;});
