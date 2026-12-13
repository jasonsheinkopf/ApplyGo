// The person's screening pack and discovery filters for operator scripts.
//
// Both live in the person's database (job_search_profile.screening_rules and source_policy.discovery) and
// are read over the ApplyGo MCP session with get_screening_rules. A local file given with --policy <file>
// or --filters <file> replaces the stored value for one run (tests, offline work, trying a change before
// saving it with update_screening_rules).
//
// No stored pack: nothing is screened out and every job goes to review (the caller prints the note).
// No stored filters: discovery stops and asks for them; it never guesses a person's terms.
import {existsSync,readFileSync} from 'node:fs';
import {compilePolicy,EMPTY_POLICY} from './screen-rules.mjs';
import {compileDiscoveryFilters} from '../../neon/functions/src/applygo-mcp/screening-pack.mjs';

const readFile=(file,what)=>{
 if(!existsSync(file))throw new Error(`${what}_file_missing: ${file}`);
 return JSON.parse(readFileSync(file,'utf8'));
};
const unwrap=r=>(r&&typeof r==='object'&&'result' in r&&'replayed' in r)?r.result:r;

export async function storedScreening(client,personId){
 if(!personId)throw new Error('person_id_required: pass --person <person_id>, or a local --policy/--filters file');
 return unwrap(await client.call('get_screening_rules',{person_id:personId}));
}

export const NO_RULES_NOTE='NO_SCREENING_RULES: none stored for this person; nothing is screened out and every job goes to review. Save a pack with update_screening_rules (or import-screening.mjs).';

// -> {policy (compiled), source: 'file'|'database'|'none', version, note}
export async function loadScreeningPolicy({file=null,client=null,personId=null}={}){
 if(file)return {policy:compilePolicy(readFile(file,'policy')),source:'file',version:null,note:null};
 const stored=await storedScreening(client,personId);
 if(!stored?.screening_rules)return {policy:EMPTY_POLICY,source:'none',version:stored?.version??null,note:NO_RULES_NOTE};
 return {policy:compilePolicy(stored.screening_rules),source:'database',version:stored.version??null,note:null};
}

// -> {raw, filters (compiled), source: 'file'|'database'}; throws filters_missing when none are stored.
export async function loadDiscoveryFilters({file=null,client=null,personId=null}={}){
 if(file){const raw=readFile(file,'filters');return {raw,filters:compileDiscoveryFilters(raw),source:'file'};}
 const stored=await storedScreening(client,personId);
 const raw=stored?.discovery_filters;
 if(!raw)throw new Error('filters_missing: no discovery filters stored for this person. Ask the person for their terms and save them with update_screening_rules discovery_filters, or pass --filters <file>.');
 return {raw,filters:compileDiscoveryFilters(raw),source:'database'};
}
