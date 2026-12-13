// Per-job email verification: match a pending verification request to the right emailed message.
//
// Several applications can wait on an emailed code or link at the same time. A resolver shared by
// those runs picks, for each request, the message that matches its platform's sender, the job's
// company (Greenhouse) or tenant (Workday), and a time window that starts at requested_at. A message
// is handed out at most once. Codes and links are registered with the masking logger and never logged.
//
// messageSource is the only mailbox dependency, so an MCP-driven operator, an API-token client or a
// test can supply messages:
//   { async list({after /* ISO time */, query /* Gmail-style hint, may be ignored */})
//       -> [{id, from, subject, date /* ISO or Date */, text}] }
// This module holds no mailbox credential and makes no network call.

import {createLogger} from './safety.mjs';

const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));
const toMs=d=>{const t=d instanceof Date?d.getTime():Date.parse(d);return Number.isFinite(t)?t:NaN;};

// Lowercase, strip punctuation and common legal suffixes so "Acme Robotics, Inc." matches "Acme Robotics".
export function normalizeCompany(s){
 return String(s||'').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ')
  .replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|sa|ag)\b/g,' ').replace(/\s+/g,' ').trim();
}

// True when the normalized company appears in the subject as whole words.
export function subjectHasCompany(subject,company){
 const c=normalizeCompany(company);
 if(!c)return false;
 return (' '+normalizeCompany(subject)+' ').includes(' '+c+' ');
}

// The bare address from a From header: `"Name" <a@b.example>` -> `a@b.example`.
export function senderAddress(from){
 const s=String(from||'');
 const m=s.match(/<([^>]+)>/);
 return (m?m[1]:s).trim().toLowerCase();
}

// Workday tenant for a request: explicit tenant, else the first host label of the job URL.
export function requestTenant(req){
 if(req?.tenant)return String(req.tenant).toLowerCase();
 try{const h=new URL(req.job_url).hostname.toLowerCase();return /myworkday(jobs|site)\.com$|\.wd\d+\./.test(h)?h.split('.')[0]:null;}catch{return null;}
}

// Provider adapters. Each decides whether a message can answer a request and extracts the value.
const GREENHOUSE_CODE=/security code field on your application:?\s*([A-Za-z0-9]{8})(?![A-Za-z0-9])/i;
const WORKDAY_LINK=/https:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/[^\s"'<>()]*\/activate\/[^\s"'<>()]+/gi;

export function extractGreenhouseCode(text){
 const m=String(text||'').match(GREENHOUSE_CODE);
 return m?m[1]:null;
}

// Returns the first activation link whose host tenant equals `tenant` (case-insensitive), else null.
export function extractWorkdayLink(text,tenant){
 const want=String(tenant||'').toLowerCase();
 if(!want)return null;
 for(const m of String(text||'').matchAll(WORKDAY_LINK))if(m[1].toLowerCase()===want)return m[0].replace(/[.,;]+$/,'');
 return null;
}

export const ADAPTERS={
 greenhouse:{
  kind:'code',
  companyScoped:true,
  // Greenhouse security codes come from greenhouse-mail.io and name the company in the subject.
  key:req=>req.company?normalizeCompany(req.company):null,
  query:req=>'from:greenhouse-mail.io'+(req.company?` "${String(req.company).replace(/"/g,'')}"`:''),
  sender:(addr)=>/(^|[@.])greenhouse-mail\.io$/.test(addr),
  subject:(subject,req)=>!req.company||subjectHasCompany(subject,req.company),
  extract:(msg)=>{const code=extractGreenhouseCode(msg.text);return code?{code}:null;}
 },
 workday:{
  kind:'link',
  // Workday activation links come from <tenant>@otp.workday.com and point at the same tenant.
  key:req=>requestTenant(req),
  query:req=>`from:${requestTenant(req)||''}@otp.workday.com`,
  sender:(addr,req)=>{const t=requestTenant(req);return !!t&&addr===`${t}@otp.workday.com`;},
  // Workday subjects often omit the company; the tenant sender and the link's tenant scope the match.
  subject:()=>true,
  extract:(msg,req)=>{const link=extractWorkdayLink(msg.text,requestTenant(req));return link?{link}:null;}
 }
};

// createVerificationResolver(messageSource, opts).resolve(request) -> {code}|{link}|null
// opts: timeoutMs (default 600000), pollMs (5000), graceMs (1000: tolerance for Date headers rounded
// to the second), logger (createLogger), consumed (a Set-like {has, add} of message ids, shared when
// several resolvers read one mailbox), now, sleep, adapters.
export function createVerificationResolver(messageSource,{timeoutMs=600000,pollMs=5000,graceMs=1000,logger=createLogger(),
 consumed=new Set(),now=()=>Date.now(),sleep=sleepMs,adapters=ADAPTERS}={}){
 if(!messageSource||typeof messageSource.list!=='function')throw new Error('messageSource.list is required');
 const pending=new Set();

 // A message whose subject names several pending companies belongs to the longest one, so a request
 // for "Acme" never takes the code meant for a parallel "Acme Robotics" application.
 const ownsCompany=(req,subject)=>{
  if(!req.company)return true;
  const mine=normalizeCompany(req.company).length;
  for(const other of pending){
   if(other===req||other.platform!==req.platform||!other.company)continue;
   if(normalizeCompany(other.company).length>mine&&subjectHasCompany(subject,other.company))return false;
  }
  return true;
 };

 const candidates=(req,adapter,messages,fromMs)=>{
  const out=[];
  for(const msg of messages||[]){
   if(!msg||msg.id==null||consumed.has(String(msg.id)))continue;
   const at=toMs(msg.date);
   if(!(at>=fromMs))continue;
   if(!adapter.sender(senderAddress(msg.from),req))continue;
   const subject=String(msg.subject||'');
   if(!adapter.subject(subject,req)||(adapter.companyScoped&&!ownsCompany(req,subject)))continue;
   const value=adapter.extract(msg,req);
   if(value)out.push({msg,at,value});
  }
  return out.sort((a,b)=>a.at-b.at||String(a.msg.id).localeCompare(String(b.msg.id)));
 };

 async function resolve(request){
  const req={...request,platform:String(request?.platform||'').toLowerCase()};
  const adapter=adapters[req.platform];
  const base={platform:req.platform,kind:req.kind,purpose:req.purpose||null,company:req.company||null};
  if(!adapter||(req.kind&&req.kind!==adapter.kind)){logger.log('email_verification_unsupported',base);return null;}
  const requested=toMs(req.requested_at??now());
  if(!Number.isFinite(requested)){logger.log('email_verification_bad_request',base);return null;}
  if(!adapter.key(req)){logger.log('email_verification_unscoped',base);return null;}
  const fromMs=requested-graceMs;
  const key=adapter.key(req);
  // Two parallel jobs with the same scope (same Greenhouse company or Workday tenant) cannot be told
  // apart by their emails; each still gets a distinct message, but the operator should avoid it.
  for(const other of pending)if(other.platform===req.platform&&adapters[other.platform]?.key(other)===key){logger.log('email_verification_shared_scope',base);break;}
  const deadline=now()+timeoutMs;
  pending.add(req);
  try{
   logger.log('email_verification_waiting',base);
   for(;;){
    let messages=[];
    try{messages=await messageSource.list({after:new Date(fromMs).toISOString(),query:adapter.query(req)});}
    catch(e){logger.log('email_verification_source_error',{...base,error:String(e?.message||e)});}
    // No await between choosing and consuming, so parallel resolves cannot take the same message.
    const [hit]=candidates(req,adapter,messages,fromMs);
    if(hit){
     consumed.add(String(hit.msg.id));
     for(const v of Object.values(hit.value))logger.addSecret(String(v));
     logger.log('email_verification_matched',{...base,message_id:String(hit.msg.id)});
     return hit.value;
    }
    const left=deadline-now();
    if(left<=0)break;
    await sleep(Math.min(pollMs,left));
   }
   logger.log('email_verification_timeout',base);
   return null;
  }finally{pending.delete(req);}
 }

 return {resolve,consumed,pending};
}

// The engine's emailVerification callback backed by a message source; providers use it unchanged.
export function createEmailVerification(messageSource,opts={}){
 const resolver=createVerificationResolver(messageSource,opts);
 const callback=req=>resolver.resolve(req);
 callback.resolver=resolver;
 return callback;
}

// In-memory message source for tests and operator handoff. `query` is honoured only for `from:` tokens;
// the resolver re-checks every rule, so a source may return a superset.
export function memoryMessageSource(initial=[]){
 const messages=[...initial];
 return {
  add(...m){messages.push(...m);},
  async list({after,query}={}){
   const afterMs=after?toMs(after):-Infinity;
   const froms=[...String(query||'').matchAll(/\bfrom:(\S+)/gi)].map(m=>m[1].toLowerCase()).filter(Boolean);
   return messages.filter(m=>toMs(m.date)>=afterMs&&froms.every(f=>senderAddress(m.from).includes(f))).map(m=>({...m}));
  }
 };
}
