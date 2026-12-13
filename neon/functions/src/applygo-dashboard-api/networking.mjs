// Alumni networking on the dashboard (#1377). Reads are scoped to the person dashboardData already
// authorized; writes go through public.applygo_dashboard_network_action_for_device (see index.ts).
export const NETWORK_STATUSES=['queued','invited','accepted','messaged','met','ignored','withdrawn','skipped'];
// POST action -> RPC action. Anything else is refused before the database is called.
export const NETWORK_ACTIONS={network_mark_invited:'invited',network_mark_accepted:'accepted',network_mark_heads_up:'heads_up'};
// owner_required (migration 030): a viewer grant may read Networking, but only an owner grant may mark contacts.
export const NETWORK_ERROR_STATUS={contact_not_found:404,application_not_found:404,invalid_contact_status:409,contact_not_connected:409,contact_not_at_company:409,application_job_mismatch:409,owner_required:403};
export const NETWORK_ERROR_MESSAGES={owner_required:'Only an owner device can update networking. This device is paired as a viewer.'};
const JOB_CONTACTS_SHOWN=12,QUEUE_LIMIT=50,INVITED_LIMIT=50,COMPANIES_LIMIT=20;
const NEXT_STEP_ORDER={send_applied_heads_up:0,send_connection_invite_now:1,wait_for_connection:2};
const n=v=>Number(v)||0;

// "Today" for the invite queue is the browser's calendar day when it sends one within a day of the
// server's; otherwise the UTC day (the dashboard API stores no person timezone).
export function networkToday(value,now=Date.now()){
  const utc=new Date(now).toISOString().slice(0,10);
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return utc;
  const t=Date.parse(value+'T00:00:00Z');
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==value)return utc;
  return Math.abs(t-Date.parse(utc+'T00:00:00Z'))<=86400000?value:utc;
}

const ids=rows=>[...new Set((rows||[]).map(r=>r&&r.id!=null?String(r.id):'').filter(Boolean))];

// Adds `network` to each listed job that has contacts: counts plus the best-status contacts first.
export async function jobNetwork(sql,person,jobs){
  const list=ids(jobs);if(!list.length)return;
  let rows;
  try{
    rows=await sql`select job_id::text job_id,contacts_total,contacts_connected,contacts_pending,contacts_queued,contacts
      from career.v_job_contacts where person_id=${person} and contacts_total>0 and job_id=any(${list}::uuid[])`;
  }catch(e){console.error('applygo_dashboard_job_network',e?.message);return}
  const byJob=new Map(rows.map(r=>[String(r.job_id),r]));
  for(const job of jobs){
    const r=byJob.get(String(job.id));if(!r)continue;
    const contacts=Array.isArray(r.contacts)?r.contacts:[];
    job.network={total:n(r.contacts_total),connected:n(r.contacts_connected),pending:n(r.contacts_pending),queued:n(r.contacts_queued),
      contacts:contacts.slice(0,JOB_CONTACTS_SHOWN).map(c=>({contact_id:c.contact_id,name:c.name,headline:c.headline,status:c.status,linkedin_url:c.linkedin_url}))};
  }
}

// Adds `outreach` (possibly empty) to each listed application: contacts at that company with no heads-up sent.
export async function applicationOutreach(sql,person,applications){
  const list=ids(applications);if(!list.length)return;
  let rows;
  try{
    rows=await sql`select application_id::text application_id,job_id::text job_id,contact_id::text contact_id,full_name,headline,linkedin_url,contact_status,next_step
      from career.v_network_outreach_due where person_id=${person} and application_id=any(${list}::uuid[])`;
  }catch(e){console.error('applygo_dashboard_application_outreach',e?.message);return}
  const byApp=new Map();
  for(const r of rows){const k=String(r.application_id);if(!byApp.has(k))byApp.set(k,[]);byApp.get(k).push(r)}
  for(const app of applications){
    app.outreach=(byApp.get(String(app.id))||[])
      .sort((a,b)=>(NEXT_STEP_ORDER[a.next_step]??9)-(NEXT_STEP_ORDER[b.next_step]??9)||String(a.full_name||'').localeCompare(String(b.full_name||'')))
      .map(({application_id,...r})=>r);
  }
}

// First-contact records (playbooks/outreach/network-outreach.md) live in network_contact.metadata.outreach, written by the
// ApplyGo MCP tools record_outreach_sent (at send time) and record_outreach_draft (optional pre-drafts). The dashboard shows the hook, its evidence links, the post-check
// flag and the follow-up DM. A note without that record predates the contract and is flagged for a rewrite.
export const OUTREACH_CONTRACT='outreach_first_contact_v1';
export function outreachSummary(o){
  if(!o||typeof o!=='object'||o.contract!==OUTREACH_CONTRACT)return null;
  const https=u=>typeof u==='string'&&/^https:\/\//i.test(u)?u:null;
  return {hook_type:typeof o.hook_type==='string'?o.hook_type:null,needs_post_check:o.needs_post_check!==false,
    followup_dm:typeof o.followup_dm==='string'&&o.followup_dm.trim()?o.followup_dm:null,
    evidence:(Array.isArray(o.hook_evidence)?o.hook_evidence:[]).slice(0,5).filter(e=>e&&typeof e==='object')
      .map(e=>({kind:String(e.kind||''),snippet:typeof e.snippet==='string'?e.snippet.slice(0,240):null,url:https(e.url)}))};
}
const withOutreach=({outreach,total_count,...r})=>{const o=outreachSummary(outreach);return {...r,outreach:o,legacy_draft:!!r.note_draft&&!o}};
// Notes are written at send time (playbooks/outreach/linkedin-outreach-agent.md): a queued contact with no note_draft is
// waiting for that, and any hook record left from a cleared draft is not shown as if it were current.
const queueRow=r=>{const x=withOutreach(r);return x.note_draft?{...x,write_at_send_time:false}:{...x,outreach:null,write_at_send_time:true}};

// The Networking view: today's invite queue, pipeline counts, invited contacts and companies to search.
// LinkedIn only: email contacts (metadata.channel email, playbooks/outreach/email-outreach.md) have their own work list.
export async function networkingView(sql,person,requestedToday){
  const today=networkToday(requestedToday);
  const queue=await sql`select id::text contact_id,full_name,headline,company_name,region,linkedin_url,note_draft,planned_send_date::text planned_send_date,metadata->'outreach' outreach,count(*) over() total_count
    from career.network_contact where person_id=${person} and status='queued' and planned_send_date<=${today}::date and coalesce(metadata->>'channel','linkedin')<>'email'
    order by planned_send_date,created_at,id limit ${QUEUE_LIMIT}`;
  const counts=await sql`select status,count(*)::int n from career.network_contact where person_id=${person} and coalesce(metadata->>'channel','linkedin')<>'email' group by status`;
  const invited=await sql`select id::text contact_id,full_name,headline,company_name,linkedin_url,invited_at,metadata->'outreach' outreach,count(*) over() total_count
    from career.network_contact where person_id=${person} and status='invited' and coalesce(metadata->>'channel','linkedin')<>'email'
    order by invited_at nulls last,created_at,id limit ${INVITED_LIMIT}`;
  const companies=await sql`select company,fit_jobs::int fit_jobs,best_fit,has_application
    from career.v_network_companies_to_search where person_id=${person}
    order by has_application desc nulls last,fit_jobs desc,best_fit desc nulls last,company limit ${COMPANIES_LIMIT}`;
  const [due]=await sql`select count(*)::int n from career.v_network_outreach_due where person_id=${person} and next_step='send_applied_heads_up'
    and contact_id not in (select id from career.network_contact where person_id=${person} and metadata->>'channel'='email')`;
  const status_counts=Object.fromEntries(NETWORK_STATUSES.map(s=>[s,0]));
  for(const r of counts)status_counts[r.status]=n(r.n);
  return {today,status_counts,contacts_total:Object.values(status_counts).reduce((a,b)=>a+b,0),
    invite_queue:queue.map(queueRow),invite_queue_total:queue.length?n(queue[0].total_count):0,
    invited:invited.map(r=>{const {legacy_draft,...x}=withOutreach(r);return x}),invited_total:invited.length?n(invited[0].total_count):0,
    heads_up_due:n(due?.n),
    companies_to_search:companies.map(r=>({company:r.company,fit_jobs:n(r.fit_jobs),best_fit:r.best_fit==null?null:Number(r.best_fit),has_application:!!r.has_application}))};
}
