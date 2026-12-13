// The cutover import: old installation.json and GitHub variable values -> update_installation_settings arguments.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectSources,planImport,importRequestId,describe} from './import-installation-settings.mjs';
import {loadInstallation} from './session.mjs';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const oldFile={repository:'example-org/ApplyGo',owner_name:'Alex',mcp_url:'https://mcp.example.test',neon_project_id:'example-project-123',database_name:'applygo_production',
 person_ids:['alex','blair'],private_drive_folder_id:'folder-placeholder',resume_reference_doc_id:'doc-placeholder',application_log_sheet_id:'sheet_PLACEHOLDER01'};
const current={effective:{sweep_policy:{max_runs_per_day:2,min_run_gap_hours:10,concurrency:6},cost_alerts:{thresholds_usd:[20,30,40],spike_gb:15},application_log_sheet_id:null,watchdog_tasks:[],default_person_id:null,default_timezone:null},
 stored:{sweep_policy:{value:{}},cost_alerts:{value:{}}},scheduled_sweep:{people:[{person_id:'alex',active:true,scheduled_sweep:false},{person_id:'blair',active:true,scheduled_sweep:true}]}};

test('the old file and variables become settings; retired keys are reported, not imported',()=>{
 const env={APPLYGO_SWEEP_PERSON_IDS:'alex,blair',APPLYGO_SWEEP_MAX_RUNS_PER_DAY:'3',APPLYGO_SWEEP_CONCURRENCY:'',APPLYGO_COST_THRESHOLDS:'40,25',APPLYGO_COST_SPIKE_GB:'15'};
 const s=collectSources({installation:oldFile,env,argv:['--watchdog-task','Daily search','--watchdog-task','Repair','--default-person','alex']});
 assert.deepEqual(s.settings,{sweep_policy:{max_runs_per_day:3},cost_alerts:{thresholds_usd:[25,40],spike_gb:15},application_log_sheet_id:'sheet_PLACEHOLDER01',
  watchdog_tasks:[{title:'Daily search'},{title:'Repair'}],default_person_id:'alex'});
 assert.deepEqual(s.scheduled_sweep,{alex:true,blair:true});
 assert.equal(s.notes.length,4);
 assert.ok(s.notes.some(n=>/^private_drive_folder_id: retired/.test(n)));
 assert.ok(s.notes.some(n=>/^owner_name: not imported/.test(n)));
 assert.throws(()=>collectSources({env:{APPLYGO_SWEEP_CONCURRENCY:'40'}}),/concurrency/);
});

test('only differences are written, so a second run changes nothing',()=>{
 const s=collectSources({installation:oldFile,env:{APPLYGO_SWEEP_PERSON_IDS:'alex,blair',APPLYGO_SWEEP_MAX_RUNS_PER_DAY:'2',APPLYGO_COST_THRESHOLDS:'20,30,40'}});
 const args=planImport(s,current);
 assert.deepEqual(args,{settings:{application_log_sheet_id:'sheet_PLACEHOLDER01'},scheduled_sweep:{alex:true}});
 const after={...current,effective:{...current.effective,application_log_sheet_id:'sheet_PLACEHOLDER01'},scheduled_sweep:{people:current.scheduled_sweep.people.map(p=>({...p,scheduled_sweep:true}))}};
 assert.deepEqual(planImport(s,after),{});
 assert.equal(importRequestId(args),importRequestId(JSON.parse(JSON.stringify(args))));
 // The printed summary names no person and no sheet ID.
 const text=describe({...args,settings:{...args.settings,default_person_id:'alex'}}).join('\n');
 assert.doesNotMatch(text,/alex|sheet_PLACEHOLDER01/);
 assert.match(text,/1 person\(s\) marked/);
});

test('installation.json is read for its bootstrap keys only',()=>{
 const dir=mkdtempSync(join(tmpdir(),'applygo-install-'));const file=join(dir,'installation.json');
 writeFileSync(file,JSON.stringify(oldFile));
 assert.deepEqual(loadInstallation({APPLYGO_INSTALLATION_CONFIG:file,APPLYGO_OPERATOR_DIR:dir}),
  {repository:'example-org/ApplyGo',mcp_url:'https://mcp.example.test',neon_project_id:'example-project-123',database_name:'applygo_production'});
 writeFileSync(file,JSON.stringify({repository:'example-org/ApplyGo'}));
 assert.deepEqual(loadInstallation({APPLYGO_INSTALLATION_CONFIG:file,APPLYGO_OPERATOR_DIR:dir,APPLYGO_MCP_URL:'https://other.example.test'}),
  {repository:'example-org/ApplyGo',mcp_url:'https://other.example.test',database_name:'applygo_production'});
});
