export function toolFailure(e:any) {
 const status=e?.status;
 if(status && status<500)return {error:e.message,retryable:false,...(e.details?{details:e.details}:{})};
 const code=String(e?.code||'');
 if(code==='P0001' || code.startsWith('23') || code.startsWith('22'))return {error:'database_validation_failed',retryable:false,code,action:'Inspect run readiness and correct the input; do not repeat unchanged.'};
 if(code.startsWith('42'))return {error:'database_contract_error',retryable:false,code};
 return {error:'applygo_operation_failed',retryable:true};
}
