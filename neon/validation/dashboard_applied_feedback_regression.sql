-- ApplyGo dashboard Applied action regression. Transactional like
-- smoke_test.sql: every fixture row is rolled back.
--
-- Proves that public.applygo_dashboard_job_feedback_for_device with 'applied':
--   * still refuses unknown feedback types and unauthorized/inactive devices;
--   * never writes another person's rows (cross-person job IDs are not found);
--   * creates exactly one application, one 'dashboard' applied event, one
--     'applied' feedback row and sets job_posting.status='applied';
--   * is an idempotent no-op on repeat and for a job that already has a
--     confirmed (Gmail) application;
--   * advances an existing pre-application row instead of adding a second one;
--   * is counted once, like any confirmed application, by the pipeline stats
--     and leaves the open Jobs count.

begin;

do $$
declare
  a text := '__applied_fixture_a__';
  b text := '__applied_fixture_b__';
  dev_a text := '__applied_dev_a__';
  dev_b text := '__applied_dev_b__';
  dev_off text := '__applied_dev_off__';
  j1 uuid; j2 uuid; j3 uuid; jb uuid;
  r jsonb; s0 jsonb; s1 jsonb;
  app1 uuid; applied1 timestamptz;
  n bigint;
begin
  insert into career.person(id, full_name) values (a, 'Applied Fixture A'), (b, 'Applied Fixture B');
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Applied Co', 'Engineer One', 'recommended', 80, 'https://applied.example/jobs/1') returning id into j1;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Applied Co', 'Engineer Two', 'recommended', 75, 'https://applied.example/jobs/2') returning id into j2;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Applied Co', 'Engineer Three', 'recommended', 70, 'https://applied.example/jobs/3') returning id into j3;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (b, 'Applied Co', 'Engineer One', 'recommended', 80, 'https://applied.example/jobs/1') returning id into jb;
  insert into career.dashboard_device(credential_hash, person_ids, active) values (dev_a, array[a], true), (dev_b, array[b], true), (dev_off, array[a], false);
  -- Dashboard writes need an active owner grant on the same credential (migration 030).
  insert into career.dashboard_access(person_id, token_hash, active, role) values (a, dev_a, true, 'owner'), (b, dev_b, true, 'owner');

  -- j2 has a pre-application row; j3 already has a Gmail-confirmed application.
  insert into career.application(person_id, job_id, status, source_channel) values (a, j2, 'materials_ready', 'applygo');
  insert into career.application(person_id, job_id, status, applied_at, source_channel) values (a, j3, 'response', now() - interval '3 days', 'gmail');
  update career.job_posting set status = 'response' where id = j3;

  s0 := public.applygo_dashboard_pipeline_stats(a);
  assert (s0->>'recommended_open')::int = 2 and (s0->>'applied_from_rated')::int = 1, 'baseline stats: ' || s0::text;

  -- 1. The constraint and the RPC still refuse unknown types.
  begin
    insert into career.job_feedback(person_id, job_id, feedback_type) values (a, j1, 'interview');
    raise exception 'job_feedback accepted an unknown feedback type';
  exception when check_violation then null;
  end;
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j1, 'interview', null);
  assert r->>'error' = 'unsupported_feedback_type', 'unknown type refused: ' || r::text;
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j1, null, null);
  assert r->>'error' = 'unsupported_feedback_type', 'null type refused';

  -- 2. Device authorization is person-scoped; inactive and unknown devices get nothing.
  assert public.applygo_dashboard_job_feedback_for_device(dev_b, a, j1, 'applied', null) is null, 'B device cannot act for A';
  assert public.applygo_dashboard_job_feedback_for_device(dev_off, a, j1, 'applied', null) is null, 'inactive device refused';
  assert public.applygo_dashboard_job_feedback_for_device('__unknown__', a, j1, 'applied', null) is null, 'unknown device refused';
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, jb, 'applied', null);
  assert r->>'error' = 'job_not_found', 'A cannot apply to B''s job id: ' || r::text;
  select count(*) into n from career.application where job_id in (j1, jb);
  assert n = 0, 'refused calls wrote no application';
  select count(*) into n from career.job_feedback where person_id = b or job_id = j1;
  assert n = 0, 'refused calls wrote no feedback';

  -- 3. Applied creates the canonical application state.
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j1, 'applied', '  Applied via referral  ');
  assert (r->>'ok')::boolean and not (r->>'already_applied')::boolean and r->>'application_status' = 'applied', 'applied: ' || r::text;
  app1 := (r->>'application_id')::uuid;
  select applied_at into applied1 from career.application where id = app1 and person_id = a and job_id = j1 and status = 'applied' and source_channel = 'dashboard';
  assert applied1 is not null, 'application row with applied_at';
  select count(*) into n from career.application_event
   where application_id = app1 and person_id = a and job_id = j1 and event_type = 'applied' and source_type = 'dashboard'
     and source_external_id = 'dashboard:' || j1::text || ':applied' and event_at = applied1 and raw_metadata->>'note' = 'Applied via referral';
  assert n = 1, 'one dashboard applied event';
  assert (select status from career.job_posting where id = j1) = 'applied', 'job status applied';
  assert (select count(*) from career.job_feedback where job_id = j1 and person_id = a and feedback_type = 'applied' and source = 'dashboard' and reason = 'Applied via referral') = 1, 'applied feedback row';
  assert (select status from career.job_posting where id = jb) = 'recommended', 'B''s copy of the job is untouched';

  -- 4. A repeated click is a successful no-op.
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j1, 'applied', 'again');
  assert (r->>'ok')::boolean and (r->>'already_applied')::boolean and (r->>'application_id')::uuid = app1, 'repeat is a no-op: ' || r::text;
  assert (select count(*) from career.application where job_id = j1) = 1, 'still one application';
  assert (select count(*) from career.application_event where job_id = j1) = 1, 'still one event';
  assert (select count(*) from career.job_feedback where job_id = j1) = 1, 'still one feedback row';

  -- 5. A pre-application row is advanced, not duplicated.
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j2, 'applied', null);
  assert (r->>'ok')::boolean and not (r->>'already_applied')::boolean, 'pre-application advanced: ' || r::text;
  assert (select count(*) from career.application where job_id = j2 and status = 'applied' and applied_at is not null) = 1
     and (select count(*) from career.application where job_id = j2) = 1, 'one advanced application for j2';

  -- 6. A job with a confirmed Gmail application is a no-op: no downgrade, no extra rows.
  r := public.applygo_dashboard_job_feedback_for_device(dev_a, a, j3, 'applied', null);
  assert (r->>'already_applied')::boolean and r->>'application_status' = 'response', 'confirmed application no-op: ' || r::text;
  assert (select status from career.job_posting where id = j3) = 'response', 'job status not downgraded';
  assert (select count(*) from career.application_event where job_id = j3) = 0 and (select count(*) from career.job_feedback where job_id = j3) = 0, 'no rows for the no-op';

  -- 7. Stats count each dashboard application exactly once, like a Gmail one.
  s1 := public.applygo_dashboard_pipeline_stats(a);
  assert (s1->>'recommended_open')::int = 0, 'applied jobs left the open count: ' || s1::text;
  assert (s1->>'applied_from_rated')::int = 3 and (s1->>'applied')::int = 3, 'three applications counted once each: ' || s1::text;
  assert (s1->>'passed')::int = 0 and (s1->>'invalid')::int = 0, 'applied is neither pass nor invalid';
  assert (s1->>'waiting')::int = 2, 'dashboard applications wait like Gmail ones';

  -- 8. Pass and Invalid are unchanged.
  r := public.applygo_dashboard_job_feedback_for_device(dev_b, b, jb, 'pass', 'not for me');
  assert (r->>'ok')::boolean and (select status from career.job_posting where id = jb) = 'passed', 'pass unchanged';

  raise notice 'ApplyGo dashboard applied feedback regression passed';
end;
$$;

rollback;
