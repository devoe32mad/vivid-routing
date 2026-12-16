'use strict';
const {RECIPIENT}=require('./invitation-mail');
const {emailHtml}=require('./outreach-pilot-html');
const ONBOARDING_SENDER='onboarding@resend.dev';
const ONBOARDING_INBOX='michaelandrewdevoe@gmail.com';
const API='https://api.resend.com';
const providerId=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const messageId=value=>typeof value==='string'&&/^<[^<>\s]{1,254}>$/.test(value);
const email=value=>{
 const text=String(value??'').trim().toLowerCase();
 return text.match(/<([^<>]+)>$/)?.[1]||text;
};

async function readJson(response,maxBytes){
 const chunks=[];
 let bytes=0;
 for await(const chunk of response.body){
  bytes+=chunk.byteLength;
  if(bytes>maxBytes)throw Error('Email provider response exceeded the test limit.');
  chunks.push(chunk);
 }
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function create(fetcher,env){
 if(env.OUTREACH_EMAIL_PILOT_MODE!=='manual')return null;
 const {OUTREACH_EMAIL_PILOT_SEND_KEY:configuredSendKey,OUTREACH_EMAIL_PILOT_RECEIVE_KEY:receiveKey,
  OUTREACH_EMAIL_PILOT_FROM:from,OUTREACH_EMAIL_PILOT_REPLY_DOMAIN:domain}=env;
 const onboarding=from===ONBOARDING_SENDER;
 const recipient=onboarding?ONBOARDING_INBOX:RECIPIENT;
 const sendKey=onboarding?receiveKey:configuredSendKey;
 if(![sendKey,receiveKey].every(key=>/^re_[A-Za-z0-9_-]+$/.test(key||''))||
    (!onboarding&&!/^[a-z0-9._+-]+@vividspots\.com$/i.test(from||''))||
    !/^[a-z0-9-]+\.resend\.app$/i.test(domain||''))return null;
 const normalizedDomain=domain.toLowerCase();
 const ownsReplyAddress=address=>/^vivid-[a-f0-9]{32}$/.test(String(address).split('@')[0])&&
  address.endsWith('@'+normalizedDomain)&&address.split('@').length===2;
 async function call(path,key,{payload,requestKey,maxBytes=256*1024}={}){
  const headers={authorization:'Bearer '+key,accept:'application/json'};
  if(payload){
   headers['content-type']='application/json';
   headers['Idempotency-Key']=requestKey;
  }
  const response=await fetcher(API+path,{method:payload?'POST':'GET',headers,
   body:payload?JSON.stringify(payload):undefined,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok){
   if(response.body)await response.body.cancel();
   throw Object.assign(Error('Email provider request failed.'),{status:response.status});
  }
  return readJson(response,maxBytes);
 }
 return {
  recipient,
  replyAddress:token=>'vivid-'+token+'@'+normalizedDomain,
  async send({address,requestKey,subject,text}){
   if(!ownsReplyAddress(address)||!/^vivid-outreach-pilot\/[a-f0-9]{32}$/.test(requestKey))throw Error('Invalid test message.');
   const receipt=await call('/emails',sendKey,{payload:{from:'Vivid Private Test <'+from+'>',to:recipient,reply_to:address,subject,text,html:emailHtml(text)},requestKey});
   if(!providerId(receipt.id))throw Error('Email provider acceptance was not confirmed.');
   return receipt.id;
  },
  async check({reply_address:address,provider_id,created_at}){
   if(!ownsReplyAddress(address)||!providerId(provider_id))throw Error('Invalid test receipt.');
   const sent=await call('/emails/'+provider_id,receiveKey);
   if(sent.id!==provider_id||sent.to?.length!==1||email(sent.to[0])!==recipient)throw Error('Email provider returned a different test message.');
   const event=['sent','delivered','delivery_delayed','bounced','failed','complained','suppressed','opened','clicked'].includes(sent.last_event)?sent.last_event:null;
   if(!messageId(sent.message_id))return {event};
   const received=await call('/emails/receiving?'+new URLSearchParams({to:address,limit:'20'}),receiveKey);
   if(!Array.isArray(received.data))throw Error('Email provider did not return the test mailbox.');
   const candidate=item=>providerId(item.id)&&Array.isArray(item.to)&&item.to.some(to=>email(to)===address)&&
    email(item.from)===recipient&&new Date(item.created_at)>=new Date(created_at);
   for(const summary of received.data.filter(candidate).slice(0,5)){
    const item=await call('/emails/receiving/'+summary.id+'?html_format=cid',receiveKey,{maxBytes:1024*1024});
    if(item.id!==summary.id||!candidate(item))continue;
    const headers=Object.fromEntries(Object.entries(item.headers||{}).map(([key,value])=>[key.toLowerCase(),String(value).trim()]));
    const auth=item.authentication;
    if(auth?.dmarc!=='pass'&&!(auth?.dmarc==='gray'&&auth.dkim==='pass'))continue;
    if(headers['in-reply-to']!==sent.message_id||
       headers['auto-submitted']&&headers['auto-submitted'].toLowerCase()!=='no'||
       /^(bulk|list|junk)$/i.test(headers.precedence||'')||headers['return-path']==='<>')continue;
    return {event,replyId:item.id};
   }
   return {event};
  }
 };
}

module.exports={create};
