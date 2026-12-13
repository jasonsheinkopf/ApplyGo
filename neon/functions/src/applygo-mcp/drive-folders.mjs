// A person's Google Drive folders (playbooks/setup/profile-onboarding.md, playbooks/applications/resume-generation.md).
//
// Google Drive is recommended, not required. With Drive, the agent creates this layout through its Drive
// connector and records the folder ids here:
//
//   ApplyGo/<Person full name>/          root_folder_id          person_workspace.drive_root_folder_id
//     Intake résumés/                    intake_folder_id        person_workspace.drive_reference_resumes_folder_id
//     Résumé templates/                  templates_folder_id     person_workspace.drive_templates_folder_id
//     Applications/                      applications_folder_id  person_workspace.drive_applications_folder_id
//       <Company> - <Role>/              (one per application: résumé PDF, answers, interview prep; set_application_artifacts)
//
// The columns are from migration 001. Without a root folder, Drive is not connected for this person: résumé
// bases live only in the database and built PDFs only in Neon storage. ApplyGo stores ids only, never contents.
//
// get_drive_folders reads them. save_drive_folders is an owner write inside the MCP writer transaction
// (service.ts): it locks the workspace row, writes only what changed and leaves one change_log row when it does.

import {driveItemId} from './resume-bases.mjs';

export const DRIVE_FOLDERS_CONTRACT='drive_folders_v1';
// API field -> person_workspace column, in layout order.
export const DRIVE_FOLDER_COLUMNS=Object.freeze({
 root_folder_id:'drive_root_folder_id',
 intake_folder_id:'drive_reference_resumes_folder_id',
 templates_folder_id:'drive_templates_folder_id',
 applications_folder_id:'drive_applications_folder_id'
});
export const DRIVE_FOLDER_FIELDS=Object.keys(DRIVE_FOLDER_COLUMNS);
// The folder names the agent creates. The root is ApplyGo/<the person's full name>.
export const DRIVE_FOLDER_NAMES=Object.freeze({intake_folder_id:'Intake résumés',templates_folder_id:'Résumé templates',applications_folder_id:'Applications'});
export const DRIVE_PRODUCT_FOLDER='ApplyGo';

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};
export const folderUrl=id=>id?`https://drive.google.com/drive/folders/${id}`:null;
const rootName=fullName=>`${DRIVE_PRODUCT_FOLDER}/${typeof fullName==='string'&&fullName.trim()?fullName.trim():'<Person full name>'}`;

// save_drive_folders input: each field given is a folder id or Drive folder link, or null to clear it;
// a field left out keeps its stored value. Two fields may not name the same folder.
export function normalizeDriveFolders(a){
 const set={};
 for(const k of DRIVE_FOLDER_FIELDS){
  if(a?.[k]===undefined)continue;
  if(a[k]===null){set[k]=null;continue;}
  const id=driveItemId(a[k],{folder:true});
  if(!id)fail(`invalid_${k}`,{action:'Pass a Google Drive folder id or a drive.google.com/drive/folders/<id> link, or null to clear it.'});
  set[k]=id;
 }
 if(!Object.keys(set).length)fail('drive_folders_empty',{allowed:DRIVE_FOLDER_FIELDS,action:'Give at least one of root_folder_id, intake_folder_id, templates_folder_id, applications_folder_id.'});
 const ids=Object.values(set).filter(Boolean);
 if(new Set(ids).size!==ids.length)fail('drive_folders_not_distinct',{action:'Each folder field names a different folder.'});
 return {set};
}

// The stored row as API fields.
const storedFields=row=>Object.fromEntries(DRIVE_FOLDER_FIELDS.map(k=>[k,row?.[DRIVE_FOLDER_COLUMNS[k]]??null]));

// What get_drive_folders and save_drive_folders return about the folders.
export function driveFoldersView(row,fullName){
 const f=storedFields(row),connected=Boolean(f.root_folder_id);
 const folders=Object.fromEntries(DRIVE_FOLDER_FIELDS.map(k=>[k.replace(/_folder_id$/,''),{field:k,column:DRIVE_FOLDER_COLUMNS[k],
  name:k==='root_folder_id'?rootName(fullName):`${rootName(fullName)}/${DRIVE_FOLDER_NAMES[k]}`,folder_id:f[k],url:folderUrl(f[k])}]));
 const missing=DRIVE_FOLDER_FIELDS.filter(k=>!f[k]);
 let next_action=null;
 if(!connected)next_action='No Drive folders are recorded, so Drive is not connected for this person. If they use Google Drive and want it (recommended, playbooks/setup/profile-onboarding.md), create '
  +`${rootName(fullName)}/ with ${Object.values(DRIVE_FOLDER_NAMES).join(', ')} through the Drive connector and record the ids with save_drive_folders. `
  +'Otherwise continue without Drive: résumé bases live in the database (save_resume_base without a Doc) and built PDFs in Neon storage.';
 else if(missing.length)next_action=`Create the missing folders (${missing.map(k=>DRIVE_FOLDER_NAMES[k]).join(', ')}) inside ${rootName(fullName)} with the Drive connector and record them with save_drive_folders.`;
 return {drive_connected:connected,folders,missing,next_action};
}

// get_drive_folders: the four ids with links. No workspace row reads as not connected.
export async function readDriveFolders(sql,a){
 const p=a.person_id;
 const [[w],[person]]=await Promise.all([
  sql`select drive_root_folder_id,drive_reference_resumes_folder_id,drive_templates_folder_id,drive_applications_folder_id from career.person_workspace where person_id=${p}`,
  sql`select full_name from career.person where id=${p}`
 ]);
 return {contract:DRIVE_FOLDERS_CONTRACT,person_id:p,...driveFoldersView(w,person?.full_name)};
}

// save_drive_folders inside the writer transaction.
export async function saveDriveFolders(tx,a){
 const p=a.person_id,{set}=normalizeDriveFolders(a);
 const [w]=await tx`select drive_root_folder_id,drive_reference_resumes_folder_id,drive_templates_folder_id,drive_applications_folder_id from career.person_workspace where person_id=${p} and active for update`;
 if(!w)fail('person_workspace_inactive',{},403);
 const before=storedFields(w),next={...before,...set};
 const changed=DRIVE_FOLDER_FIELDS.filter(k=>k in set&&before[k]!==set[k]);
 const [person]=await tx`select full_name from career.person where id=${p}`;
 if(!changed.length)return {contract:DRIVE_FOLDERS_CONTRACT,person_id:p,action:'unchanged',changed_fields:[],...driveFoldersView(w,person?.full_name),change_log_rows:0};
 const row=Object.fromEntries(DRIVE_FOLDER_FIELDS.map(k=>[DRIVE_FOLDER_COLUMNS[k],next[k]]));
 await tx`update career.person_workspace set drive_root_folder_id=${next.root_folder_id},drive_reference_resumes_folder_id=${next.intake_folder_id},
  drive_templates_folder_id=${next.templates_folder_id},drive_applications_folder_id=${next.applications_folder_id},updated_at=now() where person_id=${p} and active`;
 const summary=`Drive folders: ${changed.map(k=>set[k]===null?`${k} cleared`:`${k} set`).join(', ')}`;
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'person_workspace',${p},'drive_folders_updated',${summary.slice(0,500)},${`save_drive_folders ${a.request_id}`.slice(0,500)})`;
 return {contract:DRIVE_FOLDERS_CONTRACT,person_id:p,action:'updated',changed_fields:changed,...driveFoldersView(row,person?.full_name),change_log_rows:1};
}
