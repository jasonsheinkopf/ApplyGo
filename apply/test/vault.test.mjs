// Credential vault tests: no browser, no network, no real keyring. Every key, email and password here
// is a fake fixture value. Run by `npm run check`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,stat,mkdtemp,chmod,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inspect} from 'node:util';
import {openCredentialVault,resolveVaultKey,osKeyring,generatePassword,redactRecord,rotateCredential,recoverCredential,
 migratePlaintextAccounts,VaultError,VAULT_KEY_ENV} from '../lib/vault.mjs';
import {createLogger,MASK} from '../lib/safety.mjs';
import {memoryCredentialStore,fileCredentialStore} from '../lib/hooks.mjs';
import {parseArgs,credentialStoreFor} from '../cli.mjs';
import {parseVaultArgs,runVaultCommand} from '../vault-cli.mjs';

const KEY='fixture-only-vault-key-0001';
const OTHER_KEY='fixture-only-vault-key-0002';
const PW='Fixture-Only-Pass-111';
const EMAIL='avery.quill@example.test';
const noKeyring=async()=>null;
const tmp=()=>mkdtemp(join(tmpdir(),'applygo-vault-unit-'));
const vaultAt=(path,personId='person-a',key=KEY)=>openCredentialVault({path,personId,key,keyring:noKeyring});

test('vault round-trips per person and tenant, encrypts at rest and keeps mode 0600',async()=>{
 const p=join(await tmp(),'nested','vault.json');
 const a=vaultAt(p);
 assert.equal(await a.get('examplecorp'),null);
 assert.deepEqual(await a.listTenants(),[]);
 await a.put('examplecorp',{email:EMAIL,password:PW,created:true});
 await a.set('othercorp',{email:EMAIL,password:'Fixture-Only-Pass-222',created:false});
 const rec=await a.get('examplecorp');
 assert.equal(rec.password,PW);assert.equal(rec.email,EMAIL);assert.equal(rec.created,true);assert.ok(rec.updated_at);
 assert.deepEqual(await a.listTenants(),['examplecorp','othercorp']);
 assert.equal((await stat(p)).mode&0o777,0o600);
 const raw=await readFile(p,'utf8');
 for(const s of [PW,'Fixture-Only-Pass-222',EMAIL,KEY])assert.ok(!raw.includes(s),`vault file must not contain ${s}`);
 assert.ok(raw.includes('examplecorp'),'tenant names are stored in clear for listing');
 // A second instance with the same key reads the same data.
 assert.equal((await vaultAt(p).get('othercorp')).password,'Fixture-Only-Pass-222');
 assert.equal(await a.remove('othercorp'),true);
 assert.deepEqual(await a.listTenants(),['examplecorp']);
});

test('people are isolated and a record cannot be moved to another person or tenant',async()=>{
 const p=join(await tmp(),'vault.json');
 await vaultAt(p,'person-a').put('examplecorp',{email:EMAIL,password:PW});
 const b=vaultAt(p,'person-b');
 assert.equal(await b.get('examplecorp'),null);
 assert.deepEqual(await b.listTenants(),[]);
 await b.put('othercorp',{email:'b@example.test',password:'Fixture-Only-Pass-333'});
 assert.deepEqual(await vaultAt(p,'person-a').listTenants(),['examplecorp']);
 // Copy person A's ciphertext into person B's slot and into another tenant: authentication fails.
 const doc=JSON.parse(await readFile(p,'utf8'));
 doc.people['person-b'].examplecorp=doc.people['person-a'].examplecorp;
 doc.people['person-a'].moved=doc.people['person-a'].examplecorp;
 await writeFile(p,JSON.stringify(doc),{mode:0o600});
 await assert.rejects(b.get('examplecorp'),e=>e instanceof VaultError&&e.code==='corrupt_record'&&!e.message.includes(PW));
 await assert.rejects(vaultAt(p,'person-a').get('moved'),e=>e.code==='corrupt_record');
 assert.throws(()=>openCredentialVault({path:p,personId:'',key:KEY}),e=>e.code==='bad_person');
 await assert.rejects(b.get('../etc'),e=>e.code==='bad_tenant');
});

test('a wrong key fails closed without revealing secrets, and a loosened file mode is repaired',async()=>{
 const p=join(await tmp(),'vault.json');
 await vaultAt(p).put('examplecorp',{email:EMAIL,password:PW});
 const wrong=vaultAt(p,'person-a',OTHER_KEY);
 for(const op of [()=>wrong.get('examplecorp'),()=>wrong.put('x',{email:EMAIL,password:PW}),()=>wrong.unlock()]){
  await assert.rejects(op(),e=>{
   assert.equal(e.code,'bad_key');
   for(const s of [PW,EMAIL,KEY,OTHER_KEY])assert.ok(!e.message.includes(s));
   return true;
  });
 }
 assert.deepEqual(await wrong.listTenants(),['examplecorp'],'listing needs no key');
 await chmod(p,0o644);
 await vaultAt(p).get('examplecorp');
 assert.equal((await stat(p)).mode&0o777,0o600);
 await writeFile(p,'{"format":"something-else"}');
 await assert.rejects(vaultAt(p).get('examplecorp'),e=>e.code==='bad_format');
 await writeFile(p,`not json ${PW}`);
 await assert.rejects(vaultAt(p).get('examplecorp'),e=>e.code==='unreadable'&&!e.message.includes(PW));
});

test('the key comes from the environment, then the OS keyring, never a default',async()=>{
 assert.deepEqual(await resolveVaultKey({env:{[VAULT_KEY_ENV]:` ${KEY} `},keyring:noKeyring}),{material:KEY,source:'env'});
 assert.deepEqual(await resolveVaultKey({env:{},keyring:async()=>KEY+'\n'}),{material:KEY,source:'keyring'});
 await assert.rejects(resolveVaultKey({env:{},keyring:noKeyring}),e=>e.code==='no_key'&&e.message.includes(VAULT_KEY_ENV));
 await assert.rejects(resolveVaultKey({env:{},keyring:async()=>{throw new Error('locked');}}),e=>e.code==='no_key');
 await assert.rejects(resolveVaultKey({env:{[VAULT_KEY_ENV]:'tiny-k3y'},keyring:noKeyring}),e=>e.code==='weak_key'&&!e.message.includes('tiny-k3y'));
 // The vault reads the environment when no key is passed.
 const p=join(await tmp(),'vault.json');
 const v=openCredentialVault({path:p,personId:'person-a',env:{[VAULT_KEY_ENV]:KEY},keyring:noKeyring});
 await v.put('examplecorp',{email:EMAIL,password:PW});
 assert.equal((await vaultAt(p).get('examplecorp')).password,PW,'env key and explicit key derive the same vault key');
 await assert.rejects(openCredentialVault({path:p,personId:'person-a',env:{},keyring:noKeyring}).get('examplecorp'),e=>e.code==='no_key');
 // Keyring commands run without a shell and failures read as "no key".
 const calls=[];const run=async(cmd,args)=>{calls.push([cmd,...args]);return KEY+'\n';};
 assert.equal(await osKeyring({platform:'linux',run})(),KEY);
 assert.equal(await osKeyring({platform:'darwin',run})(),KEY);
 assert.deepEqual(calls,[['secret-tool','lookup','service','applygo-apply-vault','account','default'],['security','find-generic-password','-s','applygo-apply-vault','-a','default','-w']]);
 assert.equal(await osKeyring({platform:'win32',run})(),null);
 assert.equal(await osKeyring({platform:'linux',run:async()=>{throw new Error('secret-tool missing');}})(),null);
});

test('records mask secrets when logged, stringified or inspected',async()=>{
 const p=join(await tmp(),'vault.json');
 const v=vaultAt(p);
 await v.put('examplecorp',{email:EMAIL,password:PW,pending_password:'Fixture-Only-Pass-444'});
 const rec=await v.get('examplecorp');
 for(const shown of [JSON.stringify(rec),inspect(rec),JSON.stringify({wrapper:[rec]})]){
  assert.ok(!shown.includes(PW)&&!shown.includes('Fixture-Only-Pass-444'),shown);
  assert.ok(shown.includes(MASK));
 }
 assert.equal(rec.password,PW,'the provider still reads the real value');
 // Spreading copies plain fields, so writing back keeps the real password.
 await v.put('examplecorp',{...rec,verified:true});
 assert.equal((await v.get('examplecorp')).password,PW);
 const lines=[];const log=createLogger({sink:l=>lines.push(l)});
 log.log('account',{tenant:'examplecorp',record:rec,copy:{...rec}});
 assert.ok(!lines.join('\n').includes(PW));
 assert.deepEqual(redactRecord({email:EMAIL,password:PW}),{email:EMAIL,password:MASK});
 await assert.rejects(v.put('examplecorp',{password:PW}),e=>e.code==='bad_record'&&!e.message.includes(PW));
});

test('generated passwords are long, mixed and unique',()=>{
 const seen=new Set();
 for(let i=0;i<200;i++){
  const pw=generatePassword();
  assert.equal(pw.length,20);
  assert.match(pw,/[a-z]/);assert.match(pw,/[A-Z]/);assert.match(pw,/[0-9]/);assert.match(pw,/[!@#$%*?\-_]/);
  seen.add(pw);
 }
 assert.equal(seen.size,200);
 assert.equal(generatePassword({length:32}).length,32);
 assert.throws(()=>generatePassword({length:8}),e=>e.code==='bad_length');
});

test('plaintext accounts.json migrates into the vault without printing secrets',async()=>{
 const dir=await tmp();const from=join(dir,'accounts.json');const p=join(dir,'vault.json');
 const legacy=fileCredentialStore(from);
 await legacy.set('examplecorp',{email:EMAIL,password:PW,created:true,verified:true});
 await legacy.set('othercorp',{email:EMAIL,password:'Fixture-Only-Pass-555',created:true});
 assert.deepEqual(await legacy.listTenants(),['examplecorp','othercorp']);
 const v=vaultAt(p);
 await v.put('othercorp',{email:EMAIL,password:'Fixture-Only-Pass-666'});
 const r=await migratePlaintextAccounts({from,vault:v,removeSource:true});
 assert.deepEqual(r,{migrated:['examplecorp'],skipped:[{tenant:'othercorp',reason:'exists'}],source_removed:false});
 assert.ok(!JSON.stringify(r).includes(PW));
 const got=await v.get('examplecorp');
 assert.equal(got.password,PW);assert.equal(got.verified,true);assert.equal(got.migrated_from_plaintext,true);
 assert.equal((await v.get('othercorp')).password,'Fixture-Only-Pass-666','an existing vault record is kept');
 await access(from);
 const r2=await migratePlaintextAccounts({from,vault:v,overwrite:true,removeSource:true});
 assert.deepEqual(r2.migrated,['examplecorp','othercorp']);assert.equal(r2.source_removed,true);
 await assert.rejects(access(from));
 assert.equal((await v.get('othercorp')).password,'Fixture-Only-Pass-555');
 await writeFile(from,`{"broken": "${PW}`);
 await assert.rejects(migratePlaintextAccounts({from,vault:v}),e=>e.code==='source_unreadable'&&!e.message.includes(PW));
 await writeFile(from,JSON.stringify({'bad tenant!':{email:EMAIL,password:PW},nomail:{password:PW}}));
 const r3=await migratePlaintextAccounts({from,vault:v,removeSource:true});
 assert.deepEqual(r3,{migrated:[],skipped:[{tenant:'[invalid]',reason:'invalid'},{tenant:'nomail',reason:'invalid'}],source_removed:false});
});

test('rotation saves the new password before use and keeps the old one if the change fails',async()=>{
 const v=vaultAt(join(await tmp(),'vault.json'));
 await v.put('examplecorp',{email:EMAIL,password:PW,created:true});
 const lines=[];const log=createLogger({sink:l=>lines.push(l)});
 let seen;
 const r=await rotateCredential(v,'examplecorp',{addSecret:s=>log.addSecret(s),applyChange:async c=>{
  seen=c;assert.equal((await v.get('examplecorp')).pending_password,c.newPassword,'pending before the ATS change');
  log.log('changing',{note:`old ${c.oldPassword} new ${c.newPassword}`});
 }});
 assert.equal(seen.oldPassword,PW);assert.notEqual(seen.newPassword,PW);
 const rec=await v.get('examplecorp');
 assert.equal(rec.password,seen.newPassword);assert.equal(rec.pending_password,undefined);assert.equal(rec.rotated_at,r.rotated_at);
 assert.ok(!JSON.stringify(r).includes(seen.newPassword));
 assert.ok(!lines.join('\n').includes(PW)&&!lines.join('\n').includes(seen.newPassword));
 const before=rec.password;
 await assert.rejects(rotateCredential(v,'examplecorp',{password:'Fixture-Only-Pass-777',applyChange:async c=>{throw new Error(`rejected ${c.newPassword} for ${c.oldPassword}`);}}),
  e=>e.code==='rotation_failed'&&!e.message.includes('Fixture-Only-Pass-777')&&!e.message.includes(before)&&e.message.includes(MASK));
 const after=await v.get('examplecorp');
 assert.equal(after.password,before);assert.equal(after.pending_password,'Fixture-Only-Pass-777');
 await assert.rejects(rotateCredential(v,'missing',{applyChange:async()=>{}}),e=>e.code==='not_found');
});

test('forgot-password recovery follows a mocked reset email and never logs the password or link',async()=>{
 const v=vaultAt(join(await tmp(),'vault.json'));
 await v.put('examplecorp',{email:EMAIL,password:PW,created:true});
 const lines=[];const log=createLogger({sink:l=>lines.push(l)});
 const link='https://examplecorp.wd1.myworkdayjobs.test/en-US/careers/passwordreset/fixture-token-123';
 const events=[];let applied;
 const r=await recoverCredential(v,'examplecorp',{addSecret:s=>log.addSecret(s),
  requestReset:async({tenant,email})=>{events.push(['request',tenant,email]);},
  emailVerification:async req=>{events.push(['email',req.platform,req.kind,req.purpose,req.tenant,req.email]);return {link};},
  applyReset:async a=>{applied=a;assert.equal((await v.get('examplecorp')).pending_password,a.password);log.log('reset',{opened:a.link,typed:a.password});}});
 assert.deepEqual(events,[['request','examplecorp',EMAIL],['email','workday','link','workday_password_reset','examplecorp',EMAIL]]);
 assert.equal(applied.link,link);
 const rec=await v.get('examplecorp');
 assert.equal(rec.password,applied.password);assert.notEqual(rec.password,PW);
 assert.equal(rec.pending_password,undefined);assert.equal(rec.verified,true);assert.equal(rec.recovered_at,r.recovered_at);
 const out=lines.join('\n');
 assert.ok(!out.includes(applied.password)&&!out.includes(link)&&!out.includes(PW),'password and reset link are masked');
 assert.deepEqual(Object.keys(r).sort(),['recovered_at','tenant']);
 // No reset email: the new password stays pending and the current one is untouched.
 const current=rec.password;
 await assert.rejects(recoverCredential(v,'examplecorp',{password:'Fixture-Only-Pass-888',requestReset:async()=>{},emailVerification:async()=>null,applyReset:async()=>{throw new Error('not reached');}}),
  e=>e.code==='reset_email_timeout');
 const pending=await v.get('examplecorp');
 assert.equal(pending.password,current);assert.equal(pending.pending_password,'Fixture-Only-Pass-888');
 // A failed reset page masks the link and password in the error.
 await assert.rejects(recoverCredential(v,'examplecorp',{password:'Fixture-Only-Pass-999',requestReset:async()=>{},emailVerification:async()=>({link}),
  applyReset:async a=>{throw new Error(`page rejected ${a.password} at ${a.link}`);}}),
  e=>e.code==='reset_failed'&&!e.message.includes('Fixture-Only-Pass-999')&&!e.message.includes(link));
 // Recovery for an account with no record needs an email and creates one.
 const m=memoryCredentialStore();
 await assert.rejects(recoverCredential(m,'newcorp',{requestReset:async()=>{},emailVerification:async()=>({link}),applyReset:async()=>{}}),e=>e.code==='no_email');
 await recoverCredential(m,'newcorp',{email:EMAIL,requestReset:async()=>{},emailVerification:async()=>({link}),applyReset:async()=>{}});
 const created=await m.get('newcorp');
 assert.equal(created.email,EMAIL);assert.equal(created.created,true);assert.ok(created.password.length>=20);
});

test('the vault is a drop-in credential store and the CLIs select it explicitly',async()=>{
 const dir=await tmp();const p=join(dir,'vault.json');
 // Workday's account step uses get/set with spread records; mimic it.
 const v=vaultAt(p);
 const rec={email:EMAIL,password:generatePassword(),created:false};
 await v.set('examplecorp',rec);
 await v.set('examplecorp',{...await v.get('examplecorp'),created:true,created_at:new Date(0).toISOString()});
 await v.set('examplecorp',{...await v.get('examplecorp'),verified:true});
 const got=await v.get('examplecorp');
 assert.equal(got.password,rec.password);assert.equal(got.created,true);assert.equal(got.verified,true);
 assert.deepEqual(parseArgs(['--spec','j.json','--answers','a.json','--vault',p,'--person','person-a']).person,'person-a');
 assert.throws(()=>parseArgs(['--spec','j.json','--answers','a.json','--vault',p]),/--vault needs --person/);
 assert.throws(()=>parseArgs(['--spec','j.json','--answers','a.json','--vault',p,'--person','x','--accounts','a.json']),/either --vault or --accounts/);
 const store=credentialStoreFor({vault:p,person:'person-a'},{env:{[VAULT_KEY_ENV]:KEY}});
 assert.equal(store.personId,'person-a');
 assert.equal((await store.get('examplecorp')).email,EMAIL);
 assert.equal(typeof credentialStoreFor({}).listTenants,'function','legacy plaintext store stays the default');
 // vault-cli
 assert.throws(()=>parseVaultArgs(['dump','--vault',p,'--person','a']),/list-tenants or migrate/);
 assert.throws(()=>parseVaultArgs(['migrate','--vault',p,'--person','a']),/--from/);
 assert.deepEqual(await runVaultCommand(parseVaultArgs(['list-tenants','--vault',p,'--person','person-a']),{env:{},keyring:noKeyring}),{person_id:'person-a',tenants:['examplecorp']});
 const from=join(dir,'accounts.json');
 await fileCredentialStore(from).set('othercorp',{email:EMAIL,password:PW,created:true});
 const out=await runVaultCommand(parseVaultArgs(['migrate','--from',from,'--vault',p,'--person','person-a','--remove-source']),{env:{[VAULT_KEY_ENV]:KEY},keyring:noKeyring});
 assert.deepEqual(out,{person_id:'person-a',migrated:['othercorp'],skipped:[],source_removed:true});
 assert.ok(!JSON.stringify(out).includes(PW));
 await assert.rejects(runVaultCommand(parseVaultArgs(['migrate','--from',from,'--vault',p,'--person','person-a']),{env:{},keyring:noKeyring}),e=>e.code==='no_key');
});
