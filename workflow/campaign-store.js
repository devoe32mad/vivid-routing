'use strict';
const {createHash}=require('node:crypto');
const {fail,id}=require('./access'),data=require('./data');
const {validDate}=require('../responsibility-store');
const {estimate}=require('./campaign-pricing'),copy=require('./campaign-copy');
function snapshot(i){return {id:i.id,title:i.title,location_id:i.space_id,location_name:i.location_name,price:i.price,pricing_unit:i.pricing_unit||'',term_length:i.suggested_term_length,term_unit:i.suggested_term_unit||'',status:i.status,active:i.is_active,from:data.day(i.available_from),until:data.day(i.available_until)};}
const fingerprint=i=>createHash('sha256').update(JSON.stringify(snapshot(i))).digest('hex');
function available(i){const today=data.day(new Date());return i.is_active!==false&&i.status==='Available'&&(!i.available_from||data.day(i.available_from)<=today)&&(!i.available_until||data.day(i.available_until)>=today);}
async function load(q,s){
 const native=await data.load(q,s);
 const inventory=(await q(`SELECT o.*,p.name AS location_name,g.name AS program_name,g.program_type,g.public_image_url AS program_image FROM organization_opportunities o JOIN spaces p ON p.id=o.space_id AND p.organization_id=o.organization_id LEFT JOIN organization_programs g ON g.id=o.program_id AND g.organization_id=o.organization_id WHERE o.organization_id=$1 AND o.space_id=ANY($2::int[]) ORDER BY o.title,o.id`,[s.organizationId,s.locationIds])).rows;
 const users=(await q(`SELECT u.id,u.name,ou.role FROM organization_users ou JOIN users u ON u.id=ou.user_id WHERE ou.organization_id=$1 AND ou.is_active AND COALESCE(u.account_status,'active')='active' ORDER BY u.name,u.id`,[s.organizationId])).rows;
 const plans=(await q(`SELECT p.*,m.outreach_mode,m.follow_up_mode,m.follow_up_days,m.initial_simulated_at,m.follow_up_due_at,m.follow_up_simulated_at,m.stopped_at,m.stop_reason,EXISTS(SELECT 1 FROM organization_campaign_plan_activity a WHERE a.organization_id=p.organization_id AND a.plan_id=p.id AND a.snapshot->>'placement_options_confirmed'='true') AS placement_options_confirmed FROM organization_campaign_plans p LEFT JOIN organization_campaign_outreach m ON m.plan_id=p.id AND m.organization_id=p.organization_id WHERE p.organization_id=$1 AND p.location_id=ANY($2::int[]) AND p.advertiser_id=ANY($3::int[]) AND (p.sales_opportunity_id IS NULL OR p.sales_opportunity_id=ANY($4::int[])) AND NOT EXISTS (SELECT 1 FROM organization_campaign_placement_options x WHERE x.plan_id=p.id AND (x.organization_id<>p.organization_id OR NOT(x.location_id=ANY($2::int[])))) ORDER BY p.updated_at DESC,p.id`,[s.organizationId,s.locationIds,native.advertisers.map(a=>a.id),native.opportunities.map(o=>o.id)])).rows;
 const options=(await q('SELECT * FROM organization_campaign_placement_options WHERE organization_id=$1 AND plan_id=ANY($2::int[]) ORDER BY position',[s.organizationId,plans.map(p=>p.id)])).rows;
 for(const p of plans)p.placement_options=options.filter(x=>x.plan_id===p.id);
 const org=(await q('SELECT slug FROM organizations WHERE id=$1',[s.organizationId])).rows[0];
 return {...native,inventory,users,plans,marketplace:copy.marketplace(org?.slug)};
}
function selections(d,inventoryId,advertiserId){const i=d.inventory.find(x=>x.id===id(inventoryId)),a=d.advertisers.find(x=>x.id===id(advertiserId));if(!i||!a)throw fail('Placement or sponsor is outside your permitted records.',404);return {i,a};}
async function ownerAllowed(q,s,owner,location){return (await q(`SELECT 1 FROM organization_users ou JOIN users u ON u.id=ou.user_id WHERE ou.organization_id=$1 AND ou.user_id=$2 AND ou.is_active AND COALESCE(u.account_status,'active')='active' AND (ou.role IN ('owner','organization_admin','district_admin') OR EXISTS(SELECT 1 FROM location_users l WHERE l.user_id=u.id AND l.organization_id=ou.organization_id AND l.space_id=$3 AND l.is_active))`,[s.organizationId,owner,location])).rows.length>0;}
async function canPrice(q,s,location){return s.canManage||(await q('SELECT 1 FROM location_users WHERE organization_id=$1 AND user_id=$2 AND space_id=$3 AND is_active AND can_manage_pricing',[s.organizationId,s.actor,location])).rows.length>0;}
function defaults(s,d,i,a){const assigned=d.model.roots.find(r=>r.kind==='opportunity'&&r.id===i.id),rep=d.model.reps.find(r=>r.id===assigned?.rep_id);const owner=a.account_owner_user_id||rep?.user_id||s.actor;const p={owner_user_id:owner,quoted_price:i.price,pricing_unit:i.pricing_unit||'',term_length:i.suggested_term_length,term_unit:i.suggested_term_unit||'',recipient_email:a.contact_email||'',due_date:'',status:'Draft',version:0};return {...p,estimated_total:estimate(p.quoted_price,p.pricing_unit,p.term_length,p.term_unit),...email(s,i,a,p,d.marketplace)};}
function email(s,i,a,p,market=''){return copy.draft(s,a,[copy.placement(i,market,p)],market);}
const optionKey=i=>i.id+':'+fingerprint(i);
const optionFields=['additional_placement_2','additional_placement_3'];
function selectionParams(input){
 return Object.fromEntries(optionFields.filter(k=>Object.hasOwn(input,k)).map(k=>[k,input[k]]));
}
function selectedInventory(d,i,input){
 return optionValues(input,null,d,i);
}
// Prefer complete published terms and distinct advertising opportunities rather than
// multiple copies from one inventory batch. Never infer sponsor fit from missing facts.
const identity=i=>JSON.stringify([i.space_id,i.program_id||null,String(i.title||'').trim().toLowerCase()]);
function alternativeInventory(d,i,selected=[]){
 const seen=new Set([identity(i)]),batches=new Set(i.inventory_batch_key?[i.inventory_batch_key]:[]);
 const candidates=d.inventory.filter(x=>x.id!==i.id&&available(x)).sort((a,b)=>{
  const complete=x=>Number(Boolean(x.price!=null&&x.pricing_unit&&x.suggested_term_length&&x.suggested_term_unit));
  return complete(b)-complete(a)||a.title.localeCompare(b.title)||a.id-b.id;
 });
 const eligible=[];
 for(const x of candidates){
  const chosen=selected.some(o=>o.inventory_id===x.id),key=identity(x);
  if(!chosen&&(seen.has(key)||x.inventory_batch_key&&batches.has(x.inventory_batch_key)))continue;
  eligible.push(x);seen.add(key);if(x.inventory_batch_key)batches.add(x.inventory_batch_key);
 }
 return eligible;
}
async function suggestedOptions(q,s,d,i,p){
 if(!s.canEdit||p.initial_simulated_at||p.stopped_at||!available(i))return p;
 const candidates=alternativeInventory(d,i),suggested=[],permissions=new Map();
 for(const x of candidates){
  if(!permissions.has(x.space_id))permissions.set(x.space_id,await ownerAllowed(q,s,p.owner_user_id,x.space_id));
  if(!permissions.get(x.space_id))continue;
  suggested.push({position:suggested.length+2,inventory_id:x.id,location_id:x.space_id,inventory_snapshot:snapshot(x)});
  if(suggested.length===2)break;
 }
 const fill=!p.placement_options_confirmed&&!(p.placement_options||[]).length&&suggested.length>0;
 return {...p,suggested_options:suggested,...(fill?{placement_options:suggested,options_auto_filled:true}:{})};
}

function optionValues(body,existing,d,i){
 const prior=existing?.placement_options||[];
 const provided=optionFields.some(k=>Object.hasOwn(body,k));
 if(!provided&&prior.length===0)return [];
 const result=[],seen=new Set([i.id]);
 for(const pos of [2,3]){
  const raw=provided?String(body['additional_placement_'+pos]??''):null;
  const old=prior.find(x=>x.position===pos);
  if(raw===''||raw===null&&!old)continue;
  const match=raw===null?null:/^(\d+):([a-f0-9]{64})$/.exec(raw);
  if(raw!==null&&!match)throw fail('Choose valid placement options.',400);
  const candidate=d.inventory.find(x=>x.id===(match?Number(match[1]):old.inventory_id));
  if(!candidate||!available(candidate))throw fail('An additional placement is unavailable or outside your permitted inventory.',409);
  if(seen.has(candidate.id))throw fail('Choose each placement only once.',400);
  if(match&&match[2]!==fingerprint(candidate))throw fail('An additional placement changed. Reload to review the current inventory.',409);
  if((!match||existing?.initial_simulated_at&&old)&&JSON.stringify(snapshot(candidate))!==JSON.stringify(Object.fromEntries(Object.keys(snapshot(candidate)).map(k=>[k,old.inventory_snapshot[k]]))))throw fail('An additional placement changed. Reload and review its current inventory.',409);
  seen.add(candidate.id);result.push({position:pos,inventory_id:candidate.id,location_id:candidate.space_id,inventory_snapshot:snapshot(candidate),item:candidate});
 }
 if(existing?.initial_simulated_at&&JSON.stringify(prior.map(x=>[x.position,x.inventory_id]))!==JSON.stringify(result.map(x=>[x.position,x.inventory_id])))throw fail('Initial outreach was already recorded. Keep the original options for its follow-up.',409);
 return result;
}
function withInventorySelection(d,i,p,input){
 const fields=selectionParams(input);
 if(!Object.keys(fields).length||p.initial_simulated_at||p.stopped_at)return p;
 const selected=selectedInventory(d,i,fields);
 const prior=p.placement_options||[];
 const choices=xs=>xs.map(x=>[x.position,x.inventory_id]);
 if(p.placement_options_confirmed&&JSON.stringify(choices(prior))===JSON.stringify(choices(selected)))return p;
 return {...p,placement_options:selected,placement_options_confirmed:true,options_auto_filled:true,options_selected_in_inventory:true};
}
function text(v,max,label){const t=String(v??'').trim();if(t.length>max||t.includes('\u0000'))throw fail(`Check ${label}.`,400);return t;}
function values(body){const raw=text(body.quoted_price,20,'the price');if(raw!==''&&!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw))throw fail('Enter a valid price of zero or more, with at most two decimal places.',400);const price=raw===''?null:(BigInt(raw.split('.')[0])*100n+BigInt((raw.split('.')[1]||'').padEnd(2,'0'))).toString();const n=price===null?null:BigInt(price);const quoted_price=n===null?null:(n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0');const term=String(body.term_length??'');if(term!==''&&(!/^\d+$/.test(term)||Number(term)<1||Number(term)>1200))throw fail('Enter a term between 1 and 1200.',400);const due_date=String(body.follow_up_mode==='automatic'?'':body.due_date||'');if(!validDate(due_date))throw fail('Enter a valid follow-up date.',400);const recipient_email=text(body.recipient_email,254,'the recipient email');if(recipient_email&&!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient_email))throw fail('Enter a valid recipient email.',400);const email_subject=text(body.email_subject,200,'the subject');if(/[\r\n]/.test(email_subject))throw fail('The subject must be one line.',400);const p={owner_user_id:id(body.owner_user_id),quoted_price,pricing_unit:text(body.pricing_unit,60,'the billing unit'),term_length:term===''?null:Number(term),term_unit:text(body.term_unit,40,'the term unit'),recipient_email,email_subject,email_body:text(body.email_body,12000,'the email draft'),due_date:due_date||null,status:body.action==='review'?'Reviewed':'Draft'};if(!['draft','review'].includes(body.action))throw fail('Choose Save draft or Save reviewed draft.',400);const computed=estimate(p.quoted_price,p.pricing_unit,p.term_length,p.term_unit);
 const manual=text(body.estimated_total,20,'the full-term estimate');if(manual&&!/^\d{1,10}(?:\.\d{1,2})?$/.test(manual))throw fail('Enter a valid full-term estimate.',400);
 if(computed!==null&&manual&&data.money(manual)!==data.money(computed))throw fail('The full-term estimate must match the quoted price and term. Update the estimate before saving.',400);
 p.estimated_total=p.quoted_price===null?null:(computed??(manual||null));
 if(p.status==='Reviewed'&&(body.confirm_review!=='yes'||p.quoted_price===null||p.estimated_total===null||!p.pricing_unit||!p.term_length||!p.term_unit||!p.recipient_email||!p.email_subject||!p.email_body))throw fail('Confirm the price, full-term estimate, billing unit, term, recipient and complete email before marking it reviewed.',400);return p;}
async function save(q,s,d,body,existing){
 if(!s.canEdit)throw fail('Your account has read-only access.');
 const {i,a}=selections(d,existing?.inventory_id||body.inventory_id,existing?.advertiser_id||body.advertiser_id);
 if(!available(i))throw fail('This placement is no longer available. Review its inventory record before continuing.',409);
 if(body.inventory_version!==fingerprint(i))throw fail('Inventory changed while this page was open. Reload to review the current terms.',409);
 const p=values(body),initial=existing||defaults(s,d,i,a),options=optionValues(body,existing,d,i);
 // Keep a previously recorded manual reminder for comparison with the linked CRM task.
 // Automatic follow-up timing is stored separately and never requires manual date entry.
 if(body.follow_up_mode==='automatic')p.due_date=existing?.due_date||null;
 for(const item of options)if(!await ownerAllowed(q,s,p.owner_user_id,item.location_id))throw fail('Choose an active owner with access to every selected location.',400);
 if((options.length||Object.hasOwn(body,'additional_placement_2')||Object.hasOwn(body,'additional_placement_3'))&&d.marketplace&&!existing?.initial_simulated_at){
  p.email_body=copy.merge(p.email_body,[copy.placement(i,d.marketplace,p),...options.map(x=>copy.placement(x.item,d.marketplace))],d.marketplace);
  if(p.email_body.length>12000)throw fail('Shorten the email to 12,000 characters or fewer.',400);
 }
 if(!await ownerAllowed(q,s,p.owner_user_id,i.space_id))throw fail('Choose an active owner with access to this location.',400);
 if(!s.canManage&&p.owner_user_id!==Number(initial.owner_user_id))throw fail('An organization administrator must change the owner.');
 const samePrice=(x,y)=>x==null&&y==null||x!=null&&y!=null&&data.money(x)===data.money(y);
 if(!await canPrice(q,s,i.space_id)&&(!samePrice(p.quoted_price,initial.quoted_price)||!samePrice(p.estimated_total,initial.estimated_total??estimate(initial.quoted_price,initial.pricing_unit,initial.term_length,initial.term_unit))||p.pricing_unit!==initial.pricing_unit||String(p.term_length??'')!==String(initial.term_length??'')||p.term_unit!==initial.term_unit))throw fail('Your account cannot change pricing or term details.');
 const version=String(body.version??'');if(!/^\d+$/.test(version)||Number(version)!==(existing?.version||0))throw fail('This plan changed. Reload before saving.',409);
 if(existing&&existing.location_id!==i.space_id)throw fail('This placement moved to another location. Review the plan with an administrator.',409);
 let row;
 const params=[p.owner_user_id,JSON.stringify(snapshot(i)),p.quoted_price,p.pricing_unit,p.term_length,p.term_unit,p.recipient_email,p.email_subject,p.email_body,p.due_date,p.status,s.actor];
 if(existing){row=(await q(`UPDATE organization_campaign_plans SET owner_user_id=$1,inventory_snapshot=$2::jsonb,quoted_price=$3,pricing_unit=$4,term_length=$5,term_unit=$6,recipient_email=$7,email_subject=$8,email_body=$9,due_date=$10,status=$11,updated_by=$12,version=version+1,updated_at=clock_timestamp(),estimated_total=$16 WHERE id=$13 AND organization_id=$14 AND version=$15 RETURNING *`,[...params,existing.id,s.organizationId,existing.version,p.estimated_total])).rows[0];}
 else{row=(await q(`INSERT INTO organization_campaign_plans(owner_user_id,inventory_snapshot,quoted_price,pricing_unit,term_length,term_unit,recipient_email,email_subject,email_body,due_date,status,created_by,updated_by,organization_id,inventory_id,advertiser_id,location_id,estimated_total) VALUES($1,$2::jsonb,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15,$16,$17) ON CONFLICT(organization_id,inventory_id,advertiser_id) DO NOTHING RETURNING *`,[...params,s.organizationId,i.id,a.id,i.space_id,p.estimated_total])).rows[0];}
 if(!row)throw fail('A saved plan already exists or was updated. Reopen it from Campaign Builder.',409);
 await q('DELETE FROM organization_campaign_placement_options WHERE organization_id=$1 AND plan_id=$2',[s.organizationId,row.id]);
 for(const x of options)await q('INSERT INTO organization_campaign_placement_options(plan_id,organization_id,inventory_id,location_id,position,inventory_snapshot) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[row.id,s.organizationId,x.inventory_id,x.location_id,x.position,JSON.stringify(x.inventory_snapshot)]);
 row.placement_options=options.map(({item,...x})=>x);
 // Drafts never create or alter CRM values. Only an explicitly reviewed plan creates a link.
 if(p.status==='Reviewed'&&!row.sales_opportunity_id){
  const matches=(await q('SELECT id FROM advertiser_sales_opportunities WHERE organization_id=$1 AND advertiser_id=$2 AND organization_opportunity_id=$3',[s.organizationId,a.id,i.id])).rows;
  let op;
  if(matches.length){
   const selected=Number(body.crm_opportunity_id);
   op=d.opportunities.find(o=>o.id===selected&&o.advertiser_id===a.id&&o.organization_opportunity_id===i.id);
   if(!op||!matches.some(m=>m.id===selected))throw fail('Choose the existing CRM opportunity to link; its owner, stage and value will be retained.',400);
  }else{
   if(body.crm_opportunity_id)throw fail('The selected CRM opportunity is no longer available.',409);
   op=(await q(`INSERT INTO advertiser_sales_opportunities(organization_id,advertiser_id,organization_opportunity_id,opportunity_name,account_owner_user_id,sales_stage,estimated_value,created_by_user_id,updated_by_user_id) VALUES($1,$2,$3,$4,$5,'Reviewed',$6,$7,$7) RETURNING id`,[s.organizationId,a.id,i.id,i.title,p.owner_user_id,p.estimated_total,s.actor])).rows[0];
   await q('INSERT INTO advertiser_sales_opportunity_locations(sales_opportunity_id,location_id) VALUES($1,$2)',[op.id,i.space_id]);
  }
  let task=d.tasks.find(t=>t.sales_opportunity_id===op.id&&t.status==='Open');
  if(!task)task=(await q(`INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,task_description,assigned_user_id,due_date,created_by_user_id,updated_by_user_id) VALUES($1,$2,$3,'Review outreach delivery and sponsor response',$4,$5,$6,$6) RETURNING id`,[s.organizationId,a.id,op.id,op.account_owner_user_id||p.owner_user_id,p.due_date,s.actor])).rows[0];
  row=(await q('UPDATE organization_campaign_plans SET sales_opportunity_id=$1,task_id=$2 WHERE id=$3 RETURNING *',[op.id,task.id,row.id])).rows[0];
 }
 row.placement_options=options.map(({item,...x})=>x);
 row.placement_options_confirmed=Boolean(existing?.placement_options_confirmed||Object.hasOwn(body,'additional_placement_2')||Object.hasOwn(body,'additional_placement_3'));
 if(row.sales_opportunity_id)await q('INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment) VALUES($1,$2,$3,$4,$5,$6)',[s.organizationId,a.id,row.sales_opportunity_id,s.actor,'Campaign plan saved',`Plan #${row.id} version ${row.version}: ${p.status}. Draft only; no email sent. Existing CRM ownership, stage and value are unchanged by later draft edits.`]);
 await q('INSERT INTO organization_campaign_plan_activity(organization_id,plan_id,version,actor_id,action,snapshot) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[s.organizationId,row.id,row.version,s.actor,p.status,JSON.stringify(row)]);
 return row;
}
module.exports={load,selections,defaults,email,snapshot,fingerprint,available,values,save,canPrice,optionKey,alternativeInventory,suggestedOptions,selectionParams,selectedInventory,withInventorySelection};
