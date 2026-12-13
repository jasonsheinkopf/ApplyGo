-- Résumé bases and per-job tailoring live in the person's own database.
--
-- Each résumé base (for example one per career direction) has a master Google
-- Doc in the person's own Google Drive. The person and the agent both edit that
-- Doc; it is the source of truth for wording. The agent reads the Doc, turns it
-- into the structured base the résumé builder uses (apply/resume/) and stores it
-- here with the Doc id and the Doc revision it came from. Tailored PDFs are
-- built from the stored base, kept in Neon storage, and each one records the
-- base version and Doc revision it used.
--
--   career.person          (existing) gains phone and location.
--   career.resume_base     one row per person and base key: label, master Doc
--                          id and revision, the structured content (headline,
--                          skills_first, sections), the headline rule, a version
--                          that grows on every change, and active.
--   career.resume_version  (existing) gains base_key, base_version,
--                          master_doc_revision, tailoring (the per-job headline,
--                          lead highlight and keep_highlights, or a content
--                          document) and the stored PDF's bucket, key, sha256
--                          and build time.
--
-- Contact details are not copied here: the builder takes the name, email,
-- phone, location and links from career.person. This migration adds phone and
-- location there (the place shown on the résumé contact line, not search
-- geography); update_person_profile writes them.
--
-- The ApplyGo MCP tools get_resume_bases, save_resume_base,
-- get_resume_tailoring and save_resume_tailoring read and write these rows
-- (neon/functions/src/applygo-mcp/resume-bases.mjs).
--
-- Additive and idempotent: one new table, new nullable columns, an index and
-- grants. Writes no rows; deletes nothing.

-- Contact-line details on the person's own record (update_person_profile).
alter table career.person add column if not exists phone text;
alter table career.person add column if not exists location text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'person_phone_shape'
                 and conrelid = 'career.person'::regclass) then
    alter table career.person add constraint person_phone_shape
      check (phone is null or length(phone) between 1 and 40);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'person_location_shape'
                 and conrelid = 'career.person'::regclass) then
    alter table career.person add constraint person_location_shape
      check (location is null or length(location) between 1 and 120);
  end if;
end;
$$;

create table if not exists career.resume_base (
  person_id text not null references career.person(id) on delete cascade,
  base_key text not null check (base_key ~ '^[a-z][a-z0-9_-]{0,39}$'),
  label text check (label is null or length(label) between 1 and 80),
  -- The master Google Doc in the person's Drive, and the Drive revision the
  -- stored content was read from. Null until the base is linked to a Doc.
  master_doc_id text check (master_doc_id is null or master_doc_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  master_doc_revision text check (master_doc_revision is null or length(master_doc_revision) between 1 and 200),
  -- {headline, skills_first, sections: [{title, kind, items}]} (apply/resume/masters.mjs).
  content jsonb not null
    check (jsonb_typeof(content) = 'object' and length(content::text) <= 200000),
  -- {title, joiner?, focus: {<family>: phrase | {phrase, match: [pattern]}, default?}} (apply/resume/headline.mjs).
  headline_rule jsonb
    check (headline_rule is null or (jsonb_typeof(headline_rule) = 'object' and length(headline_rule::text) <= 20000)),
  version integer not null default 1 check (version >= 1),
  active boolean not null default true,
  -- When the content was last read from the master Doc.
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (person_id, base_key)
);

alter table career.resume_version add column if not exists base_key text;
alter table career.resume_version add column if not exists base_version integer;
alter table career.resume_version add column if not exists master_doc_revision text;
alter table career.resume_version add column if not exists tailoring jsonb;
alter table career.resume_version add column if not exists pdf_bucket text;
alter table career.resume_version add column if not exists pdf_key text;
alter table career.resume_version add column if not exists pdf_sha256 text;
alter table career.resume_version add column if not exists built_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'resume_version_tailoring_shape'
                 and conrelid = 'career.resume_version'::regclass) then
    alter table career.resume_version add constraint resume_version_tailoring_shape
      check (tailoring is null or (jsonb_typeof(tailoring) = 'object' and length(tailoring::text) <= 120000));
  end if;
end;
$$;

-- The latest tailoring for a job (get_resume_tailoring).
create index if not exists resume_version_person_job_created_idx
  on career.resume_version (person_id, job_id, created_at desc);

-- Closed by default, like the other career tables; the functions' runtime role reads and writes.
alter table career.resume_base enable row level security;
revoke all on career.resume_base from public;

do $$
begin
  -- Supabase API roles exist only on the Supabase control plane, not on Neon.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on career.resume_base from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on career.resume_base from authenticated';
  end if;
  -- The ApplyGo functions connect as applygo_runtime (Neon) or service_role (Supabase).
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update on career.resume_base to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'applygo_runtime') then
    execute 'grant select, insert, update on career.resume_base to applygo_runtime';
  end if;
end;
$$;
