#!/usr/bin/env node
// Keep already-recommended jobs recommended during a review round (docs/operator/cycle-helpers.md).
//
//   node scripts/operator/keep-recommended.mjs --person <id> --queue <queue.json> [--overrides <overrides.json>]
//
// A sweep can re-queue a job that an earlier round already recommended (same official URL). Committing
// the pack's light-screen decision for it would demote it. This lists those rows and, with --overrides,
// merges a "keep recommended" decision (existing fit and notes) into the overrides file that
// `review-queue.mjs decide --overrides` reads. It never writes to ApplyGo itself.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import process from 'node:process';
import {argValue} from './session.mjs';

export function queueRows(queue){return Array.isArray(queue)?queue:(queue?.rows||queue?.items||[]);}
export function jobRows(result){const r=result?.result??result;return r?.rows||r?.jobs||[];}

export function findOverlap(queue,recommended){
 const byUrl=new Map(recommended.filter(j=>j?.url).map(j=>[j.url,j]));
 return queueRows(queue).filter(x=>x?.url&&byUrl.has(x.url)).map(x=>({row:x,job:byUrl.get(x.url)}));
}

export function keepOverrides(overlap,existing={}){
 const out={...existing};
 for(const {row,job} of overlap){
  const fit=Math.round(Number(job.fit_score)||80);
  out[String(row.id).slice(0,8)]={stage:'deep_review',outcome:'recommended',fit,reason:String(job.notes||'Kept as recommended (already recommended).').slice(0,600)};
 }
 return out;
}

async function main(argv){
 const person=argValue(argv,'--person'),queuePath=argValue(argv,'--queue'),ovPath=argValue(argv,'--overrides');
 if(!person||!queuePath)throw new Error('usage: keep-recommended.mjs --person <id> --queue <queue.json> [--overrides <file>]');
 const {operatorClient}=await import('./mcp.mjs');
 const recommended=jobRows(await operatorClient(argv).call('get_jobs',{person_id:person,status:'recommended',limit:200}));
 const overlap=findOverlap(JSON.parse(readFileSync(queuePath,'utf8')),recommended);
 console.log(`recommended ${recommended.length} OVERLAP ${overlap.length}`);
 for(const {row} of overlap)console.log(`  ${String(row.id).slice(0,8)} ${row.company} | ${row.title}`);
 if(ovPath&&overlap.length){
  const existing=existsSync(ovPath)?JSON.parse(readFileSync(ovPath,'utf8')):{};
  writeFileSync(ovPath,JSON.stringify(keepOverrides(overlap,existing),null,1),{mode:0o600});
  console.log(`overrides written: ${overlap.length}`);
 }
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.message}`);process.exitCode=1;});
