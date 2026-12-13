import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
// Point APPLYGO_TYPESCRIPT at a pinned TypeScript install in development/CI.
const require=createRequire(import.meta.url);
let ts;
try { ts=require(process.env.APPLYGO_TYPESCRIPT||'typescript'); } catch(e) {
 if(e.code!=='MODULE_NOT_FOUND')throw e;
 const strip=require('node:module').stripTypeScriptTypes;
 if(!strip)throw new Error('Use Node 24+ or set APPLYGO_TYPESCRIPT to a pinned TypeScript install.');
 ts={ScriptTarget:{ES2022:0},ModuleKind:{ES2022:0},transpileModule:source=>({outputText:strip(source,{mode:'transform'})})};
}
const folder=join(tmpdir(),'applygo-mcp-unit');mkdirSync(folder,{recursive:true});
for(const name of ['service','control','catalog','completion','errors','ats-ingestion','lead-intake','owner-policy']) {
 const source=readFileSync(new URL(`./${name}.ts`,import.meta.url),'utf8').replaceAll("'./db.ts'","'./db.mjs'").replaceAll("'./control.ts'","'./control.mjs'").replaceAll("'./catalog.ts'","'./catalog.mjs'").replaceAll("'./completion.ts'","'./completion.mjs'").replaceAll("'./ats-ingestion.ts'","'./ats-ingestion.mjs'").replaceAll("'./lead-intake.ts'","'./lead-intake.mjs'").replaceAll("'./owner-policy.ts'","'./owner-policy.mjs'");
 writeFileSync(join(folder,`${name}.mjs`),ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText);
}
writeFileSync(join(folder,'ats-fetch.mjs'),readFileSync(new URL('./ats-fetch.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'agency-feeds.mjs'),readFileSync(new URL('./agency-feeds.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'hr-suite-boards.mjs'),readFileSync(new URL('./hr-suite-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'icims-boards.mjs'),readFileSync(new URL('./icims-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'successfactors-boards.mjs'),readFileSync(new URL('./successfactors-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'hosted-boards.mjs'),readFileSync(new URL('./hosted-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(folder,'small-employer-boards.mjs'),readFileSync(new URL('./small-employer-boards.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'listing-prefilter.mjs'),readFileSync(new URL('./listing-prefilter.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'source-country.mjs'),readFileSync(new URL('./source-country.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'salary.mjs'),readFileSync(new URL('./salary.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'location-terms.mjs'),readFileSync(new URL('./location-terms.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'lead-email.mjs'),readFileSync(new URL('./lead-email.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'outreach.mjs'),readFileSync(new URL('./outreach.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'email-outreach.mjs'),readFileSync(new URL('./email-outreach.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'apply-gates.mjs'),readFileSync(new URL('./apply-gates.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'compensation-hold.mjs'),readFileSync(new URL('./compensation-hold.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'job-tags.mjs'),readFileSync(new URL('./job-tags.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'ats-resolve.mjs'),readFileSync(new URL('./ats-resolve.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'application-questions.mjs'),readFileSync(new URL('./application-questions.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'career-evidence.mjs'),readFileSync(new URL('./career-evidence.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'resume-upload.mjs'),readFileSync(new URL('./resume-upload.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'onboarding-profile.mjs'),readFileSync(new URL('./onboarding-profile.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'setup-records.mjs'),readFileSync(new URL('./setup-records.mjs',import.meta.url),'utf8'));
for(const name of ['installation-settings','recommendation-policy'])writeFileSync(join(folder,`${name}.mjs`),readFileSync(new URL(`./${name}.mjs`,import.meta.url),'utf8'));
writeFileSync(join(folder,'screening-pack.mjs'),readFileSync(new URL('./screening-pack.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'networking-settings.mjs'),readFileSync(new URL('./networking-settings.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'resume-bases.mjs'),readFileSync(new URL('./resume-bases.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'drive-folders.mjs'),readFileSync(new URL('./drive-folders.mjs',import.meta.url),'utf8'));
writeFileSync(join(folder,'db.mjs'),`export const backend=()=>'test';export const sql=()=>{throw new Error('unexpected database call')};export const hash=()=>{};export const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})};`);
const {validate,canonical,advance,normalizeSearchPreferences,mergeRoleFamilies,planCompensation,planListingPrefilter,planApplicationAnswers,planAutoApply,normalizeAutoApply,isCredentialKey,normalizeResumeRouting,normalizeManualSubmit,MANUAL_SUBMIT_REASONS,tools,specialWrite,evaluateApplyGates,gateSummary,resolveApplyGates,APPLY_GATE_DEFAULTS,APPLY_GATE_REASONS}=await import(join(folder,'service.mjs'));
const owner={role:'owner',person_ids:['person-a']};
const serviceSource=readFileSync(new URL('./service.ts',import.meta.url),'utf8');
const ownerPolicySource=readFileSync(new URL('./owner-policy.ts',import.meta.url),'utf8');
test('identity lookup expands bounded rows without treating the batch as a JSONB scalar',()=>{
 assert.match(serviceSource,/const identityRows=clean\.map\(\(x,i\)=>\[i,JSON\.stringify\(x\)\]\)/);
 assert.match(serviceSource,/from \(values \$\{sql\(identityRows\)\}\) as q\(input_index,raw_identity\)/);
 assert.doesNotMatch(serviceSource,/jsonb_array_elements\(\$\{payload\}::jsonb\)/);
});
test('other person is denied for both reads and writes',()=>{for(const name of ['get_state','record_email_checkpoint'])assert.throws(()=>validate(name,{person_id:'person-b',...(name==='record_email_checkpoint'?{request_id:'r',message_id:'m',classification:'noise',status:'ignored'}:{})},owner),/person_not_authorized/);});
test('viewer cannot write but can read',()=>{assert.equal(validate('get_state',{person_id:'person-a'},{...owner,role:'viewer'}),false);assert.throws(()=>validate('start_search_run',{person_id:'person-a',request_id:'r'},{...owner,role:'viewer'}),/owner_access_required/);});
test('writes require stable request identity',()=>assert.throws(()=>validate('start_search_run',{person_id:'person-a'},owner),/required_request_id/));
test('search preferences are person-scoped, bounded and require audit context',()=>{
 const args={person_id:'person-a',request_id:'pref-1',role_families:['Applied AI','Technical Enablement'],role_exceptions:['Developer education as stretch'],requested_by:'owner',rationale:'Broaden adjacent roles'};
 assert.equal(validate('update_search_preferences',args,owner),true);
 assert.deepEqual(normalizeSearchPreferences(args),{mode:'replace',role_families:['Applied AI','Technical Enablement'],role_exceptions:['Developer education as stretch'],requested_by:'owner',rationale:'Broaden adjacent roles'});
 assert.throws(()=>validate('update_search_preferences',{...args,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('update_search_preferences',{...args,role_families:['Applied AI','applied ai']},owner),/invalid_role_families/);
 assert.throws(()=>validate('update_search_preferences',{...args,request_id:undefined},owner),/required_request_id/);
});
test('search preference writes preserve hard filters and create an audit row',()=>{
 assert.match(ownerPolicySource,/set version=version\+1,role_families=/);
 assert.match(ownerPolicySource,/experience_filters,negative_filters,updated_at/);
 assert.match(ownerPolicySource,/\$\{a\.person_id\},'owner_search_preference'/);
 assert.match(ownerPolicySource,/requested_by:next\.requested_by/);
 for(const source of [serviceSource,ownerPolicySource])assert.doesNotMatch(source,/set[^\n]*(experience_filters|negative_filters|geography|work_mode|freshness_days|hard_default_min_usd)=/);
});
test('no raw SQL or arbitrary control action surface',()=>{assert.ok(tools.every(t=>!['execute_sql','control'].includes(t.name)));assert.throws(()=>validate('get_state',{person_id:'person-a',query:'select 1'},owner),/unknown_argument_query/);});
test('bounded pagination and actual argument types',()=>{assert.throws(()=>validate('get_jobs',{person_id:'person-a',limit:201},owner),/invalid_limit/);assert.throws(()=>validate('get_jobs',{person_id:'person-a',limit:'1'},owner),/invalid_limit/);});
test('terminal application states and later progress cannot be downgraded',()=>{assert.equal(advance('interview','applied'),'interview');assert.equal(advance('applied','response'),'response');assert.equal(advance('rejected','interview'),'rejected');assert.throws(()=>advance('applied','made_up'),/invalid_application_state/);});
test('logical retry input identity is stable regardless of property order',()=>assert.equal(canonical({b:2,a:{d:4,c:3}}),canonical({a:{c:3,d:4},b:2})));
test('later-stage evidence establishes an application without inventing applied_at',async()=>{
 const queries=[];
 const tx=async(strings,...values)=>{
  const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.application_event'))return [];
  if(q.includes('from career.application where'))return [];
  if(q.includes('insert into career.application(')){assert.equal(values[2],null);return [{id:'app-1',status:'applied',applied_at:null}];}
  if(q.includes('update career.application'))return [{id:'app-1',status:'rejected',applied_at:null}];
  if(q.includes('insert into career.application_event'))return [{id:'event-1',event_type:'rejected'}];
  if(q.includes('update career.job_posting'))return [];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const result=await specialWrite(tx,'record_application_event',{person_id:'person-a',job_id:'00000000-0000-4000-8000-000000000001',event_type:'rejected',event_at:'2026-10-10T00:00:00Z',source_type:'gmail',source_external_id:'message-1',summary:'Employer rejection'});
 assert.equal(result.application.status,'rejected');assert.equal(result.application.applied_at,null);
 assert.equal(result.event.event_type,'rejected');
 assert.equal(queries.filter(x=>x.q.includes('insert into career.application_event')).length,1);
});
test('an applied event creates an outside application and an exact event retry deduplicates',async()=>{
 let existingEvent=null,application=null,eventInserts=0;
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('from career.application_event'))return existingEvent?[existingEvent]:[];
  if(q.includes('from career.application where'))return application?[application]:[];
  if(q.includes('insert into career.application(')){application={id:'app-2',status:'applied',applied_at:values[2]};return [application];}
  if(q.includes('update career.application'))return [application];
  if(q.includes('insert into career.application_event')){eventInserts++;existingEvent={id:'event-2',job_id:'00000000-0000-4000-8000-000000000002',event_type:'applied'};return [existingEvent];}
  if(q.includes('update career.job_posting'))return [];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const args={person_id:'person-a',job_id:'00000000-0000-4000-8000-000000000002',event_type:'applied',event_at:'2026-10-09T00:00:00Z',source_type:'manual',source_external_id:'outside-application-1',summary:'User confirmed submission'};
 const first=await specialWrite(tx,'record_application_event',args);
 const replay=await specialWrite(tx,'record_application_event',args);
 assert.equal(first.application.status,'applied');assert.equal(first.application.applied_at,args.event_at);
 assert.equal(replay.deduplicated,true);assert.equal(eventInserts,1);
});
test('owner_replied keeps the application stage and cannot establish an application',async()=>{
 let application={id:'app-3',status:'interview',applied_at:'2026-10-18T00:00:00Z'},updates=[];
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('from career.application_event'))return [];
  if(q.includes('from career.application where'))return application?[application]:[];
  if(q.includes('update career.application')){updates.push(values[0]);return [{...application,status:values[0]}];}
  if(q.includes('insert into career.application_event'))return [{id:'event-3',event_type:values[3]}];
  if(q.includes('update career.job_posting'))return [];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const args={person_id:'person-a',job_id:'00000000-0000-4000-8000-000000000003',event_type:'owner_replied',event_at:'2026-10-23T12:31:06Z',source_type:'gmail',source_external_id:'sent-1',summary:'Owner confirmed the intro call'};
 const r=await specialWrite(tx,'record_application_event',args);
 assert.deepEqual([r.application.status,r.event.event_type,updates],['interview','owner_replied',['interview']]);
 application=null;
 await assert.rejects(specialWrite(tx,'record_application_event',{...args,source_external_id:'sent-2'}),/application_not_found/);
});
// #1337: set_manual_submit writes the dashboard "Needs your submit" keys; any recorded application event clears them.
const {normalizeManualReason}=await import(new URL('../applygo-dashboard-api/pipeline-metrics.mjs',import.meta.url));
const MANUAL_JOB='00000000-0000-4000-8000-000000000037';
// A one-job store that applies the tool's snapshot merge (||) and key removal (- text[]) like Postgres does.
function manualSubmitTx({snapshot={_ats_pending_review:false},submitted=false,application=null}={}){
 const state={snapshot:snapshot==null?null:{...snapshot},queries:[],event:null,application};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');state.queries.push({q,values});
  if(q.includes('from career.job_posting j where j.id='))return [{id:MANUAL_JOB,previous_reason:state.snapshot?._manual_submit_reason??null,submitted}];
  if(q.includes('update career.job_posting')){
   const removal=values.find(v=>Array.isArray(v));
   if(removal&&q.includes('description_snapshot-?::text[]')){if(state.snapshot)for(const k of removal)delete state.snapshot[k];}
   const merge=values.find(v=>v&&typeof v==='object'&&!Array.isArray(v));
   if(merge&&q.includes("coalesce(description_snapshot,'{}'::jsonb)||?"))state.snapshot={...(state.snapshot||{}),...merge};
   return [{id:MANUAL_JOB,manual_submit_reason:state.snapshot?._manual_submit_reason??null,manual_submit_at:state.snapshot?._manual_submit_at??null,manual_submit_code:state.snapshot?._manual_submit_code??null}];
  }
  if(q.includes('from career.application_event'))return state.event?[state.event]:[];
  if(q.includes('from career.application where'))return state.application?[state.application]:[];
  if(q.includes('insert into career.application(')){state.application={id:'app-37',status:'applied',applied_at:values[2]};return [state.application];}
  if(q.includes('update career.application'))return [{...state.application,status:'applied'}];
  if(q.includes('insert into career.application_event')){state.event={id:'event-37',job_id:MANUAL_JOB,event_type:'applied'};return [state.event];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 return {tx,state};
}
test('set_manual_submit is a person-scoped owner write with an enumerated reason or clear=true',()=>{
 const t=tools.find(x=>x.name==='set_manual_submit');
 assert.ok(t,'tool is listed');assert.deepEqual(t.inputSchema.required,['person_id','request_id','job_id']);
 assert.deepEqual(t.inputSchema.properties.reason.enum,['captcha','human_verification','login_required','account_required','unanswerable_question','other']);
 assert.equal(t.annotations.readOnlyHint,false);
 const args={person_id:'person-a',request_id:'ms-1',job_id:MANUAL_JOB,reason:'captcha'};
 assert.equal(validate('set_manual_submit',args,owner),true);
 assert.equal(validate('set_manual_submit',{person_id:'person-a',request_id:'ms-2',job_id:MANUAL_JOB,clear:true},owner),true);
 assert.throws(()=>validate('set_manual_submit',{...args,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('set_manual_submit',args,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('set_manual_submit',{...args,request_id:undefined},owner),/required_request_id/);
 assert.throws(()=>validate('set_manual_submit',{...args,job_id:undefined},owner),/required_job_id/);
 assert.throws(()=>validate('set_manual_submit',{...args,reason:'CAPTCHA at submit'},owner),e=>e.message==='invalid_manual_submit_reason'&&e.details.allowed.length===6);
 assert.throws(()=>validate('set_manual_submit',{person_id:'person-a',request_id:'ms-1',job_id:MANUAL_JOB},owner),/invalid_manual_submit_reason/,'set needs a reason');
 assert.throws(()=>validate('set_manual_submit',{...args,reason:7},owner),/invalid_reason/);
 assert.throws(()=>validate('set_manual_submit',{...args,clear:true},owner),/manual_submit_clear_takes_no_reason/);
 assert.throws(()=>validate('set_manual_submit',{person_id:'person-a',request_id:'r',job_id:MANUAL_JOB,clear:true,detail:'x'},owner),/manual_submit_clear_takes_no_reason/);
 assert.throws(()=>validate('set_manual_submit',{...args,clear:'yes'},owner),/invalid_clear/);
 assert.throws(()=>validate('set_manual_submit',{...args,detail:'   '},owner),/invalid_manual_submit_detail/);
 assert.throws(()=>validate('set_manual_submit',{...args,detail:'x'.repeat(161)},owner),/too_long_detail/);
 assert.throws(()=>validate('set_manual_submit',{...args,note:'x'},owner),/unknown_argument_note/);
 assert.ok(!tools.some(x=>x.name==='record_application_event'&&'reason' in x.inputSchema.properties));
});
test('every manual-submit reason label sorts into its own Pipeline bucket, with or without detail',()=>{
 const want={captcha:'captcha',human_verification:'human_verification',login_required:'login_required',account_required:'account_required',unanswerable_question:'other',other:'other'};
 for(const [code,bucket] of Object.entries(want)){
  const m=normalizeManualSubmit({reason:code});
  assert.equal(m.reason,MANUAL_SUBMIT_REASONS[code]);assert.equal(m.code,code);
  assert.equal(normalizeManualReason(m.reason),bucket,`label alone: ${code}`);
  assert.equal(normalizeManualReason(normalizeManualSubmit({reason:code,detail:'Workday sign-in, then a robot check'}).reason,code),bucket,`code wins over detail: ${code}`);
 }
 const d=normalizeManualSubmit({reason:'account_required',detail:'  Workday   account needed\n'});
 assert.equal(d.reason,'Account required: Workday account needed');
 assert.ok(normalizeManualSubmit({reason:'unanswerable_question',detail:'x'.repeat(160)}).reason.length<=200,'stored reason fits the dashboard 200-character cut');
});
test('setting the flag writes exactly the dashboard snapshot keys, keeps the rest of the snapshot, and clearing removes them',async()=>{
 const {tx,state}=manualSubmitTx();
 const before=Date.now();
 const set=await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-1',job_id:MANUAL_JOB,reason:'captcha',detail:'hCaptcha after submit'});
 assert.deepEqual(Object.keys(state.snapshot).sort(),['_ats_pending_review','_manual_submit_at','_manual_submit_code','_manual_submit_reason']);
 assert.equal(state.snapshot._manual_submit_reason,'CAPTCHA at submit: hCaptcha after submit');
 assert.equal(state.snapshot._manual_submit_code,'captcha');
 assert.match(state.snapshot._manual_submit_at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);assert.ok(Date.parse(state.snapshot._manual_submit_at)>=before);
 assert.deepEqual(set,{job_id:MANUAL_JOB,cleared:false,manual_submit_reason:'CAPTCHA at submit: hCaptcha after submit',manual_submit_at:state.snapshot._manual_submit_at,manual_submit_code:'captcha',previous_reason:null});
 // The job row is locked and only its snapshot changes: no status, fit or application write.
 assert.match(state.queries[0].q,/for update of j/);
 assert.ok(state.queries.every(x=>!/insert into|update career\.application|set\s+(status|fit_score)/.test(x.q)));
 const replaced=await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-2',job_id:MANUAL_JOB,reason:'login_required'});
 assert.equal(replaced.previous_reason,'CAPTCHA at submit: hCaptcha after submit');assert.equal(state.snapshot._manual_submit_reason,'Login required');assert.equal(state.snapshot._manual_submit_code,'login_required');
 const cleared=await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-3',job_id:MANUAL_JOB,clear:true});
 assert.deepEqual(state.snapshot,{_ats_pending_review:false},'only the manual-submit keys are removed');
 assert.deepEqual(cleared,{job_id:MANUAL_JOB,cleared:true,was_flagged:true,previous_reason:'Login required',manual_submit_reason:null,manual_submit_at:null});
 const again=await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-4',job_id:MANUAL_JOB,clear:true});
 assert.equal(again.was_flagged,false,'clearing an unflagged job is a successful no-op');
 const {tx:emptyTx,state:empty}=manualSubmitTx({snapshot:null});
 await specialWrite(emptyTx,'set_manual_submit',{person_id:'person-a',request_id:'ms-5',job_id:MANUAL_JOB,reason:'other'});
 assert.equal(empty.snapshot._manual_submit_reason,'Manual submit needed','a job with no snapshot gets one');
});
test('setting the flag on a job with a submitted application is refused before any write',async()=>{
 const {tx,state}=manualSubmitTx({submitted:true});
 await assert.rejects(specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-1',job_id:MANUAL_JOB,reason:'captcha'}),e=>e.message==='manual_submit_job_already_applied'&&e.status===409&&e.details.job_id===MANUAL_JOB);
 assert.ok(!state.queries.some(x=>x.q.includes('update career.job_posting')),'nothing written');
 assert.match(serviceSource,/ap\.applied_at is not null or lower\(coalesce\(ap\.status,''\)\) not in \('planned','materials_ready','draft','resume_ready','cover_letter_ready'\)/,'planning-only rows do not count as submitted');
 // Clearing is always allowed, so a stale flag on an applied job can be removed.
 const ok=await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-2',job_id:MANUAL_JOB,clear:true});
 assert.equal(ok.cleared,true);
});
test('an applied event clears the manual-submit flag and keeps the rest of the snapshot',async()=>{
 const {tx,state}=manualSubmitTx();
 await specialWrite(tx,'set_manual_submit',{person_id:'person-a',request_id:'ms-1',job_id:MANUAL_JOB,reason:'account_required',detail:'Workday account needed'});
 assert.equal(state.snapshot._manual_submit_reason,'Account required: Workday account needed');
 const r=await specialWrite(tx,'record_application_event',{person_id:'person-a',job_id:MANUAL_JOB,event_type:'applied',event_at:'2026-10-14T10:00:00Z',source_type:'manual',source_external_id:'manual-submit-done-1',summary:'User submitted after the account step'});
 assert.equal(r.application.status,'applied');
 assert.deepEqual(state.snapshot,{_ats_pending_review:false},'the three manual-submit keys are gone');
 const update=state.queries.filter(x=>x.q.includes('update career.job_posting')).at(-1);
 assert.match(update.q,/set status=\?,description_snapshot=description_snapshot-\?::text\[\] where id=\?::uuid and person_id=\?/);
 assert.deepEqual(update.values[1],['_manual_submit_reason','_manual_submit_at','_manual_submit_code']);
 // An exact retry deduplicates on the event and writes nothing else.
 const before=state.queries.length;
 assert.equal((await specialWrite(tx,'record_application_event',{person_id:'person-a',job_id:MANUAL_JOB,event_type:'applied',event_at:'2026-10-14T10:00:00Z',source_type:'manual',source_external_id:'manual-submit-done-1',summary:'User submitted after the account step'})).deduplicated,true);
 assert.equal(state.queries.length,before+1);
});
// #1336: application task queue. A one-task store that answers the lease/renew/complete queries and the
// record_application_event / set_manual_submit queries a completion makes in the same transaction.
const TASK_ID='00000000-0000-4000-8000-000000001336',TASK_JOB='00000000-0000-4000-8000-000000000136';
const TOKEN='00000000-0000-4000-8000-0000000000a1',OTHER_TOKEN='00000000-0000-4000-8000-0000000000b2';
// A job that passes every careful-apply gate at GATE_WINDOW.now under the default gates.
const GATE_WINDOW={now:new Date('2026-10-14T10:00:00Z'),day_start:new Date('2026-10-14T00:00:00Z'),week_start:new Date('2026-10-08T00:00:00Z')};
const gateCandidate=(over={})=>({task_id:TASK_ID,job_id:TASK_JOB,company:'Example Corp',company_id:null,title:'Engineer',location:'Remote',url:'https://boards.greenhouse.io/example/jobs/1',
 job_identity_key:'greenhouse:example:1',fit_score:'90',description_chars:1200,source_posted_at:new Date('2026-10-01T00:00:00Z'),posted_at:null,first_seen_at:null,discovered_at:new Date('2026-10-02T00:00:00Z'),
 apply_approved_at:'2026-10-14T09:00:00Z',apply_approved_by:'owner',apply_rejected_at:null,experience_years_required:null,...over});
function taskTx({policy={enabled:true},task={},leasable=true,submitted=false,expired=false,candidates=[gateCandidate()],history=[]}={}){
 const state={policy,queries:[],events:[],application:null,snapshot:{_ats_pending_review:false},expired,
  task:{id:TASK_ID,person_id:'person-a',job_id:TASK_JOB,status:'leased',provider:'greenhouse',lease_owner:'agent-1',lease_token:TOKEN,
   leased_at:new Date('2026-10-14T10:00:00Z'),lease_expires_at:new Date('2026-10-14T10:15:00Z'),attempts:1,not_before:null,last_result:{},
   resume_ref:null,record_ref:null,application_event_id:null,completed_at:null,...task}};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');state.queries.push({q,values});
  if(q.includes("config->'auto_apply'"))return state.policy==='no-workspace'?[]:[{policy:state.policy}];
  if(q.includes('pg_advisory_xact_lock'))return [{}];
  if(q.includes('recover_application_task_leases'))return [{recovered:0}];
  if(q.includes('enqueue_application_tasks'))return [{enqueued:2}];
  if(q.includes('as day_start'))return [GATE_WINDOW];
  if(q.includes('left join career.application_task t on'))return candidates;
  if(q.includes("'application' as kind"))return history;
  if(q.includes('update career.application_task u'))return leasable?[{...state.task,lease_owner:values[0]}]:[];
  if(q.includes('min(not_before)'))return [{at:new Date('2026-10-15T10:00:00Z')}];
  if(q.includes('from career.job_posting where id='))return [{id:TASK_JOB,company:'Example Corp',title:'Engineer',url:'https://boards.greenhouse.io/example/jobs/1',fit_score:90,recommended_resume:'engineering',manual_submit_reason:null,apply_approved_at:'2026-10-14T09:00:00Z',apply_approved_by:'owner'}];
  if(q.includes('from career.application_task t where t.id='))return values[0]===TASK_ID?[{...state.task,lease_expired:state.expired}]:[];
  if(q.includes('update career.application_task set lease_expires_at=now()+make_interval')){state.task={...state.task,lease_expires_at:new Date(Date.parse('2026-10-14T10:00:00Z')+values[0]*1000)};return [state.task];}
  if(q.includes('update career.application_task')){
   const [status,retry,,result,eventId,resume,record]=values;
   state.task={...state.task,status,lease_expires_at:null,not_before:retry==null?null:new Date(Date.parse('2026-10-14T10:30:00Z')+retry*1000),last_result:result,
    application_event_id:eventId??state.task.application_event_id,resume_ref:resume??state.task.resume_ref,record_ref:record??state.task.record_ref,completed_at:new Date()};
   state.retrySeconds=retry;return [state.task];
  }
  // set_manual_submit
  if(q.includes('from career.job_posting j where j.id='))return [{id:TASK_JOB,previous_reason:state.snapshot._manual_submit_reason??null,submitted}];
  if(q.includes('update career.job_posting')){
   const removal=values.find(v=>Array.isArray(v));
   if(removal&&q.includes('description_snapshot-?::text[]'))for(const k of removal)delete state.snapshot[k];
   const merge=values.find(v=>v&&typeof v==='object'&&!Array.isArray(v));
   if(merge&&q.includes("coalesce(description_snapshot,'{}'::jsonb)||?"))state.snapshot={...state.snapshot,...merge};
   return [{id:TASK_JOB,manual_submit_reason:state.snapshot._manual_submit_reason??null,manual_submit_at:state.snapshot._manual_submit_at??null,manual_submit_code:state.snapshot._manual_submit_code??null}];
  }
  // record_application_event
  if(q.includes('from career.application_event')){const e=state.events.find(x=>x.source_type===values[1]&&x.source_external_id===values[2]);return e?[e]:[];}
  if(q.includes('from career.application where'))return state.application?[state.application]:[];
  if(q.includes('insert into career.application(')){state.application={id:'app-1336',status:'applied',applied_at:values[2]};return [state.application];}
  if(q.includes('update career.application'))return [{...state.application,status:'applied'}];
  if(q.includes('insert into career.application_event')){const e={id:`00000000-0000-4000-8000-00000000e${String(state.events.length).padStart(3,'0')}`,job_id:TASK_JOB,event_type:values[3],source_type:values[5],source_external_id:values[6],summary:values[8],raw_metadata:values[9]};state.events.push(e);return [e];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 return {tx,state};
}
const complete=(over={})=>({person_id:'person-a',request_id:'c-1',task_id:TASK_ID,lease_token:TOKEN,outcome:'submitted',...over});
test('application task tools: schemas, owner-only writes, a viewer read and validation (#1336)',()=>{
 const byName=Object.fromEntries(tools.map(t=>[t.name,t]));
 assert.deepEqual(byName.lease_application_task.inputSchema.required,['person_id','request_id','lease_owner']);
 assert.deepEqual(byName.renew_application_task.inputSchema.required,['person_id','request_id','task_id','lease_token']);
 assert.deepEqual(byName.complete_application_task.inputSchema.required,['person_id','request_id','task_id','lease_token','outcome']);
 assert.deepEqual(byName.complete_application_task.inputSchema.properties.outcome.enum,['submitted','captcha_blocked','needs_human','error']);
 assert.deepEqual(byName.complete_application_task.inputSchema.properties.reason.enum,Object.keys(MANUAL_SUBMIT_REASONS));
 assert.equal(byName.get_application_tasks.annotations.readOnlyHint,true);
 for(const n of ['lease_application_task','renew_application_task','complete_application_task'])assert.equal(byName[n].annotations.readOnlyHint,false);
 const viewer={role:'viewer',person_ids:['person-a']};
 assert.equal(validate('get_application_tasks',{person_id:'person-a',status:'queued'},viewer),false,'a viewer may read queue state');
 assert.throws(()=>validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'agent-1'},viewer),/owner_access_required/);
 assert.throws(()=>validate('complete_application_task',complete(),viewer),/owner_access_required/);
 assert.throws(()=>validate('lease_application_task',{person_id:'person-b',request_id:'l',lease_owner:'agent-1'},owner),/person_not_authorized/);
 assert.equal(validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'agent-1',ttl_seconds:600,provider:'workday'},owner),true);
 assert.throws(()=>validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'   '},owner),/invalid_lease_owner/);
 assert.throws(()=>validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'a',ttl_seconds:30},owner),/invalid_ttl_seconds/);
 assert.throws(()=>validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'a',ttl_seconds:3601},owner),/invalid_ttl_seconds/);
 assert.throws(()=>validate('lease_application_task',{person_id:'person-a',request_id:'l',lease_owner:'a',provider:'indeed'},owner),/invalid_application_task_provider/);
 assert.throws(()=>validate('get_application_tasks',{person_id:'person-a',status:'done'},owner),/invalid_application_task_status/);
 assert.throws(()=>validate('renew_application_task',{person_id:'person-a',request_id:'r',task_id:TASK_ID,lease_token:'token'},owner),/invalid_lease_token/);
 assert.equal(validate('complete_application_task',complete({summary:'Greenhouse confirmation page',event_at:'2026-10-14T10:05:00Z',source_external_id:'greenhouse:1'}),owner),true);
 assert.throws(()=>validate('complete_application_task',complete({outcome:'applied'}),owner),/invalid_application_task_outcome/);
 assert.throws(()=>validate('complete_application_task',complete({reason:'captcha'}),owner),/application_task_reason_only_for_blocked/);
 assert.throws(()=>validate('complete_application_task',complete({outcome:'error',summary:'x'}),owner),e=>e.message==='application_task_submission_fields_only_for_submitted'&&e.details.fields[0]==='summary');
 assert.throws(()=>validate('complete_application_task',complete({event_at:'yesterday'}),owner),/invalid_event_at/);
 assert.throws(()=>validate('complete_application_task',complete({outcome:'needs_human',reason:'robot'}),owner),/invalid_manual_submit_reason/);
 assert.throws(()=>validate('complete_application_task',complete({outcome:'needs_human',detail:' '}),owner),/invalid_application_task_detail/);
 assert.throws(()=>validate('complete_application_task',complete({resume:'x'}),owner),/unknown_argument_resume/);
 assert.equal(validate('complete_application_task',complete({outcome:'needs_human',reason:'login_required',detail:'Workday sign-in'}),owner),true);
});
test('a lease needs the owner auto-apply policy and returns a token, the job, and enqueue/recovery counts',async()=>{
 for(const policy of ['no-workspace',null,{},{enabled:false},{enabled:'true'}]){
  const {tx,state}=taskTx({policy});
  await assert.rejects(specialWrite(tx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'}),e=>e.message==='auto_apply_policy_inactive'&&e.status===409);
  assert.equal(state.queries.length,1,'nothing is queued or leased without the policy');
 }
 const {tx,state}=taskTx({task:{status:'leased'}});
 const r=await specialWrite(tx,'lease_application_task',{person_id:'person-a',lease_owner:'  agent-1  ',ttl_seconds:600});
 assert.equal(r.task.id,TASK_ID);assert.equal(r.task.lease_token,TOKEN);assert.equal(r.task.lease_owner,'agent-1');
 assert.equal(r.task.lease_expires_at,'2026-10-14T10:15:00.000Z');assert.equal(r.task.max_attempts,3);
 assert.equal(r.job.url,'https://boards.greenhouse.io/example/jobs/1');assert.equal(r.enqueued,2);assert.equal(r.recovered,0);
 // The previous lease's token stays server-side even in the lease result.
 const {tx:prevTx}=taskTx({task:{last_result:{event:'lease_expired',lease_token:OTHER_TOKEN,lease_owner:'agent-0'}}});
 const prev=await specialWrite(prevTx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'});
 assert.deepEqual(prev.task.last_result,{event:'lease_expired',lease_owner:'agent-0'});assert.ok(!JSON.stringify(prev).includes(OTHER_TOKEN));
 const lease=state.queries.find(x=>x.q.includes('update career.application_task u'));
 assert.deepEqual(lease.values,['agent-1',600,'person-a',[TASK_ID],3,[TASK_ID]],'owner, ttl, person, eligible task ids, attempt cap');
 assert.match(lease.q,/for update skip locked/,'the gated lease skips rows another session holds');
 assert.equal(r.job.apply_approved_at,'2026-10-14T09:00:00Z');
 assert.deepEqual(r.apply_gates.daily,{cap:3,used:1,remaining:2,window_start:'2026-10-14T00:00:00.000Z'},'this lease counts against the daily cap');
 assert.equal(r.apply_gates.weekly.used,1);
 // Recovery, enqueue and the gate facts run before the lease in the same transaction.
 const order=['recover_application_task_leases','enqueue_application_tasks','left join career.application_task t on','update career.application_task u'].map(k=>state.queries.findIndex(x=>x.q.includes(k)));
 assert.ok(order.every(i=>i>=0));assert.deepEqual([...order].sort((a,b)=>a-b),order);
 // An eligible task another session holds: nothing leased, still reported.
 const {tx:emptyTx}=taskTx({leasable:false});
 const empty=await specialWrite(emptyTx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'});
 assert.deepEqual({...empty,blocked_summary:undefined},{task:null,job:null,recovered:0,enqueued:2,next_retry_at:'2026-10-15T10:00:00.000Z',blocked_summary:undefined});
 assert.equal(empty.blocked_summary.eligible,1);assert.equal(empty.blocked_summary.blocked,0);
 // Nothing passes the gates: task=null with blocked_summary, and no lease statement runs.
 const {tx:blockedTx,state:blockedState}=taskTx({candidates:[gateCandidate({apply_approved_at:null})]});
 const blocked=await specialWrite(blockedTx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'});
 assert.equal(blocked.task,null);assert.deepEqual(blocked.blocked_summary.by_reason,{not_owner_approved:1});
 assert.deepEqual(blocked.blocked_summary.blocked_jobs[0].reasons,['not_owner_approved']);
 assert.ok(!blockedState.queries.some(x=>x.q.includes('update career.application_task u')),'no lease attempted');
 const migration=readFileSync(new URL('../../../migrations/011_application_task_queue.sql',import.meta.url),'utf8');
 assert.match(migration,/for update of t skip locked/,'concurrent leases skip locked rows');
});
test('a submitted completion records the applied event, clears the manual-submit flag and replays without a second event',async()=>{
 const {tx,state}=taskTx();
 state.snapshot={_ats_pending_review:false,_manual_submit_reason:'CAPTCHA at submit',_manual_submit_at:'2026-10-13T10:00:00Z',_manual_submit_code:'captcha'};
 const r=await specialWrite(tx,'complete_application_task',complete({summary:'Greenhouse: Thank you for applying',resume_ref:'drive:resume-1'}));
 assert.equal(r.status,'submitted');assert.equal(r.outcome,'submitted');assert.equal(r.retryable,false);assert.equal(r.exhausted,false);
 assert.equal(state.events.length,1);
 assert.deepEqual([state.events[0].event_type,state.events[0].source_type,state.events[0].source_external_id],['applied','apply_engine',`application_task:${TASK_ID}`]);
 assert.equal(state.events[0].raw_metadata.application_task_id,TASK_ID);assert.equal(state.events[0].raw_metadata.resume_ref,'drive:resume-1');
 assert.deepEqual(state.snapshot,{_ats_pending_review:false},'the applied event cleared the flag');
 assert.equal(r.application.event_id,state.events[0].id);assert.equal(state.task.application_event_id,state.events[0].id);
 assert.equal(state.task.last_result.lease_token,TOKEN);assert.equal(state.task.resume_ref,'drive:resume-1');
 // The same completion under a new request_id: reported, nothing written.
 const writes=state.queries.length;
 const again=await specialWrite(tx,'complete_application_task',complete({request_id:'c-2',summary:'Greenhouse: Thank you for applying'}));
 assert.equal(again.already_completed,true);assert.equal(again.application_event_id,state.events[0].id);
 assert.equal(state.events.length,1);assert.equal(state.queries.length,writes+1,'only the task lock was read');
 await assert.rejects(specialWrite(tx,'complete_application_task',complete({request_id:'c-3',outcome:'error'})),e=>e.message==='application_task_already_completed'&&e.status===409);
});
test('blocked completions set the manual-submit flag; CAPTCHA retries after a day, needs_human waits for a person',async()=>{
 const {tx,state}=taskTx();
 const r=await specialWrite(tx,'complete_application_task',complete({outcome:'captcha_blocked',detail:'hCaptcha after submit'}));
 assert.equal(state.snapshot._manual_submit_code,'captcha');assert.equal(state.snapshot._manual_submit_reason,'CAPTCHA at submit: hCaptcha after submit');
 assert.equal(r.status,'captcha_blocked');assert.equal(state.retrySeconds,86400);assert.equal(r.retryable,true);assert.equal(r.manual_submit.manual_submit_code,'captcha');
 assert.equal(state.events.length,0,'a block never creates an application');
 const {tx:tx2,state:s2}=taskTx();
 const h=await specialWrite(tx2,'complete_application_task',complete({outcome:'needs_human',reason:'account_required',detail:'Workday account'}));
 assert.equal(s2.snapshot._manual_submit_code,'account_required');assert.equal(s2.retrySeconds,null);assert.equal(h.retryable,false);assert.equal(h.exhausted,false);assert.equal(h.retry_at,null);
 // A job applied meanwhile needs no flag; the task still records the outcome.
 const {tx:tx3,state:s3}=taskTx({submitted:true});
 const s=await specialWrite(tx3,'complete_application_task',complete({outcome:'captcha_blocked'}));
 assert.deepEqual(s.manual_submit,{skipped:'job_already_applied'});assert.equal(s3.task.status,'captcha_blocked');assert.equal(s3.snapshot._manual_submit_code,undefined);
});
test('an error completion backs off by attempt and is exhausted at the attempt cap',async()=>{
 const {tx,state}=taskTx({task:{attempts:2}});
 const r=await specialWrite(tx,'complete_application_task',complete({outcome:'error',detail:'timeout loading form'}));
 assert.equal(r.status,'error');assert.equal(state.retrySeconds,7200);assert.equal(r.retryable,true);assert.equal(state.task.last_result.detail,'timeout loading form');
 const {tx:tx2}=taskTx({task:{attempts:3}});
 const x=await specialWrite(tx2,'complete_application_task',complete({outcome:'error'}));
 assert.equal(x.retryable,false);assert.equal(x.exhausted,true);
});
test('a lost lease refuses every outcome but submitted, which is evidence and is recorded',async()=>{
 const {tx,state}=taskTx({task:{lease_token:OTHER_TOKEN,lease_owner:'agent-2',attempts:2}});
 for(const outcome of ['error','captcha_blocked','needs_human'])
  await assert.rejects(specialWrite(tx,'complete_application_task',complete({outcome})),e=>e.message==='application_task_lease_lost'&&e.status===409);
 assert.ok(!state.queries.some(x=>/update career\.(application_task|job_posting)/.test(x.q)),'nothing written');
 const r=await specialWrite(tx,'complete_application_task',complete());
 assert.equal(r.lease_lost,true);assert.equal(r.status,'submitted');assert.equal(state.events.length,1);assert.equal(state.task.last_result.lease_owner,null);
 // The current holder then learns the job is submitted and cannot complete it as anything else.
 await assert.rejects(specialWrite(tx,'complete_application_task',complete({lease_token:OTHER_TOKEN,outcome:'error'})),/application_task_already_submitted/);
 const same=await specialWrite(tx,'complete_application_task',complete({lease_token:OTHER_TOKEN}));
 assert.equal(same.already_completed,true);assert.equal(state.events.length,1);
 await assert.rejects(specialWrite(tx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:OTHER_TOKEN}),/application_task_not_leased/);
 // A late completion of an expired, unclaimed lease is accepted and marked late.
 const {tx:lateTx}=taskTx({task:{status:'queued',lease_expires_at:null}});
 const late=await specialWrite(lateTx,'complete_application_task',complete({outcome:'error'}));
 assert.equal(late.late_completion,true);
});
test('renew extends only a live lease held by the caller; tasks are person-scoped',async()=>{
 const {tx,state}=taskTx();
 const r=await specialWrite(tx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:TOKEN,ttl_seconds:1200});
 assert.equal(r.lease_expires_at,'2026-10-14T10:20:00.000Z');assert.equal(state.queries.at(-1).values[0],1200);
 const {tx:defaultTx,state:d}=taskTx();
 await specialWrite(defaultTx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:TOKEN});
 assert.equal(d.queries.at(-1).values[0],900,'default TTL');
 await assert.rejects(specialWrite(tx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:OTHER_TOKEN}),e=>e.message==='application_task_lease_lost'&&e.details.status==='leased');
 const {tx:expiredTx}=taskTx({expired:true});
 await assert.rejects(specialWrite(expiredTx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:TOKEN}),/application_task_lease_expired/);
 const {tx:otherTx}=taskTx({task:{person_id:'person-b'}});
 await assert.rejects(specialWrite(otherTx,'renew_application_task',{person_id:'person-a',task_id:TASK_ID,lease_token:TOKEN}),e=>e.message==='application_task_person_mismatch'&&e.status===403);
 await assert.rejects(specialWrite(otherTx,'complete_application_task',complete()),/application_task_person_mismatch/);
 await assert.rejects(specialWrite(tx,'complete_application_task',complete({task_id:'00000000-0000-4000-8000-000000009999'})),/application_task_person_mismatch/);
});
test('outside-job upsert guards an established application from lifecycle downgrade',()=>{
 assert.match(serviceSource,/already_applied_job_cannot_be_downgraded/);
 assert.match(serviceSource,/select a\.status from career\.application a join career\.job_posting j/);
});
const {completionSummary,isDeepReviewDecision,prepareCompletion,stages}=await import(join(folder,'completion.mjs'));
const {toolFailure}=await import(join(folder,'errors.mjs'));
const metrics=stages.map((stage,i)=>({stage,candidate_count:i<4?1:0}));
const decisions=[{candidate_key:'candidate',decision:'deferred',decision_reason:'unchanged evidence',selection_dimensions:{fit:86},metadata:{unchanged_prior_review:true}}];
test('completion derives summary from canonical decisions and distinguishes reused decisions',()=>{
 const d=completionSummary(metrics,decisions);assert.equal(d.deep_review_count,1);assert.equal(d.deep_review_persisted_count,1);assert.equal(d.deep_review_selected_count,0);assert.equal(d.deep_review_deferred_count,1);assert.equal(d.reused_prior_decision_count,1);assert.equal(d.deep_review_deferred_sample[0].candidate_key,'candidate');
});
function fixtureTx(ready, status='running') {
 const calls=[];
  const tx=async (strings,...values)=>{const query=strings.join('?');calls.push(query);
  if(query.includes('select status,summary from career.search_run'))return [{status}];
  if(query.includes('search_funnel_metric'))return metrics;
  if(query.includes('search_candidate_decision'))return decisions;
  if(query.includes('set summary'))return [];
  if(query.includes('search_run_telemetry_ready')){assert.ok(calls[calls.length-2].includes('set summary'));return [{ready,source_coverage:{unaccounted_count:ready?0:12}}];}
  throw new Error('unexpected query');
 };tx.json=x=>x;return tx;
}
test('summary is staged before the database gate, within the caller transaction',async()=>{
 const a=await prepareCompletion(fixtureTx(true),{run_id:'run',person_id:'person',status:'completed',summary:{deep_review_count:999}});
 assert.equal(a.summary.deep_review_count,1);assert.equal(a.summary.telemetry_ready,true);
});
test('unaccounted rotation sources block completion with actionable nonretryable details',async()=>{
 await assert.rejects(()=>prepareCompletion(fixtureTx(false),{run_id:'run',person_id:'person',status:'completed'}),e=>e.status===409 && e.details.source_coverage.unaccounted_count===12);
 const a=await prepareCompletion(fixtureTx(false),{run_id:'run',person_id:'person',status:'partial'});assert.equal(a.summary.telemetry_ready,false);
});
test('database constraint and trigger failures are deterministic; connection failures remain retryable',()=>{
 for(const code of ['P0001','23514','22P02','42703'])assert.equal(toolFailure({code,message:'private SQL text'}).retryable,false);
 assert.equal(toolFailure({code:'08006'}).retryable,true);
 assert.equal(JSON.stringify(toolFailure({code:'P0001',message:'private SQL text'})).includes('private SQL text'),false);
});
test('stale workers cannot change a closed partial run to completed',async()=>{
 await assert.rejects(()=>prepareCompletion(fixtureTx(true,'partial'),{run_id:'run',person_id:'person',status:'completed'}),e=>e.status===409 && e.message==='search_run_already_closed');
});
const {persistIngestion,requireIngestionComplete,assertOneToOneCanonicalMatches,normalizedJobUrl}=await import(join(folder,'ats-ingestion.mjs'));
test('ingestion persists a new canonical job before returning its ID for screening',async()=>{
 let inserted=false,accounted=false;
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];
  if(q.includes('career.compute_job_identity_key')){assert.ok(q.includes("split_part(trim(j.url),'#',1)"));assert.equal(q.includes("split_part(j.url,'?',1)"),false);return [{input_index:0,identity_key:'db-computed',prior:null}];}
  if(q.includes('insert into career.job_posting')){inserted=true;assert.ok(q.includes("'shadow_candidate'"));/* Confidence is carried in the JSON batch, not the static SQL text. */const batch=values.find(v=>Array.isArray(v)&&v[0]?.snapshot);assert.equal(batch[0].snapshot._ats_source_posted_at_confidence,'low');return [{id:'job-id'}];}
  if(q.includes('update career.company_job_source'))return [];
  if(q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method')){assert.equal(inserted,true);accounted=true;return [{id:'method'}];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'ashby'},context:{},result_status:'succeeded',jobs:[{external_job_id:'1',title:'Engineer',url:'https://example.test/job/1',content_hash:'hash',source_posted_at_confidence:'low',raw_payload:{}}]}]);
 assert.equal(accounted,true);assert.deepEqual(result.source_results[0].candidate_ids,['job-id']);assert.equal(result.source_results[0].new,1);
});
test('a recency-window feed never retires lead snapshots; a complete listing does',async()=>{
 const run=async provider_key=>{
  let retired=false;
  const tx=async(strings)=>{
   const q=strings.join('?');
   if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];
   if(q.includes('update career.ats_job_snapshot s set active=false')){retired=true;return [];}
   if(q.includes('update career.company_job_source'))return [];
   if(q.includes('select id::text from career.search_run_method'))return [];
   if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
   throw new Error('unexpected query '+q);
  };tx.json=x=>x;
  const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key,has_lead_snapshots:true},context:{},result_status:'succeeded',jobs:[]}]);
  return {retired,scope:result.source_results[0].listing_scope};
 };
 assert.deepEqual(await run('wordpress_rss'),{retired:false,scope:'recency_window'});
 assert.deepEqual(await run('wordpress_jobs'),{retired:true,scope:undefined});
 assert.deepEqual(await run('manatal'),{retired:true,scope:undefined});
});
test('the listing prefilter in report mode inserts every new posting, counting and marking the would-rejects',async()=>{
 const listing_prefilter={mode:'report',title_include:['engineer'],location_include:['california','remote']};
 const jobs=[['1','AI Engineer','Remote'],['2','Account Executive','Remote'],['3','AI Engineer','Boston, MA'],['4','AI Engineer',null]].map(([id,title,location])=>({external_job_id:id,title,location,url:`https://example.test/job/${id}`,content_hash:`h${id}`,raw_payload:{}}));
 let batch=null,method=null;
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run')){assert.ok(q.includes("source_policy->'listing_prefilter'"));return [{status:'running',listing_prefilter}];}
  if(q.includes('career.compute_job_identity_key'))return jobs.map((_,i)=>({input_index:i,identity_key:`k${i}`,prior:null}));
  if(q.includes('insert into career.job_posting')){batch=values.find(v=>Array.isArray(v)&&v[0]?.snapshot);return batch.map((_,i)=>({id:`job-${i}`}));}
  if(q.includes('update career.company_job_source'))return [];
  if(q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method')){method=values;return [{id:'method'}];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'ashby'},context:{},result_status:'succeeded',jobs}]);
 const receipt=result.source_results[0];
 assert.equal(receipt.new,4);assert.equal(batch.length,4);assert.equal(receipt.candidate_ids.length,4);
 assert.deepEqual(receipt.listing_prefilter,{version:'listing_prefilter_v1',mode:'report',evaluated:4,would_reject:2,by_reason:{title_not_included:1,location_not_included:1}});
 assert.deepEqual(batch.map(r=>r.snapshot._listing_prefilter?.reason??null),[null,'title_not_included','location_not_included',null]);
 assert.equal(batch[1].snapshot._listing_prefilter.verdict,'would_reject');
 assert.ok(method,'the method row is still written');
});
test('an unusable listing prefilter config changes nothing and says why',async()=>{
 let batch=null;
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running',listing_prefilter:{mode:'shadow',title_include:['engineer']}}];
  if(q.includes('career.compute_job_identity_key'))return [{input_index:0,identity_key:'k',prior:null}];
  if(q.includes('insert into career.job_posting')){batch=values.find(v=>Array.isArray(v)&&v[0]?.snapshot);return [{id:'job'}];}
  if(q.includes('update career.company_job_source')||q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'ashby'},context:{},result_status:'succeeded',jobs:[{external_job_id:'1',title:'Recruiter',url:'https://example.test/job/1',content_hash:'h',raw_payload:{}}]}]);
 assert.deepEqual(result.source_results[0].listing_prefilter,{version:'listing_prefilter_v1',mode:'off',reason:'unsupported_mode'});
 assert.equal(batch[0].snapshot._listing_prefilter,undefined);assert.equal(result.source_results[0].new,1);
});
test('a failed API is accounted as unknown and never inserts jobs',async()=>{
 const tx=async strings=>{const q=strings.join('?');if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];if(q.includes('select id::text from career.search_run_method'))return [];if(q.includes('insert into career.search_run_method'))return [{id:'method'}];throw new Error('unexpected query '+q);};tx.json=x=>x;
 const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',provider_key:'ashby'},context:{},result_status:'failed',error:'ats_http_503',jobs:[]}]);
 assert.equal(result.source_results[0].result_status,'failed');assert.equal(result.source_results[0].new,0);
});
test('every receipt and method row carries server retrieval and persist time, failures included (#1334)',async()=>{
 let method;
 const tx=async(strings,...values)=>{const q=strings.join('?');if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];if(q.includes('select id::text from career.search_run_method'))return [];if(q.includes('insert into career.search_run_method')){method=values.find(v=>v&&typeof v==='object'&&v.execution_status);return [{id:'method'}];}throw new Error('unexpected query '+q);};tx.json=x=>x;
 const result=await persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'},[{source:{id:'source',provider_key:'ashby'},context:{},result_status:'failed',error:'ats_http_503',jobs:[],retrieval_ms:1234}]);
 const timing=result.source_results[0].timing;
 assert.equal(timing.contract,'ats_source_timing_v1');assert.equal(timing.retrieval_ms,1234);assert.ok(timing.persist_ms>=0);
 assert.deepEqual(method?.timing,timing,'the method row keeps the same timing');
});
test('sweep timing summarizes the latest receipt per source and the receipt span',async()=>{
 const {sweepTiming}=await import(join(folder,'ats-ingestion.mjs'));
 const sources=[10,20,30,40,1000].map((ms,i)=>({source_id:`s${i}`,company:`C${i}`,result_status:'succeeded',timing:{retrieval_ms:ms,persist_ms:i}}));
 const t=sweepTiming([...sources,{source_id:'legacy',result_status:'succeeded'}],[{created_at:'2026-10-13T10:00:00Z'},{created_at:'2026-10-13T11:30:00Z'},{}],2);
 assert.equal(t.sources_timed,5);assert.equal(t.sources_untimed,1);
 assert.equal(t.p50_ms,32);assert.equal(t.max_ms,1004);assert.equal(t.retrieval_ms_sum,1100);assert.equal(t.persist_ms_sum,10);
 assert.deepEqual(t.slowest_sources.map(s=>s.source_id),['s4','s3']);
 assert.equal(t.receipt_span_ms,90*60*1000);assert.equal(t.first_receipt_at,'2026-10-13T10:00:00.000Z');
 const empty=sweepTiming([],[]);assert.equal(empty.p50_ms,null);assert.equal(empty.receipt_span_ms,null);
});
test('closing an ats_ingest_v1 run records sweep timing on its summary, partial closes included',async()=>{
 const run='00000000-0000-4000-8000-0000000000aa';
 let staged;
 const tx=async(strings,...values)=>{const q=strings.join('?');
  if(q.includes('select status,summary from career.search_run'))return [{status:'running',summary:{ingestion_contract:'ats_ingest_v1'}}];
  if(q.includes('from career.search_run where id='))return [{id:run,person_id:'person-a',started_at:'2026-10-13T09:00:00Z',summary:{ingestion_contract:'ats_ingest_v1',source_assignment:{api_source_ids:['s1']}}}];
  if(q.includes('from career.mcp_operation'))return [{created_at:'2026-10-13T09:05:00Z',result:{run_id:run,source_results:[{source_id:'s1',result_status:'failed',candidate_ids:[],timing:{retrieval_ms:50,persist_ms:5}}]}}];
  if(q.includes('search_funnel_metric'))return [];
  if(q.includes('search_candidate_decision'))return [];
  if(q.includes('set summary')){staged=values.find(v=>v&&typeof v==='object'&&'sweep_timing' in v);return [];}
  if(q.includes('search_run_telemetry_ready'))return [{ready:false,source_coverage:{}}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const a=await prepareCompletion(tx,{run_id:run,person_id:'person-a',status:'partial'});
 assert.equal(a.summary.sweep_timing.sources_timed,1);assert.equal(a.summary.sweep_timing.max_ms,55);
 assert.equal(staged.sweep_timing.slowest_sources[0].source_id,'s1');
});
test('canonical ATS URL matching preserves job-identifying query parameters',()=>{
 assert.equal(normalizedJobUrl('https://nuro.ai/careersitem?gh_jid=7793005#apply'),'https://nuro.ai/careersitem?gh_jid=7793005');
 assert.notEqual(normalizedJobUrl('https://nuro.ai/careersitem?gh_jid=7793005'),normalizedJobUrl('https://nuro.ai/careersitem?gh_jid=7793999'));
});
test('distinct ATS postings cannot collapse onto one computed identity or canonical job',()=>{
 const page=[
  {external_job_id:'100',url:'https://jobs.example/100'},
  {external_job_id:'200',url:'https://jobs.example/200'}
 ];
 const sharedPrior={id:'canonical-1',external_job_id:'100',url:page[0].url};
 assert.throws(()=>assertOneToOneCanonicalMatches([
  {input_index:0,identity_key:'same-identity',prior:sharedPrior},
  {input_index:1,identity_key:'same-identity',prior:sharedPrior}
 ],page),e=>e.status===409&&e.message==='ats_identity_collision'&&e.details.collision_type==='computed_identity_many_to_one');
 assert.throws(()=>assertOneToOneCanonicalMatches([
  {input_index:0,identity_key:'identity-100',prior:sharedPrior},
  {input_index:1,identity_key:'identity-200',prior:sharedPrior}
 ],page),e=>e.status===409&&e.message==='ats_identity_collision'&&e.details.collision_type==='canonical_job_many_to_one');
 assert.throws(()=>assertOneToOneCanonicalMatches([
  {input_index:1,identity_key:'identity-200',prior:sharedPrior}
 ],page),e=>e.status===409&&e.message==='ats_identity_collision'&&e.details.collision_type==='external_id_conflict');
 assert.doesNotThrow(()=>assertOneToOneCanonicalMatches([
  {input_index:0,identity_key:'identity-100',prior:sharedPrior},
  {input_index:1,identity_key:'identity-200',prior:{id:'canonical-2',external_job_id:'200',url:page[1].url}}
 ],page));
});
test('completion rejects missing API sources or candidates absent from funnel telemetry',()=>{
 assert.throws(()=>requireIngestionComplete({unattempted_source_ids:['source'],totals:{candidate_count:0}},0),/ats_sources_unaccounted/);
 assert.throws(()=>requireIngestionComplete({unattempted_source_ids:[],totals:{candidate_count:2}},1),/ingested_candidates_missing_from_funnel/);
 assert.throws(()=>requireIngestionComplete({unattempted_source_ids:[],totals:{candidate_count:2,pending_review_count:1}},2),/ingested_candidates_not_evaluated/);
 requireIngestionComplete({unattempted_source_ids:[],totals:{candidate_count:2}},2);
});

// ---------------------------------------------------------------------------
// Frozen run source scope (frozen_run_assignment_v1). A production run's ATS
// work set is the assignment frozen at start_search_run; the watch/source
// catalog never enlarges it. The SQL half of this contract is exercised by
// neon/validation/run_source_scope_regression.sql.
const scope=await import(join(folder,'ats-ingestion.mjs'));
const {callTool}=await import(join(folder,'service.mjs'));
const sid=i=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
const RUN_A='10000000-0000-4000-8000-00000000000a', RUN_B='10000000-0000-4000-8000-00000000000b';
const assignedA=Array.from({length:12},(_,i)=>sid(i+1));
const assignedB=Array.from({length:12},(_,i)=>sid(i+101));
const catalogA=[...assignedA,...Array.from({length:188},(_,i)=>sid(i+1001))];
const frozen=ids=>({ingestion_contract:'ats_ingest_v1',source_assignment:{contract:'frozen_run_assignment_v1',api_source_ids:ids,manual_source_ids:[]}});
// In-memory run store. Any catalog query fails the test: scope must come from the run.
// Reference model of the ingest pre-check's two queries: the pending-review
// count over the latest receipt per assigned source plus every slice's
// candidates, and one source's slice-chain entries. Mirrors the SQL, so the
// state harnesses answer them from the same receipts readIngestion reads.
function precheckFake(q,values,receipts,isPending) {
 if(q.includes('pending_review_count') && q.includes('with ops as')){
  const [person,run,assigned]=values, scope=new Set(assigned), latest=new Map(), ids=new Set();
  for(const op of receipts.filter(r=>r.person_id===person&&r.result.run_id===run)){
   for(const s of op.result.source_results||[])if(scope.has(s.source_id))latest.set(s.source_id,s);
   for(const s of op.result.source_slices||[])if(scope.has(s.source_id))for(const id of s.candidate_ids||[])ids.add(id);
  }
  for(const s of latest.values())for(const id of s.candidate_ids||[])ids.add(id);
  return [{pending_review_count:[...ids].filter(isPending).length}];
 }
 if(q.includes("'source_slices',coalesce(")){
  const [source,,person,run]=values;
  return receipts.filter(r=>r.person_id===person&&r.result.run_id===run)
   .map(r=>({result:{source_slices:(r.result.source_slices||[]).filter(s=>s.source_id===source),source_results:(r.result.source_results||[]).filter(s=>s.source_id===source&&s.result_status==='succeeded').map(s=>({source_id:s.source_id,result_status:s.result_status}))}}))
   .filter(r=>r.result.source_slices.length||r.result.source_results.length);
 }
 return null;
}
function scopeDb(runs,receipts=[]) {
 const queries=[];
 const db=async(strings,...values)=>{const q=strings.join('?');queries.push(q);
  if(q.includes('from career.search_run where id=')){const r=runs[values[0]];return r?[{id:values[0],started_at:'2026-10-06T00:00:00Z',...r}]:[];}
  if(q.includes('from career.job_search_profile'))return [{version:1}];
  if(q.includes('from career.search_strategy'))return [{version:1,config:{}}];
  if(q.includes('from career.company_job_source s join career.company c on c.id=s.company_id where s.id=any')){
   // Mirrors the per-person API-source guard for the exact requested IDs only.
   return values[0].map(id=>({id,company_id:'c-'+id,canonical_name:'Employer '+id,provider_key:'ashby',tenant_key:null,retrieval_mode:'public_api'}));
  }
  // The ingest pre-check counts pending candidates in SQL; it reads mcp_operation inside one statement.
  if(q.includes('pending_review_count'))return [{pending_review_count:0}];
  if(q.includes('from career.mcp_operation'))return receipts.filter(r=>r.person_id===values[0]&&r.result.run_id===values[1]);
  if(q.includes('person_company_watch') || q.includes('from career.company_job_source'))throw new Error('catalog must not define run scope: '+q);
  throw new Error('unexpected query '+q);
 };db.json=x=>x;db.queries=queries;return db;
}
function methodTx(runStatus='running') {
 const methods=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:runStatus}];
  if(q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method')){methods.push(values);return [{id:'method'}];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;tx.methods=methods;return tx;
}

test('a 12-source assignment executes exactly those 12 sources as 8 + 4',async()=>{
 const batches=scope.planIngestionBatches(assignedA);
 assert.deepEqual(batches.map(b=>b.length),[8,4]);
 assert.deepEqual(batches.flat(),assignedA);
 const runs={[RUN_A]:{person_id:'person-a',status:'running',summary:frozen(assignedA)}};
 const receipts=[];
 for(const batch of batches){
  const db=scopeDb(runs);
  const fetched=await scope.prepareIngestion(db,{person_id:'person-a',run_id:RUN_A,source_ids:batch});
  assert.deepEqual(fetched.map(f=>f.source.id),batch);
  const result=await scope.persistIngestion(methodTx(),{person_id:'person-a',run_id:RUN_A},fetched);
  receipts.push({person_id:'person-a',result});
 }
 const summary=await scope.readIngestion(scopeDb(runs,receipts),{person_id:'person-a',run_id:RUN_A},false);
 assert.equal(summary.totals.source_count,12);assert.equal(summary.totals.attempted,12);
 assert.deepEqual(summary.unattempted_source_ids,[]);assert.deepEqual(summary.assigned_source_ids,assignedA);
 scope.requireIngestionComplete(summary,0);
});

test('no unassigned source can enter the run',async()=>{
 const runs={[RUN_A]:{person_id:'person-a',status:'running',summary:frozen(assignedA)}};
 const db=scopeDb(runs);
 await assert.rejects(()=>scope.prepareIngestion(db,{person_id:'person-a',run_id:RUN_A,source_ids:[assignedA[0],catalogA[50]]}),
  e=>e.status===403 && e.message==='source_not_assigned_to_run' && e.details.unassigned_source_ids[0]===catalogA[50]);
 assert.ok(!db.queries.some(q=>q.includes('job_search_profile')),'rejection happens before any retrieval work');
 // A forged or stale receipt for an unassigned source never counts toward the run.
 const forged=[{person_id:'person-a',result:{run_id:RUN_A,source_results:[{source_id:catalogA[50],result_status:'succeeded',candidate_ids:['x']}]}}];
 const summary=await scope.readIngestion(scopeDb(runs,forged),{person_id:'person-a',run_id:RUN_A},false);
 assert.equal(summary.totals.attempted,0);assert.equal(summary.totals.candidate_count,0);assert.equal(summary.unattempted_source_ids.length,12);
});

test('ingestion without explicit source_ids is rejected',async()=>{
 assert.throws(()=>validate('ingest_ats_sources',{person_id:'person-a',request_id:'r',run_id:RUN_A},owner),/required_source_ids/);
 assert.throws(()=>validate('ingest_ats_sources',{person_id:'person-a',request_id:'r',run_id:RUN_A,source_ids:[]},owner),/invalid_source_ids/);
 assert.throws(()=>validate('ingest_ats_sources',{person_id:'person-a',request_id:'r',run_id:RUN_A,source_ids:assignedA},owner),/invalid_source_ids/);
 assert.throws(()=>scope.assertAssignedSources(undefined,frozen(assignedA)),/explicit_source_ids_required/);
 assert.throws(()=>scope.assertAssignedSources([],frozen(assignedA)),/explicit_source_ids_required/);
 // Cached-schema bridge: no fallback from company_job_source_id or the catalog.
 await assert.rejects(()=>callTool('record_search_method',{person_id:'person-a',request_id:'r',run_id:RUN_A,method_key:'direct_ats_watchlist',company_job_source_id:assignedA[0],details:{operation:'ingest_ats_sources'}},owner),/explicit_source_ids_required/);
 // A run without a frozen assignment cannot ingest at all.
 await assert.rejects(()=>scope.prepareIngestion(scopeDb({[RUN_A]:{person_id:'person-a',status:'running',summary:{ingestion_contract:'ats_ingest_v1'}}}),{person_id:'person-a',run_id:RUN_A,source_ids:[assignedA[0]]}),/run_source_assignment_missing/);
});

test('a large global watch/source catalog does not enlarge the current run',async()=>{
 assert.equal(catalogA.length,200);
 const runs={[RUN_A]:{person_id:'person-a',status:'running',summary:frozen(assignedA)}};
 const db=scopeDb(runs);
 const summary=await scope.readIngestion(db,{person_id:'person-a',run_id:RUN_A},false);
 assert.equal(summary.totals.source_count,12);
 assert.deepEqual(summary.unattempted_source_ids,assignedA);
 assert.ok(!db.queries.some(q=>q.includes('person_company_watch')),'readback never consults the watch catalog');
 // Callers cannot widen or replace the server-owned assignment.
 for(const name of ['start_search_run','complete_search_run'])
  await assert.rejects(()=>callTool(name,{person_id:'person-a',request_id:'r',...(name==='complete_search_run'?{run_id:RUN_A,status:'partial'}:{}),summary:{ingestion_contract:'ats_ingest_v1',source_assignment:{api_source_ids:catalogA}}},owner),/source_assignment_is_server_owned/);
});

test('start_search_run freezes the assignment through the database function',async()=>{
 const calls=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');calls.push({q,values});
  if(q.includes('career.assign_search_run_sources'))return [{assignment:frozen(assignedA).source_assignment}];
  throw new Error('unexpected query '+q);
 };
 const r=await scope.assignRunSources(tx,RUN_A);
 assert.equal(calls.length,1);assert.equal(calls[0].values[0],RUN_A);assert.equal(calls[0].values[2],0);
 // The manual batch reads the person's workspace setting in the same statement, defaulting to 12.
 assert.ok(calls[0].q.includes("config->'search'->>'manual_source_batch_size'"));
 assert.equal(calls[0].values[3],RUN_A);assert.equal(calls[0].values[4],12);
 assert.deepEqual(r.ingest_batches.map(b=>b.length),[8,4]);
 assert.deepEqual(r.source_assignment.api_source_ids,assignedA);
});

test('a full watched sweep has no 12-source cap and retains bounded calls',()=>{
 const full=Array.from({length:392},(_,i)=>sid(i+1));
 const batches=scope.planIngestionBatches(full);
 assert.equal(batches.length,49);
 assert.deepEqual(batches.flat(),full);
 for(const batch of batches)scope.assertAssignedSources(batch,frozen(full));
});

test('start resumes the same active full sweep and never inserts a replacement',async()=>{
 const {runControl}=await import(join(folder,'control.mjs'));
 const queries=[];
 const existing={id:RUN_A,person_id:'person-a',status:'running',summary:frozen(catalogA)};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');queries.push(q);
  if(q.includes('from career.person where'))return [{id:values[0]}];
  if(q.includes('from career.search_run'))return [existing];
  throw new Error('unexpected mutation '+q);
 };
 const result=await runControl(tx,{action:'start_search_run',person_id:'person-a',summary:{ingestion_contract:'ats_ingest_v1'}});
 assert.equal(result.search_run.id,RUN_A);assert.equal(result.resumed,true);
 assert.ok(queries[1].includes("summary->'source_assignment'->>'api_scope' = 'full_watchlist'"));
 assert.ok(!queries.some(q=>q.includes('insert')));
 const conflict=async(strings,...values)=>strings.join('?').includes('from career.person where')?[{id:values[0]}]:[existing,{...existing,id:RUN_B}];
 await assert.rejects(()=>runControl(conflict,{action:'start_search_run',person_id:'person-a',summary:{ingestion_contract:'ats_ingest_v1'}}),/multiple_active_ats_sweeps/);
});

test('completion checks the assigned run universe rather than global source inventory',async()=>{
 const runs={[RUN_A]:{person_id:'person-a',status:'running',summary:frozen(assignedA)}};
 const receipt=ids=>({person_id:'person-a',result:{run_id:RUN_A,source_results:ids.map(id=>({source_id:id,result_status:'failed',candidate_ids:[]}))}});
 const done=await scope.readIngestion(scopeDb(runs,[receipt(assignedA)]),{person_id:'person-a',run_id:RUN_A},false);
 scope.requireIngestionComplete(done,0); // 188 unassigned catalog sources are future rotations.
 const partial=await scope.readIngestion(scopeDb(runs,[receipt(assignedA.slice(0,8))]),{person_id:'person-a',run_id:RUN_A},false);
 assert.deepEqual(partial.unattempted_source_ids,assignedA.slice(8));
 assert.throws(()=>scope.requireIngestionComplete(partial,0),/ats_sources_unaccounted/);
 const legacy=await scope.readIngestion(scopeDb({[RUN_A]:{person_id:'person-a',status:'running',summary:{ingestion_contract:'ats_ingest_v1'}}}),{person_id:'person-a',run_id:RUN_A},false);
 assert.throws(()=>scope.requireIngestionComplete(legacy,0),/run_source_assignment_missing/);
 // The completion path uses the same assigned-universe readback.
 const tx=async(strings,...values)=>{const q=strings.join('?');
  if(q.includes('select status,summary from career.search_run'))return [{status:'running',summary:frozen(assignedA)}];
  if(q.includes('from career.search_run where id='))return [{id:RUN_A,person_id:'person-a',started_at:'2026-10-06T00:00:00Z',summary:frozen(assignedA)}];
  if(q.includes('from career.mcp_operation'))return [receipt(assignedA)];
  if(q.includes('search_funnel_metric'))return metrics;
  if(q.includes('search_candidate_decision'))return decisions;
  if(q.includes('set summary'))return [];
  if(q.includes('search_run_telemetry_ready'))return [{ready:true,source_coverage:{scope_contract:'frozen_run_assignment_v1',unaccounted_count:0}}];
  if(q.includes('person_company_watch'))throw new Error('catalog must not define completion scope');
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 const a=await prepareCompletion(tx,{run_id:RUN_A,person_id:'person-a',status:'completed'});
 assert.equal(a.summary.telemetry_ready,true);
});

test('an assigned API source is accounted by a reasoned same-run deferral, never by silence',()=>{
 const summary={assignment_missing:false,unattempted_source_ids:[sid(1)],totals:{candidate_count:0,pending_review_count:0}};
 requireIngestionComplete(summary,0,[{source_id:sid(1),execution_status:'deferred',reason:'ats_http_546 after bounded retries'}]);
 requireIngestionComplete(summary,0,[{source_id:sid(1),execution_status:'skipped',reason:'provider maintenance window'}]);
 assert.throws(()=>requireIngestionComplete(summary,0),/ats_sources_unaccounted/);
 assert.throws(()=>requireIngestionComplete(summary,0,[{source_id:sid(1),execution_status:'deferred',reason:'  '}]),/ats_sources_unaccounted/);
 assert.throws(()=>requireIngestionComplete(summary,0,[{source_id:sid(1),execution_status:'attempted',reason:'claimed'}]),/ats_sources_unaccounted/);
 assert.throws(()=>requireIngestionComplete(summary,0,[{source_id:sid(2),execution_status:'deferred',reason:'other source'}]),/ats_sources_unaccounted/);
});

test('a reasoned deferral never accounts for a source with an open slice chain',()=>{
 const summary={assignment_missing:false,unattempted_source_ids:[sid(1)],in_progress_sources:[{source_id:sid(1),next_cursor:'c'}],totals:{candidate_count:0,pending_review_count:0}};
 assert.throws(()=>requireIngestionComplete(summary,0,[{source_id:sid(1),execution_status:'deferred',reason:'ats_http_546 after bounded retries'}]),e=>{
  assert.equal(e.message,'ats_source_slice_chain_open');assert.equal(e.status,409);
  assert.deepEqual(e.details.in_progress_sources,[{source_id:sid(1),next_cursor:'c'}]);return true;
 });
});

test('completion closes a sweep with one reasoned API deferral and refuses an unaccounted source',async()=>{
 const sweepMetrics=[['retrieved',10],['hard_filter',6],['light_screen',3],['deep_review',3],['official_verify',1],['recommended',1],['persisted',1]].map(([stage,candidate_count])=>({stage,candidate_count}));
 const receipt={person_id:'person-a',result:{run_id:RUN_A,source_results:assignedA.slice(0,11).map(id=>({source_id:id,result_status:'succeeded',candidate_ids:[]}))}};
 const sweepTx=deferrals=>{const methodQueries=[];
  const tx=async(strings,...values)=>{const q=strings.join('?');
   if(q.includes('select status,summary from career.search_run'))return [{status:'running',summary:frozen(assignedA)}];
   if(q.includes('from career.search_run where id='))return [{id:RUN_A,person_id:'person-a',started_at:'2026-10-06T00:00:00Z',summary:frozen(assignedA)}];
   if(q.includes('from career.mcp_operation'))return [receipt];
   if(q.includes('from career.search_run_method')){methodQueries.push(values);assert.deepEqual(values[1],[assignedA[11]]);return deferrals;}
   if(q.includes('search_funnel_metric'))return sweepMetrics;
   if(q.includes('search_candidate_decision'))return [];
   if(q.includes('set summary'))return [];
   if(q.includes('search_run_telemetry_ready'))return [{ready:true,source_coverage:{unaccounted_count:0}}];
   throw new Error('unexpected query '+q);
  };tx.json=x=>x;tx.methodQueries=methodQueries;return tx;};
 const deferral={source_id:assignedA[11],execution_status:'deferred',reason:'ats_http_546 after bounded retries'};
 const tx=sweepTx([deferral]);
 const a=await prepareCompletion(tx,{run_id:RUN_A,person_id:'person-a',status:'completed'});
 assert.equal(tx.methodQueries.length,1);assert.equal(a.summary.telemetry_ready,true);
 assert.deepEqual(a.summary.api_deferred_sources,[deferral]);
 await assert.rejects(()=>prepareCompletion(sweepTx([]),{run_id:RUN_A,person_id:'person-a',status:'completed'}),/ats_sources_unaccounted/);
});

test('deep-review telemetry excludes hard-filter and light-screen exits from review_candidates_batch',()=>{
 const row=(key,decision,stage,fit)=>({candidate_key:key,decision,decision_reason:'fixture '+stage,selection_dimensions:{outcome:decision==='selected'?'recommended':'rejected',stage,fit},metadata:{stage,pending_review:false,review_source:'applygo_review_candidates_batch'}});
 const mix=[
  ...Array.from({length:4},(_,i)=>row('hf-'+i,'deferred','hard_filter',null)),
  ...Array.from({length:3},(_,i)=>row('ls-'+i,'deferred','light_screen',20)),
  row('dr-0','deferred','deep_review',60),row('dr-1','deferred','deep_review',55),
  row('ov-0','selected','official_verify',88)
 ];
 const sweepMetrics=[['retrieved',10],['hard_filter',6],['light_screen',3],['deep_review',3],['official_verify',1],['recommended',1],['persisted',1]].map(([stage,candidate_count])=>({stage,candidate_count}));
 const d=completionSummary(sweepMetrics,mix);
 assert.equal(d.deep_review_eligible_count,3);assert.equal(d.deep_review_persisted_count,3);assert.equal(d.deep_review_persistence_gap,0);
 assert.equal(d.deep_review_selected_count,1);assert.equal(d.deep_review_deferred_count,2);assert.equal(d.pre_deep_review_decision_count,7);
 assert.deepEqual(d.deep_review_deferred_sample.map(s=>s.candidate_key),['dr-0','dr-1']);
 // A selection is always a deep-review decision; stage-less legacy rows stay in the pool.
 assert.equal(isDeepReviewDecision(row('x','selected','hard_filter',90)),true);
 assert.equal(isDeepReviewDecision({decision:'deferred',selection_dimensions:{fit:60},metadata:{}}),true);
 assert.equal(isDeepReviewDecision({decision:'deferred',selection_dimensions:{stage:'light_screen'},metadata:{}}),false);
});

test('one person finishing or failing cannot prevent another person from receiving their run',async()=>{
 const runs={
  [RUN_A]:{person_id:'person-a',status:'partial',summary:frozen(assignedA)},
  [RUN_B]:{person_id:'person-b',status:'running',summary:frozen(assignedB)}
 };
 await assert.rejects(()=>scope.prepareIngestion(scopeDb(runs),{person_id:'person-a',run_id:RUN_A,source_ids:assignedA.slice(0,8)}),/search_run_already_closed/);
 const receipts=[];
 for(const batch of scope.planIngestionBatches(assignedB)){
  const fetched=await scope.prepareIngestion(scopeDb(runs),{person_id:'person-b',run_id:RUN_B,source_ids:batch});
  receipts.push({person_id:'person-b',result:await scope.persistIngestion(methodTx(),{person_id:'person-b',run_id:RUN_B},fetched)});
 }
 const b=await scope.readIngestion(scopeDb(runs,receipts),{person_id:'person-b',run_id:RUN_B},false);
 assert.equal(b.totals.attempted,12);scope.requireIngestionComplete(b,0);
 // Neither person's sources or runs cross over.
 await assert.rejects(()=>scope.prepareIngestion(scopeDb(runs),{person_id:'person-b',run_id:RUN_B,source_ids:[assignedA[0]]}),/source_not_assigned_to_run/);
 await assert.rejects(()=>scope.prepareIngestion(scopeDb(runs),{person_id:'person-b',run_id:RUN_A,source_ids:[assignedA[0]]}),/run_person_mismatch/);
});

// #123: retrieval may not outrun screening. The guard reads this run's saved
// candidates and refuses more sources while too many are unreviewed.
const backlog=await import(join(folder,'ats-ingestion.mjs'));
const GUARD_RUN='20000000-0000-4000-8000-000000000001';
const guardSource='00000000-0000-4000-8000-0000000000f1';
function backlogDb(pending) {
 const queries=[];
 const db=async(strings,...values)=>{const q=strings.join('?');queries.push(q);
  if(q.includes('select person_id,status,summary from career.search_run'))return [{person_id:'person-a',status:'running',summary:{ingestion_contract:'ats_ingest_v1',source_assignment:{api_source_ids:[guardSource]}}}];
  if(q.includes('select id,person_id,started_at,summary from career.search_run'))return [{id:GUARD_RUN,person_id:'person-a',started_at:'2026-10-06T00:00:00Z',summary:{source_assignment:{api_source_ids:[guardSource]}}}];
  if(q.includes('pending_review_count'))return [{pending_review_count:pending}];
  if(q.includes('from career.mcp_operation'))return [{result:{run_id:GUARD_RUN,source_results:[{source_id:guardSource,result_status:'succeeded',candidate_ids:Array.from({length:40},(_,i)=>`job-${i}`)}]}}];
  if(q.includes('from career.job_search_profile'))return [{version:1}];
  if(q.includes('from career.search_strategy'))return [{version:1,config:{}}];
  if(q.includes('from career.company_job_source s join career.company c'))return [{id:guardSource,company_id:'c',canonical_name:'Employer',provider_key:'ashby',tenant_key:null}];
  throw new Error('unexpected query '+q);
 };db.json=x=>x;db.queries=queries;return db;
}
test('the review backlog guard allows a bounded unresolved remainder and blocks above it',()=>{
 const max=backlog.MAX_PENDING_REVIEWS_BEFORE_FETCH;
 assert.equal(max,25);
 assert.doesNotThrow(()=>backlog.assertReviewBacklogAllowsFetch(0));
 assert.doesNotThrow(()=>backlog.assertReviewBacklogAllowsFetch(max));
 assert.throws(()=>backlog.assertReviewBacklogAllowsFetch(max+1),e=>e.status===409&&e.message==='review_backlog_blocks_ingestion'&&e.details.pending_review_count===max+1&&e.details.max_pending_reviews_before_fetch===max);
});
test('ingestion is refused before any retrieval while saved candidates await review',async()=>{
 const db=backlogDb(30);
 await assert.rejects(()=>backlog.prepareIngestion(db,{person_id:'person-a',run_id:GUARD_RUN,source_ids:[guardSource]}),
  e=>e.status===409&&e.message==='review_backlog_blocks_ingestion'&&e.details.pending_review_count===30);
 assert.ok(!db.queries.some(q=>q.includes('job_search_profile')||q.includes('company_job_source')),'a refused call loads no config and fetches no source');
 // The failure maps to a nonretryable, actionable tool result.
 const failure=toolFailure(Object.assign(new Error('review_backlog_blocks_ingestion'),{status:409,details:{pending_review_count:30}}));
 assert.equal(failure.retryable,false);assert.equal(failure.details.pending_review_count,30);
});
test('ingestion proceeds once screening drains the backlog to the allowance',async()=>{
 for(const pending of [0,3,25]){
  const fetched=await backlog.prepareIngestion(backlogDb(pending),{person_id:'person-a',run_id:GUARD_RUN,source_ids:[guardSource]});
  assert.equal(fetched.length,1);assert.equal(fetched[0].source.id,guardSource);
 }
});
test('parallel workers each get the per-worker review allowance, within a bounded ceiling (#1335)',async()=>{
 const per=backlog.MAX_PENDING_REVIEWS_BEFORE_FETCH,max=backlog.MAX_PARALLEL_REVIEW_WORKERS;
 assert.equal(max,8);
 assert.equal(backlog.reviewBacklogAllowance(),per);assert.equal(backlog.reviewBacklogAllowance(null),per);
 assert.equal(backlog.reviewBacklogAllowance(1),per);assert.equal(backlog.reviewBacklogAllowance(4),4*per);assert.equal(backlog.reviewBacklogAllowance(max),max*per);
 for(const bad of [0,-1,max+1,2.5,'4',true])assert.throws(()=>backlog.reviewBacklogAllowance(bad),/invalid_parallel_workers/,String(bad));
 // Four workers on one run: 90 pending is within 4 x 25, 101 is not.
 assert.doesNotThrow(()=>backlog.assertReviewBacklogAllowsFetch(90,4));
 assert.throws(()=>backlog.assertReviewBacklogAllowsFetch(101,4),e=>e.status===409&&e.message==='review_backlog_blocks_ingestion'&&e.details.max_pending_reviews_before_fetch===100&&e.details.per_worker_allowance===per&&e.details.parallel_workers===4);
 assert.throws(()=>backlog.assertReviewBacklogAllowsFetch(per+1),e=>e.details.max_pending_reviews_before_fetch===per&&e.details.parallel_workers===1);
 // Through prepareIngestion: the same 30-pending backlog blocks one worker and admits two.
 await assert.rejects(()=>backlog.prepareIngestion(backlogDb(30),{person_id:'person-a',run_id:GUARD_RUN,source_ids:[guardSource]}),/review_backlog_blocks_ingestion/);
 const fetched=await backlog.prepareIngestion(backlogDb(30),{person_id:'person-a',run_id:GUARD_RUN,source_ids:[guardSource],parallel_workers:2});
 assert.equal(fetched.length,1);
 const db=backlogDb(30);
 await assert.rejects(()=>backlog.prepareIngestion(db,{person_id:'person-a',run_id:GUARD_RUN,source_ids:[guardSource],parallel_workers:9}),/invalid_parallel_workers/);
 assert.ok(!db.queries.some(q=>q.includes('company_job_source')),'an invalid allowance fetches nothing');
 // The tool schema exposes the bounded argument.
 const args={person_id:'person-a',request_id:'r',run_id:GUARD_RUN,source_ids:[guardSource]};
 assert.equal(validate('ingest_ats_sources',{...args,parallel_workers:8},owner),true);
 for(const bad of [0,9,1.5,'2'])assert.throws(()=>validate('ingest_ats_sources',{...args,parallel_workers:bad},owner),/invalid_parallel_workers/);
});
test('completion still requires every ingested candidate to be evaluated',()=>{
 assert.throws(()=>backlog.requireIngestionComplete({unattempted_source_ids:[],assignment_missing:false,totals:{candidate_count:40,pending_review_count:3}},40),/ingested_candidates_not_evaluated/);
});

// #122: durable identity through ingestion. A fake transaction plays the
// canonical store so repeat and changed fetches can be checked end to end.
const identity=await import(join(folder,'ats-ingestion.mjs'));
const NURO={id:'00000000-0000-4000-8000-0000000000a1',company_id:'00000000-0000-4000-8000-0000000000b1',canonical_name:'Nuro',provider_key:'greenhouse'};
const nuroJob=(id,extra={})=>({external_job_id:id,title:`Engineer ${id}`,location:'Mountain View, CA',url:`https://nuro.ai/careersitem?gh_jid=${id}`,description:`Role ${id}`,content_hash:`hash-${id}`,source_posted_at:'2026-10-01T00:00:00.000Z',raw_payload:{},...extra});

test('reviewed ATS postings reopen only for material changes',()=>{
 const prior={id:'job-1',external_job_id:'1',title:'Platform Engineer',location:'Remote — US',description:'<p>Build &amp; ship reliable systems.</p>',salary_min:150000,salary_max:190000,salary_currency:'USD',status:'recommended',description_snapshot:{_ats_content_hash:'old',_ats_material_hash:'material-v1',_ats_material_description_hash:'description-v1',_ats_employment_type:'Full Time',_ats_pending_review:false}};
 const cosmetic={...nuroJob('1'),title:' platform engineer ',location:'REMOTE — US',description:' BUILD & ship   reliable systems. ',salary_min:150000,salary_max:190000,salary_currency:'usd',employment_type:'full time',content_hash:'provider-byte-change'};
 assert.equal(identity.normalizeMaterialText('&lt;p&gt;Hello&nbsp;WORLD&lt;/p&gt;'),'hello world');
 assert.equal(identity.classifyMaterialPosting(cosmetic,prior),'known_unchanged','HTML, entities, whitespace and case do not reopen review');
 assert.equal(identity.classifyMaterialPosting({...cosmetic,title:'Senior Platform Engineer'},prior),'changed');
 assert.equal(identity.classifyMaterialPosting({...cosmetic,salary_min:160000},prior),'changed');
 assert.equal(identity.classifyMaterialPosting({...cosmetic,salary_min:null,salary_max:undefined,salary_currency:''},prior),'known_unchanged','a feed that omits salary keeps the stored salary and does not reopen review');
 assert.equal(identity.classifyMaterialPosting({...cosmetic,description:'Design embedded perception models and vehicle controls.'},prior),'changed');
 assert.equal(identity.classifyMaterialPosting(cosmetic,{...prior,status:'shadow_candidate',description_snapshot:{...prior.description_snapshot,_ats_pending_review:true}}),'changed','never-reviewed postings retain byte-sensitive behavior');
});
test('legacy reviewed rows get a conservative material-hash backfill pass',()=>{
 const prior={title:'Platform Engineer',location:'Remote',description:'Old provider boilerplate',salary_min:150000,salary_max:190000,salary_currency:'USD',status:'recommended',description_snapshot:{_ats_content_hash:'old',_ats_pending_review:false}};
 const current={...nuroJob('legacy'),title:'Platform Engineer',location:'Remote',description:'Completely refreshed description',salary_min:150000,salary_max:190000,salary_currency:'USD',content_hash:'new'};
 assert.equal(identity.classifyMaterialPosting(current,prior),'known_unchanged');
 assert.equal(identity.classifyMaterialPosting({...current,location:'San Francisco, CA'},prior),'changed');
});
function canonicalStore(rows=[]) {
 const ops={inserted:0,updated:0,queries:[]};
 const tx=async(strings,...values)=>{const q=strings.join('?');ops.queries.push(q);
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];
  if(q.includes('career.compute_job_identity_key')){
   const page=values[2];
   return page.map((x,input_index)=>({input_index,identity_key:`external|${NURO.id}|${x.external_job_id}`,prior:rows.find(r=>r.external_job_id===x.external_job_id)||null}));
  }
  if(q.includes('insert into career.job_posting')){const batch=values[values.length-1];ops.inserted+=batch.length;for(const x of batch)rows.push({id:`job-${x.external_job_id}`,external_job_id:x.external_job_id,title:x.title,location:x.location,description:x.description,url:x.url,status:'shadow_candidate',source_posted_at:x.source_posted_at,description_snapshot:{_ats_content_hash:x.content_hash,_ats_pending_review:true}});return batch.map(x=>({id:`job-${x.external_job_id}`}));}
  if(q.includes('update career.job_posting')){ops.updated+=values[values.length-2].length;return [];}
  if(q.includes('update career.company_job_source'))return [];
  if(q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;return {tx,ops,rows};
}
const RUN={person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001'};
test('distinct Nuro postings become distinct canonical jobs, and a repeat fetch inserts zero duplicates',async()=>{
 const store=canonicalStore();
 const first=await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('7793005'),nuroJob('7793999')]}]);
 assert.equal(first.source_results[0].new,2);assert.equal(store.ops.inserted,2);
 assert.deepEqual(store.rows.map(r=>r.url),['https://nuro.ai/careersitem?gh_jid=7793005','https://nuro.ai/careersitem?gh_jid=7793999']);
 // Saved but not yet reviewed: still pending, never re-inserted.
 const again=await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('7793005'),nuroJob('7793999')]}]);
 assert.equal(store.ops.inserted,2);assert.equal(again.source_results[0].new,0);assert.equal(again.source_results[0].pending,2);
 // After review the same observation is known and unchanged.
 for(const r of store.rows){r.status='recommended';r.description_snapshot._ats_pending_review=false;}
 const reviewed=await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('7793005'),nuroJob('7793999')]}]);
 assert.equal(store.ops.inserted,2);assert.equal(reviewed.source_results[0].known_unchanged,2);assert.deepEqual(reviewed.source_results[0].candidate_ids,[]);
});
test('materially changed and reposted postings update their canonical job and re-enter review',async()=>{
 const store=canonicalStore([
  {id:'job-1',external_job_id:'1',title:'Engineer 1',location:'Mountain View, CA',description:'Role 1',status:'recommended',source_posted_at:'2026-10-01T00:00:00.000Z',description_snapshot:{_ats_content_hash:'hash-1',_ats_material_hash:'material-1',_ats_material_description_hash:'description-1',_ats_pending_review:false}},
  {id:'job-2',external_job_id:'2',title:'Engineer 2',location:'Mountain View, CA',description:'Role 2',status:'recommended',source_posted_at:'2026-10-01T00:00:00.000Z',description_snapshot:{_ats_content_hash:'hash-2',_ats_material_hash:'material-2',_ats_material_description_hash:'description-2',_ats_pending_review:false}}
 ]);
 const result=await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[
  nuroJob('1',{description:'Role 1, now remote',content_hash:'hash-1b'}),
  nuroJob('2',{source_posted_at:'2026-10-05T00:00:00.000Z'})
 ]}]);
 const r=result.source_results[0];
 assert.equal(store.ops.inserted,0);assert.equal(store.ops.updated,2);assert.equal(r.changed,2);assert.deepEqual(r.candidate_ids.sort(),['job-1','job-2']);
});
// A store whose update mirrors the SQL for the columns republish detection reads:
// source_posted_at keeps the first value (coalesce) and the snapshot is merged.
function republishStore(rows) {
 const tx=async(strings,...values)=>{const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];
  if(q.includes('career.compute_job_identity_key')){const page=values[2];return page.map((x,input_index)=>({input_index,identity_key:`external|${NURO.id}|${x.external_job_id}`,prior:structuredClone(rows.find(r=>r.external_job_id===x.external_job_id)||null)}));}
  if(q.includes('update career.job_posting j set last_seen_at=now()')){
   for(const x of values[values.length-2]){const r=rows.find(r=>r.id===x.id);
    const published=x.source_posted_at??r.description_snapshot._ats_source_published_at??null;
    r.description_snapshot={...r.description_snapshot,_ats_content_hash:x.content_hash,_ats_pending_review:x.pending,_ats_source_published_at:published};
    r.source_posted_at=r.source_posted_at??x.source_posted_at;r.repost_suspected=!!r.repost_suspected||x.republished;}
   return [];}
  if(q.includes('update career.company_job_source')||q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;return {tx,rows};
}
const reviewedRow=(id,extra={})=>({id:`job-${id}`,external_job_id:id,title:`Engineer ${id}`,location:'Mountain View, CA',description:`Role ${id}`,status:'shadow_candidate',source_posted_at:'2026-10-01T00:00:00.000Z',...extra,
 description_snapshot:{_ats_content_hash:`hash-${id}`,_ats_material_hash:`material-${id}`,_ats_material_description_hash:`description-${id}`,_ats_pending_review:false,_ats_reviewed_at:'2026-10-02T00:00:00.000Z',...extra.description_snapshot}});
const markReviewed=rows=>{for(const r of rows){r.description_snapshot._ats_pending_review=false;r.description_snapshot._ats_reviewed_at='2026-10-06T00:00:00.000Z';}};
test('a republished posting re-enters review once, not on every later run',async()=>{
 const store=republishStore([reviewedRow('1')]);
 const fetch=()=>identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('1',{source_posted_at:'2026-10-05T00:00:00.000Z'})]}]);
 const first=(await fetch()).source_results[0];
 assert.deepEqual([first.changed,first.candidate_ids],[1,['job-1']],'the republication itself reopens review');
 assert.equal(store.rows[0].source_posted_at,'2026-10-01T00:00:00.000Z','the original publication date is kept');
 markReviewed(store.rows);
 const second=(await fetch()).source_results[0];
 assert.deepEqual([second.changed,second.known_unchanged,second.candidate_ids],[0,1,[]],'the same publication, already reviewed, stays reviewed');
 // A later republication reopens it again.
 markReviewed(store.rows);
 const later=(await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('1',{source_posted_at:'2026-10-09T00:00:00.000Z'})]}])).source_results[0];
 assert.equal(later.changed,1);
});
test('a legacy row reviewed after its republication is not reopened again',async()=>{
 // Written before the publication marker existed: only the first source_posted_at, re-reviewed since.
 const reviewedAfter=reviewedRow('2',{repost_suspected:true,description_snapshot:{_ats_reviewed_at:'2026-10-06T00:00:00.000Z'}});
 const reviewedBefore=reviewedRow('3');
 const store=republishStore([reviewedAfter,reviewedBefore]);
 const r=(await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('2',{source_posted_at:'2026-10-05T00:00:00.000Z'}),nuroJob('3',{source_posted_at:'2026-10-05T00:00:00.000Z'})]}])).source_results[0];
 assert.deepEqual([r.known_unchanged,r.changed,r.candidate_ids],[1,1,['job-3']],'only the row whose last review predates the publication reopens');
 assert.deepEqual(store.rows.map(x=>x.description_snapshot._ats_source_published_at),['2026-10-05T00:00:00.000Z','2026-10-05T00:00:00.000Z'],'both now record the publication they were compared with');
});
test('republication helper: compares with the last recorded publication, never across a missing date',()=>{
 const prior=(snap,posted='2026-10-01T00:00:00.000Z')=>({source_posted_at:posted,description_snapshot:{_ats_pending_review:false,...snap}});
 const job=posted=>({source_posted_at:posted});
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),prior({})),true,'legacy row with no review time');
 assert.equal(identity.republishedSincePrior(job('2026-10-02T00:00:00Z'),prior({})),false,'within a day');
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),prior({_ats_source_published_at:'2026-10-05T00:00:00Z'})),false);
 assert.equal(identity.republishedSincePrior(job('2026-10-07T00:00:00Z'),prior({_ats_source_published_at:'2026-10-05T00:00:00Z'})),true);
 assert.equal(identity.republishedSincePrior(job(null),prior({})),false);
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),prior({},null)),false,'no prior date: nothing to compare');
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),prior({_ats_reviewed_at:'2026-10-06T00:00:00Z'})),false,'legacy row reviewed after it');
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),prior({_ats_reviewed_at:'2026-10-06T00:00:00Z',_ats_pending_review:true})),true,'a pending row is not covered by an older review');
 assert.equal(identity.republishedSincePrior(job('2026-10-05T00:00:00Z'),null),false);
});
test('distinct provider IDs sharing one URL fail the source closed instead of dropping a posting',async()=>{
 const store=canonicalStore();
 const result=await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[
  nuroJob('1',{url:'https://nuro.ai/careers'}),nuroJob('2',{url:'https://nuro.ai/careers/'})
 ]}]);
 const r=result.source_results[0];
 assert.equal(r.result_status,'failed');assert.equal(r.error,'ats_identity_collision_shared_url');
 assert.deepEqual(r.identity_conflicts,[{url:'https://nuro.ai/careers',external_job_ids:['1','2']}]);
 assert.equal(store.ops.inserted,0);assert.ok(!store.ops.queries.some(q=>q.includes('compute_job_identity_key')),'no identity matching or writes for a conflicted source');
 assert.deepEqual(identity.sharedUrlIdentityConflicts([nuroJob('1'),nuroJob('2')]),[]);
});
test('the canonical matcher prefers provider-ID matches over a URL fallback',async()=>{
 const store=canonicalStore();
 await identity.persistIngestion(store.tx,RUN,[{source:NURO,context:{},result_status:'succeeded',jobs:[nuroJob('1')]}]);
 const q=store.ops.queries.find(x=>x.includes('compute_job_identity_key'));
 const order=q.slice(q.indexOf('order by (j.status=\'invalid\'),case'));
 assert.ok(order.length>0,'a retired duplicate twin sorts after every live match');
 assert.match(q,/career\.ats_url_job_key\(j\.url\)=career\.ats_url_job_key\(i\.x->>'url'\)/,'provider job id from the URL matches across URL forms');
 assert.ok(order.indexOf('j.job_identity_key=i.identity_key then 0')<order.indexOf("j.external_job_id=i.x->>'external_job_id' then 1"));
 assert.ok(order.indexOf("then 1")<order.indexOf("then 2") && order.indexOf("then 2")<order.indexOf("else 3"));
});
test('a screening upsert that omits location keeps the stored ATS location (#125)',()=>{
 const control=readFileSync(new URL('./control.ts',import.meta.url),'utf8');
 assert.equal((control.match(/location = coalesce\(excluded\.location, career\.job_posting\.location\)/g)||[]).length,2);
 assert.doesNotMatch(control,/location = excluded\.location,/);
});

// #122 recovery: dry-run planning is a read; apply/rollback are owner writes
// that need the reviewed plan hash. Database behaviour is covered by
// neon/validation/identity_recovery_regression.sql.
const recovery=await import(join(folder,'service.mjs'));
test('identity recovery tools: plan is a read, apply and rollback are owner-only writes',()=>{
 const names=recovery.tools.map(t=>t.name);
 for(const n of ['plan_identity_recovery','apply_identity_recovery','rollback_identity_recovery'])assert.ok(names.includes(n),n);
 const viewer={role:'viewer',person_ids:['person-a']};
 assert.equal(recovery.validate('plan_identity_recovery',{person_id:'person-a',job_source_id:'00000000-0000-4000-8000-000000000001'},viewer),false);
 assert.throws(()=>recovery.validate('apply_identity_recovery',{person_id:'person-a',request_id:'r',job_source_id:'s',expected_plan_hash:'h'},viewer),/owner_access_required/);
 assert.throws(()=>recovery.validate('apply_identity_recovery',{person_id:'person-a',request_id:'r',job_source_id:'s'},owner),/required_expected_plan_hash/);
 assert.throws(()=>recovery.validate('rollback_identity_recovery',{person_id:'person-a',request_id:'r'},owner),/required_batch_id/);
 assert.throws(()=>recovery.validate('apply_identity_recovery',{person_id:'person-b',request_id:'r',job_source_id:'s',expected_plan_hash:'h'},owner),/person_not_authorized/);
 assert.equal(recovery.validate('apply_identity_recovery',{person_id:'person-a',request_id:'r',job_source_id:'s',expected_plan_hash:'h'},owner),true);
});
test('a changed recovery plan is a nonretryable conflict, not a generic database error',()=>{
 assert.throws(()=>recovery.mapRecoveryError({code:'P0001',message:'identity_recovery_plan_changed: expected a, current b'}),e=>e.status===409&&e.message==='identity_recovery_plan_changed');
 assert.equal(toolFailure(Object.assign(new Error('identity_recovery_plan_changed'),{status:409})).retryable,false);
 assert.throws(()=>recovery.mapRecoveryError({code:'P0001',message:'identity_recovery_source_not_found'}),e=>e.status===404);
 const other={code:'08006',message:'connection lost'};
 assert.throws(()=>recovery.mapRecoveryError(other),e=>e===other);
});
test('advertised read limits are the enforced limits (#1274)',()=>{
 for(const t of tools.filter(t=>t.annotations.readOnlyHint)){
  const max=t.inputSchema.properties.limit.maximum;
  assert.equal(max,200,t.name);
  assert.equal(validate(t.name,{person_id:'person-a',limit:max,...(t.name==='plan_identity_recovery'?{job_source_id:'x'}:{})},owner),false,t.name);
  assert.throws(()=>validate(t.name,{person_id:'person-a',limit:max+1},owner),/invalid_limit/,t.name);
 }
});
test('get_jobs exposes person-scoped lookup filters and get_run_ingestion a pending-only page (#1274)',()=>{
 const jobs=tools.find(t=>t.name==='get_jobs').inputSchema.properties;
 for(const k of ['company','url','external_job_id','job_source_id'])assert.equal(jobs[k].type,'string',k);
 assert.equal(jobs.pending_review.type,'boolean');
 assert.equal(tools.find(t=>t.name==='get_run_ingestion').inputSchema.properties.pending_only.type,'boolean');
 assert.equal(validate('get_jobs',{person_id:'person-a',company:'Acme',url:'https://a.example/j/1',external_job_id:'1',job_source_id:'00000000-0000-0000-0000-000000000001',pending_review:true},owner),false);
 assert.throws(()=>validate('get_jobs',{person_id:'person-a',pending_review:'true'},owner),/invalid_pending_review/);
 assert.throws(()=>validate('get_run_ingestion',{person_id:'person-a',run_id:'r',pending_only:1},owner),/invalid_pending_only/);
 assert.throws(()=>validate('get_jobs',{person_id:'person-b',company:'Acme'},owner),/person_not_authorized/);
});
test('get_jobs URL filter uses the ingestion matcher normalization so its index applies (#1274)',()=>{
 const norm=col=>`lower(regexp_replace(split_part(trim(${col}),'#',1),'/+$',''))`;
 assert.ok(serviceSource.includes(`${norm('j.url')}=${norm('${url}::text')}`));
 assert.ok(readFileSync(new URL('./ats-ingestion.ts',import.meta.url),'utf8').includes(norm('j.url')));
 // pending_only rows use the run membership review_candidates_batch accepts.
 assert.match(serviceSource,/j\.description_snapshot->>'_ats_ingest_run_id'=\$\{a\.run_id\} and j\.description_snapshot->>'_ats_pending_review'='true'/);
});

// Large boards (ats_ingest_slice_v1): one source persisted across bounded calls.
// A fake store plays both the pre-fetch reads and the writer transaction, keeps
// receipts like career.mcp_operation, and a stubbed Greenhouse board stands in
// for the provider.
const sliced=await import(join(folder,'ats-ingestion.mjs'));
const SLICE_RUN='30000000-0000-4000-8000-000000000001';
const BIG='00000000-0000-4000-8000-0000000000c1';
function sliceHarness(ids) {
 const state={board:ids.map(String),fetches:0,failNext:false,failDetail:null,closeOnDetail:new Set(),requests:[],receipts:[],methods:[],rows:new Map(),matchPages:[],inserts:[],updates:[],sourceVerified:0};
 const db=async(strings,...values)=>{const q=strings.join('?');
  const pre=precheckFake(q,values,state.receipts,id=>state.rows.get(id)?.description_snapshot._ats_pending_review===true);if(pre)return pre;
  if(q.includes('select person_id,status,summary from career.search_run'))return [{person_id:'person-a',status:'running',summary:frozen([BIG])}];
  if(q.includes('select id,person_id,started_at,summary from career.search_run'))return [{id:SLICE_RUN,person_id:'person-a',started_at:'2026-10-06T00:00:00Z',summary:frozen([BIG])}];
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running'}];
  if(q.includes('from career.mcp_operation'))return state.receipts.filter(r=>r.person_id===values[0]&&r.result.run_id===values[1]);
  if(q.includes('pending_review_count'))return [{pending_review_count:values[1].filter(id=>state.rows.get(id)?.description_snapshot._ats_pending_review===true).length}];
  if(q.includes('from career.job_search_profile'))return [{version:1}];
  if(q.includes('from career.search_strategy'))return [{version:1,config:{}}];
  if(q.includes('from career.company_job_source s join career.company c'))return [{id:BIG,company_id:'c-big',canonical_name:'Big Employer',provider_key:'greenhouse',tenant_key:'big',retrieval_mode:'public_api'}];
  if(q.includes('career.compute_job_identity_key')){const page=values[2];state.matchPages.push(page);return page.map((x,input_index)=>({input_index,identity_key:`external|${BIG}|${x.external_job_id}`,prior:[...state.rows.values()].find(r=>r.external_job_id===x.external_job_id)||null}));}
  if(q.includes('insert into career.job_posting')){const batch=values[values.length-1];state.inserts.push(...batch);for(const x of batch)state.rows.set(`job-${x.external_job_id}`,{id:`job-${x.external_job_id}`,external_job_id:x.external_job_id,title:x.title,location:x.location,description:x.description,url:x.url,status:'shadow_candidate',description_snapshot:{...x.snapshot}});return batch.map(x=>({id:`job-${x.external_job_id}`}));}
  if(q.includes('update career.job_posting')){state.updates.push(...values[values.length-2]);return [];}
  if(q.includes('update career.company_job_source')){state.sourceVerified++;return [];}
  if(q.includes('select id::text from career.search_run_method'))return state.methods.length?[{id:'method'}]:[];
  if(q.includes('update career.search_run_method')){state.methods.push({candidates_seen:values[0],new_jobs:values[1],error_count:values[3],details:values[4]});return [{id:'method'}];}
  if(q.includes('insert into career.search_run_method')){state.methods.push({candidates_seen:values[3],new_jobs:values[4],error_count:values[6],details:values[7]});return [{id:'method'}];}
  throw new Error('unexpected query '+q);
 };db.json=x=>x;
 // Greenhouse serves a listing (bodies only with content=true) and one posting
 // per detail URL, whose payload equals that posting's content=true entry.
 const posting=(id,content)=>({id,title:`Role ${id}`,location:{name:'Remote'},absolute_url:`https://boards.greenhouse.io/big/jobs/${id}`,...(content?{content:`<p>Role ${id} details</p>`}:{})});
 const reply=(status,body)=>({ok:status===200,status,json:async()=>body});
 const transport=async url=>{state.fetches++;state.requests.push(url);if(state.failNext){state.failNext=false;return reply(503,{});}
  const u=new URL(url), m=u.pathname.match(/^\/v1\/boards\/big\/jobs(?:\/([^/]+))?$/);
  assert.ok(u.origin==='https://boards-api.greenhouse.io' && m);
  if(m[1]){
   const id=decodeURIComponent(m[1]);
   if(state.failDetail===id){state.failDetail=null;return reply(500,{});}
   return state.board.includes(id)&&!state.closeOnDetail.has(id)?reply(200,posting(id,true)):reply(404,{status:404,error:'Job not found'});
  }
  return reply(200,{jobs:state.board.map(id=>posting(id,u.searchParams.get('content')==='true'))});
 };
 // One logical tool call: pre-fetch checks, retrieval, writer transaction, receipt.
 const call=async(args={})=>{
  const a={person_id:'person-a',run_id:SLICE_RUN,source_ids:[BIG],...args};
  const realFetch=globalThis.fetch;globalThis.fetch=transport;
  let fetched;try{fetched=await sliced.prepareIngestion(db,a);}finally{globalThis.fetch=realFetch;}
  const result=await sliced.persistIngestion(db,a,fetched);
  state.receipts.push({person_id:'person-a',result});
  return result;
 };
 const read=()=>sliced.readIngestion(db,{person_id:'person-a',run_id:SLICE_RUN},false);
 return {state,db,call,read};
}
test('slice arguments require one source, a bounded size, and a nonempty cursor',()=>{
 const base={source_ids:[BIG]};
 assert.equal(sliced.assertSliceArgs(base),null,'omitted slice arguments keep whole-board ingestion');
 assert.deepEqual(sliced.assertSliceArgs({...base,source_slice_size:300}),{size:300,cursor:null});
 assert.throws(()=>sliced.assertSliceArgs({source_ids:[BIG,guardSource],source_slice_size:300}),/source_slice_requires_single_source/);
 assert.throws(()=>sliced.assertSliceArgs({...base,source_cursor:'5'}),/source_slice_size_required/);
 for(const size of [0,1001,2.5])assert.throws(()=>sliced.assertSliceArgs({...base,source_slice_size:size}),/invalid_source_slice_size/);
 assert.throws(()=>sliced.assertSliceArgs({...base,source_slice_size:300,source_cursor:'  '}),/invalid_source_cursor/);
 const args={person_id:'person-a',request_id:'r',run_id:SLICE_RUN,source_ids:[BIG]};
 assert.equal(validate('ingest_ats_sources',{...args,source_slice_size:300,source_cursor:'abc'},owner),true);
 assert.throws(()=>validate('ingest_ats_sources',{...args,source_slice_size:1001},owner),/invalid_source_slice_size/);
 assert.throws(()=>validate('ingest_ats_sources',{...args,source_slice_size:'300'},owner),/invalid_source_slice_size/);
 assert.throws(()=>validate('ingest_ats_sources',{...args,source_offset:0},owner),/unknown_argument_source_offset/);
});
test('board slices follow external-ID order and resume after the cursor',()=>{
 const board=['9','3','7','1','5'].map(external_job_id=>({external_job_id}));
 const first=sliced.sliceBoard(board,{size:2,cursor:null});
 assert.deepEqual(first.jobs.map(j=>j.external_job_id),['1','3']);
 assert.equal(first.complete,false);assert.equal(first.next_cursor,'3');assert.equal(first.board_postings_observed,5);assert.equal(first.remaining_after_slice,3);
 // Posting 1 closes before the next call: a keyset cursor still resumes at 5.
 const second=sliced.sliceBoard(board.filter(j=>j.external_job_id!=='1'),{size:2,cursor:'3'});
 assert.deepEqual(second.jobs.map(j=>j.external_job_id),['5','7']);
 const last=sliced.sliceBoard(board,{size:2,cursor:'7'});
 assert.deepEqual(last.jobs.map(j=>j.external_job_id),['9']);assert.equal(last.complete,true);assert.equal(last.next_cursor,null);
 assert.equal(sliced.sliceBoard(board,{size:2,cursor:'9'}).complete,true);
});
test('a large board is persisted across slices and counts as attempted only after its final slice',async()=>{
 const h=sliceHarness(['g','c','e','a','f','b','d']);
 const one=await h.call({source_slice_size:3});
 assert.equal(one.complete,false);assert.equal(one.next_cursor,'c');assert.equal(one.slice_contract,'ats_ingest_slice_v1');
 assert.deepEqual(one.source_results,[]);assert.equal(one.source_slices.length,1);
 assert.deepEqual(one.source_slices[0].candidate_ids,['job-a','job-b','job-c']);
 assert.equal(h.state.methods.length,0,'a non-final slice records no search_run_method row, so SQL coverage keeps the source unaccounted');
 assert.equal(h.state.sourceVerified,0);
 let r=await h.read();
 assert.deepEqual(r.unattempted_source_ids,[BIG]);assert.equal(r.totals.attempted,0);assert.equal(r.totals.in_progress,1);
 assert.equal(r.in_progress_sources[0].next_cursor,'c');assert.equal(r.in_progress_sources[0].postings_persisted,3);
 assert.equal(r.totals.candidate_count,3);assert.equal(r.totals.pending_review_count,3,'slice candidates are reviewable and count toward the backlog guard');
 assert.throws(()=>sliced.requireIngestionComplete(r,3),/ats_source_slice_chain_open/);
 const two=await h.call({source_slice_size:3,source_cursor:'c'});
 assert.equal(two.complete,false);assert.equal(two.next_cursor,'f');assert.equal(h.state.methods.length,0);
 const three=await h.call({source_slice_size:3,source_cursor:'f'});
 assert.equal(three.complete,true);assert.equal(three.next_cursor,null);assert.deepEqual(three.source_slices,[]);
 const final=three.source_results[0];
 assert.equal(final.result_status,'succeeded');assert.equal(final.new,7);assert.equal(final.live_postings_observed,7);
 assert.deepEqual(final.candidate_ids.sort(),['a','b','c','d','e','f','g'].map(x=>`job-${x}`));
 assert.equal(final.slice.slices_recorded,3);assert.equal(final.slice.complete,true);
 assert.equal(h.state.methods.length,1);assert.equal(h.state.methods[0].candidates_seen,7);assert.equal(h.state.methods[0].new_jobs,7);
 assert.equal(h.state.sourceVerified,1);assert.equal(h.state.inserts.length,7);
 r=await h.read();
 assert.equal(r.totals.attempted,1);assert.equal(r.totals.succeeded,1);assert.deepEqual(r.unattempted_source_ids,[]);assert.deepEqual(r.in_progress_sources,[]);
 assert.equal(r.totals.new,7);assert.equal(r.totals.candidate_count,7);
 for(const row of h.state.rows.values())row.description_snapshot._ats_pending_review=false;
 sliced.requireIngestionComplete(await h.read(),7);
});
test('a stale or unknown cursor is refused before retrieval',async()=>{
 const h=sliceHarness(['1','2','3','4','5']);
 await h.call({source_slice_size:2});
 await h.call({source_slice_size:2,source_cursor:'2'});
 const before=h.state.fetches;
 await assert.rejects(()=>h.call({source_slice_size:2,source_cursor:'2'}),e=>e.status===409&&e.message==='source_slice_cursor_mismatch'&&e.details.expected_next_cursor==='4');
 await assert.rejects(()=>h.call({source_slice_size:2,source_cursor:'zzz'}),/source_slice_cursor_mismatch/);
 assert.equal(h.state.fetches,before,'a refused slice fetches nothing');
 // The writer transaction re-checks the chain, so a concurrent duplicate slice cannot commit.
 const fetched=[{source:{id:BIG,company_id:'c-big',canonical_name:'Big Employer',provider_key:'greenhouse'},context:{},result_status:'succeeded',jobs:[],slice:{cursor:'2',slice_size:2,next_cursor:null,complete:true}}];
 await assert.rejects(()=>sliced.persistIngestion(h.db,{person_id:'person-a',run_id:SLICE_RUN},fetched),/source_slice_cursor_mismatch/);
 const done=await h.call({source_slice_size:2,source_cursor:'4'});
 assert.equal(done.complete,true);assert.equal(done.source_results[0].new,5);
 // A closed chain cannot be continued; omitting the cursor starts a fresh pass.
 await assert.rejects(()=>h.call({source_slice_size:2,source_cursor:'4'}),/source_slice_cursor_mismatch/);
});
test('continuation slices obey the review backlog guard without deadlocking',async()=>{
 const h=sliceHarness(Array.from({length:60},(_,i)=>String(1000+i)));
 const first=await h.call({source_slice_size:30});
 assert.equal(first.complete,false);
 const before=h.state.fetches;
 await assert.rejects(()=>h.call({source_slice_size:30,source_cursor:first.next_cursor}),e=>e.message==='review_backlog_blocks_ingestion'&&e.details.pending_review_count===30);
 assert.equal(h.state.fetches,before);
 // The blocking candidates are this run's candidate set, so screening can drain them.
 const r=await h.read();assert.equal(r.totals.candidate_count,30);
 let reviewed=0;for(const row of h.state.rows.values())if(reviewed++<10)row.description_snapshot._ats_pending_review=false;
 const second=await h.call({source_slice_size:30,source_cursor:first.next_cursor});
 assert.equal(second.complete,true);assert.equal(second.source_results[0].new,60);
});
test('a failed slice records unknown coverage and the chain resumes from the same cursor',async()=>{
 const h=sliceHarness(['1','2','3','4','5']);
 const first=await h.call({source_slice_size:2});
 h.state.failNext=true;
 const failed=await h.call({source_slice_size:2,source_cursor:first.next_cursor});
 assert.equal(failed.complete,false);assert.equal(failed.next_cursor,'2');assert.equal(failed.retry_same_cursor,true);
 const s=failed.source_results[0];
 assert.equal(s.result_status,'failed');assert.equal(s.error,'ats_http_503');assert.deepEqual(s.candidate_ids,['job-1','job-2'],'earlier slices stay in the candidate set');
 assert.equal(h.state.methods.at(-1).error_count,1);
 let r=await h.read();
 assert.equal(r.totals.failed,1);assert.equal(r.in_progress_sources[0].next_cursor,'2');assert.equal(r.totals.candidate_count,2);
 const resumed=await h.call({source_slice_size:2,source_cursor:'2'});
 assert.equal(resumed.complete,false);
 const done=await h.call({source_slice_size:2,source_cursor:resumed.next_cursor});
 assert.equal(done.complete,true);assert.equal(done.source_results[0].new,5);
 r=await h.read();assert.equal(r.totals.succeeded,1);assert.equal(r.totals.failed,0);assert.equal(h.state.methods.at(-1).error_count,0);
});
test('a board that fits one slice completes in one call; omitted slice arguments keep the original receipt',async()=>{
 const h=sliceHarness(['1','2','3']);
 const one=await h.call({source_slice_size:500});
 assert.equal(one.complete,true);assert.equal(one.source_results[0].new,3);assert.equal(one.source_results[0].slice.slices_recorded,1);
 const whole=sliceHarness(['1','2','3']);
 const result=await whole.call();
 // Receipt contract v2 (#1313) adds prefilter fields; whole-board calls still carry no slice keys.
 assert.deepEqual(Object.keys(result).sort(),['ingestion_contract','prefilter','prefilter_ledger_rows_written','receipt_contract','run_id','source_results']);
 assert.equal(result.ingestion_contract,'ats_ingest_v1');assert.equal(result.receipt_contract,'ats_ingest_receipt_v2');
 assert.deepEqual(result.prefilter,{gate_version:'prefilter_freshness_v1',active:false,reason:'policy_not_frozen'});
 assert.equal(result.source_results[0].new,3);assert.equal('slice' in result.source_results[0],false);
 assert.equal(whole.state.methods.length,1);
});
test('identity matching ships only identity fields and raw payloads are stored once',async()=>{
 const h=sliceHarness(['1','2']);
 await h.call();
 for(const page of h.state.matchPages)for(const x of page)assert.deepEqual(Object.keys(x).sort(),['external_job_id','location','title','url']);
 for(const x of h.state.inserts){assert.equal('raw_payload' in x,false);assert.ok(x.snapshot.raw_payload.absolute_url);assert.ok(x.description);}
 for(const row of h.state.rows.values())row.description_snapshot._ats_pending_review=false;
 h.state.board.push('3');
 const again=await h.call();
 assert.equal(again.source_results[0].new,1);assert.equal(again.source_results[0].known_unchanged,2);
 assert.ok(h.state.updates.length===2&&h.state.updates.every(x=>!('raw_payload' in x)&&x.description));
});

// #1270: a slice's cost tracks the slice, not the board. Sliced Greenhouse calls
// read the bodiless listing and fetch only their own postings in full.
const listingRequests=urls=>urls.filter(u=>new URL(u).pathname==='/v1/boards/big/jobs');
const detailIds=urls=>urls.map(u=>new URL(u).pathname.match(/\/jobs\/([^/]+)$/)?.[1]).filter(Boolean);
test('sliced calls read the listing without bodies and fetch only the slice in full',async()=>{
 const h=sliceHarness(['g','c','e','a','f','b','d']);
 const one=await h.call({source_slice_size:3});
 assert.deepEqual(listingRequests(h.state.requests).map(u=>new URL(u).searchParams.get('content')),[null],'one bodiless listing read');
 assert.deepEqual(detailIds(h.state.requests).sort(),['a','b','c'],'bodies only for the slice');
 assert.equal(one.source_slices[0].slice.board_postings_observed,7);
 for(const x of h.state.inserts){assert.equal(x.description,`Role ${x.external_job_id} details`);assert.ok(x.snapshot.raw_payload.content);}
 h.state.requests.length=0;
 await h.call({source_slice_size:3,source_cursor:one.next_cursor});
 assert.equal(listingRequests(h.state.requests).length,1);assert.deepEqual(detailIds(h.state.requests).sort(),['d','e','f'],'a continuation never refetches earlier postings');
 // Whole-board ingestion is unchanged: one content=true request, no detail calls.
 const whole=sliceHarness(['1','2']);await whole.call();
 assert.deepEqual(whole.state.requests.map(u=>new URL(u).searchParams.get('content')),['true']);
});
test('sliced and whole-board ingestion persist the same posting identically',async()=>{
 const sliceRun=sliceHarness(['1','2','3']);await sliceRun.call({source_slice_size:2});await sliceRun.call({source_slice_size:2,source_cursor:'2'});
 const wholeRun=sliceHarness(['1','2','3']);await wholeRun.call();
 // These fields feed the content hash, so switching modes cannot reclassify an unchanged posting.
 const fields=h=>Object.fromEntries(h.state.inserts.map(({snapshot,...x})=>[x.external_job_id,{...x,raw_payload:snapshot.raw_payload}]));
 assert.deepEqual(fields(sliceRun),fields(wholeRun));
});
test('a board that changes between slices continues from the keyset cursor',async()=>{
 const h=sliceHarness(['a','b','c','d','e','f','g']);
 const one=await h.call({source_slice_size:3});
 assert.equal(one.next_cursor,'c');
 // Between calls: b (already persisted) and e (not yet reached) close; h opens.
 h.state.board=['a','c','d','f','g','h'];
 const two=await h.call({source_slice_size:3,source_cursor:'c'});
 assert.deepEqual(two.source_slices[0].candidate_ids,['job-d','job-f','job-g']);
 assert.equal(two.source_slices[0].slice.board_postings_observed,6);
 const three=await h.call({source_slice_size:3,source_cursor:two.next_cursor});
 assert.equal(three.complete,true);
 const final=three.source_results[0];
 assert.equal(final.new,7,'every posting seen open during the chain is persisted exactly once');
 assert.deepEqual(final.candidate_ids.sort(),['a','b','c','d','f','g','h'].map(x=>`job-${x}`));
 assert.equal(final.slice.board_postings_observed,6,'the final slice reports the board as it last saw it');
 assert.equal(h.state.inserts.length,7);
});
test('a posting that closes between listing and detail is reported, not persisted',async()=>{
 const h=sliceHarness(['a','b','c','d']);
 h.state.closeOnDetail.add('b');
 const one=await h.call({source_slice_size:3});
 assert.equal(one.next_cursor,'c','the cursor follows the listing, so the chain does not stall or skip');
 assert.deepEqual(one.source_slices[0].slice.closed_before_detail,['b']);
 assert.deepEqual(one.source_slices[0].candidate_ids,['job-a','job-c']);assert.equal(one.source_slices[0].live_postings_observed,2);
 const done=await h.call({source_slice_size:3,source_cursor:'c'});
 assert.equal(done.complete,true);assert.equal(done.source_results[0].new,3);
});
test('a failed detail fetch fails the slice and the chain resumes from the same cursor',async()=>{
 const h=sliceHarness(['1','2','3','4','5']);
 const first=await h.call({source_slice_size:2});
 h.state.failDetail='4';
 const failed=await h.call({source_slice_size:2,source_cursor:first.next_cursor});
 assert.equal(failed.source_results[0].result_status,'failed');assert.equal(failed.source_results[0].error,'ats_http_500');
 assert.equal(failed.next_cursor,'2');assert.equal(failed.retry_same_cursor,true);
 assert.equal(h.state.inserts.length,2,'nothing from the failed slice is persisted');
 const resumed=await h.call({source_slice_size:2,source_cursor:'2'});
 assert.deepEqual(resumed.source_slices[0].candidate_ids,['job-3','job-4']);
 const done=await h.call({source_slice_size:2,source_cursor:resumed.next_cursor});
 assert.equal(done.complete,true);assert.equal(done.source_results[0].new,5);assert.equal(h.state.inserts.length,5);
 const r=await h.read();assert.equal(r.totals.succeeded,1);assert.equal(r.totals.failed,0);
});


test('low-confidence ATS dates do not backfill existing canonical rows (#1271)',()=>{
 const ingestion=readFileSync(new URL('./ats-ingestion.ts',import.meta.url),'utf8');
 assert.match(ingestion,/source_posted_at=case when x->>'source_posted_at_confidence'='low' then j\.source_posted_at/);
 assert.match(ingestion,/posted_at=case when x->>'source_posted_at_confidence'='low' then j\.posted_at/);
});

// #1314: listing-first whole-board retrieval and the unchanged-listing skip.
// The same modules, with a real SHA-256, against a fake store that plays the
// pre-read, the matcher and the writes the way their SQL does.
const lfFolder=join(tmpdir(),'applygo-mcp-unit-listing-first');mkdirSync(lfFolder,{recursive:true});
for(const name of ['control','catalog','completion','errors','ats-ingestion'])writeFileSync(join(lfFolder,`${name}.mjs`),readFileSync(join(folder,`${name}.mjs`),'utf8'));
writeFileSync(join(lfFolder,'ats-fetch.mjs'),readFileSync(new URL('./ats-fetch.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'agency-feeds.mjs'),readFileSync(new URL('./agency-feeds.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'hr-suite-boards.mjs'),readFileSync(new URL('./hr-suite-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'icims-boards.mjs'),readFileSync(new URL('./icims-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'successfactors-boards.mjs'),readFileSync(new URL('./successfactors-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'hosted-boards.mjs'),readFileSync(new URL('./hosted-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(lfFolder,'small-employer-boards.mjs'),readFileSync(new URL('./small-employer-boards.mjs',import.meta.url),'utf8'));
writeFileSync(join(lfFolder,'listing-prefilter.mjs'),readFileSync(new URL('./listing-prefilter.mjs',import.meta.url),'utf8'));
writeFileSync(join(lfFolder,'source-country.mjs'),readFileSync(new URL('./source-country.mjs',import.meta.url),'utf8'));
writeFileSync(join(lfFolder,'salary.mjs'),readFileSync(new URL('./salary.mjs',import.meta.url),'utf8'));
writeFileSync(join(lfFolder,'location-terms.mjs'),readFileSync(new URL('./location-terms.mjs',import.meta.url),'utf8'));
writeFileSync(join(lfFolder,'db.mjs'),`import {createHash} from 'node:crypto';export const backend=()=>'test';export const sql=()=>{throw new Error('unexpected database call')};export const hash=async t=>createHash('sha256').update(t).digest('hex');export const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})};`);
const lf=await import(join(lfFolder,'ats-ingestion.mjs'));
const {createHash:sha}=await import('node:crypto');
const LF_RUN='40000000-0000-4000-8000-000000000001', LF_SOURCE='00000000-0000-4000-8000-0000000000d1';
function listingHarness(ids) {
 const day=86400000;
 const posting=id=>({id:Number(id),title:`Role ${id}`,location:{name:'Remote'},absolute_url:`https://boards.greenhouse.io/steady/jobs/${id}`,first_published:'2026-09-01T00:00:00Z',updated_at:'2026-09-02T00:00:00Z',content:`<p>Role ${id} builds reliable systems for customers.</p>`});
 const state={prereads:[],policy:null,gateOn:false,ledger:[],board:ids.map(posting),down:false,calls:{listing:0,board:0,detail:[]},rows:new Map(),receipts:[],queries:[],matcherCalls:0,updates:[],inserts:[],bumps:[],clock:Date.parse('2026-10-12T00:00:00Z'),beforePersist:null};
 const contentHashOf=(r,employment)=>sha('sha256').update(JSON.stringify([r.title,r.location,r.description,null,null,null,employment])).digest('hex');
 const flags=r=>({applied:!!r.applied,excluded:!!r.excluded});
 const db=async(strings,...values)=>{const q=strings.join('?');state.queries.push(q);
  if(q.includes('select person_id,status,summary from career.search_run'))return [{person_id:'person-a',status:'running',summary:{...frozen([LF_SOURCE]),...(state.policy?{prefilter_policy:state.policy}:{})}}];
  if(q.includes('select started_at from career.search_run'))return [{started_at:'2026-10-06T00:00:00Z'}];
  if(q.includes('select id,person_id,started_at,summary from career.search_run'))return [{id:LF_RUN,person_id:'person-a',started_at:'2026-10-06T00:00:00Z',summary:frozen([LF_SOURCE])}];
  if(q.includes('select status from career.search_run'))return [{status:'running'}];
  if(q.includes("summary->'prefilter_policy' as prefilter_policy from career.search_run"))return [{status:'running',started_at:'2026-10-06T00:00:00Z',prefilter_policy:state.policy,listing_prefilter:state.listing??null,listing_profile_version:1}];
  if(q.includes('select version,freshness_days,source_policy from career.job_search_profile'))return [{version:1,freshness_days:7,source_policy:{prefilter_freshness:state.gateOn,...(state.listing?{listing_prefilter:state.listing}:{})}}];
  if(q.includes('search_prefilter_decision d on d.person_id') && q.includes('d.gate_version=')){
   // knownListingRejections: ledger rows of the listing gate at the same listing version and fingerprint.
   const [input,person,source,,,gv,fp]=values;
   return input.flatMap(x=>{const hashes=[...new Set(state.ledger.filter(d=>d.person_id===person&&d.job_source_id===source&&d.external_job_id===x.external_job_id&&d.job_identity_key===`external|${source}|${x.external_job_id}`&&d.evidence.listing_version_hash===x.listing_version_hash&&d.gate_version===gv&&d.policy_fingerprint===fp).map(d=>d.content_hash))];return hashes.length?[{external_job_id:x.external_job_id,content_hashes:hashes}]:[];});
  }
  if(q.includes('search_prefilter_decision d on d.person_id')){
   // knownGatedPostings: ledger rows at the same listing version and policy.
   const [input,person,source,,,fp]=values;
   return input.flatMap(x=>{const hashes=[...new Set(state.ledger.filter(d=>d.person_id===person&&d.job_source_id===source&&d.external_job_id===x.external_job_id&&d.job_identity_key===`external|${source}|${x.external_job_id}`&&d.evidence.listing_version_hash===x.listing_version_hash&&Date.parse(d.evidence.source_posted_at)===Date.parse(x.source_posted_at)&&d.policy_fingerprint===fp).map(d=>d.content_hash))];return hashes.length?[{external_job_id:x.external_job_id,content_hashes:hashes}]:[];});
  }
  if(q.includes('select reason_code,count(*)::int as n from career.search_prefilter_decision')){const n=state.ledger.filter(d=>d.run_id===values[0]).length;return n?[{reason_code:'freshness_cap_exceeded_v1',n}]:[];}
  if(q.includes('select run_id::text,external_job_id,job_identity_key,content_hash,gate_version,policy_fingerprint')){const [person,source,exts,gv,fp,run]=values;
   return state.ledger.filter(d=>d.person_id===person&&d.job_source_id===source&&exts.includes(d.external_job_id)&&((d.gate_version===gv&&d.policy_fingerprint===fp)||d.run_id===run)).map(d=>({run_id:d.run_id,external_job_id:d.external_job_id,job_identity_key:d.job_identity_key,content_hash:d.content_hash,gate_version:d.gate_version,policy_fingerprint:d.policy_fingerprint}));}
  if(q.includes('select run_id::text,external_job_id,job_identity_key,content_hash')){const [person,source,exts,fp,run]=values;
   return state.ledger.filter(d=>d.person_id===person&&d.job_source_id===source&&exts.includes(d.external_job_id)&&(d.policy_fingerprint===fp||d.run_id===run)).map(d=>({run_id:d.run_id,external_job_id:d.external_job_id,job_identity_key:d.job_identity_key,content_hash:d.content_hash,source_posted_at:d.evidence.source_posted_at}));}
  if(q.includes('insert into career.ats_job_snapshot')){const batch=values[4];return batch.map(x=>({id:`snap-${x.external_job_id}`,external_job_id:x.external_job_id}));}
  if(q.includes('insert into career.search_prefilter_decision')){const rows=values[8];const fp=values[6];
   for(const x of rows)state.ledger.push({run_id:LF_RUN,person_id:'person-a',job_source_id:LF_SOURCE,external_job_id:x.external_job_id,job_identity_key:x.identity_key,content_hash:x.content_hash,evidence:x.evidence,policy_fingerprint:fp,gate_version:values[7],reason_code:x.reason_code});
   return rows.map((x,i)=>({id:`decision-${state.ledger.length}-${i}`}));}
  const pre=precheckFake(q,values,state.receipts,id=>state.rows.get(id)?.description_snapshot._ats_pending_review===true);if(pre)return pre;
  if(q.includes('distinct on (sr->>')){
   if(state.failReceipts)throw Object.assign(new Error('canceling statement due to statement timeout'),{code:'57014'});
   const [person,secs,sourceIds]=values, latest=new Map();
   for(const op of state.receipts){if(op.person_id!==person||state.clock-op.created_at>=secs*1000)continue;
    for(const entry of [...(op.result.source_results||[]),...(op.result.source_slices||[])])if(sourceIds.includes(entry.source_id)&&!(latest.get(entry.source_id)?.created_at>op.created_at))latest.set(entry.source_id,{created_at:op.created_at,entry});}
   return [...latest.entries()].map(([source_id,{created_at,entry}])=>{const at=entry.listing_fetch?.mode==='full_refresh'?created_at:entry.listing_fetch?.full_refresh_at?Date.parse(entry.listing_fetch.full_refresh_at):null;
    return {source_id,entry,full_refresh_at:at==null?null:new Date(at),full_refresh_age_s:at==null?null:(state.clock-at)/1000};});
  }
  if(q.includes('from career.mcp_operation'))return state.receipts.filter(r=>r.person_id===values[0]&&r.result.run_id===values[1]);
  if(q.includes('pending_review_count'))return [{pending_review_count:values[1].filter(id=>state.rows.get(id)?.description_snapshot._ats_pending_review===true).length}];
  if(q.includes('from career.job_search_profile'))return [{version:1,freshness_days:7,source_policy:{prefilter_freshness:state.gateOn,...(state.listing?{listing_prefilter:state.listing}:{})}}];
  if(q.includes('from career.search_strategy'))return [{version:1,config:{}}];
  if(q.includes('from career.company_job_source s join career.company c'))return [{id:LF_SOURCE,company_id:'c-steady',canonical_name:'Steady',provider_key:'greenhouse',tenant_key:'steady',retrieval_mode:'public_api',query_defaults:{},api_endpoint_override:null}];
  if(q.includes("'_ats_content_hash'=encode(sha256")){
   // storedPostings: the persistence matcher's first arm plus the hash check.
   if(state.failPreread)throw Object.assign(new Error('connection terminated'),{code:'08006'});
   const [input,person,source]=values;state.prereads.push(q);
   return input.flatMap(x=>{const r=[...state.rows.values()].find(r=>r.person_id===person&&r.job_source_id===source&&r.external_job_id===x.external_job_id&&r.job_identity_key===`external|${source}|${x.external_job_id}`&&r.title===x.title&&(r.location??null)===(x.location??null)&&r.url===x.url);
    if(!r)return [];const s=r.description_snapshot;
    return [{id:r.id,external_job_id:r.external_job_id,title:r.title,location:r.location,url:r.url,status:r.status,ats_source_updated_at:s._ats_source_updated_at??null,material_version:s._ats_material_version??null,source_posted_at:r.source_posted_at,posted_at:r.posted_at,salary_min:null,salary_max:null,salary_currency:null,
     content_hash:s._ats_content_hash??null,pending_review:s._ats_pending_review,material_hash:s._ats_material_hash??null,recorded_employment_type:s._ats_employment_type,posted_at_confidence:s._ats_source_posted_at_confidence??null,source_published_at:s._ats_source_published_at??null,reviewed_at:s._ats_reviewed_at??null,
     snapshot_complete:'_ats_material_hash' in s&&'_ats_material_description_hash' in s&&'_ats_employment_type' in s,consistent:s._ats_content_hash===contentHashOf(r,x.employment_type),...flags(r)}];});
  }
  if(q.includes('career.compute_job_identity_key')){state.matcherCalls++;const page=values[2];
   return page.map((x,input_index)=>{const key=`external|${LF_SOURCE}|${x.external_job_id}`, r=[...state.rows.values()].find(r=>r.job_identity_key===key);return {input_index,identity_key:key,prior:r?{...structuredClone(r),...flags(r)}:null};});}
  if(q.includes('insert into career.job_posting')){const batch=values[values.length-1];state.inserts.push(...batch);
   for(const x of batch)state.rows.set(`job-${x.external_job_id}`,{id:`job-${x.external_job_id}`,person_id:'person-a',job_source_id:LF_SOURCE,external_job_id:x.external_job_id,job_identity_key:x.identity_key,title:x.title,location:x.location,url:x.url,description:x.description,status:'shadow_candidate',repost_suspected:false,source_posted_at:x.source_posted_at,posted_at:x.source_posted_at,source_updated_at:x.source_updated_at,last_seen_at:state.clock,description_snapshot:structuredClone(x.snapshot)});
   return batch.map(x=>({id:`job-${x.external_job_id}`}));}
  if(q.includes('title=j.title,location=j.location,repost_suspected=j.repost_suspected')){const [run,person,ids]=values;state.bumps.push(ids);
   for(const id of ids){const r=state.rows.get(id);assert.equal(r.person_id,person);r.last_seen_at=state.clock;r.description_snapshot={...r.description_snapshot,_ats_ingest_run_id:run};}return [];}
  if(q.includes('update career.job_posting j set last_seen_at=now()')){const batch=values[values.length-2],run=values.find(v=>v===LF_RUN);state.updates.push(...batch);
   // Mirrors the SQL update column by column.
   for(const x of batch){const r=state.rows.get(x.id), keep=x.classification==='excluded', low=x.source_posted_at_confidence==='low';
    Object.assign(r,{last_seen_at:state.clock,title:keep?r.title:x.title,location:keep?r.location:x.location,description:keep?r.description:x.description,
     description_snapshot:{...r.description_snapshot,_ats_content_hash:x.content_hash,_ats_source_updated_at:x.source_updated_at??null,_ats_material_version:lf.MATERIAL_HASH_VERSION,_ats_material_hash:x.material_hash,_ats_material_description_hash:x.material_description_hash,_ats_employment_type:x.employment_type??null,_ats_source_published_at:x.source_posted_at??r.description_snapshot._ats_source_published_at??null,_ats_pending_review:x.pending,_ats_ingest_run_id:run,_ats_source_posted_at_confidence:low?(r.description_snapshot._ats_source_posted_at_confidence??'unknown'):(x.source_posted_at_confidence??'unknown')},
     source_posted_at:low?r.source_posted_at:(r.source_posted_at??x.source_posted_at),posted_at:low?r.posted_at:(r.posted_at??x.source_posted_at),source_updated_at:x.source_updated_at??r.source_updated_at,repost_suspected:!!r.repost_suspected||x.republished});}
   return [];}
  if(q.includes('update career.company_job_source'))return [];
  if(q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };db.json=x=>x;db.savepoint=fn=>fn(db);
 const reply=(status,body)=>({ok:status===200,status,json:async()=>structuredClone(body)});
 const transport=async url=>{const u=new URL(url), m=u.pathname.match(/^\/v1\/boards\/steady\/jobs(?:\/([^/]+))?$/);assert.ok(m);
  if(state.down)return reply(503,{});
  if(m[1]){state.calls.detail.push(m[1]);const p=state.board.find(j=>String(j.id)===m[1]);if(p&&state.detailMismatch)return reply(200,{...p,absolute_url:'https://elsewhere.test/'+p.id});return p?reply(200,p):reply(404,{});}
  if(u.searchParams.get('content')==='true'){state.calls.board++;return reply(200,{jobs:state.board});}
  state.calls.listing++;if(state.listingDown)return reply(502,{});return reply(200,{jobs:state.board.map(({content,...l})=>l)});};
 let seq=0;
 const call=async()=>{
  const a={person_id:'person-a',run_id:LF_RUN,source_ids:[LF_SOURCE],request_id:`lf-${++seq}`};
  const before={...state.calls,detail:[...state.calls.detail]}, matcher=state.matcherCalls, updates=state.updates.length;
  const realFetch=globalThis.fetch;globalThis.fetch=transport;
  let fetched;try{fetched=await lf.prepareIngestion(db,a);}finally{globalThis.fetch=realFetch;}
  if(state.beforePersist){state.beforePersist();state.beforePersist=null;}
  const result=await lf.persistIngestion(db,a,fetched);
  state.receipts.push({person_id:'person-a',created_at:state.clock,result});
  state.clock+=day;
  return {result,entry:result.source_results[0],calls:{listing:state.calls.listing-before.listing,board:state.calls.board-before.board,detail:state.calls.detail.slice(before.detail.length)},matcher:state.matcherCalls-matcher,updates:state.updates.length-updates};
 };
 // Screening: every saved candidate reviewed, as review_candidates_batch would leave it.
 const review=()=>{for(const r of state.rows.values())if(r.description_snapshot._ats_pending_review===true){r.description_snapshot={...r.description_snapshot,_ats_pending_review:false};r.status='shadow_candidate';}};
 // Canonical state minus the two observation fields every pass advances.
 const canonical=()=>[...state.rows.values()].map(({last_seen_at,description_snapshot:{_ats_ingest_run_id,...s},...r})=>({...r,description_snapshot:s})).sort((x,y)=>x.id<y.id?-1:1);
 return {state,call,review,canonical,posting,clone:()=>{const c=listingHarness([]);c.state.board=structuredClone(state.board);c.state.rows=structuredClone(state.rows);c.state.receipts=[];c.state.clock=state.clock;c.state.policy=state.policy;c.state.gateOn=state.gateOn;c.state.listing=state.listing;c.state.ledger=structuredClone(state.ledger);return c;}};
}
const counts=e=>({observed:e.live_postings_observed,new:e.new,changed:e.changed,pending:e.pending,known_unchanged:e.known_unchanged,excluded:e.excluded,candidates:[...e.candidate_ids].sort()});
test('listing-first: a new board is one content=true read; an unchanged reviewed board then skips with identical outcome',async()=>{
 const h=listingHarness(['11','12','13','14']);
 const first=await h.call();
 assert.deepEqual(first.calls,{listing:0,board:1,detail:[]});
 assert.equal(first.entry.listing_fetch.mode,'full_refresh');assert.equal(first.entry.listing_fetch.reason,'no_recent_receipt');assert.equal(first.entry.new,4);
 h.review();h.state.rows.get('job-12').excluded=true;
 // Reference: today's path (a content=true pass) on an identical copy of the store.
 const ref=h.clone(), refPass=await ref.call();
 assert.equal(refPass.entry.listing_fetch.mode,'full_refresh');assert.deepEqual(refPass.calls,{listing:0,board:1,detail:[]});
 const seen=Object.fromEntries([...h.state.rows.values()].map(r=>[r.id,r.last_seen_at]));
 const skip=await h.call();
 assert.deepEqual(skip.calls,{listing:1,board:0,detail:[]},'one listing call, no detail or board call');
 assert.equal(skip.entry.unchanged_listing_skip,true);assert.equal(skip.entry.listing_fetch.mode,'unchanged_listing_skip');
 assert.equal(skip.matcher,0,'no per-posting identity matching');assert.equal(skip.updates,0,'no per-posting persistence');
 assert.deepEqual(counts(skip.entry),counts(refPass.entry));assert.deepEqual(counts(skip.entry),{observed:4,new:0,changed:0,pending:0,known_unchanged:3,excluded:1,candidates:[]});
 assert.deepEqual(h.canonical(),ref.canonical(),'canonical rows equal those of a content=true pass');
 for(const r of h.state.rows.values()){assert.ok(r.last_seen_at>seen[r.id],'still observed');assert.equal(r.description_snapshot._ats_ingest_run_id,LF_RUN);}
 assert.equal(skip.entry.result_status,'succeeded');
});
test('listing-first: details only for new or updated postings, persisted exactly as a content=true pass',async()=>{
 const h=listingHarness(['21','22','23','25','26','27','28']);
 await h.call();h.review();
 // 22 is edited (new update time and body), 24 is new; 21 and 23 are untouched.
 h.state.board[1]={...h.state.board[1],updated_at:'2026-10-10T00:00:00Z',content:'<p>Completely different responsibilities: sales territory planning.</p>'};
 h.state.board.push(h.posting('24'));
 const ref=h.clone(), refPass=await ref.call();
 // The reference store has no receipts, so it is a content=true pass.
 assert.equal(refPass.entry.listing_fetch.mode,'full_refresh');
 const pass=await h.call();
 assert.equal(pass.entry.listing_fetch.mode,'listing_first');
 assert.deepEqual(pass.calls,{listing:1,board:0,detail:['22','24']});
 assert.equal(pass.entry.listing_fetch.rebuilt_postings,6);assert.equal(pass.entry.listing_fetch.requests.detail,2);
 assert.deepEqual(counts(pass.entry),counts(refPass.entry));
 assert.deepEqual(h.canonical(),ref.canonical());
 assert.equal(h.state.rows.get('job-22').description_snapshot._ats_pending_review,true,'the edited posting reopens review');
 assert.equal(h.state.rows.get('job-21').description,'<p>Role 21 builds reliable systems for customers.</p>'.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim(),'a rebuilt posting keeps its stored body');
});
test('listing-first: a changed title, location or removed posting forces a full pass and closed postings stay unobserved',async()=>{
 for(const edit of [b=>{b[0].title='Role 31 (Staff)';},b=>{b[0].location={name:'Berlin'};},b=>{b.pop();}]){
  const h=listingHarness(['31','32','33']);
  await h.call();h.review();
  edit(h.state.board);
  const removedSeen=h.state.rows.get('job-33').last_seen_at;
  const ref=h.clone(), refPass=await ref.call();
  const pass=await h.call();
  assert.notEqual(pass.entry.listing_fetch.mode,'unchanged_listing_skip');assert.equal(pass.entry.unchanged_listing_skip,undefined);
  assert.ok(pass.matcher>0,'per-posting persistence runs');
  assert.deepEqual(counts(pass.entry),counts(refPass.entry));assert.deepEqual(h.canonical(),ref.canonical());
  if(h.state.board.length===2)assert.equal(h.state.rows.get('job-33').last_seen_at,removedSeen,'a posting missing from the listing is not observed');
  else assert.ok(pass.calls.detail.length<=1);
 }
});
test('listing-first: a row without the recorded publication date gets one per-posting update, then skips',async()=>{
 const h=listingHarness(['46','47']);
 await h.call();h.review();
 // As written before ingestion recorded _ats_source_published_at.
 for(const r of h.state.rows.values()){const {_ats_source_published_at,...rest}=r.description_snapshot;r.description_snapshot=rest;}
 const backfill=await h.call();
 assert.notEqual(backfill.entry.listing_fetch.mode,'unchanged_listing_skip');assert.deepEqual([backfill.entry.known_unchanged,backfill.entry.changed],[2,0],'not a republication: nothing re-enters review');
 assert.deepEqual([...h.state.rows.values()].map(r=>r.description_snapshot._ats_source_published_at),['2026-09-01T00:00:00.000Z','2026-09-01T00:00:00.000Z']);
 const skip=await h.call();
 assert.equal(skip.entry.listing_fetch.mode,'unchanged_listing_skip');
});
test('listing-first: pending reviews and republished postings never skip',async()=>{
 const h=listingHarness(['41','42']);
 await h.call();
 // Nothing reviewed yet: both stay pending candidates of this run, as today.
 const pending=await h.call();
 assert.equal(pending.entry.listing_fetch.mode,'listing_first');assert.deepEqual(pending.calls.detail,[]);
 assert.equal(pending.entry.pending,2);assert.equal(pending.entry.candidate_ids.length,2);
 h.review();
 h.state.board[0].first_published='2026-10-05T00:00:00Z';h.state.board[0].updated_at='2026-10-05T00:00:00Z';
 const ref=h.clone(), refPass=await ref.call(), pass=await h.call();
 assert.equal(pass.entry.changed,1);assert.deepEqual(counts(pass.entry),counts(refPass.entry));assert.deepEqual(h.canonical(),ref.canonical());
});
test('listing-first: failed or sliced previous attempts, config changes and the 7-day window force a content=true read',async()=>{
 const h=listingHarness(['51','52']);
 await h.call();h.review();
 h.state.down=true;const failed=await h.call();h.state.down=false;
 assert.equal(failed.entry.result_status,'failed');
 const after=await h.call();
 assert.equal(after.entry.listing_fetch.mode,'full_refresh');assert.equal(after.entry.listing_fetch.reason,'previous_attempt_failed');assert.deepEqual(after.calls,{listing:0,board:1,detail:[]});
 // Skips carry the time of the last content=true read forward; the window counts from it.
 const s1=await h.call();assert.equal(s1.entry.listing_fetch.mode,'unchanged_listing_skip');
 assert.equal(s1.entry.listing_fetch.full_refresh_at,new Date(h.state.receipts.at(-2).created_at).toISOString());
 for(let i=0;i<4;i++)assert.equal((await h.call()).entry.listing_fetch.mode,'unchanged_listing_skip');
 const s6=await h.call();assert.equal(s6.entry.listing_fetch.mode,'unchanged_listing_skip','six days after the content=true read');
 const s7=await h.call();assert.equal(s7.entry.listing_fetch.mode,'full_refresh');assert.equal(s7.entry.listing_fetch.reason,'refresh_window_elapsed');assert.deepEqual(s7.calls,{listing:0,board:1,detail:[]});
 assert.equal((await h.call()).entry.listing_fetch.mode,'unchanged_listing_skip','the window restarts at the new content=true read');
 // Pure decision table.
 const ok={entry:{result_status:'succeeded',listing_fetch:{contract:lf.LISTING_FETCH_CONTRACT,mode:'listing_first',listing_fingerprint:'fp',config_fingerprint:'cfg',full_refresh_at:'2026-10-01T00:00:00Z'}},full_refresh_at:'2026-10-01T00:00:00Z',full_refresh_age_s:3600};
 assert.equal(lf.listingFetchMode(ok,'cfg').mode,'listing_first');
 assert.equal(lf.listingFetchMode(null,'cfg').reason,'no_recent_receipt');
 assert.equal(lf.listingFetchMode({...ok,entry:{...ok.entry,result_status:'failed'}},'cfg').reason,'previous_attempt_failed');
 assert.equal(lf.listingFetchMode({...ok,entry:{...ok.entry,slice:{complete:false}}},'cfg').reason,'previous_attempt_sliced');
 assert.equal(lf.listingFetchMode({...ok,entry:{result_status:'succeeded'}},'cfg').reason,'no_listing_baseline','receipts from before this change');
 assert.equal(lf.listingFetchMode(ok,'other').reason,'source_config_changed');
 assert.equal(lf.listingFetchMode({...ok,full_refresh_age_s:7*86400},'cfg').reason,'refresh_window_elapsed');
 assert.equal(lf.listingFetchMode({...ok,full_refresh_age_s:null},'cfg').reason,'refresh_window_elapsed');
});
test('listing-first: a row changed after the pre-read is caught under the writer lock',async()=>{
 // A worker edits a rebuilt posting's stored body between retrieval and commit: nothing is written.
 const h=listingHarness(['61','62']);
 await h.call();
 const edited=h.state.board[1];edited.updated_at='2026-10-11T00:00:00Z';edited.content='<p>New body</p>';
 h.state.beforePersist=()=>{h.state.rows.get('job-61').description='edited elsewhere';};
 const updates=h.state.updates.length;
 await assert.rejects(h.call(),e=>e.message==='ats_listing_reuse_stale'&&e.status===503);
 assert.equal(h.state.updates.length,updates);assert.equal(lf.unchangedPostingOutcome({reused_job_id:'x'},null),null);
 // A pass recorded between retrieval and commit of a skip: the skip is re-classified under the lock.
 const k=listingHarness(['71','72']);
 await k.call();k.review();
 k.state.beforePersist=()=>{k.state.rows.get('job-71').excluded=true;};
 const ref=k.clone();ref.state.rows.get('job-71').excluded=true;const refPass=await ref.call();
 const pass=await k.call();
 assert.equal(pass.entry.unchanged_listing_skip,true,'still a no-op, now counted as excluded');
 assert.deepEqual(counts(pass.entry),counts(refPass.entry));assert.equal(pass.entry.excluded,1);assert.deepEqual(k.canonical(),ref.canonical());
 // A review reopened between retrieval and commit: no longer a no-op, so it runs per posting.
 const m=listingHarness(['81','82']);
 await m.call();m.review();
 const reopen=h=>{const r=h.state.rows.get('job-81');r.description_snapshot={...r.description_snapshot,_ats_pending_review:true};};
 m.state.beforePersist=()=>reopen(m);
 const mref=m.clone();reopen(mref);const mrefPass=await mref.call();
 const rejected=await m.call();
 assert.equal(rejected.entry.unchanged_listing_skip,undefined);assert.equal(rejected.entry.listing_fetch.skip_rejected_at_commit,true);assert.equal(rejected.entry.listing_fetch.mode,'listing_first');
 assert.deepEqual(rejected.calls,{listing:1,board:0,detail:[]});assert.ok(rejected.matcher>0);
 assert.deepEqual(counts(rejected.entry),counts(mrefPass.entry));assert.equal(rejected.entry.pending,1);assert.deepEqual(m.canonical(),mref.canonical());
});

test('listing-first: reuse trusts only the update time recorded with the hash, not the column other tools write',async()=>{
 const h=listingHarness(['91','92','93','94','95','96','97','98']);
 await h.call();h.review();
 // The provider edits 91; a worker's upsert_job_posting then copies the new update time into the column, keeping the old body and hash.
 h.state.board[0]={...h.state.board[0],updated_at:'2026-10-11T00:00:00Z',content:'<p>Now a field sales role with quota.</p>'};
 h.state.rows.get('job-91').source_updated_at='2026-10-11T00:00:00.000Z';
 // 92 predates this contract: no update time recorded with its hash.
 const legacy=h.state.rows.get('job-92');delete legacy.description_snapshot._ats_source_updated_at;
 const ref=h.clone(),refPass=await ref.call(),pass=await h.call();
 assert.equal(pass.entry.listing_fetch.mode,'listing_first');assert.deepEqual(pass.calls.detail,['91','92']);
 assert.deepEqual(counts(pass.entry),counts(refPass.entry));assert.equal(pass.entry.changed,1);assert.deepEqual(h.canonical(),ref.canonical());
 assert.equal(h.state.rows.get('job-92').description_snapshot._ats_source_updated_at,'2026-09-02T00:00:00.000Z','the next write records it');
});
test('listing-first: uncertain paths fall back to the content=true read instead of failing the source',async()=>{
 const cases={
  receipt_lookup:{arm:s=>{s.failReceipts=true;},reason:'no_recent_receipt',calls:{listing:0,board:1,detail:[]}},
  listing_http:{arm:s=>{s.listingDown=true;},reason:'listing_first_error',error:'ats_http_502',calls:{listing:1,board:1,detail:[]}},
  pre_read:{arm:s=>{s.failPreread=true;},reason:'listing_first_error',error:'listing_first_failed',calls:{listing:1,board:1,detail:[]}},
  detail_identity:{arm:s=>{s.detailMismatch=true;s.board[0]={...s.board[0],updated_at:'2026-10-11T00:00:00Z'};},reason:'listing_first_error',error:'ats_detail_identity_mismatch',calls:{listing:1,board:1,detail:['101']}},
 };
 for(const [name,c] of Object.entries(cases)) {
  const h=listingHarness(['101','102','103','104']);
  await h.call();h.review();
  c.arm(h.state);
  const ref=h.clone();ref.state.board=structuredClone(h.state.board);const refPass=await ref.call();
  const pass=await h.call();
  assert.equal(pass.entry.result_status,'succeeded',name);assert.equal(pass.entry.listing_fetch.mode,'full_refresh',name);assert.equal(pass.entry.listing_fetch.reason,c.reason,name);
  if(c.error)assert.equal(pass.entry.listing_fetch.listing_first_error,c.error,name);
  assert.deepEqual(pass.calls,c.calls,name);
  assert.deepEqual(counts(pass.entry),counts(refPass.entry),name);assert.deepEqual(h.canonical(),ref.canonical(),name);
 }
 // The content=true read itself failing is still unknown coverage, as today.
 const d=listingHarness(['111','112']);await d.call();d.state.down=true;
 const failed=await d.call();assert.equal(failed.entry.result_status,'failed');assert.equal(failed.entry.error,'ats_http_503');
});
test('listing-first: the skip reads no description; rows hashed by an older normalizer are rehashed per posting instead',async()=>{
 const h=listingHarness(['121','122']);
 await h.call();h.review();
 const skip=await h.call();
 assert.equal(skip.entry.unchanged_listing_skip,true);assert.equal(skip.matcher,0);
 // The description only feeds sha256() inside SQL; no output column carries it.
 const outputs=q=>q.slice(0,q.indexOf('from jsonb_array_elements')).replace(/to_json\(j\.description\)/g,'').replace(/j\.description_snapshot/g,'');
 assert.ok(h.state.prereads.length>=2&&h.state.prereads.every(q=>!/\bj\.description\b|\bas description\b/.test(outputs(q))),'no pre-read or skip re-check returns a description');
 // Hashes written by an older material normalizer: not a no-op, so today's per-posting update rewrites them.
 for(const r of h.state.rows.values())r.description_snapshot={...r.description_snapshot,_ats_material_hash:'old-material',_ats_material_description_hash:'old-description',_ats_material_version:0};
 const ref=h.clone(),refPass=await ref.call(),pass=await h.call();
 assert.equal(pass.entry.unchanged_listing_skip,undefined);assert.equal(pass.entry.listing_fetch.mode,'listing_first');assert.ok(pass.matcher>0);assert.deepEqual(pass.calls.detail,[]);
 assert.deepEqual(counts(pass.entry),counts(refPass.entry));assert.deepEqual(h.canonical(),ref.canonical());
 assert.notEqual(h.state.rows.get('job-121').description_snapshot._ats_material_hash,'old-material');assert.equal(h.state.rows.get('job-121').description_snapshot._ats_material_version,lf.MATERIAL_HASH_VERSION);
 assert.equal((await h.call()).entry.unchanged_listing_skip,true,'the rehashed rows skip again');
});

// Pre-persistence freshness gate (#1313). Policy fingerprints need a real hash,
// so this section loads its own copy of the ingestion module.
const prefilterFolder=join(tmpdir(),'applygo-mcp-prefilter');mkdirSync(prefilterFolder,{recursive:true});
for(const name of ['ats-ingestion','control']) {
 const source=readFileSync(new URL(`./${name}.ts`,import.meta.url),'utf8').replaceAll("'./db.ts'","'./db.mjs'").replaceAll("'./control.ts'","'./control.mjs'");
 writeFileSync(join(prefilterFolder,`${name}.mjs`),ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText);
}
writeFileSync(join(prefilterFolder,'ats-fetch.mjs'),readFileSync(new URL('./ats-fetch.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'agency-feeds.mjs'),readFileSync(new URL('./agency-feeds.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'hr-suite-boards.mjs'),readFileSync(new URL('./hr-suite-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'icims-boards.mjs'),readFileSync(new URL('./icims-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'successfactors-boards.mjs'),readFileSync(new URL('./successfactors-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'hosted-boards.mjs'),readFileSync(new URL('./hosted-boards.mjs',import.meta.url),'utf8'));writeFileSync(join(prefilterFolder,'small-employer-boards.mjs'),readFileSync(new URL('./small-employer-boards.mjs',import.meta.url),'utf8'));
writeFileSync(join(prefilterFolder,'listing-prefilter.mjs'),readFileSync(new URL('./listing-prefilter.mjs',import.meta.url),'utf8'));
writeFileSync(join(prefilterFolder,'source-country.mjs'),readFileSync(new URL('./source-country.mjs',import.meta.url),'utf8'));
writeFileSync(join(prefilterFolder,'salary.mjs'),readFileSync(new URL('./salary.mjs',import.meta.url),'utf8'));
writeFileSync(join(prefilterFolder,'location-terms.mjs'),readFileSync(new URL('./location-terms.mjs',import.meta.url),'utf8'));
writeFileSync(join(prefilterFolder,'db.mjs'),`import {createHash} from 'node:crypto';export const sql=()=>{throw new Error('unexpected database call')};export const hash=async t=>createHash('sha256').update(t).digest('hex');export const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})};`);
const pf=await import(join(prefilterFolder,'ats-ingestion.mjs'));
const DAY=86400000, CLOCK=Date.parse('2026-10-12T00:00:00.000Z');
const frozenPolicy=async(profile,person='person-a')=>{
 const fields=pf.prefilterPolicyFields(person,profile);
 const {createHash}=await import('node:crypto');
 return {contract:'prefilter_policy_v1',...fields,profile_version:profile.version,policy_fingerprint:createHash('sha256').update(JSON.stringify([fields.gate_version,fields.person_id,fields.enabled,fields.freshness_days])).digest('hex'),frozen_at:new Date(CLOCK).toISOString()};
};
const ON={version:3,freshness_days:7,source_policy:{prefilter_freshness:true}};
test('freshness verdict: only a high-confidence date strictly past the cap is stale',()=>{
 const gate={clock_ms:CLOCK,freshness_days:7};
 const at=ms=>new Date(CLOCK-ms).toISOString();
 assert.equal(pf.freshnessVerdict({source_posted_at:at(7*DAY),source_posted_at_confidence:'high'},gate),'fresh','exactly the cap');
 assert.equal(pf.freshnessVerdict({source_posted_at:at(7*DAY+1),source_posted_at_confidence:'high'},gate),'stale','one millisecond past');
 assert.equal(pf.freshnessVerdict({source_posted_at:at(-DAY),source_posted_at_confidence:'high'},gate),'fresh','after the frozen clock');
 assert.equal(pf.freshnessVerdict({source_posted_at:at(90*DAY),source_posted_at_confidence:'low'},gate),'unknown','low confidence');
 for(const conf of ['unknown',undefined,'HIGH'])assert.equal(pf.freshnessVerdict({source_posted_at:at(90*DAY),source_posted_at_confidence:conf},gate),'unknown');
 for(const posted of [null,undefined,'','not-a-date',1700000000000])assert.equal(pf.freshnessVerdict({source_posted_at:posted,source_posted_at_confidence:'high'},gate),'unknown');
});
test('policy is enabled only by the explicit canonical flag with a valid cap',()=>{
 assert.equal(pf.prefilterPolicyFields('p',ON).enabled,true);
 for(const profile of [null,{freshness_days:7},{freshness_days:7,source_policy:{prefilter_freshness:'true'}},{...ON,freshness_days:0},{...ON,freshness_days:3651},{...ON,freshness_days:7.5},{...ON,freshness_days:null}])
  assert.equal(pf.prefilterPolicyFields('p',profile).enabled,false,JSON.stringify(profile));
});
test('the gate is active only for an intact frozen policy that still matches canonical policy',async()=>{
 const policy=await frozenPolicy(ON);
 const gate=await pf.resolvePrefilterGate(policy,'person-a',ON,new Date(CLOCK));
 assert.equal(gate.active,true);assert.equal(gate.freshness_days,7);assert.equal(gate.clock_ms,CLOCK);assert.equal(gate.reason_code,'freshness_cap_exceeded_v1');assert.equal(gate.profile_version,3);
 // A role-family edit bumps the profile version but is not a policy change.
 assert.equal((await pf.resolvePrefilterGate(policy,'person-a',{...ON,version:4},new Date(CLOCK))).active,true);
 const reason=async(p,person,current,started=new Date(CLOCK))=>(await pf.resolvePrefilterGate(p,person,current,started)).reason;
 assert.equal(await reason(undefined,'person-a',ON),'policy_not_frozen');
 assert.equal(await reason(policy,'person-b',ON),'policy_not_applicable');
 assert.equal(await reason({...policy,contract:'other'},'person-a',ON),'policy_not_applicable');
 assert.equal(await reason(await frozenPolicy({...ON,source_policy:{}}),'person-a',ON),'disabled');
 assert.equal(await reason({...policy,freshness_days:3},'person-a',ON),'policy_fingerprint_invalid');
 assert.equal(await reason({...policy,frozen_at:'never'},'person-a',ON),'policy_clock_invalid');
 // The frozen clock must be the run's own started_at.
 assert.equal(await reason(policy,'person-a',ON,new Date(CLOCK+1)),'policy_clock_invalid');
 assert.equal(await reason(policy,'person-a',ON,null),'policy_clock_invalid');
 assert.equal(await reason({...policy,frozen_at:new Date(CLOCK-DAY).toISOString()},'person-a',ON,new Date(CLOCK)),'policy_clock_invalid');
 assert.equal(await reason(policy,'person-a',{...ON,source_policy:{prefilter_freshness:false}}),'disabled_since_freeze');
 assert.equal(await reason(policy,'person-a',null),'disabled_since_freeze');
 assert.equal(await reason(policy,'person-a',{...ON,freshness_days:14}),'policy_changed_since_freeze');
});
test('receipt conservation requires every observed posting in exactly one bucket',()=>{
 const ok=pf.finalizeReceiptCounts({live_postings_observed:10,new:3,changed:1,pending:1,known_unchanged:1,excluded:1,prefilter_rejected_count:2,prefiltered_known_count:1,prefilter_rejected_by_reason:{freshness_cap_exceeded_v1:2},candidate_ids:['a','b','c','d','e']});
 assert.equal(ok.persisted_candidate_count,5);assert.equal(pf.receiptConservation(ok).ok,true);
 assert.equal(pf.receiptConservation({...ok,known_unchanged:0}).ok,false,'a lost posting');
 assert.equal(pf.receiptConservation({...ok,prefilter_rejected_by_reason:{freshness_cap_exceeded_v1:1}}).ok,false,'reasons must sum to rejections');
 assert.equal(pf.receiptConservation({...ok,persisted_candidate_count:4}).ok,false,'persisted_candidate_count must equal new + changed + pending');
 // Legacy v1 receipts carry no prefilter buckets and still conserve.
 assert.equal(pf.receiptConservation({live_postings_observed:4,new:2,pending:1,known_unchanged:1,excluded:0}).ok,true);
});
test('completion counts prefilter rejections in RETRIEVED and as HARD FILTER exits with their reason code',()=>{
 const summary=(totals,extra={})=>({assignment_missing:false,unattempted_source_ids:[],in_progress_sources:[],conservation_violations:[],...extra,totals:{candidate_count:5,pending_review_count:0,prefilter_rejected_count:3,prefilter_ledger_rows_written:3,prefilter_rejected_by_reason:{freshness_cap_exceeded_v1:3},...totals}});
 const hard=(n,reasons)=>({candidate_count:n,reason_breakdown:reasons});
 pf.requireIngestionComplete(summary({}),8,[],hard(5,{freshness_cap_exceeded_v1:3}));
 pf.requireIngestionComplete(summary({}),8,[],null); // a missing hard_filter stage is refused by the seven-stage check
 assert.throws(()=>pf.requireIngestionComplete(summary({}),7,[],hard(5,{freshness_cap_exceeded_v1:3})),e=>e.message==='ingested_candidates_missing_from_funnel'&&e.details.required_minimum===8);
 assert.throws(()=>pf.requireIngestionComplete(summary({}),8,[],hard(6,{freshness_cap_exceeded_v1:3})),/prefilter_rejections_missing_from_hard_filter/);
 assert.throws(()=>pf.requireIngestionComplete(summary({}),8,[],hard(5,{freshness:3})),/prefilter_rejections_missing_from_hard_filter/);
 assert.throws(()=>pf.requireIngestionComplete(summary({}),8,[],hard(5,{freshness_cap_exceeded_v1:2})),/prefilter_rejections_missing_from_hard_filter/);
 assert.throws(()=>pf.requireIngestionComplete(summary({prefilter_ledger_rows_written:2}),8,[],hard(5,{freshness_cap_exceeded_v1:3})),/prefilter_ledger_mismatch/);
 assert.throws(()=>pf.requireIngestionComplete(summary({},{conservation_violations:[{source_id:'s',ok:false}]}),8,[],hard(5,{freshness_cap_exceeded_v1:3})),/ingestion_conservation_violated/);
 // Legacy runs (no prefilter fields) keep the original rule.
 pf.requireIngestionComplete({assignment_missing:false,unattempted_source_ids:[],totals:{candidate_count:2,pending_review_count:0}},2);
 assert.throws(()=>pf.requireIngestionComplete({assignment_missing:false,unattempted_source_ids:[],totals:{candidate_count:2}},1),/ingested_candidates_missing_from_funnel/);
});
test('a gated page writes ledger rows in a savepoint and falls back to persisting when evidence fails',async()=>{
 const policy=await frozenPolicy(ON);
 const stale={external_job_id:'9',title:'Old',url:'https://example.test/job/9',location:'Remote',description:'',content_hash:'h9',source_posted_at:new Date(CLOCK-30*DAY).toISOString(),source_posted_at_confidence:'high',raw_payload:{id:9}};
 const fresh={...stale,external_job_id:'10',url:'https://example.test/job/10',content_hash:'h10',source_posted_at:new Date(CLOCK-DAY).toISOString()};
 const run=async evidenceFails=>{
  const state={inserted:[],ledger:[],snapshots:0};
  const tx=async(strings,...values)=>{
   const q=strings.join('?');
   if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running',started_at:new Date(CLOCK),prefilter_policy:policy}];
   if(q.includes('from career.job_search_profile'))return [ON];
   if(q.includes('career.compute_job_identity_key'))return [{input_index:0,identity_key:'k9',prior:null},{input_index:1,identity_key:'k10',prior:null}];
   if(q.includes('from career.search_prefilter_decision'))return [];
   if(q.includes('insert into career.ats_job_snapshot')){if(evidenceFails)throw Object.assign(new Error('boom'),{code:'XX000'});state.snapshots++;return [{id:'00000000-0000-4000-8000-000000000009',external_job_id:'9'}];}
   if(q.includes('insert into career.search_prefilter_decision')){const rows=values.find(v=>Array.isArray(v));state.ledger.push(...rows);return rows.map((_,i)=>({id:`d${i}`}));}
   if(q.includes('insert into career.job_posting')){const batch=values.find(v=>Array.isArray(v)&&v[0]?.snapshot);state.inserted.push(...batch.map(b=>b.external_job_id));return batch.map((_,i)=>({id:`j${i}`}));}
   if(q.includes('update career.company_job_source')||q.includes('select id::text from career.search_run_method'))return [];
   if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
   throw new Error('unexpected query '+q);
  };
  tx.json=x=>x;tx.savepoint=async fn=>fn(tx);
  const result=await pf.persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001',request_id:'req-1'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'greenhouse',tenant_key:'t'},context:{},result_status:'succeeded',jobs:[stale,fresh]}]);
  return {state,result,receipt:result.source_results[0]};
 };
 const ok=await run(false);
 assert.deepEqual(ok.state.inserted,['10']);assert.equal(ok.state.ledger.length,1);assert.equal(ok.state.ledger[0].external_job_id,'9');
 assert.equal(ok.state.ledger[0].evidence.age_days,30);assert.equal(ok.state.ledger[0].evidence.freshness_days,7);
 assert.equal('description' in ok.state.ledger[0].evidence,false);
 assert.deepEqual([ok.receipt.new,ok.receipt.prefilter_rejected_count,ok.receipt.observed_count],[1,1,2]);assert.equal(ok.result.prefilter_ledger_rows_written,1);
 const fallback=await run(true);
 assert.deepEqual(fallback.state.inserted.sort(),['10','9']);assert.equal(fallback.state.ledger.length,0);
 assert.deepEqual([fallback.receipt.new,fallback.receipt.prefilter_rejected_count,fallback.receipt.prefilter_fallback_count],[2,0,1]);
 assert.equal(fallback.receipt.prefilter_fallback_error,'prefilter_evidence_write_failed:XX000');assert.equal(fallback.result.prefilter_ledger_rows_written,0);
});
test('day-precision dates (Workday startDate) get a grace so a posting inside the cap in any time zone survives',()=>{
 const day=d=>new Date(`${d}T00:00:00.000Z`).toISOString();
 const run=t=>({clock_ms:Date.parse(t),freshness_days:7});
 // Run at 14:00Z on 2026-10-12: a 2026-10-05 posting is 7.58 days from midnight UTC, but can be ~6.9 days old in a US time zone.
 for(const precision of ['day',undefined]) {
  const job=d=>({source_posted_at:day(d),source_posted_at_confidence:'high',source_posted_at_precision:precision});
  assert.equal(pf.freshnessVerdict(job('2026-10-05'),run('2026-10-12T14:00:00Z')),'fresh');
  assert.equal(pf.freshnessVerdict(job('2026-10-04'),run('2026-10-12T14:00:00Z')),'fresh');
  assert.equal(pf.freshnessVerdict(job('2026-10-03'),run('2026-10-12T14:00:00Z')),'stale');
  // Boundary: cap + grace exactly is fresh, one day more is stale.
  assert.equal(pf.freshnessVerdict(job('2026-10-03'),run('2026-10-12T00:00:00Z')),'fresh');
  assert.equal(pf.freshnessVerdict(job('2026-10-02'),run('2026-10-12T00:00:00Z')),'stale');
  assert.equal(pf.freshnessVerdict(job('2026-10-03'),run('2026-10-12T00:00:00.001Z')),'stale');
 }
 assert.equal(pf.postedAtGraceDays({source_posted_at:'2026-10-05T13:20:00.000Z'}),0,'a timestamp with a time of day has no grace');
 assert.equal(pf.freshnessVerdict({source_posted_at:'2026-10-05T13:59:59.000Z',source_posted_at_confidence:'high'},run('2026-10-12T14:00:00Z')),'stale');
});
test('same-run re-sights and duplicate provider IDs never collide with the ledger key',async()=>{
 const policy=await frozenPolicy(ON);
 const RUN='00000000-0000-4000-8000-000000000001';
 const posting=(ext,extra={})=>({external_job_id:ext,title:'Old '+ext,url:`https://example.test/job/${ext}`,location:'Remote',description:'',content_hash:'h'+ext,source_posted_at:new Date(CLOCK-30*DAY+3600000).toISOString(),source_posted_at_confidence:'high',source_updated_at:'2026-10-01T00:00:00.000Z',raw_payload:{}, ...extra});
 const state={snapshotBatches:[],ledger:[]};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run'))return [{status:'running',started_at:new Date(CLOCK),prefilter_policy:policy}];
  if(q.includes('from career.job_search_profile'))return [ON];
  if(q.includes('career.compute_job_identity_key'))return values.find(v=>Array.isArray(v)).map((_,i)=>({input_index:i,identity_key:`k${i}`,prior:null}));
  // '1' was rejected earlier in this run with the same content but a different date and identity key.
  if(q.includes('from career.search_prefilter_decision'))return [{run_id:RUN,external_job_id:'1',job_identity_key:'other',content_hash:'h1',source_posted_at:new Date(CLOCK-40*DAY).toISOString()}];
  if(q.includes('insert into career.ats_job_snapshot')){const batch=values.find(v=>Array.isArray(v));state.snapshotBatches.push(batch.map(j=>j.external_job_id));return batch.map(j=>({id:'00000000-0000-4000-8000-00000000000'+j.external_job_id,external_job_id:j.external_job_id}));}
  if(q.includes('insert into career.search_prefilter_decision')){const rows=values.find(v=>Array.isArray(v));state.ledger.push(...rows);return rows.map((_,i)=>({id:`d${i}`}));}
  if(q.includes('update career.company_job_source')||q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>x;tx.savepoint=async fn=>fn(tx);
 const result=await pf.persistIngestion(tx,{person_id:'person-a',run_id:RUN,request_id:'req-2'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'greenhouse'},context:{},result_status:'succeeded',jobs:[posting('1'),posting('2'),posting('2',{url:'https://example.test/job/2'})]}]);
 const r=result.source_results[0];
 assert.deepEqual([r.observed_count,r.prefilter_rejected_count,r.prefiltered_known_count,r.prefilter_fallback_count,r.new],[3,1,2,0,0]);
 assert.deepEqual(state.snapshotBatches,[['2']],'each provider ID is upserted once');
 assert.deepEqual(state.ledger.map(x=>x.external_job_id),['2']);
 assert.equal(state.ledger[0].evidence.source_updated_at,'2026-10-01T00:00:00.000Z');
 const {createHash}=await import('node:crypto');
 const p2=posting('2');
 assert.equal(state.ledger[0].evidence.listing_version_hash,createHash('sha256').update(JSON.stringify([p2.title,p2.location,p2.url,p2.source_posted_at,p2.source_updated_at])).digest('hex'));
 assert.equal(state.ledger[0].evidence.grace_days,0);assert.equal(state.ledger[0].evidence.source_posted_at_precision,'instant');
});

// #1314 x #1313: a board whose stale postings the freshness gate rejected.
const gatedPolicy=async()=>{const f=lf.prefilterPolicyFields('person-a',{freshness_days:7,source_policy:{prefilter_freshness:true}});
 return {contract:lf.PREFILTER_POLICY_CONTRACT,...f,profile_version:1,policy_fingerprint:sha('sha256').update(JSON.stringify([f.gate_version,f.person_id,f.enabled,f.freshness_days])).digest('hex'),frozen_at:new Date('2026-10-06T00:00:00Z').toISOString()};};
async function gatedHarness() {
 // 131/132 were published long before the frozen clock (stale); 133/134 the day before (fresh).
 const h=listingHarness(['131','132','133','134']);
 for(const p of h.state.board.slice(2)){p.first_published='2026-10-05T00:00:00Z';p.updated_at='2026-10-05T00:00:00Z';}
 h.state.policy=await gatedPolicy();h.state.gateOn=true;
 const first=await h.call();
 assert.deepEqual([first.entry.prefilter_rejected_count,first.entry.new,first.entry.listing_fetch.mode],[2,2,'full_refresh']);
 assert.equal(h.state.ledger.length,2);h.review();
 return h;
}
const gatedCounts=e=>({...counts(e),prefilter_rejected:e.prefilter_rejected_count,prefiltered_known:e.prefiltered_known_count,fallback:e.prefilter_fallback_count});
test('listing-first with the gate on: known gated postings need no body, and an unchanged board skips with the same outcome',async()=>{
 const h=await gatedHarness();
 const ref=h.clone(),refPass=await ref.call();
 assert.equal(refPass.entry.listing_fetch.mode,'full_refresh');
 const skip=await h.call();
 assert.deepEqual(skip.calls,{listing:1,board:0,detail:[]});assert.equal(skip.entry.unchanged_listing_skip,true);
 assert.equal(skip.entry.listing_fetch.prefilter_known_postings,2);assert.equal(skip.updates,0);assert.equal(h.state.inserts.length,2);
 assert.deepEqual(gatedCounts(skip.entry),gatedCounts(refPass.entry));
 assert.deepEqual([skip.entry.prefiltered_known_count,skip.entry.known_unchanged,skip.entry.prefilter_rejected_count],[2,2,0]);
 assert.ok(lf.receiptConservation(skip.entry).ok);
 assert.equal(h.state.ledger.length,2,'a known version is not written again');assert.deepEqual(h.canonical(),ref.canonical());
 // A fresh posting changes: per-posting persistence, gated postings still need no body.
 h.state.board[2]={...h.state.board[2],updated_at:'2026-10-11T00:00:00Z',content:'<p>Now a finance role.</p>'};
 const ref2=h.clone(),refPass2=await ref2.call(),pass=await h.call();
 assert.deepEqual(pass.calls.detail,['133']);assert.equal(pass.entry.listing_fetch.mode,'listing_first');
 assert.deepEqual(gatedCounts(pass.entry),gatedCounts(refPass2.entry));assert.deepEqual(h.canonical(),ref2.canonical());assert.ok(lf.receiptConservation(pass.entry).ok);
});
test('listing-first with the gate on: ambiguous ledger versions and changed listings fetch the body',async()=>{
 const h=await gatedHarness();
 // Two content hashes at one listing version: which body is current is unknown.
 h.state.ledger.push({...h.state.ledger[0],content_hash:'other-body'});
 const ambiguous=await h.call();
 assert.deepEqual(ambiguous.calls.detail,[String(h.state.ledger[0].external_job_id)]);assert.equal(ambiguous.entry.listing_fetch.prefilter_known_postings,1);
 assert.ok(lf.receiptConservation(ambiguous.entry).ok);
 // The gate off since the freeze: nothing is known; bodies are fetched and saved as today.
 const off=await gatedHarness();off.state.gateOn=false;
 const ref=off.clone(),refPass=await ref.call(),pass=await off.call();
 assert.equal(pass.entry.prefilter.active,false);assert.equal(pass.entry.listing_fetch.prefilter_known_postings,undefined);
 assert.deepEqual(gatedCounts(pass.entry),gatedCounts(refPass.entry));assert.equal(pass.entry.new,2);assert.deepEqual(off.canonical(),ref.canonical());
});
test('listing-first with the gate on: commit-time changes to a gated posting are retryable conflicts with nothing written',async()=>{
 // A canonical row for a gated posting appears between retrieval and commit.
 const h=await gatedHarness();
 h.state.beforePersist=()=>{h.state.rows.set('job-131x',{id:'job-131x',person_id:'person-a',job_source_id:LF_SOURCE,external_job_id:'131',job_identity_key:`external|${LF_SOURCE}|131`,title:'Role 131',location:'Remote',url:'https://boards.greenhouse.io/steady/jobs/131',description:'manual',status:'shadow_candidate',description_snapshot:{}});};
 const ledger=h.state.ledger.length, inserts=h.state.inserts.length, updates=h.state.updates.length;
 await assert.rejects(h.call(),e=>e.message==='ats_listing_reuse_stale'&&e.status===503);
 assert.deepEqual([h.state.ledger.length,h.state.inserts.length,h.state.updates.length],[ledger,inserts,updates]);
 // The ledger row disappears before commit of a skip: the skip is rejected and the gated posting cannot be decided without its body.
 const k=await gatedHarness();
 k.state.beforePersist=()=>{k.state.ledger=k.state.ledger.filter(d=>d.external_job_id!=='132');};
 await assert.rejects(k.call(),e=>e.message==='ats_listing_reuse_stale');
 assert.equal(k.state.ledger.length,1);
 // The retry fetches its body and the gate decides it again.
 const retry=await k.call();
 assert.deepEqual(retry.calls.detail,['132']);assert.deepEqual([retry.entry.prefilter_rejected_count,retry.entry.prefiltered_known_count],[1,1]);assert.ok(lf.receiptConservation(retry.entry).ok);
 // The gate turned off between retrieval and commit.
 const g=await gatedHarness();
 g.state.beforePersist=()=>{g.state.gateOn=false;};
 await assert.rejects(g.call(),e=>e.message==='ats_listing_reuse_stale');
});

// Recommended résumé base per job: optional, one of the person's active base keys, short reason.
const reviewJob='00000000-0000-4000-8000-0000000000aa',reviewRun='00000000-0000-4000-8000-0000000000bb';
function reviewTx({bases=['engineering','teaching'],routing=null}={}){
 const calls=[];
 const tx=async(strings,...values)=>{
  const q=strings.join('?');calls.push({q,values});
  if(q.includes('from career.resume_base'))return bases.map(base_key=>({base_key}));
  if(q.includes("ranking_policy->'resume_routing'"))return [{routing}];
  if(q.includes('from career.job_posting j'))return [{id:reviewJob,job_identity_key:'acme:1',status:'discovered',application_status:null}];
  if(q.includes('update career.job_posting'))return [{id:reviewJob,status:values[0],fit_score:values[1],job_identity_key:'acme:1'}];
  if(q.includes('insert into career.search_candidate_decision'))return [{id:'d1',decision:values[3]}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;return {tx,calls};
}
const review=(dims)=>({person_id:'person-a',run_id:reviewRun,reviews:[{job_id:reviewJob,stage:'deep_review',outcome:'recommended',reason:'Strong enablement fit',fit_score:88,selection_dimensions:dims}]});
test('a review may carry recommended_resume and resume_reason; both reach the decision and the job snapshot',async()=>{
 const {tx,calls}=reviewTx();
 const result=await specialWrite(tx,'review_candidates_batch',review({fit:88,recommended_resume:'teaching',resume_reason:'Owns developer curriculum'}));
 assert.equal(result.reviewed[0].recommended_resume,'teaching');assert.equal(result.reviewed[0].resume_reason,'Owns developer curriculum');
 const snapshot=calls.find(c=>c.q.includes('update career.job_posting')).values.find(v=>v&&typeof v==='object'&&'_ats_review_stage' in v);
 assert.equal(snapshot._recommended_resume,'teaching');assert.equal(snapshot._resume_reason,'Owns developer curriculum');
 const dims=calls.find(c=>c.q.includes('insert into career.search_candidate_decision')).values.find(v=>v&&typeof v==='object'&&'outcome' in v);
 assert.deepEqual([dims.recommended_resume,dims.resume_reason,dims.fit,dims.stage],['teaching','Owns developer curriculum',88,'deep_review']);
});
test('a review without resume routing leaves the job snapshot keys untouched',async()=>{
 const {tx,calls}=reviewTx();
 const result=await specialWrite(tx,'review_candidates_batch',review({fit:88}));
 assert.equal('recommended_resume' in result.reviewed[0],false);
 const snapshot=calls.find(c=>c.q.includes('update career.job_posting')).values.find(v=>v&&typeof v==='object'&&'_ats_review_stage' in v);
 assert.equal('_recommended_resume' in snapshot,false);assert.equal('_resume_reason' in snapshot,false);
});
test('malformed or unknown résumé base keys and overlong reasons are rejected before any write',async()=>{
 for(const bad of ['Teaching',' teaching','',7,['teaching'],'two words']){
  const {tx,calls}=reviewTx();
  await assert.rejects(specialWrite(tx,'review_candidates_batch',review({recommended_resume:bad})),e=>e.message==='invalid_recommended_resume'&&e.status===400,JSON.stringify(bad));
  assert.equal(calls.length,0);
 }
 // A well-formed key must be one of the person's active bases; only the base list was read.
 const unknown=reviewTx();
 await assert.rejects(specialWrite(unknown.tx,'review_candidates_batch',review({recommended_resume:'sales'})),e=>e.message==='invalid_recommended_resume'&&e.details.allowed.join()==='engineering,teaching'&&e.details.allowed_from==='resume_base');
 assert.ok(unknown.calls.every(c=>!/insert|update/.test(c.q)));
 // Without stored bases, the keys the person's resume_routing names; without those, any well-formed key.
 const routed=reviewTx({bases:[],routing:{default:'generalist',rules:[{when:'design roles',base:'design'}]}});
 await assert.rejects(specialWrite(routed.tx,'review_candidates_batch',review({recommended_resume:'sales'})),e=>e.details.allowed.join()==='generalist,design'&&e.details.allowed_from==='resume_routing');
 assert.equal((await specialWrite(reviewTx({bases:[],routing:{default:'generalist'}}).tx,'review_candidates_batch',review({recommended_resume:'generalist'}))).reviewed[0].recommended_resume,'generalist');
 assert.equal((await specialWrite(reviewTx({bases:[]}).tx,'review_candidates_batch',review({recommended_resume:'sales'}))).reviewed[0].recommended_resume,'sales');
 for(const bad of ['x'.repeat(201),'   ',42]){
  const {tx,calls}=reviewTx();
  await assert.rejects(specialWrite(tx,'review_candidates_batch',review({recommended_resume:'engineering',resume_reason:bad})),/invalid_resume_reason/);
  assert.equal(calls.length,0);
 }
 assert.deepEqual(normalizeResumeRouting({recommended_resume:'engineering',resume_reason:'x'.repeat(200)}),{recommended_resume:'engineering',resume_reason:'x'.repeat(200)});
 assert.deepEqual(normalizeResumeRouting({fit:1}),{});
 assert.deepEqual(toolFailure(Object.assign(new Error('invalid_recommended_resume'),{status:400,details:{allowed:['engineering','teaching']}})).details.allowed,['engineering','teaching']);
});
// #1335: a multi-item batch failed with 23514 (job_posting_dashboard_states_require_fit) when one
// recommendation carried no fit score; the whole batch rolled back with no hint of which item.
function batchTx(jobs){
 const calls=[],rows=new Map(jobs.map(j=>[j.id,{...j}]));
 const tx=async(strings,...values)=>{
  const q=strings.join('?');calls.push({q,values});
  if(q.includes('from career.resume_base'))return [{base_key:'engineering'},{base_key:'teaching'}];
  if(q.includes('from career.job_posting j'))return values[1].filter(id=>rows.has(id)).map(id=>({...rows.get(id),application_status:rows.get(id).application_status??null}));
  if(q.includes('update career.job_posting')){
   const [status,fit,,,,id]=values,row=rows.get(id),next=fit??row.fit_score;
   // The production CHECK constraint, as Postgres raises it.
   if(['recommended','live'].includes(status)&&next==null)throw Object.assign(new Error('new row for relation "job_posting" violates check constraint "job_posting_dashboard_states_require_fit"'),{code:'23514'});
   Object.assign(row,{status,fit_score:next});return [{id,status,fit_score:next,job_identity_key:row.job_identity_key}];
  }
  if(q.includes('insert into career.search_candidate_decision'))return [{id:'d-'+values[1],decision:values[3]}];
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;return {tx,calls,rows};
}
const batchId=(n)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('a mixed batch of 19 decisions, recommended_resume included, commits in one call (#1335)',async()=>{
 const jobs=Array.from({length:19},(_,n)=>({id:batchId(n),job_identity_key:`acme:${n}`,status:'shadow_candidate',fit_score:n===5?71:null}));
 const {tx,calls,rows}=batchTx(jobs);
 const reviews=jobs.map((j,n)=>n<6?{job_id:j.id,stage:'deep_review',outcome:'recommended',reason:`fit ${n}`,
   // n=4 scores only in selection_dimensions.fit; n=5 relies on the job's stored score.
   ...(n<4?{fit_score:80+n}:{}),selection_dimensions:{...(n===4?{fit:84}:{}),recommended_resume:n%2?'teaching':'engineering',resume_reason:'routing'}}
  :{job_id:j.id,stage:n%2?'light_screen':'hard_filter',outcome:n%5?'rejected':'deferred',reason:`no fit ${n}`,...(n%3?{fit_score:10+n}:{})});
 const result=await specialWrite(tx,'review_candidates_batch',{person_id:'person-a',run_id:reviewRun,reviews});
 assert.equal(result.reviewed_count,19);
 assert.deepEqual(result.reviewed.filter(r=>r.decision==='selected').map(r=>r.fit_score),[80,81,82,83,84,71]);
 assert.equal(result.reviewed.filter(r=>r.recommended_resume).length,6);
 assert.equal([...rows.values()].filter(r=>r.status==='recommended').length,6);
 assert.equal(calls.filter(c=>c.q.includes('update career.job_posting')).length,19);
 const dims=calls.filter(c=>c.q.includes('insert into career.search_candidate_decision')).map(c=>c.values.find(v=>v&&typeof v==='object'&&'outcome' in v));
 assert.equal(dims[4].fit,84,'selection_dimensions.fit is kept, not overwritten with null');
});
test('an unscored recommendation is refused by name before any write, and the rest of the batch is not lost (#1335)',async()=>{
 const jobs=Array.from({length:19},(_,n)=>({id:batchId(n),job_identity_key:`acme:${n}`,status:'shadow_candidate',fit_score:null}));
 const reviews=jobs.map((j,n)=>({job_id:j.id,stage:'deep_review',outcome:n===7||n===12?'recommended':'rejected',reason:`r ${n}`,...(n===12?{fit_score:90}:{})}));
 const {tx,calls}=batchTx(jobs);
 await assert.rejects(specialWrite(tx,'review_candidates_batch',{person_id:'person-a',run_id:reviewRun,reviews}),e=>e.status===400&&e.message==='recommended_review_requires_fit_score'&&e.details.job_ids.join()===jobs[7].id&&e.details.review_indexes.join()==='7');
 assert.equal(calls.filter(c=>!c.q.includes('career.resume_base')).length,1,'only the locking read ran');
 assert.equal(toolFailure(Object.assign(new Error('recommended_review_requires_fit_score'),{status:400,details:{job_ids:[jobs[7].id]}})).retryable,false);
 // Supplying the score commits the same 19 decisions in one call.
 reviews[7].fit_score=66;
 assert.equal((await specialWrite(batchTx(jobs).tx,'review_candidates_batch',{person_id:'person-a',run_id:reviewRun,reviews})).reviewed_count,19);
 // An application-protected job keeps its own status, so it needs no score.
 const prot=batchTx([{id:batchId(0),job_identity_key:'acme:0',status:'applied',fit_score:null,application_status:'applied'}]);
 assert.equal((await specialWrite(prot.tx,'review_candidates_batch',{person_id:'person-a',run_id:reviewRun,reviews:[{job_id:batchId(0),stage:'deep_review',outcome:'recommended',reason:'already applied'}]})).reviewed[0].status,'applied');
 for(const bad of [true,'',-1,101,'abc']){
  await assert.rejects(specialWrite(batchTx(jobs).tx,'review_candidates_batch',{person_id:'person-a',run_id:reviewRun,reviews:[{job_id:jobs[0].id,stage:'deep_review',outcome:'recommended',reason:'x',fit_score:bad}]}),/invalid_fit_score/,String(bad));
 }
});
test('candidate decisions and job snapshot upserts validate resume routing the same way',()=>{
 const decision={person_id:'person-a',request_id:'r',run_id:reviewRun,candidate_key:'k',decision:'selected',selection_dimensions:{fit:90,recommended_resume:'engineering'}};
 assert.equal(validate('upsert_candidate_decision',decision,owner),true);
 assert.throws(()=>validate('upsert_candidate_decision',{...decision,selection_dimensions:{fit:90,recommended_resume:'Design'}},owner),/invalid_recommended_resume/);
 const job={person_id:'person-a',request_id:'r',company:'Acme',title:'Engineer',job_identity_key:'acme:1',status:'recommended',description_snapshot:{_recommended_resume:'teaching',_resume_reason:'Training is core'}};
 assert.equal(validate('upsert_job_posting',job,owner),true);
 assert.throws(()=>validate('upsert_job_posting',{...job,description_snapshot:{_recommended_resume:'TEACHING'}},owner),/invalid_recommended_resume/);
 assert.throws(()=>validate('upsert_job_posting',{...job,description_snapshot:{_recommended_resume:'teaching',_resume_reason:'y'.repeat(201)}},owner),/invalid_resume_reason/);
});

// #1339: ingest_lead_email through the real callTool, against an in-memory store
// that plays each statement the way its SQL does and rolls back a failed transaction.
const leadFolder=join(tmpdir(),'applygo-mcp-lead-intake');mkdirSync(leadFolder,{recursive:true});
for(const name of ['service','control','catalog','completion','errors','ats-ingestion','lead-intake','owner-policy'])writeFileSync(join(leadFolder,`${name}.mjs`),readFileSync(join(folder,`${name}.mjs`),'utf8'));
for(const name of ['ats-fetch','agency-feeds','hr-suite-boards','icims-boards','successfactors-boards','hosted-boards','small-employer-boards','listing-prefilter','source-country','lead-email','ats-resolve','outreach','email-outreach','apply-gates','salary','location-terms','application-questions','compensation-hold','job-tags','career-evidence','resume-upload','onboarding-profile','setup-records','screening-pack','networking-settings','installation-settings','recommendation-policy','resume-bases','drive-folders'])writeFileSync(join(leadFolder,`${name}.mjs`),readFileSync(new URL(`./${name}.mjs`,import.meta.url),'utf8'));
writeFileSync(join(leadFolder,'db.mjs'),`import {createHash} from 'node:crypto';
export const sql=(...args)=>globalThis.__leadStore.query(...args);
sql.begin=fn=>globalThis.__leadStore.begin(fn);sql.json=x=>x;
export const backend=()=>'test';export const hash=async t=>createHash('sha256').update(t).digest('hex');
export const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})};`);
const lead=await import(join(leadFolder,'service.mjs'));
const leadFixture=name=>readFileSync(new URL(`./test-fixtures/lead-emails/${name}`,import.meta.url),'utf8');
function leadStore() {
 let n=0;const id=()=>`00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`;
 let s={persons:['person-a','person-b'],ops:[],companies:[],watches:[],sources:[],issues:[],checkpoints:[]};
 const query=async(strings,...v)=>{const q=strings.join('?');
  if(q.includes('from career.person_workspace'))return s.persons.includes(v[0])?[{person_id:v[0]}]:[];
  if(q.includes('pg_advisory_xact_lock')||q.includes('set local statement_timeout')||q.includes('set local lock_timeout'))return [];
  if(q.includes('select input_hash,result from career.mcp_operation')){const o=s.ops.find(o=>o.person_id===v[0]&&o.tool===v[1]&&o.request_id===v[2]);return o?[o]:[];}
  if(q.includes("select 1 as found from career.mcp_operation")&&q.includes("tool='upsert_company_job_source'"))return s.ops.some(o=>o.person_id===v[0]&&o.tool==='upsert_company_job_source'&&o.request_id===v[1])?[{found:1}]:[];
  if(q.includes('insert into career.mcp_operation')){if(s.ops.some(o=>o.person_id===v[0]&&o.tool===v[1]&&o.request_id===v[2]))throw Object.assign(new Error('duplicate key'),{code:'23505'});s.ops.push({person_id:v[0],tool:v[1],request_id:v[2],input_hash:v[3],result:structuredClone(v[5])});return [];}
  if(q.includes('count(distinct request_id)'))return [{count:new Set(s.ops.filter(o=>o.person_id===v[0]&&v[1].includes(o.request_id)).map(o=>o.request_id)).size}];
  if(q.includes('select status,evidence from career.mcp_email_checkpoint')){const c=s.checkpoints.find(c=>c.person_id===v[0]&&c.message_id===v[1]);return c?[c]:[];}
  if(q.includes('insert into career.mcp_email_checkpoint')){
   let c=s.checkpoints.find(c=>c.person_id===v[0]&&c.message_id===v[1]);
   if(!c){c={person_id:v[0],message_id:v[1],thread_id:v[2],classification:'company_lead',status:v[3],evidence:v[4]};s.checkpoints.push(c);}
   else Object.assign(c,{thread_id:v[2]??c.thread_id,classification:'company_lead',status:c.status==='processed'?'processed':v[3],evidence:{...c.evidence,...v[4]}});
   return [structuredClone(c)];
  }
  if(q.includes('from career.company_job_source s join career.company c')){
   // Parameters in statement order: provider, tenant, person.
   const watched=x=>s.watches.some(w=>w.person_id===v[2]&&w.company_id===x.company_id&&w.active!==false);
   const rows=s.sources.filter(x=>x.active&&x.provider_key===v[0]&&String(x.tenant_key).toLowerCase()===String(v[1]).toLowerCase())
    .sort((x,y)=>(watched(y)-watched(x))||((y.retrieval_mode==='public_api')-(x.retrieval_mode==='public_api')));
   return rows.slice(0,1).map(x=>{const c=s.companies.find(c=>c.id===x.company_id);return {source_id:x.id,company_id:c.id,canonical_name:c.canonical_name,normalized_name:c.normalized_name};});
  }
  if(q.includes('select canonical_name from career.company where normalized_name')){const c=s.companies.find(c=>c.normalized_name===v[0]);return c?[c]:[];}
  if(q.includes('select id from career.person where id'))return s.persons.includes(v[0])?[{id:v[0]}]:[];
  if(q.includes('insert into career.company (')){let c=s.companies.find(c=>c.normalized_name===v[1]);if(!c){c={id:id(),canonical_name:v[0],normalized_name:v[1],website:v[2]};s.companies.push(c);}else c.canonical_name=v[0];return [structuredClone(c)];}
  if(q.includes('insert into career.person_company_watch')){let w=s.watches.find(w=>w.person_id===v[0]&&w.company_id===v[1]);if(!w){w={person_id:v[0],company_id:v[1],priority:v[2],reason:v[3],active:true,discovered_via:v[4],metadata:v[5]};s.watches.push(w);}return [structuredClone(w)];}
  if(q.includes('from career.company_job_source where company_id'))return s.sources.filter(x=>x.company_id===v[0]).map(x=>structuredClone(x));
  if(q.includes('insert into career.company_job_source')){
   let x=s.sources.find(x=>x.company_id===v[0]&&x.provider_key===v[1]&&x.tenant_key===v[2]);
   if(!x){x={id:id(),company_id:v[0],provider_key:v[1],tenant_key:v[2]};s.sources.push(x);}
   Object.assign(x,{public_jobs_url:v[3],discovery_method:v[5],active:v[6],priority:v[7],last_verified_at:v[8],metadata:v[11],retrieval_mode:v[12]});return [structuredClone(x)];
  }
  if(q.includes('select career.enqueue_worker_issue(')){let i=s.issues.find(i=>i.fingerprint===v[0]);if(i)i.occurrence_count++;else{i={id:id(),fingerprint:v[0],person_id:v[1],issue_type:v[2],subject:v[3],description:v[4],priority:v[5],source_worker:v[6],entity_type:v[7],entity_key:v[8],evidence:v[9],status:'open',occurrence_count:1};s.issues.push(i);}return [{id:i.id}];}
  if(q.includes('from career.worker_issue where id ='))return [structuredClone(s.issues.find(i=>i.id===v[0]))];
  throw new Error('unexpected query '+q);
 };query.json=x=>x;
 const store={query,state:()=>s,
  begin:async fn=>{const before=structuredClone(s);try{return await fn(query);}catch(e){s=before;throw e;}},
  seed:fn=>{fn(s,id);}};
 globalThis.__leadStore=store;return store;
}
const leadArgs=(body,extra={})=>({person_id:'person-a',message_id:'msg-0001',thread_id:'thread-0001',received_at:'2026-10-13T16:00:00Z',body,...extra});

test('lead intake: a supported board creates a public_api source; Teamtailor and custom forms get a resolution issue and no source',async()=>{
 const store=leadStore();
 const {result,replayed}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const s=store.state();
 assert.equal(replayed,false);
 assert.deepEqual(result.companies.map(c=>[c.name,c.outcome]),[['Example Co','source_upserted'],['Northwind Robotics','resolution_enqueued'],['Fabrikam Labs','resolution_enqueued'],['Contoso Devices','source_upserted']]);
 assert.equal(s.watches.length,4);assert.ok(s.watches.every(w=>w.person_id==='person-a'&&w.discovered_via==='lead_email'&&w.metadata.lead_email.message_id==='msg-0001'));
 assert.deepEqual(s.sources.map(x=>[x.provider_key,x.tenant_key,x.retrieval_mode,x.active,x.public_jobs_url]),[['ashby','exampleco','public_api',true,'https://jobs.ashbyhq.com/exampleco'],['greenhouse','contosodevices','public_api',true,'https://boards.greenhouse.io/contosodevices']]);
 assert.ok(s.sources.every(x=>x.metadata.verification==='unverified_lead_email'&&x.last_verified_at===null),'an emailed board is not marked verified');
 const company=name=>s.companies.find(c=>c.canonical_name===name).id;
 assert.ok(!s.sources.some(x=>[company('Northwind Robotics'),company('Fabrikam Labs')].includes(x.company_id)),'no broken source for an unknown or unsupported ATS');
 assert.deepEqual(s.issues.map(i=>[i.fingerprint,i.issue_type,i.entity_key,i.evidence.reason,i.evidence.ats_claim]),[
  [`ats_resolution:person-a:${company('Northwind Robotics')}`,'ats_resolution',company('Northwind Robotics'),'unknown_or_unsupported_ats','custom'],
  [`ats_resolution:person-a:${company('Fabrikam Labs')}`,'ats_resolution',company('Fabrikam Labs'),'unknown_or_unsupported_ats','teamtailor']]);
 // The Greenhouse job URL is a reviewer candidate only.
 assert.deepEqual(result.job_candidates.map(j=>[j.company,j.url,j.review_state]),[['Contoso Devices','https://job-boards.greenhouse.io/contosodevices/jobs/4012345007','unverified_lead']]);
});

test('lead intake: the processed company_lead checkpoint cites every committed operation request ID',async()=>{
 const store=leadStore();
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const s=store.state(),[cp]=s.checkpoints;
 assert.deepEqual([cp.message_id,cp.thread_id,cp.classification,cp.status],['msg-0001','thread-0001','company_lead','processed']);
 const ids=cp.evidence.operation_request_ids;
 assert.deepEqual(ids,result.operation_request_ids);
 assert.deepEqual(ids,['lead-email:msg-0001:watch:example-co','lead-email:msg-0001:source:example-co','lead-email:msg-0001:watch:northwind-robotics','lead-email:msg-0001:issue:northwind-robotics','lead-email:msg-0001:watch:fabrikam-labs','lead-email:msg-0001:issue:fabrikam-labs','lead-email:msg-0001:watch:contoso-devices','lead-email:msg-0001:source:contoso-devices']);
 for(const rid of ids)assert.ok(s.ops.some(o=>o.request_id===rid),`${rid} is committed`);
 // The outer receipt is keyed by the message ID when the caller names no request_id.
 assert.ok(s.ops.some(o=>o.tool==='ingest_lead_email'&&o.request_id==='lead-email:msg-0001'));
 assert.deepEqual(cp.evidence.lead_usefulness,{companies_mentioned:4,sources_upserted:2,sources_already_known:0,resolution_handoffs:2,exact_jobs_mentioned:1});
 assert.equal(cp.evidence.intake_contract,'lead_email_intake_v1');
});

test('lead intake: re-running the same message replays and writes nothing new',async()=>{
 const store=leadStore();
 const first=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const snapshot=structuredClone(store.state());
 const again=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 assert.equal(again.replayed,true);assert.deepEqual(again.result,first.result);
 assert.deepEqual(store.state(),snapshot);
 // A second worker with its own request_id replays every sub-operation: no duplicate watch, source or issue occurrence.
 const overlap=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt'),{request_id:'gmail-worker:2026101317:msg-0001'}),owner);
 const s=store.state();
 assert.equal(overlap.replayed,false);
 assert.deepEqual([s.companies.length,s.watches.length,s.sources.length,s.issues.length],[4,4,2,2]);
 assert.ok(s.issues.every(i=>i.occurrence_count===1));
 assert.equal(s.ops.length,snapshot.ops.length+1,'only the new outer receipt');
 assert.deepEqual(overlap.result.operation_request_ids,first.result.operation_request_ids);
 assert.equal(s.checkpoints[0].status,'processed');
});

test('lead intake: changed content for an ingested message is refused and rolls back',async()=>{
 const store=leadStore();
 await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const snapshot=structuredClone(store.state());
 const changed=leadFixture('bullets.txt').replace('board root https://jobs.ashbyhq.com/exampleco','board root https://jobs.ashbyhq.com/exampleco-two');
 await assert.rejects(()=>lead.callTool('ingest_lead_email',leadArgs(changed),owner),/request_id_reused_with_different_input/);
 // A new outer request_id still meets this message's committed source receipt for the company.
 await assert.rejects(()=>lead.callTool('ingest_lead_email',leadArgs(changed,{request_id:'retry-2'}),owner),e=>e.status===409&&e.message==='lead_email_operation_conflict'&&e.details.request_id==='lead-email:msg-0001:source:example-co');
 const reroled=leadFixture('bullets.txt').replace('Robotics Software Engineer','Perception Engineer');
 await assert.rejects(()=>lead.callTool('ingest_lead_email',leadArgs(reroled,{request_id:'retry-3'}),owner),e=>e.status===409&&e.details.request_id==='lead-email:msg-0001:watch:northwind-robotics');
 assert.deepEqual(store.state(),snapshot,'nothing from the refused calls is kept');
});

test('lead intake: an existing source is reused, and a conflicting active board is left for resolution',async()=>{
 const store=leadStore();
 store.seed((s,id)=>{
  const ex={id:id(),canonical_name:'Example Co',normalized_name:'example co'},ct={id:id(),canonical_name:'Contoso Devices Inc',normalized_name:'contoso devices'};
  s.companies.push(ex,ct);
  s.sources.push({id:id(),company_id:ex.id,provider_key:'ashby',tenant_key:'ExampleCo',active:true,retrieval_mode:'public_api'});
  s.sources.push({id:id(),company_id:ct.id,provider_key:'lever',tenant_key:'contoso',active:true,retrieval_mode:'public_api'});
 });
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const s=store.state();
 const byName=Object.fromEntries(result.companies.map(c=>[c.name,c]));
 assert.equal(byName['Example Co'].outcome,'source_already_known');
 assert.equal(byName['Contoso Devices'].outcome,'resolution_enqueued');assert.equal(byName['Contoso Devices'].reason,'lead_conflicts_with_active_source');
 assert.equal(s.sources.length,2,'no second source and no tenant overwrite');
 // The email's spelling does not rename a known company.
 assert.equal(s.companies.find(c=>c.normalized_name==='contoso devices').canonical_name,'Contoso Devices Inc');
 assert.equal(s.checkpoints[0].status,'processed');
});

test('lead intake #1359: a board already active under another company name is reported, not duplicated',async()=>{
 const store=leadStore();
 store.seed((s,id)=>{
  const real={id:id(),canonical_name:'Acme Robotics',normalized_name:'acme robotics'};
  s.companies.push(real);
  s.sources.push({id:id(),company_id:real.id,provider_key:'ashby',tenant_key:'AcmeLabs',active:true,retrieval_mode:'public_api'});
 });
 // The email names the company differently ("Acme Labs") but cites the same Ashby tenant.
 const body='These jobs are for ApplyGo.\n\n**Acme Labs** (Physical AI — robotic labs)\n- Careers: https://acme.test/careers\n- ATS: Ashby https://jobs.ashbyhq.com/acmelabs\n';
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(body,{message_id:'msg-dup'}),owner);
 const s=store.state(),real=s.companies[0];
 assert.equal(s.companies.length,1,'no second company row for a known board');
 assert.equal(s.sources.length,1,'no duplicate source for the same provider and tenant');
 assert.equal(real.canonical_name,'Acme Robotics','the email does not rename the company');
 const [c]=result.companies;
 assert.deepEqual([c.name,c.outcome,c.company_id,c.source_id,c.matched_by,c.matched_company],['Acme Labs','source_already_known',real.id,s.sources[0].id,'board_tenant','Acme Robotics']);
 assert.deepEqual(s.watches.map(w=>[w.person_id,w.company_id]),[['person-a',real.id]],'the person watches the existing company');
 assert.equal(result.lead_usefulness.sources_already_known,1);assert.equal(result.lead_usefulness.sources_upserted,0);
 assert.ok(!s.ops.some(o=>o.tool==='upsert_company_job_source'));
 assert.equal(s.checkpoints[0].status,'processed');assert.equal(s.checkpoints[0].evidence.companies[0].matched_by,'board_tenant');
 // Only an active source captures the lead: with that row deactivated, a differently named company gets its own source.
 store.seed(s=>{s.sources[0].active=false;});
 const again=await lead.callTool('ingest_lead_email',leadArgs(body.replace('Acme Labs','Acme Two'),{message_id:'msg-dup-2'}),owner);
 assert.equal(again.result.companies[0].outcome,'source_upserted');assert.equal(again.result.companies[0].matched_by,undefined);
});

test('lead intake #1359: a bare-name block with an unsupported TriNet board becomes a resolution issue',async()=>{
 const store=leadStore();
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bare-name.txt'),{message_id:'msg-trinet'}),owner);
 const s=store.state();
 assert.deepEqual(result.companies.map(c=>[c.name,c.outcome,c.reason,c.ats_claim]),[['Example Labs Inc','resolution_enqueued','unknown_or_unsupported_ats','trinet']]);
 assert.equal(s.sources.length,0);assert.equal(s.issues.length,1);assert.equal(s.issues[0].issue_type,'ats_resolution');
});

test('lead intake: digest jobs are candidates only; a job without a company keeps the checkpoint partial',async()=>{
 const store=leadStore();
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('digest.txt'),{message_id:'msg-digest'}),owner);
 const s=store.state();
 assert.deepEqual(result.companies.map(c=>[c.name,c.outcome]),[['Example Co','source_upserted'],['Northwind Robotics','source_upserted']]);
 assert.equal(result.job_candidates.length,3);
 assert.ok(result.job_candidates.every(j=>j.review_state==='unverified_lead'));
 assert.equal(result.job_candidates[2].company,null);
 assert.equal(s.checkpoints[0].status,'partial');assert.equal(s.checkpoints[0].evidence.job_candidates.length,3);
 // The store has no job tables: any job write would have failed as an unexpected query.
});

test('lead intake: a message already processed outside this tool is left alone',async()=>{
 const store=leadStore();
 store.seed(s=>s.checkpoints.push({person_id:'person-a',message_id:'msg-0001',status:'processed',evidence:{operation_request_ids:['manual-1']}}));
 const {result}=await lead.callTool('ingest_lead_email',leadArgs(leadFixture('bullets.txt')),owner);
 const s=store.state();
 assert.equal(result.already_processed,true);
 assert.deepEqual([s.companies.length,s.watches.length,s.sources.length,s.issues.length],[0,0,0,0]);
 assert.deepEqual(s.checkpoints[0].evidence,{operation_request_ids:['manual-1']});
});

test('lead intake: input validation and schema registration',async()=>{
 leadStore();
 const t=tools.find(x=>x.name==='ingest_lead_email');
 assert.deepEqual(t.inputSchema.required,['person_id','message_id']);
 assert.equal(t.annotations.readOnlyHint,false);
 for(const k of ['message_id','thread_id','received_at','body','companies','request_id'])assert.ok(t.inputSchema.properties[k],k);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m'},owner),/lead_email_body_or_companies_required/);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m',body:'x',companies:[{name:'A'}]},owner),/lead_email_body_or_companies_required/);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m',body:'x',received_at:'yesterday'},owner),/invalid_received_at/);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m',body:'Hello, nothing here.'},owner),/lead_email_no_leads_found/);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-b',message_id:'m',body:'x'},owner),/person_not_authorized/);
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m',body:leadFixture('bullets.txt')},{...owner,role:'viewer'}),/owner_access_required/);
 const many=Array.from({length:41},(_,i)=>({name:`Company ${i}`}));
 assert.throws(()=>validate('ingest_lead_email',{person_id:'person-a',message_id:'m',companies:many},owner),/invalid_companies/);
 // Pre-parsed companies use the same rules: a claimed tenant without a URL creates no source.
 const store=leadStore();
 const {result}=await lead.callTool('ingest_lead_email',{person_id:'person-a',message_id:'msg-pre',companies:[{name:'Example Co',ats:'ashby',tenant:'exampleco',careers_url:'https://example.test/careers'}]},owner);
 assert.equal(result.companies[0].outcome,'resolution_enqueued');assert.equal(result.companies[0].reason,'supported_provider_without_tenant');
 assert.equal(store.state().sources.length,0);
});

// #1367: manual/Gmail leads are linked to the canonical source of the requisition their URL names.
const leadLinks=await import(join(folder,'lead-intake.mjs'));
const LINK_SOURCE='00000000-0000-4000-8000-0000000000a1', LINK_COMPANY='00000000-0000-4000-8000-0000000000c1', LINK_UUID='0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
function linkTx({sources=[{id:LINK_SOURCE,company_id:LINK_COMPANY,provider_key:'ashby',tenant_key:'ExampleLabs'}],jobs=[]}={}) {
 const tx=async(strings,...v)=>{const q=strings.join('?');tx.calls.push(q);
  if(q.includes('from career.company_job_source s join career.company c')){
   // Parameters in statement order: provider, tenant, person.
   const r=sources.find(x=>x.provider_key===v[0]&&x.tenant_key.toLowerCase()===String(v[1]).toLowerCase());
   return r?[{source_id:r.id,company_id:r.company_id,canonical_name:'Example Labs',normalized_name:'example labs'}]:[];
  }
  if(q.includes('select id::text from career.job_posting where person_id')){const d=jobs.find(j=>j.person_id===v[0]&&j.job_source_id===v[1]&&j.external_job_id===v[2]&&j.id!==v[3]);return d?[{id:d.id}]:[];}
  throw new Error('unexpected query '+q);
 };tx.calls=[];return tx;
}
const leadJob=(extra={})=>({id:'00000000-0000-4000-8000-0000000000e1',url:`https://jobs.ashbyhq.com/examplelabs/${LINK_UUID.toUpperCase()}`,source:'gmail',discovered_via:null,company_id:null,job_source_id:null,external_job_id:null,...extra});
test('lead link: the manual-lead predicate matches the rows the dashboard SQL gates',()=>{
 for(const job of [{source:'gmail'},{source:'GMAIL'},{source:'user_supplied_chat'},{source:'user_submitted_lead'},{discovered_via:'email'},{source:'ashby',discovered_via:'manual'}])assert.equal(leadLinks.isManualLead(job),true,JSON.stringify(job));
 for(const job of [{source:'ashby'},{source:'greenhouse',discovered_via:'ats_sweep'},{},null])assert.equal(leadLinks.isManualLead(job),false,JSON.stringify(job));
});
test('lead link: a Gmail lead with a plain Ashby job URL links to the active source and the lower-case requisition',async()=>{
 const tx=linkTx();
 assert.deepEqual(await leadLinks.planLeadLink(tx,'person-a',leadJob()),{status:'link',provider:'ashby',tenant:'examplelabs',external_job_id:LINK_UUID,job_source_id:LINK_SOURCE,company_id:LINK_COMPANY});
 assert.equal(tx.calls.length,2);
});
test('lead link: non-leads, linked rows and URLs without one supported posting never query or link',async()=>{
 const tx=linkTx();
 assert.equal((await leadLinks.planLeadLink(tx,'person-a',leadJob({source:'ashby'}))).status,'not_manual_lead');
 assert.equal((await leadLinks.planLeadLink(tx,'person-a',leadJob({job_source_id:LINK_SOURCE,external_job_id:LINK_UUID}))).status,'already_linked');
 for(const url of ['https://jobs.ashbyhq.com/examplelabs','https://careers.example.test/jobs/1','https://examplelabs.teamtailor.com/jobs/1',null])
  assert.equal((await leadLinks.planLeadLink(tx,'person-a',leadJob({url}))).status,'no_supported_job_url',String(url));
 assert.equal(tx.calls.length,0);
});
test('lead link: unknown boards, conflicting links, another company and a held requisition stay unlinked',async()=>{
 assert.equal((await leadLinks.planLeadLink(linkTx({sources:[]}),'person-a',leadJob())).status,'no_active_source');
 assert.equal((await leadLinks.planLeadLink(linkTx(),'person-a',leadJob({job_source_id:'00000000-0000-4000-8000-0000000000a2'}))).status,'conflicting_link');
 assert.equal((await leadLinks.planLeadLink(linkTx(),'person-a',leadJob({external_job_id:'other'}))).status,'conflicting_link');
 assert.equal((await leadLinks.planLeadLink(linkTx(),'person-a',leadJob({company_id:'00000000-0000-4000-8000-0000000000c2'}))).status,'company_mismatch');
 const held=linkTx({jobs:[{id:'00000000-0000-4000-8000-0000000000e2',person_id:'person-a',job_source_id:LINK_SOURCE,external_job_id:LINK_UUID}]});
 const plan=await leadLinks.planLeadLink(held,'person-a',leadJob());
 assert.equal(plan.status,'duplicate_requisition');assert.equal(plan.duplicate_job_id,'00000000-0000-4000-8000-0000000000e2');
 // The same row re-saved is not its own duplicate; another person's row is out of scope.
 assert.equal((await leadLinks.planLeadLink(held,'person-a',leadJob({id:'00000000-0000-4000-8000-0000000000e2'}))).status,'link');
 assert.equal((await leadLinks.planLeadLink(held,'person-b',leadJob())).status,'link');
});
test('lead link: link_lead_jobs is an owner write scoped to one person with an optional dry run',()=>{
 const t=tools.find(x=>x.name==='link_lead_jobs');
 assert.ok(t);assert.deepEqual(t.inputSchema.required,['person_id','request_id']);
 assert.equal(validate('link_lead_jobs',{person_id:'person-a',request_id:'r',dry_run:true,limit:50},owner),true);
 assert.throws(()=>validate('link_lead_jobs',{person_id:'person-b',request_id:'r'},owner),/person_not_authorized/);
 assert.throws(()=>validate('link_lead_jobs',{person_id:'person-a',request_id:'r'},{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('link_lead_jobs',{person_id:'person-a',request_id:'r',dry_run:'yes'},owner),/invalid_dry_run/);
 assert.throws(()=>validate('link_lead_jobs',{person_id:'person-a',request_id:'r',limit:501},owner),/invalid_limit/);
});

// #1370: set_application_artifacts stores Drive references (IDs only) on one of the person's confirmed applications.
const ART_APP='00000000-0000-4000-8000-000000001370',ART_JOB='00000000-0000-4000-8000-000000001371';
const FOLDER='1AbCdEfGhIjKlMnOpQrStUvWxYz_folder',RESUME='1ResumeDocIdAbCdEfGhIjKlMn-0123',ANSWERS='1AnswersDocIdAbCdEfGhIjKlMn_456',NOTES='1PrepNotesDocIdAbCdEfGhIjKl_789';
test('set_application_artifacts is an owner write scoped to the person, with exactly one target and Drive IDs only',async()=>{
 const {normalizeApplicationArtifacts,driveId}=await import(join(folder,'service.mjs'));
 const t=tools.find(x=>x.name==='set_application_artifacts');
 assert.ok(t,'tool is listed');assert.deepEqual(t.inputSchema.required,['person_id','request_id']);assert.equal(t.annotations.readOnlyHint,false);
 assert.deepEqual(t.inputSchema.properties.resume_file_type.enum,['doc','pdf']);
 const args={person_id:'person-a',request_id:'art-1',application_id:ART_APP,drive_folder_id:FOLDER,resume_doc_id:RESUME,answers_doc_id:ANSWERS};
 assert.equal(validate('set_application_artifacts',args,owner),true);
 assert.equal(validate('set_application_artifacts',{person_id:'person-a',request_id:'art-2',job_id:ART_JOB,resume_doc_id:RESUME,resume_file_type:'pdf'},owner),true);
 assert.throws(()=>validate('set_application_artifacts',{...args,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('set_application_artifacts',args,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('set_application_artifacts',{...args,request_id:undefined},owner),/required_request_id/);
 assert.throws(()=>validate('set_application_artifacts',{...args,job_id:ART_JOB},owner),/application_or_job_required/);
 assert.throws(()=>validate('set_application_artifacts',{person_id:'person-a',request_id:'r',resume_doc_id:RESUME},owner),/application_or_job_required/);
 assert.throws(()=>validate('set_application_artifacts',{...args,application_id:'app-1'},owner),/invalid_application_id/);
 assert.throws(()=>validate('set_application_artifacts',{person_id:'person-a',request_id:'r',application_id:ART_APP},owner),/application_artifacts_required/);
 assert.throws(()=>validate('set_application_artifacts',{...args,resume_doc_id:'short'},owner),/invalid_resume_doc_id/);
 assert.throws(()=>validate('set_application_artifacts',{...args,answers_doc_id:'https://evil.example/document/d/'+ANSWERS},owner),/invalid_answers_doc_id/);
 assert.throws(()=>validate('set_application_artifacts',{...args,resume_file_type:'docx'},owner),/invalid_resume_file_type/);
 assert.throws(()=>validate('set_application_artifacts',{...args,resume_text:'x'},owner),/unknown_argument_resume_text/,'contents are never accepted');
 // Links are reduced to their IDs; null removes a field.
 assert.equal(driveId(`https://docs.google.com/document/d/${RESUME}/edit?usp=sharing`),RESUME);
 assert.equal(driveId(`https://drive.google.com/drive/folders/${FOLDER}`),FOLDER);
 assert.equal(driveId(`https://drive.google.com/file/d/${RESUME}/view`),RESUME);
 assert.equal(driveId(`https://drive.google.com/open?id=${ANSWERS}`),ANSWERS);
 assert.equal(driveId(`http://docs.google.com/document/d/${RESUME}`),null);
 assert.deepEqual(normalizeApplicationArtifacts({application_id:ART_APP,resume_doc_id:`https://docs.google.com/document/d/${RESUME}/edit`,answers_doc_id:null}),
  {application_id:ART_APP,job_id:null,set:{resume_doc_id:RESUME},remove:['answers_doc_id']});
 // The Interview prep & notes Doc: same parsing, null clears it.
 assert.equal(validate('set_application_artifacts',{...args,notes_doc_id:`https://docs.google.com/document/d/${NOTES}/edit`},owner),true);
 assert.throws(()=>validate('set_application_artifacts',{...args,notes_doc_id:'https://evil.example/document/d/'+NOTES},owner),/invalid_notes_doc_id/);
 assert.deepEqual(normalizeApplicationArtifacts({job_id:ART_JOB,notes_doc_id:`https://docs.google.com/document/d/${NOTES}/edit`}),{application_id:null,job_id:ART_JOB,set:{notes_doc_id:NOTES},remove:[]});
 assert.deepEqual(normalizeApplicationArtifacts({job_id:ART_JOB,notes_doc_id:null}).remove,['notes_doc_id']);
});
test('migration 038 lets artifacts hold notes_doc_id and changes no row',()=>{
 const body=readFileSync(new URL('../../../migrations/038_application_notes_doc.sql',import.meta.url),'utf8').replace(/^\s*--.*$/gm,'');
 assert.match(body,/drop constraint if exists application_artifacts_check/);
 assert.match(body,/'answers_doc_id','notes_doc_id','recorded_at'/);
 assert.match(body,/artifacts->>'notes_doc_id' ~ '\^\[A-Za-z0-9_-\]\{10,200\}\$'/);
 assert.doesNotMatch(body,/\b(insert|update|delete from|truncate|drop table|drop column)\b/i);
});
test('set_application_artifacts merges into the person\'s confirmed application and refuses anything else',async()=>{
 const queries=[];let stored={resume_doc_id:RESUME,answers_doc_id:ANSWERS},found=true;
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('select id::text,job_id::text,artifacts from career.application'))return found?[{id:ART_APP,job_id:ART_JOB,artifacts:{...stored}}]:[];
  if(q.includes('update career.application')){const remove=values[0],merge=values[1];const next={...stored};for(const k of remove)delete next[k];stored={...next,...merge};return [{id:ART_APP,job_id:ART_JOB,artifacts:stored}];}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 const r=await specialWrite(tx,'set_application_artifacts',{person_id:'person-a',request_id:'art-3',job_id:ART_JOB,drive_folder_id:`https://drive.google.com/drive/folders/${FOLDER}`,answers_doc_id:null});
 assert.equal(r.application_id,ART_APP);assert.deepEqual(r.previous_artifacts,{resume_doc_id:RESUME,answers_doc_id:ANSWERS});
 assert.equal(r.artifacts.drive_folder_id,FOLDER);assert.equal(r.artifacts.resume_doc_id,RESUME,'omitted fields are kept');assert.equal('answers_doc_id' in r.artifacts,false,'null removes a field');
 assert.match(r.artifacts.recorded_at,/^\d{4}-\d\d-\d\dT/);
 const [lookup,update]=queries;
 assert.match(lookup.q,/where person_id=\?/);assert.equal(lookup.values[0],'person-a');assert.match(lookup.q,/applied_at is not null or lower\(coalesce\(status,''\)\) not in \('planned'/);assert.match(lookup.q,/for update/);
 assert.match(update.q,/where id=\?::uuid and person_id=\?/);assert.match(update.q,/updated_at=updated_at/,'recording artifacts never moves an application between Waiting and Ghosted');
 found=false;queries.length=0;
 await assert.rejects(specialWrite(tx,'set_application_artifacts',{person_id:'person-a',request_id:'art-4',application_id:ART_APP,resume_doc_id:RESUME}),e=>e.message==='application_not_found'&&e.status===404);
 assert.equal(queries.some(x=>x.q.includes('update career.application')),false,'nothing is written');
});

// Owner-approved preference writes (owner-policy.ts).
const audit={requested_by:'owner',rationale:'Owner approved'};
const fakeTx=(rows)=>{
 const queries=[];
 const tx=async(strings,...values)=>{
  const q=strings.join('?');queries.push({q,values});
  for(const [match,result] of rows)if(q.includes(match))return typeof result==='function'?result(values):result;
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>x;tx.queries=queries;return tx;
};
const richFamilies=[{name:'Physical AI',notes:'Top priority lane',priority:0},{name:'AI Solutions Engineer',notes:'Engineered products',priority:1},'Developer Advocate'];
test('update_search_preferences accepts rich family objects and stays compatible with string lists',()=>{
 const t=tools.find(x=>x.name==='update_search_preferences');
 assert.deepEqual(t.inputSchema.required,['person_id','request_id','role_families','requested_by','rationale']);
 assert.deepEqual(t.inputSchema.properties.mode.enum,['replace','merge']);
 const base={person_id:'person-a',request_id:'pref-2',...audit};
 assert.equal(validate('update_search_preferences',{...base,role_families:[{name:'Applied AI',notes:'n',priority:1},'Data'],role_exceptions:[]},owner),true);
 assert.equal(validate('update_search_preferences',{...base,mode:'merge',role_families:[{name:'Applied AI'}]},owner),true,'merge may omit role_exceptions');
 assert.throws(()=>validate('update_search_preferences',{...base,role_families:['Applied AI']},owner),/invalid_role_exceptions/,'replace still needs the complete exception list');
 assert.throws(()=>validate('update_search_preferences',{...base,mode:'merge',role_families:[{name:'A',priority:10}]},owner),/invalid_role_families/);
 assert.throws(()=>validate('update_search_preferences',{...base,mode:'merge',role_families:[{name:'A',extra:true}]},owner),/invalid_role_families/);
 assert.throws(()=>validate('update_search_preferences',{...base,mode:'merge',role_families:[{name:'A'},'a']},owner),/invalid_role_families/);
 assert.throws(()=>validate('update_search_preferences',{...base,mode:'upsert',role_families:['A']},owner),/invalid_mode/);
 assert.throws(()=>validate('update_search_preferences',{...base,mode:'merge',role_families:['A']},{...owner,role:'viewer'}),/owner_access_required/);
});
test('replace keeps stored notes and priority for a family named by string',()=>{
 const {role_families,changes}=mergeRoleFamilies(richFamilies,['physical ai','New Lane',{name:'AI Solutions Engineer',priority:2}],'replace');
 assert.deepEqual(role_families,[richFamilies[0],'New Lane',{name:'AI Solutions Engineer',notes:'Engineered products',priority:2}]);
 assert.deepEqual(changes,{added:['New Lane'],updated:['AI Solutions Engineer'],removed:['Developer Advocate'],unchanged:1});
});
test('merge adds or updates named families and leaves every other family untouched',()=>{
 const {role_families,changes}=mergeRoleFamilies(richFamilies,[{name:'Digital Transformation Engineer',notes:'Engineering-company hybrid',priority:2},{name:'physical ai',notes:null}],'merge');
 assert.deepEqual(role_families,[{name:'physical ai',priority:0},richFamilies[1],'Developer Advocate',{name:'Digital Transformation Engineer',notes:'Engineering-company hybrid',priority:2}]);
 assert.deepEqual(changes,{added:['Digital Transformation Engineer'],updated:['physical ai'],removed:[],unchanged:2});
 assert.throws(()=>mergeRoleFamilies(Array.from({length:40},(_,i)=>'F'+i),['New'],'merge'),/too_many_role_families/);
});
test('merge write keeps ranking_policy exceptions when omitted and records an audit',async()=>{
 const tx=fakeTx([
  ['from career.job_search_profile',[{person_id:'person-a',version:4,role_families:richFamilies,ranking_policy:{role_exceptions:['Stretch'],weights:{x:1}}}]],
  ['update career.job_search_profile',v=>[{person_id:'person-a',version:5,role_families:v[0],role_exceptions:v[1].role_exceptions}]],
  ['insert into career.strategy_change',[{id:'audit-1'}]]
 ]);
 const r=await specialWrite(tx,'update_search_preferences',{person_id:'person-a',request_id:'p',mode:'merge',role_families:[{name:'AI Product Engineer',priority:1}],...audit});
 assert.equal(r.profile.version,5);assert.equal(r.profile.role_families.length,4);assert.deepEqual(r.profile.role_families.slice(0,3),richFamilies);
 const update=tx.queries.find(x=>x.q.includes('update career.job_search_profile'));
 assert.deepEqual(update.values[1],{role_exceptions:['Stretch'],weights:{x:1}});
 assert.deepEqual(r.changes.added,['AI Product Engineer']);
 assert.match(tx.queries.at(-1).q,/'owner_search_preference'/);
});
test('update_hard_filters patches only the salary gate fields and is owner-only',()=>{
 const base={person_id:'person-a',request_id:'hf-1',...audit};
 assert.equal(validate('update_hard_filters',{...base,range_max_min_usd:125000},owner),true);
 assert.throws(()=>validate('update_hard_filters',{...base,range_max_min_usd:125000},{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('update_hard_filters',{...base,range_max_min_usd:125000,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('update_hard_filters',base,owner),/hard_filter_change_required/);
 assert.throws(()=>validate('update_hard_filters',{...base,experience_filters:{}},owner),/unknown_argument_experience_filters/);
 assert.throws(()=>validate('update_hard_filters',{...base,hard_default_min_usd:1},owner),/unknown_argument_hard_default_min_usd/);
 assert.throws(()=>validate('update_hard_filters',{...base,range_max_min_usd:2000000},owner),/invalid_range_max_min_usd/);
 assert.throws(()=>validate('update_hard_filters',{...base,regional_overrides:[{region:'Northwind Valley'}]},owner),/invalid_regional_overrides/);
 assert.throws(()=>validate('update_hard_filters',{...base,regional_overrides:[{region:'Northwind Valley',target_base_usd:1},{region:'northwind valley',target_base_usd:2}]},owner),/invalid_regional_overrides/);
 assert.throws(()=>validate('update_hard_filters',{...base,regional_overrides:[{region:'Northwind Valley',target_base_usd:1,geography:'x'}]},owner),/invalid_regional_overrides/);
 assert.throws(()=>validate('update_hard_filters',{...base,range_max_min_usd:1,requested_by:' '},owner),/owner_change_audit_required/);
});
test('a new salary threshold regenerates stale rule texts and records what changed',()=>{
 const comp={range_max_min_usd:120000,target_base_usd:100000,hard_default_min_usd:100000,range_gate_rule:'old $120,000',missing_salary_rule:'old',notes:'n'};
 const plan=planCompensation(comp,{range_max_min_usd:125000,regional_overrides:[{region:'Outside Southern California',target_base_usd:130000}]});
 assert.deepEqual(plan.changed.sort(),['missing_salary_rule','range_gate_rule','range_max_min_usd','regional_overrides']);
 assert.match(plan.next.range_gate_rule,/\$125,000/);assert.match(plan.next.missing_salary_rule,/\$125,000/);
 assert.doesNotMatch(plan.next.range_gate_rule,/regional_overrides/,'a target-only override does not change the gate');
 assert.equal(plan.next.hard_default_min_usd,100000);assert.equal(plan.next.notes,'n');
 assert.deepEqual(plan.previous.range_max_min_usd,120000);assert.equal(plan.previous.regional_overrides,null);
 const regional=planCompensation(comp,{range_max_min_usd:130000,regional_overrides:[{region:'Southern California',range_max_min_usd:125000}]});
 assert.match(regional.next.range_gate_rule,/regional_overrides entry/);
 assert.deepEqual(planCompensation(comp,{range_max_min_usd:120000}).changed,[],'an unchanged threshold is a no-op');
});
test('update_hard_filters write bumps the version, keeps history and audits',async()=>{
 const tx=fakeTx([
  ['from career.job_search_profile',[{person_id:'person-a',version:7,compensation:{range_max_min_usd:120000,policy_history:[]}}]],
  ['update career.job_search_profile',v=>[{person_id:'person-a',version:8,compensation:v[0]}]],
  ['insert into career.strategy_change',[{id:'audit-2'}]]
 ]);
 const r=await specialWrite(tx,'update_hard_filters',{person_id:'person-a',request_id:'hf',range_max_min_usd:125000,...audit});
 assert.equal(r.changed,true);assert.equal(r.profile.compensation.range_max_min_usd,125000);
 assert.equal(r.profile.compensation.policy_history.length,1);assert.equal(r.profile.compensation.policy_history[0].previous.range_max_min_usd,120000);
 assert.match(tx.queries[1].q,/set version=version\+1,compensation=/);
 assert.match(tx.queries[2].q,/'owner_hard_filter','job_search_profile\.compensation'/);
 const noop=fakeTx([['from career.job_search_profile',[{person_id:'person-a',version:8,compensation:{range_max_min_usd:125000}}]]]);
 const same=await specialWrite(noop,'update_hard_filters',{person_id:'person-a',request_id:'hf2',range_max_min_usd:125000,...audit});
 assert.equal(same.changed,false);assert.equal(noop.queries.length,1,'nothing is written for an unchanged gate');
});
test('update_listing_prefilter validates patterns and merges title_keep without touching other lists',()=>{
 const base={person_id:'person-a',request_id:'lp-1',...audit};
 assert.equal(validate('update_listing_prefilter',{...base,add:{title_keep:['\\bai\\b']}},owner),true);
 assert.throws(()=>validate('update_listing_prefilter',{...base,add:{title_keep:['(']}},owner),/invalid_listing_pattern/);
 assert.throws(()=>validate('update_listing_prefilter',{...base,add:{title_keep:['x'.repeat(301)]}},owner),/invalid_listing_prefilter/);
 assert.throws(()=>validate('update_listing_prefilter',{...base,add:{prefilter_freshness:['x']}},owner),/invalid_listing_prefilter/);
 assert.throws(()=>validate('update_listing_prefilter',{...base,set:{title_keep:['a']},add:{title_keep:['b']}},owner),/invalid_listing_prefilter/);
 assert.throws(()=>validate('update_listing_prefilter',{...base,mode:'shadow'},owner),/invalid_mode/);
 assert.equal(validate('update_listing_prefilter',{...base,mode:'enforce'},owner),true,'enforce is an owner-selectable mode');
 assert.throws(()=>validate('update_listing_prefilter',base,owner),/listing_prefilter_change_required/);
 assert.throws(()=>validate('update_listing_prefilter',{...base,add:{title_keep:['a']}},{...owner,role:'viewer'}),/owner_access_required/);
 const current={mode:'report',title_include:['engineer'],title_exclude:['manufacturing','mechanical']};
 const plan=planListingPrefilter(current,{set:{},add:{title_keep:['\\bai\\b','\\bai\\b','digital twin']},remove:{title_exclude:['missing']}});
 assert.deepEqual(plan.next,{...current,title_keep:['\\bai\\b','digital twin']});
 assert.deepEqual(plan.changes.title_keep,{added:['\\bai\\b','digital twin'],count:2});
 assert.deepEqual(plan.changes.title_exclude,{removed:[],not_found:['missing'],count:2});
 assert.equal(planListingPrefilter(plan.next,{set:{},add:{title_keep:['digital twin']},remove:{}}).changed,false);
 assert.throws(()=>planListingPrefilter({mode:'report',title_include:['x']},{set:{title_include:[]},add:{},remove:{}}),/invalid_listing_prefilter/,'an empty policy is refused');
 assert.throws(()=>planListingPrefilter(null,{set:{},add:{title_include:['x']},remove:{}}),/listing_prefilter_mode_required/);
 assert.equal(planListingPrefilter({mode:'report',title_include:['x']},{mode:'off',set:{},add:{},remove:{}}).next.mode,'off');
});
test('update_listing_prefilter write changes only source_policy.listing_prefilter',async()=>{
 const sp={prefilter_freshness:true,verification:'v',listing_prefilter:{mode:'report',title_include:['engineer']}};
 const tx=fakeTx([
  ['from career.job_search_profile',[{person_id:'person-a',version:3,source_policy:sp}]],
  ['update career.job_search_profile',v=>[{person_id:'person-a',version:4,listing_prefilter:v[0].listing_prefilter}]],
  ['insert into career.strategy_change',[{id:'audit-3'}]]
 ]);
 const r=await specialWrite(tx,'update_listing_prefilter',{person_id:'person-a',request_id:'lp',add:{title_keep:['\\bai\\b']},...audit});
 const written=tx.queries[1].values[0];
 assert.equal(written.prefilter_freshness,true);assert.equal(written.verification,'v');
 assert.deepEqual(written.listing_prefilter,{mode:'report',title_include:['engineer'],title_keep:['\\bai\\b']});
 assert.equal(r.profile.version,4);assert.match(tx.queries[2].q,/'owner_listing_prefilter'/);
});
test('update_application_answers refuses credential-like keys and bad values',()=>{
 const base={person_id:'person-a',request_id:'aa-1',...audit};
 assert.equal(validate('update_application_answers',{...base,answers:{current_location_display:'Somewhere, CA',willing_to_relocate:true}},owner),true);
 for(const key of ['password','workday_password','api_key','apiKey','auth_token','client_secret','credentials','accounts','session_cookie','otp','mfa_code','ssn','security_answer'])
  assert.equal(isCredentialKey(key),true,key);
 for(const key of ['work_authorized_us','email_security_codes','location_rule','current_location','knows_current_employees','salary_expectation'])
  assert.equal(isCredentialKey(key),false,key);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{workday_password:'x'}},owner),/credential_key_not_allowed/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{portal:{login:{token:'x'}}}},owner),/credential_key_not_allowed/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{note:'-----BEGIN RSA PRIVATE KEY-----'}},owner),/credential_value_not_allowed/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{'Bad Key':'x'}},owner),/invalid_application_answer_key/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{long:'x'.repeat(4001)}},owner),/invalid_application_answer/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{deep:{a:{b:{c:{d:{e:1}}}}}}},owner),/invalid_application_answer/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{}},owner),/invalid_answers/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:Object.fromEntries(Array.from({length:26},(_,i)=>['k'+i,'v']))},owner),/invalid_answers/);
 assert.throws(()=>validate('update_application_answers',{...base,answers:{a:'b'}},{...owner,role:'viewer'}),/owner_access_required/);
});
test('update_application_answers merges shallowly and returns values for changed keys only',async()=>{
 const sheet={phone:'555-0100',location_rule:'old rule',current_location_display:'Old',untouched:{a:1}};
 const plan=planApplicationAnswers(sheet,{location_rule:'new rule',current_location_display:'Old',new_key:'v',phone:null,absent:null});
 assert.deepEqual(plan.next,{location_rule:'new rule',current_location_display:'Old',untouched:{a:1},new_key:'v'});
 assert.deepEqual(plan.changed,['location_rule','new_key']);assert.deepEqual(plan.removed,['phone']);assert.deepEqual(plan.unchanged,['current_location_display','absent']);
 assert.deepEqual(plan.before,{location_rule:'old rule',new_key:null,phone:'555-0100'});assert.deepEqual(plan.after,{location_rule:'new rule',new_key:'v'});
 const tx=fakeTx([
  ['from career.person_workspace',[{person_id:'person-a',config:{auto_apply:{enabled:true},application_answers:sheet}}]],
  ['update career.person_workspace',[{person_id:'person-a',updated_at:'now'}]],
  ['insert into career.strategy_change',[{id:'audit-4'}]]
 ]);
 const r=await specialWrite(tx,'update_application_answers',{person_id:'person-a',request_id:'aa',answers:{location_rule:'new rule'},...audit});
 assert.deepEqual(r.changed_keys,['location_rule']);assert.deepEqual(r.before,{location_rule:'old rule'});assert.deepEqual(r.after,{location_rule:'new rule'});
 assert.equal(JSON.stringify(r).includes('555-0100'),false,'unchanged values are never echoed');
 assert.match(tx.queries[1].q,/jsonb_set\(coalesce\(config,'\{\}'::jsonb\),'\{application_answers\}'/,'only the answer sheet key of config is replaced');
 assert.equal(JSON.stringify(tx.queries[2].values).includes('555-0100'),false,'the audit row holds changed keys only');
 assert.match(tx.queries[2].q,/'owner_application_answers'/);
});
test('update_application_answers merges question_bank_answers per entry and checks bank keys',()=>{
 const base={person_id:'person-a',request_id:'aa-qb',...audit};
 const ok=answers=>validate('update_application_answers',{...base,answers},owner);
 assert.equal(ok({question_bank_answers:{do_you_require_work_auth_sponsorship:false,why_us:'Fictional.',languages_spoken:['English'],years_of_python:4}}),true,'bank keys come from labels, so words like auth are fine');
 assert.throws(()=>ok({question_bank_answers:{'Bad Key':'x'}}),/invalid_question_bank_key/);
 assert.throws(()=>ok({question_bank_answers:{portal_password:'x'}}),/credential_key_not_allowed/);
 assert.throws(()=>ok({question_bank_answers:{nested:{a:1}}}),/invalid_application_answer/);
 assert.throws(()=>ok({question_bank_answers:{note:'-----BEGIN RSA PRIVATE KEY-----'}}),/credential_value_not_allowed/);
 assert.throws(()=>ok({question_bank_answers:{}}),/invalid_question_bank_answers/);
 assert.throws(()=>ok({question_bank_answers:'yes'}),/invalid_question_bank_answers/);
 assert.throws(()=>ok({question_bank_answers:Object.fromEntries(Array.from({length:51},(_,i)=>['q'+i,'v']))}),/invalid_question_bank_answers/);
 const plan=planApplicationAnswers({phone:'555-0100',question_bank_answers:{a:'old',b:true,c:'keep'}},{question_bank_answers:{a:'new',b:null,c:'keep',d:3,absent:null}});
 assert.deepEqual(plan.next,{phone:'555-0100',question_bank_answers:{a:'new',c:'keep',d:3}});
 assert.deepEqual(plan.before,{question_bank_answers:{a:'old',b:true,d:null}});assert.deepEqual(plan.after,{question_bank_answers:{a:'new',d:3}});
 assert.deepEqual(plan.changed,['question_bank_answers']);
 assert.deepEqual(planApplicationAnswers({question_bank_answers:{a:'x'}},{question_bank_answers:{a:'x',z:null}}).unchanged,['question_bank_answers']);
 const last=planApplicationAnswers({question_bank_answers:{a:'x'}},{question_bank_answers:{a:null}});
 assert.deepEqual([last.next,last.removed],[{},['question_bank_answers']]);
 assert.deepEqual(planApplicationAnswers({question_bank_answers:{a:'x'}},{question_bank_answers:null}).removed,['question_bank_answers'],'null still removes the whole key');
});
const QB_JOB='00000000-0000-4000-8000-0000000000aa';
test('question bank tools: schemas, routing and validation',()=>{
 const rec=tools.find(t=>t.name==='record_application_questions'),get=tools.find(t=>t.name==='get_application_question_bank');
 assert.deepEqual(rec.inputSchema.required,['person_id','request_id','job_id','provider','questions']);
 assert.deepEqual(Object.keys(rec.inputSchema.properties).sort(),['job_id','person_id','provider','questions','request_id']);
 assert.equal(rec.inputSchema.properties.questions.maxItems,200);assert.equal(rec.annotations.readOnlyHint,false);
 assert.equal(get.annotations.readOnlyHint,true);assert.deepEqual(get.inputSchema.properties.status.enum,['unanswered','answered','all']);
 assert.deepEqual(get.inputSchema.required,['person_id']);
 const base={person_id:'person-a',request_id:'q-1',job_id:QB_JOB,provider:'greenhouse',questions:[{label:'Do you require sponsorship?',type:'select',required:true,options:['Yes','No']}]};
 assert.equal(validate('record_application_questions',base,owner),true);
 assert.equal(validate('record_application_questions',{...base,questions:[]},owner),true,'an empty list records that the job was checked');
 assert.throws(()=>validate('record_application_questions',{...base,questions:Array.from({length:201},(_,i)=>({label:'q'+i}))},owner),/invalid_questions/);
 assert.throws(()=>validate('record_application_questions',{...base,questions:[{label:'x'.repeat(501)}]},owner),/invalid_question_label/);
 assert.throws(()=>validate('record_application_questions',{...base,provider:'Not A Provider'},owner),/invalid_provider/);
 assert.throws(()=>validate('record_application_questions',{...base,request_id:undefined},owner),/required_request_id/);
 assert.throws(()=>validate('record_application_questions',{...base,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('record_application_questions',base,{...owner,role:'viewer'}),/owner_access_required/);
 assert.equal(validate('get_application_question_bank',{person_id:'person-a',status:'all',include_demographic:true,limit:50},{...owner,role:'viewer'}),false);
 assert.throws(()=>validate('get_application_question_bank',{person_id:'person-a',status:'open'},owner),/invalid_question_bank_status/);
 assert.match(serviceSource,/if\(name==='record_application_questions'\)return recordApplicationQuestions\(tx,a\)/);
 assert.match(serviceSource,/config->'application_question_bank' as bank,config->'application_answers' as answers from career\.person_workspace where person_id=\$\{p\} and active/);
});
test('record_application_questions merges into config.application_question_bank only and stamps the job',async()=>{
 const stored={schema_version:1,questions:{gender:{key:'gender',label:'Gender',variants:[],type:'select',options:[],required_seen:false,seen_count:1,providers:['lever'],jobs:['00000000-0000-4000-8000-0000000000bb'],first_seen:'2026-10-01T00:00:00.000Z',last_seen:'2026-10-01T00:00:00.000Z',category:'demographic'}}};
 const tx=fakeTx([
  ['from career.person_workspace',[{bank:stored}]],
  ['update career.person_workspace',[]],
  ['update career.job_posting',[{id:QB_JOB}]]
 ]);
 const r=await specialWrite(tx,'record_application_questions',{person_id:'person-a',request_id:'q-2',job_id:QB_JOB,provider:'greenhouse',
  questions:[{label:'Do you require sponsorship?',type:'select',required:true,options:['Yes','No']},{label:'Gender*',type:'select',demographic:true}]});
 assert.deepEqual([r.recorded,r.new_keys,r.updated_keys,r.dropped_keys,r.bank_size],[2,['do_you_require_sponsorship'],['gender'],[],2]);
 assert.match(tx.queries[0].q,/for update/);
 assert.match(tx.queries[1].q,/jsonb_set\(coalesce\(config,'\{\}'::jsonb\),'\{application_question_bank\}'/,'only the bank key of config is replaced');
 const bank=tx.queries[1].values[0];
 assert.equal(bank.questions.gender.seen_count,2);assert.deepEqual(bank.questions.gender.variants,['Gender*']);
 assert.equal(bank.questions.do_you_require_sponsorship.required_seen,true);
 assert.match(tx.queries[2].q,/description_snapshot=coalesce\(description_snapshot,'\{\}'::jsonb\)\|\|/);
 assert.deepEqual(Object.keys(tx.queries[2].values[0]).sort(),['_questions_count','_questions_harvested_at','_questions_provider']);
 assert.equal(tx.queries[2].values[0]._questions_count,2);
 const missing=fakeTx([['from career.person_workspace',[{bank:null}]],['update career.person_workspace',[]],['update career.job_posting',[]]]);
 await assert.rejects(specialWrite(missing,'record_application_questions',{person_id:'person-a',request_id:'q-3',job_id:QB_JOB,provider:'lever',questions:[]}),/job_person_mismatch/);
 const inactive=fakeTx([['from career.person_workspace',[]]]);
 await assert.rejects(specialWrite(inactive,'record_application_questions',{person_id:'person-a',request_id:'q-4',job_id:QB_JOB,provider:'lever',questions:[]}),/person_workspace_inactive/);
});
test('update_auto_apply is an owner-only audited write with a boolean enabled, an optional ISO until and optional gates',()=>{
 const t=tools.find(x=>x.name==='update_auto_apply');
 assert.deepEqual(t.inputSchema.required,['person_id','request_id','requested_by','rationale']);
 assert.deepEqual(Object.keys(t.inputSchema.properties).sort(),['enabled','gates','person_id','rationale','request_id','requested_by','until']);
 assert.equal(t.annotations.readOnlyHint,false);
 const base={person_id:'person-a',request_id:'ap-1',...audit};
 assert.equal(validate('update_auto_apply',{...base,enabled:false},owner),true);
 assert.equal(validate('update_auto_apply',{...base,enabled:true,until:'2026-11-01T00:00:00Z'},owner),true);
 assert.equal(validate('update_auto_apply',{...base,enabled:false,until:null},owner),true,'null clears until');
 assert.throws(()=>validate('update_auto_apply',{...base},owner),/auto_apply_change_required/,'something must change');
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:'false'},owner),/invalid_enabled/);
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false,until:'next week'},owner),/invalid_until/);
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false,until:'2026-11-01'},owner),/invalid_until/,'a time and zone are required');
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false,until:5},owner),/invalid_until/);
 assert.throws(()=>validate('update_auto_apply',{person_id:'person-a',request_id:'ap-1',enabled:false},owner),/required_requested_by/);
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false,rationale:'  '},owner),/owner_change_audit_required/);
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false,extra:1},owner),/unknown_argument_extra/);
 assert.throws(()=>validate('update_auto_apply',{...base,enabled:false},{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('update_auto_apply',{...base,person_id:'person-b',enabled:false},owner),/person_not_authorized/);
 assert.equal(normalizeAutoApply({...base,enabled:true,until:'2026-11-01T09:00:00+02:00'}).until,'2026-11-01T07:00:00.000Z');
});
test('planAutoApply merges, keeps unknown keys and stamps only the transition it makes',()=>{
 const at='2026-10-17T12:00:00.000Z';
 const input=(o)=>({hasUntil:false,until:null,requested_by:'owner',rationale:'Pause for review',...o});
 const off=planAutoApply({enabled:true,enabled_at:'old',daily_cap:5},input({enabled:false}),at);
 assert.equal(off.changed,true);assert.equal(off.previous_enabled,true);
 assert.deepEqual(off.next,{enabled:false,enabled_at:'old',daily_cap:5,updated_at:at,updated_by:'owner',disabled_at:at,disabled_by:'owner',disabled_reason:'Pause for review'});
 const on=planAutoApply(off.next,input({enabled:true,hasUntil:true,until:'2026-11-01T00:00:00.000Z',rationale:'Resume'}),at);
 assert.equal(on.previous_enabled,false);
 assert.equal(on.next.enabled_at,at);assert.equal(on.next.enabled_by,'owner');assert.equal(on.next.until,'2026-11-01T00:00:00.000Z');
 assert.equal(on.next.disabled_reason,'Pause for review','the last pause is kept for history');assert.equal(on.next.daily_cap,5);
 assert.equal(planAutoApply({enabled:false},input({enabled:false}),at).changed,false,'an unchanged call writes nothing');
 assert.equal(planAutoApply({enabled:false},input({enabled:false,hasUntil:true,until:null}),at).changed,false,'clearing an absent until is a no-op');
 const missing=planAutoApply(null,input({enabled:false}),at);
 assert.equal(missing.changed,true,'a missing policy becomes an explicit false');assert.equal(missing.previous_enabled,false);assert.equal(missing.next.disabled_at,at);
 const untilOnly=planAutoApply({enabled:true,until:'2026-11-01T00:00:00.000Z',enabled_at:'old'},input({enabled:true,hasUntil:true,until:null}),at);
 assert.equal(untilOnly.changed,true);assert.equal(untilOnly.next.until,null);assert.equal(untilOnly.next.enabled_at,'old','no transition, no new enabled stamp');
});
test('update_auto_apply sets careful-apply gates with typed, ranged values and never touches enabled unless asked',()=>{
 const base={person_id:'person-a',request_id:'ap-g',...audit};
 assert.equal(validate('update_auto_apply',{...base,gates:{min_fit:90,daily_cap:2,timezone:'America/Los_Angeles',requires_owner_approval:true}},owner),true,'gates alone are a change');
 assert.equal(validate('update_auto_apply',{...base,gates:{weekly_cap:null}},owner),true,'null resets a gate to its default');
 const bad=(gates,re)=>assert.throws(()=>validate('update_auto_apply',{...base,gates},owner),re);
 bad({},/invalid_gates/);
 bad({min_fit:101},e=>e.message==='invalid_gates'&&e.details.problems[0].problem==='out_of_range_0_100');
 bad({min_fit:'85'},e=>e.details.problems[0].problem==='expected_integer');
 bad({daily_cap:2.5},/invalid_gates/);
 bad({daily_cap:-1},/invalid_gates/);
 bad({duplicate_window_days:7},e=>e.details.problems[0].key==='duplicate_window_days','the duplicate window cannot be shrunk below 30 days');
 bad({requires_owner_approval:'yes'},e=>e.details.problems[0].problem==='expected_boolean');
 bad({timezone:'Mars/Base'},e=>e.details.problems[0].problem==='expected_iana_timezone');
 bad({auto_submit:true},e=>e.details.problems[0].problem==='unknown_gate');
 assert.throws(()=>validate('update_auto_apply',{...base,gates:[1]},owner),/invalid_gates/);
 const n=normalizeAutoApply({...base,gates:{min_fit:90,weekly_cap:null}});
 assert.equal(n.hasEnabled,false);assert.equal(n.enabled,undefined);assert.deepEqual(n.gates,{min_fit:90,weekly_cap:null});
 const at='2026-10-18T00:00:00.000Z';
 const plan=planAutoApply({enabled:false,weekly_cap:20,disabled_at:'old'},n,at);
 assert.equal(plan.changed,true);assert.deepEqual(plan.changed_gates,['min_fit','weekly_cap']);
 assert.deepEqual(plan.next,{enabled:false,min_fit:90,disabled_at:'old',updated_at:at,updated_by:audit.requested_by},'enabled untouched, weekly_cap reset, no transition stamps');
 assert.equal(planAutoApply({enabled:false,min_fit:90},normalizeAutoApply({...base,gates:{min_fit:90,weekly_cap:null}}),at).changed,false,'unchanged gates write nothing');
});
test('resolveApplyGates applies defaults and fails closed on an invalid stored gate',()=>{
 assert.deepEqual(resolveApplyGates(null).gates,APPLY_GATE_DEFAULTS);
 assert.deepEqual(APPLY_GATE_DEFAULTS,{requires_owner_approval:true,min_fit:85,max_posting_age_days:60,min_description_chars:800,daily_cap:3,weekly_cap:10,
  company_max_per_14_days:1,company_max_per_90_days:2,duplicate_window_days:180,senior_title_max_years:3,rejection_cooldown_days:60,timezone:'UTC'});
 assert.equal(resolveApplyGates({enabled:true,min_fit:70}).gates.min_fit,70);
 const r=resolveApplyGates({enabled:true,daily_cap:'5'});
 assert.deepEqual(r.invalid,[{key:'daily_cap',problem:'expected_integer'}]);
 const e=evaluateApplyGates({policy:{enabled:true,daily_cap:'5'},candidates:[gateCandidate()],window:GATE_WINDOW});
 assert.equal(e.eligible,0);assert.deepEqual(e.decisions[0].reasons,['gate_config_invalid']);
});
// Gate-by-gate: one passing job, then one change per case. Times are relative to GATE_WINDOW.now.
const gate=(over={},{policy={enabled:true},history=[]}={})=>evaluateApplyGates({policy,candidates:[gateCandidate(over)],history,window:GATE_WINDOW}).decisions[0];
const past=(daysAgo,over={})=>({kind:'application',task_id:null,job_id:`00000000-0000-4000-8000-${String(Math.round(daysAgo*1000)).padStart(12,'0')}`,company:'Other Co',company_id:null,
 title:'Analyst',location:'Remote',url:null,job_identity_key:null,at:new Date(GATE_WINDOW.now.getTime()-daysAgo*86400000),...over});
test('apply gate: the baseline candidate passes every gate',()=>{
 assert.deepEqual(gate(),{task_id:TASK_ID,job_id:TASK_JOB,company:'Example Corp',title:'Engineer',fit_score:90,eligible:true,reasons:[]});
});
test('apply gate: owner approval is required by default; a rejection always blocks',()=>{
 assert.deepEqual(gate({apply_approved_at:null}).reasons,['not_owner_approved']);
 assert.deepEqual(gate({apply_approved_at:'  '}).reasons,['not_owner_approved'],'a blank stamp is not an approval');
 assert.deepEqual(gate({apply_rejected_at:'2026-10-14T09:30:00Z'}).reasons,['owner_rejected'],'rejected wins over approved');
 assert.equal(gate({apply_approved_at:null},{policy:{enabled:true,requires_owner_approval:false}}).eligible,true,'the owner can turn approval off');
 assert.deepEqual(gate({apply_approved_at:null,apply_rejected_at:'2026-10-14T09:30:00Z'},{policy:{enabled:true,requires_owner_approval:false}}).reasons,['owner_rejected']);
});
test('apply gate: min_fit',()=>{
 assert.deepEqual(gate({fit_score:84}).reasons,['fit_below_min']);
 assert.deepEqual(gate({fit_score:null}).reasons,['fit_below_min'],'an unscored job never passes');
 assert.equal(gate({fit_score:'85'}).eligible,true,'numeric strings from Postgres compare as numbers; 85 is enough');
 assert.deepEqual(gate({fit_score:68}).reasons,['fit_below_min'],'the audited 55-68 applications are refused');
 assert.equal(gate({fit_score:70},{policy:{enabled:true,min_fit:70}}).eligible,true);
});
test('apply gate: max_posting_age_days uses the source posting date, then posted_at, first_seen_at, discovered_at',()=>{
 assert.deepEqual(gate({source_posted_at:new Date('2026-08-14T09:59:00Z')}).reasons,['posting_too_old']);
 assert.equal(gate({source_posted_at:new Date('2026-08-15T10:00:00Z')}).eligible,true,'exactly 60 days passes');
 assert.deepEqual(gate({source_posted_at:null,posted_at:'2026-06-01T00:00:00Z'}).reasons,['posting_too_old']);
 assert.equal(gate({source_posted_at:null,first_seen_at:null,discovered_at:new Date('2026-10-10T00:00:00Z')}).eligible,true);
 assert.deepEqual(gate({source_posted_at:null,discovered_at:null}).reasons,['posting_too_old'],'an unknown age never passes');
});
test('apply gate: min_description_chars',()=>{
 assert.deepEqual(gate({description_chars:799}).reasons,['description_too_short']);
 assert.deepEqual(gate({description_chars:null}).reasons,['description_too_short']);
 assert.equal(gate({description_chars:'800'}).eligible,true);
});
test('apply gate: senior titles need stored evidence of a minimum of senior_title_max_years years or fewer',()=>{
 for(const title of ['Senior Software Engineer','Sr. Data Engineer','Sr Analyst','Staff Engineer','Tech Lead','Principal Scientist','Engineering Manager','Director of Data','Head of ML'])
  assert.deepEqual(gate({title}).reasons,['senior_title'],title);
 for(const title of ['Software Engineer II','Leadership Program Analyst','Managerial Accountant Trainee'])assert.equal(gate({title}).eligible,true,title);
 assert.equal(gate({title:'Senior Analyst',experience_years_required:3}).eligible,true,'3 years required is within the policy');
 assert.equal(gate({title:'Senior Analyst',experience_years_required:'2'}).eligible,true);
 assert.deepEqual(gate({title:'Senior Analyst',experience_years_required:5}).reasons,['senior_title']);
 assert.equal(gate({title:'Senior Analyst',experience_years_required:5},{policy:{enabled:true,senior_title_max_years:5}}).eligible,true);
});
test('apply gate: duplicates by job, identity key, URL, or company + normalized title + location within 180 days',()=>{
 assert.deepEqual(gate({},{history:[past(400,{job_id:TASK_JOB})]}).reasons,['duplicate_application'],'the same job row');
 assert.deepEqual(gate({},{history:[past(30,{job_identity_key:'greenhouse:example:1'})]}).reasons,['duplicate_application'],'the same identity key');
 assert.deepEqual(gate({},{history:[past(100,{url:'https://www.boards.greenhouse.io/example/jobs/1/'})]}).reasons,['duplicate_application'],'the same URL');
 const gmail=past(100,{company:'EXAMPLE CORP, Inc.',title:'Engineer!',location:'remote'});
 assert.deepEqual(gate({},{history:[gmail]}).reasons,['duplicate_application'],'a Gmail-recorded application with case/punctuation differences');
 assert.equal(gate({},{history:[past(181,{company:'Example Corp',title:'Engineer',location:'Remote'})]}).eligible,true,'older than the window');
 assert.equal(gate({},{history:[past(100,{company:'Example Corp',title:'Engineer',location:'New York'})]}).eligible,true,'another location is another role');
 assert.deepEqual(gate({},{history:[past(0.1,{kind:'lease',task_id:'other-task',company:'Example Corp',title:'Engineer',location:'Remote'})]}).reasons,
  ['duplicate_application','company_14_day_limit'],'a live lease on a twin posting blocks too');
});
test('apply gate: at most 1 application per company per 14 days and 2 per 90 days',()=>{
 assert.deepEqual(gate({},{history:[past(13,{company:'Example Corp',title:'Analyst'})]}).reasons,['company_14_day_limit']);
 assert.equal(gate({},{history:[past(15,{company:'Example Corp',title:'Analyst'})]}).eligible,true);
 assert.deepEqual(gate({},{history:[past(20,{company:'example corp.',title:'Analyst'}),past(80,{company:'Example Corporation',title:'Scientist'})]}).reasons,['company_90_day_limit'],'normalized company names');
 assert.deepEqual(gate({company_id:'c-1',company:'Example'},{history:[past(5,{company_id:'c-1',company:'Example Holdings',title:'Analyst'})]}).reasons,['company_14_day_limit'],'company_id matches');
 assert.equal(gate({},{history:[past(5,{company:'Example Labs',title:'Analyst'})]}).eligible,true,'a different employer');
 assert.equal(gate({},{history:[past(5,{company:'Example Corp',title:'Analyst'})],policy:{enabled:true,company_max_per_14_days:2,company_max_per_90_days:3}}).eligible,true);
});
test('apply gate: an operator/owner _apply_block_reason always blocks; blank or non-string does not',()=>{
 assert.deepEqual(gate({apply_block_reason:'Recruiter said the role is filled internally'}).reasons,['operator_block']);
 assert.deepEqual(gate({apply_block_reason:'Do not apply',apply_rejected_at:'2026-10-14T09:30:00Z'}).reasons,['owner_rejected','operator_block']);
 assert.deepEqual(gate({apply_block_reason:'x'},{policy:{enabled:true,requires_owner_approval:false}}).reasons,['operator_block']);
 for(const v of ['','   ',null,undefined,42,{}])assert.equal(gate({apply_block_reason:v}).eligible,true,JSON.stringify(v));
});
test('apply gate: a rejection from the same company within rejection_cooldown_days blocks',()=>{
 // Two applications at 120 and 200 days stay below every count limit, so only the rejection gate can fire.
 const rejected=(daysAgo,over={})=>past(120,{company:'Example Corp',title:'Analyst',status:'rejected',rejected_at:new Date(GATE_WINDOW.now.getTime()-daysAgo*86400000),...over});
 assert.deepEqual(gate({},{history:[rejected(10)]}).reasons,['company_recent_rejection']);
 assert.deepEqual(gate({},{history:[rejected(59.9,{company:'EXAMPLE CORP, Inc.'})]}).reasons,['company_recent_rejection'],'the company identity rules of the company limits');
 assert.deepEqual(gate({company_id:'c-1',company:'Example'},{history:[rejected(5,{company_id:'c-1',company:'Example Holdings'})]}).reasons,['company_recent_rejection'],'company_id matches');
 assert.equal(gate({},{history:[rejected(61)]}).eligible,true,'outside the default 60 days');
 assert.deepEqual(gate({},{history:[rejected(61)],policy:{enabled:true,rejection_cooldown_days:90}}).reasons,['company_recent_rejection']);
 assert.equal(gate({},{history:[rejected(1)],policy:{enabled:true,rejection_cooldown_days:0}}).eligible,true,'0 turns the gate off');
 assert.equal(gate({},{history:[rejected(1,{company:'Example Labs'})]}).eligible,true,'another employer');
 assert.deepEqual(gate({},{history:[rejected(1,{status:'applied'})]}).reasons,['company_recent_rejection'],'a rejection event counts whatever the status');
 assert.equal(gate({},{history:[past(120,{company:'Example Corp',title:'Analyst',status:'applied',rejected_at:null})]}).eligible,true,'no rejection');
 assert.deepEqual(gate({},{history:[past(120,{company:'Example Corp',title:'Analyst',status:'Rejected',rejected_at:null})]}).reasons,['company_recent_rejection'],'a rejected status without a time fails safe');
 assert.equal(gate({},{history:[rejected(1,{kind:'lease',task_id:'t-9',at:new Date(GATE_WINDOW.now.getTime()-120*86400000)})]}).eligible,true,'a lease is never a rejection');
 for(const v of [-1,366,'60',1.5])assert.deepEqual(resolveApplyGates({rejection_cooldown_days:v}).invalid.map(x=>x.key),['rejection_cooldown_days'],String(v));
 assert.equal(APPLY_GATE_REASONS.company_recent_rejection.length>0&&APPLY_GATE_REASONS.operator_block.length>0,true);
});
test('apply gate: daily and weekly caps count submitted applications and live leases in the person timezone window',()=>{
 const today=[past(0.1),past(0.2),past(0.3)];
 assert.deepEqual(gate({},{history:today}).reasons,['daily_cap_reached']);
 assert.equal(gate({},{history:today.slice(0,2)}).eligible,true);
 assert.deepEqual(gate({},{history:[past(0.1),past(0.2,{kind:'lease',task_id:'t2'}),past(0.3,{kind:'lease',task_id:'t3'})]}).reasons,['daily_cap_reached'],'live leases count');
 assert.equal(gate({},{history:[past(0.5),past(0.5),past(0.5)]}).eligible,true,'yesterday (before day_start) does not count today');
 const unlinked=(d)=>past(d,{job_id:null,company:null,title:null,location:null});
 assert.deepEqual(gate({},{history:[unlinked(0.1),unlinked(0.2),unlinked(0.3)]}).reasons,['daily_cap_reached'],'applications with no linked job still count');
 const week=Array.from({length:10},(_,i)=>past(1+i*0.5));
 assert.deepEqual(gate({},{history:week}).reasons,['weekly_cap_reached']);
 const e=evaluateApplyGates({policy:{enabled:true},candidates:[gateCandidate()],history:week,window:GATE_WINDOW});
 assert.deepEqual(e.caps.weekly,{cap:10,used:10,remaining:0,window_start:'2026-10-08T00:00:00.000Z'});
 assert.equal(gate({},{history:week.slice(0,9)}).eligible,true);
 assert.deepEqual(gate({},{history:[],policy:{enabled:true,daily_cap:0}}).reasons,['daily_cap_reached'],'a zero cap leases nothing');
});
test('apply gates: every reason is reported and summarized for blocked_summary',()=>{
 const e=evaluateApplyGates({policy:{enabled:true},window:GATE_WINDOW,history:[],candidates:[
  gateCandidate(),
  gateCandidate({task_id:'t-2',job_id:'j-2',title:'Senior Engineer',fit_score:60,apply_approved_at:null}),
  gateCandidate({task_id:'t-3',job_id:'j-3',description_chars:10})]});
 assert.equal(e.candidates,3);assert.equal(e.eligible,1);assert.equal(e.blocked,2);
 assert.deepEqual(e.by_reason,{not_owner_approved:1,fit_below_min:1,senior_title:1,description_too_short:1});
 const s=gateSummary(e);
 assert.equal(s.decisions,undefined);assert.deepEqual(s.blocked_jobs.map(b=>b.task_id),['t-2','t-3']);
 assert.deepEqual(s.blocked_jobs[0].reasons,['not_owner_approved','fit_below_min','senior_title']);
 assert.equal(s.gates.min_fit,85);assert.equal(s.caps.timezone,'UTC');
});
test('lease_application_task leases the best eligible task, never a blocked one, and refuses the whole audit pattern',async()=>{
 const BLOCKED='00000000-0000-4000-8000-0000000000c3';
 const {tx,state}=taskTx({candidates:[gateCandidate({task_id:BLOCKED,fit_score:99,apply_approved_at:null}),gateCandidate()]});
 const r=await specialWrite(tx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'});
 assert.equal(r.task.id,TASK_ID);
 assert.deepEqual(state.queries.find(x=>x.q.includes('update career.application_task u')).values[3],[TASK_ID],'only eligible ids reach the lease');
 // Three submitted today: the daily cap refuses even an approved, high-fit job.
 const {tx:capTx,state:capState}=taskTx({history:[past(0.1),past(0.2),past(0.3)]});
 const capped=await specialWrite(capTx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1'});
 assert.equal(capped.task,null);assert.deepEqual(capped.blocked_summary.by_reason,{daily_cap_reached:1});
 assert.deepEqual(capped.blocked_summary.caps.daily,{cap:3,used:3,remaining:0,window_start:'2026-10-14T00:00:00.000Z'});
 assert.ok(!capState.queries.some(x=>x.q.includes('update career.application_task u')));
 // The facts query is person-scoped and passes the provider filter and gate timezone.
 const {tx:pTx,state:pState}=taskTx({policy:{enabled:true,timezone:'Europe/Lisbon'}});
 await specialWrite(pTx,'lease_application_task',{person_id:'person-a',lease_owner:'agent-1',provider:'workday'});
 assert.ok(pState.queries.find(x=>x.q.includes('as day_start')).values.every(v=>v==='Europe/Lisbon'));
 const facts=pState.queries.find(x=>x.q.includes('left join career.application_task t on'));
 assert.ok(facts.values.includes('person-a')&&facts.values.includes('workday'));
 const hist=pState.queries.find(x=>x.q.includes("'application' as kind"));
 assert.ok(hist.values.includes(180),'history covers the duplicate window');assert.match(hist.q,/status='leased' and t\.lease_expires_at>now\(\)/,'live leases count');
});
test('update_auto_apply locks the workspace row, replaces only config.auto_apply and audits the change',async()=>{
 const tx=fakeTx([
  ['from career.person_workspace',[{person_id:'person-a',auto_apply:{enabled:true,daily_cap:5},now:new Date('2026-10-17T12:00:00Z')}]],
  ['update career.person_workspace',v=>[{person_id:'person-a',updated_at:'now',auto_apply:v[0]}]],
  ['insert into career.strategy_change',[{id:'audit-5'}]]
 ]);
 const r=await specialWrite(tx,'update_auto_apply',{person_id:'person-a',request_id:'ap',enabled:false,...audit});
 assert.match(tx.queries[0].q,/for update/);
 assert.match(tx.queries[1].q,/jsonb_set\(coalesce\(config,'\{\}'::jsonb\),'\{auto_apply\}'/,'only the auto_apply key of config is replaced');
 assert.equal(r.changed,true);assert.equal(r.previous_enabled,true);
 assert.deepEqual(r.auto_apply,{enabled:false,daily_cap:5,updated_at:'2026-10-17T12:00:00.000Z',updated_by:audit.requested_by,disabled_at:'2026-10-17T12:00:00.000Z',disabled_by:audit.requested_by,disabled_reason:audit.rationale});
 assert.match(tx.queries[2].q,/'owner_auto_apply'/);
 assert.deepEqual(tx.queries[2].values[1],{auto_apply:{enabled:true,daily_cap:5}});
 const same=fakeTx([['from career.person_workspace',[{person_id:'person-a',auto_apply:{enabled:false},now:new Date()}]]]);
 const n=await specialWrite(same,'update_auto_apply',{person_id:'person-a',request_id:'ap2',enabled:false,...audit});
 assert.equal(n.changed,false);assert.equal(n.previous_enabled,false);assert.deepEqual(n.auto_apply,{enabled:false});assert.equal(same.queries.length,1,'nothing written');
 const gone=fakeTx([['from career.person_workspace',[]]]);
 await assert.rejects(specialWrite(gone,'update_auto_apply',{person_id:'person-a',request_id:'ap3',enabled:true,...audit}),/person_workspace_inactive/);
});
test('get_search_preferences exposes the salary gate and listing prefilter but not answer audits',()=>{
 assert.match(serviceSource,/compensation,source_policy->'listing_prefilter' as listing_prefilter,updated_at from career\.job_search_profile/);
 assert.match(serviceSource,/change_category in \('owner_search_preference','owner_hard_filter','owner_listing_prefilter','owner_job_tags','owner_recommendation_policy'\)/);
 assert.match(serviceSource,/ranking_policy->'job_tags' as job_tags/);
});

// First-contact outreach drafts (playbooks/outreach/network-outreach.md): validated before any write, person-scoped, never sent.
const OUT_CONTACT='00000000-0000-4000-8000-00000000c0de';
const outreachArgs={person_id:'person-a',request_id:'out-1',contact_id:OUT_CONTACT,hook_type:'alumni',
 hook_evidence:[{kind:'education',snippet:'Profile education: Northbridge Tech, MS Computer Science'}],
 connection_note:"Hi Riley, I see we're both Northbridge Tech MS CS grads. I build LLM agents at Contoso Motors, and Northwind's fleet-learning work is close to that. How do you like the applied ML team?",
 followup_dm:'Thanks for connecting, Riley. What does a typical week on the applied ML team look like?'};
test('record_outreach_draft is an owner write that refuses banned patterns before any database call',()=>{
 const t=tools.find(x=>x.name==='record_outreach_draft');
 assert.ok(t,'tool is listed');assert.deepEqual(t.inputSchema.required,['person_id','request_id','contact_id','hook_type']);assert.equal(t.annotations.readOnlyHint,false);
 assert.deepEqual(t.inputSchema.properties.hook_type.enum,['alumni','shared_background','same_field','post','company_news','event']);
 assert.match(t.description,/Never sends/);
 assert.equal(validate('record_outreach_draft',outreachArgs,owner),true);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('record_outreach_draft',outreachArgs,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,contact_id:'c1'},owner),/invalid_contact_id/);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,planned_send_date:'2026-02-30'},owner),/invalid_planned_send_date/);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,hook_type:'friend'},owner),/outreach_draft_rejected/);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,body:'x'},owner),/unknown_argument_body/);
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,connection_note:"Hi Riley! Fellow Otter here. I'll be in LA in May, would love to grab coffee."},owner),e=>{
  assert.equal(e.message,'outreach_draft_rejected');assert.equal(e.status,400);
  assert.deepEqual(e.details.errors.map(x=>x.code).sort(),['meeting_ask','travel_or_location']);return true;});
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,followup_dm:'Could you refer me for the open role?'},owner),e=>e.details.errors.some(x=>x.code==='referral_ask'));
 assert.throws(()=>validate('record_outreach_draft',{...outreachArgs,hook_evidence:[{kind:'profile',snippet:'ML engineer'}]},owner),e=>e.details.errors.some(x=>x.code==='unverified_hook'));
});
function outreachTx(contact){
 const queries=[];let row=contact&&{...contact};
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.network_contact where id=?::uuid and person_id=?'))return row&&values[1]===row.person_id?[{...row}]:[];
  if(q.includes('update career.network_contact')){const [queued,note,planned,patch]=values;row={...row,note_draft:queued?note:row.note_draft,planned_send_date:planned??row.planned_send_date,metadata:{...row.metadata,...patch}};return [{id:row.id,status:row.status,note_draft:row.note_draft,planned_send_date:row.planned_send_date,outreach:row.metadata.outreach}];}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries,get row(){return row}};
}
test('record_outreach_draft replaces a queued legacy note, keeps the old one, and marks the post check',async()=>{
 const legacy="Hi Riley! Fellow NT alum. I'll be in the Bay Area in May. Would love to connect!";
 const s=outreachTx({id:OUT_CONTACT,person_id:'person-a',status:'queued',note_draft:legacy,planned_send_date:'2026-10-16',metadata:{region_basis:'company_location_guess'}});
 const r=await specialWrite(s.tx,'record_outreach_draft',{...outreachArgs,planned_send_date:'2026-10-20'});
 assert.equal(r.sent,false);assert.equal(r.stage,'connection');assert.equal(r.replaced_previous_draft,true);
 assert.equal(r.note_draft,outreachArgs.connection_note);assert.equal(r.planned_send_date,'2026-10-20');
 assert.equal(r.outreach.contract,'outreach_first_contact_v1');assert.equal(r.outreach.hook_type,'alumni');assert.equal(r.outreach.needs_post_check,true);
 assert.equal(r.outreach.followup_dm,outreachArgs.followup_dm);assert.match(r.outreach.recorded_at,/^\d{4}-/);
 assert.equal(s.row.metadata.region_basis,'company_location_guess','other metadata is kept');
 assert.equal(s.row.metadata.outreach_previous.note_draft,legacy,'the replaced draft is preserved');
 const [lookup,update]=s.queries;
 assert.match(lookup.q,/where id=\?::uuid and person_id=\?/);assert.match(lookup.q,/for update/);assert.equal(lookup.values[1],'person-a');
 assert.match(update.q,/where id=\?::uuid and person_id=\?/);assert.doesNotMatch(update.q,/network_touch/,'drafting never records a sent touch');
});
test('record_outreach_draft refuses other people\'s contacts, closed contacts and sent connection notes',async()=>{
 await assert.rejects(specialWrite(outreachTx({id:OUT_CONTACT,person_id:'person-b',status:'queued',metadata:{}}).tx,'record_outreach_draft',outreachArgs),e=>e.message==='outreach_contact_not_found'&&e.status===404);
 for(const status of ['ignored','withdrawn','skipped'])
  await assert.rejects(specialWrite(outreachTx({id:OUT_CONTACT,person_id:'person-a',status,metadata:{}}).tx,'record_outreach_draft',outreachArgs),e=>e.message==='outreach_contact_closed'&&e.status===409);
 const invited=outreachTx({id:OUT_CONTACT,person_id:'person-a',status:'invited',note_draft:'sent note',metadata:{}});
 await assert.rejects(specialWrite(invited.tx,'record_outreach_draft',outreachArgs),e=>e.message==='outreach_connection_note_already_sent'&&/Nothing was written/.test(e.details.action));
 assert.equal(invited.queries.some(x=>x.q.includes('update career.network_contact')),false);
 await assert.rejects(specialWrite(invited.tx,'record_outreach_draft',{...outreachArgs,connection_note:undefined,planned_send_date:'2026-10-20'}),e=>e.message==='outreach_planned_send_date_queued_only');
 // A connected contact gets a follow-up only; the sent note stays as it was.
 const r=await specialWrite(invited.tx,'record_outreach_draft',{...outreachArgs,connection_note:undefined});
 assert.equal(r.stage,'followup');assert.equal(r.note_draft,'sent note');assert.equal(r.outreach.connection_note,null);assert.equal(r.outreach.followup_dm,outreachArgs.followup_dm);
 await assert.rejects(specialWrite(outreachTx({id:OUT_CONTACT,person_id:'person-a',status:'queued',metadata:{}}).tx,'record_outreach_draft',{...outreachArgs,connection_note:undefined}),e=>e.message==='outreach_connection_note_required');
});

// Written at send time (playbooks/outreach/linkedin-outreach-agent.md): logged after it was sent on LinkedIn.
const svc=await import(join(folder,'service.mjs'));
const sentArgs={person_id:'person-a',request_id:'sent-1',contact_id:OUT_CONTACT,stage:'connection',hook_type:'post',
 hook_evidence:[{kind:'post',url:'https://example.com/sample-posts/trajectory-evals',observed_at:new Date(Date.now()-5*86400000).toISOString().slice(0,10),snippet:'Post: grade tool-calling agents on the whole trajectory'}],
 message:"Hi Jordan, your post on grading tool-calling agents by the whole trajectory came across my feed. It matches what I've seen building an agent for vehicle tuning: the final answer hides most failures. Has that approach stuck with customers?"};
test('record_outreach_sent, check_outreach_message and get_network_contacts are listed with the right access',()=>{
 const t=tools.find(x=>x.name==='record_outreach_sent');
 assert.ok(t);assert.deepEqual(t.inputSchema.required,['person_id','request_id','contact_id','stage','message','hook_type','hook_evidence']);
 assert.equal(t.annotations.readOnlyHint,false);assert.deepEqual(t.inputSchema.properties.stage.enum,['connection','followup']);
 assert.match(t.description,/ALREADY SENT/);assert.match(t.description,/never sends/);
 for(const name of ['get_network_contacts','check_outreach_message']){const r=tools.find(x=>x.name===name);assert.ok(r,name);assert.equal(r.annotations.readOnlyHint,true);assert.deepEqual(r.inputSchema.required,['person_id'])}
 assert.equal(validate('record_outreach_sent',sentArgs,owner),true);
 assert.throws(()=>validate('record_outreach_sent',sentArgs,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('record_outreach_sent',{...sentArgs,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('record_outreach_sent',{...sentArgs,contact_id:'nope'},owner),/invalid_contact_id/);
 assert.throws(()=>validate('record_outreach_sent',{...sentArgs,hook_evidence:undefined},owner),/required_hook_evidence/);
 assert.throws(()=>validate('record_outreach_sent',{...sentArgs,message:"Hi Jordan, your post came across my feed. I'll be in SF next month, coffee?"},owner),e=>{
  assert.equal(e.message,'outreach_message_rejected');assert.deepEqual(e.details.errors.map(x=>x.code).sort(),['meeting_ask','travel_or_location']);return true;});
 assert.equal(validate('get_network_contacts',{person_id:'person-a'},{...owner,role:'viewer'}),false,'a viewer can read the work list');
 assert.throws(()=>validate('get_network_contacts',{person_id:'person-a',status:'pending'},owner),/invalid_network_contact_status/);
 assert.throws(()=>validate('check_outreach_message',{person_id:'person-a',contact_id:'x'},owner),/invalid_contact_id/);
});
test('outreachStageRefusal mirrors the dashboard transitions and refuses duplicate sends',()=>{
 const r=(s,stage)=>svc.outreachStageRefusal(s,stage)?.code??null;
 assert.equal(r('queued','connection'),null);
 for(const s of ['invited','accepted','messaged','met'])assert.equal(r(s,'connection'),'outreach_already_invited',s);
 assert.equal(r('accepted','followup'),null);assert.equal(r('invited','followup'),null);
 assert.equal(r('queued','followup'),'outreach_not_connected');
 for(const s of ['messaged','met'])assert.equal(r(s,'followup'),'outreach_already_messaged');
 for(const s of ['ignored','withdrawn','skipped'])for(const stage of ['connection','followup'])assert.equal(r(s,stage),'outreach_contact_closed');
});
function sentTx(contact){
 const queries=[];let row=contact&&{...contact};const touches=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.network_contact where id=?::uuid and person_id=?'))return row&&values[1]===row.person_id?[{...row}]:[];
  if(q.includes('insert into career.network_touch')){const [person_id,contact_id,touch_type,body,sent_at,notes]=values;touches.push({id:'touch-'+(touches.length+1),person_id,contact_id,touch_type,channel:'linkedin',body,status:'sent',sent_at,notes});return [{id:touches.at(-1).id}];}
  if(q.includes('update career.network_contact')){const [conn,,sentAt,,message,,,patch]=values;
   row={...row,status:conn?'invited':'messaged',invited_at:conn?sentAt:row.invited_at,note_draft:conn?message:row.note_draft,last_touch_at:sentAt,metadata:{...row.metadata,...patch}};
   return [{id:row.id,status:row.status,note_draft:row.note_draft,invited_at:row.invited_at,last_touch_at:row.last_touch_at,outreach:row.metadata.outreach}];}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries,touches,get row(){return row}};
}
test('record_outreach_sent marks a queued contact invited with the sent note and one sent connect_note touch',async()=>{
 const previous={note_draft:'cleared legacy note'};
 const s=sentTx({id:OUT_CONTACT,person_id:'person-a',status:'queued',note_draft:null,metadata:{region_basis:'guess',outreach_previous:previous}});
 const r=await specialWrite(s.tx,'record_outreach_sent',{...sentArgs,notes:'Hook from their post'});
 assert.deepEqual([r.recorded,r.previous_status,r.contact_status,r.stage,r.touch_type,r.touch_id],[true,'queued','invited','connection','connect_note','touch-1']);
 assert.equal(r.note_draft,sentArgs.message);assert.equal(s.row.invited_at,r.sent_at);assert.equal(s.row.last_touch_at,r.sent_at);
 assert.deepEqual(s.touches.map(t=>[t.touch_type,t.channel,t.status,t.body,t.sent_at,t.notes]),[['connect_note','linkedin','sent',sentArgs.message,r.sent_at,'Hook from their post']]);
 assert.deepEqual([r.outreach.stage,r.outreach.sent,r.outreach.hook_type,r.outreach.touch_id,r.outreach.needs_post_check],['connection',true,'post','touch-1',false]);
 assert.equal(s.row.metadata.region_basis,'guess');assert.deepEqual(s.row.metadata.outreach_previous,previous,'the cleared draft stays where the owner left it');
 const [lookup,insert,update]=s.queries;
 assert.match(lookup.q,/for update/);assert.equal(lookup.values[1],'person-a');
 assert.match(insert.q,/insert into career\.network_touch\(person_id,contact_id,touch_type,channel,body,status,sent_at,notes\)/);assert.equal(insert.values[0],'person-a');
 assert.match(update.q,/where id=\?::uuid and person_id=\?/);assert.equal(update.values.at(-1),'person-a');
 // A second request for the same contact is refused before any write.
 const before=s.queries.length;
 await assert.rejects(specialWrite(s.tx,'record_outreach_sent',{...sentArgs,request_id:'sent-2'}),e=>e.message==='outreach_already_invited'&&e.status===409&&/Nothing was written/.test(e.details.action));
 assert.equal(s.queries.length,before+1,'only the lookup ran');
});
test('record_outreach_sent logs a follow-up to an accepted contact as messaged and keeps the connection record',async()=>{
 const connectionRecord={contract:'outreach_first_contact_v1',stage:'connection',sent:true,connection_note:'sent note'};
 const s=sentTx({id:OUT_CONTACT,person_id:'person-a',status:'accepted',note_draft:'sent note',invited_at:'2026-10-01T00:00:00Z',metadata:{outreach:connectionRecord}});
 const message='Thanks for connecting, Jordan. The part about replaying real customer traces stuck with me; we ended up doing something similar with test-drive logs. What does the deployed side look like day to day?';
 const r=await specialWrite(s.tx,'record_outreach_sent',{...sentArgs,stage:'followup',message});
 assert.deepEqual([r.contact_status,r.touch_type,r.note_draft],['messaged','first_message','sent note']);
 assert.equal(s.row.invited_at,'2026-10-01T00:00:00Z','invited_at is untouched');
 assert.equal(s.row.metadata.outreach.followup_dm,message);assert.deepEqual(s.row.metadata.outreach_replaced,connectionRecord);
 await assert.rejects(specialWrite(s.tx,'record_outreach_sent',{...sentArgs,stage:'followup',message,request_id:'sent-3'}),e=>e.message==='outreach_already_messaged');
 await assert.rejects(specialWrite(sentTx({id:OUT_CONTACT,person_id:'person-a',status:'queued',metadata:{}}).tx,'record_outreach_sent',{...sentArgs,stage:'followup',message}),e=>e.message==='outreach_not_connected');
 await assert.rejects(specialWrite(sentTx({id:OUT_CONTACT,person_id:'person-b',status:'queued',metadata:{}}).tx,'record_outreach_sent',sentArgs),e=>e.message==='outreach_contact_not_found'&&e.status===404);
 for(const status of ['ignored','withdrawn','skipped']){const x=sentTx({id:OUT_CONTACT,person_id:'person-a',status,metadata:{}});
  await assert.rejects(specialWrite(x.tx,'record_outreach_sent',sentArgs),e=>e.message==='outreach_contact_closed');assert.equal(x.touches.length,0)}
});
test('get_network_contacts is person-scoped and orders the work set; check_outreach_message writes nothing',()=>{
 const block=serviceSource.slice(serviceSource.indexOf("if(name==='get_network_contacts')"),serviceSource.indexOf("if(name==='plan_identity_recovery')"));
 assert.match(block,/where nc\.person_id=\$\{p\}/);assert.match(block,/t\.person_id=nc\.person_id/);assert.match(block,/jp\.person_id=nc\.person_id/);
 assert.match(block,/nc\.status in \('accepted','queued'\)/);assert.match(block,/order by case nc\.status when 'accepted' then 0 when 'queued' then 1/);
 assert.doesNotMatch(block,/\b(insert|update|delete)\b/i);
});
test('record_outreach_sent marks a first message to an existing 1st-degree connection as a reconnect',async()=>{
 const message='Hi Chris, it has been a while since our Contoso Motors days. I noticed you are now at Northwind working on fleet learning. I moved from calibration into applied AI myself. How are you finding robotics after automotive?';
 const args={...sentArgs,stage:'followup',hook_type:'shared_background',hook_evidence:[{kind:'experience',snippet:'Contoso Motors, calibration engineer, 2014-2018'}],message};
 const s=sentTx({id:OUT_CONTACT,person_id:'person-a',status:'accepted',connection_degree:'1st',note_draft:null,metadata:{already_connected:true}});
 const r=await specialWrite(s.tx,'record_outreach_sent',args);
 assert.deepEqual([r.contact_status,r.touch_type,r.reconnect,s.row.metadata.outreach.reconnect],['messaged','first_message',true,true]);
 assert.match(s.queries[0].q,/connection_degree/);
 const plain=sentTx({id:OUT_CONTACT,person_id:'person-a',status:'accepted',connection_degree:'2nd',note_draft:'sent note',metadata:{}});
 const p=await specialWrite(plain.tx,'record_outreach_sent',args);
 assert.equal(p.reconnect,false);assert.equal(plain.row.metadata.outreach.reconnect,undefined);
 assert.equal(svc.isExistingConnection({connection_degree:'1st'}),true);assert.equal(svc.isExistingConnection({connection_degree:'2nd',metadata:{}}),false);
});

// add_network_contact (playbooks/outreach/linkedin-outreach-agent.md, Finding people): owner write, deduplicated on the profile slug.
const addArgs={person_id:'person-a',request_id:'add:dana-sample-123',full_name:'Dana Sample',linkedin_url:'https://www.linkedin.com/in/Dana-Sample-123?trk=people',
 headline:'Perception lead at Tailspin Robotics',company_name:'Tailspin Robotics',region:'Riverton Metro',segment:'lakeshore_alumni',source:'linkedin_alumni_search',connection_degree:2,
 relationship_evidence:[{kind:'education',snippet:'Lakeshore University, BS Mechanical Engineering, 2000-2004'},{kind:'mutual_connections',snippet:'3 mutual connections'}]};
test('add_network_contact is an owner write with the right required fields and refuses bad input before any database call',()=>{
 const t=tools.find(x=>x.name==='add_network_contact');assert.ok(t);
 assert.deepEqual(t.inputSchema.required,['person_id','request_id','full_name','source','relationship_evidence']);
 assert.equal(t.annotations.readOnlyHint,false);assert.equal(t.inputSchema.properties.region.enum,undefined,'regions come from the person\'s settings, not the schema');assert.equal(t.inputSchema.properties.region.maxLength,80);
 assert.equal(validate('add_network_contact',addArgs,owner),true);
 assert.throws(()=>validate('add_network_contact',addArgs,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,request_id:undefined},owner),/required_request_id/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,connection_degree:'2nd'},owner),/invalid_connection_degree/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,connection_degree:4},owner),/invalid_connection_degree/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,note_draft:'Hi'},owner),/unknown_argument_note_draft/);
 assert.throws(()=>validate('add_network_contact',{...addArgs,linkedin_url:'https://www.linkedin.com/company/tailspin/'},owner),e=>e.message==='network_contact_rejected'&&e.details.errors.some(x=>x.code==='invalid_linkedin_url'));
});
function addTx({existing=null,recent=0,networking=null}={}){
 const queries=[];const rows=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes("config->'networking' as networking from career.person_workspace"))return [{networking}];
  if(q.includes('from career.network_contact')&&q.includes('substring(lower(linkedin_url)'))return existing&&values[0]===existing.person_id&&values[1]===existing.slug?[existing.row]:[];
  if(q.includes('count(*)::int as n from career.network_contact'))return [{n:recent}];
  if(q.includes('insert into career.network_contact')){
   const [person_id,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date,notes,metadata]=values;
   const row={id:'00000000-0000-4000-8000-0000000000a1',person_id,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date,notes,metadata,note_draft:null};
   rows.push(row);return [row];}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries,rows};
}
test('add_network_contact inserts a queued contact with a normalized URL and no message',async()=>{
 const s=addTx({recent:3});
 const r=await specialWrite(s.tx,'add_network_contact',addArgs);
 assert.deepEqual([r.existing,r.contact_status,r.stage,r.linkedin_url,r.connection_degree,r.note_draft,r.added_last_24h],[false,'queued','connection','https://www.linkedin.com/in/dana-sample-123/','2nd',null,4]);
 const [settings,lookup,count,insert]=s.queries;
 assert.deepEqual(settings.values,['person-a']);
 assert.deepEqual(lookup.values,['person-a','dana-sample-123']);assert.match(lookup.q,/where person_id=\? and linkedin_url is not null/);
 assert.match(count.q,/person_id=\?/);assert.equal(count.values[0],'person-a');
 assert.match(insert.q,/insert into career\.network_contact\(person_id,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date,notes,metadata\)/);
 assert.doesNotMatch(insert.q.split('returning')[0],/note_draft/,'no message is written');
 const m=s.rows[0].metadata;
 assert.deepEqual([m.contact_add.contract,m.contact_add.request_id,m.contact_add.mutual_connections,m.contact_add.relationship_evidence.length],['network_contact_add_v1','add:dana-sample-123',3,2]);
 // 1st-degree: accepted, ready for a reconnect message.
 const k=addTx();
 const kr=await specialWrite(k.tx,'add_network_contact',{...addArgs,source:'linkedin_connections',segment:undefined,connection_degree:1,relationship_evidence:[{kind:'experience',snippet:'Contoso Motors, calibration engineer, 2014-2018'}]});
 assert.deepEqual([kr.contact_status,kr.stage,kr.segment,kr.connection_degree,k.rows[0].metadata.already_connected],['accepted','followup','existing_connection','1st',true]);
});
test('add_network_contact returns an existing contact without writing, and stops at the daily add limit',async()=>{
 const row={id:'00000000-0000-4000-8000-0000000000b2',full_name:'Dana Sample',linkedin_url:'https://www.linkedin.com/in/dana-sample-123',status:'invited',connection_degree:'2nd',source:'imported_list',note_draft:'sent note'};
 const s=addTx({existing:{person_id:'person-a',slug:'dana-sample-123',row}});
 const r=await specialWrite(s.tx,'add_network_contact',addArgs);
 assert.deepEqual([r.existing,r.contact_id,r.contact_status,r.stage,r.source],[true,row.id,'invited',null,'imported_list']);
 assert.equal(s.queries.length,2,'only the settings read and the lookup ran');assert.equal(s.rows.length,0);
 const full=addTx({recent:50});
 await assert.rejects(specialWrite(full.tx,'add_network_contact',addArgs),e=>e.message==='network_contact_add_limit'&&e.status===429&&/Nothing was written/.test(e.details.action));
 assert.equal(full.rows.length,0);
});

test('Drive folders: a read for any grant, an owner-only write of folder ids or links',()=>{
 const r=tools.find(x=>x.name==='get_drive_folders'),w=tools.find(x=>x.name==='save_drive_folders');
 assert.ok(r&&w);assert.equal(r.annotations.readOnlyHint,true);assert.equal(w.annotations.readOnlyHint,false);
 assert.deepEqual(w.inputSchema.required,['person_id','request_id']);
 assert.equal(validate('get_drive_folders',{person_id:'person-a'},{...owner,role:'viewer'}),false);
 const args={person_id:'person-a',request_id:'drive-1',root_folder_id:'https://drive.google.com/drive/folders/folderAlexRoot0001',intake_folder_id:'folderAlexIntake01',templates_folder_id:null};
 assert.equal(validate('save_drive_folders',args,owner),true);
 assert.throws(()=>validate('save_drive_folders',args,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('save_drive_folders',{...args,applications_folder_id:'https://docs.google.com/document/d/folderAlexApps0001/edit'},owner),e=>e.message==='invalid_applications_folder_id');
 assert.throws(()=>validate('save_drive_folders',{person_id:'person-a',request_id:'drive-2'},owner),e=>e.message==='drive_folders_empty');
 assert.throws(()=>validate('save_drive_folders',{...args,drive_root_folder_id:'folderAlexRoot0001'},owner),/unknown_argument_drive_root_folder_id/);
});

test('networking settings: a read for any grant, an owner-only write with requested_by and rationale',()=>{
 const r=tools.find(x=>x.name==='get_networking_settings'),w=tools.find(x=>x.name==='update_networking_settings');
 assert.ok(r&&w);assert.equal(r.annotations.readOnlyHint,true);assert.equal(w.annotations.readOnlyHint,false);
 assert.deepEqual(w.inputSchema.required,['person_id','request_id','requested_by','rationale']);
 assert.equal(validate('get_networking_settings',{person_id:'person-a'},{...owner,role:'viewer'}),false);
 const args={person_id:'person-a',request_id:'net-1',requested_by:'owner in chat',rationale:'sort contacts',regions:['Riverton Metro'],segments:null,email_daily_limit:3,linkedin_daily_limit:null};
 assert.equal(validate('update_networking_settings',args,owner),true);
 assert.throws(()=>validate('update_networking_settings',args,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('update_networking_settings',{...args,rationale:undefined},owner),/required_rationale/);
 assert.throws(()=>validate('update_networking_settings',{...args,email_daily_limit:26},owner),/invalid_email_daily_limit/);
 assert.throws(()=>validate('update_networking_settings',{...args,email_daily_limit:2.5},owner),e=>e.message==='invalid_email_daily_limit');
 assert.throws(()=>validate('update_networking_settings',{...args,segments:['Not A Slug']},owner),e=>e.message==='invalid_segments');
 assert.throws(()=>validate('update_networking_settings',{person_id:'person-a',request_id:'net-2',requested_by:'o',rationale:'r'},owner),e=>e.message==='networking_settings_empty');
 const reads=serviceSource.slice(serviceSource.indexOf("if(name==='get_network_contacts'){"),serviceSource.indexOf("if(name==='check_outreach_message'){"));
 assert.match(reads,/linkedin_daily_limit=\(await loadNetworkingSettings\(sql,p\)\)\.linkedin_daily_limit/);
});

test('add_network_contact checks region and segment against the person\'s networking settings before writing',async()=>{
 const networking={regions:['Riverton Metro','Lakeport Area'],segments:['lakeshore_alumni']};
 const ok=addTx({networking});
 const r=await specialWrite(ok.tx,'add_network_contact',{...addArgs,region:'lakeport area'});
 assert.equal(r.region,'Lakeport Area','stored with the list spelling');
 const off=addTx({networking});
 await assert.rejects(specialWrite(off.tx,'add_network_contact',{...addArgs,region:'Somewhere Else'}),e=>e.message==='network_contact_rejected'&&e.details.errors.some(x=>x.code==='invalid_region'&&x.allowed.length===2));
 assert.equal(off.queries.length,1,'refused after the settings read, before any lookup or write');
 await assert.rejects(specialWrite(addTx({networking}).tx,'add_network_contact',{...addArgs,segment:'robotics'}),e=>e.details.errors.some(x=>x.code==='invalid_segment'));
 assert.equal(validate('add_network_contact',{...addArgs,region:'Somewhere Else'},owner),true,'without the database, any short region passes validation');
});

test('a pending event organizer is inserted without a profile, filled in later, and cannot be messaged before that',async()=>{
 const ev={person_id:'person-a',request_id:'add:event:sam',full_name:'Sam Organizer',source:'event_organizer',region:'Lakeport Area',segment:'event_organizer',
  relationship_evidence:[{kind:'event',snippet:'Listed organizer of Northwind AI Builders',url:'https://northwind-ai.example/organizers'}]};
 const queries=[];const rows=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes("config->'networking'"))return [{networking:null}];
  if(q.includes("source='event_organizer' and linkedin_url is null"))return [];
  if(q.includes('count(*)::int as n from career.network_contact'))return [{n:0}];
  if(q.includes('insert into career.network_contact')){const [person_id,full_name,linkedin_url,,,,,source,connection_degree,status,,,metadata]=values;const row={id:'00000000-0000-4000-8000-0000000000c3',person_id,full_name,linkedin_url,source,connection_degree,status,metadata,note_draft:null};rows.push(row);return [row];}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 const r=await specialWrite(tx,'add_network_contact',ev);
 assert.deepEqual([r.existing,r.linkedin_url,r.connection_degree,r.contact_status,r.stage,rows[0].metadata.profile_pending],[false,null,null,'queued','find_profile',true]);
 // Filling it in: the pending row is updated with the profile the browser agent found.
 const q2=[];
 const tx2=async(strings,...values)=>{const q=strings.join('?');q2.push(q);
  if(q.includes("config->'networking'"))return [{networking:null}];
  if(q.includes('select id::text,metadata from career.network_contact where id='))return [{id:values[0],metadata:{profile_pending:true}}];
  if(q.includes('substring(lower(linkedin_url)'))return [];
  if(q.includes('update career.network_contact set linkedin_url='))return [{id:'00000000-0000-4000-8000-0000000000c3',full_name:'Sam Organizer',linkedin_url:values[0],connection_degree:values[1],status:values[2],source:'event_organizer'}];
  throw new Error('unexpected query '+q)};tx2.json=x=>x;
 const f=await specialWrite(tx2,'add_network_contact',{...ev,request_id:'add:event:sam:profile',contact_id:'00000000-0000-4000-8000-0000000000c3',linkedin_url:'https://www.linkedin.com/in/sam-organizer/',connection_degree:2});
 assert.deepEqual([f.linkedin_url,f.connection_degree,f.contact_status,f.stage],['https://www.linkedin.com/in/sam-organizer/','2nd','queued','connection']);
 // Messaging a pending contact is refused.
 const tx3=async(strings,...values)=>{const q=strings.join('?');if(q.includes('from career.network_contact where id='))return [{id:values[0],status:'queued',metadata:{profile_pending:true}}];throw new Error('unexpected query '+q)};tx3.json=x=>x;
 await assert.rejects(specialWrite(tx3,'record_outreach_sent',{person_id:'person-a',request_id:'sent:sam',contact_id:'00000000-0000-4000-8000-0000000000c3',stage:'connection',hook_type:'event',
  hook_evidence:[{kind:'event',snippet:'Organizer',url:'https://northwind-ai.example/organizers'}],message:'I build LLM agents and plan to be in Fresno in May. Is a demo night likely around then?'}),e=>e.message==='outreach_profile_pending');
});

// ---- Enforced listing prefilter (listing_prefilter_v1, mode enforce) ----
const listingModule=await import(join(prefilterFolder,'listing-prefilter.mjs'));
const listingFp=config=>sha('sha256').update(listingModule.listingEnforcementFingerprintText(listingModule.listingPrefilterPolicy(config))).digest('hex');
const ENFORCE={mode:'enforce',title_include:['engineer','\\bai\\b'],title_exclude:['\\bintern\\b'],location_include:['california','remote'],title_keep:['\\bai\\b.*\\bintern\\b']};
function enforceTx({listing=ENFORCE,priors={},priorDecisions=[],ledgerFails=false,geography}={}) {
 const state={inserted:[],insertRows:[],ledger:[],ledgerArgs:null,updates:[],decisionQueries:[]};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');
  if(q.includes('as prefilter_policy from career.search_run')){state.runQuery=q;return [{status:'running',started_at:new Date(CLOCK),listing_prefilter:listing,listing_profile_version:5,geography}];}
  if(q.includes('career.compute_job_identity_key')){const page=values.find(v=>Array.isArray(v));return page.map((x,i)=>({input_index:i,identity_key:`k${x.external_job_id}`,prior:priors[x.external_job_id]??null}));}
  if(q.includes('from career.search_prefilter_decision')){state.decisionQueries.push(values);return priorDecisions;}
  if(q.includes('insert into career.ats_job_snapshot')){if(ledgerFails)throw Object.assign(new Error('boom'),{code:'XX000'});const batch=values.find(v=>Array.isArray(v));return batch.map(j=>({id:'00000000-0000-4000-8000-0000000000'+String(j.external_job_id).padStart(2,'0'),external_job_id:j.external_job_id}));}
  if(q.includes('insert into career.search_prefilter_decision')){const rows=values.find(v=>Array.isArray(v));state.ledgerArgs=values;state.ledger.push(...rows);return rows.map((_,i)=>({id:`d${i}`}));}
  if(q.includes('insert into career.job_posting')){const batch=values.find(v=>Array.isArray(v)&&v[0]?.snapshot);state.insertRows.push(...batch);state.inserted.push(...batch.map(b=>b.external_job_id));return batch.map((_,i)=>({id:`j${state.inserted.length}-${i}`}));}
  if(q.includes('update career.job_posting j set last_seen_at=now()')){state.updates.push(...values.find(v=>Array.isArray(v)&&v[0]?.classification));return [];}
  if(q.includes('update career.company_job_source')||q.includes('select id::text from career.search_run_method'))return [];
  if(q.includes('insert into career.search_run_method'))return [{id:'method'}];
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>x;tx.savepoint=async fn=>fn(tx);
 return {tx,state};
}
const enforceJob=(id,title,location,extra={})=>({external_job_id:id,title,location,url:`https://example.test/job/${id}`,description:`Role ${id}`,content_hash:`h${id}`,source_posted_at_confidence:'unknown',raw_payload:{id},...extra});
const enforceRun=(tx,jobs)=>pf.persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001',request_id:'req-e'},[{source:{id:'source',company_id:'company',canonical_name:'Employer',provider_key:'ashby',tenant_key:'t'},context:{},result_status:'succeeded',jobs}]);
const ENFORCE_JOBS=()=>[enforceJob('1','AI Engineer','Remote'),enforceJob('2','Account Executive','Remote'),enforceJob('3','Software Engineer Intern','Fresno, CA, California'),enforceJob('4','AI Engineer','Boston, MA'),enforceJob('5','AI Research Intern','Remote'),enforceJob('6','Account Manager','Remote')];

test('listing prefilter in enforce mode: title failures go to the ledger, location stays report-only, canonical matches are untouched',async()=>{
 const prior={id:'existing-6',external_job_id:'6',title:'Account Manager',location:'Remote',description:'Role 6',status:'shadow_candidate',description_snapshot:{_ats_content_hash:'h6',_ats_pending_review:false}};
 const {tx,state}=enforceTx({priors:{'6':prior}});
 const result=await enforceRun(tx,ENFORCE_JOBS());
 const r=result.source_results[0];
 // 1 kept; 2 not included and 3 excluded are rejected; 4 is a location would-reject (inserted, marked);
 // 5 is protected by title_keep; 6 matches an existing job and is never evaluated.
 assert.deepEqual(state.inserted,['1','4','5']);
 assert.deepEqual(state.ledger.map(x=>[x.external_job_id,x.reason_code]),[['2','listing_title_not_included_v1'],['3','listing_title_excluded_v1']]);
 assert.equal(state.ledgerArgs[7],'listing_prefilter_v1','gate_version');assert.equal(state.ledgerArgs[6],listingFp(ENFORCE),'policy fingerprint');assert.equal(state.ledgerArgs[5],5,'profile version');
 assert.deepEqual(Object.keys(state.ledger[0].evidence).sort(),['listing_version_hash','location','mode','provider_key','source_posted_at','source_updated_at','title','verdict_reason']);
 assert.equal(JSON.stringify(state.ledger).includes('intern\\\\b'),false,'the person\'s patterns never enter the ledger');
 assert.deepEqual([r.new,r.known_unchanged,r.prefilter_rejected_count,r.prefiltered_known_count,r.prefilter_fallback_count,r.observed_count],[3,1,2,0,0,6]);
 assert.deepEqual(r.prefilter_rejected_by_reason,{listing_title_not_included_v1:1,listing_title_excluded_v1:1});
 assert.equal(pf.receiptConservation(r).ok,true);
 assert.equal(r.listing_prefilter.policy_fingerprint,listingFp(ENFORCE));
 assert.deepEqual({...r.listing_prefilter,policy_fingerprint:undefined},{version:'listing_prefilter_v1',mode:'enforce',evaluated:5,would_reject:3,by_reason:{title_not_included:1,title_excluded:1,location_not_included:1},enforced:2,policy_fingerprint:undefined});
 assert.equal(state.insertRows.find(x=>x.external_job_id==='4').snapshot._listing_prefilter.reason,'location_not_included');
 assert.equal(state.insertRows.find(x=>x.external_job_id==='4').snapshot._listing_prefilter.mode,'enforce');
 assert.equal(result.prefilter_ledger_rows_written,2);
 // Completion then requires the two rejections in RETRIEVED and under HARD FILTER with their reason codes.
 const totals={candidate_count:3,pending_review_count:0,prefilter_rejected_count:2,prefilter_ledger_rows_written:2,prefilter_rejected_by_reason:r.prefilter_rejected_by_reason};
 const summary={assignment_missing:false,unattempted_source_ids:[],in_progress_sources:[],conservation_violations:[],totals};
 pf.requireIngestionComplete(summary,5,[],{candidate_count:3,reason_breakdown:{listing_title_not_included_v1:1,listing_title_excluded_v1:1}});
 assert.throws(()=>pf.requireIngestionComplete(summary,5,[],{candidate_count:3,reason_breakdown:{}}),/prefilter_rejections_missing_from_hard_filter/);
});

test('listing prefilter in enforce mode: re-observed rejections are known, and a failed ledger write persists everything',async()=>{
 const fp=listingFp(ENFORCE);
 // '2' was rejected in an earlier run under the same fingerprint; '3' under an older fingerprint.
 const seen=enforceTx({priorDecisions:[{run_id:'00000000-0000-4000-8000-0000000000aa',external_job_id:'2',job_identity_key:'k2',content_hash:'h2',gate_version:'listing_prefilter_v1',policy_fingerprint:fp},{run_id:'00000000-0000-4000-8000-0000000000aa',external_job_id:'3',job_identity_key:'k3',content_hash:'h3',gate_version:'listing_prefilter_v1',policy_fingerprint:'older'}]});
 const again=(await enforceRun(seen.tx,ENFORCE_JOBS())).source_results[0];
 assert.deepEqual(seen.state.ledger.map(x=>x.external_job_id),['3','6']);
 assert.deepEqual([again.prefilter_rejected_count,again.prefiltered_known_count,again.new],[2,1,3]);
 assert.equal(pf.receiptConservation(again).ok,true);
 const failed=enforceTx({ledgerFails:true});
 const fallback=(await enforceRun(failed.tx,ENFORCE_JOBS())).source_results[0];
 assert.deepEqual(failed.state.inserted.sort(),['1','2','3','4','5','6']);assert.equal(failed.state.ledger.length,0);
 assert.deepEqual([fallback.new,fallback.prefilter_rejected_count,fallback.prefilter_fallback_count,fallback.listing_prefilter.enforced],[6,0,3,0]);
 assert.equal(fallback.listing_prefilter.would_reject,4,'each verdict is counted once');
 assert.equal(failed.state.insertRows.find(x=>x.external_job_id==='2').snapshot._listing_prefilter.verdict,'would_reject');
 assert.equal(fallback.prefilter_fallback_error,'prefilter_evidence_write_failed:XX000');
});

test('report mode never writes the ledger even for title failures',async()=>{
 const {tx,state}=enforceTx({listing:{...ENFORCE,mode:'report'}});
 const r=(await enforceRun(tx,ENFORCE_JOBS())).source_results[0];
 assert.deepEqual(state.inserted.sort(),['1','2','3','4','5','6']);assert.equal(state.ledger.length,0);assert.equal(state.decisionQueries.length,0);
 assert.equal(r.prefilter_rejected_count,0);assert.equal(r.listing_prefilter.enforced,undefined);assert.equal(r.listing_prefilter.policy_fingerprint,undefined);
});

// ---- Source country filter (source_country_v1, query_defaults.country_include) ----
const countryFp=(sourceId,codes)=>sha('sha256').update(JSON.stringify(['source_country_v1',sourceId,codes])).digest('hex');
const countrySource=(query_defaults,provider_key='ashby')=>({id:'source',company_id:'company',canonical_name:'Employer',provider_key,tenant_key:'t',query_defaults});
const countryRun=(tx,jobs,source=countrySource({country_include:['United States']}))=>pf.persistIngestion(tx,{person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001',request_id:'req-c'},[{source,context:{},result_status:'succeeded',jobs}]);
const countryJob=(id,countries,extra={})=>enforceJob(id,'Product Manager','Somewhere',{source_countries:countries,source_remote:true,...extra});
const COUNTRY_JOBS=()=>[countryJob('1',['United States']),countryJob('2',['Australia']),countryJob('3',['United Kingdom','United States']),countryJob('4',['Global']),countryJob('5',[]),countryJob('6',['Singapore']),countryJob('7',['China'])];
const reviewedOutside={id:'existing-7',external_job_id:'7',title:'Product Manager',location:'Somewhere',description:'Role 7',status:'shadow_candidate',source_posted_at:null,description_snapshot:{_ats_content_hash:'h7',_ats_material_hash:'m7',_ats_pending_review:false,_ats_reviewed_at:'2026-10-01T00:00:00.000Z'}};

test('source country filter: new postings outside the list go to the ledger; unknown, included and existing rows persist as before',async()=>{
 const {tx,state}=enforceTx({listing:null,priors:{'7':reviewedOutside}});
 const result=await countryRun(tx,COUNTRY_JOBS());
 const r=result.source_results[0];
 // 1 and 3 are included; 4 (unrecognized) and 5 (no country) are unknown and kept;
 // 2 and 6 are rejected; 7 is an existing reviewed job outside the list and keeps its decision.
 assert.deepEqual(state.inserted,['1','3','4','5']);
 assert.deepEqual(state.ledger.map(x=>[x.external_job_id,x.reason_code]),[['2','source_country_not_included_v1'],['6','source_country_not_included_v1']]);
 assert.equal(state.ledgerArgs[7],'source_country_v1','gate_version');assert.equal(state.ledgerArgs[6],countryFp('source',['US']),'policy fingerprint');assert.equal(state.ledgerArgs[5],null,'source policy: no profile version');
 assert.deepEqual(state.ledger[0].evidence.countries,['Australia']);assert.deepEqual(state.ledger[0].evidence.country_codes,['AU']);assert.equal(state.ledger[0].evidence.remote,true);
 assert.equal('description' in state.ledger[0].evidence,false);
 assert.deepEqual(state.updates.map(u=>[u.id,u.classification,u.pending]),[['existing-7','known_unchanged',false]],'an existing row outside the filter is not re-queued');
 assert.deepEqual([r.new,r.known_unchanged,r.prefilter_rejected_count,r.prefiltered_known_count,r.prefilter_fallback_count,r.observed_count],[4,1,2,0,0,7]);
 assert.deepEqual(r.prefilter_rejected_by_reason,{source_country_not_included_v1:2});
 assert.equal(pf.receiptConservation(r).ok,true);
 assert.deepEqual(r.source_country,{version:'source_country_v1',active:true,country_include:['US'],evaluated:6,rejected:2,kept:{country_included:2,no_structured_country:1,country_unrecognized:1},policy_fingerprint:countryFp('source',['US']),enforced:2});
 assert.equal(result.prefilter_ledger_rows_written,2);
 // Funnel: the rejections are RETRIEVED and HARD FILTER exits under their reason code, or completion refuses.
 const summary={assignment_missing:false,unattempted_source_ids:[],in_progress_sources:[],conservation_violations:[],totals:{candidate_count:4,pending_review_count:0,prefilter_rejected_count:2,prefilter_ledger_rows_written:2,prefilter_rejected_by_reason:r.prefilter_rejected_by_reason}};
 pf.requireIngestionComplete(summary,6,[],{candidate_count:4,reason_breakdown:{source_country_not_included_v1:2}});
 assert.throws(()=>pf.requireIngestionComplete(summary,6,[],{candidate_count:4,reason_breakdown:{}}),/prefilter_rejections_missing_from_hard_filter/);
 assert.throws(()=>pf.requireIngestionComplete(summary,5,[],{candidate_count:4,reason_breakdown:{source_country_not_included_v1:2}}),/ingested_candidates_missing_from_funnel/);
});

test('source country filter: re-observed rejections are known, and a failed ledger write persists everything',async()=>{
 const fp=countryFp('source',['US']);
 const seen=enforceTx({listing:null,priorDecisions:[{run_id:'00000000-0000-4000-8000-0000000000aa',external_job_id:'2',job_identity_key:'k2',content_hash:'h2',gate_version:'source_country_v1',policy_fingerprint:fp},{run_id:'00000000-0000-4000-8000-0000000000aa',external_job_id:'6',job_identity_key:'k6',content_hash:'h6',gate_version:'source_country_v1',policy_fingerprint:countryFp('source',['CA','US'])}]});
 const again=(await countryRun(seen.tx,COUNTRY_JOBS())).source_results[0];
 assert.deepEqual(seen.state.ledger.map(x=>x.external_job_id),['6','7'],'2 is the same version under the same fingerprint; 6 was decided under another list');
 assert.deepEqual([again.prefilter_rejected_count,again.prefiltered_known_count,again.new],[2,1,4]);
 assert.equal(pf.receiptConservation(again).ok,true);
 const failed=enforceTx({listing:null,ledgerFails:true});
 const fallback=(await countryRun(failed.tx,COUNTRY_JOBS())).source_results[0];
 assert.deepEqual(failed.state.inserted.sort(),['1','2','3','4','5','6','7']);assert.equal(failed.state.ledger.length,0);
 assert.deepEqual([fallback.new,fallback.prefilter_rejected_count,fallback.prefilter_fallback_count,fallback.source_country.enforced],[7,0,3,0]);
 assert.equal(fallback.prefilter_fallback_error,'prefilter_evidence_write_failed:XX000');
 assert.equal(pf.receiptConservation(fallback).ok,true);
});

test('source country filter: off without config, for an adapter without structured country, or for an unusable list',async()=>{
 for(const [source,expected] of [
  [countrySource({}),undefined],
  [countrySource({country_include:['US']},'greenhouse'),{version:'source_country_v1',active:false,reason:'adapter_has_no_structured_country'}],
  [countrySource({country_include:['US','Narnia']}),{version:'source_country_v1',active:false,reason:'unrecognized_country'}],
 ]) {
  const {tx,state}=enforceTx({listing:null});
  const r=(await countryRun(tx,COUNTRY_JOBS(),source)).source_results[0];
  assert.deepEqual(state.inserted.sort(),['1','2','3','4','5','6','7']);assert.equal(state.ledger.length,0);assert.equal(state.decisionQueries.length,0);
  assert.deepEqual(r.source_country,expected);assert.equal(r.prefilter_rejected_count,0);
 }
});

test('source country and enforced listing filters share one ledger with distinct gates and reasons',async()=>{
 const {tx,state}=enforceTx({listing:{mode:'enforce',title_exclude:['^Sales']}});
 const jobs=[countryJob('1',['United States']),countryJob('2',['Australia']),countryJob('3',['United States'],{title:'Sales Lead'}),countryJob('4',['Australia'],{title:'Sales Lead'})];
 const r=(await countryRun(tx,jobs)).source_results[0];
 assert.deepEqual(state.inserted,['1']);
 assert.deepEqual(state.ledger.map(x=>[x.external_job_id,x.reason_code]),[['2','source_country_not_included_v1'],['4','source_country_not_included_v1'],['3','listing_title_excluded_v1']]);
 assert.deepEqual(r.prefilter_rejected_by_reason,{source_country_not_included_v1:2,listing_title_excluded_v1:1});
 assert.equal(pf.receiptConservation(r).ok,true);
});

test('a sliced board sums the source country block and its rejections across slices',async()=>{
 const {tx:inner,state}=enforceTx({listing:null});
 const ops=[];
 const tx=async(strings,...values)=>strings.join('?').includes('from career.mcp_operation')?ops:inner(strings,...values);
 tx.json=x=>x;tx.savepoint=async fn=>fn(tx);
 const a={person_id:'person-a',run_id:'00000000-0000-4000-8000-000000000001',request_id:'req-s'};
 const source=countrySource({country_include:['US']});
 const first=await pf.persistIngestion(tx,a,[{source,context:{},result_status:'succeeded',jobs:[countryJob('1',['United States']),countryJob('2',['Australia'])],slice:{cursor:null,slice_size:2,next_cursor:'2',complete:false}}]);
 assert.equal(first.source_results.length,0);assert.equal(first.source_slices[0].source_country.rejected,1);
 ops.push({result:first});
 const last=await pf.persistIngestion(tx,{...a,request_id:'req-s2'},[{source,context:{},result_status:'succeeded',jobs:[countryJob('3',['Japan']),countryJob('4',[])],slice:{cursor:'2',slice_size:2,next_cursor:null,complete:true}}]);
 const r=last.source_results[0];
 assert.deepEqual([r.observed_count,r.new,r.prefilter_rejected_count],[4,2,2]);
 assert.deepEqual(r.prefilter_rejected_by_reason,{source_country_not_included_v1:2});
 assert.deepEqual([r.source_country.evaluated,r.source_country.rejected,r.source_country.enforced,r.source_country.kept],[4,2,2,{country_included:1,no_structured_country:1,country_unrecognized:0}]);
 assert.equal(pf.receiptConservation(r).ok,true);
 assert.deepEqual(state.ledger.map(x=>x.external_job_id),['2','3']);
});

test('listing-first with listing enforcement: known rejections need no body; a policy change re-evaluates them',async()=>{
 const h=listingHarness(['141','142','143','144']);
 h.state.listing={mode:'enforce',title_exclude:['^Role 14[34]$']};
 const first=await h.call();
 assert.deepEqual([first.entry.new,first.entry.prefilter_rejected_count,first.entry.listing_fetch.mode],[2,2,'full_refresh']);
 assert.deepEqual(first.entry.prefilter_rejected_by_reason,{listing_title_excluded_v1:2});
 assert.deepEqual(h.state.ledger.map(d=>[d.external_job_id,d.gate_version,d.reason_code]),[['143','listing_prefilter_v1','listing_title_excluded_v1'],['144','listing_prefilter_v1','listing_title_excluded_v1']]);
 h.review();
 const skip=await h.call();
 assert.deepEqual(skip.calls,{listing:1,board:0,detail:[]},'no body for a known listing rejection');
 assert.equal(skip.entry.listing_fetch.prefilter_known_postings,2);assert.equal(skip.entry.unchanged_listing_skip,true);
 assert.deepEqual([skip.entry.prefiltered_known_count,skip.entry.known_unchanged,skip.entry.prefilter_rejected_count],[2,2,0]);
 assert.equal(h.state.ledger.length,2);
 // The owner narrows the rule: 144 is now kept, 143 is rejected under the new fingerprint.
 h.state.listing={mode:'enforce',title_exclude:['^Role 143$']};
 const changed=await h.call();
 // Both now need a body (more than a quarter of this small board), so this pass is the content=true read.
 assert.deepEqual([changed.calls.board,changed.entry.listing_fetch.reason],[1,'many_new_or_updated_postings']);
 // 143 is still rejected; this same run already holds its ledger row for that content, so it is known, not rewritten.
 assert.deepEqual([changed.entry.new,changed.entry.prefilter_rejected_count,changed.entry.prefiltered_known_count],[1,0,1]);
 assert.ok(h.state.rows.has('job-144'));assert.equal(h.state.rows.has('job-143'),false);
 assert.equal(h.state.ledger.length,2);
 assert.equal(lf.receiptConservation(changed.entry).ok,true);
});

// ---- Description salary fill (salary_text_v1) ----
test('a new posting without structured salary takes its description range with provenance',async()=>{
 const {tx,state}=enforceTx({listing:null});
 await enforceRun(tx,[
  enforceJob('1','AI Engineer','Remote',{description:'The base salary range for this role is $150,000 - $200,000 plus equity.'}),
  enforceJob('2','AI Engineer','Remote',{description:'The base salary range is $150,000 - $200,000.',salary_min:170000,salary_max:210000,salary_currency:'USD'}),
  enforceJob('3','AI Engineer','London',{description:'Salary £60,000 - £80,000'}),
  enforceJob('4','AI Engineer','Remote',{description:'Competitive pay.'}),
 ]);
 const row=id=>state.insertRows.find(x=>x.external_job_id===id);
 assert.deepEqual([row('1').salary_min,row('1').salary_max,row('1').salary_currency],[150000,200000,'USD']);
 assert.equal(row('1').snapshot._salary_source,'description');assert.equal(row('1').snapshot._salary_parse.basis,'base');
 assert.equal(row('1').snapshot._ats_content_hash,'h1','hashes stay over provider fields');
 assert.deepEqual([row('2').salary_min,row('2').salary_max,row('2').snapshot._salary_source],[170000,210000,undefined],'structured salary wins');
 assert.deepEqual([row('3').salary_max??null,row('3').snapshot._salary_source,row('3').snapshot._salary_parse.currency],[null,undefined,'GBP']);
 assert.deepEqual([row('4').salary_max??null,row('4').snapshot._salary_source,row('4').snapshot._salary_parse],[null,undefined,undefined]);
});

test('the description salary prefers the range for the person\'s own geography, and no place without one',async()=>{
 const description='Colorado: $110,000 - $150,000. New York: $125,000 - $170,000. San Francisco Bay Area: $135,000 - $185,000.';
 const run=async geography=>{const {tx,state}=enforceTx({listing:null,geography});await enforceRun(tx,[enforceJob('1','AI Engineer','Remote',{description})]);const r=state.insertRows[0];return {q:state.runQuery,got:[r.salary_min,r.salary_max,r.snapshot._salary_parse.basis]}};
 const ca=await run({allowed:['California','US remote']});
 assert.match(ca.q.replace(/\s+/g,' '),/\(select p\.geography from career\.job_search_profile p where p\.person_id=\? and p\.active order by p\.version desc limit 1\) as geography/,'the active profile of the run\'s person');
 assert.deepEqual(ca.got,[135000,185000,'location']);
 assert.deepEqual((await run({preferred:['Denver, CO']})).got,[110000,150000,'location']);
 assert.deepEqual((await run({preferred:['Denver']})).got,[110000,185000,'envelope'],'a city does not cover its state');
 assert.deepEqual((await run({allowed:['Colorado']})).got,[110000,150000,'location']);
 for(const none of [undefined,{},{allowed:['US remote']}])assert.deepEqual((await run(none)).got,[110000,185000,'envelope'],'no place: every range counts');
});

test('a known posting gets its description salary without reopening review',async()=>{
 const description='The base salary range is $150,000 - $200,000.';
 const reviewed=(id,extra={})=>({id:`job-${id}`,external_job_id:id,title:'AI Engineer',location:'Remote',description,status:'shadow_candidate',salary_min:null,salary_max:null,salary_currency:null,description_snapshot:{_ats_content_hash:`h${id}`,_ats_pending_review:false,_ats_material_hash:'m'},...extra});
 const priors={
  '1':reviewed('1'),
  '2':reviewed('2',{salary_min:150000,salary_max:200000,salary_currency:'USD',description_snapshot:{_ats_content_hash:'h2',_ats_pending_review:false,_ats_material_hash:'m',_salary_source:'description'}}),
  '3':reviewed('3',{salary_min:180000,salary_max:220000,salary_currency:'USD'}),
 };
 const {tx,state}=enforceTx({listing:null,priors});
 const r=(await enforceRun(tx,['1','2','3'].map(id=>enforceJob(id,'AI Engineer','Remote',{description})))).source_results[0];
 // 1: a legacy row gets the salary; 2: already filled from text, unchanged; 3: a provider salary is kept.
 assert.deepEqual([r.known_unchanged,r.changed,r.pending,r.new],[3,0,0,0]);
 const u=id=>state.updates.find(x=>x.id===`job-${id}`);
 assert.deepEqual([u('1').salary_mode,u('1').derived_salary_min,u('1').derived_salary_max,u('1').derived_salary_currency,u('1').pending],['derived',150000,200000,'USD',false]);
 assert.equal(u('1').salary_parse.parser,'salary_text_v1');
 assert.equal(u('2').salary_mode,'derived');assert.equal(u('3').salary_mode,'keep');
 // A description that no longer states pay clears a value it once supplied.
 const cleared=enforceTx({listing:null,priors:{'2':priors['2']}});
 await enforceRun(cleared.tx,[enforceJob('2','AI Engineer','Remote',{description:'Pay is competitive.',content_hash:'h2-new'})]);
 assert.deepEqual([cleared.state.updates[0].salary_mode,cleared.state.updates[0].derived_salary_max],['derived',null]);
});

// Email outreach (playbooks/outreach/email-outreach.md): synthetic fixtures only.
const EMAIL_CONTACT='a1b2c3d4-0000-4000-8000-0000000000e1';
const emailBody=`Hi Robin,

Your Who is hiring post for the founding FDE role caught my eye because the work is customer go-lives on TypeScript and Postgres, which is what I build every day.

I run a production multi-agent platform on my own and took an AI goal to a customer-facing proof of concept at work.

Would a short note on how I would approach your first deployments be useful?

Best,
Sam`;
const emailArgs={person_id:'person-a',request_id:'email-1',contact_id:EMAIL_CONTACT,stage:'first',subject:'Founding FDE: Sam Example',body:emailBody,hook_type:'published_invite',
 hook_evidence:[{kind:'invite',snippet:'Who is hiring post: Founding FDE, email me',url:'https://news.example.com/item?id=1'}],gmail_message_id:'msg-1',gmail_thread_id:'thr-1',approved_by:'owner in chat'};
test('email outreach tools are listed with the right access and required fields',()=>{
 for(const name of ['get_email_contacts','check_email_message']){const t=tools.find(x=>x.name===name);assert.ok(t,name);assert.equal(t.annotations.readOnlyHint,true);assert.deepEqual(t.inputSchema.required,['person_id'])}
 const req=name=>tools.find(x=>x.name===name).inputSchema.required;
 assert.deepEqual(req('add_email_contact'),['person_id','request_id','full_name','email','source','company_name']);
 assert.deepEqual(req('record_email_sent'),['person_id','request_id','contact_id','stage','subject','body','hook_type','hook_evidence','gmail_message_id','approved_by']);
 assert.deepEqual(req('record_email_reply'),['person_id','request_id','contact_id','gmail_message_id','summary']);
 assert.equal(validate('record_email_sent',emailArgs,owner),true);
 assert.throws(()=>validate('record_email_sent',emailArgs,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('record_email_sent',{...emailArgs,person_id:'person-b'},owner),/person_not_authorized/);
 assert.throws(()=>validate('record_email_sent',{...emailArgs,body:'Dear Hiring Manager,\n\n'+emailBody},owner),e=>e.message==='email_message_rejected');
 assert.throws(()=>validate('add_email_contact',{person_id:'person-a',request_id:'c-1',full_name:'Robin',email:'robin@example.dev',source:'company_site',company_name:'Example'},owner),e=>e.message==='email_contact_rejected'&&e.details.errors.some(x=>x.code==='email_source_url_required'));
 assert.throws(()=>validate('record_email_reply',{person_id:'person-a',request_id:'r-1',contact_id:EMAIL_CONTACT,gmail_message_id:'m',summary:'   '},owner),/invalid_summary/);
});
function emailTx({contact,sent=[],today=0,networking}){
 const queries=[],touches=[];let row=contact&&{...contact};
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.network_contact where id=?::uuid and person_id=? for update'))return row&&values[1]===row.person_id?[{...row}]:[];
  if(q.includes("and channel='email' and status in ('sent','replied') order by sent_at desc"))return sent;
  if(q.includes("touch_type='first_message'"))return [{n:today,networking}];
  if(q.includes('insert into career.network_touch')){touches.push(values);return [{id:'touch-'+touches.length}]}
  if(q.includes('update career.network_contact')){row={...row,status:'messaged',metadata:{...row.metadata,...values.find(v=>v&&typeof v==='object'&&v.email_outreach)}};return [{id:row.id,status:row.status,last_touch_at:emailArgs.sent_at,email_outreach:row.metadata.email_outreach}]}
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries,touches,get row(){return row}};
}
test('record_email_sent records one sent email touch, keeps the Gmail ids and enforces the daily pace',async()=>{
 const contact={id:EMAIL_CONTACT,person_id:'person-a',status:'queued',metadata:{channel:'email',email:'robin@example.dev'}};
 const s=emailTx({contact});
 const r=await specialWrite(s.tx,'record_email_sent',emailArgs);
 assert.deepEqual([r.recorded,r.contact_status,r.touch_type,r.stage],[true,'messaged','first_message','first']);
 const [person,contactId,touchType,channel,body,status]=[s.touches[0][0],s.touches[0][1],s.touches[0][2],'email',s.touches[0][3],'sent'];
 assert.deepEqual([person,contactId,touchType],['person-a',EMAIL_CONTACT,'first_message']);assert.match(body,/^Subject: Founding FDE: Sam Example\n\nHi Robin/);
 const insert=s.queries.find(x=>x.q.includes('insert into career.network_touch'));assert.match(insert.q,/'email'.*'sent'/s);
 assert.equal(s.row.metadata.email_outreach.sent[0].gmail_message_id,'msg-1');assert.equal(s.row.metadata.email_outreach.sent[0].approved_by,'owner in chat');
 await assert.rejects(specialWrite(emailTx({contact,today:5}).tx,'record_email_sent',emailArgs),e=>e.message==='email_daily_limit'&&e.status===429&&e.details.limit===5&&/Nothing was written/.test(e.details.action));
 // The person's own email_daily_limit replaces the default, either way.
 await assert.rejects(specialWrite(emailTx({contact,today:2,networking:{email_daily_limit:2}}).tx,'record_email_sent',emailArgs),e=>e.message==='email_daily_limit'&&e.details.limit===2);
 assert.equal((await specialWrite(emailTx({contact,today:5,networking:{email_daily_limit:8}}).tx,'record_email_sent',emailArgs)).recorded,true);
 await assert.rejects(specialWrite(emailTx({contact,sent:[{sent_at:new Date().toISOString()}]}).tx,'record_email_sent',emailArgs),e=>e.message==='email_already_sent');
 await assert.rejects(specialWrite(emailTx({contact:{...contact,metadata:{}}}).tx,'record_email_sent',emailArgs),e=>e.message==='email_contact_not_email');
 await assert.rejects(specialWrite(emailTx({contact:{...contact,person_id:'person-b'}}).tx,'record_email_sent',emailArgs),e=>e.message==='email_contact_not_found'&&e.status===404);
 const followup={...emailArgs,stage:'followup',subject:'Re: Founding FDE: Sam Example',body:'Hi Robin, a quick follow-up in case my note got buried. Happy to share more if useful. Best, Sam',gmail_message_id:'msg-2'};
 await assert.rejects(specialWrite(emailTx({contact:{...contact,status:'messaged'},sent:[{sent_at:new Date(Date.now()-2*86400000).toISOString()}]}).tx,'record_email_sent',followup),e=>e.message==='email_followup_too_soon');
 const later=emailTx({contact:{...contact,status:'messaged'},sent:[{sent_at:new Date(Date.now()-8*86400000).toISOString()}]});
 const f=await specialWrite(later.tx,'record_email_sent',followup);assert.deepEqual([f.touch_type,f.stage],['check_in','followup']);
});
test('email contacts stay out of the LinkedIn work list, pace count and dashboard queues',()=>{
 const block=serviceSource.slice(serviceSource.indexOf("if(name==='get_network_contacts'){"),serviceSource.indexOf("if(name==='get_email_contacts'){"));
 assert.match(block,/coalesce\(nc\.metadata->>'channel','linkedin'\)<>'email'/);
 assert.match(block,/touch_type in \('connect_note','first_message'\) and channel='linkedin'/);
 const emailBlock=serviceSource.slice(serviceSource.indexOf("if(name==='get_email_contacts'){"),serviceSource.indexOf("if(name==='check_email_message'){"));
 assert.match(emailBlock,/where nc\.person_id=\$\{p\} and nc\.metadata->>'channel'='email'/);assert.doesNotMatch(emailBlock,/\b(insert|update|delete)\b/i);
 const networking=readFileSync(new URL('../applygo-dashboard-api/networking.mjs',import.meta.url),'utf8'),today=readFileSync(new URL('../applygo-dashboard-api/today.mjs',import.meta.url),'utf8');
 assert.equal((networking.match(/coalesce\(metadata->>'channel','linkedin'\)<>'email'/g)||[]).length,3);
 for(const src of [networking,today])assert.match(src,/contact_id not in \(select id from career\.network_contact where person_id=\$\{person\} and metadata->>'channel'='email'\)/);
 assert.match(today,/from career\.network_contact where person_id=\$\{person\} and coalesce\(metadata->>'channel','linkedin'\)<>'email'/);
});

// Job tags (job-tags.mjs): a person-defined label list, set by the owner and applied to jobs for the dashboard filter.
function jobTagTx(policy={}){
 const state={policy:{...policy},snapshot:{},queries:[],audit:null};
 const tx=async(strings,...values)=>{
  const q=strings.join('?');state.queries.push({q,values});
  if(q.includes('select version,ranking_policy from career.job_search_profile'))return [{version:3,ranking_policy:state.policy}];
  if(q.includes('select ranking_policy from career.job_search_profile'))return [{ranking_policy:state.policy}];
  if(q.includes('update career.job_search_profile')){state.policy={...state.policy,...values.find(v=>v&&typeof v==='object')};return [{version:4}];}
  if(q.includes('insert into career.strategy_change')){state.audit=values;return [{id:'audit-1',created_at:'2026-11-13T00:00:00Z'}];}
  if(q.includes('insert into career.change_log')){state.log=values;return [];}
  if(q.includes('update career.job_posting')){state.snapshot={...state.snapshot,...values.find(v=>v&&typeof v==='object'&&!Array.isArray(v))};return [{id:MANUAL_JOB,tags:state.snapshot._tags}];}
  throw new Error('unexpected query '+q);
 };tx.json=x=>x;
 return {tx,state};
}
const TAGS=[{label:'Agentic',description:'Builds or deploys AI agents.'},{label:'Teaching',description:'Teaching or enablement is a core part of the job.'}];
test('update_job_tags and set_job_tags are listed owner writes with their required inputs',()=>{
 assert.deepEqual(tools.find(x=>x.name==='update_job_tags').inputSchema.required,['person_id','request_id','job_tags','requested_by','rationale']);
 assert.deepEqual(tools.find(x=>x.name==='set_job_tags').inputSchema.required,['person_id','request_id','job_id','tags']);
 const args={person_id:'person-a',request_id:'jt-1',job_tags:TAGS,requested_by:'owner',rationale:'dashboard filter'};
 assert.equal(validate('update_job_tags',args,owner),true);
 assert.throws(()=>validate('update_job_tags',{...args,job_tags:[{label:'Agentic',description:'x'},{label:'agentic',description:'y'}]},owner),/invalid_job_tags/);
 assert.throws(()=>validate('update_job_tags',args,{...owner,role:'viewer'}),/owner_access_required/);
});
test('update_job_tags stores the list on the search profile, versioned and audited',async()=>{
 const {tx,state}=jobTagTx({role_exceptions:['x'],job_tags:[{key:'old',label:'Old',description:'gone'},{key:'teaching',label:'Teaching',description:'Teaching or enablement is a core part of the job.',changed_at:'2026-10-01T00:00:00.000Z'}]});
 const r=await specialWrite(tx,'update_job_tags',{person_id:'person-a',request_id:'jt-2',job_tags:[...TAGS,{label:'Remote',description:'mine'}],requested_by:'owner',rationale:'dashboard filter'});
 assert.deepEqual(r.job_tags.map(t=>t.key),['agentic','teaching']);assert.deepEqual(r.removed_keys,['old']);assert.deepEqual(r.added_keys,['agentic']);assert.equal(r.version,4);
 assert.deepEqual(r.merged_into_builtin,['remote'],'a Remote entry is merged into the built-in tag');
 assert.equal(r.job_tags[1].changed_at,'2026-10-01T00:00:00.000Z','an unchanged tag keeps its stamp');
 assert.match(r.job_tags[0].changed_at,/^\d{4}-\d{2}-\d{2}T/,'a new tag is stamped');
 assert.deepEqual(state.policy.role_exceptions,['x'],'other ranking policy keys are kept');
 assert.ok(state.queries.some(x=>x.q.includes("'owner_job_tags'")));
 assert.deepEqual([state.log[2],state.log[3]],['Job tags: added agentic; removed old','update_job_tags jt-2'],'one change_log row names the change');
 await assert.rejects(specialWrite(tx,'update_job_tags',{person_id:'person-a',job_tags:TAGS}),/owner_change_audit_required/);
});
test('get_search_preferences reports the built-in Remote tag and the re-check state, and get_jobs lists the jobs to re-check',()=>{
 assert.match(serviceSource,/profile\.builtin_job_tags=BUILTIN_JOB_TAGS;profile\.job_tags_recheck=await jobTagRecheck\(sql,p,profile\.job_tags\)/);
 assert.match(serviceSource,/if\(a\.tag_check_pending===true\)return \{\.\.\.await jobsPendingTagCheck\(sql,p,await jobTagDefinitions\(sql,p\),\{limit:l,offset:o\}\)/);
 assert.equal(tools.find(x=>x.name==='get_jobs').inputSchema.properties.tag_check_pending.type,'boolean');
});
test('set_job_tags writes only tags from the person\'s list',async()=>{
 const {tx,state}=jobTagTx({job_tags:[{key:'agentic',label:'Agentic',description:'a'},{key:'teaching',label:'Teaching',description:'t'}]});
 const r=await specialWrite(tx,'set_job_tags',{person_id:'person-a',job_id:MANUAL_JOB,tags:['Teaching','agentic']});
 assert.deepEqual(r.tags,['agentic','teaching']);assert.deepEqual(state.snapshot._tags,['agentic','teaching']);
 await assert.rejects(specialWrite(tx,'set_job_tags',{person_id:'person-a',job_id:MANUAL_JOB,tags:['sales']}),e=>e.message==='invalid_job_tags'&&e.details.allowed.join()==='remote,agentic,teaching');
 assert.deepEqual((await specialWrite(tx,'set_job_tags',{person_id:'person-a',job_id:MANUAL_JOB,tags:['agentic','remote']})).tags,['remote','agentic'],'the built-in remote is always accepted');
 assert.match(state.snapshot._tags_checked_at,/^\d{4}-\d{2}-\d{2}T/,'the job is stamped as checked');
 assert.deepEqual((await specialWrite(tx,'set_job_tags',{person_id:'person-a',job_id:MANUAL_JOB,tags:[]})).tags,[]);
});
test('review_candidates_batch checks selection_dimensions.tags before any write and stores them on the job',()=>{
 assert.match(serviceSource,/const tagDefs=a\.reviews\.some\(\(r:any\)=>r\?\.selection_dimensions\?\.tags!=null\)\?await jobTagDefinitions\(tx,a\.person_id\):\[\];/);
 assert.match(serviceSource,/const tags=normalizeJobTagAssignment\(given\.tags,tagDefs\);/);
 assert.match(serviceSource,/\.\.\.\(r\.tags\?\{_tags:r\.tags,_tags_checked_at:new Date\(\)\.toISOString\(\)\}:\{\}\)/);
});
test('onboarding evidence tools: owner writes, viewers and other people are refused, oversize input never reaches the database',()=>{
 const ev={person_id:'person-a',request_id:'ev-1',records:[{kind:'experience',organization:'Example Corp',title:'Data Analyst'},{kind:'claim',statement:'Built the sales dashboard.',experience_ref:'x'}]};
 ev.records[0].ref='x';
 const resume={person_id:'person-a',request_id:'res-1',file_name:'resume-2024.pdf',content_type:'application/pdf',text:'Data Analyst at Example Corp'};
 for(const [name,args] of [['save_career_evidence',ev],['register_base_resume',resume]]){
  assert.equal(validate(name,args,owner),true,`${name} is an owner write`);
  assert.throws(()=>validate(name,args,{...owner,role:'viewer'}),/owner_access_required/);
  assert.throws(()=>validate(name,{...args,person_id:'person-b'},owner),/person_not_authorized/);
  assert.throws(()=>validate(name,{...args,request_id:undefined},owner),/required_request_id/);
  const t=tools.find(x=>x.name===name);
  assert.equal(t.annotations.readOnlyHint,false);assert.equal(t.inputSchema.additionalProperties,false);
 }
 assert.throws(()=>validate('save_career_evidence',{...ev,records:Array.from({length:26},(_,i)=>({kind:'skill',name:`S${i}`}))},owner),/invalid_records/);
 assert.throws(()=>validate('save_career_evidence',{...ev,records:[{kind:'claim',statement:'x'.repeat(1001)}]},owner),/evidence_field_too_long/);
 assert.throws(()=>validate('save_career_evidence',{...ev,records:[{kind:'skill',name:'SQL',person_id:'person-b'}]},owner),/unknown_evidence_field/);
 assert.throws(()=>validate('save_career_evidence',{...ev,source:{name:'cv',source_type:'gossip'}},owner),/invalid_evidence_source_type/);
 assert.throws(()=>validate('register_base_resume',{...resume,text:'x'.repeat(40001)},owner),/too_long_text/);
 assert.throws(()=>validate('register_base_resume',{...resume,byte_size:10*1024*1024+1},owner),/invalid_byte_size/);
 assert.throws(()=>validate('register_base_resume',{...resume,content_type:'image/png'},owner),/invalid_resume_content_type/);
 assert.equal(validate('get_base_resumes',{person_id:'person-a',include_text:true},{...owner,role:'viewer'}),false,'a viewer may read registered résumés');
 assert.match(serviceSource,/if\(name==='save_career_evidence'\)return saveCareerEvidence\(tx,a\);/);
 assert.match(serviceSource,/if\(name==='register_base_resume'\)return \{\.\.\.done,result:await attachUploadLink\(done\.result,/,'the upload link is signed after commit, never stored in the receipt');
});
test('onboarding profile and checkpoint tools: owner writes, viewers and other people are refused, bad input never reaches the database',async()=>{
 const profile={person_id:'person-a',request_id:'pr-1',fields:{headline_options:['Data analyst'],links:{linkedin:'https://www.linkedin.com/in/example'}}};
 const checkpoint={person_id:'person-a',request_id:'ck-1',steps:[{step:'upload_resumes',status:'done',note:'1 résumé'}],next_action:'Deconstruct the 2021 role'};
 for(const [name,args] of [['update_person_profile',profile],['save_onboarding_checkpoint',checkpoint]]){
  assert.equal(validate(name,args,owner),true,`${name} is an owner write`);
  assert.throws(()=>validate(name,args,{...owner,role:'viewer'}),/owner_access_required/);
  assert.throws(()=>validate(name,{...args,person_id:'person-b'},owner),/person_not_authorized/);
  assert.throws(()=>validate(name,{...args,request_id:undefined},owner),/required_request_id/);
  const t=tools.find(x=>x.name===name);
  assert.equal(t.annotations.readOnlyHint,false);assert.equal(t.inputSchema.additionalProperties,false);
 }
 assert.throws(()=>validate('update_person_profile',{...profile,fields:undefined},owner),/required_fields/);
 assert.throws(()=>validate('update_person_profile',{...profile,fields:{work_mode:'remote'}},owner),/unknown_profile_field/);
 assert.throws(()=>validate('update_person_profile',{...profile,fields:{phone:'call me'}},owner),/invalid_profile_phone/);
 validate('update_person_profile',{...profile,fields:{phone:'+1 555 010 0199',location:'Springfield, ST'}},owner);
 assert.throws(()=>validate('update_person_profile',{...profile,fields:{links:{website:'http://example.com'}}},owner),/invalid_profile_url/);
 assert.throws(()=>validate('update_person_profile',{...profile,fields:['full_name']},owner),/invalid_fields/);
 assert.throws(()=>validate('save_onboarding_checkpoint',{...checkpoint,steps:[{step:'warmup',status:'done'}]},owner),/unknown_onboarding_step/);
 assert.throws(()=>validate('save_onboarding_checkpoint',{person_id:'person-a',request_id:'ck-2'},owner),/onboarding_checkpoint_empty/);
 assert.throws(()=>validate('save_onboarding_checkpoint',{...checkpoint,next_action:'x'.repeat(501)},owner),/too_long_next_action/);
 assert.equal(validate('get_onboarding_progress',{person_id:'person-a'},{...owner,role:'viewer'}),false,'a viewer may read onboarding progress');
 assert.deepEqual(tools.find(x=>x.name==='save_onboarding_checkpoint').inputSchema.properties.steps.items.properties.step.enum,['upload_resumes','deconstruct','interviews','requirements','job_types','search_setup','dashboard','apply','email']);
 assert.match(serviceSource,/if\(name==='update_person_profile'\)return updatePersonProfile\(tx,a\);/);
 assert.match(serviceSource,/if\(name==='save_onboarding_checkpoint'\)return saveOnboardingCheckpoint\(tx,a\);/);
 assert.match(serviceSource,/if\(name==='get_onboarding_progress'\)return readOnboardingProgress\(sql,a\);/);
 const {ONBOARDING_STEPS}=await import(join(folder,'onboarding-profile.mjs'));
 for(const s of ONBOARDING_STEPS)for(const tool of s.tools)assert.ok(tools.some(x=>x.name===tool),`step ${s.step} names a real tool: ${tool}`);
});
test('setup records: owner writes, viewers refused, unknown steps refused, inputs bounded before the database',()=>{
 const step={person_id:'person-a',request_id:'setup-1',step:'database',status:'done',detail:{verified:'schema readback'}};
 const err={person_id:'person-a',request_id:'setup-2',component:'functions',code:'deploy_failed',message:'Deploy failed.',step:'functions',context:{run:1}};
 const fix={person_id:'person-a',request_id:'setup-3',error_id:'00000000-0000-4000-8000-000000000001',resolution:'Reran the deploy.'};
 for(const [name,args] of [['record_setup_step',step],['record_install_error',err],['resolve_install_error',fix]]){
  assert.equal(validate(name,args,owner),true,`${name} is an owner write`);
  assert.throws(()=>validate(name,args,{...owner,role:'viewer'}),/owner_access_required/);
  assert.throws(()=>validate(name,{...args,person_id:'person-b'},owner),/person_not_authorized/);
  assert.throws(()=>validate(name,{...args,request_id:undefined},owner),/required_request_id/);
  const t=tools.find(x=>x.name===name);
  assert.equal(t.annotations.readOnlyHint,false);assert.equal(t.inputSchema.additionalProperties,false);
 }
 assert.throws(()=>validate('record_setup_step',{...step,step:'deploy'},owner),e=>e.message==='unknown_setup_step'&&e.details.allowed.includes('setup_test'));
 assert.throws(()=>validate('record_setup_step',{...step,status:undefined},owner),/required_status/);
 assert.throws(()=>validate('record_setup_step',{...step,detail:[1]},owner),/invalid_detail/);
 assert.throws(()=>validate('record_setup_step',{...step,extra:1},owner),/unknown_argument_extra/);
 assert.throws(()=>validate('record_install_error',{...err,message:'x'.repeat(2001)},owner),/too_long_message/);
 assert.throws(()=>validate('record_install_error',{...err,step:'nope'},owner),/unknown_setup_step/);
 assert.throws(()=>validate('resolve_install_error',{...fix,error_id:'not-a-uuid'},owner),/invalid_error_id/);
 assert.equal(validate('get_setup_progress',{person_id:'person-a',include_resolved:true},{...owner,role:'viewer'}),false,'a viewer may read setup progress');
 assert.deepEqual(tools.find(x=>x.name==='record_setup_step').inputSchema.properties.step.enum,['explain','accounts','database','secrets','functions','dashboard','connector','setup_test']);
 assert.deepEqual(tools.find(x=>x.name==='record_install_error').inputSchema.required,['person_id','request_id','component','code','message']);
 for(const name of ['record_setup_step','record_install_error','resolve_install_error'])assert.match(serviceSource,new RegExp(`if\\(name==='${name}'\\)return [a-zA-Z]+\\(tx,a\\);`));
 assert.match(serviceSource,/if\(name==='get_setup_progress'\)return readSetupProgress\(sql,a\);/);
});
test('installation settings and recommendation policy: owner writes, viewers read, inputs checked before the database',()=>{
 const set={person_id:'person-a',request_id:'inst-1',settings:{sweep_policy:{max_runs_per_day:1}},scheduled_sweep:{'person-a':true}};
 const rec={person_id:'person-a',request_id:'rec-1',recommend_min_fit:80,requested_by:'owner',rationale:'Owner asked.'};
 for(const [name,args] of [['update_installation_settings',set],['update_recommendation_policy',rec]]){
  assert.equal(validate(name,args,owner),true,`${name} is an owner write`);
  assert.throws(()=>validate(name,args,{...owner,role:'viewer'}),/owner_access_required/);
  assert.throws(()=>validate(name,{...args,request_id:undefined},owner),/required_request_id/);
  assert.equal(tools.find(x=>x.name===name).inputSchema.additionalProperties,false);
 }
 assert.throws(()=>validate('update_installation_settings',{...set,settings:{run_cap:2}},owner),/unknown_installation_setting/);
 assert.throws(()=>validate('update_installation_settings',{...set,scheduled_sweep:{'person-b':true}},owner),/person_not_authorized/);
 assert.throws(()=>validate('update_installation_settings',{...set,settings:[1]},owner),/invalid_settings/);
 assert.throws(()=>validate('update_recommendation_policy',{...rec,recommend_min_fit:120},owner),/invalid_recommend_min_fit/);
 assert.throws(()=>validate('update_recommendation_policy',{...rec,requested_by:undefined},owner),/required_requested_by/);
 assert.equal(validate('get_installation_settings',{person_id:'person-a'},{...owner,role:'viewer'}),false,'a viewer may read the settings');
 assert.match(serviceSource,/if\(name==='get_installation_settings'\)return readInstallationSettings\(sql,a,g\);/);
 assert.match(serviceSource,/if\(name==='update_installation_settings'\)return updateInstallationSettings\(tx,a\);/);
 assert.match(serviceSource,/if\(name==='update_recommendation_policy'\)return updateRecommendationPolicy\(tx,a\);/);
 assert.match(serviceSource,/recommendation_policy:recommendationPolicy\(profile\)/);
});
test('screening rules: owner-only audited write, viewer read, pack and filters checked before the database',()=>{
 const pack={schema_version:1,rules:[{id:'intern',action:'light_screen',reason:'Role family: internship.',when:{title_any:'\\bIntern\\b'}}]};
 const args={person_id:'person-a',request_id:'screen-1',screening_rules:pack,discovery_filters:{text_any:['\\bAI\\b']},requested_by:'owner',rationale:'Import.'};
 assert.equal(validate('update_screening_rules',args,owner),true);
 assert.throws(()=>validate('update_screening_rules',args,{...owner,role:'viewer'}),/owner_access_required/);
 assert.throws(()=>validate('update_screening_rules',{...args,rationale:undefined},owner),/required_rationale/);
 assert.throws(()=>validate('update_screening_rules',{...args,screening_rules:{schema_version:1,rules:[{id:'x',action:'light_screen',reason:'r',when:{title_any:'('}}]}},owner),e=>e.message==='invalid_screening_rules'&&/invalid pattern/.test(e.details.problem));
 assert.throws(()=>validate('update_screening_rules',{...args,discovery_filters:{text_any:['a'],extra:[]}},owner),/invalid_discovery_filters/);
 assert.throws(()=>validate('update_screening_rules',{person_id:'person-a',request_id:'screen-2',requested_by:'owner',rationale:'x'},owner),/screening_change_required/);
 assert.equal(validate('update_screening_rules',{...args,screening_rules:null},owner),true,'null removes the pack');
 assert.equal(validate('get_screening_rules',{person_id:'person-a'},{...owner,role:'viewer'}),false,'a viewer may read');
 assert.deepEqual(tools.find(x=>x.name==='update_screening_rules').inputSchema.required,['person_id','request_id','requested_by','rationale']);
 assert.match(serviceSource,/if\(name==='update_screening_rules'\)return updateScreeningRules\(tx,a\);/);
 assert.match(serviceSource,/if\(name==='get_screening_rules'\)return readScreeningRules\(sql,a\);/);
});
