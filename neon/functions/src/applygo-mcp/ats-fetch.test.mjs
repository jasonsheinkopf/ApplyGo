import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fetchAts,fetchAtsDetails,classifyPosting,queryContext,DETAIL_CONCURRENCY} from './ats-fetch.mjs';
const source={provider_key:'ashby',tenant_key:'board',query_defaults:{}};
const response=json=>new Response(JSON.stringify(json),{headers:{'Content-Type':'application/json'}});
test('complete live inventory retains non-title matches and preserves provider dates',async()=>{
 const jobs=await fetchAts(source,{},async()=>response({jobs:[{id:'1',title:'Agent Engineer',jobUrl:'https://jobs.ashbyhq.com/board/1',publishedAt:'2026-10-01T00:00:00Z'},{id:'2',title:'Applications Specialist',jobUrl:'https://jobs.ashbyhq.com/board/2'},{id:'3',title:'Closed',isListed:false}]}));
 assert.equal(jobs.length,2);assert.equal(jobs[0].source_posted_at,'2026-10-01T00:00:00.000Z');assert.equal(jobs[0].source_posted_at_confidence,'high');assert.equal(jobs[1].source_posted_at,null);assert.equal(jobs[1].source_posted_at_confidence,'unknown');
});
test('Ashby postings carry structured country evidence from the address and secondary locations',async()=>{
 const jobs=await fetchAts(source,{},async()=>response({jobs:[
  {id:'1',title:'PM',location:'Sydney, Australia',jobUrl:'https://jobs.ashbyhq.com/board/1',isRemote:true,address:{postalAddress:{addressLocality:'Sydney',addressCountry:'Australia'}}},
  {id:'2',title:'PM',location:'New York',jobUrl:'https://jobs.ashbyhq.com/board/2',address:{postalAddress:{addressCountry:'United States'}},secondaryLocations:[{location:'London',address:{postalAddress:{addressCountry:'United Kingdom'}}},{location:'Austin',address:{postalAddress:{addressCountry:' United States '}}}]},
  {id:'3',title:'PM',location:'Anywhere',jobUrl:'https://jobs.ashbyhq.com/board/3'}]}));
 assert.deepEqual(jobs.map(j=>[j.source_countries,j.source_remote]),[[['Australia'],true],[['United States','United Kingdom'],false],[[],false]]);
 // Other adapters publish no structured country.
 const lever=await fetchAts({provider_key:'lever',tenant_key:'board'},{},async()=>response([{id:'9',text:'Engineer',hostedUrl:'https://jobs.lever.co/board/9',categories:{location:'United States'}}]));
 assert.equal('source_countries' in lever[0],false);
});
test('malformed API response and mid-pagination failure remain unknown coverage',async()=>{
 await assert.rejects(fetchAts(source,{},async()=>response({error:'missing board'})),/ats_invalid_inventory/);
 let calls=0;await assert.rejects(fetchAts({provider_key:'lever',tenant_key:'board'}, {},async()=>++calls===1?response(Array.from({length:100},(_,i)=>({id:String(i),text:'Engineer',hostedUrl:`https://jobs.lever.co/board/${i}`}))):new Response('',{status:503})),/ats_http_503/);
});
test('Lever pagination preserves createdAt as a low-confidence posting date',async()=>{
 let calls=0;const createdAt=Date.parse('2025-06-01T12:34:56Z');const jobs=await fetchAts({provider_key:'lever',tenant_key:'board'}, {},async url=>{
  assert.equal(new URL(url).searchParams.get('skip'),calls===0?'0':'100');
  return response(calls++===0?Array.from({length:100},(_,i)=>({id:String(i),text:'Engineer',hostedUrl:`https://jobs.lever.co/board/${i}`,createdAt:i===99?'not-a-date':createdAt})):[]);
 });assert.equal(calls,2);assert.equal(jobs.length,100);
 assert.equal(jobs[0].source_posted_at,'2025-06-01T12:34:56.000Z');assert.equal(jobs[0].source_posted_at_confidence,'low');
 assert.equal(jobs[99].source_posted_at,null);assert.equal(jobs[99].source_posted_at_confidence,'unknown');
});
test('SmartRecruiters uses configured query/geography and follows totalFound',async()=>{
 let calls=0;await fetchAts({provider_key:'smartrecruiters',tenant_key:'CaseSensitive'}, {defaults:{q:'solutions',country:'us'}},async url=>{
  const u=new URL(url);assert.ok(u.pathname.includes('CaseSensitive'));assert.equal(u.searchParams.get('q'),'solutions');assert.equal(u.searchParams.get('country'),'us');
  const index=calls++;return response({totalFound:101,content:Array.from({length:index?1:100},(_,i)=>({id:String(index*100+i),name:'Solutions Engineer',ref:`https://api.smartrecruiters.com/v1/companies/CaseSensitive/postings/${index*100+i}`}))});
 },{listing:true});assert.equal(calls,2);
});
test('same requisition with changed content reenters review; terminal state stays excluded',()=>{
 const job={title:'Engineer',location:'CA',description:'new content',content_hash:'new'};
 const prior={title:'Engineer',location:'CA',description:'old content',status:'recommended',description_snapshot:{_ats_content_hash:'old'}};
 assert.equal(classifyPosting(job,null),'new');assert.equal(classifyPosting(job,prior),'changed');assert.equal(classifyPosting(job,{...prior,applied:true}),'excluded');assert.equal(classifyPosting(job,{...prior,status:'passed'}),'excluded');
 const unchanged={...job,status:'recommended',description_snapshot:{_ats_content_hash:'new'}};
 assert.equal(classifyPosting(job,unchanged),'known_unchanged');assert.equal(classifyPosting(job,{...unchanged,status:'shadow_candidate'}),'pending');
 // A reviewed shadow candidate stays reviewed on an unchanged refetch; an unreviewed one stays pending.
 assert.equal(classifyPosting(job,{...unchanged,status:'shadow_candidate',description_snapshot:{_ats_content_hash:'new',_ats_pending_review:false}}),'known_unchanged');
 assert.equal(classifyPosting(job,{...unchanged,status:'shadow_candidate',description_snapshot:{_ats_content_hash:'new',_ats_pending_review:true}}),'pending');
 assert.equal(classifyPosting(job,{...unchanged,description_snapshot:{_ats_content_hash:'new',_ats_pending_review:true}}),'pending');
});
test('query context binds the current person configuration without hard policy mutation',()=>{
 const profile={version:3,geography:{allowed:['California']},role_families:[{name:'AI'}]};
 const strategy={version:27,config:{zero_to_one_positioning:{title_terms:['Solutions Engineer']}}};
 const context=queryContext(source,profile,strategy);assert.deepEqual(context.quick_terms,['Solutions Engineer']);assert.deepEqual(context.geography,profile.geography);assert.equal(context.profile_version,3);
});
// #122: provider IDs are the identity; nothing distinct disappears before the
// ingestion guard. Nuro and CoreWeave embed Greenhouse boards on careers pages
// whose only job-identifying URL part is the gh_jid query parameter.
const greenhouse=jobs=>async()=>response({jobs});
test('distinct Nuro and CoreWeave postings keep their full query-bearing URLs',async()=>{
 for(const [tenant,base] of [['nuro','https://nuro.ai/careersitem'],['coreweave','https://coreweave.com/careers/job']]){
  const jobs=await fetchAts({provider_key:'greenhouse',tenant_key:tenant},{},greenhouse([
   {id:7793005,title:'Engineer A',absolute_url:`${base}?gh_jid=7793005`},
   {id:7793999,title:'Engineer B',absolute_url:`${base}?gh_jid=7793999`}
  ]));
  assert.deepEqual(jobs.map(j=>[j.external_job_id,j.url]),[['7793005',`${base}?gh_jid=7793005`],['7793999',`${base}?gh_jid=7793999`]]);
 }
});
test('distinct provider IDs sharing a URL are all kept for the ingestion guard',async()=>{
 const jobs=await fetchAts({provider_key:'greenhouse',tenant_key:'acme'},{},greenhouse([
  {id:1,title:'A',absolute_url:'https://acme.test/careers'},{id:2,title:'B',absolute_url:'https://acme.test/careers'}
 ]));
 assert.deepEqual(jobs.map(j=>j.external_job_id),['1','2']);
});
test('an exact repeat of one provider ID is one posting; the same ID with a different URL is rejected',async()=>{
 const sr=content=>async()=>response({totalFound:content.length,content});
 const once=await fetchAts({provider_key:'smartrecruiters',tenant_key:'Acme'},{},sr([
  {id:'9',name:'Engineer',ref:'https://api.smartrecruiters.com/v1/companies/Acme/postings/9'},
  {id:'9',name:'Engineer',ref:'https://api.smartrecruiters.com/v1/companies/Acme/postings/9'}
 ]),{listing:true});
 assert.equal(once.length,1);
 await assert.rejects(fetchAts({provider_key:'greenhouse',tenant_key:'acme'},{},greenhouse([
  {id:5,title:'A',absolute_url:'https://acme.test/jobs?gh_jid=5'},{id:5,title:'A',absolute_url:'https://acme.test/jobs?gh_jid=6'}
 ])),/ats_duplicate_external_id_conflict/);
});

test('database-trimmed ATS titles and locations do not reopen reviewed postings',()=>{
 const job={title:'Platform Engineer ',location:' Remote - US ',description:'Build systems.',salary_min:100000,salary_max:150000,content_hash:'same'};
 const prior={...job,title:'Platform Engineer',location:'Remote - US',status:'shadow_candidate',description_snapshot:{_ats_content_hash:'same',_ats_pending_review:false}};
 assert.equal(classifyPosting(job,prior),'known_unchanged');
 assert.equal(classifyPosting({...job,title:'Senior Platform Engineer '},prior),'changed');
 assert.equal(classifyPosting({...job,location:'California '},prior),'changed');
 assert.equal(classifyPosting({...job,content_hash:'different'},prior),'changed');
 assert.equal(classifyPosting(job,{...prior,description_snapshot:{_ats_content_hash:'same',_ats_pending_review:true}}),'pending');
});
// #1270: sliced ingestion hydrates only its own Greenhouse postings.
const gh={provider_key:'greenhouse',tenant_key:'big'};
const listed=ids=>ids.map(id=>({external_job_id:id,url:`https://boards.greenhouse.io/big/jobs/${id}`}));
test('Greenhouse listing mode omits bodies; detail hydration fetches each posting with bounded concurrency',async()=>{
 let url;await fetchAts(gh,{},async u=>{url=new URL(u);return response({jobs:[{id:1,title:'A',absolute_url:'https://boards.greenhouse.io/big/jobs/1'}]});},{listing:true});
 assert.equal(url.searchParams.has('content'),false);
 let active=0,peak=0;const ids=Array.from({length:30},(_,i)=>String(i+10));
 const {jobs,closed_external_job_ids}=await fetchAtsDetails(gh,listed(ids),async u=>{
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,1));active--;
  const id=new URL(u).pathname.split('/').pop();
  return response({id:Number(id),title:`Role ${id}`,absolute_url:`https://boards.greenhouse.io/big/jobs/${id}`,content:'&lt;p&gt;Body&lt;/p&gt;'});
 });
 assert.ok(peak<=DETAIL_CONCURRENCY);assert.deepEqual(jobs.map(j=>j.external_job_id),ids,'listing order is kept');assert.deepEqual(closed_external_job_ids,[]);
 assert.ok(jobs.every(j=>j.description&&j.raw_payload.content));
});
test('detail hydration fails closed on identity mismatch and on a detail endpoint that mostly 404s',async()=>{
 await assert.rejects(fetchAtsDetails(gh,listed(['1']),async()=>response({id:2,title:'B',absolute_url:'https://boards.greenhouse.io/big/jobs/2'})),/ats_detail_identity_mismatch/);
 await assert.rejects(fetchAtsDetails(gh,listed(['1']),async()=>response({id:1,title:'A',absolute_url:'https://elsewhere.test/1'})),/ats_detail_identity_mismatch/);
 const missing=async()=>new Response('{}',{status:404});
 await assert.rejects(fetchAtsDetails(gh,listed(Array.from({length:20},(_,i)=>String(i))),missing),/ats_detail_unavailable/);
 const few=await fetchAtsDetails(gh,listed(['1','2']),async u=>u.endsWith('/2')?new Response('{}',{status:404}):response({id:1,title:'A',absolute_url:'https://boards.greenhouse.io/big/jobs/1'}));
 assert.deepEqual(few.closed_external_job_ids,['2']);assert.equal(few.jobs.length,1);
 let requests=0;
 await assert.rejects(fetchAtsDetails(gh,listed(Array.from({length:40},(_,i)=>String(i))),async()=>{requests++;return new Response('',{status:500});}),/ats_http_500/);
 assert.ok(requests<=DETAIL_CONCURRENCY,'a failed slice stops issuing detail requests');
 // Providers whose listing is already complete are returned untouched, with no requests.
 const lever=listed(['1']);assert.equal((await fetchAtsDetails({provider_key:'lever'},lever,async()=>{throw new Error('no request expected');})).jobs,lever);
});
// #1305: Workday (CXS) and Gem job-board providers, replayed from recorded public fixtures.
const fixtures=JSON.parse(readFileSync(new URL('./test-fixtures/ats-workday-gem.json',import.meta.url),'utf8'));
const wdFix=fixtures.workday,gemFix=fixtures.gem;
const wd={provider_key:'workday',tenant_key:wdFix.tenant_key};
const wdCxs='/wday/cxs/nvidia/NVIDIAExternalCareerSite';
const wdSite='https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite';
const reqId=path=>path.split('_').pop();
// Serves the recorded board: POST .../jobs pages the listing, GET .../job/... returns a detail.
function workdayTransport({listing=wdFix.listing,details=wdFix.details,log=[]}={}){
 return async(u,init={})=>{
  const url=new URL(u);log.push({method:init.method||'GET',path:url.pathname,body:init.body&&JSON.parse(init.body)});
  assert.equal(url.hostname,'nvidia.wd5.myworkdayjobs.com');assert.ok(url.pathname.startsWith(wdCxs));
  const path=url.pathname.slice(wdCxs.length);
  if(path==='/jobs'){
   assert.equal(init.method,'POST');const {offset,limit}=JSON.parse(init.body);assert.equal(limit,20);
   return response({...listing,total:offset===0?listing.total:0,jobPostings:listing.jobPostings.slice(offset,offset+limit)});
  }
  return details[decodeURIComponent(path)]?response(details[decodeURIComponent(path)]):new Response('{}',{status:404});
 };
}
test('Workday listing pages the CXS board without bodies or manufactured dates',async()=>{
 const log=[];const jobs=await fetchAts(wd,{},workdayTransport({log}),{listing:true});
 assert.deepEqual(log.map(l=>[l.method,l.path]),[['POST',`${wdCxs}/jobs`]],'listing issues no detail requests');
 assert.deepEqual(log[0].body,{appliedFacets:{},limit:20,offset:0,searchText:''});
 assert.deepEqual(jobs.map(j=>j.external_job_id),wdFix.listing.jobPostings.map(p=>reqId(p.externalPath)));
 assert.deepEqual(jobs.map(j=>j.external_job_id),['JR2026658','JR2023962','JR2024785'],'the trailing requisition ID is the identity');
 assert.deepEqual(jobs.map(j=>j.url),wdFix.listing.jobPostings.map(p=>wdSite+p.externalPath));
 assert.ok(jobs.every(j=>j.description===''&&j.source_posted_at===null&&j.source_posted_at_confidence==='unknown'),'relative postedOn never becomes a date');
});
test('Workday whole-board fetch hydrates details with stable identity and content',async()=>{
 const first=await fetchAts(wd,{},workdayTransport()),again=await fetchAts(wd,{},workdayTransport());
 assert.equal(first.length,3);
 const strip=jobs=>jobs.map(({raw_payload,...j})=>j);assert.deepEqual(strip(again),strip(first),'identity and hashed fields are stable across runs');
 const ml=first.find(j=>j.external_job_id==='JR2024785');
 assert.equal(ml.location,'US, CA, Santa Clara; US, CA, Remote');assert.equal(ml.source_posted_at,'2026-10-10T00:00:00.000Z');assert.equal(ml.source_posted_at_confidence,'high');
 // startDate is a calendar date; the freshness gate gives it a day-precision grace (#1313).
 assert.equal(ml.source_posted_at_precision,'day');
 assert.equal(ml.employment_type,'Full time');assert.ok(ml.description.length>50&&!/[<>]/.test(ml.description));
 assert.equal(ml.url,ml.raw_payload.jobPostingInfo.externalUrl,'the constructed URL is the official posting URL');
});
test('Workday slice hydration fetches only the slice and reports closed postings',async()=>{
 const listing=await fetchAts(wd,{},workdayTransport(),{listing:true});
 const log=[];const [gone,kept,unposted]=listing;
 const details={...wdFix.details};delete details[gone.raw_payload.externalPath];
 const p=unposted.raw_payload.externalPath;details[p]={...details[p],jobPostingInfo:{...details[p].jobPostingInfo,posted:false}};
 const r=await fetchAtsDetails(wd,listing,workdayTransport({details,log}));
 assert.deepEqual(r.jobs.map(j=>j.external_job_id),[kept.external_job_id]);
 assert.deepEqual(r.closed_external_job_ids,[gone.external_job_id,unposted.external_job_id].sort());
 assert.ok(log.every(l=>l.method==='GET'&&l.path.startsWith(`${wdCxs}/job/`)));assert.equal(log.length,3);
 const swapped={...wdFix.details,[kept.raw_payload.externalPath]:wdFix.details[gone.raw_payload.externalPath]};
 await assert.rejects(fetchAtsDetails(wd,[kept],workdayTransport({details:swapped})),/ats_detail_identity_mismatch/);
 await assert.rejects(fetchAtsDetails(wd,[{...kept,url:'https://elsewhere.test/job/x'}],workdayTransport()),/ats_detail_identity_mismatch/);
});
test('Workday paging trusts the first-page total and fails closed on short, truncated or invalid boards',async()=>{
 const synth=n=>({total:n,jobPostings:Array.from({length:n},(_,i)=>({title:`Engineer ${i}`,externalPath:`/job/US-Remote/Engineer-${i}_R${1000+i}`,locationsText:'US, Remote'}))});
 const log=[];const jobs=await fetchAts({...wd,query_defaults:{}},{defaults:{applied_facets:{locations:['abc']}}},workdayTransport({listing:synth(45),log}),{listing:true});
 assert.equal(jobs.length,45);assert.deepEqual(log.map(l=>l.body.offset).sort((a,b)=>a-b),[0,20,40]);
 assert.ok(log.every(l=>l.body.appliedFacets.locations[0]==='abc'),'configured facets are sent on every page');
 for(const externalPath of ['/job/%2e%2e/admin_R1','/job/US/x%2Fy_R1','/job/US/a%5Cb_R1','/job/%2E./x_R1'])
  await assert.rejects(fetchAts(wd,{},async()=>response({total:1,jobPostings:[{title:'X',externalPath}]}),{listing:true}),/ats_job_identity_missing/,externalPath);
 const short=synth(45);await assert.rejects(fetchAts(wd,{},workdayTransport({listing:{...short,jobPostings:short.jobPostings.slice(0,44)}}),{listing:true}),/ats_inventory_incomplete/);
 const repeated=synth(45);repeated.jobPostings[44]=repeated.jobPostings[43];
 await assert.rejects(fetchAts(wd,{},workdayTransport({listing:repeated}),{listing:true}),/ats_inventory_incomplete/);
 await assert.rejects(fetchAts(wd,{},workdayTransport({listing:{total:2000,jobPostings:synth(20).jobPostings}}),{listing:true}),/ats_inventory_truncated/);
 await assert.rejects(fetchAts(wd,{},async()=>response({total:'many',jobPostings:[]}),{listing:true}),/ats_invalid_total/);
 await assert.rejects(fetchAts(wd,{},async()=>response({errorCode:'S21'}),{listing:true}),/ats_invalid_inventory/);
 for(const tenant_key of ['nvidia','nvidia.wd5','https://nvidia.wd5.myworkdayjobs.com/x','nvidia.wd5/site/../x','evil.test/site'])
  await assert.rejects(fetchAts({...wd,tenant_key},{},async()=>{throw new Error('no request expected');}),/unsupported_or_unresolved_ats/);
 await assert.rejects(fetchAts(wd,{},async()=>response({total:1,jobPostings:[{title:'X',externalPath:'/job/../../admin'}]}),{listing:true}),/ats_job_identity_missing/);
});
const gem={provider_key:'gem',tenant_key:gemFix.board};
const gemTransport=(log=[],detail={})=>async u=>{
 const url=new URL(u);log.push(url.pathname);assert.equal(url.hostname,'api.gem.com');
 if(url.pathname==='/job_board/v0/rootly/job_posts/')return response(gemFix.listing);
 const id=url.pathname.split('/').pop();return detail[id]?response(detail[id]):new Response('{}',{status:404});
};
test('Gem job board maps the public API and keeps identity stable',async()=>{
 const log=[];const jobs=await fetchAts(gem,{},gemTransport(log)),again=await fetchAts(gem,{},gemTransport());
 assert.deepEqual(log,['/job_board/v0/rootly/job_posts/']);
 assert.deepEqual(jobs.map(j=>j.external_job_id),gemFix.listing.map(p=>p.id));
 const [job]=jobs,raw=gemFix.listing[0];
 assert.equal(job.title,raw.title);assert.equal(job.url,raw.absolute_url);assert.equal(job.location,raw.location.name);
 assert.equal(job.source_posted_at,new Date(raw.first_published_at).toISOString());assert.equal(job.source_posted_at_confidence,'high');assert.equal(job.source_updated_at,new Date(raw.updated_at).toISOString());
 assert.equal(job.employment_type,raw.employment_type);assert.ok(job.description&&!/[<>]/.test(job.description));
 assert.deepEqual(again.map(({raw_payload,...j})=>j),jobs.map(({raw_payload,...j})=>j));
 await assert.rejects(fetchAts(gem,{},async()=>response({code:404})),/ats_invalid_inventory/);
});
test('Gem detail hydration fetches only entries whose listing lacks a body',async()=>{
 const listing=await fetchAts(gem,{},gemTransport(),{listing:true});
 const passthrough=await fetchAtsDetails(gem,listing,async()=>{throw new Error('no request expected');});
 assert.deepEqual(passthrough.jobs,listing);
 const [a,b]=gemFix.listing,bare=listing.map(j=>({...j,description:'',raw_payload:{...j.raw_payload,content:undefined,content_plain:undefined}}));
 const log=[];const r=await fetchAtsDetails(gem,bare,gemTransport(log,{[a.id]:a}));
 assert.deepEqual(log.sort(),[`/job_board/v0/rootly/job_posts/${a.id}`,`/job_board/v0/rootly/job_posts/${b.id}`].sort());
 assert.deepEqual(r.jobs.map(j=>j.external_job_id),[a.id]);assert.ok(r.jobs[0].description);assert.deepEqual(r.closed_external_job_ids,[b.id]);
});
test('a retitled Workday posting keeps its requisition identity',async()=>{
 const path='/job/US-CA-Santa-Clara/Senior-Storage-Infrastructure-Software-Engineer_JR2026658';
 const before=(await fetchAts(wd,{},workdayTransport(),{listing:true})).find(j=>j.external_job_id==='JR2026658');
 const retitledPath='/job/US-CA-Santa-Clara/Principal-Storage-Infrastructure-Engineer_JR2026658';
 const original=wdFix.details[path].jobPostingInfo;
 const listing={total:1,jobPostings:[{...wdFix.listing.jobPostings[0],title:'Principal Storage Infrastructure Engineer',externalPath:retitledPath}]};
 const details={[retitledPath]:{jobPostingInfo:{...original,title:'Principal Storage Infrastructure Engineer',jobPostingId:retitledPath.split('/').pop(),externalUrl:wdSite+retitledPath}}};
 const [after]=await fetchAts(wd,{},workdayTransport({listing,details}));
 assert.equal(after.external_job_id,before.external_job_id);assert.equal(after.title,'Principal Storage Infrastructure Engineer');
 // A jobPostingId without a requisition suffix keeps the whole segment.
 const [plainId]=await fetchAts(wd,{},async()=>response({total:1,jobPostings:[{title:'X',externalPath:'/job/US/Engineer'}]}),{listing:true});
 assert.equal(plainId.external_job_id,'Engineer');
});
test('a whole-board Workday fetch reports postings closed before detail',async()=>{
 const details={...wdFix.details};delete details[wdFix.listing.jobPostings[0].externalPath];
 const jobs=await fetchAts(wd,{},workdayTransport({details}));
 assert.equal(jobs.length,2);assert.deepEqual(jobs.closed_external_job_ids,['JR2026658']);
 assert.equal(Object.keys(jobs).length,2,'the closed list is not an enumerable entry');
});
test('a whole-board Workday fetch shares one deadline between listing and details',async()=>{
 const realNow=Date.now;let now=realNow();Date.now=()=>now;
 try{
  const transport=workdayTransport();
  // The listing consumes the whole 45 s budget; details must not get a fresh one.
  await assert.rejects(fetchAts(wd,{},async(u,init)=>{const r=await transport(u,init);if(init.method==='POST')now+=46000;return r;}),/ats_inventory_timeout/);
 }finally{Date.now=realNow;}
});

// #1314: listing-first whole-board retrieval, on a recorded Greenhouse board.
import {listingFingerprintText,reusableStored,planListingFirst,hydrateListingFirst,LISTING_FIRST_PROVIDERS,LISTING_FIRST_DETAIL_MAX} from './ats-fetch.mjs';
const recorded=JSON.parse(readFileSync(new URL('./test-fixtures/ats-greenhouse.json',import.meta.url),'utf8'));
const ghBoard={provider_key:'greenhouse',tenant_key:recorded.board};
// Replays the recorded API: the listing, the content=true board and one detail per posting.
function recordedGreenhouse(edit=x=>x){
 const calls={listing:0,board:0,detail:[]};
 const transport=async url=>{
  const u=new URL(url), base=`/v1/boards/${recorded.board}/jobs`;
  assert.equal(u.origin,'https://boards-api.greenhouse.io');
  if(u.pathname===base){if(u.searchParams.get('content')==='true'){calls.board++;return response(edit(structuredClone(recorded.content_board)));}calls.listing++;return response(edit(structuredClone(recorded.listing)));}
  const id=decodeURIComponent(u.pathname.slice(base.length+1));calls.detail.push(id);
  const detail=edit({jobs:[structuredClone(recorded.details[id])]}).jobs[0];
  return detail?response(detail):new Response('{}',{status:404});
 };
 return {calls,transport};
}
const storedFrom=(jobs,patch={})=>new Map(jobs.map(j=>[j.external_job_id,{id:`row-${j.external_job_id}`,title:j.title,location:j.location,url:j.url,ats_source_updated_at:j.source_updated_at,content_hash:`stored-${j.external_job_id}`,consistent:true,...(patch[j.external_job_id]||{})}]));
test('recorded Greenhouse listing and content=true board agree on every field but the body',async()=>{
 assert.deepEqual([...LISTING_FIRST_PROVIDERS],['greenhouse'],'Workday has no listing update time; other providers return complete listings');
 const {transport}=recordedGreenhouse();
 const listing=await fetchAts(ghBoard,{},transport,{listing:true}), full=await fetchAts(ghBoard,{},transport);
 assert.equal(listing.length,3);
 for(const [i,l] of listing.entries()){
  const {description:d1,raw_payload:r1,...a}=l, {description:d2,raw_payload:r2,...b}=full[i];
  assert.deepEqual(a,b);assert.equal(d1,'');assert.ok(d2.length>100);assert.ok(a.source_updated_at&&a.source_posted_at);
 }
 assert.equal(listingFingerprintText(listing),listingFingerprintText(full));
 // The detail payload is the content=true entry.
 const detail=await fetchAtsDetails(ghBoard,listing,transport);
 assert.deepEqual(detail.jobs.map(({raw_payload,...j})=>j),full.map(({raw_payload,...j})=>j));
});
test('the listing fingerprint ignores order and changes with any identity, title, location or time',async()=>{
 const {transport}=recordedGreenhouse();
 const jobs=await fetchAts(ghBoard,{},transport,{listing:true}), text=listingFingerprintText(jobs);
 assert.equal(listingFingerprintText([...jobs].reverse()),text);
 for(const change of [{title:'Renamed'},{location:'Elsewhere'},{source_updated_at:'2026-10-12T00:00:00.000Z'},{source_posted_at:'2026-10-12T00:00:00.000Z'},{url:'https://job-boards.greenhouse.io/x/1'}])
  assert.notEqual(listingFingerprintText([{...jobs[0],...change},...jobs.slice(1)]),text,JSON.stringify(change));
 assert.notEqual(listingFingerprintText(jobs.slice(1)),text,'a removed posting');
 assert.notEqual(listingFingerprintText([...jobs,{...jobs[0],external_job_id:'999'}]),text,'a new posting');
});
test('a stored row is reused only when identity, title, location, URL and update time match and its hash is consistent',async()=>{
 const {transport}=recordedGreenhouse();
 const [entry]=await fetchAts(ghBoard,{},transport,{listing:true}), row=storedFrom([entry]).get(entry.external_job_id);
 assert.equal(reusableStored(entry,row),true);
 // A stored timestamp in another offset is the same instant.
 assert.equal(reusableStored(entry,{...row,ats_source_updated_at:new Date(entry.source_updated_at).toISOString().replace('Z','+00:00')}),true);
 // Only the update time ingestion recorded with the hash counts, not the column other tools can write.
 assert.equal(reusableStored(entry,{...row,ats_source_updated_at:undefined,source_updated_at:entry.source_updated_at}),false);
 for(const patch of [{consistent:false},{consistent:null},{ats_source_updated_at:'2026-01-01T00:00:00Z'},{ats_source_updated_at:null},{title:entry.title+' '},{location:'Elsewhere'},{url:entry.url+'/'}])
  assert.equal(reusableStored(entry,{...row,...patch}),false,JSON.stringify(patch));
 assert.equal(reusableStored({...entry,source_updated_at:null},row),false,'no provider update time, no reuse');
 assert.equal(reusableStored(entry,undefined),false);
});
test('details are fetched only for new or updated postings; known postings are rebuilt untouched',async()=>{
 const {calls,transport}=recordedGreenhouse();
 const listed=await fetchAts(ghBoard,{},transport,{listing:true});
 const [known,updated,third]=listed;
 // `updated` was stored at an older provider update time; the other two are current.
 const stored=storedFrom(listed,{[updated.external_job_id]:{ats_source_updated_at:'2026-01-01T00:00:00Z'}});
 const plan=planListingFirst(listed,stored);
 assert.deepEqual(plan.fetch.map(j=>j.external_job_id),[updated.external_job_id]);assert.equal(plan.full_refresh,false);
 const r=await hydrateListingFirst(ghBoard,listed,plan,stored,transport);
 assert.deepEqual(calls.detail,[updated.external_job_id]);assert.equal(r.detail_requests,1);
 assert.deepEqual(r.jobs.map(j=>j.external_job_id),listed.map(j=>j.external_job_id),'listing order is kept');
 const rebuilt=r.jobs.find(j=>j.external_job_id===known.external_job_id);
 assert.equal(rebuilt.reused_job_id,`row-${known.external_job_id}`);assert.equal(rebuilt.content_hash,`stored-${known.external_job_id}`);assert.equal(rebuilt.description,null,'the body is filled from the stored row at commit, never from the listing');
 assert.ok(r.jobs.find(j=>j.external_job_id===updated.external_job_id).description.length>100);
 assert.equal(r.jobs.find(j=>j.external_job_id===third.external_job_id).reused_job_id,`row-${third.external_job_id}`);
 // Nothing new or updated: zero detail requests.
 const none=recordedGreenhouse(), all=await hydrateListingFirst(ghBoard,listed,planListingFirst(listed,storedFrom(listed)),storedFrom(listed),none.transport);
 assert.deepEqual(none.calls,{listing:0,board:0,detail:[]});assert.ok(all.jobs.every(j=>j.reused_job_id));
});
test('a closed posting is absent from the listing, and one closing before detail is reported',async()=>{
 const gone=recorded.listing.jobs[2].id;
 const {calls,transport}=recordedGreenhouse(p=>({jobs:p.jobs.filter(j=>j.id!==gone)}));
 const listed=await fetchAts(ghBoard,{},transport,{listing:true});
 assert.equal(listed.length,2);assert.ok(!listed.some(j=>j.external_job_id===String(gone)));
 // A posting listed, then 404 on detail.
 const raced=recordedGreenhouse(p=>p.jobs.length===1&&p.jobs[0]?.id===recorded.listing.jobs[0].id?{jobs:[]}:p);
 const full=await fetchAts(ghBoard,{},raced.transport,{listing:true});
 const stored=storedFrom(full.slice(1));
 const r=await hydrateListingFirst(ghBoard,full,planListingFirst(full,stored),stored,raced.transport);
 assert.deepEqual(r.closed_external_job_ids,[String(recorded.listing.jobs[0].id)]);assert.equal(r.jobs.length,2);
 assert.equal(calls.detail.length,0);
});
test('many new or updated postings fall back to one content=true board read',()=>{
 const listed=Array.from({length:400},(_,i)=>({external_job_id:String(i),title:'T',location:null,url:`https://x.test/${i}`,source_updated_at:'2026-10-01T00:00:00.000Z'}));
 const known=n=>new Map(listed.slice(0,n).map(j=>[j.external_job_id,{id:j.external_job_id,title:'T',location:null,url:j.url,ats_source_updated_at:j.source_updated_at,consistent:true}]));
 assert.equal(planListingFirst(listed,known(400-LISTING_FIRST_DETAIL_MAX)).full_refresh,false);
 assert.equal(planListingFirst(listed,known(400-LISTING_FIRST_DETAIL_MAX-1)).full_refresh,true);
 assert.equal(planListingFirst(listed,new Map()).full_refresh,true,'a new board is one content=true read');
 // Small boards: up to a quarter of the board (at least one) is fetched per posting.
 assert.equal(planListingFirst(listed.slice(0,2),known(1)).full_refresh,false);
 assert.equal(planListingFirst(listed.slice(0,8),known(5)).full_refresh,true);
 assert.equal(planListingFirst([],new Map()).full_refresh,false);
});

test('one deadline can cover several retrievals for a source',async()=>{
 const {RETRIEVAL_BUDGET_MS}=await import('./ats-fetch.mjs');
 assert.equal(RETRIEVAL_BUDGET_MS,45000);
 let requests=0;const transport=async()=>{requests++;return response({jobs:[]});};
 const spent=Date.now()-1;
 await assert.rejects(fetchAts(ghBoard,{},transport,{listing:true,deadline:spent}),/ats_inventory_timeout/);
 await assert.rejects(fetchAtsDetails(ghBoard,listed(['1']),transport,{deadline:spent}),/ats_inventory_timeout/);
 assert.equal(requests,0,'an exhausted shared deadline issues no request');
 assert.deepEqual(await fetchAts(ghBoard,{},transport,{listing:true,deadline:Date.now()+1000}),[]);assert.equal(requests,1);
});
// SmartRecruiters lists postings without jobAd; bodies exist only on the
// per-posting detail (recorded from the public API, trimmed).
const srFix=JSON.parse(readFileSync(new URL('./test-fixtures/ats-smartrecruiters.json',import.meta.url),'utf8'));
const srSource={provider_key:'smartrecruiters',tenant_key:srFix.tenant_key};
const srListPath=`/v1/companies/${srFix.tenant_key}/postings`;
function srTransport({details=srFix.details,log=[]}={}){
 return async u=>{
  const url=new URL(u);assert.equal(url.hostname,'api.smartrecruiters.com');log.push(url.pathname);
  if(url.pathname===srListPath)return response(srFix.listing);
  const id=url.pathname.slice(srListPath.length+1);
  return details[id]?response(details[id]):new Response('{}',{status:404});
 };
}
test('SmartRecruiters listing mode carries no bodies and makes no detail requests',async()=>{
 const log=[];const jobs=await fetchAts(srSource,{},srTransport({log}),{listing:true});
 assert.deepEqual(log,[srListPath]);
 assert.deepEqual(jobs.map(j=>j.description),['','']);
 assert.equal(jobs[0].url,srFix.listing.content[0].ref);
});
test('SmartRecruiters whole-board fetch hydrates jobAd sections and keeps listing identity',async()=>{
 const log=[];const jobs=await fetchAts(srSource,{},srTransport({log}));
 const [first,second]=srFix.listing.content;
 assert.deepEqual(log.slice(1).sort(),[`${srListPath}/${first.id}`,`${srListPath}/${second.id}`].sort());
 assert.deepEqual(jobs.map(j=>[j.external_job_id,j.url]),[[first.id,first.ref],[second.id,second.ref]]);
 assert.equal(jobs[0].description,'Axiado builds hardware security processors. Own system-level verification of SoC platforms. BS in EE 5+ years verification Hybrid in San Jose.');
 assert.match(jobs[1].description,/Write firmware for secure boot\./);
 assert.equal(jobs[0].source_posted_at,'2026-10-16T07:36:51.347Z');assert.equal(jobs[0].source_posted_at_confidence,'high');
 assert.equal(jobs[0].employment_type,'Full-time');assert.equal(jobs[0].location,'Hyderabad, TS, in');
 // The official page stays on the payload for verification.
 assert.equal(jobs[0].raw_payload.postingUrl,srFix.details[first.id].postingUrl);
});
test('SmartRecruiters slice hydration reports closed postings and fails closed on bad details',async()=>{
 const listing=await fetchAts(srSource,{},srTransport(),{listing:true});
 const [first,second]=srFix.listing.content;
 const inactive={...srFix.details,[second.id]:{...srFix.details[second.id],active:false}};
 const r=await fetchAtsDetails(srSource,listing,srTransport({details:inactive}));
 assert.deepEqual(r.jobs.map(j=>j.external_job_id),[first.id]);assert.deepEqual(r.closed_external_job_ids,[second.id]);
 const gone=await fetchAtsDetails(srSource,listing,srTransport({details:{[first.id]:srFix.details[first.id]}}));
 assert.deepEqual(gone.closed_external_job_ids,[second.id]);
 await assert.rejects(fetchAtsDetails(srSource,[listing[0]],srTransport({details:{[first.id]:srFix.details[second.id]}})),/ats_detail_identity_mismatch/);
 const {jobAd:_,...bodiless}=srFix.details[first.id];
 await assert.rejects(fetchAtsDetails(srSource,[listing[0]],srTransport({details:{[first.id]:bodiless}})),/ats_invalid_detail/);
});
test('SmartRecruiters details run with bounded concurrency',async()=>{
 const ids=Array.from({length:30},(_,i)=>String(744000200000000+i));
 const entries=ids.map(id=>({external_job_id:id,url:`https://api.smartrecruiters.com/v1/companies/${srFix.tenant_key}/postings/${id}`}));
 let inFlight=0,peak=0;
 const r=await fetchAtsDetails(srSource,entries,async u=>{
  inFlight++;peak=Math.max(peak,inFlight);await new Promise(resolve=>setTimeout(resolve,2));inFlight--;
  const id=new URL(u).pathname.split('/').pop();return response({...srFix.details[srFix.listing.content[0].id],id});
 });
 assert.equal(r.jobs.length,30);assert.ok(peak<=DETAIL_CONCURRENCY);
});
test('a request cut off by the retrieval deadline reports ats_inventory_timeout',async()=>{
 const timeout=()=>Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});
 // Deadline shorter than the 20 s per-request cap: the cut-off is the retrieval budget.
 await assert.rejects(fetchAtsDetails(srSource,[{external_job_id:'1',url:'https://api.smartrecruiters.com/v1/companies/Axiado/postings/1'}],async()=>{throw timeout();},{deadline:Date.now()+5000}),/ats_inventory_timeout/);
 // With budget to spare, a slow single request keeps its own timeout error.
 await assert.rejects(fetchAtsDetails(srSource,[{external_job_id:'1',url:'https://api.smartrecruiters.com/v1/companies/Axiado/postings/1'}],async()=>{throw timeout();},{deadline:Date.now()+40000}),e=>e.name==='TimeoutError');
});
// Dover: a synthetic careers page in the shape app.dover.io serves (page record, paged
// listing without bodies, one application-portal detail per posting).
const doverPage='0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',doverJob='1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',doverJob2='2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e';
const dover={provider_key:'dover',tenant_key:doverPage.toUpperCase()};
const doverLoc=[{location_type:'HYBRID',location_option:{display_name:'San Mateo, CA'}},{location_type:'REMOTE',location_option:{display_name:'United States'}}];
const doverDetailOf=(id,extra={})=>({id,client_id:doverPage,client_name:'Northwind',title:id===doverJob?'Software Engineer - AI':'Data Engineer',active:true,is_private:false,created:'2024-04-18T23:20:44.866240Z',locations:doverLoc,
 user_provided_description:'<p>Build <strong>LLM</strong> tutors at northwind.example.</p>',compensation:{lower_bound:120000,upper_bound:190000,currency_code:'USD',salary_range_type:'YEARLY',employment_type:'FULL_TIME'},...extra});
const doverTransport=(log=[],{pages=[[doverJob],[doverJob2]],detail={},page={}}={})=>async u=>{
 const url=new URL(u);log.push(url.pathname+url.search);assert.equal(url.hostname,'app.dover.io');
 if(url.pathname===`/api/v1/careers-page/${doverPage}`)return response({id:doverPage,slug:'northwind',name:'Northwind',primary_domain:'northwind.example',...page});
 if(url.pathname===`/api/v1/careers-page/${doverPage}/jobs`){
  const n=Number(url.searchParams.get('page')||1),ids=pages[n-1]||[];
  return response({count:pages.flat().length,next:n<pages.length?`https://app.dover.io/api/v1/careers-page/${doverPage}/jobs?page=${n+1}`:null,results:ids.map(id=>({id,title:id===doverJob?'Software Engineer - AI':'Data Engineer',locations:doverLoc,workplace_type:'HYBRID',is_published:true}))});
 }
 const id=url.pathname.split('/').pop();
 if(url.pathname.startsWith('/api/v1/inbound/application-portal-job/'))return detail[id]===404?new Response('{}',{status:404}):response(detail[id]||doverDetailOf(id));
 return new Response('{}',{status:404});
};
test('Dover listing follows next pages on the same board and carries no bodies',async()=>{
 const log=[];const jobs=await fetchAts(dover,{},doverTransport(log),{listing:true});
 assert.deepEqual(log,[`/api/v1/careers-page/${doverPage}`,`/api/v1/careers-page/${doverPage}/jobs`,`/api/v1/careers-page/${doverPage}/jobs?page=2`]);
 assert.deepEqual(jobs.map(j=>[j.external_job_id,j.url,j.location,j.description]),[
  [doverJob,`https://app.dover.com/apply/northwind/${doverJob}`,'San Mateo, CA; United States (Remote)',''],
  [doverJob2,`https://app.dover.com/apply/northwind/${doverJob2}`,'San Mateo, CA; United States (Remote)','']]);
});
test('Dover whole-board fetch hydrates bodies and pay; the record date stays low confidence',async()=>{
 const [job]=await fetchAts(dover,{},doverTransport(undefined,{pages:[[doverJob]]}));
 assert.equal(job.description,'Build LLM tutors at northwind.example.');
 assert.deepEqual([job.salary_min,job.salary_max,job.salary_currency,job.employment_type],[120000,190000,'USD','FULL_TIME']);
 assert.deepEqual([job.source_posted_at,job.source_posted_at_confidence],['2024-04-18T23:20:44.866Z','low']);
 assert.equal(job.url,`https://app.dover.com/apply/northwind/${doverJob}`);
});
test('Dover fails closed on a foreign next link, a detail for another board and a page without a slug; inactive postings are closed',async()=>{
 const foreign=async u=>{const url=new URL(u);if(url.pathname.endsWith('/jobs'))return response({results:[],next:'https://app.dover.io/api/v1/careers-page/00000000-0000-4000-8000-000000000000/jobs?page=2'});return doverTransport()(u);};
 await assert.rejects(fetchAts(dover,{},foreign,{listing:true}),/ats_invalid_inventory/);
 await assert.rejects(fetchAts(dover,{},doverTransport(undefined,{page:{slug:null}}),{listing:true}),/ats_invalid_inventory/);
 await assert.rejects(fetchAts(dover,{},doverTransport(undefined,{pages:[[doverJob]],detail:{[doverJob]:doverDetailOf(doverJob,{client_id:'00000000-0000-4000-8000-000000000000'})}})),/ats_detail_identity_mismatch/);
 const jobs=await fetchAts(dover,{},doverTransport(undefined,{detail:{[doverJob2]:doverDetailOf(doverJob2,{active:false})}}));
 assert.deepEqual(jobs.map(j=>j.external_job_id),[doverJob]);assert.deepEqual(jobs.closed_external_job_ids,[doverJob2]);
 await assert.rejects(fetchAts({provider_key:'dover',tenant_key:'northwind'},{},doverTransport()),/unsupported_or_unresolved_ats/);
});
// Rippling and Pinpoint: synthetic boards in the shapes their public APIs serve.
const ripJobs=['3c4d5e6f-7a8b-4c3d-ae4f-5a6b7c8d9eaf','4d5e6f7a-8b9c-4d4e-bf5a-6b7c8d9eafb0','5e6f7a8b-9c0d-4e5f-8a6b-7c8d9eafb0c1'];
const rippling={provider_key:'rippling',tenant_key:'northwind-careers'};
const ripTransport=(log=[],{detail={},total=3,pageSize=2}={})=>async u=>{
 const url=new URL(u);log.push(url.pathname+url.search);assert.equal(url.hostname,'ats.rippling.com');
 if(url.pathname==='/api/v2/board/northwind-careers/jobs'){
  const page=Number(url.searchParams.get('page')),items=ripJobs.slice(page*pageSize,page*pageSize+pageSize);
  return response({items:items.map(id=>({id,name:'Applied AI Engineer',url:`https://ats.rippling.com/northwind-careers/jobs/${id}`,locations:[{name:'San Francisco, CA'},{name:'Remote (United States)'}]})),page,pageSize,totalItems:total,totalPages:Math.ceil(ripJobs.length/pageSize)});
 }
 const id=url.pathname.split('/').pop();
 if(detail[id]===404)return new Response('{}',{status:404});
 return response(detail[id]||{uuid:id,name:'Applied AI Engineer',board:{slug:'northwind-careers'},companyName:'Northwind',createdOn:'2026-10-01T09:00:00-07:00',unlistedFromSearch:false,
  description:{company:'<p>Northwind builds tutors.</p>',role:'<p>Ship <b>LLM</b> evals.</p>'},employmentType:{label:'SALARIED_FT',id:'Salaried, full-time'},
  payRangeDetails:[{location:'Remote (United States)',currency:'USD',frequency:'YEAR',rangeStart:150000,rangeEnd:180000},{location:'San Francisco, CA',currency:'USD',frequency:'YEAR',rangeStart:170000,rangeEnd:210000}]});
};
test('Rippling listing pages from 0 to totalPages and the whole-board fetch hydrates body, pay and a low-confidence date',async()=>{
 const log=[];const listing=await fetchAts(rippling,{},ripTransport(log),{listing:true});
 assert.deepEqual(log,['/api/v2/board/northwind-careers/jobs?page=0','/api/v2/board/northwind-careers/jobs?page=1']);
 assert.deepEqual(listing.map(j=>[j.external_job_id,j.url,j.location,j.description]),ripJobs.map(id=>[id,`https://ats.rippling.com/northwind-careers/jobs/${id}`,'San Francisco, CA; Remote (United States)','']));
 const [job]=await fetchAts(rippling,{},ripTransport());
 assert.equal(job.description,'Ship LLM evals. Northwind builds tutors.');
 assert.deepEqual([job.salary_min,job.salary_max,job.salary_currency,job.employment_type],[150000,210000,'USD','Salaried, full-time']);
 assert.deepEqual([job.source_posted_at,job.source_posted_at_confidence],['2026-10-01T16:00:00.000Z','low']);
});
test('Rippling merges a posting listed once per location and checks completeness by rows',async()=>{
 const rows=[{id:ripJobs[0],name:'Applied AI Engineer',locations:[{name:'San Francisco, CA'}]},{id:ripJobs[1],name:'Data Engineer',locations:[{name:'Fresno, CA'}]},{id:ripJobs[0],name:'Applied AI Engineer',locations:[{name:'Remote (United States)'}]}];
 const t=async u=>{const page=Number(new URL(u).searchParams.get('page'));return response({items:page===0?rows.slice(0,2):rows.slice(2),page,pageSize:2,totalItems:3,totalPages:2});};
 const jobs=await fetchAts(rippling,{},t,{listing:true});
 assert.deepEqual(jobs.map(j=>[j.external_job_id,j.location]),[[ripJobs[0],'San Francisco, CA; Remote (United States)'],[ripJobs[1],'Fresno, CA']]);
});
test('Rippling fails closed on a short board or a detail for another posting; unlisted and 404 postings are closed',async()=>{
 await assert.rejects(fetchAts(rippling,{},ripTransport(undefined,{total:4}),{listing:true}),/ats_inventory_incomplete/);
 await assert.rejects(fetchAts(rippling,{},ripTransport(undefined,{detail:{[ripJobs[0]]:{uuid:ripJobs[1],name:'X'}}})),/ats_detail_identity_mismatch/);
 const jobs=await fetchAts(rippling,{},ripTransport(undefined,{detail:{[ripJobs[1]]:{uuid:ripJobs[1],name:'X',unlistedFromSearch:true},[ripJobs[2]]:404}}));
 assert.deepEqual(jobs.map(j=>j.external_job_id),[ripJobs[0]]);assert.deepEqual(jobs.closed_external_job_ids,[ripJobs[1],ripJobs[2]].sort());
 await assert.rejects(fetchAts({provider_key:'rippling',tenant_key:'../x'},{},ripTransport()),/unsupported_or_unresolved_ats/);
});
test('Pinpoint postings.json maps complete postings, accepts custom-domain posting links and refuses other links',async()=>{
 const post=(id,extra={})=>({id,title:'AI Engineer',url:`https://northwind.pinpointhq.com/en/postings/6f7a8b9c-0d1e-4f6a-9b7c-8d9eafb0c1d2`,workplace_type:'remote',location:{name:'Fresno, California'},
  description:'<p>Build agents.</p>',key_responsibilities_header:'What you will do',key_responsibilities:'<ul><li>Evals</li></ul>',compensation_minimum:'130000.0',compensation_maximum:'160000.0',compensation_currency:'USD',compensation_frequency:'year',compensation_visible:true,employment_type_text:'Full Time',...extra});
 const pin={provider_key:'pinpoint',tenant_key:'Northwind'};
 const log=[];const jobs=await fetchAts(pin,{},async u=>{log.push(u);return response({data:[post('101'),post('102',{compensation_frequency:'hour',url:'https://northwind.pinpointhq.com/en/postings/7a8b9c0d-1e2f-4a7b-8c8d-9eafb0c1d2e3'})]});});
 assert.deepEqual(log,['https://northwind.pinpointhq.com/postings.json']);
 assert.deepEqual(jobs.map(j=>[j.external_job_id,j.location,j.salary_min,j.salary_max,j.employment_type]),[['101','Fresno, California (Remote)',130000,160000,'Full Time'],['102','Fresno, California (Remote)',null,null,'Full Time']]);
 assert.equal(jobs[0].description,'Build agents. What you will do Evals');assert.equal(jobs[0].source_posted_at_confidence,'unknown');
 await assert.rejects(fetchAts(pin,{},async()=>response({data:[post('103',{url:'https://evil.example/postings/1'})]})),/ats_job_details_missing/);
 const custom=await fetchAts(pin,{},async()=>response({data:[post('104',{url:'https://jobs.northwind.example/en/postings/6f7a8b9c-0d1e-4f6a-9b7c-8d9eafb0c1d2'})]}));
 assert.equal(custom[0].url,'https://jobs.northwind.example/en/postings/6f7a8b9c-0d1e-4f6a-9b7c-8d9eafb0c1d2');
 await assert.rejects(fetchAts(pin,{},async()=>response({data:[post('105',{url:'http://northwind.pinpointhq.com/en/postings/6f7a8b9c-0d1e-4f6a-9b7c-8d9eafb0c1d2'})]})),/ats_job_details_missing/);
 await assert.rejects(fetchAts(pin,{},async()=>response({jobs:[]})),/ats_invalid_inventory/);
});

test('Dayforce Calbee feed deduplicates same-site IDs and retains California location',async()=>{
 const source={provider_key:'dayforce',tenant_key:'calbeena/CANDIDATEPORTAL'};
 const base={ReferenceNumber:5462,Title:'Regulatory Affairs Manager',Description:'<p>Food manufacturing quality</p>',ClientSiteXRefCode:'CANDIDATEPORTAL',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/calbeena/CANDIDATEPORTAL/jobs/5462',City:'Fairfield',State:'CA',Country:'US',DatePosted:'2026-10-08T03:00:00'};
 const sparse={...base,City:'',State:''};
 const mirror={...base,ReferenceNumber:5492,ClientSiteXRefCode:'CAREERSWITHBRANDING',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/calbeena/CAREERSWITHBRANDING/jobs/5492'};
 const jobs=await fetchAts(source,{},async()=>response([sparse,base,mirror]));
 assert.equal(jobs.length,1,'duplicate 5462 and unrelated mirrored site must not create extra canonical jobs');
 assert.equal(jobs[0].external_job_id,'5462');
 assert.equal(jobs[0].location,'Fairfield, CA, US','locationless duplicate must not erase known California city');
 await assert.rejects(fetchAts(source,{},async()=>response([base,{...base,Title:'Conflicting title'}])),/ats_job_identity_conflict/);
 await assert.rejects(fetchAts(source,{},async()=>response([base,{...base,DatePosted:'2026-10-09T03:00:00'}])),/ats_job_identity_conflict/);
});

test('Dayforce multi-city requisition (one row per city) becomes one posting listing every city',async()=>{
 // Kubota lists requisition 13165 once per Texas city on the same career site.
 const source={provider_key:'dayforce',tenant_key:'kubota/CANDIDATEPORTAL'};
 const base={ReferenceNumber:13165,Title:'Field Service Manager',Description:'<p>Dealer support</p>',ClientSiteXRefCode:'CANDIDATEPORTAL',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/kubota/CANDIDATEPORTAL/jobs/13165',State:'TX',Country:'US',DatePosted:'2026-10-08T01:00:00'};
 const jobs=await fetchAts(source,{},async()=>response([{...base,City:'Amarillo'},{...base,City:'',State:''},{...base,City:'Abilene'},{...base,City:'Amarillo'}]));
 assert.equal(jobs.length,1);
 assert.equal(jobs[0].location,'Amarillo, TX, US; Abilene, TX, US');
});

test('Dayforce public JobFeeds uses one bounded GET, filters the exact career site and preserves full bodies',async()=>{
 const source={provider_key:'dayforce',tenant_key:'wafna/USACAREERSITE'};
 const make=(id,site)=>({ReferenceNumber:id,Title:'Inventory Planning Associate',Description:'<p>Purchase goods and plan inventory</p>',ClientSiteXRefCode:site,JobDetailsUrl:`https://jobs.dayforcehcm.com/en-US/wafna/${site}/jobs/${id}`,City:'Santa Fe Springs',State:'CA',Country:'US',DatePosted:'2026-09-21T03:00:00'});
 let calls=0;
 const jobs=await fetchAts(source,{},async(u,init)=>{calls++;assert.equal(u,'https://www.dayforcehcm.com/api/wafna/V1/JobFeeds');assert.notEqual(init.method,'POST');return response([make(5350,'CANDIDATEPORTAL'),make(5351,'USACAREERSITE')]);});
 assert.equal(calls,1);assert.equal(jobs.length,1);assert.equal(jobs[0].external_job_id,'5351');
 assert.equal(jobs[0].source_posted_at,'2026-09-21T00:00:00.000Z');assert.equal(jobs[0].source_posted_at_precision,'day');
 assert.equal(jobs[0].source_posted_at_confidence,'high');assert.ok(jobs[0].description.includes('Purchase goods'));
 assert.equal(jobs[0].salary_min,null,'unknown pay unit must not be treated as annual salary');
 await assert.rejects(fetchAts(source,{},async()=>response([make(5350,'CANDIDATEPORTAL')])),/ats_career_site_unverified/);
 await assert.rejects(fetchAts(source,{},async()=>response({jobs:[]})),/ats_invalid_inventory/);
 await assert.rejects(fetchAts(source,{},async()=>new Response('',{status:503})),/ats_http_503/);
});


test('Dayforce feed follows one 302 to the tenant regional services host only',async()=>{
 // Live behaviour since Oct 2026: www.dayforcehcm.com/api/<ns>/V1/JobFeeds answers 302 to usNNN-services.
 const source={provider_key:'dayforce',tenant_key:'wafna/USACAREERSITE'};
 const job={ReferenceNumber:5183,Title:'Product Category Specialist',Description:'<p>Category management for Asian food imports</p>',ClientSiteXRefCode:'USACAREERSITE',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/5183',City:'Santa Fe Springs',State:'CA',Country:'US',DatePosted:'2026-09-28T03:00:00'};
 const redirect=location=>new Response(null,{status:302,headers:{location}});
 const seen=[];
 const jobs=await fetchAts(source,{},async(u,init)=>{seen.push([u,init.redirect]);
  return u==='https://www.dayforcehcm.com/api/wafna/V1/JobFeeds'?redirect('https://us262-services.dayforcehcm.com/api/wafna/V1/JobFeeds'):response([job]);});
 assert.deepEqual(seen,[['https://www.dayforcehcm.com/api/wafna/V1/JobFeeds','manual'],['https://us262-services.dayforcehcm.com/api/wafna/V1/JobFeeds','error']]);
 assert.equal(jobs.length,1);assert.equal(jobs[0].external_job_id,'5183');
 for(const bad of ['https://evil.example/api/wafna/V1/JobFeeds','http://us262-services.dayforcehcm.com/api/wafna/V1/JobFeeds','https://us262-services.dayforcehcm.com/api/other/V1/JobFeeds','https://us262-services.dayforcehcm.com/api/wafna/V1/JobFeeds?x=1','https://dayforcehcm.com.evil.example/api/wafna/V1/JobFeeds',''])
  await assert.rejects(fetchAts(source,{},async()=>redirect(bad)),/ats_redirect_refused/,bad);
 // The regional host may not redirect again: the second request refuses redirects.
 await assert.rejects(fetchAts(source,{},async(u,init)=>{if(init.redirect==='error')throw new TypeError('redirect mode is set to error');return redirect('https://us262-services.dayforcehcm.com/api/wafna/V1/JobFeeds');}),/redirect mode/);
});
test('Dayforce Marubeni group feed isolates the employer CANDIDATEPORTAL from subsidiary sites',async()=>{
 const source={provider_key:'dayforce',tenant_key:'mac/CANDIDATEPORTAL'};
 const make=(id,site,title,state)=>({ReferenceNumber:id,Title:title,Description:'<p>Marubeni Group Companies</p>',CompanyName:'Marubeni Group Companies',ClientSiteXRefCode:site,JobDetailsUrl:`https://jobs.dayforcehcm.com/en-US/mac/${site}/jobs/${id}`,City:'',State:state,Country:'US',DatePosted:'2026-10-14T00:00:00'});
 let calls=0;
 const rows=[make(730,'CANDIDATEPORTAL','Administration & Logistics Specialist - Metals','CA'),make(1394,'CANDIDATEPORTAL','Facilities Supervisor','NY'),make(1424,'CANDIDATEPORTAL','Senior Project Manager','NY'),make(1376,'MSCCAREER','Maintenance Technician','IL')];
 const jobs=await fetchAts(source,{},async(url,init)=>{calls++;assert.equal(url,'https://www.dayforcehcm.com/api/mac/V1/JobFeeds');assert.notEqual(init.method,'POST');return response(rows);});
 assert.equal(calls,1);assert.deepEqual(jobs.map(j=>j.external_job_id),['730','1394','1424']);
 assert.equal(jobs[0].location,'CA, US');assert.ok(jobs[0].description.includes('Marubeni Group'));
 assert.equal(jobs[0].salary_min,null,'feed pay units must not be inferred');
});


test('Dayforce Pulmuone public feed maps employer-scoped California logistics requisition',async()=>{
 const source={provider_key:'dayforce',tenant_key:'pulmuone2315/CANDIDATEPORTAL'};
 // Official Pulmuone careers page links this exact Dayforce tenant and job 3115;
 // public JobFeeds independently returned this posting on 2026-10-24.
 const job={ReferenceNumber:3115,Title:'Logistics Analyst II',Description:'<p>Coordinates daily transportation operations.</p>',ClientSiteXRefCode:'CANDIDATEPORTAL',CompanyName:'Pulmuone Foods USA, Inc.',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/pulmuone2315/CANDIDATEPORTAL/jobs/3115',City:'Buena Park',State:'CA',Country:'US',DatePosted:'2026-10-14T03:00:00'};
 let calls=0;
 const rows=await fetchAts(source,{},async(url,init)=>{calls++;assert.equal(url,'https://www.dayforcehcm.com/api/pulmuone2315/V1/JobFeeds');assert.notEqual(init.method,'POST');return response([job]);});
 assert.equal(calls,1);assert.equal(rows.length,1);assert.equal(rows[0].external_job_id,'3115');
 assert.equal(rows[0].location,'Buena Park, CA, US');assert.equal(rows[0].source_posted_at,'2026-10-14T00:00:00.000Z');
 assert.equal(rows[0].source_posted_at_precision,'day');assert.ok(rows[0].description.includes('transportation operations'));
 await assert.rejects(fetchAts(source,{},async()=>response([{...job,ClientSiteXRefCode:'OTHER',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/pulmuone2315/OTHER/jobs/3115'}])),/ats_career_site_unverified/);
});

test('Dayforce Mitsubishi Corporation Americas feed preserves mixed-case career-site identity',async()=>{
 const source={provider_key:'dayforce',tenant_key:'mca/MICMCACombinedCareerSite'};
 const make=(id,site,title,state)=>({ReferenceNumber:id,Title:title,Description:'<p>Mitsubishi International Corporation and Mitsubishi Corporation (Americas)</p>',ClientSiteXRefCode:site,JobDetailsUrl:`https://jobs.dayforcehcm.com/en-US/mca/${site}/jobs/${id}`,City:'',State:state,Country:'US',DatePosted:'2026-10-22T00:00:00'});
 const jobs=await fetchAts(source,{},async url=>{
  assert.equal(url,'https://www.dayforcehcm.com/api/mca/V1/JobFeeds');
  return response([make(736,'MICMCACombinedCareerSite','Senior Assistant Sales and Operations','TX'),make(742,'MICMCACombinedCareerSite','Associate Total Rewards','NY'),make(777,'micmcacombinedcareersite','Unrelated lower-case site','CA')]);
 });
 assert.deepEqual(jobs.map(j=>j.external_job_id),['736','742']);
 assert.deepEqual(jobs.map(j=>j.location),['TX, US','NY, US']);
 await assert.rejects(fetchAts(source,{},async()=>response([make(777,'micmcacombinedcareersite','Wrong site','CA')])),/ats_career_site_unverified/);
});

test('Dayforce legacy namespace sources derive only the exact employer-controlled board site',async()=>{
 const board='https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE';
 const legacy={provider_key:'dayforce',tenant_key:'wafna',public_jobs_url:board};
 const make=(id,site)=>({ReferenceNumber:id,Title:'Product Category Specialist',Description:'<p>Vendor and purchasing coordination</p>',ClientSiteXRefCode:site,JobDetailsUrl:`https://jobs.dayforcehcm.com/en-US/wafna/${site}/jobs/${id}`,City:'Santa Fe Springs',State:'CA',Country:'US',DatePosted:'2026-09-28T03:00:00'});
 let calls=0;
 const rows=await fetchAts(legacy,{},async url=>{calls++;assert.equal(url,'https://www.dayforcehcm.com/api/wafna/V1/JobFeeds');return response([make(5183,'USACAREERSITE'),make(4883,'CANDIDATEPORTAL')]);});
 assert.equal(calls,1);
 assert.deepEqual(rows.map(j=>j.external_job_id),['5183']);
 assert.equal(rows[0].location,'Santa Fe Springs, CA, US');
 // Calbee has the same legacy bare-namespace shape, with a different official site.
 const calbee={provider_key:'dayforce',tenant_key:'calbeena',public_jobs_url:'https://jobs.dayforcehcm.com/en-US/calbeena/CANDIDATEPORTAL'};
 const job={ReferenceNumber:5462,Title:'Quality Specialist',ClientSiteXRefCode:'CANDIDATEPORTAL',JobDetailsUrl:'https://jobs.dayforcehcm.com/en-US/calbeena/CANDIDATEPORTAL/jobs/5462',City:'Fairfield',State:'CA',Country:'US',DatePosted:'2026-10-08T03:00:00'};
 const calbeeRows=await fetchAts(calbee,{},async url=>{assert.equal(url,'https://www.dayforcehcm.com/api/calbeena/V1/JobFeeds');return response([job]);});
 assert.equal(calbeeRows[0].external_job_id,'5462');
 for(const bad of [
   null,
   'https://not-dayforce.example/en-US/wafna/USACAREERSITE',
   'https://jobs.dayforcehcm.com/en-US/other/USACAREERSITE',
   'https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE/jobs/5183',
   'https://jobs.dayforcehcm.com/en-US/wafna/USACAREERSITE?other=1',
   'https://jobs.dayforcehcm.com/en-US/wafna/',
 ]) {
   await assert.rejects(fetchAts({...legacy,public_jobs_url:bad},{},async()=>{throw new Error('unexpected_network_fetch');}),/unsupported_or_unresolved_ats/);
 }
 // A malformed legacy key must not be silently corrected from an unrelated URL.
 await assert.rejects(fetchAts({...legacy,tenant_key:'marubeni_america'},{},async()=>{throw new Error('unexpected_network_fetch');}),/unsupported_or_unresolved_ats/);
});
