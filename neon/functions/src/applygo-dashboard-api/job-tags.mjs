// Job tags on the dashboard: the built-in Remote tag, then the person's own short label list
// (career.job_search_profile.ranking_policy.job_tags, set with the MCP update_job_tags tool or the dashboard's
// Add tag dialog, job-tag-write.mjs) and the tags the reviewing agent put on each job
// (job_posting.description_snapshot._tags). The dashboard shows them on job cards and filters by any set of them:
// checking several tags shows the jobs that carry every checked tag (for example Teaching and Remote).
// Only keys in the current list are shown or accepted as a filter, so removing a tag hides it everywhere.
//
// Remote is built in for everyone and comes from the job's own data: its location says Remote (every job board
// adapter writes "Remote" or "(Remote)" into a remote posting's location: ats-fetch.mjs, hosted-boards.mjs,
// small-employer-boards.mjs, icims-boards.mjs), or the reviewer stamped `remote` in _tags because the posting
// text offers fully remote work. "Not remote" and "non-remote" do not count.
import {BUILTIN_JOB_TAGS,jobTagsFromPolicy} from '../applygo-mcp/job-tags.mjs';

export const MAX_JOB_TAGS = 8;

// The job's location says it is remote.
export const REMOTE_LOCATION_SQL = `(coalesce(j.location,'') ~* '\\mremote\\M' and coalesce(j.location,'') !~* '\\m(no|non|not)[- ]?remote\\M')`;
// The job's tag keys: the stored _tags plus remote when the location says so (alias j).
const TAGS_SQL = `(case when jsonb_typeof(j.description_snapshot->'_tags')='array' then j.description_snapshot->'_tags' else '[]'::jsonb end || case when ${REMOTE_LOCATION_SQL} then '["remote"]'::jsonb else '[]'::jsonb end)`;
// Selected as a column on job rows (alias j); withTags() turns it into `tags`.
export const RAW_TAGS_SQL = `${TAGS_SQL} raw_tags`;
// True when the filter parameter is null or the job carries every tag in it. The parameter is the
// comma-separated key list from tagFilter (keys never contain commas).
export const tagMatchSql = param => `(${param}::text is null or ${TAGS_SQL} @> to_jsonb(string_to_array(${param}::text,',')))`;

// The tags the dashboard offers: the built-in ones first ({key, label, builtin: true}), then the person's own
// ({key, label, description}), read leniently (job-tags.mjs in applygo-mcp skips malformed entries and an own
// entry for Remote, which the built-in tag covers).
export function tagList(rankingJobTags) {
  const own = jobTagsFromPolicy({job_tags: rankingJobTags}).slice(0, MAX_JOB_TAGS).map(({key, label, description}) => ({key, label, description}));
  return [...BUILTIN_JOB_TAGS.map(({key, label, description}) => ({key, label, description, builtin: true})), ...own];
}

export async function jobTags(sql, person) {
  const [p] = await sql`select ranking_policy->'job_tags' job_tags from career.job_search_profile where person_id=${person} and active order by version desc limit 1`;
  return tagList(p?.job_tags);
}

// Puts `tags` on every job list a dashboard response carries (Jobs, Near Misses and Today's job lists).
export function tagResult(result, list) {
  const each = rows => Array.isArray(rows) ? withTags(rows, list) : rows;
  if (result.recent_jobs) result.recent_jobs = each(result.recent_jobs);
  if (result.near_misses) result.near_misses = each(result.near_misses);
  const t = result.today;
  if (t?.approvals) t.approvals = {...t.approvals, rows: each(t.approvals.rows), approved: each(t.approvals.approved)};
  if (t?.manual_submit) t.manual_submit = {...t.manual_submit, rows: each(t.manual_submit.rows)};
  return result;
}

// The requested filter: one key or several, comma-separated (?tag=teaching,remote). Keys not in the list
// are dropped; the rest come back comma-joined in the list's order, or null when none is left (no filter).
export function tagFilter(value, list) {
  if (typeof value !== 'string') return null;
  const asked = new Set(value.split(',').map(k => k.trim()).filter(Boolean));
  const keys = list.map(t => t.key).filter(k => asked.has(k));
  return keys.length ? keys.join(',') : null;
}

// The active filter as an array of keys, for the response.
export const tagFilterKeys = filter => filter ? filter.split(',') : [];

// Replaces raw_tags with `tags`: the job's keys that are in the list, in the list's order.
export function withTags(rows, list) {
  const order = list.map(t => t.key);
  return rows.map(({raw_tags, ...row}) => {
    const have = new Set(Array.isArray(raw_tags) ? raw_tags : []);
    return {...row, tags: order.filter(k => have.has(k))};
  });
}
