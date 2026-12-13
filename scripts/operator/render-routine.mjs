#!/usr/bin/env node
// Render one self-contained routine prompt: a preamble + a mission template, with every
// {placeholder} filled from the installation's bootstrap values (installation.json in the private operator
// directory; playbooks/routines/README.md). Only what a session needs to reach the database is filled in:
// people, the owner and every policy number are read from the database by the routine itself.
//
//   node scripts/operator/render-routine.mjs <job_search_funnel|gmail_lifecycle_leads|funnel_repair> [--kind shell|connector] [--config installation.json]
//
// --kind shell (the default) is for an assistant with a shell and this repository (Claude Code, Codex);
// --kind connector is for one with only the ApplyGo connector (ChatGPT, Gemini, the Claude app).
//
// The output is installation-specific. Paste it into the scheduled task; never commit it.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
import process from 'node:process';
import {argValue,loadInstallation,BOOTSTRAP_KEYS} from './session.mjs';

const root=join(dirname(fileURLToPath(import.meta.url)),'..','..');
export const ROUTINES={
 job_search_funnel:'playbooks/routines/job-search-funnel.md',
 gmail_lifecycle_leads:'playbooks/routines/gmail-lifecycle-leads.md',
 funnel_repair:'playbooks/routines/funnel-repair.md',
};
export const PREAMBLES={
 shell:'playbooks/routines/preamble-shell.md',
 connector:'playbooks/routines/preamble-connector.md',
};
export const COMMON=PREAMBLES.shell;
// Every value a template may name: the bootstrap keys of installation.json (docs/operator/fresh-session.md).
export const PLACEHOLDERS=[...BOOTSTRAP_KEYS];

export function promptBlock(markdown){
 const m=markdown.match(/<!-- prompt:start -->\n([\s\S]*?)\n<!-- prompt:end -->/);
 if(!m)throw new Error('template has no prompt block');
 return m[1].trim();
}
export const templateText=(key,kind='shell')=>{
 if(!ROUTINES[key])throw new Error(`unknown routine ${key}; one of ${Object.keys(ROUTINES).join(', ')}`);
 if(!PREAMBLES[kind])throw new Error(`unknown kind ${kind}; one of ${Object.keys(PREAMBLES).join(', ')}`);
 return `${promptBlock(readFileSync(join(root,PREAMBLES[kind]),'utf8'))}\n\n${promptBlock(readFileSync(join(root,ROUTINES[key]),'utf8'))}`;
};
export function valuesFrom(installation){
 const v=Object.fromEntries(BOOTSTRAP_KEYS.map(k=>[k,installation?.[k]]));
 v.database_name=v.database_name||'applygo_production';
 return v;
}
export function render(text,values){
 const missing=new Set();
 const out=text.replace(/\{([a-z_]+)\}/g,(m,k)=>{
  if(!PLACEHOLDERS.includes(k))return m;
  const v=values[k];if(v==null||v==='')missing.add(k);return v==null?m:String(v);
 });
 if(missing.size)throw new Error(`installation.json is missing ${[...missing].join(', ')}`);
 return out;
}

if(import.meta.url===`file://${process.argv[1]}`){
 try{
  const key=process.argv[2];
  const installation=argValue(process.argv,'--config')?JSON.parse(readFileSync(argValue(process.argv,'--config'),'utf8')):loadInstallation();
  process.stdout.write(render(templateText(key,argValue(process.argv,'--kind')||'shell'),valuesFrom(installation))+'\n');
 }catch(e){console.error(`STOP: ${e.message}`);process.exitCode=1;}
}
