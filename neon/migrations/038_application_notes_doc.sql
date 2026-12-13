-- The Interview prep & notes Doc per application.
--
-- With Google Drive, each application folder (Applications/<Company> - <Role>/) holds the résumé PDF used,
-- the Application Answers doc and an "Interview prep & notes" Google Doc that the person and the assistant
-- both use to prepare for and take notes in each interview round. set_application_artifacts records its id
-- as notes_doc_id, next to the other Drive ids in career.application.artifacts (migration 012).
--
-- This file only widens the artifacts CHECK constraint to accept notes_doc_id (a Drive id, the same pattern
-- as the other ids). No row is changed, and every value the old constraint accepted is still accepted.
-- Safe to run again.

alter table career.application drop constraint if exists application_artifacts_check;
alter table career.application add constraint application_artifacts_check check (
  jsonb_typeof(artifacts)='object'
  and (artifacts - array['drive_folder_id','resume_doc_id','resume_file_type','answers_doc_id','notes_doc_id','recorded_at']) = '{}'::jsonb
  and (not artifacts ? 'drive_folder_id' or artifacts->>'drive_folder_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'resume_doc_id' or artifacts->>'resume_doc_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'answers_doc_id' or artifacts->>'answers_doc_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'notes_doc_id' or artifacts->>'notes_doc_id' ~ '^[A-Za-z0-9_-]{10,200}$')
  and (not artifacts ? 'resume_file_type' or artifacts->>'resume_file_type' in ('doc','pdf'))
);

comment on column career.application.artifacts is
  'Drive references for this application: drive_folder_id, resume_doc_id, resume_file_type (doc|pdf), answers_doc_id, notes_doc_id (the Interview prep & notes Doc), recorded_at. IDs only, never contents. Written by applygo-mcp set_application_artifacts.';
