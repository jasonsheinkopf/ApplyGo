// Private operator session paths and the installation's bootstrap values.
//
// Everything secret or session-specific lives outside Git, in one private directory:
//   APPLYGO_OPERATOR_DIR, else <os tmpdir>/applygo-operator-<uid>   (mode 0700; .applygo-operator/ in a
//   checkout is git-ignored too)
//     installation.json   bootstrap only: what a session needs to reach the database
//                         Everything else (people, owner, policy, sheet IDs) is read from the database.
//     pairing.json        a just-minted pairing code (plaintext), deleted after connect
//     config.json         OAuth client and tokens in the sweep-runner format (mode 0600)
//     queue.json, decisions.json, overrides.json   review working files
// The person's screening rules and discovery filters are not files: they come from the database
// (get_screening_rules; see screening.mjs).
// See docs/operator/fresh-session.md.
import {mkdirSync,chmodSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {join,resolve} from 'node:path';

export function operatorDir(env=process.env){
 const uid=(()=>{try{return userInfo().uid;}catch{return 'user';}})();
 const dir=resolve(env.APPLYGO_OPERATOR_DIR||join(tmpdir(),`applygo-operator-${uid}`));
 mkdirSync(dir,{recursive:true,mode:0o700});
 try{chmodSync(dir,0o700);}catch{}
 return dir;
}
export const operatorPath=(name,env=process.env)=>join(operatorDir(env),name);

// The bootstrap values: the only installation values kept outside the database, because they are what a
// session needs to reach it.
export const BOOTSTRAP_KEYS=['repository','mcp_url','neon_project_id','database_name'];
// Keys an older installation.json carried. They now live in the database (person_ids: the active people;
// owner_name: career.default_person_id(); application_log_sheet_id: career.meta) or are retired
// (resume_reference_doc_id; private_drive_folder_id, the Drive folder of the old résumé files, now imported
// with scripts/operator/import-resume-masters.mjs); scripts/operator/import-installation-settings.mjs moves
// the ones still used.
export const RETIRED_KEYS=['owner_name','person_ids','private_drive_folder_id','resume_reference_doc_id','application_log_sheet_id'];
export function readInstallationFile(env=process.env){
 const file=env.APPLYGO_INSTALLATION_CONFIG||operatorPath('installation.json',env);
 return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
}
// Bootstrap values, with environment overrides for one-off runs. Retired keys are ignored.
export function loadInstallation(env=process.env){
 const raw=readInstallationFile(env);
 const cfg=Object.fromEntries(BOOTSTRAP_KEYS.filter(k=>raw[k]!=null&&raw[k]!=='').map(k=>[k,raw[k]]));
 if(env.APPLYGO_MCP_URL)cfg.mcp_url=env.APPLYGO_MCP_URL;
 if(!cfg.database_name)cfg.database_name='applygo_production';
 return cfg;
}

export function argValue(argv,name,fallback=null){const i=argv.indexOf(name);return i<0||i+1>=argv.length?fallback:argv[i+1];}
export const hasFlag=(argv,name)=>argv.includes(name);
export function requirePerson(argv,env=process.env){
 const p=argValue(argv,'--person',env.APPLYGO_PERSON_ID||null);
 if(!p)throw new Error('person_id_required: pass --person <person_id> (resolve it from canonical state first)');
 return p;
}
export const configPath=(argv,env=process.env)=>resolve(argValue(argv,'--config',env.APPLYGO_OPERATOR_CONFIG||operatorPath('config.json',env)));
