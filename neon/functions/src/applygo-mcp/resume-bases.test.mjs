import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeSaveResumeBase,normalizeBaseContent,normalizeHeadlineRule,normalizeSaveTailoring,normalizeResumeBasesRead,masterDocId,contactParts,routingKeys,
 allowedResumeKeys,assertResumeKey,saveResumeBase,readResumeBases,saveResumeTailoring,readResumeTailoring,RESUME_SECTION_TITLES,RESUME_SECTION_KINDS} from './resume-bases.mjs';
import {TITLE_IDS} from '../../../../apply/resume/masters.mjs';

// Fictional people and documents only.
const JOB='00000000-0000-4000-8000-0000000000a1',DOC='fixtureDoc0123456789';
const content=(headline='Data Engineer')=>({headline,sections:[
 {title:'HIGHLIGHTS',kind:'labeled',items:[['Pipelines','Built nightly fixture pipelines.']]},
 {title:'Experience',kind:'roles',items:[['Engineer | Example Co','Mar 2021 - Present',['Shipped a fixture.']]]}]});

// A small in-memory stand-in for the tables the module touches. It answers the statements resume-bases.mjs
// sends, so the module can be tested without a database (scripts/verify/verify-pipeline.mjs runs it on PostgreSQL).
function fakeSql({missing=false,routing=null}={}){
 const bases=new Map(),versions=[],log=[],jobs=new Map([[JOB,{person_id:'alex',snapshot:{_resume_pdf_url:'https://old.example/x'}}]]);let serial=0,clock=0;
 const person={full_name:'Alex Example',email:'alex@example.test',links:{github:'https://github.com/example-alex',linkedin:'https://www.linkedin.com/in/example-alex/'}};
 const q=(strings,...values)=>{
  const s=strings.join('?').replace(/\s+/g,' ').trim();
  if(missing&&s.includes('career.resume_'))throw Object.assign(new Error('relation does not exist'),{code:'42P01'});
  if(s.startsWith('select base_key from career.resume_base where person_id=? and active'))return [...bases.values()].filter(b=>b.person_id===values[0]&&b.active).map(b=>({base_key:b.base_key})).sort((a,b)=>a.base_key<b.base_key?-1:1);
  if(s.includes("ranking_policy->'resume_routing'"))return [{routing}];
  if(s.startsWith('select base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active from career.resume_base where person_id=? and base_key=? for update')){const b=bases.get(`${values[0]}/${values[1]}`);return b?[{...b}]:[];}
  if(s.startsWith('insert into career.resume_base')){
   const [person_id,base_key,label,master_doc_id,master_doc_revision,c,headline_rule,active,synced_at]=values;
   const b={person_id,base_key,label,master_doc_id,master_doc_revision,content:c.json,headline_rule:headline_rule?.json??null,version:1,active,synced_at,updated_at:++clock};
   bases.set(`${person_id}/${base_key}`,b);return [{...b}];
  }
  if(s.startsWith('update career.resume_base set')){
   const [label,master_doc_id,master_doc_revision,c,headline_rule,active,version,sync,person_id,base_key]=values,b=bases.get(`${person_id}/${base_key}`);
   Object.assign(b,{label,master_doc_id,master_doc_revision,content:c.json,headline_rule:headline_rule?.json??null,active,version,synced_at:sync?'now':b.synced_at,updated_at:++clock});return [{...b}];
  }
  if(s.startsWith('select base_key,label,master_doc_id,master_doc_revision,content,headline_rule,version,active,synced_at,updated_at from career.resume_base'))
   return [...bases.values()].filter(b=>b.person_id===values[0]&&(values[1]||b.active)&&(values[2]==null||b.base_key===values[3])).map(b=>({...b}));
  if(s.startsWith('select full_name,email,phone,location,links from career.person'))return values[0]==='alex'?[person]:[];
  if(s.startsWith('insert into career.change_log'))return log.push(values),[];
  if(s.startsWith('select id::text as id from career.job_posting where id=?::uuid and person_id=? for update'))return jobs.get(values[0])?.person_id===values[1]?[{id:values[0]}]:[];
  if(s.startsWith('select base_key,version,active,master_doc_revision from career.resume_base')||s.startsWith('select version,active,master_doc_revision from career.resume_base')){const b=bases.get(`${values[0]}/${values[1]}`);return b?[{...b}]:[];}
  if(s.includes('from career.resume_version where person_id=? and job_id=?::uuid and tailoring is not null'))return versions.filter(v=>v.person_id===values[0]&&v.job_id===values[1]).slice(-1).map(v=>({...v}));
  if(s.startsWith('insert into career.resume_version')){
   const [person_id,job_id,version_name,base_key,base_version,master_doc_revision,t,status,pdf_bucket,pdf_key,pdf_sha256,built_at]=values;
   const v={id:`00000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`,person_id,job_id,version_name,base_key,base_version,master_doc_revision,tailoring:t.json,status,pdf_bucket,pdf_key,pdf_sha256,built_at,created_at:++clock};
   versions.push(v);return [{...v}];
  }
  if(s.startsWith("update career.resume_version set status='built'")){
   const [base_version,master_doc_revision,pdf_bucket,pdf_key,pdf_sha256,id]=values,v=versions.find(x=>x.id===id);
   Object.assign(v,{status:'built',base_version,master_doc_revision,pdf_bucket,pdf_key,pdf_sha256,built_at:'2026-12-13T00:00:00Z'});return [{...v}];
  }
  if(s.startsWith('update career.job_posting set description_snapshot')){
   const j=jobs.get(values[1]);const next={...j.snapshot};delete next._resume_pdf_url;delete next._resume_pdf_expires_at;j.snapshot={...next,...values[0].json};return [];
  }
  throw new Error('unexpected query '+s);
 };
 q.json=x=>({json:x});
 return {q,bases,versions,log,jobs};
}

test('the section titles and kinds are the builder\'s own',()=>{
 assert.deepEqual([...RESUME_SECTION_TITLES].sort(),Object.keys(TITLE_IDS).sort());
 const masters=readFileSync(new URL('../../../../apply/resume/masters.mjs',import.meta.url),'utf8');
 assert.match(masters,new RegExp(`KINDS=new Set\\(\\[${RESUME_SECTION_KINDS.map(k=>`'${k}'`).join(',')}\\]\\)`));
});

test('inputs are bounded: keys, Doc ids, content shape, headline rules and PDFs',()=>{
 assert.equal(masterDocId(`https://docs.google.com/document/d/${DOC}/edit?tab=t.0`),DOC);
 assert.equal(masterDocId(DOC),DOC);
 assert.equal(masterDocId('https://evil.example/document/d/'+DOC),null);
 assert.throws(()=>normalizeSaveResumeBase({base_key:'Engineering',content:content()}),/invalid_resume_base_key/);
 assert.throws(()=>normalizeSaveResumeBase({base_key:'eng'}),/resume_base_update_empty/);
 assert.throws(()=>normalizeSaveResumeBase({base_key:'eng',master_doc_id:'not a doc'}),/invalid_master_doc_id/);
 assert.throws(()=>normalizeSaveResumeBase({base_key:'eng',master_doc_revision:'two words'}),/invalid_master_doc_revision/);
 assert.equal(normalizeBaseContent(content()).sections[1].title,'EXPERIENCE');
 assert.throws(()=>normalizeBaseContent({...content(),sections:[{title:'AWARDS',kind:'plain',items:['x']}]}),e=>e.message==='invalid_resume_base_section'&&e.details.allowed.includes('EDUCATION'));
 assert.throws(()=>normalizeBaseContent({...content(),contact:'x'}),/invalid_resume_base_content/);
 assert.throws(()=>normalizeBaseContent({...content(),sections:[{title:'SKILLS',kind:'labeled',items:[['x','y'.repeat(95000)]]}]}),e=>e.message==='resume_base_too_large'&&e.status===413);
 assert.deepEqual(normalizeHeadlineRule({title:' Data  Engineer ',focus:{platform:'Platform',teaching:{phrase:'& Trainer',match:['teach','train(ing|er)\\b']},default:'Pipelines'}}),
  {title:'Data Engineer',focus:{platform:'Platform',teaching:{phrase:'& Trainer',match:['teach','train(ing|er)\\b']},default:'Pipelines'}});
 assert.throws(()=>normalizeHeadlineRule({title:'X',focus:{a:{phrase:'A',match:['(']}}}),/invalid_headline_rule/);
 assert.throws(()=>normalizeHeadlineRule({title:'X',focus:{default:{phrase:'A',match:['a']}}}),/invalid_headline_rule/);
 assert.throws(()=>normalizeHeadlineRule({focus:{}}),/invalid_headline_rule/);
 assert.equal(normalizeHeadlineRule(null),null);
 const t={person_id:'alex',job_id:JOB,base_key:'eng'};
 assert.throws(()=>normalizeSaveTailoring(t),/resume_tailoring_required/);
 assert.throws(()=>normalizeSaveTailoring({...t,tailoring:{lead:['only one']}}),/invalid_resume_tailoring/);
 assert.throws(()=>normalizeSaveTailoring({...t,tailoring:{content:{schema:'applygo.resume.content/v1'},headline:'x'}}),/invalid_resume_tailoring/);
 assert.throws(()=>normalizeSaveTailoring({...t,pdf:{key:`blair/${JOB}/Resume.pdf`,sha256:'a'.repeat(64),base_version:1}}),e=>e.details.field==='pdf.key');
 assert.throws(()=>normalizeSaveTailoring({...t,pdf:{key:`alex/../x.pdf`,sha256:'a'.repeat(64),base_version:1}}),e=>e.details.field==='pdf.key');
 assert.throws(()=>normalizeSaveTailoring({...t,pdf:{key:`alex/${JOB}/Resume.pdf`,sha256:'xyz',base_version:1}}),e=>e.details.field==='pdf.sha256');
 assert.throws(()=>normalizeSaveTailoring({...t,pdf:{key:`alex/${JOB}/Resume.pdf`,sha256:'a'.repeat(64)}}),e=>e.details.field==='pdf.base_version');
 assert.equal(normalizeSaveTailoring({...t,pdf:{key:`alex/${JOB}/Resume.pdf`,sha256:'A'.repeat(64),base_version:2}}).pdf.bucket,'applygo-resumes');
 assert.deepEqual(normalizeResumeBasesRead({base_key:'eng'}),{base_key:'eng',include_content:true,include_inactive:false});
});

test('contact parts come from the profile; routing keys from any documented resume_routing shape',()=>{
 assert.deepEqual(contactParts({email:'alex@example.test',links:{website:'https://example.test/',linkedin:'https://www.linkedin.com/in/example-alex/'}}),
  ['alex@example.test','linkedin.com/in/example-alex','example.test']);
 // Phone after the email and location last, as the old masters files wrote the line.
 assert.deepEqual(contactParts({email:'alex@example.test',phone:' +1 555 010 0199 ',location:'Springfield, ST',links:{github:'https://github.com/example-alex'}}),
  ['alex@example.test','+1 555 010 0199','github.com/example-alex','Springfield, ST']);
 assert.deepEqual(contactParts({phone:'',location:null}),[]);
 assert.deepEqual(contactParts(null),[]);
 assert.deepEqual(routingKeys({bases:['data','teaching']}),['data','teaching']);
 assert.deepEqual(routingKeys({default:'data',rules:[{when:'teaching is core',base:'teaching'}]}),['data','teaching']);
 assert.deepEqual(routingKeys({data:'default',teaching:'when teaching is core',notes:'x'}),['data','teaching']);
 assert.deepEqual(routingKeys(['data',{resume:'teaching'},'Bad Key']),['data','teaching']);
 assert.deepEqual(routingKeys(null),[]);
});

test('allowed recommendation keys: active bases, else resume_routing, else any well-formed key',async()=>{
 const none=fakeSql();
 assert.deepEqual(await allowedResumeKeys(none.q,'alex'),{source:'none',keys:[]});
 await assertResumeKey(none.q,'alex','anything');
 const routed=fakeSql({missing:true,routing:{default:'data'}});
 assert.deepEqual(await allowedResumeKeys(routed.q,'alex'),{source:'resume_routing',keys:['data']},'a database without migration 035 falls back to routing');
 const f=fakeSql({routing:{default:'data'}});
 await saveResumeBase(f.q,{person_id:'alex',request_id:'r1',base_key:'teaching',content:content('Trainer')});
 assert.deepEqual(await allowedResumeKeys(f.q,'alex'),{source:'resume_base',keys:['teaching']});
 await assert.rejects(assertResumeKey(f.q,'alex','data'),e=>e.message==='invalid_recommended_resume'&&e.details.allowed.join()==='teaching');
});

test('save_resume_base creates, bumps the version on a re-sync, ignores repeats and logs each change',async()=>{
 const f=fakeSql();
 const a={person_id:'alex',base_key:'data',label:'Data',master_doc_id:`https://docs.google.com/document/d/${DOC}/edit`,master_doc_revision:'rev-1',content:content()};
 await assert.rejects(saveResumeBase(f.q,{person_id:'alex',request_id:'r0',base_key:'data',label:'Data'}),/resume_base_content_required/);
 const c=await saveResumeBase(f.q,{...a,request_id:'r1'});
 assert.deepEqual([c.action,c.base.version,c.base.master_doc_id,c.base.master_doc_url],['created',1,DOC,`https://docs.google.com/document/d/${DOC}/edit`]);
 assert.equal((await saveResumeBase(f.q,{...a,request_id:'r2'})).action,'unchanged');
 const label=await saveResumeBase(f.q,{person_id:'alex',request_id:'r3',base_key:'data',label:'Data roles'});
 assert.deepEqual([label.action,label.version_bumped,label.base.version],['updated',false,1],'a label alone does not change the base version');
 const sync=await saveResumeBase(f.q,{person_id:'alex',request_id:'r4',base_key:'data',master_doc_revision:'rev-2',content:content('Senior Data Engineer')});
 assert.deepEqual([sync.changed_fields,sync.base.version],[['master_doc_revision','content'],2]);
 assert.equal(f.log.length,3);
 const read=await readResumeBases(f.q,{person_id:'alex'});
 assert.deepEqual(read.contact.parts,['alex@example.test','linkedin.com/in/example-alex','github.com/example-alex']);
 assert.equal(read.bases[0].section_count,2);assert.ok(!('content' in read.bases[0]));
 assert.equal((await readResumeBases(f.q,{person_id:'alex',base_key:'data'})).bases[0].content.headline,'Senior Data Engineer');
 await assert.rejects(readResumeBases(f.q,{person_id:'alex',base_key:'teaching'}),e=>e.message==='resume_base_not_found'&&e.status===404);
 const empty=await readResumeBases(fakeSql({routing:{default:'data'}}).q,{person_id:'alex'});
 assert.deepEqual([empty.bases,empty.routing_keys],[[],['data']]);assert.match(empty.next_action,/save_resume_base/);
 await assert.rejects(readResumeBases(fakeSql({missing:true}).q,{person_id:'alex'}),e=>e.message==='resume_bases_unavailable'&&e.status===409);
});

test('save_resume_tailoring keeps versions, records the PDF with the base version it used, and refuses a stale build',async()=>{
 const f=fakeSql();
 await saveResumeBase(f.q,{person_id:'alex',request_id:'b1',base_key:'data',master_doc_revision:'rev-1',content:content()});
 const t={person_id:'alex',job_id:JOB,base_key:'data',tailoring:{headline:'Analytics Engineer',lead:['Fixtures','Built nightly fixture pipelines.'],keep_highlights:3}};
 await assert.rejects(saveResumeTailoring(f.q,{...t,request_id:'x',base_key:'teaching'}),/resume_base_not_found/);
 await assert.rejects(saveResumeTailoring(f.q,{...t,request_id:'x',job_id:'00000000-0000-4000-8000-0000000000ff'}),e=>e.message==='job_person_mismatch'&&e.status===403);
 assert.equal((await saveResumeTailoring(f.q,{...t,request_id:'t1'})).action,'created');
 assert.equal((await saveResumeTailoring(f.q,{...t,request_id:'t2'})).action,'unchanged');
 const pdf={key:`alex/${JOB}/Resume.pdf`,sha256:'a'.repeat(64),base_version:1};
 const built=await saveResumeTailoring(f.q,{person_id:'alex',job_id:JOB,base_key:'data',request_id:'t3',pdf});
 assert.deepEqual([built.action,built.tailoring.status,built.tailoring.base_version,built.tailoring.master_doc_revision],['pdf_recorded','built',1,'rev-1']);
 assert.equal(f.versions.length,1,'the PDF is recorded on the entry it was built from');
 const snap=f.jobs.get(JOB).snapshot;
 assert.deepEqual([snap._resume_pdf_key,snap._resume_pdf_bucket,snap._resume_base_key,snap._resume_base_version,snap._resume_version_id],[pdf.key,'applygo-resumes','data',1,built.tailoring.resume_version_id]);
 assert.equal('_resume_pdf_url' in snap,false,'an older fallback link is dropped');
 assert.equal((await saveResumeTailoring(f.q,{person_id:'alex',job_id:JOB,base_key:'data',request_id:'t4',pdf})).action,'unchanged');
 // The master Doc changed and was re-synced: the stored PDF is no longer current, and an old build is refused.
 await saveResumeBase(f.q,{person_id:'alex',request_id:'b2',base_key:'data',master_doc_revision:'rev-2',content:content('Senior Data Engineer')});
 const read=await readResumeTailoring(f.q,{person_id:'alex',job_id:JOB});
 assert.deepEqual([read.base.current_version,read.base.pdf_is_current,read.tailoring.pdf.key],[2,false,pdf.key]);
 await assert.rejects(saveResumeTailoring(f.q,{person_id:'alex',job_id:JOB,base_key:'data',request_id:'t5',pdf:{...pdf,sha256:'b'.repeat(64)}}),e=>e.message==='resume_base_changed'&&e.status===409&&e.details.current_version===2);
 const rebuilt=await saveResumeTailoring(f.q,{person_id:'alex',job_id:JOB,base_key:'data',request_id:'t6',pdf:{...pdf,sha256:'b'.repeat(64),base_version:2}});
 assert.deepEqual([rebuilt.action,rebuilt.tailoring.base_version,rebuilt.tailoring.master_doc_revision,rebuilt.tailoring.tailoring],['created_with_pdf',2,'rev-2',t.tailoring]);
 assert.equal(f.versions.length,2,'a new build of the same entry is a new version; the old one is kept');
 assert.equal((await readResumeTailoring(f.q,{person_id:'alex',job_id:JOB})).base.pdf_is_current,true);
 assert.equal((await readResumeTailoring(fakeSql().q,{person_id:'alex',job_id:JOB})).tailoring,null);
 await assert.rejects(readResumeTailoring(f.q,{person_id:'alex',job_id:'nope'}),/invalid_job_id/);
});
