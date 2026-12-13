-- Live production schema captured 2026-10-07 for issue #1255.
-- Apply once using the checksum ledger. No production row data is included.
CREATE VIEW career."search_source_coverage" WITH (security_invoker=true) AS  SELECT count(*) FILTER (WHERE c.active) AS active_companies,
    count(DISTINCT c.id) FILTER (WHERE c.active AND s.id IS NOT NULL) AS companies_with_source,
    count(DISTINCT c.id) FILTER (WHERE c.active AND s.active AND s.retrieval_mode = 'public_api'::text) AS companies_with_public_api,
    count(DISTINCT c.id) FILTER (WHERE c.active AND s.active AND s.retrieval_mode = 'official_page'::text) AS companies_with_official_page_fallback,
    count(*) FILTER (WHERE c.active AND s.active) AS active_sources
   FROM career.company c
     LEFT JOIN career.company_job_source s ON s.company_id = c.id;

CREATE VIEW career."skill_evidence" WITH (security_invoker=true) AS  SELECT s.id AS skill_id,
    s.canonical_name AS skill,
    s.category,
    s.confidence AS skill_confidence,
    c.id AS claim_id,
    c.statement,
    c.confidence AS claim_confidence,
    c.resume_safe,
    cs.evidence_strength,
    e.organization,
    e.title AS experience_title,
    p.name AS project_name
   FROM career.skill s
     JOIN career.claim_skill cs ON cs.skill_id = s.id
     JOIN career.claim c ON c.id = cs.claim_id
     LEFT JOIN career.experience e ON e.id = c.experience_id
     LEFT JOIN career.project p ON p.id = c.project_id
  WHERE c.status = 'active'::text;

CREATE TRIGGER job_posting_repost_fingerprint_trg BEFORE INSERT OR UPDATE OF person_id, company_id, company, title, location, job_identity_key, repost_suspected, locale_mirror_suspected ON career.job_posting FOR EACH ROW EXECUTE FUNCTION career.job_posting_set_repost_fingerprint();

CREATE TRIGGER trg_hard_filter_reason_taxonomy BEFORE INSERT OR UPDATE OF stage, reason_breakdown ON career.search_funnel_metric FOR EACH ROW EXECUTE FUNCTION career.enforce_hard_filter_reason_taxonomy();

CREATE TRIGGER search_run_freeze_source_assignment BEFORE INSERT OR UPDATE ON career.search_run FOR EACH ROW EXECUTE FUNCTION career.freeze_search_run_source_assignment();

CREATE TRIGGER trg_search_run_requires_telemetry BEFORE INSERT OR UPDATE OF status ON career.search_run FOR EACH ROW EXECUTE FUNCTION career.enforce_completed_search_run_telemetry();
