// Shared visibility rules for the dashboard (#1370). The Jobs list, the Pipeline "Still open" and
// "Needs your submit" counts and their drill-down lists all use these fragments, so a count can never
// include a job the Jobs list would hide. The user-selected "Posted within" age filter is not part of
// "actionable" and stays in the Jobs query only. The application stage fragments do the same for the
// lifecycle tiles (Waiting, Reached response, In interview, ...) and the lists they open.

// A confirmed (submitted) application: applied_at is set, or the status is past the preparation stages.
export const SUBMITTED_APPLICATION_SQL=`(a.applied_at is not null or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))`;

// Rated, undecided, unapplied jobs with a verified posting link, for the person bound to $1 (job alias j).
export const JOB_VISIBLE_SQL=`j.person_id=$1 and j.fit_score is not null and coalesce(lower(j.status),'') not like 'shadow%'
        and coalesce(lower(j.status),'') not in ('passed','invalid')
        and not exists(select 1 from career.job_feedback f where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid','applied'))
        and not exists(select 1 from career.application a where a.person_id=j.person_id and a.job_id=j.id and ${SUBMITTED_APPLICATION_SQL})
        and career.dashboard_job_link_verified(j.id)`;

// Visible jobs an agent could not submit: still recommended and carrying an operator manual-submit reason.
export const NEEDS_SUBMIT_SQL=`coalesce(lower(j.status),'')='recommended' and nullif(btrim(j.description_snapshot->>'_manual_submit_reason'),'') is not null`;

// Lifecycle stage of an application (alias a), exactly as public.applygo_dashboard_pipeline_stats classifies it:
// interview, response/assessment, offer/hired and rejection signals come from the status or the event history.
// Adds sig.has_interview, sig.is_rejected, sig.has_offer, r.has_response and o.outcome
// (rejected, offer, interview, response, ghosted, waiting or other). Ghosted is a submitted-type status with no
// signal for 30+ days (applied_at, else updated_at); Waiting is the same under 30 days.
const EVENT=cond=>`exists(select 1 from career.application_event e where e.application_id=a.id and e.person_id=a.person_id and (${cond}))`;
const SUBMITTED_STATUSES=`('applied','submitted','application_received','received','in_review','under_review')`;
export const APPLICATION_STAGE_SQL=`cross join lateral (select
        (lower(coalesce(a.status,'')) like '%interview%' or lower(coalesce(a.status,'')) in ('phone_screen','recruiter_screen','screening')
          or ${EVENT(`lower(e.event_type) in ('interview','interview_requested','interview_scheduled','interview_completed','phone_screen','recruiter_screen','screening','technical_interview','behavioral_interview','behavioural_interview','onsite_interview','final_interview') or (lower(e.event_type) like '%interview%' and lower(e.event_type) not like '%prep%')`)}) has_interview,
        (lower(coalesce(a.status,'')) in ('response','responded','replied','recruiter_reply','recruiter_response','assessment','assessment_requested') or lower(coalesce(a.status,'')) like '%assessment%'
          or ${EVENT(`lower(e.event_type) in ('response','responded','replied','recruiter_reply','recruiter_response','assessment','assessment_requested','assessment_completed') or lower(e.event_type) like 'assessment%'`)}) has_noninterview_response,
        (lower(coalesce(a.status,'')) in ('offer','hired') or lower(coalesce(a.status,'')) like '%offer%' or ${EVENT(`lower(e.event_type)='hired' or lower(e.event_type) like 'offer%'`)}) has_offer,
        (lower(coalesce(a.status,''))='rejected' or ${EVENT(`lower(e.event_type) in ('rejected','declined','not_selected','not_selected_by_employer')`)}) is_rejected) sig
      cross join lateral (select (sig.has_noninterview_response or sig.has_interview or sig.has_offer) has_response) r
      cross join lateral (select case when sig.is_rejected then 'rejected' when sig.has_offer then 'offer' when sig.has_interview then 'interview' when r.has_response then 'response'
        when lower(coalesce(a.status,'')) in ${SUBMITTED_STATUSES} and coalesce(a.applied_at,a.updated_at)<=now()-interval '30 days' then 'ghosted'
        when lower(coalesce(a.status,'')) in ${SUBMITTED_STATUSES} then 'waiting' else 'other' end outcome) o`;

// The lifecycle tiles and the applications each counts, keyed by the API `filter` value. Each matches the
// stats RPC field in the comment, so a tile always equals the list it opens.
export const APPLICATION_STAGE_FILTERS=Object.freeze({
  waiting:`o.outcome='waiting'`,                                                            // waiting
  ghosted:`o.outcome='ghosted'`,                                                            // ghosted
  reached_response:`r.has_response`,                                                        // responded_stage
  response_active:`o.outcome='response'`,                                                   // response_active
  reached_interview:`sig.has_interview`,                                                    // interview_stage
  in_interview:`o.outcome='interview'`,                                                     // interview_active
  rejected_direct:`sig.is_rejected and not r.has_response`,                                 // rejected_without_response
  rejected_after_response:`sig.is_rejected and r.has_response and not sig.has_interview`,   // rejected_after_response
  rejected_after_interview:`sig.is_rejected and sig.has_interview`,                         // rejected_after_interview
  offer_hired:`o.outcome='offer'`                                                           // offer_or_hired
});

// Application artifacts (#1370) are Drive references only. The API turns them into links; contents never pass.
const DRIVE_ID=/^[A-Za-z0-9_-]{10,200}$/;
export function applicationLinks(row) {
  const a=row?.artifacts&&typeof row.artifacts==='object'?row.artifacts:{},id=k=>typeof a[k]==='string'&&DRIVE_ID.test(a[k])?a[k]:null;
  let posting=null;try{const u=new URL(String(row?.job?.url||''));if(['https:','http:'].includes(u.protocol))posting=u.href}catch{}
  const resume=id('resume_doc_id'),answers=id('answers_doc_id'),notes=id('notes_doc_id'),folder=id('drive_folder_id');
  // Without a Drive artifact, the resume is the exact PDF stored for the job (private storage link), while it is valid.
  let pdf=null;try{const u=new URL(String(row?.job?.resume_pdf_url||'')),exp=Date.parse(row?.job?.resume_pdf_expires_at||'');if(u.protocol==='https:'&&!(exp<=Date.now()))pdf=u.href}catch{}
  // resume_job lets the page fetch a fresh link for the stored PDF (dashboard action resume_pdf).
  const stored=!resume&&row?.job?.resume_pdf_stored===true&&typeof row?.job?.id==='string'?row.job.id:null;
  return {posting,...(stored?{resume_job:stored}:{}),
    resume:resume?(a.resume_file_type==='pdf'?`https://drive.google.com/file/d/${resume}/view`:`https://docs.google.com/document/d/${resume}`):pdf,
    answers:answers?`https://docs.google.com/document/d/${answers}`:null,
    notes:notes?`https://docs.google.com/document/d/${notes}`:null,
    folder:folder?`https://drive.google.com/drive/folders/${folder}`:null};
}
