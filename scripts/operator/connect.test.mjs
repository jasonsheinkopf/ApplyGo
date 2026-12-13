// Fresh-session bootstrap against a fake ApplyGo MCP server (OAuth + PKCE + pairing + JSON-RPC).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,statSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mintPairing,pairingInsertSql,pairingDeactivateSql,connectWithPairing,revokeGrant,sha256hex} from './connect.mjs';
import {McpClient,writeSecureJson} from './sweep-runner.mjs';
import {McpToolClient} from '../sweep/parallel-sweep.mjs';
import {operatorDir} from './session.mjs';

const b64=s=>createHash('sha256').update(s).digest('base64url');
function fakeApplyGo(){
 const s={pairingHashes:new Set(),clients:new Map(),auth:new Map(),codes:new Map(),access:new Map(),refresh:new Map(),revoked:[],calls:[]};
 const body=req=>new Promise(r=>{let d='';req.on('data',c=>d+=c);req.on('end',()=>r(d));});
 const json=(res,status,obj,headers={})=>{res.writeHead(status,{'content-type':'application/json',...headers});res.end(JSON.stringify(obj));};
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x');const raw=await body(req);
  if(url.pathname==='/oauth/register'){const b=JSON.parse(raw);const id=randomBytes(8).toString('hex');s.clients.set(id,b.redirect_uris);return json(res,201,{client_id:id});}
  if(url.pathname==='/oauth/authorize'&&req.method==='GET'){
   const p=url.searchParams;assert.equal(p.get('code_challenge_method'),'S256');
   const rid=randomBytes(8).toString('hex'),csrf=randomBytes(8).toString('hex');
   s.auth.set(rid,{client:p.get('client_id'),redirect:p.get('redirect_uri'),challenge:p.get('code_challenge'),csrf});
   res.writeHead(200,{'content-type':'text/html','set-cookie':`__Host-applygo-csrf=${csrf}; Secure; HttpOnly`});return res.end(`<form><input type="hidden" name="request_id" value="${rid}"></form>`);
  }
  if(url.pathname==='/oauth/authorize'&&req.method==='POST'){
   const f=new URLSearchParams(raw);const a=s.auth.get(f.get('request_id'));
   if(!a||req.headers.cookie!==`__Host-applygo-csrf=${a.csrf}`)return json(res,401,{error:'invalid_consent_session'});
   if(!s.pairingHashes.has(sha256hex(f.get('pairing_code')))){res.writeHead(200,{'content-type':'text/html'});return res.end('<h1>Pairing code expired or invalid</h1>');}
   const code=randomBytes(8).toString('hex');s.codes.set(code,a);
   res.writeHead(303,{location:`${a.redirect}?code=${code}&state=operator`});return res.end();
  }
  if(url.pathname==='/oauth/token'){
   const f=new URLSearchParams(raw);
   const issue=()=>{const at=randomBytes(8).toString('hex'),rt=randomBytes(8).toString('hex');s.access.set(at,true);s.refresh.set(rt,f.get('client_id'));return {access_token:at,refresh_token:rt,token_type:'Bearer',expires_in:3600};};
   if(f.get('grant_type')==='authorization_code'){
    const c=s.codes.get(f.get('code'));if(!c||b64(f.get('code_verifier'))!==c.challenge||c.redirect!==f.get('redirect_uri'))return json(res,400,{error:'invalid_grant'});
    s.codes.delete(f.get('code'));return json(res,200,issue());
   }
   if(f.get('grant_type')==='refresh_token'){if(!s.refresh.has(f.get('refresh_token')))return json(res,400,{error:'invalid_grant'});s.refresh.delete(f.get('refresh_token'));return json(res,200,issue());}
   return json(res,400,{error:'unsupported_grant_type'});
  }
  if(url.pathname==='/oauth/revoke'){s.revoked.push(new URLSearchParams(raw).get('token'));return json(res,200,{});}
  if(url.pathname==='/'&&req.method==='POST'){
   const token=String(req.headers.authorization||'').replace(/^Bearer /,'');
   if(!s.access.get(token))return json(res,401,{error:'invalid_token'});
   const rpc=JSON.parse(raw);s.calls.push(rpc.method+(rpc.params?.name?':'+rpc.params.name:''));
   if(rpc.method==='tools/list')return json(res,200,{jsonrpc:'2.0',id:rpc.id,result:{tools:[{name:'get_capabilities',description:'caps'}]}});
   if(rpc.params.name==='get_capabilities')return json(res,200,{jsonrpc:'2.0',id:rpc.id,result:{content:[{type:'text',text:JSON.stringify({person_ids:['p1'],backend:'neon'})}]}});
   return json(res,200,{jsonrpc:'2.0',id:rpc.id,result:{isError:true,content:[{type:'text',text:JSON.stringify({error:'person_not_authorized'})}]}});
  }
  json(res,404,{error:'not_found'});
 });
 return new Promise(r=>server.listen(0,'127.0.0.1',()=>r({server,state:s,url:`http://127.0.0.1:${server.address().port}`})));
}

test('mint keeps the plaintext out of the SQL and binds explicit people',()=>{
 const p=mintPairing({personIds:['p1','p2','p1'],label:"Operator's session"});
 assert.equal(p.code_hash,sha256hex(p.code));assert.ok(Buffer.from(p.code,'base64url').length>=32);
 assert.deepEqual(p.person_ids,['p1','p2']);assert.equal(p.role,'owner');
 const sql=pairingInsertSql(p);
 assert.ok(sql.includes(p.code_hash));assert.ok(!sql.includes(p.code));
 assert.match(sql,/array\['p1', 'p2'\]::text\[\]/);assert.match(sql,/'Operator''s session'/);assert.match(sql,/now\(\) \+ interval '5 minutes'/);
 assert.throws(()=>mintPairing({personIds:[]}),/person_ids_invalid/);
 assert.throws(()=>mintPairing({personIds:["x'; drop table"]}),/person_ids_invalid/);
 assert.match(pairingDeactivateSql(p.code_hash),/set active = false where code_hash = '[0-9a-f]{64}'/);
 assert.throws(()=>pairingDeactivateSql("x' or 1=1"),/code_hash_invalid/);
});

test('mint without people binds the code to the active people, read by the insert SQL itself',()=>{
 const p=mintPairing();
 assert.equal(p.person_ids,'active');
 const sql=pairingInsertSql(p);
 assert.ok(sql.includes(p.code_hash));assert.ok(!sql.includes(p.code));
 assert.match(sql,/select array_agg\(w\.person_id order by w\.person_id\) from career\.person_workspace w where w\.active/);
 assert.match(sql,/where exists \(select 1 from career\.person_workspace where active\) returning id, active, expires_at, cardinality\(person_ids\) as people;$/);
 assert.doesNotMatch(sql,/array\[/);
});

test('pairing code -> PKCE -> tokens -> MCP calls, refresh and revoke',async()=>{
 const {server,state,url}=await fakeApplyGo();
 try{
  const p=mintPairing({personIds:['p1']});
  await assert.rejects(connectWithPairing({mcpUrl:url,code:p.code}),/pairing_code_rejected/,'an unregistered code is refused');
  state.pairingHashes.add(p.code_hash); // the operator ran the insert SQL
  const config=await connectWithPairing({mcpUrl:url+'/',code:p.code});
  assert.equal(config.mcp_url,url);assert.equal(config.token_url,`${url}/oauth/token`);assert.ok(config.access_token&&config.refresh_token&&config.expires_at>Date.now());
  const dir=mkdtempSync(join(tmpdir(),'applygo-op-'));const file=join(dir,'config.json');
  await writeSecureJson(file,config);
  assert.equal(statSync(file).mode&0o777,0o600);
  const client=new McpClient(file);
  assert.deepEqual((await client.listTools()).map(t=>t.name),['get_capabilities']);
  assert.equal((await client.call('get_capabilities',{person_id:'p1'})).backend,'neon');
  // The server forgets the access token: one refresh with rotation, then the call succeeds.
  state.access.clear();
  assert.equal((await client.call('get_capabilities',{person_id:'p1'})).backend,'neon');
  const rotated=JSON.parse(readFileSync(file,'utf8'));
  assert.notEqual(rotated.refresh_token,config.refresh_token);assert.equal(statSync(file).mode&0o777,0o600);
  // Tool errors come back as stable codes through the sweep's client.
  await assert.rejects(new McpToolClient(file).call('get_state',{person_id:'x'}),e=>e.code==='person_not_authorized');
  await revokeGrant(rotated);
  assert.deepEqual(state.revoked,[rotated.refresh_token,rotated.access_token]);
 }finally{server.close();}
});

test('the operator dir is private',()=>{
 const dir=operatorDir({APPLYGO_OPERATOR_DIR:join(mkdtempSync(join(tmpdir(),'applygo-dir-')),'op')});
 assert.equal(statSync(dir).mode&0o777,0o700);
});
