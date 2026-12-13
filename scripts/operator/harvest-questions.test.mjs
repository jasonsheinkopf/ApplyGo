import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {question,greenhouseQuestions,ashbyQuestions,leverQuestions,harvestTarget,fetchQuestions,harvest,ASHBY_QUERY} from './harvest-questions.mjs';
import {interviewChecklist,bankAnswersFrom,chunks} from './question-interview.mjs';
import {normalizeHarvest} from '../../neon/functions/src/applygo-mcp/application-questions.mjs';

// Synthetic fixtures shaped like the public Greenhouse, Ashby and Lever responses (verified live 2026-10-23).
const fixture=name=>readFileSync(new URL(`./fixtures/${name}`,import.meta.url),'utf8');
const GH=JSON.parse(fixture('questions-greenhouse.json')),ASHBY=JSON.parse(fixture('questions-ashby.json')),LEVER=fixture('questions-lever.html');
const brief=qs=>qs.map(q=>`${q.demographic?'D ':''}${q.required?'R ':''}${q.type}: ${q.label}${q.options?` [${q.options.join('|')}]`:''}`);

test('Greenhouse: custom, location and compliance questions; standard identity, file and hidden fields are left out',()=>{
 assert.deepEqual(brief(greenhouseQuestions(GH)),[
  'text: LinkedIn Profile',
  'R textarea: Why do you want to join Northwind?',
  'R select: Are you legally authorized to work in the country where the job is located? [Yes|No]',
  'multi_select: Which languages do you speak fluently? [English|Spanish]',
  'R text: Location',
  'D select: Veteran Status [I don\'t wish to answer|I am not a protected veteran]',
  'D R select: Disability Status [Yes|I don\'t wish to answer]',
  'D multi_select: Race or Ethnicity (optional) [East Asian]'
 ]);
 assert.deepEqual(greenhouseQuestions({}),[]);
});

test('Ashby: application form fields by type, system identity fields skipped, survey forms demographic',()=>{
 assert.deepEqual(brief(ashbyQuestions(ASHBY.data.jobPosting)),[
  'R location: Which country do you intend to work from?',
  'R boolean: Will you now or in the future require sponsorship for employment visa status?',
  'R select: How many years of relevant experience do you have? [0-2|3-5]',
  'textarea: Describe a project you are proud of.',
  'D select: Gender [Decline to self-identify]',
  'D select: What is your current age? [Under 30]'
 ]);
 assert.match(ASHBY_QUERY,/applicationForm \{ sections \{ title fieldEntries \{ field isRequired \} \} \} surveyForms/);
});

test('Lever: card and survey JSON, built-in questions and US EEO selects; survey items are not counted twice',()=>{
 assert.deepEqual(brief(leverQuestions(LEVER)),[
  'R select: Are you legally authorized to work in the country for which you are applying? [Yes|No]',
  'textarea: Why do you want to work at Northwind?',
  'D select: What best describes your gender? [Woman|Prefer not to say]',
  'R text: Current location',
  'text: Current company',
  'multi_select: Pronouns [He/him|She/her]',
  'text: LinkedIn URL',
  'D select: Veteran status [I identify as a protected veteran|I decline to self-identify]',
  'D select: Disability status [Yes|I do not want to answer]'
 ]);
 assert.deepEqual(leverQuestions('<html>not a form</html>'),[]);
});

test('every parsed question is accepted by record_application_questions; long labels are clipped, standard ones dropped',()=>{
 for(const qs of [greenhouseQuestions(GH),ashbyQuestions(ASHBY.data.jobPosting),leverQuestions(LEVER)])
  assert.equal(normalizeHarvest({job_id:'00000000-0000-4000-8000-000000000001',provider:'x',questions:qs}).questions.length,qs.length);
 const long=question('I certify '.repeat(80));
 assert.ok(long.label.length<=500&&long.label.endsWith('...'));
 for(const l of ['First Name','Email','Phone *','Resume/CV','Cover Letter','Preferred First Name','Legal name'])assert.equal(question(l),null,l);
 assert.deepEqual(question('Why <b>us</b>? &amp; why now ✱',{type:'textarea',required:true}),{label:'Why us ? & why now',type:'textarea',required:true});
});

test('targets come from the job URL; Workday, other hosts and board-only links are skipped with a reason',()=>{
 assert.deepEqual(harvestTarget({url:'https://job-boards.greenhouse.io/northwind/jobs/4000001'}),{provider:'greenhouse',tenant:'northwind',posting_id:'4000001'});
 assert.deepEqual(harvestTarget({url:'https://jobs.ashbyhq.com/northwind/11111111-2222-4333-8444-555555555555/application'}),{provider:'ashby',tenant:'northwind',posting_id:'11111111-2222-4333-8444-555555555555'});
 assert.deepEqual(harvestTarget({url:'https://jobs.lever.co/northwind/aaaaaaaa-0000-4000-8000-000000000003/apply'}),{provider:'lever',tenant:'northwind',posting_id:'aaaaaaaa-0000-4000-8000-000000000003'});
 assert.deepEqual(harvestTarget({url:'https://northwind.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R1'}),{skip:'workday_requires_account'});
 assert.deepEqual(harvestTarget({url:'https://jobs.smartrecruiters.com/Northwind/123456789-engineer'}),{skip:'smartrecruiters_not_harvested'});
 assert.deepEqual(harvestTarget({url:'https://jobs.lever.co/northwind'}),{skip:'no_job_id_in_url'});
 assert.deepEqual(harvestTarget({url:'https://northwind.example/careers/1'}),{skip:'not_an_ats_url'});
 assert.deepEqual(harvestTarget({}),{skip:'no_url'});
 assert.equal(harvestTarget({url:'https://northwind.example/careers/1',apply_url:'https://boards.greenhouse.io/northwind/jobs/7'}).provider,'greenhouse');
});

// A fetch stub that serves the fixtures and records every request; only GET and the Ashby GraphQL POST are expected.
function stubFetch(){
 const calls=[];
 const fetchImpl=async(url,init={})=>{
  calls.push({url,method:init.method||'GET',body:init.body?JSON.parse(init.body):null,ua:init.headers?.['User-Agent']});
  if(url.startsWith('https://boards-api.greenhouse.io/v1/boards/northwind/jobs/4000001?questions=true'))return new Response(JSON.stringify(GH));
  if(url==='https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting')return new Response(JSON.stringify(ASHBY));
  if(url==='https://jobs.lever.co/northwind/aaaaaaaa-0000-4000-8000-000000000003/apply')return new Response(LEVER);
  return new Response('{}',{status:404});
 };
 return {calls,fetchImpl};
}

test('fetchQuestions reads only public endpoints, sends the Ashby job page query and maps 404 to posting_not_found',async()=>{
 const {calls,fetchImpl}=stubFetch();
 assert.equal((await fetchQuestions({provider:'greenhouse',tenant:'northwind',posting_id:'4000001'},{fetchImpl})).length,8);
 assert.equal((await fetchQuestions({provider:'ashby',tenant:'northwind',posting_id:'11111111-2222-4333-8444-555555555555'},{fetchImpl})).length,6);
 assert.equal((await fetchQuestions({provider:'lever',tenant:'northwind',posting_id:'aaaaaaaa-0000-4000-8000-000000000003'},{fetchImpl})).length,9);
 assert.deepEqual(calls[1].body,{operationName:'ApiJobPosting',variables:{organizationHostedJobsPageName:'northwind',jobPostingId:'11111111-2222-4333-8444-555555555555'},query:ASHBY_QUERY});
 assert.ok(calls.every(c=>c.ua&&/read-only/.test(c.ua)));
 await assert.rejects(fetchQuestions({provider:'greenhouse',tenant:'northwind',posting_id:'9'},{fetchImpl}),{code:'posting_not_found'});
 const nullPosting=async()=>new Response(JSON.stringify({data:{jobPosting:null}}));
 await assert.rejects(fetchQuestions({provider:'ashby',tenant:'n',posting_id:'p'},{fetchImpl:nullPosting}),{code:'posting_not_found'});
});

const JOBS=[
 {id:'00000000-0000-4000-8000-000000000011',url:'https://job-boards.greenhouse.io/northwind/jobs/4000001',description_snapshot:{}},
 {id:'00000000-0000-4000-8000-000000000012',url:'https://jobs.ashbyhq.com/northwind/11111111-2222-4333-8444-555555555555',description_snapshot:{_questions_harvested_at:'2026-10-20T00:00:00Z'}},
 {id:'00000000-0000-4000-8000-000000000013',url:'https://jobs.lever.co/northwind/aaaaaaaa-0000-4000-8000-000000000003',description_snapshot:{_questions_harvested_at:'2026-09-01T00:00:00Z'}},
 {id:'00000000-0000-4000-8000-000000000014',url:'https://northwind.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R1'},
 {id:'00000000-0000-4000-8000-000000000015',url:'https://job-boards.greenhouse.io/northwind/jobs/404'}
];
function fakeClient(bank=[]){
 const calls=[];
 return {calls,async call(tool,args){
  calls.push({tool,args});
  if(tool==='get_jobs')return {rows:args.offset?[]:JOBS,limit:args.limit,offset:args.offset};
  if(tool==='get_application_question_bank')return {items:args.offset?[]:bank};
  if(tool==='record_application_questions')return {result:{new_keys:args.questions.slice(0,2).map(q=>q.label),bank_size:10},replayed:false};
  throw new Error('unexpected '+tool);
 }};
}

test('harvest skips recently harvested and unsupported jobs, paces requests and records each job idempotently',async()=>{
 const {calls:fetches,fetchImpl}=stubFetch(),client=fakeClient(),sleeps=[],log=[];
 const s=await harvest(client,{personId:'person-a',now:Date.parse('2026-10-23T00:00:00Z'),fetchImpl,sleep:ms=>{sleeps.push(ms);},log:m=>log.push(m)});
 assert.deepEqual(s,{jobs:5,scanned:{greenhouse:1,lever:1},questions:17,new_keys:4,skipped:{harvested_recently:1,workday_requires_account:1},errors:{posting_not_found:1}});
 assert.deepEqual(sleeps,[1000,1000],'about one request per second after the first');
 assert.equal(fetches.length,3);assert.ok(fetches.every(f=>f.method==='GET'||f.url.includes('non-user-graphql')));
 const recs=client.calls.filter(c=>c.tool==='record_application_questions');
 assert.deepEqual(recs.map(r=>[r.args.job_id,r.args.provider,r.args.questions.length]),[[JOBS[0].id,'greenhouse',8],[JOBS[2].id,'lever',9]]);
 assert.match(recs[0].args.request_id,/^operator:harvest:00000000-0000-4000-8000-000000000011:2026-10-23:record_application_questions:/);
 assert.deepEqual(client.calls[0],{tool:'get_jobs',args:{person_id:'person-a',status:'recommended',limit:200,offset:0}});
 assert.ok(log.some(l=>l.startsWith('SKIP 00000000-0000-4000-8000-000000000014 workday_requires_account')));
});

test('harvest --dry-run writes nothing and counts keys the bank does not have yet; --limit bounds fetches',async()=>{
 const {fetchImpl}=stubFetch(),client=fakeClient([{key:'linkedin_profile'},{key:'location'}]);
 const s=await harvest(client,{personId:'person-a',dryRun:true,limit:1,now:Date.parse('2026-10-23T00:00:00Z'),fetchImpl,sleep:()=>{}});
 assert.equal(client.calls.some(c=>c.tool==='record_application_questions'),false);
 assert.deepEqual([s.scanned,s.questions,s.new_keys,s.skipped.over_limit],[{greenhouse:1},8,6,2]);
});

test('interview checklist groups by category with numbers; answers map numbers or keys to question_bank_answers',()=>{
 const items=[
  {key:'why_northwind',label:'Why Northwind?',category:'motivation',type:'textarea',seen_count:1},
  {key:'do_you_require_sponsorship',label:'Do you require sponsorship?',category:'work_authorization',type:'select',options:['Yes','No'],seen_count:5,required_seen:true},
  {key:'favourite_colour',label:'Favourite colour?',category:'mystery',seen_count:2}
 ];
 const {lines,map}=interviewChecklist(items);
 assert.deepEqual(map,{1:'do_you_require_sponsorship',2:'why_northwind',3:'favourite_colour'});
 assert.deepEqual(lines.filter(l=>l.startsWith('##')),['## Work authorization (1)','## Motivation (free text) (1)','## Other (1)']);
 assert.ok(lines.includes('1. [required] Do you require sponsorship?'));
 assert.ok(lines.some(l=>/key do_you_require_sponsorship \(seen 5x, select; options: Yes \| No\)/.test(l)));
 const r=bankAnswersFrom({1:false,why_northwind:' Fictional. ',3:['Blue'],9:'x',['Bad Key']:'x',2.5:'x'},map);
 assert.deepEqual(r.question_bank_answers,{do_you_require_sponsorship:false,why_northwind:'Fictional.',favourite_colour:['Blue']});
 assert.equal(r.problems.length,3);
 assert.deepEqual(bankAnswersFrom({1:{nested:true}},map).problems,['1: answer must be a string, number, boolean, list of strings or null']);
 assert.throws(()=>bankAnswersFrom([],map),/answers_must_be_an_object/);
 assert.deepEqual(chunks(Object.fromEntries(Array.from({length:120},(_,i)=>['k'+i,i]))).map(c=>Object.keys(c).length),[50,50,20]);
});
