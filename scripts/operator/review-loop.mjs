#!/usr/bin/env node
// Alternate parallel sweep rounds with screening-pack review until the run needs a human or is done.
//
//   node scripts/operator/review-loop.mjs --person <id> [--run <run_id>] [--rounds 60] [--hold 12]
//        [--concurrency 10] [--max-minutes 100] [--policy <pack.json>]
//
// The screening pack is the person's stored one (get_screening_rules); --policy <file> uses a local pack
// instead. With no stored pack nothing is screened out: every pending job goes to review (REVIEW_NEEDED).
//
// Each round: scripts/sweep/parallel-sweep.mjs runSweep() over the operator MCP session, then
// pull pending -> decide with the pack (+ overrides.json) -> commit decided rows. It stops with one line:
//   DONE            every assigned source attempted and nothing pending
//   RUN_CLOSED      the run is no longer running
//   REVIEW_NEEDED   undecided rows reached --hold, or sources are exhausted with rows still undecided;
//                   the UNDECIDED lines follow. Decide them in overrides.json, then rerun.
//   SWEEP_ERROR     the sweep failed; nothing further was attempted this round
// Without --run, runSweep starts or resumes the person's running ats_ingest_v1 sweep. Closing the
// run is never done here (see run-metrics.mjs).
import {existsSync,readFileSync} from 'node:fs';
import process from 'node:process';
import {McpToolClient,runSweep,errorCode} from '../sweep/parallel-sweep.mjs';
import {writeSecureJson} from './sweep-runner.mjs';
import {argValue,configPath,operatorPath,requirePerson} from './session.mjs';
import {screenQueue,undecidedLine} from './screen-rules.mjs';
import {loadScreeningPolicy} from './screening.mjs';
import {pullPending,commitDecisions} from './review-queue.mjs';

const readJson=(f,fallback)=>existsSync(f)?JSON.parse(readFileSync(f,'utf8')):fallback;

export async function reviewLoop({client,personId,runId=null,policy,overrides=()=>({}),rounds=60,hold=12,concurrency=10,maxMinutes=100,sweep=runSweep,log=console.log}){
 let last=null;
 for(let round=1;round<=rounds;round++){
  let report;
  try{report=await sweep({client,personId,runId,concurrency,maxMinutes,log:()=>{}});}
  catch(e){log(`SWEEP_ERROR ${errorCode(e)}`);return {stop:'sweep_error',round};}
  runId=report.run_id||runId;
  log(`ROUND ${round} sweep outcome=${report.outcome} remaining=${report.sources_remaining??'?'}`);
  if(report.outcome==='run_closed'){log('RUN_CLOSED');return {stop:'run_closed',round,runId};}
  const queue=await pullPending(client,{personId,runId});
  const r=screenQueue(queue,policy,overrides());
  const c=await commitDecisions(client,{personId,runId,queue,decisions:r.decisions});
  for(const x of c.recommended)log(`RECOMMENDED ${x.job_id}`);
  log(`decided ${Object.keys(r.decisions).length} committed ${c.committed.length} undecided ${r.undecided.length}`);
  last={report,undecided:r.undecided};
  const u=r.undecided.length;
  if(report.outcome==='sources_complete'&&u===0){log('DONE');return {stop:'done',round,runId};}
  if(u>=hold||(u>0&&(report.outcome==='sources_complete'||report.sources_remaining===0))){
   log('REVIEW_NEEDED');for(const x of r.undecided)log(undecidedLine(x).slice(0,220));
   return {stop:'review_needed',round,runId,undecided:r.undecided};
  }
 }
 return {stop:'rounds_exhausted',runId,last};
}

async function main(argv){
 const personId=requirePerson(argv);
 const client=new McpToolClient(configPath(argv));
 const loaded=await loadScreeningPolicy({file:argValue(argv,'--policy',null),client,personId});
 if(loaded.note)console.log(loaded.note);
 const overridesFile=argValue(argv,'--overrides',operatorPath('overrides.json'));
 const result=await reviewLoop({client,personId,runId:argValue(argv,'--run'),policy:loaded.policy,
  overrides:()=>readJson(overridesFile,{}),rounds:Number(argValue(argv,'--rounds',60)),hold:Number(argValue(argv,'--hold',12)),
  concurrency:Number(argValue(argv,'--concurrency',10)),maxMinutes:Number(argValue(argv,'--max-minutes',100))});
 await writeSecureJson(operatorPath('review-loop.json'),{at:new Date().toISOString(),stop:result.stop,run_id:result.runId||null});
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)}`);process.exitCode=1;});
