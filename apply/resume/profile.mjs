// Structured base profile ("master resume") for one person. The profile is loaded from canonical
// runtime state by the caller and passed in; nothing here reads Git-tracked personal data.
//
// {schema_version: 1,
//  identity: {name, email?, phone?, location?, links?: [string]},
//  headline?: string,
//  experience: [{id, organization, title, location?, start, end?, bullets: [{id, text, tags?: [string], priority?: 1..9}]}],
//  education?: [{id, institution, credential, year?, details?}],
//  skills?: [{group, items: [string]}],
//  facts?: [{id, text}],                       // verified career facts usable as evidence
//  corrections?: [{wrong, right?, reason?}]}   // retired wording that must never be rendered

const req=(v,path,errors)=>{if(typeof v!=='string'||!v.trim())errors.push(`${path} is required`);};

export function validateProfile(profile){
 const errors=[];
 if(!profile||typeof profile!=='object')throw new Error('profile must be an object');
 if(profile.schema_version!==1)errors.push('schema_version must be 1');
 req(profile.identity?.name,'identity.name',errors);
 if(!Array.isArray(profile.experience)||!profile.experience.length)errors.push('experience must be a non-empty array');
 const ids=new Set();
 const claim=(id,path)=>{req(id,path,errors);if(ids.has(id))errors.push(`duplicate id ${id}`);ids.add(id);};
 (profile.experience||[]).forEach((e,i)=>{
  claim(e?.id,`experience[${i}].id`);
  req(e?.organization,`experience[${i}].organization`,errors);
  req(e?.title,`experience[${i}].title`,errors);
  req(e?.start,`experience[${i}].start`,errors);
  if(!Array.isArray(e?.bullets)||!e.bullets.length)errors.push(`experience[${i}].bullets must be a non-empty array`);
  (e?.bullets||[]).forEach((b,j)=>{
   claim(b?.id,`experience[${i}].bullets[${j}].id`);
   req(b?.text,`experience[${i}].bullets[${j}].text`,errors);
   if(b?.priority!=null&&!(Number.isInteger(b.priority)&&b.priority>=1&&b.priority<=9))errors.push(`experience[${i}].bullets[${j}].priority must be an integer 1-9`);
  });
 });
 (profile.education||[]).forEach((e,i)=>{claim(e?.id,`education[${i}].id`);req(e?.institution,`education[${i}].institution`,errors);req(e?.credential,`education[${i}].credential`,errors);});
 (profile.skills||[]).forEach((g,i)=>{req(g?.group,`skills[${i}].group`,errors);if(!Array.isArray(g?.items))errors.push(`skills[${i}].items must be an array`);});
 (profile.facts||[]).forEach((f,i)=>{claim(f?.id,`facts[${i}].id`);req(f?.text,`facts[${i}].text`,errors);});
 (profile.corrections||[]).forEach((c,i)=>req(c?.wrong,`corrections[${i}].wrong`,errors));
 if(errors.length)throw new Error('invalid profile: '+errors.join('; '));
 return profile;
}

// Every evidence string in the profile, keyed by id where one exists.
export function profileEvidence(profile){
 const items=[];
 const id=profile.identity;
 items.push({id:'identity',text:[id.name,id.email,id.phone,id.location,...(id.links||[])].filter(Boolean).join(' ')});
 if(profile.headline)items.push({id:'headline',text:profile.headline});
 for(const e of profile.experience){
  items.push({id:e.id,text:[e.organization,e.title,e.location,e.start,e.end].filter(Boolean).join(' ')});
  for(const b of e.bullets)items.push({id:b.id,text:b.text,role:e.id});
 }
 for(const e of profile.education||[])items.push({id:e.id,text:[e.institution,e.credential,e.year,e.details].filter(Boolean).join(' ')});
 for(const g of profile.skills||[])items.push({id:`skills:${g.group}`,text:[g.group,...g.items].join(' ')});
 for(const f of profile.facts||[])items.push({id:f.id,text:f.text});
 return items;
}

export function findBullet(profile,bulletId){
 for(const e of profile.experience)for(const b of e.bullets)if(b.id===bulletId)return {role:e,bullet:b};
 return null;
}
