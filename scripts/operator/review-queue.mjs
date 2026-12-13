#!/usr/bin/env node
// Review a running sweep's saved pending candidates with the person's screening pack.
//
//   node scripts/operator/review-queue.mjs pull   --person <id> --run <run_id>
//       Pages get_run_ingestion(pending_only=true) into <operator dir>/queue.json.
//   node scripts/operator/review-queue.mjs decide --person <id> [--policy <pack.json>] [--overrides <file>]
//       Applies overrides, then the person's screening pack (get_screening_rules; --policy <file> uses a
//       local pack instead); writes decisions.json and prints one UNDECIDED line per job the pack routes
//       to a reviewer. With no stored pack nothing is screened out: every job is UNDECIDED and the output
//       says so. Nothing is written to ApplyGo.
//   node scripts/operator/review-queue.mjs commit --person <id> --run <run_id>
//       Sends decisions for queued jobs through review_candidates_batch (50 per call, idempotent
//       request IDs) and drops committed jobs from the queue.
//
// A reviewer resolves UNDECIDED jobs by adding entries to overrides.json ({<job id or 8-char prefix>:
// "LS:reason" | "HF:reason" | {stage, outcome, reason, fit?, tags?, priority?, value?, gap?, years?}}) and
// rerunning decide + commit. tags are keys from the person's job_tags (get_search_preferences); the server
// refuses unknown keys. Recommendations (deep_review/recommended) are only ever explicit overrides.
import {existsSync,readFileSync} from 'node:fs';
import process from 'node:process';
import {writeSecureJson,requestId} from './sweep-runner.mjs';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,operatorPath,requirePerson} from './session.mjs';
import {queueItem,screenQueue,undecidedLine} from './screen-rules.mjs';
import {loadScreeningPolicy} from './screening.mjs';

const readJson=(f,fallback)=>existsSync(f)?JSON.parse(readFileSync(f,'utf8')):fallback;
const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

export async function pullPending(client,{personId,runId,pageSize=100,now=Date.now()}){
 const rows=[];
 for(let offset=0;offset<20000;offset+=pageSize){
  const page=unwrap(await client.call('get_run_ingestion',{person_id:personId,run_id:runId,pending_only:true,limit:pageSize,offset}));
  const batch=page.rows||[];rows.push(...batch);if(batch.length<pageSize)break;
 }
 return rows.map(r=>queueItem(r,{now}));
}

export function reviewFor(job,d){
 return {job_id:job.id,stage:d.stage,outcome:d.outcome,fit_score:d.fit??d.fit_score??null,reason:d.reason,
  selection_dimensions:{fit:d.fit??d.fit_score??null,freshness_confidence:0.9,strategic_priority:d.priority??0,review_value:d.value??0,
   material_experience_gap:d.gap??null,experience_years_required:d.years??null,days_since_posted:job.age,...(d.rule?{operator_rule:d.rule}:{}),...(Array.isArray(d.tags)?{tags:d.tags}:{}),...(d.extra||{})}};
}

// Commits decided queue items. A batch the active run rejects for membership is retried one job at a
// time against the job's recorded ingest run.
export async function commitDecisions(client,{personId,runId,queue,decisions,batchSize=50,log=()=>{}}){
 const items=queue.filter(j=>decisions[j.id]).map(j=>({job:j,review:reviewFor(j,decisions[j.id])}));
 const committed=new Set(),recommended=[];
 const send=async(run,reviews)=>{
  const args={person_id:personId,run_id:run,reviews};args.request_id=requestId(run,'review_candidates_batch',args);
  const res=unwrap(await client.call('review_candidates_batch',args));
  for(const x of res?.reviewed||[])if(x.outcome==='recommended')recommended.push(x);
 };
 for(let i=0;i<items.length;i+=batchSize){
  const chunk=items.slice(i,i+batchSize);
  try{await send(runId,chunk.map(x=>x.review));chunk.forEach(x=>committed.add(x.job.id));}
  catch(error){
   if(errorCode(error)!=='review_job_not_in_run')throw error;
   for(const x of chunk){
    try{await send(runId,[x.review]);}
    catch(e){if(errorCode(e)!=='review_job_not_in_run'||!x.job.run||x.job.run===runId)throw e;await send(x.job.run,[x.review]);}
    committed.add(x.job.id);
   }
  }
  log(`committed ${committed.size}/${items.length}`);
 }
 return {committed:[...committed],recommended,remaining:queue.filter(j=>!committed.has(j.id))};
}

async function main(argv){
 const [cmd]=argv;
 const queueFile=argValue(argv,'--queue',operatorPath('queue.json'));
 const decisionsFile=argValue(argv,'--decisions',operatorPath('decisions.json'));
 if(cmd==='pull'){
  const personId=requirePerson(argv),runId=argValue(argv,'--run');if(!runId)throw new Error('run_id_required');
  const q=await pullPending(new McpToolClient(configPath(argv)),{personId,runId});
  await writeSecureJson(queueFile,q);console.log(`PULLED pending=${q.length}`);return;
 }
 if(cmd==='decide'){
  const file=argValue(argv,'--policy',null);
  const loaded=await loadScreeningPolicy(file?{file}:{client:new McpToolClient(configPath(argv)),personId:requirePerson(argv)});
  if(loaded.note)console.log(loaded.note);
  const overrides=readJson(argValue(argv,'--overrides',operatorPath('overrides.json')),{});
  const r=screenQueue(readJson(queueFile,[]),loaded.policy,overrides);
  await writeSecureJson(decisionsFile,r.decisions);
  for(const u of r.undecided)console.log(undecidedLine(u));
  console.log(`DECIDED ${Object.keys(r.decisions).length} UNDECIDED ${r.undecided.length} ${JSON.stringify(r.counts)}`);return;
 }
 if(cmd==='commit'){
  const personId=requirePerson(argv),runId=argValue(argv,'--run');if(!runId)throw new Error('run_id_required');
  const r=await commitDecisions(new McpToolClient(configPath(argv)),{personId,runId,queue:readJson(queueFile,[]),decisions:readJson(decisionsFile,{}),log:m=>console.error(m)});
  await writeSecureJson(queueFile,r.remaining);
  for(const x of r.recommended)console.log(`RECOMMENDED ${x.job_id} ${x.status||''} ${x.fit_score??''}`);
  console.log(`COMMITTED ${r.committed.length} QUEUE_LEFT ${r.remaining.length}`);return;
 }
 throw new Error('usage: review-queue.mjs pull|decide|commit');
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
