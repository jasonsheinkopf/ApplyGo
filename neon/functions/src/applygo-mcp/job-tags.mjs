// Job tags: a short, person-defined list of labels (e.g. "Agentic", "Physical AI", "Teaching") that the
// reviewing agent puts on recommended and near-miss jobs, so the dashboard can filter by them.
//
// The list lives in the person's active career.job_search_profile.ranking_policy.job_tags as
//   [{key, label, description, changed_at?}]
// key is a stable slug stored on jobs; label is what the dashboard shows; description tells the agent what
// counts as that tag; changed_at (set by the server) is when the key was added or its description last
// changed, so the reviewer knows which jobs to re-check (jobTagRecheckSince). Jobs carry their tags in
// job_posting.description_snapshot._tags (an array of keys) and the time their tags were last checked in
// _tags_checked_at. Nothing about any one person's tags is built in: each person (or their agent, with the
// owner's confirmation) sets their own list with update_job_tags, or from the dashboard's Add tag dialog.
//
// One tag is built in for everyone: Remote (BUILTIN_JOB_TAGS). The dashboard derives it from the job's own
// location (every job board adapter writes "Remote" or "(Remote)" into a remote posting's location; see
// applygo-dashboard-api/job-tags.mjs), and the reviewer may also stamp the key `remote` on a job whose posting
// text offers fully remote work while the board names a city. A person's own list cannot define it: an entry
// with the key or label Remote is merged into the built-in one, so existing jobs stamped `remote` keep working.

export const JOB_TAG_LIMITS = Object.freeze({max_tags: 8, key: 32, label: 24, description: 300});
export const JOB_TAG_KEY_RE = /^[a-z0-9](?:[a-z0-9_-]{0,30}[a-z0-9])?$/;
export const REMOTE_TAG_DESCRIPTION = 'Fully remote work. Built in: the job board lists the job as remote (its location says Remote), or the posting text offers fully remote work. Not hybrid.';
export const BUILTIN_JOB_TAGS = Object.freeze([Object.freeze({key: 'remote', label: 'Remote', description: REMOTE_TAG_DESCRIPTION, builtin: true})]);
const BUILTIN_NAMES = new Set(BUILTIN_JOB_TAGS.flatMap(t => [t.key, t.label.toLowerCase()]));
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const fail = (message, details) => { throw Object.assign(new Error(message), {status: 400, ...(details ? {details} : {})}); };
const clean = v => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// A key derived from a label when none is given: "Physical AI" -> "physical-ai".
export function tagKeyFromLabel(label) {
  return clean(label).toLowerCase().normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, JOB_TAG_LIMITS.key).replace(/-+$/, '');
}

// True for a tag entry that names a built-in tag by key or label (it is merged into the built-in one).
export const isBuiltinJobTag = t => isObject(t) && (BUILTIN_NAMES.has(clean(t.key).toLowerCase()) || BUILTIN_NAMES.has(clean(t.label).toLowerCase()));

// Validates a complete tag list for update_job_tags. An empty list turns tags off. An entry for a built-in tag
// (key or label Remote) is dropped, not refused: the built-in tag already covers it (builtinJobTagsIn names it).
export function normalizeJobTagDefinitions(list) {
  const L = JOB_TAG_LIMITS;
  const limit = () => fail('invalid_job_tags', {max_tags: L.max_tags, action: `Send job_tags as an array of at most ${L.max_tags} {label, description, key?} objects. Remote is built in and does not count.`});
  if (!Array.isArray(list) || list.length > L.max_tags + BUILTIN_JOB_TAGS.length) limit();
  const own = list.map((t, i) => [t, i]).filter(([t]) => !isBuiltinJobTag(t));
  if (own.length > L.max_tags) limit();
  const keys = new Set(), labels = new Set();
  return own.map(([t, i]) => {
    if (!isObject(t)) fail('invalid_job_tags', {index: i, action: 'Each tag is an object {label, description, key?}.'});
    for (const k of Object.keys(t)) if (!['key', 'label', 'description'].includes(k)) fail('invalid_job_tags', {index: i, unknown_field: k.slice(0, 40), allowed: ['key', 'label', 'description']});
    const label = clean(t.label);
    if (!label || label.length > L.label) fail('invalid_job_tags', {index: i, field: 'label', max_length: L.label});
    const description = clean(t.description);
    if (!description || description.length > L.description) fail('invalid_job_tags', {index: i, field: 'description', max_length: L.description, action: 'Describe what makes a job get this tag, so the reviewing agent can apply it consistently.'});
    const key = t.key == null ? tagKeyFromLabel(label) : clean(t.key);
    if (!JOB_TAG_KEY_RE.test(key)) fail('invalid_job_tags', {index: i, field: 'key', pattern: 'lowercase letters, digits, - or _, at most 32 characters', received: String(t.key ?? label).slice(0, 40)});
    if (BUILTIN_NAMES.has(key)) fail('invalid_job_tags', {index: i, reserved_key: key, action: 'This key belongs to a built-in tag; choose another key.'});
    if (keys.has(key)) fail('invalid_job_tags', {index: i, duplicate_key: key});
    if (labels.has(label.toLowerCase())) fail('invalid_job_tags', {index: i, duplicate_label: label});
    keys.add(key); labels.add(label.toLowerCase());
    return {key, label, description};
  });
}

// The names of the built-in tags a list tried to define (merged, so the caller can say so).
export const builtinJobTagsIn = list => Array.isArray(list) ? BUILTIN_JOB_TAGS.filter(b => list.some(t => isObject(t) && [clean(t.key).toLowerCase(), clean(t.label).toLowerCase()].some(n => n === b.key || n === b.label.toLowerCase()))).map(b => b.key) : [];

// The stored list (the person's own tags), read leniently: a malformed entry is skipped rather than breaking a
// read, and an entry for a built-in tag is left to the built-in one.
export function jobTagsFromPolicy(rankingPolicy) {
  const list = isObject(rankingPolicy) && Array.isArray(rankingPolicy.job_tags) ? rankingPolicy.job_tags : [];
  const seen = new Set(), out = [];
  for (const t of list) {
    if (!isObject(t) || !JOB_TAG_KEY_RE.test(String(t.key || '')) || seen.has(t.key) || !clean(t.label) || isBuiltinJobTag(t)) continue;
    seen.add(t.key);
    out.push({key: t.key, label: clean(t.label).slice(0, JOB_TAG_LIMITS.label), description: clean(t.description).slice(0, JOB_TAG_LIMITS.description),
      ...(ISO_RE.test(String(t.changed_at || '')) ? {changed_at: t.changed_at} : {})});
    if (out.length >= JOB_TAG_LIMITS.max_tags) break;
  }
  return out;
}

// Stamps changed_at on a validated list: a new key, or a key whose description changed, gets `now`; an
// unchanged tag keeps its stored stamp (a label-only rename keeps it too, so jobs are not re-checked for it).
export function stampJobTagChanges(tags, before, now) {
  const old = new Map(before.map(t => [t.key, t]));
  return tags.map(t => {
    const b = old.get(t.key);
    const changed_at = !b || b.description !== t.description ? now : b.changed_at;
    return {key: t.key, label: t.label, description: t.description, ...(changed_at ? {changed_at} : {})};
  });
}

// When the reviewer must re-check open recommended jobs for the person's tags: the latest changed_at among
// their own tags. A stored tag without changed_at (saved before stamps existed) that no job carries yet counts
// as new for every job never checked: '' is returned, and the caller treats a job with no _tags_checked_at as
// pending. null means nothing to re-check. carried is the set of keys some job of the person carries.
export function jobTagRecheckSince(tags, carried) {
  let since = null;
  for (const t of tags) {
    const at = t.changed_at || (carried.has(t.key) ? null : '');
    if (at != null && (since == null || at > since)) since = at;
  }
  return since;
}

// Validates the tags put on one job against the person's list. Labels are accepted in place of keys
// (case-insensitive). Returns the keys in the list's order, without duplicates; [] clears a job's tags.
// The built-in tags (Remote) are always accepted and come first.
export function normalizeJobTagAssignment(value, definitions) {
  if (value == null) return null;
  const max = JOB_TAG_LIMITS.max_tags + BUILTIN_JOB_TAGS.length;
  if (!Array.isArray(value) || value.length > max) fail('invalid_job_tags', {max_tags: max, action: 'Send tags as an array of tag keys from get_search_preferences job_tags (or remote).'});
  definitions = [...BUILTIN_JOB_TAGS, ...definitions.filter(d => !isBuiltinJobTag(d))];
  const byName = new Map();
  for (const d of definitions) { byName.set(d.key, d.key); byName.set(d.label.toLowerCase(), d.key); }
  const unknown = [], chosen = new Set();
  for (const v of value) {
    const key = typeof v === 'string' ? byName.get(v.trim()) ?? byName.get(v.trim().toLowerCase()) : undefined;
    if (key) chosen.add(key); else unknown.push(typeof v === 'string' ? v.slice(0, 40) : typeof v);
  }
  if (unknown.length) fail('invalid_job_tags', {unknown, allowed: definitions.map(d => d.key),
    action: definitions.length > BUILTIN_JOB_TAGS.length ? 'Use only tag keys from this person\'s job_tags (get_search_preferences) or remote, or omit tags.' : 'This person has no job_tags of their own yet (only the built-in remote); set them with update_job_tags first, or omit tags.'});
  return definitions.map(d => d.key).filter(k => chosen.has(k));
}

// Open recommended jobs: what the reviewer re-checks after a tag is added or its description changes. Jobs
// still pending review are not listed: their own review stamps every current tag.
const OPEN_RECOMMENDED = (db, person) => db`j.person_id=${person} and lower(coalesce(j.status,''))='recommended'
  and not exists(select 1 from career.job_feedback f where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid','applied'))
  and not exists(select 1 from career.application a where a.person_id=j.person_id and a.job_id=j.id and a.applied_at is not null)`;
const CHECK_PENDING = (db, since) => db`(j.description_snapshot->>'_tags_checked_at' is null or (j.description_snapshot->>'_tags_checked_at') collate "C" < ${since}::text collate "C")`;

// The re-check state get_search_preferences reports: since (jobTagRecheckSince) and how many open
// recommended jobs were last checked before it. pending_jobs is 0 when there is nothing to re-check.
export async function jobTagRecheck(db, person, tags) {
  if (!tags.length) return {since: null, pending_jobs: 0};
  const rows = await db`select distinct t.key from career.job_posting j, jsonb_array_elements_text(case when jsonb_typeof(j.description_snapshot->'_tags')='array' then j.description_snapshot->'_tags' else '[]'::jsonb end) t(key)
    where j.person_id=${person} and t.key=any(${tags.map(t => t.key)})`;
  const since = jobTagRecheckSince(tags, new Set(rows.map(r => r.key)));
  if (since == null) return {since: null, pending_jobs: 0};
  const [{n}] = await db`select count(*)::int n from career.job_posting j where ${OPEN_RECOMMENDED(db, person)} and ${CHECK_PENDING(db, since)}`;
  return {since: since || null, pending_jobs: n};
}

// The open recommended jobs to re-check (get_jobs tag_check_pending=true), oldest check first.
export async function jobsPendingTagCheck(db, person, tags, {limit, offset}) {
  const {since, pending_jobs} = await jobTagRecheck(db, person, tags);
  if (!pending_jobs) return {rows: [], since, pending_jobs};
  const rows = await db`select j.* from career.job_posting j where ${OPEN_RECOMMENDED(db, person)} and ${CHECK_PENDING(db, since || '')}
    order by j.description_snapshot->>'_tags_checked_at' nulls first, j.discovered_at desc, j.id limit ${limit} offset ${offset}`;
  return {rows, since, pending_jobs};
}

// Saves a person's complete own tag list: the one write behind update_job_tags and the dashboard's Add, Edit
// and Remove tag. next is the new list, or a function of the stored list (the dashboard's one-tag changes,
// planned under the row lock). The profile version goes up, and the change is audited in strategy_change
// (before and after) and change_log. audit is {requested_by, rationale, source}.
export async function saveJobTags(tx, person, next, {requested_by, rationale, source}, now = new Date()) {
  const [current] = await tx`select version,ranking_policy from career.job_search_profile where person_id=${person} and active for update`;
  if (!current) throw Object.assign(new Error('search_profile_not_found'), {status: 404});
  const before = jobTagsFromPolicy(current.ranking_policy);
  const list = typeof next === 'function' ? next(before.map(({key, label, description}) => ({key, label, description}))) : next;
  const merged = builtinJobTagsIn(list);
  const tags = stampJobTagChanges(normalizeJobTagDefinitions(list), before, now.toISOString());
  const [profile] = await tx`update career.job_search_profile set version=version+1,ranking_policy=coalesce(ranking_policy,'{}'::jsonb)||${tx.json({job_tags: tags})},updated_at=now()
   where person_id=${person} and active returning version`;
  const [audit] = await tx`
   insert into career.strategy_change(person_id,change_category,target_key,before_value,after_value,rationale,confidence,auto_applied,requires_user_approval)
   values (${person},'owner_job_tags','job_search_profile.ranking_policy.job_tags',${tx.json({version: current.version, job_tags: before})},
    ${tx.json({version: profile.version, job_tags: tags, requested_by})},${rationale},'confirmed',false,false)
   returning id::text,created_at`;
  const added = tags.filter(t => !before.some(b => b.key === t.key)).map(t => t.key);
  const removed = before.map(t => t.key).filter(k => !tags.some(t => t.key === k));
  const edited = tags.filter(t => before.some(b => b.key === t.key && (b.label !== t.label || b.description !== t.description))).map(t => t.key);
  const summary = [added.length && `added ${added.join(', ')}`, edited.length && `edited ${edited.join(', ')}`, removed.length && `removed ${removed.join(', ')}`].filter(Boolean).join('; ') || 'no tag changed';
  await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
   values(${person},'job_search_profile',${person},'job_tags_updated',${`Job tags: ${summary}`.slice(0, 500)},${String(source || 'update_job_tags').slice(0, 500)})`;
  // Jobs keep a removed key in _tags; the dashboard shows and filters only keys in the current list.
  return {version: profile.version, job_tags: tags, builtin_job_tags: BUILTIN_JOB_TAGS, added_keys: added, edited_keys: edited, removed_keys: removed, ...(merged.length ? {merged_into_builtin: merged} : {}), audit};
}
