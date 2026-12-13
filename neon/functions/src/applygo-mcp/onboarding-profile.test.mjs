import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeProfileUpdate,planProfileUpdate,updatePersonProfile,profileUrl,profileMissing,profileView,normalizeCheckpoint,mergeCheckpoint,onboardingChecklist,
 saveOnboardingCheckpoint,readOnboardingProgress,PROFILE_FIELDS,PROFILE_LINK_KEYS,ONBOARDING_STEPS,ONBOARDING_STEP_KEYS} from './onboarding-profile.mjs';

const error=fn=>{try{fn();}catch(e){return e;}assert.fail('expected a refusal');};

// An in-memory stand-in for the writer transaction: the person row, the workspace config and change_log.
function fakeDb({person={},config={}}={}){
 const db={person:{id:'alex',full_name:'Alex Example',email:null,phone:null,location:null,work_authorization:[],links:{},headline_options:[],core_narrative:null,career_threads:[],...person},
  config:structuredClone(config),change_log:[],writes:0};
 const tx=(strings,...values)=>{
  if(!Array.isArray(strings)||!strings.raw)return {helper:true,value:strings};
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  if(q.startsWith('select full_name,email,phone,location,work_authorization,links,headline_options,core_narrative,career_threads from career.person where id=? for update'))
   return values[0]===db.person.id?[structuredClone(db.person)]:[];
  if(q.startsWith('update career.person set ? where id=?')){
   assert.equal(values[1],db.person.id,'update targets the authorized person only');
   for(const [k,v] of Object.entries(values[0].value))db.person[k]=v?.json??v;
   db.writes++;return [];
  }
  if(q.startsWith("select config->'onboarding' as onboarding from career.person_workspace where person_id=? and active for update"))
   return values[0]===db.person.id?[{onboarding:db.config.onboarding??null}]:[];
  if(q.startsWith("update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{onboarding}',?::jsonb,true)")){
   assert.equal(values[1],db.person.id);
   db.config.onboarding=structuredClone(values[0].json);db.writes++;return [];
  }
  if(q.startsWith('insert into career.change_log(')){db.change_log.push(values);db.writes++;return [];}
  throw new Error(`unexpected query: ${q}`);
 };
 tx.json=x=>({json:x});
 return {db,tx};
}

test('the checkpoint steps are the AGENTS.md onboarding steps, in order',()=>{
 const agents=readFileSync(new URL('../../../../AGENTS.md',import.meta.url),'utf8');
 const section=agents.split('## Onboarding (after setup)')[1].split('\n## ')[0];
 const numbered=section.split('\n').filter(l=>/^\d+\. \*\*/.test(l));
 assert.equal(numbered.length,ONBOARDING_STEPS.length,'one checkpoint step per numbered AGENTS.md onboarding step');
 const firstWords=['upload','deconstruct','interviews','requirements','job types','search setup','dashboard','apply','optional email'];
 numbered.forEach((line,i)=>assert.ok(line.toLowerCase().includes(`**${firstWords[i]}`),`step ${i+1}: ${line.slice(0,40)}`));
 assert.deepEqual(ONBOARDING_STEP_KEYS,['upload_resumes','deconstruct','interviews','requirements','job_types','search_setup','dashboard','apply','email']);
});

test('update_person_profile accepts only the allow-listed fields, bounded, with https links',()=>{
 const n=fields=>normalizeProfileUpdate({fields});
 assert.deepEqual(n({full_name:'  Alex   Example ',headline_options:['Data analyst','data analyst','BI lead']}).values,{full_name:'Alex Example',headline_options:['Data analyst','BI lead']});
 let e=error(()=>n({work_mode:'remote'}));
 assert.equal(e.message,'unknown_profile_field');assert.deepEqual(e.details.allowed,PROFILE_FIELDS);assert.match(e.details.action,/search policy/);
 // Phone and location are the résumé contact line (migration 035).
 assert.deepEqual(n({phone:' +1 (555) 010-0199 ',location:'  Springfield,   ST '}).values,{phone:'+1 (555) 010-0199',location:'Springfield, ST'});
 assert.equal(n({phone:'555-0100 ext. 12'}).values.phone,'555-0100 ext. 12');
 assert.deepEqual(n({phone:null,location:null}).values,{phone:null,location:null});
 for(const bad of ['12345','call me','+1 555 010 0199 0000 0000 0000 0000 0000',''])assert.equal(error(()=>n({phone:bad})).message,'invalid_profile_phone',bad);
 assert.equal(error(()=>n({location:'x'.repeat(121)})).message,'profile_field_too_long');
 assert.equal(error(()=>n({location:''})).message,'invalid_profile_field');
 assert.equal(error(()=>n({})).message,'profile_update_empty');
 assert.equal(error(()=>normalizeProfileUpdate({})).message,'profile_update_empty');
 assert.equal(error(()=>n({full_name:null})).message,'profile_field_required');
 assert.equal(error(()=>n({full_name:'x'.repeat(201)})).message,'profile_field_too_long');
 assert.equal(error(()=>n({core_narrative:'x'.repeat(4001)})).message,'profile_field_too_long');
 assert.equal(error(()=>n({headline_options:Array.from({length:11},(_,i)=>`H${i}`)})).message,'invalid_profile_list');
 assert.equal(error(()=>n({career_threads:['ok','']})).message,'invalid_profile_field');
 assert.equal(error(()=>n({email:'not an email'})).message,'invalid_profile_email');
 assert.equal(n({email:' alex@example.com '}).values.email,'alex@example.com');
 assert.deepEqual(n({email:null,core_narrative:null,work_authorization:null}).values,{email:null,core_narrative:null,work_authorization:[]});
 e=error(()=>n({links:{twitter:'https://example.com/alex'}}));
 assert.equal(e.message,'unknown_profile_link');assert.deepEqual(e.details.allowed,PROFILE_LINK_KEYS);
 for(const bad of ['http://example.com/alex','javascript:alert(1)','https://user:pw@example.com/','https://localhost/x','example.com/alex','https://example.com/a b',`https://example.com/${'x'.repeat(500)}`,42])
  assert.equal(error(()=>profileUrl(bad,'links.website')).message,'invalid_profile_url',String(bad).slice(0,40));
 assert.deepEqual(n({links:{linkedin:'https://www.linkedin.com/in/example',github:null}}).links,{set:{linkedin:'https://www.linkedin.com/in/example'},remove:['github']});
 assert.equal(error(()=>n({links:{}})).message,'invalid_profile_links');
});

test('a profile plan writes only what changed and keeps links it was not given',()=>{
 const row={full_name:'Alex Example',email:null,headline_options:['Data analyst'],links:{github:'https://github.com/example',other:'https://example.com/legacy'}};
 assert.deepEqual(planProfileUpdate(row,normalizeProfileUpdate({fields:{full_name:'Alex Example',headline_options:['Data analyst'],email:null}})),{patch:{},changed:[]});
 const plan=planProfileUpdate(row,normalizeProfileUpdate({fields:{links:{linkedin:'https://www.linkedin.com/in/example',github:null}}}));
 assert.deepEqual(plan,{patch:{links:{other:'https://example.com/legacy',linkedin:'https://www.linkedin.com/in/example'}},changed:['links']});
 assert.deepEqual(planProfileUpdate(row,normalizeProfileUpdate({fields:{links:{github:'https://github.com/example'}}})).changed,[]);
});

test('update_person_profile writes once with one change_log row; the same call again writes nothing',async()=>{
 const {db,tx}=fakeDb({person:{links:{github:'https://github.com/example'}}});
 const a={person_id:'alex',request_id:'p-1',fields:{headline_options:['Data analyst'],work_authorization:['Authorized to work in the US'],links:{linkedin:'https://www.linkedin.com/in/example'},core_narrative:'Turns messy data into decisions.'}};
 const r=await updatePersonProfile(tx,a);
 assert.equal(r.action,'updated');
 assert.deepEqual(r.changed_fields,['headline_options','work_authorization','core_narrative','links']);
 assert.deepEqual(db.person.links,{github:'https://github.com/example',linkedin:'https://www.linkedin.com/in/example'});
 assert.ok(db.person.updated_at instanceof Date);
 assert.equal(db.change_log.length,1);
 assert.deepEqual(db.change_log[0],['alex','alex','Updated profile: headline_options, work_authorization, core_narrative, links','update_person_profile p-1']);
 const writes=db.writes;
 const again=await updatePersonProfile(tx,{...a,request_id:'p-2'});
 assert.deepEqual([again.action,again.changed_fields,again.change_log_rows,db.writes],['unchanged',[],0,writes]);
 assert.equal(again.profile.core_narrative,'Turns messy data into decisions.');
 await assert.rejects(updatePersonProfile(tx,{...a,person_id:'blair'}),/person_not_found/);
 // The contact line: phone and location are stored on the person and read back in the profile.
 const contact=await updatePersonProfile(tx,{person_id:'alex',request_id:'p-3',fields:{phone:'+1 555 010 0199',location:'Springfield, ST'}});
 assert.deepEqual([contact.action,contact.changed_fields],['updated',['phone','location']]);
 assert.deepEqual([db.person.phone,db.person.location,contact.profile.phone,contact.profile.location],['+1 555 010 0199','Springfield, ST','+1 555 010 0199','Springfield, ST']);
 const cleared=await updatePersonProfile(tx,{person_id:'alex',request_id:'p-4',fields:{location:null}});
 assert.deepEqual([cleared.changed_fields,db.person.location,db.person.phone],[['location'],null,'+1 555 010 0199']);
});

test('save_onboarding_checkpoint refuses unknown steps and statuses with the allowed lists',()=>{
 let e=error(()=>normalizeCheckpoint({steps:[{step:'upload',status:'done'}]}));
 assert.equal(e.message,'unknown_onboarding_step');assert.deepEqual(e.details.allowed,ONBOARDING_STEP_KEYS);
 e=error(()=>normalizeCheckpoint({steps:[{step:'interviews',status:'finished'}]}));
 assert.equal(e.message,'invalid_onboarding_status');assert.deepEqual(e.details.allowed,['pending','in_progress','done','skipped']);
 assert.equal(error(()=>normalizeCheckpoint({steps:[{step:'apply',status:'done'},{step:'apply',status:'pending'}]})).message,'duplicate_onboarding_step');
 assert.equal(error(()=>normalizeCheckpoint({steps:[{step:'apply',status:'done',when:'now'}]})).message,'unknown_onboarding_step_field');
 assert.equal(error(()=>normalizeCheckpoint({steps:[{step:'apply',status:'done',note:'x'.repeat(501)}]})).message,'profile_field_too_long');
 assert.equal(error(()=>normalizeCheckpoint({steps:Array.from({length:10},()=>({step:'apply',status:'done'}))})).message,'invalid_onboarding_steps');
 assert.equal(error(()=>normalizeCheckpoint({})).message,'onboarding_checkpoint_empty');
 assert.equal(error(()=>normalizeCheckpoint({steps:[]})).message,'onboarding_checkpoint_empty');
 assert.deepEqual(normalizeCheckpoint({next_action:' Ask about the 2021 project '}),{steps:[],next_action:'Ask about the 2021 project'});
});

test('a checkpoint merge keeps steps and keys it was not given; a note is kept when omitted and cleared with null',()=>{
 const stored={contract:'onboarding_checkpoint_v1',steps:{upload_resumes:{status:'done',note:'2 résumés',updated_at:'T0'}},next_action:'Deconstruct',future_key:{kept:true}};
 const m=mergeCheckpoint(stored,normalizeCheckpoint({steps:[{step:'deconstruct',status:'in_progress'}]}),'T1');
 assert.deepEqual(m.changed,['deconstruct']);
 assert.deepEqual(m.checkpoint.steps.upload_resumes,stored.steps.upload_resumes);
 assert.deepEqual(m.checkpoint.steps.deconstruct,{status:'in_progress',note:null,updated_at:'T1'});
 assert.deepEqual([m.checkpoint.next_action,m.checkpoint.future_key,m.checkpoint.updated_at],['Deconstruct',{kept:true},'T1']);
 const same=mergeCheckpoint(stored,normalizeCheckpoint({steps:[{step:'upload_resumes',status:'done'}],next_action:'Deconstruct'}),'T2');
 assert.deepEqual([same.changed,same.next_action_changed,same.checkpoint],[[],false,stored]);
 const cleared=mergeCheckpoint(stored,normalizeCheckpoint({steps:[{step:'upload_resumes',status:'done',note:null}],next_action:null}),'T3');
 assert.deepEqual([cleared.checkpoint.steps.upload_resumes.note,cleared.checkpoint.next_action,cleared.next_action_changed],[null,null,true]);
});

test('the checklist shows done / now / next like the setup checklist',()=>{
 const fresh=onboardingChecklist(null);
 assert.deepEqual(fresh.steps.map(s=>s.display),['now','next','next','next','next','next','next','next','next']);
 assert.equal(fresh.text.split('\n')[1],'now   1. Upload résumés');
 const c=onboardingChecklist({steps:{upload_resumes:{status:'done',note:'2 résumés'},deconstruct:{status:'done'},interviews:{status:'in_progress'},email:{status:'skipped'},bogus:{status:'done'}}});
 assert.deepEqual(c.steps.map(s=>s.display),['done','done','now','next','next','next','next','next','skip']);
 assert.match(c.text,/^done  1\. Upload résumés \(2 résumés\)$/m);
 assert.equal(c.complete,false);
 assert.equal(onboardingChecklist({steps:Object.fromEntries(ONBOARDING_STEP_KEYS.map(k=>[k,{status:'done'}]))}).complete,true);
 // Without a step in progress, the first pending step after the done ones is "now".
 assert.deepEqual(onboardingChecklist({steps:{upload_resumes:{status:'done'}}}).steps.slice(0,3).map(s=>s.display),['done','now','next']);
});

test('save_onboarding_checkpoint changes only config.onboarding and writes nothing when nothing changed',async()=>{
 const {db,tx}=fakeDb({config:{application_answers:{phone:'+1 555 0100'},auto_apply:{enabled:false}}});
 const r=await saveOnboardingCheckpoint(tx,{person_id:'alex',request_id:'c-1',steps:[{step:'upload_resumes',status:'done',note:'1 résumé'},{step:'deconstruct',status:'in_progress'}],next_action:'Save the 2021 role'});
 assert.deepEqual([r.action,r.changed_steps,r.change_log_rows],['updated',['upload_resumes','deconstruct'],1]);
 assert.deepEqual(r.checklist.steps.slice(0,3).map(s=>s.display),['done','now','next']);
 assert.equal(db.config.onboarding.contract,'onboarding_checkpoint_v1');
 assert.deepEqual(db.config.application_answers,{phone:'+1 555 0100'});
 assert.deepEqual(db.config.auto_apply,{enabled:false});
 assert.match(db.change_log[0][2],/^Onboarding checkpoint: upload_resumes done, deconstruct in_progress, next action$/);
 const writes=db.writes;
 const again=await saveOnboardingCheckpoint(tx,{person_id:'alex',request_id:'c-2',steps:[{step:'deconstruct',status:'in_progress'}]});
 assert.deepEqual([again.action,again.change_log_rows,db.writes,again.next_action],['unchanged',0,writes,'Save the 2021 role']);
 await assert.rejects(saveOnboardingCheckpoint(tx,{person_id:'blair',request_id:'c-3',steps:[{step:'apply',status:'done'}]}),/person_workspace_inactive/);
});

test('get_onboarding_progress returns the checkpoint, the profile gaps and live counts',async()=>{
 const seen=[];
 const sql=(strings,...values)=>{
  const q=strings.join('?');seen.push(values);
  if(q.includes('from career.person_workspace'))return [{onboarding_status:'in_progress',config:undefined,onboarding:{steps:{upload_resumes:{status:'done'}},next_action:'Deconstruct',updated_at:'T1'}}];
  if(q.includes('from career.person where'))return [{full_name:'Alex Example',email:null,location:'Springfield, ST',work_authorization:[],links:{},headline_options:['Data analyst'],core_narrative:null,career_threads:[]}];
  return [{base_resumes:2,education:1,experience:3,project:0,publication:0,skill:8,claim:5,resume_safe_claims:4,metric:2,interview_story:1,fact_issue:2,open_fact_issues:1,search_profile_version:null}];
 };
 const r=await readOnboardingProgress(sql,{person_id:'alex'});
 assert.ok(seen.every(v=>v.every(x=>x==='alex')),'every query is scoped to the person');
 assert.deepEqual(r.checkpoint,{next_action:'Deconstruct',updated_at:'T1'});
 assert.equal(r.onboarding_status,'in_progress');
 assert.deepEqual(r.checklist.steps.slice(0,2).map(s=>s.display),['done','now']);
 assert.equal(r.counts.base_resumes,2);assert.equal(r.counts.resume_safe_claims,4);assert.equal(r.search_profile_version,null);
 assert.ok(!('search_profile_version' in r.counts));
 assert.deepEqual(r.profile_missing,['email','phone','core_narrative','career_threads','work_authorization','links']);
 assert.equal(r.profile.location,'Springfield, ST');assert.equal(r.profile.phone,null);
 assert.deepEqual(profileMissing(profileView({full_name:'A',links:null})),['email','phone','location','headline_options','core_narrative','career_threads','work_authorization','links']);
});
