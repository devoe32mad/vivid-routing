'use strict';

const SEARCH_URL = 'https://api.apollo.io/api/v1/emailer_messages/search';
const isApolloId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);

function create(fetcher, env) {
 const {OUTREACH_APOLLO_PILOT_KEY: apiKey, OUTREACH_APOLLO_PILOT_SEQUENCE_ID: sequenceId,
  OUTREACH_APOLLO_PILOT_CONTACT_ID: contactId, OUTREACH_APOLLO_PILOT_MESSAGE_ID: messageId} = env;
 if (!apiKey || /\s/.test(apiKey) || ![sequenceId, contactId, messageId].every(isApolloId)) return null;

 const url = new URL(SEARCH_URL);
 url.searchParams.set('emailer_campaign_ids[]', sequenceId);
 url.searchParams.set('per_page', '10');
 const providerId = `apollo:${messageId}`;

 return {
  providerId,
  async check(receipt) {
   if (receipt.provider_id !== providerId) throw Error('Apollo receipt is outside the configured test.');
   const response = await fetcher(url.href, {
    method: 'GET', headers: {accept: 'application/json', 'x-api-key': apiKey},
    redirect: 'error', signal: AbortSignal.timeout(10000)
   });
   if (!response.ok) {
    await response.body?.cancel();
    throw Error('Apollo reply check failed.');
   }
   const data = await response.json();
   const matches = Array.isArray(data.emailer_messages) ? data.emailer_messages.filter(message =>
    message?.id === messageId && message.emailer_campaign_id === sequenceId && message.contact_id === contactId) : [];
   const [message] = matches;
   if (matches.length !== 1 || typeof message.replied !== 'boolean') {
    throw Error('Apollo did not return the configured test message and its reply status.');
   }
   const sent = ['completed', 'delivered', 'sent'].includes(message.status);
   const replyType = message.emailer_message_reply_class ?? message.reply_class;
   const matched = sent && message.replied && replyType !== 'out_of_office';
   return {event: sent ? 'sent' : null, replyId: matched ? providerId : null};
  }
 };
}

module.exports = {create};
