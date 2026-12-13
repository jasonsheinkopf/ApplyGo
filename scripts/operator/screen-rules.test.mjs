import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scanText} from '../checks/check-private-data.mjs';
import {compilePolicy,screenJob,screenQueue,overrideDecision,requiredYears,queueItem,undecidedLine,stripHtml,EMPTY_POLICY} from './screen-rules.mjs';

const pack=JSON.parse(readFileSync(new URL('./fixtures/screening-rules.example.json',import.meta.url),'utf8'));
const policy=compilePolicy(pack);
let n=0;
const job=(title,o={})=>({id:`00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`,age:3,company:'Example Corp',title,location:'Quillbrook, NWV',desc:'',...o});
const screen=(title,o)=>screenJob(job(title,o),policy);

test('the example pack is fictional and holds no personal data',()=>{
 assert.deepEqual(scanText(JSON.stringify(pack,null,1)),[],'no real names, IDs or contact details');
 assert.doesNotMatch(JSON.stringify(pack),/125k|\$\d/i,'no salary figures');
 assert.match(pack.label,/Fictional/);
});

test('target lanes go to review with their tag; other lanes are light-screen rejections',()=>{
 for(const [title,tag] of [['Machine Learning Engineer','ai'],['AI Developer, Search','ai'],['Data Engineer','platform'],['Developer Advocate','teach'],['Forward Deployed Engineer','keep']]){
  const r=screen(title);
  assert.equal(r.undecided?.tag,tag,`${title}: ${JSON.stringify(r)}`);
 }
 const cases={'Inside Sales Representative':'neg_sales','Mechanical Design Engineer':'neg_hardware','Software Engineering Intern':'intern','Chef':'default'};
 for(const [title,rule] of Object.entries(cases)){
  const r=screen(title);
  assert.equal(r.decision?.stage,'light_screen',`${title}: ${JSON.stringify(r)}`);
  assert.equal(r.decision.outcome,'rejected');assert.equal(r.decision.rule,rule,title);
 }
 assert.equal(screen('Software Sales Representative').decision?.rule,'default','title_none keeps a software title out of the sales rule');
 assert.equal(screen('RF Software Engineer').decision?.rule,'default','a software core keeps a title out of the hardware rule');
 assert.equal(screen('AI Annotator').decision?.rule,'default');
});

test('location tags and the preferred-age tag ride along with review',()=>{
 const near=screen('Machine Learning Engineer',{location:'Elmstead, NWV'});
 assert.ok(near.undecided);assert.deepEqual(near.undecided.tags,['near home']);
 assert.deepEqual(screen('Machine Learning Engineer').undecided.tags,[]);
 const old=screen('Machine Learning Engineer',{location:'Fernhollow, NWV',age:30});
 assert.deepEqual(old.undecided.tags,['older than 14d','near home']);
 assert.match(undecidedLine({job:job('Machine Learning Engineer',{location:'Elmstead, NWV'}),...near.undecided}),/^UNDECIDED \w{8} 3d Example Corp \| Machine Learning Engineer \| Elmstead, NWV \|  \[ai\] \[near home\]$/);
});

test('hard gates: freshness, geography and required years',()=>{
 assert.equal(screen('AI Engineer',{age:90}).decision.rule,'freshness');
 assert.equal(screen('AI Engineer',{location:'Port Merrow, Freedonia'}).decision.rule,'geography');
 assert.equal(screen('AI Engineer',{location:'Harlow, Southmarch'}).decision.stage,'hard_filter');
 assert.ok(screen('AI Engineer',{location:'Remote - US'}).undecided);
 assert.ok(screen('AI Engineer',{location:''}).undecided);
 const yrs=screen('AI Engineer',{desc:'You have 7+ years of professional experience shipping models.'});
 assert.equal(yrs.decision.rule,'max_5_years');assert.match(yrs.decision.reason,/7\+ years/);
 assert.ok(screen('AI Engineer',{desc:'7+ years of experience preferred.'}).undecided,'soft wording does not gate');
 assert.ok(screen('AI Engineer',{desc:'4-8 years of experience.'}).undecided,'a range reads as its lower bound');
});

const geoRejected=location=>screen('AI Engineer',{location}).decision?.rule==='geography';

test('geography: a non-US place rejects unless an allowed or US location is also listed',()=>{
 for(const location of ['Port Merrow, Freedonia','Remote - Sylvania','Genovia (Remote)','Old Town, Ruritania'])
  assert.ok(geoRejected(location),`${location} should be rejected`);
 for(const location of ['Elmstead, NWV; Port Merrow, Freedonia','Port Merrow, Freedonia or Remote (US)','Northwind Valley'])
  assert.ok(!geoRejected(location),`${location} should pass geography`);
});

test('geography: US-wide remote spellings pass; remote pinned to another region does not',()=>{
 for(const location of ['US-REMOTE','Remote - USA','United States (Remote)','Remote (US)','Remote, United States','Remote','United States','Remote - Northwind'])
  assert.ok(!geoRejected(location),`${location} should pass geography`);
 for(const location of ['Remote - Southmarch','Eastreach (Remote)','Harlow, Southmarch'])
  assert.ok(geoRejected(location),`${location} should be rejected`);
});

test('required years: N+ / N or more / at least / minimum of near work context',()=>{
 const cases={'You have 6+ years of professional software engineering.':6,'7+ years in a customer-facing role.':7,
  'A minimum of 6 years building production systems.':6,'Requires at least 8 years of Python.':8,'6 or more years of industry work.':6,
  '6-9 years of experience required.':6,'9+ years engineering distributed systems.':9,'6 years of experience with Go.':6};
 for(const [desc,years] of Object.entries(cases)){
  const r=screen('AI Engineer',{desc});
  assert.equal(r.decision?.stage,'hard_filter',`${desc}: ${JSON.stringify(r)}`);
  assert.equal(r.decision.rule,'max_5_years',desc);
  assert.equal(requiredYears(desc,{min_years:4}).years,years,desc);
 }
});

test('required years: limits, ranges, age and company history are not requirements',()=>{
 for(const desc of ['3+ years of professional software engineering.','0-5 years of experience.','2-4 years building products.',
  'Applicants must be 18 years of age or older.','For 10 years we have been building robots.','For over 20 years, our team has been engineering safety systems.',
  'Over the past 5 years the company grew.','Founded 12 years ago.','5+ years of experience preferred.','Nice to have: 6+ years in a customer-facing role.'])
  assert.ok(screen('AI Engineer',{desc}).undecided,`${desc} should not gate`);
});

test('seniority and lane rules',()=>{
 assert.equal(screen('Senior Platform Engineer').decision.rule,'senior_reach');
 assert.ok(screen('Senior Platform Engineer',{desc:'2-4 years of experience.'}).undecided);
 assert.equal(screen('Engineering Manager, Platform').decision.stage,'hard_filter');
 assert.equal(screen('Staff AI Engineer').decision.rule,'staff_title');
 assert.equal(screen('Curriculum Educator').undecided.tag,'teach');
});

test('with no stored pack nothing is screened out',()=>{
 const r=screenQueue([job('Chef'),job('AI Engineer',{age:900,location:'Port Merrow, Freedonia'})],EMPTY_POLICY);
 assert.deepEqual(r.decisions,{});assert.equal(r.undecided.length,2);
 assert.ok(r.undecided.every(u=>u.tag==='unmatched'));
});

test('overrides win and validate',()=>{
 const j=job('Chef');
 assert.deepEqual(overrideDecision(j,{[j.id.slice(0,8)]:'HF:Explicit negative: kitchen role.'}),{stage:'hard_filter',outcome:'rejected',reason:'Explicit negative: kitchen role.'});
 assert.equal(overrideDecision(j,{[j.id]:'LS:Fit: not technical.'}).stage,'light_screen');
 assert.throws(()=>overrideDecision(j,{[j.id]:{stage:'publish'}}),/stage, outcome and reason/);
 const r=screenQueue([j,job('AI Engineer')],pack,{[j.id]:{stage:'deep_review',outcome:'recommended',reason:'Reviewer pick.',fit:88}});
 assert.equal(r.decisions[j.id].outcome,'recommended');assert.equal(r.undecided.length,1);
 assert.deepEqual(r.counts,{'deep_review:recommended':1});
});

test('policy compilation fails loudly on bad packs',()=>{
 assert.throws(()=>compilePolicy({schema_version:2,rules:[]}),/schema_version/);
 assert.throws(()=>compilePolicy({schema_version:1,rules:[{id:'x',action:'light_screen',reason:'r',when:{title_any:'('}}]}),/invalid pattern/);
 assert.throws(()=>compilePolicy({schema_version:1,rules:[{id:'x',action:'light_screen',when:{title_any:'a'}}]}),/reason is required/);
 assert.throws(()=>compilePolicy({schema_version:1,rules:[{id:'x',builtin:'magic',reason:'r'}]}),/unknown builtin/);
 assert.throws(()=>compilePolicy({schema_version:1,rules:[{id:'x',action:'review',when:{title_maybe:'a'}}]}),/unknown condition keys/);
});

test('requiredYears and queueItem',()=>{
 assert.equal(requiredYears('Need 7 years of hands-on experience',{min_years:4}).years,7);
 assert.equal(requiredYears('Need 3 years of experience',{min_years:4}),null);
 const q=queueItem({id:'j1',company:'C',title:' T ',location:' X ',source_posted_at:'2026-10-01T00:00:00Z',salary_min:1,salary_max:2,url:'u',description:'<p>A &amp; B</p>',description_snapshot:{_ats_ingest_run_id:'r1'}},{now:Date.parse('2026-10-11T00:00:00Z')});
 assert.deepEqual([q.age,q.run,q.location,q.salary,q.desc,q.date_basis],[10,'r1','X','1-2','A & B','source_posted_at']);
 const lever=queueItem({id:'j2',title:'T',description_snapshot:{raw_payload:{createdAt:Date.parse('2026-10-09T00:00:00Z')}},discovered_at:'2026-10-10T00:00:00Z'},{now:Date.parse('2026-10-11T00:00:00Z')});
 assert.deepEqual([lever.age,lever.date_basis],[2,'lever_created_at']);
});

test('numeric and double-encoded entities are decoded so year bars stay visible',()=>{
 assert.equal(stripHtml('<p>5&#43; years of Python</p>'),'5+ years of Python');
 assert.equal(stripHtml('5&amp;#43; years&amp;nbsp;experience'),'5+ years experience');
 assert.equal(stripHtml('C&#x2B;&#x2B; and Rust'),'C++ and Rust');
 assert.equal(queueItem({id:'j1',description:'<li>Requires 7&#43; years building backend systems</li>'}).desc,'Requires 7+ years building backend systems');
});

test('freshness ignores low-confidence provider dates',()=>{
 const policy=compilePolicy({schema_version:1,default:{action:'review'},rules:[{id:'freshness',builtin:'freshness',max_age_days:180,reason:'Freshness: {age} days'}]});
 const now=Date.parse('2026-10-19T00:00:00Z');
 const row=c=>({id:'j1',company:'Acme',title:'AI Engineer',source_posted_at:'2024-04-18T00:00:00Z',description_snapshot:{_ats_source_posted_at_confidence:c}});
 const low=queueItem(row('low'),{now}),high=queueItem(row('high'),{now});
 assert.equal(low.date_confidence,'low');
 assert.ok(screenJob(low,policy).undecided);
 assert.equal(screenJob(high,policy).decision.stage,'hard_filter');
});
