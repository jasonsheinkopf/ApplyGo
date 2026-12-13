-- Follow-up to 016.
--
-- 1. career.ats_url_job_key keeps the board tenant for Ashby and Lever
--    (ashby:<tenant>/<uuid>, lever:<tenant>/<uuid>, tenant lowercased). 016 keyed on the
--    posting UUID alone, so a lead URL naming another company's board matched a posting on
--    this one. Greenhouse keeps gh:<id>: its job ids are global and the ?gh_jid= form on a
--    company's own site names no board. The expression index is rebuilt for the new values.
-- 2. career.application_task_job_eligible returns to its 011 definition. 016 also made it
--    refuse jobs with _apply_block_reason or _apply_rejected_at, but the apply gates read their
--    candidates through this function and refuse those jobs themselves, reporting each one in
--    blocked_summary with its reason; with the stricter function those jobs vanished from the
--    report instead. Leasing was already safe.

create or replace function career.ats_url_job_key(p_url text)
returns text
language sql
immutable
parallel safe
as $$
  select case
    when lower(p_url) like '%greenhouse.io/%' then 'gh:' || coalesce(
      substring(lower(p_url) from 'greenhouse\.io/[^/?#]+/jobs/([0-9]+)'),
      substring(lower(p_url) from '[?&]gh_jid=([0-9]+)'))
    when lower(p_url) like '%ashbyhq.com/%' then 'ashby:' ||
      substring(lower(p_url) from 'ashbyhq\.com/([^/?#]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')
    when lower(p_url) like '%lever.co/%' then 'lever:' ||
      substring(lower(p_url) from 'lever\.co/([^/?#]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')
  end
$$;

reindex index career.job_posting_person_ats_url_key_idx;

create or replace function career.application_task_job_eligible(p_job_id uuid)
returns boolean
language sql
stable
set search_path to 'career','public','pg_temp'
as $function$
  select coalesce((
    select j.status = 'recommended'
       and j.fit_score is not null
       and career.dashboard_job_link_verified(j.id)
       and not exists (
         select 1 from career.application ap
         where ap.person_id = j.person_id and ap.job_id = j.id
           and (ap.applied_at is not null
                or lower(coalesce(ap.status,'')) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')))
    from career.job_posting j
    where j.id = p_job_id
  ), false);
$function$;
