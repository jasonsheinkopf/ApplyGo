// Fact check for a tailored resume document. Profile-sourced text must match the profile verbatim.
// Spec prose (headline, lead highlight) may only use numbers found in the evidence it cites, and
// tools or proper terms found somewhere in the profile. Banned patterns are checked on everything.

import {profileEvidence} from './profile.mjs';

// Common tools/claims checked even when written in lowercase. A term here that is absent from the
// profile is an invented tool. The profile itself is the allowlist, so this list only widens detection.
export const TOOL_LEXICON=['python','java','javascript','typescript','go','golang','rust','ruby','scala','kotlin','swift','c++','c#','r','matlab','sql','postgres','postgresql',
 'mysql','sqlite','mongodb','redis','kafka','spark','hadoop','airflow','dbt','snowflake','bigquery','redshift','databricks','tableau','looker','excel','aws','gcp','azure',
 'kubernetes','docker','terraform','ansible','jenkins','github','gitlab','linux','react','vue','angular','node','node.js','django','flask','fastapi','rails','graphql',
 'pytorch','tensorflow','keras','scikit-learn','pandas','numpy','llm','llms','nlp','figma','jira','salesforce','hubspot','sap','workday','supabase','vercel','cloudflare',
 'lambda','s3','ec2','grafana','prometheus','datadog','splunk','elasticsearch','pmp','scrum','agile','six sigma','phd','mba','cpa'];

// Capitalized words that carry no factual claim on their own.
const NEUTRAL=new Set(['a','an','and','the','of','for','with','in','to','at','on','by','from','as','or','i','who','that','across','into','over','per']);

export const BANNED_PATTERNS=[
 {id:'double_hyphen',re:/--/,message:'double hyphen'},
];

const normNumber=s=>s.replace(/,/g,'').replace(/\.0+$/,'');
export const numbersIn=text=>[...String(text).matchAll(/\d+(?:[.,]\d+)*/g)].map(m=>normNumber(m[0]));
const wordsIn=text=>String(text).toLowerCase().match(/[a-z0-9][a-z0-9+#.\-]*[a-z0-9+#]|[a-z0-9]/g)||[];
const escapeRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const hasTerm=(text,term)=>new RegExp(`(^|[^a-z0-9])${escapeRe(term)}(?![a-z0-9+#])`,'i').test(text);

// Every text node in a document with its provenance.
export function documentText(doc){
 const out=[];
 const id=doc.identity;
 out.push({path:'identity',text:[id.name,id.email,id.phone,id.location,...(id.links||[])].filter(Boolean).join(' '),source:'profile',ref:'identity'});
 if(doc.headline)out.push({path:'headline',...doc.headline});
 if(doc.lead)out.push({path:'lead_highlight',...doc.lead});
 for(const r of doc.experience){
  out.push({path:`experience.${r.id}`,text:[r.organization,r.title,r.location,r.start,r.end].filter(Boolean).join(' '),source:'profile',ref:r.id});
  for(const b of r.bullets)out.push({path:`experience.${r.id}.${b.id}`,text:b.text,source:'profile',ref:b.ref});
 }
 for(const e of doc.education)out.push({path:`education.${e.id}`,text:[e.institution,e.credential,e.year,e.details].filter(Boolean).join(' '),source:'profile',ref:e.id});
 for(const g of doc.skills)out.push({path:`skills.${g.group}`,text:[g.group,...g.items].join(' '),source:'profile',ref:`skills:${g.group}`});
 return out;
}

export function factCheck(doc,profile){
 const evidence=profileEvidence(profile);
 const byId=new Map(evidence.map(x=>[x.id,x]));
 const corpus=evidence.map(x=>x.text).join('\n');
 const corpusWords=new Set(wordsIn(corpus));
 const issues=[];
 const add=(path,kind,detail)=>issues.push({path,kind,detail});

 for(const node of documentText(doc)){
  if(node.source==='profile'){
   const src=byId.get(node.ref);
   if(!src)add(node.path,'untraceable','no profile entry '+node.ref);
   else if(!node.path.startsWith('skills.')&&src.text!==node.text)add(node.path,'altered_profile_text','text differs from profile entry '+node.ref);
   else if(node.path.startsWith('skills.')){
    for(const w of wordsIn(node.text))if(!corpusWords.has(w))add(node.path,'unsupported_term',w);
   }
   continue;
  }
  // Spec prose: numbers must come from the cited evidence (plus the cited bullets' role lines).
  const cited=(node.evidence||[]).flatMap(id=>{const e=byId.get(id);if(!e)return [];return e.role?[e,byId.get(e.role)]:[e];}).filter(Boolean);
  const citedNumbers=new Set(cited.flatMap(e=>numbersIn(e.text)));
  for(const n of numbersIn(node.text))
   if(!citedNumbers.has(n))add(node.path,'unsupported_number',cited.length?`${n} is not in cited evidence ${node.evidence.join(', ')}`:`${n} has no cited evidence`);
  for(const tool of TOOL_LEXICON)
   if(hasTerm(node.text,tool)&&!hasTerm(corpus,tool))add(node.path,'unsupported_tool',tool);
  // Capitalized or symbol-bearing words are claims (titles, employers, products); each must appear in the profile.
  // A headline is a title, so every capitalized word counts. In prose, a sentence's first word is
  // capitalized by grammar alone and is skipped unless it carries digits or symbols.
  const text=String(node.text);
  for(const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9+#.&\-]*[A-Za-z0-9+#]|[A-Za-z0-9]/g)){
   const w=m[0];
   if(!/^[A-Z]|[0-9+#]/.test(w)||/^\d+(?:[.,]\d+)*$/.test(w))continue;
   const sentenceStart=/(^|[.!?:;]\s+)$/.test(text.slice(0,m.index));
   if(node.field!=='headline'&&sentenceStart&&!/[0-9+#]/.test(w))continue;
   const lw=w.toLowerCase();
   if(NEUTRAL.has(lw)||corpusWords.has(lw)||TOOL_LEXICON.includes(lw))continue;
   add(node.path,'unsupported_term',w);
  }
 }
 for(const b of bannedPatternIssues(doc,profile))issues.push(b);
 return {ok:issues.length===0,issues};
}

export function bannedPatternIssues(doc,profile){
 const issues=[];
 const rules=[...BANNED_PATTERNS,...(profile.corrections||[]).map((c,i)=>({id:`correction_${i}`,re:new RegExp(escapeRe(c.wrong),'i'),message:`retired wording "${c.wrong}"`+(c.right?`; use "${c.right}"`:'')}))];
 for(const node of documentText(doc))for(const r of rules)if(r.re.test(node.text))issues.push({path:node.path,kind:'banned_pattern',detail:r.message});
 return issues;
}

export class FactCheckError extends Error{
 constructor(result){super('fact check failed: '+result.issues.map(i=>`${i.path} ${i.kind} (${i.detail})`).join('; '));this.name='FactCheckError';this.issues=result.issues;}
}

export function assertFactCheck(doc,profile){
 const r=factCheck(doc,profile);
 if(!r.ok)throw new FactCheckError(r);
 return r;
}
