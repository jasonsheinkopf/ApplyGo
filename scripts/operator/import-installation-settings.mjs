#!/usr/bin/env node
// One-time cutover: move installation policy from an older installation.json and the GitHub Actions
// variables into the database, through the ApplyGo MCP tool update_installation_settings
// (docs/operator/fresh-session.md#move-old-settings-into-the-database).
//
//   node scripts/operator/import-installation-settings.mjs --person <owner person_id> [--apply]
//        [--installation <old installation.json>] [--sweep-person-ids <id,id>] [--max-runs-per-day <n>]
//        [--min-run-gap-hours <n>] [--concurrency <n>] [--cost-thresholds <20,30,40>] [--spike-gb <n>]
//        [--watchdog-task <title>]... [--default-person <person_id>]
//
// Each flag falls back to the environment variable of the same setting (APPLYGO_SWEEP_PERSON_IDS,
// APPLYGO_SWEEP_MAX_RUNS_PER_DAY, APPLYGO_SWEEP_MIN_RUN_GAP_HOURS, APPLYGO_SWEEP_CONCURRENCY,
// APPLYGO_COST_THRESHOLDS, APPLYGO_COST_SPIKE_GB), so the GitHub variables can be exported first. Read from
// installation.json: application_log_sheet_id. Its person_ids, owner_name, private_drive_folder_id and
// resume_reference_doc_id are not imported: people and the owner come from the database, résumé bases are
// imported with import-resume-masters.mjs, and resume_reference_doc_id is retired.
//
// A dry run (the default) reads get_installation_settings and prints what would change. --apply writes only
// the differences, with a request_id derived from them, so a rerun changes nothing. Uses the operator
// session in config.json (connect.mjs). Prints settings and person counts, never the IDs themselves.
import {createHash} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import process from 'node:process';
import {McpClient} from './sweep-runner.mjs';
import {argValue,configPath,hasFlag,readInstallationFile,RETIRED_KEYS} from './session.mjs';
import {parseThresholds,parseSpikeGb} from '../cost/neon-cost-check.mjs';

const list=v=>String(v??'').split(',').map(x=>x.trim()).filter(Boolean);
const given=v=>v!=null&&String(v).trim()!=='';
function int(v,name,min,max){
 const n=Number(v);
 if(!Number.isFinite(n)||n<min||n>max)throw new Error(`${name} must be a number from ${min} to ${max}`);
 return n;
}
function allValues(argv,name){const out=[];argv.forEach((x,i)=>{if(x===name&&i+1<argv.length)out.push(argv[i+1]);});return out;}

// What the old files and variables say, as update_installation_settings arguments. Pure, for tests.
export function collectSources({installation={},env={},argv=[]}={}){
 const pick=(flag,envName)=>argValue(argv,flag,env[envName]);
 const settings={},notes=[];
 const sweep={},runs=pick('--max-runs-per-day','APPLYGO_SWEEP_MAX_RUNS_PER_DAY'),gap=pick('--min-run-gap-hours','APPLYGO_SWEEP_MIN_RUN_GAP_HOURS'),conc=pick('--concurrency','APPLYGO_SWEEP_CONCURRENCY');
 if(given(runs))sweep.max_runs_per_day=int(runs,'max runs per day',0,24);
 if(given(gap))sweep.min_run_gap_hours=int(gap,'min run gap hours',0,168);
 if(given(conc))sweep.concurrency=int(conc,'concurrency',1,16);
 if(Object.keys(sweep).length)settings.sweep_policy=sweep;
 const thresholds=pick('--cost-thresholds','APPLYGO_COST_THRESHOLDS'),spike=pick('--spike-gb','APPLYGO_COST_SPIKE_GB');
 if(given(thresholds)||given(spike))settings.cost_alerts={...(given(thresholds)?{thresholds_usd:parseThresholds(thresholds)}:{}),...(given(spike)?{spike_gb:parseSpikeGb(spike)}:{})};
 if(given(installation.application_log_sheet_id))settings.application_log_sheet_id=String(installation.application_log_sheet_id).trim();
 const tasks=allValues(argv,'--watchdog-task').map(x=>x.trim()).filter(Boolean);
 if(tasks.length)settings.watchdog_tasks=tasks.map(title=>({title}));
 const owner=argValue(argv,'--default-person',null);
 if(given(owner))settings.default_person_id=owner.trim();
 const people=list(argValue(argv,'--sweep-person-ids',env.APPLYGO_SWEEP_PERSON_IDS));
 const scheduled_sweep=Object.fromEntries(people.map(p=>[p,true]));
 for(const k of RETIRED_KEYS.filter(k=>k!=='application_log_sheet_id'&&installation[k]!=null))
  notes.push(k==='person_ids'?'person_ids: not imported; the people come from the database (active people; the sweep covers those with scheduled_sweep).'
   :k==='owner_name'?'owner_name: not imported; routines report to the default person (default_person_id). Pass --default-person to set it.'
   :k==='private_drive_folder_id'?'private_drive_folder_id: retired, not imported; résumé bases live in the database (import-resume-masters.mjs).'
   :`${k}: retired, not imported.`);
 return {settings,scheduled_sweep,notes};
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Only what differs from the database's current state. Pure, for tests.
export function planImport(sources,current){
 const settings={},scheduled_sweep={};
 const effective=current?.effective||{};
 for(const [k,v] of Object.entries(sources.settings)){
  const now=effective[k];
  const next=k==='sweep_policy'||k==='cost_alerts'?{...(now||{}),...v}:v;
  if(k==='sweep_policy'||k==='cost_alerts'){if(now&&same(next,now)&&current?.stored?.[k])continue;}
  else if(same(next,now))continue;
  settings[k]=next;
 }
 const people=new Map((current?.scheduled_sweep?.people||[]).map(p=>[p.person_id,p]));
 for(const [p,v] of Object.entries(sources.scheduled_sweep))if(people.get(p)?.scheduled_sweep!==v)scheduled_sweep[p]=v;
 const args={};
 if(Object.keys(settings).length)args.settings=settings;
 if(Object.keys(scheduled_sweep).length)args.scheduled_sweep=scheduled_sweep;
 return args;
}
export const importRequestId=args=>`import-installation-settings:${createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0,24)}`;
// Public-safe summary: setting values (no personal data) and counts of people.
export function describe(args){
 const lines=Object.entries(args.settings||{}).map(([k,v])=>`  ${k}: ${k==='default_person_id'?'<person>':k==='application_log_sheet_id'?'<sheet ID>':JSON.stringify(v)}`);
 const people=Object.keys(args.scheduled_sweep||{}).length;
 if(people)lines.push(`  scheduled_sweep: ${people} person(s) marked for the scheduled sweep`);
 return lines;
}

async function main(argv){
 const person=argValue(argv,'--person',process.env.APPLYGO_PERSON_ID||null);
 if(!person)throw new Error('person_id_required: pass --person <the owner person_id>');
 const file=argValue(argv,'--installation',null);
 if(file&&!existsSync(file))throw new Error(`installation file not found: ${file}`);
 const installation=file?JSON.parse(readFileSync(file,'utf8')):readInstallationFile();
 const sources=collectSources({installation,env:process.env,argv});
 const client=new McpClient(configPath(argv));
 const current=await client.call('get_installation_settings',{person_id:person});
 const args=planImport(sources,current);
 for(const n of sources.notes)console.log(`NOTE ${n}`);
 if(!args.settings&&!args.scheduled_sweep){console.log('UNCHANGED the database already holds these settings');return;}
 console.log(`${hasFlag(argv,'--apply')?'APPLY':'DRY RUN (pass --apply to write)'}:`);
 for(const l of describe(args))console.log(l);
 if(!hasFlag(argv,'--apply'))return;
 const write={...args,person_id:person,request_id:importRequestId(args),requested_by:'import-installation-settings',rationale:'Cutover: installation settings moved from installation.json and GitHub variables into the database.'};
 const r=await client.call('update_installation_settings',write);
 const out=r?.result||r;
 console.log(`APPLIED changed=${(out.changed_settings||[]).join(',')||'-'} scheduled_sweep_changes=${(out.scheduled_sweep_changes||[]).length} change_log_rows=${out.change_log_rows??'-'}`);
 const after=await client.call('get_installation_settings',{person_id:person});
 console.log(`READBACK sweep_policy=${JSON.stringify(after.effective.sweep_policy)} cost_alerts=${JSON.stringify(after.effective.cost_alerts)} swept_people=${after.scheduled_sweep.swept.length} watchdog_tasks=${after.effective.watchdog_tasks.length} application_log_sheet=${after.effective.application_log_sheet_id?'set':'not set'} owner=${after.owner.person_id?'set':'not set'}`);
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.code||''} ${e.message}`.trim());process.exitCode=1;});
