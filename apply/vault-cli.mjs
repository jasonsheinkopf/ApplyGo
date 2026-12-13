#!/usr/bin/env node
// Credential vault maintenance. Output names tenants only; no command prints a password or email.
//   node apply/vault-cli.mjs list-tenants --vault <vault.json> --person <person_id>
//   node apply/vault-cli.mjs migrate --from <accounts.json> --vault <vault.json> --person <person_id>
//     [--overwrite] [--remove-source]
// The key comes from APPLYGO_APPLY_VAULT_KEY or the OS keyring (service applygo-apply-vault).
// Exit code 0 on success, 1 on a vault error, 2 on usage errors.
import {openCredentialVault,migratePlaintextAccounts} from './lib/vault.mjs';

export function parseVaultArgs(argv){
 const [command,...rest]=argv;
 if(!['list-tenants','migrate'].includes(command))throw new Error('command must be list-tenants or migrate');
 const o={command,overwrite:false,removeSource:false};
 const flags={'--overwrite':'overwrite','--remove-source':'removeSource'};
 const vals={'--vault':'vault','--person':'person','--from':'from'};
 for(let i=0;i<rest.length;i++){
  const a=rest[i];
  if(flags[a]){o[flags[a]]=true;continue;}
  if(vals[a]){if(rest[i+1]==null||rest[i+1].startsWith('--'))throw new Error(`${a} needs a value`);o[vals[a]]=rest[++i];continue;}
  throw new Error(`unknown argument: ${a}`);
 }
 if(!o.vault||!o.person)throw new Error('--vault and --person are required');
 if(command==='migrate'&&!o.from)throw new Error('migrate needs --from <accounts.json>');
 return o;
}

export async function runVaultCommand(args,{env=process.env,keyring}={}){
 const vault=openCredentialVault({path:args.vault,personId:args.person,env,...(keyring!==undefined?{keyring}:{})});
 if(args.command==='list-tenants')return {person_id:args.person,tenants:await vault.listTenants()};
 await vault.unlock();
 return {person_id:args.person,...await migratePlaintextAccounts({from:args.from,vault,overwrite:args.overwrite,removeSource:args.removeSource})};
}

async function main(){
 let args;
 try{args=parseVaultArgs(process.argv.slice(2));}
 catch(e){process.stderr.write(`${e.message}\nusage: node apply/vault-cli.mjs list-tenants|migrate --vault <vault.json> --person <person_id> [--from <accounts.json>]\n`);process.exit(2);}
 try{process.stdout.write(JSON.stringify(await runVaultCommand(args),null,2)+'\n');}
 catch(e){process.stderr.write(`credential vault: ${e.code?e.message:'unexpected failure'}\n`);process.exit(1);}
}

if(import.meta.url===`file://${process.argv[1]}`)main();
