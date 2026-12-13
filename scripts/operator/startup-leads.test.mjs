import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePost,keepPost,leadsFromThread,pickThread,compileFilters,unescapeHtml,readHn,HN_API,plausibleCompany,leadsFromGetro,readGetro,GETRO_API,leadsFromJobhive,parseCsv,directoryBoards,directoryMatches,normName,sourceIndex,boardKey,tenantCodeName,fetchDatasetText,DATASET_BASES} from './startup-leads.mjs';

// Synthetic HN items in the Algolia shape (HTML text, one top-level child per post).
const post=(id,html)=>({id,author:'a',created_at:'2026-10-01T15:00:00Z',text:html});
const filters=compileFilters({text_any:['\\b(AI|LLM)\\b'],location_any:['San Francisco','\\bremote\\b[^|]{0,20}\\bUS\\b'],exclude_any:['clearance']});

test('a post names its company, links and supported board; HTML entities and trailing punctuation are cleaned',()=>{
 const p=parsePost(post(1,'Northwind (YC W25) | AI Engineer | San Francisco | <a href="https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;northwind">https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;northwind</a>.<p>We build LLM tutors. https://northwind.example/about.'));
 assert.equal(p.company,'Northwind');
 assert.deepEqual(p.board,{provider:'ashby',tenant:'northwind',board_url:'https://jobs.ashbyhq.com/northwind',url:'https://jobs.ashbyhq.com/northwind'});
 assert.equal(p.website,'https://northwind.example');
 assert.equal(parsePost(post(3,'Litware | AI | SF | https://grnh.se/abc123 https://litware.example')).website,'https://litware.example');
 assert.equal(parsePost(post(2,'Contoso — Applied AI — Remote (US) https://contoso.teamtailor.com/jobs')).company,'Contoso');
 assert.deepEqual(parsePost(post(2,'Contoso | Remote US | https://contoso.teamtailor.com/jobs')).unsupported_boards,['teamtailor']);
 assert.equal(unescapeHtml('a &amp; b &#39;c&#39; &#x2F;'),"a & b 'c' /");
});

test('filters keep matching posts once per company and drop excluded or off-location ones',()=>{
 const thread={children:[
  post(1,'Northwind | AI Engineer | San Francisco | https://jobs.ashbyhq.com/northwind'),
  post(2,'Northwind | LLM Engineer | San Francisco'),
  post(3,'Fabrikam | AI | Berlin | https://jobs.lever.co/fabrikam'),
  post(4,'Contoso | AI | Remote (US) | clearance required'),
  post(5,'Litware | Backend | San Francisco'),
  {id:6,text:null},
 ]};
 assert.deepEqual(leadsFromThread(thread,filters).map(l=>l.company),['Northwind']);
 assert.equal(keepPost(parsePost(post(7,'Tailspin | AI | REMOTE (US only)')),filters),true);
 assert.throws(()=>compileFilters({text_any:[]}),/filters_invalid/);
 assert.deepEqual(['Northwind','Location: Berlin','Backed by Sequoia Capital, Northwind is the AI platform for teams'].map(plausibleCompany),[true,false,false]);
});

test('the newest matching thread is chosen, or the one for an explicit month, through the HN API',async()=>{
 const hits=[{objectID:'1',title:'Ask HN: Who is hiring? (September 2026)',created_at:'2026-09-01T15:00:00Z'},{objectID:'2',title:'Ask HN: Who wants to be hired? (October 2026)',created_at:'2026-10-01T15:00:00Z'},{objectID:'3',title:'Ask HN: Who is hiring? (October 2026)',created_at:'2026-10-01T15:00:00Z'}];
 assert.equal(pickThread(hits).objectID,'3');assert.equal(pickThread(hits,'2026-09').objectID,'1');assert.equal(pickThread(hits,'2025-01'),null);
 const calls=[];
 const fetchImpl=async u=>{calls.push(u);return new Response(JSON.stringify(u.includes('/items/')?{id:3,children:[]}:{hits}),{headers:{'Content-Type':'application/json'}});};
 const hn=await readHn({fetchImpl});
 assert.equal(hn.thread_id,'3');assert.deepEqual(calls,[`${HN_API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=20`,`${HN_API}/items/3`]);
});

test('Getro hits become one lead per portfolio company with the board its job links to',async()=>{
 const org={id:9,name:'Northwind',stage:'series_a'};
 const hits=[
  {title:'Backend Engineer',url:'https://jobs.ashbyhq.com/northwind/1',locations:['San Francisco'],organization:org},
  {title:'AI Engineer',url:'https://northwind.example/careers/2',locations:['San Francisco'],organization:org},
  {title:'LLM Engineer',url:'https://jobs.ashbyhq.com/northwind/3',locations:['San Francisco'],organization:org},
  {title:'AI Engineer',url:'https://jobs.lever.co/fabrikam/4',locations:['Berlin'],organization:{id:10,name:'Fabrikam'}},
  {title:'AI Engineer',url:'https://contoso.teamtailor.com/jobs/5-ai-engineer',locations:[],work_mode:'remote',organization:{id:11,name:'Contoso'}},
 ];
 const f=compileFilters({text_any:['\\b(AI|LLM)\\b'],location_any:['San Francisco','remote']});
 const leads=leadsFromGetro(hits,f,'307');
 assert.deepEqual(leads.map(l=>[l.company,l.board?.provider||null,l.board?.tenant||null,l.unsupported_boards]),[['Northwind','ashby','northwind',[]],['Contoso',null,null,['teamtailor']]]);
 const calls=[];
 const page=n=>Array.from({length:n},(_,i)=>({title:'AI Engineer',url:`https://jobs.ashbyhq.com/n/${i}`,organization:org}));
 const fetchImpl=async(u,init)=>{const body=JSON.parse(init.body);calls.push([u,body.page,body.query]);return new Response(JSON.stringify({results:{jobs:body.page===0?page(50):page(3)}}),{headers:{'Content-Type':'application/json'}});};
 assert.equal((await readGetro({network:'307',query:'ai',fetchImpl})).length,53);
 assert.deepEqual(calls,[[`${GETRO_API}/307/search/jobs`,0,'ai'],[`${GETRO_API}/307/search/jobs`,1,'ai']]);
});

// Synthetic rows in the open jobs dataset's shape (one row per live job).
const job=(company,title,location,url,extra={})=>({company,title,location,url,country_iso:'US',is_remote:false,posted_at:'2026-10-15T00:00:00Z',...extra});
const NOW=Date.parse('2026-10-20T00:00:00Z');

test('jobhive rows become one lead per new supported board, most matching jobs first',()=>{
 const f=compileFilters({text_any:['\\b(AI|LLM)\\b'],location_any:['San Francisco','\\bremote\\b[^|]{0,20}\\bUS\\b'],exclude_any:['clearance'],exclude_company_any:['^staffingco$']});
 const rows=[
  job('northwind','AI Engineer','San Francisco, CA','https://jobs.ashbyhq.com/northwind/11111111-1111-4111-8111-111111111111'),
  job('northwind','LLM Engineer','San Francisco, CA','https://jobs.ashbyhq.com/northwind/22222222-2222-4222-8222-222222222222'),
  job('Fabrikam','AI Engineer','Anywhere','https://fabrikam.wd5.myworkdayjobs.com/External/job/Remote/AI-Engineer_R1',{is_remote:'true',posted_at:null}),
  job('contoso','AI Engineer','San Francisco','https://boards.greenhouse.io/contoso/jobs/123'),
  job('litware','AI Engineer','Berlin','https://jobs.lever.co/litware/abc'),
  job('tailspin','Backend Engineer','San Francisco','https://jobs.lever.co/tailspin/abc'),
  job('oldco','AI Engineer','San Francisco','https://jobs.lever.co/oldco/abc',{posted_at:'2026-08-01T00:00:00Z'}),
  job('staffingco','AI Engineer','San Francisco','https://jobs.lever.co/staffingco/abc'),
  job('secureco','AI Engineer, clearance required','San Francisco','https://jobs.lever.co/secureco/abc'),
  job('customco','AI Engineer','San Francisco','https://customco.example/careers/1'),
  job('northco','AI Engineer','Toronto','https://jobs.lever.co/northco/abc',{is_remote:true,country_iso:'CA'}),
  job('Jj','AI Engineer','San Francisco','https://jj.wd5.myworkdayjobs.com/jobs/job/SF/AI_R1'),
  job('Gilead (Hot Jobs)','AI Engineer','San Francisco','https://gilead.wd1.myworkdayjobs.com/hotjobs/job/SF/AI_R2'),
 ];
 const {leads,known_boards,code_named}=leadsFromJobhive(rows,f,{now:NOW,known:new Set([boardKey('greenhouse','contoso')]),names:new Map([['ashby:northwind','Northwind Labs']])});
 assert.equal(known_boards,1);
 assert.deepEqual(code_named,['workday:jj.wd5/jobs']);
 assert.deepEqual(leads.map(l=>[l.company,l.board.provider,l.board.tenant,l.matching_jobs]),[['Northwind Labs','ashby','northwind',2],['Fabrikam','workday','fabrikam.wd5/External',1],['Gilead','workday','gilead.wd1/hotjobs',1]]);
 assert.equal(tenantCodeName('Gartner',{tenant:'gartner.wd5/ext'}),false);
 assert.equal(leads[0].board.board_url,'https://jobs.ashbyhq.com/northwind');
 assert.match(leads[0].first_line,/^2 matching: AI Engineer \(San Francisco, CA\); LLM Engineer/);
 assert.match(leads[1].first_line,/remote US/);
});

test('the company directory maps watched companies without an API source to candidate boards by exact name',async()=>{
 const csv='ats,name,slug,url\nashby,Northwind Labs,northwind,https://jobs.ashbyhq.com/northwind\ngreenhouse,"Contoso, Inc.",contoso,https://boards.greenhouse.io/contoso\nlever,Fabrikam,fab,https://jobs.lever.co/fab\nteamtailor,Litware,litware,https://litware.teamtailor.com/jobs\n';
 const rows=parseCsv(csv);
 assert.deepEqual(rows[1],{ats:'greenhouse',name:'Contoso, Inc.',slug:'contoso',url:'https://boards.greenhouse.io/contoso'});
 const boards=directoryBoards(rows);
 assert.deepEqual([...boards.keys()],['ashby:northwind','greenhouse:contoso','lever:fab']);
 assert.equal(normName('Contoso, Inc.'),'contoso');assert.equal(normName('Northwind AI'),'northwind');
 const matches=directoryMatches([{company_id:'c1',canonical_name:'Northwind'},{company_id:'c2',canonical_name:'Contoso'},{company_id:'c3',canonical_name:'Litware'},{company_id:'c4',canonical_name:'AI'}],boards);
 assert.deepEqual(matches.map(m=>[m.company_id,m.candidate_urls]),[['c1',['https://jobs.ashbyhq.com/northwind']],['c2',['https://boards.greenhouse.io/contoso']]]);
 const pages=[[{company_id:'c1',canonical_name:'Northwind',provider_key:'official_site',tenant_key:'northwind-careers',public_jobs_url:'https://jobs.ashbyhq.com/northwind',retrieval_mode:'official_page',active:true},{company_id:'c2',canonical_name:'Contoso',provider_key:'greenhouse',tenant_key:'Contoso',retrieval_mode:'public_api',active:true},{company_id:'c3',canonical_name:'Old',provider_key:'lever',tenant_key:'old',retrieval_mode:'public_api',active:false},{company_id:null,canonical_name:'Watched  Only',provider_key:null,tenant_key:null,active:null}]];
 const idx=await sourceIndex({call:async(tool,args)=>({rows:pages[args.offset/200]||[],limit:200,offset:args.offset})},'person-a');
 assert.deepEqual([...idx.boards].sort(),['ashby:northwind','greenhouse:contoso','official_site:northwind-careers']);
 assert.deepEqual(idx.withoutApi,[{company_id:'c1',canonical_name:'Northwind'}]);
 assert.deepEqual([...idx.watched].sort(),['contoso','northwind','old','watched only']);
});

test('the open jobs dataset is read from its canonical jobs/v1 path, with the deprecated jobhive/v1 only as a fallback',async()=>{
 assert.deepEqual(DATASET_BASES,['https://storage.stapply.ai/jobs/v1','https://storage.stapply.ai/jobhive/v1']);
 const calls=[];
 const serve=status=>async u=>{calls.push(u);const ok=!status[u];return new Response(ok?`body of ${u}`:'gone',{status:ok?200:status[u]});};
 const canonical=await fetchDatasetText('manifest.json',{fetchImpl:serve({})});
 assert.deepEqual(canonical,{base:DATASET_BASES[0],text:`body of ${DATASET_BASES[0]}/manifest.json`});
 assert.deepEqual(calls,[`${DATASET_BASES[0]}/manifest.json`]);
 calls.length=0;
 const old=await fetchDatasetText('companies.csv',{fetchImpl:serve({[`${DATASET_BASES[0]}/companies.csv`]:404})});
 assert.equal(old.base,DATASET_BASES[1]);
 assert.deepEqual(calls,[`${DATASET_BASES[0]}/companies.csv`,`${DATASET_BASES[1]}/companies.csv`]);
 await assert.rejects(fetchDatasetText('manifest.json',{fetchImpl:serve({[`${DATASET_BASES[0]}/manifest.json`]:404,[`${DATASET_BASES[1]}/manifest.json`]:410})}),/jobhive_http_404_410/);
 // Once a run has picked a path, later files come from that path only.
 await assert.rejects(fetchDatasetText('companies.csv',{bases:[DATASET_BASES[1]],fetchImpl:serve({[`${DATASET_BASES[1]}/companies.csv`]:404})}),/jobhive_http_404$/);
});
