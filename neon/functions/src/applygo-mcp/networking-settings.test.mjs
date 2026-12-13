import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolveNetworkingSettings,checkRegion,checkSegment,cleanRegion,normalizeNetworkingSettingsUpdate,planNetworkingSettings,
 readNetworkingSettings,updateNetworkingSettings,loadNetworkingSettings,NETWORKING_DEFAULTS,NETWORKING_SETTINGS_CONTRACT,BUILT_IN_SEGMENTS} from './networking-settings.mjs';
import {emailDailyLimit,EMAIL_LIMITS,checkEmailContact} from './email-outreach.mjs';

// Fictional places and groups only.
const req={requested_by:'owner in chat',rationale:'sort contacts by where they live'};

test('without stored settings: no lists, the product default limits',()=>{
 for(const stored of [undefined,null,{},[],'x',{regions:'Riverton',segments:7,linkedin_daily_limit:'15',email_daily_limit:999}]){
  const s=resolveNetworkingSettings(stored);
  assert.deepEqual([s.regions,s.segments,s.linkedin_daily_limit,s.email_daily_limit],[[],[],NETWORKING_DEFAULTS.linkedin_daily_limit,NETWORKING_DEFAULTS.email_daily_limit],JSON.stringify(stored));
  assert.deepEqual(s.configured,{regions:false,segments:false,linkedin_daily_limit:false,email_daily_limit:false});
 }
 assert.deepEqual(NETWORKING_DEFAULTS,{linkedin_daily_limit:15,email_daily_limit:5});
 assert.equal(EMAIL_LIMITS.first_emails_per_24h,NETWORKING_DEFAULTS.email_daily_limit);
});

test('stored settings are cleaned: duplicate or malformed entries are dropped, valid limits kept',()=>{
 const s=resolveNetworkingSettings({regions:['Riverton Metro',' riverton  metro ','', 4,'Lakeport Area'],segments:['robotics','Robotics','robotics','lakeshore_alumni'],linkedin_daily_limit:0,email_daily_limit:8});
 assert.deepEqual(s.regions,['Riverton Metro','Lakeport Area']);
 assert.deepEqual(s.segments,['robotics','lakeshore_alumni']);
 assert.deepEqual([s.linkedin_daily_limit,s.email_daily_limit],[0,8],'0 pauses that channel');
 assert.deepEqual(s.configured,{regions:true,segments:true,linkedin_daily_limit:true,email_daily_limit:true});
 assert.equal(emailDailyLimit({email_daily_limit:8}),8);assert.equal(emailDailyLimit(null),5);assert.equal(emailDailyLimit({email_daily_limit:-1}),5);
});

test('region: free text without a list, one of the list with one',()=>{
 assert.deepEqual(checkRegion(null),{region:null});
 assert.equal(checkRegion('  Harbor   District ').region,'Harbor District');
 assert.equal(cleanRegion('a\u0000b'),null);assert.equal(cleanRegion('x'.repeat(81)),null);assert.equal(cleanRegion('x'.repeat(80)).length,80);
 assert.equal(checkRegion('').error.code,'invalid_region');
 const s=resolveNetworkingSettings({regions:['Riverton Metro','Lakeport Area']});
 assert.equal(checkRegion('LAKEPORT AREA',s).region,'Lakeport Area');
 const e=checkRegion('Harbor District',s).error;
 assert.equal(e.code,'invalid_region');assert.deepEqual(e.allowed,['Riverton Metro','Lakeport Area']);
});

test('segment: always a slug; with a list, one of it or a segment ApplyGo assigns',()=>{
 assert.equal(checkSegment('any_group').segment,'any_group');
 assert.equal(checkSegment('Any Group').error.code,'invalid_segment');
 const s=resolveNetworkingSettings({segments:['lakeshore_alumni']});
 assert.equal(checkSegment('lakeshore_alumni',s).segment,'lakeshore_alumni');
 assert.equal(checkSegment('robotics',s).error.code,'invalid_segment');
 for(const b of BUILT_IN_SEGMENTS)assert.equal(checkSegment(b,s).segment,b);
 // The email contact default segment passes a configured list too.
 const email={full_name:'Robin Example',email:'robin@example.dev',source:'owner_supplied',company_name:'Example Labs'};
 const r=checkEmailContact({...email,region:'harbor district'},{settings:resolveNetworkingSettings({regions:['Harbor District'],segments:['lakeshore_alumni']})});
 assert.deepEqual(r.errors,[]);assert.deepEqual([r.contact.segment,r.contact.region],['email_outreach','Harbor District']);
 assert.ok(checkEmailContact({...email,region:'Riverton'},{settings:resolveNetworkingSettings({regions:['Harbor District']})}).errors.some(e=>e.code==='invalid_region'));
});

test('an update needs requested_by, rationale and at least one field; bad values are refused by name',()=>{
 assert.throws(()=>normalizeNetworkingSettingsUpdate({regions:['Riverton']}),e=>e.message==='invalid_networking_settings_request');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req}),e=>e.message==='networking_settings_empty');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,regions:'Riverton'}),e=>e.message==='invalid_regions');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,regions:['x'.repeat(81)]}),e=>e.message==='invalid_regions');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,regions:Array.from({length:31},(_,i)=>`Place ${i}`)}),e=>e.message==='invalid_regions');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,segments:['Lakeshore Alumni']}),e=>e.message==='invalid_segments');
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,linkedin_daily_limit:41}),e=>e.message==='invalid_linkedin_daily_limit'&&e.details.default===15);
 assert.throws(()=>normalizeNetworkingSettingsUpdate({...req,email_daily_limit:2.5}),e=>e.message==='invalid_email_daily_limit');
 const n=normalizeNetworkingSettingsUpdate({...req,regions:['Riverton Metro','riverton metro','Lakeport Area'],segments:['robotics','robotics'],linkedin_daily_limit:null,email_daily_limit:3});
 assert.deepEqual(n.set,{regions:['Riverton Metro','Lakeport Area'],segments:['robotics'],linkedin_daily_limit:null,email_daily_limit:3});
 assert.deepEqual(normalizeNetworkingSettingsUpdate({...req,regions:[],segments:null}).set,{regions:null,segments:null},'[] and null both clear a list');
});

test('a plan changes only what differs, removes cleared fields and keeps other keys',()=>{
 const stored={regions:['Riverton Metro'],email_daily_limit:3,note:'kept'};
 const same=planNetworkingSettings(stored,normalizeNetworkingSettingsUpdate({...req,regions:['Riverton Metro']}));
 assert.deepEqual(same.changed,[]);assert.equal(same.next,stored);
 const p=planNetworkingSettings(stored,normalizeNetworkingSettingsUpdate({...req,regions:['Riverton Metro','Lakeport Area'],email_daily_limit:null}),'2026-12-13T00:00:00.000Z');
 assert.deepEqual(p.changed,['regions','email_daily_limit']);
 assert.deepEqual(p.next,{regions:['Riverton Metro','Lakeport Area'],note:'kept',contract:NETWORKING_SETTINGS_CONTRACT,updated_at:'2026-12-13T00:00:00.000Z',updated_by:'owner in chat'});
});

function settingsTx(networking,{active=true}={}){
 const queries=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes("select config->'networking' as networking from career.person_workspace"))return active?[{networking}]:[];
  if(q.includes('update career.person_workspace set config=jsonb_set'))return [];
  if(q.includes('insert into career.change_log'))return [];
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries};
}

test('update_networking_settings writes config.networking only, with one change_log row, and nothing when unchanged',async()=>{
 const s=settingsTx({regions:['Riverton Metro']});
 const r=await updateNetworkingSettings(s.tx,{person_id:'alex',request_id:'net-1',...req,regions:['Riverton Metro','Lakeport Area'],linkedin_daily_limit:10});
 assert.deepEqual([r.action,r.changed_fields,r.change_log_rows,r.settings.regions,r.settings.linkedin_daily_limit,r.settings.email_daily_limit],
  ['updated',['regions','linkedin_daily_limit'],1,['Riverton Metro','Lakeport Area'],10,5]);
 const [lock,update,log]=s.queries;
 assert.match(lock.q,/where person_id=\? and active for update/);assert.equal(lock.values[0],'alex');
 assert.match(update.q,/jsonb_set\(coalesce\(config,'\{\}'::jsonb\),'\{networking\}'/);assert.equal(update.values[0].updated_by,'owner in chat');
 assert.match(log.q,/'networking_settings_updated'/);assert.match(log.values[2],/regions set, linkedin_daily_limit set/);assert.match(log.values[3],/^update_networking_settings net-1/);
 const u=settingsTx({regions:['Riverton Metro']});
 const same=await updateNetworkingSettings(u.tx,{person_id:'alex',request_id:'net-2',...req,regions:['Riverton Metro']});
 assert.deepEqual([same.action,same.change_log_rows,u.queries.length],['unchanged',0,1]);
 await assert.rejects(updateNetworkingSettings(settingsTx(null,{active:false}).tx,{person_id:'alex',request_id:'net-3',...req,email_daily_limit:4}),e=>e.message==='person_workspace_inactive'&&e.status===403);
});

test('get_networking_settings returns the effective settings and the values already in use',async()=>{
 const queries=[];
 const sql=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes("config->'networking'"))return [{networking:{segments:['robotics'],email_daily_limit:2}}];
  if(q.includes('group by region'))return [{value:'Riverton Metro',contacts:4}];
  if(q.includes('group by segment'))return [{value:'robotics',contacts:3}];
  throw new Error('unexpected query '+q)};
 const r=await readNetworkingSettings(sql,{person_id:'blair'});
 assert.deepEqual([r.contract,r.settings.regions,r.settings.segments,r.settings.email_daily_limit,r.settings.linkedin_daily_limit],[NETWORKING_SETTINGS_CONTRACT,[],['robotics'],2,15]);
 assert.deepEqual(r.in_use,{regions:[{value:'Riverton Metro',contacts:4}],segments:[{value:'robotics',contacts:3}]});
 assert.ok(queries.every(x=>x.values[0]==='blair'),'person-scoped');
 assert.ok(queries.every(x=>!/\b(insert|update|delete)\b/i.test(x.q)),'read only');
 const s=await loadNetworkingSettings(async()=>[],'blair');assert.deepEqual(s.regions,[]);assert.equal(s.email_daily_limit,5);
});

test('no place, school or group is named in the networking code, and migration 037 keeps every row',()=>{
 const code=f=>readFileSync(new URL(f,import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,'');
 for(const f of ['./networking-settings.mjs','./outreach.mjs','./email-outreach.mjs'])
  assert.doesNotMatch(code(f),/bay area|socal|san diego|california|los angeles|undergrad_alumni|grad_alumni|alumni_linkedin/i,f);
 const sql=readFileSync(new URL('../../../migrations/037_networking_settings_in_database.sql',import.meta.url),'utf8');
 const body=sql.replace(/^\s*--.*$/gm,'');
 assert.match(body,/drop constraint if exists network_contact_region_check/);
 assert.match(body,/alter column source drop default/);assert.match(body,/alter column search_scope drop default/);
 assert.doesNotMatch(body,/\b(insert|update|delete from|truncate|drop table|drop column)\b/i);
 assert.doesNotMatch(body,/bay area|socal|california|alumni/i);
});
