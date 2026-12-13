-- ApplyGo historical identity recovery regression (#122). Transactional like
-- smoke_test.sql: every fixture row is rolled back. Run on a disposable or
-- staging database; it never touches real records.
--
-- Models the CoreWeave collapse (one canonical job absorbed sibling postings
-- that share a query-stripped URL) and a Nuro-like group carrying user state.
-- Proves: dry run writes nothing; apply needs the reviewed plan hash; only
-- authoritative provider postings are rebuilt; ambiguity is reported, never
-- repaired; decisions stay on their job; the quarantined source is untouched;
-- another person's jobs are untouched; apply is idempotent; an untouched
-- rollback restores the exact prior row (pre-apply decisions preserved); and
-- rollback fails closed, with explicit reasons, for an anchor description/hash
-- refresh, an anchor review change, new anchor user state, a changed decision,
-- an edited unreferenced sibling, a promoted sibling and a referenced sibling.
-- Each conflict case runs in its own sub-transaction and is undone afterwards.
-- The reviewed plan hash binds every snapshot value apply uses (source dates,
-- provider, company), refusing an old hash with no writes; last_seen_at is the
-- one unbound telemetry field; the hash is time-zone independent.

begin;

do $$
declare
  a text := '__recovery_a__';  b text := '__recovery_b__';
  co uuid := '00000000-0000-4000-8000-00000000c0e1'; co2 uuid := '00000000-0000-4000-8000-00000000c0e2';
  src uuid := '00000000-0000-4000-8000-00000000500e'; src2 uuid := '00000000-0000-4000-8000-00000000500f';
  src3 uuid := '00000000-0000-4000-8000-000000005010';
  base text := 'https://coreweave.test/careers/job?gh_jid=';
  j uuid := '00000000-0000-4000-8000-0000000000a1'; j2 uuid := '00000000-0000-4000-8000-0000000000a2';
  k uuid := '00000000-0000-4000-8000-0000000000a3'; jb uuid := '00000000-0000-4000-8000-0000000000b1';
  orphan uuid := '00000000-0000-4000-8000-0000000000a4';
  run uuid := '00000000-0000-4000-8000-0000000000d1';
  plan jsonb; plan2 jsonb; res jsonb; res2 jsonb; rb jsonb; src_before jsonb; jb_before jsonb; first_hash text;
  pre_j jsonb; pre_decisions jsonb; s3 uuid; s4 uuid; c jsonb;
  h1 text; h2 text; n_jobs int; n_actions int; field text;
  n int;
begin
  insert into career.person(id,full_name) values (a,'Recovery A'),(b,'Recovery B');
  insert into career.company(id,canonical_name,normalized_name) values (co,'CoreWeave Fixture','__cw_fixture'),(co2,'Nuro Fixture','__nuro_fixture');
  -- Quarantined source: switched off the API lane, flagged in metadata.
  insert into career.company_job_source(id,company_id,provider_key,tenant_key,retrieval_mode,metadata)
  values (src,co,'greenhouse','coreweave','official_page','{"quarantine":"ats_ingest_identity_collapse"}'),
         (src2,co2,'greenhouse','nuro','public_api','{}'),
         (src3,co,'lever','cw-other','public_api','{}');
  insert into career.ats_job_snapshot(job_source_id,company_id,provider_key,external_job_id,title,location,url,active)
  values (src,co,'greenhouse','1','Engineer One','Livingston, NJ',base||'1',true),
         (src,co,'greenhouse','2','Engineer Two','Livingston, NJ',base||'2',true),
         (src,co,'greenhouse','3','Engineer Three','Remote',base||'3',true),
         (src,co,'greenhouse','4','Engineer Four','Seattle, WA',base||'4',true),
         (src,co,'greenhouse','5','Closed Five','Remote',base||'5',false),
         (src2,co2,'greenhouse','11','Nuro One','CA','https://nuro.test/careersitem?gh_jid=11',true),
         (src2,co2,'greenhouse','12','Nuro Two','CA','https://nuro.test/careersitem?gh_jid=12',true);

  -- Person A, CoreWeave: J kept provider ID 1 but holds posting 4's content.
  insert into career.job_posting(id,person_id,company,title,location,url,description,description_snapshot,status,company_id,job_source_id,external_job_id,job_identity_key)
  values (j,a,'CoreWeave Fixture','Engineer Four','Seattle, WA',base||'1','posting four text','{"_ats_content_hash":"h4","_ats_pending_review":false}','shadow_candidate',co,src,'1',md5('external|'||src||'|1')),
         -- Posting 2 was already recreated by fixed ingestion.
         (j2,a,'CoreWeave Fixture','Engineer Two','Livingston, NJ',base||'2',null,'{}','shadow_candidate',co,src,'2',md5('external|'||src||'|2')),
         -- Person A, Nuro-like: collapsed job with an application (user state).
         (k,a,'Nuro Fixture','Nuro Two','CA','https://nuro.test/careersitem?gh_jid=11','nuro two text','{}','applied',co2,src2,'11',md5('external|'||src2||'|11')),
         -- Receipt evidence of a collapse with no snapshots to rebuild from.
         (orphan,a,'CoreWeave Fixture','Other','Remote','https://jobs.lever.co/cw-other/x',null,'{}','shadow_candidate',co,src3,'x',md5('external|'||src3||'|x')),
         -- Person B's own collapsed CoreWeave job.
         (jb,b,'CoreWeave Fixture','Engineer Three','Remote',base||'1',null,'{}','shadow_candidate',co,src,'1',md5('external|'||src||'|1'));
  insert into career.application(person_id,job_id,status) values (a,k,'applied');
  insert into career.search_run(id,person_id) values (run,a);
  insert into career.search_candidate_decision(run_id,job_posting_id,candidate_key,decision,selection_dimensions)
  values (run,j,'cw-1','deferred','{"fit":40}');
  insert into career.mcp_operation(person_id,tool,request_id,input_hash,result)
  values (a,'ingest_ats_sources','r1','fixture',jsonb_build_object('run_id',run,'source_results',jsonb_build_array(
            jsonb_build_object('source_id',src,'candidate_ids',jsonb_build_array(j,j,j,j)),
            jsonb_build_object('source_id',src3,'candidate_ids',jsonb_build_array(orphan,orphan,orphan)))));

  select to_jsonb(s) into src_before from career.company_job_source s where id = src;
  select to_jsonb(x) - 'last_seen_at' into jb_before from career.job_posting x where id = jb;
  pre_j := career.identity_recovery_row_state(j);
  pre_decisions := career.identity_recovery_user_state(j);

  -- 1. Dry run: correct plan, no writes.
  select count(*) into n from career.job_posting;
  plan := career.plan_identity_recovery(a, src);
  assert (select count(*) from career.job_posting) = n, 'plan must not write';
  assert plan->'totals'->>'groups' = '1' and plan->'totals'->>'recoverable_groups' = '1', 'one recoverable CoreWeave group';
  assert plan->'totals'->>'restore_actions' = '1' and plan->'totals'->>'create_actions' = '2', 'restore J; create postings 3 and 4';
  assert (select array_agg(x->>'external_job_id' order by x->>'external_job_id') from jsonb_array_elements(plan->'actions') x where x->>'action'='create_sibling') = array['3','4'],
    'only missing active provider postings are created (2 exists, 5 is inactive)';
  assert plan->'groups'->0->'skipped'->0->>'reason' = 'inactive_snapshot', 'inactive snapshot is reported';
  assert (plan->'groups'->0->'canonical_rows'->0->>'receipt_repeats')::int = 4, 'receipt evidence: J returned 4 times in one fetch';
  assert plan->'source'->'metadata_flags'->>'quarantine' = 'ats_ingest_identity_collapse', 'plan reports the quarantine';
  assert plan->>'dry_run' = 'true';
  first_hash := plan->>'plan_hash';

  -- 2. User state makes a group ambiguous: reported, no actions.
  plan2 := career.plan_identity_recovery(a, src2);
  assert plan2->'groups'->0->>'classification' = 'ambiguous' and jsonb_array_length(plan2->'actions') = 0, 'Nuro-like group with an application is not repaired';
  assert plan2->'groups'->0->'ambiguity' @> '[{"reason":"user_state_attribution_ambiguous"}]', 'ambiguity reason is explicit';
  assert career.apply_identity_recovery(a, src2, plan2->>'plan_hash')->>'noop' = 'true', 'applying an ambiguous-only plan changes nothing';

  -- 3. Receipt collapse without snapshots is reported for review.
  plan2 := career.plan_identity_recovery(a, src3);
  assert plan2->'unexplained_receipt_collapses' @> jsonb_build_array(jsonb_build_object('job_id',orphan,'receipt_repeats',3)), 'collapse without snapshots is reported';

  -- 4. Apply requires the reviewed hash.
  begin
    perform career.apply_identity_recovery(a, src, 'not-the-reviewed-plan');
    raise exception 'RECOVERY FAILURE: stale hash accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm not like 'identity_recovery_plan_changed%' then raise; end if;
  end;

  -- 5. Apply.
  res := career.apply_identity_recovery(a, src, first_hash);
  assert res->>'restored' = '1' and res->>'created' = '2', 'apply restores one job and creates two';
  assert (select title from career.job_posting where id=j) = 'Engineer One', 'J holds its own posting again';
  assert (select description is null and description_snapshot->>'_ats_pending_review' = 'true' and not (description_snapshot ? '_ats_content_hash')
          from career.job_posting where id=j), 'J is pending re-review and its stale content hash is cleared';
  assert (select count(*) from career.search_candidate_decision where job_posting_id = j) = 1, 'decisions stay on their original job';
  assert (select count(*) from career.job_posting where person_id=a and job_source_id=src and external_job_id in ('3','4')
            and status='shadow_candidate' and description_snapshot->>'_ats_pending_review'='true'
            and job_identity_key = career.compute_job_identity_key(null,null,null,external_job_id,url,src)) = 2,
    'siblings are pending shadow candidates with canonical identity keys';
  assert (select to_jsonb(s) from career.company_job_source s where id = src) = src_before, 'quarantined source is unchanged';
  assert (select to_jsonb(x) - 'last_seen_at' from career.job_posting x where id = jb) = jb_before, 'person B is untouched';
  assert (select count(*) from career.change_log where entity_id = res->>'batch_id') = 1, 'batch is logged';

  -- 6. Idempotent: nothing left to do; replay is a no-op.
  plan2 := career.plan_identity_recovery(a, src);
  assert jsonb_array_length(plan2->'actions') = 0 and plan2->'groups'->0->>'classification' = 'already_consistent', 'post-apply plan is empty';
  assert career.apply_identity_recovery(a, src, plan2->>'plan_hash')->>'noop' = 'true', 'second apply is a no-op';
  begin
    perform career.apply_identity_recovery(a, src, first_hash);
    raise exception 'RECOVERY FAILURE: replay of the old plan was accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm not like 'identity_recovery_plan_changed%' then raise; end if;
  end;

  -- 7. Untouched rollback restores the exact prior row; pre-apply decisions stay.
  assert (select after_values = career.identity_recovery_row_state(job_id) and user_state_at_apply = career.identity_recovery_user_state(job_id)
          from career.identity_recovery_action where job_id = j and batch_id = (res->>'batch_id')::uuid),
    'apply records the exact post-apply row and user state';
  assert (select before_values from career.identity_recovery_action where job_id = j and batch_id = (res->>'batch_id')::uuid) = pre_j,
    'apply records the exact pre-apply row';
  rb := career.rollback_identity_recovery(a, (res->>'batch_id')::uuid);
  assert rb->>'rolled_back' = '3' and jsonb_array_length(rb->'conflicts') = 0, format('all three actions roll back: %s', rb);
  assert career.identity_recovery_row_state(j) = pre_j, 'J is back to its exact pre-apply row (content, hash, review flag, derived columns)';
  assert career.identity_recovery_user_state(j) = pre_decisions, 'the pre-apply decision on J is preserved unchanged';
  assert (select count(*) from career.job_posting where person_id=a and job_source_id=src and external_job_id in ('3','4')) = 0, 'created siblings are removed';
  assert career.plan_identity_recovery(a, src)->>'plan_hash' = first_hash, 'after rollback the same plan is produced again';

  -- 8. Fail-closed rollback. Each case: apply, change one thing, roll back, check, undo.
  -- 8a. Anchor description + content hash refreshed, title/location/url unchanged.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    update career.job_posting set description = 'refreshed text',
           description_snapshot = description_snapshot || '{"_ats_content_hash":"h-new"}' where id = j;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    c := (select x from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = j::text);
    assert c->'reasons' ? 'content_changed', format('description/hash refresh is a conflict: %s', rb);
    assert (select description = 'refreshed text' and description_snapshot->>'_ats_content_hash' = 'h-new' from career.job_posting where id = j),
      'the newer description and hash are not overwritten';
    assert rb->>'rolled_back' = '2', 'the untouched siblings still roll back';
    raise exception using errcode = 'ZZ001', message = 'case 8a done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8b. Anchor reviewed after apply (review flag only).
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    update career.job_posting set description_snapshot = description_snapshot || '{"_ats_pending_review":false}' where id = j;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    c := (select x from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = j::text);
    assert c->'reasons' ? 'review_state_changed', format('a later review is a conflict: %s', rb);
    assert (select description_snapshot->>'_ats_pending_review' = 'false' and title = 'Engineer One' from career.job_posting where id = j), 'the reviewed anchor is left in place';
    raise exception using errcode = 'ZZ001', message = 'case 8b done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8b2. Any other column change (here: notes) is caught by the whole-row comparison.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    update career.job_posting set notes = 'operator note after apply' where id = j;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    c := (select x from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = j::text);
    assert c->'reasons' = '["row_changed_since_apply"]'::jsonb, format('an unlisted column change is still a conflict: %s', rb);
    raise exception using errcode = 'ZZ001', message = 'case 8b2 done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8c. New user state on the anchor (feedback), and a changed pre-apply decision.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    insert into career.job_feedback(person_id, job_id, feedback_type, reason) values (a, j, 'pass', 'fixture');
    update career.search_candidate_decision set decision_reason = 'changed after apply' where job_posting_id = j;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    c := (select x from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = j::text);
    assert c->'reasons' ? 'user_state_changed' and c->'reasons' ? 'decisions_changed', format('new user state and changed decisions are conflicts: %s', rb);
    assert (select title from career.job_posting where id = j) = 'Engineer One', 'anchor not reverted';
    raise exception using errcode = 'ZZ001', message = 'case 8c done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8d. Siblings: one edited without references, one promoted.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    select id into s3 from career.job_posting where person_id=a and job_source_id=src and external_job_id='3';
    select id into s4 from career.job_posting where person_id=a and job_source_id=src and external_job_id='4';
    update career.job_posting set title = 'Engineer Three (edited)', description = 'manual note' where id = s3;
    update career.job_posting set status = 'recommended', fit_score = 85 where id = s4;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    assert (select x->'reasons' ? 'content_changed' from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = s3::text),
      format('an edited unreferenced sibling is a conflict: %s', rb);
    assert (select x->'reasons' ? 'status_changed' from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = s4::text),
      'a promoted sibling is a conflict';
    assert (select count(*) from career.job_posting where id in (s3, s4)) = 2, 'changed siblings are not deleted';
    -- The anchor itself is untouched, but restoring it would duplicate the kept
    -- sibling 4's content (repost detection), so it cannot return exactly.
    assert rb->>'rolled_back' = '0', format('nothing rolls back inexactly: %s', rb);
    assert (select x->'reasons' ? 'restore_not_exact' and x->'columns' ? 'repost_suspected'
            from jsonb_array_elements(rb->'conflicts') x where x->>'job_id' = j::text), 'inexact anchor restore is reported, not forced';
    assert (select title from career.job_posting where id = j) = 'Engineer One', 'the anchor keeps its post-apply state';
    raise exception using errcode = 'ZZ001', message = 'case 8d done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8e. A sibling that became referenced by a decision is kept.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    insert into career.search_candidate_decision(run_id,job_posting_id,candidate_key,decision,selection_dimensions)
    select run, id, 'cw-3', 'selected', '{"fit":80}' from career.job_posting where person_id=a and job_source_id=src and external_job_id='3';
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    assert rb->>'rolled_back' = '2' and rb->'conflicts' @> '[{"reasons":["decisions_changed"]}]', format('referenced sibling is kept and reported: %s', rb);
    assert (select count(*) from career.job_posting where person_id=a and job_source_id=src and external_job_id='3') = 1, 'referenced sibling still exists';
    raise exception using errcode = 'ZZ001', message = 'case 8e done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 8f. Telemetry only: an observation bump (last_seen_at) does not block rollback.
  begin
    res2 := career.apply_identity_recovery(a, src, first_hash);
    update career.job_posting set last_seen_at = now() + interval '1 hour' where person_id = a and job_source_id = src;
    rb := career.rollback_identity_recovery(a, (res2->>'batch_id')::uuid);
    assert rb->>'rolled_back' = '3' and jsonb_array_length(rb->'conflicts') = 0, format('last_seen_at alone is ignored: %s', rb);
    raise exception using errcode = 'ZZ001', message = 'case 8f done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 9. The reviewed hash binds every snapshot value apply uses.
  -- 9a. A source date changed between plan and apply: old hash refused, nothing written.
  begin
    update career.ats_job_snapshot set source_posted_at = '2026-09-01T00:00:00Z' where job_source_id = src and external_job_id = '3';
    h1 := career.plan_identity_recovery(a, src)->>'plan_hash';
    update career.ats_job_snapshot set source_posted_at = '2026-01-01T00:00:00Z' where job_source_id = src and external_job_id = '3';
    select count(*) into n_jobs from career.job_posting;
    select count(*) into n_actions from career.identity_recovery_action;
    begin
      perform career.apply_identity_recovery(a, src, h1);
      raise exception 'RECOVERY FAILURE: a changed source date was applied under the old hash';
    exception when sqlstate 'P0001' then
      if sqlerrm not like 'identity_recovery_plan_changed%' then raise; end if;
    end;
    assert (select count(*) from career.job_posting) = n_jobs and (select count(*) from career.identity_recovery_action) = n_actions,
      'a refused apply writes nothing';
    -- The reviewed (current) plan creates exactly the reviewed date.
    h2 := career.plan_identity_recovery(a, src)->>'plan_hash';
    assert h2 <> h1, 'a source date change changes the plan hash';
    perform career.apply_identity_recovery(a, src, h2);
    assert (select source_posted_at = '2026-01-01T00:00:00Z' and posted_at = '2026-01-01T00:00:00Z'
            from career.job_posting where person_id = a and job_source_id = src and external_job_id = '3'),
      'the created posting carries the reviewed source date';
    raise exception using errcode = 'ZZ001', message = 'case 9a done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 9b. Every other semantic snapshot field (and the company name) is bound too.
  foreach field in array array['first_seen_at','source_updated_at','provider_key','company_id','company_name'] loop
    begin
      h1 := career.plan_identity_recovery(a, src)->>'plan_hash';
      if field = 'first_seen_at' then update career.ats_job_snapshot set first_seen_at = '2025-05-05T00:00:00Z' where job_source_id = src and external_job_id = '4';
      elsif field = 'source_updated_at' then update career.ats_job_snapshot set source_updated_at = '2026-10-01T00:00:00Z' where job_source_id = src and external_job_id = '4';
      elsif field = 'provider_key' then update career.ats_job_snapshot set provider_key = 'lever' where job_source_id = src and external_job_id = '4';
      elsif field = 'company_id' then update career.ats_job_snapshot set company_id = co2 where job_source_id = src and external_job_id = '4';
      else update career.company set canonical_name = 'CoreWeave Renamed' where id = co;
      end if;
      assert career.plan_identity_recovery(a, src)->>'plan_hash' <> h1, format('%s is bound by the plan hash', field);
      select count(*) into n_jobs from career.job_posting;
      begin
        perform career.apply_identity_recovery(a, src, h1);
        raise exception 'RECOVERY FAILURE: % change applied under the old hash', field;
      exception when sqlstate 'P0001' then
        if sqlerrm not like 'identity_recovery_plan_changed%' then raise; end if;
      end;
      assert (select count(*) from career.job_posting) = n_jobs, format('%s: refused apply writes nothing', field);
      raise exception using errcode = 'ZZ001', message = 'case 9b done';
    exception when sqlstate 'ZZ001' then null;
    end;
  end loop;

  -- 9c. last_seen_at is hydration telemetry: it does not change the hash.
  begin
    h1 := career.plan_identity_recovery(a, src)->>'plan_hash';
    update career.ats_job_snapshot set last_seen_at = now() + interval '1 day' where job_source_id = src;
    assert career.plan_identity_recovery(a, src)->>'plan_hash' = h1, 'last_seen_at alone does not change the plan';
    raise exception using errcode = 'ZZ001', message = 'case 9c done';
  exception when sqlstate 'ZZ001' then null;
  end;

  -- 9d. The hash does not depend on the session time zone.
  begin
    update career.ats_job_snapshot set source_posted_at = '2026-09-01T12:00:00Z' where job_source_id = src and external_job_id = '3';
    perform set_config('TimeZone', 'UTC', true);
    h1 := career.plan_identity_recovery(a, src)->>'plan_hash';
    perform set_config('TimeZone', 'America/Los_Angeles', true);
    assert career.plan_identity_recovery(a, src)->>'plan_hash' = h1, 'plan hash is time-zone independent';
    raise exception using errcode = 'ZZ001', message = 'case 9d done';
  exception when sqlstate 'ZZ001' then null;
  end;

  assert career.identity_recovery_row_state(j) = pre_j and career.plan_identity_recovery(a, src)->>'plan_hash' = first_hash,
    'every case was undone';

  raise notice 'ApplyGo identity recovery regression passed';
end;
$$;

rollback;
