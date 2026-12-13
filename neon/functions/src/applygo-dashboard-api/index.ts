import { dashboardData, VIEWS, pageNumber } from "./dashboard-data.mjs";
import { rpc, refreshDatabase, sql } from "../../runtime-db.mjs";
import { touchDashboardDevice } from "./device-seen.mjs";
import { NETWORK_ACTIONS, NETWORK_ERROR_STATUS, NETWORK_ERROR_MESSAGES } from "./networking.mjs";
import { presignGet, storageConfig, storedResume, RESUME_LINK_SECONDS } from "./resume-link.mjs";
import { JOB_TAG_ACTIONS, JOB_TAG_ERROR_STATUS, JOB_TAG_ERROR_MESSAGES, jobTagRequest, jobTagWrite } from "./job-tag-write.mjs";
import { FEEDBACK_REASONS, NOTE_LIMIT, feedbackReasonText, FEEDBACK_ERROR_STATUS, FEEDBACK_ERROR_MESSAGES, APPROVAL_DECISIONS, APPROVAL_ERROR_STATUS, APPROVAL_ERROR_MESSAGES, PROMOTE_NOTE_LIMIT, PROMOTE_ERROR_STATUS, PROMOTE_ERROR_MESSAGES } from "./approval.mjs";

// Same RPCs PostgREST exposed to the service role, called on the canonical database.
const db={rpc:(name:string,args:Record<string,unknown>)=>rpc(name,args,{json:["p_metadata"]})};
const H={
  "Cache-Control":"no-store, max-age=0",
  "Pragma":"no-cache",
  "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer",
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Methods":"GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info"
};
// Dashboard job actions. "applied" records the owner's own submission statement (playbooks/applications/application-state.md).
const FEEDBACK_TYPES=["pass","invalid","applied"];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const J=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{...H,"Content-Type":"application/json; charset=utf-8"}});

async function hash(v:string){
  const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,"0")).join("");
}

function randomToken(bytes=32){
  const a=new Uint8Array(bytes);
  crypto.getRandomValues(a);
  let s="";
  for(const b of a)s+=String.fromCharCode(b);
  return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}

function bearer(req:Request){
  const auth=req.headers.get("authorization")||"";
  return auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()||"";
}

Deno.serve(async req=>{
  try{
    if(req.method==="OPTIONS")return new Response(null,{status:204,headers:H});
    await refreshDatabase();

    if(req.method==="POST"){
      let body:any={};
      try{body=await req.json()}catch{return J({error:"invalid_json"},400)}

      if(body?.action==="pair"){
        const code=typeof body.code==="string"?body.code.trim():"";
        if(!code)return J({error:"pairing_code_required"},400);

        const deviceToken=randomToken(32);
        const {data,error}=await db.rpc("exchange_dashboard_pairing_code",{
          p_code_hash:await hash(code),
          p_device_hash:await hash(deviceToken),
          p_device_label:typeof body.device_label==="string"?body.device_label.slice(0,120):null,
          p_metadata:{user_agent:(req.headers.get("user-agent")||"").slice(0,300)}
        });
        if(error)throw error;
        if(!data?.ok)return J({error:"invalid_or_expired_pairing_link"},401);
        return J({
          ok:true,
          device_token:deviceToken,
          device_id:data.device_id,
          person_ids:data.person_ids,
          pairing_expires_at:data.pairing_expires_at
        });
      }

      // Applied, Pass, Invalid and Dismiss. Only an owner grant may write (migration 030): a viewer device gets 403
      // owner_required. As for approvals the database is the only check, so this works before 030 is applied.
      if(body?.action==="job_feedback"){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const personId=typeof body.person_id==="string"?body.person_id.trim():"";
        const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
        const feedbackType=typeof body.feedback_type==="string"?body.feedback_type.trim().toLowerCase():"";
        const reason=typeof body.reason==="string"?body.reason.slice(0,4000):"";
        // Pass/Invalid reason chips (migration 015): a fixed code plus an optional note.
        const reasonCode=typeof body.reason_code==="string"?body.reason_code.trim():"";
        const note=typeof body.note==="string"?body.note.trim().slice(0,NOTE_LIMIT):"";
        if(!personId||!jobId||!FEEDBACK_TYPES.includes(feedbackType))return J({error:"invalid_feedback_request"},400);
        if(!UUID.test(jobId))return J({error:"invalid_job_id"},400);
        if(reasonCode&&(feedbackType==="applied"||!Object.hasOwn(FEEDBACK_REASONS,reasonCode)))return J({error:"invalid_reason_code"},400);
        const deviceHash=await hash(token);
        const legacy=(text:string)=>db.rpc("applygo_dashboard_job_feedback_for_device",{
          p_device_hash:deviceHash,
          p_person_id:personId,
          p_job_id:jobId,
          p_feedback_type:feedbackType,
          p_reason:text
        });
        let {data,error}=reasonCode?await db.rpc("applygo_dashboard_job_feedback_with_reason_for_device",{
          p_device_hash:deviceHash,
          p_person_id:personId,
          p_job_id:jobId,
          p_feedback_type:feedbackType,
          p_reason_code:reasonCode,
          p_note:note||null
        }):await legacy(reason||note);
        // Before migration 015 is applied the reason function is missing (42883): keep the readable reason text.
        if(reasonCode&&(error as any)?.code==="42883")({data,error}=await legacy(feedbackReasonText(reasonCode,note)));
        if(error)throw error;
        if(!data)return J({error:"device_not_authorized"},401);
        if(!data.ok){
          const message=(FEEDBACK_ERROR_MESSAGES as Record<string,string>)[data.error];
          return J(message?{...data,message}:data,(FEEDBACK_ERROR_STATUS as Record<string,number>)[data.error]||400);
        }
        return J(data);
      }

      // Approval for applying (migration 015): approve or "not now" on a recommended job, at most 5 approvals a day.
      // Only an owner grant may decide (migration 029): a viewer device gets 403 owner_required. The database is the
      // only check, so this works unchanged against a database where 029 is not yet applied.
      if(body?.action==="apply_approval"){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const personId=typeof body.person_id==="string"?body.person_id.trim():"";
        const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
        const decision=typeof body.decision==="string"?body.decision.trim():"";
        if(!personId||!Object.hasOwn(APPROVAL_DECISIONS,decision))return J({error:"invalid_approval_request"},400);
        if(!UUID.test(jobId))return J({error:"invalid_job_id"},400);
        const {data,error}=await db.rpc("applygo_dashboard_apply_approval_for_device",{
          p_device_hash:await hash(token),
          p_person_id:personId,
          p_job_id:jobId,
          p_decision:APPROVAL_DECISIONS[decision as keyof typeof APPROVAL_DECISIONS]
        });
        if(error)throw error;
        if(!data)return J({error:"device_not_authorized"},401);
        if(!data.ok){
          const status=(APPROVAL_ERROR_STATUS as Record<string,number>)[data.error]||400;
          return J({...data,message:(APPROVAL_ERROR_MESSAGES as Record<string,string>)[data.error]||"Could not save the approval."},status);
        }
        return J(data);
      }

      // Near Misses "Move to Jobs" (migration 021): a held-back job becomes recommended, with who, when and why
      // logged on the job and a tailored resume queued. Same device token and person grant as apply_approval, and
      // like it only an owner grant may move a job (migration 030: 403 owner_required for a viewer).
      if(body?.action==="near_miss_promote"){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const personId=typeof body.person_id==="string"?body.person_id.trim():"";
        const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
        const reason=typeof body.reason==="string"?body.reason.trim().slice(0,PROMOTE_NOTE_LIMIT):"";
        if(!personId)return J({error:"invalid_promote_request"},400);
        if(!UUID.test(jobId))return J({error:"invalid_job_id"},400);
        const {data,error}=await db.rpc("applygo_dashboard_promote_job_for_device",{
          p_device_hash:await hash(token),
          p_person_id:personId,
          p_job_id:jobId,
          p_reason:reason||null
        });
        // Before migration 021 is applied the function is missing (42883).
        if((error as any)?.code==="42883")return J({error:"promote_unavailable",message:"Move to Jobs is not enabled yet."},503);
        if(error)throw error;
        if(!data)return J({error:"device_not_authorized"},401);
        if(!data.ok){
          const status=(PROMOTE_ERROR_STATUS as Record<string,number>)[data.error]||400;
          return J({...data,message:(PROMOTE_ERROR_MESSAGES as Record<string,string>)[data.error]||"Could not move the job."},status);
        }
        return J(data);
      }

      // A fresh, short-lived link to the exact resume PDF stored for a job, signed on demand so the page never
      // holds an expired link. Same device token and person grant as the dashboard views.
      if(body?.action==="resume_pdf"){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const personId=typeof body.person_id==="string"?body.person_id.trim():"";
        const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
        if(!personId||!UUID.test(jobId))return J({error:"invalid_resume_request"},400);
        const found=await storedResume(sql,await hash(token),personId,jobId);
        if(found.error)return J({error:found.error},found.error==="job_not_found"?404:409);
        const storage=storageConfig(name=>Deno.env.get(name));
        if(!storage)return J({error:"resume_storage_unavailable"},503);
        const url=await presignGet({...storage,bucket:found.bucket,key:found.key,expires:RESUME_LINK_SECONDS});
        return J({url,expires_at:new Date(Date.now()+RESUME_LINK_SECONDS*1000).toISOString()});
      }

      // Alumni networking status changes (#1377): same device token, person grant and person scope as job_feedback,
      // and only an owner grant may write (migration 030: 403 owner_required for a viewer).
      if(typeof body?.action==="string"&&Object.hasOwn(NETWORK_ACTIONS,body.action)){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const action=NETWORK_ACTIONS[body.action as keyof typeof NETWORK_ACTIONS];
        const personId=typeof body.person_id==="string"?body.person_id.trim():"";
        const contactId=typeof body.contact_id==="string"?body.contact_id.trim():"";
        const applicationId=typeof body.application_id==="string"?body.application_id.trim():"";
        const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
        if(!personId||!UUID.test(contactId))return J({error:"invalid_network_request"},400);
        if(action==="heads_up"&&!UUID.test(applicationId))return J({error:"invalid_network_request"},400);
        if(jobId&&!UUID.test(jobId))return J({error:"invalid_job_id"},400);
        const {data,error}=await db.rpc("applygo_dashboard_network_action_for_device",{
          p_device_hash:await hash(token),
          p_person_id:personId,
          p_action:action,
          p_contact_id:contactId,
          p_application_id:action==="heads_up"?applicationId:null,
          p_job_id:action==="heads_up"&&jobId?jobId:null
        });
        if(error)throw error;
        if(!data)return J({error:"device_not_authorized"},401);
        if(!data.ok){
          const message=(NETWORK_ERROR_MESSAGES as Record<string,string>)[data.error];
          return J(message?{...data,message}:data,(NETWORK_ERROR_STATUS as Record<string,number>)[data.error]||400);
        }
        return J(data);
      }

      // Add, edit or remove one of the person's own job tags (job-tag-write.mjs): same device token and person grant
      // as the other writes, and only an owner grant may write (403 owner_required for a viewer, as migration 030).
      // No migration: the write runs here, in one transaction, and is audited like update_job_tags.
      if(typeof body?.action==="string"&&Object.hasOwn(JOB_TAG_ACTIONS,body.action)){
        const token=bearer(req);
        if(!token)return J({error:"device_authorization_required"},401);
        const request=jobTagRequest(body);
        const refusal=(error:string)=>J({ok:false,error,message:(JOB_TAG_ERROR_MESSAGES as Record<string,string>)[error]||"Could not save the tag."},(JOB_TAG_ERROR_STATUS as Record<string,number>)[error]||400);
        if(request.error)return refusal(request.error);
        const data=await jobTagWrite(sql,await hash(token),request);
        if(!data)return J({error:"device_not_authorized"},401);
        if(!data.ok)return refusal(data.error);
        return J(data);
      }

      return J({error:"unsupported_action"},400);
    }

    if(req.method==="GET"){
      const token=bearer(req);
      if(!token)return J({error:"device_authorization_required"},401);
      const u=new URL(req.url);
      const view=u.searchParams.get("view") || "jobs",page=pageNumber(u.searchParams.get("page"));
      if(!VIEWS.has(view)||page===null)return J({error:"invalid_dashboard_view"},400);
      const deviceHash=await hash(token);
      const data=await dashboardData(sql,deviceHash,u.searchParams.get("person_id"),view,page,{
        age:u.searchParams.get("age") || "all",sort:u.searchParams.get("sort") || "new",
        query:u.searchParams.get("query") || "",filter:u.searchParams.get("filter") || "all",
        recommended:u.searchParams.get("recommended") || "",today:u.searchParams.get("today") || "",
        since:u.searchParams.get("since") || "",tag:u.searchParams.get("tag") || ""
      });
      if(!data)return J({error:"device_not_authorized"},401);
      // Last-seen bookkeeping never fails a request whose data is ready.
      await touchDashboardDevice(sql,deviceHash).catch(e=>console.error("applygo_dashboard_touch",e?.message||e));
      return J(data);
    }

    return new Response("Method Not Allowed",{status:405,headers:H});
  }catch(e){
    if((e as any)?.status===503)return J({error:"maintenance"},503);
    console.error("applygo_dashboard_api",e);
    return J({error:"dashboard_error"},500);
  }
});


