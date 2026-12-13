// Pass/Invalid reason codes and the owner's approval for applying (migration 015).
// The codes and labels match public.applygo_dashboard_job_feedback_with_reason_for_device; the stored
// career.job_feedback.reason_code lets calibration group feedback without parsing free text.
export const FEEDBACK_REASONS=Object.freeze({
  too_senior:'Too senior',
  wrong_field:'Wrong field / not AI',
  location:'Location',
  pay_too_low:'Pay too low',
  company_not_fit:'Company not a fit',
  already_applied:'Already applied / duplicate',
  stale_closed:'Stale / closed',
  other:'Other'
});
export const NOTE_LIMIT=1000;
// Job feedback (Applied, Pass, Invalid, Dismiss) errors -> HTTP status. owner_required (migration 030): the device's
// grant for this person is a viewer grant; only an owner grant may change the job list. Before 030 is applied the
// database never returns it.
export const FEEDBACK_ERROR_STATUS=Object.freeze({job_not_found:404,owner_required:403});
export const FEEDBACK_ERROR_MESSAGES=Object.freeze({
  owner_required:'Only an owner device can mark jobs Applied, Pass or Invalid. This device is paired as a viewer.'
});

// "<label>" or "<label>: <note>", the readable form also stored in job_feedback.reason.
export function feedbackReasonText(code,note){
  const label=Object.hasOwn(FEEDBACK_REASONS,code)?FEEDBACK_REASONS[code]:null,text=String(note??'').trim();
  return (label&&text?label+': '+text:label||text).slice(0,4000);
}

// POST action apply_approval -> RPC decision. The job_posting.description_snapshot keys are
// _apply_approved_at / _apply_approved_by (approve) and _apply_rejected_at (not_now).
export const APPROVAL_DECISIONS=Object.freeze({approve:'approve',not_now:'not_now'});
export const APPROVAL_DAILY_LIMIT=5;
// owner_required (migration 029): the device's grant for this person is a viewer grant; only an owner grant may
// approve or withdraw an approval. Before 029 is applied the database never returns it.
export const APPROVAL_ERROR_STATUS=Object.freeze({job_not_found:404,job_not_actionable:409,daily_approval_limit:429,owner_required:403});
export const APPROVAL_ERROR_MESSAGES=Object.freeze({
  owner_required:'Only an owner device can approve jobs for applying. This device is paired as a viewer.',
  daily_approval_limit:`You can approve at most ${APPROVAL_DAILY_LIMIT} jobs per day (UTC). Approve more tomorrow.`,
  job_not_actionable:'This job can no longer be approved: it is not an open recommended job.',
  job_not_found:'Job not found for this profile.'
});

// Near Misses "Move to Jobs" (migration 021, near-misses.mjs): the reason is optional and bounded; errors map to HTTP statuses.
export const PROMOTE_NOTE_LIMIT = 500;
// owner_required (migration 030): a viewer grant may read Near Misses, but only an owner grant may move a job.
export const PROMOTE_ERROR_STATUS = Object.freeze({job_not_found: 404, job_not_held: 409, already_applied: 409, owner_required: 403});
export const PROMOTE_ERROR_MESSAGES = Object.freeze({
  owner_required: 'Only an owner device can move jobs to Jobs. This device is paired as a viewer.',
  job_not_found: 'That job is no longer in your list.',
  job_not_held: 'That job is no longer held back.',
  already_applied: 'You already applied to this job.'
});
