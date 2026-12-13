// Add, edit and remove one of the person's own job tags from the dashboard (the "+ Add tag" dialog).
//
// Same rules as every other dashboard write (migrations 029 and 030): the device token must belong to an
// active device that lists the person, with an active dashboard_access grant for the person (otherwise null:
// the API answers 401 device_not_authorized), and only an owner grant may write ({ok:false,error:'owner_required'},
// 403). The write itself is the one update_job_tags makes (saveJobTags in applygo-mcp/job-tags.mjs): planned
// under the search profile's row lock, versioned, and audited in strategy_change and change_log. The built-in
// Remote tag cannot be added, edited or removed, and a person has at most 8 tags of their own.
import {JOB_TAG_LIMITS,JOB_TAG_KEY_RE,BUILTIN_JOB_TAGS,isBuiltinJobTag,tagKeyFromLabel,saveJobTags} from '../applygo-mcp/job-tags.mjs';
import {tagList} from './job-tags.mjs';

export const JOB_TAG_ACTIONS = Object.freeze({job_tag_add: 'add', job_tag_edit: 'edit', job_tag_remove: 'remove'});
export const JOB_TAG_ERROR_STATUS = Object.freeze({invalid_job_tag_request: 400, job_tag_label_required: 400, job_tag_description_required: 400,
  job_tag_too_long: 400, job_tag_builtin: 409, job_tag_exists: 409, job_tag_limit: 409, job_tag_not_found: 404, owner_required: 403, search_profile_not_found: 404});
export const JOB_TAG_ERROR_MESSAGES = Object.freeze({
  invalid_job_tag_request: 'Could not read the tag change.',
  job_tag_label_required: 'Give the tag a short name.',
  job_tag_description_required: 'Describe in one line what earns the tag.',
  job_tag_too_long: `The name can be at most ${JOB_TAG_LIMITS.label} characters and the description at most ${JOB_TAG_LIMITS.description}.`,
  job_tag_builtin: 'Remote is built in for everyone, so it does not need to be added.',
  job_tag_exists: 'You already have a tag with that name.',
  job_tag_limit: `You have ${JOB_TAG_LIMITS.max_tags} tags, the most allowed. Remove one to add another.`,
  job_tag_not_found: 'That tag is no longer in your list. Reload the page.',
  owner_required: 'Only an owner device can change tags. This device is paired as a viewer.',
  search_profile_not_found: 'This profile has no search preferences yet, so tags cannot be saved.'
});

const clean = v => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
const refuse = error => { throw Object.assign(new Error(error), {status: JOB_TAG_ERROR_STATUS[error] || 400, refusal: true}); };

// Reads and checks the request body. Returns {op, person_id, key?, label?, description?} or {error}.
export function jobTagRequest(body) {
  const op = JOB_TAG_ACTIONS[body?.action];
  const person_id = typeof body?.person_id === 'string' ? body.person_id.trim() : '';
  if (!op || !person_id || person_id.length > 200) return {error: 'invalid_job_tag_request'};
  const out = {op, person_id};
  if (op !== 'add') {
    out.key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!JOB_TAG_KEY_RE.test(out.key)) return {error: 'invalid_job_tag_request'};
  }
  if (op !== 'remove') {
    out.label = clean(body.label); out.description = clean(body.description);
    if (!out.label) return {error: 'job_tag_label_required'};
    if (!out.description) return {error: 'job_tag_description_required'};
    if (out.label.length > JOB_TAG_LIMITS.label || out.description.length > JOB_TAG_LIMITS.description) return {error: 'job_tag_too_long'};
    if (isBuiltinJobTag({label: out.label}) || (op === 'add' && isBuiltinJobTag({key: tagKeyFromLabel(out.label)}))) return {error: 'job_tag_builtin'};
    if (op === 'add' && !JOB_TAG_KEY_RE.test(tagKeyFromLabel(out.label))) return {error: 'job_tag_label_required'};
  }
  if (out.key && BUILTIN_JOB_TAGS.some(t => t.key === out.key)) return {error: 'job_tag_builtin'};
  return out;
}

// The new list for one change, from the stored list ({key, label, description} each).
export function planJobTagChange(before, req) {
  const sameLabel = t => t.label.toLowerCase() === req.label.toLowerCase();
  if (req.op === 'add') {
    const key = tagKeyFromLabel(req.label);
    if (before.some(t => t.key === key || sameLabel(t))) refuse('job_tag_exists');
    if (before.length >= JOB_TAG_LIMITS.max_tags) refuse('job_tag_limit');
    return [...before, {key, label: req.label, description: req.description}];
  }
  if (!before.some(t => t.key === req.key)) refuse('job_tag_not_found');
  if (req.op === 'remove') return before.filter(t => t.key !== req.key);
  if (before.some(t => t.key !== req.key && sameLabel(t))) refuse('job_tag_exists');
  return before.map(t => t.key === req.key ? {key: t.key, label: req.label, description: req.description} : t);
}

// Runs one checked request (jobTagRequest) for a device. null: no active device or grant for the person.
export async function jobTagWrite(sql, deviceHash, req) {
  try {
    return await sql.begin(async tx => {
      const [grant] = await tx`select bool_or(a.role='owner') owner from career.dashboard_access a
        join career.dashboard_device d on d.credential_hash=a.token_hash and d.active=true and ${req.person_id}=any(d.person_ids)
        where a.token_hash=${deviceHash} and a.person_id=${req.person_id} and a.active=true`;
      if (grant?.owner == null) return null;
      if (!grant.owner) return {ok: false, error: 'owner_required'};
      const saved = await saveJobTags(tx, req.person_id, before => planJobTagChange(before, req), {
        requested_by: 'dashboard owner device',
        rationale: `The owner ${req.op === 'add' ? 'added' : req.op === 'edit' ? 'edited' : 'removed'} a job tag in the dashboard.`,
        source: `dashboard job_tag_${req.op}`
      });
      await tx`update career.dashboard_device set last_seen_at=now() where credential_hash=${deviceHash} and active=true`;
      const key = req.op === 'add' ? saved.added_keys[0] : req.key;
      return {ok: true, op: req.op, key, version: saved.version, job_tags: tagList(saved.job_tags)};
    });
  } catch (e) {
    if (e?.refusal || e?.message === 'search_profile_not_found') return {ok: false, error: e.message};
    if (e?.message === 'invalid_job_tags') return {ok: false, error: 'invalid_job_tag_request'};
    throw e;
  }
}
