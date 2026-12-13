#!/usr/bin/env node
// Resume builder CLI. Prints one JSON result; exit 1 on any failure (with the issues), 2 on usage.
//
// The résumé bases, the contact line and the per-job tailoring come from the person's ApplyGo database
// over the ApplyGo MCP tools (get_resume_bases, get_resume_tailoring; operator session from
// scripts/operator/connect.mjs). Build a one-page PDF (+ HTML + <name>.resume.json manifest):
//   node apply/resume/cli.mjs build --person <person_id> --job <job_id> --out <dir> --name <name>
//   node apply/resume/cli.mjs build --person <person_id> --base <base> --out <dir> --name <name>
//   node apply/resume/cli.mjs build --content content.json --person <person_id> --out <dir> --name <name>
//   node apply/resume/cli.mjs build --profile profile.json --spec spec.json --out <dir> --name <name>
// --content is the content model a tailoring step writes; with --person (or --masters) every item must
// trace to the bases (headline and items marked tailored excepted). --html-only skips the browser.
// --masters <file> and --tailor <file> read the bases or the tailoring entries from local files instead
// (tests and one-off runs; same shapes as apply/resume/masters.mjs). --config names the operator session.
//
// Print the content model for a base or a job's tailoring (to review or re-prioritize):
//   node apply/resume/cli.mjs content --person <person_id> --job <job_id>
//
// Check a built resume with the same gate the apply engine uses before submit:
//   node apply/resume/cli.mjs qa --pdf <dir>/<name>.pdf [--manifest <dir>/<name>.resume.json]

import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildResume,writeResumeFiles,qaResumeFile,contentFromMasters,masterSources,tailorResume,contentFromTailoredDoc,
 assertFactCheck,renderTemplateHtml,normalizeContent,headlineFor} from './index.mjs';
import {ruleFor} from './masters.mjs';
import {loadFromDatabase} from './database.mjs';

const COMMANDS=['build','content','qa'];
const VALUES={'--profile':'profile','--spec':'spec','--content':'content','--masters':'masters','--tailor':'tailor','--job':'job','--base':'base',
 '--person':'person','--config':'config','--out':'out','--name':'name','--pdf':'pdf','--manifest':'manifest'};

export function parseArgs(argv){
 const args=[...argv];
 const command=COMMANDS.includes(args[0])?args.shift():'build';
 const o={command,out:'.applygo-apply/resumes',name:'resume',htmlOnly:false};
 for(let i=0;i<args.length;i++){
  const a=args[i];
  if(a==='--html-only'){o.htmlOnly=true;continue;}
  if(!VALUES[a])throw new Error(`unknown argument ${a}`);
  const v=args[++i];
  if(v==null||v.startsWith('--'))throw new Error(`${a} needs a value`);
  o[VALUES[a]]=a==='--name'?v.replace(/[^a-z0-9_-]/gi,'_'):v;
 }
 if(command==='qa'){if(!o.pdf)throw new Error('qa needs --pdf');return o;}
 const fromBases=(o.masters||o.person)&&!o.content;
 const inputs=[o.profile||o.spec?'profile':null,o.content?'content':null,fromBases?'masters':null].filter(Boolean);
 if(inputs.length!==1)throw new Error('give exactly one input: --profile/--spec, --content [--person|--masters], or --person/--masters with --job or --base');
 if(inputs[0]==='profile'&&!(o.profile&&o.spec))throw new Error('--profile and --spec are required together');
 if(inputs[0]==='masters'&&!o.job&&!o.base)throw new Error('--person/--masters needs --job or --base');
 if(o.job&&!o.tailor&&!o.person)throw new Error('--job needs --person (tailoring from the database) or --tailor <file>');
 if(command==='content'&&inputs[0]!=='masters')throw new Error('content needs --person or --masters, with --job or --base');
 o.input=inputs[0];
 return o;
}

const readJson=async p=>JSON.parse(await readFile(p,'utf8'));

// The operator's ApplyGo MCP session (scripts/operator/mcp.mjs), loaded only when the database is read.
async function operatorClient(o){
 const {operatorClient:client}=await import('../../scripts/operator/mcp.mjs');
 return client(o.config?['--config',o.config]:[]);
}

// Bases and the tailoring entry: from the files given, the rest from the database.
async function loadBases(o,{client=null}={}){
 let masters=o.masters?await readJson(o.masters):null,entry=null;
 const dbJob=o.job&&!o.tailor?o.job:null;
 if(!masters||dbJob){
  const r=await loadFromDatabase(client||await operatorClient(o),{person:o.person,job:dbJob,bases:!masters});
  masters=masters||r.masters;entry=r.entry;
 }
 if(o.job&&o.tailor){
  const entries=await readJson(o.tailor);
  if(!Object.hasOwn(entries,o.job))throw new Error(`unknown job key ${o.job}`);
  entry=entries[o.job];
 }
 return {masters,entry};
}

// A content document checked against the bases: the headline follows the base's rule, every other item must trace.
function withBases(content,masters,base=null){
 if(content.header?.headline)content.header.headline=headlineFor(content.header.headline,ruleFor(masters,content.source?.base||base));
 return {content,sources:masterSources(masters)};
}

// The content model for the parsed arguments, plus the sources it must trace to (or null).
// options.client replaces the operator MCP session (tests).
export async function loadContent(o,{client=null}={}){
 if(o.input==='profile'){
  const profile=await readJson(o.profile),spec=await readJson(o.spec);
  const doc=tailorResume(profile,spec);
  assertFactCheck(doc,profile);
  return {content:contentFromTailoredDoc(doc),sources:null};
 }
 if(o.input==='content'){
  const content=await readJson(o.content);
  if(!o.masters&&!o.person)return {content,sources:null};
  return withBases(content,(await loadBases({...o,job:null},{client})).masters);
 }
 const {masters,entry}=await loadBases(o,{client});
 if(entry?.content){
  const content=structuredClone(entry.content);
  if(o.job)content.job={key:o.job};
  return withBases(content,masters,entry.base);
 }
 const content=contentFromMasters(masters,{base:o.base||null,entry});
 if(o.job)content.job={key:o.job};
 return {content,sources:null};
}

async function main(){
 let o;
 try{o=parseArgs(process.argv.slice(2));}
 catch(e){process.stderr.write(`${e.message}\n`);process.exitCode=2;return null;}
 if(o.command==='qa'){
  const r=await qaResumeFile({path:o.pdf,manifestPath:o.manifest||null});
  if(!r.ok)process.exitCode=1;
  return {status:r.ok?'ok':'qa_failed',...r};
 }
 const {content,sources}=await loadContent(o);
 if(o.command==='content')return normalizeContent(content);
 if(o.htmlOnly){
  await mkdir(o.out,{recursive:true});
  const html=join(o.out,o.name+'.html');
  await writeFile(html,renderTemplateHtml(content));
  return {status:'html_only',html};
 }
 const r=await buildResume({content,sources});
 const paths=await writeResumeFiles(r,{out:o.out,name:o.name});
 return {status:'ok',file_type:'pdf',...paths,pages:r.pages,renders:r.attempts.length,dropped:r.dropped,qa:{ok:r.qa.ok,fonts:r.qa.fonts},source:r.manifest.source};
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 main().then(r=>{if(r)console.log(JSON.stringify(r,null,1));},e=>{
  console.log(JSON.stringify({status:'error',error:e.name||'Error',message:String(e.message||e),...(e.issues?{issues:e.issues}:{})},null,1));
  process.exitCode=1;
 });
}
