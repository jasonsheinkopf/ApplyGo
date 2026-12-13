import {sql,hash,random,challenge,headers,json,error,publicEndpoints} from './db.ts';
const escape = (s:string) => s.replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]!));
// Browsers apply form-action to the redirect after a form post, so the consent page must also allow the client's return origin.
function html(body:string,extra:Record<string,string>={},returnOrigin='') {return new Response(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect ApplyGo</title><body style="font:18px system-ui;max-width:560px;margin:4rem auto;padding:1rem">${body}</body></html>`,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${returnOrigin?` ${returnOrigin}`:''}; frame-ancestors 'none'`,...extra}});}
export async function oauth(req:Request,path:string):Promise<Response|null> {
  const {issuer:BASE,resource}=await publicEndpoints();
  const metadata = {issuer:BASE,authorization_endpoint:`${BASE}/oauth/authorize`,token_endpoint:`${BASE}/oauth/token`,registration_endpoint:`${BASE}/oauth/register`,revocation_endpoint:`${BASE}/oauth/revoke`,response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['applygo']};
  if(path.includes('.well-known/oauth-authorization-server') || path==='/oauth/metadata') return json(metadata);
  if(path.includes('.well-known/oauth-protected-resource')) return json({resource,authorization_servers:[BASE],scopes_supported:['applygo'],bearer_methods_supported:['header']});
  if(path==='/oauth/register' && req.method==='POST') {
    const b=await req.json(); const uris=b.redirect_uris;
    if(!Array.isArray(uris)||!uris.length||uris.length>5) error('invalid_redirect_uri');
    for(const uri of uris) {const u=new URL(uri);if(u.protocol!=='https:'||u.username||u.password||u.hash||uri.length>2000) error('invalid_redirect_uri');}
    if(b.token_endpoint_auth_method && b.token_endpoint_auth_method!=='none') error('unsupported_auth_method');
    const [{count}]=await sql`select count(*)::int as count from career.mcp_client where created_at>now()-interval '1 hour'`;
    if(count>100) error('registration_rate_limit',429);
    const client=random(); const name=String(b.client_name||'MCP client').slice(0,120);
    await sql`insert into career.mcp_client(id,name,redirect_uris) values(${client},${name},${uris})`;
    return json({client_id:client,client_name:name,redirect_uris:uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']},201);
  }
  if(path==='/oauth/authorize' && req.method==='GET') {
    const p=new URL(req.url).searchParams; const cid=p.get('client_id')||'',redirect=p.get('redirect_uri')||'',cc=p.get('code_challenge')||'';
    const [client]=await sql`select name,redirect_uris from career.mcp_client where id=${cid}`;
    if(!client||!client.redirect_uris.includes(redirect)||p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256'||!/^[-\w]{43}$/.test(cc)) error('invalid_authorization_request');
    if(p.get('resource') && p.get('resource')!==resource) error('invalid_target');
    if(p.get('scope') && p.get('scope')!=='applygo') error('invalid_scope');
    const id=random(),csrf=random();
    await sql`insert into career.mcp_authorization(id,client_id,redirect_uri,challenge,state,csrf_hash) values(${id},${cid},${redirect},${cc},${(p.get('state')||'').slice(0,2000)},${await hash(csrf)})`;
    return html(`<h1>Connect ApplyGo</h1><p><strong>${escape(client.name)}</strong> requests access to your ApplyGo jobs, applications, search runs, and repair queue.</p><p>The pairing code controls which people are accessible. Owner codes allow reads and routine writes. Viewer codes allow reads.</p><p>Return address: ${escape(redirect)}</p><form method="post" action="${BASE}/oauth/authorize"><input type="hidden" name="request_id" value="${id}"><label>ApplyGo pairing code<br><input name="pairing_code" type="password" required autocomplete="off" style="padding:.6rem;width:90%"></label><p><button style="padding:.7rem">Allow access</button></p></form><p>Get a fresh pairing code through your existing ApplyGo dashboard access workflow. No database password is needed.</p>`,{'Set-Cookie':`__Host-applygo-csrf=${csrf}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`},new URL(redirect).origin);
  }
  if(path==='/oauth/authorize' && req.method==='POST') {
    const b=await req.formData(),id=String(b.get('request_id')||'');
    const csrf=req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-applygo-csrf=([^;]+)/)?.[1]||'';
    const pairingHash=await hash(String(b.get('pairing_code')||'').trim()); const code=random();
    const result=await sql.begin(async tx=>{
      const [r]=await tx`select * from career.mcp_authorization where id=${id} and expires_at>now() and attempts<5 for update`;
      if(!r||!csrf||r.csrf_hash!==await hash(csrf)) error('invalid_consent_session',401);
      const [pair]=await tx`select id,person_ids,role from career.dashboard_pairing_code where code_hash=${pairingHash} and active and expires_at>now() for update`;
      if(!pair){await tx`update career.mcp_authorization set attempts=attempts+1 where id=${id}`;return null;}
      await tx`insert into career.mcp_code(code_hash,client_id,redirect_uri,challenge,person_ids,role) values(${await hash(code)},${r.client_id},${r.redirect_uri},${r.challenge},${pair.person_ids},${pair.role})`;
      await tx`update career.dashboard_pairing_code set use_count=use_count+1,last_used_at=now() where id=${pair.id}`;
      await tx`delete from career.mcp_authorization where id=${id}`;
      const u=new URL(r.redirect_uri);u.searchParams.set('code',code);if(r.state)u.searchParams.set('state',r.state);return u.toString();
    });
    if(!result)return html('<h1>Pairing code expired or invalid</h1><p>Restart connection with a fresh ApplyGo pairing code.</p>');
    return new Response(null,{status:303,headers:{...headers,Location:result,'Set-Cookie':'__Host-applygo-csrf=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'}});
  }
  if(path==='/oauth/token'&&req.method==='POST') {
    const p=await req.formData(),cid=String(p.get('client_id')||''),type=p.get('grant_type');
    if(p.get('resource') && p.get('resource')!==resource)error('invalid_target');
    const access=random(),refresh=random();
    await sql.begin(async tx=>{
      if(type==='authorization_code') {
        const [c]=await tx`select * from career.mcp_code where code_hash=${await hash(String(p.get('code')||''))} and client_id=${cid} and expires_at>now() for update`;
        const verifier=String(p.get('code_verifier')||'');
        if(!c||c.redirect_uri!==p.get('redirect_uri')||!/^[-.\w~]{43,128}$/.test(verifier)||c.challenge!==await challenge(verifier))error('invalid_grant');
        await tx`delete from career.mcp_code where code_hash=${c.code_hash}`;
        await tx`insert into career.mcp_grant(client_id,access_hash,refresh_hash,person_ids,role) values(${cid},${await hash(access)},${await hash(refresh)},${c.person_ids},${c.role})`;
      } else if(type==='refresh_token') {
        const [g]=await tx`select id from career.mcp_grant where refresh_hash=${await hash(String(p.get('refresh_token')||''))} and client_id=${cid} and revoked_at is null and refresh_expires_at>now() for update`;
        if(!g)error('invalid_grant');
        await tx`update career.mcp_grant set access_hash=${await hash(access)},refresh_hash=${await hash(refresh)},expires_at=now()+interval '1 hour' where id=${g.id}`;
      } else error('unsupported_grant_type');
    });
    return json({access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:3600,scope:'applygo'});
  }
  if(path==='/oauth/revoke'&&req.method==='POST') {const p=await req.formData();const h=await hash(String(p.get('token')||''));await sql`update career.mcp_grant set revoked_at=now() where client_id=${String(p.get('client_id')||'')} and (access_hash=${h} or refresh_hash=${h})`;return json({});}
  return null;
}
export async function authenticate(req:Request) {
  const token=req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]||'';
  if(!token)return null;
  const [g]=await sql`select id,person_ids,role,expires_at from career.mcp_grant where access_hash=${await hash(token)} and expires_at>now() and revoked_at is null`;
  return g||null;
}
