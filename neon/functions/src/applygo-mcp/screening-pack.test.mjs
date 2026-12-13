import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compilePolicy,compileDiscoveryFilters,normalizeScreeningUpdate,planScreeningUpdate,readScreeningRules,updateScreeningRules,canonicalJson,screeningSummary,EMPTY_POLICY,SCREENING_LIMITS} from './screening-pack.mjs';

const example=JSON.parse(readFileSync(new URL('../../../../scripts/operator/fixtures/screening-rules.example.json',import.meta.url),'utf8'));
const filters={text_any:['\\b(AI|ML)\\b'],location_any:['Northwind Valley','\\bremote\\b'],getro_networks:['1001'],getro_queries:['platform']};
const audit={requested_by:'alex',rationale:'Move the pack into the database.'};

// The statements screening-pack.mjs sends, played against one in-memory profile row.
function fakeSql({row=null,missingColumn=false}={}){
 const db={row:row&&structuredClone(row),strategy:[],log:[]};
 const tx=(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  if(missingColumn&&q.includes('screening_rules'))throw Object.assign(new Error('column "screening_rules" does not exist'),{code:'42703'});
  if(q.startsWith('select version,screening_rules,source_policy->\'discovery\' as discovery_filters,updated_at from career.job_search_profile'))
   return db.row?[{version:db.row.version,screening_rules:db.row.screening_rules,discovery_filters:db.row.source_policy?.discovery??null,updated_at:'2026-12-01T00:00:00Z'}]:[];
  if(q.startsWith('select version,screening_rules,source_policy from career.job_search_profile'))return db.row?[structuredClone(db.row)]:[];
  if(q.startsWith('update career.job_search_profile set version=version+1,screening_rules=?,source_policy=?')){
   db.row={...db.row,version:db.row.version+1,screening_rules:values[0].json,source_policy:values[1].json};return [{version:db.row.version,updated_at:'2026-12-02T00:00:00Z'}];
  }
  if(q.startsWith('insert into career.strategy_change')){
   db.strategy.push({person_id:values[0],change_category:values[1],target_key:values[2],before:values[3].json,after:values[4].json,rationale:values[5]});
   return [{id:`audit-${db.strategy.length}`,created_at:'2026-12-02T00:00:00Z'}];
  }
  if(q.startsWith('insert into career.change_log')){db.log.push({person_id:values[0],entity_type:'job_search_profile',entity_id:values[1],change_type:values[2],summary:values[3],source_context:values[4]});return [];}
  throw new Error('unexpected query '+q);
 };
 tx.json=x=>({json:x});
 return {tx,db};
}
const profile={person_id:'alex',version:3,screening_rules:{},source_policy:{listing_prefilter:{mode:'report',title_include:['engineer']},prefilter_freshness:true}};

test('the fictional example pack compiles',()=>{
 const policy=compilePolicy(example);
 assert.ok(policy.rules.length>=10);
 assert.match(example.label,/Fictional/);assert.match(JSON.stringify(example),/Northwind Valley/);
 assert.deepEqual(EMPTY_POLICY.rules,[]);
});

test('normalize refuses a bad pack or bad filters before any write, naming the problem',()=>{
 assert.throws(()=>normalizeScreeningUpdate({...audit}),/screening_change_required/);
 assert.throws(()=>normalizeScreeningUpdate({screening_rules:example}),/owner_change_audit_required/);
 assert.throws(()=>normalizeScreeningUpdate({...audit,screening_rules:{schema_version:2,rules:[]}}),e=>e.message==='invalid_screening_rules'&&/schema_version/.test(e.details.problem));
 assert.throws(()=>normalizeScreeningUpdate({...audit,screening_rules:{...example,rules:[...example.rules,example.rules[0]]}}),e=>/duplicate id/.test(e.details.problem));
 assert.throws(()=>normalizeScreeningUpdate({...audit,screening_rules:[1]}),/invalid_screening_rules/);
 assert.throws(()=>normalizeScreeningUpdate({...audit,screening_rules:{...example,label:'x'.repeat(SCREENING_LIMITS.pack_json)}}),e=>e.details.max_json_length===SCREENING_LIMITS.pack_json);
 assert.throws(()=>normalizeScreeningUpdate({...audit,discovery_filters:{text_any:[]}}),e=>e.message==='invalid_discovery_filters'&&/text_any/.test(e.details.problem));
 assert.throws(()=>normalizeScreeningUpdate({...audit,discovery_filters:{text_any:['(']}}),/invalid_discovery_filters/);
 assert.throws(()=>normalizeScreeningUpdate({...audit,discovery_filters:{...filters,cities:['x']}}),e=>e.details.unknown_keys[0]==='cities');
 assert.throws(()=>normalizeScreeningUpdate({...audit,discovery_filters:{...filters,getro_queries:['']}}),e=>e.details.field==='getro_queries');
 const ok=normalizeScreeningUpdate({...audit,screening_rules:null,discovery_filters:filters});
 assert.equal(ok.screening_rules,null);assert.equal(ok.discovery_filters,filters);
 assert.throws(()=>compileDiscoveryFilters({text_any:'x'}),/filters_invalid/);
});

test('plan: equal JSON in any key order is unchanged; discovery sits beside the other source_policy keys',()=>{
 const stored={...profile,screening_rules:example,source_policy:{...profile.source_policy,discovery:filters}};
 const reordered=Object.fromEntries(Object.entries(example).reverse());
 assert.equal(canonicalJson(reordered),canonicalJson(example));
 assert.deepEqual(planScreeningUpdate(stored,{screening_rules:reordered,discovery_filters:filters}).changed,[]);
 const removal=planScreeningUpdate(stored,{discovery_filters:null});
 assert.deepEqual(removal.changed,['discovery_filters']);
 assert.deepEqual(removal.source_policy,profile.source_policy,'listing_prefilter and prefilter_freshness are kept');
 assert.equal(removal.screening_rules,example,'an omitted pack is kept');
});

test('get_screening_rules returns null values and says what happens with nothing stored',async()=>{
 const {tx}=fakeSql({row:profile});
 const r=await readScreeningRules(tx,{person_id:'alex'});
 assert.deepEqual([r.version,r.screening_rules,r.discovery_filters,r.summary],[3,null,null,{screening_rules:null,discovery_filters:null}]);
 assert.match(r.notes[0],/nothing is screened out/);
 const none=await readScreeningRules(fakeSql().tx,{person_id:'blair'});
 assert.equal(none.version,null);assert.equal(none.screening_rules,null);
 await assert.rejects(readScreeningRules(fakeSql({row:profile,missingColumn:true}).tx,{person_id:'alex'}),e=>e.message==='screening_rules_unavailable'&&e.status===409&&/034_screening_rules_in_database/.test(e.details.action));
});

test('update_screening_rules saves, versions, audits and logs; a repeat writes nothing; null removes',async()=>{
 const {tx,db}=fakeSql({row:profile});
 const r=await updateScreeningRules(tx,{person_id:'alex',request_id:'imp-1',screening_rules:example,discovery_filters:filters,...audit});
 assert.deepEqual([r.action,r.changed,r.version,r.change_log_rows],['updated',['screening_rules','discovery_filters'],4,2]);
 assert.equal(r.summary.screening_rules.rule_count,example.rules.length);
 assert.deepEqual(r.summary.discovery_filters,{text_any:1,location_any:2,getro_networks:1,getro_queries:1});
 assert.deepEqual(db.row.screening_rules,example);
 assert.deepEqual(db.row.source_policy,{...profile.source_policy,discovery:filters});
 assert.deepEqual(db.strategy.map(x=>[x.change_category,x.target_key,x.before.version,x.after.version,x.after.requested_by]),
  [['owner_screening_rules','job_search_profile.screening_rules',3,4,'alex'],['owner_discovery_filters','job_search_profile.source_policy.discovery',3,4,'alex']]);
 assert.equal(db.strategy[0].before.screening_rules,null);
 assert.deepEqual(db.log.map(x=>x.change_type),['screening_rules_updated','discovery_filters_updated']);
 assert.match(db.log[0].summary,/^Saved screening rules \(\d+ rules\); profile version 4$/);
 assert.equal(db.log[0].source_context,'update_screening_rules imp-1');

 const again=await updateScreeningRules(tx,{person_id:'alex',request_id:'imp-2',screening_rules:example,...audit});
 assert.deepEqual([again.action,again.version,again.change_log_rows],['unchanged',4,0]);
 assert.equal(db.strategy.length,2);

 const read=await readScreeningRules(tx,{person_id:'alex'});
 assert.deepEqual([read.version,read.screening_rules,read.discovery_filters,read.notes],[4,example,filters,[]]);

 const cleared=await updateScreeningRules(tx,{person_id:'alex',request_id:'imp-3',screening_rules:null,...audit});
 assert.deepEqual([cleared.changed,cleared.version],[['screening_rules'],5]);
 assert.deepEqual(db.row.screening_rules,{});
 assert.equal(db.strategy[2].before.screening_rules.label,example.label,'the previous pack is kept in the audit');
 assert.match(db.log[2].summary,/^Removed screening rules/);
 assert.deepEqual(screeningSummary(null,null),{screening_rules:null,discovery_filters:null});
});

test('update_screening_rules needs a search profile',async()=>{
 await assert.rejects(updateScreeningRules(fakeSql().tx,{person_id:'blair',screening_rules:example,...audit}),e=>e.message==='search_profile_not_found'&&e.status===404);
});

test('migration 034 adds the column idempotently and changes no rows',()=>{
 const sql=readFileSync(new URL('../../../migrations/034_screening_rules_in_database.sql',import.meta.url),'utf8');
 assert.match(sql,/add column if not exists screening_rules jsonb not null default '\{\}'::jsonb/);
 assert.match(sql,/if not exists \(\s*select 1 from pg_constraint/);
 assert.doesNotMatch(sql.replace(/^--.*$/gm,''),/\b(delete|drop|truncate|update)\b/i);
});
