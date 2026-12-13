-- Duplicate-posting guards and apply-queue hygiene.
--
-- 1. career.ats_url_job_key(url) extracts the provider's own job identity from a posting URL:
--    gh:<id> for Greenhouse (boards. or job-boards. host, /jobs/<id> or ?gh_jid=<id>), and
--    ashby:<uuid> / lever:<uuid> for Ashby and Lever (tenant case ignored). The same posting
--    stored under two URL forms then shares one key. The partial expression index lets ATS
--    ingestion match an incoming posting to an existing row by that key cheaply.
-- 2. One application row per job: a unique index on (person_id, job_id) where job_id is set.
--    Applications without a linked job (Gmail-only confirmations) are unaffected.
-- 3. career.mcp_operation gains (person_id, request_id) for the checkpoint evidence check,
--    which looks operations up by request_id without the tool name.
-- 4. career.application_task_job_eligible also refuses a job with a recorded reason not to
--    apply (_apply_block_reason) or the owner's "Not now" (_apply_rejected_at), matching the
--    lease gates, so such jobs stop being queued.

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
      substring(lower(p_url) from 'ashbyhq\.com/[^/?#]+/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')
    when lower(p_url) like '%lever.co/%' then 'lever:' ||
      substring(lower(p_url) from 'lever\.co/[^/?#]+/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')
  end
$$;

create index if not exists job_posting_person_ats_url_key_idx
  on career.job_posting (person_id, career.ats_url_job_key(url))
  where career.ats_url_job_key(url) is not null;

create unique index if not exists application_person_job_uidx
  on career.application (person_id, job_id)
  where job_id is not null;

create index if not exists mcp_operation_person_request_idx
  on career.mcp_operation (person_id, request_id);

create or replace function career.application_task_job_eligible(p_job_id uuid)
returns boolean
language sql
stable
set search_path to 'career', 'public', 'pg_temp'
as $$
  select coalesce((
    select j.status = 'recommended'
       and j.fit_score is not null
       and career.dashboard_job_link_verified(j.id)
       and nullif(btrim(coalesce(j.description_snapshot->>'_apply_block_reason','')),'') is null
       and j.description_snapshot->>'_apply_rejected_at' is null
       and not exists (
         select 1 from career.application ap
         where ap.person_id = j.person_id and ap.job_id = j.id
           and (ap.applied_at is not null
                or lower(coalesce(ap.status,'')) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready')))
    from career.job_posting j
    where j.id = p_job_id
  ), false);
$$;
