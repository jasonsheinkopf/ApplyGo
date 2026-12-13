// Pure apply-engine tests: no browser, no network. Run by `npm run check`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,stat,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {validateAnswerSheet,chooseOption,resolveDemographic,textDefault,matchOption,demographicCategory,checkAnswerStyle,nationalPhoneDigits} from '../lib/answers.mjs';
import {maskSecrets,createLogger,isHoneypot,classifyVerification,passiveCaptchaPresent,isHumanVerificationQuestion,MASK} from '../lib/safety.mjs';
import {fileEmailVerification,fileCredentialStore} from '../lib/hooks.mjs';
import {detectPlatform,runApplication} from '../index.mjs';
import {parseArgs} from '../cli.mjs';

const fixture=async()=>JSON.parse(await readFile(new URL('./fixtures/answers.fixture.json',import.meta.url),'utf8'));
const YN=['Yes','No'];

test('answer sheet validation requires identity, rejects credentials and derives display fields',async()=>{
 const s=validateAnswerSheet(await fixture());
 assert.equal(s.identity.full_name,'Avery Quill');
 assert.equal(s.identity.phone_digits,'5550100123');
 assert.throws(()=>validateAnswerSheet({schema_version:1,identity:{first_name:'A'}}),/identity.last_name is required.*identity.email is required/);
 assert.throws(()=>validateAnswerSheet({...s,password:'x'}),/password does not belong/);
 assert.throws(()=>validateAnswerSheet({...s,schema_version:2}),/schema_version must be 1/);
 assert.throws(()=>validateAnswerSheet({...s,demographics:{fallbacks:{shoe_size:'9'}}}),/not a known category/);
 assert.equal(nationalPhoneDigits('(555) 010-0123'),'5550100123');
});

test('decline-first demographics: decline wins, then the configured fallback order, then needs_human',async()=>{
 const s=validateAnswerSheet(await fixture());
 // Decline option present: chosen even though a truthful fallback exists.
 assert.deepEqual(resolveDemographic('race',['Asian','White','Decline to self-identify'],s),{category:'race',option:'Decline to self-identify',via:'decline'});
 // No decline option: the first fallback that matches an option, in configured order.
 s.demographics.fallbacks.veteran=['I am not a protected veteran','I am not a veteran'];
 assert.equal(resolveDemographic('veteran',['I am a veteran','I am not a veteran'],s).option,'I am not a veteran');
 assert.equal(resolveDemographic('veteran',['I am a protected veteran','I am not a protected veteran','I am not a veteran'],s).option,'I am not a protected veteran');
 // Decline patterns are tried in order across wording variants.
 for(const d of ['Prefer not to say','I don\'t wish to answer','Decline To Self Identify','I do not want to answer','Choose not to disclose'])
  assert.equal(resolveDemographic('gender',['Male','Female',d],s).via,'decline',d);
 // No decline and no fallback (null): skip when optional, needs_human when required.
 assert.equal(resolveDemographic('gender',['Male','Female'],s).via,'skip');
 const req=resolveDemographic('gender',['Male','Female'],s,{required:true});
 assert.equal(req.option,null);assert.equal(req.reason,'demographic_gender_no_option');
 // decline_first:false prefers the truthful fallback, still declining when no fallback matches.
 const t={...s,demographics:{decline_first:false,fallbacks:{hispanic_latino:'No'}}};
 assert.equal(resolveDemographic('hispanic_latino',['Yes','No','Decline'],t).option,'No');
 assert.equal(resolveDemographic('race',['Asian','Decline'],t).option,'Decline');
});

test('demographic categories are detected before generic rules',()=>{
 assert.equal(demographicCategory('Are you Hispanic/Latino?'),'hispanic_latino');
 assert.equal(demographicCategory('Race (select all that apply)'),'race');
 assert.equal(demographicCategory('Gender'),'gender');
 assert.equal(demographicCategory('Sexual orientation'),'sexual_orientation');
 assert.equal(demographicCategory('Veteran Status'),'veteran');
 assert.equal(demographicCategory('Disability Status'),'disability');
 assert.equal(demographicCategory('Will you require sponsorship?'),null);
});

test('work authorization and conflict-of-interest answers come from the sheet',async()=>{
 const s=validateAnswerSheet(await fixture());
 const pick=l=>chooseOption(l,YN,s,{required:true}).option;
 assert.equal(pick('Will you now or in the future require visa sponsorship?'),'No');
 assert.equal(pick('Are you legally authorized to work in the United States?'),'Yes');
 assert.equal(pick('Are you authorized to work in the US without employer sponsorship?'),'Yes');
 assert.equal(pick('Do you have any relatives currently employed by Example Corp?'),'No');
 assert.equal(pick('Have you previously worked for Example Corp?'),'No');
 assert.equal(pick('Are you bound by a non-compete agreement?'),'No');
 assert.equal(pick('Are you willing to relocate?'),'Yes');
 assert.equal(chooseOption('Do you acknowledge the privacy notice?',['I acknowledge','I do not acknowledge'],s).option,'I acknowledge');
 // A sheet that does not cover a question never invents an answer.
 const blank=validateAnswerSheet({schema_version:1,identity:{first_name:'A',last_name:'B',email:'a@example.test'}});
 const d=chooseOption('Will you require sponsorship?',YN,blank,{required:true});
 assert.equal(d.option,null);assert.equal(d.reason,'no_answer_for_requires_sponsorship');
 assert.equal(chooseOption('Favourite colour?',['Red','Blue'],s,{required:true}).reason,'unanswered_required');
});

test('human-verification questions are never answered',async()=>{
 const s=validateAnswerSheet(await fixture());
 for(const q of ['Are you a robot?','Are you human? Type yes','Please confirm you are not a robot','Prove you\'re human'])
  {assert.ok(isHumanVerificationQuestion(q),q);assert.equal(chooseOption(q,YN,s).kind,'human_question');assert.equal(textDefault(q,{...s,text_answers:{robot:'no'}}),undefined);}
 assert.equal(isHumanVerificationQuestion('Are you authorized to work?'),false);
});

test('text defaults use sheet text_answers first, then known fields',async()=>{
 const s=validateAnswerSheet(await fixture());
 assert.equal(textDefault('LinkedIn Profile',s),'https://www.linkedin.com/in/example-avery');
 assert.equal(textDefault('What are your salary expectations?',s),'Open to discussing a competitive range');
 assert.equal(textDefault('Country of citizenship',s),'United States');
 assert.equal(textDefault('Why us?',s),undefined);
 assert.equal(textDefault('Why us?',{...s,text_answers:{'why us':'Fictional answer.'}}),'Fictional answer.');
 assert.equal(matchOption(['Select One','Master\'s Degree','Bachelor\'s Degree'],['Master']),'Master\'s Degree');
 assert.equal(matchOption(['Select...'],'Select'),null,'placeholders are never chosen');
 assert.deepEqual(checkAnswerStyle({a:'fine',b:'not -- fine'},s),['b']);
});

test('interview answers (question_bank_answers) are used by normalized label key; demographics stay decline-first',async()=>{
 const base=validateAnswerSheet(await fixture());
 const s={...base,question_bank_answers:{do_you_possess_business_fluency_in_japanese:false,which_timezone_do_you_work_in:'Pacific',
  will_you_now_or_in_future_require_visa_sponsorship:true,gender:'Female',why_us:'Interview answer.',languages_you_speak:['English','Spanish']}};
 assert.deepEqual(chooseOption('Do you possess business fluency in Japanese? *',YN,s,{required:true}),{kind:'question_bank',option:'No'});
 assert.equal(chooseOption('Which timezone do you work in?',['Eastern','Pacific (PT)'],s).option,'Pacific (PT)');
 assert.equal(chooseOption('Will you now or in the future require visa sponsorship?',YN,s).option,'Yes','an exact interview answer wins over the generic rule');
 assert.equal(chooseOption('Will you now or in the future require visa sponsorship?',['Maybe'],s).kind,'rule','no matching option falls back to the rules');
 assert.equal(chooseOption('Gender',['Female','Male','Decline to self-identify'],s).option,'Decline to self-identify');
 assert.equal(textDefault('Why us?',{...s,text_answers:{'why us':'Generic.'}}),'Interview answer.');
 assert.equal(textDefault('Languages you speak (optional)',s),'English, Spanish');
 assert.equal(textDefault('Do you possess business fluency in Japanese?',s),'No');
 assert.equal(chooseOption('Are you a robot?',YN,{...s,question_bank_answers:{are_you_robot:false}}).kind,'human_question');
});

test('masking hides passwords, codes and registered secrets in every log line',()=>{
 const lines=[];
 const log=createLogger({sink:l=>lines.push(l)});
 log.addSecret('Sup3r-Secret-Value');
 log.log('account',{password:'hunter22',verification_code:'ABCD1234',note:'typed Sup3r-Secret-Value into the form',nested:{apiToken:'tok_123',list:['Sup3r-Secret-Value']}});
 const out=lines.join('\n');
 for(const s of ['hunter22','ABCD1234','Sup3r-Secret-Value','tok_123'])assert.ok(!out.includes(s),s);
 assert.ok(out.includes(MASK));
 assert.deepEqual(maskSecrets({a:'x secret-xyz y'},['secret-xyz']),{a:`x ${MASK} y`});
 assert.equal(maskSecrets(new Error('pw=abcd1234'),['abcd1234']),`pw=${MASK}`);
});

test('honeypot fields are recognised and never treated as questions',()=>{
 assert.ok(isHoneypot({id:'hp_website',type:'text',visible:false}));
 assert.ok(isHoneypot({name:'email_confirm',label:'Leave this field blank',type:'text',visible:true}));
 assert.ok(isHoneypot({name:'website2',type:'text',ariaHidden:true,tabIndex:-1,visible:true}));
 assert.ok(isHoneypot({name:'url',type:'text',offscreen:true,tabIndex:-1,visible:true}));
 assert.equal(isHoneypot({id:'first_name',label:'First Name*',type:'text',visible:true,tabIndex:0}),false);
 assert.equal(isHoneypot({id:'resume',type:'file',ariaHidden:true,tabIndex:-1}),false);
});

test('CAPTCHA and human-verification classification stops instead of solving',()=>{
 const frame=(src,h=500,visible=true)=>({frames:[{src,visible,width:400,height:h}],widgets:[],text:''});
 assert.deepEqual(classifyVerification(frame('https://www.google.com/recaptcha/api2/bframe?k=x')),{status:'captcha_blocked',reason:'recaptcha_challenge'});
 assert.equal(classifyVerification(frame('https://www.google.com/recaptcha/api2/anchor?k=x',78)).reason,'recaptcha_checkbox');
 assert.equal(classifyVerification(frame('https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge')).reason,'hcaptcha_challenge');
 assert.equal(classifyVerification(frame('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x',65)).reason,'turnstile');
 // Invisible score-based CAPTCHA: not a blocker, but noted.
 const inv=frame('https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible',60);
 assert.equal(classifyVerification(inv),null);assert.ok(passiveCaptchaPresent(inv));
 assert.equal(classifyVerification(frame('https://www.google.com/recaptcha/api2/bframe?k=x',500,false)),null,'hidden challenge frame does not block');
 assert.equal(classifyVerification({frames:[],widgets:[{kind:'hcaptcha',visible:true,height:78}],text:''}).status,'captcha_blocked');
 assert.equal(classifyVerification({frames:[],widgets:[],text:'Please verify you are human to continue'}).status,'needs_human:human_verification');
 assert.equal(classifyVerification({frames:[],widgets:[],text:'Your application submission was flagged as possible spam.'}).reason,'bot_score_rejected');
 assert.equal(classifyVerification({frames:[],widgets:[],text:'This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.'}),null);
});

test('email-verification file handoff returns a code or link and clears stale values',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-apply-unit-'));const p=join(dir,'code.txt');
 await writeFile(p,'STALE');
 const hook=fileEmailVerification(p,{timeoutMs:2000,pollMs:20});
 const pending=hook({kind:'code'});
 setTimeout(()=>writeFile(p,'FX99'),100);
 assert.deepEqual(await pending,{code:'FX99'});
 const link=fileEmailVerification(p,{timeoutMs:2000,pollMs:20})({kind:'link'});
 setTimeout(()=>writeFile(p,'https://example.test/verify?t=1'),50);
 assert.deepEqual(await link,{link:'https://example.test/verify?t=1'});
 assert.equal(await fileEmailVerification(p,{timeoutMs:100,pollMs:20})({kind:'code'}),null);
});

test('file credential store is private (0600)',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-apply-unit-'));const p=join(dir,'nested','accounts.json');
 const store=fileCredentialStore(p);
 assert.equal(await store.get('tenant'),null);
 await store.set('tenant',{email:'a@example.test',password:'fixture-only-pw',created:true});
 assert.equal((await store.get('tenant')).created,true);
 assert.equal((await stat(p)).mode&0o777,0o600);
});

test('platform detection, CLI parsing and structured errors without a browser',async()=>{
 assert.equal(detectPlatform('https://boards.greenhouse.io/embed/job_app?for=example&token=1'),'greenhouse');
 assert.equal(detectPlatform('https://job-boards.greenhouse.io/example/jobs/1'),'greenhouse');
 assert.equal(detectPlatform('https://example.wd5.myworkdayjobs.com/en-US/careers/job/x'),'workday');
 assert.equal(detectPlatform('https://jobs.ashbyhq.com/example/00000000-0000-0000-0000-000000000000/application'),'ashby');
 assert.equal(detectPlatform('https://jobs.lever.co/example/00000000-0000-0000-0000-000000000000/apply'),'lever');
 assert.equal(detectPlatform('https://jobs.gem.com/example/am9icG9zdDpmaXh0dXJl'),'gem');
 assert.equal(detectPlatform('https://example.test/careers'),null);
 assert.deepEqual(parseArgs(['--spec','j.json','--answers','a.json','--submit']),{submit:true,headed:false,spec:'j.json',answers:'a.json'});
 assert.equal(parseArgs(['--spec','j.json','--answers','a.json']).submit,false,'dry run is the default');
 assert.throws(()=>parseArgs(['--spec','j.json']),/--answers are required|--spec and --answers/);
 assert.throws(()=>parseArgs(['--spec','j.json','--answers','a.json','--force']),/unknown argument/);
 const lines=[];
 const r=await runApplication({spec:{url:'https://example.test/careers'},answers:await fixture(),logger:createLogger({sink:l=>lines.push(l)})});
 assert.equal(r.status,'error');assert.match(r.error,/unsupported platform/);
 assert.equal(r.platform,'unknown');assert.ok(r.started_at&&r.finished_at);assert.equal(r.dry_run,true);
 const bad=await runApplication({spec:{url:'https://boards.greenhouse.io/x',answers:{q:'a -- b'}},answers:await fixture(),logger:createLogger({sink:()=>{}})});
 assert.match(bad.error,/style policy/);
});

test('resume QA gate: a submit with a missing, stub or unchecked resume stops before any browser starts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'applygo-gate-'));
 const stub=join(dir,'resume.pdf');
 await writeFile(stub,'%PDF-1.4\n% fictional stub, not a built resume\n%%EOF\n');
 // No browser is passed and none can be launched here: reaching the browser step would be an error.
 const launches=[];
 const go=(spec,extra={})=>runApplication({spec:{url:'https://boards.greenhouse.io/example/jobs/1',...spec},answers:extra.answers,submit:true,logger:createLogger({sink:()=>{}}),...extra});
 const answers=await fixture();
 const missing=await go({},{answers});
 assert.equal(missing.status,'needs_human:resume_qa_failed');
 assert.equal(missing.reason,'resume_qa_failed');
 assert.deepEqual(missing.resume_qa.issues.map(i=>i.check),['pdf_missing']);
 const r=await go({resume_path:stub},{answers});
 assert.equal(r.status,'needs_human:resume_qa_failed');
 const checks=r.resume_qa.issues.map(i=>i.check);
 for(const c of ['page_count','fonts','manifest_missing'])assert.ok(checks.includes(c),`${c} in ${checks}`);
 assert.equal(r.submitted_at,null);assert.deepEqual(r.screenshots,[]);
 // The gate is injectable; whatever it returns decides, and a failing result never reaches submit.
 const gated=await go({resume_path:stub},{answers,resumeQa:async a=>{launches.push(a);return {ok:false,issues:[{check:'page_count',detail:'2 pages'}]};}});
 assert.equal(gated.status,'needs_human:resume_qa_failed');
 assert.deepEqual(launches,[{path:stub,manifestPath:null}]);
});

test('missing-required: an empty required combo and an unchecked required radio group are gaps; traps and hidden fields are not',async()=>{
 const {groupQuestions,missingFromQuestions}=await import('../lib/discovery.mjs');
 const f=(o)=>({key:'k'+Math.random(),type:'text',combo:false,id:'',name:'',label:'',groupLabel:'',value:'',singleValue:'',checked:false,required:false,visible:true,honeypot:false,fieldId:'',...o});
 const fields=[
  f({type:'text',combo:true,id:'loc',label:'Location',required:true}),
  f({type:'text',combo:true,id:'city',label:'City',required:true,value:'Springfield, Oregon, United States'}),
  f({type:'radio',name:'a_b_office',id:'o0',label:'Yes',groupLabel:'Near an office?',required:true}),
  f({type:'radio',name:'a_b_office',id:'o1',label:'No',groupLabel:'Near an office?',required:true}),
  f({type:'radio',name:'a_b_team',id:'t0',label:'Platform',groupLabel:'Team?*',required:true,checked:true}),
  f({type:'checkbox',name:'trap',id:'w0',label:'Evenings',groupLabel:'Contact window',required:true,visible:false,honeypot:true}),
  f({type:'text',id:'hidden_q',label:'Hidden question*',required:true,visible:false})
 ];
 const qs=groupQuestions(fields);
 assert.equal(qs.find(q=>q.name==='a_b_office').options.length,2);
 assert.deepEqual(missingFromQuestions(qs),['Location','Near an office?']);
});

test('ashby: required radio groups the sheet cannot answer become unanswered, with no invented option',async()=>{
 const {requiredRadioGaps}=await import('../providers/ashby.mjs');
 const s=validateAnswerSheet(await fixture());
 const radio=(label,opts,o={})=>({kind:'radio',label,name:'x_'+label.length,required:true,visible:true,honeypot:false,options:opts.map(l=>({label:l,checked:false})),...o});
 const gaps=requiredRadioGaps([
  radio("Are you located near one of Example Corp's US offices?",['Yes, I am located near an office','No, I am not located near an office']),
  radio('How would you prefer to receive updates about your application?',['By Phone','By Email']),
  radio('Optional survey',['A','B'],{required:false}),
  radio('Hidden one',['A','B'],{visible:false}),
  {...radio('Answered',['A','B']),options:[{label:'A',checked:true},{label:'B',checked:false}]}
 ],s);
 assert.deepEqual(gaps,[
  {question:"Are you located near one of Example Corp's US offices?",reason:'unanswered_required'},
  {question:'How would you prefer to receive updates about your application?',reason:'unanswered_required'}
 ]);
});

test('"located near an office" is not read as an export-control (EAR) question',async()=>{
 const s=validateAnswerSheet(await fixture());
 const office=chooseOption("Are you located near one of Example Corp's US offices?",['Yes, I am located near an office','No, I am not located near an office'],s,{required:true});
 assert.equal(office.option,null);assert.equal(office.reason,'unanswered_required');
 assert.equal(chooseOption('Is your guitar collection insured?',YN,s).option,null);
 assert.equal(chooseOption('Are you subject to EAR or ITAR restrictions?',YN,s).key,'us_person');
 assert.equal(chooseOption('Are you a U.S. person under export control regulations?',YN,s).option,'Yes');
});

test('the availability rule leaves education and employment date parts alone',async()=>{
 const s=validateAnswerSheet(await fixture());
 for(const l of ['Start date year','Start date month','End date year','End date month','Start date day'])assert.equal(textDefault(l,s),undefined,l);
 for(const l of ['What is your earliest start date?','When are you available to start?','Desired start date','What is your notice period?'])assert.equal(textDefault(l,s),'Two weeks after an offer',l);
});
