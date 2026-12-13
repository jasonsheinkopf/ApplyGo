// Operator screening engine: proposes HARD FILTER / LIGHT SCREEN rejections for saved pending
// candidates and routes everything else to a human or agent reviewer ("UNDECIDED").
//
// The engine knows no person. Every pattern, threshold and reason comes from the person's screening
// pack, stored in their database (job_search_profile.screening_rules) and read with the ApplyGo MCP tool
// get_screening_rules (see screening.mjs). With no stored pack nothing is screened out: every job goes to
// review. scripts/operator/fixtures/screening-rules.example.json is a complete fictional example.
//
// Pack (schema_version 1):
// {schema_version: 1, label?, preferred_days?: number,
//  tags?: [{field: 'title'|'location'|'company'|'desc', pattern, flags?, text}],
//  rules: [Rule, ...]}                 // evaluated in order; the first rule that fires decides
// Rule is a pattern rule or a builtin:
//  pattern rule: {id, action: 'hard_filter'|'light_screen'|'review', reason?, tag?,
//                 when: Condition | [Condition, ...]}            // any listed condition
//  Condition:    {title_any?, title_all?, title_none?, desc_any?, desc_none?, location_any?, location_none?,
//                 company_any?}  each a regex string or a list of regex strings
//                 (`_all` needs every pattern, `_any` at least one, `_none` none of them).
//  builtin:      {id, builtin: 'freshness', max_age_days, reason}
//                {id, builtin: 'geography', allow, wide, non_us, us?, split?, wide_none?, reason}
//                (split: a regex that cuts a multi-location string into segments, so allow and wide are judged per
//                 segment; wide_none: a segment that matches wide but also wide_none, such as remote limited to a
//                 state outside the allowed area, is not wide. non_us and us are checked on the whole string:
//                 a non-US place rejects unless an allowed or US location is also listed.)
//                {id, builtin: 'experience_years', min_years, max_years?, pattern?, soft_context?, soft_window?, action?, reason}
//                (without pattern, the engine reads "N+ years", "N or more years", "at least / minimum of N years" and
//                 ranges (lower bound) near work context, and plain "N years" next to "experience"; it skips
//                 "years of age", "N years ago" and company history. pattern: a legacy regex whose group 1 is the
//                 year count. soft_window: [chars before, chars after] searched for soft_context wording such as
//                 "preferred", which cancels the match)
// A pack-level `default` ({action, reason}) decides items no rule matched; without one they are UNDECIDED.
// Reasons may use {title} {company} {location} {age} {years} {match}.

// The pack validator is shared with the ApplyGo MCP server (update_screening_rules), so a stored pack is
// always one this engine can run.
import {compilePolicy} from '../../neon/functions/src/applygo-mcp/screening-pack.mjs';
export {compilePolicy,EMPTY_POLICY,ACTIONS} from '../../neon/functions/src/applygo-mcp/screening-pack.mjs';

const field=(job,name)=>name==='desc'?String(job.desc||''):String(job[name]??'').trim();
const test=(list,s,mode)=>mode==='all'?list.every(re=>re.test(s)):list.some(re=>re.test(s));
function matches(cond,job){
 for(const k of Object.keys(cond)){
  const [name,mode]=k.split('_');const s=field(job,name);
  const hit=test(cond[k],s,mode==='all'?'all':'any');
  if(mode==='none'?hit:!hit)return false;
 }
 return true;
}
const fill=(text,job,extra={})=>String(text||'').replace(/\{(\w+)\}/g,(m,k)=>k in extra?String(extra[k]):k==='title'?field(job,'title'):k in job?String(job[k]??''):m);

// Years-of-experience requirement. Ranges read as their lower bound ("2-5 years" is 2); "N+", "N or more", "at least N"
// and "minimum of N" count near any work context, plain "N years" only next to "experience". Soft wording nearby cancels.
const YEARS_RE=/(?<![\d.]\s*(?:-|–|to)\s*)(?<![\d.])\b(?:(at least|a minimum of|minimum of|minimum|min\.|no less than)\s+)?(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?\s*(\+|plus\b)?\s*(or more\s+|or greater\s+)?years?\b(?:'|’)?/gi;
const YEARS_WORK=/\b(experience|experienced|engineering|engineer|developing|development|building|build|shipping|professional(?:ly)?|industry|working|work|hands-on|programming|coding|software|leading|designing|deploying|relevant|related|post-?grad(?:uate)?|full-?time|as an?\s|in an?\s[^.;:!?\n]{0,40}?\b(?:role|position|capacity|environment|setting|function)\b)/i;
const YEARS_NOT_REQ=/^\s*(?:of\s+)?(?:age|old)\b|^\s*(?:ago|later|from now|warranty|history|in business)\b/i;
const YEARS_HISTORY=/\b(we|we've|we're|our|us|has been|have been|has helped|has grown)\b/i;
const YEARS_HISTORY_BEFORE=/\b(founded|in business|history|track record|anniversary|celebrat\w*)\b[^.]{0,30}$|\b(for|over|in)\s+(?:the\s+)?(?:past|last)\s*$/i;
function legacyYears(D,{min_years,max_years,soft_context,pattern,soft_window}){
 for(const m of D.matchAll(pattern)){
  const n=Number(m[1]);if(!(n>=min_years&&n<=max_years))continue;
  const around=D.slice(Math.max(0,m.index-soft_window[0]),m.index+m[0].length+soft_window[1]);
  if(soft_context&&soft_context.test(around))continue;
  return {years:n,match:m[0].slice(0,90)};
 }
 return null;
}
export function requiredYears(desc,{min_years,max_years=19,soft_context,pattern=null,soft_window=[250,40]}){
 const D=String(desc||'');
 if(pattern)return legacyYears(D,{min_years,max_years,soft_context,pattern,soft_window});
 for(const m of D.matchAll(YEARS_RE)){
  const [all,qualifier,lower,upper,plus,orMore]=m;const n=Number(lower);
  if(!(n>=min_years&&n<=max_years))continue;
  const end=m.index+all.length,after=D.slice(end,end+120);
  if(YEARS_NOT_REQ.test(after)||YEARS_HISTORY_BEFORE.test(D.slice(Math.max(0,m.index-60),m.index)))continue;
  const clause=after.match(/^[^.;!?\n]*/)[0].slice(0,80);
  const work=clause.match(YEARS_WORK),history=clause.match(YEARS_HISTORY);
  if(history&&(!work||history.index<work.index))continue;   // "for 10 years we have been building ..."
  const marked=qualifier||plus||orMore||upper;
  const x=clause.search(/\bexperience\b/i),exp=x>=0&&x<=60;
  const ok=work&&marked||exp||qualifier&&/^\s*(?:of|in|as|with)\b/i.test(after);
  if(!ok)continue;
  const tail=exp?x+10:work?work.index+work[0].length:Math.min(clause.length,24);
  if(soft_context&&soft_context.test(D.slice(Math.max(0,m.index-soft_window[0]),end+tail+soft_window[1])))continue;
  return {years:n,match:(all+clause.slice(0,tail)).trim().slice(0,90)};
 }
 return null;
}

function decision(stage,reason){return {stage,outcome:'rejected',reason};}
function runBuiltin(rule,job){
 if(rule.builtin==='freshness'){
  // A low-confidence provider date (e.g. Dover's record-creation time) is not a publication date.
  if(job.date_confidence==='low')return null;
  if(Number(job.age)>rule.max_age_days)return {action:'hard_filter',reason:fill(rule.reason,job)};
  return null;
 }
 if(rule.builtin==='geography'){
  const loc=field(job,'location');
  const segments=rule.split?loc.split(rule.split).map(s=>s.trim()).filter(Boolean):[];
  const parts=segments.length?segments:[loc];
  const allowed=parts.some(s=>rule.allow.some(re=>re.test(s)));
  if(!allowed&&!rule.us.test(loc)&&rule.non_us.test(loc))return {action:'hard_filter',reason:fill(rule.reason,job)};
  const wide=parts.some(s=>rule.wide.test(s)&&!rule.wide_none?.test(s));
  if(!(allowed||wide))return {action:'hard_filter',reason:fill(rule.reason,job)};
  return null;
 }
 if(rule.builtin==='experience_years'){
  const hit=requiredYears(job.desc,rule);
  return hit?{action:rule.action,reason:fill(rule.reason,job,hit)}:null;
 }
 return null;
}

// One job -> {decision} | {undecided: {tag, tags, rule}}.
export function screenJob(job,policy){
 for(const rule of policy.rules){
  let fired=null;
  if(rule.builtin)fired=runBuiltin(rule,job);
  else if(rule.when.some(c=>matches(c,job)))fired={action:rule.action,reason:fill(rule.reason,job),tag:rule.tag};
  if(!fired)continue;
  if(fired.action==='review')return {undecided:{rule:rule.id,tag:fired.tag||rule.id,tags:jobTags(job,policy)}};
  return {decision:{...decision(fired.action,fired.reason),rule:rule.id}};
 }
 if(policy.default){
  if(policy.default.action==='review')return {undecided:{rule:'default',tag:'default',tags:jobTags(job,policy)}};
  return {decision:{...decision(policy.default.action,fill(policy.default.reason,job)),rule:'default'}};
 }
 return {undecided:{rule:null,tag:'unmatched',tags:jobTags(job,policy)}};
}
export function jobTags(job,policy){
 const out=policy.tags.filter(t=>t.re.test(field(job,t.field))).map(t=>t.text);
 if(policy.preferred_days!=null&&Number(job.age)>policy.preferred_days)out.unshift(`older than ${policy.preferred_days}d`);
 return out;
}

// Overrides: {<job id or id prefix>: decision | "HF:reason" | "LS:reason" | "reason"} from the reviewer.
export function overrideDecision(job,overrides={}){
 const key=Object.keys(overrides).find(k=>k&&String(job.id).startsWith(k));
 if(!key)return null;
 const v=overrides[key];
 if(typeof v==='string'){
  if(v.startsWith('HF:'))return decision('hard_filter',v.slice(3).trim());
  return decision('light_screen',v.replace(/^LS:/,'').trim());
 }
 if(!v||!['hard_filter','light_screen','deep_review'].includes(v.stage)||!v.outcome||!v.reason)throw new Error(`override ${key}: stage, outcome and reason are required`);
 return v;
}

export function screenQueue(queue,pack,overrides={}){
 // A raw pack carries schema_version; a compiled policy does not.
 const policy='schema_version' in pack?compilePolicy(pack):pack;
 const decisions={},undecided=[],counts={};
 for(const job of queue){
  const o=overrideDecision(job,overrides);
  const r=o?{decision:{...o,rule:'override'}}:screenJob(job,policy);
  if(r.decision){decisions[job.id]=r.decision;const k=`${r.decision.stage}:${r.decision.outcome}`;counts[k]=(counts[k]||0)+1;}
  else undecided.push({job,...r.undecided});
 }
 return {decisions,undecided,counts};
}

export function undecidedLine({job,tag,tags}){
 const bits=[job.id.slice(0,8),`${job.age}d`,job.company,'|',String(job.title||'').trim(),'|',String(job.location||'').trim(),'|',job.salary||'',`[${tag}]`,...(tags||[]).map(t=>`[${t}]`)];
 return 'UNDECIDED '+bits.join(' ');
}

// Saved candidate row (get_run_ingestion / get_jobs) -> compact queue item.
const ENTITY={'&lt;':'<','&gt;':'>','&quot;':'"','&amp;':'&','&#39;':"'"};
// Numeric entities and &nbsp; survive the named pass (often double-encoded as &amp;#43;), so "5&#43; years"
// would otherwise slip past the experience-years rules.
const decodeNumeric=s=>s.replace(/&#(\d+);|&#x([0-9a-f]+);/gi,(m,d,h)=>{const n=d?Number(d):parseInt(h,16);return n>0&&n<=0x10ffff?String.fromCodePoint(n):m}).replace(/&nbsp;/g,' ');
export const stripHtml=s=>decodeNumeric(String(s||'').replace(/<[^>]+>/g,' ').replace(/&(lt|gt|quot|amp|#39);/g,m=>ENTITY[m])).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
export function queueItem(row,{now=Date.now(),descLimit=20000}={}){
 const p=row.description_snapshot?.raw_payload||{};
 const lever=!row.source_posted_at&&p.createdAt;
 const when=row.source_posted_at||(lever?new Date(p.createdAt).toISOString():null)||row.posted_at||row.discovered_at;
 return {
  id:row.id,run:row.description_snapshot?._ats_ingest_run_id||null,
  age:when?Math.floor((now-Date.parse(when))/864e5):null,
  date_basis:lever?'lever_created_at':row.source_posted_at?'source_posted_at':row.posted_at?'posted_at':'discovered_at',
  date_confidence:row.source_posted_at?(row.description_snapshot?._ats_source_posted_at_confidence||null):null,
  company:row.company,title:row.title,location:String(row.location||'').trim(),
  salary:[row.salary_min,row.salary_max].filter(Boolean).join('-')||null,url:row.url,
  desc:stripHtml(row.description||p.content||p.descriptionPlain).slice(0,descLimit),
 };
}
