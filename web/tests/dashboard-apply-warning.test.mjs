import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {applyWarning,withWarnings,warningContext,rejectionCooldownDays,normalizeCompany,REJECTION_EVENT_SQL,NOT_BLOCKED_SQL,DEFAULT_REJECTION_COOLDOWN_DAYS} from '../../neon/functions/src/applygo-dashboard-api/apply-warning.mjs';
import {normalizeCompany as gateCompany,APPLY_GATE_DEFAULTS} from '../../neon/functions/src/applygo-mcp/apply-gates.mjs';
import {approvals,todayView} from '../../neon/functions/src/applygo-dashboard-api/today.mjs';
import {dashboardData} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';

// "Don't apply" warnings on recommended jobs: the dashboard names the reason the apply gates refuse a job.
const NOW=Date.parse('2026-10-18T12:00:00Z'),DAY=86400000;
const ago=d=>new Date(NOW-d*DAY).toISOString();
const job=(over={})=>({id:'j1',company:'Example Corp',title:'Engineer',status:'recommended',fit_score:90,...over});
const opts={now:NOW,cooldownDays:60};
// approvals() and dashboardData() read the real clock, so their fixtures are relative to now and never age out.
const recently=d=>new Date(Date.now()-d*DAY).toISOString();
const utcDay=iso=>new Date(iso).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});

test('company identity and rejection signals match the apply gates',()=>{
 for(const name of ['Example Corp','EXAMPLE CORP, Inc.','The Example Company','Ünïcode & Sons LLC','Acme','  ','Co'])assert.equal(normalizeCompany(name),gateCompany(name),name);
 assert.equal(DEFAULT_REJECTION_COOLDOWN_DAYS,APPLY_GATE_DEFAULTS.rejection_cooldown_days);
 const service=readFileSync('neon/functions/src/applygo-mcp/service.ts','utf8'),types=JSON.parse(service.match(/REJECTION_EVENT_TYPES=(\[[^\]]*\])/)[1].replaceAll("'",'"'));
 assert.equal(REJECTION_EVENT_SQL,`lower(e.event_type) in (${types.map(t=>`'${t}'`).join(',')})`);
});
test('a block reason is shown verbatim and wins over every other reason',()=>{
 const rej=[{company:'Example Corp',rejected_at:ago(3)}];
 assert.deepEqual(applyWarning(job({apply_block_reason:'  Recruiter said the team is frozen  ',apply_rejected_at:ago(1)}),rej,opts),{code:'operator_block',message:'Recruiter said the team is frozen'});
 assert.equal(applyWarning(job({apply_block_reason:'x'.repeat(400)}),[],opts).message.length,300);
 assert.equal(applyWarning(job({apply_block_reason:'   '}),[],opts),null);
 assert.equal(applyWarning(job({status:'live',apply_block_reason:'no'}),[],opts),null,'only recommended jobs carry a warning');
});
test('a recent company rejection names the company and the date; the cooldown follows the owner policy',()=>{
 const w=applyWarning(job(),[{company:'Example Corp, Inc.',rejected_at:'2026-10-03T15:00:00Z'}],opts);
 assert.deepEqual(w,{code:'company_recent_rejection',message:'Example Corp, Inc. rejected you on Oct 3, 2026',rejected_at:'2026-10-03T15:00:00.000Z'});
 assert.equal(applyWarning(job({company:'Example',warning_company_id:'c-1'}),[{company:'Example Holdings',company_id:'c-1',rejected_at:ago(5)}],opts).code,'company_recent_rejection','company_id matches');
 assert.match(applyWarning(job(),[{company:'Example Corp',rejected_at:ago(40)},{company:'Example Corp',rejected_at:ago(2)}],opts).message,/Oct 16, 2026/,'the latest rejection');
 assert.equal(applyWarning(job(),[{company:'Example Corp',rejected_at:ago(61)}],opts),null,'outside 60 days');
 assert.equal(applyWarning(job(),[{company:'Example Labs',rejected_at:ago(1)}],opts),null,'another employer');
 assert.equal(applyWarning(job(),[{company:'Example Corp',rejected_at:ago(1)}],{now:NOW,cooldownDays:0}),null,'0 turns it off');
 assert.equal(applyWarning(job({apply_rejected_at:ago(1)}),[{company:'Example Corp',rejected_at:ago(1)}],opts).code,'company_recent_rejection');
 assert.equal(rejectionCooldownDays({rejection_cooldown_days:90}),90);assert.equal(rejectionCooldownDays({rejection_cooldown_days:0}),0);
 for(const v of [undefined,null,-1,366,'30',1.5])assert.equal(rejectionCooldownDays({rejection_cooldown_days:v}),60,String(v));
});
test('Not now without a block reason reads "You chose Not now"',()=>{
 assert.deepEqual(applyWarning(job({apply_rejected_at:ago(1)}),[],opts),{code:'owner_rejected',message:'You chose Not now'});
 assert.equal(applyWarning(job(),[],opts),null);
 assert.deepEqual(withWarnings([{...job(),apply_block_reason:'No',warning_company_id:'c-1',total_count:2}],{now:NOW,cooldownDays:60,rejections:[]}),
  [{...job(),total_count:2,apply_warning:{code:'operator_block',message:'No'}}],'helper fields are dropped');
});

// The API: Today's awaiting list excludes warned jobs; Jobs keeps them with the warning.
function stub({jobs=[],rejections=[],policy={enabled:true}}={}){
 const seen=[];
 const sql=async(strings,...values)=>{const q=strings.join('?');seen.push({q,values});
  if(q.includes('dashboard_access'))return [{person_id:'owner',full_name:'Owner'}];
  if(q.includes('person_workspace'))return [{policy}];
  return []};
 sql.unsafe=async(q,values)=>{seen.push({q,values});
  if(q.includes('person_workspace'))return [{policy}];
  if(q.includes('rj.rejected_at>=now()'))return rejections;
  if(q.includes('is_new')||q.includes('origin_category'))return jobs.map(j=>({...j,total_count:jobs.length,new_count:jobs.filter(x=>x.is_new).length}));
  return []};
 return {sql,seen};
}
test('Today never lists a warned job as awaiting approval and reports how many are held back',async()=>{
 const jobs=[job({id:'a',company:'Rejecting Co',is_new:true}),job({id:'b',company:'Fine Co'}),job({id:'c',company:'Other Co'})];
 const {sql,seen}=stub({jobs,rejections:[{company:'Rejecting Co, Inc.',rejected_at:recently(10)}]});
 const a=await approvals(sql,'owner',null);
 assert.deepEqual(a.rows.map(r=>r.id),['b','c']);assert.equal(a.total,2);assert.equal(a.warned_total,1);assert.equal(a.new_since_last_visit,0);
 assert.ok(a.rows.every(r=>r.apply_warning===null&&!('apply_block_reason' in r)&&!('warning_company_id' in r)));
 const q=seen.find(x=>x.q.includes('is_new')).q;assert.ok(q.includes(NOT_BLOCKED_SQL),'block reasons are excluded in SQL');
 const r=seen.find(x=>x.q.includes('rj.rejected_at>=now()'));assert.deepEqual(r.values,['owner',60]);assert.match(r.q,/where a\.person_id=\$1/);
 const off=stub({jobs,rejections:[{company:'Rejecting Co',rejected_at:recently(1)}],policy:{enabled:true,rejection_cooldown_days:0}});
 assert.equal((await approvals(off.sql,'owner',null)).warned_total,0,'cooldown 0 shows no rejection warning and runs no rejection query');
 assert.ok(!off.seen.some(x=>x.q.includes('rj.rejected_at>=now()')));
 const t=await todayView(stub({jobs,rejections:[{company:'Rejecting Co',rejected_at:ago(1)}]}).sql,'owner',{},NOW);
 assert.equal(t.approvals.warned_total,1);
});
test('a failed rejection query keeps Today and Jobs working without the company warning',async()=>{
 const {sql}=stub({jobs:[job({id:'a',apply_rejected_at:ago(1)})]});
 const unsafe=sql.unsafe;sql.unsafe=async(q,v)=>{if(q.includes('rj.rejected_at>=now()'))throw Error('boom');return unsafe(q,v)};
 const ctx=await warningContext(sql,'owner',NOW);assert.deepEqual([ctx.rejections,ctx.cooldownDays],[[],60]);
 const d=await dashboardData(sql,'device','owner','jobs',0,{});
 assert.deepEqual(d.recent_jobs[0].apply_warning,{code:'owner_rejected',message:'You chose Not now'});
});
test('the Jobs view keeps warned recommended jobs and adds apply_warning',async()=>{
 const jobs=[job({id:'a',apply_block_reason:'Owner: wrong visa sponsorship'}),job({id:'b',company:'Rejecting Co'}),job({id:'c',status:'live',company:'Rejecting Co'})];
 const rejectedAt=recently(17).slice(0,10)+'T00:00:00Z';
 const {sql}=stub({jobs,rejections:[{company:'Rejecting Co',rejected_at:rejectedAt}]});
 const d=await dashboardData(sql,'device','owner','jobs',0,{});
 assert.deepEqual(d.recent_jobs.map(j=>[j.id,j.apply_warning?.code??null]),[['a','operator_block'],['b','company_recent_rejection'],['c',null]]);
 assert.equal(d.recent_jobs[0].apply_warning.message,'Owner: wrong visa sponsorship');
 assert.equal(d.recent_jobs[1].apply_warning.message,`Rejecting Co rejected you on ${utcDay(rejectedAt)}`);
 assert.match(d.recent_jobs[1].apply_warning.message,/ on [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
});

// Renderers: the desktop badge (Jobs and Today) and the compact card.
const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function desktop(){
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,JSON,console,TextEncoder,performance,AbortController,setTimeout,clearTimeout,
  location:{search:'',hash:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:()=>({innerHTML:'',textContent:''}),querySelectorAll(){return []},body:{insertAdjacentHTML(){}}},history:{replaceState(){}},fetch:async()=>({ok:true,status:200,json:async()=>({})})});
 vm.runInContext(js,c);return c;
}
test('desktop Jobs and Today cards show an escaped "Don\'t apply" warning',()=>{
 const c=desktop();
 c.x=job({apply_warning:{code:'operator_block',message:'<b>No</b> sponsorship'}});
 const card=vm.runInContext('jobCard(x)',c);
 assert.match(card,/data-apply-warning="operator_block">⚠ Don't apply: &lt;b&gt;No&lt;\/b&gt; sponsorship</);
 assert.match(card,/data-approval="pending"/,'the owner still sees the approval controls');
 assert.match(vm.runInContext('todayJob(x)',c),/⚠ Don't apply:/);
 c.x=job({apply_warning:null});assert.doesNotMatch(vm.runInContext('jobCard(x)',c),/apply-warning/);
 c.x=job({status:'live',apply_warning:{code:'operator_block',message:'x'}});assert.doesNotMatch(vm.runInContext('jobCard(x)',c),/apply-warning/);
 c.__d={generated_at:'2026-10-18T00:00:00Z',today:{as_of:'2026-10-18T00:00:00Z',replies:{total:0,rows:[]},approvals:{total:1,warned_total:2,approved_today:0,daily_limit:5,rows:[job()],approved:[]},manual_submit:{total:0,rows:[]},networking:null,status:{}}};
 assert.match(vm.runInContext('data=__d;renderToday()',c),/id="todayWarned">⚠ 2 recommended jobs are held back: a reason not to apply/);
 vm.runInContext("data={recent_jobs:[{id:'j1',status:'recommended'}],today:null};applyApproval('j1',{decision:'not_now',apply_rejected_at:'2026-10-18T00:00:00Z'})",c);
 assert.equal(vm.runInContext('data.recent_jobs[0].apply_warning.message',c),'You chose Not now');
 vm.runInContext("applyApproval('j1',{decision:'approve',apply_approved_at:'2026-10-18T00:00:00Z'})",c);
 assert.equal(vm.runInContext('data.recent_jobs[0].apply_warning',c),null);
});
test('the demo fixture includes one warned recommended job (synthetic data)',()=>{
 const demo=JSON.parse(readFileSync('examples/dashboard-demo.json','utf8'));
 const warned=JSON.stringify(demo).match(/"apply_warning":\{"code":"[a-z_]+"/g)||[];
 assert.ok(warned.length>=1);
});
