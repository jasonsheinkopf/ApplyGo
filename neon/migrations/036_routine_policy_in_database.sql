-- Installation settings and routine policy live in the database, not in GitHub
-- variables, private files or scheduled-task prompts.
--
-- Installation-wide settings are career.meta keys. Each value is JSON with this
-- shape; the ApplyGo MCP tools get_installation_settings and
-- update_installation_settings (neon/functions/src/applygo-mcp/installation-settings.mjs)
-- read and validate them:
--
--   sweep_policy              {"max_runs_per_day": 2, "min_run_gap_hours": 10, "concurrency": 6}
--                             The scheduled sweep's run cap and parallel ingest calls.
--                             max_runs_per_day 0-24 and min_run_gap_hours 0-168 (0 turns
--                             that limit off); concurrency 1-16.
--   cost_alerts               {"thresholds_usd": [20, 30, 40], "spike_gb": 15}
--                             Projected monthly dollars that alert, and the 24-hour data
--                             transfer jump in GB that alerts.
--   application_log_sheet_id  "<spreadsheet ID>" (optional): the application log the apply
--                             stage appends a row to. Not set: no log row is written.
--   watchdog_tasks            [{"title": "<scheduled task title>", "id": "<task ID>"}, ...]
--                             The scheduled tasks the routines' watchdog reports on (id is
--                             optional). Not set or []: the watchdog checks nothing and says so.
--   default_person_id         "<person_id>" (migration 028): the installation's owner, whom
--                             routines report to.
--   default_timezone          "<IANA time zone>" (migration 028).
--
-- Per-person settings stay on the person's own rows:
--   person_workspace.config.search.scheduled_sweep   true: the scheduled job-board sweep
--       covers this active person. Absent or false: it does not.
--   job_search_profile.ranking_policy.recommend_min_fit, .fresh_recommend_min_fit (0-100)
--       and .fresh_days (1-60): the fit a job needs to be recommended, and a lower fit
--       allowed for a job first published within fresh_days. Absent: no number is set and
--       the reviewer decides on the person's other gates.
--   job_search_profile.negative_filters ("employer exclusion: <name> (<note>)" entries) and
--   job_search_profile.compensation.range_max_min_usd hold excluded employers and the pay
--   floor (existing columns).
--
-- What this migration changes:
--   1. Inserts the product defaults for sweep_policy and cost_alerts when the key is not
--      set. They are the same for every installation (no personal value) and match the
--      code's fallbacks. An existing value is never changed.
--   2. Adds career.scheduled_sweep_person_ids(): the active people the scheduled sweep
--      covers, in person_id order.
--   3. Redefines career.log_applygo_watchdog_reenable (last defined in 028): the allowed
--      task titles come from career.meta watchdog_tasks instead of four fixed titles.
--      With no list it logs nothing, returns null and says so in a notice. Signature,
--      owner and grants are unchanged.
--
-- Idempotent and additive: no table or column changes, no person data written or deleted.

insert into career.meta (key, value)
values
  ('sweep_policy', '{"max_runs_per_day": 2, "min_run_gap_hours": 10, "concurrency": 6}'::jsonb),
  ('cost_alerts', '{"thresholds_usd": [20, 30, 40], "spike_gb": 15}'::jsonb)
on conflict (key) do nothing;

-- The active people the scheduled sweep covers: person_workspace.active and
-- config.search.scheduled_sweep = true. An empty array when nobody is marked.
create or replace function career.scheduled_sweep_person_ids()
 returns text[]
 language sql
 stable
 set search_path to 'career', 'pg_temp'
as $function$
  select coalesce(array_agg(w.person_id order by w.person_id), '{}'::text[])
  from career.person_workspace w
  where w.active
    and jsonb_typeof(w.config #> '{search,scheduled_sweep}') = 'boolean'
    and (w.config #>> '{search,scheduled_sweep}')::boolean
$function$;

CREATE OR REPLACE FUNCTION career.log_applygo_watchdog_reenable(p_task_title text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'career', 'pg_temp'
AS $function$
declare
  v_id bigint;
  v_person text := career.default_person_id();
  v_tasks jsonb;
begin
  select m.value into v_tasks from career.meta m where m.key = 'watchdog_tasks';
  if v_tasks is null or jsonb_typeof(v_tasks) <> 'array' or jsonb_array_length(v_tasks) = 0 then
    raise notice 'no watchdog tasks configured (career.meta watchdog_tasks); nothing checked or logged';
    return null;
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_tasks) t(task)
    where (jsonb_typeof(t.task) = 'string' and t.task #>> '{}' = p_task_title)
       or (jsonb_typeof(t.task) = 'object' and (t.task->>'title' = p_task_title or t.task->>'id' = p_task_title))
  ) then
    raise exception 'not a watchdog task (career.meta watchdog_tasks): %', p_task_title using errcode = '22023';
  end if;
  if v_person is null then
    raise exception 'no default person: set career.meta default_person_id' using errcode = '22023';
  end if;

  insert into career.change_log(
    person_id, entity_type, change_type, summary, source_context
  ) values (
    v_person,
    'automation',
    'reenabled',
    p_task_title || ' re-enabled by reliability watchdog',
    'reliability watchdog'
  ) returning id into v_id;

  return v_id;
end;
$function$
;

-- Least privilege, as for 028's helpers: no PUBLIC or browser-role access; the runtime
-- roles may call the new function.
revoke all on function career.scheduled_sweep_person_ids() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function career.scheduled_sweep_person_ids() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function career.scheduled_sweep_person_ids() from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    execute 'grant execute on function career.scheduled_sweep_person_ids() to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname='applygo_runtime') then
    execute 'grant execute on function career.scheduled_sweep_person_ids() to applygo_runtime';
  end if;
end;
$$;
