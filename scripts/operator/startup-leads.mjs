#!/usr/bin/env node
// Startup company leads from Hacker News "Ask HN: Who is hiring?" (official Algolia HN API) and
// from venture-portfolio job boards hosted on Getro (public board search API).
//
//   node scripts/operator/startup-leads.mjs hn --person <id> [--month YYYY-MM] [--filters <file>]
//       Reads the month's thread (default: the newest), keeps top-level posts whose text matches
//       the person's filters, and writes <operator dir>/startup-leads.json: one lead per company
//       with the job-board URL it links (provider/tenant when ApplyGo can read that board).
//       Prints one line per lead. Nothing is written to ApplyGo.
//   node scripts/operator/startup-leads.mjs getro --person <id> [--filters <file>]
//       Searches the Getro boards in the filters' getro_networks (network IDs, e.g. a fund's
//       jobs.<fund>.com board) with each getro_queries term, keeps jobs whose title matches
//       text_any and whose locations match location_any (when given), and writes one lead per
//       portfolio company with the board its job links to. Nothing is written to ApplyGo.
//   node scripts/operator/startup-leads.mjs add --person <id> [--limit <n>] [--priority <n>] [--search]
//       For each lead on a supported board: upsert_company_watch, then resolve_company_ats with the
//       board URL (no web search). With --search, a lead that links only its own website is also
//       watched and resolved with one web search; one that stays unresolved remains an ATS
//       resolution item. Other leads are listed, not added. A lead whose board another watched
//       company already owns prints DUPLICATE (a second name for that company). A lead whose board is
//       already a source of this person's watched companies prints KNOWN and is not watched again. A
//       company already actively watched keeps its watch (only the board is resolved); one in the
//       company catalog without an active watch (for example an owner exclusion) prints NOT_WATCHED
//       and is left alone, so a lead never reactivates it.
//       Idempotent request IDs.
//   node scripts/operator/startup-leads.mjs jobhive --person <id> [--days 30] [--filters <file>]
//       Reads the open ats-scrapers jobs dataset (daily snapshot of live jobs from ATS boards, MIT,
//       https://github.com/kalil0321/ats-scrapers; files under jobs/v1, or the deprecated jobhive/v1
//       while jobs/v1 cannot be read) for the boards ApplyGo reads, keeps jobs whose
//       title matches text_any and whose location matches location_any (posted within --days;
//       undated rows are live postings), and writes one lead per board, most matching jobs first.
//       Boards already among the person's sources are left out (not checked with --filters and no --person). Needs the pinned
//       Parquet reader: npm install --no-save --no-package-lock hyparquet@1.31.2 (Node 22.15+ zstd).
//   node scripts/operator/startup-leads.mjs directory --person <id> [--limit <n>] [--dry-run]
//       For watched companies with no public_api source, looks the company name up in the same
//       dataset's company directory and calls resolve_company_ats with the matching board URLs (no
//       web search). The server's identity check decides; a name match alone never saves a board.
//
// Filters are person policy, so they live in the person's database (job_search_profile.source_policy.discovery),
// never in Git. hn, getro and jobhive read them with get_screening_rules; --filters <file> uses a local file
// instead (tests, offline work). With none stored the command stops and asks for them. The shape:
//   {"text_any": [regex...], "location_any": [regex...], "exclude_any": [regex...],
//    "exclude_company_any": [regex...], "getro_networks": ["<id>", ...], "getro_queries": ["<term>", ...]}
//   (patterns are case-insensitive JavaScript regular expressions; save them with update_screening_rules)
// A post is kept when it matches one text_any pattern, one location_any pattern (when given), and
// no exclude_any pattern. jobhive also drops boards whose company or tenant matches exclude_company_any
// (staffing agencies and job aggregators that post on their own boards).
import zlib from 'node:zlib';
import {existsSync,readFileSync} from 'node:fs';
import process from 'node:process';
import {writeSecureJson,requestId} from './sweep-runner.mjs';
import {McpToolClient} from '../sweep/parallel-sweep.mjs';
import {argValue,configPath,operatorPath,requirePerson} from './session.mjs';
import {detectAts} from '../../neon/functions/src/applygo-mcp/lead-email.mjs';
import {compileDiscoveryFilters} from '../../neon/functions/src/applygo-mcp/screening-pack.mjs';
import {loadDiscoveryFilters} from './screening.mjs';

export const HN_API='https://hn.algolia.com/api/v1';
const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
export const unescapeHtml=s=>String(s||'').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,e)=>e[0]==='#'?String.fromCodePoint(e[1].toLowerCase()==='x'?parseInt(e.slice(2),16):Number(e.slice(1))):(ENTITIES[e.toLowerCase()]??m));
const textOf=html=>unescapeHtml(String(html||'').replace(/<p>/gi,'\n').replace(/<[^>]+>/g,' ')).replace(/[ \t]+/g,' ').trim();
const URL_RE=/https?:\/\/[^\s"'<>()]+/gi;
// Hosts that never name the employer's own website.
const NOT_EMPLOYER=/(^|\.)(news\.ycombinator\.com|ycombinator\.com|linkedin\.com|wellfound\.com|angel\.co|github\.com|twitter\.com|x\.com|youtube\.com|google\.com|forms\.gle|grnh\.se|bit\.ly|lnkd\.in|t\.co|tinyurl\.com|notion\.site|calendly\.com|builtin[a-z]*\.com|glassdoor\.com|indeed\.com)$/i;
function websiteOf(urls){
 for(const u of urls){let h;try{h=new URL(u);}catch{continue;}if(detectAts(u)||NOT_EMPLOYER.test(h.hostname))continue;return `${h.protocol}//${h.hostname}`;}
 return null;
}

// The validator is shared with the ApplyGo MCP server (update_screening_rules discovery_filters).
export const compileFilters=compileDiscoveryFilters;

// One top-level post: {company, first_line, urls, board, unsupported_boards, website, text}. The
// company is the first field of the first line ("|", or a spaced dash), as the thread's rules ask.
export function parsePost(item){
 const html=String(item?.text||'');
 const text=textOf(html);
 const firstLine=text.split('\n').map(x=>x.trim()).find(Boolean)||'';
 const company=firstLine.split(/\||\s[—–]\s|\s-\s/)[0].replace(URL_RE,'').replace(/\(.*?\)/g,'').replace(/\s+/g,' ').trim().slice(0,120);
 const urls=[...new Set([...unescapeHtml(html).matchAll(URL_RE)].map(m=>m[0].replace(/[.,;:!?)\]]+$/,'')))];
 const boards=urls.map(u=>({url:u,ats:detectAts(u)})).filter(x=>x.ats);
 const supported=boards.find(x=>x.ats.supported);
 return {id:item?.id??null,author:item?.author??null,created_at:item?.created_at??null,company,first_line:firstLine.slice(0,300),urls,
  board:supported?{provider:supported.ats.provider,tenant:supported.ats.tenant,board_url:supported.ats.board_url,url:supported.url}:null,
  unsupported_boards:[...new Set(boards.filter(x=>!x.ats.supported).map(x=>x.ats.provider))],website:websiteOf(urls),text};
}
// A company field that reads like a sentence or a label is not a company name.
export const plausibleCompany=name=>!!name&&name.length<=50&&name.split(/\s+/).length<=6&&!/^(location|hiring|looking|we|our|backed|overjoyed|join|remote)\b/i.test(name)&&!/:/.test(name);
export function keepPost(post,f){
 if(!plausibleCompany(post.company)||!f.text_any.some(re=>re.test(post.text)))return false;
 if(f.location_any.length&&!f.location_any.some(re=>re.test(post.text)))return false;
 return !f.exclude_any.some(re=>re.test(post.text));
}
// Leads, one per company (the first post wins), in thread order.
export function leadsFromThread(thread,f){
 const seen=new Set(),out=[];
 for(const child of thread?.children||[]){
  if(!child?.text)continue;
  const post=parsePost(child);
  if(!keepPost(post,f))continue;
  const key=post.company.toLowerCase().replace(/[^a-z0-9]+/g,'');
  if(!key||seen.has(key))continue;
  seen.add(key);
  const {text,...lead}=post;out.push(lead);
 }
 return out;
}
export function pickThread(hits,month=null){
 const threads=(hits||[]).filter(h=>/^Ask HN: Who is hiring\?/i.test(String(h?.title||'')));
 const wanted=month?threads.filter(h=>String(h.created_at||'').startsWith(month)):threads;
 return wanted.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0]||null;
}

async function getJson(url,fetchImpl){const r=await fetchImpl(url,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(30000)});if(!r.ok)throw new Error(`hn_http_${r.status}`);return r.json();}
export async function readHn({month=null,fetchImpl=fetch}={}){
 const search=await getJson(`${HN_API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=20`,fetchImpl);
 const hit=pickThread(search.hits,month);
 if(!hit)throw new Error(`hn_thread_not_found${month?` for ${month}`:''}`);
 return {thread_id:hit.objectID,title:hit.title,created_at:hit.created_at,item:await getJson(`${HN_API}/items/${encodeURIComponent(hit.objectID)}`,fetchImpl)};
}

export const GETRO_API='https://api.getro.com/api/v2/collections';
const GETRO_PAGE=50,GETRO_MAX_PAGES=10;
// Leads from Getro job hits: one per portfolio company, keyed by its Getro organization id.
export function leadsFromGetro(hits,f,network){
 const out=new Map();
 for(const job of hits||[]){
  const org=job?.organization||{},title=String(job?.title||''),places=[...(job?.locations||[]),job?.work_mode==='remote'?'remote':''].join(' | ');
  if(!org.name||!f.text_any.some(re=>re.test(title)))continue;
  if(f.location_any.length&&!f.location_any.some(re=>re.test(places)))continue;
  if(f.exclude_any.some(re=>re.test(`${title} | ${places}`)))continue;
  const ats=detectAts(String(job.url||''));
  const key=String(org.id??org.name),prior=out.get(key);
  const board=ats?.supported?{provider:ats.provider,tenant:ats.tenant,board_url:ats.board_url,url:String(job.url)}:null;
  if(prior){if(!prior.board&&board)prior.board=board;continue;}
  out.set(key,{id:`getro:${network}:${key}`,company:String(org.name).slice(0,120),first_line:`${title} | ${places}`.slice(0,300),urls:[String(job.url||'')],board,
   unsupported_boards:ats&&!ats.supported?[ats.provider]:[],website:null,network:String(network),stage:org.stage??null});
 }
 return [...out.values()];
}
export async function readGetro({network,query,fetchImpl=fetch}){
 const hits=[];
 for(let page=0;page<GETRO_MAX_PAGES;page++){
  const r=await fetchImpl(`${GETRO_API}/${encodeURIComponent(network)}/search/jobs`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({hitsPerPage:GETRO_PAGE,page,filters:'',query}),signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw new Error(`getro_http_${r.status}`);
  const jobs=(await r.json())?.results?.jobs;
  if(!Array.isArray(jobs))throw new Error('getro_invalid_response');
  hits.push(...jobs);
  if(jobs.length<GETRO_PAGE)break;
 }
 return hits;
}

// Open ats-scrapers dataset ("jobhive"): one Parquet file per provider, rebuilt daily. Its
// canonical path is jobs/v1; the manifest lists jobhive/v1 as deprecated (same files and columns as
// of 2026-12). The old path is tried only when the canonical one cannot be read.
export const DATASET_BASES=['https://storage.stapply.ai/jobs/v1','https://storage.stapply.ai/jobhive/v1'];
export const JOBHIVE_BASE=DATASET_BASES[0];
export const JOBHIVE_PROVIDERS=['greenhouse','ashby','lever','workday','smartrecruiters','rippling','gem','pinpoint'];
const JOBHIVE_COLUMNS=['url','company','title','location','country_iso','is_remote','posted_at'];
const HYPARQUET='hyparquet@1.31.2';
export const boardKey=(provider,tenant)=>`${provider}:${String(tenant).toLowerCase()}`;
const isTrue=v=>v===true||/^(true|1)$/i.test(String(v??''));

// One lead per supported board with a job matching the filters, most matching jobs first.
// Boards in `known` are counted, not returned. `names` maps a board key to a display name.
export function leadsFromJobhive(rows,f,{days=30,now=Date.now(),known=new Set(),names=new Map()}={}){
 const cutoff=now-days*864e5,out=new Map(),knownSeen=new Set(),codeNamed=new Set();
 for(const job of rows||[]){
  const title=String(job?.title||'');
  // A remote flag counts as "remote US" only for US rows ("remote CA" would read as California).
  const places=[job?.location||'',isTrue(job?.is_remote)&&job?.country_iso==='US'?'remote US':''].filter(Boolean).join(' | ');
  if(!f.text_any.some(re=>re.test(title)))continue;
  if(f.location_any.length&&!f.location_any.some(re=>re.test(places)))continue;
  if(f.exclude_any.some(re=>re.test(`${title} | ${places}`)))continue;
  const posted=job?.posted_at?Date.parse(job.posted_at):NaN;
  if(Number.isFinite(posted)&&posted<cutoff)continue;
  const ats=detectAts(String(job?.url||''));
  if(!ats?.supported)continue;
  const key=boardKey(ats.provider,ats.tenant);
  if(known.has(key)){knownSeen.add(key);continue;}
  // "Gilead Sciences, Inc (Gileadhotjobcareers)" names the employer; the parenthetical is its site.
  const company=String(names.get(key)||job?.company||ats.tenant).replace(/\s*\([^)]*\)\s*$/,'').trim()||ats.tenant;
  if(f.exclude_company_any.some(re=>re.test(company)||re.test(ats.tenant)))continue;
  if(tenantCodeName(company,ats)){codeNamed.add(key);continue;}
  let lead=out.get(key);
  if(!lead)out.set(key,lead={id:`jobhive:${key}`,company:company.slice(0,120),titles:[],urls:[],board:{provider:ats.provider,tenant:ats.tenant,board_url:ats.board_url,url:String(job.url)},unsupported_boards:[],website:null,matching_jobs:0});
  lead.matching_jobs++;
  if(lead.titles.length<3)lead.titles.push(`${title} (${places})`);
  if(lead.urls.length<3)lead.urls.push(String(job.url));
 }
 const leads=[...out.values()].map(({titles,...l})=>({...l,first_line:`${l.matching_jobs} matching: ${titles.join('; ')}`.slice(0,300)}))
  .sort((a,b)=>b.matching_jobs-a.matching_jobs||a.company.localeCompare(b.company));
 return {leads,known_boards:knownSeen.size,code_named:[...codeNamed]};
}
// A name that is only a short board code ("Jj", "Cw", "Hpe" from jj.wd5) cannot identify the
// employer, so the board is listed, not added.
export function tenantCodeName(company,ats){
 const root=String(ats.tenant).split(/[./]/)[0].toLowerCase().replace(/[^a-z0-9]/g,'');
 return company.toLowerCase().replace(/[^a-z0-9]/g,'')===root&&root.length<=4;
}

// Minimal RFC 4180 reader for the directory CSV (quoted fields may hold commas and quotes).
export function parseCsv(text){
 const rows=[];let row=[],field='',q=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(q){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else q=false;}else field+=c;continue;}
  if(c==='"')q=true;else if(c===',')row.push(field),field='';else if(c==='\n'){row.push(field);rows.push(row);row=[];field='';}else if(c!=='\r')field+=c;
 }
 if(field||row.length){row.push(field);rows.push(row);}
 const [head,...body]=rows;
 return body.filter(r=>r.length===head.length).map(r=>Object.fromEntries(head.map((h,i)=>[h,r[i]])));
}
// Directory rows ({ats,name,slug,url}) on boards ApplyGo reads: board key -> {name, board_url}.
export function directoryBoards(rows){
 const out=new Map();
 for(const r of rows||[]){const ats=detectAts(String(r?.url||''));if(ats?.supported&&!out.has(boardKey(ats.provider,ats.tenant)))out.set(boardKey(ats.provider,ats.tenant),{name:String(r.name||'').trim(),slug:String(r.slug||''),board_url:ats.board_url});}
 return out;
}
const LEGAL=/\b(inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|technologies|technology|labs|ai|hq)\b/g;
export const normName=s=>String(s||'').toLowerCase().replace(/&/g,' and ').replace(LEGAL,' ').replace(/[^a-z0-9]/g,'');
// Watched companies (no public_api source) whose normalized name equals a directory board's
// name or slug. Candidates only: resolve_company_ats checks the employer's identity.
export function directoryMatches(companies,boards){
 const index=new Map();
 for(const b of boards.values())for(const k of new Set([normName(b.name),normName(b.slug.split('/')[0])]))if(k.length>=3)(index.get(k)||index.set(k,[]).get(k)).push(b.board_url);
 return (companies||[]).map(c=>({...c,candidate_urls:[...new Set(index.get(normName(c.canonical_name))||[])].slice(0,10)})).filter(c=>normName(c.canonical_name).length>=3&&c.candidate_urls.length);
}

// The person's sources: every board key already connected, the normalized names of actively watched
// companies, and watched companies with no public_api source.
export const normalizedName=v=>String(v||'').trim().toLowerCase().replace(/\s+/g,' ');
export async function sourceIndex(client,person){
 const boards=new Set(),byCompany=new Map(),watched=new Set();
 for(let offset=0;;offset+=200){
  const d=unwrap(await client.call('get_sources',{person_id:person,limit:200,offset}));
  const rows=d?.rows||d?.sources||[];
  for(const s of rows){
   if(s.canonical_name)watched.add(normalizedName(s.canonical_name));
   if(!s.company_id||s.active===false)continue;
   if(s.provider_key&&s.tenant_key)boards.add(boardKey(s.provider_key,s.tenant_key));
   const ats=s.public_jobs_url?detectAts(s.public_jobs_url):null;
   if(ats?.supported)boards.add(boardKey(ats.provider,ats.tenant));
   const c=byCompany.get(s.company_id)||{company_id:s.company_id,canonical_name:s.canonical_name,api:false};
   c.api||=s.retrieval_mode==='public_api';byCompany.set(s.company_id,c);
  }
  if(rows.length<200)break;
 }
 return {boards,watched,withoutApi:[...byCompany.values()].filter(c=>!c.api).map(({api,...c})=>c)};
}

async function loadHyparquet(){
 try{return await import('hyparquet');}
 catch{throw new Error(`hyparquet_missing: npm install --no-save --no-package-lock --no-audit --no-fund ${HYPARQUET}`);}
}
// Streams one provider's jobs a row group at a time; keep(row) decides what is retained.
export async function readJobhive(provider,keep,{base=JOBHIVE_BASE}={}){
 const {asyncBufferFromUrl,parquetMetadataAsync,parquetReadObjects}=await loadHyparquet();
 if(typeof zlib.zstdDecompressSync!=='function')throw new Error('zstd_unavailable: Node 22.15 or newer is required');
 const compressors={ZSTD:input=>new Uint8Array(zlib.zstdDecompressSync(input))};
 const file=await asyncBufferFromUrl({url:`${base}/${provider}/jobs.parquet`});
 const metadata=await parquetMetadataAsync(file);
 const kept=[];let rowStart=0;
 for(const group of metadata.row_groups){
  const rowEnd=rowStart+Number(group.num_rows);
  for(const row of await parquetReadObjects({file,metadata,columns:JOBHIVE_COLUMNS,rowStart,rowEnd,compressors}))if(keep(row))kept.push(row);
  rowStart=rowEnd;
 }
 return kept;
}
// Reads <base>/<path> from the first dataset base that answers 2xx; returns the text and that base,
// so every later file of one run comes from the same path. A 4xx/5xx moves to the next base; a
// network error stops the run (the fallback is for a retired path, not for an outage).
export async function fetchDatasetText(path,{bases=DATASET_BASES,fetchImpl=fetch}={}){
 const failures=[];
 for(const base of bases){
  const r=await fetchImpl(`${base}/${path}`,{signal:AbortSignal.timeout(120000)});
  if(r.ok)return {base,text:await r.text()};
  failures.push(r.status);
 }
 throw new Error(`jobhive_http_${failures.join('_')}`);
}

const readJson=(f,fallback)=>existsSync(f)?JSON.parse(readFileSync(f,'utf8')):fallback;
const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

// The person's stored discovery filters, or a local --filters file.
async function discoveryFilters(argv){
 const file=argValue(argv,'--filters',null);
 if(file)return loadDiscoveryFilters({file});
 return loadDiscoveryFilters({client:new McpToolClient(configPath(argv)),personId:requirePerson(argv)});
}

async function main(argv){
 const cmd=argv[0];
 const file=operatorPath('startup-leads.json');
 if(cmd==='hn'){
  const {filters:f}=await discoveryFilters(argv);
  const hn=await readHn({month:argValue(argv,'--month',null)});
  const leads=leadsFromThread(hn.item,f);
  writeSecureJson(file,{source:'hn_who_is_hiring',thread_id:hn.thread_id,title:hn.title,thread_created_at:hn.created_at,read_at:new Date().toISOString(),posts:(hn.item.children||[]).length,leads});
  for(const l of leads)console.log(`${l.board?`${l.board.provider}:${l.board.tenant}`:`unsupported:${l.unsupported_boards.join(',')||'none'}`} | ${l.company} | ${l.first_line.slice(0,140)}`);
  console.log(`LEADS ${leads.length} of ${(hn.item.children||[]).length} posts; supported boards ${leads.filter(l=>l.board).length} -> ${file}`);
  return;
 }
 if(cmd==='getro'){
  const {raw,filters:f}=await discoveryFilters(argv);
  const networks=(raw.getro_networks||[]).map(String),queries=(raw.getro_queries||[]).map(String);
  if(!networks.length||!queries.length)throw new Error('filters_invalid: getro_networks and getro_queries are required for getro');
  const byCompany=new Map();
  for(const network of networks)for(const query of queries){
   for(const lead of leadsFromGetro(await readGetro({network,query}),f,network)){
    const key=lead.company.toLowerCase().replace(/[^a-z0-9]+/g,''),prior=byCompany.get(key);
    if(!prior)byCompany.set(key,lead);else if(!prior.board&&lead.board)prior.board=lead.board;
   }
  }
  const leads=[...byCompany.values()];
  writeSecureJson(file,{source:'getro_portfolio_boards',thread_id:`getro-${new Date().toISOString().slice(0,10)}`,title:`Getro portfolio boards ${networks.join(',')}`,read_at:new Date().toISOString(),leads});
  for(const l of leads)console.log(`${l.board?`${l.board.provider}:${l.board.tenant}`:`unsupported:${l.unsupported_boards.join(',')||'none'}`} | ${l.company} | ${l.first_line.slice(0,120)}`);
  console.log(`LEADS ${leads.length}; supported boards ${leads.filter(l=>l.board).length} -> ${file}`);
  return;
 }
 if(cmd==='add'){
  const person=requirePerson(argv),limit=Number(argValue(argv,'--limit',200)),priority=Number(argValue(argv,'--priority',70)),search=argv.includes('--search');
  const data=readJson(file,null);
  if(!data?.leads)throw new Error(`no_leads: run "startup-leads.mjs hn" or "getro" first (${file})`);
  const client=new McpToolClient(configPath(argv));
  const tag=`startup-leads:${data.thread_id}`;
  let added=0,verified=0,already=0,duplicates=0,known=0,unwatched=0;const unresolved=[];
  const {boards,watched}=await sourceIndex(client,person);
  const via={getro_portfolio_boards:'getro_portfolio_board',jobhive_open_dataset:'jobhive_open_dataset'}[data.source]||'hn_who_is_hiring';
  const chosen=data.leads.filter(l=>l.board||(search&&l.website)).slice(0,limit);
  for(const lead of chosen){
   if(lead.board&&boards.has(boardKey(lead.board.provider,lead.board.tenant))){known++;console.log(`KNOWN ${lead.company} ${lead.board.provider}:${lead.board.tenant}: already a watched source`);continue;}
   // A company ApplyGo already knows keeps its watch as it is: an active watch keeps its reason and
   // priority (only the board is resolved), and an inactive one (an owner exclusion, a closed lead)
   // is never reactivated by a lead.
   const name=normalizedName(lead.company),isWatched=watched.has(name);
   if(!isWatched&&(unwrap(await client.call('get_company_context',{person_id:person,normalized_name:name,limit:1}))?.rows||[]).length){unwatched++;console.log(`NOT_WATCHED ${lead.company}: already in the company catalog without an active watch (possibly excluded); left alone`);continue;}
   const watch={person_id:person,canonical_name:lead.company,priority,discovered_via:via,reason:`${data.title}: ${lead.first_line}`.slice(0,500),...(lead.website?{website:lead.website}:{})};
   if(!isWatched){await client.call('upsert_company_watch',{...watch,request_id:requestId(tag,'upsert_company_watch',watch)});added++;}
   const resolve=lead.board?{person_id:person,company:lead.company,candidate_urls:[lead.board.board_url],use_search:false}:{person_id:person,company:lead.company,use_search:true};
   let r;
   try{r=unwrap(await client.call('resolve_company_ats',{...resolve,request_id:requestId(tag,'resolve_company_ats',resolve)}));}
   catch(e){if((e.code||e.message)==='company_already_has_public_api_source'){already++;console.log(`ALREADY ${lead.company}`);}else unresolved.push(`${lead.company}: ${e.code||e.message}`);continue;}
   // The board is already another watched company's: this lead is a second name for it.
   if(r?.verified&&r.action==='board_owned_by_other_company'){duplicates++;console.log(`DUPLICATE ${lead.company} ${r.provider}:${r.tenant}: already watched under another company name; deactivate this new watch`);}
   else if(r?.verified){verified++;console.log(`VERIFIED ${lead.company} ${r.provider}:${r.tenant} ${r.action} postings=${r.posting_count}`);}
   else unresolved.push(`${lead.company}: ${(r?.reasons||[]).join(', ')||r?.outcome}`);
  }
  for(const u of unresolved)console.log(`UNRESOLVED ${u}`);
  for(const l of data.leads.filter(l=>!chosen.includes(l)))console.log(`SKIPPED ${l.company}: board ${l.unsupported_boards.join(',')||'not found'}${l.website?` (website ${l.website}; --search resolves it)`:''}`);
  console.log(`WATCHED ${added} VERIFIED ${verified} ALREADY_CONNECTED ${already} DUPLICATE ${duplicates} KNOWN ${known} NOT_WATCHED ${unwatched} UNRESOLVED ${unresolved.length}`);
  return;
 }
 if(cmd==='jobhive'){
  const {filters:f}=await discoveryFilters(argv);
  const days=Number(argValue(argv,'--days',30)),person=argValue(argv,'--person',process.env.APPLYGO_PERSON_ID||null);
  const {base,text}=await fetchDatasetText('manifest.json');
  const manifest=JSON.parse(text);
  if(base!==DATASET_BASES[0])console.error(`dataset: ${DATASET_BASES[0]} unreadable; using deprecated ${base}`);
  const known=person?(await sourceIndex(new McpToolClient(configPath(argv)),person)).boards:new Set();
  const names=new Map([...directoryBoards(parseCsv((await fetchDatasetText('companies.csv',{bases:[base]})).text))].map(([k,v])=>[k,v.name]));
  const rows=[];
  for(const p of JOBHIVE_PROVIDERS.filter(p=>manifest?.by_ats?.[p])){
   const kept=await readJobhive(p,r=>f.text_any.some(re=>re.test(String(r.title||''))),{base});
   rows.push(...kept);console.error(`${p}: ${kept.length} title matches of ${manifest.by_ats[p].rows} jobs`);
  }
  const {leads,known_boards,code_named}=leadsFromJobhive(rows,f,{days,known,names});
  writeSecureJson(file,{source:'jobhive_open_dataset',thread_id:`jobhive-${String(manifest.generated_at||'').slice(0,10)}`,title:`ats-scrapers open jobs dataset (snapshot ${manifest.generated_at})`,read_at:new Date().toISOString(),leads});
  for(const l of leads)console.log(`${l.board.provider}:${l.board.tenant} | ${l.company} | ${l.first_line.slice(0,160)}`);
  const by={};for(const l of leads)by[l.board.provider]=(by[l.board.provider]||0)+1;
  console.log(`LEADS ${leads.length} new boards (${leads.reduce((n,l)=>n+l.matching_jobs,0)} matching jobs; ${JSON.stringify(by)}); already watched ${known_boards}; listed only (name is a board code) ${code_named.length}${code_named.length?`: ${code_named.join(' ')}`:''} -> ${file}`);
  return;
 }
 if(cmd==='directory'){
  const person=requirePerson(argv),limit=Number(argValue(argv,'--limit',40)),dry=argv.includes('--dry-run');
  const client=new McpToolClient(configPath(argv));
  const {withoutApi}=await sourceIndex(client,person);
  const matches=directoryMatches(withoutApi,directoryBoards(parseCsv((await fetchDatasetText('companies.csv')).text)));
  const tag=`jobhive-directory:${new Date().toISOString().slice(0,10)}`;
  let verified=0;const unresolved=[];
  for(const m of matches.slice(0,limit)){
   const resolve={person_id:person,company_id:m.company_id,candidate_urls:m.candidate_urls,use_search:false,...(dry?{dry_run:true}:{})};
   let r;
   try{r=unwrap(await client.call('resolve_company_ats',{...resolve,request_id:requestId(tag,'resolve_company_ats',resolve)}));}
   catch(e){unresolved.push(`${m.canonical_name}: ${e.code||e.message}`);continue;}
   if(r?.verified){verified++;console.log(`VERIFIED ${m.canonical_name} ${r.provider}:${r.tenant} ${r.action||(dry?'dry_run':'')} postings=${r.posting_count}`);}
   else unresolved.push(`${m.canonical_name}: ${(r?.reasons||[]).join(', ')||r?.outcome} [${m.candidate_urls.join(' ')}]`);
  }
  for(const u of unresolved)console.log(`UNRESOLVED ${u}`);
  console.log(`WITHOUT_API ${withoutApi.length} DIRECTORY_MATCHES ${matches.length} TRIED ${Math.min(limit,matches.length)} VERIFIED ${verified} UNRESOLVED ${unresolved.length}${dry?' (dry run)':''}`);
  return;
 }
 throw new Error('usage: startup-leads.mjs hn [--month YYYY-MM] [--filters <file>] | getro [--filters <file>] | jobhive [--person <id>] [--days n] [--filters <file>] | directory --person <id> [--limit n] [--dry-run] | add --person <id> [--limit n] [--priority n] [--search]');
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.code||''} ${e.message}`.trim());process.exitCode=1;});
