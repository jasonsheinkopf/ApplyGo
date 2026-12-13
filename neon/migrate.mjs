// Administrative migration only. Never used by normal ApplyGo operations.
import {createHash, randomUUID, randomBytes} from 'node:crypto';
import {readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const root = resolve(new URL('.', import.meta.url).pathname);
const hash = s => createHash('sha256').update(s).digest('hex');
const quote = s => '"' + s.replaceAll('"', '""') + '"';
export function validateTarget(sourceUrl, targetUrl, database) {
  const source = new URL(sourceUrl), target = new URL(targetUrl);
  if (!database || database === 'postgres' || database === 'applygo_pilot' || database === 'applygo_shadow')
    throw new Error('An explicit new migration target database is required');
  if (!target.hostname.endsWith('.neon.tech') || target.hostname.includes('-pooler.'))
    throw new Error('Target must use a direct Neon connection');
  if (decodeURIComponent(target.pathname.slice(1)) !== database)
    throw new Error('Target database does not match the explicit migration database');
  if (!(source.hostname.endsWith('.supabase.co') || source.hostname.endsWith('.pooler.supabase.com')))
    throw new Error('Source must be Supabase direct or session pooler');
  if (source.hostname === target.hostname || (source.port === '6543'))
    throw new Error('Source must be a distinct direct or session connection');
  return {source, target};
}
const LOCAL_HOSTS=['localhost','127.0.0.1','::1','[::1]'];
// The fresh phase needs no source: a direct Neon connection, or a local disposable server (CI).
export function validateFreshTarget(targetUrl, database) {
  if (!database || database === 'postgres' || database === 'applygo_pilot' || database === 'applygo_shadow')
    throw new Error('An explicit new migration target database is required');
  const target = new URL(targetUrl);
  const neon = target.hostname.endsWith('.neon.tech') && !target.hostname.includes('-pooler.');
  if (!neon && !LOCAL_HOSTS.includes(target.hostname))
    throw new Error('Target must use a direct Neon connection');
  if (decodeURIComponent(target.pathname.slice(1)) !== database)
    throw new Error('Target database does not match the explicit migration database');
  return {target};
}
export function compareObjects(source, target) {
  const diffs = [];
  for (const category of ['tables','columns','constraints','indexes','functions','triggers','views','public_functions','sequence_definitions','sequence_ownership']) {
    const key = x => JSON.stringify([x.table || x.table_name || '', x.name || x.sequencename || x.sequence || '', x.identity_args || x.column_name || '']);
    const a = new Map((source[category] || []).map(x => [key(x), x]));
    const b = new Map((target[category] || []).map(x => [key(x), x]));
    for (const [k,v] of a) {
      if (!b.has(k)) diffs.push({category, object:k, kind:'missing'});
      else if (JSON.stringify(v) !== JSON.stringify(b.get(k))) diffs.push({category, object:k, kind:'different'});
    }
    for (const k of b.keys()) if (!a.has(k)) diffs.push({category, object:k, kind:'extra'});
  }
  return diffs;
}
const auditDDL = `
CREATE SCHEMA IF NOT EXISTS applygo_migration;
REVOKE ALL ON SCHEMA applygo_migration FROM PUBLIC;
CREATE TABLE IF NOT EXISTS applygo_migration.schema_version (
 name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS applygo_migration.parity_run (
 id uuid PRIMARY KEY, phase text NOT NULL, status text NOT NULL, started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz, report jsonb NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS applygo_migration.parity_check (
 run_id uuid REFERENCES applygo_migration.parity_run(id), name text, ok boolean NOT NULL,
 detail jsonb NOT NULL, PRIMARY KEY(run_id,name));
CREATE TABLE IF NOT EXISTS applygo_migration.authority (
 id boolean PRIMARY KEY DEFAULT true CHECK (id), backend text NOT NULL CHECK (backend IN ('supabase','neon')),
 changed_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON ALL TABLES IN SCHEMA applygo_migration FROM PUBLIC;`;

async function inventory(db) {
  const inv=(await db.unsafe(readFileSync(join(root,'inventory.sql'),'utf8')))[0].inventory;
  inv.public_functions=await db.unsafe(`select p.proname as name,pg_get_function_identity_arguments(p.oid) as identity_args,
    pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f' and pg_get_functiondef(p.oid) like '%career.%'
    order by p.proname,pg_get_function_identity_arguments(p.oid)`);
  inv.sequence_definitions=await db.unsafe(`select sequencename,data_type,start_value::text,min_value::text,max_value::text,
    increment_by::text,cycle,cache_size::text from pg_sequences where schemaname='career' order by sequencename`);
  inv.sequence_ownership=await db.unsafe(`select s.relname as sequence,t.relname as table_name,a.attname as column_name,d.deptype
    from pg_class s join pg_namespace n on n.oid=s.relnamespace
    join pg_depend d on d.objid=s.oid and d.classid='pg_class'::regclass and d.refclassid='pg_class'::regclass
    join pg_class t on t.oid=d.refobjid join pg_attribute a on a.attrelid=t.oid and a.attnum=d.refobjsubid
    where n.nspname='career' and s.relkind='S' order by s.relname`);
  return inv;
}
async function audit(db, id, phase, status, report) {
  await db`insert into applygo_migration.parity_run(id,phase,status,report,finished_at)
    values(${id},${phase},${status},${db.json(report)},now())
    on conflict(id) do update set status=excluded.status,report=excluded.report,finished_at=excluded.finished_at`;
}
export function migrationFiles(dir=join(root,'migrations')) {
  return readdirSync(dir).filter(x=>x.endsWith('.sql')).sort().map(name=>{
    const body=readFileSync(join(dir,name),'utf8');
    return {name,body,sha256:hash(body)};
  });
}
// One file, one transaction, under the migration lock: skip it when recorded with the same
// checksum, refuse a changed checksum, otherwise run it (unless run is false) and record it.
// A failure rolls back that file only and names it in migration_detail.
async function recordMigration(db, file, {run=true}={}) {
  return db.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext('applygo-production-migration'))`;
    const [prior] = await tx`select sha256 from applygo_migration.schema_version where name=${file.name}`;
    if (prior) {if(prior.sha256!==file.sha256) throw new Error('Migration checksum changed'); return false;}
    if (run) await tx.unsafe(file.body);
    await tx`insert into applygo_migration.schema_version(name,sha256) values(${file.name},${file.sha256})`;
    return true;
  }).catch(e=>{e.migration_detail??={migration:file.name};throw e;});
}
async function schema(db) {
  const applied=[];
  for (const file of migrationFiles()) if (await recordMigration(db,file)) applied.push(file.name);
  return applied;
}
// fresh only builds a database it started on empty, and resumes only one it built itself. Any other
// existing schema (for example one whose later files were applied by hand) has an incomplete
// ledger, and replaying files against it could run them twice.
async function freshPreflight(db, id) {
  const [state]=await db`select exists(select 1 from pg_namespace where nspname='career') as career,
    (select count(*) from applygo_migration.schema_version)::int as recorded,
    exists(select 1 from applygo_migration.parity_run where phase='fresh' and id<>${id}
      and report->>'created_schema'='true') as built_by_fresh`;
  if(state.career?!state.built_by_fresh:state.recorded)throw new Error('Existing schema was not created by fresh');
  // Mark the empty start at once, so an interrupted run can be resumed.
  if(!state.career)await db`update applygo_migration.parity_run set report=${db.json({created_schema:true})} where id=${id}`;
  return state;
}
// upgrade brings any existing installation's database up to date, whoever built it. It runs only
// files missing from the ledger, and records without running only the files the operator has
// verified and named with --already-applied. It never works that list out for itself.
const MIGRATION_NAME=/^[A-Za-z0-9_.-]+$/;
const upgradeArgError=message=>Object.assign(new Error(message),{code:'UPGRADE_ARGUMENT_INVALID'});
export function parseUpgradeArgs(args) {
  const options={apply:false,alreadyApplied:[]};
  for(let i=0;i<args.length;i++) {
    const arg=args[i];
    if(arg==='--apply') {options.apply=true;continue;}
    if(arg!=='--already-applied'&&!arg.startsWith('--already-applied='))
      throw upgradeArgError('Unknown upgrade option; upgrade takes only --apply and --already-applied <file,...>');
    const value=arg.includes('=')?arg.slice(arg.indexOf('=')+1):args[++i];
    const names=(value||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(!names.length||value.startsWith('--'))throw upgradeArgError('--already-applied needs a comma-separated list of migration file names');
    // Names are printed and reported, so accept only what a migration file name can be.
    if(!names.every(n=>MIGRATION_NAME.test(n)))throw upgradeArgError('--already-applied takes migration file names such as 012_example.sql');
    for(const name of names) if(!options.alreadyApplied.includes(name))options.alreadyApplied.push(name);
  }
  return options;
}
// files: [{name, sha256}] in name order; recorded: the ledger rows [{name, sha256}].
export function planUpgrade(files, recorded, alreadyApplied=[]) {
  const ledger=new Map(recorded.map(r=>[r.name,r.sha256])),names=new Set(files.map(f=>f.name));
  const mark=new Set(alreadyApplied);
  return {
    plan:files.filter(f=>!ledger.has(f.name)).map(f=>({name:f.name,action:mark.has(f.name)?'MARK':'APPLY'})),
    checksum_changed:files.filter(f=>ledger.has(f.name)&&ledger.get(f.name)!==f.sha256).map(f=>f.name),
    refused:alreadyApplied.filter(n=>!names.has(n)||ledger.has(n))
      .map(n=>({name:n,reason:names.has(n)?'already_recorded':'not_a_migration_file'})),
    recorded_without_file:recorded.filter(r=>!names.has(r.name)).map(r=>r.name)
  };
}
// Runs before the audit tables are created, so a database without a ledger is left untouched.
async function upgradePreflight(db) {
  const [state]=await db`select to_regnamespace('career') is not null as career,
    to_regclass('applygo_migration.schema_version') is not null as ledger`;
  if(!state.career||!state.ledger)throw new Error('No ApplyGo schema or migration ledger');
}
async function upgrade(db, {apply, alreadyApplied}, report) {
  const files=migrationFiles();
  const recorded=await db`select name,sha256 from applygo_migration.schema_version order by name`;
  const p=planUpgrade(files,recorded,alreadyApplied);
  Object.assign(report,{dry_run:!apply,previously_recorded:recorded.length,plan:p.plan,applied:[],marked:[],
    refused:[...p.checksum_changed.map(name=>({name,reason:'checksum_changed'})),...p.refused]});
  if(p.recorded_without_file.length)report.recorded_without_file=p.recorded_without_file;
  for(const r of report.refused)console.error(`upgrade: refused ${r.name} (${r.reason})`);
  if(p.checksum_changed.length)
    throw Object.assign(new Error('Migration checksum changed'),{migration_detail:{migration:p.checksum_changed[0]}});
  if(p.refused.length)throw new Error('Already-applied list names a file that is not an unrecorded migration');
  console.log(`upgrade: ${recorded.length} recorded file(s) match their checksums; ${p.plan.length} unrecorded`);
  for(const step of p.plan)console.log(`  ${step.action.padEnd(5)} ${step.name}`);
  if(!apply) {
    console.log(p.plan.length?'upgrade: dry run, nothing changed. Rerun with --apply to carry out this plan.':'upgrade: nothing to do.');
    return;
  }
  for(const step of p.plan) {
    const file=files.find(f=>f.name===step.name);
    // Each file commits on its own: a failure stops here and keeps the files before it.
    if(!await recordMigration(db,file,{run:step.action==='APPLY'})) {console.log(`upgrade: ${file.name} was recorded meanwhile; skipped`);continue;}
    (step.action==='APPLY'?report.applied:report.marked).push(file.name);
    console.log(`upgrade: ${step.action==='APPLY'?'applied':'marked '} ${file.name}`);
  }
}
// Order-independent multiset fingerprint computed server-side: no sort, no temp files and no
// row data leaves either database (a sorted scan filled the source's temp disk).
export function fingerprintSql(table, expression) {
  return `select count(*)::text as count,
    coalesce(sum(('x'||substr(h,1,16))::bit(64)::bigint::numeric),0)::text as a,
    coalesce(sum(('x'||substr(h,17,16))::bit(64)::bigint::numeric),0)::text as b
    from (select md5(${expression}) as h from career.${quote(table)} t) s`;
}
async function fingerprint(db, table, expression) {
  const [row] = await db.unsafe(fingerprintSql(table, expression));
  return {count:Number(row.count), sha256:hash(`${row.a}:${row.b}`)};
}
async function sequenceState(db) {
  return db.unsafe(`select sequencename as name,last_value::text as last_value from pg_sequences
    where schemaname='career' order by sequencename`);
}
async function checks(source, target, inv, id) {
  const result = [];
  for (const table of inv.tables.filter(x=>x.kind==='r')) {
    const full = 'to_jsonb(t)::text';
    const a = await fingerprint(source,table.name,full), b = await fingerprint(target,table.name,full);
    const [pk] = await source.unsafe(`select array_agg(a.attname order by k.ordinality) as columns
      from pg_constraint c join lateral unnest(c.conkey) with ordinality k(attnum,ordinality) on true
      join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum
      where c.conrelid=${"'career."+quote(table.name)+"'::regclass"} and c.contype='p'`);
    let keys = null;
    if (pk.columns) {
      const expression = 'jsonb_build_array('+pk.columns.map(c=>'t.'+quote(c)).join(',')+')::text';
      const ka=await fingerprint(source,table.name,expression),kb=await fingerprint(target,table.name,expression);
      keys={source:ka,target:kb,ok:JSON.stringify(ka)===JSON.stringify(kb)};
    }
    const detail={source:a,target:b,keys};
    const ok=JSON.stringify(a)===JSON.stringify(b)&&(!keys||keys.ok);
    result.push({table:table.name,ok,...detail});
    await target`insert into applygo_migration.parity_check(run_id,name,ok,detail)
      values(${id},${'data:'+table.name},${ok},${target.json(detail)})`;
    console.log(`${table.name}: ${ok?'PASS':'DIFF'} (${a.count}/${b.count})`);
  }
  // Sequences are non-transactional, so they only match once source writers are frozen.
  const sa=await sequenceState(source),sb=await sequenceState(target);
  const sequences={ok:JSON.stringify(sa)===JSON.stringify(sb),
    differing:sa.filter((s,i)=>JSON.stringify(s)!==JSON.stringify(sb[i])).map(s=>s.name)};
  await target`insert into applygo_migration.parity_check(run_id,name,ok,detail)
    values(${id},'sequences',${sequences.ok},${target.json(sequences)})`;
  console.log(`sequences: ${sequences.ok?'PASS':'DIFF '+sequences.differing.length}`);
  return {tables:result,sequences};
}
// libpq does not expand a URI held in PGDATABASE, so split it into standard variables.
export function libpqEnv(url) {
  const u=new URL(url),env={PGHOST:u.hostname,PGPORT:u.port||'5432',PGUSER:decodeURIComponent(u.username),
    PGPASSWORD:decodeURIComponent(u.password),PGDATABASE:decodeURIComponent(u.pathname.slice(1)),PGSSLMODE:'require'};
  const params={sslmode:'PGSSLMODE',options:'PGOPTIONS',channel_binding:'PGCHANNELBINDING'};
  for(const [k,v] of u.searchParams) if(params[k]) env[params[k]]=v;
  return env;
}
function cli(command, args, url, workdir) {
  // Credentials stay in the child environment, never argv or logs.
  const run=spawnSync(command,args,{env:{...process.env,...libpqEnv(url)},cwd:workdir,encoding:'utf8',maxBuffer:10*1024*1024});
  if(run.status!==0) {
    // Hash diagnostics because PostgreSQL errors can contain private failed-row details.
    const failure=Object.assign(new Error('Migration subprocess failed'),{
      code:'MIGRATION_SUBPROCESS_FAILED',
      migration_detail:{command,diagnostic_sha256:hash(run.stderr||''),all_rows_rolled_back:command==='psql'}
    });
    throw failure;
  }
}
async function backfill(source, target, inv, snapshot, targetUrl, sourceUrl, workdir, replace=false) {
  const tables=inv.tables.filter(x=>x.kind==='r');
  if(!replace) for (const table of tables) {
    const [row]=await target.unsafe(`select exists(select 1 from career.${quote(table.name)}) as populated`);
    if(row.populated) throw new Error('Backfill requires an empty target; use verify after a committed import');
  }
  cli('pg_dump',['--format=custom','--data-only','--schema=career','--no-owner','--no-acl',`--snapshot=${snapshot}`,'--file=career.dump'],sourceUrl,workdir);
  cli('pg_restore',['--data-only','--no-owner','--no-acl','--file=data.sql','career.dump'],targetUrl,workdir);
  // A refresh replaces the non-authoritative copy inside the same transaction as the restore.
  const clear=replace?`TRUNCATE ${tables.map(t=>'career.'+quote(t.name)).join(', ')};\n`:'';
  const disable="SELECT pg_advisory_xact_lock(hashtext('applygo-production-migration'));\n"+clear+
    tables.map(t=>`ALTER TABLE career.${quote(t.name)} DISABLE TRIGGER USER;`).join('\n');
  const restore=inv.triggers.map(t=>`ALTER TABLE career.${quote(t.table)} ${t.enabled==='D'?'DISABLE':t.enabled==='A'?'ENABLE ALWAYS':t.enabled==='R'?'ENABLE REPLICA':'ENABLE'} TRIGGER ${quote(t.name)};`).join('\n');
  // FK triggers remain enabled. pg_dump's dependency ordering and every FK must pass.
  // ON_ERROR_STOP plus one transaction means any failed row rolls back the entire import.
  cli('psql',['--no-psqlrc','--single-transaction','--set=ON_ERROR_STOP=1','--command='+disable,'--file=data.sql','--command='+restore],targetUrl,workdir);
}
// Neon's pooled endpoint for the same compute: ep-x.region.aws.neon.tech -> ep-x-pooler.region.aws.neon.tech
export function pooledHost(host) {
  const [endpoint,...rest]=host.split('.');
  if(!endpoint.startsWith('ep-')||!rest.length)throw new Error('Target must be a Neon endpoint host');
  return [endpoint.endsWith('-pooler')?endpoint:endpoint+'-pooler',...rest].join('.');
}
const RUNTIME_ROLE='applygo_runtime';
export function runtimeUrl(targetUrl, password) {
  const t=new URL(targetUrl);
  return `postgresql://${RUNTIME_ROLE}:${password}@${pooledHost(t.hostname)}${t.pathname}?sslmode=require`;
}
// Least-privilege runtime login for the ApplyGo functions. The password is generated here and
// only ever written to Supabase Vault; it is never printed, reported or committed.
async function provisionRuntime(source, target, targetUrl, database, postgres) {
  const password=randomBytes(32).toString('hex');
  await target.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext('applygo-production-migration'))`;
    const [{exists}]=await tx`select exists(select 1 from pg_roles where rolname=${RUNTIME_ROLE}) as exists`;
    // BYPASSRLS matches the Supabase runtime: career tables keep RLS enabled without policies.
    // Neon only lets the owner set role attributes at creation, so a rerun just rotates the password.
    if(exists)await tx.unsafe(`ALTER ROLE ${RUNTIME_ROLE} WITH LOGIN PASSWORD '${password}'`);
    else await tx.unsafe(`CREATE ROLE ${RUNTIME_ROLE} WITH LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
    const [attributes]=await tx`select rolbypassrls,rolsuper,rolcreatedb,rolcreaterole from pg_roles where rolname=${RUNTIME_ROLE}`;
    if(!attributes.rolbypassrls||attributes.rolsuper||attributes.rolcreatedb||attributes.rolcreaterole)
      throw new Error('Runtime privileges incomplete');
    await tx.unsafe(`GRANT CONNECT ON DATABASE ${quote(database)} TO ${RUNTIME_ROLE};
      GRANT USAGE ON SCHEMA career TO ${RUNTIME_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA career TO ${RUNTIME_ROLE};
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA career TO ${RUNTIME_ROLE};
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA career TO ${RUNTIME_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA career GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${RUNTIME_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA career GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${RUNTIME_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA career GRANT EXECUTE ON FUNCTIONS TO ${RUNTIME_ROLE};
      REVOKE ALL ON SCHEMA applygo_migration FROM ${RUNTIME_ROLE};`);
    for(const f of await tx.unsafe(`select p.oid::regprocedure::text as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and case when p.prokind='f' then pg_get_functiondef(p.oid) like '%career.%' else false end`))
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION ${f.signature} TO ${RUNTIME_ROLE}`);
  });
  const [privileges]=await target.unsafe(`select
    -- CASE guards: PostgreSQL may evaluate these calls before the relkind/prokind filters.
    (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='career' and case
      when c.relkind='r' then not has_table_privilege('${RUNTIME_ROLE}',c.oid,'SELECT,INSERT,UPDATE,DELETE')
      when c.relkind='v' then not has_table_privilege('${RUNTIME_ROLE}',c.oid,'SELECT') else false end)::int as tables_missing,
    (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='career' and case
      when c.relkind='S' then not has_sequence_privilege('${RUNTIME_ROLE}',c.oid,'USAGE,SELECT,UPDATE') else false end)::int as sequences_missing,
    (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where case
      when n.nspname='career' then true
      when n.nspname='public' and p.prokind='f' then pg_get_functiondef(p.oid) like '%career.%' else false end
      and not has_function_privilege('${RUNTIME_ROLE}',p.oid,'EXECUTE'))::int as functions_missing,
    has_schema_privilege('${RUNTIME_ROLE}','applygo_migration','USAGE') as audit_visible`);
  if(privileges.tables_missing||privileges.sequences_missing||privileges.functions_missing||privileges.audit_visible)
    throw new Error('Runtime privileges incomplete');
  // Prove the stored URL works exactly as the functions will use it: pooled, as the runtime role.
  const url=runtimeUrl(targetUrl,password);
  const runtime=postgres(url,{max:1,prepare:false,onnotice:()=>{}});
  let login;
  try {
    [login]=await runtime`select current_user as role, (select count(*) from career.person)::int as people,
      (select count(*) from career.job_posting)::int as jobs`;
  } finally {await runtime.end({timeout:5});}
  if(login.role!==RUNTIME_ROLE||!login.people)throw new Error('Runtime login verification failed');
  await source.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext('applygo_runtime_database_url'))`;
    const [existing]=await tx`select id from vault.secrets where name='applygo_runtime_database_url'`;
    if(existing)await tx`select vault.update_secret(${existing.id}::uuid,${url},'applygo_runtime_database_url','ApplyGo Neon runtime connection (issue #1255)')`;
    else await tx`select vault.create_secret(${url},'applygo_runtime_database_url','ApplyGo Neon runtime connection (issue #1255)')`;
  });
  return {role:RUNTIME_ROLE,privileges,login:{role:login.role,people:login.people,jobs:login.jobs},vault_secret:'applygo_runtime_database_url'};
}
// Fresh installs: migration 033 creates applygo_runtime NOLOGIN. An installer who passes
// APPLYGO_RUNTIME_PASSWORD gets LOGIN with that password; it is never printed, reported or stored
// anywhere but the database (Neon accepts only plaintext passwords, which it hashes on receipt).
// URL-unreserved characters only, so the password drops into a connection string unescaped.
export function validateRuntimePassword(password) {
  if(!/^[A-Za-z0-9._~-]{24,128}$/.test(password||''))
    throw Object.assign(new Error('APPLYGO_RUNTIME_PASSWORD must be 24-128 letters, digits or . _ ~ - (for example: openssl rand -hex 32)'),{code:'RUNTIME_PASSWORD_INVALID'});
  return password;
}
export function runtimeLoginSql(password) {
  return `ALTER ROLE ${RUNTIME_ROLE} WITH LOGIN PASSWORD '${validateRuntimePassword(password)}'`;
}
// The direct connection the functions' role would use, for one read-back right after the change.
export function directRuntimeUrl(targetUrl, password) {
  const u=new URL(targetUrl);
  u.username=RUNTIME_ROLE;u.password=password;
  return u.href;
}
async function freshRuntimeRole(db, targetUrl, password, postgres) {
  const [role]=await db`select rolcanlogin,rolbypassrls,rolsuper,rolcreatedb,rolcreaterole,
    has_schema_privilege(rolname,'career','USAGE') as career_usage from pg_roles where rolname=${RUNTIME_ROLE}`;
  if(!role)return {exists:false,login:false};
  const state={exists:true,bypassrls:role.rolbypassrls,career_usage:role.career_usage,login:role.rolcanlogin,password_set:false};
  if(!password)return state;
  if(!role.rolbypassrls||role.rolsuper||role.rolcreatedb||role.rolcreaterole||!role.career_usage)
    throw new Error('Runtime privileges incomplete');
  await db.unsafe(runtimeLoginSql(password));
  state.login=true;state.password_set=true;
  const runtime=postgres(directRuntimeUrl(targetUrl,password),{max:1,prepare:false,onnotice:()=>{}});
  try {
    const [login]=await runtime`select current_user as role, (select count(*) from career.ats_provider)::int as providers`;
    if(login.role!==RUNTIME_ROLE)throw new Error('Runtime login verification failed');
  } catch(e) {
    // A driver error can carry the connection string; keep only its SQLSTATE.
    throw Object.assign(new Error('Runtime login verification failed'),{code:undefined,migration_detail:{sqlstate:e.code||null}});
  } finally {await runtime.end({timeout:5});}
  state.login_verified=true;
  return state;
}
// Neon console URLs carry channel_binding, which postgres.js would send to the server as an unknown
// setting and the login would fail. TLS stays required through sslmode.
export function clientUrl(uri) {
  if(!uri)return uri;
  const u=new URL(uri);
  u.searchParams.delete('channel_binding');
  return u.toString();
}
export async function main() {
  const phase=process.argv[2]||'verify';
  if(!['fresh','upgrade','schema','backfill','refresh','verify','provision-runtime'].includes(phase))throw new Error('Phase must be fresh, upgrade, schema, backfill, refresh, verify or provision-runtime');
  // fresh: apply neon/migrations to a new installation's database. upgrade: apply new files to any
  // existing installation's database. Both connect only to the target.
  const fresh=phase==='fresh',targetOnly=fresh||phase==='upgrade';
  let options;
  if(phase==='upgrade') {
    try {options=parseUpgradeArgs(process.argv.slice(3));}
    catch(e) {console.error(`upgrade: ${e.message}`);throw e;}
  }
  const sourceUrl=clientUrl(process.env.APPLYGO_MIGRATION_SOURCE_URL),targetUrl=clientUrl(process.env.APPLYGO_MIGRATION_TARGET_URL);
  if(!targetUrl||(!targetOnly&&!sourceUrl))throw new Error('Private source and target connection secrets are required');
  if(targetOnly)validateFreshTarget(targetUrl,process.env.APPLYGO_MIGRATION_TARGET_DATABASE);
  else validateTarget(sourceUrl,targetUrl,process.env.APPLYGO_MIGRATION_TARGET_DATABASE);
  const {default:postgres}=await import('postgres');
  const source=targetOnly?null:postgres(sourceUrl,{max:1,prepare:false,onnotice:()=>{}});
  const target=postgres(targetUrl,{max:1,prepare:false,onnotice:()=>{}});
  const id=randomUUID(),workdir=mkdtempSync(join(tmpdir(),'applygo-migration-'));
  const report={id,phase,result:'running',runtime_cutover:false,source_mutations:false};
  let audited=false;
  try {
    if(source)await source.unsafe("set default_transaction_read_only=on; set timezone='UTC'; set datestyle='ISO, YMD'; set extra_float_digits=3");
    await target.unsafe("set timezone='UTC'; set datestyle='ISO, YMD'; set extra_float_digits=3");
    if(phase==='upgrade')await upgradePreflight(target);
    await target.unsafe(auditDDL);
    await target`insert into applygo_migration.parity_run(id,phase,status) values(${id},${phase},'running')`;
    audited=true;
    if(phase==='upgrade') {
      await upgrade(target,options,report);
      const [{recorded}]=await target`select count(*)::int as recorded from applygo_migration.schema_version`;
      report.recorded=recorded;
      if(options.apply)console.log(`upgrade: applied ${report.applied.length}, marked ${report.marked.length}; ledger records ${recorded}`);
    }
    else if(fresh) {
      // A bad password stops the run before any migration is applied.
      if(process.env.APPLYGO_RUNTIME_PASSWORD)validateRuntimePassword(process.env.APPLYGO_RUNTIME_PASSWORD);
      const prior=await freshPreflight(target,id);
      if(!prior.career)report.created_schema=true;
      report.previously_recorded=prior.recorded;
      report.applied=await schema(target);
      const [{recorded}]=await target`select count(*)::int as recorded from applygo_migration.schema_version`;
      report.recorded=recorded;
      console.log(`fresh: applied ${report.applied.length} migration(s); ledger records ${recorded}`);
      report.runtime_role=await freshRuntimeRole(target,targetUrl,process.env.APPLYGO_RUNTIME_PASSWORD,postgres);
      const rr=report.runtime_role;
      console.log(`fresh: ${RUNTIME_ROLE} ${!rr.exists?'missing':rr.password_set?'can log in (password set, login verified)':
        rr.login?'can log in (password unchanged)':'has no login yet: rerun with APPLYGO_RUNTIME_PASSWORD (install guide, section 2)'}`);
    }
    else if(phase==='provision-runtime') {
      // Vault lives on the source, so this phase alone opens a writable source session.
      const control=postgres(sourceUrl,{max:1,prepare:false,onnotice:()=>{}});
      try {report.runtime=await provisionRuntime(control,target,targetUrl,process.env.APPLYGO_MIGRATION_TARGET_DATABASE,postgres);}
      finally {await control.end({timeout:5});}
    }
    else if(phase==='schema') {
      await schema(target);
      report.schema_diffs=compareObjects(await inventory(source),await inventory(target));
      if(report.schema_diffs.length)throw new Error('Schema parity failed');
    }
    else await source.begin('isolation level repeatable read read only',async tx=>{
      const inv=await inventory(tx),targetInv=await inventory(target);
      report.schema_diffs=compareObjects(inv,targetInv);
      if(report.schema_diffs.length)throw new Error('Schema parity failed; backfill is blocked');
      if(phase==='backfill') {
        const [{done}]=await target`select exists(select 1 from applygo_migration.parity_run where phase='backfill' and status='passed') as done`;
        report.replayed_backfill=done;
        if(!done) {
          const [{snapshot}]=await tx`select pg_export_snapshot() as snapshot`;
          await backfill(tx,target,inv,snapshot,targetUrl,sourceUrl,workdir);
        }
      }
      if(phase==='refresh') {
        // Only a non-authoritative Neon copy may be replaced; never after cutover.
        const [authority]=await target`select backend from applygo_migration.authority`;
        if(authority?.backend==='neon')throw new Error('Neon is authoritative; refresh is refused');
        const [{snapshot}]=await tx`select pg_export_snapshot() as snapshot`;
        await backfill(tx,target,inv,snapshot,targetUrl,sourceUrl,workdir,true);
      }
      const parity=await checks(tx,target,inv,id);
      report.tables=parity.tables;report.sequences=parity.sequences;
      if(report.tables.some(t=>!t.ok))throw new Error('Data parity failed');
      // A refresh is the frozen final copy, so sequence state must match too.
      if(phase==='refresh'&&!parity.sequences.ok)throw new Error('Sequence parity failed');
    });
    report.result='passed';
  } catch(e) {
    report.result='blocked';
    // Never serialize a driver exception: it can contain SQL, row data or connection details.
    const known={
      'Migration checksum changed':'SCHEMA_CHECKSUM_MISMATCH',
      'Backfill requires an empty target; use verify after a committed import':'TARGET_POPULATED_WITHOUT_RECEIPT',
      'Schema parity failed; backfill is blocked':'SCHEMA_PARITY_FAILED',
      'Schema parity failed':'SCHEMA_PARITY_FAILED',
      'Data parity failed':'DATA_PARITY_FAILED',
      'Sequence parity failed':'SEQUENCE_PARITY_FAILED',
      'Neon is authoritative; refresh is refused':'TARGET_AUTHORITATIVE',
      'Runtime privileges incomplete':'RUNTIME_PRIVILEGES_INCOMPLETE',
      'Runtime login verification failed':'RUNTIME_LOGIN_FAILED',
      'Existing schema was not created by fresh':'SCHEMA_NOT_FROM_FRESH',
      'No ApplyGo schema or migration ledger':'UPGRADE_NO_LEDGER',
      'Already-applied list names a file that is not an unrecorded migration':'ALREADY_APPLIED_REFUSED'
    };
    report.error_code=String(e.code||known[e.message]||'MIGRATION_BLOCKED');
    if(e.migration_detail)report.failure=e.migration_detail;
    console.error('Migration blocked. See sanitized report and private runner diagnostics.');
    // A file name and SQLSTATE carry no row data; they say which migration to fix.
    if(targetOnly)console.error(`${phase}: ${report.error_code}${report.failure?.migration?' in '+report.failure.migration:''}`);
    if(report.error_code==='UPGRADE_NO_LEDGER')
      console.error('upgrade: the database has no career schema or no applygo_migration.schema_version; use fresh for a new database.');
    const kept=(report.applied?.length||0)+(report.marked?.length||0);
    if(phase==='upgrade'&&kept)console.error(`upgrade: the ${kept} file(s) recorded before the failure stay applied (see the report)`);
    process.exitCode=1;
  } finally {
    // A refused upgrade preflight writes nothing, not even the audit tables.
    if(audited||phase!=='upgrade')try {await audit(target,id,phase,report.result,report);}catch{process.exitCode=1;}
    const output=process.env.APPLYGO_MIGRATION_REPORT||resolve(process.cwd(),'migration-report.json');
    writeFileSync(output,JSON.stringify(report,null,2)+'\n',{mode:0o600});
    if(source)await source.end({timeout:5});
    await target.end({timeout:5});
    rmSync(workdir,{recursive:true,force:true});
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {await main();}
  catch {console.error('Migration preflight blocked; check private configuration and target selection.');process.exitCode=1;}
}
