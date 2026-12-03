'use strict';
const assert = require('node:assert/strict');

async function verify(origin,password,fixture) {
  const evidence=[];
  async function login(name,route='/login',organizationId) {
    const body = new URLSearchParams({email:name+'@staging.example.invalid',password});
    if (organizationId) body.set('organization_id',String(organizationId));
    const res = await fetch(origin+route,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded','x-forwarded-proto':'https'},body});
    // Wait for the whole redirect response: express-session persists the session before its final byte.
    await res.arrayBuffer();
    assert.equal(res.status,302,'Native login should redirect');
    const cookies=res.headers.getSetCookie();
    assert.ok(cookies.some(x=>/HttpOnly/i.test(x)&&/Secure/i.test(x)), 'Native session cookie must be secure');
    return cookies.map(x=>x.split(';')[0]).join('; ');
  }
  async function get(route,cookie) { const res=await fetch(origin+route,{redirect:'manual',headers:{'x-forwarded-proto':'https',...(cookie?{cookie}:{})}}); await res.clone().arrayBuffer(); return res; }
  const anonymous=await get('/my-setup');
  assert.equal(anonymous.status,302); evidence.push('anonymous-my-setup-denied');
  const admin=await login('platform');
  const adminPage=await get('/platform-admin',admin);assert.equal(adminPage.status,200);assert.match(await adminPage.text(),/Platform Admin/);evidence.push('native-platform-admin-login');
  const sponsor=await login('sponsor-a');
  const setup=await get('/my-setup',sponsor);assert.equal(setup.status,200);assert.match(await setup.text(),/My Setup/);evidence.push('native-advertiser-my-setup');
  const sponsorAdmin=await get('/platform-admin',sponsor);
  // The current native requireSuperAdmin responds with a 200 denial body.
  // Preserve that baseline while requiring an actual denial, never an admin page.
  const sponsorAdminBody=await sponsorAdmin.text();
  assert.ok([302,403].includes(sponsorAdmin.status)||(sponsorAdmin.status===200&&sponsorAdminBody.trim()==='Access denied'),'Advertiser must not receive the admin page');
  evidence.push('advertiser-admin-denied');
  const owner=await login('owner-a','/org-login',1);
  const own=await get('/org-organization/1',owner);assert.equal(own.status,200);assert.match(await own.text(),/Synthetic School A/);evidence.push('native-organization-login');
  for (const name of ['manager-a','reader-a']) {
    const member=await login(name,'/org-login',1);
    const page=await get('/org-organization/1',member);assert.equal(page.status,200);
    assert.match(await page.text(),/Synthetic School A/);evidence.push(name+'-native-login');
    const foreign=await get('/org-organization/2',member);assert.equal(foreign.status,403);evidence.push(name+'-foreign-organization-denied');
  }
  const wrongOrg=await fetch(origin+'/org-login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded','x-forwarded-proto':'https'},body:new URLSearchParams({email:'owner-a@staging.example.invalid',password,organization_id:'2'})});
  assert.equal(wrongOrg.status,403);evidence.push('foreign-organization-login-denied');
  const blocked=await get('/test-email',admin);assert.equal(blocked.status,403);evidence.push('test-email-disabled');
  const maintenance=await get('/init-db',admin);assert.equal(maintenance.status,403);evidence.push('native-maintenance-disabled');
  if(fixture){
    const base='?organization_id='+fixture.org;
    const pipeline=await get('/org-sponsors'+base,owner);assert.equal(pipeline.status,200);
    const body=await pipeline.text();
    for(const sponsorId of fixture.sponsorIds.slice(0,2))assert.ok(body.includes('/org-sponsors/'+sponsorId+'?'),'Stable sponsor ID link missing');
    assert.ok(body.includes('/org-sales-reps?')&&body.includes('/org-revenue-pipeline?'));evidence.push('workflow-stable-sponsor-cards');
    const mgr=await login('manager-a','/org-login',fixture.org);
    const allowed=await get('/org-sponsors/'+fixture.sponsorIds[0]+base,mgr);assert.equal(allowed.status,200);
    const scopedBody=await allowed.text();assert.ok(!scopedBody.includes('Synthetic shared-location opportunity'));evidence.push('workflow-shared-location-record-hidden');
    assert.equal((await get('/org-sponsors/'+fixture.sponsorIds[1]+base,mgr)).status,404);evidence.push('workflow-foreign-location-record-denied');
    assert.equal((await get('/org-sponsors'+base+'&location_id='+fixture.hiddenLoc,mgr)).status,403);evidence.push('workflow-foreign-location-filter-denied');
    assert.equal((await get('/org-sponsors?organization_id='+fixture.foreignOrg,owner)).status,403);evidence.push('workflow-foreign-organization-denied');
    const reader=await login('reader-a','/org-login',fixture.org);
    const readonly=await get('/org-sponsors/'+fixture.sponsorIds[0]+base,reader);assert.equal(readonly.status,200);
    assert.ok(!/Save sales stage|Save follow-up/.test(await readonly.text()));evidence.push('workflow-read-only-controls');
    const denied=await fetch(origin+'/org-workflow/opportunity/'+fixture.ops[0]+base,{method:'POST',redirect:'manual',headers:{cookie:reader,'content-type':'application/x-www-form-urlencoded','x-forwarded-proto':'https'},body:new URLSearchParams({stage:'Won',csrf:'invalid',version:'invalid'})});
    assert.equal(denied.status,403);evidence.push('workflow-unsafe-write-denied');
    const rep=await get('/org-sales-reps'+base,owner);assert.equal(rep.status,200);assert.match(await rep.text(),/Sales Rep Report/);evidence.push('workflow-native-sales-rep-report');
    const revenue=await get('/org-revenue-pipeline'+base,owner);assert.equal(revenue.status,200);assert.match(await revenue.text(),/Revenue Pipeline/);evidence.push('workflow-native-revenue-pipeline');
    const adminOverview=await get('/org-organization/'+fixture.org+'?organization_id='+fixture.org,admin);assert.equal(adminOverview.status,200);assert.match(await adminOverview.text(),/Sponsors &amp; Pipeline/);evidence.push('workflow-platform-admin-overview');
    const approvalPath='/org-advertising-request/'+fixture.request;
    const approvalPage=await get(approvalPath,owner);assert.equal(approvalPage.status,200);
    assert.match(await approvalPage.text(),/name="csrf" value="[a-f0-9]{48}"/);evidence.push('native-approval-form-session-token');
    const approvalPost=async(cookie,csrf)=>{const response=await fetch(origin+approvalPath+'/approve',{method:'POST',redirect:'manual',headers:{cookie,'content-type':'application/x-www-form-urlencoded','x-forwarded-proto':'https'},body:new URLSearchParams({csrf,contract_start_date:'2026-12-01',contract_end_date:'2027-11-30',billing_frequency:'Annual'})});await response.arrayBuffer();return response;};
    assert.equal((await approvalPost(owner,'invalid')).status,403);evidence.push('native-approval-csrf-denied');
    const readOnlyApproval=await get(approvalPath,reader);assert.equal(readOnlyApproval.status,200);
    const readerApprovalToken=(await readOnlyApproval.text()).match(/name="csrf" value="([a-f0-9]{48})"/)[1];
    assert.equal((await approvalPost(reader,readerApprovalToken)).status,403);evidence.push('native-approval-readonly-denied');
    evidence.push(...await require('./verify-campaign').verifyCampaign({origin,fixture,get,owner,reader,mgr}));
    evidence.push(...await require('./verify-discovery').verifyDiscovery({origin,fixture,get,owner,reader,mgr}));
  }
  return evidence;
}
module.exports={verify};
