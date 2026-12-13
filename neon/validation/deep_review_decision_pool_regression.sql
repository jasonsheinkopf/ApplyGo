-- ApplyGo completable-sweep regression (#1273).
-- Transactional like smoke_test.sql: every fixture row is rolled back.
--
-- Proves at the database layer that:
--   * hard_filter and light_screen exits recorded by review_candidates_batch do
--     not count toward the deep-review telemetry gate;
--   * a realistic mix of stage decisions passes the gate and the completed
--     status trigger;
--   * an assigned API source deferred with a reason is accounted, while one
--     without any method row, or deferred without a reason, still blocks;
--   * an extra deep-review decision or a selected early-stage decision still
--     breaks the selected + deferred = deep_review partition.

begin;

do $$
declare
  v_p text := '__applygo_pool_p__';
  v_t0 timestamptz := now() - interval '2 days';
  v_company uuid;
  v_src uuid[] := '{}';
  v_run uuid;
  v_summary jsonb;
  i int;
begin
  insert into career.person(id,full_name) values (v_p,'Pool Fixture');
  for i in 1..2 loop
    insert into career.company(canonical_name,normalized_name,created_at)
      values (format('Pool Employer %s',i),format('__pool_%s',i),v_t0) returning id into v_company;
    insert into career.person_company_watch(person_id,company_id,priority,active,created_at)
      values (v_p,v_company,50,true,v_t0);
    insert into career.company_job_source(company_id,provider_key,tenant_key,retrieval_mode,priority,active,created_at)
      values (v_company,'greenhouse',format('pool-%s',i),'public_api',90,true,v_t0) returning id into v_company;
    v_src := v_src || v_company;
  end loop;

  insert into career.search_run(person_id,started_at,summary)
    values (v_p,now(),'{"ingestion_contract":"ats_ingest_v1"}') returning id into v_run;
  perform career.assign_search_run_sources(v_run,array['greenhouse'],0,12,80);

  -- Source 1 was ingested; source 2 was deferred with a recorded reason.
  insert into career.search_run_method(run_id,method_key,company_job_source_id,details) values
    (v_run,'direct_ats_watchlist',v_src[1],'{"execution_status":"attempted","result_status":"succeeded"}'),
    (v_run,'direct_ats_watchlist',v_src[2],'{"execution_status":"deferred","defer_reason":"fixture: provider HTTP 546 after bounded retries"}');

  insert into career.search_funnel_metric(run_id,stage,candidate_count) values
    (v_run,'retrieved',10),(v_run,'hard_filter',6),(v_run,'light_screen',3),
    (v_run,'deep_review',3),(v_run,'official_verify',1),(v_run,'recommended',1),(v_run,'persisted',1);

  -- Shapes written by review_candidates_batch: 4 hard-filter exits,
  -- 3 light-screen exits, 2 deep-review deferrals, 1 verified selection.
  insert into career.search_candidate_decision(run_id,candidate_key,decision,selection_dimensions,decision_reason,metadata)
  select v_run,format('hf-%s',g),'deferred',jsonb_build_object('outcome','rejected','stage','hard_filter','fit',null),
         'fixture: location policy',jsonb_build_object('stage','hard_filter')
  from generate_series(1,4) g
  union all
  select v_run,format('ls-%s',g),'deferred',jsonb_build_object('outcome','rejected','stage','light_screen','fit',20),
         'fixture: weak role family',jsonb_build_object('stage','light_screen')
  from generate_series(1,3) g
  union all
  select v_run,format('dr-%s',g),'deferred',jsonb_build_object('outcome','deferred','stage','deep_review','fit',60),
         'fixture: lower review value',jsonb_build_object('stage','deep_review')
  from generate_series(1,2) g
  union all
  select v_run,'ov-1','selected',jsonb_build_object('outcome','recommended','stage','official_verify','fit',88),
         'fixture: verified strong fit',jsonb_build_object('stage','official_verify');

  -- The summary completion.ts derives from the deep-review pool.
  v_summary := jsonb_build_object(
    'deep_review_count',3,'deep_review_persisted_count',3,'deep_review_persistence_gap',0,
    'deep_review_eligible_count',3,'deep_review_selected_count',1,'deep_review_deferred_count',2,
    'deep_review_selection_dimensions',jsonb_build_array('outcome','stage','fit'),
    'deep_review_deferred_sample',jsonb_build_array(jsonb_build_object('candidate_key','dr-1','reason','fixture: lower review value')));
  update career.search_run set summary=summary||v_summary where id=v_run;

  assert (career.search_run_official_source_coverage(v_run,80)->>'unaccounted_count')::int=0,
    'a reasoned API deferral must count as accounted';
  assert career.search_run_telemetry_ready(v_run),
    'a realistic mix of stage decisions with one reasoned API deferral must pass the gate';

  -- An extra deep-review decision breaks the partition.
  insert into career.search_candidate_decision(run_id,candidate_key,decision,selection_dimensions,decision_reason,metadata)
    values (v_run,'dr-extra','deferred','{"stage":"deep_review","fit":50}','fixture','{"stage":"deep_review"}');
  assert not career.search_run_telemetry_ready(v_run), 'an extra deep-review decision must break the gate';
  delete from career.search_candidate_decision where run_id=v_run and candidate_key='dr-extra';

  -- A selection is always in the pool, whatever stage it claims.
  update career.search_candidate_decision
    set decision='selected',selection_dimensions=selection_dimensions||'{"fit":90}'
    where run_id=v_run and candidate_key='hf-1';
  assert not career.search_run_telemetry_ready(v_run), 'a selected early-stage decision must stay in the pool';
  update career.search_candidate_decision
    set decision='deferred',selection_dimensions=selection_dimensions||'{"fit":null}'
    where run_id=v_run and candidate_key='hf-1';

  -- Rows without a stage (pre-batch writers) remain deep-review decisions.
  update career.search_candidate_decision set metadata='{}',selection_dimensions='{"fit":60}'
    where run_id=v_run and candidate_key like 'dr-%';
  assert career.search_run_telemetry_ready(v_run), 'stage-less decisions must remain in the deep-review pool';

  -- A deferral without a reason is not accounting.
  update career.search_run_method set details='{"execution_status":"deferred"}'
    where run_id=v_run and company_job_source_id=v_src[2];
  assert not career.search_run_telemetry_ready(v_run), 'an API deferral without a reason must block';

  -- A silently omitted source still blocks.
  delete from career.search_run_method where run_id=v_run and company_job_source_id=v_src[2];
  assert (career.search_run_official_source_coverage(v_run,80)->>'api_unaccounted_count')::int=1,
    'an omitted API source must be unaccounted';
  assert not career.search_run_telemetry_ready(v_run), 'an unaccounted API source must block';

  -- Restore the reasoned deferral; the completed status trigger accepts the run.
  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    values (v_run,'direct_ats_watchlist',v_src[2],'{"execution_status":"deferred","defer_reason":"fixture: provider HTTP 546 after bounded retries"}');
  update career.search_run set status='completed',completed_at=now() where id=v_run;

  raise notice 'ApplyGo deep-review decision pool regression passed';
end;
$$;

rollback;
