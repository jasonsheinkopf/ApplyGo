// Résumé bases, contact and per-job tailoring from the person's ApplyGo database, over the ApplyGo MCP
// tools (get_resume_bases, get_resume_tailoring). The bases are synced from each base's master Google Doc
// (playbooks/applications/resume-generation.md); the name and contact line (email, phone, links, location)
// come from the person's profile.
// The result has the shape ./masters.mjs reads, so the builder works the same from the database or from a
// `--masters` file.
import {MastersError} from './masters.mjs';

// A tool result: a write answers {result, replayed}; a read answers the object itself.
const body=r=>r&&typeof r==='object'&&'replayed' in r&&r.result?r.result:r;

// get_resume_bases (include_content=true) -> masters object.
export function mastersFromDatabase(read){
 const bases=(read?.bases||[]).filter(b=>b&&b.active!==false&&b.content&&typeof b.content==='object');
 if(!bases.length)throw new MastersError('no résumé bases are stored for this person: save each base with save_resume_base, from its master Google Doc when Drive is connected or from the résumés the person gave you (playbooks/applications/resume-generation.md)');
 const name=String(read.contact?.full_name||'').trim();
 const contact=(read.contact?.parts||[]).filter(Boolean).join(' | ');
 if(!name)throw new MastersError('the person has no full_name: set it with update_person_profile');
 if(!contact)throw new MastersError('the person has no email, phone, links or location for the contact line: set them with update_person_profile');
 return {schema_version:1,name,contact,masters:Object.fromEntries(bases.map(b=>[b.base_key,{
  ...b.content,
  ...(b.headline_rule?{headline_rule:b.headline_rule}:{}),
  ...(Number.isInteger(b.version)?{version:b.version}:{}),
  ...(b.master_doc_revision?{master_doc_revision:b.master_doc_revision}:{}),
 }]))};
}

// client: anything with call(tool, args) (scripts/operator/mcp.mjs operatorClient). Returns {masters, entry}:
// entry is the job's stored tailoring as a tailoring entry ({base, headline?, lead?, keep_highlights?} or
// {base, content}), or null without a job.
export async function loadFromDatabase(client,{person,job=null,bases=true}){
 if(!person)throw new MastersError('person_id_required: pass --person <person_id>');
 const masters=bases?mastersFromDatabase(body(await client.call('get_resume_bases',{person_id:person,include_content:true}))):null;
 let entry=null;
 if(job){
  const t=body(await client.call('get_resume_tailoring',{person_id:person,job_id:job}))?.tailoring;
  if(!t)throw new MastersError(`no tailoring is stored for job ${job}: save one with save_resume_tailoring`);
  entry={base:t.base_key,...(t.tailoring||{})};
 }
 return {masters,entry};
}
