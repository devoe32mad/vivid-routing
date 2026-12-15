'use strict';

const {h} = require('../workflow/view');
const {RECIPIENT: sender} = require('./invitation-mail');
const recipient = 'michaelandrewdevoe@gmail.com';
const API = 'https://api.apollo.io/api/v1/';
const isApolloId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const usableKey = key => typeof key === 'string' && key.length > 0 && !/\s/.test(key);

function emailHtml(text){
 const lines=text.split(/\r\n?|\n/).map(line=>{
  const escaped=h(line);
  if(!/^https?:\/\/[^\s<>"']+$/.test(line))return escaped;
  let url;
  try{url=new URL(line);}catch{return escaped;}
  return url.username||url.password?escaped:`<a href="${h(url.href)}">${escaped}</a>`;
 });
 return `<div>${lines.join('<br>')}</div>`;
}

function create(fetcher, env) {
 const {OUTREACH_APOLLO_PILOT_KEY: readKey, OUTREACH_APOLLO_PILOT_SEQUENCE_ID: sequenceId,
  OUTREACH_APOLLO_PILOT_CONTACT_ID: contactId, OUTREACH_APOLLO_PILOT_MESSAGE_ID: messageId,
  OUTREACH_APOLLO_PILOT_SEND_KEY: sendKey, OUTREACH_APOLLO_PILOT_EMAIL_ACCOUNT_ID: mailboxId,
  OUTREACH_APOLLO_PILOT_SCHEDULE_ID: scheduleId, OUTREACH_APOLLO_PILOT_RECOVER_SEQUENCE_ID: recoverSequenceId,
  OUTREACH_APOLLO_PILOT_RECOVER_MESSAGE_ID: recoverMessageId} = env;
 if (!usableKey(readKey) || !isApolloId(contactId)) return null;
 const providerId = isApolloId(sequenceId) && isApolloId(messageId) ? `apollo:${messageId}` : null;
 const canSend = usableKey(sendKey) && isApolloId(mailboxId) && isApolloId(scheduleId);
 const recoverySequence = isApolloId(recoverSequenceId) && isApolloId(recoverMessageId) ? recoverSequenceId : null;
 if (!providerId && !canSend) return null;

 async function call(path, key, options={}) {
  const {method='GET', payload, params, operation='reply check'} = options;
  const headers = {accept:'application/json','x-api-key':key};
  if (payload) headers['content-type'] = 'application/json';
  const url = new URL(path, API);
  if (params) url.search = params.toString();
  const response = await fetcher(url.href, {method, headers,
   body:payload ? JSON.stringify(payload) : undefined, redirect:'error',signal:AbortSignal.timeout(10000)});
  if (!response.ok) {
   const details=await response.json().catch(()=>null);
   const code=details?.error_details?.code??details?.error_code??details?.code;
   const safeCode=typeof code==='string'&&/^[a-z][a-z0-9_.]{2,63}$/i.test(code)?` (${code})`:'';
   throw Object.assign(Error('Apollo test request failed.'), {status:response.status,
    apolloFailure:`Apollo ${operation} returned HTTP ${response.status}${safeCode}.`});
  }
  return response.json();
 }

 return {
  providerId, canSend, recipient, recoverySequence,
  async prepare({planId,subject,text}) {
   if (!canSend) throw Error('Apollo sending is disabled in this sandbox.');
   const {contact} = await call(`contacts/${contactId}`,sendKey,{operation:'contact check'});
   if (contact?.id !== contactId || contact.email?.trim().toLowerCase() !== recipient || contact.email_unsubscribed) {
    throw Object.assign(Error('The Apollo contact is outside the sandbox test.'),{status:409});
   }
   // Creating an empty sequence cannot send mail. Only the one configured test contact is enrolled later.
   const {emailer_campaign: campaign} = await call('sequences',sendKey,{method:'POST',operation:'sequence setup',payload:{
    name:`Vivid Private Sandbox · Plan ${planId}`,active:true,emailer_schedule_id:scheduleId,
    max_emails_per_day:1,mark_finished_if_reply:true,mark_paused_if_ooo:true,
    emailer_steps:[{position:1,type:'auto_email',wait_time:0,wait_mode:'minute',emailer_touches:[{
     type:'new_thread',status:'approved',include_signature:false,
     emailer_template:{subject,body_html:emailHtml(text)}
    }]}]
   }});
   if (!isApolloId(campaign?.id) || campaign.active !== true) throw Error('Apollo did not create the test sequence.');
   return campaign.id;
  },
  async enroll(testSequenceId) {
   if (!canSend || !isApolloId(testSequenceId) || testSequenceId === sequenceId) throw Error('Invalid sandbox test sequence.');
   const params = new URLSearchParams({emailer_campaign_id:testSequenceId,'contact_ids[]':contactId,
    send_email_from_email_account_id:mailboxId,send_email_from_email_address:sender,status:'active',
    sequence_finished_in_other_campaigns:'true'});
   const data = await call(`emailer_campaigns/${testSequenceId}/add_contact_ids`,sendKey,{method:'POST',params,operation:'enrollment'});
   if(data.contacts?.length === 1 && data.contacts[0].id === contactId)return true;
   const skipped=data.skipped_contact_ids?.[contactId];
   if(skipped){
    const reason=typeof skipped==='string'&&/^[a-z][a-z0-9_]{2,95}$/.test(skipped)?` (${skipped})`:'';
    throw Object.assign(Error('Apollo skipped the test recipient.'),{status:409,
     apolloFailure:`Apollo skipped the test recipient${reason}.`});
   }
   throw Error('Apollo did not confirm the test enrollment.');
  },
  async check(receipt) {
   const testSequenceId = receipt.apollo_sequence_id;
   if (testSequenceId ? !isApolloId(testSequenceId) || testSequenceId === sequenceId : !providerId || receipt.provider_id !== providerId) {
    throw Error('Apollo receipt is outside the configured test.');
   }
   const campaignId = testSequenceId || sequenceId;
   const expectedId = recoverySequence && testSequenceId === recoverySequence ? recoverMessageId : testSequenceId ? null : messageId;
   const params = new URLSearchParams({'emailer_campaign_ids[]':campaignId,per_page:'10'});
   const data = await call('emailer_messages/search',readKey,{params});
   if (!Array.isArray(data.emailer_messages)) throw Error('Apollo did not return the test messages.');
   const matches = data.emailer_messages.filter(message => message?.emailer_campaign_id === campaignId &&
    message.contact_id === contactId && isApolloId(message.id) &&
    (!expectedId || message.id === expectedId) && (!receipt.provider_id || receipt.provider_id === `apollo:${message.id}`));
   const [message] = matches;
   if (testSequenceId && !data.emailer_messages.length) return {};
   if (matches.length !== 1 || (testSequenceId && data.emailer_messages.length !== 1)) {
    throw Object.assign(Error('Apollo did not return the configured test message.'),{
     apolloFailure:'Apollo returned a different message from the configured test.'
    });
   }
   const sent = ['completed', 'delivered', 'sent'].includes(message.status);
   const replyType = message.emailer_message_reply_class ?? message.reply_class;
   const matched = sent && message.replied === true && replyType !== 'out_of_office';
   const optedOut = sent && (message.unsubscribe === true || message.unsubscribed === true || replyType === 'unsubscribe');
   const matchedId = `apollo:${message.id}`;
   return {event:sent?'sent':null,providerId:matchedId,replyId:matched||optedOut?matchedId:null,optedOut};
  }
 };
}

module.exports = {create};
