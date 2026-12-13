#!/usr/bin/env node
// Import a person's screening pack and discovery filters from the old private files into their database.
//
//   node scripts/operator/import-screening.mjs --person <id> [--policy <file>] [--filters <file>]
//        [--requested-by <who>] [--rationale <text>] [--apply]
//
// Reads the files (default <operator dir>/screen-policy.json and <operator dir>/discovery-filters.json),
// checks them with the same validators the server uses, compares them with what get_screening_rules
// returns, and prints one line per value: IMPORT (new or different), UNCHANGED, or NO_FILE. Without
// --apply nothing is written. With --apply the values marked IMPORT are saved in one update_screening_rules
// call (owner session; an idempotent request ID, so a rerun is safe and an unchanged value is never
// written). The files are never printed; only counts are.
import {existsSync,readFileSync} from 'node:fs';
import process from 'node:process';
import {McpToolClient,errorCode} from '../sweep/parallel-sweep.mjs';
import {requestId} from './sweep-runner.mjs';
import {argValue,configPath,operatorPath,requirePerson} from './session.mjs';
import {compilePolicy,compileDiscoveryFilters,canonicalJson,screeningSummary} from '../../neon/functions/src/applygo-mcp/screening-pack.mjs';
import {storedScreening} from './screening.mjs';

const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

// files: {screening_rules: {file, value|null}, discovery_filters: {file, value|null}}; stored: get_screening_rules.
export function importPlan(files,stored){
 const plan={};
 for(const key of ['screening_rules','discovery_filters']){
  const {file,value}=files[key];
  if(value==null){plan[key]={action:'no_file',file};continue;}
  if(key==='screening_rules')compilePolicy(value);else compileDiscoveryFilters(value);
  const same=canonicalJson(value)===canonicalJson(stored?.[key]??null);
  plan[key]={action:same?'unchanged':'import',file,replaces:same?null:Boolean(stored?.[key]),summary:screeningSummary(key==='screening_rules'?value:null,key==='discovery_filters'?value:null)[key]};
 }
 return plan;
}

export function planLines(plan){
 return Object.entries(plan).map(([key,p])=>p.action==='no_file'?`NO_FILE ${key}: ${p.file}`
  :`${p.action==='import'?'IMPORT':'UNCHANGED'} ${key} ${JSON.stringify(p.summary)}${p.replaces?' (replaces the stored value)':''}`);
}

export async function importScreening({client,personId,files,apply=false,requestedBy='owner',rationale='Import from the private operator files',log=console.log}){
 const stored=await storedScreening(client,personId);
 const plan=importPlan(files,stored);
 for(const line of planLines(plan))log(line);
 const args={person_id:personId,requested_by:requestedBy,rationale};
 for(const [key,p] of Object.entries(plan))if(p.action==='import')args[key]=files[key].value;
 const changes=Object.keys(args).filter(k=>k==='screening_rules'||k==='discovery_filters');
 if(!changes.length){log('NOTHING_TO_IMPORT');return {plan,applied:false};}
 if(!apply){log('DRY_RUN: rerun with --apply to save these values');return {plan,applied:false};}
 args.request_id=requestId(`import-screening:${personId}`,'update_screening_rules',args);
 const r=unwrap(await client.call('update_screening_rules',args));
 log(`SAVED ${changes.join(',')} action=${r?.action} version=${r?.version}`);
 return {plan,applied:true,result:r};
}

const readOptional=file=>existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;

async function main(argv){
 const personId=requirePerson(argv);
 const policyFile=argValue(argv,'--policy',operatorPath('screen-policy.json'));
 const filtersFile=argValue(argv,'--filters',operatorPath('discovery-filters.json'));
 const files={screening_rules:{file:policyFile,value:readOptional(policyFile)},discovery_filters:{file:filtersFile,value:readOptional(filtersFile)}};
 await importScreening({client:new McpToolClient(configPath(argv)),personId,files,apply:argv.includes('--apply'),
  requestedBy:argValue(argv,'--requested-by','owner'),rationale:argValue(argv,'--rationale','Import from the private operator files')});
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: error ${errorCode(e)} ${String(e.message).slice(0,300)}`);process.exitCode=1;});
