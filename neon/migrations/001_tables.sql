-- Live production schema captured 2026-10-07 for issue #1255.
-- Apply once using the checksum ledger. No production row data is included.
CREATE SCHEMA career;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;

REVOKE ALL ON SCHEMA career FROM PUBLIC;

CREATE SEQUENCE career."change_log_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."fact_issue_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."job_requirement_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."metric_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."profile_snapshot_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."skill_alias_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."skill_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE SEQUENCE career."source_id_seq" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;

CREATE TABLE career."agent_playbook" (
  "key" text NOT NULL,
  "purpose" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "content" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."agent_playbook" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."application" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid,
  "status" text DEFAULT 'planned'::text NOT NULL,
  "applied_at" timestamp with time zone,
  "source_channel" text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."application" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."application_event" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "application_id" uuid,
  "job_id" uuid,
  "event_type" text NOT NULL,
  "event_at" timestamp with time zone NOT NULL,
  "source_type" text NOT NULL,
  "source_external_id" text,
  "subject" text,
  "summary" text,
  "raw_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."application_event" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."ats_hydration_run" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "status" text DEFAULT 'running'::text NOT NULL,
  "source_count" integer DEFAULT 0 NOT NULL,
  "success_count" integer DEFAULT 0 NOT NULL,
  "error_count" integer DEFAULT 0 NOT NULL,
  "posting_count" integer DEFAULT 0 NOT NULL,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."ats_hydration_run" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."ats_hydration_source_result" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "company_job_source_id" uuid NOT NULL,
  "provider_key" text NOT NULL,
  "tenant_key" text,
  "status" text NOT NULL,
  "http_status" integer,
  "posting_count" integer DEFAULT 0 NOT NULL,
  "error" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."ats_hydration_source_result" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."ats_job_snapshot" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "job_source_id" uuid NOT NULL,
  "company_id" uuid NOT NULL,
  "provider_key" text NOT NULL,
  "tenant_key" text,
  "external_job_id" text NOT NULL,
  "title" text NOT NULL,
  "location" text,
  "url" text,
  "source_posted_at" timestamp with time zone,
  "source_updated_at" timestamp with time zone,
  "employment_type" text,
  "raw_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "active" boolean DEFAULT true NOT NULL
);

ALTER TABLE career."ats_job_snapshot" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."ats_provider" (
  "provider_key" text NOT NULL,
  "name" text NOT NULL,
  "public_read_supported" boolean DEFAULT false NOT NULL,
  "auth_required_for_public_read" boolean DEFAULT false NOT NULL,
  "endpoint_template" text,
  "careers_url_pattern" text,
  "adapter_module" text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."ats_provider" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."ats_resolution_knowledge" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "knowledge_key" text NOT NULL,
  "provider_key" text,
  "technique_type" text NOT NULL,
  "title" text NOT NULL,
  "guidance" text NOT NULL,
  "applicability" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "examples" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "success_count" integer DEFAULT 0 NOT NULL,
  "failure_count" integer DEFAULT 0 NOT NULL,
  "last_verified_at" timestamp with time zone,
  "created_by_worker" text,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."ats_resolution_knowledge" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."change_log" (
  "id" bigint DEFAULT nextval('career.change_log_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "entity_type" text NOT NULL,
  "entity_id" text,
  "change_type" text NOT NULL,
  "summary" text NOT NULL,
  "source_context" text,
  "changed_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."change_log" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."claim" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "experience_id" text,
  "project_id" text,
  "education_id" text,
  "publication_id" text,
  "claim_type" text DEFAULT 'fact'::text NOT NULL,
  "statement" text NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "resume_safe" boolean DEFAULT true NOT NULL,
  "source_note" text,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."claim" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."claim_skill" (
  "claim_id" text NOT NULL,
  "skill_id" bigint NOT NULL,
  "evidence_strength" text DEFAULT 'direct'::text NOT NULL,
  "notes" text
);

ALTER TABLE career."claim_skill" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."company" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "canonical_name" text NOT NULL,
  "normalized_name" text NOT NULL,
  "website" text,
  "watch_priority" integer DEFAULT 0 NOT NULL,
  "watch_reason" text,
  "active" boolean DEFAULT true NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."company" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."company_bulk_source" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "source_name" text NOT NULL,
  "source_kind" text NOT NULL,
  "source_url" text NOT NULL,
  "source_year" integer,
  "status" text DEFAULT 'queued'::text NOT NULL,
  "total_pages" integer,
  "next_page" integer DEFAULT 1 NOT NULL,
  "pages_per_run" integer DEFAULT 5 NOT NULL,
  "discovered_company_count" integer DEFAULT 0 NOT NULL,
  "queued_company_count" integer DEFAULT 0 NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."company_bulk_source" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."company_investigation_queue" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "canonical_name" text NOT NULL,
  "normalized_name" text NOT NULL,
  "source_kind" text NOT NULL,
  "source_name" text,
  "source_url" text,
  "source_year" integer,
  "source_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'queued'::text NOT NULL,
  "priority" integer DEFAULT 50 NOT NULL,
  "relevance_score" numeric,
  "relevance_reason" text,
  "discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "investigated_at" timestamp with time zone,
  "company_id" uuid,
  "promoted_job_source_id" uuid,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."company_investigation_queue" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."company_job_source" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "provider_key" text NOT NULL,
  "tenant_key" text NOT NULL,
  "public_jobs_url" text,
  "api_endpoint_override" text,
  "discovery_method" text,
  "active" boolean DEFAULT true NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "last_verified_at" timestamp with time zone,
  "last_success_at" timestamp with time zone,
  "last_error" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "retrieval_mode" text DEFAULT 'official_page'::text NOT NULL,
  "query_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."company_job_source" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."computer_resume" (
  "resume_id" uuid NOT NULL,
  "person_id" text NOT NULL,
  "filename" text NOT NULL,
  "pdf_base64" text NOT NULL,
  "sha256" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."computer_resume" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."computer_run" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid NOT NULL,
  "resume_id" uuid NOT NULL,
  "device_id" uuid NOT NULL,
  "mode" text NOT NULL,
  "status" text DEFAULT 'queued'::text NOT NULL,
  "request_id" uuid NOT NULL,
  "worker_run_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "result" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "steps" integer DEFAULT 0 NOT NULL
);

ALTER TABLE career."computer_run" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."computer_worker" (
  "id" boolean DEFAULT true NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  "worker_run_id" text NOT NULL
);

ALTER TABLE career."computer_worker" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."cover_letter" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid,
  "application_id" uuid,
  "google_doc_url" text,
  "content_text" text,
  "status" text DEFAULT 'draft'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."cover_letter" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."cover_letter_version" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid,
  "application_id" uuid,
  "version_name" text NOT NULL,
  "google_doc_url" text,
  "pdf_url" text,
  "content_text" text,
  "status" text DEFAULT 'draft'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."cover_letter_version" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."dashboard_access" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "email" text,
  "role" text DEFAULT 'viewer'::text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "token_hash" text,
  "token_label" text
);

ALTER TABLE career."dashboard_access" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."dashboard_device" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "credential_hash" text NOT NULL,
  "label" text,
  "person_ids" text[] NOT NULL,
  "role" text DEFAULT 'viewer'::text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "pairing_code_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "paired_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone
);

ALTER TABLE career."dashboard_device" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."dashboard_pairing_code" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "code_hash" text NOT NULL,
  "label" text,
  "person_ids" text[] NOT NULL,
  "role" text DEFAULT 'viewer'::text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "use_count" integer DEFAULT 0 NOT NULL,
  "last_used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" text DEFAULT 'chatgpt'::text NOT NULL
);

ALTER TABLE career."dashboard_pairing_code" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."education" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "institution" text NOT NULL,
  "degree" text,
  "field" text,
  "specialization" text,
  "start_date" text,
  "end_date" text,
  "honors" text[] DEFAULT '{}'::text[] NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."education" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."experience" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "organization" text NOT NULL,
  "title" text NOT NULL,
  "alternate_titles" text[] DEFAULT '{}'::text[] NOT NULL,
  "start_date" text,
  "end_date" text,
  "is_current" boolean DEFAULT false NOT NULL,
  "domain" text,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "summary" text,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."experience" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."fact_issue" (
  "id" bigint DEFAULT nextval('career.fact_issue_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "topic" text NOT NULL,
  "status" text NOT NULL,
  "detail" text NOT NULL,
  "resolved_value" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."fact_issue" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."identity_recovery_action" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "batch_id" uuid NOT NULL,
  "person_id" text NOT NULL,
  "job_source_id" uuid NOT NULL,
  "action" text NOT NULL,
  "job_id" uuid NOT NULL,
  "external_job_id" text NOT NULL,
  "before_values" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "after_values" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "user_state_at_apply" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "planned" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "plan_hash" text NOT NULL,
  "applied_at" timestamp with time zone DEFAULT now() NOT NULL,
  "rolled_back_at" timestamp with time zone
);

ALTER TABLE career."identity_recovery_action" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."interview_story" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "title" text NOT NULL,
  "situation" text,
  "task" text,
  "actions" text[] DEFAULT '{}'::text[] NOT NULL,
  "result" text,
  "keywords" text[] DEFAULT '{}'::text[] NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."interview_story" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_feedback" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid NOT NULL,
  "feedback_type" text NOT NULL,
  "reason" text,
  "source" text DEFAULT 'dashboard'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."job_feedback" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_keyword" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."job_keyword_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "job_id" uuid NOT NULL,
  "keyword_id" bigint NOT NULL,
  "requirement_id" bigint,
  "observed_phrase" text NOT NULL,
  "source_type" text DEFAULT 'job_posting'::text NOT NULL,
  "importance" text,
  "source_context" text,
  "notes" text,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."job_keyword" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_observation" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid NOT NULL,
  "job_source_id" uuid,
  "observed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "external_job_id" text,
  "source_posted_at" timestamp with time zone,
  "source_updated_at" timestamp with time zone,
  "title" text,
  "location" text,
  "url" text,
  "description_hash" text,
  "compensation_hash" text,
  "raw_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."job_observation" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_posting" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "company" text NOT NULL,
  "title" text NOT NULL,
  "location" text,
  "url" text,
  "source" text,
  "posted_at" timestamp with time zone,
  "discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "salary_min" numeric,
  "salary_max" numeric,
  "salary_currency" text DEFAULT 'USD'::text,
  "description" text,
  "description_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'discovered'::text NOT NULL,
  "fit_score" numeric,
  "notes" text,
  "company_id" uuid,
  "job_source_id" uuid,
  "external_job_id" text,
  "discovered_via" text,
  "job_identity_key" text,
  "first_seen_at" timestamp with time zone,
  "last_seen_at" timestamp with time zone,
  "source_posted_at" timestamp with time zone,
  "source_updated_at" timestamp with time zone,
  "freshness_status" text DEFAULT 'unknown'::text NOT NULL,
  "freshness_confidence" numeric,
  "repost_suspected" boolean DEFAULT false NOT NULL,
  "freshness_notes" text,
  "repost_fingerprint" text,
  "locale_mirror_fingerprint" text,
  "locale_mirror_suspected" boolean DEFAULT false NOT NULL
);

ALTER TABLE career."job_posting" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_requirement" (
  "id" bigint DEFAULT nextval('career.job_requirement_id_seq'::regclass) NOT NULL,
  "job_id" uuid NOT NULL,
  "requirement_text" text NOT NULL,
  "requirement_type" text,
  "importance" text DEFAULT 'preferred'::text NOT NULL,
  "normalized_keyword" text,
  "match_status" text DEFAULT 'unreviewed'::text NOT NULL,
  "notes" text
);

ALTER TABLE career."job_requirement" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_requirement_skill" (
  "requirement_id" bigint NOT NULL,
  "skill_id" bigint NOT NULL,
  "relevance" numeric
);

ALTER TABLE career."job_requirement_skill" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."job_search_profile" (
  "person_id" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "role_families" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "geography" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "compensation" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "work_mode" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "freshness_days" integer DEFAULT 7 NOT NULL,
  "source_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "experience_filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "negative_filters" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "ranking_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "learning_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."job_search_profile" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."keyword" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."keyword_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "person_id" text NOT NULL,
  "canonical_term" text NOT NULL,
  "normalized_term" text NOT NULL,
  "category" text,
  "keyword_type" text,
  "status" text DEFAULT 'active'::text NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."keyword" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."keyword_alias" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."keyword_alias_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "keyword_id" bigint NOT NULL,
  "alias" text NOT NULL,
  "normalized_alias" text NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "alias_type" text DEFAULT 'equivalent'::text NOT NULL
);

ALTER TABLE career."keyword_alias" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."keyword_evidence" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."keyword_evidence_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "keyword_id" bigint NOT NULL,
  "claim_id" text,
  "skill_id" bigint,
  "project_id" text,
  "experience_id" text,
  "publication_id" text,
  "education_id" text,
  "support_strength" text DEFAULT 'supported'::text NOT NULL,
  "resume_safe" boolean DEFAULT true NOT NULL,
  "preferred_rendering" text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."keyword_evidence" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_authorization" (
  "id" text NOT NULL,
  "client_id" text NOT NULL,
  "redirect_uri" text NOT NULL,
  "challenge" text NOT NULL,
  "state" text NOT NULL,
  "csrf_hash" text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp with time zone DEFAULT (now() + '00:10:00'::interval) NOT NULL
);

ALTER TABLE career."mcp_authorization" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_client" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "redirect_uris" text[] NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."mcp_client" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_code" (
  "code_hash" text NOT NULL,
  "client_id" text NOT NULL,
  "redirect_uri" text NOT NULL,
  "challenge" text NOT NULL,
  "person_ids" text[] NOT NULL,
  "role" text NOT NULL,
  "expires_at" timestamp with time zone DEFAULT (now() + '00:02:00'::interval) NOT NULL
);

ALTER TABLE career."mcp_code" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_email_checkpoint" (
  "person_id" text NOT NULL,
  "message_id" text NOT NULL,
  "thread_id" text,
  "classification" text NOT NULL,
  "status" text NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."mcp_email_checkpoint" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_grant" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "access_hash" text NOT NULL,
  "refresh_hash" text NOT NULL,
  "person_ids" text[] NOT NULL,
  "role" text NOT NULL,
  "expires_at" timestamp with time zone DEFAULT (now() + '01:00:00'::interval) NOT NULL,
  "refresh_expires_at" timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."mcp_grant" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_operation" (
  "person_id" text NOT NULL,
  "tool" text NOT NULL,
  "request_id" text NOT NULL,
  "input_hash" text NOT NULL,
  "grant_id" uuid,
  "result" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."mcp_operation" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."mcp_setting" (
  "id" boolean DEFAULT true NOT NULL,
  "public_issuer_url" text NOT NULL,
  "public_mcp_url" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."mcp_setting" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."meta" (
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."meta" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."metric" (
  "id" bigint DEFAULT nextval('career.metric_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "claim_id" text,
  "experience_id" text,
  "project_id" text,
  "name" text NOT NULL,
  "value_numeric" numeric,
  "value_text" text,
  "unit" text,
  "timeframe" text,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "interpretation" text,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."metric" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."optimizer_run" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "source_search_run_id" uuid,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "status" text DEFAULT 'running'::text NOT NULL,
  "health_score" numeric,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."optimizer_run" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."pattern" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "pattern" text NOT NULL,
  "evidence" text[] DEFAULT '{}'::text[] NOT NULL,
  "career_relevance" text[] DEFAULT '{}'::text[] NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."pattern" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."person" (
  "id" text NOT NULL,
  "full_name" text NOT NULL,
  "email" text,
  "work_authorization" text[] DEFAULT '{}'::text[] NOT NULL,
  "links" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "headline_options" text[] DEFAULT '{}'::text[] NOT NULL,
  "core_narrative" text,
  "career_threads" text[] DEFAULT '{}'::text[] NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."person" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."person_company_watch" (
  "person_id" text NOT NULL,
  "company_id" uuid NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "reason" text,
  "active" boolean DEFAULT true NOT NULL,
  "discovered_via" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."person_company_watch" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."person_workspace" (
  "person_id" text NOT NULL,
  "profile_slug" text NOT NULL,
  "drive_root_folder_id" text,
  "drive_templates_folder_id" text,
  "drive_applications_folder_id" text,
  "drive_reference_resumes_folder_id" text,
  "gmail_account_hint" text,
  "onboarding_status" text DEFAULT 'pending'::text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."person_workspace" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."profile_snapshot" (
  "id" bigint DEFAULT nextval('career.profile_snapshot_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "source_name" text NOT NULL,
  "source_version" text,
  "snapshot" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."profile_snapshot" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."project" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "name" text NOT NULL,
  "categories" text[] DEFAULT '{}'::text[] NOT NULL,
  "status" text,
  "summary" text,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."project" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."publication" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "title" text NOT NULL,
  "venue" text,
  "role" text,
  "topic" text,
  "authors" text[] DEFAULT '{}'::text[] NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."publication" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."requirement_claim" (
  "requirement_id" bigint NOT NULL,
  "claim_id" text NOT NULL,
  "match_strength" text DEFAULT 'direct'::text NOT NULL,
  "rationale" text
);

ALTER TABLE career."requirement_claim" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_asset" (
  "id" text NOT NULL,
  "person_id" text NOT NULL,
  "target_theme" text,
  "text" text NOT NULL,
  "strength" text,
  "source_status" text,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL
);

ALTER TABLE career."resume_asset" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_claim_usage" (
  "resume_id" uuid NOT NULL,
  "claim_id" text NOT NULL,
  "rendered_text" text,
  "section" text NOT NULL,
  "ordinal" integer
);

ALTER TABLE career."resume_claim_usage" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_keyword_observation" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."resume_keyword_observation_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "resume_id" uuid,
  "job_id" uuid NOT NULL,
  "keyword_id" bigint NOT NULL,
  "observed_phrase" text NOT NULL,
  "observer" text NOT NULL,
  "status" text NOT NULL,
  "notes" text,
  "source_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "observed_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."resume_keyword_observation" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_keyword_usage" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."resume_keyword_usage_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "resume_id" uuid NOT NULL,
  "keyword_id" bigint NOT NULL,
  "rendered_phrase" text NOT NULL,
  "section" text,
  "is_exact_phrase" boolean DEFAULT false NOT NULL,
  "context" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."resume_keyword_usage" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_reference" (
  "id" bigint GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME career."resume_reference_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE) NOT NULL,
  "resume_id" uuid NOT NULL,
  "scope" text DEFAULT 'role_family'::text NOT NULL,
  "role_family" text,
  "purpose" text DEFAULT 'layout_and_phrasing_benchmark'::text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."resume_reference" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_skill_usage" (
  "resume_id" uuid NOT NULL,
  "skill_id" bigint NOT NULL,
  "rendered_term" text,
  "context" text
);

ALTER TABLE career."resume_skill_usage" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."resume_version" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "job_id" uuid,
  "application_id" uuid,
  "version_name" text NOT NULL,
  "role_family" text,
  "google_doc_url" text,
  "pdf_url" text,
  "content_text" text,
  "status" text DEFAULT 'draft'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."resume_version" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_candidate_decision" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "job_posting_id" uuid,
  "candidate_key" text NOT NULL,
  "decision" text NOT NULL,
  "selection_rank" integer,
  "selection_dimensions" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "decision_reason" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_candidate_decision" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_funnel_metric" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "stage" text NOT NULL,
  "candidate_count" integer DEFAULT 0 NOT NULL,
  "reason_breakdown" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "sample_metadata" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_funnel_metric" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_gap" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "optimizer_run_id" uuid,
  "gap_type" text NOT NULL,
  "subject" text NOT NULL,
  "description" text NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'open'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone
);

ALTER TABLE career."search_gap" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_method" (
  "method_key" text NOT NULL,
  "name" text NOT NULL,
  "method_type" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "learned_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_method" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_run" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "person_id" text NOT NULL,
  "profile_version" integer,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "status" text DEFAULT 'running'::text NOT NULL,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_run" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_run_method" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "method_key" text NOT NULL,
  "company_job_source_id" uuid,
  "candidates_seen" integer DEFAULT 0 NOT NULL,
  "new_jobs" integer DEFAULT 0 NOT NULL,
  "strong_matches" integer DEFAULT 0 NOT NULL,
  "error_count" integer DEFAULT 0 NOT NULL,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_run_method" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."search_strategy" (
  "person_id" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."search_strategy" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."skill" (
  "id" bigint DEFAULT nextval('career.skill_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "canonical_name" text NOT NULL,
  "normalized_name" text NOT NULL,
  "category" text,
  "skill_type" text DEFAULT 'skill'::text NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "notes" text,
  "first_added_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_used_at" timestamp with time zone,
  "usage_count" integer DEFAULT 0 NOT NULL
);

ALTER TABLE career."skill" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."skill_alias" (
  "id" bigint DEFAULT nextval('career.skill_alias_id_seq'::regclass) NOT NULL,
  "skill_id" bigint NOT NULL,
  "alias" text NOT NULL,
  "normalized_alias" text NOT NULL
);

ALTER TABLE career."skill_alias" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."source" (
  "id" bigint DEFAULT nextval('career.source_id_seq'::regclass) NOT NULL,
  "person_id" text NOT NULL,
  "name" text NOT NULL,
  "source_type" text,
  "locator" text,
  "role" text,
  "raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."source" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."strategy_change" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "optimizer_run_id" uuid,
  "person_id" text NOT NULL,
  "change_category" text NOT NULL,
  "target_key" text NOT NULL,
  "before_value" jsonb,
  "after_value" jsonb,
  "rationale" text NOT NULL,
  "confidence" text DEFAULT 'supported'::text NOT NULL,
  "auto_applied" boolean DEFAULT false NOT NULL,
  "requires_user_approval" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."strategy_change" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."worker_issue" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "fingerprint" text NOT NULL,
  "person_id" text,
  "issue_type" text NOT NULL,
  "subject" text NOT NULL,
  "description" text NOT NULL,
  "entity_type" text,
  "entity_key" text,
  "source_worker" text,
  "source_run_kind" text,
  "source_run_id" text,
  "priority" integer DEFAULT 50 NOT NULL,
  "status" text DEFAULT 'open'::text NOT NULL,
  "requires_user_input" boolean DEFAULT false NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "occurrence_count" integer DEFAULT 1 NOT NULL,
  "attempt_count" integer DEFAULT 0 NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "claimed_by" text,
  "claimed_at" timestamp with time zone,
  "resolved_at" timestamp with time zone,
  "resolution" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."worker_issue" ENABLE ROW LEVEL SECURITY;

CREATE TABLE career."worker_issue_attempt" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "issue_id" uuid NOT NULL,
  "worker_key" text NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "outcome" text DEFAULT 'started'::text NOT NULL,
  "notes" text,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE career."worker_issue_attempt" ENABLE ROW LEVEL SECURITY;

ALTER SEQUENCE career."source_id_seq" OWNED BY career."source"."id";

ALTER SEQUENCE career."metric_id_seq" OWNED BY career."metric"."id";

ALTER SEQUENCE career."skill_id_seq" OWNED BY career."skill"."id";

ALTER SEQUENCE career."skill_alias_id_seq" OWNED BY career."skill_alias"."id";

ALTER SEQUENCE career."fact_issue_id_seq" OWNED BY career."fact_issue"."id";

ALTER SEQUENCE career."profile_snapshot_id_seq" OWNED BY career."profile_snapshot"."id";

ALTER SEQUENCE career."job_requirement_id_seq" OWNED BY career."job_requirement"."id";

ALTER SEQUENCE career."change_log_id_seq" OWNED BY career."change_log"."id";
