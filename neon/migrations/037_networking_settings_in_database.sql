-- Networking settings come from each person's own records, not from the schema.
--
-- The places and groups a person sorts their networking contacts by, and their daily outreach
-- limits, are per-person settings in career.person_workspace.config.networking:
--   {regions: [text], segments: [slug], linkedin_daily_limit: int, email_daily_limit: int}
-- The ApplyGo tools get_networking_settings and update_networking_settings read and write that key
-- (neon/functions/src/applygo-mcp/networking-settings.mjs). It needs no new column or table, and this
-- migration writes no settings: an installation without them gets free-text regions and segments and
-- the product's default limits.
--
-- This migration removes the values one installation left in the schema:
--   1. the CHECK constraint on career.network_contact.region, which allowed only a fixed list of places;
--   2. the default of career.network_contact.source, which named one search's source;
--   3. the default of career.network_company_search.search_scope, which named one search's scope.
-- Every writer passes source and search_scope itself. Existing rows keep their values; nothing is
-- deleted. Safe to run on a fresh database and on one that already has these changes.

-- 1. The region CHECK. Migration 013 declares it inline, so PostgreSQL names it
-- network_contact_region_check; a database whose tables were created before 013 may use another name,
-- so drop every single-column CHECK on region.
alter table career.network_contact drop constraint if exists network_contact_region_check;
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
    where con.conrelid = 'career.network_contact'::regclass
      and con.contype = 'c'
      and cardinality(con.conkey) = 1
      and att.attname = 'region'
  loop
    execute format('alter table career.network_contact drop constraint if exists %I', c.conname);
  end loop;
end$$;

-- 2. and 3. Column defaults. Dropping a default that is already gone is a no-op.
alter table career.network_contact alter column source drop default;
alter table career.network_company_search alter column search_scope drop default;
