import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRecommendationPolicy,planRecommendationPolicy,recommendationPolicy,employerExclusions,updateRecommendationPolicy} from './recommendation-policy.mjs';

const audit={requested_by:'alex',rationale:'Owner asked for a higher bar.'};

test('nothing set means no number, and the summary tells the reviewer to decide and ask',()=>{
 const p=recommendationPolicy({ranking_policy:{job_tags:[]}});
 assert.deepEqual([p.recommend_min_fit,p.fresh_recommend_min_fit,p.fresh_days,p.set],[null,null,null,false]);
 assert.match(p.summary,/No recommendation threshold set/);
 const q=recommendationPolicy({ranking_policy:{recommend_min_fit:82,fresh_recommend_min_fit:76,fresh_days:3}});
 assert.equal(q.summary,'Recommend at fit 82+; fit 76+ for a job first published within 3 days.');
 assert.equal(recommendationPolicy({ranking_policy:{recommend_min_fit:'80'}}).recommend_min_fit,null,'a malformed value is ignored');
});

test('employer exclusions are read in the same form the Near Misses tab reads',()=>{
 const f=['employer exclusion: Example Corp (owner 2026-10-18; staffing)','Roles that need a security clearance','employer exclusion:  Contoso Labs ',42];
 assert.deepEqual(employerExclusions(f).map(x=>x.name),['Example Corp','Contoso Labs']);
});

test('the request is validated before any write',()=>{
 const r=normalizeRecommendationPolicy({recommend_min_fit:80,fresh_days:null,employer_exclusions:{add:['Example Corp',{name:'Contoso Labs',note:'agency'}],remove:['Fabrikam']},...audit});
 assert.deepEqual(r.fields,{recommend_min_fit:80,fresh_days:null});
 assert.deepEqual(r.add,[{name:'Example Corp',note:null},{name:'Contoso Labs',note:'agency'}]);
 assert.deepEqual(r.remove,['Fabrikam']);
 const bad=(a,re)=>assert.throws(()=>normalizeRecommendationPolicy({...audit,...a}),re);
 bad({recommend_min_fit:101},/invalid_recommendation_policy/);
 bad({recommend_min_fit:80.5},/invalid_recommendation_policy/);
 bad({fresh_days:0},/invalid_recommendation_policy/);
 bad({employer_exclusions:{add:['Bad (name)']}},/invalid_employer_exclusion/);
 bad({employer_exclusions:{add:[{name:'Ok',note:'closing ) paren'}]}},/invalid_employer_exclusion/);
 bad({employer_exclusions:{replace:[]}},/invalid_employer_exclusion/);
 bad({},/recommendation_policy_change_required/);
 assert.throws(()=>normalizeRecommendationPolicy({recommend_min_fit:80}),/owner_change_audit_required/);
});

test('the plan keeps other ranking keys and other negative filters, and skips duplicates',()=>{
 const current={ranking_policy:{job_tags:[{key:'a'}],recommend_min_fit:70},negative_filters:['No night shifts','employer exclusion: Fabrikam (old)']};
 const plan=planRecommendationPolicy(current,normalizeRecommendationPolicy({recommend_min_fit:80,fresh_recommend_min_fit:72,fresh_days:2,employer_exclusions:{add:['fabrikam','Example Corp'],remove:[]},...audit}));
 assert.deepEqual(plan.ranking_policy,{job_tags:[{key:'a'}],recommend_min_fit:80,fresh_recommend_min_fit:72,fresh_days:2});
 assert.deepEqual(plan.negative_filters,['No night shifts','employer exclusion: Fabrikam (old)','employer exclusion: Example Corp']);
 assert.deepEqual(plan.added,['Example Corp']);
 const removal=planRecommendationPolicy(current,normalizeRecommendationPolicy({recommend_min_fit:null,employer_exclusions:{remove:['FABRIKAM']},...audit}));
 assert.deepEqual(removal.ranking_policy,{job_tags:[{key:'a'}]});
 assert.deepEqual(removal.negative_filters,['No night shifts']);
 assert.deepEqual(removal.changed,['recommend_min_fit','employer_exclusions']);
 assert.deepEqual(planRecommendationPolicy(current,normalizeRecommendationPolicy({recommend_min_fit:70,...audit})).changed,[]);
});

test('a change writes one new profile version and an owner_recommendation_policy audit; no change writes nothing',async()=>{
 const queries=[];
 let profile={person_id:'alex',version:4,ranking_policy:{recommend_min_fit:70},negative_filters:[]};
 const tx=(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();queries.push({q,values});
  if(q.startsWith('select person_id,version,ranking_policy,negative_filters from career.job_search_profile'))return [{...profile}];
  if(q.startsWith('update career.job_search_profile set version=version+1')){profile={...profile,version:profile.version+1,ranking_policy:values[0].json,negative_filters:values[1].json};return [{...profile}];}
  if(q.startsWith('insert into career.strategy_change')){assert.match(q,/'owner_recommendation_policy','job_search_profile\.ranking_policy'/);return [{id:'1',created_at:'2026-12-13T00:00:00Z'}];}
  throw new Error('unexpected '+q);
 };
 tx.json=x=>({json:x});
 const r=await updateRecommendationPolicy(tx,{person_id:'alex',recommend_min_fit:80,employer_exclusions:{add:['Example Corp']},...audit});
 assert.equal(r.changed,true);assert.equal(r.version,5);
 assert.equal(r.recommendation_policy.recommend_min_fit,80);
 assert.deepEqual(r.employer_exclusions,['Example Corp']);
 const n=queries.length;
 const same=await updateRecommendationPolicy(tx,{person_id:'alex',recommend_min_fit:80,...audit});
 assert.equal(same.changed,false);assert.equal(queries.length,n+1,'only the read');
});
