'use strict';
// Explicit staff-confirmed bridge from a public marketplace inquiry to a
// reviewed Campaign Builder plan. No name-based merge or email delivery.
const {access,fail,id}=require('./access');
const {h,url}=require('./view');
const norm=v=>String(v??'').trim().toLowerCase();
async function request(q,s,requestId,{lock=false}={}){
 const r=(await q(`SELECT id,organization_id,location_id,opportunity_id,business_name,email,status,created_advertiser_id
 FROM organization_advertising_requests WHERE organization_id=$1 AND id=$2 AND location_id=ANY($3::int[]) ${lock?'FOR UPDATE':''}`,[s.organizationId,requestId,s.locationIds])).rows[0];
 if(!r)throw fail('Request not found in your permitted locations.',404);return r;
}
async function canLink(q,s,r){
 if(!s.canEdit)return false;if(s.hasOrganizationWideAccess)return true;
 return !!(await q('SELECT 1 FROM location_users WHERE organization_id=$1 AND space_id=$2 AND user_id=$3 AND COALESCE(is_active,true) AND can_manage_contracts=true',[s.organizationId,r.location_id,s.actor])).rows[0];
}
async function candidates(q,s,r){
 if(!r.opportunity_id)return [];
 return (await q(`SELECT p.id,p.advertiser_id,p.sales_opportunity_id,p.recipient_email,p.inventory_id,p.location_id,
   a.name,a.contact_email,o.opportunity_name,o.sales_stage
 FROM organization_campaign_plans p JOIN advertisers a ON a.id=p.advertiser_id AND a.organization_id=p.organization_id AND COALESCE(a.is_active,true)
 JOIN advertiser_sales_opportunities o ON o.id=p.sales_opportunity_id AND o.organization_id=p.organization_id AND o.advertiser_id=p.advertiser_id
 WHERE p.organization_id=$1 AND p.status='Reviewed' AND p.location_id=ANY($4::int[])
 AND (p.inventory_id=$2 AND p.location_id=$3 OR EXISTS(SELECT 1 FROM organization_campaign_placement_options x WHERE x.plan_id=p.id AND x.organization_id=p.organization_id AND x.inventory_id=$2 AND x.location_id=$3))
 AND NOT EXISTS(SELECT 1 FROM organization_campaign_placement_options x WHERE x.plan_id=p.id AND (x.organization_id<>p.organization_id OR NOT(x.location_id=ANY($4::int[]))))
 AND NOT EXISTS(SELECT 1 FROM advertiser_sales_opportunity_locations x WHERE x.sales_opportunity_id=o.id AND NOT(x.location_id=ANY($4::int[])))
 AND COALESCE(o.sales_stage,'') NOT IN ('Lost','Closed Lost','Won','Active')
 ORDER BY (lower(trim(COALESCE(p.recipient_email,'')))=lower(trim($5))) DESC,a.name,p.id`,[s.organizationId,r.opportunity_id,r.location_id,s.allowedLocationIds,r.email||''])).rows;
}
function panel(s,r,plans,token,canEdit){
 if(norm(r.status)!=='pending')return '';
 const linked=r.created_advertiser_id;
 if(linked)return `<section class="marketplace-card" data-request-sponsor-handoff style="margin:16px 0;border-left:5px solid #176b59"><h3>Connected to an existing sponsor record</h3><p>This inquiry will use the linked advertiser on approval. QR setup and contracts remain in the original workflow.</p>${canEdit?`<a href="${h(url(s,'/org-sponsors/'+linked))}">Open customer record →</a>`:''}</section>`;
 if(!canEdit)return '';
 if(!plans.length)return `<section class="marketplace-card" data-request-sponsor-handoff style="margin:16px 0"><h3>New sponsorship inquiry</h3><p>No reviewed Campaign Builder plan matches this placement. Approval will create a separate advertiser record. No existing sponsor will be merged by business name.</p></section>`;
 const rows=plans.map(p=>{
  const same=!!norm(r.email)&&(norm(r.email)===norm(p.recipient_email)||norm(r.email)===norm(p.contact_email));
  return `<option value="${p.id}">${h(p.name)} · Plan #${p.id} · ${h(p.opportunity_name||'Placement')} · ${same?'Contact email matches':'Verify contact email'}</option>`;
 }).join('');
 return `<section class="marketplace-card" data-request-sponsor-handoff style="margin:16px 0;border-left:5px solid #176b59"><h3>Link this inquiry to a Campaign Builder sponsor</h3><p>If this business responded to an existing sponsor plan, select that plan before approval. Vivid will retain the customer record and stop its pending automatic follow-up. An email match is a suggestion, not proof of identity.</p><form method="post" action="${h(url(s,'/org-advertising-request/'+r.id+'/link-sponsor'))}"><input type="hidden" name="csrf" value="${h(token)}"><label>Existing reviewed plan<select name="plan_id" required><option value="">Choose the correct sponsor plan</option>${rows}</select></label><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="confirm_identity" value="yes" required style="width:auto"> I verified that this inquiry belongs to this business.</label><button type="submit" class="marketplace-btn">Link existing sponsor</button></form><p>For an unrelated business, continue with the normal approval to create a separate sponsor.</p></section>`;
}
async function linkSponsor(q,s,requestId,planId,confirmed){
 if(confirmed!=='yes')throw fail('Confirm that this inquiry belongs to the selected sponsor.',400);
 const r=await request(q,s,requestId,{lock:true});
 if(!await canLink(q,s,r))throw fail('You do not have permission to link requests for this location.');
 if(norm(r.status)!=='pending')throw fail('Only a pending inquiry can be linked.',409);
 const p=(await candidates(q,s,r)).find(p=>Number(p.id)===planId);
 if(!p)throw fail('Reviewed plan not found for this placement in your permitted records.',404);
 if(r.created_advertiser_id!=null){
  if(Number(r.created_advertiser_id)===Number(p.advertiser_id))return r;
  throw fail('This inquiry is already linked. Review the existing sponsor record.',409);
 }
 // Lock the plan before changing its outreach state, consistent with the
 // follow-up scheduler, and check the designation again after locking.
 const plan=(await q('SELECT id,advertiser_id,sales_opportunity_id,status FROM organization_campaign_plans WHERE id=$1 AND organization_id=$2 FOR UPDATE',[planId,s.organizationId])).rows[0];
 if(!plan||plan.status!=='Reviewed'||plan.advertiser_id!==p.advertiser_id||plan.sales_opportunity_id!==p.sales_opportunity_id||!(await candidates(q,s,r)).some(x=>x.id===p.id))throw fail('This plan changed. Reload the request before linking.',409);
 await q('UPDATE organization_advertising_requests SET created_advertiser_id=$1,updated_at=clock_timestamp() WHERE id=$2 AND organization_id=$3 AND created_advertiser_id IS NULL',[p.advertiser_id,r.id,s.organizationId]);
 // An inquiry is interest, not a won deal, payment or executed contract.
 await q(`UPDATE advertiser_sales_opportunities SET sales_stage='Interested',updated_at=clock_timestamp(),updated_by_user_id=$4
 WHERE organization_id=$1 AND advertiser_id=$2 AND id=$3 AND sales_stage IN ('New','Reviewed','Contacted','Prospect')`,[s.organizationId,p.advertiser_id,p.sales_opportunity_id,s.actor]);
 await q(`UPDATE organization_campaign_outreach SET stopped_at=COALESCE(stopped_at,now()),stop_reason=CASE WHEN stopped_at IS NULL THEN 'Marketplace inquiry linked' ELSE stop_reason END,follow_up_due_at=NULL,updated_at=now()
 WHERE organization_id=$1 AND plan_id=$2`,[s.organizationId,planId]);
 await q(`UPDATE advertiser_relationship_tasks SET task_description='Review incoming sponsorship inquiry',due_date=CURRENT_DATE,updated_at=clock_timestamp(),updated_by_user_id=$3
 WHERE organization_id=$1 AND id=(SELECT task_id FROM organization_campaign_plans WHERE id=$2 AND organization_id=$1)
 AND status='Open' AND task_description='Review outreach delivery and sponsor response'`,[s.organizationId,planId,s.actor]);
 await q('INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment) VALUES($1,$2,$3,$4,$5,$6)',[s.organizationId,p.advertiser_id,p.sales_opportunity_id,s.actor,'Marketplace inquiry linked','Request #'+r.id+' linked to reviewed plan #'+planId+' for inventory #'+r.opportunity_id+'. Staff confirmed identity; pending outreach stopped. No financial commitment or email delivery was recorded.']);
 return {...r,created_advertiser_id:p.advertiser_id};
}
function mount(app,{q,pool,token,checkToken,transaction}){
 const enabled=require('../enterprise/portal').enabled;
 app.get('/org-advertising-request/:requestId',async(req,res,next)=>{
  if(!enabled())return next();
  let s;try{s=await access(req,q);}catch{return next();}
  try{
   const r=await request(q,s,id(req.params.requestId));if(norm(r.status)!=='pending')return next();
   const edit=await canLink(q,s,r),plans=edit&&r.created_advertiser_id==null?await candidates(q,s,r):[];
   const content=panel(s,r,plans,edit?token(req):'',edit);
   if(content){const send=res.send;res.send=function(body){if(typeof body==='string'&&res.statusCode<400){const marker=new RegExp('<form\\s+method="POST"\\s+action="/org-advertising-request/'+r.id+'/approve"','i');body=body.replace(marker,m=>content+m);}return send.call(this,body);};}
   return next();
  }catch(e){if(!e.status)console.error('Inquiry handoff failed:',e.code||e.message);return res.status(e.status||503).send(h(e.status?e.message:'Unable to check the sponsorship inquiry. Please try again.'));}
 });
 app.post('/org-advertising-request/:requestId/link-sponsor',async(req,res,next)=>{
  if(!enabled())return next();
  try{checkToken(req);
   const target=await transaction(pool,async query=>{const s=await access(req,query),r=await linkSponsor(query,s,id(req.params.requestId),id(req.body.plan_id),req.body.confirm_identity);return url(s,'/org-advertising-request/'+r.id);});
   res.redirect(303,target);
  }catch(e){if(!e.status)console.error('Inquiry link failed:',e.code||e.message);res.status(e.status||503).send(h(e.status?e.message:'Unable to link the sponsorship inquiry. No approval was performed.'));}
 });
}
module.exports={request,candidates,canLink,panel,linkSponsor,mount};
