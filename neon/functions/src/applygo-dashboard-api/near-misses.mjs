// Near Misses: high-fit jobs the search held back (shadow statuses), still live, that the owner may want
// anyway. Each row carries a short readable reason taken from the review note; the owner moves a job to
// Jobs (migration 021, public.applygo_dashboard_promote_job_for_device) or dismisses it (job_feedback pass).

export const NEAR_MISS_MIN_FIT = 75;
export const NEAR_MISS_WINDOW_DAYS = 30; // first seen within this many days
export const NEAR_MISS_LIVE_DAYS = 7;    // last seen in a source within this many days counts as live
const SHADOW_STATUSES = `('shadow_candidate','shadow_near_miss','shadow_rejected')`;

import {RAW_TAGS_SQL,tagMatchSql} from './job-tags.mjs';
import {locationTerms,mentionsLocation,namesPlace} from '../applygo-mcp/location-terms.mjs';

// Employers the person excluded by name ("employer exclusion: Example Corp (owner 2026-10-18; ...)") in
// career.job_search_profile.negative_filters. The policy text is data; nothing person-specific lives here.
const EXCLUDED_EMPLOYERS_SQL = `select lower(btrim(m[1])) as name
    from career.job_search_profile p
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(p.negative_filters)='array' then p.negative_filters else '[]'::jsonb end) f(v)
    cross join lateral regexp_match(f.v,'^\\s*employer exclusion:\\s*([^(;]+)','i') m
    where p.person_id=j.person_id and p.active`;

// Shadow, fit 75+, first seen in the window, still live, not an excluded employer, not archived by a strict
// person policy (_policy_excluded_at), not dismissed and not already applied (this job, or the same company and title). Person bound to $1, job alias j.
export const NEAR_MISS_SQL = `j.person_id=$1 and j.status in ${SHADOW_STATUSES}
        and j.fit_score>=${NEAR_MISS_MIN_FIT}
        and j.first_seen_at>=now()-interval '${NEAR_MISS_WINDOW_DAYS} days'
        and j.last_seen_at>=now()-interval '${NEAR_MISS_LIVE_DAYS} days'
        and not exists(select 1 from (${EXCLUDED_EMPLOYERS_SQL}) x where x.name<>'' and lower(btrim(j.company)) like x.name||'%')
        and coalesce(j.description_snapshot->>'_policy_excluded_at','')=''
        and not exists(select 1 from career.job_feedback f where f.person_id=j.person_id and f.job_id=j.id and f.feedback_type in ('pass','invalid','applied'))
        and not exists(select 1 from career.application a join career.job_posting aj on aj.id=a.job_id and aj.person_id=a.person_id
          where a.person_id=j.person_id and (a.job_id=j.id or (lower(btrim(aj.company))=lower(btrim(j.company)) and lower(btrim(aj.title))=lower(btrim(j.title))))
            and (a.applied_at is not null or lower(a.status) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')))`;

const DAY = 86400000;
// The person's search geography (active profile), read into location terms for the Relocation label.
export const GEOGRAPHY_SQL = `select p.geography from career.job_search_profile p where p.person_id=$1 and p.active order by p.version desc limit 1`;
// A review note that says the job needs a move, in any person's words.
const RELOCATION_NOTE = /relocat|outside (of )?the (location|geography) (rule|policy|gate)|-based employment is not established/i;
// A note that places the job outside one of the person's own places ("outside <place>", "excludes <place>").
function noteOutside(note, terms) {
  const places = terms.filter(t => t.length > 2).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return places.length > 0 && new RegExp(`\\b(outside (of )?|exclude[sd]? |not (open|available) to )(${places.join('|')})(?![\\p{L}\\p{N}])`, 'iu').test(note);
}

// Posting age in days: the stored posting date, else the publish/creation date the reviewer quoted.
function ageDays(row, now) {
  const quoted = String(row.notes || '').match(/\b(?:published|created|posted)\s+(?:on\s+)?(20\d\d-\d\d-\d\d)\b/i)?.[1];
  const t = Date.parse(row.posted_at || row.source_posted_at || quoted || '');
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY)) : null;
}

// A short, readable label for why the search held the job back. First match wins.
// `terms` are the person's location terms (location-terms.mjs, from GEOGRAPHY_SQL); with none, the
// job's location is not compared with anything.
export function nearMissReason(row, now = Date.now(), terms = []) {
  const note = String(row?.notes || '');
  const fit = Number(row?.fit_score);
  const age = ageDays(row || {}, now);
  const years = [...note.matchAll(/(\d{1,2})\s*\+\s*(?:years|yrs)/gi)].map(m => Number(m[1])).filter(n => n >= 4);
  if (age != null && age > 180) return `Stale (${age} days)`;
  if (RELOCATION_NOTE.test(note) || noteOutside(note, terms)) return 'Relocation';
  // A job in a named place that is none of the person's places. Remote jobs and vague locations are not.
  const location = String(row?.location || '');
  if (terms.length && location && !/remote/i.test(location) && namesPlace(location) && !mentionsLocation(location, terms)) return 'Relocation';
  if (/already applied/i.test(note)) return 'Already applied';
  if (/application cap/i.test(note)) return 'Company application cap';
  if (/owner passes|you usually pass/i.test(note)) return 'You usually pass on this company';
  if (/new[- ]grad|graduat(ed|ion)/i.test(note) && /eligib|within the last|by the end of/i.test(note)) return 'Eligibility: graduation date';
  if (years.length) return `Asks ${Math.max(...years)}+ years`;
  if (/seniority|senior-titled|lead-titled|staff\b|title is above|above the early-career/i.test(note)) return 'Seniority';
  if (/not an ai\/software role|role family|outside the owner role families|not a target lane|not one of the target|secondary lane/i.test(note)) return 'Outside target roles';
  if (/(compensation|salary|pay)\b[^.]{0,80}\b(cannot|can't|could not|not)\b[^.]{0,20}\b(verif|confirm|exposed|stated|disclosed)|no (authoritative )?numeric compensation|compensation verification/i.test(note)) return 'Salary not posted';
  if (/closed|no longer (listed|live|accepting)|not live/i.test(note)) return 'May be closed';
  if (age != null && age > 14 && Number.isFinite(fit) && fit < 80) return `Older than 14 days (${age}), fit under 80`;
  if (/(below|under) (the )?(85|90)\b|\b(85|90) bar|held to (85|90)|needs? (a )?(85|90)|bar is fit (85|90)|>=\s*90 (rescue|fit)|min_fit/i.test(note)) return 'Old 85/90 fit bar';
  if (/fit (about|around|~)\s*\d\d|below the fit\s*>=?\s*80|fit\s*>=\s*80 bar/i.test(note)) return 'Reviewer fit under 80';
  return 'Judgment call (see note)';
}

export function nearMissRow(row, now = Date.now(), terms = []) {
  const {notes, ...rest} = row;
  const note = String(notes || '').split('\n')[0].replace(/\s+/g, ' ').trim();
  return {...rest, reason: nearMissReason(row, now, terms), note: note.length > 280 ? note.slice(0, 277) + '…' : note};
}

// The person's location terms for the labels. Labels are decoration: a failed read compares no location.
export async function nearMissLocationTerms(sql, person) {
  try {
    const [p] = await sql.unsafe(GEOGRAPHY_SQL, [person]);
    return locationTerms(p?.geography);
  } catch (e) {
    console.error('applygo_dashboard_near_miss_geography', e?.message || e);
    return [];
  }
}

export async function nearMissCount(sql, person) {
  const [r] = await sql.unsafe(`select count(*)::int n from career.job_posting j where ${NEAR_MISS_SQL}`, [person]);
  return Number(r?.n) || 0;
}

// tag (optional) limits the rows to jobs carrying every job-tag key in it (comma-separated; job-tags.mjs).
export async function nearMissRows(sql, person, limit, offset, tag = null) {
  return sql.unsafe(`select j.id,j.company,j.title,j.location,j.url,j.fit_score,j.status,j.posted_at,j.source_posted_at,j.first_seen_at,j.last_seen_at,
      j.salary_min,j.salary_max,left(j.notes,1200) notes,${RAW_TAGS_SQL},count(*) over() total_count
    from career.job_posting j
    where ${NEAR_MISS_SQL} and ${tagMatchSql('$4')}
    order by j.fit_score desc,j.last_seen_at desc,j.id limit $2 offset $3`, [person, limit, offset, tag]);
}
