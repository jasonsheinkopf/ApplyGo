#!/usr/bin/env node
// Apply one Gmail lifecycle/lead intake batch the agent prepared from the mailbox.
//
//   node scripts/operator/gmail-intake.mjs --person <id> --file <intake.json> [--commit]
//
// intake.json is private (it holds message IDs and lead bodies) and lives in the operator dir:
// {"lifecycle":[{message_id, thread_id?, at, job_id, company, title, event_type, basis}],
//  "noise":[{message_id, thread_id?, reason}],
//  "leads":[{message_id, thread_id?, received_at, body}]}
// lifecycle: record_application_event (source gmail, one stable request ID per message and event type),
//            then a `processed` checkpoint citing that request ID (the event also clears a manual-submit flag).
// noise:     an `ignored` checkpoint.
// leads:     ingest_lead_email (the server deduplicates and registers companies/sources/watches).
// Every touched message ID is read back from get_email_checkpoints. Dry run unless --commit.
// READ/UNREAD is never a checkpoint; mark a lead read only after its checkpoint reads back processed.
import {readFileSync} from 'node:fs';
import process from 'node:process';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,hasFlag,requirePerson} from './session.mjs';

const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;
const CLASSIFICATION={applied:'application_submission',rejected:'application_rejection',response:'application_response',interview:'application_interview',offer:'application_offer',withdrawn:'application_withdrawal'};

export function lifecycleCalls(personId,e){
 for(const k of ['message_id','at','job_id','event_type','company','title'])if(!e?.[k])throw new Error(`lifecycle_${k}_required`);
 const rq=`gmail:${e.message_id}:${e.event_type}:v1`;
 const event={person_id:personId,request_id:rq,job_id:e.job_id,event_type:e.event_type,event_at:e.at,source_type:'gmail',source_external_id:e.message_id,
  subject:`${e.company} ${e.event_type}: ${e.title}`,summary:`Gmail evidence of ${e.event_type} for ${e.title} at ${e.company}.`,raw_metadata:{match_basis:e.basis||null}};
 const checkpoint=application=>({person_id:personId,request_id:`gmail:${e.message_id}:checkpoint:processed`,message_id:e.message_id,thread_id:e.thread_id||e.message_id,
  classification:CLASSIFICATION[e.event_type]||'application_lifecycle',status:'processed',
  evidence:{operation_request_ids:[rq],job_id:e.job_id,event_type:e.event_type,application_id:application?.id||null,match_basis:e.basis||null}});
 return {event,checkpoint};
}
export function noiseCheckpoint(personId,n){
 if(!n?.message_id||!n?.reason)throw new Error('noise_message_id_and_reason_required');
 return {person_id:personId,request_id:`gmail:${n.message_id}:checkpoint:ignored`,message_id:n.message_id,thread_id:n.thread_id||n.message_id,classification:'noise',status:'ignored',evidence:{reason:n.reason,operation_request_ids:[]}};
}

async function main(argv){
 const personId=requirePerson(argv),commit=hasFlag(argv,'--commit');
 const intake=JSON.parse(readFileSync(argValue(argv,'--file'),'utf8'));
 const client=new McpToolClient(configPath(argv));
 const touched=[];
 for(const e of intake.lifecycle||[]){
  const {event,checkpoint}=lifecycleCalls(personId,e);touched.push(e.message_id);
  if(!commit){console.log(`PLAN ${e.event_type} ${e.job_id} msg=${e.message_id}`);continue;}
  const r=unwrap(await client.call('record_application_event',event));
  await client.call('record_email_checkpoint',checkpoint(r?.application));
  console.log(`LIFECYCLE ${e.event_type} ${e.job_id} -> ${r?.application?.status||'?'}`);
 }
 for(const n of intake.noise||[]){
  const c=noiseCheckpoint(personId,n);touched.push(n.message_id);
  if(!commit){console.log(`PLAN noise msg=${n.message_id}`);continue;}
  await client.call('record_email_checkpoint',c);console.log(`NOISE ${n.message_id}`);
 }
 for(const l of intake.leads||[]){
  if(!l?.message_id||!l?.body)throw new Error('lead_message_id_and_body_required');
  touched.push(l.message_id);
  if(!commit){console.log(`PLAN lead msg=${l.message_id}`);continue;}
  const x=unwrap(await client.call('ingest_lead_email',{person_id:personId,message_id:l.message_id,thread_id:l.thread_id||l.message_id,received_at:l.received_at,body:l.body}));
  console.log(`LEAD ${l.message_id} status=${x?.checkpoint?.status||x?.status||'?'} companies=${(x?.companies||[]).length} candidates=${(x?.job_candidates||[]).length}`);
 }
 if(commit&&touched.length){
  const k=unwrap(await client.call('get_email_checkpoints',{person_id:personId,message_ids:touched}));
  console.log(`CHECKPOINTS ${(k.rows||[]).map(r=>`${r.message_id}:${r.status}`).join(' ')}`);
 }
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
