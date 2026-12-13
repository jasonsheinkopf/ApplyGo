// The routine templates stay generic and render to complete, self-contained prompts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scanText} from '../checks/check-private-data.mjs';
import {readdirSync} from 'node:fs';
import {ROUTINES,COMMON,PREAMBLES,PLACEHOLDERS,templateText,render,valuesFrom} from './render-routine.mjs';

const fictional={repository:'example-org/ApplyGo',mcp_url:'https://mcp.example.test',neon_project_id:'example-project-123'};

test('templates carry no installation or personal data',()=>{
 const all=readdirSync('playbooks/routines').filter(f=>f.endsWith('.md')).map(f=>`playbooks/routines/${f}`);
 for(const file of [...new Set([COMMON,...Object.values(PREAMBLES),...Object.values(ROUTINES),...all])]){
  const body=readFileSync(file,'utf8');
  assert.deepEqual(scanText(body),[],file);
  assert.doesNotMatch(body,/@gmail\.com|neon\.tech|supabase\.co|\b(Asia|America|Europe|Australia|Africa|Pacific)\/[A-Z]/i,file);
  // Drive/Doc IDs are long base64ish tokens; none may be hard-coded.
  if(!file.endsWith('README.md'))assert.doesNotMatch(body,/\b1[A-Za-z0-9_-]{30,}\b/,file);
  // One person's own choices live in their database, not in a routine (#1461).
  assert.doesNotMatch(body,/California|Southern Cal|SoCal|engineering or teaching|\(engineering\b|Enablement \/|AI Education/i,file);
  // Assistant-neutral: a routine is not written for one product.
  assert.doesNotMatch(body,/ChatGPT task|\(ChatGPT\)/,file);
 }
 const t=JSON.parse(readFileSync('docs/automation/task-templates.json','utf8'));
 assert.deepEqual(t.tasks.map(x=>x.fresh_session_template),Object.values(ROUTINES));
});

test('each routine renders completely with the standing rules',()=>{
 const values=valuesFrom(fictional);
 for(const key of Object.keys(ROUTINES)){
  const prompt=render(templateText(key),values);
  assert.doesNotMatch(prompt,new RegExp(`\\{(${PLACEHOLDERS.join('|')})\\}`),key);
  for(const re of [/connect\.mjs mint`/,/connect\.mjs connect --mcp-url https:\/\/mcp\.example\.test`/,/database_name=applygo_production/,/connect\.mjs revoke/,/get_installation_settings/,/watchdog_tasks/,/auto_apply\.enabled/,/profile\.geography, profile\.work_mode/,/profile\.recommendation_policy/,/never widen them/,/only to-do list/,/Never solve a CAPTCHA/,/Never mark a job applied/,/Message the owner \(owner\.full_name from get_installation_settings\) only when/,/Never create, pause, enable, edit or delete/])
   assert.match(prompt,re,`${key}: ${re}`);
  // Nothing is downloaded from Drive (résumé bases are in the database); no installation value beyond the bootstrap ones.
  assert.doesNotMatch(prompt.split('MISSION:')[0],/Google Drive|private folder|resume-masters|resume-tailor|private_drive_folder_id/,key);
  assert.doesNotMatch(prompt,/installation\.json|--persons|owner_name|application_log_sheet_id\}|private_drive_folder_id|resume_reference_doc_id/,key);
 }
 const funnel=render(templateText('job_search_funnel'),values);
 for(const re of [/review-loop\.mjs/,/apply\/resume\/cli\.mjs build --person/,/save_resume_tailoring/,/pages 1 and qa ok/,/Never format a resume by hand/,/Experience before Skills/,/right-aligned/,/resume_qa_failed/,/byte for byte/,/resume_file_type pdf/,/set_application_artifacts/,/returns an application_log_sheet_id, append one row/,/cost_alerts\.thresholds_usd/,/cost_alerts\.spike_gb/,/max_runs_per_day/,/min_run_gap_hours/,/set_manual_submit/,/apply\/cli\.mjs/,/complete_application_task/])
  assert.match(funnel,re,`funnel: ${re}`);
 // The retired paths: no DOCX builder and no hand-edited copy of a reference Doc.
 assert.doesNotMatch(funnel,/build_resume\.py|COPYING the reference Doc|doc-reference/);
 assert.match(render(templateText('gmail_lifecycle_leads'),values),/gmail-intake\.mjs/);
 assert.match(render(templateText('funnel_repair'),values),/record_worker_issue_attempt/);
});

test('every mission renders for a connector-only assistant, with shell steps marked',()=>{
 const values=valuesFrom(fictional);
 for(const key of Object.keys(ROUTINES)){
  const prompt=render(templateText(key,'connector'),values);
  assert.doesNotMatch(prompt,new RegExp(`\\{(${PLACEHOLDERS.join('|')})\\}`),key);
  for(const re of [/only the ApplyGo connector|You have the ApplyGo connector/,/get_capabilities/,/get_installation_settings/,/watchdog_tasks/,/SHELL ONLY/,/profile\.geography/,/never widen it/,/Message the owner \(owner\.full_name/,/Never create, pause, enable, edit or delete/])
   assert.match(prompt,re,`${key}: ${re}`);
  // No operator-directory setup, pairing SQL or Drive download in the connector preamble.
  assert.doesNotMatch(prompt.split('MISSION:')[0],/connect\.mjs|APPLYGO_OPERATOR_DIR|Google Drive/,key);
 }
 // Every `node scripts/...` step in a mission is marked shell only or sits in a shell-only stage.
 const funnel=render(templateText('job_search_funnel','connector'),values);
 for(const re of [/SHELL ONLY: run `node scripts\/operator\/review-loop\.mjs/,/CONNECTOR-ONLY FALLBACK: call start_search_run/,/review_candidates_batch/,/upsert_funnel_metric/,/C\. APPLY \(SHELL ONLY/])
  assert.match(funnel,re,`funnel: ${re}`);
 assert.match(render(templateText('gmail_lifecycle_leads','connector'),values),/CONNECTOR-ONLY FALLBACK.*record_email_checkpoint/);
 assert.throws(()=>templateText('funnel_repair','gui'),/unknown kind/);
});

test('routines read policy numbers from the database instead of stating them',()=>{
 const all=readdirSync('playbooks/routines').filter(f=>f.endsWith('.md')).map(f=>readFileSync(`playbooks/routines/${f}`,'utf8')).join('\n');
 // One installation's run cap, cost thresholds and fit bars are database values (get_installation_settings,
 // get_search_preferences recommendation_policy), never routine text.
 assert.doesNotMatch(all,/at most \d+ new full search runs|at least \d+ hours ago|\$20, \$30|exceeds \d+ GB|fit (?!75\+ shows on the dashboard)\d{2}\+|fit_score` ≥ \d+|three ApplyGo missions \(Job Search Funnel/);
 assert.deepEqual(PLACEHOLDERS,['repository','mcp_url','neon_project_id','database_name']);
});

test('rendering refuses missing values',()=>{
 assert.throws(()=>render(templateText('funnel_repair'),valuesFrom({...fictional,neon_project_id:''})),/missing neon_project_id/);
 assert.throws(()=>templateText('nope'),/unknown routine/);
});
