'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const express=require('express');
const mail=require('../staging/outreach-mail-pilot');
const resend=require('../staging/outreach-pilot-resend');
const apolloProvider=require('../staging/outreach-pilot-apollo');
const {RECIPIENT}=require('../staging/invitation-mail');
const approved={organizationId:1,canManage:true,actor:9};
const settings={OUTREACH_EMAIL_PILOT_MODE:'manual',OUTREACH_EMAIL_PILOT_SEND_KEY:'re_test_sending',
 OUTREACH_EMAIL_PILOT_RECEIVE_KEY:'re_test_receiving',OUTREACH_EMAIL_PILOT_FROM:'test@vividspots.com',
 OUTREACH_EMAIL_PILOT_REPLY_DOMAIN:'isolated.resend.app'};
const providerId='49a3999c-0ce1-4ea6-ab68-afcd6dc2e794';
const originalMessage='<test-thread@vividspots.com>';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});

async function fixture(t){
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE organizations(id int PRIMARY KEY,name text,is_active boolean);
 CREATE TABLE users(id int PRIMARY KEY,role text,account_status text);
 CREATE TABLE organization_users(organization_id int,user_id int,role text,is_active boolean);
 CREATE TABLE spaces(id int PRIMARY KEY,organization_id int,name text,is_archived boolean);
 CREATE TABLE location_users(organization_id int,user_id int,space_id int,is_active boolean);
 CREATE TABLE advertisers(id int PRIMARY KEY,organization_id int,name text,is_active boolean);
 CREATE TABLE vivid_synthetic_staging(id int PRIMARY KEY,marker text);
 CREATE TABLE organization_campaign_plans(id int PRIMARY KEY,organization_id int,advertiser_id int,
  email_subject text,email_body text,recipient_email text,status text,owner_user_id int,sales_opportunity_id int,
  inventory_snapshot jsonb,version int DEFAULT 1,updated_at timestamptz DEFAULT now());
 CREATE TABLE organization_campaign_outreach(plan_id int PRIMARY KEY,organization_id int,initial_simulated_at timestamptz,
  follow_up_due_at timestamptz,follow_up_simulated_at timestamptz,follow_up_mode text,stopped_at timestamptz,stop_reason text,
  updated_at timestamptz);
 CREATE TABLE staging_campaign_outreach_opt_outs(organization_id int,recipient_email text);
 CREATE TABLE contract_activity(organization_id int,advertiser_id int,sales_opportunity_id int,user_id int,activity_type text,comment text);
 INSERT INTO organizations VALUES(1,'Synthetic School A',true),(2,'Synthetic School B',true);
 INSERT INTO users VALUES(9,'organization_user','active');
 INSERT INTO organization_users VALUES(1,9,'owner',true);
 INSERT INTO advertisers VALUES(1,1,'Synthetic A',true),(2,2,'Synthetic B',true);
 INSERT INTO vivid_synthetic_staging VALUES(1,'synthetic-only-v1');
 INSERT INTO organization_campaign_plans(id,organization_id,advertiser_id,email_subject,email_body,recipient_email,status,owner_user_id,sales_opportunity_id)
 VALUES(7,1,1,'Placement offer','Review Athletic Field.','sponsor@example.invalid','Reviewed',9,44),
       (8,1,1,'Other offer','Review Magazine.','sponsor2@example.invalid','Reviewed',9,45),
       (9,2,2,'Foreign','Other organization.','sponsor@example.invalid','Reviewed',9,46),
       (10,1,1,'Real contact','Blocked.','person@example.org','Reviewed',9,47);
 INSERT INTO organization_campaign_outreach(plan_id,organization_id,initial_simulated_at,follow_up_due_at,follow_up_mode)
 SELECT id,organization_id,now(),now()+interval '5 days','automatic' FROM organization_campaign_plans;
 ${mail.SCHEMA};`);
 const q=(sql,params)=>db.query(sql,params);
 const pool={connect:async()=>({query:q,release(){}})};
 return {q,pool,outreach:async plan=>(await q('SELECT * FROM organization_campaign_outreach WHERE plan_id=$1',[plan])).rows[0],
  receipt:async plan=>(await q('SELECT * FROM staging_outreach_email_pilots WHERE plan_id=$1',[plan])).rows[0]};
}

async function openPilotPage(t,pilot){
 const app=express(),session={orgUser:{id:approved.actor,organization_id:1}};
 app.use(express.urlencoded({extended:false}));
 app.use((req,_res,next)=>{req.session=session;next();});
 pilot.mount(app);
 const server=await new Promise(resolve=>{const bound=app.listen(0,'127.0.0.1',()=>resolve(bound));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port+'/_staging/outreach/email-pilot';
 const submit=values=>fetch(origin,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({plan_id:7,organization_id:1,...values})});
 return {origin,session,submit};
}

test('a manually approved private email goes only to Mike and a matched human reply stops its sandbox follow-up',async t=>{
 const f=await fixture(t);
 const calls=[];
 let payload,includeReply=false;
 const summaries=()=>Array.from({length:5},(_,i)=>({id:`4ef9a417-02e9-4d39-ad75-9611e0fcc33${i}`,
  to:[payload.reply_to],from:`Mike <${RECIPIENT}>`,created_at:new Date(Date.now()+1000).toISOString()}));
 const transport=resend.create(async (url,options)=>{
  calls.push({url,options});
  if(options.method==='POST'){
   payload=JSON.parse(options.body);
   return json({id:providerId},201);
  }
  const request=new URL(url);
  if(request.pathname==='/emails/'+providerId)return json({id:providerId,to:[RECIPIENT],message_id:originalMessage,last_event:'delivered'});
  if(request.pathname==='/emails/receiving'){
   assert.equal(request.searchParams.get('to'),payload.reply_to);
   return json({data:[...summaries().slice(0,includeReply?5:4),{...summaries()[4],from:'different@example.invalid'}]});
  }
  const item=summaries().find(row=>request.pathname.endsWith(row.id));
  assert.ok(item);
  const i=Number(item.id.at(-1)),headers={'In-Reply-To':i===0?'<different-thread@vividspots.com>':originalMessage};
  if(i===1)headers['Auto-Submitted']='auto-replied';
  if(i===2)headers['Return-Path']='<>';
  return json({...item,headers,authentication:{dmarc:i===3?'fail':'pass'},text:'Reply body should not be stored.'});
 },settings);
 const pilot=mail.create({...f,organizationId:1,transport});
 assert.equal(resend.create(()=>assert.fail('must stay offline'),{}),null);
 await pilot.poll();
 assert.equal(calls.length,0);
 await assert.rejects(pilot.sendTest({...approved,canManage:false},7),/administrator/);
 await assert.rejects(pilot.sendTest({...approved,organizationId:2},9),/administrator/);
 await assert.rejects(pilot.sendTest(approved,10),/synthetic plan/);
 assert.equal(calls.length,0);
 const {origin,session,submit}=await openPilotPage(t,pilot);
 const view=await fetch(origin);
 assert.equal(view.status,200);
 assert.match(await view.text(),/Send one real test email to mike@vividspots.com/);
 assert.equal((await submit({confirm:'yes'})).status,403);
 assert.equal((await submit({csrf:session.workflowCsrf})).status,400);
 assert.equal(calls.length,0);
 assert.equal((await submit({csrf:session.workflowCsrf,confirm:'yes'})).status,303);
 assert.equal(calls[0].url,'https://api.resend.com/emails');
 assert.equal(calls[0].options.headers.authorization,'Bearer re_test_sending');
 assert.match(calls[0].options.headers['Idempotency-Key'],/^vivid-outreach-pilot\/[a-f0-9]{32}$/);
 assert.equal(payload.to,RECIPIENT);
 assert.match(payload.reply_to,/^vivid-[a-f0-9]{32}@isolated\.resend\.app$/);
 assert.match(payload.subject,/^\[Vivid private test\] Placement offer/);
 await assert.rejects(pilot.sendTest(approved,7),/already attempted/);
 assert.equal(calls.length,1);
 await pilot.poll();
 assert.equal((await f.receipt(7)).delivery_event,'delivered');
 assert.equal((await f.receipt(7)).reply_id,null,'Unrelated, automated and unauthenticated messages do not cancel follow-up');
 assert.ok((await f.outreach(7)).follow_up_due_at);
 includeReply=true;
 await pilot.poll();
 assert.equal((await f.receipt(7)).reply_id,summaries()[4].id);
 assert.equal((await f.outreach(7)).follow_up_due_at,null);
 assert.equal((await f.outreach(7)).stop_reason,'Test email reply detected');
 assert.ok((await f.outreach(8)).follow_up_due_at);
 assert.ok((await f.outreach(9)).follow_up_due_at);
 assert.deepEqual((await f.q('SELECT user_id,comment FROM contract_activity')).rows,
  [{user_id:null,comment:'Test email reply detected.'}]);
 assert.doesNotMatch(JSON.stringify(await f.receipt(7)),/Reply body should not be stored/);
 const count=calls.length;
 await pilot.poll();
 assert.equal(calls.length,count);
});

test('the Resend onboarding sender uses the isolated key and only sends to the test Gmail inbox',async()=>{
 const urls=[2,4,5].map(id=>'https://private.example.invalid/advertise/test/location/1/opportunity/'+id);
 let payload;
 const transport=resend.create(async(url,options)=>{
  assert.equal(url,'https://api.resend.com/emails');
  assert.equal(options.headers.authorization,'Bearer re_test_receiving');
  payload=JSON.parse(options.body);
  return json({id:'105bab93-64c5-424b-be9a-3fa5e0f34562'});
 },{...settings,OUTREACH_EMAIL_PILOT_FROM:'onboarding@resend.dev'});
 const requestKey='vivid-outreach-pilot/'+'a'.repeat(32);
 await transport.send({address:transport.replyAddress('a'.repeat(32)),requestKey,subject:'Private test',text:urls.join('\n')});
 assert.equal(payload.to,'michaelandrewdevoe@gmail.com');
 assert.equal(payload.from,'Vivid Private Test <onboarding@resend.dev>');
 for(const url of urls)assert.ok(payload.html.includes('<a href="'+url+'">'+url+'</a>'));
 assert.equal(resend.create(fetch,{...settings,OUTREACH_EMAIL_PILOT_FROM:'anything@resend.dev'}),null);
});

test('linking the existing Apollo message stops only the selected pending follow-up when Apollo records the reply',async t=>{
 const f=await fixture(t);
 const sequenceId='a'.repeat(24),contactId='b'.repeat(24),messageId='c'.repeat(24);
 const settings={OUTREACH_APOLLO_PILOT_KEY:'test_read_only_key',OUTREACH_APOLLO_PILOT_SEQUENCE_ID:sequenceId,
  OUTREACH_APOLLO_PILOT_CONTACT_ID:contactId,OUTREACH_APOLLO_PILOT_MESSAGE_ID:messageId};
 let calls=0;
 const testMessage={id:messageId,emailer_campaign_id:sequenceId,contact_id:contactId,status:'completed',replied:false};
 let messages=[testMessage];
 const apollo=apolloProvider.create(async (url,options)=>{
  calls++;
  const request=new URL(url);
  assert.equal(request.origin,'https://api.apollo.io');
  assert.equal(request.pathname,'/api/v1/emailer_messages/search');
  assert.deepEqual(request.searchParams.getAll('emailer_campaign_ids[]'),[sequenceId]);
  assert.equal(options.method,'GET');
  assert.equal(options.headers['x-api-key'],settings.OUTREACH_APOLLO_PILOT_KEY);
  assert.equal(options.redirect,'error');
  assert.equal(request.href.includes(settings.OUTREACH_APOLLO_PILOT_KEY),false);
  return json({emailer_messages:messages});
 },settings);
 assert.equal(apolloProvider.create(()=>assert.fail('must stay offline'),{}),null);
 const pilot=mail.create({...f,organizationId:1,apollo});
 const {origin,session,submit}=await openPilotPage(t,pilot);
 assert.match(await (await fetch(origin)).text(),/Link existing Apollo test/);
 assert.equal((await submit({provider:'apollo'})).status,403);
 const link={provider:'apollo',csrf:session.workflowCsrf};
 for(const plan_id of [9,10])assert.equal((await submit({...link,plan_id})).status,409);
 assert.equal((await submit(link)).status,303);
 assert.equal((await submit({...link,plan_id:8})).status,409);
 assert.equal(calls,0,'Linking an existing Apollo message never sends an email');
 await pilot.poll();
 assert.ok((await f.outreach(7)).follow_up_due_at);
 messages=[{...testMessage,contact_id:'d'.repeat(24),replied:true}];
 await pilot.poll();
 assert.equal((await f.receipt(7)).check_failed,true);
 assert.ok((await f.outreach(7)).follow_up_due_at);
 messages=[{...testMessage,replied:true,reply_class:'out_of_office'}];
 await pilot.poll();
 assert.equal((await f.receipt(7)).reply_id,null);
 assert.ok((await f.outreach(7)).follow_up_due_at);
 messages=[{...testMessage,replied:true}];
 await pilot.poll();
 assert.equal((await f.receipt(7)).reply_id,apollo.providerId);
 assert.equal((await f.outreach(7)).follow_up_due_at,null);
 assert.equal((await f.outreach(7)).stop_reason,'Test email reply detected');
 assert.deepEqual((await f.q('SELECT sales_opportunity_id,comment FROM contract_activity')).rows,
  [{sales_opportunity_id:44,comment:'Test email reply detected.'}]);
 assert.ok((await f.outreach(8)).follow_up_due_at);
 assert.ok((await f.outreach(9)).follow_up_due_at);
 assert.match(await (await fetch(origin)).text(),/Reply matched\. Follow-up stopped\./);
 await pilot.poll();
 assert.equal(calls,4);
});

test('an unconfirmed email attempt stays visible and does not retry',async t=>{
 const f=await fixture(t);
 let calls=0;
 const transport=resend.create(async()=>{
  calls++;
  throw Error('Transport stopped after submission');
 },settings);
 const pilot=mail.create({...f,organizationId:1,transport});
 await pilot.sendTest(approved,7);
 assert.equal((await f.receipt(7)).state,'uncertain');
 await assert.rejects(pilot.sendTest(approved,7),/already attempted/);
 await pilot.poll();
 assert.equal(calls,1);
 assert.ok((await f.outreach(7)).follow_up_due_at);
});
