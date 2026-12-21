'use strict';
const {randomUUID}=require('node:crypto');
const {fail}=require('./access');

const schoolSlug='saint-john-neumann-high-school-23';
const pilotPlacements=[24,20,25];
const pilotEmail='mike@vividspots.com';
const isSchool=(org,slug)=>Number(org)===23 && String(slug)===schoolSlug;
const pathFor=(campus,id)=>'/advertise/'+schoolSlug+'/location/'+campus+'/opportunity/'+id;
const uuid=value=>typeof value==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);

async function install(client){
 await client.query(`CREATE TABLE IF NOT EXISTS organization_sponsor_journeys(
   id uuid PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
   location_id integer NOT NULL REFERENCES spaces(id), placement_id integer NOT NULL REFERENCES organization_opportunities(id),
   pilot boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), opened_at timestamptz,
   advertiser_id integer REFERENCES advertisers(id), sales_id integer REFERENCES advertiser_sales_opportunities(id),
   email text, request_id integer UNIQUE REFERENCES organization_advertising_requests(id));
   CREATE UNIQUE INDEX IF NOT EXISTS one_sjn_invite_per_placement ON organization_sponsor_journeys(organization_id,placement_id) WHERE pilot;
   ALTER TABLE IF EXISTS organization_sjn_email_pilot ADD COLUMN IF NOT EXISTS follow_up_recorded_at timestamptz;
   CREATE TABLE IF NOT EXISTS organization_sponsor_questions(
     submission_id uuid PRIMARY KEY, journey_id uuid NOT NULL REFERENCES organization_sponsor_journeys(id),
     question text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
   CREATE INDEX IF NOT EXISTS sponsor_questions_by_journey ON organization_sponsor_questions(journey_id);
   CREATE TABLE IF NOT EXISTS organization_sponsor_pilot_contacts(
     organization_id integer PRIMARY KEY REFERENCES organizations(id), advertiser_id integer REFERENCES advertisers(id));`);
}

// Issued by the pilot administrator. These links identify one test message, never a login.
async function recordAcceptedPilot(q){
 const table=(await q("SELECT to_regclass('organization_sjn_email_pilot') AS pilot")).rows[0].pilot;
 if(!table)return;
 const sent=(await q("SELECT 1 FROM organization_sjn_email_pilot WHERE organization_id=23 AND initial_state='sent'")).rows.length;
 if(!sent)return;
 const links=await pilotLinks(q);
 if(!links.size)return;
 await q('INSERT INTO organization_sponsor_pilot_contacts(organization_id) VALUES(23) ON CONFLICT DO NOTHING');
 const row=(await q('SELECT advertiser_id FROM organization_sponsor_pilot_contacts WHERE organization_id=23 FOR UPDATE')).rows[0];
 let advertiser=row.advertiser_id;
 if(!advertiser){
  advertiser=(await q("INSERT INTO advertisers(organization_id,name,contact_name,contact_email,relationship_status,is_active) VALUES(23,'Vivid Spots · SJN email test','Mike DeVoe',$1,'Prospect',true) RETURNING id",[pilotEmail])).rows[0].id;
  await q('UPDATE organization_sponsor_pilot_contacts SET advertiser_id=$1 WHERE organization_id=23',[advertiser]);
 }
 await q('UPDATE organization_sponsor_journeys SET advertiser_id=$1,email=$2 WHERE organization_id=23 AND pilot AND advertiser_id IS NULL',[advertiser,pilotEmail]);
}
async function pilotLinks(q){
 const links=new Map();
 for(const placement of pilotPlacements){
  const row=(await q(`INSERT INTO organization_sponsor_journeys(id,organization_id,location_id,placement_id,pilot)
   SELECT $1,23,44,p.id,true FROM organization_opportunities p JOIN organizations o ON o.id=p.organization_id
   WHERE o.slug=$2 AND o.id=23 AND p.space_id=44 AND p.id=$3
   ON CONFLICT(organization_id,placement_id) WHERE pilot DO UPDATE SET pilot=true RETURNING id`,[randomUUID(),schoolSlug,placement])).rows[0];
  if(row)links.set(pathFor(44,placement),row.id);
 }
 return links;
}
function sessionJourney(req,placement){
 const visits=req.session.sponsorVisits||(req.session.sponsorVisits={});
 const key=String(placement);
 if(!visits[key]){
   const keys=Object.keys(visits);
   if(keys.length>=20)delete visits[keys[0]];
   visits[key]={id:randomUUID()};
 }
 return visits[key];
}
async function openPlacement(q,req,res,organization,location,placement){
 if(!isSchool(organization.id,organization.slug))return false;
 res.set('Cache-Control','private, no-store').set('Referrer-Policy','no-referrer');
 const visit=sessionJourney(req,placement.id);
 if(req.query.sjn_invite===undefined)return false;
 const token=req.query.sjn_invite;
 if(uuid(token)){
  const result=await q(`UPDATE organization_sponsor_journeys SET opened_at=COALESCE(opened_at,now())
   WHERE id=$1 AND organization_id=$2 AND location_id=$3 AND placement_id=$4 AND pilot
   AND created_at>now()-interval '90 days' RETURNING id`,[token,organization.id,location.id,placement.id]);
  if(result.rows[0])visit.id=result.rows[0].id;
 }
 res.redirect(303,pathFor(location.id,placement.id));
 return true;
}
async function placement(q,location,id,lock=false){
 const row=(await q(`SELECT p.id,p.space_id,p.organization_id,p.title,p.price,s.name AS campus,
   r.user_id AS owner,r.name AS rep_name
   FROM organization_opportunities p JOIN organizations o ON o.id=p.organization_id
   JOIN spaces s ON s.id=p.space_id AND s.organization_id=o.id
   LEFT JOIN organization_responsibility a ON a.organization_id=o.id AND a.dataset='live' AND a.root_kind='opportunity' AND a.root_id=p.id
   LEFT JOIN organization_sales_reps r ON r.organization_id=o.id AND r.dataset='live' AND r.id=a.rep_id AND r.is_active
   WHERE o.id=23 AND o.slug=$1 AND COALESCE(o.is_active,true) AND NOT COALESCE(s.is_archived,false)
   AND p.id=$2 AND p.space_id=$3 AND COALESCE(p.is_active,true) AND p.status='Available'
   AND (p.available_from IS NULL OR p.available_from<=CURRENT_DATE) AND (p.available_until IS NULL OR p.available_until>=CURRENT_DATE)
   ${lock?'FOR UPDATE OF p':''}`,[schoolSlug,id,location])).rows[0];
 if(!row)throw fail('This sponsorship is no longer available.',404);
 return row;
}
async function contact(q,item,jid,person){
 await q(`INSERT INTO organization_sponsor_journeys(id,organization_id,location_id,placement_id)
 VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`,[jid,item.organization_id,item.space_id,item.id]);
 const j=(await q(`SELECT * FROM organization_sponsor_journeys WHERE id=$1 AND organization_id=$2 AND location_id=$3 AND placement_id=$4 FOR UPDATE`,[jid,item.organization_id,item.space_id,item.id])).rows[0];
 if(!j)throw fail('Reopen the placement to continue.',409);
 // A forwarded invitation or a shared browser must never attach a stranger to a saved account.
 if((j.pilot&&person.email!==pilotEmail)||(j.email&&j.email!==person.email))return contact(q,item,randomUUID(),person);
 if(j.sales_id)return j;
 let advertiser=j.advertiser_id;
 if(j.pilot&&!advertiser){
  await q('INSERT INTO organization_sponsor_pilot_contacts(organization_id) VALUES(23) ON CONFLICT DO NOTHING');
  advertiser=(await q('SELECT advertiser_id FROM organization_sponsor_pilot_contacts WHERE organization_id=23 FOR UPDATE')).rows[0].advertiser_id;
 }
 if(!advertiser){
  advertiser=(await q(`INSERT INTO advertisers(organization_id,name,contact_name,contact_email,account_owner_user_id,relationship_status,is_active)
   VALUES($1,$2,$3,$4,$5,'Prospect',true) RETURNING id`,[item.organization_id,person.business||person.name,person.name,person.email,item.owner])).rows[0].id;
  if(j.pilot)await q('UPDATE organization_sponsor_pilot_contacts SET advertiser_id=$1 WHERE organization_id=23',[advertiser]);
 }
 const sale=(await q(`INSERT INTO advertiser_sales_opportunities(organization_id,advertiser_id,organization_opportunity_id,opportunity_name,account_owner_user_id,sales_stage,estimated_value)
 VALUES($1,$2,$3,$4,$5,'Interested',0) RETURNING id`,[item.organization_id,advertiser,item.id,item.title,item.owner])).rows[0].id;
 await q('INSERT INTO advertiser_sales_opportunity_locations(sales_opportunity_id,location_id) VALUES($1,$2)',[sale,item.space_id]);
 return (await q('UPDATE organization_sponsor_journeys SET advertiser_id=$2,sales_id=$3,email=$4 WHERE id=$1 RETURNING *',[j.id,advertiser,sale,person.email])).rows[0];
}
async function stopPending(q,j){
 // Only the recipient-scoped pilot invitation can stop its corresponding pending send.
 if(j.pilot)await q("UPDATE organization_sjn_email_pilot SET follow_up_state='stopped',follow_up_recorded_at=clock_timestamp() WHERE organization_id=$1 AND follow_up_state='pending'",[j.organization_id]);
}
const activity=(q,j,label,note)=>q(`INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,activity_type,comment)
 VALUES($1,$2,$3,$4,$5)`,[j.organization_id,j.advertiser_id,j.sales_id,label,note]);
async function saveQuestion(q,item,visit,person,submission,question){
 const repeat=(await q('SELECT journey_id FROM organization_sponsor_questions WHERE submission_id=$1',[submission])).rows[0];
 if(repeat)return repeat.journey_id;
 const j=await contact(q,item,visit.id,person);
 const saved=await q('INSERT INTO organization_sponsor_questions(submission_id,journey_id,question) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING submission_id',[submission,j.id,question]);
 if(!saved.rows.length)return (await q('SELECT journey_id FROM organization_sponsor_questions WHERE submission_id=$1',[submission])).rows[0].journey_id;
 await activity(q,j,'Sponsor inquiry',question);
 await q(`INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,assigned_user_id,due_date,task_description)
 VALUES($1,$2,$3,$4,CURRENT_DATE,$5)`,[item.organization_id,j.advertiser_id,j.sales_id,item.owner,'Reply to '+person.name+' about '+item.title+(item.rep_name?' · '+item.rep_name:'')]);
 await stopPending(q,j);
 return j.id;
}
async function linkRequest(q,item,visit,person,requestId){
 const j=await contact(q,item,visit.id,person);
 if(j.request_id&&j.request_id!==requestId)throw fail('A request has already been submitted from this visit.',409);
 await q('UPDATE organization_sponsor_journeys SET request_id=$2 WHERE id=$1',[j.id,requestId]);
 await q(`UPDATE organization_advertising_requests SET created_advertiser_id=$1,
 assigned_organization_user_id=(SELECT id FROM organization_users WHERE organization_id=$2 AND user_id=$3 AND COALESCE(is_active,true) ORDER BY id LIMIT 1)
 WHERE id=$4 AND organization_id=$2 AND location_id=$5`,[j.advertiser_id,item.organization_id,item.owner,requestId,item.space_id]);
 await q("UPDATE advertiser_sales_opportunities SET sales_stage='Proposal',estimated_value=$2,updated_at=now() WHERE id=$1 AND sales_stage='Interested'",[j.sales_id,item.price||0]);
 await activity(q,j,'Sponsorship requested',item.title);
 await stopPending(q,j);
 return j;
}
async function approve(client,org,requestId){
 if(Number(org)!==23)return;
 const j=(await client.query('SELECT * FROM organization_sponsor_journeys WHERE organization_id=$1 AND request_id=$2',[org,requestId])).rows[0];
 if(!j)return;
 await client.query("UPDATE advertiser_sales_opportunities SET sales_stage='Won',updated_at=now() WHERE id=$1 AND organization_id=$2 AND advertiser_id=$3",[j.sales_id,org,j.advertiser_id]);
 await client.query("UPDATE advertisers SET relationship_status='Active' WHERE id=$1 AND organization_id=$2 AND relationship_status='Prospect'",[j.advertiser_id,org]);
 await activity(client.query.bind(client),j,'Sponsorship approved','Advertiser account linked to the approved placement.');
}
module.exports={schoolSlug,isSchool,pathFor,uuid,install,pilotLinks,recordAcceptedPilot,sessionJourney,openPlacement,placement,saveQuestion,linkRequest,approve};
