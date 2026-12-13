// Local fixture server and helpers for apply browser tests. No live employer site is ever contacted.
import http from 'node:http';
import {readFile,mkdtemp,writeFile} from 'node:fs/promises';
import {join,dirname,extname,normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

export const FIXTURES=join(dirname(fileURLToPath(import.meta.url)),'fixtures');
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript','.json':'application/json'};
// Stand-in for third-party CAPTCHA frames; the engine only inspects frame URLs and sizes.
const FRAME='<!doctype html><html><body style="margin:0"><div style="width:100%;height:480px;background:#eee">fixture verification frame</div></body></html>';

export async function startFixtureServer(){
 const records=new Map();
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='POST'&&url.pathname.startsWith('/record/')){
   let body='';for await(const c of req)body+=c;
   const name=url.pathname.slice(8);records.set(name,[...(records.get(name)||[]),JSON.parse(body||'{}')]);
   res.writeHead(204);return res.end();
  }
  if(/^\/(recaptcha|hcaptcha\.com|turnstile)\//.test(url.pathname)){res.writeHead(200,{'content-type':'text/html'});return res.end(FRAME);}
  const rel=normalize(url.pathname).replace(/^(\.\.[/\\])+/,'').replace(/^\/+/,'')||'index.html';
  try{const body=await readFile(join(FIXTURES,rel));res.writeHead(200,{'content-type':TYPES[extname(rel)]||'application/octet-stream'});res.end(body);}
  catch{res.writeHead(404);res.end('not found');}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${server.address().port}`;
 return {base,records,close:()=>new Promise(r=>server.close(r))};
}

export async function fixtureAnswers(){return JSON.parse(await readFile(join(FIXTURES,'answers.fixture.json'),'utf8'));}

export async function tempDir(){return mkdtemp(join(tmpdir(),'applygo-apply-'));}

export async function fictionalResume(dir){
 const p=join(dir,'resume-fixture.pdf');
 await writeFile(p,'%PDF-1.4\n% fictional fixture resume, no personal data\n%%EOF\n');
 return p;
}

export function captureLogger(createLogger){
 const lines=[];
 const logger=createLogger({sink:l=>lines.push(l)});
 return {logger,lines,text:()=>lines.join('\n')};
}

export async function loadPlaywright(){
 try{return await import('playwright');}catch{return null;}
}
