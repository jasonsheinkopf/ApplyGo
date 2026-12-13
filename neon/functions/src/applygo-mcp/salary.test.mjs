import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSalaryText,salaryText,descriptionSalaryFill,SALARY_PARSER_VERSION,HOURS_PER_YEAR} from './salary.mjs';
import {locationTerms} from './location-terms.mjs';

// A search geography that names California, in the free-text shape profiles use.
const CA=locationTerms({allowed:['California','US remote'],preferred:['Bay Area']});

// Synthetic snippets in the shapes real postings use. [text, min, max, period?, basis?, locations?]
const parsed=[
 ['The base salary range for this role is $120,000 - $160,000.',120000,160000,'year','base'],
 ['Salary: $120K–$160K plus equity.',120000,160000,'year','stated'],
 ['Pay: 120,000 to 160,000 USD per year',120000,160000,'year'],
 ['This position pays $55-$70 per hour.',55*HOURS_PER_YEAR,70*HOURS_PER_YEAR,'hour'],
 ['Hourly rate: $55.00/hr - $70.00/hr',55*HOURS_PER_YEAR,70*HOURS_PER_YEAR,'hour'],
 ['Annual Salary: $300,000—$405,000 USD',300000,405000,'year'],
 ['Salary range: $120-160K',120000,160000],
 ['The expected pay is between $120,000 and $160,000 annually.',120000,160000,'year'],
 ['USD 135,000 - 175,000 base, plus bonus.',135000,175000],
 ['$95k - $125k/yr depending on experience',95000,125000,'year'],
 ['Compensation up to $150k.',null,150000,'year','single'],
 ['The base salary for this role is: $150,000',150000,150000],
 ['The US base salary range for this full-time position is $150,000 - $200,000 + bonus + equity + benefits.',150000,200000,'year','base'],
 // Entity-encoded Greenhouse body with an em dash entity.
 ['&lt;p&gt;The US base salary range is &lt;b&gt;$150,000&amp;mdash;$200,000&lt;/b&gt;&lt;/p&gt;',150000,200000,'year','base'],
 // Several ranges: with a geography that names California, the California range wins over other states.
 ['The pay range for this position in California is $139,000.00 - $209,000.00 annually. The pay range in Colorado is $120,000.00 - $180,000.00.',139000,209000,'year','location',CA],
 ['Colorado: $110,000 - $150,000. New York: $125,000 - $170,000. San Francisco Bay Area: $135,000 - $185,000.',135000,185000,'year','location',CA],
 // An HTML list flattened into one line: each range's label is its own list item.
 ['<ul><li>California: $140,000 - $190,000</li><li>Texas: $120,000 - $160,000</li></ul>',140000,190000,'year','location',CA],
 // Base beats a bonus range in a different clause.
 ['Sign-on bonus: $20,000 - $40,000. Base salary: $140,000 - $180,000',140000,180000,'year','base'],
 // Unlabelled tiers: the envelope, so a floor rejects only when every tier is below it.
 ['Zone A: $150,000 - $200,000 Zone B: $130,000 - $170,000',130000,200000,'year','envelope'],
 // A USD range next to a CAD range: only the USD one counts.
 ['Toronto: $120,000 - $150,000 CAD; US: $140,000 - $180,000 USD',140000,180000],
];
for(const [text,min,max,period,basis,locations] of parsed)test(`parses: ${text.slice(0,70)}`,()=>{
 const r=parseSalaryText(text,{locations});
 assert.ok(r,`expected a salary from ${text}`);
 assert.equal(r.parser,SALARY_PARSER_VERSION);
 assert.equal(r.currency,'USD');assert.equal(r.comparable,true);
 assert.equal(r.min,min);assert.equal(r.max,max);
 if(period)assert.equal(r.period,period);
 if(basis)assert.equal(r.basis,basis);
 assert.ok(r.snippet.length<=160);
});

// Tricky negatives: nothing here is a base salary range.
const rejected=[
 'We are at $5M ARR and growing fast.',
 'We raised $10-20 million from top investors.',
 'Series B: $45M raised in 2024; valued at $2B.',
 '401(k) with company match up to $5,000 per year.',
 'Enjoy a 401k plan and up to 4% match.',
 'Founded in 2015. 2019 - 2024 growth was 300%.',
 'Our platform serves 120,000 - 160,000 customers every month.',
 'OTE $200,000 - $250,000 (50/50 split).',
 'Equity range: $50,000 - $100,000 in RSUs.',
 'Relocation assistance up to $10,000.',
 'Monthly stipend $1,000 - $2,000 per month.',
 'Annual learning stipend of $2,500.',
 'Our customers save $100,000 - $300,000 a year.',
 'Salary range: $90,000 - $400,000',            // spread over 4x: ambiguous
 'We pay $100 - $150 for the take-home exercise.', // no period, too small for a salary
 'Requires 5-7 years of experience and 3+ years of Python.',
 'Revenue grew from $120,000 to $160,000 per customer.',
 'The salary is competitive and commensurate with experience.',
 'Annual budget of $150,000 - $200,000 for tooling.',
 'Starting at $120,000 base.',                  // a minimum only says nothing about the maximum
 '',
];
for(const text of rejected)test(`rejects: ${text.slice(0,70)||'(empty)'}`,()=>assert.equal(parseSalaryText(text),null));

test('non-USD ranges record the currency but are never comparable',()=>{
 const gbp=parseSalaryText('Salary £60,000 - £80,000 plus benefits');
 assert.deepEqual([gbp.currency,gbp.comparable,gbp.min,gbp.max],['GBP',false,60000,80000]);
 const eur=parseSalaryText('Gehalt: EUR 70,000 - 90,000');
 assert.deepEqual([eur.currency,eur.comparable],['EUR',false]);
 const cad=parseSalaryText('The base salary range is $120,000 - $150,000 CAD.');
 assert.deepEqual([cad.currency,cad.comparable],['CAD',false]);
 // A bare "$" in a posting about Canadian dollars is not provably USD.
 assert.equal(parseSalaryText('Pay is in Canadian dollars. Salary: $120,000 - $150,000.'),null);
});

test('the preferred location comes from the person\'s geography; without one no location is preferred',()=>{
 const tiers='The pay range for this position in California is $139,000.00 - $209,000.00 annually. The pay range in Colorado is $120,000.00 - $180,000.00.';
 const metros='Colorado: $110,000 - $150,000. New York: $125,000 - $170,000. San Francisco Bay Area: $135,000 - $185,000.';
 const list='<ul><li>California: $140,000 - $190,000</li><li>Texas: $120,000 - $160,000</li></ul>';
 const pick=(text,locations)=>{const r=parseSalaryText(text,locations===undefined?undefined:{locations});return [r.min,r.max,r.basis]};
 // No geography: every stated range counts (the envelope), with no California bias.
 for(const locations of [undefined,[],locationTerms({}),locationTerms({allowed:['US remote']})]){
  assert.deepEqual(pick(tiers,locations),[120000,209000,'envelope']);
  assert.deepEqual(pick(metros,locations),[110000,185000,'envelope']);
  assert.deepEqual(pick(list,locations),[120000,190000,'envelope']);
 }
 // Another person's geography prefers their own place.
 assert.deepEqual(pick(tiers,locationTerms({allowed:['Colorado']})),[120000,180000,'location']);
 assert.deepEqual(pick(metros,locationTerms({preferred:['New York City, NY'],allowed:['Remote']})),[125000,170000,'location']);
 assert.deepEqual(pick(list,locationTerms({regions:['Austin, TX']})),[120000,160000,'location']);
 // A geography that names none of the labelled places falls back to the other rules.
 assert.deepEqual(pick(list,locationTerms({allowed:['Oregon']})),[120000,190000,'envelope']);
 assert.deepEqual(pick('Ohio: $100,000 - $140,000. Base salary in Oregon: $120,000 - $150,000.',locationTerms({allowed:['Utah']})),[120000,150000,'base']);
 // Several ranges for the person's places: their envelope.
 assert.deepEqual(pick(metros,locationTerms({allowed:['California','New York']})),[125000,185000,'location_envelope']);
});

test('description fill passes the person\'s location terms to the parser',()=>{
 const job={description:'California: $140,000 - $190,000. Texas: $120,000 - $160,000.'};
 assert.deepEqual([descriptionSalaryFill(job,null,{locations:CA}).salary_min,descriptionSalaryFill(job,null,{locations:CA}).evidence.basis],[140000,'location']);
 assert.deepEqual([descriptionSalaryFill(job,null).salary_min,descriptionSalaryFill(job,null).evidence.basis],[120000,'envelope']);
});

test('hourly and annual ranges are never mixed',()=>{
 assert.equal(parseSalaryText('Interns: $40 - $50 per hour. Full-time: $150,000 - $190,000.'),null);
});

test('salaryText normalizes markup, entities, dashes and spaces',()=>{
 assert.equal(salaryText('<p>$1&nbsp;&ndash;&#8212;– x</p>'),'$1 --- x');
 assert.equal(salaryText(null),'');
});

test('description fill: only when no structured salary, USD only, provenance kept',()=>{
 const job={description:'The base salary range is $150,000 - $200,000.'};
 const fill=descriptionSalaryFill(job,null);
 assert.equal(fill.mode,'derived');assert.deepEqual([fill.salary_min,fill.salary_max,fill.salary_currency],[150000,200000,'USD']);
 assert.equal(fill.evidence.parser,SALARY_PARSER_VERSION);assert.equal(fill.evidence.basis,'base');
 assert.equal(descriptionSalaryFill({...job,salary_max:180000},null).mode,'provider','structured salary always wins');
 assert.equal(descriptionSalaryFill({...job,salary_min:0},null).mode,'provider','a structured zero is still structured');
 assert.equal(descriptionSalaryFill({description:'no pay here'},null).mode,'keep');
 const gbp=descriptionSalaryFill({description:'Salary £60,000 - £80,000'},null);
 assert.equal(gbp.mode,'keep');assert.equal(gbp.evidence.currency,'GBP');assert.equal(gbp.salary_max,undefined);
 // A row that already holds a provider salary keeps it; a description-sourced one is refreshed or cleared.
 assert.equal(descriptionSalaryFill(job,{salary_max:'210000',description_snapshot:{}}).mode,'keep');
 assert.equal(descriptionSalaryFill(job,{salary_max:'210000',description_snapshot:{_salary_source:'description'}}).mode,'derived');
 const cleared=descriptionSalaryFill({description:'Pay is competitive.'},{salary_max:'210000',description_snapshot:{_salary_source:'description'}});
 assert.deepEqual([cleared.mode,cleared.salary_min,cleared.salary_max,cleared.salary_currency],['derived',null,null,null]);
 assert.equal(descriptionSalaryFill(job,{salary_min:null,salary_max:null,description_snapshot:{}}).mode,'derived','a legacy row without salary is filled');
});
