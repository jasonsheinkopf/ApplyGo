import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeSetupStep,normalizeInstallError,normalizeResolveError,normalizeProgressRead,readSetupProgress,recordSetupStep,recordInstallError,resolveInstallError,
 setupProgress,redactText,redactObject,SETUP_STEPS,SETUP_STEP_KEYS,SETUP_STATUSES,SETUP_LIMITS} from './setup-records.mjs';

// A small in-memory stand-in for the two tables. It plays the statements setup-records.mjs sends, including
// what the migration 031 trigger does to timestamps and attempts, so the module can be tested without a database.
function fakeSql({missing=false}={}){
 const steps=new Map(),errors=[];let clock=Date.parse('2026-12-12T10:00:00Z'),serial=0;
 const now=()=>new Date(clock+=1000).toISOString();
 const stamp=(row,old)=>{
  row.updated_at=now();
  if(old){row.created_at=old.created_at;row.attempts=Math.max(row.attempts??0,old.attempts);}
  if(row.status==='in_progress'&&old?.status!=='in_progress'){row.attempts=(row.attempts??0)+1;row.started_at=row.updated_at;}
  row.completed_at=['done','skipped'].includes(row.status)?(old?.status===row.status?old.completed_at:row.updated_at):null;
  return row;
 };
 const tx=(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  if(missing&&q.includes('career.'))throw Object.assign(new Error('relation does not exist'),{code:'42P01'});
  if(q.startsWith('select step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by from career.setup_step where step_key=?')){const r=steps.get(values[0]);return r?[{...r}]:[];}
  if(q.startsWith('select step_key,status,detail,attempts,started_at,completed_at,updated_at,updated_by from career.setup_step order by step_key'))return [...steps.values()].sort((a,b)=>a.step_key<b.step_key?-1:1).map(r=>({...r}));
  if(q==='select step_key,status from career.setup_step')return [...steps.values()].map(r=>({step_key:r.step_key,status:r.status}));
  if(q.startsWith('update career.setup_step set status=?,detail=?,updated_by=? where step_key=?')){
   const old=steps.get(values[3]),row=stamp({...old,status:values[0],detail:values[1].json,updated_by:values[2]},old);steps.set(row.step_key,row);return [{...row}];
  }
  if(q.startsWith('insert into career.setup_step(step_key,status,detail,updated_by)')){
   assert.ok(!steps.has(values[0]),'insert only a new step');
   const row=stamp({step_key:values[0],status:values[1],detail:values[2].json,updated_by:values[3],attempts:0,started_at:null,created_at:now()},null);steps.set(row.step_key,row);return [{...row}];
  }
  if(q.startsWith('select id::text as id from career.install_error where resolved_at is null and component=? and code=? and step_key is not distinct from ?'))
   return errors.filter(e=>!e.resolved_at&&e.component===values[0]&&e.code===values[1]&&(e.step_key??null)===(values[2]??null)).slice(-1).map(e=>({id:e.id}));
  if(q.startsWith('update career.install_error set occurrences=occurrences+1')){
   const e=errors.find(x=>x.id===values[3]);Object.assign(e,{occurrences:e.occurrences+1,last_occurred_at:now(),message:values[0],context:values[1].json,recorded_by:values[2]});return [{...e}];
  }
  if(q.startsWith('insert into career.install_error(step_key,component,code,message,context,recorded_by)')){
   const t=now(),e={id:`00000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`,step_key:values[0],component:values[1],code:values[2],message:values[3],context:values[4].json,recorded_by:values[5],occurrences:1,occurred_at:t,last_occurred_at:t,resolved_at:null,resolved_by:null,resolution:null};
   errors.push(e);return [{...e}];
  }
  if(q.startsWith('select count(*)::int as n from career.install_error where resolved_at is null'))return [{n:errors.filter(e=>!e.resolved_at).length}];
  if(q.includes('from career.install_error where resolved_at is null order by last_occurred_at desc'))return errors.filter(e=>!e.resolved_at).reverse().slice(0,values[0]).map(e=>({...e}));
  if(q.includes('from career.install_error where resolved_at is not null order by resolved_at desc'))return errors.filter(e=>e.resolved_at).reverse().slice(0,values[0]).map(e=>({...e}));
  if(q.includes('from career.install_error where id=?::uuid for update'))return errors.filter(e=>e.id===values[0]).map(e=>({...e}));
  if(q.startsWith('update career.install_error set resolved_at=now(),resolved_by=?,resolution=? where id=?::uuid')){
   const e=errors.find(x=>x.id===values[2]);Object.assign(e,{resolved_at:now(),resolved_by:values[0],resolution:values[1]});return [{...e}];
  }
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>({json:x});
 return {tx,steps,errors};
}
const base={person_id:'alex',request_id:'setup-1'};

test('the step list is the AGENTS.md setup checklist, in order, with the same keys and minutes',()=>{
 const agents=readFileSync(new URL('../../../../AGENTS.md',import.meta.url),'utf8');
 const rows=[...agents.matchAll(/^\| (\d) \| (.+?) \(`([a-z_]+)`\) \| (\d+) \|/gm)].map(m=>({n:Number(m[1]),title:m[2],key:m[3],minutes:Number(m[4])}));
 assert.deepEqual(rows.map(r=>r.key),SETUP_STEP_KEYS);
 assert.deepEqual(rows.map(r=>[r.title,r.minutes]),SETUP_STEPS.map(s=>[s.title,s.minutes]));
 assert.deepEqual(rows.map(r=>r.n),SETUP_STEPS.map((_,i)=>i+1));
});

test('inputs are bounded; unknown steps are refused with the allowed list',()=>{
 assert.throws(()=>normalizeSetupStep({...base,step:'databse',status:'done'}),e=>e.message==='unknown_setup_step'&&e.details.allowed.join()===SETUP_STEP_KEYS.join());
 assert.throws(()=>normalizeSetupStep({...base,step:'database',status:'finished'}),e=>e.message==='invalid_setup_status'&&e.details.allowed.join()===SETUP_STATUSES.join());
 assert.throws(()=>normalizeSetupStep({...base,step:'database',status:'done',detail:['x']}),/invalid_detail/);
 assert.throws(()=>normalizeSetupStep({...base,step:'database',status:'done',detail:{note:'x'.repeat(SETUP_LIMITS.detail_json)}}),e=>e.message==='detail_too_large'&&e.status===413);
 assert.throws(()=>normalizeSetupStep({...base,step:'database',status:'done',detail:{a:{b:{c:{d:{e:1}}}}}}),/setup_record_too_deep/);
 assert.throws(()=>normalizeSetupStep({...base,step:'database',status:'done',updated_by:' '}),/invalid_updated_by/);
 assert.deepEqual(normalizeSetupStep({...base,step:' Database ',status:'done'}),{step:'database',status:'done',detail:undefined,redacted:0,updated_by:'applygo-mcp'});
 assert.deepEqual(normalizeSetupStep({...base,step:'database',status:'pending',detail:null}).detail,{});
 const err={...base,component:'Functions',code:'HTTP 401',message:'Deploy failed'};
 assert.deepEqual(Object.values(normalizeInstallError(err)).slice(0,3),[null,'functions','HTTP_401']);
 assert.throws(()=>normalizeInstallError({...err,step:'deploy'}),/unknown_setup_step/);
 assert.throws(()=>normalizeInstallError({...err,component:'9lives'}),/invalid_error_component/);
 assert.throws(()=>normalizeInstallError({...err,code:'<script>'}),/invalid_error_code/);
 assert.throws(()=>normalizeInstallError({...err,message:'  '}),/invalid_error_message/);
 assert.throws(()=>normalizeInstallError({...err,message:'x'.repeat(SETUP_LIMITS.message+1)}),e=>e.message==='error_message_too_long'&&e.status===413);
 assert.throws(()=>normalizeInstallError({...err,context:'run 7'}),/invalid_context/);
 assert.throws(()=>normalizeResolveError({...base,error_id:'1',resolution:'Fixed.'}),/invalid_error_id/);
 assert.throws(()=>normalizeResolveError({...base,error_id:'00000000-0000-4000-8000-000000000001',resolution:'x'.repeat(SETUP_LIMITS.resolution+1)}),/invalid_resolution/);
 assert.throws(()=>normalizeProgressRead({include_resolved:'yes'}),/invalid_include_resolved/);
 assert.equal(normalizeProgressRead({limit:500}).limit,SETUP_LIMITS.errors);
});

test('secrets are redacted from messages, details and context; ordinary names and codes are kept',()=>{
 const cases=[
  ['connect to postgresql://applygo_runtime:npg_AbCdEf123456@ep-example.region.aws.neon.tech/applygo_production failed','connect to postgresql://applygo_runtime:<redacted>@ep-example.region.aws.neon.tech/applygo_production failed'],
  ['Authorization: Bearer abc.def.ghi-jkl','Authorization: Bearer <redacted>'],
  ['token ghp_0123456789abcdefABCDEF rejected','token <redacted> rejected'],
  ['set password=hunter22, retry','set password=<redacted>, retry'],
  ['key AKIAABCDEFGHIJKLMNOP leaked','key <redacted> leaked'],
  ['hash 3f786850e387550fdab836ed7e6dc881de23001b','hash <redacted>'],
 ];
 for(const [input,want] of cases)assert.equal(redactText(input).text,want);
 for(const keep of ['function public.applygo_dashboard_network_action_for_device failed with 42P01','HTTP 401 from https://your-dashboard.vercel.app','NEON_API_KEY is missing'])assert.deepEqual(redactText(keep),{text:keep,redacted:0});
 const r=redactObject({secrets_set:['NEON_API_KEY','APPLYGO_HYDRATOR_TOKEN'],hydrator_token:'abc123',nested:{DATABASE_URL:'postgres://a:b@h/d',ok:true},count:3});
 assert.deepEqual(r.value,{secrets_set:['NEON_API_KEY','APPLYGO_HYDRATOR_TOKEN'],hydrator_token:'<redacted>',nested:{DATABASE_URL:'<redacted>',ok:true},count:3});
 assert.equal(r.redacted,2);
 const e=normalizeInstallError({...base,component:'database',code:'auth_failed',message:'psql postgres://owner:s3cret@ep-x.example/db',context:{connection_string:'postgres://owner:s3cret@ep-x.example/db'}});
 assert.equal(e.message,'psql postgres://owner:<redacted>@ep-x.example/db');
 assert.deepEqual([e.context,e.redacted],[{connection_string:'<redacted>'},2]);
});

test('progress: missing steps are pending, done/now/next follow the checklist, open errors are counted per step',()=>{
 const p=setupProgress([
  {step_key:'explain',status:'done',detail:{},attempts:1},
  {step_key:'accounts',status:'skipped',detail:{}},
  {step_key:'database',status:'failed',detail:{},attempts:2},
  {step_key:'retired_step',status:'done',detail:{}},
 ],[{id:'e1',step_key:'database'},{id:'e2',step_key:null}]);
 assert.deepEqual(p.steps.map(s=>s.status),['done','skipped','failed','pending','pending','pending','pending','pending']);
 assert.deepEqual([p.now,p.next,p.complete,p.done_count,p.total,p.minutes_left],['database','secrets',false,2,8,32]);
 assert.equal(p.steps[2].open_errors,1);
 assert.deepEqual(p.display.slice(0,5),['done  1. What ApplyGo is, costs, repo access','skip  2. Accounts and connectors','now   3. Database (failed, 1 open error)','next  4. Keys and secrets','      5. Functions']);
 assert.deepEqual(p.other_steps.map(s=>s.key),['retired_step']);
 const all=setupProgress(SETUP_STEP_KEYS.map(k=>({step_key:k,status:'done'})));
 assert.deepEqual([all.complete,all.now,all.next,all.minutes_left],[true,null,null,0]);
});

test('record_setup_step creates, updates and resumes; attempts and timestamps follow the trigger rules',async()=>{
 const f=fakeSql();
 const start=await recordSetupStep(f.tx,{...base,step:'explain',status:'in_progress'});
 assert.deepEqual([start.action,start.previous_status,start.step.attempts,start.now,start.next],['created','pending',1,'explain','accounts']);
 const done=await recordSetupStep(f.tx,{...base,step:'explain',status:'done',detail:{verified:'cost estimate given'},updated_by:'claude'});
 assert.deepEqual([done.action,done.previous_status,done.step.status,done.step.updated_by,done.now],['updated','in_progress','done','claude','accounts']);
 assert.ok(done.step.completed_at);
 const again=await recordSetupStep(f.tx,{...base,step:'explain',status:'done'});
 assert.equal(again.action,'unchanged','same status and no new detail writes nothing');
 assert.deepEqual(again.step.detail,{verified:'cost estimate given'},'omitting detail keeps it');
 await recordSetupStep(f.tx,{...base,step:'accounts',status:'in_progress'});
 await recordSetupStep(f.tx,{...base,step:'accounts',status:'failed',detail:{missing:'vercel'}});
 const retry=await recordSetupStep(f.tx,{...base,step:'accounts',status:'in_progress'});
 assert.equal(retry.step.attempts,2,'a second start counts a second attempt');
 assert.equal(retry.step.completed_at,null);
 const cleared=await recordSetupStep(f.tx,{...base,step:'accounts',status:'in_progress',detail:null});
 assert.deepEqual([cleared.action,cleared.step.detail,cleared.step.attempts],['updated',{},2]);
 const secret=await recordSetupStep(f.tx,{...base,step:'database',status:'done',detail:{note:'used postgres://owner:pw@ep-x.example/db'}});
 assert.deepEqual([secret.step.detail.note,secret.redacted],['used postgres://owner:<redacted>@ep-x.example/db',1]);
 // A new session resumes from the database: the first step that is not done or skipped.
 const progress=await readSetupProgress(f.tx,{person_id:'alex'});
 assert.deepEqual([progress.now,progress.next,progress.done_count],['accounts','secrets',2]);
 assert.equal(progress.display[1],'now   2. Accounts and connectors (in progress)');
});

test('record_install_error counts repeats; resolve_install_error closes once and refuses unknown ids',async()=>{
 const f=fakeSql();
 const err={...base,step:'functions',component:'functions',code:'deploy_failed',message:'Deploy Neon functions failed at bundle',context:{run:12}};
 const first=await recordInstallError(f.tx,err);
 assert.deepEqual([first.action,first.error.occurrences,first.open_error_count,first.error.step],['recorded',1,1,'functions']);
 const repeat=await recordInstallError(f.tx,{...err,message:'Deploy Neon functions failed again',context:{run:13}});
 assert.deepEqual([repeat.action,repeat.error.id,repeat.error.occurrences,repeat.error.message,repeat.error.context],['repeated',first.error.id,2,'Deploy Neon functions failed again',{run:13}]);
 const other=await recordInstallError(f.tx,{...err,step:undefined,component:'dashboard',code:'HTTP_200_anonymous'});
 assert.equal(other.open_error_count,2);
 let progress=await readSetupProgress(f.tx,{person_id:'alex'});
 assert.deepEqual([progress.open_error_count,progress.open_errors.map(e=>e.code),progress.steps[4].open_errors],[2,['HTTP_200_anonymous','deploy_failed'],1]);
 assert.equal(progress.resolved_errors,undefined);
 const fixed=await resolveInstallError(f.tx,{...base,error_id:first.error.id,resolution:'Set NEON_PROJECT_ID and reran the deploy.'});
 assert.deepEqual([fixed.action,fixed.open_error_count,fixed.error.resolution],['resolved',1,'Set NEON_PROJECT_ID and reran the deploy.']);
 const twice=await resolveInstallError(f.tx,{...base,error_id:first.error.id,resolution:'Another note.'});
 assert.deepEqual([twice.action,twice.error.resolution],['already_resolved','Set NEON_PROJECT_ID and reran the deploy.']);
 await assert.rejects(resolveInstallError(f.tx,{...base,error_id:'00000000-0000-4000-8000-999999999999',resolution:'x'}),e=>e.message==='install_error_not_found'&&e.status===404);
 const again=await recordInstallError(f.tx,err);
 assert.equal(again.action,'recorded','a resolved error is not reopened; a new failure is a new entry');
 progress=await readSetupProgress(f.tx,{person_id:'alex',include_resolved:true});
 assert.deepEqual(progress.resolved_errors.map(e=>e.id),[first.error.id]);
});

test('before migration 031 the tools say what to apply instead of a bare database error',async()=>{
 const f=fakeSql({missing:true});
 await assert.rejects(readSetupProgress(f.tx,{person_id:'alex'}),e=>e.message==='setup_records_unavailable'&&e.status===409&&/031_installation_setup_records/.test(e.details.action));
 await assert.rejects(recordSetupStep(f.tx,{...base,step:'database',status:'done'}),/setup_records_unavailable/);
 await assert.rejects(recordInstallError(f.tx,{...base,component:'database',code:'x',message:'y'}),/setup_records_unavailable/);
});

test('migration 031 creates both tables idempotently, writes no rows and grants the runtime role',()=>{
 const sql=readFileSync(new URL('../../../migrations/031_installation_setup_records.sql',import.meta.url),'utf8');
 const code=sql.split('\n').filter(l=>!l.trim().startsWith('--')).join('\n');
 assert.match(code,/create table if not exists career\.setup_step/);
 assert.match(code,/create table if not exists career\.install_error/);
 assert.match(code,/create index if not exists install_error_open_idx/);
 assert.match(code,/drop trigger if exists setup_step_stamp_trg/);
 assert.doesNotMatch(code,/\binsert\s+into\b|\bdelete\s+from\b|\btruncate\b|\bdrop\s+table\b/i);
 assert.match(code,/grant select, insert, update on career\.setup_step, career\.install_error to applygo_runtime/);
 for(const s of SETUP_STATUSES)assert.ok(code.includes(`'${s}'`),`status ${s} allowed by the table`);
 assert.match(code,/length\(message\) between 1 and 2000/);
});

test('redaction never pushes a value past the column limits',()=>{
 const long='a '.repeat(990)+'pw=x pw=x password=x password=y';
 const e=normalizeInstallError({person_id:'alex',component:'database',code:'x',message:long.slice(0,SETUP_LIMITS.message)});
 assert.ok(e.message.length<=SETUP_LIMITS.message);
 const big={};for(let i=0;i<300;i++)big['k'+i]=1;
 const s=normalizeSetupStep({step:'database',status:'done',detail:big});
 assert.ok(JSON.stringify(s.detail).length<=SETUP_LIMITS.detail_json);
});
