import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {JOB_VISIBLE_SQL,NEEDS_SUBMIT_SQL,APPLICATION_STAGE_SQL,APPLICATION_STAGE_FILTERS,applicationLinks} from '../../neon/functions/src/applygo-dashboard-api/job-visibility.mjs';
import {pipelineMetrics,emptyPipelineMetrics,normalizeProvider,providerFromUrl,normalizeManualReason,summarizeManualSubmit,summarizeSweep,PROVIDERS,MANUAL_REASONS} from '../../neon/functions/src/applygo-dashboard-api/pipeline-metrics.mjs';

// Fictional fixture data only. "Now" is a fixed afternoon, so "today" (UTC) began 14 hours earlier.
const NOW=new Date('2026-09-09T14:00:00Z');
const hoursAgo=h=>new Date(NOW.getTime()-h*3600000).toISOString();
const fixture={
 submissions:[
  {applied_at:hoursAgo(1),job_url:'https://example.com/careers/1',agent_provider:'Greenhouse'},   // agent provider wins over the host
  {applied_at:hoursAgo(2),job_url:'https://job-boards.greenhouse.io/fixture/jobs/2',agent_provider:null},
  {applied_at:hoursAgo(3),job_url:'https://jobs.ashbyhq.com/fixture/3',agent_provider:''},
  {applied_at:hoursAgo(20),job_url:'https://jobs.lever.co/fixture/4',agent_provider:null},          // yesterday (UTC)
  {applied_at:hoursAgo(30),job_url:'https://fixture.wd5.myworkdayjobs.com/en-US/External/job/5',agent_provider:null},
  {applied_at:hoursAgo(40),job_url:'https://jobs.gem.com/fixture/6',agent_provider:null},
  {applied_at:hoursAgo(50),job_url:'https://greenhouse.io.example.net/7',agent_provider:null},        // look-alike host is other
  {applied_at:hoursAgo(60),job_url:null,agent_provider:'workday_v2'},
  {applied_at:hoursAgo(200),job_url:'https://jobs.lever.co/fixture/old',agent_provider:null}         // outside the 7-day window
 ],
 manual:[{reason:'CAPTCHA at submit',n:3},{reason:'Workday account needed',n:2},{reason:'Human-verification questions',n:1},{reason:'Login required (SSO)',n:1},{reason:'Asked for a portfolio PDF',n:1}],
 outcomes:{responses_total:5,responses_7d:2,rejections_total:9,rejections_7d:3},
 still_open:1,waiting:4,
 run:{status:'completed',started_at:'2026-09-09T09:55:00Z',completed_at:'2026-09-09T11:00:00Z',
  summary:{sweep_timing:{sources_timed:230,sources_untimed:10,first_receipt_at:'2026-09-09T10:00:00Z',last_receipt_at:'2026-09-09T10:45:00Z',receipt_span_ms:2700000},funnel:{retrieved:1180,recommended:7}}}
};
function fakeSql(data,queries=[]){
 const sql=async(strings,...values)=>{
  const q=strings.join('$');queries.push({q,values});
  if(q.includes('dashboard_access'))return [{person_id:'fixture'}];
  if(q.includes('applygo_dashboard_pipeline_stats'))return [{data:{applied:3,application_stage_history:[],...data.stats}}];
  if(q.includes("source_type='agent_submission'"))return data.submissions||[];
  if(q.includes('_manual_submit_reason'))return data.manual||[];
  if(q.includes('responses_total'))return data.outcomes?[data.outcomes]:[];
  if(q.includes('from career.search_run'))return data.run?[data.run]:[];
  throw new Error('unexpected query '+q);
 };
 // Counts that share the Jobs list's visibility rules (#1370) are built with sql.unsafe and bound parameters.
 sql.unsafe=async(q,values)=>{
  queries.push({q,values});
  if(q.includes('_manual_submit_reason'))return data.manual||[];
  if(q.includes('n from career.application a'))return data.waiting==null?[]:[{n:data.waiting}];
  if(q.includes('from career.job_posting j'))return data.still_open==null?[]:[{n:data.still_open}];
  throw new Error('unexpected query '+q);
 };
 return sql;
}

test('providers come from the agent submission, then the job URL host',()=>{
 assert.deepEqual(PROVIDERS,['greenhouse','ashby','lever','workday','gem','other']);
 assert.equal(normalizeProvider('Greenhouse'),'greenhouse');assert.equal(normalizeProvider('workday_v2'),'workday');assert.equal(normalizeProvider('smartrecruiters'),'other');assert.equal(normalizeProvider(null),'other');
 for(const [url,want] of [['https://boards.greenhouse.io/x/jobs/1','greenhouse'],['https://jobs.ashbyhq.com/x','ashby'],['https://jobs.lever.co/x/1','lever'],['https://x.wd1.myworkdayjobs.com/a','workday'],['https://jobs.gem.com/x','gem'],
  ['https://example.com/careers','other'],['https://greenhouse.io.example.net/','other'],['not a url','other'],[null,'other']])assert.equal(providerFromUrl(url),want,String(url));
});
test('manual-submit reasons normalize into five buckets',()=>{
 assert.deepEqual(MANUAL_REASONS,['captcha','login_required','account_required','human_verification','other']);
 for(const [text,want] of [['CAPTCHA at submit','captcha'],['hCaptcha challenge','captcha'],['Human-verification questions','human_verification'],['Are you a robot?','human_verification'],
  ['Login required','login_required'],['Must sign in first','login_required'],['Workday account needed','account_required'],['Create an account to apply','account_required'],['Asked for salary history','other'],['','other']])
  assert.equal(normalizeManualReason(text),want,text);
 // A set_manual_submit code (#1337) wins over its free-text detail; unknown codes fall back to the text.
 assert.equal(normalizeManualReason('Account required: Workday sign-in page','account_required'),'account_required');
 assert.equal(normalizeManualReason('Unanswerable application question: Are you a robot?','unanswerable_question'),'other');
 assert.equal(normalizeManualReason('CAPTCHA at submit','made_up'),'captcha');
 assert.equal(normalizeManualReason('Login required',null),'login_required');
 assert.equal(summarizeManualSubmit([{reason:'Account required: sign in with SSO',code:'account_required',n:2},{reason:'Login required (SSO)',code:null,n:1}]).by_reason.account_required,2);
});
test('pipeline metrics count submissions, blocked jobs, outcomes and the last sweep from fixture data',async()=>{
 const queries=[];const m=await pipelineMetrics(fakeSql(fixture,queries),'fixture',NOW);
 assert.equal(m.timezone,'UTC');assert.equal(m.window_days,7);
 assert.equal(m.submitted.today,3);assert.equal(m.submitted.last_7_days,8);
 assert.deepEqual(m.submitted.by_provider,[
  {provider:'greenhouse',today:2,last_7_days:2},{provider:'ashby',today:1,last_7_days:1},{provider:'lever',today:0,last_7_days:1},
  {provider:'workday',today:0,last_7_days:2},{provider:'gem',today:0,last_7_days:1},{provider:'other',today:0,last_7_days:1}]);
 assert.deepEqual(m.manual_submit,{total:8,by_reason:{captcha:3,login_required:1,account_required:2,human_verification:1,other:1}});
 assert.deepEqual(m.responses,{last_7_days:2,total:5});assert.deepEqual(m.rejections,{last_7_days:3,total:9});
 assert.deepEqual(m.last_sweep,{status:'completed',started_at:'2026-09-09T10:00:00.000Z',finished_at:'2026-09-09T10:45:00.000Z',duration_ms:2700000,timing_source:'sweep_timing',sources:240,candidates:1180,recommended:7});
 assert.ok(!JSON.stringify(m).includes('CAPTCHA at submit'),'free-text reasons never leave the API');
 // Every read is person-scoped and read-only.
 for(const {q,values} of queries){assert.match(q,/person_id=\$/);assert.ok(values.includes('fixture'));assert.ok(values.every(v=>v==='fixture'||/^2026-09-02T14/.test(v)));assert.doesNotMatch(q,/\b(insert|update|delete)\b/i)}
 const [submitted,manual,open,waiting,outcomes,run]=queries.map(x=>x.q);
 assert.match(submitted,/a\.applied_at>=\$::timestamptz/);assert.match(submitted,/raw_metadata->>'provider'/);assert.equal(queries[0].values[1],'2026-09-02T14:00:00.000Z');
 assert.match(manual,/coalesce\(lower\(j\.status\),''\)='recommended'/);assert.match(manual,/description_snapshot->>'_manual_submit_code' code/);assert.match(manual,/not exists\(select 1 from career\.application a/);
 // Needs your submit and Still open count only jobs the Jobs list can show (#1370).
 assert.ok(manual.includes(JOB_VISIBLE_SQL)&&manual.includes(NEEDS_SUBMIT_SQL));assert.ok(open.includes(JOB_VISIBLE_SQL));assert.ok(waiting.includes(APPLICATION_STAGE_SQL)&&waiting.includes(APPLICATION_STAGE_FILTERS.waiting));
 assert.equal(m.still_open,1);assert.equal(m.waiting,4);
 assert.match(outcomes,/like '%interview%'/);assert.match(outcomes,/'rejected'/);
 assert.match(run,/order by started_at desc/);assert.match(run,/\(summary->'sweep_timing'\)-'slowest_sources'/,'company names in slowest_sources are dropped');
});
test('the last sweep falls back to the search run times and summary counts',()=>{
 assert.equal(summarizeSweep(undefined),null);
 assert.deepEqual(summarizeSweep({status:'partial',started_at:'2026-09-09T10:00:00Z',completed_at:'2026-09-09T10:30:00Z',summary:{funnel:{retrieved:'90'},source_count:12,recommended_count:2}}),
  {status:'partial',started_at:'2026-09-09T10:00:00.000Z',finished_at:'2026-09-09T10:30:00.000Z',duration_ms:1800000,timing_source:'search_run',sources:12,candidates:90,recommended:2});
 assert.deepEqual(summarizeSweep({status:'running',started_at:'2026-09-09T10:00:00Z',completed_at:null,summary:null}),
  {status:'running',started_at:'2026-09-09T10:00:00.000Z',finished_at:null,duration_ms:null,timing_source:'search_run',sources:null,candidates:null,recommended:null});
});
test('the stats view carries pipeline_metrics; empty data is zeros and a failure keeps the stats',async()=>{
 // The API uses the real clock, so shift the fixture to the same offsets from now.
 const fresh={...fixture,submissions:fixture.submissions.map(r=>({...r,applied_at:new Date(Date.parse(r.applied_at)-NOW.getTime()+Date.now()).toISOString()}))};
 const full=await dashboardData(fakeSql(fresh),'hash','fixture','stats',0);
 assert.equal(full.stats.applied,3);assert.equal(full.pipeline_metrics.submitted.last_7_days,8);
 const empty=await dashboardData(fakeSql({}),'hash','fixture','stats',0);
 const {as_of,...rest}=empty.pipeline_metrics,{as_of:_,...want}=emptyPipelineMetrics();
 assert.deepEqual(rest,want);assert.equal(empty.pipeline_metrics.submitted.by_provider.length,6);assert.equal(empty.pipeline_metrics.last_sweep,null);
 const broken=fakeSql(fixture),failing=async(strings,...values)=>{if(strings.join('').includes('agent_submission'))throw new Error('fixture failure');return broken(strings,...values)};
 const errors=console.error;console.error=()=>{};
 try{const partial=await dashboardData(failing,'hash','fixture','stats',0);assert.equal(partial.pipeline_metrics,null);assert.equal(partial.stats.applied,3)}finally{console.error=errors}
 // Other views never run the extra queries, and an unauthorized device reads nothing.
 const queries=[];await dashboardData(fakeSql(fixture,queries),'hash','fixture','gaps',0).catch(()=>{});
 assert.ok(!queries.some(x=>x.q.includes('agent_submission')));
 const denied=[];assert.equal(await dashboardData(fakeSql(fixture,denied),'hash','someone-else','stats',0),null);assert.equal(denied.length,1);
});

// #1370: Still open equals the Jobs list with "No limit". One shared fragment holds the Jobs visibility rules.
test('Still open uses exactly the Jobs list visibility rules, without the age filter',async()=>{
 for(const rule of [/j\.person_id=\$1/,/j\.fit_score is not null/,/not like 'shadow%'/,/not in \('passed','invalid'\)/,/feedback_type in \('pass','invalid','applied'\)/,
  /a\.applied_at is not null or lower\(a\.status\) not in \('planned','materials_ready','draft','resume_ready','cover_letter_ready'\)/,/career\.dashboard_job_link_verified\(j\.id\)/])assert.match(JOB_VISIBLE_SQL,rule);
 assert.doesNotMatch(JOB_VISIBLE_SQL,/make_interval|posted_at|discovered_at/,'the user-selected age filter is not part of "actionable"');
 // The Jobs view runs the same fragment, then its own age filter.
 const seen=[],sql=async()=>[{person_id:'fixture'}];sql.unsafe=async(q,values)=>{seen.push({q,values});return []};
 await dashboardData(sql,'hash','fixture','jobs',0,{age:'60'});
 assert.ok(seen[0].q.includes(JOB_VISIBLE_SQL));assert.match(seen[0].q,/make_interval\(days=>\$2::int\)/);assert.equal(seen[0].values[0],'fixture');
 // The stats view replaces the RPC's broader count and reports the jobs Jobs does not list.
 const owner={...fixture,still_open:1,stats:{recommended_open:12,rated_total:40}};
 const stats=await dashboardData(fakeSql(owner),'hash','fixture','stats',0);
 assert.equal(stats.pipeline_metrics.still_open,1);assert.equal(stats.stats.recommended_open,1);assert.equal(stats.stats.recommended_open_unlisted,11);assert.equal(stats.stats.rated_total,40);
 const none=await dashboardData(fakeSql({...owner,still_open:0}),'hash','fixture','stats',0);
 assert.equal(none.stats.recommended_open,0);assert.equal(none.stats.recommended_open_unlisted,12);
 // When the metrics fail, the RPC's stats stay as they were.
 const base=fakeSql(owner),failing=async(strings,...values)=>{if(strings.join('').includes('agent_submission'))throw new Error('fixture failure');return base(strings,...values)};failing.unsafe=base.unsafe;
 const errors=console.error;console.error=()=>{};
 try{const partial=await dashboardData(failing,'hash','fixture','stats',0);assert.equal(partial.stats.recommended_open,12);assert.equal(partial.stats.recommended_open_unlisted,undefined)}finally{console.error=errors}
});
test('drill-down filters list the counted jobs and applications under the same authorization and person scope',async()=>{
 const seen=[],sql=async(strings,...values)=>{const q=strings.join('$');seen.push({q,values});if(q.includes('dashboard_access'))return [{person_id:'fixture'}];if(q.includes('pipeline_stats'))return [{data:{application_stage_history:[]}}];return []};
 sql.unsafe=async(q,values)=>{seen.push({q,values});return [{id:'x',total_count:1}]};
 const jobsQuery=()=>seen.findLast(x=>x.q.includes('from career.job_posting j left join'));
 const needs=await dashboardData(sql,'hash','fixture','jobs',0,{age:'all',sort:'date',filter:'needs_submit'});
 let q=jobsQuery();assert.ok(q.q.includes(JOB_VISIBLE_SQL));assert.ok(q.q.includes(`(not $6::boolean or (${NEEDS_SUBMIT_SQL}))`));assert.deepEqual(q.values,['fixture',null,26,0,false,true,null]);
 assert.equal(needs.pagination.filter,'needs_submit');assert.equal(needs.pagination.total,1);
 const plain=await dashboardData(sql,'hash','fixture','jobs',0,{age:'all',filter:'anything'});assert.equal(jobsQuery().values[5],false);assert.equal(plain.pagination.filter,undefined);
 const waiting=await dashboardData(sql,'hash','fixture','applications',2,{filter:'waiting'});
 q=seen.find(x=>x.q.includes('from career.application a left join'));assert.ok(q.q.includes(APPLICATION_STAGE_SQL));assert.ok(q.q.includes(`and (${APPLICATION_STAGE_FILTERS.waiting})`));assert.deepEqual(q.values,['fixture',26,50]);
 assert.equal(waiting.pagination.filter,'waiting');assert.equal(waiting.applications.length,1);
 // Every lifecycle tile has a whitelisted filter; anything else lists all confirmed applications and never reaches the SQL.
 for(const key of ['waiting','ghosted','reached_response','response_active','reached_interview','in_interview','rejected_direct','rejected_after_response','rejected_after_interview','offer_hired']){
  seen.length=0;const r=await dashboardData(sql,'hash','fixture','applications',0,{filter:key});assert.equal(r.pagination.filter,key);
  assert.ok(seen.find(x=>x.q.includes('from career.application a left join')).q.includes(`and (${APPLICATION_STAGE_FILTERS[key]})`),key);
 }
 seen.length=0;const all=await dashboardData(sql,'hash','fixture','applications',0,{filter:"waiting') or (1=1"});
 assert.equal(all.pagination.filter,undefined);const allQuery=seen.find(x=>x.q.includes('from career.application a left join')).q;assert.match(allQuery,/and \(true\)/);assert.doesNotMatch(allQuery,/1=1/);
 // The stage classification mirrors the stats RPC.
 for(const rule of [/in \('applied','submitted','application_received','received','in_review','under_review'\)/,/interval '30 days'/,/'rejected'/,/like 'offer%'/,/like 'assessment%'/,/'phone_screen'/,/not like '%prep%'/,/when sig\.is_rejected then 'rejected' when sig\.has_offer then 'offer' when sig\.has_interview then 'interview' when r\.has_response then 'response'/])assert.match(APPLICATION_STAGE_SQL,rule);
 // Another person's id or an unknown device reads nothing.
 const denied=[];const d=async(strings)=>{denied.push(strings.join(''));return [{person_id:'fixture'}]};d.unsafe=async()=>{throw new Error('must not run')};
 assert.equal(await dashboardData(d,'hash','someone-else','jobs',0,{filter:'needs_submit'}),null);assert.equal(denied.length,1);
 assert.equal(await dashboardData(async()=>[],'revoked',null,'applications',0,{filter:'waiting'}),null);
});

test('applications carry the current stage and Drive links built from stored IDs only',async()=>{
 const FOLDER='1AbCdEfGhIjKlMnOpQrStUvWxYz_folder',RESUME='1ResumeDocIdAbCdEfGhIjKlMn-0123',ANSWERS='1AnswersDocIdAbCdEfGhIjKlMn_456',NOTES='1PrepNotesDocIdAbCdEfGhIjKl_789';
 assert.deepEqual(applicationLinks({job:{url:'https://jobs.example/1'},artifacts:{drive_folder_id:FOLDER,resume_doc_id:RESUME,answers_doc_id:ANSWERS,notes_doc_id:NOTES}}),
  {posting:'https://jobs.example/1',resume:`https://docs.google.com/document/d/${RESUME}`,answers:`https://docs.google.com/document/d/${ANSWERS}`,notes:`https://docs.google.com/document/d/${NOTES}`,folder:`https://drive.google.com/drive/folders/${FOLDER}`});
 assert.equal(applicationLinks({artifacts:{resume_doc_id:RESUME,resume_file_type:'pdf'}}).resume,`https://drive.google.com/file/d/${RESUME}/view`);
 assert.deepEqual(applicationLinks({job:{url:'javascript:alert(1)'},artifacts:{resume_doc_id:'../x',answers_doc_id:'a"><b>',notes_doc_id:'x'}}),{posting:null,resume:null,answers:null,notes:null,folder:null});
 assert.deepEqual(applicationLinks({job:{url:'https://jobs.example/2'},artifacts:null}),{posting:'https://jobs.example/2',resume:null,answers:null,notes:null,folder:null},'rows without artifacts show the posting only');
 const pdf='https://storage.example/resumes/p1/j1/Resume.pdf?sig=1',later=new Date(Date.now()+86400000).toISOString(),earlier=new Date(Date.now()-1000).toISOString();
 assert.equal(applicationLinks({job:{url:'https://jobs.example/3',resume_pdf_url:pdf,resume_pdf_expires_at:later},artifacts:null}).resume,pdf,'the stored resume PDF stands in for a missing Drive resume');
 assert.equal(applicationLinks({job:{resume_pdf_url:pdf,resume_pdf_expires_at:earlier}}).resume,null,'an expired PDF link is not shown');
 assert.equal(applicationLinks({job:{resume_pdf_url:'http://storage.example/x.pdf'}}).resume,null,'only https PDF links');
 assert.equal(applicationLinks({job:{resume_pdf_url:pdf},artifacts:{resume_doc_id:RESUME}}).resume,`https://docs.google.com/document/d/${RESUME}`,'a Drive resume artifact wins');
 const sql=async(strings)=>{const q=strings.join('$');if(q.includes('dashboard_access'))return [{person_id:'fixture'}];return [{data:{application_stage_history:[]}}]};
 let query;sql.unsafe=async q=>{query=q;return [{id:'a1',status:'applied',stage:'waiting',job:{company:'Acme',title:'Engineer',url:'https://jobs.example/1'},artifacts:{resume_doc_id:RESUME},total_count:1}]};
 const r=await dashboardData(sql,'hash','fixture','applications',0,{});
 assert.equal(r.applications[0].stage,'waiting');assert.equal(r.applications[0].links.resume,`https://docs.google.com/document/d/${RESUME}`);assert.equal(r.applications[0].links.answers,null);
 assert.equal('artifacts' in r.applications[0],false,'raw artifact IDs are not passed through');
 assert.match(query,/to_jsonb\(a\)->'artifacts' artifacts/,'works before the artifacts migration is applied');assert.match(query,/o\.outcome stage/);
});

// Built desktop renderer, with full and empty payloads.
const demo=JSON.parse(readFileSync('examples/dashboard-demo.json','utf8'));
function desktop(){
 const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const elements=new Map(),element=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',className:'',value:'',focus(){},remove(){}});return elements.get(id)};
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,Map,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:element,querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},fetch:async()=>({ok:true,status:200,json:async()=>({}),text:async()=>'{}'})});
 vm.runInContext(js,c);
 const render=payload=>{c.input=payload;return vm.runInContext('data=input;renderStats()',c)};
 render.run=(code,input)=>{c.input=input;return vm.runInContext(code,c)};
 return render;
}
test('desktop Pipeline panel renders the demo metrics and an empty payload above the Sankey',()=>{
 const render=desktop();
 const full=render(demo);
 assert.ok(full.indexOf('id="pipelinePanel"')>=0&&full.indexOf('id="pipelinePanel"')<full.indexOf('Application pipeline'),'the panel sits above the lifecycle pipeline');
 assert.match(full,/Submitted today<\/div><div class="metric-value ">4<\/div><div class="metric-sub">19 in 7 days/);
 assert.match(full,/<tr data-provider="greenhouse"><td>Greenhouse<\/td><td>2<\/td><td>8<\/td><\/tr>/);
 assert.match(full,/<tr data-reason="captcha"><td>CAPTCHA<\/td><td>3<\/td><\/tr>/);
 assert.match(full,/Needs your submit<\/div><div class="metric-value warn">6</);
 assert.match(full,/<div class="pm-duration">48m<\/div>/);assert.match(full,/240 sources · 1,180 candidates · 7 recommended/);
 for(const payload of [{},{stats:null,pipeline_metrics:null},{pipeline_metrics:{submitted:null,last_sweep:'bad'}}]){
  const empty=render(payload);
  assert.match(empty,/id="pipelinePanel"/);assert.match(empty,/Submitted today<\/div><div class="metric-value ">0</);
  assert.equal((empty.match(/<tr data-provider=/g)||[]).length,6);assert.match(empty,/No search run yet\./);assert.doesNotMatch(empty,/NaN|undefined|\[object/);
 }
 assert.match(render({}),/Pipeline metrics are not available yet\./);
 assert.match(render({}),/Pipeline stats are temporarily unavailable\./,'the existing empty Sankey state still renders');
});
test('desktop Still open, Needs your submit and Waiting open their lists; Waiting explains Ghosted',()=>{
 const render=desktop(),full=render(demo);
 assert.match(full,/<div class="metric drill" data-drill="needs_submit" role="button" tabindex="0"[^>]*><div class="metric-label">Needs your submit/);
 assert.match(full,/class="sankey-node node-open drill" data-drill="still_open" role="button" tabindex="0"[^>]*><div class="node-title">Still open<\/div><div class="node-number">30</);
 assert.match(full,/class="sankey-node node-waiting drill" data-drill="waiting" role="button" tabindex="0"[^>]*><div class="node-title">Waiting<\/div><div class="node-number">14</);
 assert.match(full,/Applied less than 30 days ago with no employer response\. After 30 days an application moves to Ghosted\./);
 const kinds=[...full.matchAll(/data-drill="([a-z_]+)"/g)].map(m=>m[1]).sort();
 assert.deepEqual(kinds,['ghosted','in_interview','needs_submit','offer_hired','reached_interview','reached_response','rejected_after_interview','rejected_after_response','rejected_direct','response_active','still_open','waiting']);
 for(const [kind,title] of [['reached_response','Reached response'],['response_active','Response active'],['reached_interview','Reached interview'],['in_interview','In interview'],['rejected_after_response','Rejected after response'],['rejected_after_interview','Rejected after interview'],['offer_hired','Offer / hired']])
  assert.match(full,new RegExp(`data-drill="${kind}" role="button" tabindex="0"[^>]*><div class="node-title">${title.replace('/','\\/')}<`));
 assert.doesNotMatch(full,/not counted as Still open/);
 assert.match(render({...demo,stats:{...demo.stats,recommended_open:1,recommended_open_unlisted:11}}),/<b>11<\/b> rated, undecided jobs are not counted as Still open because Jobs does not list them/);
 const jobs=render.run('drillHtml("still_open",input,{total:26,has_more:true},0)',[{company:'Acme <Labs>',title:'Engineer',url:'https://jobs.example/1',posted_at:'2026-09-01T12:00:00Z'},{company:'Beta',title:'Analyst',url:'javascript:alert(1)',discovered_at:'2026-09-02T12:00:00Z'}]);
 assert.match(jobs,/<h3>Still open<\/h3>/);assert.match(jobs,/Acme &lt;Labs&gt; — Engineer/);assert.match(jobs,/href="https:\/\/jobs\.example\/1"/);assert.match(jobs,/Posted Sep 1, 2026/);
 assert.match(jobs,/Posted date unknown · added Sep 2, 2026/);assert.doesNotMatch(jobs,/javascript:/);assert.match(jobs,/Showing 1–2 of 26 jobs/);assert.match(jobs,/id="drillNext" >/);assert.match(jobs,/id="drillPrev" disabled/);
 const apps=render.run('drillHtml("waiting",input,{total:1,has_more:false},0)',[{status:'applied',applied_at:'2026-09-05T12:00:00Z',job:{company:'Gamma',title:'Designer',url:'https://jobs.example/2'}}]);
 assert.match(apps,/Gamma — Designer/);assert.match(apps,/Applied Sep 5, 2026/);assert.match(apps,/data-link="posting" href="https:\/\/jobs\.example\/2"/);assert.doesNotMatch(apps,/data-link="resume"/);
 const linked=render.run('drillHtml("reached_interview",input,{total:1},0)',[{status:'interview',stage:'interview',applied_at:'2026-09-05T12:00:00Z',job:{company:'Delta',title:'Lead',url:'https://jobs.example/3'},links:{posting:'https://jobs.example/3',resume:'https://docs.google.com/document/d/1ResumeDocIdAbCdEfGhIjKlMn-0123',answers:'https://docs.google.com/document/d/1AnswersDocIdAbCdEfGhIjKlMn_456',folder:null}}]);
 assert.match(linked,/<h3>Reached interview<\/h3>/);assert.match(linked,/ · In interview</);assert.match(linked,/data-link="resume" href="https:\/\/docs\.google\.com\/document\/d\/1ResumeDocIdAbCdEfGhIjKlMn-0123"[^>]*>Resume used ↗/);
 assert.match(linked,/data-link="answers"[^>]*>Application answers ↗/);assert.doesNotMatch(linked,/data-link="folder"/);assert.doesNotMatch(linked,/data-link="notes"/);
 const prep=render.run('drillHtml("in_interview",input,{total:1},0)',[{status:'interview',stage:'interview',job:{company:'Delta',title:'Lead'},links:{notes:'https://docs.google.com/document/d/1PrepNotesDocIdAbCdEfGhIjKl_789'}}]);
 assert.match(prep,/data-link="notes" href="https:\/\/docs\.google\.com\/document\/d\/1PrepNotesDocIdAbCdEfGhIjKl_789"[^>]*>Interview prep &amp; notes ↗/);
 const page=render.run('data={applications:input,stats:{}};renderApps()',[{id:'a',status:'applied',stage:'ghosted',applied_at:'2026-08-01T12:00:00Z',job:{company:'Echo',title:'PM',url:'https://jobs.example/4'},links:{posting:'https://jobs.example/4',answers:'https://docs.google.com/document/d/1AnswersDocIdAbCdEfGhIjKlMn_456'}}]);
 assert.match(page,/Current stage: Ghosted/);assert.match(page,/data-link="posting"/);assert.match(page,/data-link="answers"/);assert.doesNotMatch(page,/data-link="resume"/);assert.match(apps,/After 30 days an application moves to Ghosted\./);assert.match(apps,/Showing 1–1 of 1 applications/);
 assert.match(render.run('drillHtml("needs_submit",[],{total:0},0)'),/No jobs right now\./);
});
