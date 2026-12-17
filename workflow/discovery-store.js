'use strict';
const {createHash}=require('node:crypto');
const {fail,id}=require('./access'),campaign=require('./campaign-store'),providers=require('./discovery-providers');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const digest=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function inventory(d,value){const i=d.inventory.find(x=>x.id===id(value));if(!i)throw fail('Placement not found in your permitted locations.',404);return i;}
function editable(s,i){if(!s.canEdit)throw fail('Your account has read-only access.');if(!campaign.available(i))throw fail('This placement is no longer available.',409);}
async function load(q,s,i){const searches=(await q("SELECT * FROM organization_sponsor_searches WHERE organization_id=$1 AND inventory_id=$2 AND location_id=$3 AND (criteria->>'source') IS DISTINCT FROM 'queue-review' ORDER BY id DESC LIMIT 30",[s.organizationId,i.id,i.space_id])).rows;const recent=s.sponsorDiscovery&&searches.find(x=>x.status==='Complete'&&Array.isArray(x.provider_ids));
 if(recent){const candidates=(await q('SELECT * FROM organization_sponsor_candidates WHERE organization_id=$1 AND inventory_id=$2 AND location_id=$3 AND provider=$4 AND provider_id=ANY($5::text[])',[s.organizationId,i.id,i.space_id,recent.provider,recent.provider_ids])).rows;return {searches,candidates};}
 const candidates=(await q('SELECT * FROM organization_sponsor_candidates WHERE organization_id=$1 AND inventory_id=$2 AND location_id=$3 ORDER BY id DESC LIMIT 200',[s.organizationId,i.id,i.space_id])).rows;return {searches,candidates};}
async function beginSearch(q,s,d,body,provider){const i=inventory(d,body.inventory_id);editable(s,i);if(!provider?.search)throw fail('Company search is not connected in this workspace.',409);if(body.confirm_search!=='yes')throw fail('Confirm the search before continuing.',400);const c=provider.criteria ? provider.criteria(body) : providers.criteria(body,provider.limit||25);if(!/^[a-f0-9]{48}$/.test(String(body.request_key)))throw fail('Reload the search form.',400);
 await q('SELECT pg_advisory_xact_lock(46201,$1)',[s.organizationId]);
 const previous=(await q('SELECT * FROM organization_sponsor_searches WHERE organization_id=$1 AND request_key=$2',[s.organizationId,body.request_key])).rows[0];
 if(previous){if(previous.inventory_id!==i.id||previous.location_id!==i.space_id||digest(previous.criteria)!==digest(c))throw fail('This search was already submitted with different details.',409);return {run:previous,fresh:false};}
 const count=(await q("SELECT count(*)::int n FROM organization_sponsor_searches WHERE organization_id=$1 AND created_at>now()-interval '1 hour'",[s.organizationId])).rows[0].n;if(count>=20)throw fail('The search limit for this hour has been reached. Saved results are still available.',429);
 const run=(await q("INSERT INTO organization_sponsor_searches(organization_id,inventory_id,location_id,request_key,provider,mode,criteria,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'Running',$8) RETURNING *",[s.organizationId,i.id,i.space_id,body.request_key,provider.name,provider.mode,JSON.stringify(c),s.actor])).rows[0];return {run,fresh:true};}
async function finishSearch(q,s,d,run,rows){const i=inventory(d,run.inventory_id);editable(s,i);if(i.space_id!==run.location_id)throw fail('The placement moved. Run a new search.',409);
 for(const r of rows)await q(`INSERT INTO organization_sponsor_candidates(organization_id,inventory_id,location_id,provider,provider_id,mode,facts,first_search_id,last_search_id) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$8) ON CONFLICT(organization_id,inventory_id,location_id,provider,provider_id) DO UPDATE SET last_search_id=EXCLUDED.last_search_id,updated_at=now(),
   facts=CASE WHEN EXCLUDED.provider='local-directory' THEN organization_sponsor_candidates.facts || jsonb_build_object('miles',EXCLUDED.facts->'miles','address',EXCLUDED.facts->'address')
   ELSE organization_sponsor_candidates.facts END`,[s.organizationId,i.id,i.space_id,run.provider,r.provider_id,run.mode,JSON.stringify(r.facts),run.id]);
 if(s.sponsorDiscovery&&['apollo','local-directory'].includes(run.provider))await q('UPDATE organization_sponsor_searches SET provider_ids=$1::jsonb WHERE id=$2 AND organization_id=$3',[JSON.stringify(rows.map(r=>r.provider_id)),run.id,s.organizationId]);
 // Keep the first reviewed facts stable; later searches do not rewrite an enrolled identity.
 await q("UPDATE organization_sponsor_searches SET status='Complete',result_count=$1,finished_at=now() WHERE id=$2 AND organization_id=$3 AND status='Running'",[rows.length,run.id,s.organizationId]);}
async function enroll(q,s,d,candidateId,body){
 if(!s.canEdit)throw fail('Your account has read-only access.');
 const c=(await q('SELECT * FROM organization_sponsor_candidates WHERE id=$1 AND organization_id=$2 AND location_id=ANY($3::int[]) FOR UPDATE',[id(candidateId),s.organizationId,s.locationIds])).rows[0];if(!c)throw fail('Prospect not found.',404);const i=inventory(d,c.inventory_id);editable(s,i);if(i.space_id!==c.location_id)throw fail('This placement moved. Review the prospect again.',409);
 if(c.plan_id){const p=d.plans.find(x=>x.id===c.plan_id);if(!p)throw fail('Linked plan is outside your permitted records.',404);return p;}
 if(String(c.version)!==String(body.version))throw fail('Prospect changed. Reload before saving.',409);
 if(body.confirm_identity!=='yes')throw fail('Review the company identity and any existing sponsor record before continuing.',400);
 let a;if(body.advertiser_id==='new'){
  const initial=campaign.defaults(s,d,i,{name:c.facts.name}),owner=initial.owner_user_id;
  a=(await q('INSERT INTO advertisers(organization_id,name,website,account_owner_user_id) VALUES($1,$2,$3,$4) RETURNING *',[s.organizationId,c.facts.name,c.facts.website||null,owner])).rows[0];
 }else{a=d.advertisers.find(x=>x.id===id(body.advertiser_id));if(!a)throw fail('Sponsor not found in your permitted records.',404);}
 await q('UPDATE organization_sponsor_candidates SET advertiser_id=$1,reviewed_by=$2,reviewed_at=now(),version=version+1 WHERE id=$3',[a.id,s.actor,c.id]);
 d=await campaign.load(q,s);const existing=d.plans.find(p=>p.inventory_id===i.id&&p.advertiser_id===a.id);let p=existing;
 if(!p){const defaults=campaign.defaults(s,d,i,a);p=await campaign.save(q,s,d,{...defaults,action:'draft',version:'0',inventory_id:i.id,advertiser_id:a.id,inventory_version:campaign.fingerprint(i)},null);}
 await q('UPDATE organization_sponsor_candidates SET plan_id=$1 WHERE id=$2',[p.id,c.id]);if(s.sponsorDiscovery)await require('./sponsor-queue').planned(q,s,i,c);
 return p;
}
function inputs(s,d,p){const {i,a}=campaign.selections(d,p.inventory_id,p.advertiser_id);return {organization:s.organizationName,placement:campaign.snapshot(i),sponsor:{id:a.id,name:a.name,website:a.website||'',contact_name:a.contact_name||''},quote:{price:p.quoted_price,billing_unit:p.pricing_unit,term_length:p.term_length,term_unit:p.term_unit,estimated_total:p.estimated_total},current_draft:{subject:p.email_subject,body:p.email_body},version:p.version};}
async function beginProposal(q,s,d,p,body,provider){const i=inventory(d,p.inventory_id);editable(s,i);if(!provider?.generate)throw fail('AI draft assistance is not connected in this workspace.',409);if(body.confirm_generate!=='yes')throw fail('Confirm draft assistance before continuing.',400);if(String(p.version)!==String(body.version))throw fail('Save or reload the current draft before generating suggestions.',409);
 const facts=inputs(s,d,p),input_hash=digest(facts);await q('SELECT pg_advisory_xact_lock(46202,$1)',[s.organizationId]);
 const old=(await q('SELECT * FROM organization_outreach_proposals WHERE plan_id=$1 AND plan_version=$2',[p.id,p.version])).rows[0];if(old)return {row:old,fresh:false,facts};
 const count=(await q("SELECT count(*)::int n FROM organization_outreach_proposals WHERE organization_id=$1 AND created_at>now()-interval '1 hour'",[s.organizationId])).rows[0].n;if(count>=20)throw fail('Draft assistance limit reached for this hour.',429);
 const row=(await q("INSERT INTO organization_outreach_proposals(organization_id,plan_id,plan_version,input_hash,provider,mode,status,created_by) VALUES($1,$2,$3,$4,$5,$6,'Running',$7) RETURNING *",[s.organizationId,p.id,p.version,input_hash,provider.name,provider.mode,s.actor])).rows[0];return {row,fresh:true,facts};}
async function applyProposal(q,s,d,p,proposalId,body){const x=(await q('SELECT * FROM organization_outreach_proposals WHERE id=$1 AND organization_id=$2 AND plan_id=$3 FOR UPDATE',[id(proposalId),s.organizationId,p.id])).rows[0];if(!x)throw fail('Draft suggestion not found.',404);if(!s.canEdit)throw fail('Your account has read-only access.');if(x.status!=='Complete'||x.plan_version!==p.version||String(body.version)!==String(p.version)||x.input_hash!==digest(inputs(s,d,p)))throw fail('The plan or its source details changed. Save the current draft and request a new suggestion.',409);if(body.confirm_apply!=='yes')throw fail('Review the suggested copy before applying it.',400);
 const {i}=campaign.selections(d,p.inventory_id,p.advertiser_id);const updated=await campaign.save(q,s,d,{...p,due_date:require('./data').day(p.due_date),action:'draft',inventory_version:campaign.fingerprint(i),email_subject:x.content.subject,email_body:x.content.body},p);
 await q("UPDATE organization_outreach_proposals SET status='Applied',applied_by=$1 WHERE id=$2",[s.actor,x.id]);return updated;}
module.exports={inventory,editable,load,beginSearch,finishSearch,enroll,inputs,beginProposal,applyProposal,digest};
