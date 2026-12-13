// Email-verification resolver tests: no browser, no network, fictional messages only. Run by `npm run check`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createEmailVerification,createVerificationResolver,memoryMessageSource,extractGreenhouseCode,extractWorkdayLink,
 normalizeCompany,senderAddress,requestTenant} from '../lib/verification.mjs';
import {createLogger,MASK} from '../lib/safety.mjs';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const iso=(offsetMs=0)=>new Date(Date.now()+offsetMs).toISOString();
const quiet=()=>{const lines=[];return {lines,logger:createLogger({sink:l=>lines.push(l)})};};
const fast={pollMs:5,timeoutMs:2000};

const ghMail=(id,company,code,date=iso())=>({id,date,from:'"Greenhouse" <no-reply@us.greenhouse-mail.io>',
 subject:`Security code for your application to ${company}`,
 text:`Hi Avery,\n\nCopy and paste this code into the security code field on your application: ${code}\n\nThanks,\n${company}`});
const ghReq=(company,extra={})=>({platform:'greenhouse',kind:'code',purpose:'greenhouse_security_code',email:'avery@example.test',
 requested_at:iso(),company,job_url:`https://job-boards.greenhouse.io/${normalizeCompany(company).replace(/ /g,'')}/jobs/1001`,...extra});
const wdLink=(tenant,token,wd='wd5')=>`https://${tenant}.${wd}.myworkdayjobs.com/en-US/External/activate/${token}?redirect=%2Fjob%2F1001`;
const wdMail=(id,tenant,link,date=iso(),from=`${tenant}@otp.workday.com`)=>({id,date,from,subject:'Activate your candidate account',
 text:`Welcome. Verify your account by opening this link: ${link}\nThis link expires in 24 hours.`});
const wdReq=(tenant,extra={})=>({platform:'workday',kind:'link',purpose:'workday_account_verification',email:'avery@example.test',
 requested_at:iso(),company:null,job_url:`https://${tenant}.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R1001/apply`,...extra});

test('adapters extract the Greenhouse code and only a same-tenant Workday activation link',()=>{
 assert.equal(extractGreenhouseCode('Copy and paste this code into the security code field on your application: QX7TR2LM'),'QX7TR2LM');
 assert.equal(extractGreenhouseCode('Copy and paste this code into the security code field on your application:\n  ab12cd34\n'),'ab12cd34');
 assert.equal(extractGreenhouseCode('Copy and paste this code into the security code field on your application: TOOLONG123'),null);
 assert.equal(extractGreenhouseCode('Your code is QX7TR2LM'),null);
 const text=`Other: ${wdLink('tidewell','tok-b')} Yours: ${wdLink('quillmark','tok-a','wd1')}.`;
 assert.equal(extractWorkdayLink(text,'quillmark'),wdLink('quillmark','tok-a','wd1'));
 assert.equal(extractWorkdayLink(text,'QuillMark'),wdLink('quillmark','tok-a','wd1'));
 assert.equal(extractWorkdayLink('https://quillmark.wd5.myworkdayjobs.com/en-US/External/login',"quillmark"),null);
 assert.equal(extractWorkdayLink('https://quillmark.wd5.myworkdayjobs.com.evil.example.test/x/activate/t','quillmark'),null);
 assert.equal(senderAddress('"Quillmark" <QuillMark@otp.workday.com>'),'quillmark@otp.workday.com');
 assert.equal(requestTenant(wdReq('quillmark')),'quillmark');
 assert.equal(requestTenant({job_url:'https://example.test/jobs/1'}),null);
 assert.equal(normalizeCompany('Acme Robotics, Inc.'),'acme robotics');
});

test('three concurrent Greenhouse requests with interleaved emails each get their own code',async()=>{
 const src=memoryMessageSource([ghMail('m-stale','Cobalt Labs','STALE001',iso(-60000))]);
 const {lines,logger}=quiet();
 const verify=createEmailVerification(src,{...fast,logger});
 const a=verify(ghReq('Acme Robotics'));
 await wait(15);
 // Acme's code arrives before Bluefin and Cobalt have even requested theirs.
 src.add(ghMail('m-a','Acme Robotics','ACME7Q2X'));
 await wait(15);
 const b=verify(ghReq('Bluefin Analytics'));
 const c=verify(ghReq('Cobalt Labs, Inc.'));
 await wait(15);
 src.add(ghMail('m-c','Cobalt Labs','COBA4K9P'));
 // A message from a non-Greenhouse sender with the right subject is ignored.
 src.add({...ghMail('m-spoof','Bluefin Analytics','SPOOF999'),from:'alerts@greenhouse-mail.io.example.test'});
 await wait(15);
 src.add(ghMail('m-b','Bluefin Analytics','BLUE3M8D'));
 assert.deepEqual(await Promise.all([a,b,c]),[{code:'ACME7Q2X'},{code:'BLUE3M8D'},{code:'COBA4K9P'}]);
 assert.deepEqual([...verify.resolver.consumed].sort(),['m-a','m-b','m-c']);
 const out=lines.join('\n');
 for(const code of ['ACME7Q2X','BLUE3M8D','COBA4K9P'])assert.ok(!out.includes(code),'code leaked into logs');
});

test('a shorter company name never takes the code meant for a longer parallel company',async()=>{
 const src=memoryMessageSource();
 const verify=createEmailVerification(src,{...fast,logger:quiet().logger});
 const short=verify(ghReq('Acme'));
 const long=verify(ghReq('Acme Robotics'));
 await wait(10);
 src.add(ghMail('m-long','Acme Robotics','LONG1234'),ghMail('m-short','Acme','SHRT5678'));
 assert.deepEqual(await Promise.all([short,long]),[{code:'SHRT5678'},{code:'LONG1234'}]);
});

test('Workday links are matched to the right tenant when two tenants arrive together',async()=>{
 const src=memoryMessageSource();
 const {lines,logger}=quiet();
 const verify=createEmailVerification(src,{...fast,logger});
 const q=verify(wdReq('quillmark'));
 const t=verify(wdReq('tidewell',{tenant:'tidewell',job_url:'https://careers.example.test/tidewell'}));
 await wait(10);
 src.add(
  // Right sender, wrong tenant in the link: never accepted for either request.
  wdMail('w-mismatch','quillmark',wdLink('tidewell','tok-x')),
  // Right link, wrong sender domain.
  wdMail('w-spoof','tidewell',wdLink('tidewell','tok-y'),iso(),'tidewell@otp.workday.com.example.test'),
  wdMail('w-t','tidewell',wdLink('tidewell','tok-tide')),
  wdMail('w-q','quillmark',wdLink('quillmark','tok-quill','wd1'))
 );
 assert.deepEqual(await Promise.all([q,t]),[{link:wdLink('quillmark','tok-quill','wd1')},{link:wdLink('tidewell','tok-tide')}]);
 assert.ok(!lines.join('\n').includes('tok-quill')&&!lines.join('\n').includes('tok-tide'),'link leaked into logs');
});

test('a consumed message is never handed out again',async()=>{
 const src=memoryMessageSource([ghMail('m-1','Delta Freight','DELT0001')]);
 const {lines,logger}=quiet();
 const r=createVerificationResolver(src,{pollMs:5,timeoutMs:60,logger});
 const first=r.resolve(ghReq('Delta Freight',{requested_at:iso(-500)}));
 const second=r.resolve(ghReq('Delta Freight',{requested_at:iso(-500)}));
 const got=await Promise.all([first,second]);
 assert.deepEqual(got.filter(Boolean),[{code:'DELT0001'}]);
 assert.equal(got.filter(x=>x===null).length,1);
 assert.equal(await r.resolve(ghReq('Delta Freight',{requested_at:iso(-500)})),null);
 assert.ok(lines.some(l=>l.includes('email_verification_shared_scope')));
 // A consumed set shared between resolvers reading the same mailbox also blocks reuse.
 const r2=createVerificationResolver(src,{pollMs:5,timeoutMs:30,logger,consumed:r.consumed});
 assert.equal(await r2.resolve(ghReq('Delta Freight',{requested_at:iso(-500)})),null);
});

test('timeout, unsupported platforms and unscoped requests return null',async()=>{
 const src=memoryMessageSource([ghMail('m-x','Echo Gardens','ECHO0001',iso(-60000))]);
 const {lines,logger}=quiet();
 const verify=createEmailVerification(src,{pollMs:5,timeoutMs:40,logger});
 const t0=Date.now();
 assert.equal(await verify(ghReq('Echo Gardens')),null);
 assert.ok(Date.now()-t0>=35);
 assert.ok(lines.some(l=>l.includes('email_verification_timeout')));
 assert.equal(await verify({...ghReq('Echo Gardens'),platform:'lever'}),null);
 assert.equal(await verify({...ghReq('Echo Gardens'),kind:'link'}),null);
 assert.equal(await verify(ghReq(null)),null);
 assert.equal(await verify(wdReq('quillmark',{job_url:'https://example.test/apply'})),null);
 // A failing source is logged and retried, then times out to null.
 const broken=createEmailVerification({list:async()=>{throw new Error('mailbox unavailable');}},{pollMs:5,timeoutMs:20,logger});
 assert.equal(await broken(ghReq('Echo Gardens')),null);
 assert.ok(lines.some(l=>l.includes('email_verification_source_error')));
});

test('codes and links are masked in log output after resolution',async()=>{
 const src=memoryMessageSource([ghMail('m-f','Foxglove Health','FOXG7Z3W'),wdMail('w-f','quillmark',wdLink('quillmark','tok-fox'))]);
 const {lines,logger}=quiet();
 const verify=createEmailVerification(src,{...fast,logger});
 const {code}=await verify(ghReq('Foxglove Health',{requested_at:iso(-200)}));
 const {link}=await verify(wdReq('quillmark',{requested_at:iso(-200)}));
 logger.log('debug',{note:`typed ${code} and opened ${link}`});
 const out=lines.join('\n');
 assert.ok(!out.includes('FOXG7Z3W'));
 assert.ok(!out.includes('tok-fox'));
 assert.ok(out.includes(MASK));
 assert.ok(lines.some(l=>l.includes('"message_id":"m-f"')));
});
