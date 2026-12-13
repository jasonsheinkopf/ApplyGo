import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEmailContact,normalizeEmailContact,checkEmailMessage,normalizeEmailMessage,emailStageRefusal,normalizeEmailAddress,EMAIL_LIMITS} from './email-outreach.mjs';

// Synthetic fixtures only: invented people, companies and pages.
const NOW=Date.parse('2026-10-21T12:00:00Z');
const contact={full_name:'Robin Example',email:'Robin@Example-Robotics.dev',email_source_url:'https://news.example.com/item?id=1',source:'hn_whos_hiring',
 company_name:'Example Robotics',title:'Founder',role_url:'https://example-robotics.dev/jobs/fde'};
const invite=[{kind:'invite',snippet:'Who is hiring post: Founding FDE, remote US, email me',url:'https://news.example.com/item?id=1'}];
const body=`Hi Robin,

Your Who is hiring post for the founding FDE role caught my eye because the work is customer go-lives on TypeScript and Postgres, which is what I build every day.

I'm an AI engineer at a large automotive supplier, where I took an AI goal to a customer-facing proof of concept, and I run a production multi-agent platform on my own: https://github.com/example/agent-platform

Would it be useful if I sent a short note on how I'd approach your first deployments?

Best,
Sam`;
const email={stage:'first',subject:'Founding FDE: Sam Example',body,hook_type:'published_invite',hook_evidence:invite};

test('a published address becomes an email contact; guessed or uncited addresses are refused',()=>{
 const r=checkEmailContact(contact,{now:NOW});
 assert.equal(r.ok,true,JSON.stringify(r.errors));
 assert.equal(r.contact.email,'robin@example-robotics.dev');
 assert.deepEqual([r.contact.metadata.channel,r.contact.metadata.email_source,r.contact.segment],['email','hn_whos_hiring','email_outreach']);
 const codes=x=>checkEmailContact(x,{now:NOW}).errors.map(e=>e.code);
 assert.deepEqual(codes({...contact,email_source_url:undefined}),['email_source_url_required']);
 assert.deepEqual(codes({...contact,email_source_url:'http://news.example.com/item?id=1'}),['email_source_url_required']);
 assert.deepEqual(codes({...contact,email:'robin at example dot dev'}),['invalid_email']);
 assert.deepEqual(codes({...contact,source:'guessed_pattern'}),['invalid_source']);
 assert.deepEqual(codes({...contact,email:'info@example-robotics.dev',source:'company_site'}),['role_inbox_not_invited']);
 assert.equal(checkEmailContact({...contact,email:'info@example-robotics.dev',source:'job_post'},{now:NOW}).ok,true,'a job post that says to apply there');
 assert.equal(checkEmailContact({...contact,email_source_url:undefined,source:'owner_supplied'},{now:NOW}).ok,true);
 assert.throws(()=>normalizeEmailContact({...contact,company_name:''}),e=>e.message==='email_contact_rejected'&&/Nothing was written/.test(e.details.action));
 assert.equal(normalizeEmailAddress(' A.B+c@Sub.Example.io '),'a.b+c@sub.example.io');
});

test('a first email may name the role, link the person\'s work and mention relocation',()=>{
 const r=checkEmailMessage({...email,body:body.replace('Best,','I am relocating to Southern California next year.\n\nBest,')},{now:NOW});
 assert.equal(r.ok,true,JSON.stringify(r.errors));
 assert.equal(r.record.hook_type,'published_invite');assert.equal(r.subject,'Founding FDE: Sam Example');
});

test('email rules refuse templates, calendar links, pressure, referral asks, flattery and unsupported claims',()=>{
 const codes=over=>checkEmailMessage({...email,...over},{now:NOW}).errors.map(e=>e.code).sort();
 assert.deepEqual(codes({body:'Dear Hiring Manager,\n\n'+body}),['mass_template']);
 assert.deepEqual(codes({body:body+'\nGrab a slot: calendly.com/sam'}),['calendar_link']);
 assert.deepEqual(codes({body:body+'\nThis is urgent, please reply ASAP.'}),['pressure']);
 assert.deepEqual(codes({body:body+'\nCould you refer me to the team?'}),['referral_ask']);
 assert.deepEqual(codes({body:body+'\nI am a huge fan of your work.'}),['flattery']);
 assert.deepEqual(codes({body:body+'\nI saw your recent post about evals.'}),['unverified_post_reference']);
 assert.deepEqual(codes({body:body+'\nWe are both Example University alumni.'}),['unverified_alumni_claim']);
 assert.deepEqual(codes({body:body.replace('Hi Robin','Hi [Name]')}),['unfilled_placeholder']);
 assert.deepEqual(codes({body:body+'\nhttps://a.example https://b.example https://c.example'}),['too_many_links']);
 assert.deepEqual(codes({subject:'Hi'}),['invalid_subject']);
 assert.deepEqual(codes({body:'Hi Robin, interested.'}),['body_too_short']);
 assert.deepEqual(codes({body:body+'x'.repeat(EMAIL_LIMITS.body_max)}),['body_too_long']);
});

test('an attachment is allowed only for a published invite; every hook needs matching cited evidence',()=>{
 const attached=body+'\nMy resume is attached.';
 assert.equal(checkEmailMessage({...email,body:attached},{now:NOW}).ok,true,'the post said to send a resume');
 const role=[{kind:'role',snippet:'Founding FDE posting',url:'https://example-robotics.dev/jobs/fde'}];
 assert.deepEqual(checkEmailMessage({...email,body:attached,hook_type:'open_role',hook_evidence:role},{now:NOW}).errors.map(e=>e.code),['attachment']);
 assert.deepEqual(checkEmailMessage({...email,hook_type:'open_role'},{now:NOW}).errors.map(e=>e.code),['unverified_hook']);
 assert.deepEqual(checkEmailMessage({...email,hook_evidence:[{kind:'invite',snippet:'post'}]},{now:NOW}).errors.map(e=>e.code).sort(),['evidence_url_required','unverified_hook']);
 const oldPost=[{kind:'post',snippet:'Talk on evals',url:'https://blog.example.dev/evals',observed_at:'2025-01-01'}];
 assert.deepEqual(checkEmailMessage({...email,hook_type:'post',hook_evidence:oldPost},{now:NOW}).errors.map(e=>e.code).sort(),['evidence_too_old','unverified_hook']);
 assert.throws(()=>normalizeEmailMessage({...email,stage:'later'}),e=>e.message==='email_message_rejected'&&e.details.errors.some(x=>x.code==='invalid_stage'));
});

test('stage rules: one first email, one follow-up after seven days, nothing after a reply or for closed contacts',()=>{
 const c={status:'queued',metadata:{channel:'email'}};
 const day=86400000,sentAt=d=>[{sent_at:new Date(NOW-d*day).toISOString()}];
 const r=(x,stage,sent,opts={})=>emailStageRefusal(x,stage,sent,{now:NOW,...opts})?.code??null;
 assert.equal(r(c,'first',[]),null);
 assert.equal(r(c,'first',sentAt(1)),'email_already_sent');
 assert.equal(r(c,'followup',[]),'email_not_started');
 assert.equal(r(c,'followup',sentAt(3)),'email_followup_too_soon');
 assert.equal(r(c,'followup',sentAt(8)),null);
 assert.equal(r(c,'followup',[...sentAt(1),...sentAt(9)]),'email_contact_limit');
 assert.equal(r(c,'followup',sentAt(8),{replied:true}),'email_already_replied');
 assert.equal(r({...c,status:'skipped'},'first',[]),'email_contact_closed');
 assert.equal(r({status:'queued',metadata:{}},'first',[]),'email_contact_not_email');
});
