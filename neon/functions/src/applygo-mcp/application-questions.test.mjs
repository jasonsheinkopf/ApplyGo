import test from 'node:test';
import assert from 'node:assert/strict';
import {questionKey,questionCategory,demographicCategory,normalizeHarvest,mergeQuestionBank,questionAnswer,questionBankView,QUESTION_BANK_LIMITS,QUESTION_KEY_RE} from './application-questions.mjs';

const JOB_A='00000000-0000-4000-8000-00000000000a',JOB_B='00000000-0000-4000-8000-00000000000b';
const NOW='2026-10-20T00:00:00.000Z';

test('labels that differ only in case, punctuation, a trailing "?", "(optional)" or asterisks share one key',()=>{
 const k=questionKey('Are you legally authorized to work in the US?');
 assert.equal(k,'are_you_legally_authorized_to_work_in_us');
 for(const l of ['are you legally authorized to work in the U.S.','Are you legally authorized to work in the US? *','ARE YOU LEGALLY AUTHORIZED TO WORK IN THE US (optional)','  Are you legally authorized, to work in the US?✱ '])
  assert.equal(questionKey(l),k,l);
 assert.equal(questionKey("What's your preferred name?"),questionKey('Whats your preferred name'));
 assert.equal(questionKey('Résumé link [required]'),'resume_link');
 assert.notEqual(questionKey('Do you require sponsorship?'),questionKey('Do you require relocation?'));
 const long=questionKey('word '.repeat(80));
 assert.ok(long.length<=QUESTION_BANK_LIMITS.key&&!long.endsWith('_')&&QUESTION_KEY_RE.test(long));
 assert.equal(questionKey('?!*'),'');
});

test('categories group interview questions; EEO questions are demographic',()=>{
 const c=l=>questionCategory(l);
 assert.equal(c('Will you now or in the future require visa sponsorship?'),'work_authorization');
 assert.equal(c('What are your salary expectations?'),'compensation');
 assert.equal(c('Do you possess business fluency in Japanese?'),'language');
 assert.equal(c('Are you open to relocation for this role?'),'availability_location');
 assert.equal(c('How many years of relevant experience do you have?'),'experience_skills');
 assert.equal(c('Why do you want to join Northwind?'),'motivation');
 assert.equal(questionCategory('Anything we should know?','textarea'),'motivation');
 assert.equal(c('Favourite colour?'),'other');
 for(const l of ['Veteran Status','Gender','Race and Ethnicity','Disability Status'])assert.equal(c(l),'demographic',l);
 assert.equal(demographicCategory('Are you Hispanic or Latino?'),'hispanic_latino');
});

test('record_application_questions input is bounded, cleaned and de-duplicated by key',()=>{
 const h=normalizeHarvest({job_id:JOB_A.toUpperCase(),provider:' Greenhouse ',questions:[
  {label:'  Are you open to relocation?  ',type:'select',required:false,options:['Yes',' No ','Yes']},
  {label:'Are you open to relocation',type:'select',required:true,options:['Maybe']},
  {label:'Pronouns',type:'weird'}
 ]});
 assert.equal(h.job_id,JOB_A);assert.equal(h.provider,'greenhouse');
 assert.deepEqual(h.questions,[
  {key:'are_you_open_to_relocation',label:'Are you open to relocation?',type:'select',required:true,demographic:false,options:['Yes','No','Maybe']},
  {key:'pronouns',label:'Pronouns',type:'other',required:false,demographic:false,options:[]}
 ]);
 assert.deepEqual(normalizeHarvest({job_id:JOB_A,provider:'lever',questions:[]}).questions,[]);
 const bad=(args,re)=>assert.throws(()=>normalizeHarvest({job_id:JOB_A,provider:'ashby',questions:[],...args}),re);
 bad({questions:Array.from({length:201},(_,i)=>({label:'q'+i}))},/too_many_questions/);
 bad({questions:[{label:'x'.repeat(501)}]},/invalid_question_label/);
 bad({questions:[{label:'***'}]},/invalid_question_label/);
 bad({questions:[{label:'ok',required:'yes'}]},/invalid_question_required/);
 bad({questions:[{label:'ok',options:[1]}]},/invalid_question_options/);
 bad({questions:[{label:'ok',answer:'x'}]},/invalid_question/);
 bad({job_id:'not-a-uuid'},/invalid_job_id/);
 bad({provider:'Bad Provider!'},/invalid_provider/);
});

test('merging counts distinct jobs, keeps variants, options and providers bounded',()=>{
 const q=(label,extra={})=>normalizeHarvest({job_id:JOB_A,provider:'x',questions:[{label,...extra}]}).questions[0];
 let m=mergeQuestionBank(null,{job_id:JOB_A,provider:'greenhouse',questions:[q('Do you require sponsorship?',{type:'select',options:['Yes','No']}),q('Gender',{type:'select'})]},NOW);
 assert.deepEqual(m.added,['do_you_require_sponsorship','gender']);
 const e=m.bank.questions.do_you_require_sponsorship;
 assert.deepEqual({...e},{key:'do_you_require_sponsorship',label:'Do you require sponsorship?',variants:[],type:'select',options:['Yes','No'],required_seen:false,seen_count:1,
  providers:['greenhouse'],jobs:[JOB_A],first_seen:NOW,last_seen:NOW,category:'work_authorization'});
 assert.equal(m.bank.questions.gender.category,'demographic');assert.equal(m.bank.schema_version,1);
 // Same job again: no double count. Another job with a variant label: counted, variant kept.
 m=mergeQuestionBank(m.bank,{job_id:JOB_A,provider:'greenhouse',questions:[q('Do you require sponsorship?')]},NOW);
 assert.equal(m.bank.questions.do_you_require_sponsorship.seen_count,1);
 m=mergeQuestionBank(m.bank,{job_id:JOB_B,provider:'lever',questions:[q('Do you require sponsorship',{required:true,options:['Yes','No','Maybe']})]},'2026-10-21T00:00:00.000Z');
 const f=m.bank.questions.do_you_require_sponsorship;
 assert.deepEqual([f.seen_count,f.required_seen,f.variants,f.options,f.providers,f.jobs,f.first_seen,f.last_seen],
  [2,true,['Do you require sponsorship'],['Yes','No','Maybe'],['greenhouse','lever'],[JOB_B,JOB_A],NOW,'2026-10-21T00:00:00.000Z']);
 assert.deepEqual(m.added,[]);assert.deepEqual(m.updated,['do_you_require_sponsorship']);
 // A survey question flagged demographic stays demographic.
 m=mergeQuestionBank(m.bank,{job_id:JOB_B,provider:'ashby',questions:[q('What is your current age?',{demographic:true})]},NOW);
 assert.equal(m.bank.questions.what_is_your_current_age.category,'demographic');
});

test('the bank is capped: least-seen, then least recently seen questions are dropped first',()=>{
 const limits={...QUESTION_BANK_LIMITS,questions:3};
 const qs=labels=>normalizeHarvest({job_id:JOB_A,provider:'x',questions:labels.map(label=>({label}))}).questions;
 let m=mergeQuestionBank(null,{job_id:JOB_A,provider:'x',questions:qs(['alpha','beta','gamma'])},'2026-10-01T00:00:00.000Z',limits);
 m=mergeQuestionBank(m.bank,{job_id:JOB_B,provider:'x',questions:qs(['alpha'])},'2026-10-02T00:00:00.000Z',limits);
 m=mergeQuestionBank(m.bank,{job_id:JOB_B,provider:'x',questions:qs(['delta'])},'2026-10-03T00:00:00.000Z',limits);
 assert.deepEqual(Object.keys(m.bank.questions).sort(),['alpha','delta','gamma']);
 assert.deepEqual(m.dropped,['beta']);assert.deepEqual(m.added,['delta']);
 const big=mergeQuestionBank(null,{job_id:JOB_A,provider:'x',questions:qs(['one','two','three'])},NOW,{...QUESTION_BANK_LIMITS,json:400});
 assert.ok(JSON.stringify(big.bank).length<=400||Object.keys(big.bank.questions).length===1);
 assert.ok(big.dropped.length>=1);
 // A malformed or foreign stored value starts a fresh bank instead of failing.
 assert.deepEqual(Object.keys(mergeQuestionBank({schema_version:9,questions:[]},{job_id:JOB_A,provider:'x',questions:qs(['one'])},NOW).bank.questions),['one']);
});

const sheet={schema_version:1,identity:{first_name:'Avery',last_name:'Example',email:'avery@example.test'},
 work_authorization:{authorized_us:true,requires_sponsorship:false},links:{linkedin:'https://www.linkedin.com/in/example'},
 preferences:{willing_to_relocate:null},text_answers:{'why northwind':'Fictional answer.'},
 question_bank_answers:{do_you_possess_business_fluency_in_japanese:false}};

test('answered status follows the engine: interview answers, rules with a value, text answers and text rules',()=>{
 assert.deepEqual(questionAnswer('Do you possess business fluency in Japanese?',sheet,{type:'select'}),{answered_by:'question_bank_answers',value:false});
 assert.equal(questionAnswer('Will you require sponsorship?',sheet,{type:'select'}).answered_by,'rule:requires_sponsorship');
 assert.equal(questionAnswer('Are you open to relocation?',sheet,{type:'select'}),null,'a matching rule without a value is unanswered');
 assert.equal(questionAnswer('Why Northwind?',sheet,{type:'textarea'}).answered_by,'text_answers:why northwind');
 assert.equal(questionAnswer('LinkedIn Profile',sheet,{type:'text'}).answered_by,'text_rule:linkedin');
 assert.equal(questionAnswer('Why Northwind?',sheet,{type:'select'}),null,'closed questions do not use free-text answers');
 assert.equal(questionAnswer('Will you require sponsorship?',sheet,{type:'text'}),null,'free text does not use closed rules');
 assert.equal(questionAnswer('Will you require sponsorship?',sheet).answered_by,'rule:requires_sponsorship','unknown type tries both');
 assert.equal(questionAnswer('Favourite colour?',sheet),null);
});

test('the bank view counts, filters and sorts by seen_count; demographic questions only on request',()=>{
 const qs=list=>normalizeHarvest({job_id:JOB_A,provider:'x',questions:list}).questions;
 let m=mergeQuestionBank(null,{job_id:JOB_A,provider:'x',questions:qs([{label:'Will you require sponsorship?',type:'select'},{label:'Are you open to relocation?',type:'select',required:true},{label:'Gender',type:'select'},{label:'Why Northwind?',type:'textarea'},{label:'Favourite colour?'}])},NOW);
 m=mergeQuestionBank(m.bank,{job_id:JOB_B,provider:'x',questions:qs([{label:'Favourite colour'}])},NOW);
 const v=questionBankView(m.bank,sheet);
 assert.deepEqual(v.counts,{total:5,demographic:1,answered:2,unanswered:2,required_unanswered:1});
 assert.deepEqual(v.items.map(i=>[i.key,i.answered_by]),[['favourite_colour',null],['are_you_open_to_relocation',null]]);
 assert.equal(v.total_matching,2);
 assert.deepEqual(questionBankView(m.bank,sheet,{status:'answered'}).items.map(i=>i.answered_by),['text_answers:why northwind','rule:requires_sponsorship']);
 const all=questionBankView(m.bank,sheet,{status:'all',include_demographic:true,limit:2,offset:1});
 assert.equal(all.total_matching,5);assert.equal(all.items.length,2);
 assert.equal(questionBankView(m.bank,sheet,{status:'all',include_demographic:true}).items.find(i=>i.key==='gender').answered_by,'demographic');
 // A variant label can answer a question too.
 const variant=mergeQuestionBank(null,{job_id:JOB_A,provider:'x',questions:qs([{label:'Profile'}])},NOW).bank;
 variant.questions.profile.variants=['LinkedIn profile'];
 assert.equal(questionBankView(variant,sheet,{status:'answered'}).items[0].answered_by,'text_rule:linkedin');
 assert.deepEqual(questionBankView(null,sheet).counts,{total:0,demographic:0,answered:0,unanswered:0,required_unanswered:0});
});
