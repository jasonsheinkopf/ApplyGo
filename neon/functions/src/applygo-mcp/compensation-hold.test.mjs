import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compensationOnlyHold,compensationHolds} from './compensation-hold.mjs';

// Missing or unverifiable pay is never a hold; a stated maximum below the floor still rejects.
test('a hold whose only reason is unverifiable pay is refused',()=>{
 for(const reason of [
  'Exceptional work-shape match. However, this rescue candidate has no authoritative numeric compensation in the posting, so the compensation hard gate cannot be verified and it cannot be promoted yet.',
  'Strong adjacency; current hard compensation verification cannot pass, so do not recommend yet.',
  'Salary is not stated on the official page.',
  'Compensation undisclosed.',
  'Salary is not stated, so it cannot be checked against or outside the posted range.',
  'Numeric compensation is not exposed on the official page, so it is not promoted under the compensation verification policy.'
 ])assert.equal(compensationOnlyHold(reason),true,reason);
});
test('a stated range below the floor, or a reason naming another gate, is accepted',()=>{
 for(const reason of [
  'Authoritative salary maximum 110000 is below canonical floor 125000.',
  'Posting requires 6+ years of experience; salary not stated.',
  'Senior title with no stated minimum; compensation undisclosed.',
  'Fit 74: secondary lane; no salary posted.',
  'Relocation to New York required; pay range not disclosed.',
  'Outside the target area; salary not stated.',
  'Located outside Colorado; compensation undisclosed.',
  'Official posting is closed; compensation unknown.',
  'Light screen: not an AI/software role.'
 ])assert.equal(compensationOnlyHold(reason),false,reason);
});
test('only non-recommended reviews are checked, and their indexes are reported',()=>{
 const reviews=[{jobId:'a',outcome:'recommended',reason:'Salary is not stated.'},{jobId:'b',outcome:'deferred',reason:'Salary is not stated.'},
  {jobId:'c',outcome:'rejected',reason:'Requires 8+ years.'},{jobId:'d',outcome:'rejected',reason:'Compensation cannot be verified.'}];
 assert.deepEqual(compensationHolds(reviews).map(x=>[x.r.jobId,x.i]),[['b',1],['d',3]]);
});
test('review_candidates_batch refuses pay-only holds by name before any write',()=>{
 const src=readFileSync(new URL('./service.ts',import.meta.url),'utf8');
 const at=src.indexOf("compensation_hold_not_allowed"),write=src.indexOf('update career.job_posting\n    set status=${targetStatus}');
 assert.ok(at>0&&write>at,'the refusal runs before the first job update');
 assert.match(src,/import \{compensationHolds\} from '\.\/compensation-hold\.mjs';/);
});
