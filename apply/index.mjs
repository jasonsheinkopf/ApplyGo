// ApplyGo apply engine: fill an employer application form from an answer sheet, stop on any human
// verification, and submit only when asked.
//
// runApplication() always resolves to a structured result:
//   {status, platform, job, dry_run, started_at, finished_at, submitted_at, screenshots, missing_required, unanswered, notes, reason?, error?}
// status: submitted | dry_run_complete | captcha_blocked | needs_human:<reason> | error
//
// Resume QA gate: a submit runs the resume QA (apply/resume/qa.mjs) on spec.resume_path and its
// manifest (spec.resume_manifest, default <name>.resume.json) before a browser starts, and stops with
// needs_human:resume_qa_failed unless the resume is a one-page template PDF from the builder. Dry
// runs record the same check in result.resume_qa without stopping.

import {mkdir,access,chmod} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {validateAnswerSheet,checkAnswerStyle} from './lib/answers.mjs';
import {createLogger,classifyVerification,passiveCaptchaPresent} from './lib/safety.mjs';
import {verificationSnapshot,missingRequired} from './lib/discovery.mjs';
import {noEmailVerification,memoryCredentialStore} from './lib/hooks.mjs';
import {qaResumeFile} from './resume/qa.mjs';
import greenhouse from './providers/greenhouse.mjs';
import workday from './providers/workday.mjs';
import ashby from './providers/ashby.mjs';
import lever from './providers/lever.mjs';
import gem from './providers/gem.mjs';

export const PROVIDERS={greenhouse,ashby,lever,workday,gem};
export {validateAnswerSheet} from './lib/answers.mjs';
export {fileEmailVerification,fileCredentialStore,memoryCredentialStore} from './lib/hooks.mjs';
export {createEmailVerification,createVerificationResolver,memoryMessageSource} from './lib/verification.mjs';
export {openCredentialVault,resolveVaultKey,osKeyring,generatePassword,redactRecord,rotateCredential,recoverCredential,migratePlaintextAccounts,VaultError,VAULT_KEY_ENV} from './lib/vault.mjs';

export function detectPlatform(url){
 const u=String(url||'');
 for(const p of Object.values(PROVIDERS))if(p.matches(u))return p.platform;
 return null;
}

class Blocked extends Error{constructor(status,detail){super(status);this.status=status;this.detail=detail;}}

export async function launchBrowser({headless=true}={}){
 let pw;
 try{pw=await import('playwright');}catch{throw new Error('playwright is not installed; run npm install --no-save playwright');}
 const args=typeof process.getuid==='function'&&process.getuid()===0?['--no-sandbox']:[];
 return pw.chromium.launch({headless,args,...(process.env.APPLYGO_APPLY_CHROMIUM?{executablePath:process.env.APPLYGO_APPLY_CHROMIUM}:{})});
}

export async function runApplication({spec,answers,submit=false,outDir='.applygo-apply/runs',emailVerification=noEmailVerification(),
 credentialStore=memoryCredentialStore(),stateDir=null,inspect=null,logger=createLogger(),browser=null,headless=true,timeScale=1,now=()=>new Date(),emailTimeoutMs=600000,
 resumeQa=qaResumeFile}){
 const started=now();
 const platform=spec?.platform||detectPlatform(spec?.url);
 const result={status:'error',platform:platform||'unknown',job:{url:spec?.url||null,tag:spec?.tag||null,company:spec?.company||null,job_id:spec?.job_id||null},
  dry_run:!submit,started_at:started.toISOString(),finished_at:null,submitted_at:null,screenshots:[],missing_required:[],unanswered:[],notes:[]};
 const finish=(status,extra={})=>{Object.assign(result,{status,...extra,finished_at:now().toISOString()});logger.log('result',{status,reason:result.reason});return logger.mask(result);};
 let ownBrowser=null,context=null,statePath=null;
 try{
  if(!spec?.url)throw new Error('spec.url is required');
  const provider=PROVIDERS[platform];
  if(!provider)throw new Error(`unsupported platform: ${platform||'unknown'}`);
  const sheet=validateAnswerSheet(answers);
  const styleBad=checkAnswerStyle({...(spec.answers||{}),...(spec.questions||{})},sheet);
  if(styleBad.length)throw new Error('job answers violate the answer-sheet style policy: '+styleBad.join(', '));
  if(submit||spec.resume_path){
   const qa=await resumeQa({path:spec.resume_path||null,manifestPath:spec.resume_manifest||null});
   result.resume_qa={ok:qa.ok===true,issues:qa.issues||[]};
   logger.log('resume_qa',{platform,ok:result.resume_qa.ok,checks:result.resume_qa.issues.map(i=>i.check)});
   if(submit&&!result.resume_qa.ok)return finish('needs_human:resume_qa_failed',{reason:'resume_qa_failed'});
  }
  await mkdir(outDir,{recursive:true});
  const tag=(spec.tag||platform).replace(/[^a-z0-9_-]/gi,'_');
  if(!browser)browser=ownBrowser=await launchBrowser({headless});
  // Per-tenant session state (cookies) for account-based providers; private file, never committed.
  statePath=stateDir&&provider.tenantOf?join(stateDir,provider.tenantOf(spec).replace(/[^a-z0-9_-]/gi,'_')+'.state.json'):null;
  const hasState=statePath&&await access(statePath).then(()=>true,()=>false);
  context=await browser.newContext({viewport:{width:1280,height:1600},...(hasState?{storageState:statePath}:{})});
  const page=await context.newPage();
  const ctx={page,context,spec,sheet,submit,platform,
   log:(e,d)=>logger.log(e,{platform,...d}),addSecret:s=>logger.addSecret(s),
   pause:ms=>page.waitForTimeout(Math.max(10,Math.round(ms*timeScale))),
   unanswered:[],notes:result.notes,credentialStore,
   block(status,detail){throw new Blocked(status,detail);},
   async screenshot(name){const path=join(outDir,`${tag}-${name}.png`);await page.screenshot({path,fullPage:true});result.screenshots.push(path);return path;},
   async checkVerification(stage){
    const snap=await verificationSnapshot(page);
    if(passiveCaptchaPresent(snap)&&!result.notes.includes('passive_captcha_present'))result.notes.push('passive_captcha_present');
    const v=classifyVerification(snap);
    if(v){ctx.log('verification_detected',{stage,reason:v.reason});throw new Blocked(v.status,{reason:v.reason,stage});}
   },
   async requestEmailVerification({kind,purpose}){
    ctx.log('email_verification_requested',{kind,purpose});
    const t0=now().toISOString();
    let timer;
    const v=await Promise.race([emailVerification({platform,kind,purpose,email:sheet.identity.email,requested_at:t0,company:spec.company||null,job_url:spec.url,tenant:provider.tenantOf?provider.tenantOf(spec):null}),
     new Promise(r=>{timer=setTimeout(()=>r(null),emailTimeoutMs);})]).finally(()=>clearTimeout(timer));
    if(v?.code)logger.addSecret(String(v.code));
    if(v?.link)logger.addSecret(String(v.link));
    if(!(v?.code||v?.link))throw new Blocked(`needs_human:email_verification_${kind}`,{purpose});
    ctx.log('email_verification_received',{kind});
    return v;
   }};

  await page.goto(spec.url,{waitUntil:'domcontentloaded',timeout:60000});
  await ctx.pause(provider.loadDelayMs??3000);
  await ctx.checkVerification('load');
  await provider.fill(ctx);
  await ctx.pause(500);
  await ctx.screenshot('filled');
  await ctx.checkVerification('filled');
  // A provider may add required questions the generic check cannot see (Ashby's Yes/No buttons have no input).
  result.missing_required=provider.checkMissing===false?[]:[...await missingRequired(page,provider.formRoot||null),
   ...(provider.missingExtra?await provider.missingExtra(page):[])];
  result.unanswered=ctx.unanswered;
  if(result.missing_required.length)return finish('needs_human:missing_required',{reason:'missing_required'});
  if(!submit)return finish('dry_run_complete');
  result.submitted_at=now().toISOString();
  ctx.log('submitting',{});
  // Past the submit click the application may already exist. A recognised refusal (a Blocked status such
  // as a challenge or spam rejection shown after the click) keeps its status; any unexpected failure is an
  // unconfirmed submission for the owner to check, never an `error` the task queue would retry.
  const unconfirmed=extra=>finish('needs_human:unconfirmed_submission',{reason:'unconfirmed_submission',...extra});
  const failure=e=>{if(e instanceof Blocked)throw e;return unconfirmed({error:logger.mask(String(e?.message||e)).slice(0,500)})};
  let outcome;
  try{outcome=await provider.submit(ctx)}catch(e){return failure(e)}
  if(outcome?.confirmed){await ctx.screenshot('after').catch(()=>{});return finish('submitted')}
  try{await ctx.checkVerification('after_submit');await ctx.screenshot('after')}catch(e){return failure(e)}
  return unconfirmed({notes:[...result.notes,...(outcome?.note?[outcome.note]:[])]});
 }catch(e){
  if(e instanceof Blocked){
   result.unanswered=result.unanswered.length?result.unanswered:[];
   try{if(context){const pg=context.pages()[0];if(pg&&!result.screenshots.some(s=>s.endsWith('-blocked.png'))){const tag=(spec.tag||platform||'job').replace(/[^a-z0-9_-]/gi,'_');const path=join(outDir,`${tag}-blocked.png`);await pg.screenshot({path,fullPage:true});result.screenshots.push(path);}}}catch{}
   return finish(e.status,{reason:e.detail?.reason||e.status.replace(/^needs_human:/,''),detail:e.detail});
  }
  return finish('error',{error:logger.mask(String(e?.message||e)).slice(0,500)});
 }finally{
  // Test/diagnostic hook: look at the final page before the context closes.
  if(inspect&&context){const pg=context.pages()[0];if(pg)await inspect(pg).catch(e=>logger.log('inspect_failed',{error:String(e.message||e)}));}
  if(context&&statePath){try{await mkdir(dirname(statePath),{recursive:true});await context.storageState({path:statePath});await chmod(statePath,0o600);}catch{}}
  if(context)await context.close().catch(()=>{});
  if(ownBrowser)await ownBrowser.close().catch(()=>{});
 }
}
