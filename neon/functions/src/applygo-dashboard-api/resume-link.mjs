// Fresh download links for the resume PDF stored for a job (Neon Object Storage, private bucket).
// The dashboard asks for a link when the owner clicks, so a link on the page never goes stale.
// Signing is S3 SigV4 query authentication with Web Crypto only (Deno and Node 24), using the
// storage credentials Neon injects into the function (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
// AWS_ENDPOINT_URL_S3, AWS_REGION).

export const RESUME_LINK_SECONDS=900;
export const RESUME_BUCKET_DEFAULT='applygo-resumes';
const SAFE_KEY=/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,511}$/;
const BUCKET=/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

const te=new TextEncoder();
const hex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
async function hmac(key,data){
 const k=await crypto.subtle.importKey('raw',typeof key==='string'?te.encode(key):key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return new Uint8Array(await crypto.subtle.sign('HMAC',k,te.encode(data)));
}
const sha256=async s=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',te.encode(s))));

// Presigned GET. Path-style (/bucket/key) unless bucket is empty, as Neon storage requires.
export async function presignGet({endpoint,region,accessKeyId,secretAccessKey,bucket,key,expires=RESUME_LINK_SECONDS,now=new Date()}){
 const u=new URL(endpoint),segments=[...(bucket?[bucket]:[]),...String(key).split('/')];
 const path='/'+segments.map(enc).join('/');
 const amzDate=now.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,''),day=amzDate.slice(0,8),scope=`${day}/${region}/s3/aws4_request`;
 const query=[['X-Amz-Algorithm','AWS4-HMAC-SHA256'],['X-Amz-Credential',`${accessKeyId}/${scope}`],['X-Amz-Date',amzDate],['X-Amz-Expires',String(expires)],['X-Amz-SignedHeaders','host']]
  .map(([k,v])=>[enc(k),enc(v)]).sort((a,b)=>a[0]<b[0]?-1:1).map(([k,v])=>`${k}=${v}`).join('&');
 const canonical=['GET',path,query,`host:${u.host}\n`,'host','UNSIGNED-PAYLOAD'].join('\n');
 const toSign=['AWS4-HMAC-SHA256',amzDate,scope,await sha256(canonical)].join('\n');
 let k=await hmac('AWS4'+secretAccessKey,day);
 for(const part of [region,'s3','aws4_request'])k=await hmac(k,part);
 return `${u.origin}${path}?${query}&X-Amz-Signature=${hex(await hmac(k,toSign))}`;
}

export function storageConfig(get){
 const c={endpoint:get('AWS_ENDPOINT_URL_S3'),region:get('AWS_REGION'),accessKeyId:get('AWS_ACCESS_KEY_ID'),secretAccessKey:get('AWS_SECRET_ACCESS_KEY')};
 return Object.values(c).every(v=>typeof v==='string'&&v)?c:null;
}

// The stored object for one job of a person the device may see, or null. The key must live under the
// person's own prefix, so a job row cannot point the signer at another person's files.
export async function storedResume(sql,deviceHash,personId,jobId){
 const [row]=await sql`select j.description_snapshot->>'_resume_pdf_key' as key,j.description_snapshot->>'_resume_pdf_bucket' as bucket
  from career.job_posting j
  join career.dashboard_access a on a.person_id=j.person_id and a.token_hash=${deviceHash} and a.active=true
  join career.dashboard_device d on d.credential_hash=a.token_hash and d.active=true
  where j.id=${jobId}::uuid and j.person_id=${personId}`;
 if(!row)return {error:'job_not_found'};
 const key=String(row.key||''),bucket=String(row.bucket||RESUME_BUCKET_DEFAULT);
 if(!key)return {error:'resume_pdf_not_stored'};
 if(!SAFE_KEY.test(key)||key.includes('..')||!key.startsWith(personId+'/')||!BUCKET.test(bucket))return {error:'resume_pdf_not_stored'};
 return {key,bucket};
}
