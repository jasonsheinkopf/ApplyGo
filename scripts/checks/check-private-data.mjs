#!/usr/bin/env node
// Personal-data guard: fails when a tracked file gains personal or installation-specific data.
//
//   node scripts/checks/check-private-data.mjs                    check every tracked file against the baseline
//   node scripts/checks/check-private-data.mjs --update-baseline  rewrite scripts/checks/private-data-baseline.json
//
// The guard never names the values it looks for, and it prints only path, line and rule id, never the
// matched text (Actions logs on a public fork are public). It combines:
//   structural rules  email addresses that are not placeholders, numeric GitHub repository/owner IDs,
//                     *.vercel.app hosts that are not placeholders, Supabase and Neon project refs, and
//                     IANA timezones other than UTC in code and SQL;
//   denylist          words and two-word phrases stored only as salted SHA-256 hashes (lowercased);
//   env-denylist      extra plain entries from APPLYGO_PRIVATE_DENYLIST (comma-separated), for a CI secret.
//
// Ratchet: scripts/checks/private-data-baseline.json holds, per file, the number of findings per rule (counts
// only). A file fails when a rule's count rises above its baseline, or when a file without a baseline
// entry has findings. When counts drop, the guard asks for the baseline to be lowered.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const BASELINE_PATH='scripts/checks/private-data-baseline.json';
export const EXCLUDE=[/^public\//,/^scripts\/public\//,/^scripts\/checks\/check-private-data(\.test)?\.mjs$/,/^scripts\/checks\/private-data-baseline\.json$/];

// Salted SHA-256 of each lowercased denylist word or two-word phrase ("word word"): sha256(SALT+"\n"+token).
// To add one: node -e "const c=require('crypto');console.log(c.createHash('sha256').update(SALT+'\n'+'token').digest('hex'))"
export const SALT='applygo-private-data:10ae60a15a1da25dbfe56d87729e4990';
export const DENYLIST_HASHES=new Set([
  'd787ec55c55e8c8249f5f708fa2004c15809291d8398227b093fc0c8398d3fdb',
  'c60ecd227773691d8aba9195e586b588343a5b9fd0dee9a53656657b9be9113e',
  '8d6c4118616e898ee6143545e5fea17b219164f6711336c5425e117fb974d192',
  '79a3801806bd84a3cdd72e1f21d43e40537737803dc8c581f1da9f49fde50a76',
  'd92dae01f3bc9647bb50bd8cedb300b4d1c5a071bf08cf98f71718ca3b85c2f9',
  'b009a11e38c1dc38595aa4c01ca619e93e65814487112b27337e812c0965eade',
  'e94cb136618315c6ac14b42e07dff1692af901e7de37d0cb6c3221ee220b0406',
  'b8dec45dfd1fb4fae79bfdc1aae4c195681b53d57abc199f6ad6af1e125d8378',
  '62dedb17ec2f8a0571f37d66d1c627e921b537b10e96dc7008b0e111120d7206',
  '3039d47ed60a939006bbdb29b3f67e6a4e35b9798f54b71c56a21bf7dde905a9',
  '6ee8f85177631a8aad83cf24f423c296a0cc08b02260434c029fd4e9bf4c78b4',
  'f10cad9e3f49496d4adca464fe50f340e2cfd5474d0d0223c7fbe7481fe76ab8',
  '1c23582ddc4ab3c3472e704a7b66335f1ab1a5f9e1a6c0df710be58ecf3bc07c',
]);
export const hashToken=(token,salt=SALT)=>createHash('sha256').update(salt+'\n'+String(token).toLowerCase()).digest('hex');

// Code and SQL, where a fixed timezone is an installation value. Tests and fixtures may use any zone.
const CODE_EXT=/\.(mjs|cjs|js|jsx|ts|tsx|py|sql|sh|ya?ml|toml|json|html)$/i;
const TEST_PATH=/(^|\/)(test|tests|__tests__|test-fixtures|fixtures|validation)\/|\.test\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)scripts\/verify\/[^/]*\.mjs$/;
export const isCodePath=path=>CODE_EXT.test(path)&&!TEST_PATH.test(path);

const EMAIL=/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const PLACEHOLDER_LOCAL=/^(no-?reply|do-?not-?reply|git)$/i;
const PLACEHOLDER_TLD=new Set(['test','invalid','example','localhost','local']);
// Automated senders, not people: job-board one-time-code senders.
const SYSTEM_SENDER_DOMAINS=['otp.workday.com','greenhouse-mail.io','noreply.github.com'];
function placeholderEmail(address,before){
  if(/:\/\/\S*$/.test(before))return true; // user@host in a URL (database or service URL)
  const [local,domain]=address.toLowerCase().split('@'),labels=domain.split('.');
  if(PLACEHOLDER_LOCAL.test(local))return true;
  if(PLACEHOLDER_TLD.has(labels.at(-1))||labels.some(l=>l.startsWith('example')))return true;
  return SYSTEM_SENDER_DOMAINS.some(d=>domain===d||domain.endsWith('.'+d));
}
const GITHUB_ID=/(?:repository|repo|owner|actor)[_ -]?id\b[^A-Za-z0-9\n]{0,12}(\d{6,})/gi;
// Made-up example IDs such as 100000001: one digit, a run of zeros, one or two digits.
const placeholderId=(v)=>/^[1-9]0{4,}\d{1,2}$/.test(v);
const VERCEL=/\b([a-z0-9-]+)\.vercel\.app\b/gi;
const placeholderVercel=sub=>/^(your-|my-)|example|placeholder/i.test(sub);
const SUPABASE_REF=/\b[a-z]{20}\.supabase\.(?:co|in)\b|project[_-]?ref\b[^a-z0-9\n]{0,6}[a-z]{20}\b/gi;
const NEON_ENDPOINT=/\b(?:ep|br)-[a-z]+-[a-z]+-[a-z0-9]{6,}\b/g;
const NEON_PROJECT=/\b[a-z]+-[a-z]+-\d{8}\b/g;
const TIMEZONE=/\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\\?\/[A-Z][A-Za-z_+-]+/g;
// The author credit line ("Built by [Name](https://github.com/handle)") is kept on purpose.
const AUTHOR_CREDIT=/Built by \[[^\]\n]+\]\(https:\/\/github\.com\/[A-Za-z0-9-]+\)/g;

export function envDenylist(value=process.env.APPLYGO_PRIVATE_DENYLIST){
  return String(value??'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean)
    .map(s=>new RegExp(`(?<![a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?![a-z0-9])`,'g'));
}

// Findings for one file's text: [{rule,line}]. Without a path every rule applies (strict mode, for tests
// that check a generated text holds no personal data).
export function scanText(text,{path=null,hashes=DENYLIST_HASHES,salt=SALT,extra=envDenylist()}={}){
  const findings=[],code=path==null||isCodePath(path),cache=new Map();
  const denied=token=>{let hit=cache.get(token);if(hit===undefined){hit=hashes.has(hashToken(token,salt));cache.set(token,hit)}return hit};
  String(text).split('\n').forEach((line,i)=>{
    const add=rule=>findings.push({rule,line:i+1});
    for(const m of line.matchAll(EMAIL))if(!placeholderEmail(m[0],line.slice(0,m.index)))add('email');
    for(const m of line.matchAll(GITHUB_ID))if(!placeholderId(m[1]))add('github-id');
    for(const m of line.matchAll(VERCEL))if(!placeholderVercel(m[1]))add('vercel-host');
    for(const _ of line.matchAll(SUPABASE_REF))add('supabase-ref');
    for(const m of line.matchAll(NEON_ENDPOINT))if(!/example|test|fixture/.test(m[0]))add('neon-ref');
    if(/neon|project[_-]?id/i.test(line))for(const _ of line.matchAll(NEON_PROJECT))add('neon-ref');
    if(code)for(const _ of line.matchAll(TIMEZONE))add('timezone');
    const words=line.replace(AUTHOR_CREDIT,' ').toLowerCase().match(/[a-z0-9]+/g)||[];
    words.forEach((w,j)=>{if(denied(w))add('denylist');if(j+1<words.length&&denied(w+' '+words[j+1]))add('denylist')});
    const lower=line.toLowerCase();
    for(const re of extra)for(const _ of lower.matchAll(re))add('env-denylist');
  });
  return findings;
}

export const excluded=path=>EXCLUDE.some(re=>re.test(path));
export function trackedFiles(cwd=process.cwd()){
  return execFileSync('git',['ls-files','-z'],{cwd,encoding:'utf8',maxBuffer:64<<20}).split('\0').filter(Boolean);
}

// A path that itself holds a denied word is a finding (rule file-name, line 0), and the baseline stores it
// as a hash so the baseline file never repeats the word.
const nameHits=(path,opts)=>scanText(path.replace(/[/._-]+/g,' '),{...opts,path:'name.md'}).filter(f=>/denylist/.test(f.rule)).length;
export const baselineKey=(path,opts={})=>nameHits(path,opts)?'sha256:'+hashToken(path,opts.salt):path;

// {key: {rule: count}} plus each finding, for every tracked text file that is not excluded. key is the
// path, or its baselineKey hash when the path itself is a finding.
export function scanFiles(paths,{read=p=>readFileSync(p),...opts}={}){
  const counts={},findings={},keyPaths={};
  for(const path of paths){
    if(excluded(path))continue;
    let buf;try{buf=read(path)}catch{continue} // deleted in the working tree
    if(typeof buf!=='string'){if(buf.includes(0))continue;buf=buf.toString('utf8')}
    const found=scanText(buf,{path,...opts});
    for(let n=nameHits(path,opts);n>0;n--)found.push({rule:'file-name',line:0});
    if(!found.length)continue;
    const key=baselineKey(path,opts);
    findings[key]=found;counts[key]={};keyPaths[key]=path;
    for(const f of found)counts[key][f.rule]=(counts[key][f.rule]||0)+1;
  }
  return {counts,findings,paths:keyPaths};
}

// Compare current counts with the baseline: {failures:[{path,rule,count,allowed,lines}], lower:[...]}.
export function compare(counts,baseline,findings={},paths={}){
  const failures=[],lower=[];
  for(const [path,rules] of Object.entries(counts))for(const [rule,count] of Object.entries(rules)){
    const allowed=baseline[path]?.[rule]??0;
    if(count>allowed)failures.push({path:paths[path]??path,rule,count,allowed,lines:(findings[path]||[]).filter(f=>f.rule===rule).map(f=>f.line)});
    else if(count<allowed)lower.push({path:paths[path]??path,rule,count,allowed});
  }
  for(const [path,rules] of Object.entries(baseline))for(const [rule,allowed] of Object.entries(rules))
    if(allowed>0&&!counts[path]?.[rule])lower.push({path,rule,count:0,allowed});
  return {failures,lower};
}

export function sortedCounts(counts){
  return Object.fromEntries(Object.keys(counts).sort().map(p=>[p,Object.fromEntries(Object.keys(counts[p]).sort().map(r=>[r,counts[p][r]]))]));
}

function main(argv){
  const {counts,findings,paths}=scanFiles(trackedFiles());
  if(argv.includes('--update-baseline')){
    const out={_comment:'Known personal-data findings still on this branch, per file and rule (counts only). The guard fails when a count rises; lower it with node scripts/checks/check-private-data.mjs --update-baseline.',files:sortedCounts(counts)};
    writeFileSync(BASELINE_PATH,JSON.stringify(out,null,2)+'\n');
    const total=Object.values(counts).reduce((n,r)=>n+Object.values(r).reduce((a,b)=>a+b,0),0);
    console.log(`Wrote ${BASELINE_PATH}: ${Object.keys(counts).length} files, ${total} findings.`);
    return 0;
  }
  const baseline=existsSync(BASELINE_PATH)?JSON.parse(readFileSync(BASELINE_PATH,'utf8')).files||{}:{};
  const {failures,lower}=compare(counts,baseline,findings,paths);
  for(const f of failures)console.error(`${f.path}: ${f.count} ${f.rule} finding(s), baseline allows ${f.allowed} (lines ${f.lines.join(', ')})`);
  if(lower.length){
    console.log(`Personal-data findings dropped in ${lower.length} place(s); lower the baseline: node scripts/checks/check-private-data.mjs --update-baseline`);
    for(const l of lower)console.log(`  ${l.path}: ${l.rule} ${l.allowed} -> ${l.count}`);
  }
  if(failures.length){
    console.error(`\nPersonal-data guard failed: replace personal or installation values with placeholders (alex, blair, example.com, your-github-owner, your-dashboard.vercel.app, <your-project-ref>, UTC). The values themselves are never printed. See ${fileURLToPath(import.meta.url).split('/').slice(-2).join('/')}.`);
    return 1;
  }
  console.log('Personal-data guard passed.');
  return 0;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])process.exitCode=main(process.argv.slice(2));
