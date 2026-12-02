'use strict';
const assert = require('node:assert/strict');

async function verify(origin,password) {
  const evidence=[];
  async function login(name,route='/login',organizationId) {
    const body = new URLSearchParams({email:name+'@staging.example.invalid',password});
    if (organizationId) body.set('organization_id',String(organizationId));
    const res = await fetch(origin+route,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded','x-forwarded-proto':'https'},body});
    assert.equal(res.status,302,'Native login should redirect');
    const cookies=res.headers.getSetCookie();
    assert.ok(cookies.some(x=>/HttpOnly/i.test(x)&&/Secure/i.test(x)), 'Native session cookie must be secure');
    return cookies.map(x=>x.split(';')[0]).join('; ');
  }
  async function get(route,cookie) { return fetch(origin+route,{redirect:'manual',headers:{'x-forwarded-proto':'https',...(cookie?{cookie}:{})}}); }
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
  return evidence;
}
module.exports={verify};
