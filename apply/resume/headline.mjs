// Truthful résumé headline: never copy the job's title into the line under the name. When the base sets a
// `headline_rule`, the headline is the person's real title plus a short focus phrase chosen by job family;
// the tailoring entry's headline (often the job title) only picks the family. Without a rule, the entry
// headline is used as given.
//
// headline_rule = {title: "<real title>", joiner?: " · ",
//   focus: {"<family>": "<phrase>" | {"phrase": "<phrase>", "match": ["<pattern>", ...]}, default?: "<phrase>"}}
// The families are the person's own: the keys of `focus`, tried in order. A family matches when one of its
// `match` patterns (case-insensitive regular expressions) is found in the entry headline; a family without
// patterns matches its own name (`customer_success` matches "customer success"). No match uses `default`,
// and without a default the headline is the title alone.
// A phrase may start with "&" to read as "<title> & <phrase>" (e.g. "& Technical Educator").

const escapeRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

export const focusPhrase=v=>String((v&&typeof v==='object'?v.phrase:v)??'').trim();

// The families a rule defines, in order, each with its matcher. Throws on an invalid pattern.
export function headlineFamilies(rule){
 return Object.entries(rule?.focus||{}).filter(([family])=>family!=='default').map(([family,v])=>{
  const patterns=v&&typeof v==='object'&&Array.isArray(v.match)&&v.match.length?v.match.map(String)
   :[`\\b${escapeRe(family).replace(/[_-]+/g,'[\\s_-]+')}`];
  return {family,match:new RegExp(patterns.map(p=>`(?:${p})`).join('|'),'i')};
 });
}

export function headlineFamily(text,rule){
 const t=String(text||'');
 return (headlineFamilies(rule).find(f=>f.match.test(t))||{family:'default'}).family;
}

export function headlineFor(text,rule){
 if(!rule||!String(rule.title||'').trim())return text;
 const fam=headlineFamily(text,rule),focus=focusPhrase(rule.focus?.[fam]??rule.focus?.default);
 if(!focus)return rule.title;
 return focus.startsWith('&')?`${rule.title} ${focus}`:`${rule.title}${rule.joiner??' · '}${focus}`;
}
