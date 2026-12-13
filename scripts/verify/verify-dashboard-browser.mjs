import {webkit,chromium,devices} from 'playwright';
import {createServer} from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';

const sample=JSON.parse(readFileSync('examples/dashboard-demo.json','utf8'));
sample.generated_at=new Date().toISOString();
// 250 synthetic jobs across 10 server pages. Twelve are recommended, all on pages 2 and 3 and posted
// 90 days ago, so the default two-month window holds 238 jobs.
const recommendedIndexes=[60,61,62,63,64,65,80,81,82,83,84,85];
// The demo rows' needs-your-submit fields are stripped; job 0 and Recommended 2 carry one explicitly.
const plainJobs=sample.recent_jobs.map(({manual_submit_reason,manual_submit_at,...job})=>job);
const submitReason='Workday "account" <needed>';
const allJobs=Array.from({length:250},(_,i)=>{
  const r=recommendedIndexes.indexOf(i);
  return {...plainJobs[i%plainJobs.length],id:String(i),...(i===0||r===2?{manual_submit_reason:submitReason,manual_submit_at:new Date().toISOString()}:{}),posted_at:new Date(Date.now()-(r<0?0:90*86400000)).toISOString(),discovered_at:new Date(Date.now()-i*60000).toISOString(),
    ...(r<0?{status:'live'}:{status:'recommended',company:'Recommended '+r,fit_score:r===11?75:70+r,...(r===0?{salary_min:150000,salary_max:190000}:{})})};
});
sample.pagination={page:0,page_size:25,has_more:true};
let emptyMetrics=false;const posts=[];
// Approvals already made today (UTC) on the fake server; the RPC refuses a sixth with daily_approval_limit.
let approvedToday=0;
// Pipeline drill-down requests (#1370): every one must carry the device token and use the existing views.
const drillRequests=[];
// Application rows: the first has the resume and Application Answers links (#1370), the second the posting only, the third no links object.
const RESUME_URL='https://docs.google.com/document/d/1SyntheticResumeDocIdAbCdEf',ANSWERS_URL='https://docs.google.com/document/d/1SyntheticAnswersDocIdAbCd';
const stageApps=stage=>Array.from({length:3},(_,i)=>({id:stage+i,status:'applied',stage,applied_at:new Date(Date.now()-(i+2)*86400000).toISOString(),job:{id:'wj'+i,company:'Waiting Co '+i,title:'Engineer '+i,url:'https://example.com/waiting/'+i},
  ...(i===0?{links:{posting:'https://example.com/waiting/0',resume:RESUME_URL,answers:ANSWERS_URL,folder:null}}:i===1?{links:{posting:'https://example.com/waiting/1',resume:null,answers:null,folder:null}}:{})}));
const waitingApps=stageApps('waiting');
// Alumni networking (#1377): the first application carries the demo outreach rows (fictional contacts).
waitingApps[0].outreach=sample.applications[0].outreach;
const NOTE=sample.network.invite_queue[0].note_draft;
const STAGE_OF={waiting:'waiting',ghosted:'ghosted',reached_response:'response',response_active:'response',reached_interview:'interview',in_interview:'interview',rejected_direct:'rejected',rejected_after_response:'rejected',rejected_after_interview:'rejected',offer_hired:'offer'};
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/api/dashboard'){
    if(!req.headers.authorization){res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:'device_authorization_required'}));return;}
    const send=()=>{
      if(req.method==='POST'){let body='';req.on('data',c=>body+=c);req.on('end',()=>{const b=JSON.parse(body);posts.push(b);
        // Job tags: the person's own list changes on the fake server, after the built-in Remote tag.
        if(/^job_tag_(add|edit|remove)$/.test(b.action)){const own=sample.job_tags.filter(t=>!t.builtin),built=sample.job_tags.filter(t=>t.builtin),key=b.action==='job_tag_add'?b.label.toLowerCase().replace(/[^a-z0-9]+/g,'-'):b.key;
          const next=b.action==='job_tag_add'?[...own,{key,label:b.label,description:b.description}]:b.action==='job_tag_edit'?own.map(t=>t.key===key?{key,label:b.label,description:b.description}:t):own.filter(t=>t.key!==key);
          sample.job_tags=[...built,...next];res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,op:b.action.slice(8),key,version:2,job_tags:sample.job_tags}));return}
        if(b.action==='apply_approval'){const now=new Date().toISOString();if(b.decision==='approve'&&approvedToday>=5){res.writeHead(429,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:'daily_approval_limit',approved_today:approvedToday,daily_limit:5,message:'You can approve at most 5 jobs per day (UTC). Approve more tomorrow.'}));return}
          if(b.decision==='approve')approvedToday++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,already:false,decision:b.decision,job_id:b.job_id,apply_approved_at:b.decision==='approve'?now:null,apply_approved_by:b.decision==='approve'?'Test browser':null,apply_rejected_at:b.decision==='not_now'?now:null,approved_today:approvedToday,daily_limit:5}));return}
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({ok:true}))});return;}
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
      const page=Number(url.searchParams.get('page')||0),age=Number(url.searchParams.get('age'));
      // Mirrors the API: totals use the same filters as the rows.
      const jobs=(Number.isFinite(age)&&age>0?allJobs.filter(j=>Date.parse(j.posted_at)>=Date.now()-age*86400000):allJobs);
      const filter=url.searchParams.get('filter');
      if(filter==='needs_submit'||Object.hasOwn(STAGE_OF,filter||'')||(url.searchParams.get('view')==='jobs'&&url.searchParams.get('sort')==='date'&&url.searchParams.get('age')==='all'))drillRequests.push({view:url.searchParams.get('view'),filter,page,age:url.searchParams.get('age'),authorized:req.headers.authorization==='Bearer synthetic-test-token'});
      if(url.searchParams.get('view')==='applications'&&Object.hasOwn(STAGE_OF,filter||'')){const apps=stageApps(STAGE_OF[filter]);res.end(JSON.stringify({...sample,applications:apps,pagination:{page:0,page_size:25,total:apps.length,total_pages:1,has_more:false,filter}}));return;}
      if(url.searchParams.get('view')==='applications'){res.end(JSON.stringify({...sample,applications:waitingApps,pagination:{page:0,page_size:25,total:waitingApps.length,total_pages:1,has_more:false}}));return;}
      if(filter==='needs_submit'){const flagged=allJobs.filter(j=>j.manual_submit_reason);res.end(JSON.stringify({...sample,recent_jobs:flagged,pagination:{page:0,page_size:25,total:flagged.length,total_pages:1,has_more:false,filter:'needs_submit'}}));return;}
      // The Pipeline panel check can ask for a payload with no metrics and no stats.
      if(emptyMetrics&&url.searchParams.get('view')==='stats'){res.end(JSON.stringify({...sample,stats:null,pipeline_metrics:null,recent_jobs:[]}));return;}
      res.end(JSON.stringify({...sample,recent_jobs:jobs.slice(page*25,page*25+25),pagination:{...sample.pagination,page,total:jobs.length,total_pages:Math.ceil(jobs.length/25),has_more:(page+1)*25<jobs.length}}));
    };
    send();return;
  }
  const paths={'/':'dist/index.html'};
  const file=paths[url.pathname];if(!file){res.writeHead(404);res.end();return;}
  res.setHeader('content-type','text/html');res.end(readFileSync(file));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
// The fake API records a POST when its body has arrived, which can be after Playwright's click() resolves; wait for it
// (up to 10 s) before asserting what was posted.
const postsArrived=async(n=1)=>{const end=Date.now()+10000;while(posts.length<n&&Date.now()<end)await new Promise(r=>setTimeout(r,25))};
const label=(page,selector,text)=>page.waitForFunction(([s,t])=>document.querySelector(s)?.textContent===t,[selector,text]);
mkdirSync('browser-evidence',{recursive:true});
try{
  for(const [name,engine] of [['webkit',webkit],['chromium',chromium]]){
    const browser=await engine.launch();
    try{
      const context=await browser.newContext({...devices['iPhone 13'],defaultBrowserType:undefined});
      // The Don't-apply filter starts off so every fixture job renders; the filter is exercised below.
      await context.addInitScript(()=>{localStorage.setItem('applygo_device_token','synthetic-test-token');if(localStorage.getItem('applygo_hide_warned')===null)localStorage.setItem('applygo_hide_warned','0')});
      const page=await context.newPage(),errors=[];
      page.on('pageerror',e=>errors.push(e.message));page.on('crash',()=>errors.push('PAGE CRASH'));
      await page.goto(origin+'/#jobs');
      await page.locator('.card.job').first().waitFor();
      assert.equal(await page.locator('.card.job').count(),25);
      assert.equal(await page.getByRole('button',{name:'Test application',exact:true}).count(),0);
      assert.equal(await page.getByRole('button',{name:'Applied',exact:true}).count(),25);
      // Hide don't-apply jobs: checking the filter removes every warned card and is remembered.
      const warnedCards=await page.locator('.card.job:has(.apply-warning)').count();
      if(warnedCards){
       await page.locator('#hideWarned').check();
       await page.waitForFunction(()=>!document.querySelector('.card.job .apply-warning'));
       assert.equal(await page.evaluate(()=>localStorage.getItem('applygo_hide_warned')),'1');
       await page.locator('#hideWarned').uncheck();
       await page.waitForFunction(n=>document.querySelectorAll('.card.job').length===n,25);
      }
      // Needs-your-submit: one badge on the first card, the reason as tooltip and visible text, counted in the header.
      assert.equal(await page.locator('.submit-pill').count(),1);
      const submitCard=page.locator('.card.job').first();
      assert.equal(await submitCard.locator('.submit-pill').textContent(),'Needs your submit');
      assert.equal(await submitCard.locator('.submit-pill').getAttribute('title'),submitReason);
      assert.equal(await submitCard.locator('.submit-reason').textContent(),submitReason);
      assert.ok(await submitCard.locator('.submit-reason').isVisible());
      assert.equal(await page.locator('.submit-count').textContent(),'1 needs your submit');
      // Applied saves in one click (no confirmation) and posts the same person-scoped job_feedback action.
      posts.length=0;
      await page.getByRole('button',{name:'Applied',exact:true}).first().click();
      await page.locator('.card.job').first().waitFor();
      assert.equal(await page.locator('#feedbackModal').count(),0);
      await postsArrived(1);
      assert.deepEqual(posts.map(({action,feedback_type,reason})=>({action,feedback_type,reason})),[{action:'job_feedback',feedback_type:'applied',reason:''}]);
      assert.equal(posts[0].job_id,'0');
      for(let i=0;i<4;i++){
        await page.getByRole('button',{name:'Next',exact:true}).click();
        await label(page,'#pageSummary',`Page ${i+2} of 10 · Showing ${(i+1)*25+1}–${(i+2)*25} of 238 jobs`);
      }
      await page.screenshot({path:`browser-evidence/${name}-jobs.png`,fullPage:true});
      assert.deepEqual(errors,[]);
      console.log(`${name}: authenticated startup, extension and 5 pages of 25 synthetic jobs passed`);
      // Job tags: the built-in Remote filter, then "+ Add tag", whose dialog adds, edits and removes the person's
      // own tags (removal confirmed in the page), a toast after each save, and the 8-tag limit.
      {
        const storedTags=sample.job_tags;
        await page.goto(origin+'/#jobs');await page.locator('.tag-bar').waitFor();
        const chips=()=>page.locator('.tag-bar .tag-chip').allTextContents();
        assert.deepEqual(await chips(),['All','Remote','Agentic','Physical AI','Teaching','+ Add tag']);
        const dialog=page.getByRole('dialog');
        const openTags=async()=>{await page.getByRole('button',{name:'+ Add tag',exact:true}).click();await dialog.waitFor()};
        posts.length=0;
        await openTags();
        assert.equal(await dialog.locator('[data-tag-row="remote"] button').count(),0,'Remote cannot be edited or removed');
        await dialog.getByText('Your agent tags new and recommended jobs with it on its next review.').waitFor();
        await page.locator('#tagLabel').fill('Mentoring');
        await page.locator('#tagDescription').fill('Jobs where teaching or training others is a core part of the role');
        await page.screenshot({path:`browser-evidence/${name}-add-tag.png`});
        await dialog.getByRole('button',{name:'Add tag',exact:true}).click();
        await postsArrived(1);
        assert.deepEqual(posts[0],{action:'job_tag_add',label:'Mentoring',description:'Jobs where teaching or training others is a core part of the role',person_id:sample.selected_person_id});
        await page.locator('#toast').getByText(/Tag “Mentoring” saved\. Your agent applies it to new and recommended jobs on its next scheduled run\. You can edit or remove your tags anytime/).waitFor();
        assert.equal(await dialog.count(),0);
        assert.deepEqual(await chips(),['All','Remote','Agentic','Physical AI','Teaching','Mentoring','+ Add tag']);
        await page.screenshot({path:`browser-evidence/${name}-tag-saved.png`});
        await openTags();
        await dialog.locator('[data-tag-edit="mentoring"]').click();
        assert.equal(await page.locator('#tagLabel').inputValue(),'Mentoring');
        await page.locator('#tagLabel').fill('Coaching');
        await dialog.getByRole('button',{name:'Save changes',exact:true}).click();
        await postsArrived(2);
        assert.deepEqual(posts[1],{action:'job_tag_edit',key:'mentoring',label:'Coaching',description:'Jobs where teaching or training others is a core part of the role',person_id:sample.selected_person_id});
        await page.locator('#toast').getByText(/Tag “Coaching” updated\./).waitFor();
        await openTags();
        await dialog.locator('[data-tag-remove="mentoring"]').click();
        await dialog.getByText('Remove the tag Coaching?',{exact:false}).waitFor();
        await dialog.getByRole('button',{name:'Keep it',exact:true}).click();
        await dialog.getByRole('heading',{name:'Add a tag'}).waitFor();
        assert.equal(posts.length,2,'Keep it sends nothing');
        await dialog.locator('[data-tag-remove="mentoring"]').click();
        await dialog.getByRole('button',{name:'Yes, remove',exact:true}).click();
        await postsArrived(3);
        assert.deepEqual(posts[2],{action:'job_tag_remove',key:'mentoring',person_id:sample.selected_person_id});
        await page.locator('#toast').getByText(/Tag “Coaching” removed\./).waitFor();
        assert.deepEqual(await chips(),['All','Remote','Agentic','Physical AI','Teaching','+ Add tag']);
        sample.job_tags=[storedTags[0],...Array.from({length:8},(_,i)=>({key:'t'+i,label:'Tag '+i,description:'Synthetic tag '+i}))];
        await page.reload();await page.locator('.tag-bar').waitFor();await openTags();
        await dialog.getByText('You have 8 tags, the most allowed. Remove one to add another.').waitFor();
        assert.equal(await page.locator('#tagLabel').isDisabled(),true);
        assert.equal(await dialog.getByRole('button',{name:'Add tag',exact:true}).isDisabled(),true);
        await dialog.getByRole('button',{name:'Close',exact:true}).click();
        sample.job_tags=storedTags;posts.length=0;
        assert.deepEqual(errors,[]);
        console.log(`${name}: built-in Remote filter and the + Add tag dialog (add, edit, remove, limit) passed`);
      }
      // Pipeline panel (#1341): the dashboard at a desktop viewport and a phone-sized one, with demo and empty data.
      const wide=await browser.newContext({viewport:{width:1280,height:900}});
      await wide.addInitScript(()=>localStorage.setItem('applygo_device_token','synthetic-test-token'));
      const narrow=await browser.newContext({...devices['iPhone 13'],defaultBrowserType:undefined});
      await narrow.addInitScript(()=>localStorage.setItem('applygo_device_token','synthetic-test-token'));
      try{
        const fits=p=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
        for(const empty of [false,true]){
          emptyMetrics=empty;
          for(const [layout,context] of [['desktop',wide],['desktop-narrow',narrow]]){
            const desk=await context.newPage(),deskErrors=[];desk.on('pageerror',e=>deskErrors.push(e.message));
            await desk.goto(origin+'/#jobs');await desk.locator('.card.job').first().waitFor();
            await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="stats"]').click();
            const panel=desk.locator('#pipelinePanel');await panel.waitFor();
            assert.equal(await panel.locator('h2').textContent(),'Pipeline');
            assert.equal(await panel.locator('tr[data-provider]').count(),6);assert.equal(await panel.locator('tr[data-reason]').count(),5);
            const tile=label=>panel.locator('.metric').filter({hasText:label}).locator('.metric-value').textContent();
            if(empty){
              assert.equal(await tile('Submitted today'),'0');assert.equal(await tile('Needs your submit'),'0');
              await panel.getByText('No search run yet.',{exact:true}).waitFor();await panel.getByText('Pipeline metrics are not available yet.',{exact:true}).waitFor();
              await desk.getByText('Pipeline stats are temporarily unavailable.').waitFor();
            }else{
              assert.equal(await tile('Submitted today'),'4');assert.equal(await tile('Needs your submit'),'6');assert.equal(await tile('Responses · 7d'),'2');assert.equal(await tile('Rejections · 7d'),'3');
              assert.deepEqual(await panel.locator('tr[data-provider="greenhouse"] td').allTextContents(),['Greenhouse','2','8']);
              assert.deepEqual(await panel.locator('tr[data-reason="captcha"] td').allTextContents(),['CAPTCHA','3']);
              assert.equal(await panel.locator('.pm-duration').textContent(),'48m');
              await panel.getByText('240 sources · 1,180 candidates · 7 recommended').waitFor();
              assert.ok(await desk.locator('#pipelinePanel + .stats-head, #pipelinePanel ~ .stats-head').count()>=1,'the Sankey follows the panel');
              // #1370: Still open, Needs your submit and Waiting open the jobs or applications they count.
              drillRequests.length=0;
              const list=desk.locator('#feedbackModal');
              await desk.locator('.node-waiting').getByText('After 30 days an application moves to Ghosted.',{exact:false}).waitFor();
              await desk.locator('[data-drill="still_open"]').click();
              await label(desk,'#drillSummary','Showing 1–25 of 250 jobs');
              assert.equal(await list.locator('h3').textContent(),'Still open');assert.equal(await list.locator('[data-drill-row]').count(),25);
              assert.equal(await list.locator('[data-drill-row] a').first().getAttribute('href'),'https://example.com/sample-jobs/1');
              await list.locator('[data-drill-row]').first().getByText(/^Posted /).waitFor();
              await list.getByRole('button',{name:'Next',exact:true}).click();
              await label(desk,'#drillSummary','Showing 26–50 of 250 jobs');
              await desk.screenshot({path:`browser-evidence/${name}-${layout}-pipeline-still-open.png`});
              await list.getByRole('button',{name:'Close',exact:true}).click();await list.waitFor({state:'detached'});
              await panel.locator('[data-drill="needs_submit"]').click();
              await label(desk,'#drillSummary','Showing 1–2 of 2 jobs');
              assert.equal(await list.locator('[data-drill-row]').count(),2);
              await list.getByRole('button',{name:'Close',exact:true}).click();
              // Keyboard: Enter on the focused Waiting node opens the applications list with applied dates.
              await desk.locator('[data-drill="waiting"]').focus();await desk.keyboard.press('Enter');
              await label(desk,'#drillSummary','Showing 1–3 of 3 applications');
              await list.getByText('Waiting Co 0 — Engineer 0').waitFor();await list.locator('[data-drill-row]').first().getByText(/^Applied /).waitFor();
              await list.getByText('After 30 days an application moves to Ghosted.',{exact:false}).waitFor();
              // Application rows link the posting, the resume used and the Application Answers doc; rows without artifacts show the posting only.
              const rows=list.locator('[data-drill-row]');
              assert.equal(await rows.nth(0).locator('a[data-link="resume"]').getAttribute('href'),RESUME_URL);
              assert.equal(await rows.nth(0).locator('a[data-link="answers"]').getAttribute('href'),ANSWERS_URL);
              assert.equal(await rows.nth(0).getByRole('link',{name:'Resume used ↗'}).count(),1);
              for(const i of [1,2]){assert.equal(await rows.nth(i).locator('a[data-link]').count(),1);assert.equal(await rows.nth(i).locator('a[data-link="posting"]').getAttribute('href'),'https://example.com/waiting/'+i)}
              await rows.nth(0).getByText(/· Waiting$/).waitFor();
              assert.ok(await fits(desk),`${layout} drill-down list has no horizontal scroll`);
              await list.getByRole('button',{name:'Close',exact:true}).click();
              // Lifecycle tiles open the applications in that stage.
              for(const [kind,title,stage] of [['reached_response','Reached response','Response active'],['response_active','Response active','Response active'],['reached_interview','Reached interview','In interview'],['in_interview','In interview','In interview'],['rejected_after_response','Rejected after response','Rejected'],['rejected_after_interview','Rejected after interview','Rejected'],['offer_hired','Offer / hired','Offer / hired']]){
                await desk.locator(`.sankey-node[data-drill="${kind}"]`).click();
                await label(desk,'#drillSummary','Showing 1–3 of 3 applications');
                assert.equal(await list.locator('h3').textContent(),title);
                await list.locator('[data-drill-row]').first().getByText(new RegExp(`· ${stage.replace('/','\\/')}$`)).waitFor();
                assert.equal(await list.locator('[data-drill-row]').first().locator('a[data-link="answers"]').getAttribute('href'),ANSWERS_URL);
                if(kind==='reached_interview')await desk.screenshot({path:`browser-evidence/${name}-${layout}-pipeline-reached-interview.png`});
                await list.getByRole('button',{name:'Close',exact:true}).click();await list.waitFor({state:'detached'});
              }
              assert.deepEqual(drillRequests.map(r=>[r.view,r.filter,r.page,r.age,r.authorized]),[['jobs',null,0,'all',true],['jobs',null,1,'all',true],['jobs','needs_submit',0,'all',true],['applications','waiting',0,'all',true],
                ...['reached_response','response_active','reached_interview','in_interview','rejected_after_response','rejected_after_interview','offer_hired'].map(f=>['applications',f,0,'all',true])]);
              // The Applications page shows the current stage and the same links.
              await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="applications"]').click();
              await desk.getByText('Waiting Co 0 — Engineer 0').waitFor();
              const appRows=desk.locator('.rows .row');
              assert.equal(await appRows.nth(0).locator('a[data-link="resume"]').getAttribute('href'),RESUME_URL);assert.equal(await appRows.nth(0).locator('a[data-link="answers"]').getAttribute('href'),ANSWERS_URL);
              await appRows.nth(0).getByText(/Current stage: Waiting/).waitFor();assert.equal(await appRows.nth(1).locator('a[data-link]').count(),1);
              await desk.screenshot({path:`browser-evidence/${name}-${layout}-applications-links.png`,fullPage:true});
              await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="stats"]').click();await panel.waitFor();
            }
            assert.ok(await panel.isVisible());assert.ok(await fits(desk),`${layout} has no horizontal scroll`);
            await desk.screenshot({path:`browser-evidence/${name}-${layout}-pipeline${empty?'-empty':''}.png`,fullPage:true});
            assert.deepEqual(deskErrors,[]);await desk.close();
          }
        }
      }finally{emptyMetrics=false;await wide.close();await narrow.close();}
      console.log(`${name}: Pipeline panel at desktop and phone widths, with demo and empty data, passed`);
      // Alumni networking (#1377): job card badge, application outreach, the Networking view, copy and the mark actions.
      const clipboardStub=()=>{localStorage.setItem('applygo_device_token','synthetic-test-token');window.__copied=[];window.__exec=[];
        try{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.__copied.push(t)}}})}catch{}};
      // The second copy runs without the Clipboard API, so the textarea fallback must be used.
      const dropClipboard=p=>p.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined});document.execCommand=c=>{window.__exec.push(c);return true}});
      const netWide=await browser.newContext({viewport:{width:1280,height:900}}),netPhone=await browser.newContext({...devices['iPhone 13'],defaultBrowserType:undefined});
      await netWide.addInitScript(clipboardStub);await netPhone.addInitScript(clipboardStub);
      const fits=p=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
      const netPosts=()=>posts.filter(p=>String(p.action).startsWith('network_'));
      const [d1,d2]=sample.network.invite_queue.map(c=>c.contact_id),[e1]=sample.network.invited.map(c=>c.contact_id),headsUp=sample.applications[0].outreach[0];
      try{
        for(const [layout,context] of [['desktop',netWide],['desktop-narrow',netPhone]]){
          const desk=await context.newPage(),deskErrors=[];desk.on('pageerror',e=>deskErrors.push(e.message));posts.length=0;
          await desk.goto(origin+'/#jobs');await desk.locator('.card.job').first().waitFor();
          const card=desk.locator('.card.job').first(),people=card.locator('details.people');
          assert.equal(await people.locator('.people-label').textContent(),'People you know');
          assert.equal(await people.locator('.people-count').textContent(),'2 connected · 3 pending');
          assert.ok(!(await people.locator('.people-list').isVisible()),'contacts start collapsed');
          await people.locator('summary').click();
          assert.equal(await people.locator('.people-list li').count(),5);
          assert.equal(await people.locator('.people-list a.net-name').first().getAttribute('href'),'https://example.com/sample-profiles/avery-sample');
          assert.equal(await people.locator('.people-list a.net-name').first().getAttribute('target'),'_blank');
          assert.deepEqual(await people.locator('.net-chip').allTextContents(),['Messaged','Connected','Invited','Invited','Invited']);
          assert.equal(await desk.locator('.card.job').nth(1).locator('details.people').count(),0,'jobs without contacts show no badge');
          assert.ok(await fits(desk),`${layout} job badge has no horizontal scroll`);
          await card.screenshot({path:`browser-evidence/${name}-${layout}-network-job-badge.png`});
          // Applications: outreach rows with the next step; only connected contacts offer the heads-up mark.
          await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="applications"]').click();
          const outreach=desk.locator('[data-outreach-app="waiting0"]');await outreach.waitFor();
          assert.equal(await outreach.locator('.outreach-row').count(),3);
          assert.deepEqual(await outreach.locator('.next-step').allTextContents(),['Send applied heads-up','Wait for connection','Send connection invite now']);
          assert.equal(await outreach.getByRole('button',{name:'Mark heads-up sent'}).count(),1);
          await outreach.screenshot({path:`browser-evidence/${name}-${layout}-network-outreach.png`});
          await outreach.getByRole('button',{name:'Mark heads-up sent'}).click();
          await desk.waitForFunction(()=>document.querySelectorAll('[data-outreach-app="waiting0"] .outreach-row').length===2);
          assert.deepEqual(netPosts(),[{action:'network_mark_heads_up',person_id:'demo',contact_id:headsUp.contact_id,application_id:'waiting0',job_id:headsUp.job_id}]);
          // Networking view: counts, today's queue with copy, invited contacts and companies to search.
          await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="networking"]').click();
          const queue=desk.locator('#inviteQueue');await queue.waitFor();
          const count=k=>desk.locator(`#netCounts [data-net-count="${k}"] .metric-value`).textContent();
          assert.deepEqual([await count('queued'),await count('invited'),await count('accepted'),await count('heads_up_due')],['18','6','3','2']);
          assert.equal(await queue.locator('[data-invite-row]').count(),3);
          assert.equal(await queue.locator('[data-note]').first().textContent(),NOTE);
          assert.equal(await queue.locator('[data-invite-row]').nth(2).getByRole('button',{name:'Copy note'}).count(),0,'no copy button without a draft');
          assert.equal(await desk.locator('#companiesToSearch [data-search-company]').count(),4);
          await queue.getByRole('button',{name:'Copy note'}).first().click();
          await queue.getByRole('button',{name:'Copied'}).waitFor();
          assert.deepEqual(await desk.evaluate(()=>window.__copied),[NOTE]);
          await dropClipboard(desk);
          await queue.locator(`[data-copy-note="${d2}"]`).click();
          await queue.locator(`[data-copy-note="${d2}"]`).getByText('Copied').waitFor();
          assert.deepEqual(await desk.evaluate(()=>window.__exec),['copy']);
          await desk.screenshot({path:`browser-evidence/${name}-${layout}-networking.png`,fullPage:true});
          posts.length=0;
          await queue.locator(`[data-invite-row="${d1}"]`).getByRole('button',{name:'Mark invited'}).click();
          await queue.locator(`[data-invite-row="${d1}"]`).waitFor({state:'detached'});
          assert.deepEqual([await count('queued'),await count('invited')],['17','7']);
          assert.equal(await desk.locator(`#invitedList [data-invited-row="${d1}"]`).count(),1,'the invited contact moves to the waiting list');
          await desk.locator(`#invitedList [data-invited-row="${e1}"]`).getByRole('button',{name:'Mark accepted'}).click();
          await desk.locator(`#invitedList [data-invited-row="${e1}"]`).waitFor({state:'detached'});
          assert.deepEqual([await count('invited'),await count('accepted')],['6','4']);
          assert.deepEqual(netPosts(),[{action:'network_mark_invited',person_id:'demo',contact_id:d1},{action:'network_mark_accepted',person_id:'demo',contact_id:e1}]);
          assert.ok(await fits(desk),`${layout} Networking view has no horizontal scroll`);
          assert.deepEqual(deskErrors,[]);await desk.close();
        }
      }finally{await netWide.close();await netPhone.close();}
      console.log(`${name}: networking badge, application outreach, Networking view, copy and mark actions at desktop and phone widths passed`);

      // Today (the default view), Approve to apply with the server's daily limit, Pass reason chips, the More menu,
      // the paused provider table and the Content-Security-Policy.
      {
        const wide=await browser.newContext({viewport:{width:1280,height:900}});
        await wide.addInitScript(()=>localStorage.setItem('applygo_device_token','synthetic-test-token'));
        const desk=await wide.newPage(),deskErrors=[],csp=[];
        desk.on('pageerror',e=>deskErrors.push(e.message));desk.on('console',m=>{if(/Content Security Policy/i.test(m.text()))csp.push(m.text())});
        try{
          const fits=p=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
          posts.length=0;approvedToday=sample.today.approvals.approved_today;
          await desk.goto(origin);await desk.locator('#todayApprovals').waitFor();
          assert.equal(await desk.evaluate(()=>location.hash),'#today');
          assert.equal(await desk.locator('#menuBtn').textContent(),'☰Today⌄');
          assert.deepEqual(await desk.locator('#page .today-sec, #page .today-status').evaluateAll(n=>n.map(x=>x.id)),['todayReplies','todayApprovals','todaySubmit','todayNetwork','todayStatus']);
          assert.equal(await desk.locator('#todayReplies [data-reply]').count(),2);
          await desk.locator('#todayReplies').getByText('Interview requested',{exact:false}).waitFor();
          const cards=desk.locator('#todayApprovals [data-today-job]');
          assert.equal(await cards.count(),4);
          assert.equal(await desk.locator('#todayApprovals .new-pill').count(),2);
          assert.equal(await desk.locator('#approveQuota').textContent(),'Approved today 1/5');
          await desk.locator('#todayWarned').getByText('1 recommended job is held back: a reason not to apply',{exact:false}).waitFor();
          assert.equal(await desk.locator('#todayApprovals [data-today-job] .apply-warning').count(),0,'warned jobs are not awaiting approval');
          assert.equal(await desk.locator('#todaySubmit [data-today-job]').count(),2);
          assert.equal(await desk.locator('#todaySubmit .approve-pill').count(),2,'manual-submit jobs show their approval');
          await desk.locator('#todayNetSummary').getByText('2 follow-ups due · 18 contacts queued (3 due today)').waitFor();
          await desk.locator('#todayStatus').getByText('Applying paused',{exact:false}).waitFor();
          assert.ok(await fits(desk),'Today has no horizontal scroll');
          await desk.screenshot({path:`browser-evidence/${name}-today.png`,fullPage:true});
          // Approve: the card leaves the queue, the quota follows the server, and the write is person-scoped.
          const firstId=await cards.first().getAttribute('data-today-job');
          await cards.first().getByRole('button',{name:'Approve to apply',exact:true}).click();
          await desk.locator(`#todayApprovals [data-today-job="${firstId}"]`).waitFor({state:'detached'});
          assert.equal(await desk.locator('#approveQuota').textContent(),'Approved today 2/5');
          await desk.locator('#todayApproved').getByText('Northstar Robotics — Applied AI Engineer',{exact:false}).waitFor();
          assert.deepEqual(posts.filter(p=>p.action==='apply_approval'),[{action:'apply_approval',person_id:'demo',job_id:firstId,decision:'approve'}]);
          // Not now is recorded the same way.
          const nextId=await cards.first().getAttribute('data-today-job');
          await cards.first().getByRole('button',{name:'Not now',exact:true}).click();
          await desk.locator(`#todayApprovals [data-today-job="${nextId}"]`).waitFor({state:'detached'});
          assert.deepEqual(posts.filter(p=>p.action==='apply_approval').at(-1),{action:'apply_approval',person_id:'demo',job_id:nextId,decision:'not_now'});
          // The sixth approval of the day is refused with a clear message and the card stays.
          approvedToday=5;
          await cards.first().getByRole('button',{name:'Approve to apply',exact:true}).click();
          await cards.first().locator('.approve-error').getByText('Daily limit reached: at most 5 approvals per day (UTC).').waitFor();
          assert.equal(await cards.count(),2);
          // Pass with a one-tap reason chip and a note.
          posts.length=0;
          await cards.first().getByRole('button',{name:'Pass',exact:true}).click();
          const dialog=desk.locator('#feedbackModal');await dialog.waitFor();
          assert.equal(await dialog.locator('[data-reason]').count(),8);
          await dialog.getByRole('button',{name:'Too senior',exact:true}).click();
          assert.equal(await dialog.getByRole('button',{name:'Too senior',exact:true}).getAttribute('aria-pressed'),'true');
          await dialog.locator('#feedbackNote').fill('Staff level');
          await desk.screenshot({path:`browser-evidence/${name}-pass-reasons.png`});
          await dialog.getByRole('button',{name:'Pass',exact:true}).click();await dialog.waitFor({state:'detached'});
          assert.deepEqual(posts.map(({action,feedback_type,reason_code,note,reason})=>({action,feedback_type,reason_code,note,reason})),[{action:'job_feedback',feedback_type:'pass',reason_code:'too_senior',note:'Staff level',reason:'Too senior: Staff level'}]);
          // Invalid offers the closed/duplicate reasons first.
          await desk.locator('#todayApprovals [data-today-job]').first().getByRole('button',{name:'Invalid',exact:true}).click();
          assert.deepEqual((await dialog.locator('[data-reason]').allTextContents()).slice(0,2),['Stale / closed','Already applied / duplicate']);
          await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
          // More holds the ops views, which still load.
          await desk.locator('#menuBtn').click();
          assert.ok(!(await desk.locator('.menu-item[data-view="sourcing"]').isVisible()),'ops views start folded under More');
          await desk.locator('.menu-more summary').click();await desk.locator('.menu-item[data-view="sourcing"]').click();
          await desk.getByText('7-day search funnel').waitFor();assert.equal(await desk.evaluate(()=>location.hash),'#sourcing');
          await desk.locator('#menuBtn').click();assert.ok(await desk.locator('.menu-more').evaluate(d=>d.open),'More is open while one of its views is shown');
          await desk.locator('.menu-item[data-view="system"]').click();await desk.getByText('Latest optimizer').waitFor();
          // Jobs: recommended cards carry the approval controls; Pipeline folds Submitted by provider while applying is paused.
          await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="jobs"]').click();await desk.locator('.card.job').first().waitFor();
          assert.equal(await desk.locator('.card.job [data-approve-job]').count(),0,'jobs that are not recommended carry no approval controls');
          await desk.locator('#menuBtn').click();await desk.locator('.menu-item[data-view="stats"]').click();await desk.locator('#pipelinePanel').waitFor();
          assert.equal(await desk.locator('#pmProviders').evaluate(d=>d.tagName==='DETAILS'&&!d.open),true);
          await desk.locator('#pmProviders').getByText('Applying paused').waitFor();
          assert.deepEqual(csp,[],'the built page runs under its Content-Security-Policy');
          assert.deepEqual(deskErrors,[]);
          console.log(`${name}: Today view, approvals with the daily limit, reason chips, More menu, paused providers and CSP passed`);
        }finally{await wide.close();approvedToday=0}
      }
    }finally{await browser.close();}
  }
}finally{server.close();}
