#!/usr/bin/env node
// Fresh-session ApplyGo MCP access with no copied tokens (docs/operator/fresh-session.md).
//
//   node scripts/operator/connect.mjs mint [--persons <id,id>] [--label <text>]
//       Generates a 32-byte pairing code, keeps the plaintext only in <operator dir>/pairing.json
//       (0600) and prints the SQL that stores its SHA-256 hash in career.dashboard_pairing_code.
//       Without --persons the code covers the installation's active people, which the SQL itself
//       reads from career.person_workspace, so no person ID is copied into a prompt or a file.
//       Run that SQL through the Neon connector against the canonical runtime database.
//   node scripts/operator/connect.mjs connect [--mcp-url <url>]
//       OAuth dynamic registration + PKCE S256 + pairing-code consent; writes <operator dir>/config.json
//       (0600) in the sweep-runner format, erases the plaintext code, and prints the deactivation SQL.
//   node scripts/operator/connect.mjs deactivate-sql   prints the SQL that deactivates the code
//   node scripts/operator/connect.mjs revoke           revokes this session's OAuth grant and deletes config.json
//
// This script never connects to the database and never prints a code, token or code hash on stdout
// except inside the SQL statements the operator must run (hash only).
import {randomBytes,createHash} from 'node:crypto';
import {existsSync,readFileSync,rmSync} from 'node:fs';
import process from 'node:process';
import {writeSecureJson} from './sweep-runner.mjs';
import {argValue,loadInstallation,operatorPath} from './session.mjs';

export const PAIRING_TTL_MINUTES=5;
export const DEFAULT_REDIRECT='https://chatgpt.com/applygo-mcp-verification';
const PERSON_ID=/^[a-z0-9][a-z0-9_-]{0,63}$/;
export const sha256hex=s=>createHash('sha256').update(s).digest('hex');
const b64url=buf=>buf.toString('base64url');
const sqlText=s=>`'${String(s).replace(/'/g,"''")}'`;

// personIds 'active' (the default) binds the code to every active person, resolved by the insert SQL.
export function mintPairing({personIds='active',label='Operator fresh-session MCP connect',role='owner',random=randomBytes}={}){
 const ids=personIds==='active'?'active':[...new Set((personIds||[]).map(String))];
 if(ids!=='active'&&(!ids.length||!ids.every(id=>PERSON_ID.test(id))))throw new Error('person_ids_invalid: pass explicit person IDs resolved from canonical state, or none for the active people');
 if(!['owner','viewer'].includes(role))throw new Error('role_invalid');
 const code=b64url(random(32));
 return {code,code_hash:sha256hex(code),person_ids:ids,role,label:String(label).slice(0,200),ttl_minutes:PAIRING_TTL_MINUTES,minted_at:new Date().toISOString()};
}
export const ACTIVE_PEOPLE_SQL='(select array_agg(w.person_id order by w.person_id) from career.person_workspace w where w.active)';
export function pairingInsertSql(p){
 const cols='insert into career.dashboard_pairing_code (code_hash, label, person_ids, role, active, expires_at, created_by)';
 const tail=`${sqlText(p.role)}, true, now() + interval '${PAIRING_TTL_MINUTES} minutes', 'claude_code'`;
 // No active person: no row is inserted (the returning list is empty), never a code for nobody.
 if(p.person_ids==='active')return `${cols} select ${sqlText(p.code_hash)}, ${sqlText(p.label)}, ${ACTIVE_PEOPLE_SQL}, ${tail} where exists (select 1 from career.person_workspace where active) returning id, active, expires_at, cardinality(person_ids) as people;`;
 return `${cols} values (${sqlText(p.code_hash)}, ${sqlText(p.label)}, array[${p.person_ids.map(sqlText).join(', ')}]::text[], ${tail}) returning id, active, expires_at;`;
}
export function pairingDeactivateSql(codeHash){
 if(!/^[0-9a-f]{64}$/.test(codeHash||''))throw new Error('code_hash_invalid');
 return `update career.dashboard_pairing_code set active = false where code_hash = '${codeHash}' returning id, active, use_count, expires_at;`;
}

// Authorization code flow exactly as the ApplyGo OAuth handler expects (neon/functions/src/applygo-mcp/oauth.ts).
export async function connectWithPairing({mcpUrl,code,fetchImpl=fetch,redirect=DEFAULT_REDIRECT,clientName='ApplyGo operator session',now=Date.now}){
 if(!mcpUrl)throw new Error('mcp_url_required');
 if(!code)throw new Error('pairing_code_missing');
 const base=mcpUrl.replace(/\/+$/,'');
 const request=(path,opts={})=>fetchImpl(base+path,{...opts,signal:AbortSignal.timeout(60_000)});
 const reg=await request('/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:clientName,redirect_uris:[redirect],token_endpoint_auth_method:'none'})});
 if(reg.status!==201)throw new Error(`oauth_register_${reg.status}`);
 const client=await reg.json();
 const verifier=b64url(randomBytes(32));
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 const params=new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'operator'});
 const page=await request('/oauth/authorize?'+params);
 const cookie=page.headers.get('set-cookie')?.split(';')[0];
 const html=await page.text();
 const requestId=html.match(/name="request_id" value="([^"]+)"/)?.[1];
 if(page.status!==200||!requestId||!cookie)throw new Error(`oauth_authorize_${page.status}`);
 const consent=await request('/oauth/authorize',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded',cookie},body:new URLSearchParams({request_id:requestId,pairing_code:code})});
 if(consent.status!==303)throw new Error(consent.status===200?'pairing_code_rejected':`oauth_consent_${consent.status}`);
 const authCode=new URL(consent.headers.get('location')).searchParams.get('code');
 const token=await request('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,redirect_uri:redirect,code:authCode,code_verifier:verifier})});
 if(token.status!==200)throw new Error(`oauth_token_${token.status}`);
 const t=await token.json();
 return {mcp_url:base,token_url:`${base}/oauth/token`,revoke_url:`${base}/oauth/revoke`,client_id:client.client_id,access_token:t.access_token,refresh_token:t.refresh_token,expires_at:now()+Number(t.expires_in||3600)*1000,connected_at:new Date(now()).toISOString()};
}

export async function revokeGrant(config,{fetchImpl=fetch}={}){
 const url=config.revoke_url||`${config.mcp_url}/oauth/revoke`;
 for(const token of [config.refresh_token,config.access_token].filter(Boolean)){
  const r=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.client_id,token})});
  if(!r.ok)throw new Error(`oauth_revoke_${r.status}`);
 }
}

async function main(argv){
 const [cmd]=argv;
 const pairingFile=operatorPath('pairing.json'),configFile=argValue(argv,'--config',operatorPath('config.json'));
 const read=f=>existsSync(f)?JSON.parse(readFileSync(f,'utf8')):null;
 if(cmd==='mint'){
  const persons=(argValue(argv,'--persons','')||'').split(',').map(x=>x.trim()).filter(Boolean);
  const p=mintPairing({personIds:persons.length?persons:'active',label:argValue(argv,'--label',undefined),role:argValue(argv,'--role','owner')});
  await writeSecureJson(pairingFile,p);
  console.log(`MINTED person_ids=${p.person_ids==='active'?'<active people, resolved by the SQL>':p.person_ids.join(',')} role=${p.role} ttl=${p.ttl_minutes}m file=${pairingFile}`);
  console.log(`SQL ${pairingInsertSql(p)}`);
  return;
 }
 if(cmd==='connect'){
  const p=read(pairingFile);
  if(!p?.code)throw new Error('pairing_code_missing: run mint and the insert SQL first');
  const mcpUrl=argValue(argv,'--mcp-url',loadInstallation().mcp_url);
  try{
   const config=await connectWithPairing({mcpUrl,code:p.code});
   await writeSecureJson(configFile,config);
   console.log(`CONNECTED config=${configFile}`);
  }finally{
   // The plaintext code is single-purpose: erase it whether or not the exchange worked.
   await writeSecureJson(pairingFile,{...p,code:null,consumed_at:new Date().toISOString()});
  }
  console.log(`SQL ${pairingDeactivateSql(p.code_hash)}`);
  return;
 }
 if(cmd==='deactivate-sql'){const p=read(pairingFile);if(!p)throw new Error('pairing_file_missing');console.log(`SQL ${pairingDeactivateSql(p.code_hash)}`);return;}
 if(cmd==='revoke'){
  const c=read(configFile);if(!c)throw new Error('config_missing');
  await revokeGrant(c);rmSync(configFile,{force:true});console.log('REVOKED');return;
 }
 throw new Error('usage: connect.mjs mint|connect|deactivate-sql|revoke');
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.message}`);process.exitCode=1;});
