import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeEvidenceRequest,findDuplicates,planEvidenceUpdate,newEvidenceRow,saveCareerEvidence,evidenceKey,mergeList,EVIDENCE_LIMITS,EVIDENCE_KINDS} from './career-evidence.mjs';

// An in-memory stand-in for the writer transaction: just enough of postgres.js (tagged queries, the
// identifier/object helpers, tx.json) to run saveCareerEvidence against person-scoped tables.
function fakeDb(seed={}){
 const tables=['education','experience','project','publication','skill','skill_alias','claim','claim_skill','metric','interview_story','fact_issue','source','change_log'];
 const db=Object.fromEntries(tables.map(t=>[t,(seed[t]||[]).map(r=>({...r}))]));
 let serial=1000;
 const queries=[];
 const helper=(value,...rest)=>({helper:true,value,rest});
 const tx=(strings,...values)=>{
  if(!Array.isArray(strings)||!strings.raw)return helper(strings,...values);
  const q=strings.join('?').replace(/\s+/g,' ').trim();queries.push({q,values});
  const ins=q.match(/^insert into \? \?/),upd=q.match(/^update \? set \? where id=\? and person_id=\?/);
  if(ins){
   const table=values[0].value.replace('career.',''),row={...values[1].value};
   if(!row.id)row.id=String(serial++);
   for(const [k,v] of Object.entries(row))if(v?.json)row[k]=v.json;
   db[table].push(row);return [{id:String(row.id)}];
  }
  if(upd){
   const table=values[0].value.replace('career.',''),patch=values[1].value;
   const row=db[table].find(r=>String(r.id)===values[2]&&r.person_id===values[3]);
   assert.ok(row,`update must target the person's own ${table} row`);
   Object.assign(row,patch);return [];
  }
  const load=q.match(/^select .* from career\.(\w+) (?:s )?(?:left join career\.skill_alias a on a\.skill_id=s\.id )?where (?:s\.)?person_id=\?/);
  if(load){
   const table=load[1],p=values[0];
   return db[table].filter(r=>r.person_id===p).map(r=>{
    const out={...r,id:String(r.id)};
    if(table==='skill'){out.name=r.canonical_name;out.aliases=db.skill_alias.filter(a=>String(a.skill_id)===String(r.id)).map(a=>a.alias);}
    return out;
   });
  }
  if(q.startsWith('insert into career.source(person_id,name,source_type,locator) values')){
   const [p,name,source_type,locator]=values;
   let row=db.source.find(r=>r.person_id===p&&r.name===name);
   if(row)Object.assign(row,{source_type,locator:locator??row.locator});else{row={id:String(serial++),person_id:p,name,source_type,locator};db.source.push(row);}
   return [{id:row.id,name:row.name}];
  }
  if(q.startsWith('insert into career.skill_alias')){
   const [skill_id,alias,normalized_alias]=values;
   if(!db.skill_alias.some(a=>String(a.skill_id)===String(skill_id)&&a.normalized_alias===normalized_alias))db.skill_alias.push({id:serial++,skill_id,alias,normalized_alias});
   return [];
  }
  if(q.startsWith('insert into career.claim_skill')){
   const [claim_id,skill_id,evidence_strength,notes]=values;
   const row=db.claim_skill.find(x=>x.claim_id===claim_id&&String(x.skill_id)===String(skill_id));
   if(row)Object.assign(row,{evidence_strength,notes:notes??row.notes});else db.claim_skill.push({claim_id,skill_id,evidence_strength,notes});
   return [{skill_id:String(skill_id),inserted:!row}];
  }
  if(q.startsWith('insert into career.change_log')){
   const [person_id,entity_type,entity_id,change_type,summary,source_context]=values;
   db.change_log.push({person_id,entity_type,entity_id,change_type,summary,source_context});return [];
  }
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>({json:x});
 let n=0;
 return {tx,db,queries,uuid:()=>`00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`};
}
const save=(f,records,extra={})=>saveCareerEvidence(f.tx,{person_id:'alex',request_id:'r-1',records,...extra},{uuid:f.uuid});

test('normalization trims text, validates kinds, dates, confidence and refs before anything is read',()=>{
 const n=normalizeEvidenceRequest({records:[
  {kind:'experience',ref:'acme',organization:'  Example   Corp ',title:'Data Analyst',start_date:'2021-04',alternate_titles:['Analyst','analyst ','BI Analyst']},
  {kind:'claim',statement:'Built the weekly sales dashboard.',experience_ref:'acme',confidence:'verified',resume_safe:true,skills:['SQL',{name:'sql'},{name:'Tableau',evidence_strength:'strong'}]}
 ],source:{name:'resume:resume-2024.pdf',source_type:'resume'}});
 assert.deepEqual(n.records[0].values,{organization:'Example Corp',title:'Data Analyst',alternate_titles:['Analyst','BI Analyst'],start_date:'2021-04'});
 assert.deepEqual(n.records[1].links,{experience:{ref:'acme'}});
 assert.deepEqual(n.records[1].skills.map(s=>[s.name,s.evidence_strength]),[['SQL','direct'],['Tableau','strong']]);
 const bad=(records,re)=>assert.throws(()=>normalizeEvidenceRequest({records}),re);
 bad([],/invalid_records/);
 bad([{kind:'hobby',name:'x'}],/invalid_evidence_kind/);
 bad([{kind:'experience',organization:'Example Corp'}],/evidence_field_required/);
 bad([{kind:'experience',organization:'Example Corp',title:'Analyst',start_date:'April 2021'}],/invalid_evidence_date/);
 bad([{kind:'skill',name:'SQL',confidence:'certain'}],/invalid_evidence_confidence/);
 bad([{kind:'skill',name:'SQL',person_id:'blair'}],/unknown_evidence_field/);
 bad([{kind:'claim',statement:'x',experience_ref:'later'},{kind:'experience',ref:'later',organization:'A',title:'B'}],/evidence_ref_not_found/);
 bad([{kind:'claim',statement:'x',experience_id:'exp-1',experience_ref:'a'}],/evidence_link_ambiguous/);
 bad([{kind:'metric',name:'Tickets closed'}],/evidence_field_required/);
 bad([{kind:'skill',id:'not a number',name:'SQL'}],/invalid_evidence_id/);
 bad([{kind:'claim',id:'claim-1'}],/evidence_update_empty/);
});

test('oversize input is refused before any write',()=>{
 const bad=(a,re)=>assert.throws(()=>normalizeEvidenceRequest(a),re);
 bad({records:Array.from({length:EVIDENCE_LIMITS.records+1},(_,i)=>({kind:'skill',name:`Skill ${i}`}))},/invalid_records/);
 bad({records:[{kind:'claim',statement:'x'.repeat(EVIDENCE_LIMITS.statement+1)}]},/evidence_field_too_long/);
 bad({records:[{kind:'experience',organization:'A',title:'B',summary:'x'.repeat(EVIDENCE_LIMITS.text+1)}]},/evidence_field_too_long/);
 bad({records:[{kind:'project',name:'P',categories:Array.from({length:31},(_,i)=>`c${i}`)}]},/invalid_evidence_list/);
 const big=Array.from({length:20},(_,i)=>({kind:'interview_story',title:`Story ${i}`,situation:'x'.repeat(3500)}));
 assert.throws(()=>normalizeEvidenceRequest({records:big}),e=>e.message==='career_evidence_too_large'&&e.status===413);
});

test('duplicate keys ignore case, spacing and trailing punctuation; compat fields may be missing on one side',()=>{
 assert.equal(evidenceKey(' Built  the Dashboard. '),evidenceKey('built the dashboard'));
 assert.deepEqual(mergeList(['SQL','Python'],['sql','Go']),['SQL','Python','Go']);
 const exp=[{id:'exp-1',organization:'Example Corp',title:'Data Analyst',start_date:'2021-04'},{id:'exp-2',organization:'Example Corp',title:'Data Analyst',start_date:'2016'}];
 assert.deepEqual(findDuplicates('experience',{organization:'example corp',title:'DATA ANALYST'},exp).map(r=>r.id),['exp-1','exp-2']);
 assert.deepEqual(findDuplicates('experience',{organization:'Example Corp',title:'Data Analyst',start_date:'2016'},exp).map(r=>r.id),['exp-2']);
 assert.deepEqual(findDuplicates('experience',{organization:'Example Corp',title:'Senior Data Analyst'},exp),[]);
 const skills=[{id:'7',name:'PostgreSQL',aliases:['Postgres']}];
 assert.deepEqual(findDuplicates('skill',{name:'postgres'},skills).map(r=>r.id),['7']);
 assert.deepEqual(findDuplicates('skill',{name:'PG',aliases:['PostgreSQL']},skills).map(r=>r.id),['7']);
 const metrics=[{id:'1',name:'Report time saved',timeframe:'2022',experience_id:'exp-1',claim_id:null,project_id:null}];
 assert.equal(findDuplicates('metric',{name:'report time saved',experience_id:'exp-2'},metrics).length,0,'same metric name on another role is a different fact');
 assert.equal(findDuplicates('metric',{name:'report time saved',experience_id:'exp-1'},metrics).length,1);
});

test('merge planning fills gaps, merges lists and keeps the stored spelling of the matched key',()=>{
 const row={id:'exp-1',organization:'Example Corp',title:'Data Analyst',alternate_titles:['Analyst'],start_date:null,summary:'Old',confidence:'supported'};
 const p=planEvidenceUpdate('experience',row,{organization:'EXAMPLE CORP',title:'data analyst',alternate_titles:['analyst','BI Analyst'],start_date:'2021-04',summary:'Old'});
 assert.deepEqual(p.patch,{alternate_titles:['Analyst','BI Analyst'],start_date:'2021-04'});
 assert.deepEqual(p.changed,['alternate_titles','start_date']);
 assert.deepEqual(planEvidenceUpdate('experience',row,{title:'Senior Data Analyst'},{explicit:true}).patch,{title:'Senior Data Analyst'},'an explicit id corrects the key fields too');
 assert.deepEqual(planEvidenceUpdate('metric',{id:'1',name:'Revenue',value_numeric:'12.50'},{name:'Revenue',value_numeric:12.5}).changed,[],'numeric strings from the database compare as numbers');
 assert.deepEqual(newEvidenceRow('claim',{statement:'x'}),{statement:'x',resume_safe:false});
 assert.deepEqual(newEvidenceRow('skill',{name:'Machine  Learning',aliases:['ML']}),{canonical_name:'Machine  Learning',normalized_name:'machine learning'});
 assert.equal(Object.keys(EVIDENCE_KINDS).length,9);
});

test('owner write creates linked evidence, change_log rows and provenance in one pass',async()=>{
 const f=fakeDb();
 const r=await save(f,[
  {kind:'education',institution:'Example University',degree:'BSc',field:'Statistics',end_date:'2015'},
  {kind:'experience',ref:'acme',organization:'Example Corp',title:'Data Analyst',start_date:'2021-04',is_current:true},
  {kind:'claim',ref:'dash',statement:'Built the weekly sales dashboard used by 40 managers.',experience_ref:'acme',confidence:'verified',resume_safe:true,skills:['SQL','Tableau']},
  {kind:'metric',name:'Managers using the dashboard',value_numeric:40,unit:'people',claim_ref:'dash',experience_ref:'acme'},
  {kind:'interview_story',title:'Dashboard rollout',actions:['Interviewed managers','Shipped v1 in two weeks'],keywords:['stakeholders']},
  {kind:'fact_issue',topic:'Example Corp end date',detail:'Is the role still current?'}
 ],{source:{name:'resume:resume-2024.pdf',source_type:'resume'}});
 assert.deepEqual(r.counts,{created:8,updated:0,unchanged:0},'six records plus two skills created for the claim');
 const exp=f.db.experience[0],claim=f.db.claim[0];
 assert.equal(exp.id,'exp-00000000-0000-4000-8000-000000000002');
 assert.equal(exp.person_id,'alex');
 assert.deepEqual(exp.raw_data,{saved_by:'save_career_evidence',request_id:'r-1',source_id:f.db.source[0].id,source_name:'resume:resume-2024.pdf'});
 assert.equal(claim.experience_id,exp.id);
 assert.equal(claim.source_note,'resume:resume-2024.pdf','claims cite the source by default');
 assert.equal(f.db.metric[0].claim_id,claim.id);
 assert.deepEqual(f.db.skill.map(s=>[s.canonical_name,s.normalized_name]),[['SQL','sql'],['Tableau','tableau']]);
 assert.deepEqual(f.db.claim_skill.map(x=>[x.claim_id,x.evidence_strength]),[[claim.id,'direct'],[claim.id,'direct']]);
 assert.equal(f.db.fact_issue[0].status,'open');
 assert.equal(f.db.change_log.length,8);
 assert.ok(f.db.change_log.every(x=>x.person_id==='alex'&&x.source_context==='save_career_evidence r-1 (source: resume:resume-2024.pdf)'));
 assert.ok(f.queries.filter(x=>/^select/.test(x.q)).every(x=>x.values[0]==='alex'),'every read is scoped to the authorized person');
});

test('a repeated record merges into the existing row instead of duplicating it',async()=>{
 const f=fakeDb();
 await save(f,[{kind:'experience',organization:'Example Corp',title:'Data Analyst',alternate_titles:['Analyst']},{kind:'skill',name:'PostgreSQL',aliases:['Postgres']},
  {kind:'claim',statement:'Automated the monthly close report.',confidence:'supported'}]);
 const r=await save(f,[
  {kind:'experience',organization:'example corp',title:'Data Analyst',start_date:'2021-04',alternate_titles:['analyst','BI Analyst']},
  {kind:'skill',name:'postgres',category:'database'},
  {kind:'claim',statement:'automated the monthly close report',resume_safe:true,skills:[{name:'Postgres',evidence_strength:'strong'}]},
  {kind:'experience',organization:'Example Corp',title:'Data Analyst'}
 ],{request_id:'r-2'});
 assert.deepEqual(r.records.map(x=>[x.kind,x.action]),[['experience','updated'],['skill','updated'],['claim','updated'],['experience','unchanged']]);
 assert.deepEqual(r.records[0].changed_fields,['alternate_titles','start_date']);
 assert.deepEqual([f.db.experience.length,f.db.skill.length,f.db.claim.length],[1,1,1]);
 assert.deepEqual(f.db.experience[0].alternate_titles,['Analyst','BI Analyst']);
 assert.equal(f.db.experience[0].organization,'Example Corp','the stored spelling of the matched key is kept');
 assert.equal(f.db.skill[0].category,'database');
 assert.equal(f.db.claim[0].resume_safe,true);
 assert.deepEqual(f.db.claim_skill.map(x=>[String(x.skill_id),x.evidence_strength]),[[f.db.skill[0].id,'strong']],'the claim links the existing skill found by alias');
 assert.deepEqual(r.records[2].changed_fields,['resume_safe','skills']);
 assert.deepEqual(r.counts,{created:0,updated:3,unchanged:1});
 const again=await save(f,[{kind:'claim',statement:'Automated the monthly close report',skills:['PostgreSQL']}],{request_id:'r-3'});
 assert.deepEqual(again.records[0].action,'unchanged','an existing skill link is not a change');
 const more=await save(f,[{kind:'claim',statement:'Automated the monthly close report',skills:['Excel']}],{request_id:'r-4'});
 assert.deepEqual([more.records.map(x=>[x.kind,x.action]),more.records[1].changed_fields],[[['skill','created'],['claim','updated']],['skills']]);
 assert.deepEqual(f.db.change_log.filter(x=>x.change_type==='evidence_updated').map(x=>x.entity_type),['experience','skill','claim','claim']);
});

test('another person\'s ids are refused and nothing of theirs is read or changed',async()=>{
 const seed={experience:[{id:'exp-b',person_id:'blair',organization:'Example Labs',title:'Engineer',alternate_titles:[]}],
  claim:[{id:'claim-b',person_id:'blair',statement:'Shipped the search service.',resume_safe:true,confidence:'supported'}]};
 for(const records of [[{kind:'experience',id:'exp-b',title:'Manager'}],[{kind:'claim',statement:'Mine.',experience_id:'exp-b'}],[{kind:'metric',name:'Uptime',value_text:'99.9%',claim_id:'claim-b'}]]){
  const f=fakeDb(seed);
  await assert.rejects(save(f,records),e=>e.message==='evidence_not_found_for_person'&&e.status===404);
  assert.deepEqual(f.db.experience,seed.experience);assert.equal(f.db.claim.length,1);assert.equal(f.db.change_log.length,0);
 }
 const f=fakeDb(seed);
 const r=await save(f,[{kind:'experience',organization:'Example Labs',title:'Engineer'}]);
 assert.equal(r.records[0].action,'created','the same fact for another person is not a duplicate');
 assert.equal(f.db.experience.find(x=>x.id===r.records[0].id).person_id,'alex');
});

test('résumé-safe needs verified or supported confidence',async()=>{
 const f=fakeDb();
 await assert.rejects(save(f,[{kind:'claim',statement:'Probably cut costs by about 10%.',confidence:'estimated',resume_safe:true}]),/resume_safe_requires_support/);
 await save(f,[{kind:'claim',statement:'Cut costs by 10%.',confidence:'supported',resume_safe:true}]);
 await assert.rejects(save(f,[{kind:'claim',statement:'cut costs by 10%',confidence:'uncertain'}],{request_id:'r-3'}),/resume_safe_requires_support/,'downgrading a résumé-safe claim must also clear resume_safe');
 const ok=await save(f,[{kind:'claim',statement:'cut costs by 10%',confidence:'uncertain',resume_safe:false}],{request_id:'r-4'});
 assert.deepEqual(ok.records[0].changed_fields,['confidence','resume_safe']);
});

test('an explicit id corrects the person\'s own row',async()=>{
 const f=fakeDb({experience:[{id:'exp-a',person_id:'alex',organization:'Example Corp',title:'Analyst',alternate_titles:[]}]});
 const r=await save(f,[{kind:'experience',id:'exp-a',title:'Senior Analyst'}]);
 assert.deepEqual(r.records[0],{index:0,kind:'experience',id:'exp-a',action:'updated',changed_fields:['title']});
 assert.equal(f.db.experience[0].title,'Senior Analyst');
 assert.ok(f.db.experience[0].updated_at instanceof Date);
 assert.match(f.db.change_log[0].summary,/^Updated experience Senior Analyst at Example Corp: title$/);
});

test('an older claim with a legacy confidence value can still be linked; changing its safety is checked',async()=>{
 const f=fakeDb({claim:[{id:'claim-a',person_id:'alex',statement:'Led the migration.',confidence:'high',resume_safe:true}]});
 const r=await save(f,[{kind:'claim',statement:'led the migration',skills:['Kubernetes']}]);
 assert.deepEqual(r.records.map(x=>[x.kind,x.action]),[['skill','created'],['claim','updated']]);
 await assert.rejects(save(f,[{kind:'claim',id:'claim-a',confidence:'estimated'}],{request_id:'r-2'}),/resume_safe_requires_support/);
});
