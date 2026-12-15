'use strict';
const {randomBytes}=require('node:crypto');
const {RECIPIENT}=require('./invitation-mail');
const {access,fail,id}=require('../workflow/access');
const {transaction,token,checkToken}=require('../workflow/routes');
const {h,url}=require('../workflow/view');
const {stopForPilotReply}=require('../workflow/outreach');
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
ALTER TABLE staging_outreach_email_pilots ALTER COLUMN reply_address DROP NOT NULL;`;
const pending=`p.status='Reviewed' AND m.initial_simulated_at IS NOT NULL
 AND m.follow_up_mode='automatic' AND m.follow_up_due_at>clock_timestamp()
 AND m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
 AND LOWER(p.recipient_email) LIKE '%@example.invalid'`;
const planSource=`FROM organization_campaign_plans p
 JOIN organization_campaign_outreach m ON m.plan_id=p.id AND m.organization_id=p.organization_id
 JOIN advertisers a ON a.id=p.advertiser_id AND a.organization_id=p.organization_id
 AND COALESCE(a.is_active,true)`;

function create({q,pool,organizationId,transport,apollo}){
 const providers={resend:transport,apollo};
 const enabledProviders=Object.keys(providers).filter(name=>providers[name]);
 async function assertSynthetic(query=q){
  const marker=(await query('SELECT marker FROM vivid_synthetic_staging WHERE id=1')).rows[0];
  if(marker?.marker!=='synthetic-only-v1')throw fail('This test requires the private synthetic workspace.');
 }
 async function eligiblePlan(query,s,planId){
  await assertSynthetic(query);
  if(!s.canManage||s.organizationId!==organizationId)throw fail('The test requires an administrator of the synthetic organization.');
  const p=(await query(`SELECT p.id,p.email_subject,p.email_body ${planSource}
   WHERE p.organization_id=$1 AND p.id=$2 AND ${pending}
   AND NOT EXISTS(SELECT 1 FROM staging_campaign_outreach_opt_outs o WHERE o.organization_id=$1
    AND o.recipient_email IN ($3,LOWER(BTRIM(p.recipient_email)))) FOR UPDATE OF p,m`,
   [organizationId,planId,RECIPIENT])).rows[0];
  if(!p)throw fail('Choose a reviewed synthetic plan with a pending simulated follow-up and an eligible test recipient.',409);
  return p;
 }
 async function sendTest(s,planId){
  if(!transport)throw fail('Test email is disabled until the private provider connection is configured.',409);
  const random=randomBytes(16).toString('hex'),address=transport.replyAddress(random);
  const plan=await transaction(pool,async query=>{
   const p=await eligiblePlan(query,s,planId);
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
  if(!apollo)throw fail('The private Apollo connection is unavailable.',409);
  await transaction(pool,async query=>{
   const plan=await eligiblePlan(query,s,planId);
   const linked=await query(`INSERT INTO staging_outreach_email_pilots
    (plan_id,organization_id,requested_by,provider,state,provider_id)
    VALUES($1,$2,$3,'apollo','accepted',$4) ON CONFLICT DO NOTHING RETURNING plan_id`,
    [plan.id,organizationId,s.actor,apollo.providerId]);
   if(!linked.rows.length)throw fail('This plan has a test already, or the Apollo message is linked to another plan.',409);
  });
 }
 async function poll(){
  if(!enabledProviders.length)return;
  await assertSynthetic();
  const rows=(await q(`SELECT t.* FROM staging_outreach_email_pilots t
   JOIN organization_campaign_outreach m ON m.plan_id=t.plan_id AND m.organization_id=t.organization_id
   WHERE t.organization_id=$1 AND t.provider=ANY($2::text[]) AND t.state='accepted' AND t.reply_id IS NULL
   AND m.follow_up_due_at IS NOT NULL AND m.follow_up_simulated_at IS NULL AND m.stopped_at IS NULL
   ORDER BY t.checked_at NULLS FIRST,t.plan_id LIMIT 3`,[organizationId,enabledProviders])).rows;
  for(const row of rows){
   let result;
   try{result=await providers[row.provider].check(row);}
   catch{
    await q('UPDATE staging_outreach_email_pilots SET checked_at=now(),check_failed=true WHERE organization_id=$1 AND plan_id=$2 AND reply_id IS NULL',[organizationId,row.plan_id]);
    continue;
   }
   if(result.replyId){
    await transaction(pool,async query=>{
     const stopped=await stopForPilotReply(query,organizationId,row.plan_id);
     if(!stopped)return;
     await query(`UPDATE staging_outreach_email_pilots SET reply_id=$3,replied_at=now(),checked_at=now(),check_failed=false,
     delivery_event=COALESCE($4,delivery_event) WHERE organization_id=$1 AND plan_id=$2 AND reply_id IS NULL`,
     [organizationId,row.plan_id,result.replyId,result.event??null]);
    });
   }else{
    await q(`UPDATE staging_outreach_email_pilots SET checked_at=now(),check_failed=false,delivery_event=COALESCE($3,delivery_event)
    WHERE organization_id=$1 AND plan_id=$2 AND reply_id IS NULL`,[organizationId,row.plan_id,result.event??null]);
   }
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
   const plans=(await q(`SELECT p.id,a.name,p.inventory_snapshot->>'title' AS placement,
    COALESCE((${pending}),false) AS pending,t.provider,t.state,t.delivery_event,t.replied_at,t.check_failed,
    EXISTS(SELECT 1 FROM staging_outreach_email_pilots linked WHERE linked.provider_id=$2) AS apollo_linked
    ${planSource} LEFT JOIN staging_outreach_email_pilots t ON t.plan_id=p.id AND t.organization_id=p.organization_id
    WHERE p.organization_id=$1 AND ((${pending}) OR t.plan_id IS NOT NULL)
    ORDER BY p.updated_at DESC,p.id LIMIT 25`,[organizationId,apollo?.providerId??null])).rows;
   const rows=plans.map(p=>{
    const state=p.replied_at?'Reply matched. Follow-up stopped.':
     p.state==='accepted'?(p.provider==='apollo'?'Apollo test linked':p.delivery_event?`Provider status: ${p.delivery_event}`:'Email accepted by provider'):
     p.state==='attempting'||p.state==='uncertain'?'Delivery unconfirmed. Check the provider before retrying.':
     p.state==='rejected'?'Provider rejected the test email.':'Ready for a test email';
    const check=p.check_failed?' · Reply check unavailable':p.state==='accepted'&&p.pending&&!p.replied_at?' · Waiting for reply':'';
    const fields=`<input type="hidden" name="organization_id" value="${organizationId}"><input type="hidden" name="plan_id" value="${p.id}">
     <input type="hidden" name="csrf" value="${h(token(req))}">`;
    const send=transport&&p.pending&&!p.state?`<form method="post" action="${path}">${fields}
     <label><input type="checkbox" name="confirm" value="yes" required> Send one real test email to ${RECIPIENT}</label><button>Send test email</button></form>`:'';
    const link=apollo&&p.pending&&!p.state&&!p.apollo_linked?`<form method="post" action="${path}">${fields}
     <button name="provider" value="apollo">Link existing Apollo test</button></form>`:'';
    return `<article><h2>${h(p.name)} · ${h(p.placement)}</h2><p>${h(state+check)}</p>${link}${send}</article>`;
   }).join('');
   res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Outreach email test · Vivid</title><style>body{margin:0;background:#f4f7f6;color:#163039;font:17px/1.5 system-ui}main{max-width:760px;margin:40px auto;padding:24px}article{padding:20px;margin:16px 0;background:white;border-radius:12px}button{background:#146653;color:white;padding:9px 14px;border:0;border-radius:8px;margin-left:12px}</style><body><main><p><a href="${h(url(s,'/org-campaign-builder',{section:'follow-ups'}))}">Back to Replies &amp; follow-ups</a></p><h1>Outreach email test</h1><p>A matched reply stops the selected plan’s pending simulated follow-up.</p><p>${apollo?'Link the existing Apollo test to a plan to check its reply.':transport?`The private test can send one email to ${RECIPIENT}.`:'Set up the private mail connection to enable test email.'}</p>
   ${rows||'<p>Review a plan with an example.invalid address, enable automatic follow-up, then simulate its initial outreach.</p>'}</main></body></html>`);
  }));
  app.post(path,handle(async(req,res,s)=>{
   checkToken(req);
   if(req.body.provider==='apollo')await linkApolloTest(s,id(req.body.plan_id));
   else{
    if(req.body.confirm!=='yes')throw fail('Confirm that you want to send the test email.',400);
    await sendTest(s,id(req.body.plan_id));
   }
   res.redirect(303,url(s,path));
  }));
 }
 return {mount,poll,sendTest};
}

module.exports={create,SCHEMA};
