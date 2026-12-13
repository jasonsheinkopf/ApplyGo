#!/usr/bin/env bash
# Fresh-install and upgrade check for the Neon migration chain (.github/workflows/migrations.yml).
#
# Needs an empty local database named by APPLYGO_MIGRATION_TARGET_DATABASE and
# the standard libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) for it.
# Refuses any host other than localhost: this is for disposable servers only.
set -euo pipefail

db="${APPLYGO_MIGRATION_TARGET_DATABASE:?set APPLYGO_MIGRATION_TARGET_DATABASE}"
host="${PGHOST:-localhost}"
case "$host" in
  localhost|127.0.0.1) ;;
  *) echo "Refusing non-local database host '$host'." >&2; exit 2 ;;
esac
APPLYGO_MIGRATION_TARGET_URL=$(PGHOST="$host" node -e '
  const u = new URL("postgres://localhost");
  u.hostname = process.env.PGHOST; u.port = process.env.PGPORT || "5432";
  u.username = process.env.PGUSER || "postgres"; u.password = process.env.PGPASSWORD || "";
  u.pathname = "/" + process.env.APPLYGO_MIGRATION_TARGET_DATABASE;
  console.log(u.href);')
export APPLYGO_MIGRATION_TARGET_URL
report="${APPLYGO_MIGRATION_REPORT:-migration-report.json}"
export APPLYGO_MIGRATION_REPORT="$report"
expected=$(find neon/migrations -maxdepth 1 -name '*.sql' | wc -l)

# check <field> <value>: the runner's report must say exactly this.
check() {
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const got = process.argv[2] === "applied" ? r.applied.length : r[process.argv[2]];
    if (r.result !== "passed" || String(got) !== process.argv[3]) {
      console.error(`expected ${process.argv[2]}=${process.argv[3]}, got ${got} (result ${r.result})`);
      process.exit(1);
    }' "$report" "$1" "$2"
}

echo "== Apply all $expected files in neon/migrations to the empty database"
node neon/migrate.mjs fresh
check applied "$expected"
check recorded "$expected"

echo "== Replay: every file is already recorded with a matching checksum"
node neon/migrate.mjs fresh
check applied 0
check recorded "$expected"

# role <field>=<value> ...: the report's runtime_role must say exactly this.
role() {
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).runtime_role || {};
    for (const want of process.argv.slice(2)) {
      const [k, v] = want.split("=");
      if (String(r[k]) !== v) { console.error(`expected runtime_role.${k}=${v}, got ${r[k]}`); process.exit(1); }
    }' "$report" "$@"
}

echo "== Runtime role: migration 033 created applygo_runtime without a login"
role exists=true login=false bypassrls=true career_usage=true password_set=false
psql --no-psqlrc -At -v ON_ERROR_STOP=1 -d "$db" -c "
  select 'applygo_runtime: login=' || rolcanlogin || ' bypassrls=' || rolbypassrls || ' superuser=' || rolsuper
  from pg_roles where rolname = 'applygo_runtime'"

echo "== Runtime role: a password from the environment turns on login, verified as that role"
# A throwaway password for this disposable server only; it never leaves this job.
APPLYGO_RUNTIME_PASSWORD=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))') \
  node neon/migrate.mjs fresh
check applied 0
role login=true password_set=true login_verified=true

echo "== Runtime role: a rerun without the password leaves the login alone"
node neon/migrate.mjs fresh
role login=true password_set=false

echo "== Reference seeds (install guide, database step)"
for seed in neon/seeds/seed.sql neon/seeds/seed_playbooks.sql; do
  psql --no-psqlrc -q -v ON_ERROR_STOP=1 -d "$db" -f "$seed" > /dev/null
  echo "applied $seed"
done

echo "== Health report (read-only; must run on a database without pg_cron)"
psql --no-psqlrc -q -v ON_ERROR_STOP=1 -d "$db" -f neon/validation/health.sql > /dev/null
echo "neon/validation/health.sql ran cleanly"

echo "== Upgrade: an existing database whose ledger lacks two files it already holds"
# The database from above stands in for an installation the runner did not build: two ledger
# rows go missing. One file is an upsert that is safe to run again; the other creates a view, so
# running it twice fails and the operator must name it with --already-applied.
reapply=018_dover_ats_provider.sql
mark=004_views_triggers.sql
sql() { psql --no-psqlrc -At -v ON_ERROR_STOP=1 -d "${2:-$db}" -c "$1"; }
# The ledger, the career objects and the provider rows: a dry run must leave all three alone.
fingerprint() {
  sql "select md5(string_agg(name || ':' || sha256, ',' order by name)) from applygo_migration.schema_version"
  sql "select md5(string_agg(x, ',' order by x)) from (
         select c.relname || ':' || c.relkind::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'career'
         union all select t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
           join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'career' and not t.tgisinternal
         union all select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'career') s(x)"
  sql "select md5(string_agg(to_jsonb(p)::text, ',' order by provider_key)) from career.ats_provider p"
}
# snapshot: the fingerprint, refusing an empty or partial one (a failed query inside $(...) does not stop the script).
snapshot() {
  local f; f=$(fingerprint)
  [ "$(grep -cE '^[0-9a-f]{32}$' <<< "$f")" = 3 ] || { echo "could not fingerprint the database" >&2; exit 1; }
  echo "$f"
}
# expect <field>=<value> ...: the report must say exactly this (arrays and objects as JSON).
expect() {
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const want of process.argv.slice(2)) {
      const i = want.indexOf("="), k = want.slice(0, i), v = want.slice(i + 1);
      const got = typeof r[k] === "string" ? r[k] : JSON.stringify(r[k]);
      if (got !== v) { console.error(`expected ${k}=${v}, got ${got}`); process.exit(1); }
    }' "$report" "$@"
}
refused() { if node neon/migrate.mjs upgrade "$@"; then echo "upgrade $* should have been refused" >&2; exit 1; fi; }
unchanged() { [ "$(snapshot)" = "$1" ] || { echo "a dry run or refused upgrade changed the database" >&2; exit 1; }; }
forget() { sql "delete from applygo_migration.schema_version where name in ('$reapply', '$mark'${1:+, '$1'})" > /dev/null; }

forget
before=$(snapshot)
echo "-- dry run: both files are listed, nothing changes"
node neon/migrate.mjs upgrade
expect result=passed dry_run=true applied='[]' marked='[]' recorded="$((expected - 2))" \
  plan="[{\"name\":\"$mark\",\"action\":\"APPLY\"},{\"name\":\"$reapply\",\"action\":\"APPLY\"}]"
node neon/migrate.mjs upgrade --already-applied "$mark"
expect result=passed dry_run=true plan="[{\"name\":\"$mark\",\"action\":\"MARK\"},{\"name\":\"$reapply\",\"action\":\"APPLY\"}]"
unchanged "$before"

echo "-- an already-applied name that is recorded, or is not a migration file, is refused"
refused --already-applied 001_tables.sql --apply
expect result=blocked error_code=ALREADY_APPLIED_REFUSED refused='[{"name":"001_tables.sql","reason":"already_recorded"}]'
refused --already-applied "$mark,999_not_a_file.sql" --apply
expect result=blocked error_code=ALREADY_APPLIED_REFUSED refused='[{"name":"999_not_a_file.sql","reason":"not_a_migration_file"}]'
unchanged "$before"

echo "-- --apply with $mark named: $reapply runs again, $mark is only recorded"
node neon/migrate.mjs upgrade --apply --already-applied "$mark"
expect result=passed dry_run=false applied="[\"$reapply\"]" marked="[\"$mark\"]" recorded="$expected"
[ "$(sql "select report->>'marked' from applygo_migration.parity_run
  where phase = 'upgrade' and status = 'passed' order by finished_at desc limit 1")" = "[\"$mark\"]" ] \
  || { echo "the upgrade audit row does not match the report" >&2; exit 1; }
node neon/migrate.mjs upgrade
expect result=passed plan='[]' recorded="$expected"

echo "-- a failure stops the run: the file rolls back, files before it stay, files after it wait"
# 001 is marked, then $mark runs again and fails, so $reapply after it is not reached.
forget 001_tables.sql
refused --apply --already-applied 001_tables.sql
expect result=blocked error_code=42P07 failure="{\"migration\":\"$mark\"}" marked='["001_tables.sql"]' applied='[]'
[ "$(sql "select string_agg(name, ',') from applygo_migration.schema_version where name in ('001_tables.sql', '$reapply', '$mark')")" = 001_tables.sql ] \
  || { echo "the failed file was recorded, or the file before it was rolled back" >&2; exit 1; }
node neon/migrate.mjs upgrade --apply --already-applied "$mark"
expect result=passed applied="[\"$reapply\"]" marked="[\"$mark\"]" recorded="$expected"

echo "-- a recorded file whose checksum differs is refused"
sql "update applygo_migration.schema_version set sha256 = 'edited' where name = '$reapply'" > /dev/null
before=$(snapshot)
refused
expect result=blocked error_code=SCHEMA_CHECKSUM_MISMATCH failure="{\"migration\":\"$reapply\"}"
unchanged "$before"
sql "update applygo_migration.schema_version set sha256 = '$(sha256sum "neon/migrations/$reapply" | cut -d' ' -f1)' where name = '$reapply'" > /dev/null
node neon/migrate.mjs upgrade
expect result=passed plan='[]'

echo "-- a database without the career schema or the ledger is refused and left untouched"
empty=applygo_upgrade_empty
createdb "$empty"
if APPLYGO_MIGRATION_TARGET_DATABASE="$empty" APPLYGO_MIGRATION_TARGET_URL="${APPLYGO_MIGRATION_TARGET_URL%/*}/$empty" \
  node neon/migrate.mjs upgrade --apply; then echo "upgrade ran on an empty database" >&2; exit 1; fi
expect result=blocked error_code=UPGRADE_NO_LEDGER
[ "$(sql "select count(*) from pg_namespace where nspname in ('career', 'applygo_migration')" "$empty")" = 0 ] \
  || { echo "upgrade wrote to a database it refused" >&2; exit 1; }
dropdb "$empty"

echo "== Schema read back"
psql --no-psqlrc -At -v ON_ERROR_STOP=1 -d "$db" -c "
  select 'career tables: ' || count(*) from pg_tables where schemaname = 'career'
  union all select 'ATS providers: ' || count(*) from career.ats_provider
  union all select 'ledger entries: ' || count(*) from applygo_migration.schema_version"
