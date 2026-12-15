"use strict";
const {fail}=require("./access");
const defaults={outreach_mode:"review",follow_up_mode:"manual",follow_up_days:5};
const canSimulate=provider=>provider?.mode==="sample"&&provider?.name==="staging-fixture";
async function assertSimulation(q,provider){
 if(!canSimulate(provider))throw fail("Email delivery is not connected. No message was sent.",409);
 const marker=(await q("SELECT marker FROM vivid_synthetic_staging WHERE id=1")).rows[0];
 if(marker?.marker!=="synthetic-only-v1")throw fail("Simulation is available only in the private test environment.",409);
}
function preferences(body,previous={},provider){
 const m={outreach_mode:String(body.outreach_mode??previous.outreach_mode??defaults.outreach_mode),
  follow_up_mode:String(body.follow_up_mode??previous.follow_up_mode??defaults.follow_up_mode),
  follow_up_days:Number(body.follow_up_days??previous.follow_up_days??defaults.follow_up_days)};
 if(!["review","automatic"].includes(m.outreach_mode)||!["manual","automatic"].includes(m.follow_up_mode)||![3,5,7,14].includes(m.follow_up_days))throw fail("Choose valid outreach and follow-up preferences.",400);
 if(!canSimulate(provider)&&(m.outreach_mode==="automatic"||m.follow_up_mode==="automatic"))throw fail("Automatic delivery is not connected in this workspace. Choose Review first and Manual follow-ups.",400);
 return m;
}
async function get(q,org,plan){return (await q("SELECT * FROM organization_campaign_outreach WHERE organization_id=$1 AND plan_id=$2",[org,plan])).rows[0]||null;}
async function receipts(q,org,plan,provider,canEdit){
 const rows=(await q("SELECT kind,mode,simulated_at,recipient_email,subject,body FROM organization_campaign_outreach_receipts WHERE organization_id=$1 AND plan_id=$2 ORDER BY id",[org,plan])).rows;
 return rows.map(row=>{
  const link=provider?.optOut?.receiptLink(row.body);
  if(!link)return row;
  // A read-only workspace role can inspect receipts but cannot use the recipient's opt-out capability.
  return canEdit?{...row,opt_out_link:link}:{...row,body:row.body.replace(link,"[Recipient unsubscribe link]")};
 });
}
async function initialReceipt(q,p){
 return (await q("SELECT recipient_email,body FROM organization_campaign_outreach_receipts WHERE organization_id=$1 AND plan_id=$2 AND kind='initial'",[p.organization_id,p.id])).rows[0];
}
async function lockRecipient(q,organizationId,email){
 // Serialize a simulated send with an opt-out for the same organization and address.
 await q("SELECT pg_advisory_xact_lock(hashtext('vivid-outreach:' || $1::text),hashtext(LOWER(BTRIM($2))))",[organizationId,email]);
}
async function isOptedOut(q,organizationId,email){
 return (await q("SELECT 1 FROM staging_campaign_outreach_opt_outs WHERE organization_id=$1 AND recipient_email=LOWER(BTRIM($2))",[organizationId,email])).rows.length>0;
}
async function showRecipientStatus(q,organizationId,plans,provider){
 if(!canSimulate(provider)||!plans.length)return;
 const rows=(await q(`SELECT p.id,COALESCE(r.recipient_email,p.recipient_email) AS outreach_recipient,
 o.recorded_at IS NOT NULL AS recipient_opted_out
 FROM organization_campaign_plans p
 LEFT JOIN organization_campaign_outreach_receipts r ON r.plan_id=p.id AND r.organization_id=p.organization_id AND r.kind='initial'
 LEFT JOIN staging_campaign_outreach_opt_outs o ON o.organization_id=p.organization_id AND o.recipient_email=LOWER(BTRIM(COALESCE(r.recipient_email,p.recipient_email)))
 WHERE p.organization_id=$1 AND p.id=ANY($2::int[])`,[organizationId,plans.map(p=>p.id)])).rows;
 const byId=new Map(rows.map(row=>[row.id,row]));
 for(const plan of plans)Object.assign(plan,byId.get(plan.id));
}
async function locked(q,org,id){
 const p=(await q("SELECT * FROM organization_campaign_plans WHERE organization_id=$1 AND id=$2 FOR UPDATE",[org,id])).rows[0];
 if(!p)throw fail("Sponsor plan not found.",404);
 const a=(await q("SELECT * FROM organization_campaign_outreach WHERE organization_id=$1 AND plan_id=$2 FOR UPDATE",[org,id])).rows[0];
 return {p,a};
}
async function audit(q,p,actor,type,comment){
 if(!p.sales_opportunity_id)return;
 await q("INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment) VALUES($1,$2,$3,$4,$5,$6)",
  [p.organization_id,p.advertiser_id,p.sales_opportunity_id,actor===undefined?p.owner_user_id:actor,type,comment]);
}
async function stop(q,p,a,actor,reason){
 if(!a||a.stopped_at)return;
 await q("UPDATE organization_campaign_outreach SET stopped_at=now(),stop_reason=$3,follow_up_due_at=NULL,updated_at=now() WHERE organization_id=$1 AND plan_id=$2 AND stopped_at IS NULL",[p.organization_id,p.id,reason]);
 await audit(q,p,actor,"Campaign follow-up stopped",reason+".");
}
async function recordOptOut(q,p,a,actor){
 const initial=await initialReceipt(q,p);
 const recipient=initial?.recipient_email||p.recipient_email;
 if(!recipient||(!initial&&p.status!=="Reviewed"))throw fail("Save and review the recipient before recording an opt-out.",409);
 await blockRecipient(q,p,a,recipient,actor,Boolean(initial));
}
async function blockRecipient(q,p,a,recipient,actor,hasOutreach){
 await lockRecipient(q,p.organization_id,recipient);
 const recorded=(await q(`INSERT INTO staging_campaign_outreach_opt_outs(organization_id,recipient_email,source_plan_id,actor_id)
 VALUES($1,LOWER(BTRIM($2)),$3,$4) ON CONFLICT(organization_id,recipient_email) DO NOTHING RETURNING recorded_at`,
 [p.organization_id,recipient,p.id,actor])).rows[0];
 if(recorded)await audit(q,p,actor,"Sponsor outreach opt-out",actor===null
  ?"Recipient used the link in a simulated email. Future outreach to this address is blocked for this organization."
  :"Staff recorded an opt-out. Future outreach to this address is blocked for this organization.");
 if(hasOutreach)await stop(q,p,a,actor,"Recipient opted out");
}
async function optOutFromReceipt(q,provider,tokenHash){
 await assertSimulation(q,provider);
 const receipt=(await q(`SELECT r.organization_id,r.plan_id,r.recipient_email FROM staging_campaign_outreach_opt_out_links l
 JOIN organization_campaign_outreach_receipts r ON r.id=l.receipt_id
 WHERE l.token_hash=$1 AND r.mode='simulation'`,[tokenHash])).rows[0];
 if(!receipt)throw fail("This opt-out link is unavailable.",404);
 const {p,a}=await locked(q,receipt.organization_id,receipt.plan_id);
 await blockRecipient(q,p,a,receipt.recipient_email,null,true);
}
async function stopForPilotReply(q,org,planId){
 const {p,a}=await locked(q,org,planId);
 if(!a?.initial_simulated_at||!a.follow_up_due_at||a.follow_up_simulated_at||a.stopped_at)return false;
 await stop(q,p,a,null,"Test email reply detected");
 return true;
}
async function assertPilotRecipients(q,p,recipient){
 for(const email of [...new Set([p.recipient_email,recipient])].sort()){
  await lockRecipient(q,p.organization_id,email);
  if(await isOptedOut(q,p.organization_id,email))throw fail("The test recipient has opted out.",409);
 }
}
async function optOutForPilot(q,org,planId,recipient){
 const {p,a}=await locked(q,org,planId);
 await blockRecipient(q,p,a,recipient,null,Boolean(a?.initial_simulated_at));
}
async function eligibility(q,p){
 if(p.status!=="Reviewed"||!p.sales_opportunity_id||!p.recipient_email||!p.email_subject||!p.email_body)return "Plan needs review";
 const i=(await q("SELECT oo.*,s.name AS location_name FROM organization_opportunities oo JOIN spaces s ON s.id=oo.space_id AND s.organization_id=oo.organization_id AND NOT COALESCE(s.is_archived,false) WHERE oo.id=$1 AND oo.organization_id=$2 AND oo.space_id=$3",[p.inventory_id,p.organization_id,p.location_id])).rows[0];
 const campaign=require("./campaign-store");
 if(!i||!campaign.available(i))return "Placement is no longer available";
 const currentSnapshot=campaign.snapshot(i);
 if(JSON.stringify(currentSnapshot)!==JSON.stringify(Object.fromEntries(Object.keys(currentSnapshot).map(k=>[k,p.inventory_snapshot?.[k]]))))return "Placement facts changed; review before continuing";
 const options=(await q('SELECT * FROM organization_campaign_placement_options WHERE organization_id=$1 AND plan_id=$2 ORDER BY position',[p.organization_id,p.id])).rows;
 for(const x of options){
  const item=(await q('SELECT o.*,s.name AS location_name FROM organization_opportunities o JOIN spaces s ON s.id=o.space_id AND s.organization_id=o.organization_id AND NOT COALESCE(s.is_archived,false) WHERE o.id=$1 AND o.organization_id=$2 AND o.space_id=$3',[x.inventory_id,p.organization_id,x.location_id])).rows[0];
  if(!item||!campaign.available(item))return 'An additional placement is no longer available';
  const snap=campaign.snapshot(item);
  if(JSON.stringify(snap)!==JSON.stringify(Object.fromEntries(Object.keys(snap).map(k=>[k,x.inventory_snapshot?.[k]]))))return 'Additional placement facts changed; review before continuing';
  const owner=(await q(`SELECT 1 FROM organization_users ou JOIN users u ON u.id=ou.user_id WHERE ou.organization_id=$1 AND ou.user_id=$2 AND ou.is_active AND COALESCE(u.account_status,'active')='active' AND (ou.role IN ('owner','organization_admin','district_admin') OR EXISTS(SELECT 1 FROM location_users l WHERE l.organization_id=ou.organization_id AND l.user_id=u.id AND l.space_id=$3 AND l.is_active))`,[p.organization_id,p.owner_user_id,x.location_id])).rows[0];
  if(!owner)return 'Campaign owner no longer has access to every selected placement';
  if((await q("SELECT id FROM organization_advertising_requests WHERE organization_id=$1 AND created_advertiser_id=$2 AND opportunity_id=$3 AND LOWER(status) IN ('pending','approved','closed') LIMIT 1",[p.organization_id,p.advertiser_id,x.inventory_id])).rows.length)return 'Sponsor is already in the request or onboarding process';
 }
 const op=(await q("SELECT sales_stage FROM advertiser_sales_opportunities WHERE id=$1 AND organization_id=$2 AND advertiser_id=$3",[p.sales_opportunity_id,p.organization_id,p.advertiser_id])).rows[0];
 if(!op||["Interested","Proposal","Won","Lost","Closed Lost","Active","Approved"].includes(op.sales_stage))return "Sponsor has progressed beyond outreach";
 const owner=(await q(`SELECT 1 FROM organization_users ou JOIN users u ON u.id=ou.user_id
 WHERE ou.organization_id=$1 AND ou.user_id=$2 AND ou.is_active AND COALESCE(u.account_status,'active')='active'
 AND (ou.role IN ('owner','organization_admin','district_admin') OR EXISTS(SELECT 1 FROM location_users l WHERE l.organization_id=ou.organization_id AND l.user_id=u.id AND l.space_id=$3 AND l.is_active))`,[p.organization_id,p.owner_user_id,p.location_id])).rows[0];
 if(!owner)return "Campaign owner no longer has access";
 const advertiser=(await q("SELECT id FROM advertisers WHERE id=$1 AND organization_id=$2 AND COALESCE(is_active,true)",[p.advertiser_id,p.organization_id])).rows[0];
 if(!advertiser)return "Sponsor is no longer active";
 const request=(await q("SELECT id FROM organization_advertising_requests WHERE organization_id=$1 AND created_advertiser_id=$2 AND opportunity_id=$3 AND LOWER(status) IN ('pending','approved','closed') LIMIT 1",[p.organization_id,p.advertiser_id,p.inventory_id])).rows[0];
 if(request)return "Sponsor is already in the request or onboarding process";
 return null;
}
async function schedule(q,p){
 const previous=await get(q,p.organization_id,p.id);
 await q(`UPDATE organization_campaign_outreach
 SET follow_up_due_at=CASE WHEN follow_up_mode='automatic' AND initial_simulated_at IS NOT NULL AND follow_up_simulated_at IS NULL AND stopped_at IS NULL AND $3='Reviewed'
 THEN initial_simulated_at + follow_up_days * INTERVAL '1 day' ELSE NULL END,updated_at=now()
 WHERE organization_id=$1 AND plan_id=$2`,[p.organization_id,p.id,p.status]);
 // Update only the standard open task when blank or still carrying the plan's previous date; preserve independent CRM edits.
 if(p.task_id)await q(`UPDATE advertiser_relationship_tasks t SET due_date=m.follow_up_due_at::date,updated_at=clock_timestamp()
 FROM organization_campaign_outreach m WHERE m.organization_id=$1 AND m.plan_id=$2 AND m.follow_up_due_at IS NOT NULL
 AND t.id=$3 AND t.organization_id=$1 AND t.sales_opportunity_id=$4 AND t.status='Open'
 AND t.task_description='Review outreach delivery and sponsor response' AND (t.due_date IS NULL OR t.due_date=$5::date OR t.due_date=$6::date)`,[p.organization_id,p.id,p.task_id,p.sales_opportunity_id,previous?.follow_up_due_at||null,p.due_date||null]);
}
function followUpCopy(p){
 return {subject:"Follow-up: "+p.email_subject.slice(0,185),body:"Hello,\n\nFollowing up on the sponsorship opportunity we shared: "+String(p.inventory_snapshot?.title||"the selected placement")+". Please let us know if you would like to discuss the opportunity or if it is not a fit.\n\nThank you."};
}
// All receipts are simulation only: no network call, no email transport, and no provider token.
async function deliver(q,p,a,provider,kind,actor,{skipOptedOut=false}={}){
 await assertSimulation(q,provider);
 if(!a||a.stopped_at)throw fail("Outreach has been stopped for this plan.",409);
 if(kind==="initial"&&a.initial_simulated_at)return;
 let initial;
 if(kind==="follow_up"){
  if(a.follow_up_simulated_at)return;
  if(!a.initial_simulated_at)throw fail("Review and simulate the first outreach before following up.",409);
  initial=await initialReceipt(q,p);
  if(!initial||initial.recipient_email!==p.recipient_email){await stop(q,p,a,actor,"Recipient changed after initial outreach");return;}
 }
 const reason=await eligibility(q,p);
 if(reason){if(kind==="follow_up"){await stop(q,p,a,actor,reason);return;}throw fail(reason+". Review the campaign first.",409);}
 await lockRecipient(q,p.organization_id,p.recipient_email);
 if(await isOptedOut(q,p.organization_id,p.recipient_email)){
  if(!skipOptedOut)throw fail("This recipient has opted out of outreach from this organization.",409);
  if(initial)await stop(q,p,a,actor,"Recipient opted out");
  return;
 }
 const copy=kind==="initial"?{subject:p.email_subject,body:p.email_body}:followUpCopy(p);
 if(kind==='follow_up'){
  // Repeat the reviewed placement links without adding any new offers.
  const links=String(initial?.body||'').split(/\r?\n/).filter(line=>/^https?:\/\/[^\s]+\/advertise\//.test(line));
  if(links.length)copy.body+='\n\nReview the sponsorship options we shared:\n'+links.join('\n');
 }
 const optOut=provider.optOut?.issue();
 if(optOut)copy.body+="\n\nStop receiving sponsorship outreach from this organization:\n"+optOut.url;
 const r=(await q(`INSERT INTO organization_campaign_outreach_receipts(organization_id,plan_id,kind,mode,plan_version,recipient_email,subject,body,actor_id)
 VALUES($1,$2,$3,'simulation',$4,$5,$6,$7,$8) ON CONFLICT(plan_id,kind) DO NOTHING RETURNING id,simulated_at`,
 [p.organization_id,p.id,kind,p.version,p.recipient_email,copy.subject,copy.body,actor??null])).rows[0];
 if(!r)return;
 if(optOut)await q("INSERT INTO staging_campaign_outreach_opt_out_links(receipt_id,token_hash) VALUES($1,$2)",[r.id,optOut.hash]);
 if(kind==="initial"){
  await q("UPDATE organization_campaign_outreach SET initial_simulated_at=$3,updated_at=now() WHERE organization_id=$1 AND plan_id=$2",[p.organization_id,p.id,r.simulated_at]);
  // Keep advanced CRM stages and existing task ownership intact.
  await q("UPDATE advertiser_sales_opportunities SET sales_stage='Contacted',updated_at=clock_timestamp(),updated_by_user_id=$4 WHERE organization_id=$1 AND id=$2 AND advertiser_id=$3 AND sales_stage IN ('New','Reviewed','Prospect')",[p.organization_id,p.sales_opportunity_id,p.advertiser_id,actor??p.owner_user_id]);
  await schedule(q,p);
 }else await q("UPDATE organization_campaign_outreach SET follow_up_simulated_at=$3,follow_up_due_at=NULL,updated_at=now() WHERE organization_id=$1 AND plan_id=$2",[p.organization_id,p.id,r.simulated_at]);
 await audit(q,p,actor,kind==="initial"?"Simulated sponsor outreach":"Simulated sponsor follow-up","Private sandbox only; no real email sent. Plan #"+p.id+".");
 return true;
}
async function save(q,s,p,body,provider){
 const prior=await get(q,s.organizationId,p.id),m=preferences(body,prior||{},provider);
 const a=(await q(`INSERT INTO organization_campaign_outreach(organization_id,plan_id,outreach_mode,follow_up_mode,follow_up_days)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(plan_id) DO UPDATE SET outreach_mode=EXCLUDED.outreach_mode,follow_up_mode=EXCLUDED.follow_up_mode,follow_up_days=EXCLUDED.follow_up_days,updated_at=now()
 WHERE organization_campaign_outreach.organization_id=EXCLUDED.organization_id RETURNING *`,[s.organizationId,p.id,m.outreach_mode,m.follow_up_mode,m.follow_up_days])).rows[0];
 if(!a)throw fail("Sponsor plan unavailable.",409);
 await schedule(q,p);
 if(p.status==="Reviewed"&&a.outreach_mode==="automatic"&&!a.initial_simulated_at&&!a.stopped_at)await deliver(q,p,a,provider,"initial",s.actor,{skipOptedOut:true});
}
async function action(q,s,p,body,provider){
 if(!s.canEdit)throw fail("Your account has read-only access.");
 if(String(body.version)!==String(p.version))throw fail("The campaign changed. Reload before continuing.",409);
 if(body.confirm!=="yes")throw fail("Confirm the sandbox action first.",400);
 await assertSimulation(q,provider);
 const {p:current,a}=await locked(q,s.organizationId,p.id);
 if(current.version!==p.version)throw fail("The campaign changed. Reload before continuing.",409);
 if(!a)throw fail("Save and review this plan first.",409);
 switch(body.action){
 case "initial": await deliver(q,current,a,provider,"initial",s.actor);break;
 case "follow_up": await deliver(q,current,a,provider,"follow_up",s.actor);break;
 case "test_due":
  if(a.follow_up_mode!=="automatic"||!a.follow_up_due_at)throw fail("No automatic follow-up is scheduled.",409);
  await deliver(q,current,a,provider,"follow_up",s.actor);break;
 case "response":
  if(!a.initial_simulated_at)throw fail("No outreach has been recorded yet.",409);
  await stop(q,current,a,s.actor,"Sponsor response recorded");break;
 case "opt_out": await recordOptOut(q,current,a,s.actor);break;
 default: throw fail("Unknown outreach action.",400);
 }
}
async function runDue(q,pool,provider,now=new Date(),canFollowUp){
 await assertSimulation(q,provider);
 const rows=(await q(`SELECT m.organization_id,m.plan_id FROM organization_campaign_outreach m
 JOIN organization_campaign_outreach_receipts r ON r.plan_id=m.plan_id AND r.organization_id=m.organization_id AND r.kind='initial'
 LEFT JOIN staging_campaign_outreach_opt_outs o ON o.organization_id=m.organization_id AND o.recipient_email=LOWER(BTRIM(r.recipient_email))
 WHERE m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
 AND (o.recorded_at IS NOT NULL OR (m.follow_up_mode='automatic' AND m.follow_up_due_at<=$1))
 ORDER BY m.follow_up_due_at NULLS FIRST,m.plan_id LIMIT 25`,[now])).rows;
 const {transaction}=require("./routes");
 let processed=0;
 for(const row of rows){
  const simulated=await transaction(pool,async query=>{
   const {p,a}=await locked(query,row.organization_id,row.plan_id);
   if(!a||a.follow_up_simulated_at||a.stopped_at)return;
   const initial=await initialReceipt(query,p);
   if(initial&&await isOptedOut(query,p.organization_id,initial.recipient_email)){
    await stop(query,p,a,undefined,"Recipient opted out");return;
   }
   if(!a.follow_up_due_at||new Date(a.follow_up_due_at)>now||a.follow_up_mode!=="automatic")return;
   if(p.status!=="Reviewed"){await schedule(query,p);return;}
   if(canFollowUp&&!(await canFollowUp(query,p)))return;
   return deliver(query,p,a,provider,"follow_up",undefined,{skipOptedOut:true});
  });
  if(simulated)processed++;
 }
 return processed;
}
module.exports={defaults,canSimulate,preferences,get,receipts,showRecipientStatus,save,action,runDue,followUpCopy,optOutFromReceipt,stopForPilotReply,assertPilotRecipients,optOutForPilot};
