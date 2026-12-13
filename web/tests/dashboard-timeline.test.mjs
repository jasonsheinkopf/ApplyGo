import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';
import {dashboardData,VIEWS} from '../../neon/functions/src/applygo-dashboard-api/dashboard-data.mjs';
import {TIMELINE_SQL,START_SQL,DEFAULT_START_DAYS,timelineStart,KEPT_STATUSES,MARKERS_SQL,MAX_MARKERS,MAX_MARKER_LABEL,buildTimeline,mondayOf,utcDay,timelineMarkers,timelineView} from '../../neon/functions/src/applygo-dashboard-api/timeline.mjs';

// Timeline: companies watched and recommended jobs over time, split into kept and retired, by UTC day.
// FIXTURE is what TIMELINE_SQL returned for a fixture database (PostgreSQL 16, session time zone
// America/Los_Angeles): watches before the start, an inactive watch, a selected decision before the start
// (retired), earliest-of-two selected decisions, a pre-start import left out, a decision in another person's
// run ignored, a fallback first_seen_at job, and a decision at 23:30 -05:00 counted on the next UTC day.
// The fixture person's first search run was on START (START_SQL); buildTimeline takes the start as an argument.
const START='2026-08-29',bt=(rows,o={})=>buildTimeline(rows,{start:START,...o});
const FIXTURE=[
 {kind:'watch',day:'2026-08-20',a:2,b:2},{kind:'watch',day:'2026-08-30',a:3,b:2},{kind:'watch',day:'2026-10-20',a:1,b:0},{kind:'watch',day:'2026-10-27',a:1,b:1},
 {kind:'rec',day:'2026-08-27',a:0,b:1},{kind:'rec',day:'2026-09-02',a:1,b:0},{kind:'rec',day:'2026-09-10',a:1,b:0},{kind:'rec',day:'2026-09-15',a:1,b:0},
 {kind:'rec',day:'2026-10-01',a:1,b:0},{kind:'rec',day:'2026-10-20',a:0,b:1},{kind:'rec',day:'2026-10-21',a:0,b:1},{kind:'rec',day:'2026-10-26',a:2,b:0},
 {kind:'now',day:null,a:2,b:0}];

test('the start is the person\'s first search run (UTC day), else 90 days before today',()=>{
 assert.equal(START_SQL.replace(/\s+/g,' '),"select to_char(min(r.started_at) at time zone 'UTC','YYYY-MM-DD') as day from career.search_run r where r.person_id=$1");
 assert.equal(DEFAULT_START_DAYS,90);
 assert.equal(timelineStart('2026-08-29','2026-10-28'),'2026-08-29');
 assert.equal(timelineStart('2026-10-28','2026-10-28'),'2026-10-28','a first run today starts today');
 for(const none of [null,undefined,'','not-a-day','2026-11-01'])assert.equal(timelineStart(none,'2026-10-28'),'2026-07-30','no runs (or a bad day): 90 days back');
 const t=buildTimeline(FIXTURE,{today:'2026-10-28'});
 assert.deepEqual([t.start,t.daily.length,t.daily[0].day],['2026-07-30',91,'2026-07-30'],'buildTimeline without a start uses the default');
 assert.equal(buildTimeline(FIXTURE,{today:'2026-10-28',start:'2026-09-01'}).daily[0].day,'2026-09-01');
});

test('the query is person-bound, reads selected decisions through the person\'s runs and dates by UTC day',()=>{
 assert.deepEqual(KEPT_STATUSES,['recommended','applied','interview','rejected','passed','withdrawn']);
 const q=TIMELINE_SQL.replace(/\s+/g,' ');
 assert.match(q,/from career\.search_candidate_decision d join career\.search_run r on r\.id=d\.run_id where r\.person_id=\$1 and d\.decision='selected' and d\.job_posting_id is not null group by d\.job_posting_id/);
 assert.match(q,/min\(d\.created_at\) selected_at/,'the earliest selected decision dates the job');
 assert.match(q,/coalesce\(s\.selected_at,case when j\.status in \('recommended','applied','interview','rejected','passed','withdrawn'\) and coalesce\(j\.first_seen_at,j\.discovered_at\)>=\$2::date::timestamp at time zone 'UTC' then coalesce\(j\.first_seen_at,j\.discovered_at\) end\)/);
 assert.match(q,/j\.status in \('recommended','applied','interview','rejected','passed','withdrawn'\) kept/);
 assert.match(q,/from career\.job_posting j left join selected s on s\.job_posting_id=j\.id where j\.person_id=\$1/);
 assert.match(q,/from career\.person_company_watch w where w\.person_id=\$1 group by 2/,'every watch counts, active or not');
 assert.match(q,/count\(\*\) filter \(where w\.active\)/);
 assert.match(q,/to_char\(w\.created_at at time zone 'UTC','YYYY-MM-DD'\) as day/);assert.match(q,/to_char\(r\.recommended_at at time zone 'UTC','YYYY-MM-DD'\)/);
 assert.match(q,/select count\(\*\)::int from career\.job_posting j where j\.person_id=\$1 and j\.status='recommended'/);
 assert.doesNotMatch(q,/\b(insert|update|delete|drop|alter|truncate)\b/i,'read-only');
 assert.equal((q.match(/\$1/g)||[]).length,4,'each table read is bound to the person');
});

test('running totals, Monday weeks and headline numbers follow the definitions',()=>{
 const t=bt(FIXTURE,{today:'2026-10-28'}),at=d=>t.daily.find(r=>r.day===d);
 assert.equal(t.daily.length,61);assert.deepEqual([t.daily[0].day,t.daily.at(-1).day],['2026-08-29','2026-10-28']);
 assert.deepEqual(at('2026-08-29'),{day:'2026-08-29',companies:2,kept:0,recommended_all:1},'items dated before the start seed the totals');
 assert.deepEqual(at('2026-08-30'),{day:'2026-08-30',companies:5,kept:0,recommended_all:1});
 assert.deepEqual(at('2026-09-15'),{day:'2026-09-15',companies:5,kept:3,recommended_all:4});
 assert.deepEqual(at('2026-10-21'),{day:'2026-10-21',companies:6,kept:4,recommended_all:7},'retired jobs raise only the all-recommended line');
 assert.deepEqual(at('2026-10-28'),{day:'2026-10-28',companies:7,kept:6,recommended_all:9});
 for(let i=1;i<t.daily.length;i++)for(const k of ['companies','kept','recommended_all'])assert.ok(t.daily[i][k]>=t.daily[i-1][k],'running totals never fall');
 assert.deepEqual(t.weekly.map(w=>w.week),['2026-08-24','2026-08-31','2026-09-07','2026-09-14','2026-09-21','2026-09-28','2026-10-05','2026-10-12','2026-10-19','2026-10-26']);
 assert.deepEqual(t.weekly[0],{week:'2026-08-24',kept:0,retired:0,companies_added:3},'the first week counts from the start day');
 assert.deepEqual(t.weekly.at(-2),{week:'2026-10-19',kept:0,retired:2,companies_added:1});
 assert.deepEqual(t.weekly.at(-1),{week:'2026-10-26',kept:2,retired:0,companies_added:1});
 assert.deepEqual(t.summary,{companies_active_now:5,companies_total:7,kept_total:6,retired_total:3,kept_per_week:0.3,
  kept_per_week_weeks:['2026-09-28','2026-10-05','2026-10-12','2026-10-19'],kept_last_30_days:3,recommended_now:2});
 assert.equal(t.start,'2026-08-29');assert.equal(t.today,'2026-10-28');
});

test('the weekly average uses the last four full weeks and never the current one',()=>{
 const rows=[['2026-09-28',4],['2026-10-05',8],['2026-10-12',6],['2026-10-19',3],['2026-10-26',40],['2026-09-21',100]].map(([day,a])=>({kind:'rec',day,a,b:0}));
 assert.equal(bt(rows,{today:'2026-10-28'}).summary.kept_per_week,5.3,'(4+8+6+3)/4, the current week left out');
 const sunday=bt(rows,{today:'2026-11-01'});
 assert.deepEqual(sunday.summary.kept_per_week_weeks,['2026-09-28','2026-10-05','2026-10-12','2026-10-19'],'on Sunday the week is still in progress');
 const monday=bt(rows,{today:'2026-11-02'});
 assert.deepEqual([monday.summary.kept_per_week,monday.summary.kept_per_week_weeks[0]],[14.3,'2026-10-05']);
 const early=bt([{kind:'rec',day:'2026-08-30',a:5,b:0},{kind:'rec',day:'2026-09-01',a:2,b:0}],{today:'2026-09-09'});
 assert.deepEqual([early.summary.kept_per_week,early.summary.kept_per_week_weeks],[2,['2026-08-31']],'the partial first week is not a full week');
 assert.equal(bt([],{today:'2026-09-02'}).summary.kept_per_week,null,'no full week yet');
});

test('a rule change that retires a week of recommendations shows as retired, not kept',()=>{
 // About 93 recommendations in the week of Oct 19, about 90 later retired by stricter rules.
 const t=bt([{kind:'rec',day:'2026-10-19',a:1,b:40},{kind:'rec',day:'2026-10-21',a:2,b:50},{kind:'rec',day:'2026-10-26',a:1,b:0}],{today:'2026-10-28'});
 assert.deepEqual(t.weekly.find(w=>w.week==='2026-10-19'),{week:'2026-10-19',kept:3,retired:90,companies_added:0});
 assert.deepEqual([t.summary.kept_total,t.summary.retired_total,t.daily.at(-1).kept,t.daily.at(-1).recommended_all],[4,90,4,94]);
});

test('the last 30 days are the 30 UTC days ending today; bad rows and days are ignored',()=>{
 const t=bt([{kind:'rec',day:'2026-09-28',a:5,b:1},{kind:'rec',day:'2026-09-29',a:2,b:1},{kind:'rec',day:'2026-10-28',a:1,b:0},{kind:'rec',day:'not-a-day',a:9,b:9},{kind:'rec',day:'2026-10-02',a:-3,b:'x'},{kind:'other',day:'2026-10-02',a:7,b:0}],{today:'2026-10-28'});
 assert.equal(t.summary.kept_last_30_days,3);assert.deepEqual([t.summary.kept_total,t.summary.retired_total],[8,2]);
 const before=bt(FIXTURE,{today:'2026-08-28'});
 assert.deepEqual([before.daily,before.weekly],[[],[]],'no days before the start');
 assert.equal(mondayOf('2026-10-25'),'2026-10-19');assert.equal(mondayOf('2026-10-26'),'2026-10-26');assert.equal(mondayOf('2026-08-29'),'2026-08-24');
 assert.equal(utcDay(Date.parse('2026-10-28T23:59:59Z')),'2026-10-28');
});

function stub(rows,fail=false,markers,firstRun=START){
 const seen=[];
 const sql=async(strings,...values)=>{seen.push({q:strings.join('?'),values});return [{person_id:'alex',full_name:'Alex'},{person_id:'blair',full_name:'Blair'}]};
 sql.unsafe=async(q,values)=>{seen.push({q,values});if(fail===true||(fail==='markers'&&q===MARKERS_SQL))throw new Error('boom');if(q===START_SQL)return [{day:firstRun}];return q.includes("'watch' kind")?rows:q===MARKERS_SQL&&markers!==undefined?[{markers}]:[]};
 return {sql,seen};
}
test('the timeline view is served from the same device and person authorization as the other views',async()=>{
 assert.ok(VIEWS.has('timeline'));
 const {sql,seen}=stub(FIXTURE),d=await dashboardData(sql,'h','blair','timeline',0);
 assert.equal(d.selected_person_id,'blair');
 assert.deepEqual(seen.find(s=>s.q===START_SQL).values,['blair'],'the start is the authorized person\'s first run');
 const q=seen.find(s=>s.q.includes("'watch' kind"));assert.deepEqual(q.values,['blair','2026-08-29']);
 assert.deepEqual(seen.find(s=>s.q===MARKERS_SQL).values,['blair'],'markers are read for the authorized person only');
 assert.deepEqual(d.timeline.markers,[],'no stored markers: none');
 assert.equal(d.timeline.summary.kept_total,6);assert.equal(d.timeline.daily[0].day,'2026-08-29');
 assert.equal(d.near_miss_count,undefined,'the timeline does not carry the Near Misses badge');
 assert.equal(await dashboardData(stub(FIXTURE).sql,'h','stranger','timeline',0),null,'a person the device has no grant for is refused');
 const none=async()=>[];none.unsafe=async()=>{throw new Error('must not query')};
 assert.equal(await dashboardData(none,'h','alex','timeline',0),null,'an unknown device reads nothing');
 const failed=await dashboardData(stub([],true).sql,'h','alex','timeline',0);
 assert.equal(failed.timeline,null,'a failed query shows "not available" instead of failing the request');
 const direct=await timelineView(stub(FIXTURE).sql,'alex',{now:Date.parse('2026-10-28T08:00:00Z')});
 assert.equal(direct.today,'2026-10-28');
 const later=stub(FIXTURE,false,undefined,'2026-10-01'),fromRun=await timelineView(later.sql,'alex',{now:Date.parse('2026-10-28T08:00:00Z')});
 assert.deepEqual([fromRun.start,fromRun.daily[0].day,later.seen.find(s=>s.q.includes("'watch' kind")).values[1]],['2026-10-01','2026-10-01','2026-10-01'],'another person starts at their own first run');
 const fresh=stub([],false,undefined,null),noRuns=await timelineView(fresh.sql,'blair',{now:Date.parse('2026-10-28T08:00:00Z')});
 assert.deepEqual([noRuns.start,fresh.seen.find(s=>s.q.includes("'watch' kind")).values[1]],['2026-07-30','2026-07-30'],'no runs yet: 90 days back');
});

// Change markers live in the database (person_workspace.config.dashboard.timeline_markers), not in code.
test('change markers come from the person\'s settings, are cleaned, and never fail the timeline',async()=>{
 assert.equal(MARKERS_SQL.replace(/\s+/g,' '),"select w.config->'dashboard'->'timeline_markers' markers from career.person_workspace w where w.person_id=$1");
 const stored=[{day:'2026-10-25',label:'  Search rules changed '},{day:'2026-10-26',label:''},{day:'25 Oct',label:'Bad day'},{day:'2026-10-27'},null,{day:'2026-10-28',label:'x'.repeat(90)}];
 assert.deepEqual(timelineMarkers(stored),[{day:'2026-10-25',label:'Search rules changed'},{day:'2026-10-28',label:'x'.repeat(MAX_MARKER_LABEL)}]);
 assert.equal(timelineMarkers(Array.from({length:20},(_,i)=>({day:'2026-10-01',label:'m'+i}))).length,MAX_MARKERS);
 for(const v of [null,undefined,{},'2026-10-25',42])assert.deepEqual(timelineMarkers(v),[]);
 const now=Date.parse('2026-10-28T08:00:00Z');
 const t=await timelineView(stub(FIXTURE,false,[{day:'2026-10-25',label:'Auto-apply paused'}]).sql,'alex',{now});
 assert.deepEqual(t.markers,[{day:'2026-10-25',label:'Auto-apply paused'}]);
 const broken=await timelineView(stub(FIXTURE,'markers').sql,'alex',{now});
 assert.deepEqual(broken.markers,[],'a failed markers read leaves the markers out');assert.equal(broken.summary.kept_total,6,'and keeps the charts');
});

// The built desktop page renders the tab from data.timeline (run in a VM like the other dashboard tests).
function desktop(){
 const html=readFileSync('dist/index.html','utf8'),js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const c=vm.createContext({URL,URLSearchParams,Date,Math,Number,String,Array,Object,Set,Map,JSON,console,
  location:{search:'',hash:'',href:'https://dashboard.example/',reload(){}},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  document:{getElementById:()=>({innerHTML:'',textContent:''}),querySelectorAll(){return []}},history:{replaceState(){}}});
 vm.runInContext(js,c);return c;
}
test('the built dashboard has a Timeline tab with both charts, the headline numbers and the person\'s markers',()=>{
 if(!existsSync('dist/index.html'))return;
 const base=bt(FIXTURE,{today:'2026-10-28'}),withMarkers=markers=>({...base,markers});
 const c=desktop(),render=(id,timeline=withMarkers([{day:'2026-10-25',label:'Auto-apply paused'}]))=>{c.input={timeline,profiles:[{person_id:id,full_name:'X',profile_slug:id}]};c.pid=id;return vm.runInContext('data=input;person=pid;renderTimeline()',c)};
 assert.equal(vm.runInContext("views.timeline",c),'Timeline');
 const page=render('alex');
 assert.match(page,/data-tl-chart="daily"/);assert.match(page,/data-tl-chart="weekly"/);
 assert.match(page,/class="tl-line tl-companies"/);assert.match(page,/class="tl-line tl-kept"/);assert.match(page,/class="tl-line tl-all"/);
 assert.match(page,/class="tl-bar-kept"/);assert.match(page,/class="tl-bar-retired"/);assert.match(page,/4-week avg 0\.3 kept/);
 assert.equal((page.match(/<g class="tl-marker">/g)||[]).length,2,'the change marker shows on both charts');
 assert.match(page,/Auto-apply paused/);
 for(const [k,v] of [['companies','5'],['kept','6'],['retired','3'],['per_week','0.3'],['last_30','3'],['recommended_now','2']])assert.match(page,new RegExp(`data-tl-tile="${k}"><h3>[^<]+</h3><strong>${v.replace('.','\\.')}</strong>`),k);
 const blair=render('blair',withMarkers([{day:'2026-10-25',label:'Location rules changed'}]));
 assert.match(blair,/Location rules changed/);assert.doesNotMatch(blair,/Auto-apply paused/,'each person sees only their own markers');
 assert.doesNotMatch(render('alex',base),/tl-marker/,'a timeline without markers (an API older than this page) draws none');
 assert.doesNotMatch(render('alex',withMarkers([])),/tl-marker/);
 const odd=render('alex',withMarkers([{day:'2026-10-25',label:'<b>x</b>'},{day:'not a day',label:'Dropped'},{day:'2026-10-26'}]));
 assert.equal((odd.match(/<g class="tl-marker">/g)||[]).length,2);assert.match(odd,/&lt;b&gt;x&lt;\/b&gt;/,'labels are escaped');assert.doesNotMatch(odd,/Dropped/);
 assert.match(render('alex',null),/The timeline is not available right now\./);
 assert.match(render('alex',bt([],{today:'2026-08-28'})),/Nothing to show yet\./);
 const src=readFileSync('web/index.html','utf8');
 assert.doesNotMatch(src,/TIMELINE_MARKERS/,'no marker map in code');
});
