import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeDriveFolders,driveFoldersView,readDriveFolders,saveDriveFolders,folderUrl,DRIVE_FOLDER_COLUMNS,DRIVE_FOLDER_FIELDS,DRIVE_FOLDERS_CONTRACT} from './drive-folders.mjs';
import {driveItemId,masterDocId} from './resume-bases.mjs';

// Fictional folder ids only.
const ROOT='folderAlexRoot0001',INTAKE='folderAlexIntake01',TEMPLATES='folderAlexTemplate1',APPS='folderAlexApps0001';
const columns=(f={})=>({drive_root_folder_id:f.root??null,drive_reference_resumes_folder_id:f.intake??null,drive_templates_folder_id:f.templates??null,drive_applications_folder_id:f.apps??null});

test('the API fields map to the person_workspace columns from migration 001',()=>{
 assert.deepEqual(DRIVE_FOLDER_COLUMNS,{root_folder_id:'drive_root_folder_id',intake_folder_id:'drive_reference_resumes_folder_id',
  templates_folder_id:'drive_templates_folder_id',applications_folder_id:'drive_applications_folder_id'});
 assert.deepEqual(DRIVE_FOLDER_FIELDS,['root_folder_id','intake_folder_id','templates_folder_id','applications_folder_id']);
});

test('folder links reduce to their id; Doc links are not folders, folder links are not Docs',()=>{
 assert.equal(driveItemId(`https://drive.google.com/drive/folders/${ROOT}`,{folder:true}),ROOT);
 assert.equal(driveItemId(`https://drive.google.com/drive/u/0/folders/${ROOT}?usp=sharing`,{folder:true}),ROOT);
 assert.equal(driveItemId(`https://drive.google.com/open?id=${ROOT}`,{folder:true}),ROOT);
 assert.equal(driveItemId(` ${ROOT} `,{folder:true}),ROOT);
 assert.equal(driveItemId(`https://docs.google.com/document/d/${ROOT}/edit`,{folder:true}),null);
 assert.equal(driveItemId(`http://drive.google.com/drive/folders/${ROOT}`,{folder:true}),null);
 assert.equal(driveItemId(`https://drive.example.com/drive/folders/${ROOT}`,{folder:true}),null);
 assert.equal(masterDocId(`https://docs.google.com/document/d/${ROOT}/edit`),ROOT);
 assert.equal(masterDocId(`https://drive.google.com/drive/folders/${ROOT}`),null);
 assert.equal(folderUrl(ROOT),`https://drive.google.com/drive/folders/${ROOT}`);assert.equal(folderUrl(null),null);
});

test('save_drive_folders input: ids or links, null clears, omitted keeps, distinct folders',()=>{
 assert.deepEqual(normalizeDriveFolders({root_folder_id:`https://drive.google.com/drive/folders/${ROOT}`,templates_folder_id:null}).set,{root_folder_id:ROOT,templates_folder_id:null});
 assert.throws(()=>normalizeDriveFolders({}),e=>e.message==='drive_folders_empty');
 assert.throws(()=>normalizeDriveFolders({intake_folder_id:'short'}),e=>e.message==='invalid_intake_folder_id');
 assert.throws(()=>normalizeDriveFolders({root_folder_id:ROOT,applications_folder_id:`https://drive.google.com/drive/folders/${ROOT}`}),e=>e.message==='drive_folders_not_distinct');
});

test('without a root folder Drive is not connected and the next action offers both paths',()=>{
 const v=driveFoldersView(null,'Alex Example');
 assert.equal(v.drive_connected,false);assert.deepEqual(v.missing,DRIVE_FOLDER_FIELDS);
 assert.equal(v.folders.root.name,'ApplyGo/Alex Example');assert.equal(v.folders.intake.name,'ApplyGo/Alex Example/Intake résumés');
 assert.match(v.next_action,/save_drive_folders/);assert.match(v.next_action,/continue without Drive/);
 const partial=driveFoldersView(columns({root:ROOT,templates:TEMPLATES}),'Alex Example');
 assert.equal(partial.drive_connected,true);assert.deepEqual(partial.missing,['intake_folder_id','applications_folder_id']);
 assert.match(partial.next_action,/Intake résumés, Applications/);
 const full=driveFoldersView(columns({root:ROOT,intake:INTAKE,templates:TEMPLATES,apps:APPS}),null);
 assert.equal(full.next_action,null);assert.equal(full.folders.applications.url,`https://drive.google.com/drive/folders/${APPS}`);
 assert.equal(full.folders.root.name,'ApplyGo/<Person full name>');
});

test('get_drive_folders reads the person\'s workspace only and writes nothing',async()=>{
 const queries=[];
 const sql=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.person_workspace'))return [columns({root:ROOT,apps:APPS})];
  if(q.includes('from career.person '))return [{full_name:'Blair Sample'}];
  throw new Error('unexpected query '+q)};
 const r=await readDriveFolders(sql,{person_id:'blair'});
 assert.deepEqual([r.contract,r.drive_connected,r.folders.root.folder_id,r.folders.applications.folder_id,r.folders.templates.folder_id],[DRIVE_FOLDERS_CONTRACT,true,ROOT,APPS,null]);
 assert.ok(queries.every(x=>x.values[0]==='blair'),'person-scoped');
 assert.ok(queries.every(x=>!/\b(insert|update|delete)\b/i.test(x.q)),'read only');
 const none=await readDriveFolders(async()=>[],{person_id:'blair'});
 assert.equal(none.drive_connected,false);
});

function foldersTx(stored,{active=true}={}){
 const queries=[];
 const tx=async(strings,...values)=>{const q=strings.join('?');queries.push({q,values});
  if(q.includes('from career.person_workspace')&&q.includes('for update'))return active?[columns(stored)]:[];
  if(q.includes('from career.person '))return [{full_name:'Alex Example'}];
  if(q.includes('update career.person_workspace'))return [];
  if(q.includes('insert into career.change_log'))return [];
  throw new Error('unexpected query '+q)};tx.json=x=>x;
 return {tx,queries};
}

test('save_drive_folders writes only what changed, with one change_log row, and nothing when unchanged',async()=>{
 const s=foldersTx({root:ROOT,templates:TEMPLATES});
 const r=await saveDriveFolders(s.tx,{person_id:'alex',request_id:'drive-1',intake_folder_id:`https://drive.google.com/drive/folders/${INTAKE}`,templates_folder_id:null,root_folder_id:ROOT});
 assert.deepEqual([r.action,r.changed_fields,r.change_log_rows,r.drive_connected],['updated',['intake_folder_id','templates_folder_id'],1,true]);
 assert.deepEqual([r.folders.root.folder_id,r.folders.intake.folder_id,r.folders.templates.folder_id,r.folders.applications.folder_id],[ROOT,INTAKE,null,null]);
 const lock=s.queries[0],update=s.queries.find(x=>x.q.includes('update career.person_workspace')),log=s.queries.find(x=>x.q.includes('change_log'));
 assert.match(lock.q,/where person_id=\? and active for update/);assert.equal(lock.values[0],'alex');
 assert.deepEqual(update.values,[ROOT,INTAKE,null,null,'alex'],'root, intake, templates, applications, person');
 assert.match(log.q,/'drive_folders_updated'/);assert.match(log.values[2],/intake_folder_id set, templates_folder_id cleared/);assert.match(log.values[3],/^save_drive_folders drive-1/);
 const u=foldersTx({root:ROOT});
 const same=await saveDriveFolders(u.tx,{person_id:'alex',request_id:'drive-2',root_folder_id:ROOT});
 assert.deepEqual([same.action,same.change_log_rows],['unchanged',0]);
 assert.ok(!u.queries.some(x=>/update career|insert into/.test(x.q)),'nothing written');
 await assert.rejects(saveDriveFolders(foldersTx(null,{active:false}).tx,{person_id:'alex',request_id:'drive-3',root_folder_id:ROOT}),e=>e.message==='person_workspace_inactive'&&e.status===403);
});
