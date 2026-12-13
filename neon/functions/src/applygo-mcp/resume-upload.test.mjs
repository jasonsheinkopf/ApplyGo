import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBaseResume,registerBaseResume,readBaseResumes,attachUploadLink,presignUrl,baseResumeFileName,baseResumeKey,storageConfig,BASE_RESUME_LIMITS,RESUME_UPLOAD_SECONDS} from './resume-upload.mjs';
import {presignGet} from '../applygo-dashboard-api/resume-link.mjs';

const base={person_id:'alex',request_id:'res-1',file_name:'Résumé 2024 (final).pdf',content_type:'application/pdf'};
const env={AWS_ENDPOINT_URL_S3:'https://storage.example',AWS_REGION:'r1',AWS_ACCESS_KEY_ID:'k',AWS_SECRET_ACCESS_KEY:'s'};
const NOW=new Date('2026-12-12T00:00:00Z');

function fakeSql(seed=[]){
 const source=seed.map(r=>({...r})),log=[];let serial=500;
 const tx=(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  if(q.startsWith('select id::text as id,name,locator,raw_data from career.source where person_id=?'))return source.filter(r=>r.person_id===values[0]&&r.source_type==='resume').map(r=>({...r}));
  if(q.startsWith('select id::text as id,name,raw_data from career.source where person_id=?'))return source.filter(r=>r.person_id===values[0]&&r.source_type==='resume').map(r=>({...r}));
  if(q.startsWith('insert into career.source(person_id,name,source_type,locator,raw_data)')){
   const [person_id,name,locator,raw]=values,row={id:String(serial++),person_id,name,source_type:'resume',locator,raw_data:raw.json};source.push(row);return [{...row}];
  }
  if(q.startsWith('update career.source set raw_data=? where id=? and person_id=?')){
   const row=source.find(r=>r.id===values[1]&&r.person_id===values[2]);assert.ok(row,'updates only the person\'s own source');row.raw_data=values[0].json;return [{...row}];
  }
  if(q.startsWith('insert into career.change_log')){log.push(values);return [];}
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>({json:x});
 return {tx,source,log};
}

test('file names become safe keys under the person\'s own prefix',()=>{
 assert.equal(baseResumeFileName('Résumé 2024 (final).pdf','application/pdf'),'Resume-2024-final.pdf');
 assert.equal(baseResumeFileName('cv.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'),'cv.docx');
 assert.equal(baseResumeFileName('../../etc/passwd','text/plain'),'etc-passwd.txt');
 assert.equal(baseResumeFileName('***','application/pdf'),'');
 assert.equal(baseResumeKey('alex','cv.pdf'),'alex/base-resumes/cv.pdf');
 assert.equal(baseResumeKey('../blair','cv.pdf'),null);
 const n=normalizeBaseResume({...base,sha256:'A'.repeat(64),as_of:'2024-03',byte_size:120000,label:' Latest  résumé ',text:'  Alex Example\nData Analyst  '});
 assert.deepEqual([n.key,n.sha256,n.label,n.text,n.upload],['alex/base-resumes/Resume-2024-final.pdf','a'.repeat(64),'Latest résumé','Alex Example\nData Analyst',true]);
});

test('invalid and oversize registrations are refused',()=>{
 const bad=(a,re)=>assert.throws(()=>normalizeBaseResume({...base,...a}),re);
 bad({content_type:'image/png'},/invalid_resume_content_type/);
 bad({file_name:'!!!'},/invalid_resume_file_name/);
 bad({sha256:'xyz'},/invalid_resume_sha256/);
 bad({as_of:'March 2024'},/invalid_resume_as_of/);
 assert.throws(()=>normalizeBaseResume({...base,byte_size:BASE_RESUME_LIMITS.bytes+1}),e=>e.message==='resume_file_too_large'&&e.status===413);
 assert.throws(()=>normalizeBaseResume({...base,text:'x'.repeat(BASE_RESUME_LIMITS.text+1)}),e=>e.message==='resume_text_too_large'&&e.status===413);
});

test('registration creates one source row, and the same name or the same file updates it instead of duplicating',async()=>{
 const f=fakeSql();
 const first=await registerBaseResume(f.tx,{...base,sha256:'b'.repeat(64),text:'Data Analyst at Example Corp'});
 assert.equal(first.action,'created');
 assert.deepEqual([first.source.source_name,first.source.key,first.source.text_chars],['resume:Resume-2024-final.pdf','alex/base-resumes/Resume-2024-final.pdf',28]);
 assert.equal(f.source[0].locator,'alex/base-resumes/Resume-2024-final.pdf');
 const again=await registerBaseResume(f.tx,{...base,request_id:'res-2',label:'Latest'});
 assert.equal(again.action,'updated');
 assert.equal(f.source[0].raw_data.text,'Data Analyst at Example Corp','a later registration never erases the text');
 assert.equal(f.source[0].raw_data.label,'Latest');
 const copy=await registerBaseResume(f.tx,{...base,request_id:'res-3',file_name:'copy.pdf',sha256:'B'.repeat(64)});
 assert.deepEqual([copy.action,copy.duplicate_of,copy.source.key],['duplicate',f.source[0].id,'alex/base-resumes/Resume-2024-final.pdf']);
 assert.equal(f.source.length,1);
 assert.equal(f.log.length,3);
 assert.ok(f.log.every(v=>v[0]==='alex'));
 const other=fakeSql([{id:'9',person_id:'blair',name:'resume:Resume-2024-final.pdf',source_type:'resume',raw_data:{sha256:'b'.repeat(64)}}]);
 assert.equal((await registerBaseResume(other.tx,{...base,sha256:'b'.repeat(64)})).action,'created','another person\'s résumé is never matched');
 const list=await readBaseResumes(f.tx,{person_id:'alex'});
 assert.equal(list.rows.length,1);assert.equal(list.rows[0].text,undefined);
 assert.equal((await readBaseResumes(f.tx,{person_id:'alex',include_text:true})).rows[0].text,'Data Analyst at Example Corp');
});

test('the upload link is a presigned PUT for the person\'s key, signed only when storage is configured',async()=>{
 const f=fakeSql();
 const result=await registerBaseResume(f.tx,base);
 const none=await attachUploadLink(result,()=>undefined,NOW);
 assert.deepEqual(none.upload.available,false);assert.equal(none.upload.reason,'resume_storage_unavailable');
 const signed=await attachUploadLink(result,k=>env[k],NOW);
 assert.equal(signed.upload.method,'PUT');
 assert.ok(signed.upload.url.startsWith('https://storage.example/applygo-resumes/alex/base-resumes/Resume-2024-final.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&'));
 assert.match(signed.upload.url,new RegExp(`X-Amz-Expires=${RESUME_UPLOAD_SECONDS}&`));
 assert.equal(signed.upload.expires_at,new Date(NOW.getTime()+RESUME_UPLOAD_SECONDS*1000).toISOString());
 assert.deepEqual(signed.upload.headers,{'Content-Type':'application/pdf'});
 assert.equal((await attachUploadLink({...result,upload_requested:false},k=>env[k],NOW)).upload,undefined,'upload=false signs nothing');
 const foreign={...result,source:{...result.source,key:'blair/base-resumes/x.pdf'}};
 assert.equal((await attachUploadLink(foreign,k=>env[k],NOW)).upload.available,false,'never signs outside the person\'s prefix');
 assert.equal(storageConfig(k=>({...env,AWS_REGION:''})[k]),null);
});

test('signing matches the dashboard resume link signer and the AWS SigV4 reference example',async()=>{
 const args={endpoint:'https://storage.example',region:'r1',accessKeyId:'k',secretAccessKey:'s',bucket:'applygo-resumes',key:'alex/0b6f1d6e/Resume.pdf',expires:900,now:NOW};
 assert.equal(await presignUrl({...args,method:'GET'}),await presignGet(args));
 assert.notEqual(await presignUrl({...args,method:'PUT'}),await presignGet(args),'the method is part of the signature');
 const ref=await presignUrl({method:'GET',endpoint:'https://examplebucket.s3.amazonaws.com',region:'us-east-1',accessKeyId:'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',bucket:'',key:'test.txt',expires:86400,now:new Date('2013-05-24T00:00:00Z')});
 assert.ok(ref.endsWith('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'));
 await assert.rejects(presignUrl({...args,method:'DELETE'}),/unsupported_presign_method/);
});
