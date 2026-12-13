import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scanText,scanFiles,compare,hashToken,isCodePath,excluded,envDenylist,baselineKey,sortedCounts,trackedFiles,DENYLIST_HASHES,SALT,BASELINE_PATH} from './check-private-data.mjs';

// Fixture denylist: hashes of fictional words with a test salt, so this file holds no real value.
const salt='test-salt',hashes=new Set(['quillfeather','harbor lantern'].map(t=>hashToken(t,salt)));
const scan=(text,opts={})=>scanText(text,{hashes,salt,extra:[],...opts}).map(f=>`${f.line}:${f.rule}`);

test('the denylist is stored only as salted SHA-256 hashes',()=>{
 assert.ok(DENYLIST_HASHES.size>0);
 for(const h of DENYLIST_HASHES)assert.match(h,/^[0-9a-f]{64}$/);
 assert.ok(SALT.length>=16);
 assert.equal(hashToken('Word'),hashToken('word'),'tokens are lowercased');
});

test('hashed words and two-word phrases match whole words, case-insensitively',()=>{
 assert.deepEqual(scan('hello Quillfeather\nneeds-quillfeather label\nquillfeathers'),['1:denylist','2:denylist']);
 assert.deepEqual(scan('The Harbor  Lantern team\nharbor-lantern\nharbor alone, lantern alone'),['1:denylist','2:denylist']);
 assert.deepEqual(scan('Built by [Quillfeather](https://github.com/quillfeather).\nquillfeather'),['2:denylist'],'the author credit is kept');
});

test('email addresses: placeholders, URLs and automated senders pass, real-looking addresses fail',()=>{
 for(const ok of ['alex@example.com','robin@example-robotics.dev','a@b.example','x@host.test','noreply@company.com','no-reply@us.greenhouse-mail.io',
  '${t}@otp.workday.com','123+alex@users.noreply.github.com','postgres://user:pw@db.internal.company.com/x','git@github.com'])assert.deepEqual(scan(ok),[],ok);
 assert.deepEqual(scan('contact: person.fixture@webmail-provider.com\nops@acme-corp.io'),['1:email','2:email']);
});

test('numeric GitHub IDs next to repository/owner keys',()=>{
 assert.deepEqual(scan("repository_id: '987654321'\nownerId: 1234567\nString(p.repository_owner_id)!=='7654321'\nowner ID `123456789`"),['1:github-id','2:github-id','3:github-id','4:github-id']);
 assert.deepEqual(scan("APPLYGO_GITHUB_REPOSITORY_ID: '100000001', APPLYGO_GITHUB_OWNER_ID: '200000002'"),[]);
 assert.deepEqual(scan("repository_id: '<github-repository-id>'\ninstallation_id: '000003'\nissue_id: 12345678"),[]);
});

test('installation hosts and project refs',()=>{
 assert.deepEqual(scan('https://acme-jobs.vercel.app/api\nhttps://your-dashboard.vercel.app\nhttps://example-app.vercel.app'),['1:vercel-host']);
 assert.deepEqual(scan('https://abcdefghijklmnopqrst.supabase.co\nsupabase link --project-ref abcdefghijklmnopqrst\nhttps://<your-project-ref>.supabase.co'),['1:supabase-ref','2:supabase-ref']);
 assert.deepEqual(scan('host ep-quiet-river-a1b2c3d4.us-east-2\nbranch br-calm-lake-123456\nhost ep-test-pooler.neon.tech'),['1:neon-ref','2:neon-ref']);
 assert.deepEqual(scan('NEON_PROJECT_ID=quiet-river-12345678\nbuild-log-20261212'),['1:neon-ref'],'project ids only in a Neon context');
});

test('IANA timezones other than UTC fail in code and SQL, not in docs or tests',()=>{
 const text="timezone: 'Europe/Berlin'\nconst re=/Europe\\/Berlin/\ntz='UTC' or 'Etc/UTC'";
 assert.deepEqual(scan(text,{path:'neon/migrations/009_x.sql'}),['1:timezone','2:timezone']);
 assert.deepEqual(scan(text,{path:'.github/workflows/sweep.yml'}),['1:timezone','2:timezone']);
 assert.deepEqual(scan(text,{path:'docs/setup.md'}),[]);
 assert.deepEqual(scan(text,{path:'scripts/x.test.mjs'}),[]);
 assert.deepEqual(scan(text),['1:timezone','2:timezone'],'strict mode without a path checks everything');
 assert.equal(isCodePath('neon/functions/src/x/index.ts'),true);assert.equal(isCodePath('apply/test/engine.test.mjs'),false);
});

test('an extra plain denylist comes from APPLYGO_PRIVATE_DENYLIST',()=>{
 const extra=envDenylist(' Riverbend Labs ,  , kestrel.example.net ');
 assert.equal(extra.length,2);
 assert.deepEqual(scan('worked at riverbend labs\nriverbend labsx\nhost kestrel.example.net',{extra}),['1:env-denylist','3:env-denylist']);
 assert.deepEqual(envDenylist(''),[]);assert.deepEqual(envDenylist(undefined),[]);
});

test('the ratchet fails on a rise or a new file and asks to lower the baseline on a drop',()=>{
 const files={'a.md':'quillfeather quillfeather','b.md':'quillfeather','c.md':'clean','public/x.md':'quillfeather','d.png':Buffer.from([0,1,2])};
 const {counts,findings,paths}=scanFiles(Object.keys(files),{read:p=>files[p],hashes,salt,extra:[]});
 assert.deepEqual(counts,{'a.md':{denylist:2},'b.md':{denylist:1}},'public/** and binary files are skipped');
 const base={'a.md':{denylist:3},'gone.md':{email:1}};
 const {failures,lower}=compare(counts,base,findings,paths);
 assert.deepEqual(failures,[{path:'b.md',rule:'denylist',count:1,allowed:0,lines:[1]}]);
 assert.deepEqual(lower,[{path:'a.md',rule:'denylist',count:2,allowed:3},{path:'gone.md',rule:'email',count:0,allowed:1}]);
 assert.deepEqual(compare(counts,{'a.md':{denylist:2},'b.md':{denylist:1}}).failures,[]);
 assert.deepEqual(compare({'a.md':{denylist:1,email:1}},{'a.md':{denylist:1}}).failures.map(f=>f.rule),['email'],'each rule has its own count');
});

test('a file name holding a denied word is a finding, keyed by hash in the baseline',()=>{
 const files={'db/001_quillfeather_default.sql':'select 1'};
 const {counts,paths}=scanFiles(Object.keys(files),{read:p=>files[p],hashes,salt,extra:[]});
 const key=baselineKey('db/001_quillfeather_default.sql',{hashes,salt,extra:[]});
 assert.match(key,/^sha256:[0-9a-f]{64}$/);
 assert.deepEqual(counts,{[key]:{'file-name':1}});assert.equal(paths[key],'db/001_quillfeather_default.sql');
 assert.equal(baselineKey('db/002_clean.sql',{hashes,salt,extra:[]}),'db/002_clean.sql');
});

test('the guard and its baseline are excluded, and the baseline holds counts only',()=>{
 for(const p of ['public/manifest.json','scripts/public/export.mjs','scripts/checks/check-private-data.mjs','scripts/checks/check-private-data.test.mjs',BASELINE_PATH])assert.ok(excluded(p),p);
 assert.ok(!excluded('scripts/checks/check-documentation.mjs'));
 const base=JSON.parse(readFileSync(BASELINE_PATH,'utf8'));
 for(const [key,rules] of Object.entries(base.files)){
  assert.match(key,/^(sha256:[0-9a-f]{64}|[\w./@ -]+)$/);
  for(const [rule,n] of Object.entries(rules)){assert.match(rule,/^[a-z-]+$/);assert.ok(Number.isInteger(n)&&n>0)}
 }
 assert.deepEqual(base.files,sortedCounts(base.files),'sorted for stable diffs');
});

test('this branch has no findings above its baseline',()=>{
 const {counts,findings,paths}=scanFiles(trackedFiles());
 const base=JSON.parse(readFileSync(BASELINE_PATH,'utf8')).files;
 assert.deepEqual(compare(counts,base,findings,paths).failures,[]);
});
