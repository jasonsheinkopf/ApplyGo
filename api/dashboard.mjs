const headers = {'content-type':'application/json; charset=utf-8','cache-control':'no-store, max-age=0','pragma':'no-cache','x-content-type-options':'nosniff'};
const error = (status, message) => Response.json({error:message}, {status, headers});

async function boundedBody(body, limit) {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new Error('body_limit'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export default {
  async fetch(request) {
    if (!['GET','POST'].includes(request.method)) return error(405,'method_not_allowed');
    let target;
    try {
      // APPLYGO_DASHBOARD_API_URL: the Neon Functions `dashboardapi` URL (origin only).
      const base = new URL(process.env.APPLYGO_DASHBOARD_API_URL);
      const host = /^[a-z0-9-]+\.compute\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/;
      if (base.protocol !== 'https:' || !host.test(base.hostname) || base.username || base.password || base.port || base.pathname !== '/' || base.search || base.hash) throw new Error('invalid_backend');
      target = new URL('/',base);
      target.search = new URL(request.url).search;
    } catch { return error(503,'dashboard_backend_not_configured'); }
    const forwarded = new Headers();
    const authorization = request.headers.get('authorization');
    if (authorization) forwarded.set('authorization',authorization);
    let body;
    if (request.method === 'POST') {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return error(415,'json_required');
      forwarded.set('content-type','application/json');
      try { body = await boundedBody(request.body,64 * 1024); }
      catch { return error(413,'request_too_large'); }
    }
    try {
      const upstream = await fetch(target,{method:request.method,headers:forwarded,body,cache:'no-store',redirect:'manual',signal:AbortSignal.any([request.signal,AbortSignal.timeout(20000)])});
      if (upstream.status >= 300 && upstream.status < 400) { await upstream.body?.cancel(); return error(502,'unexpected_dashboard_redirect'); }
      if (!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type') || '')) { await upstream.body?.cancel(); return error(502,'invalid_dashboard_response'); }
      const bytes = await boundedBody(upstream.body,2 * 1024 * 1024);
      return new Response(bytes,{status:upstream.status,headers});
    } catch { return error(502,'dashboard_upstream_unavailable'); }
  }
};
