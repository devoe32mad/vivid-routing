'use strict';
const {randomBytes}=require('node:crypto');
const {RECIPIENT}=require('./invitation-mail');
const {access,fail,id}=require('../workflow/access');
const {transaction,token,checkToken}=require('../workflow/routes');
const {h,url}=require('../workflow/view');
const {apolloTestForm}=require('../workflow/outreach-view');
const outreach=require('../workflow/outreach');
const path='/_staging/outreach/email-pilot';
const SCHEMA=`CREATE TABLE IF NOT EXISTS staging_outreach_email_pilots (
 plan_id integer PRIMARY KEY REFERENCES organization_campaign_plans(id),
 organization_id integer NOT NULL REFERENCES organizations(id),
 requested_by integer NOT NULL REFERENCES users(id),
 reply_address text NOT NULL UNIQUE,
 state text NOT NULL CHECK(state IN ('attempting','accepted','rejected','uncertain')),
 provider_id text UNIQUE, delivery_event text, reply_id text UNIQUE,
 checked_at timestamptz, check_failed boolean NOT NULL DEFAULT false, replied_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE staging_outreach_email_pilots ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'resend'
 CHECK(provider IN ('resend','apollo'));
ALTER TABLE staging_outreach_email_pilots ALTER COLUMN reply_address DROP NOT NULL;
ALTER TABLE staging_outreach_email_pilots ADD COLUMN IF NOT EXISTS apollo_sequence_id text UNIQUE;
ALTER TABLE staging_outreach_email_pilots ADD COLUMN IF NOT EXISTS apollo_failure text;
ALTER TABLE staging_outreach_email_pilots ADD COLUMN IF NOT EXISTS apollo_retried_at timestamptz;`;
const pending=`p.status='Reviewed' AND m.initial_simulated_at IS NOT NULL
 AND m.follow_up_mode='automatic' AND m.follow_up_due_at>clock_timestamp()
 AND m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
 AND LOWER(p.recipient_email) LIKE '%@example.invalid'`;
const apolloReady=`(${pending}) OR (p.status='Reviewed' AND m.initial_simulated_at IS NULL
 AND m.follow_up_mode='automatic' AND m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
 AND LOWER(p.recipient_email) LIKE '%@example.invalid')`;
const planSource=`FROM organization_campaign_plans p
 JOIN organization_campaign_outreach m ON m.plan_id=p.id AND m.organization_id=p.organization_id
 JOIN advertisers a ON a.id=p.advertiser_id AND a.organization_id=p.organization_id
 AND COALESCE(a.is_active,true)`;

function create({q,pool,organizationId,transport,apollo,simulation}){
 const providers={resend:transport,apollo};
 const resendRecipient=transport?.recipient??RECIPIENT;
 const enabledProviders=Object.keys(providers).filter(name=>providers[name]);
 async function assertSynthetic(query=q){
  const marker=(await query('SELECT marker FROM vivid_synthetic_staging WHERE id=1')).rows[0];
  if(marker?.marker!=='synthetic-only-v1')throw fail('This test requires the private synthetic workspace.');
 }
 async function eligiblePlan(query,s,planId,{beforeFirstSend=false,recipient=RECIPIENT}={}){
  await assertSynthetic(query);
  if(!s.canManage||s.organizationId!==organizationId)throw fail('The test requires an administrator of the synthetic organization.');
  const p=(await query(`SELECT p.*,m.initial_simulated_at ${planSource}
   WHERE p.organization_id=$1 AND p.id=$2 AND (${beforeFirstSend?apolloReady:pending})
   AND NOT EXISTS(SELECT 1 FROM staging_campaign_outreach_opt_outs o WHERE o.organization_id=$1
    AND o.recipient_email IN ($3,LOWER(BTRIM(p.recipient_email)))) FOR UPDATE OF p,m`,
   [organizationId,planId,recipient])).rows[0];
  if(!p)throw fail('Choose a reviewed synthetic plan with a pending simulated follow-up and an eligible test recipient.',409);
  return p;
 }
 async function sendTest(s,planId){
  if(!transport)throw fail('Test email is disabled until the private provider connection is configured.',409);
  const random=randomBytes(16).toString('hex'),address=transport.replyAddress(random);
  const plan=await transaction(pool,async query=>{
   const p=await eligiblePlan(query,s,planId,{recipient:resendRecipient});
   const claimed=(await query(`INSERT INTO staging_outreach_email_pilots(plan_id,organization_id,requested_by,reply_address,state)
   VALUES($1,$2,$3,$4,'attempting') ON CONFLICT(plan_id) DO NOTHING RETURNING plan_id`,
   [p.id,organizationId,s.actor,address])).rows[0];
   if(!claimed)throw fail('A real test email was already attempted for this plan.',409);
   return p;
  });
  let providerId;
  try{
   providerId=await transport.send({address,requestKey:'vivid-outreach-pilot/'+random,
    subject:('[Vivid private test] '+plan.email_subject).slice(0,200),
    text:'Private Vivid test for Mike. Reply to this message to cancel the scheduled sandbox follow-up.\n\n'+plan.email_body});
  }catch(error){
   const status=error?.status;
   const state=[400,401,403,404,422].includes(status)?'rejected':'uncertain';
   await q("UPDATE staging_outreach_email_pilots SET state=$3 WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'",[organizationId,planId,state]);
   return;
  }
  await q("UPDATE staging_outreach_email_pilots SET state='accepted',provider_id=$3 WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'",[organizationId,planId,providerId]);
 }
 async function linkApolloTest(s,planId){
  if(!apollo?.providerId)throw fail('The existing Apollo test is unavailable.',409);
  await transaction(pool,async query=>{
   const plan=await eligiblePlan(query,s,planId);
   const linked=await query(`INSERT INTO staging_outreach_email_pilots
    (plan_id,organization_id,requested_by,provider,state,provider_id)
    VALUES($1,$2,$3,'apollo','accepted',$4) ON CONFLICT DO NOTHING RETURNING plan_id`,
    [plan.id,organizationId,s.actor,apollo.providerId]);
   if(!linked.rows.length)throw fail('This plan has a test already, or the Apollo message is linked to another plan.',409);
  });
 }
 async function sendApolloTest(s,planId,version,{retry=false}={}){
  if(!apollo?.canSend)throw fail('Private Apollo sending is disabled.',409);
  const recipient=apollo.recipient;
  const plan=await transaction(pool,async query=>{
   const p=await eligiblePlan(query,s,planId,{beforeFirstSend:true,recipient});
   if(String(p.version)!==String(version))throw fail('The campaign changed. Reload before continuing.',409);
   if(retry){
    const resumed=(await query(`UPDATE staging_outreach_email_pilots SET state='attempting',apollo_retried_at=now()
     WHERE organization_id=$1 AND plan_id=$2 AND provider='apollo' AND state='rejected'
     AND apollo_sequence_id IS NOT NULL AND provider_id IS NULL AND apollo_retried_at IS NULL RETURNING apollo_sequence_id`,
    [organizationId,p.id])).rows[0];
    if(!resumed)throw fail('The rejected Apollo attempt cannot be retried.',409);
    return {...p,apollo_sequence_id:resumed.apollo_sequence_id};
   }
   const claimed=await query(`INSERT INTO staging_outreach_email_pilots
    (plan_id,organization_id,requested_by,provider,state) VALUES($1,$2,$3,'apollo','attempting')
    ON CONFLICT DO NOTHING RETURNING plan_id`,[p.id,organizationId,s.actor]);
   if(!claimed.rows.length)throw fail('A test already exists for this plan.',409);
   if(!p.initial_simulated_at)await outreach.action(query,s,p,{version,confirm:'yes',action:'initial'},simulation);
   return p;
  });
  try{
   let sequenceId=plan.apollo_sequence_id;
   if(retry){
    const existing=await apollo.check({apollo_sequence_id:sequenceId});
    if(existing.providerId){
     await q(`UPDATE staging_outreach_email_pilots SET state='accepted',provider_id=$3,apollo_failure=NULL
      WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'`,[organizationId,plan.id,existing.providerId]);
     return;
    }
   }else{
    sequenceId=await apollo.prepare({planId:plan.id,subject:('[Vivid private test] '+plan.email_subject).slice(0,200),
     text:'Private Vivid sandbox test. Reply to check that the simulated follow-up stops.\n\n'+plan.email_body});
    // Commit the sequence ID before enrollment so polling can recover from an ambiguous provider response.
    await q(`UPDATE staging_outreach_email_pilots SET apollo_sequence_id=$3
     WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'`,[organizationId,plan.id,sequenceId]);
   }
   await transaction(pool,async query=>{
    const p=await eligiblePlan(query,s,plan.id,{recipient});
    if(p.version!==plan.version)throw fail('The campaign changed. Reload before continuing.',409);
    await outreach.assertPilotRecipients(query,p,recipient);
    await apollo.enroll(sequenceId);
    await query(`UPDATE staging_outreach_email_pilots SET state='accepted',apollo_failure=NULL
     WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'`,[organizationId,plan.id]);
   });
  }catch(error){
   const state=[400,401,403,404,409,422].includes(error?.status)?'rejected':'uncertain';
   await q(`UPDATE staging_outreach_email_pilots SET state=$3,apollo_failure=$4
    WHERE organization_id=$1 AND plan_id=$2 AND state='attempting'`,
   [organizationId,plan.id,state,error.apolloFailure??null]);
  }
 }
 async function canFollowUp(query,p){
  const row=(await query(`SELECT delivery_event,check_failed,checked_at,
   EXISTS(SELECT 1 FROM staging_campaign_outreach_opt_outs o WHERE o.organization_id=$1 AND o.recipient_email=$3) AS opted_out
   FROM staging_outreach_email_pilots WHERE organization_id=$1 AND plan_id=$2 AND provider='apollo'`,
   [p.organization_id,p.id,apollo?.recipient??null])).rows[0];
  if(!row)return true;
  if(row.opted_out){
   await outreach.optOutForPilot(query,p.organization_id,p.id,apollo.recipient);
   return false;
  }
  return Boolean(apollo&&row.delivery_event==='sent'&&!row.check_failed&&Date.now()-new Date(row.checked_at).getTime()<60000);
 }
 async function poll(){
  if(!enabledProviders.length)return;
  await assertSynthetic();
  const rows=(await q(`SELECT t.* FROM staging_outreach_email_pilots t
   JOIN organization_campaign_outreach m ON m.plan_id=t.plan_id AND m.organization_id=t.organization_id
   WHERE t.organization_id=$1 AND t.provider=ANY($2::text[]) AND t.reply_id IS NULL
   AND (t.state='accepted' OR (t.apollo_sequence_id IS NOT NULL AND t.state IN ('attempting','uncertain'))
    OR (t.provider='apollo' AND t.state='rejected' AND t.apollo_sequence_id=$3))
   AND m.follow_up_due_at IS NOT NULL AND m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
   ORDER BY t.checked_at NULLS FIRST,t.plan_id LIMIT 3`,[organizationId,enabledProviders,apollo?.recoverySequence??null])).rows;
  for(const row of rows){
   let result;
   try{result=await providers[row.provider].check(row);}
   catch(error){
    await q(`UPDATE staging_outreach_email_pilots SET checked_at=now(),check_failed=true,apollo_failure=COALESCE($3,apollo_failure)
     WHERE organization_id=$1 AND plan_id=$2 AND reply_id IS NULL`,[organizationId,row.plan_id,error.apolloFailure??null]);
    continue;
   }
   await transaction(pool,async query=>{
    let replyId=null;
    if(result.optedOut){
     await outreach.optOutForPilot(query,organizationId,row.plan_id,apollo.recipient);
     replyId=result.replyId;
    }else if(result.replyId&&await outreach.stopForPilotReply(query,organizationId,row.plan_id))replyId=result.replyId;
    await query(`UPDATE staging_outreach_email_pilots SET provider_id=COALESCE(provider_id,$3),
     state=CASE WHEN $3::text IS NOT NULL THEN 'accepted' ELSE state END,reply_id=$4,
     apollo_failure=CASE WHEN $3::text IS NOT NULL THEN NULL ELSE apollo_failure END,
     replied_at=CASE WHEN $4::text IS NOT NULL THEN now() ELSE NULL END,checked_at=now(),check_failed=false,
     delivery_event=COALESCE($5,delivery_event) WHERE organization_id=$1 AND plan_id=$2 AND reply_id IS NULL`,
    [organizationId,row.plan_id,result.providerId??null,replyId,result.event??null]);
   });
  }
 }
 function mount(app){
  const handle=fn=>async(req,res)=>{
   res.set('Cache-Control','no-store');
   try{
    await assertSynthetic();
    const s=await access(req,q,organizationId);
    if(!s.canManage)throw fail('The test requires an administrator of the synthetic organization.');
    await fn(req,res,s);
   }catch(error){
    if(!error.status)console.error('Private outreach email test failed:',error.code||error.name);
    res.status(error.status||503).type('text').send(error.status?error.message:'The test could not be completed.');
   }
  };
  app.get(path,handle(async(req,res,s)=>{
   const plans=(await q(`SELECT p.id,p.version,a.name,p.inventory_snapshot->>'title' AS placement,
    COALESCE((${pending}),false) AS pending,t.provider,t.state,t.delivery_event,t.replied_at,t.check_failed,
    COALESCE((${apolloReady}),false) AS apollo_ready,m.stop_reason,t.apollo_failure,
    t.provider='apollo' AND t.state='rejected' AND t.apollo_sequence_id IS NOT NULL AND t.provider_id IS NULL
     AND t.apollo_retried_at IS NULL AS apollo_retry,
    EXISTS(SELECT 1 FROM staging_outreach_email_pilots linked WHERE linked.provider_id=$2) AS apollo_linked
    ${planSource} LEFT JOIN staging_outreach_email_pilots t ON t.plan_id=p.id AND t.organization_id=p.organization_id
    WHERE p.organization_id=$1 AND ((${pending}) OR t.plan_id IS NOT NULL OR ($3::boolean AND (${apolloReady})))
    ORDER BY p.updated_at DESC,p.id LIMIT 25`,[organizationId,apollo?.providerId??null,Boolean(apollo?.canSend)])).rows;
   const rows=plans.map(p=>{
    const state=p.stop_reason==='Recipient opted out'?'Recipient opted out. Follow-up stopped.':p.replied_at?'Reply matched. Follow-up stopped.':
     p.state==='accepted'?(p.provider==='apollo'?'Apollo test linked':p.delivery_event?`Provider status: ${p.delivery_event}`:'Email accepted by provider'):
     p.state==='attempting'||p.state==='uncertain'?'Delivery unconfirmed. Check the provider before retrying.':
     p.state==='rejected'?'Provider rejected the test email.':'Ready for a test email';
    const check=p.check_failed?' · Reply check unavailable':p.state==='accepted'&&p.pending&&!p.replied_at?' · Waiting for reply':'';
    const fields=`<input type="hidden" name="organization_id" value="${organizationId}"><input type="hidden" name="plan_id" value="${p.id}">
     <input type="hidden" name="csrf" value="${h(token(req))}">`;
    const send=transport&&p.pending&&!p.state?`<form method="post" action="${path}">${fields}
     <label><input type="checkbox" name="confirm" value="yes" required> Send one real test email to ${h(resendRecipient)}</label><button>Send test email</button></form>`:'';
    const sendApollo=apollo?.canSend&&p.apollo_ready&&!p.state?apolloTestForm(s,p,token(req),apollo.recipient):'';
    const retryApollo=apollo?.canSend&&p.pending&&p.apollo_retry?`<form method="post" action="${path}">${fields}
     <input type="hidden" name="version" value="${p.version}">
     <label><input type="checkbox" name="confirm" value="yes" required> Retry one Apollo test email to ${h(apollo.recipient)}</label>
     <button name="provider" value="apollo-retry">Retry Apollo test</button></form>`:'';
    const link=apollo?.providerId&&p.pending&&!p.state&&!p.apollo_linked?`<form method="post" action="${path}">${fields}
     <button name="provider" value="apollo">Link existing Apollo test</button></form>`:'';
    return `<article><h2>${h(p.name)} · ${h(p.placement)}</h2><p>${h(state+check)}</p>${p.apollo_failure?`<p>${h(p.apollo_failure)}</p>`:''}${sendApollo}${retryApollo}${link}${send}</article>`;
   }).join('');
   const instructions=apollo?.canSend?'Use a reviewed plan with automatic follow-up. Vivid saves the Apollo message and checks for replies.':
    apollo?'Link the existing Apollo test to a plan to check its reply.':transport?`The private test can send one email to ${h(resendRecipient)}.`:'Set up the private mail connection to enable test email.';
   res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Outreach email test · Vivid</title><style>body{margin:0;background:#f4f7f6;color:#163039;font:17px/1.5 system-ui}main{max-width:760px;margin:40px auto;padding:24px}article{padding:20px;margin:16px 0;background:white;border-radius:12px}button{background:#146653;color:white;padding:9px 14px;border:0;border-radius:8px;margin-left:12px}</style><body><main><p><a href="${h(url(s,'/org-campaign-builder',{section:'follow-ups'}))}">Back to Replies &amp; follow-ups</a></p><h1>Outreach email test</h1><p>A matched reply stops the selected plan’s pending simulated follow-up.</p><p>${instructions}</p>
   ${rows||'<p>Review a plan with an example.invalid address and enable automatic follow-up.</p>'}</main></body></html>`);
  }));
  app.post(path,handle(async(req,res,s)=>{
   checkToken(req);
   if(req.body.provider==='apollo')await linkApolloTest(s,id(req.body.plan_id));
   else{
    if(req.body.confirm!=='yes')throw fail('Confirm that you want to send the test email.',400);
    if(req.body.provider==='apollo-send'||req.body.provider==='apollo-retry'){
     await sendApolloTest(s,id(req.body.plan_id),req.body.version,{retry:req.body.provider==='apollo-retry'});
    }
    else await sendTest(s,id(req.body.plan_id));
   }
   res.redirect(303,url(s,path));
  }));
 }
 return {mount,poll,sendTest,canFollowUp};
}

module.exports={create,SCHEMA};
