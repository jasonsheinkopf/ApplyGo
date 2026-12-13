// Encrypted credential vault for per-person, per-tenant ATS candidate accounts (Workday first).
//
// One local file holds every person's accounts. Each record is encrypted with AES-256-GCM. The
// additional authenticated data binds it to its person and tenant, so a record cannot be copied to
// another person or tenant. The key never lives in the repository or the vault file. It comes from
// APPLYGO_APPLY_VAULT_KEY or the OS keyring (service "applygo-apply-vault"), and scrypt stretches it
// with a per-vault random salt. The file is written atomically with mode 0600.
//
// Person ids and tenant names are stored in clear, so listTenants() needs no key. Emails, passwords
// and timestamps are encrypted. Records returned by get() mask secrets when stringified or inspected,
// and every error message is free of secrets.
//
// The vault is a drop-in credentialStore for runApplication():
//   { personId, async unlock(), async get(tenant), async put(tenant, record), async set(tenant, record),
//     async listTenants() -> [tenant], async remove(tenant) }

import {createCipheriv,createDecipheriv,randomBytes,randomInt,scrypt as scryptCb} from 'node:crypto';
import {readFile,writeFile,mkdir,chmod,rename,rm,stat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {dirname} from 'node:path';
import {inspect} from 'node:util';
import {MASK,maskSecrets} from './safety.mjs';

export const VAULT_KEY_ENV='APPLYGO_APPLY_VAULT_KEY';
export const KEYRING_SERVICE='applygo-apply-vault';
const FORMAT='applygo-credential-vault';
const VERSION=1;
const KDF={name:'scrypt',N:1<<14,r:8,p:1};
const CHECK_TEXT='applygo-credential-vault-check';
const MIN_KEY_LENGTH=16;
const SECRET_FIELDS=['password','pending_password'];
const PERSON_RE=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TENANT_RE=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export class VaultError extends Error{
 constructor(code,message){super(message);this.name='VaultError';this.code=code;}
}

const scrypt=(pw,salt,len,opts)=>new Promise((res,rej)=>scryptCb(pw,salt,len,opts,(e,k)=>e?rej(e):res(k)));
const b64=b=>Buffer.from(b).toString('base64');
const unb64=s=>Buffer.from(String(s||''),'base64');

// ---------- key sources ----------

// Reads the key from the OS keyring without a shell. Linux uses libsecret's secret-tool, macOS the
// login keychain. Any failure returns null, and the tool's output is never echoed.
export function osKeyring({service=KEYRING_SERVICE,account='default',platform=process.platform,
 run=(cmd,args)=>new Promise((res,rej)=>execFile(cmd,args,{timeout:5000,maxBuffer:4096},(e,out)=>e?rej(e):res(out)))}={}){
 return async()=>{
  let cmd,args;
  if(platform==='linux'){cmd='secret-tool';args=['lookup','service',service,'account',account];}
  else if(platform==='darwin'){cmd='security';args=['find-generic-password','-s',service,'-a',account,'-w'];}
  else return null;
  try{const out=String(await run(cmd,args)).replace(/\r?\n$/,'');return out||null;}catch{return null;}
 };
}

// Key material from the environment first, then the keyring. Never from a file in the repository.
export async function resolveVaultKey({env=process.env,keyring=osKeyring()}={}){
 let material=typeof env?.[VAULT_KEY_ENV]==='string'?env[VAULT_KEY_ENV].trim():'',source='env';
 if(!material&&keyring){material=String((await keyring().catch(()=>null))||'').trim();source='keyring';}
 if(!material)throw new VaultError('no_key',`credential vault key not found: set ${VAULT_KEY_ENV} or add it to the OS keyring (service ${KEYRING_SERVICE})`);
 if(material.length<MIN_KEY_LENGTH)throw new VaultError('weak_key',`credential vault key from ${source} is shorter than ${MIN_KEY_LENGTH} characters`);
 return {material,source};
}

// ---------- passwords ----------

const LOWER='abcdefghijkmnopqrstuvwxyz',UPPER='ABCDEFGHJKLMNPQRSTUVWXYZ',DIGIT='23456789',SYMBOL='!@#$%*?-_';
// Random password with at least one lowercase, uppercase, digit and symbol (Workday's usual rules).
export function generatePassword({length=20}={}){
 if(!Number.isInteger(length)||length<12||length>128)throw new VaultError('bad_length','password length must be an integer from 12 to 128');
 const all=LOWER+UPPER+DIGIT+SYMBOL;
 const pick=set=>set[randomInt(set.length)];
 const chars=[pick(LOWER),pick(UPPER),pick(DIGIT),pick(SYMBOL)];
 while(chars.length<length)chars.push(pick(all));
 for(let i=chars.length-1;i>0;i--){const j=randomInt(i+1);[chars[i],chars[j]]=[chars[j],chars[i]];}
 return chars.join('');
}

// ---------- redaction ----------

export function redactRecord(rec){
 if(!rec||typeof rec!=='object')return rec;
 const o={...rec};
 for(const k of SECRET_FIELDS)if(o[k]!=null&&o[k]!=='')o[k]=MASK;
 return o;
}

// The returned object has the real values for the provider, but JSON.stringify, console.log and
// util.inspect show masked secrets. Spreading it ({...rec}) copies plain fields only.
function sealed(rec){
 Object.defineProperty(rec,'toJSON',{value:()=>redactRecord(rec),enumerable:false});
 Object.defineProperty(rec,inspect.custom,{value:()=>redactRecord(rec),enumerable:false});
 return rec;
}

// ---------- vault ----------

function checkPerson(id){if(typeof id!=='string'||!PERSON_RE.test(id))throw new VaultError('bad_person','credential vault needs a valid personId');return id;}
function checkTenant(t){if(typeof t!=='string'||!TENANT_RE.test(t))throw new VaultError('bad_tenant','credential vault tenant name is invalid');return t;}
const aad=(person,tenant)=>Buffer.from(`${FORMAT}|v${VERSION}|${person}|${tenant}`);

function seal(key,plain,ad){
 const iv=randomBytes(12);
 const c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(ad);
 const ct=Buffer.concat([c.update(plain,'utf8'),c.final()]);
 return {iv:b64(iv),tag:b64(c.getAuthTag()),ct:b64(ct)};
}
function open(key,box,ad){
 const d=createDecipheriv('aes-256-gcm',key,unb64(box?.iv));d.setAAD(ad);d.setAuthTag(unb64(box?.tag));
 return Buffer.concat([d.update(unb64(box?.ct)),d.final()]).toString('utf8');
}

export function openCredentialVault({path,personId,key=null,env=process.env,keyring=osKeyring(),now=()=>new Date()}){
 if(!path)throw new VaultError('no_path','credential vault needs a file path');
 const person=checkPerson(personId);
 let derived=null; // {salt, key}
 let chain=Promise.resolve();
 const serial=fn=>{const r=chain.then(fn,fn);chain=r.catch(()=>{});return r;};

 async function load(){
  let raw;
  try{raw=await readFile(path,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw new VaultError('unreadable','credential vault file is unreadable');}
  let doc;
  try{doc=JSON.parse(raw);}catch{throw new VaultError('unreadable','credential vault file is not valid JSON');}
  if(doc?.format!==FORMAT||doc.version!==VERSION||!doc.kdf?.salt||!doc.check)throw new VaultError('bad_format','credential vault file has an unknown format');
  // Repair a loosened mode rather than keep serving secrets from a readable file.
  try{if(((await stat(path)).mode&0o077)!==0)await chmod(path,0o600);}catch{}
  return doc;
 }
 async function keyFor(salt){
  if(derived&&derived.salt.equals(salt))return derived.key;
  const material=key!=null?String(key):(await resolveVaultKey({env,keyring})).material;
  if(material.length<MIN_KEY_LENGTH)throw new VaultError('weak_key',`credential vault key is shorter than ${MIN_KEY_LENGTH} characters`);
  const k=await scrypt(material,salt,32,{N:KDF.N,r:KDF.r,p:KDF.p,maxmem:64*1024*1024});
  derived={salt,key:k};
  return k;
 }
 async function unlocked(doc){
  const k=await keyFor(unb64(doc.kdf.salt));
  try{if(open(k,doc.check,Buffer.from('check'))!==CHECK_TEXT)throw new Error();}
  catch{derived=null;throw new VaultError('bad_key','credential vault key does not match this vault');}
  return k;
 }
 async function fresh(){
  const salt=randomBytes(16);
  const k=await keyFor(salt);
  return {doc:{format:FORMAT,version:VERSION,kdf:{...KDF,salt:b64(salt)},check:seal(k,CHECK_TEXT,Buffer.from('check')),people:{}},key:k};
 }
 async function save(doc){
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  const tmp=`${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try{
   await writeFile(tmp,JSON.stringify(doc),{mode:0o600});
   await chmod(tmp,0o600);
   await rename(tmp,path);
  }catch(e){await rm(tmp,{force:true});throw new VaultError('write_failed','credential vault could not be written');}
  await chmod(path,0o600);
 }
 function decode(k,tenant,box){
  try{return JSON.parse(open(k,box,aad(person,tenant)));}
  catch{throw new VaultError('corrupt_record',`credential vault record for tenant ${tenant} failed authentication`);}
 }

 const vault={
  personId:person,
  path,
  // Resolves the key and proves it matches; creates nothing.
  async unlock(){const doc=await load();if(doc)await unlocked(doc);else if(key==null)await resolveVaultKey({env,keyring});return true;},
  async get(tenant){
   checkTenant(tenant);
   return serial(async()=>{
    const doc=await load();const box=doc?.people?.[person]?.[tenant];
    if(!box)return null;
    return sealed(decode(await unlocked(doc),tenant,box));
   });
  },
  async put(tenant,record){
   checkTenant(tenant);
   if(!record||typeof record!=='object'||typeof record.email!=='string'||!record.email)throw new VaultError('bad_record','credential vault record needs an email');
   for(const f of SECRET_FIELDS)if(record[f]!=null&&typeof record[f]!=='string')throw new VaultError('bad_record',`credential vault record field ${f} must be a string`);
   // Copy plain fields only; toJSON from a sealed record would mask the stored password.
   const plain={};for(const [k,v] of Object.entries(record))if(v!==undefined)plain[k]=v;
   plain.updated_at=now().toISOString();
   const text=JSON.stringify(plain);
   return serial(async()=>{
    let doc=await load(),k;
    if(doc)k=await unlocked(doc);else({doc,key:k}=await fresh());
    doc.people||={};doc.people[person]||={};
    doc.people[person][tenant]=seal(k,text,aad(person,tenant));
    await save(doc);
   });
  },
  async listTenants(){
   return serial(async()=>Object.keys((await load())?.people?.[person]||{}).sort());
  },
  async remove(tenant){
   checkTenant(tenant);
   return serial(async()=>{
    const doc=await load();if(!doc?.people?.[person]?.[tenant])return false;
    await unlocked(doc);
    delete doc.people[person][tenant];
    if(!Object.keys(doc.people[person]).length)delete doc.people[person];
    await save(doc);return true;
   });
  }
 };
 vault.set=vault.put;
 return vault;
}

// ---------- rotation and recovery ----------

const write=(store,tenant,rec)=>(store.put||store.set).call(store,tenant,rec);
const plainOf=rec=>{const o={};for(const [k,v] of Object.entries(rec||{}))o[k]=v;return o;};
const safeError=(code,what,e,secrets)=>new VaultError(code,`${what}: ${maskSecrets(String(e?.message||e),secrets).slice(0,300)}`);

// Changes a known password. The new password is saved as pending_password before applyChange runs,
// so a crash mid-change never loses it. applyChange({tenant,email,oldPassword,newPassword}) performs
// the change on the ATS (for example a signed-in Workday browser step).
export async function rotateCredential(store,tenant,{applyChange,password=generatePassword(),now=()=>new Date(),addSecret=()=>{}}={}){
 if(typeof applyChange!=='function')throw new VaultError('no_handler','rotateCredential needs applyChange');
 const rec=await store.get(tenant);
 if(!rec?.password)throw new VaultError('not_found',`no stored credential for tenant ${tenant}`);
 const base=plainOf(rec),secrets=[rec.password,password];
 secrets.forEach(s=>addSecret(s));
 await write(store,tenant,{...base,pending_password:password,pending_since:now().toISOString()});
 try{await applyChange({tenant,email:rec.email,oldPassword:rec.password,newPassword:password});}
 catch(e){throw safeError('rotation_failed','password rotation failed; the old password is kept and the new one is pending',e,secrets);}
 const at=now().toISOString();
 const {pending_password,pending_since,...rest}=base;
 await write(store,tenant,{...rest,password,rotated_at:at});
 return {tenant,rotated_at:at};
}

// "Forgot password" recovery through email. requestReset({tenant,email}) asks the ATS to send a reset
// email; emailVerification is the engine's email hook and must return {link}; applyReset({tenant,
// email,link,password}) opens the link and sets the new password. The new password is pending in the
// vault until applyReset succeeds. Works when no record exists yet, given an email.
export async function recoverCredential(store,tenant,{email=null,platform='workday',requestReset,emailVerification,applyReset,
 password=generatePassword(),now=()=>new Date(),addSecret=()=>{}}={}){
 if(typeof requestReset!=='function'||typeof emailVerification!=='function'||typeof applyReset!=='function')
  throw new VaultError('no_handler','recoverCredential needs requestReset, emailVerification and applyReset');
 const rec=await store.get(tenant);
 const base=plainOf(rec);
 const address=rec?.email||email;
 if(!address)throw new VaultError('no_email',`no email known for tenant ${tenant}`);
 const secrets=[password,rec?.password].filter(Boolean);
 secrets.forEach(s=>addSecret(s));
 await write(store,tenant,{created:true,...base,email:address,pending_password:password,pending_since:now().toISOString()});
 const requested_at=now().toISOString();
 try{await requestReset({tenant,email:address});}
 catch(e){throw safeError('reset_request_failed','password reset request failed',e,secrets);}
 const v=await emailVerification({platform,kind:'link',purpose:`${platform}_password_reset`,email:address,requested_at,tenant});
 if(!v?.link)throw new VaultError('reset_email_timeout',`no password reset email arrived for tenant ${tenant}; the new password stays pending`);
 const link=String(v.link);
 addSecret(link);secrets.push(link);
 try{await applyReset({tenant,email:address,link,password});}
 catch(e){throw safeError('reset_failed','password reset failed; the new password stays pending',e,secrets);}
 const at=now().toISOString();
 const {pending_password,pending_since,...rest}=base;
 await write(store,tenant,{created:true,...rest,email:address,password,verified:true,rotated_at:at,recovered_at:at});
 return {tenant,recovered_at:at};
}

// ---------- migration ----------

// Moves a plaintext accounts.json ({tenant: {email,password,...}}) from fileCredentialStore into the
// vault. Existing vault records are kept unless overwrite is set. removeSource deletes the plaintext
// file only after every valid record is stored. The result names tenants, never secrets.
export async function migratePlaintextAccounts({from,vault,overwrite=false,removeSource=false}){
 let all;
 try{all=JSON.parse(await readFile(from,'utf8'));}
 catch(e){throw new VaultError('source_unreadable',e?.code==='ENOENT'?'plaintext accounts file not found':'plaintext accounts file is unreadable');}
 if(!all||typeof all!=='object'||Array.isArray(all))throw new VaultError('source_unreadable','plaintext accounts file must be a JSON object keyed by tenant');
 const existing=new Set(await vault.listTenants());
 const migrated=[],skipped=[];
 for(const [tenant,rec] of Object.entries(all)){
  if(!TENANT_RE.test(tenant)||!rec||typeof rec!=='object'||typeof rec.email!=='string'||!rec.email){skipped.push({tenant:TENANT_RE.test(tenant)?tenant:'[invalid]',reason:'invalid'});continue;}
  if(existing.has(tenant)&&!overwrite){skipped.push({tenant,reason:'exists'});continue;}
  await vault.put(tenant,{...rec,migrated_from_plaintext:true});
  migrated.push(tenant);
 }
 // Any skipped record (invalid, or a different vault record kept) leaves the plaintext file in place.
 const removed=removeSource&&skipped.length===0;
 if(removed)await rm(from,{force:true});
 return {migrated,skipped,source_removed:removed};
}
