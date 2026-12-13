-- ApplyGo transactional smoke test. Safe to run on an installation: it rolls
-- back all test rows. It validates person scoping, workspace/profile/strategy,
-- optimizer persistence, and the production-search completion guard.

begin;

do $$
declare
  v_person text := '__applygo_smoke__';
  v_run uuid;
begin
  insert into career.person(id,full_name) values (v_person,'ApplyGo Smoke Test');
  insert into career.person_workspace(person_id,profile_slug,onboarding_status)
    values (v_person,'applygo_smoke','in_progress');
  insert into career.job_search_profile(person_id,active) values (v_person,true);
  insert into career.search_strategy(person_id,active) values (v_person,true);

  insert into career.optimizer_run(person_id,status,summary)
    values (v_person,'completed','{"smoke":true}'::jsonb);

  insert into career.search_run(person_id,status,summary)
    values (v_person,'running','{}'::jsonb)
    returning id into v_run;

  -- A completed production run without method/funnel/deep-review telemetry must fail.
  begin
    update career.search_run set status='completed' where id=v_run;
    raise exception 'SMOKE FAILURE: completion guard allowed incomplete telemetry';
  exception
    when others then
      if position('Cannot mark search_run' in sqlerrm)=0 then
        raise;
      end if;
  end;

  if not exists(select 1 from career.person_workspace where person_id=v_person and profile_slug='applygo_smoke') then
    raise exception 'SMOKE FAILURE: workspace persistence';
  end if;
  if not exists(select 1 from career.optimizer_run where person_id=v_person) then
    raise exception 'SMOKE FAILURE: optimizer persistence';
  end if;
end $$;

rollback;

select 'applygo_smoke_test' as check_name, 'passed' as status;

