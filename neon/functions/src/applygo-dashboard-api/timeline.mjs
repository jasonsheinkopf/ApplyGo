// Timeline: how the person's search grew, day by day, since their search started (UTC dates).
//   start             the UTC day of the person's earliest career.search_run.started_at (START_SQL); a person
//                     with no runs yet starts DEFAULT_START_DAYS before today
//   companies         running total of career.person_company_watch rows (every company ever added, including
//                     ones later deactivated); companies_active_now counts the active watches today
//   recommended jobs  a job's recommendation date is its earliest search_candidate_decision 'selected' row in one
//                     of the person's search runs; a job with no selected decision whose current status is a kept
//                     status counts from coalesce(first_seen_at, discovered_at) when that is on or after the start
//                     (applications imported from before the search started stay out)
//   kept / retired    kept: the current status is still a recommendation or the person acted on it; retired: it
//                     was recommended at the time and later removed when the search rules got stricter
// Read-only. Every query is bound to the person dashboardData already authorized ($1). The SQL returns per-day
// counts; buildTimeline turns them into running totals, Monday weeks and the headline numbers.
export const DEFAULT_START_DAYS = 90;
export const START_SQL = `select to_char(min(r.started_at) at time zone 'UTC','YYYY-MM-DD') as day from career.search_run r where r.person_id=$1`;
export const KEPT_STATUSES = Object.freeze(['recommended','applied','interview','rejected','passed','withdrawn']);
export const AVERAGE_WEEKS = 4, RECENT_DAYS = 30;
const KEPT_SQL = `(${KEPT_STATUSES.map(s => `'${s}'`).join(',')})`;
const DAY = 86400000;

export const TIMELINE_SQL = `with selected as (
      select d.job_posting_id,min(d.created_at) selected_at
      from career.search_candidate_decision d join career.search_run r on r.id=d.run_id
      where r.person_id=$1 and d.decision='selected' and d.job_posting_id is not null
      group by d.job_posting_id),
    recs as (
      select coalesce(s.selected_at,case when j.status in ${KEPT_SQL} and coalesce(j.first_seen_at,j.discovered_at)>=$2::date::timestamp at time zone 'UTC'
          then coalesce(j.first_seen_at,j.discovered_at) end) recommended_at,
        j.status in ${KEPT_SQL} kept
      from career.job_posting j left join selected s on s.job_posting_id=j.id
      where j.person_id=$1)
    select 'watch' kind,to_char(w.created_at at time zone 'UTC','YYYY-MM-DD') as day,count(*)::int a,(count(*) filter (where w.active))::int b
      from career.person_company_watch w where w.person_id=$1 group by 2
    union all
    select 'rec',to_char(r.recommended_at at time zone 'UTC','YYYY-MM-DD'),(count(*) filter (where r.kept))::int,(count(*) filter (where not r.kept))::int
      from recs r where r.recommended_at is not null group by 2
    union all
    select 'now',null,(select count(*)::int from career.job_posting j where j.person_id=$1 and j.status='recommended'),0`;

const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z'));
const ms = d => Date.parse(d + 'T00:00:00Z');
const iso = t => new Date(t).toISOString().slice(0, 10);
const n = v => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : 0; };
export const utcDay = (now = Date.now()) => iso(now);
// The first day: the day of the person's first search run, else DEFAULT_START_DAYS before today.
export function timelineStart(firstRunDay, today = utcDay()) {
  if (isDay(firstRunDay) && (!isDay(today) || firstRunDay <= today)) return firstRunDay;
  return iso((isDay(today) ? ms(today) : Date.now()) - DEFAULT_START_DAYS * DAY);
}
// The Monday that starts the week holding `day`.
export function mondayOf(day) {
  const t = ms(day), dow = (new Date(t).getUTCDay() + 6) % 7;
  return iso(t - dow * DAY);
}

// rows: [{kind:'watch'|'rec'|'now', day, a, b}] as TIMELINE_SQL returns them.
//   watch: a = watches created that day, b = of those, still active;  rec: a = kept, b = retired;  now: a = in the recommended bin.
export function buildTimeline(rows, {today = utcDay(), start = timelineStart(null, today)} = {}) {
  const watch = new Map(), rec = new Map();
  let activeNow = 0, recommendedNow = 0;
  for (const r of rows || []) {
    if (r?.kind === 'now') { recommendedNow = n(r.a); continue; }
    if (!isDay(r?.day)) continue;
    if (r.kind === 'watch') { const w = watch.get(r.day) || {added: 0}; w.added += n(r.a); watch.set(r.day, w); activeNow += n(r.b); }
    else if (r.kind === 'rec') { const x = rec.get(r.day) || {kept: 0, retired: 0}; x.kept += n(r.a); x.retired += n(r.b); rec.set(r.day, x); }
  }
  const days = [];
  for (let t = ms(start); isDay(today) && t <= ms(today); t += DAY) days.push(iso(t));
  // Running totals start with everything dated before the first day (e.g. companies added before the start).
  let companies = 0, kept = 0, all = 0;
  for (const [d, w] of watch) if (d < start) companies += w.added;
  for (const [d, x] of rec) if (d < start) { kept += x.kept; all += x.kept + x.retired; }
  const daily = days.map(day => {
    const w = watch.get(day), x = rec.get(day);
    if (w) companies += w.added;
    if (x) { kept += x.kept; all += x.kept + x.retired; }
    return {day, companies, kept, recommended_all: all};
  });
  // Monday weeks over the day range; the first week counts from the start day, the last week up to today.
  const weekly = [], byWeek = new Map();
  for (const day of days) {
    const week = mondayOf(day);
    if (!byWeek.has(week)) { const row = {week, kept: 0, retired: 0, companies_added: 0}; byWeek.set(week, row); weekly.push(row); }
    const row = byWeek.get(week), w = watch.get(day), x = rec.get(day);
    if (w) row.companies_added += w.added;
    if (x) { row.kept += x.kept; row.retired += x.retired; }
  }
  // Full weeks: Monday on or after the start and before the current (partial) week.
  const current = isDay(today) ? mondayOf(today) : null;
  const full = weekly.filter(w => w.week >= start && current && w.week < current).slice(-AVERAGE_WEEKS);
  const average = full.length ? Math.round(full.reduce((s, w) => s + w.kept, 0) / full.length * 10) / 10 : null;
  let keptTotal = 0, retiredTotal = 0, recent = 0;
  const since = isDay(today) ? iso(ms(today) - (RECENT_DAYS - 1) * DAY) : null;
  for (const [d, x] of rec) {
    keptTotal += x.kept; retiredTotal += x.retired;
    if (since && d >= since && d <= today) recent += x.kept;
  }
  return {
    start, today,
    daily, weekly,
    summary: {
      companies_active_now: activeNow,
      companies_total: [...watch.values()].reduce((s, w) => s + w.added, 0),
      kept_total: keptTotal,
      retired_total: retiredTotal,
      kept_per_week: average,
      kept_per_week_weeks: full.map(w => w.week),
      kept_last_30_days: recent,
      recommended_now: recommendedNow
    }
  };
}

// Change markers: dated notes drawn on the charts, kept per person in the database as
// person_workspace.config.dashboard.timeline_markers = [{"day":"YYYY-MM-DD","label":"..."}].
// Entries without a valid day or a label are dropped; at most MAX_MARKERS, labels cut to MAX_MARKER_LABEL.
export const MARKERS_SQL = `select w.config->'dashboard'->'timeline_markers' markers from career.person_workspace w where w.person_id=$1`;
export const MAX_MARKERS = 8, MAX_MARKER_LABEL = 60;
export function timelineMarkers(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(m => isDay(m?.day) && typeof m.label === 'string' && m.label.trim())
    .slice(0, MAX_MARKERS).map(m => ({day: m.day, label: m.label.trim().slice(0, MAX_MARKER_LABEL)}));
}

export async function timelineView(sql, person, {now = Date.now()} = {}) {
  const today = utcDay(now);
  const [first] = await sql.unsafe(START_SQL, [person]);
  const start = timelineStart(first?.day, today);
  const rows = await sql.unsafe(TIMELINE_SQL, [person, start]);
  const timeline = buildTimeline(rows, {today, start});
  // Markers are decoration: a failure leaves them out and keeps the charts.
  try {
    const [row] = await sql.unsafe(MARKERS_SQL, [person]);
    timeline.markers = timelineMarkers(row?.markers);
  } catch (e) {
    console.error('applygo_dashboard_timeline_markers', e?.message || e);
    timeline.markers = [];
  }
  return timeline;
}
