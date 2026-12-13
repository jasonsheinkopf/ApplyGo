// "Don't apply" warnings on recommended job cards. A warning names the reason the careful-apply gates
// (neon/functions/src/applygo-mcp/apply-gates.mjs) refuse to lease the job, so the owner sees why a
// recommended job will never be applied to automatically:
//   operator_block            description_snapshot._apply_block_reason, shown verbatim
//   company_recent_rejection  the same company rejected an application within rejection_cooldown_days
//   owner_rejected            description_snapshot._apply_rejected_at ("Not now") with no block reason
// The company identity rules and the rejection time match the gates; web/tests/dashboard-apply-warning.test.mjs
// compares normalizeCompany with the gate module so the two cannot drift.

export const WARNING_CODES=Object.freeze(['operator_block','company_recent_rejection','owner_rejected']);
export const DEFAULT_REJECTION_COOLDOWN_DAYS=60,MAX_REJECTION_COOLDOWN_DAYS=365,BLOCK_REASON_LIMIT=300;
const DAY=86400000;
// The rejection signals public.applygo_dashboard_pipeline_stats and the apply gates use.
export const REJECTION_EVENT_SQL=`lower(e.event_type) in ('rejected','declined','not_selected','not_selected_by_employer')`;
// Card fields (job alias j): the block reason when it is a string, and the company id for identity matching.
export const WARNING_FIELDS_SQL=`case when jsonb_typeof(j.description_snapshot->'_apply_block_reason')='string' then nullif(left(btrim(j.description_snapshot->>'_apply_block_reason'),${BLOCK_REASON_LIMIT}),'') end apply_block_reason,j.company_id::text warning_company_id`;
// A job with a block reason is never awaiting approval.
export const NOT_BLOCKED_SQL=`(jsonb_typeof(j.description_snapshot->'_apply_block_reason') is distinct from 'string' or btrim(j.description_snapshot->>'_apply_block_reason')='')`;

function normalizeText(v){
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
  if(a.company_id&&b.company_id&&String(a.company_id)===String(b.company_id))return true;
  const x=normalizeCompany(a.company),y=normalizeCompany(b.company);
  return !!x&&x===y;
}

// The owner's rejection_cooldown_days (person_workspace.config.auto_apply), else the gate default.
// An invalid stored value falls back to the default instead of hiding warnings.
export function rejectionCooldownDays(policy){
  const v=policy&&typeof policy==='object'?policy.rejection_cooldown_days:undefined;
  return Number.isInteger(v)&&v>=0&&v<=MAX_REJECTION_COOLDOWN_DAYS?v:DEFAULT_REJECTION_COOLDOWN_DAYS;
}
const time=v=>{if(v==null||v==='')return null;const t=v instanceof Date?v.getTime():Date.parse(v);return Number.isFinite(t)?t:null};
export function warningDay(t){
  return new Date(t).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
}

// One warning for a job row, or null. rejections: [{company, company_id, rejected_at}] already limited to the
// cooldown window by the query; the window is checked again here so the function stands alone.
export function applyWarning(row,rejections=[],{now=Date.now(),cooldownDays=DEFAULT_REJECTION_COOLDOWN_DAYS}={}){
  if(!row||String(row.status||'').toLowerCase()!=='recommended')return null;
  const block=typeof row.apply_block_reason==='string'?row.apply_block_reason.trim().slice(0,BLOCK_REASON_LIMIT):'';
  if(block)return {code:'operator_block',message:block};
  if(cooldownDays>0){
    const job={company:row.company,company_id:row.warning_company_id??row.company_id};
    let hit=null;
    for(const r of rejections){
      const t=time(r.rejected_at)??(String(r.status??'').toLowerCase()==='rejected'?now:null);
      if(t==null||t<now-cooldownDays*DAY||!sameCompany(job,r))continue;
      if(!hit||t>hit.t)hit={t,company:r.company};
    }
    if(hit){const name=String(hit.company||row.company||'This company').trim();
      return {code:'company_recent_rejection',message:`${name} rejected you on ${warningDay(hit.t)}`,rejected_at:new Date(hit.t).toISOString()}}
  }
  if(row.apply_rejected_at)return {code:'owner_rejected',message:'You chose Not now'};
  return null;
}

// The person's applications a company rejected inside the cooldown window, with the job's company identity.
export async function recentRejections(sql,person,cooldownDays){
  if(!(cooldownDays>0))return [];
  return sql.unsafe(`select j.company,j.company_id::text company_id,rj.rejected_at
    from career.application a join career.job_posting j on j.id=a.job_id and j.person_id=a.person_id
    cross join lateral (select coalesce((select max(e.event_at) from career.application_event e where e.application_id=a.id and e.person_id=a.person_id and ${REJECTION_EVENT_SQL}),
      case when lower(coalesce(a.status,''))='rejected' then a.updated_at end) rejected_at) rj
    where a.person_id=$1 and rj.rejected_at>=now()-make_interval(days=>$2::int)
    order by rj.rejected_at desc limit 500`,[person,cooldownDays]);
}

// Loads what the warnings need once per request. A failure returns no rejections (block reasons and Not now
// still show) and is logged; the gates themselves never depend on the dashboard.
export async function warningContext(sql,person,now=Date.now()){
  let cooldownDays=DEFAULT_REJECTION_COOLDOWN_DAYS,rejections=[];
  try{const [w]=await sql.unsafe(`select config->'auto_apply' policy from career.person_workspace where person_id=$1 and active`,[person]);cooldownDays=rejectionCooldownDays(w?.policy)}
  catch(e){console.error('applygo_dashboard_apply_warning_policy',e?.message)}
  try{rejections=await recentRejections(sql,person,cooldownDays)}catch(e){console.error('applygo_dashboard_apply_warning_rejections',e?.message)}
  return {now,cooldownDays,rejections:rejections||[]};
}

// Adds apply_warning to each row and drops the helper fields.
export function withWarnings(rows,ctx){
  return (rows||[]).map(({apply_block_reason,warning_company_id,...row})=>({...row,
    apply_warning:applyWarning({...row,apply_block_reason,warning_company_id},ctx.rejections,{now:ctx.now,cooldownDays:ctx.cooldownDays})}));
}
