import test from 'node:test';
import assert from 'node:assert/strict';
import {listingPrefilterPolicy,listingVerdict,emptyListingPrefilterReceipt,recordListingVerdict,sumListingPrefilterReceipts,enforcedListingReason,listingEnforcementFingerprintText,LISTING_PREFILTER_VERSION} from './listing-prefilter.mjs';

const config={mode:'report',title_include:['engineer','\\bai\\b','developer relations'],title_exclude:['\\bintern\\b','technician'],location_include:['california','\\bca\\b','remote','^\\W*(united states|usa?)\\W*$']};

test('no config, mode off: no policy at all',()=>{
 assert.equal(listingPrefilterPolicy(undefined),null);
 assert.equal(listingPrefilterPolicy(null),null);
 assert.equal(listingPrefilterPolicy({mode:'off',title_include:['x']}),null);
});

test('present but unusable configs are inactive with a reason, never a partial rule',()=>{
 assert.deepEqual(listingPrefilterPolicy([]),{active:false,version:LISTING_PREFILTER_VERSION,reason:'invalid_policy'});
 assert.equal(listingPrefilterPolicy({mode:'shadow',title_include:['x']}).reason,'unsupported_mode');
 assert.equal(listingPrefilterPolicy({mode:'report',title_include:'engineer'}).reason,'invalid_policy');
 assert.equal(listingPrefilterPolicy({mode:'report',title_include:['']}).reason,'invalid_policy');
 assert.equal(listingPrefilterPolicy({mode:'report',title_include:['(']}).reason,'invalid_pattern');
 assert.equal(listingPrefilterPolicy({mode:'report'}).reason,'empty_policy');
 assert.equal(listingPrefilterPolicy({mode:'report',title_include:Array(201).fill('x')}).reason,'invalid_policy');
});

test('verdicts: title include, title exclude, location include, case-insensitive',()=>{
 const p=listingPrefilterPolicy(config);
 assert.equal(p.active,true);
 assert.deepEqual(listingVerdict({title:'Forward Deployed Engineer',location:'San Francisco, CA'},p),{keep:true});
 assert.deepEqual(listingVerdict({title:'Applied AI Specialist',location:'Remote - US'},p),{keep:true});
 assert.deepEqual(listingVerdict({title:'Account Executive',location:'Remote'},p),{keep:false,reason:'title_not_included'});
 assert.deepEqual(listingVerdict({title:'Software Engineer Intern',location:'California'},p),{keep:false,reason:'title_excluded'});
 assert.deepEqual(listingVerdict({title:'AI Engineer',location:'Austin, Texas'},p),{keep:false,reason:'location_not_included'});
 assert.deepEqual(listingVerdict({title:'AI Engineer',location:'United States'},p),{keep:true});
 assert.deepEqual(listingVerdict({title:'AI ENGINEER',location:'SUNNYVALE, CALIFORNIA'},p),{keep:true});
});

test('title_keep protects hybrid titles from broad title words but never from location',()=>{
 const hybrid={mode:'report',title_include:['engineer','\\bai\\b'],title_exclude:['mechanical','manufacturing','technician'],location_include:['california','\\bca\\b','remote'],
  title_keep:['\\b(ai|ml|machine learning)\\b.*\\b(engineer|architect)\\b|\\b(engineer|architect)\\b.*\\b(ai|ml|machine learning)\\b','digital transformation']};
 const without=listingPrefilterPolicy({...hybrid,title_keep:undefined});
 const p=listingPrefilterPolicy(hybrid);
 assert.equal(p.active,true);
 for(const title of ['Manufacturing AI Engineer','Mechanical Engineer, AI/ML','Applied ML Engineer - Manufacturing']){
  assert.deepEqual(listingVerdict({title,location:'Fresno, CA'},without),{keep:false,reason:'title_excluded'},title);
  assert.deepEqual(listingVerdict({title,location:'Fresno, CA'},p),{keep:true},title);
 }
 // A keep pattern can admit a title the include list misses.
 assert.deepEqual(listingVerdict({title:'Digital Transformation Lead',location:'Remote'},without),{keep:false,reason:'title_not_included'});
 assert.deepEqual(listingVerdict({title:'Digital Transformation Lead',location:'Remote'},p),{keep:true});
 // Ordinary excluded titles stay excluded, and location still rejects a kept title.
 assert.deepEqual(listingVerdict({title:'Manufacturing Engineer',location:'Fresno, CA'},p),{keep:false,reason:'title_excluded'});
 assert.deepEqual(listingVerdict({title:'Mechanical Technician',location:'Fresno, CA'},p),{keep:false,reason:'title_not_included'});
 assert.deepEqual(listingVerdict({title:'Manufacturing AI Engineer',location:'Detroit, MI'},p),{keep:false,reason:'location_not_included'});
 // A blank title is never kept.
 assert.deepEqual(listingVerdict({title:'',location:'Remote'},listingPrefilterPolicy({...hybrid,title_keep:['.*']})),{keep:false,reason:'title_not_included'});
});

test('title_keep is validated like the other lists and cannot form a policy alone',()=>{
 assert.equal(listingPrefilterPolicy({mode:'report',title_exclude:['x'],title_keep:'ai'}).reason,'invalid_policy');
 assert.equal(listingPrefilterPolicy({mode:'report',title_exclude:['x'],title_keep:['(']}).reason,'invalid_pattern');
 assert.equal(listingPrefilterPolicy({mode:'report',title_keep:['ai']}).reason,'empty_policy');
});

test('missing evidence never rejects except a title that cannot meet an include list',()=>{
 const p=listingPrefilterPolicy(config);
 assert.deepEqual(listingVerdict({title:'AI Engineer',location:null},p),{keep:true});
 assert.deepEqual(listingVerdict({title:'AI Engineer',location:'  '},p),{keep:true});
 assert.deepEqual(listingVerdict({title:null,location:'Remote'},p),{keep:false,reason:'title_not_included'});
 const locationOnly=listingPrefilterPolicy({mode:'report',location_include:['remote']});
 assert.deepEqual(listingVerdict({title:null,location:null},locationOnly),{keep:true});
 assert.deepEqual(listingVerdict({title:'Anything',location:'Remote'},locationOnly),{keep:true});
});

test('receipts count evaluated and would-reject by reason, and sum across slices',()=>{
 const p=listingPrefilterPolicy(config);
 const a=emptyListingPrefilterReceipt(p), b=emptyListingPrefilterReceipt(p);
 for(const job of [{title:'AI Engineer',location:'Remote'},{title:'Recruiter',location:'Remote'},{title:'AI Engineer',location:'Boston, MA'}])recordListingVerdict(a,listingVerdict(job,p));
 recordListingVerdict(b,listingVerdict({title:'Nurse',location:'Remote'},p));
 assert.deepEqual(a,{version:LISTING_PREFILTER_VERSION,mode:'report',evaluated:3,would_reject:2,by_reason:{title_not_included:1,location_not_included:1}});
 assert.deepEqual(sumListingPrefilterReceipts([a,b,undefined]),{version:LISTING_PREFILTER_VERSION,mode:'report',evaluated:4,would_reject:3,by_reason:{title_not_included:2,location_not_included:1}});
 const off=emptyListingPrefilterReceipt(listingPrefilterPolicy({mode:'shadow'}));
 assert.deepEqual(off,{version:LISTING_PREFILTER_VERSION,mode:'off',reason:'unsupported_mode'});
 assert.deepEqual(sumListingPrefilterReceipts([off]),off);
 assert.equal(sumListingPrefilterReceipts([undefined]),null);
});

test('enforce mode: only title verdicts are enforced, with versioned ledger reason codes',()=>{
 const p=listingPrefilterPolicy({...config,mode:'enforce'});
 assert.equal(p.active,true);assert.equal(p.mode,'enforce');
 const reason=job=>enforcedListingReason(listingVerdict(job,p),p);
 assert.equal(reason({title:'Account Executive',location:'Remote'}),'listing_title_not_included_v1');
 assert.equal(reason({title:'Software Engineer Intern',location:'California'}),'listing_title_excluded_v1');
 assert.equal(reason({title:'AI Engineer',location:'Austin, Texas'}),null,'location is never enforced');
 assert.equal(reason({title:'AI Engineer',location:'Remote'}),null);
 // Report mode never enforces anything.
 const report=listingPrefilterPolicy(config);
 assert.equal(enforcedListingReason(listingVerdict({title:'Account Executive'},report),report),null);
 assert.equal(enforcedListingReason({keep:false,reason:'title_excluded'},null),null);
});

test('enforcement fingerprint covers mode and title lists, not location',()=>{
 const p=c=>listingEnforcementFingerprintText(listingPrefilterPolicy(c));
 const base={...config,mode:'enforce'};
 assert.equal(p(base),p({...base,location_include:['texas']}),'a location edit does not change enforcement');
 assert.notEqual(p(base),p({...base,title_exclude:['\\bintern\\b']}));
 assert.notEqual(p(base),p({...base,title_keep:['\\bai\\b']}));
 assert.notEqual(p(base),p(config),'mode is part of the fingerprint');
});

test('enforce receipts count enforced rejections and sum them across slices',()=>{
 const p=listingPrefilterPolicy({...config,mode:'enforce'});
 const a=emptyListingPrefilterReceipt(p),b=emptyListingPrefilterReceipt(p);
 assert.deepEqual(a,{version:LISTING_PREFILTER_VERSION,mode:'enforce',evaluated:0,would_reject:0,by_reason:{},enforced:0});
 recordListingVerdict(a,{keep:false,reason:'title_excluded'},true);
 recordListingVerdict(a,{keep:false,reason:'location_not_included'});
 recordListingVerdict(b,{keep:true});
 assert.deepEqual(sumListingPrefilterReceipts([a,b]),{version:LISTING_PREFILTER_VERSION,mode:'enforce',evaluated:3,would_reject:2,by_reason:{title_excluded:1,location_not_included:1},enforced:1});
});
