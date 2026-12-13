// A person's recommendation policy: the fit a job needs to be recommended, and the employers they
// excluded. update_recommendation_policy writes it; get_search_preferences returns it.
//
// Stored on the person's active career.job_search_profile (neon/migrations/036_routine_policy_in_database.sql):
//   ranking_policy.recommend_min_fit        0-100: the fit a job needs to be recommended
//   ranking_policy.fresh_recommend_min_fit  0-100: a lower fit allowed for a job first published within
//   ranking_policy.fresh_days               1-60 days
//   negative_filters                        "employer exclusion: <name> (<note>)" entries, the form the
//                                           dashboard's Near Misses already reads (applygo-dashboard-api/near-misses.mjs)
// Nothing set means no number: the reviewer decides on the person's other gates. Routines read these values;
// they never carry one person's numbers in their text.

export const RECOMMENDATION_POLICY_CONTRACT='recommendation_policy_v1';
export const RECOMMENDATION_FIELDS=['recommend_min_fit','fresh_recommend_min_fit','fresh_days'];
export const RECOMMENDATION_LIMITS={fit:100,fresh_days:60,exclusions:50,name:120,note:200,actor:200,rationale:1000};

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
// The Near Misses parser stops a name at "(" or ";".
const EXCLUSION_RE=/^\s*employer exclusion:\s*([^(;]+)/i;
const clean=s=>String(s).replace(/\s+/g,' ').trim();

export function employerExclusions(negativeFilters){
 const out=[];
 for(const v of Array.isArray(negativeFilters)?negativeFilters:[]){
  if(typeof v!=='string')continue;
  const m=v.match(EXCLUSION_RE);
  if(m&&clean(m[1]))out.push({name:clean(m[1]),entry:v});
 }
 return out;
}

export function recommendationPolicy(profile){
 const r=isObject(profile?.ranking_policy)?profile.ranking_policy:{};
 const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
 const policy={recommend_min_fit:num(r.recommend_min_fit,0,100),fresh_recommend_min_fit:num(r.fresh_recommend_min_fit,0,100),fresh_days:num(r.fresh_days,1,RECOMMENDATION_LIMITS.fresh_days)};
 const fresh=policy.fresh_recommend_min_fit!=null&&policy.fresh_days!=null;
 return {...policy,
  set:policy.recommend_min_fit!=null,
  summary:policy.recommend_min_fit==null?'No recommendation threshold set: the default bar in playbooks/search/funnel-stage-integrity.md applies.'
   :`Recommend at fit ${policy.recommend_min_fit}+${fresh?`; fit ${policy.fresh_recommend_min_fit}+ for a job first published within ${policy.fresh_days} days`:''}.`};
}

const fit=(v,field)=>{
 if(v===null)return null;
 if(typeof v!=='number'||!Number.isInteger(v)||v<0||v>RECOMMENDATION_LIMITS.fit)fail('invalid_recommendation_policy',{field,expected:'an integer from 0 to 100, or null to clear'});
 return v;
};
function exclusionName(v,field){
 const name=typeof v==='string'?clean(v):'';
 if(!name||name.length>RECOMMENDATION_LIMITS.name||/[(;\n]/.test(name))fail('invalid_employer_exclusion',{field,expected:`an employer name of 1-${RECOMMENDATION_LIMITS.name} characters without ( or ;`});
 return name;
}

export function normalizeRecommendationPolicy(a){
 const fields={};
 for(const k of RECOMMENDATION_FIELDS){
  if(a[k]===undefined)continue;
  if(k==='fresh_days'){
   if(a[k]!==null&&(typeof a[k]!=='number'||!Number.isInteger(a[k])||a[k]<1||a[k]>RECOMMENDATION_LIMITS.fresh_days))
    fail('invalid_recommendation_policy',{field:k,expected:`an integer from 1 to ${RECOMMENDATION_LIMITS.fresh_days}, or null to clear`});
   fields[k]=a[k];
  }else fields[k]=fit(a[k],k);
 }
 let add=[],remove=[];
 if(a.employer_exclusions!==undefined){
  const e=a.employer_exclusions;
  if(!isObject(e)||Object.keys(e).some(k=>!['add','remove'].includes(k)))fail('invalid_employer_exclusion',{expected:'{add?: [{name, note?}], remove?: [name]}'});
  if(e.add!==undefined){
   if(!Array.isArray(e.add)||e.add.length>RECOMMENDATION_LIMITS.exclusions)fail('invalid_employer_exclusion',{field:'add',max_items:RECOMMENDATION_LIMITS.exclusions});
   add=e.add.map((x,i)=>{
    const item=typeof x==='string'?{name:x}:x;
    if(!isObject(item)||Object.keys(item).some(k=>!['name','note'].includes(k)))fail('invalid_employer_exclusion',{field:`add[${i}]`});
    const note=item.note==null?null:clean(item.note);
    if(note!=null&&(!note||note.length>RECOMMENDATION_LIMITS.note||/[)\n]/.test(note)))fail('invalid_employer_exclusion',{field:`add[${i}].note`,expected:`1-${RECOMMENDATION_LIMITS.note} characters without )`});
    return {name:exclusionName(item.name,`add[${i}].name`),note};
   });
  }
  if(e.remove!==undefined){
   if(!Array.isArray(e.remove)||e.remove.length>RECOMMENDATION_LIMITS.exclusions)fail('invalid_employer_exclusion',{field:'remove',max_items:RECOMMENDATION_LIMITS.exclusions});
   remove=e.remove.map((x,i)=>exclusionName(x,`remove[${i}]`));
  }
 }
 if(!Object.keys(fields).length&&!add.length&&!remove.length)fail('recommendation_policy_change_required',{allowed:[...RECOMMENDATION_FIELDS,'employer_exclusions']});
 const text=(v,field,max)=>{const s=typeof v==='string'?clean(v):'';if(!s||s.length>max)fail('owner_change_audit_required',{field,max_length:max});return s;};
 return {fields,add,remove,requested_by:text(a.requested_by,'requested_by',RECOMMENDATION_LIMITS.actor),rationale:text(a.rationale,'rationale',RECOMMENDATION_LIMITS.rationale)};
}

// Pure: the next ranking_policy and negative_filters, and what changed.
export function planRecommendationPolicy(current,r){
 const ranking={...(isObject(current?.ranking_policy)?current.ranking_policy:{})};
 const changed=[];
 for(const [k,v] of Object.entries(r.fields)){
  const before=ranking[k]??null;
  if(before===v)continue;
  if(v===null)delete ranking[k];else ranking[k]=v;
  changed.push(k);
 }
 let filters=Array.isArray(current?.negative_filters)?[...current.negative_filters]:[];
 const key=s=>s.toLowerCase();
 const removed=[],added=[];
 if(r.remove.length){
  const drop=new Set(r.remove.map(key));
  filters=filters.filter(v=>{const m=typeof v==='string'&&v.match(EXCLUSION_RE);if(m&&drop.has(key(clean(m[1])))){removed.push(clean(m[1]));return false;}return true;});
 }
 const existing=new Set(employerExclusions(filters).map(x=>key(x.name)));
 for(const x of r.add){
  if(existing.has(key(x.name)))continue;
  filters.push(`employer exclusion: ${x.name}${x.note?` (${x.note})`:''}`);existing.add(key(x.name));added.push(x.name);
 }
 if(added.length||removed.length)changed.push('employer_exclusions');
 return {ranking_policy:ranking,negative_filters:filters,changed,added,removed};
}

// update_recommendation_policy inside the writer transaction: one new profile version and one
// strategy_change audit row (owner_recommendation_policy) when something changed.
export async function updateRecommendationPolicy(tx,a){
 const r=normalizeRecommendationPolicy(a);
 const [current]=await tx`select person_id,version,ranking_policy,negative_filters from career.job_search_profile where person_id=${a.person_id} and active for update`;
 if(!current)fail('search_profile_not_found',{},404);
 const plan=planRecommendationPolicy(current,r);
 if(!plan.changed.length)return {contract:RECOMMENDATION_POLICY_CONTRACT,changed:false,changed_fields:[],version:current.version,
  recommendation_policy:recommendationPolicy(current),employer_exclusions:employerExclusions(current.negative_filters).map(x=>x.name)};
 const [profile]=await tx`update career.job_search_profile set version=version+1,ranking_policy=${tx.json(plan.ranking_policy)},negative_filters=${tx.json(plan.negative_filters)},updated_at=now()
  where person_id=${a.person_id} and active returning person_id,version,ranking_policy,negative_filters`;
 if(!profile)fail('search_profile_not_found',{},404);
 const pick=p=>({...Object.fromEntries(RECOMMENDATION_FIELDS.map(k=>[k,p.ranking_policy?.[k]??null])),employer_exclusions:employerExclusions(p.negative_filters).map(x=>x.name)});
 const [audit]=await tx`
  insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
  values (${a.person_id},'owner_recommendation_policy','job_search_profile.ranking_policy',${tx.json({version:current.version,...pick(current)})},
   ${tx.json({version:profile.version,...pick(profile),requested_by:r.requested_by})},${r.rationale},'confirmed',false,false)
  returning id::text,created_at`;
 return {contract:RECOMMENDATION_POLICY_CONTRACT,changed:true,changed_fields:plan.changed,version:profile.version,
  recommendation_policy:recommendationPolicy(profile),employer_exclusions:employerExclusions(profile.negative_filters).map(x=>x.name),
  added_exclusions:plan.added,removed_exclusions:plan.removed,audit};
}
