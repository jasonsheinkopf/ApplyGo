// Email outreach (playbooks/outreach/email-outreach.md): first emails and one follow-up to people who published their
// own address (a "Who is hiring" post, a job post, their site, GitHub, a paper or talk). Unlike a LinkedIn
// first touch, the address was published so people would write, so an email may name the role and link the
// person's work. The owner approves every batch before it is sent; ApplyGo records what was sent. This
// module is pure: it validates contacts and messages before any write.
import {OUTREACH_BANNED,OUTREACH_CLAIMS,OUTREACH_DISCOURAGED} from './outreach.mjs';
import {checkRegion,checkSegment,resolveNetworkingSettings,NETWORKING_DEFAULTS} from './networking-settings.mjs';

export const EMAIL_OUTREACH_CONTRACT='email_outreach_v1';
export const EMAIL_CONTACT_SOURCES=['hn_whos_hiring','job_post','company_site','personal_site','github','paper_or_talk','owner_supplied'];
export const EMAIL_STAGES=['first','followup'];
export const EMAIL_HOOK_TYPES=['published_invite','open_role','post','company_news','event','shared_background','alumni'];
export const EMAIL_EVIDENCE_KINDS=['invite','role','post','company_news','event','education','experience','profile'];
// first_emails_per_24h is the product default; a person's own limit is email_daily_limit in their networking
// settings (networking-settings.mjs), read with emailDailyLimit.
export const EMAIL_LIMITS={first_emails_per_24h:NETWORKING_DEFAULTS.email_daily_limit,emails_per_contact:2,followup_min_days:7,adds_per_24h:25,
 subject_min:5,subject_max:90,body_min:120,body_max:1500,links_max:3,evidence_max:5,snippet_max:240,
 full_name_max:200,title_max:300,company_name_max:200,location_max:120,notes_max:1000,post_max_age_days:180,
 sent_at_max_age_days:30,sent_at_future_minutes:10,summary_max:300};
// The person's first-email limit per 24 hours: networking.email_daily_limit (a stored person_workspace.config
// value or resolved settings), else the product default.
export function emailDailyLimit(networking){
 return resolveNetworkingSettings(networking).email_daily_limit;
}
const HOOK_EVIDENCE={published_invite:['invite'],open_role:['role'],post:['post'],company_news:['company_news'],event:['event'],
 shared_background:['education','experience','profile'],alumni:['education']};
// Evidence that must cite the page it came from.
const URL_KINDS=['invite','role','post','company_news','event'];
// LinkedIn first-touch rules that do not apply to an email to a published address: naming the role and the
// person's own links are the point of it, and a relocation line is a fact a hiring contact needs.
const EMAIL_ALLOWED=['job_ask','link_or_attachment','travel_or_location','meeting_ask','referral_ask'];
export const EMAIL_BANNED=[
 ['mass_template',/\bdear (sir|madam|sir or madam|hiring (manager|team)|recruiter)\b|\bto whom it may concern\b|\bi hope this (e-?mail|message|note) finds you\b|\bi am writing to (express|apply)\b/i],
 ['calendar_link',/\bcalendly\b|\bcal\.com\/|\bsavvycal\b|\bbook (a )?(time|slot) on my calendar\b/i],
 ['attachment',/\b(attached|attaching|attachment|enclosed)\b/i],
 ['pressure',/\b(urgent(ly)?|asap|as soon as possible|time[- ]sensitive|following up again|circling back again|bumping this)\b/i],
 ['referral_ask',/\breferr?al\b|\brefer me\b|\b(put|pass) in a (good )?word\b/i]
];
export const EMAIL_SIGNATURE_LINKS=/https?:\/\/[^\s)>\]]+/gi;
const ADDRESS=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
// Role inboxes that are fine only when a job post or "Who is hiring" post says to apply there.
const ROLE_INBOX=/^(info|hello|contact|sales|support|admin|team|office|press|marketing|help)@/i;

const clean=v=>typeof v==='string'?v.replace(/[ \t]+/g,' ').replace(/\s*\n\s*\n\s*/g,'\n\n').replace(/[ \t]*\n[ \t]*/g,'\n').trim():'';
const isoDay=v=>{if(typeof v!=='string'||!v.trim())return null;const t=Date.parse(v);return Number.isFinite(t)?new Date(t).toISOString():null};
const httpsUrl=v=>{try{const u=new URL(String(v));return u.protocol==='https:'?u.href:null}catch{return null}};
export function normalizeEmailAddress(v){const s=typeof v==='string'?v.trim().toLowerCase():'';return ADDRESS.test(s)&&s.length<=254?s:null}

// Evidence items shared by contacts and messages: {kind, snippet, url?, observed_at?}.
function checkEvidence(raw,{field,kinds,now,errors,required=true}){
 const out=[],err=(code,extra={})=>errors.push({code,...extra});
 if(raw==null){if(required)err('hook_evidence_required',{field});return out}
 if(!Array.isArray(raw)){err('invalid_evidence',{field});return out}
 if(raw.length>EMAIL_LIMITS.evidence_max)err('too_much_evidence',{field,detail:`at most ${EMAIL_LIMITS.evidence_max}`});
 raw.slice(0,EMAIL_LIMITS.evidence_max).forEach((item,i)=>{
  const f=`${field}[${i}]`;
  if(!item||typeof item!=='object'||Array.isArray(item))return err('invalid_evidence',{field:f});
  const kind=item.kind,snippet=clean(item.snippet);
  if(!kinds.includes(kind))return err('invalid_evidence_kind',{field:f,detail:`one of ${kinds.join(', ')}`});
  if(!snippet||snippet.length>EMAIL_LIMITS.snippet_max)return err('invalid_evidence_snippet',{field:f,detail:`1-${EMAIL_LIMITS.snippet_max} characters`});
  const url=item.url==null?null:httpsUrl(item.url);
  if(item.url!=null&&!url)return err('invalid_evidence_url',{field:f,detail:'an https URL'});
  if(URL_KINDS.includes(kind)&&!url)return err('evidence_url_required',{field:f,detail:`a ${kind} item cites its page`});
  const observed=item.observed_at==null?null:isoDay(item.observed_at);
  if(item.observed_at!=null&&!observed)return err('invalid_evidence_observed_at',{field:f});
  if(kind==='post'||kind==='company_news'){
   if(!observed)return err('evidence_date_required',{field:f,detail:'observed_at is the post or article date'});
   const days=(now-Date.parse(observed))/86400000;
   if(days<-1)return err('evidence_date_in_future',{field:f});
   if(days>EMAIL_LIMITS.post_max_age_days)return err('evidence_too_old',{field:f,detail:`older than ${EMAIL_LIMITS.post_max_age_days} days`});
  }
  out.push({kind,snippet,...(url?{url}:{}),...(observed?{observed_at:observed}:{})});
 });
 return out;
}

// A person to email. The address must appear on email_source_url, a page the person or their company
// published; addresses are never guessed from a name pattern or probed against a mail server.
// settings are the person's resolved networking settings (region and segment lists); see checkNetworkContact.
export function checkEmailContact(input,{now=Date.now(),settings=null}={}){
 const a=input&&typeof input==='object'?input:{},errors=[];
 const err=(code,extra={})=>errors.push({code,...extra});
 const text=(key,max,required=false)=>{const v=a[key];if(v==null){if(required)err(`${key}_required`,{field:key});return null}
  const s=typeof v==='string'?clean(v):'';if(!s||s.length>max){err(`invalid_${key}`,{field:key,detail:`1-${max} characters`});return null}return s};
 const full_name=text('full_name',EMAIL_LIMITS.full_name_max,true);
 const email=normalizeEmailAddress(a.email);
 if(!email)err('invalid_email',{field:'email',detail:'the address exactly as published'});
 const source=EMAIL_CONTACT_SOURCES.includes(a.source)?a.source:null;
 if(!source)err('invalid_source',{field:'source',detail:`one of ${EMAIL_CONTACT_SOURCES.join(', ')}`});
 const email_source_url=httpsUrl(a.email_source_url);
 if(!email_source_url&&source!=='owner_supplied')err('email_source_url_required',{field:'email_source_url',detail:'the https page where this address is published'});
 if(email&&ROLE_INBOX.test(email)&&!['hn_whos_hiring','job_post','owner_supplied'].includes(source))
  err('role_inbox_not_invited',{field:'email',detail:'a shared inbox is only for a job or hiring post that says to apply there'});
 const title=text('title',EMAIL_LIMITS.title_max),company_name=text('company_name',EMAIL_LIMITS.company_name_max,true);
 const location=text('location',EMAIL_LIMITS.location_max),notes=text('notes',EMAIL_LIMITS.notes_max);
 const role_url=a.role_url==null?null:httpsUrl(a.role_url);
 if(a.role_url!=null&&!role_url)err('invalid_role_url',{field:'role_url',detail:'an https URL'});
 const g=checkSegment(a.segment,settings),r=checkRegion(a.region,settings);
 if(g.error)errors.push(g.error);
 if(r.error)errors.push(r.error);
 const segment=a.segment==null?'email_outreach':g.segment,region=r.region;
 const evidence=checkEvidence(a.relationship_evidence,{field:'relationship_evidence',kinds:EMAIL_EVIDENCE_KINDS,now,errors,required:false});
 return {ok:errors.length===0,errors,contact:{full_name,email,source,email_source_url,title,company_name,location,region,notes,role_url,segment,
  metadata:{channel:'email',email,email_source:source,email_source_url,...(role_url?{role_url}:{}),...(location?{location}:{}),
   contact_add:{contract:EMAIL_OUTREACH_CONTRACT,relationship_evidence:evidence,added_at:new Date(now).toISOString()}}}};
}
export function normalizeEmailContact(input,options){
 const r=checkEmailContact(input,options);
 if(!r.ok)throw Object.assign(new Error('email_contact_rejected'),{status:400,details:{errors:r.errors,
  action:'Add only an address the person or their company published, with the page it appears on (playbooks/outreach/email-outreach.md). Nothing was written.'}});
 return r.contact;
}

// A first email or the one follow-up. Returns {ok, errors, warnings, stage, subject, body, record}.
export function checkEmailMessage(input,{now=Date.now()}={}){
 const a=input&&typeof input==='object'?input:{},errors=[],warnings=[];
 const err=(code,extra={})=>errors.push({code,...extra}),warn=(code,extra={})=>warnings.push({code,...extra});
 const stage=EMAIL_STAGES.includes(a.stage)?a.stage:null;
 if(!stage)err('invalid_stage',{field:'stage',detail:`one of ${EMAIL_STAGES.join(', ')}`});
 const subject=typeof a.subject==='string'?clean(a.subject).replace(/\n/g,' '):'';
 const body=typeof a.body==='string'?clean(a.body):'';
 if(subject.length<EMAIL_LIMITS.subject_min||subject.length>EMAIL_LIMITS.subject_max)err('invalid_subject',{field:'subject',detail:`${EMAIL_LIMITS.subject_min}-${EMAIL_LIMITS.subject_max} characters`});
 if(body.length<(stage==='followup'?40:EMAIL_LIMITS.body_min))err('body_too_short',{field:'body',detail:'say who you are, why them, and one easy next step'});
 if(body.length>EMAIL_LIMITS.body_max)err('body_too_long',{field:'body',detail:`${body.length} > ${EMAIL_LIMITS.body_max} characters`});
 const hook=EMAIL_HOOK_TYPES.includes(a.hook_type)?a.hook_type:null;
 if(!hook)err('invalid_hook_type',{field:'hook_type',detail:`one of ${EMAIL_HOOK_TYPES.join(', ')}`});
 const evidence=checkEvidence(a.hook_evidence,{field:'hook_evidence',kinds:EMAIL_EVIDENCE_KINDS,now,errors});
 const kinds=new Set(evidence.map(e=>e.kind));
 if(hook&&!HOOK_EVIDENCE[hook].some(k=>kinds.has(k)))err('unverified_hook',{field:'hook_evidence',detail:`a ${hook} hook needs evidence of kind ${HOOK_EVIDENCE[hook].join(' or ')}`});
 const text=`${subject}\n${body}`;
 for(const [code,re] of OUTREACH_BANNED){if(EMAIL_ALLOWED.includes(code))continue;const m=text.match(re);if(m&&!errors.some(e=>e.code===code))err(code,{match:m[0].trim().slice(0,60)})}
 for(const [code,re] of EMAIL_BANNED){
  // A job or hiring post that says to send a resume is the one place a resume may be attached.
  if(code==='attachment'&&hook==='published_invite')continue;
  const m=text.match(re);if(m&&!errors.some(e=>e.code===code))err(code,{match:m[0].trim().slice(0,60)});
 }
 for(const [code,need,re] of OUTREACH_CLAIMS){const m=text.match(re);if(m&&!need.some(k=>kinds.has(k))&&!errors.some(e=>e.code===code))err(code,{match:m[0].trim().slice(0,60),detail:`needs hook_evidence of kind ${need.join(' or ')}`})}
 const links=body.match(EMAIL_SIGNATURE_LINKS)||[];
 if(links.length>EMAIL_LIMITS.links_max)err('too_many_links',{field:'body',detail:`at most ${EMAIL_LIMITS.links_max} links (the person's own work)`});
 for(const [code,re] of OUTREACH_DISCOURAGED){const m=body.match(re);if(m)warn(code,{match:m[0].trim().slice(0,60)})}
 if((body.match(/\?/g)||[]).length>2)warn('many_questions',{detail:'one easy question reads better'});
 if(stage==='followup'&&body.length>600)warn('long_followup',{detail:'a follow-up is two or three sentences'});
 let sentAt=new Date(now).toISOString();
 if(a.sent_at!=null){
  const t=typeof a.sent_at==='string'?Date.parse(a.sent_at):NaN;
  if(!Number.isFinite(t)||t>now+EMAIL_LIMITS.sent_at_future_minutes*60000||now-t>EMAIL_LIMITS.sent_at_max_age_days*86400000)err('invalid_sent_at',{field:'sent_at',detail:`an ISO 8601 time within the last ${EMAIL_LIMITS.sent_at_max_age_days} days`});
  else sentAt=new Date(t).toISOString();
 }
 return {ok:errors.length===0,errors,warnings,stage,subject,body,sent_at:sentAt,
  record:{contract:EMAIL_OUTREACH_CONTRACT,stage,hook_type:hook,hook_evidence:evidence,subject,warnings:warnings.map(w=>w.code)}};
}
export function normalizeEmailMessage(input,options){
 const r=checkEmailMessage(input,options);
 if(!r.ok)throw Object.assign(new Error('email_message_rejected'),{status:400,details:{errors:r.errors,warnings:r.warnings,
  action:'Fix what details.errors lists (playbooks/outreach/email-outreach.md) and check again with check_email_message. Nothing was written.'}});
 return r;
}

// Whether a contact can take an email of `stage` now; null when it can. `sent` is the contact's sent email
// touches (newest first) and `replied` whether any reply is recorded.
export function emailStageRefusal(contact,stage,sent,{now=Date.now(),replied=false}={}){
 if(contact?.metadata?.channel!=='email')return {code:'email_contact_not_email',status:409,action:'This contact is not an email contact; add the person with add_email_contact.'};
 if(['ignored','withdrawn','skipped'].includes(contact.status))return {code:'email_contact_closed',status:409,action:'This contact was ignored, withdrawn or skipped; do not email them.'};
 if(replied)return {code:'email_already_replied',status:409,action:'They replied; the owner answers from here, not this workflow.'};
 if(sent.length>=EMAIL_LIMITS.emails_per_contact)return {code:'email_contact_limit',status:409,action:`At most ${EMAIL_LIMITS.emails_per_contact} emails per person (one first email, one follow-up).`};
 if(stage==='first')return sent.length?{code:'email_already_sent',status:409,action:'A first email is already recorded; the next one is the follow-up.'}:null;
 if(!sent.length)return {code:'email_not_started',status:409,action:'Send the first email before a follow-up.'};
 const days=(now-Date.parse(sent[0].sent_at))/86400000;
 if(days<EMAIL_LIMITS.followup_min_days)return {code:'email_followup_too_soon',status:409,action:`Wait at least ${EMAIL_LIMITS.followup_min_days} days after the first email (about five business days).`};
 return null;
}
