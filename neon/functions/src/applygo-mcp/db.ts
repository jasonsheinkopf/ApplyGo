import {sql,backend} from '../../runtime-db.mjs';
export {sql,backend};
export const hash = async (text:string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('');
export const random = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const challenge = async (text:string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const headers = {'Cache-Control':'no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
export const json = (body:unknown,status=200,extra:Record<string,string>={}) => Response.json(body,{status,headers:{...headers,...extra}});
export const error = (message:string,status=400):never => {throw Object.assign(new Error(message),{status});};
export async function publicEndpoints() {
 // The deploy sets the function's own public URL (neon/functions/deploy.mjs); the
 // career.mcp_setting row is the fallback. Neither set: fail closed.
 const configured=Deno.env.get('APPLYGO_PUBLIC_MCP_URL');
 if(configured)return {issuer:Deno.env.get('APPLYGO_PUBLIC_ISSUER_URL')||configured,resource:configured};
 const [row]=await sql`select public_issuer_url,public_mcp_url from career.mcp_setting where id=true`;
 const issuer=row?.public_issuer_url||row?.public_mcp_url,resource=row?.public_mcp_url||row?.public_issuer_url;
 if(!issuer||!resource)return error('mcp_public_url_not_configured',503);
 return {issuer,resource};
}
