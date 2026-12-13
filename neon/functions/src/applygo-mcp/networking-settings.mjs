// A person's networking settings (playbooks/outreach/network-outreach.md, neon/migrations/037): the regions and
// segments their contacts are sorted by and their daily outreach limits. They live in
// career.person_workspace.config.networking, set with jsonb_set so the other config keys are never touched:
//
//   {regions: ["<place>", ...], segments: ["<slug>", ...], linkedin_daily_limit: <int>, email_daily_limit: <int>,
//    updated_at, updated_by}
//
// Nothing here names a place, a school or a group. With no regions set, a contact's region is short free text;
// with no segments set, any lowercase snake_case slug is a segment. With a list set, add_network_contact and
// add_email_contact accept only its values (plus the segments ApplyGo assigns itself). A limit that is not set
// is the product default below.
//
// get_networking_settings reads the settings back, with the values already in use on the person's contacts so
// an owner can turn them into a list. update_networking_settings is an owner write inside the MCP writer
// transaction (service.ts): it locks the workspace row, writes only when something changed and leaves one
// change_log row when it does.

export const NETWORKING_SETTINGS_CONTRACT='networking_settings_v1';
// Product defaults, the same for everyone: a slow pace keeps the person's accounts in good standing.
export const NETWORKING_DEFAULTS={linkedin_daily_limit:15,email_daily_limit:5};
export const NETWORKING_LIMITS={regions:30,segments:40,region_max:80,in_use:50,requested_by:200,rationale:1000,
 linkedin_daily_limit:{min:0,max:40},email_daily_limit:{min:0,max:25}};
export const NETWORKING_SETTING_FIELDS=['regions','segments','linkedin_daily_limit','email_daily_limit'];
export const SEGMENT_RE=/^[a-z][a-z0-9_]{1,39}$/;
// Segments ApplyGo assigns itself (a 1st-degree contact, an email contact, an event organizer). Always accepted.
export const BUILT_IN_SEGMENTS=['existing_connection','email_outreach','event_organizer'];

const isObject=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};

// A region as stored: one line, single spaces, 1-80 characters, no control characters. null when invalid.
export function cleanRegion(v){
 if(typeof v!=='string'||/[\u0000-\u001f\u007f]/.test(v.replace(/[\t\n\r]/g,' ')))return null;
 const s=v.replace(/\s+/g,' ').trim();
 return s&&s.length<=NETWORKING_LIMITS.region_max?s:null;
}
const limitValue=(v,key)=>Number.isInteger(v)&&v>=NETWORKING_LIMITS[key].min&&v<=NETWORKING_LIMITS[key].max?v:null;

// The effective settings from whatever is stored. A malformed stored value is ignored, never fatal.
export function resolveNetworkingSettings(stored){
 const s=isObject(stored)?stored:{};
 const regions=[],seen=new Set();
 for(const r of Array.isArray(s.regions)?s.regions:[]){const c=cleanRegion(r);if(c&&!seen.has(c.toLowerCase())){seen.add(c.toLowerCase());regions.push(c)}}
 const segments=[...new Set((Array.isArray(s.segments)?s.segments:[]).filter(x=>typeof x==='string'&&SEGMENT_RE.test(x)))];
 const linkedin=limitValue(s.linkedin_daily_limit,'linkedin_daily_limit'),email=limitValue(s.email_daily_limit,'email_daily_limit');
 return {regions:regions.slice(0,NETWORKING_LIMITS.regions),segments:segments.slice(0,NETWORKING_LIMITS.segments),
  linkedin_daily_limit:linkedin??NETWORKING_DEFAULTS.linkedin_daily_limit,email_daily_limit:email??NETWORKING_DEFAULTS.email_daily_limit,
  configured:{regions:regions.length>0,segments:segments.length>0,linkedin_daily_limit:linkedin!=null,email_daily_limit:email!=null}};
}

// region for a new contact. Returns {region, error}. With a configured list the value must match one entry
// (case and spacing do not matter; the list's spelling is stored); without one it is short free text.
export function checkRegion(value,settings){
 if(value==null)return {region:null};
 const s=settings||resolveNetworkingSettings(null),c=cleanRegion(value);
 if(s.regions.length){
  const hit=c&&s.regions.find(r=>r.toLowerCase()===c.toLowerCase());
  return hit?{region:hit}:{region:null,error:{code:'invalid_region',field:'region',allowed:s.regions,
   detail:`one of the person's networking regions (${s.regions.join(', ')}), or omit it and put the place in location`}};
 }
 return c?{region:c}:{region:null,error:{code:'invalid_region',field:'region',detail:`a short place name, 1-${NETWORKING_LIMITS.region_max} characters, or omit it`}};
}

// segment for a new contact. Returns {segment, error}. Always a lowercase snake_case slug; with a configured
// list it must be one of the list or a segment ApplyGo assigns itself.
export function checkSegment(value,settings){
 if(value==null)return {segment:null};
 const s=settings||resolveNetworkingSettings(null);
 if(typeof value!=='string'||!SEGMENT_RE.test(value))return {segment:null,error:{code:'invalid_segment',field:'segment',
  detail:s.segments.length?`one of ${s.segments.join(', ')}`:'a lowercase snake_case slug (2-40 characters) that names a group, not a person'}};
 if(s.segments.length&&!s.segments.includes(value)&&!BUILT_IN_SEGMENTS.includes(value))return {segment:null,error:{code:'invalid_segment',field:'segment',
  allowed:s.segments,detail:`one of the person's networking segments (${s.segments.join(', ')}), or omit it`}};
 return {segment:value};
}

// update_networking_settings input. Each field given is set; null (or [] for a list) clears it, so a list goes
// back to free text and a limit back to the product default. requested_by and rationale are required.
export function normalizeNetworkingSettingsUpdate(a){
 const requested_by=typeof a?.requested_by==='string'?a.requested_by.trim():'';
 const rationale=typeof a?.rationale==='string'?a.rationale.trim():'';
 if(!requested_by||requested_by.length>NETWORKING_LIMITS.requested_by||!rationale||rationale.length>NETWORKING_LIMITS.rationale)
  fail('invalid_networking_settings_request',{action:`Give requested_by (1-${NETWORKING_LIMITS.requested_by} characters) and rationale (1-${NETWORKING_LIMITS.rationale}).`});
 const given=NETWORKING_SETTING_FIELDS.filter(k=>a[k]!==undefined);
 if(!given.length)fail('networking_settings_empty',{allowed:NETWORKING_SETTING_FIELDS,action:'Give at least one of regions, segments, linkedin_daily_limit, email_daily_limit.'});
 const out={requested_by,rationale,set:{}};
 if(a.regions!==undefined){
  if(a.regions!==null&&!Array.isArray(a.regions))fail('invalid_regions',{action:'Give a list of place names, or null to clear it.'});
  const list=[],seen=new Set();
  for(const r of a.regions||[]){
   const c=cleanRegion(r);
   if(!c)fail('invalid_regions',{received:typeof r==='string'?r.slice(0,40):typeof r,action:`Each region is a place name of 1-${NETWORKING_LIMITS.region_max} characters.`});
   if(!seen.has(c.toLowerCase())){seen.add(c.toLowerCase());list.push(c)}
  }
  if(list.length>NETWORKING_LIMITS.regions)fail('invalid_regions',{action:`At most ${NETWORKING_LIMITS.regions} regions.`});
  out.set.regions=list.length?list:null;
 }
 if(a.segments!==undefined){
  if(a.segments!==null&&!Array.isArray(a.segments))fail('invalid_segments',{action:'Give a list of slugs, or null to clear it.'});
  const list=[];
  for(const s of a.segments||[]){
   if(typeof s!=='string'||!SEGMENT_RE.test(s))fail('invalid_segments',{received:typeof s==='string'?s.slice(0,40):typeof s,action:'Each segment is a lowercase snake_case slug of 2-40 characters, such as alumni_school_a or robotics.'});
   if(!list.includes(s))list.push(s);
  }
  if(list.length>NETWORKING_LIMITS.segments)fail('invalid_segments',{action:`At most ${NETWORKING_LIMITS.segments} segments.`});
  out.set.segments=list.length?list:null;
 }
 for(const key of ['linkedin_daily_limit','email_daily_limit'])if(a[key]!==undefined){
  if(a[key]!==null&&limitValue(a[key],key)==null)fail(`invalid_${key}`,{min:NETWORKING_LIMITS[key].min,max:NETWORKING_LIMITS[key].max,default:NETWORKING_DEFAULTS[key],
   action:`A whole number from ${NETWORKING_LIMITS[key].min} to ${NETWORKING_LIMITS[key].max}, or null for the default (${NETWORKING_DEFAULTS[key]}).`});
  out.set[key]=a[key];
 }
 return out;
}

const same=(x,y)=>JSON.stringify(x??null)===JSON.stringify(y??null);
// The stored object with the request applied. A cleared field is removed; any other key is kept.
export function planNetworkingSettings(stored,request,now=new Date().toISOString()){
 const base=isObject(stored)?stored:{},next={...base},changed=[];
 for(const [k,v] of Object.entries(request.set)){
  if(same(base[k],v))continue;
  changed.push(k);
  if(v===null)delete next[k];else next[k]=v;
 }
 if(!changed.length)return {next:base,changed};
 return {next:{...next,contract:NETWORKING_SETTINGS_CONTRACT,updated_at:now,updated_by:request.requested_by},changed};
}

// The person's effective settings, read inside a transaction or a plain query. No workspace: the defaults.
export async function loadNetworkingSettings(sql,person_id){
 const [w]=await sql`select config->'networking' as networking from career.person_workspace where person_id=${person_id}`;
 return resolveNetworkingSettings(w?.networking);
}

const view=(stored)=>{const s=resolveNetworkingSettings(stored);return {regions:s.regions,segments:s.segments,
 linkedin_daily_limit:s.linkedin_daily_limit,email_daily_limit:s.email_daily_limit,configured:s.configured}};

// get_networking_settings: the effective settings, what is stored, the defaults, and the regions and segments
// already used on this person's contacts (most used first), so the owner can turn them into lists.
export async function readNetworkingSettings(sql,a){
 const p=a.person_id;
 const [[w],regions,segments]=await Promise.all([
  sql`select config->'networking' as networking from career.person_workspace where person_id=${p}`,
  sql`select region as value,count(*)::int as contacts from career.network_contact where person_id=${p} and region is not null group by region order by count(*) desc,region limit ${NETWORKING_LIMITS.in_use}`,
  sql`select segment as value,count(*)::int as contacts from career.network_contact where person_id=${p} and segment is not null group by segment order by count(*) desc,segment limit ${NETWORKING_LIMITS.in_use}`
 ]);
 const stored=isObject(w?.networking)?w.networking:null;
 return {contract:NETWORKING_SETTINGS_CONTRACT,person_id:p,settings:view(stored),stored,defaults:NETWORKING_DEFAULTS,
  limits:{regions:NETWORKING_LIMITS.regions,segments:NETWORKING_LIMITS.segments,region_max:NETWORKING_LIMITS.region_max,
   linkedin_daily_limit:NETWORKING_LIMITS.linkedin_daily_limit,email_daily_limit:NETWORKING_LIMITS.email_daily_limit},
  built_in_segments:BUILT_IN_SEGMENTS,in_use:{regions,segments}};
}

// update_networking_settings inside the writer transaction.
export async function updateNetworkingSettings(tx,a){
 const p=a.person_id,request=normalizeNetworkingSettingsUpdate(a);
 const [ws]=await tx`select config->'networking' as networking from career.person_workspace where person_id=${p} and active for update`;
 if(!ws)fail('person_workspace_inactive',{},403);
 const {next,changed}=planNetworkingSettings(ws.networking,request);
 if(!changed.length)return {contract:NETWORKING_SETTINGS_CONTRACT,person_id:p,action:'unchanged',changed_fields:[],settings:view(ws.networking),change_log_rows:0};
 await tx`update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{networking}',${tx.json(next)}::jsonb,true),updated_at=now() where person_id=${p} and active`;
 const summary=`Networking settings: ${changed.map(k=>request.set[k]===null?`${k} cleared`:`${k} set`).join(', ')} (${request.rationale})`;
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'person_workspace',${p},'networking_settings_updated',${summary.slice(0,500)},${`update_networking_settings ${a.request_id} by ${request.requested_by}`.slice(0,500)})`;
 return {contract:NETWORKING_SETTINGS_CONTRACT,person_id:p,action:'updated',changed_fields:changed,settings:view(next),change_log_rows:1};
}
