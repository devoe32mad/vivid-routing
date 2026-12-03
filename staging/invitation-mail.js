'use strict';
const crypto=require('node:crypto');
const RECIPIENT='mike@vividspots.com';
const RUN='native-sponsor-acceptance-20261203';
const SCHEMA=`CREATE TABLE IF NOT EXISTS vivid_invitation_delivery(
 run text PRIMARY KEY, request_id integer NOT NULL, payload_hash text NOT NULL,
 state text NOT NULL CHECK(state IN ('attempting','accepted','rejected','uncertain')),
 provider_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`;
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');

// This transport is a separate capability. Ordinary native fetch/SDK access stays
// blocked. It can send only this fixture's native password-setup invitation.
function create({q,fetch,apiKey,from,origin,requestId,enabled=false}){
 if(!/^https:\/\/[^/]+\.chatgpt\.site$/.test(origin)||!/^re_[A-Za-z0-9_-]+$/.test(apiKey||''))throw Error('Invitation mail configuration is incomplete.');
 if(typeof from!=='string'||/[\r\n]/.test(from)||!/@vividspots\.com>?$/.test(from))throw Error('A verified Vivid test sender is required.');
 return {emails:{async send(message){
  if(!enabled)throw Error('The Mike-only invitation test is not armed.');
  if(message.to!==RECIPIENT||message.cc||message.bcc||message.attachments||message.replyTo!==RECIPIENT)throw Error('Only the approved Mike test invitation is permitted.');
  const links=[...String(message.html||'').matchAll(/href="([^"]+)"/g)].map(m=>m[1]);
  if(links.length!==1)throw Error('The test invitation must contain one native setup link.');
  let link;try{link=new URL(links[0]);}catch{throw Error('Invalid native setup link.');}
  const token=link.pathname.match(/^\/vivid-account-setup\/([a-f0-9]{64})$/)?.[1];
  if(link.origin!==origin||link.search||link.hash||!token)throw Error('The invitation must use this private native setup site.');
  const found=(await q(`SELECT r.id FROM organization_advertising_requests r
   JOIN users u ON u.id=r.created_vivid_user_id JOIN organizations o ON o.id=r.organization_id
   JOIN advertisers a ON a.id=r.created_advertiser_id AND a.organization_id=r.organization_id AND a.customer_id=u.id
   WHERE r.id=$1 AND r.email=$2 AND u.email=$2 AND u.role='customer'
   AND COALESCE(u.account_status,'active')='active' AND COALESCE(o.is_active,true)
   AND r.status='Approved' AND r.setup_token=$3 AND r.setup_token_expires_at>now()
   AND u.password_created_at IS NULL`,[requestId,RECIPIENT,digest(token)])).rows;
  if(found.length!==1)throw Error('The invitation does not match the approved synthetic sponsor.');
  const payload={from,to:RECIPIENT,reply_to:RECIPIENT,subject:'[PRIVATE TEST] Vivid native advertiser setup — December 3',html:'<p><strong>Private test for Mike only. Synthetic placement; no charge or live sponsorship.</strong></p>'+message.html};
  const hash=digest(JSON.stringify(payload));
  const claim=await q("INSERT INTO vivid_invitation_delivery(run,request_id,payload_hash,state) VALUES($1,$2,$3,'attempting') ON CONFLICT(run) DO NOTHING RETURNING run",[RUN,requestId,hash]);
  if(!claim.rows.length){
   const prior=(await q('SELECT * FROM vivid_invitation_delivery WHERE run=$1',[RUN])).rows[0];
   if(prior?.state==='accepted'&&prior.payload_hash===hash)return {data:{id:prior.provider_id},error:null};
   throw Error('This invitation was already attempted. Review its receipt before any new test.');
  }
  let result;
  try{
   const response=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','Idempotency-Key':RUN},body:JSON.stringify(payload)});
   if(!response.ok){await q("UPDATE vivid_invitation_delivery SET state=$2,updated_at=now() WHERE run=$1",[RUN,response.status>=500?'uncertain':'rejected']);throw Error('Mail provider did not accept the test invitation.');}
   result=await response.json();
   if(typeof result.id!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(result.id))throw Error('Mail provider receipt could not be verified.');
   await q("UPDATE vivid_invitation_delivery SET state='accepted',provider_id=$2,updated_at=now() WHERE run=$1",[RUN,result.id]);
  }catch{
   await q("UPDATE vivid_invitation_delivery SET state='uncertain',updated_at=now() WHERE run=$1 AND state='attempting'",[RUN]);
   throw Error('Test invitation not confirmed. Check its delivery receipt; it will not retry automatically.');
  }
  return {data:{id:result.id},error:null};
 }}};
}
module.exports={create,SCHEMA,RECIPIENT,RUN,digest};
