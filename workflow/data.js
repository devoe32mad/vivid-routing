'use strict';
const responsibility=require('../responsibility-store');
const stages=['New','Reviewed','Contacted','Interested','Proposal','Won','Lost','Other'];
function stageOf(value){return ({Prospect:'New',Active:'Won','Closed Lost':'Lost',Approved:'Proposal'})[value]||(stages.includes(value)?value:'Other');}
const day=value=>value?new Date(value).toISOString().slice(0,10):'';
function cents(value){const m=/^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value??0));if(!m)throw Error('Invalid recorded money value');return BigInt((m[1]||'')+m[2])*100n+BigInt((m[1]||'')+(m[3]||'').padEnd(2,'0'));}
function money(value){const n=typeof value==='bigint'?value:cents(value),a=n<0n?-n:n;return (n<0n?'-':'')+'$'+(a/100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+(a%100n).toString().padStart(2,'0');}
const sum=rows=>rows.reduce((n,r)=>n+cents(r.estimated_value),0n);
async function load(q,s){
 const args=[s.organizationId,s.locationIds,s.hasOrganizationWideAccess&&!s.selectedLocationId,s.allowedLocationIds];
 const opportunities=(await q(`SELECT o.id,o.advertiser_id,o.opportunity_name,o.organization_opportunity_id,o.sales_stage,o.estimated_value,o.expected_close_date,o.outcome,o.account_owner_user_id,o.updated_at::text AS version,a.name AS sponsor_name,COALESCE(o.account_owner_user_id,a.account_owner_user_id) AS owner_id,u.name AS owner_name
 FROM advertiser_sales_opportunities o JOIN advertisers a ON a.id=o.advertiser_id AND a.organization_id=o.organization_id
 LEFT JOIN users u ON u.id=COALESCE(o.account_owner_user_id,a.account_owner_user_id)
 WHERE o.organization_id=$1 AND COALESCE(a.is_active,true) AND
 ($3::boolean OR (EXISTS(SELECT 1 FROM advertiser_sales_opportunity_locations x JOIN spaces p ON p.id=x.location_id AND p.organization_id=o.organization_id WHERE x.sales_opportunity_id=o.id AND x.location_id=ANY($2::int[]))
 AND NOT EXISTS(SELECT 1 FROM advertiser_sales_opportunity_locations x WHERE x.sales_opportunity_id=o.id AND NOT(x.location_id=ANY($4::int[]))))) ORDER BY o.id DESC`,args)).rows;
 const requests=(await q(`SELECT r.id,r.business_name,r.opportunity_name,r.status,r.setup_status,r.location_id,r.created_advertiser_id,r.assigned_organization_user_id,r.price,r.pricing_unit,ou.user_id AS owner_id,u.name AS owner_name FROM organization_advertising_requests r LEFT JOIN organization_users ou ON ou.id=r.assigned_organization_user_id AND ou.organization_id=r.organization_id LEFT JOIN users u ON u.id=ou.user_id WHERE r.organization_id=$1 AND r.location_id=ANY($2::int[]) ORDER BY r.id DESC`,args.slice(0,2))).rows;
 const contracts=(await q('SELECT id,advertiser_id,contract_name,total_contract_value,status,location_id,end_date,renewal_date FROM contracts WHERE organization_id=$1 AND location_id=ANY($2::int[]) ORDER BY id DESC',args.slice(0,2))).rows;
 const discovered=(await q('SELECT advertiser_id FROM organization_sponsor_candidates WHERE organization_id=$1 AND location_id=ANY($2::int[]) AND advertiser_id IS NOT NULL',[s.organizationId,s.locationIds])).rows;
 const advertisers=(await q(`SELECT a.id,a.name,a.relationship_status,a.contact_name,a.contact_email,a.contact_phone,a.website,a.account_owner_user_id,u.name AS owner_name FROM advertisers a LEFT JOIN users u ON u.id=a.account_owner_user_id WHERE a.organization_id=$1 AND COALESCE(a.is_active,true) AND ($2::boolean OR a.id=ANY($3::int[])) ORDER BY a.name,a.id`,[s.organizationId,args[2],[...new Set([...discovered.map(c=>c.advertiser_id),...opportunities.map(o=>o.advertiser_id),...contracts.map(c=>c.advertiser_id),...requests.map(r=>r.created_advertiser_id)].filter(Boolean))]])).rows;
 const tasks=(await q(`SELECT t.id,t.advertiser_id,t.sales_opportunity_id,t.task_description,t.assigned_user_id,t.due_date,t.status,t.updated_at::text AS version,u.name AS owner_name,a.name AS sponsor_name FROM advertiser_relationship_tasks t JOIN advertisers a ON a.id=t.advertiser_id AND a.organization_id=t.organization_id LEFT JOIN users u ON u.id=t.assigned_user_id WHERE t.organization_id=$1 AND a.id=ANY($2::int[]) AND ((t.sales_opportunity_id=ANY($3::int[]) AND EXISTS(SELECT 1 FROM advertiser_sales_opportunities o WHERE o.id=t.sales_opportunity_id AND o.organization_id=t.organization_id AND o.advertiser_id=t.advertiser_id)) OR ($4::boolean AND t.sales_opportunity_id IS NULL)) ORDER BY t.due_date NULLS LAST,t.id`,[s.organizationId,advertisers.map(a=>a.id),opportunities.map(o=>o.id),args[2]])).rows;
 const inventory=(await q('SELECT id,title,status,price,annual_price,pricing_unit,space_id FROM organization_opportunities WHERE organization_id=$1 AND space_id=ANY($2::int[]) AND COALESCE(is_active,true) ORDER BY id',args.slice(0,2))).rows;
 const model=await responsibility.load(q,{...s,allowedLocationIds:s.locationIds,hasOrganizationWideAccess:false});
 const settings=(await q('SELECT crm_enabled,version FROM organization_workflow_settings WHERE organization_id=$1',[s.organizationId])).rows[0]||{crm_enabled:true,version:0};
 return {opportunities,requests,contracts,advertisers,tasks,inventory,model,settings};
}
module.exports={load,stages,stageOf,day,money,sum};
