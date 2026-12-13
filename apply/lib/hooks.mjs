// Email-verification and credential-store interfaces.
//
// emailVerification is an async callback the caller injects:
//   async ({platform, kind: 'code'|'link', purpose, email, requested_at, company, job_url, tenant}) => ({code}|{link}|null)
// It returns null when nothing arrived in time. `tenant` is set for account-based providers (Workday).
// createEmailVerification() in ./verification.mjs builds a parallel-safe callback from a message
// source; this file keeps the contract and a file-based operator handoff.
//
// credentialStore holds per-tenant ATS account credentials (Workday). They never belong in the
// answer sheet, Git, logs or results:
//   { async get(tenant) -> {email,password,created,verified,...}|null, async set(tenant, record),
//     async put(tenant, record) (alias of set), async listTenants() -> [tenant] (names only) }
// openCredentialVault() in ./vault.mjs is the encrypted, per-person store. The stores below are the
// in-memory test store and the legacy plaintext file.

import {readFile,writeFile,mkdir,chmod,rm} from 'node:fs/promises';
import {dirname} from 'node:path';

export function noEmailVerification(){return async()=>null;}

// Operator handoff: poll a local file for a code or link (one line). The file is deleted before each
// request so a stale value is never reused.
export function fileEmailVerification(path,{timeoutMs=300000,pollMs=2000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 return async({kind})=>{
  await rm(path,{force:true});
  const end=Date.now()+timeoutMs;
  while(Date.now()<end){
   const v=(await readFile(path,'utf8').catch(()=>'')).trim();
   if(v){await rm(path,{force:true});return kind==='link'||/^https?:\/\//i.test(v)?{link:v}:{code:v};}
   await sleep(pollMs);
  }
  return null;
 };
}

export function memoryCredentialStore(initial={}){
 const m=new Map(Object.entries(initial));
 const set=async(t,r)=>{m.set(t,{...r});};
 return {async get(t){return m.get(t)||null;},set,put:set,async listTenants(){return [...m.keys()].sort();}};
}

// Legacy plaintext JSON file with mode 0600. Contents are never printed. Prefer the encrypted vault;
// migratePlaintextAccounts() in ./vault.mjs moves an existing file into it.
export function fileCredentialStore(path){
 const load=async()=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw new Error('credential store unreadable');}};
 const set=async(t,r)=>{const all=await load();all[t]={...r};await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(all),{mode:0o600});await chmod(path,0o600);};
 return {
  async get(t){return (await load())[t]||null;},
  set,put:set,
  async listTenants(){return Object.keys(await load()).sort();}
 };
}
