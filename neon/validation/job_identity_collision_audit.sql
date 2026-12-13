-- ApplyGo job identity collision audit (#122). READ-ONLY: selects only.
-- Run through an authorized read path; it changes nothing. Output contains
-- canonical IDs and counts only; review results before any remediation.
--
-- A. One canonical job observed under more than one provider external ID:
--    the strongest evidence that distinct postings were merged.
select 'observations_with_multiple_external_ids' as finding,
       jo.person_id, jo.job_id::text,
       count(distinct jo.external_job_id) as distinct_external_ids,
       min(jo.observed_at) as first_observed, max(jo.observed_at) as last_observed
from career.job_observation jo
where jo.external_job_id is not null
group by jo.person_id, jo.job_id
having count(distinct jo.external_job_id) > 1
order by distinct_external_ids desc
limit 200;

-- B. Canonical jobs keyed by the former query-stripped URL formula while their
--    URL carries an identifying query parameter (e.g. gh_jid). These keys could
--    have absorbed sibling postings.
select 'query_stripped_url_key' as finding,
       j.person_id, j.id::text as job_id, j.company, j.external_job_id,
       career.canonical_job_url(j.url) as canonical_url
from career.job_posting j
where j.url like '%?%'
  and j.job_identity_key = md5('url|' || lower(regexp_replace(split_part(trim(j.url),'?',1), '/+$', '')))
  and j.job_identity_key <> career.compute_job_identity_key(j.company, j.title, j.location, null, j.url, null)
limit 200;

-- C. Shared ATS snapshots: distinct provider IDs for one company that reduce to
--    the same query-stripped URL. Each group is a set of postings the former
--    URL formula would have merged.
select 'snapshot_ids_sharing_stripped_url' as finding,
       s.company_id::text,
       lower(regexp_replace(split_part(trim(s.url),'?',1), '/+$', '')) as stripped_url,
       count(distinct s.external_job_id) as distinct_external_ids
from career.ats_job_snapshot s
where s.url like '%?%'
group by s.company_id, lower(regexp_replace(split_part(trim(s.url),'?',1), '/+$', ''))
having count(distinct s.external_job_id) > 1
order by distinct_external_ids desc
limit 200;
