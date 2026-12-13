#!/usr/bin/env node
// Rebuild the documentation screenshots from the sample-data dashboard.
//
//   npm run build:demo
//   node scripts/docs/screenshots.mjs
//
// It serves .demo/ (built from examples/dashboard-demo.json: fictional people, companies and jobs,
// with writes and network access disabled) on a local port, opens it in Playwright Chromium at
// deviceScaleFactor 2 and saves the Jobs and Pipeline views as JPEGs under docs/assets/.
// Inspect both images before committing them.
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';

const ROOT=join(dirname(fileURLToPath(import.meta.url)),'..','..');
const DEMO=join(ROOT,'.demo','index.html');
const SHOTS=[
  {view:'jobs',file:'docs/assets/job-matches.jpg',heading:'Jobs'},
  {view:'stats',file:'docs/assets/application-pipeline.jpg',heading:'Application pipeline',scroll:true},
];

async function loadPlaywright(){
  try{return await import('playwright')}
  catch{throw new Error('Playwright is not installed. Run `npx playwright install chromium` with the playwright package available, then retry.')}
}

async function main(){
  if(!existsSync(DEMO))throw new Error('No .demo/index.html. Run `npm run build:demo` first.');
  const html=readFileSync(DEMO);
  // Only the demo page is served; the demo makes no other requests.
  const server=createServer((req,res)=>{
    if(new URL(req.url,'http://localhost').pathname!=='/'){res.writeHead(404);res.end();return}
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end(html);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const {chromium}=await loadPlaywright();
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900},deviceScaleFactor:2,colorScheme:'dark'});
    const outside=[];
    page.on('request',r=>{if(!r.url().startsWith(url)&&!r.url().startsWith('data:'))outside.push(r.url())});
    await page.goto(url,{waitUntil:'networkidle'});
    await page.getByText('SAMPLE DATA',{exact:false}).first().waitFor();
    for(const shot of SHOTS){
      // The view buttons sit in a collapsed menu; clicking the element directly switches the view.
      await page.evaluate(v=>document.querySelector(`[data-view="${v}"]`).click(),shot.view);
      await page.getByRole('heading',{name:shot.heading,exact:true}).first().waitFor();
      await page.mouse.move(0,0);
      // The pipeline funnel sits below the summary cards, so that shot starts at its heading.
      if(shot.scroll)await page.getByRole('heading',{name:shot.heading,exact:true}).first().evaluate(h=>window.scrollTo(0,h.getBoundingClientRect().top+window.scrollY-24));
      else await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:join(ROOT,shot.file),type:'jpeg',quality:85});
      console.log(`Saved ${shot.file}`);
    }
    if(outside.length)throw new Error(`The demo page requested other hosts: ${[...new Set(outside)].join(', ')}`);
  }finally{
    await browser.close();server.close();
  }
}

main().catch(e=>{console.error(e.message||e);process.exit(1)});
