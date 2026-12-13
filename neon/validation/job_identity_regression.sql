-- ApplyGo job identity regression (#122). Transactional like smoke_test.sql:
-- every fixture row is rolled back.
--
-- Proves that:
--   * distinct postings that differ only by an identifying query parameter
--     (Nuro / CoreWeave Greenhouse-embedded URLs) get distinct URL fallback keys
--     and can both be stored, where the former split_part(url,'?',1) key collided;
--   * tracking parameters, parameter order and trailing slashes do not split one
--     posting into several keys;
--   * URLs without identifying parameters keep exactly their previous key;
--   * the provider external-ID branch (scoped to the source) is unchanged and
--     repeat computation is stable.

begin;

do $$
declare
  v_person text := '__applygo_identity__';
  v_source uuid := '00000000-0000-4000-8000-0000000000aa';
  old_key text;
  k1 text; k2 text;
begin
  -- 1. Distinct Nuro / CoreWeave postings no longer collapse.
  k1 := career.compute_job_identity_key('Nuro','Engineer A','CA',null,'https://nuro.ai/careersitem?gh_jid=7793005',null);
  k2 := career.compute_job_identity_key('Nuro','Engineer B','CA',null,'https://nuro.ai/careersitem?gh_jid=7793999',null);
  assert k1 <> k2, 'distinct Nuro gh_jid postings must not share a URL key';
  old_key := md5('url|' || lower(regexp_replace(split_part('https://nuro.ai/careersitem?gh_jid=7793005','?',1), '/+$', '')));
  assert old_key = md5('url|' || lower(regexp_replace(split_part('https://nuro.ai/careersitem?gh_jid=7793999','?',1), '/+$', ''))),
    'fixture: the former formula collapsed these two postings';
  assert career.compute_job_identity_key('CoreWeave','SRE','NJ',null,'https://coreweave.com/careers/job?gh_jid=4581234',null)
      <> career.compute_job_identity_key('CoreWeave','SRE II','NJ',null,'https://coreweave.com/careers/job?gh_jid=4581299',null),
    'distinct CoreWeave gh_jid postings must not share a URL key';

  -- 2. The same posting stays one key across tracking noise and formatting.
  assert career.compute_job_identity_key(null,null,null,null,'https://nuro.ai/careersitem?gh_jid=7793005',null)
       = career.compute_job_identity_key(null,null,null,null,' HTTPS://Nuro.ai/careersitem?utm_source=linkedin&gh_jid=7793005&gh_src=abc#apply ',null),
    'tracking parameters, case, whitespace and a post-query anchor must not change identity';
  assert career.canonical_job_url('https://x.test/jobs?b=2&a=1') = career.canonical_job_url('https://x.test/jobs/?a=1&b=2'),
    'parameter order and trailing slash must not change identity';

  -- 3. Backward compatibility: no identifying query means the previous key.
  assert career.compute_job_identity_key(null,null,null,null,'https://jobs.lever.co/acme/1234-abcd/',null)
       = md5('url|' || lower(regexp_replace(split_part('https://jobs.lever.co/acme/1234-abcd/','?',1), '/+$', ''))),
    'URLs without a query must keep their previous key';
  assert career.compute_job_identity_key(null,null,null,null,'https://jobs.lever.co/acme/1234?utm_source=x&lever-source=y',null)
       = md5('url|https://jobs.lever.co/acme/1234'),
    'URLs with only tracking parameters must keep their previous key';

  -- 4. Preferred identity: provider ID scoped to the source, unchanged and stable.
  assert career.compute_job_identity_key('Nuro','A','CA','7793005','https://nuro.ai/careersitem?gh_jid=7793005',v_source)
       = md5('external|' || v_source::text || '|7793005'),
    'external-ID branch must be unchanged';
  assert career.compute_job_identity_key('Nuro','A','CA','7793005','https://other.example/x',v_source)
       = career.compute_job_identity_key('Nuro','renamed','NY','7793005','https://nuro.ai/careersitem?gh_jid=7793005',v_source),
    'external-ID identity must not depend on URL, title or location';

  -- 5. Both distinct postings persist under the unique identity index.
  insert into career.person(id,full_name) values (v_person,'Identity Fixture');
  insert into career.job_posting(person_id,company,title,url,status,job_identity_key)
  values (v_person,'Nuro','Engineer A','https://nuro.ai/careersitem?gh_jid=7793005','shadow_candidate',k1),
         (v_person,'Nuro','Engineer B','https://nuro.ai/careersitem?gh_jid=7793999','shadow_candidate',k2);
  assert (select count(*) from career.job_posting where person_id=v_person) = 2, 'both distinct postings must be stored';

  raise notice 'ApplyGo job identity regression passed';
end;
$$;

rollback;
