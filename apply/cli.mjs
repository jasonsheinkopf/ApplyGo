#!/usr/bin/env node
// node apply/cli.mjs --spec <job.json> --answers <answers.json> [--submit]
//   [--out <dir>] [--vault <vault.json> --person <person_id> | --accounts <credential-store.json>]
//   [--state-dir <dir>] [--code-file <path>] [--code-timeout <seconds>] [--headed]
// --vault uses the encrypted per-person credential vault; its key comes from APPLYGO_APPLY_VAULT_KEY or
// the OS keyring. Without it the legacy plaintext --accounts file is used (see apply/vault-cli.mjs migrate).
// Prints one JSON result on stdout. Masked progress logs go to stderr. Exit code 0 for any structured
// result (including blocked runs), 1 for status "error", 2 for usage errors.
// Without --submit the run is a dry run: it fills the form, screenshots it and never clicks submit.
import {readFile} from 'node:fs/promises';
import {runApplication,fileEmailVerification,fileCredentialStore} from './index.mjs';
import {noEmailVerification} from './lib/hooks.mjs';
import {createLogger} from './lib/safety.mjs';
import {openCredentialVault} from './lib/vault.mjs';

export function parseArgs(argv){
 const o={submit:false,headed:false};
 const flags={'--submit':'submit','--headed':'headed'};
 const vals={'--spec':'spec','--answers':'answers','--out':'out','--accounts':'accounts','--vault':'vault','--person':'person','--state-dir':'stateDir','--code-file':'codeFile','--code-timeout':'codeTimeout'};
 for(let i=0;i<argv.length;i++){
  const a=argv[i];
  if(flags[a]){o[flags[a]]=true;continue;}
  if(vals[a]){if(argv[i+1]==null||argv[i+1].startsWith('--'))throw new Error(`${a} needs a value`);o[vals[a]]=argv[++i];continue;}
  throw new Error(`unknown argument: ${a}`);
 }
 if(!o.spec||!o.answers)throw new Error('--spec and --answers are required');
 if(o.vault&&o.accounts)throw new Error('use either --vault or --accounts, not both');
 if(o.vault&&!o.person)throw new Error('--vault needs --person <person_id>');
 return o;
}

// The credential store for a run: the encrypted vault when --vault is given, else the legacy file.
export function credentialStoreFor(args,{env=process.env}={}){
 if(args.vault)return openCredentialVault({path:args.vault,personId:args.person,env});
 return fileCredentialStore(args.accounts||'.applygo-apply/accounts.json');
}

async function main(){
 let args;
 try{args=parseArgs(process.argv.slice(2));}catch(e){process.stderr.write(`${e.message}\nusage: node apply/cli.mjs --spec <job.json> --answers <answers.json> [--submit]\n`);process.exit(2);}
 const spec=JSON.parse(await readFile(args.spec,'utf8'));
 const raw=JSON.parse(await readFile(args.answers,'utf8'));
 // Accept either the bare sheet or a person_workspace.config export that contains it.
 const answers=raw.application_answers||raw.config?.application_answers||raw;
 let credentialStore;
 try{credentialStore=credentialStoreFor(args);if(args.vault)await credentialStore.unlock();}
 catch(e){process.stderr.write(`credential vault: ${e.message}\n`);process.exit(2);}
 const result=await runApplication({spec,answers,submit:args.submit,headless:!args.headed,
  outDir:args.out||'.applygo-apply/runs',stateDir:args.stateDir||'.applygo-apply/state',
  credentialStore,
  emailVerification:args.codeFile?fileEmailVerification(args.codeFile,{timeoutMs:Number(args.codeTimeout||300)*1000}):noEmailVerification(),
  logger:createLogger()});
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
 process.exit(result.status==='error'?1:0);
}

if(import.meta.url===`file://${process.argv[1]}`)main();
