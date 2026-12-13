// On-demand resume PDF links (dashboard action resume_pdf): SigV4 signing and the stored-key guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import {presignGet,storageConfig,storedResume} from '../../neon/functions/src/applygo-dashboard-api/resume-link.mjs';

test('presigned GET matches the AWS SigV4 reference example',async()=>{
 const url=await presignGet({endpoint:'https://examplebucket.s3.amazonaws.com',region:'us-east-1',accessKeyId:'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',bucket:'',key:'test.txt',expires:86400,now:new Date('2013-05-24T00:00:00Z')});
 assert.equal(url.split('X-Amz-Signature=')[1],'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
 assert.ok(url.startsWith('https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&'));
});

test('path-style links name the bucket and keep the key path',async()=>{
 const url=await presignGet({endpoint:'https://storage.example',region:'r1',accessKeyId:'k',secretAccessKey:'s',bucket:'applygo-resumes',key:'p1/0b6f1d6e/Resume.pdf',now:new Date('2026-10-19T00:00:00Z')});
 assert.ok(url.startsWith('https://storage.example/applygo-resumes/p1/0b6f1d6e/Resume.pdf?'));
 assert.match(url,/X-Amz-Expires=900&/);
});

test('storage config needs all four injected variables',()=>{
 const env={AWS_ENDPOINT_URL_S3:'https://s.example',AWS_REGION:'r',AWS_ACCESS_KEY_ID:'k',AWS_SECRET_ACCESS_KEY:'s'};
 assert.deepEqual(storageConfig(n=>env[n]),{endpoint:'https://s.example',region:'r',accessKeyId:'k',secretAccessKey:'s'});
 assert.equal(storageConfig(n=>n==='AWS_REGION'?undefined:env[n]),null);
});

test('only a key under the person\'s own prefix is signed',async()=>{
 const sqlFor=row=>async()=>row?[row]:[];
 assert.deepEqual(await storedResume(sqlFor({key:'p1/j1/Resume.pdf',bucket:null}),'h','p1','j1'),{key:'p1/j1/Resume.pdf',bucket:'applygo-resumes'});
 assert.deepEqual(await storedResume(sqlFor(null),'h','p1','j1'),{error:'job_not_found'},'unknown job or device without a grant');
 assert.deepEqual(await storedResume(sqlFor({key:''}),'h','p1','j1'),{error:'resume_pdf_not_stored'});
 for(const key of ['p2/j1/Resume.pdf','p1/../p2/x.pdf','/p1/x.pdf','p1/x y.pdf'])
  assert.deepEqual(await storedResume(sqlFor({key}),'h','p1','j1'),{error:'resume_pdf_not_stored'},key);
 assert.deepEqual(await storedResume(sqlFor({key:'p1/j1/Resume.pdf',bucket:'Bad_Bucket'}),'h','p1','j1'),{error:'resume_pdf_not_stored'});
});
