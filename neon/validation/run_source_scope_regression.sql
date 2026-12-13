-- ApplyGo frozen run source-scope regression (frozen_run_assignment_v1).
-- Transactional like smoke_test.sql: every fixture row is rolled back.
--
-- Proves at the database layer that:
--   * a large watched catalog does not enlarge a run (12 assigned of 40+);
--   * the assignment is frozen: catalog growth, summary overwrites, and
--     injected assignments cannot change it;
--   * get_run.source_coverage.unaccounted_source_ids is exactly the assigned
--     ATS work set and drains 8 + 4;
--   * completion is evaluated against the assigned universe, not the catalog;
--   * rotation moves to unattempted sources in the next run;
--   * one person's open or partial run cannot block another person's run.

begin;

do $$
declare
  v_a text := '__applygo_scope_a__';
  v_b text := '__applygo_scope_b__';
  v_providers text[] := array['greenhouse','lever','ashby'];
  v_t0 timestamptz := now() - interval '2 days';
  v_company uuid;
  v_source uuid;
  v_run_a1 uuid; v_run_a2 uuid; v_run_a_old uuid; v_run_b uuid; v_injected uuid;
  v_assign jsonb; v_again jsonb; v_cov jsonb; v_b_assign jsonb;
  v_api text[]; v_api2 text[]; v_b_api text[];
  v_catalog_a text[]; v_catalog_b text[];
  i int;
begin
  insert into career.person(id,full_name) values (v_a,'Scope Fixture A'),(v_b,'Scope Fixture B');

  -- Person A: 40 supported public_api sources, 5 unsupported-provider APIs,
  -- 3 high-priority official pages, and 2 low-priority official pages.
  for i in 1..50 loop
    insert into career.company(canonical_name,normalized_name,created_at)
      values (format('Scope A Employer %s',lpad(i::text,2,'0')),format('__scope_a_%s',i),v_t0) returning id into v_company;
    insert into career.person_company_watch(person_id,company_id,priority,active,created_at)
      values (v_a,v_company,50,true,v_t0);
    insert into career.company_job_source(company_id,provider_key,tenant_key,retrieval_mode,priority,active,created_at)
      values (v_company,
              case when i<=40 then v_providers[1+(i%3)] when i<=45 then 'workday' else 'official_site' end,
              format('scope-a-%s',i),
              case when i<=45 then 'public_api' else 'official_page' end,
              case when i between 49 and 50 then 10 else 90 end,
              true,v_t0);
  end loop;

  -- Person B: exactly 12 supported public_api sources of their own.
  for i in 1..12 loop
    insert into career.company(canonical_name,normalized_name,created_at)
      values (format('Scope B Employer %s',lpad(i::text,2,'0')),format('__scope_b_%s',i),v_t0) returning id into v_company;
    insert into career.person_company_watch(person_id,company_id,priority,active,created_at)
      values (v_b,v_company,50,true,v_t0);
    insert into career.company_job_source(company_id,provider_key,tenant_key,retrieval_mode,priority,active,created_at)
      values (v_company,'greenhouse',format('scope-b-%s',i),'public_api',90,true,v_t0);
  end loop;

  select array_agg(s.id::text) into v_catalog_a
  from career.company_job_source s join career.person_company_watch w on w.company_id=s.company_id
  where w.person_id=v_a and s.retrieval_mode='public_api' and s.provider_key=any(v_providers);
  select array_agg(s.id::text) into v_catalog_b
  from career.company_job_source s join career.person_company_watch w on w.company_id=s.company_id
  where w.person_id=v_b;
  assert cardinality(v_catalog_a)=40, 'fixture: person A must have 40 supported API sources';

  ---------------------------------------------------------------------------
  -- 1. Large catalog does not enlarge the run: exactly 12 assigned.
  insert into career.search_run(person_id,started_at,summary)
    values (v_a,now(),'{"ingestion_contract":"ats_ingest_v1"}') returning id into v_run_a1;
  v_assign := career.assign_search_run_sources(v_run_a1,v_providers,12,12,80);
  select array_agg(x) into v_api from jsonb_array_elements_text(v_assign->'api_source_ids') x;
  assert v_assign->>'contract'='frozen_run_assignment_v1', 'assignment contract must be frozen_run_assignment_v1';
  assert cardinality(v_api)=12, format('expected 12 assigned API sources, got %s', cardinality(v_api));
  assert v_api <@ v_catalog_a, 'assigned API sources must come from the person''s supported public_api catalog';
  assert jsonb_array_length(v_assign->'manual_source_ids')=3, 'manual lane must be the 3 high-priority official pages';

  -- 2. Frozen: re-assign, catalog growth, overwrite, and removal cannot change it.
  insert into career.company(canonical_name,normalized_name,created_at)
    values ('Scope A Late Employer','__scope_a_late',v_t0) returning id into v_company;
  insert into career.person_company_watch(person_id,company_id,priority,active,created_at) values (v_a,v_company,100,true,v_t0);
  insert into career.company_job_source(company_id,provider_key,tenant_key,retrieval_mode,priority,active,created_at)
    values (v_company,'greenhouse','scope-a-late','public_api',100,true,v_t0) returning id into v_source;
  v_again := career.assign_search_run_sources(v_run_a1,v_providers,50,50,0);
  assert v_again=v_assign, 'a second assign call must return the original frozen assignment';
  update career.search_run set summary = summary || '{"source_assignment":{"api_source_ids":[]}}' where id=v_run_a1;
  update career.search_run set summary = '{}'::jsonb where id=v_run_a1;
  select summary->'source_assignment' into v_again from career.search_run where id=v_run_a1;
  assert v_again=v_assign, 'summary writes must not alter or remove the frozen assignment';

  insert into career.search_run(person_id,summary)
    values (v_a, jsonb_build_object('source_assignment', jsonb_build_object('api_source_ids', to_jsonb(v_catalog_a))))
    returning id into v_injected;
  assert not exists(select 1 from career.search_run where id=v_injected and summary ? 'source_assignment'),
    'callers must not be able to inject a source assignment at insert';
  update career.search_run set status='partial', completed_at=now() where id=v_injected;

  -- 3. Coverage reports exactly the assigned ATS work set and drains 8 + 4.
  v_cov := career.search_run_official_source_coverage(v_run_a1,80);
  assert v_cov->>'scope_contract'='frozen_run_assignment_v1', 'coverage must use the frozen contract';
  assert v_cov->'unaccounted_source_ids'=v_assign->'api_source_ids', 'unaccounted_source_ids must equal the assigned API set';
  assert (v_cov->>'assigned_source_count')::int=12 and (v_cov->>'eligible_source_count')::int=15, 'eligible universe is 12 API + 3 manual';
  assert not (v_cov->'unaccounted_source_ids') ? v_source::text, 'a source added after assignment must not enter the run';

  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    select v_run_a1,'direct_ats_watchlist',x::uuid,'{"execution_status":"attempted","ingestion_contract":"ats_ingest_v1"}'
    from unnest(v_api[1:8]) x;
  v_cov := career.search_run_official_source_coverage(v_run_a1,80);
  assert (v_cov->>'api_unaccounted_count')::int=4, 'after the first ingest call of 8, exactly 4 assigned sources remain';
  assert v_cov->'unaccounted_source_ids'=to_jsonb(v_api[9:12]), 'remaining work set must be the last 4 assigned IDs';

  -- An unassigned catalog source recorded on the run does not change the scope.
  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    values (v_run_a1,'direct_ats_watchlist',v_source,'{"execution_status":"attempted"}');
  v_cov := career.search_run_official_source_coverage(v_run_a1,80);
  assert (v_cov->>'eligible_source_count')::int=15, 'an unassigned source must not enlarge the eligible universe';

  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    select v_run_a1,'direct_ats_watchlist',x::uuid,'{"execution_status":"attempted","result_status":"failed"}'
    from unnest(v_api[9:12]) x;
  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    select v_run_a1,'official_page_fallback',x::uuid,'{"execution_status":"deferred","defer_reason":"fixture deferral"}'
    from jsonb_array_elements_text(v_assign->'manual_source_ids') x;
  v_cov := career.search_run_official_source_coverage(v_run_a1,80);
  assert (v_cov->>'unaccounted_count')::int=0 and v_cov->'unaccounted_source_ids'='[]'::jsonb, 'assigned universe must be fully accounted';

  -- 4. Completion checks the assigned universe, not the 41-source catalog.
  insert into career.search_funnel_metric(run_id,stage,candidate_count)
    select v_run_a1,s,0 from unnest(array['retrieved','hard_filter','light_screen','deep_review','official_verify','recommended','persisted']) s;
  update career.search_run set summary = summary || jsonb_build_object(
    'deep_review_count',0,'deep_review_persisted_count',0,'deep_review_persistence_gap',0,
    'deep_review_eligible_count',0,'deep_review_selected_count',0,'deep_review_deferred_count',0,
    'deep_review_selection_dimensions','[]'::jsonb,'deep_review_deferred_sample','[]'::jsonb)
  where id=v_run_a1;
  assert career.search_run_telemetry_ready(v_run_a1), 'completion must pass with 29 unassigned catalog sources unattempted';
  update career.search_run set status='completed', completed_at=now() where id=v_run_a1;

  -- 5. Rotation: the next run takes never-attempted sources first.
  insert into career.search_run(person_id,started_at,summary)
    values (v_a,now()+interval '1 hour','{"ingestion_contract":"ats_ingest_v1"}') returning id into v_run_a2;
  select array_agg(x) into v_api2 from jsonb_array_elements_text(career.assign_search_run_sources(v_run_a2,v_providers)->'api_source_ids') x;
  assert cardinality(v_api2)=12 and not (v_api2 && v_api), 'next rotation must not repeat the previous assigned batch';

  -- 6. Person A failing (open run with unaccounted work, plus a closed partial
  --    run) cannot block or contaminate person B.
  insert into career.search_run(person_id,started_at,summary)
    values (v_a,now()+interval '2 hours','{"ingestion_contract":"ats_ingest_v1"}') returning id into v_run_a_old;
  perform career.assign_search_run_sources(v_run_a_old,v_providers);
  update career.search_run set status='partial', completed_at=now() where id=v_run_a_old;

  insert into career.search_run(person_id,started_at,summary)
    values (v_b,now()+interval '2 hours','{"ingestion_contract":"ats_ingest_v1"}') returning id into v_run_b;
  v_b_assign := career.assign_search_run_sources(v_run_b,v_providers);
  select array_agg(x) into v_b_api from jsonb_array_elements_text(v_b_assign->'api_source_ids') x;
  assert cardinality(v_b_api)=12 and v_b_api <@ v_catalog_b and not (v_b_api && v_catalog_a),
    'person B must receive exactly their own 12 sources';
  insert into career.search_run_method(run_id,method_key,company_job_source_id,details)
    select v_run_b,'direct_ats_watchlist',x::uuid,'{"execution_status":"attempted"}' from unnest(v_b_api) x;
  insert into career.search_funnel_metric(run_id,stage,candidate_count)
    select v_run_b,s,0 from unnest(array['retrieved','hard_filter','light_screen','deep_review','official_verify','recommended','persisted']) s;
  update career.search_run set summary = summary || jsonb_build_object(
    'deep_review_count',0,'deep_review_persisted_count',0,'deep_review_persistence_gap',0,
    'deep_review_eligible_count',0,'deep_review_selected_count',0,'deep_review_deferred_count',0,
    'deep_review_selection_dimensions','[]'::jsonb,'deep_review_deferred_sample','[]'::jsonb)
  where id=v_run_b;
  update career.search_run set status='completed', completed_at=now() where id=v_run_b;
  assert (select status from career.search_run where id=v_run_b)='completed', 'person B must complete while person A has open/partial runs';

  -- 7. A closed run cannot be given a scope after the fact.
  begin
    perform career.assign_search_run_sources(v_injected,v_providers);
    raise exception 'SCOPE FAILURE: closed run received an assignment';
  exception when sqlstate 'P0001' then
    if sqlerrm like 'SCOPE FAILURE%' then raise; end if;
  end;

  -- Legacy runs without an assignment keep the manual-rotation output.
  assert career.search_run_official_source_coverage(v_injected,80)->>'scope_contract'='legacy_manual_rotation',
    'runs without an assignment must keep legacy coverage output';

  raise notice 'ApplyGo run source-scope regression passed';
end;
$$;

rollback;
