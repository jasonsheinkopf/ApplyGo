import test from 'node:test';
import assert from 'node:assert/strict';
import proxy from '../dashboard.mjs';

const NEON='https://br-fixture-dashboardapi.compute.c-0.region.aws.neon.tech';
const withBackend=(t,value)=>{
  const previous=process.env.APPLYGO_DASHBOARD_API_URL;
  t.after(()=>{if(previous===undefined)delete process.env.APPLYGO_DASHBOARD_API_URL;else process.env.APPLYGO_DASHBOARD_API_URL=previous});
  if(value===undefined)delete process.env.APPLYGO_DASHBOARD_API_URL;else process.env.APPLYGO_DASHBOARD_API_URL=value;
};

test('same-origin proxy preserves upstream device authorization, pairing and privacy',async t=>{
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url.origin,NEON);
    assert.equal(url.pathname,'/');
    assert.equal(options.redirect,'manual');
    assert.equal(options.cache,'no-store');
    assert.equal(options.headers.get('cookie'),null);
    assert.equal(options.headers.get('x-secret'),null);
    if(options.method==='POST') {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)),{action:'pair_device',code:'synthetic'});
      return Response.json({ok:true,device_token:'synthetic'});
    }
    assert.equal(url.search,'?view=jobs&page=2&person_id=fixture');
    assert.equal(options.headers.get('authorization'),'Bearer synthetic');
    return Response.json({error:'device_not_authorized'},{status:401,headers:{'set-cookie':'must-not-forward','access-control-allow-origin':'*'}});
  });
  withBackend(t,NEON);
  const response=await proxy.fetch(new Request('https://fixture.invalid/api/dashboard?view=jobs&page=2&person_id=fixture',{headers:{authorization:'Bearer synthetic',cookie:'private','x-secret':'private'}}));
  assert.equal(response.status,401);
  assert.deepEqual(await response.json(),{error:'device_not_authorized'});
  assert.equal(response.headers.get('cache-control'),'no-store, max-age=0');
  assert.equal(response.headers.get('set-cookie'),null);
  assert.equal(response.headers.get('access-control-allow-origin'),null);
  const paired=await proxy.fetch(new Request('https://fixture.invalid/api/dashboard',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'pair_device',code:'synthetic'})}));
  assert.equal(paired.status,200);assert.equal((await paired.json()).ok,true);
});

test('proxy cannot be redirected, misconfigured or used to fetch arbitrary destinations',async t=>{
  withBackend(t,undefined);
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({error:'fixture'},{status:302}));
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard'))).status,503,'no backend configured');
  for(const url of ['http://br-x-dashboardapi.compute.c.neon.tech','https://evil.example','https://localhost','https://br-x.compute.c.neon.tech.evil.example','https://user:password@br-x-dashboardapi.compute.c.neon.tech','https://br-x-dashboardapi.compute.c.neon.tech/other','https://br-x-dashboardapi.compute.c.neon.tech:8443','https://example.supabase.co']){
    process.env.APPLYGO_DASHBOARD_API_URL=url;
    assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard'))).status,503,url);
  }
  assert.equal(fetch.mock.callCount(),0);
  process.env.APPLYGO_DASHBOARD_API_URL=NEON;
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard',{method:'DELETE'}))).status,405);
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard',{method:'POST',body:'text'}))).status,415);
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard?url=https://evil.invalid'))).status,502);
  assert.equal(fetch.mock.calls[0].arguments[0].origin,NEON);
  fetch.mock.mockImplementation(async()=>{throw new Error('sensitive backend details')});
  const failed=await proxy.fetch(new Request('https://fixture.invalid/api/dashboard'));
  assert.deepEqual(await failed.json(),{error:'dashboard_upstream_unavailable'});
  fetch.mock.mockImplementation(async()=>Response.json({large:'x'.repeat(2*1024*1024)}));
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard'))).status,502);
  assert.equal((await proxy.fetch(new Request('https://fixture.invalid/api/dashboard',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(65537)}))).status,413);
});
