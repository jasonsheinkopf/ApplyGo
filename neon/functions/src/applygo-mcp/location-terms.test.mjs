import test from 'node:test';
import assert from 'node:assert/strict';
import {locationTerms,mentionsLocation,namesPlace} from './location-terms.mjs';

test('terms come from every string in the geography, in any shape',()=>{
 assert.deepEqual(locationTerms({allowed:['Seattle'],preferred:['Boston'],regions:{east:['Philadelphia'],note:'Denver'}}),['seattle','boston','philadelphia','denver']);
 assert.deepEqual(locationTerms(['Lisbon','Porto']),['lisbon','porto']);
 assert.deepEqual(locationTerms('Lisbon'),['lisbon']);
 for(const none of [null,undefined,{},[],'',42,true,{allowed:[]}])assert.deepEqual(locationTerms(none),[]);
});

test('work-mode and country-wide words are not places',()=>{
 for(const g of ['Remote (US)','US remote','Remote within the United States','Hybrid, 3 days a week','Anywhere','Nationwide','On-site','USA only'])assert.deepEqual(locationTerms({allowed:[g]}),[],g);
 assert.deepEqual(locationTerms({allowed:['Denver metro area','Greater Boston','Seattle / Portland']}),['denver','boston','seattle','portland']);
 assert.deepEqual(locationTerms({allowed:['London, UK','Berlin or Munich']}),['london','uk','berlin','munich']);
});

test('places to avoid are not terms: negated clauses and exclusion keys',()=>{
 assert.deepEqual(locationTerms({allowed:['US remote from Colorado only, not New York'],excluded:['Texas'],not_allowed:['Ohio']}).filter(t=>t.length>2).slice(0,2),['colorado','denver']);
 const t=locationTerms({allowed:['Lisbon; no relocation outside Porto'],avoid:['Madrid']});
 assert.deepEqual(t,['lisbon']);
});

test('a state brings its postal code and large metros; a metro does not bring its state',()=>{
 const tx=locationTerms({allowed:['Texas']});
 for(const t of ['texas','tx','austin','dallas','houston'])assert.ok(tx.includes(t),t);
 assert.deepEqual(locationTerms({allowed:['TX']}).slice(0,3),['tx','texas','austin']);
 assert.deepEqual(locationTerms({allowed:['Austin']}),['austin']);
 const ny=locationTerms({preferred:['New York City, NY']});
 assert.ok(ny.includes('new york')&&ny.includes('brooklyn'));
 assert.ok(!locationTerms({preferred:['LA']}).includes('louisiana'),'"LA" is a metro short form, not a state code');
});

test('matching is whole words; two-letter terms match only in capitals',()=>{
 const co=locationTerms({allowed:['Colorado']});
 assert.ok(mentionsLocation('Denver, CO',co));assert.ok(mentionsLocation('COLORADO pay range:',co));
 assert.ok(!mentionsLocation('Join our co-op program',co),'a lowercase "co" is not Colorado');
 assert.ok(!mentionsLocation('Coloradoan',co));
 assert.ok(!mentionsLocation('Austin, TX',co));
 assert.ok(!mentionsLocation('Denver, CO',[]));assert.ok(!mentionsLocation('',co));assert.ok(!mentionsLocation('Denver',null));
});

test('a place is a "City, Region" location or a known place name',()=>{
 for(const l of ['Austin, TX','Porto, Portugal','Seattle','New York','Boston'])assert.ok(namesPlace(l),l);
 for(const l of ['','Multiple Locations','United States','Hybrid','Remote','Flexible'])assert.ok(!namesPlace(l),l);
});
