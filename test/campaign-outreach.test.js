'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite'),express=require('express'),session=require('express-session');
const {prepare}=require('../staging/prepare'),{bootstrap}=require('../staging/start'),{mount}=require('../workflow/routes');
const outreach=require('../workflow/outreach'),campaign=require('../workflow/campaign-store');
const apolloProvider=require('../staging/outreach-pilot-apollo'),mailPilot=require('../staging/outreach-mail-pilot');
const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
test('manual and automatic outreach/follow-up are independent; CRM stays populated and simulated delivery is idempotent',async()=>{
 const db=new PGlite(),q=(s,p)=>p?db.query(s,p):db.exec(s).then(a=>a.at(-1)),client={query:q,release(){}},pool={connect:async()=>client};
 const old=process.env.STAGING_QA_PASSWORD;process.env.STAGING_QA_PASSWORD='outreach-synthetic-password-'.repeat(3);let server;
 try{
 await bootstrap(pool,prepare(require('node:path').resolve(__dirname,'..')));const f=await require('../staging/workflow-fixtures').seed(pool);
 const publicOrigin='https://private.example.invalid';
 const provider=require('../staging/discovery-provider').create(q,{baseUrl:publicOrigin});
 await q(mailPilot.SCHEMA);
 const contactId='1'.repeat(24),mailboxId='2'.repeat(24),scheduleId='3'.repeat(24);
 const recoveredSequenceId='d'.repeat(24),recoveredMessageId='4'.repeat(24);
 const testEmail='michaelandrewdevoe@gmail.com',sequences=new Map();
 let enrollments=0,rejectNextEnrollment=false;
 const json=data=>new Response(JSON.stringify(data));
 const apollo=apolloProvider.create(async(address,options)=>{
  const url=new URL(address);
  assert.equal(url.origin,'https://api.apollo.io');
  if(url.pathname===`/api/v1/contacts/${contactId}`){
   assert.equal(options.method,'GET');
   return json({contact:{id:contactId,email:testEmail}});
  }
  if(url.pathname==='/api/v1/sequences'){
   assert.equal(options.headers['x-api-key'],'test_send_key');
   assert.equal(options.method,'POST');
   const sequence=JSON.parse(options.body);
   assert.equal(sequence.active,true);
   assert.equal(sequence.emailer_schedule_id,scheduleId);
   assert.equal(sequence.emailer_steps.length,1);
   assert.equal(sequence.emailer_steps[0].emailer_touches.length,1);
   const emailHtml=sequence.emailer_steps[0].emailer_touches[0].emailer_template.body_html;
   assert.match(emailHtml,/Synthetic test only\./);
   assert.ok(emailHtml.includes('<a href="https://private.example.invalid/advertise/test?one=1&amp;two=2">'));
   const id=(sequences.size+10).toString(16).repeat(24);
   sequences.set(id,{message:null});
   return json({emailer_campaign:{id,active:true}});
  }
  if(url.pathname.endsWith('/add_contact_ids')){
   assert.equal(options.method,'POST');
   assert.deepEqual(url.searchParams.getAll('contact_ids[]'),[contactId]);
   assert.equal(url.searchParams.get('send_email_from_email_account_id'),mailboxId);
   const sequenceId=url.searchParams.get('emailer_campaign_id');
   assert.ok(sequences.has(sequenceId));
   if(rejectNextEnrollment){
    rejectNextEnrollment=false;
    return new Response(JSON.stringify({error_code:'invalid_request'}),{status:422});
   }
   const messageId=(++enrollments).toString(16).padStart(24,'0');
   const sequence=sequences.get(sequenceId);
   sequence.message={id:messageId,contact_id:contactId,emailer_campaign_id:sequenceId,status:'scheduled',replied:false};
   if(enrollments===1)throw Error('Provider accepted enrollment before the response was lost.');
   return json({contacts:[{id:contactId}]});
  }
  assert.equal(options.method,'GET');
  assert.equal(options.headers['x-api-key'],'test_read_key');
  assert.equal(url.pathname,'/api/v1/emailer_messages/search');
  const message=sequences.get(url.searchParams.get('emailer_campaign_ids[]')).message;
  return json({emailer_messages:message?[message]:[]});
 },{OUTREACH_APOLLO_PILOT_KEY:'test_read_key',OUTREACH_APOLLO_PILOT_SEND_KEY:'test_send_key',
  OUTREACH_APOLLO_PILOT_CONTACT_ID:contactId,OUTREACH_APOLLO_PILOT_EMAIL_ACCOUNT_ID:mailboxId,OUTREACH_APOLLO_PILOT_SCHEDULE_ID:scheduleId,
  OUTREACH_APOLLO_PILOT_RECOVER_SEQUENCE_ID:recoveredSequenceId,OUTREACH_APOLLO_PILOT_RECOVER_MESSAGE_ID:recoveredMessageId});
 const app=express();app.use(express.urlencoded({extended:false}));app.use(session({secret:'test-only',resave:false,saveUninitialized:false}));
 app.use('/_staging/outreach/opt-out',(req,res,next)=>{
  if(req.method==='POST'&&req.get('origin')!==publicOrigin)return res.sendStatus(403);
  next();
 });
 app.get('/fixture/:name',(req,res)=>{const n=req.params.name;req.session.orgUser={id:f.users[n],organization_id:n==='owner-b'?f.foreignOrg:f.org};res.send('ok');});
 mount(app,{q,pool,providers:provider});
 const pilot=mailPilot.create({q,pool,organizationId:f.org,apollo,simulation:provider.outreach});
 pilot.mount(app);
 server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const origin='http://127.0.0.1:'+server.address().port,cookies={};
 for(const n of ['owner-a','owner-b','reader-a']){const r=await fetch(origin+'/fixture/'+n);await r.text();cookies[n]=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');}
 const get=async(path,n='owner-a')=>fetch(origin+path,{headers:{cookie:cookies[n]},redirect:'manual'});
 const post=async(path,body,n='owner-a')=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie:cookies[n],'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
 const base='?organization_id='+f.org;
 await q('INSERT INTO organization_workflow_settings(organization_id,crm_enabled) VALUES($1,false)',[f.org]);
 const record=async id=>(await q('SELECT p.*,m.outreach_mode,m.follow_up_mode,m.follow_up_days,m.initial_simulated_at,m.follow_up_due_at,m.follow_up_simulated_at,m.stopped_at,m.stop_reason FROM organization_campaign_plans p JOIN organization_campaign_outreach m ON m.plan_id=p.id WHERE p.id=$1',[id])).rows[0];
 const deliveries=async id=>(await q('SELECT kind,mode FROM organization_campaign_outreach_receipts WHERE plan_id=$1 ORDER BY id',[id])).rows;
 const planValues=(html,a,mode,follow)=>({...hidden(html),owner_user_id:f.users['owner-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Per Year',term_length:1,term_unit:'Years',recipient_email:'sponsor-'+a+'@example.invalid',email_subject:'Synthetic reviewed placement',email_body:'Synthetic test only.\n\n'+publicOrigin+'/advertise/test?one=1&two=2',due_date:'',action:'review',confirm_review:'yes',outreach_mode:mode,follow_up_mode:follow,follow_up_days:'5'});
 const plans=[];
 for(const [mode,follow] of [['review','manual'],['review','automatic'],['automatic','manual'],['automatic','automatic']]){
  const a=(await q("INSERT INTO advertisers(organization_id,name,account_owner_user_id) VALUES($1,$2,$3) RETURNING id",[f.org,'Synthetic '+mode+' '+follow,f.users['owner-a']])).rows[0].id;
  const path='/org-campaign-builder/new'+base+'&inventory_id='+f.inventory+'&advertiser_id='+a;
  const html=await(await get(path)).text();assert.match(html,/Initial outreach/);assert.match(html,/Automatic follow-up/);assert.match(html,/all delivery is simulated/);
  const body=planValues(html,a,mode,follow);
  // A draft, even with both automatic options selected, cannot create a receipt or CRM link.
  const created=await post('/org-campaign-plans'+base,{...body,action:'draft'});assert.equal(created.status,303,await created.text());const planPath=created.headers.get('location');
  let p=(await q('SELECT * FROM organization_campaign_plans WHERE advertiser_id=$1 AND inventory_id=$2',[a,f.inventory])).rows[0];
  assert.equal(p.sales_opportunity_id,null);assert.deepEqual(await deliveries(p.id),[]);
  const editHtml=await(await get(planPath)).text();
  const reviewed=await post('/org-campaign-plans/'+p.id+base,{...body,...hidden(editHtml),action:'review',confirm_review:'yes'});
  assert.equal(reviewed.status,303,await reviewed.text());p=await record(p.id);
  assert.ok(p.sales_opportunity_id&&p.task_id,'reviewed plan always links CRM and follow-up task even when CRM is hidden');
  assert.equal(p.outreach_mode,mode);assert.equal(p.follow_up_mode,follow);assert.equal(Boolean(p.initial_simulated_at),mode==='automatic');
  assert.equal(Boolean(p.follow_up_due_at),mode==='automatic'&&follow==='automatic');
  const expected=mode==='automatic'?'Contacted':'Reviewed';
  assert.equal((await q('SELECT sales_stage FROM advertiser_sales_opportunities WHERE id=$1',[p.sales_opportunity_id])).rows[0].sales_stage,expected);
  assert.deepEqual(await deliveries(p.id),mode==='automatic'?[{kind:'initial',mode:'simulation'}]:[]);
  plans.push({p,body,path:planPath});
 }
 // CRM is hidden from the sponsor workspace, not deleted.
 const crm=await(await get('/org-sponsors'+base)).text();assert.match(crm,/CRM is off/);assert.doesNotMatch(crm,/<h2>Sales stages/);
 const action=async(item,name,n='owner-a')=>{
  const p=await record(item.p.id),html=await(await get(item.path,n)).text();
  return post('/org-campaign-plans/'+p.id+'/outreach'+base,{...hidden(html),action:name,version:p.version,confirm:'yes'},n);
 };
 // Manual initial outreach may be reviewed and simulated separately.
 assert.equal((await action(plans[0],'initial')).status,303);assert.equal((await action(plans[0],'initial')).status,303);
 assert.deepEqual(await deliveries(plans[0].p.id),[{kind:'initial',mode:'simulation'}]);assert.equal((await record(plans[0].p.id)).follow_up_due_at,null);
 assert.equal((await action(plans[0],'follow_up')).status,303);assert.equal((await action(plans[0],'follow_up')).status,303);
 assert.deepEqual(await deliveries(plans[0].p.id),[{kind:'initial',mode:'simulation'},{kind:'follow_up',mode:'simulation'}]);
 assert.equal((await action(plans[1],'initial')).status,303);assert.ok((await record(plans[1].p.id)).follow_up_due_at);
 // Response stops the scheduled follow-up; another automatic plan proceeds when its interval elapses.
 assert.equal((await action(plans[1],'response')).status,303);assert.ok((await record(plans[1].p.id)).stopped_at);
 assert.equal((await action(plans[1],'test_due')).status,409);
 const now=new Date(Date.now()+6*86400000);
 assert.equal(await outreach.runDue(q,pool,provider.outreach,now),1);
 assert.equal(await outreach.runDue(q,pool,provider.outreach,now),0);
 assert.deepEqual(await deliveries(plans[1].p.id),[{kind:'initial',mode:'simulation'}]);
 assert.deepEqual(await deliveries(plans[2].p.id),[{kind:'initial',mode:'simulation'}]);
 assert.deepEqual(await deliveries(plans[3].p.id),[{kind:'initial',mode:'simulation'},{kind:'follow_up',mode:'simulation'}]);
 assert.equal((await action(plans[2],'follow_up','reader-a')).status,403);
 assert.equal((await get(plans[2].path,'owner-b')).status,403);
 // Re-review cannot create a duplicate delivery or duplicate CRM opportunity.
 const item=plans[3],html=await(await get(item.path)).text();assert.match(html,/Delivery history \(simulation only\)/);
 assert.equal((await post('/org-campaign-plans/'+item.p.id+base,{...item.body,...hidden(html),action:'review',confirm_review:'yes'})).status,303);
 assert.equal((await record(item.p.id)).sales_opportunity_id,item.p.sales_opportunity_id);
 assert.equal((await deliveries(item.p.id)).length,2);
 // The disconnected production boundary cannot activate automatic delivery or commit partial changes.
 const manual=plans[2],prior=await record(manual.p.id),manualHtml=await(await get(manual.path)).text();
 const sample=provider.outreach;delete provider.outreach;
 const disabled=await post('/org-campaign-plans/'+manual.p.id+base,{...manual.body,...hidden(manualHtml),action:'review',confirm_review:'yes',follow_up_mode:'automatic'});
 assert.equal(disabled.status,400);assert.equal((await record(manual.p.id)).version,prior.version);assert.equal((await record(manual.p.id)).follow_up_mode,'manual');
 provider.outreach=sample;
 // Turning automatic follow-up on after the initial outreach schedules only that follow-up.
 const enabled=await post('/org-campaign-plans/'+manual.p.id+base,{...manual.body,...hidden(manualHtml),action:'review',confirm_review:'yes',follow_up_mode:'automatic'});
 assert.equal(enabled.status,303,await enabled.text());assert.ok((await record(manual.p.id)).follow_up_due_at);
 const changed=await(await get(manual.path)).text();
 assert.equal((await post('/org-campaign-plans/'+manual.p.id+base,{...manual.body,...hidden(changed),action:'review',confirm_review:'yes',follow_up_mode:'manual'})).status,303);
 assert.equal((await record(manual.p.id)).follow_up_due_at,null);
 assert.equal((await deliveries(manual.p.id)).length,1);
 const ready=await(await get(manual.path)).text();
 assert.equal((await post('/org-campaign-plans/'+manual.p.id+base,{...manual.body,...hidden(ready),action:'review',confirm_review:'yes',follow_up_mode:'automatic'})).status,303);
 assert.equal((await action(manual,'test_due')).status,303);
 assert.equal((await deliveries(manual.p.id)).length,2);
 assert.equal((await action(manual,'test_due')).status,409);
 assert.equal((await deliveries(manual.p.id)).length,2);

 // A reply stopped this plan only. An opt-out also covers every plan for the address within the organization.
 const optedOut=plans[1],email=(await record(optedOut.p.id)).recipient_email;
 const reviewedPlan=async({org=f.org,inventory=f.inventory,account='owner-a',recipient=email,mode='automatic'}={})=>{
  const a=(await q("INSERT INTO advertisers(organization_id,name,account_owner_user_id) VALUES($1,'Synthetic opt-out check',$2) RETURNING id",[org,f.users[account]])).rows[0].id;
  const query='?organization_id='+org;
  const html=await(await get('/org-campaign-builder/new'+query+'&inventory_id='+inventory+'&advertiser_id='+a,account)).text();
  const body={...planValues(html,a,mode,'automatic'),recipient_email:recipient,owner_user_id:f.users[account]};
  const saved=await post('/org-campaign-plans'+query,body,account);
  assert.equal(saved.status,303,await saved.text());
  const {id}=(await q('SELECT id FROM organization_campaign_plans WHERE organization_id=$1 AND advertiser_id=$2',[org,a])).rows[0];
  return {p:await record(id),path:saved.headers.get('location'),body};
 };
 const pending=await reviewedPlan({recipient:email.toUpperCase()});
 assert.ok(pending.p.follow_up_due_at);
 assert.match(await(await get(optedOut.path)).text(),/Record recipient opt-out/);
 assert.equal((await action(optedOut,'opt_out','reader-a')).status,403);
 assert.equal((await action(optedOut,'opt_out')).status,303);
 assert.equal((await action(optedOut,'opt_out')).status,303);
 assert.equal((await q('SELECT count(*)::int AS n FROM staging_campaign_outreach_opt_outs')).rows[0].n,1);
 assert.match(await(await get(pending.path)).text(),/Stopped — recipient opted out/);
 assert.equal((await action(pending,'test_due')).status,409);
 assert.equal(await outreach.runDue(q,pool,provider.outreach,new Date()),0);
 assert.equal((await record(pending.p.id)).follow_up_due_at,null);
 assert.deepEqual(await deliveries(pending.p.id),[{kind:'initial',mode:'simulation'}]);
 const blocked=await reviewedPlan();
 assert.ok(blocked.p.sales_opportunity_id&&blocked.p.task_id);
 assert.deepEqual(await deliveries(blocked.p.id),[]);
 const manualBlocked=await reviewedPlan({mode:'review'});
 assert.equal((await action(manualBlocked,'initial')).status,409);
 assert.deepEqual(await deliveries(manualBlocked.p.id),[]);
 const foreignPlacement=(await q(`INSERT INTO organization_opportunities(organization_id,space_id,title,price,pricing_unit,suggested_term_length,suggested_term_unit,status,is_active)
 VALUES($1,$2,'Synthetic foreign placement',1000,'Per Year',1,'Years','Available',true) RETURNING id`,[f.foreignOrg,f.foreignLoc])).rows[0].id;
 const foreign=await reviewedPlan({org:f.foreignOrg,inventory:foreignPlacement,account:'owner-b'});
 assert.deepEqual(await deliveries(foreign.p.id),[{kind:'initial',mode:'simulation'}]);

 // A recipient can opt out from either email using its own link and no staff session.
 const selfEmail='recipient-opt-out@example.invalid';
 const self=await reviewedPlan({recipient:selfEmail});
 const sibling=await reviewedPlan({recipient:selfEmail.toUpperCase()});
 const messages=await outreach.receipts(q,f.org,plans[0].p.id,provider.outreach,true);
 assert.equal(messages.length,2);
 assert.ok(messages.every(message=>message.opt_out_link&&message.body.endsWith(message.opt_out_link)));
 assert.notEqual(messages[0].opt_out_link,messages[1].opt_out_link);
 const readOnlyReceipt=await get(self.path,'reader-a');
 assert.equal(readOnlyReceipt.status,200);
 const readOnlyHistory=await readOnlyReceipt.text();
 assert.match(readOnlyHistory,/\[Recipient unsubscribe link\]/);
 assert.doesNotMatch(readOnlyHistory,/\/_staging\/outreach\/opt-out#/);
 const selfHtml=await(await get(self.path)).text();
 const link=new URL(selfHtml.match(/href="([^"]+)"[^>]*>Open recipient unsubscribe page<\/a>/)?.[1]);
 const token=link.hash.slice(1);
 assert.equal(link.origin,publicOrigin);
 const page=await fetch(origin+link.pathname+link.hash);
 const optOutPage=await page.text();
 assert.equal(page.status,200,optOutPage);
 assert.equal(page.headers.get('referrer-policy'),'strict-origin');
 const input={value:''},button={disabled:true};
 const script=optOutPage.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1];
 vm.runInNewContext(script,{location:{hash:link.hash},document:{querySelector:selector=>selector==='button'?button:input}});
 assert.equal(input.value,token);
 assert.equal(button.disabled,false);
 assert.ok((await record(self.p.id)).follow_up_due_at,'opening the link leaves the schedule intact');
 const confirm=(body,requestOrigin=publicOrigin)=>fetch(origin+link.pathname,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',origin:requestOrigin},body:new URLSearchParams(body)});
 assert.equal((await confirm({token,confirm:'yes'},'null')).status,403);
 assert.equal((await confirm({token})).status,400);
 assert.equal((await confirm({token:'0'.repeat(64),confirm:'yes'})).status,404);
 assert.ok((await record(self.p.id)).follow_up_due_at,'unconfirmed and invalid requests leave the schedule intact');
 for(let attempt=0;attempt<2;attempt++){
  const confirmed=await confirm({token,confirm:'yes'});
  assert.equal(confirmed.status,200);
  assert.match(await confirmed.text(),/You’re unsubscribed/);
 }
 assert.equal((await record(self.p.id)).follow_up_due_at,null);
 assert.equal((await record(self.p.id)).stop_reason,'Recipient opted out');
 assert.deepEqual((await q('SELECT actor_id,source_plan_id FROM staging_campaign_outreach_opt_outs WHERE organization_id=$1 AND recipient_email=$2',[f.org,selfEmail])).rows,[{actor_id:null,source_plan_id:self.p.id}]);
 const audit=await q("SELECT user_id FROM contract_activity WHERE sales_opportunity_id=$1 AND activity_type='Sponsor outreach opt-out'",[self.p.sales_opportunity_id]);
 assert.deepEqual(audit.rows,[{user_id:null}]);
 assert.equal((await action(sibling,'test_due')).status,409);
 assert.equal(await outreach.runDue(q,pool,provider.outreach,new Date()),0);
 assert.equal((await record(sibling.p.id)).follow_up_due_at,null);
 assert.deepEqual(await deliveries(sibling.p.id),[{kind:'initial',mode:'simulation'}]);
 assert.deepEqual(await deliveries((await reviewedPlan({recipient:selfEmail})).p.id),[]);
 const selfForeign=await reviewedPlan({org:f.foreignOrg,inventory:foreignPlacement,account:'owner-b',recipient:selfEmail});
 assert.deepEqual(await deliveries(selfForeign.p.id),[{kind:'initial',mode:'simulation'}]);

 const follow=await(await get('/org-campaign-builder'+base+'&section=follow-ups')).text();assert.match(follow,/Synthetic automatic automatic/);
 if(require('../enterprise/campaign-builder').enabled())assert.match(follow,/Recipient opted out/);
 const pref=await(await get('/org-workflow-settings'+base)).text();assert.equal((await post('/org-workflow-settings'+base,{...hidden(pref),crm_enabled:'true'})).status,303);
 const visible=await(await get('/org-sponsors'+base)).text();assert.match(visible,/Sales stages/);
 // The private sender binds the provider message to the reviewed plan, including recovery after an ambiguous enrollment.
 const pilotPath='/_staging/outreach/email-pilot'+base;
 const apolloTest=async(name)=>reviewedPlan({recipient:`${name}@example.invalid`,mode:'review'});
 const sendApollo=async(item,confirm='yes')=>{
  const form=await (await get(pilotPath)).text();
  return post(pilotPath,{...hidden(form),plan_id:item.p.id,version:item.p.version,provider:'apollo-send',confirm});
 };
 const binding=async item=>(await q('SELECT * FROM staging_outreach_email_pilots WHERE plan_id=$1',[item.p.id])).rows[0];
 const replyTest=await apolloTest('apollo-reply');
 app.locals.apolloOutreachRecipient=apollo.recipient;
 assert.match(await (await get(replyTest.path)).text(),/Send reviewed Apollo test/);
 assert.doesNotMatch(await (await get(replyTest.path,'reader-a')).text(),/Send reviewed Apollo test/);
 assert.equal((await sendApollo(replyTest,'')).status,400);
 assert.equal(sequences.size,0);
 assert.equal((await sendApollo(replyTest)).status,303);
 assert.doesNotMatch(await (await get(replyTest.path)).text(),/Send reviewed Apollo test/);
 assert.equal((await sendApollo(replyTest)).status,409);
 assert.equal(enrollments,1);
 let replyBinding=await binding(replyTest);
 assert.equal(replyBinding.state,'uncertain');
 assert.equal(replyBinding.provider_id,null);
 assert.ok((await record(replyTest.p.id)).follow_up_due_at);
 await pilot.poll();
 replyBinding=await binding(replyTest);
 const replyMessage=sequences.get(replyBinding.apollo_sequence_id).message;
 assert.equal(replyBinding.provider_id,`apollo:${replyMessage.id}`);
 assert.equal(replyBinding.state,'accepted');
 Object.assign(replyMessage,{status:'completed',replied:true});
 await pilot.poll();
 assert.equal((await record(replyTest.p.id)).stop_reason,'Test email reply detected');
 assert.deepEqual(await deliveries(replyTest.p.id),[{kind:'initial',mode:'simulation'}]);

 const noReplyTest=await apolloTest('apollo-no-reply');
 assert.equal((await sendApollo(noReplyTest)).status,303);
 const noReplyMessage=sequences.get((await binding(noReplyTest)).apollo_sequence_id).message;
 await q("UPDATE organization_campaign_outreach SET follow_up_due_at=clock_timestamp()-interval '1 second' WHERE plan_id=$1",[noReplyTest.p.id]);
 for(let pass=0;pass<2;pass++)await outreach.runDue(q,pool,provider.outreach,new Date(),pilot.canFollowUp);
 assert.deepEqual(await deliveries(noReplyTest.p.id),[{kind:'initial',mode:'simulation'}]);
 noReplyMessage.status='completed';
 await pilot.poll();
 for(let pass=0;pass<2;pass++)await outreach.runDue(q,pool,provider.outreach,new Date(),pilot.canFollowUp);
 assert.deepEqual(await deliveries(noReplyTest.p.id),[{kind:'initial',mode:'simulation'},{kind:'follow_up',mode:'simulation'}]);

 const retryTest=await apolloTest('apollo-enrollment-retry');
 rejectNextEnrollment=true;
 assert.equal((await sendApollo(retryTest)).status,303);
 const rejected=await binding(retryTest);
 assert.equal(rejected.state,'rejected');
 assert.match(rejected.apollo_failure,/HTTP 422/);
 const retryForm=await (await get(pilotPath)).text();
 assert.match(retryForm,/Retry Apollo test/);
 const beforeRetry=sequences.size;
 const retryBody={...hidden(retryForm),plan_id:retryTest.p.id,version:retryTest.p.version,provider:'apollo-retry',confirm:'yes'};
 assert.equal((await post(pilotPath,retryBody)).status,303);
 assert.equal((await post(pilotPath,retryBody)).status,409);
 assert.equal(sequences.size,beforeRetry);
 assert.equal((await binding(retryTest)).apollo_sequence_id,rejected.apollo_sequence_id);
 Object.assign(sequences.get(rejected.apollo_sequence_id).message,{status:'completed',replied:true});
 await pilot.poll();
 assert.equal((await record(retryTest.p.id)).stop_reason,'Test email reply detected');

 const recoveryTest=await apolloTest('apollo-connector-send');
 rejectNextEnrollment=true;
 assert.equal((await sendApollo(recoveryTest)).status,303);
 assert.equal((await binding(recoveryTest)).state,'rejected');
 assert.equal((await binding(recoveryTest)).apollo_sequence_id,recoveredSequenceId);
 const recoveredSequence=sequences.get(recoveredSequenceId);
 recoveredSequence.message={id:'9'.repeat(24),contact_id:contactId,emailer_campaign_id:recoveredSequenceId,status:'completed',replied:true};
 await pilot.poll();
 assert.equal((await binding(recoveryTest)).provider_id,null);
 assert.ok((await record(recoveryTest.p.id)).follow_up_due_at);
 recoveredSequence.message.id=recoveredMessageId;
 delete recoveredSequence.message.replied;
 await pilot.poll();
 assert.equal((await binding(recoveryTest)).provider_id,`apollo:${recoveredMessageId}`);
 assert.ok((await record(recoveryTest.p.id)).follow_up_due_at);
 recoveredSequence.message.replied=true;
 await pilot.poll();
 assert.equal((await binding(recoveryTest)).provider_id,`apollo:${recoveredMessageId}`);
 assert.equal((await binding(recoveryTest)).apollo_failure,null);
 assert.equal((await record(recoveryTest.p.id)).stop_reason,'Test email reply detected');

 const optOutTest=await apolloTest('apollo-unsubscribe');
 assert.equal((await sendApollo(optOutTest)).status,303);
 const optOutMessage=sequences.get((await binding(optOutTest)).apollo_sequence_id).message;
 Object.assign(optOutMessage,{status:'completed',unsubscribe:true});
 await pilot.poll();
 assert.equal((await record(optOutTest.p.id)).stop_reason,'Recipient opted out');
 assert.deepEqual(await deliveries(optOutTest.p.id),[{kind:'initial',mode:'simulation'}]);
 const suppressedApollo=await apolloTest('apollo-after-unsubscribe');
 assert.equal((await sendApollo(suppressedApollo)).status,409);
 assert.equal(enrollments,4);
 assert.deepEqual(await deliveries(suppressedApollo.p.id),[]);

 // The Apollo transport was mocked. No live transport or sales transaction is invoked.
 assert.equal((await q('SELECT count(*)::int n FROM contracts')).rows[0].n,0);
 assert.equal((await q('SELECT count(*)::int n FROM events')).rows[0].n,0);
 assert.equal((await q("SELECT count(*)::int n FROM organization_campaign_outreach_receipts WHERE mode<>'simulation'")).rows[0].n,0);
 await assert.rejects(outreach.runDue(q,pool,undefined,now),/not connected/);
 }finally{if(server)await new Promise(r=>server.close(r));await db.close();if(old===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=old;}
});
