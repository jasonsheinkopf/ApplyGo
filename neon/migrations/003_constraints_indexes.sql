-- Live production schema captured 2026-10-07 for issue #1255.
-- Apply once using the checksum ledger. No production row data is included.
ALTER TABLE career."agent_playbook" ADD CONSTRAINT "agent_playbook_pkey" PRIMARY KEY (key);

ALTER TABLE career."application" ADD CONSTRAINT "application_pkey" PRIMARY KEY (id);

ALTER TABLE career."application_event" ADD CONSTRAINT "application_event_person_source_external_id_key" UNIQUE (person_id, source_type, source_external_id);

ALTER TABLE career."application_event" ADD CONSTRAINT "application_event_pkey" PRIMARY KEY (id);

ALTER TABLE career."ats_hydration_run" ADD CONSTRAINT "ats_hydration_run_pkey" PRIMARY KEY (id);

ALTER TABLE career."ats_hydration_source_result" ADD CONSTRAINT "ats_hydration_source_result_pkey" PRIMARY KEY (id);

ALTER TABLE career."ats_job_snapshot" ADD CONSTRAINT "ats_job_snapshot_job_source_id_external_job_id_key" UNIQUE (job_source_id, external_job_id);

ALTER TABLE career."ats_job_snapshot" ADD CONSTRAINT "ats_job_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE career."ats_provider" ADD CONSTRAINT "ats_provider_pkey" PRIMARY KEY (provider_key);

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_confidence_check" CHECK (confidence = ANY (ARRAY['hypothesis'::text, 'supported'::text, 'verified'::text]));

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_failure_count_check" CHECK (failure_count >= 0);

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_knowledge_key_key" UNIQUE (knowledge_key);

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_pkey" PRIMARY KEY (id);

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_success_count_check" CHECK (success_count >= 0);

ALTER TABLE career."change_log" ADD CONSTRAINT "change_log_pkey" PRIMARY KEY (id);

ALTER TABLE career."claim" ADD CONSTRAINT "claim_pkey" PRIMARY KEY (id);

ALTER TABLE career."claim_skill" ADD CONSTRAINT "claim_skill_pkey" PRIMARY KEY (claim_id, skill_id);

ALTER TABLE career."company" ADD CONSTRAINT "company_normalized_name_key" UNIQUE (normalized_name);

ALTER TABLE career."company" ADD CONSTRAINT "company_pkey" PRIMARY KEY (id);

ALTER TABLE career."company_bulk_source" ADD CONSTRAINT "company_bulk_source_pkey" PRIMARY KEY (id);

ALTER TABLE career."company_bulk_source" ADD CONSTRAINT "company_bulk_source_source_url_key" UNIQUE (source_url);

ALTER TABLE career."company_bulk_source" ADD CONSTRAINT "company_bulk_source_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'completed'::text, 'blocked'::text]));

ALTER TABLE career."company_investigation_queue" ADD CONSTRAINT "company_investigation_queue_pkey" PRIMARY KEY (id);

ALTER TABLE career."company_investigation_queue" ADD CONSTRAINT "company_investigation_queue_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'investigating'::text, 'promoted'::text, 'rejected'::text, 'deferred'::text]));

ALTER TABLE career."company_job_source" ADD CONSTRAINT "company_job_source_company_id_provider_key_tenant_key_key" UNIQUE (company_id, provider_key, tenant_key);

ALTER TABLE career."company_job_source" ADD CONSTRAINT "company_job_source_pkey" PRIMARY KEY (id);

ALTER TABLE career."company_job_source" ADD CONSTRAINT "company_job_source_retrieval_mode_check" CHECK (retrieval_mode = ANY (ARRAY['public_api'::text, 'official_page'::text, 'web_discovery'::text]));

ALTER TABLE career."computer_resume" ADD CONSTRAINT "computer_resume_pkey" PRIMARY KEY (resume_id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_mode_check" CHECK (mode = ANY (ARRAY['prepare'::text, 'submit'::text]));

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_pkey" PRIMARY KEY (id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_request_id_key" UNIQUE (request_id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'running'::text, 'prepared'::text, 'submission_pending_confirmation'::text, 'invalid'::text, 'blocked'::text, 'failed'::text, 'cancelled'::text]));

ALTER TABLE career."computer_worker" ADD CONSTRAINT "computer_worker_id_check" CHECK (id);

ALTER TABLE career."computer_worker" ADD CONSTRAINT "computer_worker_pkey" PRIMARY KEY (id);

ALTER TABLE career."cover_letter" ADD CONSTRAINT "cover_letter_pkey" PRIMARY KEY (id);

ALTER TABLE career."cover_letter_version" ADD CONSTRAINT "cover_letter_version_pkey" PRIMARY KEY (id);

ALTER TABLE career."dashboard_access" ADD CONSTRAINT "dashboard_access_pkey" PRIMARY KEY (id);

ALTER TABLE career."dashboard_access" ADD CONSTRAINT "dashboard_access_principal_check" CHECK (email IS NOT NULL OR token_hash IS NOT NULL);

ALTER TABLE career."dashboard_access" ADD CONSTRAINT "dashboard_access_role_check" CHECK (role = ANY (ARRAY['viewer'::text, 'owner'::text]));

ALTER TABLE career."dashboard_device" ADD CONSTRAINT "dashboard_device_credential_hash_key" UNIQUE (credential_hash);

ALTER TABLE career."dashboard_device" ADD CONSTRAINT "dashboard_device_person_ids_check" CHECK (cardinality(person_ids) > 0);

ALTER TABLE career."dashboard_device" ADD CONSTRAINT "dashboard_device_pkey" PRIMARY KEY (id);

ALTER TABLE career."dashboard_device" ADD CONSTRAINT "dashboard_device_role_check" CHECK (role = ANY (ARRAY['viewer'::text, 'owner'::text]));

ALTER TABLE career."dashboard_pairing_code" ADD CONSTRAINT "dashboard_pairing_code_code_hash_key" UNIQUE (code_hash);

ALTER TABLE career."dashboard_pairing_code" ADD CONSTRAINT "dashboard_pairing_code_person_ids_check" CHECK (cardinality(person_ids) > 0);

ALTER TABLE career."dashboard_pairing_code" ADD CONSTRAINT "dashboard_pairing_code_pkey" PRIMARY KEY (id);

ALTER TABLE career."dashboard_pairing_code" ADD CONSTRAINT "dashboard_pairing_code_role_check" CHECK (role = ANY (ARRAY['viewer'::text, 'owner'::text]));

ALTER TABLE career."dashboard_pairing_code" ADD CONSTRAINT "dashboard_pairing_code_use_count_check" CHECK (use_count >= 0);

ALTER TABLE career."education" ADD CONSTRAINT "education_pkey" PRIMARY KEY (id);

ALTER TABLE career."experience" ADD CONSTRAINT "experience_pkey" PRIMARY KEY (id);

ALTER TABLE career."fact_issue" ADD CONSTRAINT "fact_issue_pkey" PRIMARY KEY (id);

ALTER TABLE career."identity_recovery_action" ADD CONSTRAINT "identity_recovery_action_action_check" CHECK (action = ANY (ARRAY['restore_anchor_content'::text, 'create_sibling'::text]));

ALTER TABLE career."identity_recovery_action" ADD CONSTRAINT "identity_recovery_action_pkey" PRIMARY KEY (id);

ALTER TABLE career."interview_story" ADD CONSTRAINT "interview_story_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_feedback" ADD CONSTRAINT "job_feedback_feedback_type_check" CHECK (feedback_type = ANY (ARRAY['pass'::text, 'invalid'::text]));

ALTER TABLE career."job_feedback" ADD CONSTRAINT "job_feedback_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_keyword" ADD CONSTRAINT "job_keyword_job_id_keyword_id_observed_phrase_source_type_key" UNIQUE (job_id, keyword_id, observed_phrase, source_type);

ALTER TABLE career."job_keyword" ADD CONSTRAINT "job_keyword_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_observation" ADD CONSTRAINT "job_observation_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_dashboard_states_require_fit" CHECK ((COALESCE(lower(status), ''::text) <> ALL (ARRAY['recommended'::text, 'live'::text])) OR fit_score IS NOT NULL);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_fit_score_0_100" CHECK (fit_score IS NULL OR fit_score >= 0::numeric AND fit_score <= 100::numeric);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_person_id_url_key" UNIQUE (person_id, url);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_requirement" ADD CONSTRAINT "job_requirement_pkey" PRIMARY KEY (id);

ALTER TABLE career."job_requirement_skill" ADD CONSTRAINT "job_requirement_skill_pkey" PRIMARY KEY (requirement_id, skill_id);

ALTER TABLE career."job_search_profile" ADD CONSTRAINT "job_search_profile_pkey" PRIMARY KEY (person_id);

ALTER TABLE career."keyword" ADD CONSTRAINT "keyword_person_id_normalized_term_key" UNIQUE (person_id, normalized_term);

ALTER TABLE career."keyword" ADD CONSTRAINT "keyword_pkey" PRIMARY KEY (id);

ALTER TABLE career."keyword_alias" ADD CONSTRAINT "keyword_alias_keyword_id_normalized_alias_key" UNIQUE (keyword_id, normalized_alias);

ALTER TABLE career."keyword_alias" ADD CONSTRAINT "keyword_alias_pkey" PRIMARY KEY (id);

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_one_source" CHECK (num_nonnulls(claim_id, skill_id, project_id, experience_id, publication_id, education_id) = 1);

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_pkey" PRIMARY KEY (id);

ALTER TABLE career."mcp_authorization" ADD CONSTRAINT "mcp_authorization_pkey" PRIMARY KEY (id);

ALTER TABLE career."mcp_client" ADD CONSTRAINT "mcp_client_pkey" PRIMARY KEY (id);

ALTER TABLE career."mcp_code" ADD CONSTRAINT "mcp_code_pkey" PRIMARY KEY (code_hash);

ALTER TABLE career."mcp_code" ADD CONSTRAINT "mcp_code_role_check" CHECK (role = ANY (ARRAY['owner'::text, 'viewer'::text]));

ALTER TABLE career."mcp_email_checkpoint" ADD CONSTRAINT "mcp_email_checkpoint_pkey" PRIMARY KEY (person_id, message_id);

ALTER TABLE career."mcp_email_checkpoint" ADD CONSTRAINT "mcp_email_checkpoint_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'partial'::text, 'processed'::text, 'ignored'::text]));

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_access_hash_key" UNIQUE (access_hash);

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_person_ids_check" CHECK (cardinality(person_ids) > 0);

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_pkey" PRIMARY KEY (id);

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_refresh_hash_key" UNIQUE (refresh_hash);

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_role_check" CHECK (role = ANY (ARRAY['owner'::text, 'viewer'::text]));

ALTER TABLE career."mcp_operation" ADD CONSTRAINT "mcp_operation_pkey" PRIMARY KEY (person_id, tool, request_id);

ALTER TABLE career."mcp_setting" ADD CONSTRAINT "mcp_setting_id_check" CHECK (id = true);

ALTER TABLE career."mcp_setting" ADD CONSTRAINT "mcp_setting_pkey" PRIMARY KEY (id);

ALTER TABLE career."meta" ADD CONSTRAINT "meta_pkey" PRIMARY KEY (key);

ALTER TABLE career."metric" ADD CONSTRAINT "metric_pkey" PRIMARY KEY (id);

ALTER TABLE career."optimizer_run" ADD CONSTRAINT "optimizer_run_pkey" PRIMARY KEY (id);

ALTER TABLE career."pattern" ADD CONSTRAINT "pattern_pkey" PRIMARY KEY (id);

ALTER TABLE career."person" ADD CONSTRAINT "person_pkey" PRIMARY KEY (id);

ALTER TABLE career."person_company_watch" ADD CONSTRAINT "person_company_watch_pkey" PRIMARY KEY (person_id, company_id);

ALTER TABLE career."person_workspace" ADD CONSTRAINT "person_workspace_onboarding_status_check" CHECK (onboarding_status = ANY (ARRAY['pending'::text, 'in_progress'::text, 'active'::text, 'paused'::text, 'archived'::text]));

ALTER TABLE career."person_workspace" ADD CONSTRAINT "person_workspace_pkey" PRIMARY KEY (person_id);

ALTER TABLE career."person_workspace" ADD CONSTRAINT "person_workspace_profile_slug_key" UNIQUE (profile_slug);

ALTER TABLE career."profile_snapshot" ADD CONSTRAINT "profile_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE career."project" ADD CONSTRAINT "project_pkey" PRIMARY KEY (id);

ALTER TABLE career."publication" ADD CONSTRAINT "publication_pkey" PRIMARY KEY (id);

ALTER TABLE career."requirement_claim" ADD CONSTRAINT "requirement_claim_pkey" PRIMARY KEY (requirement_id, claim_id);

ALTER TABLE career."resume_asset" ADD CONSTRAINT "resume_asset_pkey" PRIMARY KEY (id);

ALTER TABLE career."resume_claim_usage" ADD CONSTRAINT "resume_claim_usage_pkey" PRIMARY KEY (resume_id, claim_id, section);

ALTER TABLE career."resume_keyword_observation" ADD CONSTRAINT "resume_keyword_observation_pkey" PRIMARY KEY (id);

ALTER TABLE career."resume_keyword_usage" ADD CONSTRAINT "resume_keyword_usage_pkey" PRIMARY KEY (id);

ALTER TABLE career."resume_keyword_usage" ADD CONSTRAINT "resume_keyword_usage_resume_id_keyword_id_rendered_phrase_s_key" UNIQUE (resume_id, keyword_id, rendered_phrase, section);

ALTER TABLE career."resume_reference" ADD CONSTRAINT "resume_reference_pkey" PRIMARY KEY (id);

ALTER TABLE career."resume_reference" ADD CONSTRAINT "resume_reference_resume_id_key" UNIQUE (resume_id);

ALTER TABLE career."resume_skill_usage" ADD CONSTRAINT "resume_skill_usage_pkey" PRIMARY KEY (resume_id, skill_id);

ALTER TABLE career."resume_version" ADD CONSTRAINT "resume_version_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_decision_check" CHECK (decision = ANY (ARRAY['selected'::text, 'deferred'::text]));

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_run_id_candidate_key_key" UNIQUE (run_id, candidate_key);

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_selection_rank_check" CHECK (selection_rank IS NULL OR selection_rank > 0);

ALTER TABLE career."search_funnel_metric" ADD CONSTRAINT "search_funnel_metric_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_funnel_metric" ADD CONSTRAINT "search_funnel_metric_run_id_stage_key" UNIQUE (run_id, stage);

ALTER TABLE career."search_gap" ADD CONSTRAINT "search_gap_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_method" ADD CONSTRAINT "search_method_pkey" PRIMARY KEY (method_key);

ALTER TABLE career."search_run" ADD CONSTRAINT "search_run_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_run_method" ADD CONSTRAINT "search_run_method_pkey" PRIMARY KEY (id);

ALTER TABLE career."search_strategy" ADD CONSTRAINT "search_strategy_pkey" PRIMARY KEY (person_id);

ALTER TABLE career."skill" ADD CONSTRAINT "skill_person_id_normalized_name_key" UNIQUE (person_id, normalized_name);

ALTER TABLE career."skill" ADD CONSTRAINT "skill_pkey" PRIMARY KEY (id);

ALTER TABLE career."skill_alias" ADD CONSTRAINT "skill_alias_pkey" PRIMARY KEY (id);

ALTER TABLE career."skill_alias" ADD CONSTRAINT "skill_alias_skill_id_normalized_alias_key" UNIQUE (skill_id, normalized_alias);

ALTER TABLE career."source" ADD CONSTRAINT "source_person_id_name_key" UNIQUE (person_id, name);

ALTER TABLE career."source" ADD CONSTRAINT "source_pkey" PRIMARY KEY (id);

ALTER TABLE career."strategy_change" ADD CONSTRAINT "strategy_change_pkey" PRIMARY KEY (id);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_attempt_count_check" CHECK (attempt_count >= 0);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_fingerprint_key" UNIQUE (fingerprint);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_occurrence_count_check" CHECK (occurrence_count > 0);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_pkey" PRIMARY KEY (id);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_priority_check" CHECK (priority >= 0 AND priority <= 100);

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_status_check" CHECK (status = ANY (ARRAY['open'::text, 'in_progress'::text, 'blocked'::text, 'resolved'::text, 'wont_fix'::text]));

ALTER TABLE career."worker_issue_attempt" ADD CONSTRAINT "worker_issue_attempt_outcome_check" CHECK (outcome = ANY (ARRAY['started'::text, 'progress'::text, 'blocked'::text, 'resolved'::text, 'failed'::text, 'deferred'::text]));

ALTER TABLE career."worker_issue_attempt" ADD CONSTRAINT "worker_issue_attempt_pkey" PRIMARY KEY (id);

ALTER TABLE career."application" ADD CONSTRAINT "application_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."application" ADD CONSTRAINT "application_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."application_event" ADD CONSTRAINT "application_event_application_id_fkey" FOREIGN KEY (application_id) REFERENCES career.application(id) ON DELETE CASCADE;

ALTER TABLE career."application_event" ADD CONSTRAINT "application_event_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."application_event" ADD CONSTRAINT "application_event_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."ats_hydration_source_result" ADD CONSTRAINT "ats_hydration_source_result_company_job_source_id_fkey" FOREIGN KEY (company_job_source_id) REFERENCES career.company_job_source(id) ON DELETE CASCADE;

ALTER TABLE career."ats_hydration_source_result" ADD CONSTRAINT "ats_hydration_source_result_run_id_fkey" FOREIGN KEY (run_id) REFERENCES career.ats_hydration_run(id) ON DELETE CASCADE;

ALTER TABLE career."ats_job_snapshot" ADD CONSTRAINT "ats_job_snapshot_company_id_fkey" FOREIGN KEY (company_id) REFERENCES career.company(id) ON DELETE CASCADE;

ALTER TABLE career."ats_job_snapshot" ADD CONSTRAINT "ats_job_snapshot_job_source_id_fkey" FOREIGN KEY (job_source_id) REFERENCES career.company_job_source(id) ON DELETE CASCADE;

ALTER TABLE career."ats_resolution_knowledge" ADD CONSTRAINT "ats_resolution_knowledge_provider_key_fkey" FOREIGN KEY (provider_key) REFERENCES career.ats_provider(provider_key) ON DELETE SET NULL;

ALTER TABLE career."change_log" ADD CONSTRAINT "change_log_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."claim" ADD CONSTRAINT "claim_education_id_fkey" FOREIGN KEY (education_id) REFERENCES career.education(id) ON DELETE CASCADE;

ALTER TABLE career."claim" ADD CONSTRAINT "claim_experience_id_fkey" FOREIGN KEY (experience_id) REFERENCES career.experience(id) ON DELETE CASCADE;

ALTER TABLE career."claim" ADD CONSTRAINT "claim_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."claim" ADD CONSTRAINT "claim_project_id_fkey" FOREIGN KEY (project_id) REFERENCES career.project(id) ON DELETE CASCADE;

ALTER TABLE career."claim" ADD CONSTRAINT "claim_publication_id_fkey" FOREIGN KEY (publication_id) REFERENCES career.publication(id) ON DELETE CASCADE;

ALTER TABLE career."claim_skill" ADD CONSTRAINT "claim_skill_claim_id_fkey" FOREIGN KEY (claim_id) REFERENCES career.claim(id) ON DELETE CASCADE;

ALTER TABLE career."claim_skill" ADD CONSTRAINT "claim_skill_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES career.skill(id) ON DELETE CASCADE;

ALTER TABLE career."company_investigation_queue" ADD CONSTRAINT "company_investigation_queue_company_id_fkey" FOREIGN KEY (company_id) REFERENCES career.company(id);

ALTER TABLE career."company_investigation_queue" ADD CONSTRAINT "company_investigation_queue_promoted_job_source_id_fkey" FOREIGN KEY (promoted_job_source_id) REFERENCES career.company_job_source(id);

ALTER TABLE career."company_job_source" ADD CONSTRAINT "company_job_source_company_id_fkey" FOREIGN KEY (company_id) REFERENCES career.company(id) ON DELETE CASCADE;

ALTER TABLE career."company_job_source" ADD CONSTRAINT "company_job_source_provider_key_fkey" FOREIGN KEY (provider_key) REFERENCES career.ats_provider(provider_key);

ALTER TABLE career."computer_resume" ADD CONSTRAINT "computer_resume_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id);

ALTER TABLE career."computer_resume" ADD CONSTRAINT "computer_resume_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE CASCADE;

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_device_id_fkey" FOREIGN KEY (device_id) REFERENCES career.dashboard_device(id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id);

ALTER TABLE career."computer_run" ADD CONSTRAINT "computer_run_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id);

ALTER TABLE career."cover_letter" ADD CONSTRAINT "cover_letter_application_id_fkey" FOREIGN KEY (application_id) REFERENCES career.application(id) ON DELETE SET NULL;

ALTER TABLE career."cover_letter" ADD CONSTRAINT "cover_letter_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."cover_letter" ADD CONSTRAINT "cover_letter_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."cover_letter_version" ADD CONSTRAINT "cover_letter_version_application_id_fkey" FOREIGN KEY (application_id) REFERENCES career.application(id) ON DELETE SET NULL;

ALTER TABLE career."cover_letter_version" ADD CONSTRAINT "cover_letter_version_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."cover_letter_version" ADD CONSTRAINT "cover_letter_version_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."dashboard_access" ADD CONSTRAINT "dashboard_access_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."dashboard_device" ADD CONSTRAINT "dashboard_device_pairing_code_id_fkey" FOREIGN KEY (pairing_code_id) REFERENCES career.dashboard_pairing_code(id) ON DELETE SET NULL;

ALTER TABLE career."education" ADD CONSTRAINT "education_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."experience" ADD CONSTRAINT "experience_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."fact_issue" ADD CONSTRAINT "fact_issue_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."identity_recovery_action" ADD CONSTRAINT "identity_recovery_action_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."interview_story" ADD CONSTRAINT "interview_story_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."job_feedback" ADD CONSTRAINT "job_feedback_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE CASCADE;

ALTER TABLE career."job_feedback" ADD CONSTRAINT "job_feedback_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."job_keyword" ADD CONSTRAINT "job_keyword_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE CASCADE;

ALTER TABLE career."job_keyword" ADD CONSTRAINT "job_keyword_keyword_id_fkey" FOREIGN KEY (keyword_id) REFERENCES career.keyword(id) ON DELETE CASCADE;

ALTER TABLE career."job_keyword" ADD CONSTRAINT "job_keyword_requirement_id_fkey" FOREIGN KEY (requirement_id) REFERENCES career.job_requirement(id) ON DELETE SET NULL;

ALTER TABLE career."job_observation" ADD CONSTRAINT "job_observation_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE CASCADE;

ALTER TABLE career."job_observation" ADD CONSTRAINT "job_observation_job_source_id_fkey" FOREIGN KEY (job_source_id) REFERENCES career.company_job_source(id) ON DELETE SET NULL;

ALTER TABLE career."job_observation" ADD CONSTRAINT "job_observation_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_company_id_fkey" FOREIGN KEY (company_id) REFERENCES career.company(id);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_job_source_id_fkey" FOREIGN KEY (job_source_id) REFERENCES career.company_job_source(id);

ALTER TABLE career."job_posting" ADD CONSTRAINT "job_posting_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."job_requirement" ADD CONSTRAINT "job_requirement_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE CASCADE;

ALTER TABLE career."job_requirement_skill" ADD CONSTRAINT "job_requirement_skill_requirement_id_fkey" FOREIGN KEY (requirement_id) REFERENCES career.job_requirement(id) ON DELETE CASCADE;

ALTER TABLE career."job_requirement_skill" ADD CONSTRAINT "job_requirement_skill_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES career.skill(id) ON DELETE CASCADE;

ALTER TABLE career."job_search_profile" ADD CONSTRAINT "job_search_profile_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."keyword" ADD CONSTRAINT "keyword_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_alias" ADD CONSTRAINT "keyword_alias_keyword_id_fkey" FOREIGN KEY (keyword_id) REFERENCES career.keyword(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_claim_id_fkey" FOREIGN KEY (claim_id) REFERENCES career.claim(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_education_id_fkey" FOREIGN KEY (education_id) REFERENCES career.education(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_experience_id_fkey" FOREIGN KEY (experience_id) REFERENCES career.experience(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_keyword_id_fkey" FOREIGN KEY (keyword_id) REFERENCES career.keyword(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_project_id_fkey" FOREIGN KEY (project_id) REFERENCES career.project(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_publication_id_fkey" FOREIGN KEY (publication_id) REFERENCES career.publication(id) ON DELETE CASCADE;

ALTER TABLE career."keyword_evidence" ADD CONSTRAINT "keyword_evidence_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES career.skill(id) ON DELETE CASCADE;

ALTER TABLE career."mcp_authorization" ADD CONSTRAINT "mcp_authorization_client_id_fkey" FOREIGN KEY (client_id) REFERENCES career.mcp_client(id);

ALTER TABLE career."mcp_code" ADD CONSTRAINT "mcp_code_client_id_fkey" FOREIGN KEY (client_id) REFERENCES career.mcp_client(id);

ALTER TABLE career."mcp_email_checkpoint" ADD CONSTRAINT "mcp_email_checkpoint_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id);

ALTER TABLE career."mcp_grant" ADD CONSTRAINT "mcp_grant_client_id_fkey" FOREIGN KEY (client_id) REFERENCES career.mcp_client(id);

ALTER TABLE career."mcp_operation" ADD CONSTRAINT "mcp_operation_grant_id_fkey" FOREIGN KEY (grant_id) REFERENCES career.mcp_grant(id);

ALTER TABLE career."mcp_operation" ADD CONSTRAINT "mcp_operation_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id);

ALTER TABLE career."metric" ADD CONSTRAINT "metric_claim_id_fkey" FOREIGN KEY (claim_id) REFERENCES career.claim(id) ON DELETE CASCADE;

ALTER TABLE career."metric" ADD CONSTRAINT "metric_experience_id_fkey" FOREIGN KEY (experience_id) REFERENCES career.experience(id) ON DELETE CASCADE;

ALTER TABLE career."metric" ADD CONSTRAINT "metric_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."metric" ADD CONSTRAINT "metric_project_id_fkey" FOREIGN KEY (project_id) REFERENCES career.project(id) ON DELETE CASCADE;

ALTER TABLE career."optimizer_run" ADD CONSTRAINT "optimizer_run_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."optimizer_run" ADD CONSTRAINT "optimizer_run_source_search_run_id_fkey" FOREIGN KEY (source_search_run_id) REFERENCES career.search_run(id) ON DELETE SET NULL;

ALTER TABLE career."pattern" ADD CONSTRAINT "pattern_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."person_company_watch" ADD CONSTRAINT "person_company_watch_company_id_fkey" FOREIGN KEY (company_id) REFERENCES career.company(id) ON DELETE CASCADE;

ALTER TABLE career."person_company_watch" ADD CONSTRAINT "person_company_watch_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."person_workspace" ADD CONSTRAINT "person_workspace_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."profile_snapshot" ADD CONSTRAINT "profile_snapshot_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."project" ADD CONSTRAINT "project_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."publication" ADD CONSTRAINT "publication_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."requirement_claim" ADD CONSTRAINT "requirement_claim_claim_id_fkey" FOREIGN KEY (claim_id) REFERENCES career.claim(id) ON DELETE CASCADE;

ALTER TABLE career."requirement_claim" ADD CONSTRAINT "requirement_claim_requirement_id_fkey" FOREIGN KEY (requirement_id) REFERENCES career.job_requirement(id) ON DELETE CASCADE;

ALTER TABLE career."resume_asset" ADD CONSTRAINT "resume_asset_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."resume_claim_usage" ADD CONSTRAINT "resume_claim_usage_claim_id_fkey" FOREIGN KEY (claim_id) REFERENCES career.claim(id) ON DELETE CASCADE;

ALTER TABLE career."resume_claim_usage" ADD CONSTRAINT "resume_claim_usage_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE CASCADE;

ALTER TABLE career."resume_keyword_observation" ADD CONSTRAINT "resume_keyword_observation_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE CASCADE;

ALTER TABLE career."resume_keyword_observation" ADD CONSTRAINT "resume_keyword_observation_keyword_id_fkey" FOREIGN KEY (keyword_id) REFERENCES career.keyword(id) ON DELETE CASCADE;

ALTER TABLE career."resume_keyword_observation" ADD CONSTRAINT "resume_keyword_observation_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE SET NULL;

ALTER TABLE career."resume_keyword_usage" ADD CONSTRAINT "resume_keyword_usage_keyword_id_fkey" FOREIGN KEY (keyword_id) REFERENCES career.keyword(id) ON DELETE CASCADE;

ALTER TABLE career."resume_keyword_usage" ADD CONSTRAINT "resume_keyword_usage_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE CASCADE;

ALTER TABLE career."resume_reference" ADD CONSTRAINT "resume_reference_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE CASCADE;

ALTER TABLE career."resume_skill_usage" ADD CONSTRAINT "resume_skill_usage_resume_id_fkey" FOREIGN KEY (resume_id) REFERENCES career.resume_version(id) ON DELETE CASCADE;

ALTER TABLE career."resume_skill_usage" ADD CONSTRAINT "resume_skill_usage_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES career.skill(id) ON DELETE CASCADE;

ALTER TABLE career."resume_version" ADD CONSTRAINT "resume_version_application_id_fkey" FOREIGN KEY (application_id) REFERENCES career.application(id) ON DELETE SET NULL;

ALTER TABLE career."resume_version" ADD CONSTRAINT "resume_version_job_id_fkey" FOREIGN KEY (job_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."resume_version" ADD CONSTRAINT "resume_version_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_job_posting_id_fkey" FOREIGN KEY (job_posting_id) REFERENCES career.job_posting(id) ON DELETE SET NULL;

ALTER TABLE career."search_candidate_decision" ADD CONSTRAINT "search_candidate_decision_run_id_fkey" FOREIGN KEY (run_id) REFERENCES career.search_run(id) ON DELETE CASCADE;

ALTER TABLE career."search_funnel_metric" ADD CONSTRAINT "search_funnel_metric_run_id_fkey" FOREIGN KEY (run_id) REFERENCES career.search_run(id) ON DELETE CASCADE;

ALTER TABLE career."search_gap" ADD CONSTRAINT "search_gap_optimizer_run_id_fkey" FOREIGN KEY (optimizer_run_id) REFERENCES career.optimizer_run(id) ON DELETE SET NULL;

ALTER TABLE career."search_gap" ADD CONSTRAINT "search_gap_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."search_run" ADD CONSTRAINT "search_run_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."search_run_method" ADD CONSTRAINT "search_run_method_company_job_source_id_fkey" FOREIGN KEY (company_job_source_id) REFERENCES career.company_job_source(id) ON DELETE SET NULL;

ALTER TABLE career."search_run_method" ADD CONSTRAINT "search_run_method_method_key_fkey" FOREIGN KEY (method_key) REFERENCES career.search_method(method_key);

ALTER TABLE career."search_run_method" ADD CONSTRAINT "search_run_method_run_id_fkey" FOREIGN KEY (run_id) REFERENCES career.search_run(id) ON DELETE CASCADE;

ALTER TABLE career."search_strategy" ADD CONSTRAINT "search_strategy_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."skill" ADD CONSTRAINT "skill_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."skill_alias" ADD CONSTRAINT "skill_alias_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES career.skill(id) ON DELETE CASCADE;

ALTER TABLE career."source" ADD CONSTRAINT "source_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."strategy_change" ADD CONSTRAINT "strategy_change_optimizer_run_id_fkey" FOREIGN KEY (optimizer_run_id) REFERENCES career.optimizer_run(id) ON DELETE SET NULL;

ALTER TABLE career."strategy_change" ADD CONSTRAINT "strategy_change_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."worker_issue" ADD CONSTRAINT "worker_issue_person_id_fkey" FOREIGN KEY (person_id) REFERENCES career.person(id) ON DELETE CASCADE;

ALTER TABLE career."worker_issue_attempt" ADD CONSTRAINT "worker_issue_attempt_issue_id_fkey" FOREIGN KEY (issue_id) REFERENCES career.worker_issue(id) ON DELETE CASCADE;

CREATE INDEX idx_agent_playbook_active ON career.agent_playbook USING btree (active);

CREATE INDEX idx_application_a8452ca7 ON career.application USING btree (person_id);

CREATE INDEX idx_application_d697ea38 ON career.application USING btree (job_id);

CREATE INDEX application_event_application_id_idx ON career.application_event USING btree (application_id);

CREATE INDEX application_event_job_id_idx ON career.application_event USING btree (job_id);

CREATE INDEX ats_hydration_source_result_run_idx ON career.ats_hydration_source_result USING btree (run_id);

CREATE INDEX ats_hydration_source_result_source_idx ON career.ats_hydration_source_result USING btree (company_job_source_id, started_at DESC);

CREATE INDEX ats_job_snapshot_active_idx ON career.ats_job_snapshot USING btree (active, last_seen_at DESC);

CREATE INDEX ats_job_snapshot_company_idx ON career.ats_job_snapshot USING btree (company_id, last_seen_at DESC);

CREATE INDEX ats_job_snapshot_posted_idx ON career.ats_job_snapshot USING btree (source_posted_at DESC NULLS LAST);

CREATE INDEX ats_resolution_knowledge_provider_idx ON career.ats_resolution_knowledge USING btree (provider_key, active, confidence);

CREATE INDEX ats_resolution_knowledge_type_idx ON career.ats_resolution_knowledge USING btree (technique_type, active);

CREATE INDEX idx_change_log_a8452ca7 ON career.change_log USING btree (person_id);

CREATE INDEX claim_exp_idx ON career.claim USING btree (experience_id);

CREATE INDEX claim_proj_idx ON career.claim USING btree (project_id);

CREATE INDEX idx_claim_72ef6487 ON career.claim USING btree (publication_id);

CREATE INDEX idx_claim_a8452ca7 ON career.claim USING btree (person_id);

CREATE INDEX idx_claim_d8c60f40 ON career.claim USING btree (education_id);

CREATE INDEX idx_claim_skill_be7632b0 ON career.claim_skill USING btree (claim_id);

CREATE INDEX idx_claim_skill_d38d4c39 ON career.claim_skill USING btree (skill_id);

CREATE INDEX company_bulk_source_status_idx ON career.company_bulk_source USING btree (status, next_page);

CREATE INDEX company_investigation_queue_normalized_name_idx ON career.company_investigation_queue USING btree (normalized_name);

CREATE UNIQUE INDEX company_investigation_queue_source_uniq ON career.company_investigation_queue USING btree (normalized_name, source_kind, COALESCE(source_name, ''::text), COALESCE(source_year, 0));

CREATE INDEX company_investigation_queue_status_priority_idx ON career.company_investigation_queue USING btree (status, priority DESC, discovered_at);

CREATE INDEX company_job_source_provider_key_idx ON career.company_job_source USING btree (provider_key);

CREATE UNIQUE INDEX computer_run_active_job ON career.computer_run USING btree (person_id, job_id) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]));

CREATE INDEX idx_cover_letter_6bc0a4eb ON career.cover_letter USING btree (application_id);

CREATE INDEX idx_cover_letter_a8452ca7 ON career.cover_letter USING btree (person_id);

CREATE INDEX idx_cover_letter_d697ea38 ON career.cover_letter USING btree (job_id);

CREATE INDEX cover_letter_version_person_id_idx ON career.cover_letter_version USING btree (person_id);

CREATE INDEX idx_cover_letter_application ON career.cover_letter_version USING btree (application_id);

CREATE INDEX idx_cover_letter_job ON career.cover_letter_version USING btree (job_id);

CREATE UNIQUE INDEX dashboard_access_email_person_uidx ON career.dashboard_access USING btree (lower(email), person_id);

CREATE INDEX dashboard_access_person_idx ON career.dashboard_access USING btree (person_id) WHERE (active = true);

CREATE INDEX dashboard_access_token_idx ON career.dashboard_access USING btree (token_hash, person_id) WHERE ((active = true) AND (token_hash IS NOT NULL));

CREATE INDEX dashboard_device_active_idx ON career.dashboard_device USING btree (active, paired_at DESC);

CREATE INDEX dashboard_pairing_code_active_expiry_idx ON career.dashboard_pairing_code USING btree (expires_at) WHERE (active = true);

CREATE INDEX idx_education_a8452ca7 ON career.education USING btree (person_id);

CREATE INDEX idx_experience_a8452ca7 ON career.experience USING btree (person_id);

CREATE INDEX idx_fact_issue_a8452ca7 ON career.fact_issue USING btree (person_id);

CREATE UNIQUE INDEX identity_recovery_action_active_uidx ON career.identity_recovery_action USING btree (person_id, job_source_id, action, external_job_id) WHERE (rolled_back_at IS NULL);

CREATE INDEX identity_recovery_action_batch_idx ON career.identity_recovery_action USING btree (batch_id);

CREATE INDEX idx_interview_story_a8452ca7 ON career.interview_story USING btree (person_id);

CREATE INDEX idx_job_feedback_job ON career.job_feedback USING btree (job_id);

CREATE INDEX idx_job_feedback_person_created ON career.job_feedback USING btree (person_id, created_at DESC);

CREATE INDEX job_keyword_job_idx ON career.job_keyword USING btree (job_id);

CREATE INDEX job_keyword_keyword_idx ON career.job_keyword USING btree (keyword_id);

CREATE INDEX job_keyword_requirement_id_idx ON career.job_keyword USING btree (requirement_id);

CREATE INDEX job_observation_external_idx ON career.job_observation USING btree (job_source_id, external_job_id) WHERE (external_job_id IS NOT NULL);

CREATE INDEX job_observation_job_observed_idx ON career.job_observation USING btree (job_id, observed_at DESC);

CREATE INDEX job_observation_person_id_idx ON career.job_observation USING btree (person_id);

CREATE INDEX idx_job_posting_a8452ca7 ON career.job_posting USING btree (person_id);

CREATE INDEX idx_job_posting_company_id ON career.job_posting USING btree (company_id);

CREATE INDEX idx_job_posting_external_job_id ON career.job_posting USING btree (external_job_id);

CREATE INDEX idx_job_posting_job_source_id ON career.job_posting USING btree (job_source_id);

CREATE UNIQUE INDEX job_posting_person_identity_uidx ON career.job_posting USING btree (person_id, job_identity_key) WHERE (job_identity_key IS NOT NULL);

CREATE INDEX job_posting_person_locale_mirror_fingerprint_idx ON career.job_posting USING btree (person_id, locale_mirror_fingerprint) WHERE (locale_mirror_fingerprint IS NOT NULL);

CREATE INDEX job_posting_person_repost_fingerprint_idx ON career.job_posting USING btree (person_id, repost_fingerprint) WHERE (repost_fingerprint IS NOT NULL);

CREATE INDEX job_status_idx ON career.job_posting USING btree (person_id, status, discovered_at DESC);

CREATE INDEX idx_job_requirement_d697ea38 ON career.job_requirement USING btree (job_id);

CREATE INDEX req_keyword_idx ON career.job_requirement USING btree (normalized_keyword);

CREATE INDEX idx_job_requirement_skill_9a90dac7 ON career.job_requirement_skill USING btree (requirement_id);

CREATE INDEX idx_job_requirement_skill_d38d4c39 ON career.job_requirement_skill USING btree (skill_id);

CREATE INDEX keyword_evidence_claim_idx ON career.keyword_evidence USING btree (claim_id) WHERE (claim_id IS NOT NULL);

CREATE INDEX keyword_evidence_education_id_idx ON career.keyword_evidence USING btree (education_id);

CREATE INDEX keyword_evidence_experience_idx ON career.keyword_evidence USING btree (experience_id) WHERE (experience_id IS NOT NULL);

CREATE INDEX keyword_evidence_keyword_idx ON career.keyword_evidence USING btree (keyword_id);

CREATE INDEX keyword_evidence_project_idx ON career.keyword_evidence USING btree (project_id) WHERE (project_id IS NOT NULL);

CREATE INDEX keyword_evidence_publication_id_idx ON career.keyword_evidence USING btree (publication_id);

CREATE INDEX keyword_evidence_skill_idx ON career.keyword_evidence USING btree (skill_id) WHERE (skill_id IS NOT NULL);

CREATE INDEX mcp_authorization_expiry_idx ON career.mcp_authorization USING btree (expires_at);

CREATE INDEX mcp_code_expiry_idx ON career.mcp_code USING btree (expires_at);

CREATE INDEX mcp_grant_client_idx ON career.mcp_grant USING btree (client_id);

CREATE INDEX mcp_operation_created_idx ON career.mcp_operation USING btree (created_at);

CREATE INDEX idx_metric_66ee2612 ON career.metric USING btree (experience_id);

CREATE INDEX idx_metric_a8452ca7 ON career.metric USING btree (person_id);

CREATE INDEX idx_metric_b098ad43 ON career.metric USING btree (project_id);

CREATE INDEX idx_metric_be7632b0 ON career.metric USING btree (claim_id);

CREATE INDEX idx_optimizer_person_started ON career.optimizer_run USING btree (person_id, started_at DESC);

CREATE INDEX optimizer_run_source_search_run_id_idx ON career.optimizer_run USING btree (source_search_run_id);

CREATE INDEX idx_pattern_a8452ca7 ON career.pattern USING btree (person_id);

CREATE INDEX person_company_watch_company_id_idx ON career.person_company_watch USING btree (company_id);

CREATE INDEX person_company_watch_person_priority_idx ON career.person_company_watch USING btree (person_id, active, priority DESC);

CREATE INDEX idx_profile_snapshot_a8452ca7 ON career.profile_snapshot USING btree (person_id);

CREATE INDEX idx_project_a8452ca7 ON career.project USING btree (person_id);

CREATE INDEX idx_publication_a8452ca7 ON career.publication USING btree (person_id);

CREATE INDEX idx_requirement_claim_9a90dac7 ON career.requirement_claim USING btree (requirement_id);

CREATE INDEX idx_requirement_claim_be7632b0 ON career.requirement_claim USING btree (claim_id);

CREATE INDEX idx_resume_asset_a8452ca7 ON career.resume_asset USING btree (person_id);

CREATE INDEX idx_resume_claim_usage_42f5bb33 ON career.resume_claim_usage USING btree (resume_id);

CREATE INDEX idx_resume_claim_usage_be7632b0 ON career.resume_claim_usage USING btree (claim_id);

CREATE INDEX resume_keyword_observation_job_idx ON career.resume_keyword_observation USING btree (job_id);

CREATE INDEX resume_keyword_observation_keyword_idx ON career.resume_keyword_observation USING btree (keyword_id);

CREATE INDEX resume_keyword_observation_resume_idx ON career.resume_keyword_observation USING btree (resume_id);

CREATE INDEX resume_keyword_usage_keyword_idx ON career.resume_keyword_usage USING btree (keyword_id);

CREATE INDEX resume_keyword_usage_resume_idx ON career.resume_keyword_usage USING btree (resume_id);

CREATE INDEX idx_resume_skill_usage_42f5bb33 ON career.resume_skill_usage USING btree (resume_id);

CREATE INDEX idx_resume_skill_usage_d38d4c39 ON career.resume_skill_usage USING btree (skill_id);

CREATE INDEX idx_resume_version_6bc0a4eb ON career.resume_version USING btree (application_id);

CREATE INDEX idx_resume_version_a8452ca7 ON career.resume_version USING btree (person_id);

CREATE INDEX idx_resume_version_d697ea38 ON career.resume_version USING btree (job_id);

CREATE INDEX idx_search_candidate_decision_run_decision ON career.search_candidate_decision USING btree (run_id, decision, selection_rank);

CREATE INDEX idx_search_funnel_run ON career.search_funnel_metric USING btree (run_id);

CREATE INDEX idx_search_gap_person_status ON career.search_gap USING btree (person_id, status, created_at DESC);

CREATE INDEX search_gap_optimizer_run_id_idx ON career.search_gap USING btree (optimizer_run_id);

CREATE INDEX search_run_person_id_idx ON career.search_run USING btree (person_id);

CREATE INDEX search_run_method_company_job_source_id_idx ON career.search_run_method USING btree (company_job_source_id);

CREATE INDEX search_run_method_method_key_idx ON career.search_run_method USING btree (method_key);

CREATE INDEX search_run_method_run_id_idx ON career.search_run_method USING btree (run_id);

CREATE INDEX idx_skill_a8452ca7 ON career.skill USING btree (person_id);

CREATE INDEX skill_name_idx ON career.skill USING btree (person_id, normalized_name);

CREATE INDEX idx_skill_alias_d38d4c39 ON career.skill_alias USING btree (skill_id);

CREATE INDEX idx_source_a8452ca7 ON career.source USING btree (person_id);

CREATE INDEX idx_strategy_change_person_created ON career.strategy_change USING btree (person_id, created_at DESC);

CREATE INDEX strategy_change_optimizer_run_id_idx ON career.strategy_change USING btree (optimizer_run_id);

CREATE INDEX worker_issue_entity_idx ON career.worker_issue USING btree (entity_type, entity_key) WHERE (entity_key IS NOT NULL);

CREATE INDEX worker_issue_person_queue_idx ON career.worker_issue USING btree (person_id, status, priority DESC, first_seen_at);

CREATE INDEX worker_issue_queue_idx ON career.worker_issue USING btree (status, requires_user_input, priority DESC, next_attempt_at, first_seen_at);

CREATE INDEX worker_issue_attempt_issue_idx ON career.worker_issue_attempt USING btree (issue_id, started_at DESC);
