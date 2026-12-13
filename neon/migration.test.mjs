import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {clientUrl,validateTarget,validateFreshTarget,compareObjects,libpqEnv,fingerprintSql,pooledHost,runtimeUrl,
  validateRuntimePassword,runtimeLoginSql,directRuntimeUrl,parseUpgradeArgs,planUpgrade,migrationFiles} from './migrate.mjs';

const source='postgres://user:dummy@db.example.supabase.co:5432/postgres';
test('migration refuses both existing Neon copies and the default database',()=>{
  for(const db of ['applygo_pilot','applygo_shadow','postgres',''])
    assert.throws(()=>validateTarget(source,`postgres://user:dummy@ep-test.neon.tech/${db}`,db));
});
test('migration refuses target mismatch, pooled Neon and Supabase transaction pooler',()=>{
  assert.throws(()=>validateTarget(source,'postgres://user:dummy@ep-test.neon.tech/other','new_database'));
  assert.throws(()=>validateTarget(source,'postgres://user:dummy@ep-test-pooler.neon.tech/new_database','new_database'));
  assert.throws(()=>validateTarget('postgres://user:dummy@host.pooler.supabase.com:6543/postgres','postgres://user:dummy@ep-test.neon.tech/new_database','new_database'));
});
test('an explicit new database with direct connections is accepted',()=>{
  assert.doesNotThrow(()=>validateTarget(source,'postgres://user:dummy@ep-test.neon.tech/new_database','new_database'));
});
test('schema parity finds semantic differences even when object counts match',()=>{
  const a={columns:[{table:'job_posting',name:'id',type:'uuid',not_null:true}]};
  const b={columns:[{table:'job_posting',name:'id',type:'text',not_null:true}]};
  assert.deepEqual(compareObjects(a,b).map(x=>x.kind),['different']);
  assert.equal(compareObjects(a,a).length,0);
});
test('schema parity detects missing and extra objects independently of array order',()=>{
  const a={tables:[{name:'one'},{name:'two'}]},b={tables:[{name:'two'},{name:'three'}]};
  assert.deepEqual(compareObjects(a,b).map(x=>x.kind),['missing','extra']);
  assert.equal(compareObjects(a,{tables:[...a.tables].reverse()}).length,0);
});
test('PostgreSQL CLI connections receive split libpq variables, not an unexpanded URI',()=>{
  const env=libpqEnv('postgresql://postgres.ref:p%40ss@aws-0-x.pooler.supabase.com:5432/postgres?sslmode=verify-full');
  assert.deepEqual(env,{PGHOST:'aws-0-x.pooler.supabase.com',PGPORT:'5432',PGUSER:'postgres.ref',PGPASSWORD:'p@ss',
    PGDATABASE:'postgres',PGSSLMODE:'verify-full'});
  assert.equal(libpqEnv('postgres://u:p@ep-test.neon.tech/applygo_production').PGSSLMODE,'require');
});
test('data fingerprints aggregate server-side without sorting or returning rows',()=>{
  const q=fingerprintSql('job_posting','to_jsonb(t)::text');
  assert.doesNotMatch(q,/order by/i);
  assert.match(q,/md5\(to_jsonb\(t\)::text\)/);
  assert.match(q,/from career\."job_posting" t/);
});
test('the runtime URL uses the pooled endpoint and the least-privilege role',()=>{
  assert.equal(pooledHost('ep-cool-band-123.ap-southeast-1.aws.neon.tech'),'ep-cool-band-123-pooler.ap-southeast-1.aws.neon.tech');
  assert.equal(pooledHost('ep-a-pooler.region.aws.neon.tech'),'ep-a-pooler.region.aws.neon.tech');
  assert.throws(()=>pooledHost('db.example.supabase.co'));
  const url=new URL(runtimeUrl('postgresql://owner:secret@ep-a.region.aws.neon.tech/applygo_production?sslmode=require&channel_binding=require','abc'));
  assert.equal(url.username,'applygo_runtime');
  assert.equal(url.hostname,'ep-a-pooler.region.aws.neon.tech');
  assert.equal(url.pathname,'/applygo_production');
  assert.equal(url.search,'?sslmode=require');
});
test('fresh installs need an explicit new database on a direct Neon or local disposable host',()=>{
  for(const db of ['applygo_pilot','applygo_shadow','postgres',''])
    assert.throws(()=>validateFreshTarget(`postgres://user:dummy@ep-test.neon.tech/${db}`,db));
  assert.throws(()=>validateFreshTarget('postgres://user:dummy@ep-test-pooler.neon.tech/applygo_production','applygo_production'));
  assert.throws(()=>validateFreshTarget('postgres://user:dummy@db.example.com/applygo_production','applygo_production'));
  assert.throws(()=>validateFreshTarget('postgres://user:dummy@ep-test.neon.tech/other','applygo_production'));
  assert.doesNotThrow(()=>validateFreshTarget('postgres://user:dummy@ep-test.neon.tech/applygo_production','applygo_production'));
  assert.doesNotThrow(()=>validateFreshTarget('postgres://postgres:postgres@localhost:5432/applygo_production','applygo_production'));
});
test('a fresh install gives applygo_runtime a login only with a well-formed password from the environment',()=>{
  const good='0123456789abcdef0123456789abcdef';
  assert.equal(validateRuntimePassword(good),good);
  for(const bad of [undefined,'','short-password',"has'quote-and-is-long-enough-1234",'has space and is long enough 1234','x'.repeat(129)])
    assert.throws(()=>validateRuntimePassword(bad),e=>e.code==='RUNTIME_PASSWORD_INVALID'&&!String(e.message).includes(String(bad||'@@none')));
  assert.equal(runtimeLoginSql(good),`ALTER ROLE applygo_runtime WITH LOGIN PASSWORD '${good}'`);
  assert.throws(()=>runtimeLoginSql("x'; drop role applygo_runtime; --long-enough"));
  const url=new URL(directRuntimeUrl('postgresql://owner:secret@ep-a.region.aws.neon.tech/applygo_production?sslmode=require',good));
  assert.equal(url.username,'applygo_runtime');
  assert.equal(url.password,good);
  assert.equal(url.hostname,'ep-a.region.aws.neon.tech');
  assert.equal(url.pathname,'/applygo_production');
});
test('migration 033 creates applygo_runtime without a password and leaves an existing set-up role alone',()=>{
  const sql=readFileSync(new URL('./migrations/033_runtime_role_on_fresh_install.sql',import.meta.url),'utf8');
  const code=sql.split('\n').filter(l=>!l.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(code,/password/i);
  assert.match(code,/create role applygo_runtime with nologin bypassrls nosuperuser nocreatedb nocreaterole noreplication;/);
  // The first statement returns early for a role that already uses career here (the live install).
  const early=code.indexOf("has_schema_privilege('applygo_runtime', 'career', 'USAGE')"),ret=code.indexOf('return;'),create=code.indexOf('create role');
  assert.ok(early>0&&early<ret&&ret<create);
  assert.match(code,/if not exists \(select 1 from pg_roles where rolname = 'applygo_runtime'\) then\s+create role/);
  assert.doesNotMatch(code,/alter role/i);
});
test('upgrade is a dry run unless --apply is given, and takes already-applied names as a list or repeated flag',()=>{
  assert.deepEqual(parseUpgradeArgs([]),{apply:false,alreadyApplied:[]});
  assert.deepEqual(parseUpgradeArgs(['--apply']),{apply:true,alreadyApplied:[]});
  assert.deepEqual(parseUpgradeArgs(['--already-applied','010_a.sql,011_b.sql','--already-applied=012_c.sql','--apply','--already-applied','010_a.sql']),
    {apply:true,alreadyApplied:['010_a.sql','011_b.sql','012_c.sql']});
  for(const bad of [['--already-applied'],['--already-applied',''],['--already-applied','--apply'],['--already-applied=,'],['--force'],['012_c.sql']])
    assert.throws(()=>parseUpgradeArgs(bad),e=>e.code==='UPGRADE_ARGUMENT_INVALID');
});
test('upgrade arguments never echo a value that is not a migration file name',()=>{
  const secret='postgresql://owner:hunter2@ep-a.region.aws.neon.tech/applygo_production';
  for(const args of [[secret],['--already-applied',secret],['--already-applied='+secret]])
    assert.throws(()=>parseUpgradeArgs(args),e=>e.code==='UPGRADE_ARGUMENT_INVALID'&&!e.message.includes('hunter2')&&!e.message.includes('neon.tech'));
});
test('the upgrade plan lists unrecorded files in order, marking only the ones the operator names',()=>{
  const files=['001_a.sql','002_b.sql','003_c.sql','004_d.sql'].map(name=>({name,sha256:'h'+name}));
  const recorded=[{name:'001_a.sql',sha256:'h001_a.sql'},{name:'003_c.sql',sha256:'h003_c.sql'}];
  const p=planUpgrade(files,recorded,['004_d.sql']);
  assert.deepEqual(p.plan,[{name:'002_b.sql',action:'APPLY'},{name:'004_d.sql',action:'MARK'}]);
  assert.deepEqual(p.refused,[]);
  assert.deepEqual(p.checksum_changed,[]);
  // Nothing is inferred: without the list every unrecorded file is applied.
  assert.deepEqual(planUpgrade(files,recorded).plan.map(s=>s.action),['APPLY','APPLY']);
  assert.deepEqual(planUpgrade(files,files).plan,[]);
});
test('upgrade refuses already-applied names that are recorded or are not migration files, and changed checksums',()=>{
  const files=['001_a.sql','002_b.sql'].map(name=>({name,sha256:'h'+name}));
  const p=planUpgrade(files,[{name:'001_a.sql',sha256:'h001_a.sql'}],['001_a.sql','009_missing.sql','002_b.sql']);
  assert.deepEqual(p.refused,[{name:'001_a.sql',reason:'already_recorded'},{name:'009_missing.sql',reason:'not_a_migration_file'}]);
  const changed=planUpgrade(files,[{name:'001_a.sql',sha256:'edited'},{name:'000_gone.sql',sha256:'x'}]);
  assert.deepEqual(changed.checksum_changed,['001_a.sql']);
  assert.deepEqual(changed.recorded_without_file,['000_gone.sql']);
});
test('upgrade and fresh read the same migration files, in name order, with their checksums',()=>{
  const files=migrationFiles();
  assert.ok(files.length>=33);
  assert.deepEqual(files.map(f=>f.name),[...files.map(f=>f.name)].sort());
  assert.ok(files.every(f=>/^[0-9a-f]{64}$/.test(f.sha256)&&f.body.length>0));
});

test('clientUrl drops channel_binding and keeps sslmode', () => {
  const u = new URL(clientUrl('postgresql://owner:pw@ep-x.us-east-2.aws.neon.tech/db?sslmode=require&channel_binding=require'));
  assert.equal(u.searchParams.get('channel_binding'), null);
  assert.equal(u.searchParams.get('sslmode'), 'require');
  assert.equal(u.pathname, '/db');
  assert.equal(clientUrl(undefined), undefined);
});
