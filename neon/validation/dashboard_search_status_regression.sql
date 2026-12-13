-- ApplyGo dashboard search status regression (#124). Transactional like
-- smoke_test.sql: every fixture row is rolled back.
--
-- Proves that career.applygo_dashboard_search_status and the device snapshot:
--   * distinguish a resumable running sweep from one whose sources are all
--     accounted (never claimed closable), with manual-lane gaps kept open, a closed
--     run, a legacy run without a frozen assignment, and a person with no run;
--   * count ATS sources as succeeded-with-jobs, succeeded-empty, failed
--     (unknown coverage) and remaining, using the latest receipt per source
--     like get_run_ingestion;
--   * count pending reviews and the backlog guard on the same basis as the
--     ingestion guard (> 25 blocks);
--   * report persisted deep-review decisions and funnel counts;
--   * never mix another person's receipts, jobs or runs into the result.

begin;

do $$
declare
  a text := '__dash_status_a__';
  b text := '__dash_status_b__';
  s1 uuid := '00000000-0000-4000-8000-0000000000d1';
  s2 uuid := '00000000-0000-4000-8000-0000000000d2';
  s3 uuid := '00000000-0000-4000-8000-0000000000d3';
  s4 uuid := '00000000-0000-4000-8000-0000000000d4';
  run_a uuid; run_b uuid; run_legacy uuid;
  j1 uuid; j2 uuid; j_old uuid; j_b uuid;
  backlog uuid[];
  st jsonb;
  snap jsonb;
begin
  insert into career.person(id, full_name) values (a, 'Status Fixture A'), (b, 'Status Fixture B');
  -- Receipts reference ATS sources by ID only, so no catalog rows are needed.

  -- 1. No run yet.
  st := career.applygo_dashboard_search_status(a);
  assert st->>'state' = 'none', 'person without a run must report state none';

  -- Person A: frozen assignment of four ATS sources, no manual lane.
  -- The freeze trigger only accepts an assignment written in the assigning
  -- context, as assign_search_run_sources does.
  insert into career.search_run(person_id, status, started_at) values (a, 'running', now() - interval '2 hours') returning id into run_a;
  perform set_config('applygo.assigning_run_sources', run_a::text, true);
  update career.search_run set summary = jsonb_build_object('source_assignment', jsonb_build_object(
           'scope_contract', 'frozen_run_assignment_v1',
           'api_source_ids', jsonb_build_array(s1, s2, s3, s4), 'manual_source_ids', '[]'::jsonb))
  where id = run_a;

  insert into career.job_posting(person_id, company, title, status, description_snapshot)
  values (a, 'Status Fixture Co', 'Old candidate', 'shadow_candidate', '{"_ats_pending_review":"true"}') returning id into j_old;
  insert into career.job_posting(person_id, company, title, status, description_snapshot)
  values (a, 'Status Fixture Co', 'Engineer 1', 'shadow_candidate', '{"_ats_pending_review":"true"}') returning id into j1;
  insert into career.job_posting(person_id, company, title, status, description_snapshot)
  values (a, 'Status Fixture Co', 'Engineer 2', 'shadow_candidate', '{"_ats_pending_review":"false"}') returning id into j2;

  -- First call: s1 succeeded with an older candidate set; s3 failed.
  insert into career.mcp_operation(person_id, tool, request_id, input_hash, result, created_at)
  values (a, 'ingest_ats_sources', 'r1', 'h1', jsonb_build_object('run_id', run_a, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s1, 'company', 'Status Fixture Co', 'result_status', 'succeeded', 'live_postings_observed', 1, 'candidate_ids', jsonb_build_array(j_old)),
            jsonb_build_object('source_id', s3, 'company', 'Status Fixture Co', 'result_status', 'failed', 'error', 'ats_retrieval_failed', 'live_postings_observed', 0, 'candidate_ids', '[]'::jsonb))),
          now() - interval '90 minutes');
  -- Repeat ingestion of s1 replaces its receipt; s2 succeeded with zero postings.
  insert into career.mcp_operation(person_id, tool, request_id, input_hash, result, created_at)
  values (a, 'ingest_ats_sources', 'r2', 'h2', jsonb_build_object('run_id', run_a, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s1, 'company', 'Status Fixture Co', 'result_status', 'succeeded', 'live_postings_observed', 2, 'candidate_ids', jsonb_build_array(j1, j2)),
            jsonb_build_object('source_id', s2, 'company', 'Status Fixture Co', 'result_status', 'succeeded', 'live_postings_observed', 0, 'candidate_ids', '[]'::jsonb))),
          now() - interval '80 minutes');

  insert into career.search_candidate_decision(run_id, job_posting_id, candidate_key, decision)
  values (run_a, j1, 'k1', 'selected'), (run_a, j2, 'k2', 'deferred');
  insert into career.search_funnel_metric(run_id, stage, candidate_count) values (run_a, 'light_screen', 2), (run_a, 'deep_review', 1);

  -- Person B: own run whose receipt names A's run id and A's job; must not leak.
  insert into career.search_run(person_id, status) values (b, 'running') returning id into run_b;
  perform set_config('applygo.assigning_run_sources', run_b::text, true);
  update career.search_run set summary = jsonb_build_object('source_assignment', jsonb_build_object(
           'scope_contract', 'frozen_run_assignment_v1', 'api_source_ids', jsonb_build_array(s1), 'manual_source_ids', '[]'::jsonb))
  where id = run_b;
  perform set_config('applygo.assigning_run_sources', '', true);
  update career.search_run set status = 'blocked', completed_at = now() where id = run_b;
  insert into career.job_posting(person_id, company, title, status, description_snapshot)
  values (b, 'Status Fixture Co', 'B job', 'shadow_candidate', '{"_ats_pending_review":"true"}') returning id into j_b;
  insert into career.mcp_operation(person_id, tool, request_id, input_hash, result)
  values (b, 'ingest_ats_sources', 'rb1', 'hb1', jsonb_build_object('run_id', run_a, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s4, 'result_status', 'succeeded', 'live_postings_observed', 1, 'candidate_ids', jsonb_build_array(j_b))))),
         (b, 'ingest_ats_sources', 'rb2', 'hb2', jsonb_build_object('run_id', run_b, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s1, 'result_status', 'succeeded', 'live_postings_observed', 1, 'candidate_ids', jsonb_build_array(j_b, j1)))));

  -- 2. Running with work left: resumable, coverage counted per category.
  st := career.applygo_dashboard_search_status(a);
  assert st->>'person_id' = a and st->>'run_id' = run_a::text, 'status must describe A''s latest run';
  assert st->>'state' = 'running_resumable', format('expected running_resumable, got %s', st->>'state');
  assert (st->'api'->>'assigned')::int = 4, 'four assigned ATS sources';
  assert (st->'api'->>'attempted')::int = 3, format('B''s receipt must not count as an attempt: %s', st->'api');
  assert (st->'api'->>'succeeded_with_jobs')::int = 1, 'one source succeeded with postings';
  assert (st->'api'->>'succeeded_empty')::int = 1, 'an empty success must be its own category';
  assert (st->'api'->>'failed_unknown_coverage')::int = 1, 'a failed source is unknown coverage, not empty';
  assert (st->'api'->>'remaining')::int = 1, 'one source not yet attempted';
  assert (st->'api'->>'live_postings_observed')::int = 2, 'latest receipt per source only';
  assert st->'api'->'failed_sources'->0->>'source_id' = s3::text, 'failed source is listed';
  assert st->'outstanding' ? 'api_sources_failed_unknown_coverage' and st->'outstanding' ? 'api_sources_remaining' and st->'outstanding' ? 'pending_reviews',
    format('outstanding work lists remaining, pending and failed (unknown coverage): %s', st->'outstanding');
  assert (st->>'candidates')::int = 2, 'candidates come from the latest receipt per source';
  assert (st->>'pending_reviews')::int = 1, format('pending reviews match the ingestion guard basis: %s', st->>'pending_reviews');
  assert (st->'backlog_guard'->>'blocking_ingestion')::boolean = false, 'one pending review does not block';
  assert (st->>'coverage_complete')::boolean = false, 'failed and remaining sources mean coverage is incomplete';
  assert (st->'decisions'->>'selected')::int = 1 and (st->'decisions'->>'deferred')::int = 1, 'persisted decisions are counted';
  assert (st->'funnel'->>'deep_review')::int = 1, 'funnel counts are reported';
  assert (st->'manual'->>'assigned')::int = 0 and (st->'manual'->>'unaccounted')::int = 0, 'no manual lane assigned';

  -- 3. Backlog guard: more than 25 pending candidates in this run blocks ingestion.
  with ins as (
    insert into career.job_posting(person_id, company, title, status, description_snapshot)
    select a, 'Status Fixture Co', 'Backlog ' || g, 'shadow_candidate', '{"_ats_pending_review":"true"}'
    from generate_series(1, 25) g returning id)
  select array_agg(id) into backlog from ins;
  insert into career.mcp_operation(person_id, tool, request_id, input_hash, result, created_at)
  values (a, 'ingest_ats_sources', 'r3', 'h3', jsonb_build_object('run_id', run_a, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s4, 'result_status', 'succeeded', 'live_postings_observed', 25, 'candidate_ids', to_jsonb(backlog)))),
          now() - interval '70 minutes');
  st := career.applygo_dashboard_search_status(a);
  assert (st->>'pending_reviews')::int = 26, format('26 pending reviews expected, got %s', st->>'pending_reviews');
  assert (st->'backlog_guard'->>'blocking_ingestion')::boolean, '26 pending reviews block more ingestion';
  assert (st->'api'->>'remaining')::int = 0, 'all sources attempted';
  assert st->>'state' = 'running_resumable', 'pending reviews keep the run resumable';

  -- 4. Reviews persisted and failed source retried: all sources accounted (not "ready to close").
  update career.job_posting set description_snapshot = description_snapshot || '{"_ats_pending_review":"false"}' where person_id = a;
  insert into career.mcp_operation(person_id, tool, request_id, input_hash, result, created_at)
  values (a, 'ingest_ats_sources', 'r4', 'h4', jsonb_build_object('run_id', run_a, 'source_results', jsonb_build_array(
            jsonb_build_object('source_id', s3, 'result_status', 'succeeded', 'live_postings_observed', 0, 'candidate_ids', '[]'::jsonb))),
          now() - interval '60 minutes');
  st := career.applygo_dashboard_search_status(a);
  assert st->>'state' = 'running_sources_accounted', format('expected running_sources_accounted, got %s', st->>'state');
  assert st->'outstanding' = '[]'::jsonb, format('nothing outstanding: %s', st->'outstanding');
  assert (st->>'coverage_complete')::boolean, 'all sources succeeded and none remain';
  assert (st->'api'->>'succeeded_empty')::int = 2, 'retried source succeeded empty';

  -- 4b. API covered and no pending reviews, but the manual lane is not: an
  --     unaccounted official page, then a deferral without a reason, keep the
  --     run resumable; a reasoned deferral accounts for it.
  declare
    c text := '__dash_status_c__'; run_c uuid; co uuid; m1 uuid;
  begin
    insert into career.person(id, full_name) values (c, 'Status Fixture C');
    insert into career.company(canonical_name, normalized_name) values ('Status Manual Co', '__status_manual_co__') returning id into co;
    insert into career.company_job_source(company_id, provider_key, tenant_key, retrieval_mode) values (co, 'official_site', '__st_manual__', 'official_page') returning id into m1;
    insert into career.search_run(person_id, status) values (c, 'running') returning id into run_c;
    perform set_config('applygo.assigning_run_sources', run_c::text, true);
    update career.search_run set summary = jsonb_build_object('source_assignment', jsonb_build_object(
             'scope_contract', 'frozen_run_assignment_v1', 'api_source_ids', '[]'::jsonb, 'manual_source_ids', jsonb_build_array(m1)))
    where id = run_c;
    perform set_config('applygo.assigning_run_sources', '', true);
    st := career.applygo_dashboard_search_status(c);
    assert (st->'api'->>'remaining')::int = 0 and (st->>'pending_reviews')::int = 0, 'API covered, nothing pending';
    assert st->>'state' = 'running_resumable' and st->'outstanding' ? 'manual_sources_unaccounted',
      format('an unaccounted official page keeps the run open: %s', st);
    insert into career.search_run_method(run_id, method_key, company_job_source_id, details)
    values (run_c, 'official_page_fallback', m1, '{"execution_status":"deferred"}');
    st := career.applygo_dashboard_search_status(c);
    assert st->>'state' = 'running_resumable' and st->'outstanding' ? 'manual_deferrals_missing_reason',
      format('a deferral without a reason keeps the run open: %s', st);
    update career.search_run_method set details = '{"execution_status":"deferred","defer_reason":"fixture: login required"}' where run_id = run_c;
    st := career.applygo_dashboard_search_status(c);
    assert st->>'state' = 'running_sources_accounted' and st->'outstanding' = '[]'::jsonb, format('a reasoned deferral accounts for it: %s', st);
  end;

  -- 5. Closed runs report their persisted status.
  update career.search_run set status = 'partial', completed_at = now() where id = run_a;
  st := career.applygo_dashboard_search_status(a);
  assert st->>'state' = 'partial' and st->>'completed_at' is not null, 'partial run is reported as partial';

  -- 6. Person B's view contains only B.
  st := career.applygo_dashboard_search_status(b);
  assert st->>'run_id' = run_b::text and st->>'state' = 'blocked', 'B sees its own blocked run';
  assert (st->>'candidates')::int = 1, format('A''s job must not count for B: %s', st->>'candidates');

  -- 7. Legacy run without a frozen assignment: coverage is not tracked.
  insert into career.search_run(person_id, status, summary) values (a, 'running', '{}') returning id into run_legacy;
  st := career.applygo_dashboard_search_status(a);
  assert st->>'run_id' = run_legacy::text and st->>'state' = 'running', 'legacy running run';
  assert (st->>'coverage_tracked')::boolean = false and st->'api' = 'null'::jsonb, 'legacy runs do not claim ATS coverage';

  -- 8. Device snapshot carries search_status for the selected person only.
  insert into career.dashboard_device(credential_hash, person_ids) values ('__dash_status_dev_b__', array[b]);
  insert into career.dashboard_access(person_id, token_hash, active) values (b, '__dash_status_dev_b__', true);
  snap := public.applygo_dashboard_snapshot_for_device('__dash_status_dev_b__', null);
  assert snap->'search_status'->>'person_id' = b, 'device snapshot status is the selected person';
  snap := public.applygo_dashboard_snapshot_for_device('__dash_status_dev_b__', a);
  assert snap->>'selected_person_id' = b and snap->'search_status'->>'person_id' = b,
    'a device cannot select a person it is not authorized for';
  assert public.applygo_dashboard_snapshot_for_device('__dash_status_unknown__', null) is null, 'unknown device gets nothing';

  raise notice 'ApplyGo dashboard search status regression passed';
end;
$$;

rollback;
