-- Issue #1273: make a fully accounted ats_ingest_v1 sweep completable.
--
-- career.search_run_telemetry_ready compared every candidate decision for the
-- run with the deep_review funnel metric. review_candidates_batch writes a
-- decision for each evaluated candidate, including hard-filter and
-- light-screen exits (metadata.stage), so a real sweep could never pass.
-- The gate now counts only the deep-review pool: selected decisions plus
-- decisions whose stage is deep_review, official_verify or unrecorded.
-- Source accounting is unchanged; search_run_official_source_coverage already
-- accepts a latest same-run deferred/skipped method row with a reason.

create or replace function career.search_run_telemetry_ready(p_run_id uuid)
returns boolean
language sql
stable
set search_path to 'career','public','pg_temp'
as $function$
  with r as (
    select id, status, summary
    from career.search_run
    where id = p_run_id
  ),
  d as (
    select candidate_count
    from career.search_funnel_metric
    where run_id = p_run_id and stage = 'deep_review'
    order by created_at desc
    limit 1
  ),
  c as (
    select
      count(*)::int as total_count,
      count(*) filter (where decision='selected')::int as selected_count,
      count(*) filter (where decision='deferred')::int as deferred_count,
      count(*) filter (
        where decision not in ('selected','deferred')
           or selection_dimensions is null
           or jsonb_typeof(selection_dimensions) <> 'object'
           or selection_dimensions = '{}'::jsonb
           or (
             decision = 'selected'
             and not (
               ((selection_dimensions ? 'fit') and jsonb_typeof(selection_dimensions->'fit') = 'number')
               or ((selection_dimensions ? 'fit_score') and jsonb_typeof(selection_dimensions->'fit_score') = 'number')
             )
           )
           or (
             decision = 'deferred'
             and coalesce(
               nullif(decision_reason,''),
               nullif(selection_dimensions->>'review_value','')
             ) is null
           )
      )::int as missing_dimensions_count
    from career.search_candidate_decision
    where run_id = p_run_id
      -- Deep-review pool only: hard-filter and light-screen exits recorded by
      -- review_candidates_batch are not deep-review decisions. Rows without a
      -- stage (pre-batch writers) stay in the pool. Mirrors completion.ts.
      and (
        decision = 'selected'
        or coalesce(metadata->>'stage', selection_dimensions->>'stage', '')
           not in ('hard_filter','light_screen')
      )
  ),
  sc as (
    select career.search_run_official_source_coverage(p_run_id,80) as v
  )
  select
    exists(select 1 from career.search_run_method m where m.run_id=p_run_id)
    and not exists(
      select 1
      from (values ('retrieved'),('hard_filter'),('light_screen'),('deep_review'),('official_verify'),('recommended')) required(stage)
      where not exists (
        select 1 from career.search_funnel_metric f
        where f.run_id=p_run_id and f.stage=required.stage
      )
    )
    and exists(
      select 1
      from r cross join d cross join c cross join sc
      where summary ?& array[
        'deep_review_count',
        'deep_review_persisted_count',
        'deep_review_persistence_gap',
        'deep_review_eligible_count',
        'deep_review_selected_count',
        'deep_review_deferred_count',
        'deep_review_selection_dimensions',
        'deep_review_deferred_sample'
      ]
      and (summary->>'deep_review_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_persisted_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_persistence_gap') ~ '^[0-9]+$'
      and (summary->>'deep_review_eligible_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_selected_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_deferred_count') ~ '^[0-9]+$'
      and (summary->>'deep_review_count')::int = d.candidate_count
      and (summary->>'deep_review_persisted_count')::int = d.candidate_count
      and (summary->>'deep_review_persistence_gap')::int = 0
      and (summary->>'deep_review_eligible_count')::int = d.candidate_count
      and (summary->>'deep_review_selected_count')::int
          + (summary->>'deep_review_deferred_count')::int
          = (summary->>'deep_review_eligible_count')::int
      and jsonb_typeof(summary->'deep_review_selection_dimensions') in ('array','object')
      and jsonb_typeof(summary->'deep_review_deferred_sample') = 'array'
      and (
        (summary->>'deep_review_deferred_count')::int = 0
        or jsonb_array_length(summary->'deep_review_deferred_sample') > 0
      )
      and c.total_count = (summary->>'deep_review_eligible_count')::int
      and c.selected_count = (summary->>'deep_review_selected_count')::int
      and c.deferred_count = (summary->>'deep_review_deferred_count')::int
      and c.missing_dimensions_count = 0
      and coalesce((sc.v->>'unaccounted_count')::int,0) = 0
      and coalesce((sc.v->>'deferred_missing_reason_count')::int,0) = 0
      and coalesce((sc.v->>'accounted_source_count')::int,0)
          = coalesce((sc.v->>'eligible_source_count')::int,0)
      and coalesce((sc.v->>'attempted_source_count')::int,0)
          + coalesce((sc.v->>'deferred_source_count')::int,0)
          = coalesce((sc.v->>'eligible_source_count')::int,0)
    );
$function$;


comment on function career.search_run_telemetry_ready(uuid) is
'Completion telemetry gate. Requires full source accounting (attempted, or deferred/skipped with a reason) and deep-review persistence. The deep-review pool is selected decisions plus decisions at or after deep review; hard_filter and light_screen exits are excluded. The pool must partition into selected plus deferred and equal the deep_review funnel count.';
