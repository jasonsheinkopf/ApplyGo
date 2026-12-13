import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { Script } from 'node:vm';

// Use the complete production renderer, but remove every network/auth/write path.
// Output is deliberately outside dist and never deployed by npm run build.
const fixture=JSON.parse(readFileSync('examples/dashboard-demo.json','utf8'));
if(fixture.demo!==true)throw Error('Only explicitly marked demo fixtures are allowed');
const s=fixture.stats;
if(s.rated_total!==s.recommended_open+s.passed+s.invalid+s.applied_from_rated || s.applied!==s.applied_from_rated+s.historical_applications || s.applied!==s.waiting+s.response+s.rejected+s.ghosted)throw Error('Demo pipeline does not conserve counts');
// The production page's CSP meta allows only the production script's hash; the demo sets its own policy below.
let html=readFileSync('dist/index.html','utf8').replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/,'');
const begin=html.indexOf("const API='/api/dashboard'");
const end=html.indexOf('const app=',begin);
if(begin<0||end<0)throw Error('Production state anchors missing');
html=html.slice(0,begin)+"const API=''; let token='',person='demo',data=null,view='today',jobAge='all',jobSort='fit',pageIndex=0,hideWarned=true; let companyQuery='',companySourceFilter='all',sourceQuery='',sourceFilter='all',nearMissCount=null;\n"+html.slice(end);
// Stored resume PDFs and the Don't-apply filter preference are live paths; the demo keeps the filter in memory only.
const resumeStart=html.indexOf('async function openStoredResume('),resumeEnd=html.indexOf('\n',resumeStart);
if(resumeStart<0)throw Error('Resume link anchor missing');
html=html.slice(0,resumeStart)+'function openStoredResume(){}'+html.slice(resumeEnd);
const hidePref="try{localStorage.setItem('applygo_hide_warned',hideWarned?'1':'0')}catch{}";
if(!html.includes(hidePref))throw Error('Hide filter anchor missing');
html=html.replaceAll(hidePref,'');
// The remembered job-tag filter (jobTagChoice/setJobTags in web/index.html) lives in memory in the demo.
const tagGet="function jobTagChoice(){try{const v=localStorage.getItem('applygo_job_tags');return v!=null?v:(localStorage.getItem('applygo_job_tag')||'')}catch{return ''}}",tagSet="function setJobTags(keys){try{localStorage.setItem('applygo_job_tags',keys.join(','));localStorage.removeItem('applygo_job_tag')}catch{}}";
if(!html.includes(tagGet)||!html.includes(tagSet))throw Error('Job tag filter anchors missing');
html=html.replace(tagGet,"let demoJobTags='';function jobTagChoice(){return demoJobTags}").replace(tagSet,"function setJobTags(keys){demoJobTags=keys.join(',')}");
html=html.replaceAll('view=b.dataset.view;pageIndex=0;load(person)','view=b.dataset.view;pageIndex=0;renderShell()');
const serialize=x=>JSON.stringify(x).replaceAll('<','\\u003c');
const authStart=html.indexOf('function unpaired('), shellStart=html.indexOf('function renderShell()',authStart);
// The menu's tab counter sits in the replaced auth/load block; the demo keeps it.
const tabStart=html.indexOf('function tabCount(',authStart),tabFn=tabStart>=0&&tabStart<shellStart?html.slice(tabStart,html.indexOf('\n',tabStart)):'';
// The tag filter (tagBar in web/index.html) narrows the sample job lists to jobs with every checked tag, as the API would.
html=html.slice(0,authStart)+`function auth(){} function demoTagged(f){const asked=jobTagChoice().split(','),ks=(f.job_tags||[]).map(t=>t.key).filter(k=>asked.includes(k)),keep=r=>ks.every(k=>(r.tags||[]).includes(k)),each=a=>Array.isArray(a)?a.filter(keep):a,t=f.today;return {...f,tag_filter:ks.join(',')||null,tag_filters:ks,recent_jobs:each(f.recent_jobs),near_misses:each(f.near_misses),today:t&&{...t,approvals:t.approvals&&{...t.approvals,rows:each(t.approvals.rows),approved:each(t.approvals.approved)},manual_submit:t.manual_submit&&{...t.manual_submit,rows:each(t.manual_submit.rows)}}}} let demoTagList=null; async function load(){const f=${serialize(fixture)};if(demoTagList)f.job_tags=demoTagList;data=demoTagged(f);person='demo';renderShell()}\n${tabFn}\n`+html.slice(shellStart);
// Remove feedback handlers and other data-mutating paths from the static demo.
const feedbackStart=html.indexOf('function openPass('), pageStart=html.indexOf('function renderPage()',feedbackStart);
if(feedbackStart<0||pageStart<0)throw Error('Feedback anchors missing');
// Pipeline drill-downs show the fixture's own rows, labelled as illustrative, instead of calling the API.
const demoDrill="function openDrill(kind){if(!Object.hasOwn(DRILLS,kind))return;const rows=DRILLS[kind].view==='applications'?(data.applications||[]).filter(a=>!a.stage||a.stage===({response_active:'response',in_interview:'interview',offer_hired:'offer'}[kind]||kind)):(data.recent_jobs||[]).filter(j=>kind!=='needs_submit'||String(j.manual_submit_reason??'').trim());modal(drillHtml(kind,rows,{total:rows.length,has_more:false},0,'Illustrative sample rows; the sample counts are fixed.'));bindDrill(kind,0)}";
// Networking marks (#1377) change only the in-page sample state.
const demoNetwork="function networkAction(b){applyNetworkResult({action:b.dataset.netAction,contact_id:b.dataset.contact,application_id:b.dataset.application},{ok:true});renderPage()} ";
// The Add tag dialog's changes (job_tag_add / job_tag_edit / job_tag_remove) stay in this page: the built-in Remote
// tag first, then the sample's own tags, at most 8.
const demoJobTag="async function postJobTag(b){const all=data.job_tags||[],built=all.filter(t=>t.builtin);let own=all.filter(t=>!t.builtin),key=b.key;if(b.action==='job_tag_add'){if(own.length>=JOB_TAG_MAX)throw Error('You have '+JOB_TAG_MAX+' tags, the most allowed. Remove one to add another.');key=b.label.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,32)||'tag';if(own.some(t=>t.key===key))throw Error('You already have a tag with that name.');own=[...own,{key,label:b.label,description:b.description}]}else if(b.action==='job_tag_edit')own=own.map(t=>t.key===b.key?{...t,label:b.label,description:b.description}:t);else own=own.filter(t=>t.key!==b.key);demoTagList=[...built,...own];return {ok:true,op:b.action.slice(8),key,job_tags:demoTagList}} ";
// Approve to apply / Not now (migration 015) likewise change only the in-page sample state.
const demoApprove="function approveJob(b){const d=b.dataset.decision,now=new Date().toISOString(),a=data.today?.approvals;applyApproval(b.dataset.approveJob,{decision:d,apply_approved_at:d==='approve'?now:null,apply_approved_by:d==='approve'?'Demo browser':null,apply_rejected_at:d==='not_now'?now:null,approved_today:(Number(a?.approved_today)||0)+(d==='approve'?1:0)});renderPage()} ";
if(!html.slice(feedbackStart,pageStart).includes('async function approveJob('))throw Error('Approval action anchor missing');
if(!html.slice(feedbackStart,pageStart).includes('async function networkAction('))throw Error('Networking action anchor missing');
if(!html.slice(feedbackStart,pageStart).includes('async function postJobTag('))throw Error('Job tag action anchor missing');
html=html.slice(0,feedbackStart)+"function openPass(){} function openInvalid(){} function openApplied(){} function openDismiss(){} function openPromote(){} function pagination(){return ''} function bindPagination(){} "+demoNetwork+demoApprove+demoJobTag+demoDrill+"\n"+html.slice(pageStart);
const bootStart=html.indexOf('async function boot()'), scriptEnd=html.indexOf('</script>',bootStart);
html=html.slice(0,bootStart)+"load();\n"+html.slice(scriptEnd);
html=html.replace('Private ApplyGo dashboard.','Illustrative demo · Fictional companies and outcomes · No live account data.');
const logoData='data:image/png;base64,'+readFileSync('web/applygo-logo.png').toString('base64');
const markData='data:image/png;base64,'+readFileSync('web/applygo-mark.png').toString('base64');
html=html.replaceAll('/applygo-logo.png',logoData).replaceAll('/applygo-mark.png',markData);
html=html.replace('</div><div id="authbar"></div></div><div id="app"',
  '</div><div class="pill">SAMPLE DATA</div><div id="authbar"></div></div><div id="app"');
html=html.replace('</style>', '.job-actions{display:none}.stamp{display:none}.footer{padding:12px}.job a{pointer-events:none}\n</style>');
html=html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">`);
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new Script(js);
if(/fetch\(|localStorage|sessionStorage|Authorization:/.test(js))throw Error('Demo still contains live data paths');
rmSync('.demo',{recursive:true,force:true});mkdirSync('.demo');writeFileSync('.demo/index.html',html);
console.log('Built isolated sample-data dashboard in .demo/');

