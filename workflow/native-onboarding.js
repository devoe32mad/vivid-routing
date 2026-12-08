'use strict';
const crypto=require('node:crypto');
const {fail,access,id}=require('./access');

// Called inside the native approval transaction, after request and location checks.
// A name/email match is not proof that two sponsorships belong to one advertiser.
async function connectAdvertiser(client,request,organizationId,customerId){
 const selected=request.created_advertiser_id;
 let advertiserId;
 if(selected!=null){
  const result=await client.query('SELECT id,customer_id FROM advertisers WHERE id=$1 AND organization_id=$2 AND COALESCE(is_active,true) FOR UPDATE',[selected,organizationId]);
  const a=result.rows[0];
  if(!a)throw fail('The selected sponsor is no longer available in this organization.',409);
  if(a.customer_id!=null&&Number(a.customer_id)!==Number(customerId))throw fail('The selected sponsor belongs to a different advertiser account. Review the request before approving.',409);
  const conflicting=await client.query("SELECT id FROM organization_advertising_requests WHERE organization_id=$1 AND created_advertiser_id=$2 AND created_vivid_user_id IS NOT NULL AND created_vivid_user_id<>$3 AND lower(trim(status))='approved' LIMIT 1",[organizationId,selected,customerId]);
  if(conflicting.rows.length)throw fail('The selected sponsor has a different approved advertiser account. Review the request before approving.',409);
  await client.query('UPDATE advertisers SET customer_id=$1 WHERE id=$2 AND organization_id=$3 AND customer_id IS NULL',[customerId,selected,organizationId]);
  advertiserId=Number(a.id);
 }else{
  const result=await client.query(`INSERT INTO advertisers(customer_id,organization_id,name,contact_name,contact_email,contact_phone,website,relationship_status,is_active)
   VALUES($1,$2,$3,$4,$5,$6,$7,'Active',true) RETURNING id`,[customerId,organizationId,request.business_name,request.contact_name,request.email,request.phone,request.website||null]);
  advertiserId=Number(result.rows[0].id);
 }
 await client.query('UPDATE organization_advertising_requests SET created_advertiser_id=$1 WHERE id=$2 AND organization_id=$3',[advertiserId,request.id,organizationId]);
 return advertiserId;
}
function csrf(req){return req.session.nativeSetupCsrf||(req.session.nativeSetupCsrf=crypto.randomBytes(24).toString('hex'));}
function validCsrf(req){const supplied=String(req.body?.csrf||''),expected=req.session?.nativeSetupCsrf;return /^[a-f0-9]{48}$/.test(supplied)&&typeof expected==='string'&&expected.length===supplied.length&&crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected));}
// The original approval handler still performs its transactional validation.
// This additional boundary rechecks active membership and the form session first.
function guard(app,{q}){
 app.post('/org-advertising-request/:requestId/approve',async(req,res,next)=>{
  try{
   if(!validCsrf(req))throw fail('Reload the request before approving.');
   const scope=await access(req,q);
   if(!scope.canEdit)throw fail('Your account has read-only access.');
   const r=(await q('SELECT location_id FROM organization_advertising_requests WHERE id=$1 AND organization_id=$2',[id(req.params.requestId),scope.organizationId])).rows[0];
   if(!r||!scope.allowedLocationIds.includes(Number(r.location_id)))throw fail('Request not found in your permitted locations.',404);
   if(!scope.hasOrganizationWideAccess){
    const permitted=(await q('SELECT 1 FROM location_users WHERE organization_id=$1 AND space_id=$2 AND user_id=$3 AND COALESCE(is_active,true) AND can_manage_contracts=true',[scope.organizationId,r.location_id,scope.actor])).rows.length;
    if(!permitted)throw fail('You do not have permission to approve requests for this location.');
   }
   next();
  }catch(e){res.status(e.status||500).send(e.status?e.message:'Unable to check approval access.');}
 });
}
function once(source,before,after){if(source.split(before).length!==2)throw Error('Native onboarding source boundary changed.');return source.replace(before,after);}
function section(source,start,end,edit){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);if(a<0||b<0)throw Error('Native onboarding route boundary changed.');return source.slice(0,a)+edit(source.slice(a,b))+source.slice(b);}
function install(source){
 const marker='// NATIVE_SPONSOR_HANDOFF_V1';if(source.includes(marker))return source;
 const formStart=source.indexOf('  action="/org-advertising-request/${request.request_id}/approve"');
 const formEnd=source.indexOf('>\n',formStart);if(formStart<0||formEnd<0)throw Error('Native approval form boundary changed.');
 source=source.slice(0,formEnd+2)+'  <input type="hidden" name="csrf" value="${require("./workflow/native-onboarding").csrf(req)}">\n'+source.slice(formEnd+2);
 source=section(source,'app.post(\n  "/org-advertising-request/:requestId/approve",','require("./org-inventory-hierarchy")',s=>{
  const start=s.indexOf('// Connect approved marketplace sponsors to the existing organization CRM.');
  const end=s.indexOf('const existingContractResult =',start);if(start<0||end<0)throw Error('Native advertiser link boundary changed.');
  s=s.slice(0,start)+marker+'\nconst sponsorAdvertiserId = await require("./workflow/native-onboarding").connectAdvertiser(client,advertisingRequest,organizationId,vividUserId);\n\n'+s.slice(end);
  return once(s,'.status(500)\n        .send(\n          "Unable to approve Advertising Request: " +\n          err.message\n        );','.status(err.status || 500)\n        .send(err.status ? err.message : "Unable to approve the advertising request. Please try again.");');
 });
 source=section(source,'app.get(\n  "/vivid-account-setup/:token",','/*\n=========================================================\nSAVE VIVID MARKETPLACE PASSWORD',s=>{
  s=once(s,'AND r.created_vivid_user_id IS NOT NULL',"AND r.created_vivid_user_id IS NOT NULL\n            AND u.role='customer' AND COALESCE(u.account_status,'active')='active'\n            AND EXISTS(SELECT 1 FROM organizations o WHERE o.id=r.organization_id AND COALESCE(o.is_active,true))");
  const form='              <label>\n                Email Address';
  s=once(s,form,'              <input type="hidden" name="csrf" value="${require("./workflow/native-onboarding").csrf(req)}">\n'+form);
  const begin=s.indexOf('      /*\n        Use the same Vivid Core session structure');
  const end=s.indexOf('\n    } catch (err)',begin);if(begin<0||end<0)throw Error('Native existing account handoff boundary changed.');
  // Opening email (including a scanner GET) must never authenticate an existing account.
  s=s.slice(0,begin)+`      return res.send(marketplacePage("Continue Your Advertising Setup", \`<main class="marketplace-wrap"><section class="marketplace-card"><h1>Continue your advertising setup</h1><p>Use your existing Vivid advertiser login to continue with this placement.</p><a class="marketplace-btn" href="/admin/new-location?marketplace_request_id=\${setup.request_id}">Continue to advertiser sign-in</a></section></main>\`));\n`+s.slice(end);
  return s;
 });
 source=section(source,'app.post(\n  "/vivid-account-setup/:token",','app.get(\n  "/org-opportunities/bulk-template",',s=>{
  s=once(s,'    const client = await pool.connect();','    if (!require("./workflow/native-onboarding").validCsrf(req)) return res.status(403).send("Reopen your setup link before submitting the form.");\n    const client = await pool.connect();');
  s=once(s,'if (password.length < 8)', 'if (password.length < 8 || password.length > 512)');
  s=once(s,'AND r.created_vivid_user_id IS NOT NULL',"AND r.created_vivid_user_id IS NOT NULL\n              AND u.role='customer' AND COALESCE(u.account_status,'active')='active'\n              AND u.password_created_at IS NULL\n              AND EXISTS(SELECT 1 FROM organizations o WHERE o.id=r.organization_id AND COALESCE(o.is_active,true))");
  s=once(s,'      delete req.session.orgUser;', '      await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));\n      delete req.session.orgUser;');
  s=once(s,'        id: setup.vivid_user_id,','        id: setup.vivid_user_id,\n        login_user_id: setup.vivid_user_id,\n        advertiser_customer_id: setup.vivid_user_id,');
  return s;
 });
 return source;
}
module.exports={connectAdvertiser,csrf,validCsrf,guard,install};
