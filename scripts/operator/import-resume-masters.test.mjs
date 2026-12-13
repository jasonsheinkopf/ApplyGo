// The one-time import of the old résumé files (import-resume-masters.mjs). Fictional fixtures only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {planImport,parseDocs,convertHeadlineRule,contactFromMasters,LEGACY_FOCUS_PATTERNS} from './import-resume-masters.mjs';
import {contentFromMasters} from '../../apply/resume/masters.mjs';
import {headlineFor} from '../../apply/resume/headline.mjs';
import {mastersFromDatabase} from '../../apply/resume/database.mjs';

const fixture=n=>JSON.parse(readFileSync(new URL(`../../apply/test/fixtures/${n}`,import.meta.url),'utf8'));
const JOB='00000000-0000-4000-8000-0000000000c1',DOC='fixtureDoc0123456789';

test('every base becomes a résumé base, with its master Doc when given, and the plan is stable',()=>{
 const masters=fixture('resume-masters.fixture.json'),tailor={...fixture('resume-tailor.fixture.json'),[JOB]:{base:'teach',headline:'Trainer'}};
 const docs=parseDocs(['--doc',`eng=https://docs.google.com/document/d/${DOC}/edit@rev-7`]);
 assert.deepEqual(docs,{eng:{master_doc_id:DOC,master_doc_revision:'rev-7'}});
 const plan=planImport({person:'alex',masters,tailor,docs,jobMap:{'example-fde':'00000000-0000-4000-8000-0000000000c2'}});
 assert.deepEqual(plan.bases.map(b=>[b.base_key,b.action,b.doc]),[['eng','create',true],['teach','create',false]]);
 assert.deepEqual(Object.keys(plan.bases[0].args.content),['headline','skills_first','sections']);
 assert.equal(plan.bases[0].args.master_doc_revision,'rev-7');
 assert.deepEqual(plan.tailoring.map(t=>[t.key,t.base_key]),[['example-fde','eng'],[JOB,'teach']]);
 assert.deepEqual(plan.skipped.map(s=>s.key),['example-trainer']);
 assert.equal(planImport({person:'alex',masters,tailor,docs,jobMap:{'example-fde':'00000000-0000-4000-8000-0000000000c2'}}).bases[0].args.request_id,plan.bases[0].args.request_id,'same content, same request id');
 assert.throws(()=>planImport({person:'alex',masters,docs:{nope:{master_doc_id:DOC}}}),/not a base/);
 assert.throws(()=>parseDocs(['--doc','eng=not a doc']),/not a Google Doc/);
 // Stored already: unchanged; the profile is compared by count only.
 const existing={bases:plan.bases.map(b=>({base_key:b.base_key,content:b.args.content,headline_rule:b.args.headline_rule,master_doc_id:b.args.master_doc_id,master_doc_revision:b.args.master_doc_revision})),
  contact:{full_name:'Avery Quill',parts:['avery.quill@example.test']}};
 const again=planImport({person:'alex',masters,docs,existing});
 assert.deepEqual(again.bases.map(b=>b.action),['unchanged','unchanged']);
 assert.deepEqual(again.contact,{name_matches:true,parts_not_in_profile:1},'the location is copied; the GitHub link is not in the profile');
});

test('the phone number and location on the old contact line are copied to the profile, once',()=>{
 const masters={...fixture('resume-masters.fixture.json'),contact:'avery.quill@example.test | +1 (555) 010-0199 | github.com/example-avery | Springfield, OR'};
 assert.deepEqual(contactFromMasters(masters.contact),{phone:'+1 (555) 010-0199',location:'Springfield, OR',ambiguous:[]});
 assert.deepEqual(contactFromMasters('a@example.test | Springfield | Riverton'),{phone:null,location:null,ambiguous:['location']});
 const profile={full_name:'Avery Quill',email:'avery.quill@example.test',phone:null,location:null,parts:['avery.quill@example.test','github.com/example-avery']};
 const plan=planImport({person:'alex',masters,existing:{bases:[],contact:profile}});
 assert.deepEqual(plan.profile_fields,{phone:'set',location:'set'});
 assert.deepEqual(plan.profile_update.fields,{phone:'+1 (555) 010-0199',location:'Springfield, OR'});
 assert.match(plan.profile_update.request_id,/^import-profile-contact-[0-9a-f]{16}$/);
 assert.deepEqual(plan.contact,{name_matches:true,parts_not_in_profile:0});
 // Imported already: nothing to write. A different value in the profile is kept.
 const done=planImport({person:'alex',masters,existing:{bases:[],contact:{...profile,phone:'+1 (555) 010-0199',location:'Riverton, ST'}}});
 assert.deepEqual([done.profile_fields,done.profile_update],[{phone:'same',location:'kept_profile_value'},null]);
 // The file's line without a phone: nothing to copy for it.
 assert.equal(planImport({person:'alex',masters:fixture('resume-masters.fixture.json'),existing:{bases:[],contact:profile}}).profile_fields.phone,'not_in_file');
});

test('an old headline rule keeps its matching after the import',()=>{
 const old={title:'Applied AI Engineer',focus:{customer:'Customer-Facing AI',educator:'& Technical Trainer',default:'Agents & Evals'}};
 const rule=convertHeadlineRule(old);
 assert.deepEqual(Object.keys(rule.focus),['educator','customer','default'],'the old family order');
 assert.deepEqual(rule.focus.customer,{phrase:'Customer-Facing AI',match:LEGACY_FOCUS_PATTERNS.customer});
 for(const [job,want] of [['Forward Deployed Engineer','Applied AI Engineer · Customer-Facing AI'],['Developer Relations Engineer','Applied AI Engineer & Technical Trainer'],
  ['Machine Learning Engineer','Applied AI Engineer · Agents & Evals']])assert.equal(headlineFor(job,rule),want,job);
 // Imported and read back, the same tailoring builds the same content as the files did, with the headline
 // the old built-in families gave (the plain-string file rule alone no longer matches by family).
 const masters={...fixture('resume-masters.fixture.json'),headline_rule:old};
 const plan=planImport({person:'alex',masters});
 const read={contact:{full_name:masters.name,parts:masters.contact.split('|').map(x=>x.trim())},bases:plan.bases.map((b,i)=>({base_key:b.base_key,active:true,version:i+1,content:b.args.content,headline_rule:b.args.headline_rule}))};
 const entry=fixture('resume-tailor.fixture.json')['example-fde'];
 const fromDb=contentFromMasters(mastersFromDatabase(read),{entry}),fromFile=contentFromMasters(masters,{entry});
 const strip=c=>({...c,header:{...c.header,headline:null},source:null});
 assert.deepEqual(strip(fromDb),strip(fromFile));
 assert.equal(fromDb.header.headline,'Applied AI Engineer · Customer-Facing AI');
});
