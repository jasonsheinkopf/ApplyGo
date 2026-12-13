import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';

const folder=mkdtempSync(join(tmpdir(),'applygo-oauth-'));
writeFileSync(join(folder,'oauth.mjs'),stripTypeScriptTypes(readFileSync(new URL('./oauth.ts',import.meta.url),'utf8')).replace("from './db.ts'","from './db.mjs'"));
writeFileSync(join(folder,'db.mjs'),`export const sql=async(parts)=>parts.join('?').includes('from career.mcp_client')?[{name:'ChatGPT',redirect_uris:['https://chatgpt.com/connector/oauth/abc']}]:[];
export const hash=async t=>'h'+t;export const random=()=>'r';export const challenge=async t=>t;export const headers={};
export const json=(b,s=200)=>Response.json(b,{status:s});export const error=(m,s=400)=>{throw Object.assign(new Error(m),{status:s})};
export const publicEndpoints=async()=>({issuer:'https://mcp.example.test',resource:'https://mcp.example.test'});`);
const {oauth}=await import(join(folder,'oauth.mjs'));

test('consent page lets the post-consent redirect reach the client return origin',async()=>{
  const q=new URLSearchParams({client_id:'c',redirect_uri:'https://chatgpt.com/connector/oauth/abc',response_type:'code',code_challenge_method:'S256',code_challenge:'a'.repeat(43)});
  const res=await oauth(new Request(`https://mcp.example.test/oauth/authorize?${q}`),'/oauth/authorize');
  const csp=res.headers.get('content-security-policy');
  assert.match(csp,/form-action 'self' https:\/\/chatgpt\.com;/);
  assert.match(csp,/default-src 'none'/);
});
