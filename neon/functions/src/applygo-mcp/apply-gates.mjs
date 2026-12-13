// Careful-apply gates (docs/automation/auto-apply.md#apply-gates). lease_application_task is the only
// path an apply agent may use to get a job, and it hands out a job only when every gate below passes.
// The gates live in person_workspace.config.auto_apply next to `enabled` and are set by the owner with
// update_auto_apply. This module is pure: the service loads the facts (candidates, recent applications
// and live leases, the local day and week starts) and this module decides, so every gate is testable
// without a database.
export const APPLY_GATES_CONTRACT='apply_gates_v1';

// Each gate key: default, type and allowed range. Stored values outside a spec make the whole policy
// invalid, and an invalid policy leases nothing (fail closed) until the owner fixes it.
export const APPLY_GATE_SPECS={
 requires_owner_approval:{default:true,type:'boolean'},
 min_fit:{default:85,type:'integer',min:0,max:100},
 max_posting_age_days:{default:60,type:'integer',min:1,max:365},
 min_description_chars:{default:800,type:'integer',min:0,max:20000},
 daily_cap:{default:3,type:'integer',min:0,max:200},
 weekly_cap:{default:10,type:'integer',min:0,max:1000},
 company_max_per_14_days:{default:1,type:'integer',min:0,max:20},
 company_max_per_90_days:{default:2,type:'integer',min:0,max:50},
 duplicate_window_days:{default:180,type:'integer',min:30,max:730},
 senior_title_max_years:{default:3,type:'integer',min:0,max:10},
 rejection_cooldown_days:{default:60,type:'integer',min:0,max:365},
 timezone:{default:'UTC',type:'timezone'}
};
export const APPLY_GATE_KEYS=Object.keys(APPLY_GATE_SPECS);
export const APPLY_GATE_DEFAULTS=Object.fromEntries(APPLY_GATE_KEYS.map(k=>[k,APPLY_GATE_SPECS[k].default]));
// Refusal codes, in evaluation order. Every reason that applies is reported, not only the first.
export const APPLY_GATE_REASONS={
 gate_config_invalid:'A stored gate in person_workspace.config.auto_apply is invalid; nothing is leased until the owner fixes it with update_auto_apply.',
 owner_rejected:'The owner rejected this job for applying (description_snapshot._apply_rejected_at).',
 operator_block:'The owner or an operator recorded a reason not to apply to this job (description_snapshot._apply_block_reason).',
 not_owner_approved:'The owner has not approved this job for applying (description_snapshot._apply_approved_at).',
 fit_below_min:'fit_score is missing or below min_fit.',
 posting_too_old:'The posting is older than max_posting_age_days.',
 description_too_short:'The stored job description is shorter than min_description_chars.',
 senior_title:'The title is senior-level and the job has no stored evidence of a minimum of senior_title_max_years years or fewer.',
 duplicate_application:'An application or live lease already exists for this job, or for the same company, title and location within duplicate_window_days.',
 company_14_day_limit:'company_max_per_14_days applications or live leases to this company in the last 14 days.',
 company_90_day_limit:'company_max_per_90_days applications or live leases to this company in the last 90 days.',
 company_recent_rejection:'This company rejected an application from the person within rejection_cooldown_days (0 turns the gate off).',
 daily_cap_reached:'daily_cap applications and live leases today (person timezone).',
 weekly_cap_reached:'weekly_cap applications and live leases in the last 7 local days, today included.'
};
export const SENIOR_TITLE_RE=/\b(senior|sr\.?|staff|lead|principal|manager|director|head)\b/i;
const DAY=86400000;

export function isTimeZone(v){
 if(typeof v!=='string'||!v||v.length>64||!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(v))return false;
 try{new Intl.DateTimeFormat('en-US',{timeZone:v});return true;}catch{return false;}
}
// Returns the problem with one gate value, or null when it is valid.
export function gateValueProblem(key,value){
 const spec=APPLY_GATE_SPECS[key];
 if(!spec)return 'unknown_gate';
 if(spec.type==='boolean')return typeof value==='boolean'?null:'expected_boolean';
 if(spec.type==='timezone')return isTimeZone(value)?null:'expected_iana_timezone';
 if(typeof value!=='number'||!Number.isInteger(value))return 'expected_integer';
 return value<spec.min||value>spec.max?`out_of_range_${spec.min}_${spec.max}`:null;
}
// The effective gates: stored values over defaults. `invalid` lists stored keys that fail their spec.
export function resolveApplyGates(policy){
 const p=policy&&typeof policy==='object'&&!Array.isArray(policy)?policy:{};
 const gates={...APPLY_GATE_DEFAULTS},invalid=[];
 for(const k of APPLY_GATE_KEYS){
  if(p[k]===undefined)continue;
  const problem=gateValueProblem(k,p[k]);
  if(problem)invalid.push({key:k,problem});else gates[k]=p[k];
 }
 return {gates,invalid};
}

// Identity normalization. Case, punctuation, accents and common legal suffixes do not make a new employer;
// case and punctuation do not make a new title or location.
export function normalizeText(v){
 return String(v??'').normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim();
}
const COMPANY_SUFFIX=new Set(['inc','incorporated','llc','ltd','limited','corp','corporation','co','company','plc','gmbh','ag','sa','the']);
export function normalizeCompany(v){
 const words=normalizeText(v).split(' ').filter(Boolean);
 while(words.length>1&&COMPANY_SUFFIX.has(words[words.length-1]))words.pop();
 while(words.length>1&&words[0]==='the')words.shift();
 return words.join(' ');
}
export function sameCompany(a,b){
 if(a.company_id&&b.company_id&&a.company_id===b.company_id)return true;
 const x=normalizeCompany(a.company),y=normalizeCompany(b.company);
 return !!x&&x===y;
}
const normUrl=(u)=>{
 if(typeof u!=='string'||!u.trim())return null;
 try{const x=new URL(u.trim());return `${x.hostname.toLowerCase().replace(/^www\./,'')}${x.pathname.replace(/\/+$/,'').toLowerCase()}${x.search}`;}catch{return u.trim().toLowerCase();}
};
// The same posting: the same job row, the same identity key, or the same job URL.
export function sameJob(a,b){
 if(a.job_id&&b.job_id&&a.job_id===b.job_id)return true;
 if(a.job_identity_key&&b.job_identity_key&&a.job_identity_key===b.job_identity_key)return true;
 const x=normUrl(a.url),y=normUrl(b.url);
 return !!x&&x===y;
}
const time=(v)=>{if(v==null||v==='')return null;const t=v instanceof Date?v.getTime():Date.parse(v);return Number.isFinite(t)?t:null;};
const num=(v)=>{if(v==null||v===''||typeof v==='boolean')return null;const n=Number(v);return Number.isFinite(n)?n:null;};
const set=(v)=>typeof v==='string'?v.trim().length>0:v!=null&&v!==false;
const REJECTED_STATUS='rejected';
// When the company rejected a history application: its rejected_at (the latest rejection event, else
// updated_at for a rejected status). A rejected status with no usable time counts as rejected now (fail safe).
export function rejectionTime(h,now){
 if(!h||h.kind==='lease')return null;
 const t=time(h.rejected_at);
 if(t!=null)return t;
 return String(h.status??'').trim().toLowerCase()===REJECTED_STATUS?now:null;
}
// An operator- or owner-recorded reason not to apply (description_snapshot._apply_block_reason), or null.
export function applyBlockReason(job){
 const v=job?.apply_block_reason;
 return typeof v==='string'&&v.trim()?v.trim():null;
}
export function postedAt(job){
 return time(job.source_posted_at)??time(job.posted_at)??time(job.first_seen_at)??time(job.discovered_at);
}
// Evidence that a senior-looking title is open to the person: a stored minimum years requirement no higher
// than senior_title_max_years (description_snapshot._experience_years_required, or the latest review's
// selection_dimensions.experience_years_required).
export function seniorityProblem(job,maxYears){
 if(!SENIOR_TITLE_RE.test(String(job.title??'')))return null;
 const years=num(job.experience_years_required);
 return years!=null&&years>=0&&years<=maxYears?null:'senior_title';
}

// Decides every candidate.
//  candidates: leasable jobs, best first: {task_id?, job_id, company, company_id, title, location, url,
//   job_identity_key, fit_score, description_chars, source_posted_at, posted_at, first_seen_at,
//   discovered_at, apply_approved_at, apply_rejected_at, apply_block_reason, experience_years_required}
//  history: submitted applications and live leases: {kind:'application'|'lease', job_id, company,
//   company_id, title, location, url, job_identity_key, at, status, rejected_at}
//  window: {now, day_start, week_start} as Date, ISO string or epoch ms.
export function evaluateApplyGates({policy,candidates=[],history=[],window}){
 const {gates,invalid}=resolveApplyGates(policy);
 const now=time(window?.now)??Date.now();
 const dayStart=time(window?.day_start)??now-(now%DAY);
 const weekStart=time(window?.week_start)??dayStart-6*DAY;
 const past=history.map(h=>({...h,t:time(h.at)})).filter(h=>h.t!=null);
 const usedToday=past.filter(h=>h.t>=dayStart).length;
 const usedWeek=past.filter(h=>h.t>=weekStart).length;
 const caps={timezone:gates.timezone,
  daily:{cap:gates.daily_cap,used:usedToday,remaining:Math.max(0,gates.daily_cap-usedToday),window_start:new Date(dayStart).toISOString()},
  weekly:{cap:gates.weekly_cap,used:usedWeek,remaining:Math.max(0,gates.weekly_cap-usedWeek),window_start:new Date(weekStart).toISOString()}};
 const dupSince=now-gates.duplicate_window_days*DAY;
 const decisions=candidates.map(c=>{
  const reasons=[];
  if(invalid.length)reasons.push('gate_config_invalid');
  if(set(c.apply_rejected_at))reasons.push('owner_rejected');
  if(applyBlockReason(c))reasons.push('operator_block');
  if(gates.requires_owner_approval&&!set(c.apply_approved_at))reasons.push('not_owner_approved');
  const fit=num(c.fit_score);
  if(fit==null||fit<gates.min_fit)reasons.push('fit_below_min');
  const posted=postedAt(c);
  if(posted==null||now-posted>gates.max_posting_age_days*DAY)reasons.push('posting_too_old');
  if((num(c.description_chars)??0)<gates.min_description_chars)reasons.push('description_too_short');
  const senior=seniorityProblem(c,gates.senior_title_max_years);
  if(senior)reasons.push(senior);
  const others=past.filter(h=>!(c.task_id&&h.task_id&&h.task_id===c.task_id));
  const key=(x)=>`${normalizeText(x.title)}|${normalizeText(x.location)}`;
  if(others.some(h=>sameJob(c,h)||(h.t>=dupSince&&sameCompany(c,h)&&key(c)===key(h))))reasons.push('duplicate_application');
  const company=others.filter(h=>sameCompany(c,h));
  if(company.filter(h=>h.t>=now-14*DAY).length>=gates.company_max_per_14_days)reasons.push('company_14_day_limit');
  if(company.filter(h=>h.t>=now-90*DAY).length>=gates.company_max_per_90_days)reasons.push('company_90_day_limit');
  if(gates.rejection_cooldown_days>0&&company.some(h=>{const r=rejectionTime(h,now);return r!=null&&r>=now-gates.rejection_cooldown_days*DAY;}))reasons.push('company_recent_rejection');
  if(usedToday>=gates.daily_cap)reasons.push('daily_cap_reached');
  if(usedWeek>=gates.weekly_cap)reasons.push('weekly_cap_reached');
  return {task_id:c.task_id??null,job_id:c.job_id,company:c.company??null,title:c.title??null,fit_score:fit,eligible:reasons.length===0,reasons};
 });
 const by_reason={};
 for(const d of decisions)for(const r of d.reasons)by_reason[r]=(by_reason[r]||0)+1;
 const eligible=decisions.filter(d=>d.eligible);
 return {contract:APPLY_GATES_CONTRACT,gates,invalid_gates:invalid,caps,candidates:decisions.length,eligible:eligible.length,
  blocked:decisions.length-eligible.length,by_reason,decisions};
}
// The compact refusal report lease_application_task returns with task=null, and get_application_tasks shows.
export function gateSummary(evaluation,{sample=10}={}){
 const {decisions,...rest}=evaluation;
 return {...rest,blocked_jobs:decisions.filter(d=>!d.eligible).slice(0,sample).map(d=>({task_id:d.task_id,job_id:d.job_id,company:d.company,title:d.title,fit_score:d.fit_score,reasons:d.reasons}))};
}
