import {headers,json,publicEndpoints,sql} from './db.ts';
import {refreshDatabase,backend} from '../../runtime-db.mjs';
import {oauth,authenticate} from './oauth.ts';
import {tools,callTool} from './service.ts';
import {toolFailure} from './errors.ts';
import {readSweepPlan} from './installation-settings.mjs';
Deno.serve(async req=>{
 let id:any=null;
 try {
  const url=new URL(req.url); const marker='/applygo-mcp';const path=url.pathname.includes(marker)?url.pathname.slice(url.pathname.indexOf(marker)+marker.length):url.pathname;
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'authorization,content-type,mcp-protocol-version'}});
  if(Number(req.headers.get('content-length')||0)>100000)return json({error:'payload_too_large'},413);
  if(req.method==='POST' && (await req.clone().text()).length>100000)return json({error:'payload_too_large'},413);
  await refreshDatabase();
  if(path==='/internal/github-tool'){
   if(req.method!=='POST')return json({error:'method_not_allowed'},405);
   const internalToken=Deno.env.get('APPLYGO_INTERNAL_TOKEN');
   if(!internalToken||req.headers.get('authorization')!==`Bearer ${internalToken}`)return json({error:'unauthorized'},401);
   const body=await req.json().catch(()=>null) as any;
   // The scheduled sweep's plan (installation-settings.mjs): who it covers and its sweep_policy. The relay
   // asks for it before any person is known; the deploy smoke reads the default person from it.
   if(body?.op==='sweep_plan'){
    try{return json({ok:true,op:'sweep_plan',result:await readSweepPlan(sql)});}
    catch(e){const failure=toolFailure(e);return json({ok:false,op:'sweep_plan',...failure},(e as any)?.status||500);}
   }
   const personId=typeof body?.person_id==='string'?body.person_id.trim():'';
   const tool=typeof body?.tool==='string'?body.tool.trim():'';
   const supplied=body?.arguments;
   if(!personId||!tool||!supplied||typeof supplied!=='object'||Array.isArray(supplied))return json({error:'invalid_internal_tool_request'},400);
   if(supplied.person_id!=null&&supplied.person_id!==personId)return json({error:'person_mismatch'},400);
   const args={...supplied,person_id:personId};
   const grant={id:null,person_ids:[personId],role:'owner',expires_at:null};
   try{
    const result=await callTool(tool,args,grant);
    return json({ok:true,tool,result});
   }catch(e){
    const failure=toolFailure(e);
    return json({ok:false,tool,...failure},(e as any)?.status||500);
   }
  }
  const authResponse=await oauth(req,path);if(authResponse)return authResponse;
  if(path==='/health')return json({service:'ApplyGo MCP',version:'1.0.0',backend:backend(),auth:'oauth_pkce',raw_sql:false});
  const grant=await authenticate(req);
  if(!grant)return json({error:'authorization_required'},401,{'WWW-Authenticate':`Bearer resource_metadata="${(await publicEndpoints()).issuer}/.well-known/oauth-protected-resource"`});
  if(req.method==='GET')return json({error:'stream_not_supported'},405);
  if(req.method!=='POST')return json({error:'method_not_allowed'},405);
  const raw=await req.text();if(raw.length>100000)return json({error:'payload_too_large'},413);
  const body=JSON.parse(raw); id=body.id??null;
  if(body.jsonrpc!=='2.0'||typeof body.method!=='string')return json({jsonrpc:'2.0',id,error:{code:-32600,message:'Invalid Request'}},400);
  if(body.method==='notifications/initialized')return new Response(null,{status:202,headers});
  let result:any;
  if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{listChanged:false}},serverInfo:{name:'applygo',version:'1.0.0'},instructions:'Use dedicated ApplyGo tools. Fresh person policy is canonical. Reuse request IDs for retries. Source errors mean unknown, never zero. This service does not send mail or submit applications.'};
  else if(body.method==='ping')result={};
  else if(body.method==='tools/list')result={tools};
  else if(body.method==='tools/call') {
   try {const data=await callTool(body.params?.name,body.params?.arguments,grant);result={content:[{type:'text',text:JSON.stringify(data)}],isError:false};}
   catch(e){const failure=toolFailure(e);result={content:[{type:'text',text:JSON.stringify(failure)}],isError:true};console.error('ApplyGo MCP tool failure',body.params?.name,(e as any)?.status||500,failure.error||'',(e as any)?.code||'');}
  } else return json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}});
  return json({jsonrpc:'2.0',id,result});
 }catch(e){const status=(e as any)?.status||500;console.error('ApplyGo MCP request failure',status);return json({error:status<500?(e as Error).message:'applygo_service_failed'},status);}
});
