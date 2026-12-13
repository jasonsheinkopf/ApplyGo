import test from 'node:test';
import assert from 'node:assert/strict';
import {countryCode,normalizeCountryName,sourceCountryPolicy,sourceCountryVerdict,sourceCountryFingerprintText,emptySourceCountryReceipt,recordSourceCountryVerdict,sumSourceCountryReceipts,SOURCE_COUNTRY_GATE_VERSION,SOURCE_COUNTRY_REASON} from './source-country.mjs';

test('country names and ISO codes resolve to one alpha-2 code',()=>{
 for(const value of ['United States','united states','US','us','USA','U.S.A.','United States of America'])assert.equal(countryCode(value),'US',value);
 for(const value of ['United Kingdom','UK','GB','Great Britain','England'])assert.equal(countryCode(value),'GB',value);
 assert.equal(countryCode('Germany'),'DE','not the deprecated DD');
 assert.equal(countryCode('Vietnam'),'VN','not the deprecated VD');
 assert.equal(countryCode('Hong Kong'),'HK');assert.equal(countryCode('South Korea'),'KR');assert.equal(countryCode('Czech Republic'),'CZ');assert.equal(countryCode('Czechia'),'CZ');
 assert.equal(countryCode('Côte d’Ivoire'),'CI');assert.equal(countryCode('Myanmar'),'MM');
 for(const value of ['Global','Remote','EMEA','Atlantis','ZZ','EU','DD','',null,undefined,42,'x'.repeat(101)])assert.equal(countryCode(value),null,String(value));
 assert.equal(normalizeCountryName('  The Netherlands '),'netherlands');
});

test('policy: absent is null; unusable values turn the filter off with a reason',()=>{
 assert.equal(sourceCountryPolicy(undefined),null);assert.equal(sourceCountryPolicy({}),null);assert.equal(sourceCountryPolicy({country_include:null}),null);
 assert.deepEqual(sourceCountryPolicy({country_include:[]}),{active:false,version:SOURCE_COUNTRY_GATE_VERSION,reason:'empty_policy'});
 assert.equal(sourceCountryPolicy({country_include:'US'}).reason,'invalid_policy');
 assert.equal(sourceCountryPolicy({country_include:['US','Atlantis']}).reason,'unrecognized_country','one bad entry disables the whole filter');
 const p=sourceCountryPolicy({country_include:['United States','us','CA']});
 assert.equal(p.active,true);assert.deepEqual(p.codes,['CA','US']);
});

test('fingerprint depends on the source and the resolved codes only',()=>{
 const a=sourceCountryPolicy({country_include:['United States']}), b=sourceCountryPolicy({country_include:['US','USA']});
 assert.equal(sourceCountryFingerprintText(a,'s1'),sourceCountryFingerprintText(b,'s1'));
 assert.notEqual(sourceCountryFingerprintText(a,'s1'),sourceCountryFingerprintText(a,'s2'));
 assert.notEqual(sourceCountryFingerprintText(a,'s1'),sourceCountryFingerprintText(sourceCountryPolicy({country_include:['US','CA']}),'s1'));
});

test('verdict: reject only when every structured country is known and none is included',()=>{
 const p=sourceCountryPolicy({country_include:['US']});
 assert.deepEqual(sourceCountryVerdict({source_countries:['Australia']},p),{keep:false,codes:['AU']});
 assert.deepEqual(sourceCountryVerdict({source_countries:['Australia'],source_remote:true},p),{keep:false,codes:['AU']},'a remote role anchored to an excluded country');
 assert.deepEqual(sourceCountryVerdict({source_countries:['United Kingdom','United States']},p),{keep:true,reason:'country_included'},'any included location keeps a multi-location posting');
 assert.deepEqual(sourceCountryVerdict({source_countries:['Australia','Global']},p),{keep:true,reason:'country_unrecognized'});
 assert.deepEqual(sourceCountryVerdict({source_countries:[]},p),{keep:true,reason:'no_structured_country'});
 assert.deepEqual(sourceCountryVerdict({location:'Sydney, Australia'},p),{keep:true,reason:'no_structured_country'},'free-text location is never evidence');
});

test('receipts: per-source block, inactive reasons, slice sums',()=>{
 const p=sourceCountryPolicy({country_include:['US']});
 assert.deepEqual(emptySourceCountryReceipt(p,'greenhouse'),{version:SOURCE_COUNTRY_GATE_VERSION,active:false,reason:'adapter_has_no_structured_country'});
 assert.deepEqual(emptySourceCountryReceipt(sourceCountryPolicy({country_include:[]}),'ashby'),{version:SOURCE_COUNTRY_GATE_VERSION,active:false,reason:'empty_policy'});
 const a=emptySourceCountryReceipt(p,'ashby'), b=emptySourceCountryReceipt(p,'ashby');
 recordSourceCountryVerdict(a,{keep:false,codes:['AU']});recordSourceCountryVerdict(a,{keep:true,reason:'country_included'});recordSourceCountryVerdict(b,{keep:true,reason:'no_structured_country'});
 a.enforced=1;b.enforced=0;
 assert.equal(sumSourceCountryReceipts([a,b]).enforced,1);
 delete a.enforced;delete b.enforced;
 assert.deepEqual(sumSourceCountryReceipts([a,b,undefined]),{version:SOURCE_COUNTRY_GATE_VERSION,active:true,country_include:['US'],evaluated:3,rejected:1,kept:{country_included:1,no_structured_country:1,country_unrecognized:0}});
 assert.equal(SOURCE_COUNTRY_REASON,'source_country_not_included_v1');
 assert.match(SOURCE_COUNTRY_REASON,/^[a-z][a-z0-9_]*_v[0-9]+$/,'fits the ledger reason_code check');
});
