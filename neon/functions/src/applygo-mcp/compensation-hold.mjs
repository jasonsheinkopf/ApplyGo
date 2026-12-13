// Missing pay is never a gate (playbooks/search/funnel-stage-integrity.md). Only a stated range whose maximum is below
// the person's floor fails the compensation gate; a posting with no stated or no verifiable pay passes it.
// review_candidates_batch refuses a non-recommended review whose only stated reason is that pay could not be
// verified, so a reviewer cannot hold a job back for it. A reason that also names another gate is accepted.

// The reason says pay is missing, undisclosed or cannot be verified.
const UNVERIFIED_PAY = new RegExp([
  String.raw`\b(compensation|salary|pay)\b[^.;]{0,80}\b(cannot|can't|could not|couldn't|not)\b[^.;]{0,24}\b(verif|confirm|pass)`,
  String.raw`\b(no|without|missing|lacks?|lacking)\b[^.;]{0,30}\b(compensation|salary|pay)\b`,
  String.raw`\b(compensation|salary|pay)( range)?( is| was)? (not (stated|posted|disclosed|exposed|listed|shown|published)|undisclosed|unverifiable|unverified|unknown|missing)`,
  String.raw`\bcompensation (hard )?(gate|verification)\b`
].join('|'), 'i');

// Another gate or a scored judgment named in the same reason.
const OTHER_GATE = new RegExp([
  String.raw`\b\d{1,2}\s*\+?\s*(years|yrs)\b`, String.raw`\bfit\s*(score\s*)?(of\s*)?\d{1,3}\b`,
  String.raw`\b(senior|staff|principal|lead|manager|director|head of)\b`, String.raw`\bseniority\b`,
  String.raw`\brelocat`, String.raw`\boutside (?!(of )?(the |its |our )?(posted |stated |pay |salary |compensation )?(range|band)\b)(of )?(the )?[a-z]`, String.raw`\b(on-?site|hybrid) (in|at) `,
  String.raw`\b(closed|stale|expired|no longer (listed|live|accepting)|not live)\b`, String.raw`\bfreshness\b`, String.raw`\bdays old\b`,
  String.raw`\b(new[- ]grad|graduat|citizenship|clearance|visa|sponsorship)`, String.raw`\brole famil`, String.raw`\bnot (an? )?(ai|software|target)\b`,
  String.raw`\b(duplicate|already applied|application cap)\b`, String.raw`\b(java|c\+\+|cuda|rust|golang|kubernetes)\b`,
  String.raw`\brequires?\b`, String.raw`\b(below|under) (the )?(stated )?(floor|threshold|minimum)\b`
].join('|'), 'i');

export function compensationOnlyHold(reason) {
  const text = String(reason || '');
  return UNVERIFIED_PAY.test(text) && !OTHER_GATE.test(text);
}

// Reviews (normalized {jobId, outcome, reason}) that hold a job back only for missing pay.
export function compensationHolds(reviews) {
  return reviews.map((r, i) => ({r, i})).filter(({r}) => r.outcome !== 'recommended' && compensationOnlyHold(r.reason));
}
