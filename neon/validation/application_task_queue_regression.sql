-- ApplyGo application task queue regression (#1336). Transactional like
-- smoke_test.sql: every fixture row is rolled back.
--
-- Proves, in one session, the database mechanism behind the applygo-mcp
-- lease/renew/complete tools:
--   * provider detection from job URLs;
--   * eligibility: only visible, scored recommendations without a submitted
--     application are queued or leased (planning-only rows do not count);
--   * enqueue is idempotent and person-scoped: one task per person+job;
--   * a lease takes the highest-fit task, sets a TTL, a fresh token and
--     counts an attempt; another person's tasks are never leased;
--   * captcha_blocked/error tasks wait for not_before; exhausted tasks stay put;
--   * an expired lease returns to the queue (or to error once exhausted) and
--     keeps its last token, then is leased again with a new token;
--   * the lease-shape constraint refuses inconsistent rows.
-- Concurrent SKIP LOCKED behavior needs several sessions and is exercised by
-- scripts/verify/verify-pipeline.mjs.

begin;

do $$
declare
  a text := '__task_fixture_a__';
  b text := '__task_fixture_b__';
  j_hi uuid; j_lo uuid; j_mid uuid; j_generic uuid; j_unscored_shadow uuid; j_planned uuid; j_applied uuid; jb uuid;
  t career.application_task;
  t2 career.application_task;
  token uuid;
  n integer;
begin
  -- Provider detection.
  assert career.application_task_provider('https://boards.greenhouse.io/acme/jobs/1') = 'greenhouse', 'greenhouse board';
  assert career.application_task_provider('https://job-boards.greenhouse.io/acme/jobs/1') = 'greenhouse', 'greenhouse job-boards';
  assert career.application_task_provider('https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_1') = 'workday', 'workday';
  assert career.application_task_provider('https://jobs.ashbyhq.com/acme/1') = 'ashby', 'ashby';
  assert career.application_task_provider('https://jobs.lever.co/acme/1') = 'lever', 'lever';
  assert career.application_task_provider('https://jobs.gem.com/acme/1') = 'gem', 'gem';
  assert career.application_task_provider('https://acme.example/careers/job?gh_jid=1') = 'other', 'unknown host';
  assert career.application_task_provider('https://evil.example/?u=https://jobs.lever.co/x') = 'other', 'host is anchored';
  assert career.application_task_provider(null) = 'other', 'null url';

  insert into career.person(id, full_name) values (a, 'Task Fixture A'), (b, 'Task Fixture B');
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'High fit', 'recommended', 90, 'https://boards.greenhouse.io/taskco/jobs/1') returning id into j_hi;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'Low fit', 'recommended', 60, 'https://jobs.lever.co/taskco/2') returning id into j_lo;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'Mid fit', 'recommended', 75, 'https://jobs.ashbyhq.com/taskco/3') returning id into j_mid;
  -- Not eligible: generic careers link (hidden from the dashboard), a shadow, a submitted application.
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'Generic link', 'recommended', 95, 'https://taskco.example/careers') returning id into j_generic;
  insert into career.job_posting(person_id, company, title, status, url)
    values (a, 'Task Co', 'Shadow', 'shadow_candidate', 'https://boards.greenhouse.io/taskco/jobs/5') returning id into j_unscored_shadow;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'Planned only', 'recommended', 70, 'https://boards.greenhouse.io/taskco/jobs/6') returning id into j_planned;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (a, 'Task Co', 'Already applied', 'recommended', 85, 'https://boards.greenhouse.io/taskco/jobs/7') returning id into j_applied;
  insert into career.job_posting(person_id, company, title, status, fit_score, url)
    values (b, 'Task Co', 'High fit', 'recommended', 99, 'https://boards.greenhouse.io/taskco/jobs/1') returning id into jb;
  insert into career.application(person_id, job_id, status, source_channel) values (a, j_planned, 'materials_ready', 'applygo');
  insert into career.application(person_id, job_id, status, applied_at, source_channel) values (a, j_applied, 'applied', now(), 'gmail');

  -- Eligibility.
  assert career.application_task_job_eligible(j_hi), 'scored recommendation is eligible';
  assert career.application_task_job_eligible(j_planned), 'a planning-only application row does not block';
  assert not career.application_task_job_eligible(j_generic), 'generic careers link is not eligible';
  assert not career.application_task_job_eligible(j_unscored_shadow), 'shadow is not eligible';
  assert not career.application_task_job_eligible(j_applied), 'submitted application is not eligible';
  assert not career.application_task_job_eligible(gen_random_uuid()), 'unknown job is not eligible';

  -- Enqueue: idempotent, person-scoped.
  n := career.enqueue_application_tasks(a);
  assert n = 4, 'four eligible jobs queued, got ' || n;
  assert career.enqueue_application_tasks(a) = 0, 'enqueue again is a no-op';
  select count(*) into n from career.application_task where person_id = b;
  assert n = 0, 'A enqueue never touches B';
  assert (select provider from career.application_task where job_id = j_hi) = 'greenhouse', 'provider stored';
  assert (select provider from career.application_task where job_id = j_lo) = 'lever', 'lever provider stored';
  assert (select status from career.application_task where job_id = j_mid) = 'queued' and (select attempts from career.application_task where job_id = j_mid) = 0, 'queued with no attempts';
  begin
    insert into career.application_task(person_id, job_id) values (a, j_hi);
    raise exception 'duplicate person+job task accepted';
  exception when unique_violation then null;
  end;

  -- Lease: highest fit first, TTL, token and attempt.
  t := career.lease_application_task(a, 'worker-1', 600, 3);
  assert t.job_id = j_hi, 'highest fit leased first';
  assert t.status = 'leased' and t.lease_owner = 'worker-1' and t.attempts = 1 and t.lease_token is not null, 'lease fields: ' || row_to_json(t)::text;
  assert t.lease_expires_at = now() + interval '600 seconds', 'ttl applied';
  -- The provider filter and person scope.
  t2 := career.lease_application_task(a, 'worker-2', 600, 3, 'lever');
  assert t2.job_id = j_lo, 'provider filter picks the lever task';
  assert (career.lease_application_task(a, 'worker-3', 600, 3, 'workday')).id is null, 'no workday task';
  t2 := career.lease_application_task(b, 'worker-b', 600, 3);
  assert t2.id is null, 'B has no tasks and never receives A''s';
  begin
    perform career.lease_application_task(a, '', 600, 3);
    raise exception 'empty lease owner accepted';
  exception when raise_exception then
    if sqlerrm <> 'application_task_invalid_lease_owner' then raise; end if;
  end;
  begin
    perform career.lease_application_task(a, 'w', 30, 3);
    raise exception 'short ttl accepted';
  exception when raise_exception then
    if sqlerrm <> 'application_task_invalid_ttl' then raise; end if;
  end;

  -- Retry gates: a captcha_blocked task waits for not_before.
  update career.application_task set status = 'captcha_blocked', lease_expires_at = null, not_before = now() + interval '1 day'
   where job_id = j_lo;
  t2 := career.lease_application_task(a, 'worker-2', 600, 3, 'lever');
  assert t2.id is null, 'captcha_blocked task is not leased before not_before';
  update career.application_task set not_before = now() - interval '1 second' where job_id = j_lo;
  t2 := career.lease_application_task(a, 'worker-2', 600, 3, 'lever');
  assert t2.job_id = j_lo and t2.attempts = 2 and t2.not_before is null, 'leased again after not_before: ' || row_to_json(t2)::text;
  -- Exhausted: attempts at the cap are never leased.
  update career.application_task set status = 'error', lease_expires_at = null, not_before = now() - interval '1 second', attempts = 3
   where job_id = j_lo;
  assert (career.lease_application_task(a, 'worker-2', 600, 3, 'lever')).id is null, 'exhausted task is not leased';

  -- A job that stops being eligible is skipped even though its task is queued.
  insert into career.application(person_id, job_id, status, applied_at, source_channel) values (a, j_mid, 'applied', now(), 'manual');
  -- needs_human tasks are terminal for the lease scan.
  update career.application_task set status = 'needs_human' where job_id = j_planned;
  t2 := career.lease_application_task(a, 'worker-4', 600, 3);
  assert t2.id is null, 'no other leasable task: ' || coalesce(row_to_json(t2)::text, 'null');

  -- Stale-lease recovery: back to the queue with the last token kept.
  token := t.lease_token;
  update career.application_task set lease_expires_at = now() - interval '1 second' where id = t.id;
  n := career.recover_application_task_leases(a, 3);
  assert n = 1, 'one expired lease recovered, got ' || n;
  select * into t2 from career.application_task where id = t.id;
  assert t2.status = 'queued' and t2.lease_expires_at is null and t2.lease_token = token and t2.lease_owner = 'worker-1', 'requeued, last lease kept: ' || row_to_json(t2)::text;
  assert t2.last_result->>'event' = 'lease_expired' and t2.last_result->>'lease_token' = token::text and not (t2.last_result->>'exhausted')::boolean, 'last_result records the expiry';
  assert career.recover_application_task_leases(a, 3) = 0, 'recovery is idempotent';
  t2 := career.lease_application_task(a, 'worker-5', 600, 3);
  assert t2.id = t.id and t2.attempts = 2 and t2.lease_token <> token and t2.lease_owner = 'worker-5', 'expired task leased again with a new token';
  -- An expired lease at the attempt cap goes to error and is not leased again.
  update career.application_task set lease_expires_at = now() - interval '1 second' where id = t.id;
  assert career.recover_application_task_leases(a, 2) = 1, 'exhausted lease recovered';
  select * into t2 from career.application_task where id = t.id;
  assert t2.status = 'error' and (t2.last_result->>'exhausted')::boolean, 'exhausted lease goes to error';
  assert (career.lease_application_task(a, 'worker-6', 600, 2)).id is null, 'exhausted task stays out of the queue';
  -- Recovery is person-scoped.
  insert into career.application_task(person_id, job_id, status, lease_owner, lease_token, leased_at, lease_expires_at, attempts)
    values (b, jb, 'leased', 'worker-b', gen_random_uuid(), now(), now() - interval '1 second', 1);
  assert career.recover_application_task_leases(a, 3) = 0, 'A recovery never touches B';
  assert career.recover_application_task_leases(b, 3) = 1, 'B recovery';

  -- Lease shape.
  begin
    update career.application_task set status = 'leased', lease_expires_at = null where id = t.id;
    raise exception 'leased row without expiry accepted';
  exception when check_violation then null;
  end;
  begin
    update career.application_task set lease_expires_at = now() where id = t.id;
    raise exception 'non-leased row with expiry accepted';
  exception when check_violation then null;
  end;
  begin
    update career.application_task set status = 'done' where id = t.id;
    raise exception 'unknown status accepted';
  exception when check_violation then null;
  end;

  -- Deleting a job removes its task.
  delete from career.application_task where person_id = a and job_id <> j_hi;
  delete from career.application where job_id = j_hi;
  delete from career.job_posting where id = j_hi;
  select count(*) into n from career.application_task where person_id = a;
  assert n = 0, 'task cascades with its job';

  raise notice 'application_task_queue_regression passed';
end;
$$;

rollback;
