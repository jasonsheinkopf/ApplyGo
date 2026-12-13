#!/usr/bin/env node
// Version ApplyGo prompts in Langfuse Prompt Management (docs/automation/prompt-versioning.md).
//
//   node scripts/prompts/langfuse-sync.mjs [--apply] [--only <prefix>]
//       Repository prompts: every playbooks/**/*.md file except the README indexes,
//       one Langfuse version per Git commit that changed it, oldest first (renames followed).
//   node scripts/prompts/langfuse-sync.mjs --manifest <file.json> [--apply]
//       Private prompts kept outside Git (scheduled-task prompts and other private prompt text).
//       The manifest is [{"name":"...","versions":[{"file":"...","source_key":"...",
//       "source_time":"ISO","note":"..."}]}], versions oldest first. source_key, source_time
//       and note are optional: a standing manifest of {"name","versions":[{"file"}]} entries
//       pointing at the live files adds a version whenever a file's text changes.
//
// Without --apply it only prints the plan. Each version records where it came from
// (config.source_key, config.source_time, config.sha256), so re-running adds only versions
// Langfuse doesn't have yet, and a version whose text equals the one before it is skipped.
// The newest version of each prompt gets the "production" label. Langfuse's own created
// time is the import time; the original date is in config.source_time and the commit message.
//
// Reads LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY from the environment.
// Never prints keys or prompt text.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import process from 'node:process';

export const sha256=(text)=>createHash('sha256').update(text).digest('hex');

// Prompt names did not change when agents/ and docs/automation/routines/ moved to playbooks/ (#1461), so
// each prompt keeps one history in Langfuse:
//   playbooks/shared.md                        -> applygo/agents/shared
//   playbooks/<group>/<file>.md                -> applygo/agents/<file>     (setup, search, applications, ...)
//   playbooks/routines/<file>.md               -> applygo/routines/<file>
//   the routines that were agents/chatgpt/*.md -> applygo/agents/chatgpt/<file>
//   playbooks/routines/preamble-shell.md       -> applygo/routines/common   (was common.md)
// Paths from before the move (agents/..., docs/automation/routines/...) keep their old names.
export const LEGACY_ROUTINE_NAMES={
 'preamble-shell':'applygo/routines/common',
 'source-resolution':'applygo/agents/chatgpt/source-resolution',
 discovery:'applygo/agents/chatgpt/discovery',
 'recommendation-qa':'applygo/agents/chatgpt/recommendation-qa',
 'morning-shortlist':'applygo/agents/chatgpt/morning-shortlist',
};
export function promptName(path){
 const p=path.replace(/\.md$/,'');
 const m=p.match(/^playbooks\/(?:([\w-]+)\/)?([\w.-]+)$/);
 if(m){
  const [,group,file]=m;
  if(group==='routines')return LEGACY_ROUTINE_NAMES[file]||`applygo/routines/${file}`;
  return `applygo/agents/${file}`;
 }
 if(p.startsWith('agents/'))return `applygo/${p}`;
 if(p.startsWith('docs/automation/routines/'))return `applygo/routines/${p.slice('docs/automation/routines/'.length)}`;
 return `applygo/${p}`;
}

// Playbooks one level deep at most; the README files are indexes, not prompts.
export const isRepoPrompt=(path)=>/^playbooks\/(?:[\w-]+\/)?[\w.-]+\.md$/.test(path)&&!/(^|\/)README\.md$/.test(path);

// Given what Langfuse already holds and the candidate versions (oldest first), return the
// candidates still to create: unknown source keys whose text differs from the version before.
export function planVersions(existing,candidates){
 const keys=new Set(existing.map(v=>v.config?.source_key).filter(Boolean));
 let last=existing.length?existing[existing.length-1].config?.sha256:null;
 const out=[];
 for(const c of candidates){
  const hash=sha256(c.text);
  if(keys.has(c.source_key))continue;
  if(hash===last){keys.add(c.source_key);continue;}
  out.push({...c,sha256:hash});last=hash;keys.add(c.source_key);
 }
 return out;
}

export function versionBody(name,c,{isNewest}){
 return {
  name,type:'text',prompt:c.text,
  labels:isNewest?['production']:[],
  tags:['applygo',...(c.tags||[])],
  commitMessage:String(c.note||c.source_key).slice(0,250),
  config:{source_key:c.source_key,source_time:c.source_time,sha256:c.sha256,...(c.path?{path:c.path}:{})},
 };
}

function git(args){return execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});}

export function repoCandidates(ref='HEAD'){
 const files=git(['ls-tree','-r','--name-only',ref,'--','playbooks']).split('\n').filter(isRepoPrompt);
 return files.map(path=>{
  // --follow --name-only gives the file's path at each commit, so versions from before a rename are read
  // from their old path and keep their old source_key. (git ignores --follow with --reverse: reverse here.)
  const log=git(['log','--follow','--name-only','--format=%x00%H%x09%cI%x09%s',ref,'--',path]).split('\0').filter(x=>x.trim()).reverse();
  const versions=[];
  for(const entry of log){
   const [header,...rest]=entry.split('\n');
   const [commit,time,subject]=header.split('\t');
   const at=rest.map(x=>x.trim()).filter(Boolean).pop()||path;
   let text;
   try{text=git(['show',`${commit}:${at}`]);}catch{continue;}
   versions.push({text,path:at,source_key:`git:${commit.slice(0,12)}:${at}`,source_time:time,tags:['git'],
    note:`git ${commit.slice(0,7)} (${time.slice(0,10)}): ${subject}`});
  }
  return {name:promptName(path),versions};
 });
}

// A version without source_key is keyed by its content, so a standing manifest that points at
// the live working files adds a version only when the file changed.
export function manifestCandidates(file,now=new Date().toISOString()){
 return JSON.parse(readFileSync(file,'utf8')).map(p=>({name:p.name,versions:p.versions.map(v=>{
  const text=readFileSync(v.file,'utf8');
  const source_key=v.source_key||`sha256:${sha256(text).slice(0,16)}`;
  const source_time=v.source_time||now;
  return {text,source_key,source_time,tags:v.tags||['private'],note:v.note||`Working copy synced ${source_time.slice(0,16).replace('T',' ')} UTC`};
 })}));
}

export class Langfuse{
 constructor(env=process.env){
  this.base=(env.LANGFUSE_BASE_URL||env.LANGFUSE_HOST||'').replace(/\/$/,'');
  if(!this.base||!env.LANGFUSE_PUBLIC_KEY||!env.LANGFUSE_SECRET_KEY)throw new Error('langfuse_env_missing: set LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY');
  this.auth='Basic '+Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString('base64');
 }
 async req(method,path,body){
  const r=await fetch(this.base+path,{method,headers:{authorization:this.auth,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  if(r.status===404)return null;
  if(!r.ok)throw new Error(`langfuse_${method}_${r.status}: ${(await r.text()).slice(0,200)}`);
  return r.json();
 }
 // All versions of one prompt, oldest first (each with its config).
 async versions(name){
  const meta=await this.req('GET',`/api/public/v2/prompts?name=${encodeURIComponent(name)}&limit=1`);
  const nums=(meta?.data?.[0]?.versions||[]).slice().sort((a,b)=>a-b);
  const out=[];
  for(const n of nums)out.push(await this.req('GET',`/api/public/v2/prompts/${encodeURIComponent(name)}?version=${n}`));
  return out.filter(Boolean);
 }
 create(body){return this.req('POST','/api/public/v2/prompts',body);}
}

async function main(argv){
 const apply=argv.includes('--apply');
 const at=(f)=>{const i=argv.indexOf(f);return i>=0?argv[i+1]:null;};
 const only=at('--only'),manifest=at('--manifest');
 let prompts=manifest?manifestCandidates(manifest):repoCandidates(at('--ref')||'HEAD');
 if(only)prompts=prompts.filter(p=>p.name.startsWith(only));
 const lf=new Langfuse();
 let created=0,planned=0;
 for(const p of prompts){
  const existing=await lf.versions(p.name);
  const todo=planVersions(existing,p.versions);
  planned+=todo.length;
  console.log(`${todo.length?'+':'='} ${p.name}: ${existing.length} in Langfuse, ${todo.length} to add`);
  if(!apply)continue;
  for(let i=0;i<todo.length;i++){
   const r=await lf.create(versionBody(p.name,todo[i],{isNewest:i===todo.length-1}));
   created++;console.log(`  v${r?.version} ${todo[i].source_key}`);
  }
 }
 console.log(apply?`CREATED ${created} versions across ${prompts.length} prompts`:`PLAN ${planned} versions across ${prompts.length} prompts (dry run; add --apply)`);
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.message}`);process.exitCode=1;});
