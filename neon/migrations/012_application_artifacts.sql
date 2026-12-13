-- Issue #1370: Drive artifact references per application.
--
-- Each confirmed application can point at the per-job Drive folder and the two
-- documents made for it: the tailored resume (a Google Doc or a PDF in Drive)
-- and the "Application Answers" doc (what was answered on the form). Only the
-- Drive IDs are stored, never document contents. The dashboard API turns them
-- into https://docs.google.com/document/d/<id>,
-- https://drive.google.com/file/d/<id>/view (a PDF resume) and
-- https://drive.google.com/drive/folders/<id> links.
--
-- Shape: {"drive_folder_id", "resume_doc_id", "resume_file_type" ("doc"|"pdf"),
-- "answers_doc_id", "recorded_at"}; every key is optional. The applygo-mcp tool
-- set_application_artifacts is the only writer in normal operation. The row
-- stays person-scoped through career.application.person_id.
--
-- Additive only: existing rows get '{}' and nothing else changes.
--
-- Identical files: supabase/migrations/20261014180000_application_artifacts.sql and
-- neon/migrations/012_application_artifacts.sql.

alter table career.application add column if not exists artifacts jsonb not null default '{}'::jsonb;

alter table career.application drop constraint if exists application_artifacts_check;
alter table career.application add constraint application_artifacts_check check (
  jsonb_typeof(artifacts)='object'
  and (artifacts - array['drive_folder_id','resume_doc_id','resume_file_type','answers_doc_id','recorded_at']) = '{}'::jsonb
  and (not artifacts ? 'drive_folder_id' or artifacts->>'drive_folder_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'resume_doc_id' or artifacts->>'resume_doc_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'answers_doc_id' or artifacts->>'answers_doc_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'resume_file_type' or artifacts->>'resume_file_type' in ('doc','pdf'))
);

comment on column career.application.artifacts is
  'Drive references for this application (#1370): drive_folder_id, resume_doc_id, resume_file_type (doc|pdf), answers_doc_id, recorded_at. IDs only, never contents. Written by applygo-mcp set_application_artifacts.';
