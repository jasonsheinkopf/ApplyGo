-- The functions' database role on a fresh installation (issue #1461).
--
-- The ApplyGo functions connect as applygo_runtime (neon/functions/deploy.mjs,
-- APPLYGO_NEON_DATABASE_ROLE). Until now nothing in the migration chain created
-- it: the reference installation got it from the retired provision-runtime
-- phase of neon/migrate.mjs, and earlier migrations grant to it only "if it
-- exists". This migration creates it on a new installation, with the same
-- attributes and privileges that phase gave it:
--   - NOLOGIN here, and no password: no secret is ever stored in git. The
--     installer turns on LOGIN with a password of their own
--     (APPLYGO_RUNTIME_PASSWORD for `node neon/migrate.mjs fresh`, or
--     ALTER ROLE by hand; docs/getting-started/install.md, section 2);
--   - BYPASSRLS, because every career table has row-level security on and no
--     policies; NOSUPERUSER, NOCREATEDB, NOCREATEROLE;
--   - CONNECT on this database, USAGE on schema career, read/write on its
--     tables, use of its sequences, EXECUTE on its functions and on the public
--     functions that read career, and the same as default privileges for
--     objects later migrations create. Nothing on applygo_migration.
--
-- Existing installations are not changed. When applygo_runtime already exists
-- and can already use schema career in this database (the reference
-- installation), this migration does nothing at all. When the role exists but
-- has no access here yet (an installer created it by hand before the schema,
-- as the earlier install guide said), its attributes are left exactly as they
-- are and only the grants above are added. The grants are idempotent.
--
-- Creating a BYPASSRLS role needs a migrating role that has BYPASSRLS and
-- CREATEROLE itself (Neon's project owner role normally has both). If it does
-- not, this file stops with SQLSTATE 42501 rather than creating a role that
-- would silently read no rows.

do $$
declare
  f record;
begin
  if exists (select 1 from pg_roles where rolname = 'applygo_runtime')
     and has_schema_privilege('applygo_runtime', 'career', 'USAGE') then
    raise notice 'applygo_runtime already set up for this database; nothing changed';
    return;
  end if;

  if not exists (select 1 from pg_roles where rolname = 'applygo_runtime') then
    create role applygo_runtime with nologin bypassrls nosuperuser nocreatedb nocreaterole noreplication;
  end if;

  execute format('grant connect on database %I to applygo_runtime', current_database());
  grant usage on schema career to applygo_runtime;
  grant select, insert, update, delete on all tables in schema career to applygo_runtime;
  grant usage, select, update on all sequences in schema career to applygo_runtime;
  grant execute on all functions in schema career to applygo_runtime;
  alter default privileges in schema career grant select, insert, update, delete on tables to applygo_runtime;
  alter default privileges in schema career grant usage, select, update on sequences to applygo_runtime;
  alter default privileges in schema career grant execute on functions to applygo_runtime;

  -- The dashboard and ATS service functions in public that read career. The CASE
  -- keeps pg_get_functiondef away from aggregates and procedures.
  for f in
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and case when p.prokind = 'f' then pg_get_functiondef(p.oid) like '%career.%' else false end
  loop
    execute format('grant execute on function %s to applygo_runtime', f.signature);
  end loop;

  if exists (select 1 from pg_namespace where nspname = 'applygo_migration') then
    revoke all on schema applygo_migration from applygo_runtime;
  end if;
end;
$$;
