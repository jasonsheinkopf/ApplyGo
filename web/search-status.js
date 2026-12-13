// Pure view model for snapshot.search_status (career.applygo_dashboard_search_status).
// Inlined into dist/index.html by scripts/build/build-dashboard.mjs and unit-tested by
// web/tests/search-status.test.mjs. Returns plain strings; the renderer escapes.
function applygoSearchStatusView(s,now){
 const n=v=>Number(v)||0, plural=(c,w)=>c+' '+w+(c===1?'':'s');
 const labels={none:'No run',running:'Running',running_resumable:'Running · resumable',running_sources_accounted:'Running · all sources accounted',completed:'Completed',partial:'Partial',blocked:'Blocked',failed:'Failed'};
 if(!s||s.state==='none')return {metric:{value:'No run',sub:'Waiting',tone:'warn'},title:'No search run yet',lines:[],failed:[]};
 const state=String(s.state||s.status||'unknown'), running=state.startsWith('running');
 const last=s.last_activity_at||s.completed_at||s.started_at;
 const idleHours=last?(n(now)-new Date(last).getTime())/36e5:Infinity;
 const lines=[], api=s.api, manual=s.manual||{};
 if(s.coverage_tracked&&api){
  lines.push({label:'ATS sources',tone:n(api.failed_unknown_coverage)||n(api.remaining)?'warn':'good',
   value:`${n(api.attempted)}/${n(api.assigned)} attempted · ${n(api.succeeded_with_jobs)} with jobs · ${n(api.succeeded_empty)} empty (checked, no postings) · ${n(api.failed_unknown_coverage)} failed (coverage unknown) · ${n(api.remaining)} remaining`});
 }else{
  lines.push({label:'ATS sources',tone:'warn',value:'Coverage not tracked for this run (no frozen source assignment)'});
 }
 if(n(manual.assigned)||n(manual.unaccounted)||n(manual.deferred))
  lines.push({label:'Official pages',tone:n(manual.unaccounted)||n(manual.deferred_missing_reason)?'warn':'good',
   value:`${n(manual.assigned)} assigned · ${n(manual.unaccounted)} unaccounted · ${n(manual.deferred)} deferred`});
 const pending=n(s.pending_reviews), guard=s.backlog_guard||{};
 lines.push({label:'Saved candidates',tone:pending?'warn':'good',value:`${n(s.candidates)} · ${plural(pending,'pending review')}`});
 if(guard.blocking_ingestion)
  lines.push({label:'Backlog guard',tone:'warn',value:`More ATS ingestion is refused until pending reviews are ${n(guard.max_pending_reviews_before_fetch)} or fewer`});
 const d=s.decisions||{};
 // search_candidate_decision rows: selections and deferrals (including pending-action
 // deferrals), not completed deep reviews.
 lines.push({label:'Persisted decisions',tone:'',value:`${n(d.selected)} selected · ${n(d.deferred)} deferred`});
 const open=(Array.isArray(s.outstanding)?s.outstanding:[]).filter(x=>x!=='api_sources_failed_unknown_coverage');
 const openText={api_sources_remaining:'ATS sources remaining',pending_reviews:'pending reviews',manual_sources_unaccounted:'official pages unaccounted',manual_deferrals_missing_reason:'official-page deferrals without a reason'};
 if(running&&open.length)lines.push({label:'Still open',tone:'warn',value:open.map(x=>openText[x]||x).join(' · ')});
 let tone=state==='completed'?'good':'warn', sub=labels[state]||state;
 if(running)sub+=idleHours>6?' · idle':'';
 if(state==='completed'&&s.coverage_tracked&&!s.coverage_complete){tone='warn';sub='Completed · coverage incomplete'}
 return {
  metric:{value:running?'In progress':labels[state]||state,sub,tone:running&&idleHours<=6?'good':tone},
  title:labels[state]||state,
  started_at:s.started_at,completed_at:s.completed_at,last_activity_at:last,
  coverage_complete:!!s.coverage_complete,
  lines,
  failed:(api&&Array.isArray(api.failed_sources)?api.failed_sources:[]).slice(0,8).map(f=>f.company||f.source_id||'unknown source')
 };
}
if(typeof module==='object'&&module.exports)module.exports={applygoSearchStatusView};
