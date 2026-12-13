import test from 'node:test';
import assert from 'node:assert/strict';
import {leafFacetGroups, selectLocationFacets, workdayCxsUrl, planWorkdayFacets, locationMatcher, termsFromGeography, namedStates} from './workday-facets.mjs';

// Facet shapes copied from public Workday boards; places are neutral, IDs and counts are synthetic.
const nested = [
  {facetParameter: 'jobFamilyGroup', values: [{descriptor: 'Engineering', id: 'f1', count: 40}]},
  {facetParameter: 'locationMainGroup', values: [{facetParameter: 'locations', values: [
    {descriptor: 'US-CO-DENVER-D01 ~ 100 Main St', id: 'l1', count: 30},
    {descriptor: 'US-CO-REMOTE', id: 'l2', count: 3},
    {descriptor: 'US-AZ-TUCSON-805 ~ 1 Desert Rd', id: 'l3', count: 117},
    {descriptor: 'US-AZ-REMOTE', id: 'l4', count: 14},
    {descriptor: 'DE-BY-MUNICH ~ Hauptstrasse 1', id: 'l5', count: 18},
    {descriptor: 'Remote - Mexico', id: 'l6', count: 2},
    {descriptor: 'United States - Remote', id: 'l7', count: 16},
    {descriptor: 'Boulder, Colorado, United States of America', id: 'l8', count: 15},
    {descriptor: 'Remote, Northern Mariana Islands, USA', id: 'l9', count: 5},
    {descriptor: 'Aurora, Colorado, Canada', id: 'l10', count: 18},
    {descriptor: 'Glendale-Kentucky-United States of America', id: 'l12', count: 5},
    {descriptor: 'AU Sydney Bella Vista', id: 'l13', count: 4},
    {descriptor: 'DENVER', id: 'l14', count: 111},
    {descriptor: 'Remote, Colorado, United States of America', id: 'l16', count: 9},
  ]}]},
];
// A fictional person whose geography names one state and remote work.
const alex = termsFromGeography({allowed: ['Colorado', 'remote within the US'], excluded: ['Arizona']});

test('finds leaf facet groups nested under locationMainGroup', () => {
  assert.deepEqual(leafFacetGroups(nested).map(g => g.facetParameter), ['jobFamilyGroup', 'locations']);
});

test('terms come from the person\'s geography: places, codes and metros, never excluded places', () => {
  assert.ok(alex.terms.includes('colorado') && alex.terms.includes('co') && alex.terms.includes('denver'));
  assert.ok(!alex.terms.includes('arizona'));
  assert.equal(alex.remote, true);
  assert.deepEqual(termsFromGeography(null), {terms: [], remote: false});
  assert.deepEqual(namedStates('Glendale-Kentucky-United States of America'), ['kentucky']);
});

test('the geography keeps its places and US-wide remote, drops other states, territories and other countries', () => {
  const picked = selectLocationFacets(nested, locationMatcher(alex));
  assert.equal(picked.facet_param, 'locations');
  assert.deepEqual(picked.values.map(v => v.id), ['l1', 'l2', 'l7', 'l8', 'l14', 'l16']);
  assert.deepEqual(picked.applied_facets, {locations: ['l1', 'l2', 'l7', 'l8', 'l14', 'l16']});
  const noRemote = selectLocationFacets(nested, locationMatcher({...alex, remote: false}));
  assert.deepEqual(noRemote.values.map(v => v.id), ['l1', 'l2', 'l8', 'l14', 'l16']);
});

test('explicit terms work the same way, and a foreign country-region code never matches a state code', () => {
  const de = selectLocationFacets(nested, locationMatcher({terms: ['de', 'delaware']}));
  assert.equal(de, null, 'DE-BY-MUNICH is not Delaware');
  const az = selectLocationFacets(nested, locationMatcher({terms: ['az', 'arizona', 'tucson'], remote: true}));
  assert.deepEqual(az.values.map(v => v.id), ['l3', 'l4', 'l7']);
});

test('falls back to a state facet', () => {
  const stateOnly = [{facetParameter: 'Location_Region_State_Province', values: [
    {descriptor: 'Colorado', id: 's1', count: 111}, {descriptor: 'Ontario', id: 's2', count: 7}, {descriptor: 'Texas', id: 's3', count: 90}]}];
  assert.deepEqual(selectLocationFacets(stateOnly, locationMatcher(alex)).applied_facets, {Location_Region_State_Province: ['s1']});
});

test('returns null when no location value matches, and needs terms', () => {
  const match = locationMatcher(alex);
  assert.equal(selectLocationFacets([{facetParameter: 'locations', values: [{descriptor: 'Munich, Germany', id: 'x', count: 3}]}], match), null);
  assert.equal(selectLocationFacets([], match), null);
  assert.throws(() => locationMatcher({terms: []}), /location_terms_required/);
  assert.throws(() => selectLocationFacets(nested, 'some-preset'), /location matcher required/);
});

test('workdayCxsUrl accepts only <tenant>.<wdN>/<site>', () => {
  assert.equal(workdayCxsUrl('acme.wd5/AcmeCareers'), 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/AcmeCareers/jobs');
  for (const bad of ['acme/AcmeCareers', 'Northrop_Grumman_External_Site', 'acme.wd5', 'acme.wd5/../x', '']) assert.throws(() => workdayCxsUrl(bad), /tenant_key/);
});

test('planWorkdayFacets posts the chosen facets back and reports both totals', async () => {
  const calls = [];
  const transport = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({url, facets: body.appliedFacets});
    const faceted = Object.keys(body.appliedFacets).length > 0;
    return {ok: true, json: async () => ({total: faceted ? 220 : 4900, facets: nested, jobPostings: []})};
  };
  const plan = await planWorkdayFacets('acme.wd5/AcmeCareers', {...alex, transport});
  assert.equal(plan.total_unfaceted, 4900);
  assert.equal(plan.total_faceted, 220);
  assert.equal(plan.under_cap, true);
  assert.deepEqual(plan.query_defaults, {applied_facets: {locations: ['l1', 'l2', 'l7', 'l8', 'l14', 'l16']}});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].facets, {});
  const failing = async () => ({ok: false, status: 422});
  await assert.rejects(planWorkdayFacets('acme.wd5/Wrong', {...alex, transport: failing}), /workday_http_422/);
  await assert.rejects(planWorkdayFacets('acme.wd5/AcmeCareers', {terms: [], transport}), /location_terms_required/);
});
