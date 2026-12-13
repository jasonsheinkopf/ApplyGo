// First-contact outreach (playbooks/outreach/network-outreach.md, playbooks/outreach/linkedin-outreach-agent.md): a connection
// note (<=300 characters) or a follow-up DM (<=600). ApplyGo never sends anything; the person or their
// browser agent sends on LinkedIn. This module is pure: it validates and normalizes a message so that
// record_outreach_draft, check_outreach_message and record_outreach_sent refuse banned patterns and
// unverified claims before any write.
import {checkRegion,checkSegment,NETWORKING_LIMITS} from './networking-settings.mjs';
export const OUTREACH_CONTRACT='outreach_first_contact_v1';
export const OUTREACH_HOOK_TYPES=['alumni','shared_background','same_field','post','company_news','event'];
export const OUTREACH_EVIDENCE_KINDS=['education','experience','profile','post','company_news','mutual_connection','event'];
export const OUTREACH_LIMITS={connection_note_max:300,followup_dm_max:600,evidence_max:5,snippet_max:240,post_recent_days:90,post_max_age_days:180};
// The evidence a hook type must cite. Profile facts (school, employer, field) come from the contact's
// LinkedIn profile; post and company-news hooks need the exact post or article.
const HOOK_EVIDENCE={alumni:['education'],shared_background:['education','experience','profile'],same_field:['profile','experience'],post:['post'],company_news:['company_news'],event:['event']};
// An event hook (owner policy 2026-10-20) writes to someone who organizes a community or event the person
// plans to attend. It cites the organizer or event page, and only it may say the person plans to be in the
// area (travel_or_location); meeting, referral and job asks stay refused.
const HOOK_ALLOWS={event:['travel_or_location']};

// Banned in every first-contact message. Each entry is [code, pattern]; the first match is reported.
export const OUTREACH_BANNED=[
 // Travel, visits and relocation lines ("I'll be in Riverton in May").
 ['travel_or_location',/\b(i'?ll|i will|i'?m going to|going to|gonna|i'?m gonna|we'?ll)\s+be\s+(in|visiting|around|out in|down in|up in|at)\b/i],
 ['travel_or_location',/\b(coming|heading|travel+ing|flying|headed)\s+(out\s+|down\s+|up\s+|over\s+|back\s+)?to\b/i],
 ['travel_or_location',/\b(visiting|in town|trip|travel+ing|my travels|relocat\w*|while i'?m (in|out|there|around))\b/i],
 ['travel_or_location',/\b[Mm]oving back\b|\b[Mm]oving to (the )?[A-Z][a-z]/],
 ['travel_or_location',/\b(next|this) (week|month|spring|summer|fall|autumn|winter)\b.*\b(in|around|visit\w*)\b|\bin (january|february|march|april|may|june|july|august|september|october|november|december)\b(?=[.!,]?\s*$|[.!,]\s)/i],
 // Meeting, call and coffee asks.
 ['meeting_ask',/\b(coffee|lunch|drinks?|beers?|happy hour)\b/i],
 ['meeting_ask',/\b(a |quick |short |brief |15|20|30|10)[- ]?(min(ute)?s?[- ])?(call|chat|zoom|meeting)\b/i],
 ['meeting_ask',/\b(phone|video|zoom|teams|google meet|hangouts?) (call|chat)\b|\b(hop|jump) on\b|\bcalendly\b|\bpick your brain\b/i],
 ['meeting_ask',/\bmeet (up|you|in person|sometime|for)\b|\bmeeting up\b|\bcatch up\b|\bget together\b/i],
 ['meeting_ask',/\b(would you be|are you|if you'?re) (free|available) (to|for)\b|\bdo you have (time|a few minutes|\d+ minutes)\b|\b(find|grab|book) (a )?time\b/i],
 // Referral and job asks.
 ['referral_ask',/\breferr?al\b|\brefer me\b|\b(put|pass) in a (good )?word\b|\b(forward|pass along|share) my (resume|cv|application|profile)\b|\b(put|get) me in touch with\b/i],
 ['job_ask',/\b(are you|is your team|is the team) hiring\b|\bany (open )?(roles|openings|positions)\b|\bconsider me\b|\bhelp me (get|land)\b/i],
 // Links and attachments: the first message carries none.
 ['link_or_attachment',/https?:\/\/|\bwww\.|\b[\w-]+\.(com|io|ai|dev|org|net|co)\/\S*/i],
 ['link_or_attachment',/\b(attached|attaching|attachment|my (resume|cv|portfolio|résumé))\b/i],
 // Flattery cliches.
 ['flattery',/\b(huge|big)( [\w.-]+)? fan\b|\b(impressive|amazing|incredible|stellar) (background|profile|career|journey|work)\b|\b(truly|really|so) inspiring\b|\bi admire\b|\bhope this (message )?finds you well\b|\bthought leader\b/i],
 // Stalker-ish or personal detail.
 ['too_personal',/\b(all|every one|each) of your (posts|activity|comments)\b|\b(i )?(looked|went|scrolled|dug) (through|into) your\b|\byour (wife|husband|partner|kids?|children|family|son|daughter|home|house|address|vacation|holiday|wedding|birthday)\b/i],
 // Template residue.
 ['unfilled_placeholder',/\{\{|\}\}|\[(name|first name|company|post|topic|role|title)\]|<(name|company)>|\bTODO\b|\bXXX\b|\blorem ipsum\b/i]
];
// Generic praise reads as filler; it is reported as a warning, not refused.
export const OUTREACH_DISCOURAGED=[
 ['generic_praise',/\b(is|are|looks|sounds|seems) (so |really |very |truly |super )?(impressive|amazing|awesome|incredible|fascinating|exciting|cool|great)\b|\bhigh on my list\b|\bright up my alley\b/i],
 ['exclamation_heavy',/!.*!/]
];
// Claims that are fine only with matching evidence (also used by email-outreach.mjs).
export const OUTREACH_CLAIMS=[
 ['unverified_post_reference',['post','company_news'],/\b(your|you'?re) (recent |latest |last )?(post|article|talk|write-?up|blog|newsletter|thread|video|podcast|comment|paper|announcement)\b|\byou (wrote|posted|shared|mentioned|said|published|presented)\b|\bsaw your\b/i],
 // Shared-school claims: "fellow alum", "we both studied at ...", "we're both <school> grads", or a school
 // nickname after "fellow" ("fellow Otter", "fellow NT alum"). Generic on purpose: no school is hard-coded.
 ['unverified_alumni_claim',['education'],/\bfellow (alum\w*|grads?|graduates?|classmates?)\b|\b(we|you and i) (both )?(went to|studied at|graduated from|attended)\b|\bboth (went to|studied at|graduated from|attended)\b|\bwe'?re both [\w .&'-]{0,40}\b(alum\w*|grads?|graduates?)\b/i],
 ['unverified_alumni_claim',['education'],/\b[Ff]ellow ([A-Z][a-z]+|[A-Z]{2,6} (alum\w*|grads?|students?))\b/],
 // Mixed-case school nicknames ("fellow LakeU", "fellow McKinley"), a school name before alum/grad ("fellow
 // Lakeshore engineering alum", "I'm a Lakeshore grad too"), any alum/alumni word, class years and "same school".
 ['unverified_alumni_claim',['education'],/\b[Ff]ellow ([A-Z][a-z]+[A-Z]\w*|Mc[A-Z]\w*)\b|\b[Ff]ellow [A-Z][\w&.'-]*( [\w&.'-]+){0,3} (alum\w*|grads?|graduates?|classmates?|students?)\b|\b(a|an) [A-Z][\w&.'-]*( [\w&.'-]+){0,3} (grads?|graduates?)\b/],
 ['unverified_alumni_claim',['education'],/\b(alum|alums|alumni|alumnus|alumna|alumnae|alma mater)\b|\bclass of '?\d{2}(\d{2})?\b|\bsame (school|university|college|alma mater)\b/i],
 ['unverified_mutual_claim',['mutual_connection'],/\bmutual (connections?|friends?)\b|\b(suggested|recommended) (that )?i (reach out|connect|contact)\b|\bintroduced (me|us)\b/i]
];

const clean=v=>typeof v==='string'?v.replace(/[ \t]+/g,' ').replace(/\s*\n\s*/g,'\n').trim():'';
const isoDay=v=>{if(typeof v!=='string'||!v.trim())return null;const t=Date.parse(v);return Number.isFinite(t)?new Date(t).toISOString():null};

export function scanOutreachText(text){
 const hits=[];
 for(const [code,re] of OUTREACH_BANNED){const m=text.match(re);if(m&&!hits.some(h=>h.code===code))hits.push({code,match:m[0].trim().slice(0,60)})}
 return hits;
}

// Returns {ok, errors, warnings, draft}. errors/warnings are [{code, field?, match?, detail?}].
export function checkOutreachDraft(input,{now=Date.now()}={}){
 const a=input&&typeof input==='object'?input:{},errors=[],warnings=[];
 const err=(code,extra={})=>errors.push({code,...extra}),warn=(code,extra={})=>warnings.push({code,...extra});
 const note=clean(a.connection_note),dm=clean(a.followup_dm);
 if(a.connection_note!=null&&typeof a.connection_note!=='string')err('invalid_connection_note',{field:'connection_note'});
 if(a.followup_dm!=null&&typeof a.followup_dm!=='string')err('invalid_followup_dm',{field:'followup_dm'});
 if(!note&&!dm)err('outreach_message_required',{detail:'Give connection_note, followup_dm, or both.'});
 if(note.length>OUTREACH_LIMITS.connection_note_max)err('connection_note_too_long',{field:'connection_note',detail:`${note.length} > ${OUTREACH_LIMITS.connection_note_max} characters`});
 if(dm.length>OUTREACH_LIMITS.followup_dm_max)err('followup_dm_too_long',{field:'followup_dm',detail:`${dm.length} > ${OUTREACH_LIMITS.followup_dm_max} characters`});
 const hook=a.hook_type;
 const allowed=HOOK_ALLOWS[hook]||[];
 for(const [field,text] of [['connection_note',note],['followup_dm',dm]])if(text)for(const h of scanOutreachText(text))if(!allowed.includes(h.code))err(h.code,{field,match:h.match});

 if(!OUTREACH_HOOK_TYPES.includes(hook))err('invalid_hook_type',{field:'hook_type',detail:`one of ${OUTREACH_HOOK_TYPES.join(', ')}`});
 const evidence=[];
 if(a.hook_evidence!=null&&!Array.isArray(a.hook_evidence))err('invalid_hook_evidence',{field:'hook_evidence'});
 const rawEvidence=Array.isArray(a.hook_evidence)?a.hook_evidence:[];
 if(rawEvidence.length>OUTREACH_LIMITS.evidence_max)err('too_much_hook_evidence',{field:'hook_evidence',detail:`at most ${OUTREACH_LIMITS.evidence_max}`});
 rawEvidence.slice(0,OUTREACH_LIMITS.evidence_max).forEach((raw,i)=>{
  const field=`hook_evidence[${i}]`;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return err('invalid_hook_evidence',{field});
  const kind=raw.kind,snippet=clean(raw.snippet);
  if(!OUTREACH_EVIDENCE_KINDS.includes(kind))return err('invalid_hook_evidence_kind',{field,detail:`one of ${OUTREACH_EVIDENCE_KINDS.join(', ')}`});
  if(!snippet||snippet.length>OUTREACH_LIMITS.snippet_max)return err('invalid_hook_evidence_snippet',{field,detail:`a short verified fact or quote reference, 1-${OUTREACH_LIMITS.snippet_max} characters`});
  let url=null;
  if(raw.url!=null){try{const u=new URL(String(raw.url));if(u.protocol!=='https:')throw 0;url=u.href}catch{return err('invalid_hook_evidence_url',{field,detail:'an https URL'})}}
  const observed=raw.observed_at==null?null:isoDay(raw.observed_at);
  if(raw.observed_at!=null&&!observed)return err('invalid_hook_evidence_observed_at',{field,detail:'an ISO 8601 date'});
  if(kind==='event'&&!url)return err('hook_evidence_url_required',{field,detail:'an event hook cites the organizer or event page URL'});
  if(kind==='post'||kind==='company_news'){
   if(!url)return err('hook_evidence_url_required',{field,detail:`a ${kind} hook cites the exact post or article URL`});
   if(!observed)return err('hook_evidence_date_required',{field,detail:'observed_at is the post or article date'});
   const days=(now-Date.parse(observed))/86400000;
   if(days<-1)return err('hook_evidence_date_in_future',{field});
   if(days>OUTREACH_LIMITS.post_max_age_days)return err('hook_evidence_too_old',{field,detail:`older than ${OUTREACH_LIMITS.post_max_age_days} days`});
   if(days>OUTREACH_LIMITS.post_recent_days)warn('hook_evidence_not_recent',{field,detail:`older than ${OUTREACH_LIMITS.post_recent_days} days`});
  }
  evidence.push({kind,snippet,...(url?{url}:{}),...(observed?{observed_at:observed}:{})});
 });
 const kinds=new Set(evidence.map(e=>e.kind));
 if(HOOK_EVIDENCE[hook]&&!HOOK_EVIDENCE[hook].some(k=>kinds.has(k)))err('unverified_hook',{field:'hook_evidence',detail:`a ${hook} hook needs evidence of kind ${HOOK_EVIDENCE[hook].join(' or ')}`});
 const text=[note,dm].filter(Boolean).join('\n');
 for(const [code,need,re] of OUTREACH_CLAIMS){const m=text.match(re);if(m&&!need.some(k=>kinds.has(k))&&!errors.some(e=>e.code===code))err(code,{match:m[0].trim().slice(0,60),detail:`needs hook_evidence of kind ${need.join(' or ')}`})}

 // Post check: false only when a post was cited or the recent posts were actually read.
 const postsChecked=a.posts_checked_at==null?null:isoDay(a.posts_checked_at);
 if(a.posts_checked_at!=null&&!postsChecked)err('invalid_posts_checked_at',{field:'posts_checked_at'});
 if(postsChecked&&Date.parse(postsChecked)>now+86400000)err('invalid_posts_checked_at',{field:'posts_checked_at',detail:'in the future'});
 const supported=kinds.has('post')||!!postsChecked;
 if(a.needs_post_check!=null&&typeof a.needs_post_check!=='boolean')err('invalid_needs_post_check',{field:'needs_post_check'});
 if(a.needs_post_check===false&&!supported)err('needs_post_check_unsupported',{field:'needs_post_check',detail:'set posts_checked_at after reading the recent posts, or cite a post'});
 const needsPostCheck=a.needs_post_check===true||!supported;

 for(const [field,text] of [['connection_note',note],['followup_dm',dm]])if(text)for(const [code,re] of OUTREACH_DISCOURAGED){const m=text.match(re);if(m)warn(code,{field,match:m[0].trim().slice(0,60)})}
 if(note&&(note.match(/\?/g)||[]).length>1)warn('connection_note_multiple_questions',{field:'connection_note'});
 if(dm&&!note)warn('followup_without_connection_note');
 const draft={contract:OUTREACH_CONTRACT,hook_type:OUTREACH_HOOK_TYPES.includes(hook)?hook:null,hook_evidence:evidence,
  connection_note:note||null,followup_dm:dm||null,needs_post_check:needsPostCheck,posts_checked_at:postsChecked};
 return {ok:errors.length===0,errors,warnings,draft};
}

// Throwing form for the MCP tool: a rejected draft is a 400 with every reason, before any write.
export function normalizeOutreachDraft(input,options){
 const r=checkOutreachDraft(input,options);
 if(!r.ok)throw Object.assign(new Error('outreach_draft_rejected'),{status:400,details:{errors:r.errors,warnings:r.warnings,
  action:'Rewrite the draft per playbooks/outreach/network-outreach.md: a light first touch anchored on a verified hook, no travel, meeting, referral or job asks, no links, connection note at most 300 characters. Nothing was written.'}});
 return r;
}

// A message written at send time and sent on LinkedIn (playbooks/outreach/linkedin-outreach-agent.md). Same rules as a
// draft: the text is checked as the connection note (stage connection) or the follow-up DM (stage followup),
// so check_outreach_message and record_outreach_sent refuse exactly what record_outreach_draft refuses.
export const OUTREACH_SENT_STAGES=['connection','followup'];
export const OUTREACH_SENT_LIMITS={notes_max:1000,sent_at_max_age_days:30,sent_at_future_minutes:10};
export function checkOutreachSent(input,{now=Date.now()}={}){
 const a=input&&typeof input==='object'?input:{},errors=[];
 const stage=OUTREACH_SENT_STAGES.includes(a.stage)?a.stage:null;
 if(!stage)errors.push({code:'invalid_stage',field:'stage',detail:`one of ${OUTREACH_SENT_STAGES.join(', ')}`});
 let sentAt=new Date(now).toISOString();
 if(a.sent_at!=null){
  const t=typeof a.sent_at==='string'?Date.parse(a.sent_at):NaN;
  if(!Number.isFinite(t))errors.push({code:'invalid_sent_at',field:'sent_at',detail:'an ISO 8601 time, or omit it for now'});
  else if(t>now+OUTREACH_SENT_LIMITS.sent_at_future_minutes*60000)errors.push({code:'invalid_sent_at',field:'sent_at',detail:'in the future'});
  else if(now-t>OUTREACH_SENT_LIMITS.sent_at_max_age_days*86400000)errors.push({code:'invalid_sent_at',field:'sent_at',detail:`older than ${OUTREACH_SENT_LIMITS.sent_at_max_age_days} days`});
  else sentAt=new Date(t).toISOString();
 }
 let notes=null;
 if(a.notes!=null){notes=typeof a.notes==='string'?clean(a.notes):'';if(!notes||notes.length>OUTREACH_SENT_LIMITS.notes_max)errors.push({code:'invalid_notes',field:'notes',detail:`1-${OUTREACH_SENT_LIMITS.notes_max} characters, or omit it`})}
 if(a.message!=null&&typeof a.message!=='string')errors.push({code:'invalid_message',field:'message'});
 const field=stage==='followup'?'followup_dm':'connection_note';
 // Written at send time means the recent activity was read just now, so the post check is cleared.
 const r=checkOutreachDraft({hook_type:a.hook_type,hook_evidence:a.hook_evidence,[field]:typeof a.message==='string'?a.message:'',
  posts_checked_at:sentAt},{now});
 const asMessage=e=>e.field==='connection_note'||e.field==='followup_dm'||e.code==='outreach_message_required'?{...e,field:'message',...(e.code==='outreach_message_required'?{detail:'the exact text that was sent'}:{})}:e;
 errors.push(...r.errors.map(asMessage));
 const warnings=r.warnings.filter(w=>w.code!=='followup_without_connection_note').map(asMessage);
 const message=r.draft[field];
 return {ok:errors.length===0,errors,warnings,stage,message,sent_at:sentAt,notes,
  record:{contract:OUTREACH_CONTRACT,stage,hook_type:r.draft.hook_type,hook_evidence:r.draft.hook_evidence,
   connection_note:stage==='connection'?message:null,followup_dm:stage==='followup'?message:null,
   needs_post_check:r.draft.needs_post_check,posts_checked_at:r.draft.posts_checked_at,sent:true,sent_at:sentAt,
   warnings:warnings.map(w=>w.code)}};
}
// Throwing form for record_outreach_sent: a refused message is a 400 with every reason, before any write.
export function normalizeOutreachSent(input,options){
 const r=checkOutreachSent(input,options);
 if(!r.ok)throw Object.assign(new Error('outreach_message_rejected'),{status:400,details:{errors:r.errors,warnings:r.warnings,
  action:'Fix what details.errors lists. Check every message with check_outreach_message before sending it on LinkedIn. If a message that breaks the rules was already sent, do not send more like it: mark the contact invited on the dashboard and report the exact text to the owner. Nothing was written.'}});
 return r;
}

// People the browser agent found on LinkedIn (playbooks/outreach/linkedin-outreach-agent.md, "Finding people"), added with
// add_network_contact. The contact is stored without any message: messages are written at send time. Region and
// segment are checked against the person's networking settings (networking-settings.mjs, person_workspace.config.networking):
// one of their lists when they set one, otherwise short free text (region) or a snake_case slug (segment). No place
// or group is named in code. source is free text in the table (it has no default), so it is validated here.
// connection_degree keeps the table's existing '1st'/'2nd'/'3rd' form.
export const NETWORK_CONTACT_CONTRACT='network_contact_add_v1';
export const NETWORK_CONTACT_SOURCES=['linkedin_alumni_search','linkedin_people_search','linkedin_connections','linkedin_profile','event_organizer'];
export const NETWORK_RELATIONSHIP_KINDS=['education','experience','profile','mutual_connections','event'];
export const NETWORK_CONTACT_LIMITS={full_name_max:200,region_max:NETWORKING_LIMITS.region_max,headline_max:300,company_name_max:200,location_max:120,notes_max:1000,evidence_max:5,snippet_max:240,adds_per_24h:50};
const DEGREES={1:'1st',2:'2nd',3:'3rd','1st':'1st','2nd':'2nd','3rd':'3rd'};

// https://www.linkedin.com/in/<slug>/ for any linkedin.com/in/<slug> form (http, mobile or country subdomain,
// trailing path, query or fragment). null for anything that is not a member profile URL.
export function normalizeLinkedInProfileUrl(v){
 if(typeof v!=='string')return null;
 let u;try{u=new URL(v.trim())}catch{return null}
 if(!['http:','https:'].includes(u.protocol)||!/^([a-z0-9-]+\.)?linkedin\.com$/i.test(u.hostname))return null;
 const m=/^\/in\/([^/]+)\/?/i.exec(u.pathname);if(!m)return null;
 let slug;try{slug=decodeURIComponent(m[1])}catch{return null}
 slug=slug.trim().toLowerCase();
 if(!/^[\p{L}\p{N}_-]{3,100}$/u.test(slug))return null;
 return `https://www.linkedin.com/in/${encodeURIComponent(slug)}/`;
}

// Returns {ok, errors, contact}. contact is the row to insert (status queued, or accepted for a 1st-degree
// connection so its first stage is a reconnect message) with the metadata to keep.
// settings are the person's resolved networking settings; without them (validation before any database read)
// region and segment are checked as free text, and the tool checks them again against the stored lists.
export function checkNetworkContact(input,{now=Date.now(),settings=null}={}){
 const a=input&&typeof input==='object'?input:{},errors=[],L=NETWORK_CONTACT_LIMITS;
 const err=(code,extra={})=>errors.push({code,...extra});
 const text=(field,max,required=false)=>{
  const v=a[field];
  if(v==null||v===''){if(required)err(`invalid_${field}`,{field,detail:'required'});return null}
  const s=typeof v==='string'?clean(v).replace(/\n/g,' '):'';
  if(!s||s.length>max){err(`invalid_${field}`,{field,detail:`1-${max} characters`});return null}
  return s;
 };
 const full_name=text('full_name',L.full_name_max,true),headline=text('headline',L.headline_max),company_name=text('company_name',L.company_name_max);
 const location=text('location',L.location_max),notes=text('notes',L.notes_max);
 // An event organizer is added from the organizer or event page, before anyone has opened their LinkedIn
 // profile: linkedin_url and connection_degree may be omitted until the browser agent finds the profile.
 const pending=a.source==='event_organizer'&&a.linkedin_url==null;
 const linkedin_url=pending?null:normalizeLinkedInProfileUrl(a.linkedin_url);
 if(!linkedin_url&&!pending)err('invalid_linkedin_url',{field:'linkedin_url',detail:'a LinkedIn member profile URL, https://www.linkedin.com/in/<slug>/'});
 const r=checkRegion(a.region,settings),g=checkSegment(a.segment,settings);
 if(r.error)errors.push(r.error);
 if(g.error)errors.push(g.error);
 const region=r.region,segment=g.segment;
 const source=NETWORK_CONTACT_SOURCES.includes(a.source)?a.source:null;
 if(!source)err('invalid_source',{field:'source',detail:`one of ${NETWORK_CONTACT_SOURCES.join(', ')}`});
 const connection_degree=Object.hasOwn(DEGREES,a.connection_degree)?DEGREES[a.connection_degree]:null;
 if(!connection_degree&&!(pending&&a.connection_degree==null))err('invalid_connection_degree',{field:'connection_degree',detail:'1, 2 or 3, as LinkedIn shows it on the profile'});
 let planned_send_date=null;
 if(a.planned_send_date!=null){
  const v=a.planned_send_date,t=typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?Date.parse(v+'T00:00:00Z'):NaN;
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==v)err('invalid_planned_send_date',{field:'planned_send_date',detail:'YYYY-MM-DD, or omit it'});
  else planned_send_date=v;
 }
 const evidence=[];let mutual_connections=null;
 const raw=Array.isArray(a.relationship_evidence)?a.relationship_evidence:null;
 if(!raw||!raw.length||raw.length>L.evidence_max)err('invalid_relationship_evidence',{field:'relationship_evidence',detail:`1-${L.evidence_max} items of {kind, snippet, url?} read from their profile`});
 (raw||[]).slice(0,L.evidence_max).forEach((e,i)=>{
  const field=`relationship_evidence[${i}]`;
  if(!e||typeof e!=='object'||Array.isArray(e))return err('invalid_relationship_evidence',{field});
  const kind=e.kind==='mutual_connection'?'mutual_connections':e.kind,snippet=clean(e.snippet);
  if(!NETWORK_RELATIONSHIP_KINDS.includes(kind))return err('invalid_relationship_evidence_kind',{field,detail:`one of ${NETWORK_RELATIONSHIP_KINDS.join(', ')}`});
  if(!snippet||snippet.length>L.snippet_max)return err('invalid_relationship_evidence_snippet',{field,detail:`a short fact as the profile shows it, 1-${L.snippet_max} characters`});
  let url=null;
  if(e.url!=null){try{const u=new URL(String(e.url));if(u.protocol!=='https:')throw 0;url=u.href}catch{return err('invalid_relationship_evidence_url',{field,detail:'an https URL'})}}
  if(kind==='event'&&!url)return err('invalid_relationship_evidence_url',{field,detail:'an event item cites the organizer or event page URL'});
  if(kind==='mutual_connections'){
   // The count exactly as LinkedIn shows it; mutual connections' names and profiles are not collected.
   const m=/^(\d{1,4})\s+(other\s+)?mutual connections?$/i.exec(snippet);
   if(!m)return err('invalid_mutual_connections_snippet',{field,detail:'the count only, as LinkedIn shows it: "3 mutual connections" (no names)'});
   mutual_connections=Number(m[1]);
  }
  evidence.push({kind,snippet,...(url?{url}:{})});
 });
 const kinds=new Set(evidence.map(e=>e.kind));
 // An alumni-search contact is added only after the shared school was read on their profile.
 if(source==='linkedin_alumni_search'&&!kinds.has('education'))err('alumni_contact_needs_education',{field:'relationship_evidence',detail:'cite the education entry on their profile that shows the shared school'});
 if(source==='event_organizer'&&!kinds.has('event'))err('event_contact_needs_event',{field:'relationship_evidence',detail:'cite the organizer or event page (kind event, with its https url) that names them'});
 if(source==='linkedin_connections'&&connection_degree&&connection_degree!=='1st')err('connections_source_is_first_degree',{field:'connection_degree',detail:'contacts from My Network > Connections are 1st-degree'});
 if(connection_degree==='1st'&&planned_send_date)err('planned_send_date_queued_only',{field:'planned_send_date',detail:'a 1st-degree connection takes a reconnect message, not a scheduled invite'});
 const connected=connection_degree==='1st';
 const contact={full_name,linkedin_url,headline,company_name,region,segment:segment??(connected?'existing_connection':null),source,connection_degree,
  status:connected?'accepted':'queued',planned_send_date,notes,
  metadata:{...(pending?{profile_pending:true}:{}),contact_add:{contract:NETWORK_CONTACT_CONTRACT,source,connection_degree,relationship_evidence:evidence,
   ...(mutual_connections!=null?{mutual_connections}:{}),...(location?{location}:{}),added_at:new Date(now).toISOString()},
   ...(connected?{already_connected:true}:{})}};
 return {ok:errors.length===0,errors,contact};
}
// Throwing form for add_network_contact: a refused contact is a 400 with every reason, before any write.
export function normalizeNetworkContact(input,options){
 const r=checkNetworkContact(input,options);
 if(!r.ok)throw Object.assign(new Error('network_contact_rejected'),{status:400,details:{errors:r.errors,
  action:'Fix what details.errors lists (playbooks/outreach/linkedin-outreach-agent.md, Finding people). Nothing was written.'}});
 return r.contact;
}
