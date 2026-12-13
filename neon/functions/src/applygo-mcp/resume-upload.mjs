// Base résumés for onboarding (#1465): register_base_resume and get_base_resumes.
//
// A base résumé is one the person already had (old or new), as opposed to the per-job tailored PDFs the
// dashboard links. Each one is a career.source row (source_type 'resume', name 'resume:<file name>') that
// keeps the file's metadata, the text the assistant read from it, and the storage key of the file in the
// private Neon Object Storage bucket under the person's own prefix: <person_id>/base-resumes/<file name>.
// Evidence rows saved from it point back to that source (save_career_evidence source.name).
//
// The file itself goes to storage through a short-lived presigned PUT URL that this function signs with the
// storage credentials Neon injects (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3,
// AWS_REGION; the same ones applygo-dashboard-api/resume-link.mjs uses). Uploading needs something that can
// send an HTTP PUT with the file (a shell with curl, Codex, Claude Code). An assistant in a plain chat
// registers the résumé with its text instead; nothing is lost for onboarding, which works from the text.
// Without storage credentials registration still works and says so.

export const BASE_RESUME_CONTRACT='base_resume_v1';
export const RESUME_BUCKET_DEFAULT='applygo-resumes';
export const RESUME_UPLOAD_SECONDS=900;
export const BASE_RESUME_LIMITS={file_name:120,label:200,text:40000,bytes:10*1024*1024,list:50};
export const BASE_RESUME_TYPES={
 'application/pdf':'pdf',
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
 'text/plain':'txt',
 'text/markdown':'md'
};
const SAFE_KEY=/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,511}$/;
const PERSON_SEGMENT=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SHA256=/^[0-9a-f]{64}$/;
const AS_OF=/^\d{4}(-(0[1-9]|1[0-2]))?$/;

const fail=(message,details={},status=400)=>{throw Object.assign(new Error(message),{status,details});};

// A storage-safe file name with the extension of its content type ("Résumé 2024 (final).pdf" -> "Resume-2024-final.pdf").
export function baseResumeFileName(fileName,contentType){
 const ext=BASE_RESUME_TYPES[contentType];
 const stem=String(fileName).normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/\.[A-Za-z0-9]{1,5}$/,'')
  .replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^[-._]+|[-._]+$/g,'').slice(0,100);
 return stem?`${stem}.${ext}`:'';
}
export function baseResumeKey(personId,fileName){
 const key=`${personId}/base-resumes/${fileName}`;
 return PERSON_SEGMENT.test(personId)&&SAFE_KEY.test(key)&&!key.includes('..')?key:null;
}

export function normalizeBaseResume(a){
 if(!Object.hasOwn(BASE_RESUME_TYPES,a.content_type))fail('invalid_resume_content_type',{allowed:Object.keys(BASE_RESUME_TYPES)});
 if(typeof a.file_name!=='string'||!a.file_name.trim()||a.file_name.length>BASE_RESUME_LIMITS.file_name)fail('invalid_resume_file_name',{max_length:BASE_RESUME_LIMITS.file_name});
 const file_name=baseResumeFileName(a.file_name,a.content_type);
 if(!file_name)fail('invalid_resume_file_name',{action:'Give the file name with letters or digits in it, for example resume-2024.pdf.'});
 const key=baseResumeKey(a.person_id,file_name);
 if(!key)fail('resume_key_unsafe',{action:'This person id cannot be used as a storage prefix; register the résumé text without a file.'});
 const out={file_name,original_file_name:a.file_name.trim(),content_type:a.content_type,key,bucket:RESUME_BUCKET_DEFAULT,label:null,as_of:null,byte_size:null,sha256:null,text:null,upload:a.upload!==false};
 if(a.label!=null){const v=typeof a.label==='string'?a.label.replace(/\s+/g,' ').trim():'';if(!v||v.length>BASE_RESUME_LIMITS.label)fail('invalid_resume_label',{max_length:BASE_RESUME_LIMITS.label});out.label=v;}
 if(a.as_of!=null){if(typeof a.as_of!=='string'||!AS_OF.test(a.as_of))fail('invalid_resume_as_of',{action:'Use YYYY or YYYY-MM: when this résumé was current.'});out.as_of=a.as_of;}
 if(a.byte_size!=null){if(!Number.isSafeInteger(a.byte_size)||a.byte_size<1)fail('invalid_resume_byte_size');if(a.byte_size>BASE_RESUME_LIMITS.bytes)fail('resume_file_too_large',{max_bytes:BASE_RESUME_LIMITS.bytes},413);out.byte_size=a.byte_size;}
 if(a.sha256!=null){if(typeof a.sha256!=='string'||!SHA256.test(a.sha256.toLowerCase()))fail('invalid_resume_sha256',{action:'64 hex characters (sha256sum of the file), or omit it.'});out.sha256=a.sha256.toLowerCase();}
 if(a.text!=null){
  const v=typeof a.text==='string'?a.text.normalize('NFKC').trim():'';
  if(!v)fail('invalid_resume_text');
  if(v.length>BASE_RESUME_LIMITS.text)fail('resume_text_too_large',{max_chars:BASE_RESUME_LIMITS.text,action:'Register the first part, then save the rest as career evidence.'},413);
  out.text=v;
 }
 if(a.upload!=null&&typeof a.upload!=='boolean')fail('invalid_upload');
 return out;
}

// register_base_resume inside the writer transaction. The same file (same sha256) registered under another
// name is reported as a duplicate of the existing row instead of creating a second one.
export async function registerBaseResume(tx,a){
 const p=a.person_id,r=normalizeBaseResume(a),name=`resume:${r.file_name}`;
 const existing=await tx`select id::text as id,name,raw_data from career.source where person_id=${p} and source_type='resume' order by id`;
 const same=existing.find(x=>x.name===name)||(r.sha256?existing.find(x=>x.raw_data?.sha256===r.sha256):null);
 const meta={kind:'base_resume',bucket:r.bucket,key:same&&same.name!==name?same.raw_data?.key:r.key,file_name:r.file_name,original_file_name:r.original_file_name,content_type:r.content_type,
  label:r.label,as_of:r.as_of,byte_size:r.byte_size,sha256:r.sha256,request_id:a.request_id,registered_at:new Date().toISOString(),
  ...(r.text?{text:r.text,text_chars:r.text.length}:{})};
 const drop=v=>Object.fromEntries(Object.entries(v).filter(([,x])=>x!=null));
 let row,action;
 if(same){
  // Keep what is stored and add what is new; a second registration never erases the text or hash.
  const merged={...same.raw_data,...drop(meta),key:same.raw_data?.key||meta.key,file_name:same.raw_data?.file_name||meta.file_name};
  [row]=await tx`update career.source set raw_data=${tx.json(merged)} where id=${same.id} and person_id=${p} returning id::text as id,name,locator,raw_data`;
  action=same.name===name?'updated':'duplicate';
 }else{
  [row]=await tx`insert into career.source(person_id,name,source_type,locator,raw_data) values(${p},${name},'resume',${r.key},${tx.json(drop(meta))}) returning id::text as id,name,locator,raw_data`;
  action='created';
 }
 await tx`insert into career.change_log(person_id,entity_type,entity_id,change_type,summary,source_context)
  values(${p},'source',${row.id},${action==='created'?'base_resume_registered':'base_resume_updated'},${`Base résumé ${row.name}${r.label?` (${r.label})`:''}${r.text?`, ${r.text.length} characters of text`:''}`.slice(0,500)},${`register_base_resume ${a.request_id}`.slice(0,500)})`;
 return {contract:BASE_RESUME_CONTRACT,person_id:p,action,source:baseResumeView(row),upload_requested:r.upload,
  ...(action==='duplicate'?{duplicate_of:row.id,action_hint:'This file (same sha256) is already registered; use that source name in save_career_evidence.'}:{})};
}

export function baseResumeView(row,{includeText=false}={}){
 const d=row.raw_data||{};
 return {source_id:row.id,source_name:row.name,bucket:d.bucket||RESUME_BUCKET_DEFAULT,key:d.key||row.locator||null,file_name:d.file_name||null,content_type:d.content_type||null,
  label:d.label||null,as_of:d.as_of||null,byte_size:d.byte_size??null,sha256:d.sha256||null,text_chars:d.text_chars??(d.text?d.text.length:0),registered_at:d.registered_at||null,
  ...(includeText?{text:d.text||null}:{})};
}

export async function readBaseResumes(sql,a){
 const rows=await sql`select id::text as id,name,locator,raw_data from career.source where person_id=${a.person_id} and source_type='resume' order by id limit ${BASE_RESUME_LIMITS.list}`;
 return {contract:BASE_RESUME_CONTRACT,person_id:a.person_id,rows:rows.map(r=>baseResumeView(r,{includeText:a.include_text===true}))};
}

// Upload and download links, signed after the transaction so a replayed request gets a fresh link and the
// operation receipt never stores one. `get` reads the function environment.
export async function attachUploadLink(result,get,now=new Date()){
 if(!result?.upload_requested||!result.source?.key)return result;
 const storage=storageConfig(get);
 const key=result.source.key;
 if(!storage||!SAFE_KEY.test(key)||!key.startsWith(result.person_id+'/'))return {...result,upload:{available:false,reason:'resume_storage_unavailable',
  action:'The résumé is registered without a stored file. Keep its text in the registration; the file stays with the person (never in the repository).'}};
 const url=await presignUrl({...storage,method:'PUT',bucket:result.source.bucket,key,expires:RESUME_UPLOAD_SECONDS,now});
 return {...result,upload:{available:true,method:'PUT',url,headers:{'Content-Type':result.source.content_type},expires_at:new Date(now.getTime()+RESUME_UPLOAD_SECONDS*1000).toISOString(),
  how:"With a shell: curl -X PUT -H 'Content-Type: <content type>' --data-binary @<file> '<url>'. In a chat without a shell, skip the upload: the registered text is enough for onboarding."}};
}

// ---- S3 SigV4 query signing (Web Crypto only; runs on Deno and Node 24) ----
// The same algorithm as applygo-dashboard-api/resume-link.mjs presignGet; resume-upload.test.mjs checks that
// both give the same GET link, so the two copies cannot drift.
export function storageConfig(get){
 const c={endpoint:get('AWS_ENDPOINT_URL_S3'),region:get('AWS_REGION'),accessKeyId:get('AWS_ACCESS_KEY_ID'),secretAccessKey:get('AWS_SECRET_ACCESS_KEY')};
 return Object.values(c).every(v=>typeof v==='string'&&v)?c:null;
}
const te=new TextEncoder();
const hex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
async function hmac(key,data){
 const k=await crypto.subtle.importKey('raw',typeof key==='string'?te.encode(key):key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return new Uint8Array(await crypto.subtle.sign('HMAC',k,te.encode(data)));
}
const sha256=async s=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',te.encode(s))));
// Path-style (/bucket/key), as Neon storage requires. Only the host header is signed.
export async function presignUrl({method='GET',endpoint,region,accessKeyId,secretAccessKey,bucket,key,expires=RESUME_UPLOAD_SECONDS,now=new Date()}){
 if(!['GET','PUT'].includes(method))throw new Error('unsupported_presign_method');
 const u=new URL(endpoint),segments=[...(bucket?[bucket]:[]),...String(key).split('/')];
 const path='/'+segments.map(enc).join('/');
 const amzDate=now.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,''),day=amzDate.slice(0,8),scope=`${day}/${region}/s3/aws4_request`;
 const query=[['X-Amz-Algorithm','AWS4-HMAC-SHA256'],['X-Amz-Credential',`${accessKeyId}/${scope}`],['X-Amz-Date',amzDate],['X-Amz-Expires',String(expires)],['X-Amz-SignedHeaders','host']]
  .map(([k,v])=>[enc(k),enc(v)]).sort((a,b)=>a[0]<b[0]?-1:1).map(([k,v])=>`${k}=${v}`).join('&');
 const canonical=[method,path,query,`host:${u.host}\n`,'host','UNSIGNED-PAYLOAD'].join('\n');
 const toSign=['AWS4-HMAC-SHA256',amzDate,scope,await sha256(canonical)].join('\n');
 let k=await hmac('AWS4'+secretAccessKey,day);
 for(const part of [region,'s3','aws4_request'])k=await hmac(k,part);
 return `${u.origin}${path}?${query}&X-Amz-Signature=${hex(await hmac(k,toSign))}`;
}
