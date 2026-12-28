'use strict';

const {randomBytes} = require('node:crypto');
const {access, fail} = require('./access');
const {h, page, url} = require('./view');

const organizationId = 23;
const recipient = 'mike@vividspots.com';
const from = 'Vivid <notifications@vividspots.com>';
const path = '/org-campaign-builder/sjn-email-test';
const relayUrl = 'https://native-invitation-test-private-review.up.railway.app/_staging/sjn-reply-check';
const marketplace = 'https://vivid-routing-production.up.railway.app/advertise/saint-john-neumann-high-school-23';
const approvedUrls = new Set([marketplace, ...[24, 20, 25].map(id => `${marketplace}/location/44/opportunity/${id}`)]);
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const receivingDomain = /^[a-z0-9-]{1,63}\.resend\.app$/;

function settings(env, required = false) {
  function invalid(field) {
    if (required) throw Object.assign(new Error('Invalid SJN pilot configuration.'), {code: 'SJN_CONFIG_' + field});
    return null;
  }
  if (env.SJN_EMAIL_PILOT !== 'enabled' || env.VIVID_NATIVE_WORKFLOW !== 'production-v1') return invalid('MODE');
  const {SJN_EMAIL_PILOT_SUBJECT: subject, SJN_EMAIL_PILOT_BODY: body, SJN_EMAIL_PILOT_RELAY_KEY: relayKey} = env;
  const sendKey = (env.SJN_EMAIL_PILOT_SEND_KEY || env.RESEND_API_KEY || '').trim();
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return invalid('SUBJECT');
  if (!body || body.length > 15000) return invalid('BODY');
  if (!/^[a-f0-9]{64}$/.test(relayKey || '')) return invalid('RELAY_KEY');
  if (!/^re_[\x21-\x7e]+$/.test(sendKey)) return invalid('SENDING_KEY');
  const links = body.match(/https:\/\/[^\s]+/g) || [];
  if (links.length !== approvedUrls.size || new Set(links).size !== approvedUrls.size || links.some(link => !approvedUrls.has(link))) return invalid('LINKS');
  return {subject, body, relayKey, sendKey};
}

const html = body => h(body).replace(/https:\/\/[^\s]+/g, link => `<a href="${link}">${link}</a>`).replace(/\n/g, '<br>');

function create(config, fetcher = fetch) {
  const replyAddress = row => `sjn-${row.reply_token}@${row.reply_domain}`;
  async function checkReply(row) {
    const response = await fetcher(relayUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {'content-type': 'application/json', authorization: `Bearer ${config.relayKey}`},
      body: JSON.stringify(row ? {address: replyAddress(row), since: row.requested_at} : {ready: true})
    });
    if (!response.ok) throw Object.assign(new Error('The reply connection is unavailable.'), {code: 'SJN_REPLY_HTTP_' + response.status});
    const {ready, replyId, domain} = await response.json();
    if (ready !== true || !receivingDomain.test(domain || '') || (row && domain !== row.reply_domain) ||
        (replyId !== null && (!row || !uuid.test(replyId)))) throw Object.assign(new Error('The reply connection returned an invalid result.'), {code: 'SJN_REPLY_INVALID_RESPONSE'});
    return {domain, replyId};
  }

  async function send(row, followUp, tracked = new Map()) {
    const subject = followUp ? `Re: ${config.subject}` : config.subject;
    const body = followUp ? `This is the scheduled SJN test follow-up. Browse available SJN sponsorships:\n${marketplace}` : config.body.replace(/https:\/\/[^\s]+/g, link => {
      const key = tracked.get(new URL(link).pathname);
      return key ? link + '?sjn_invite=' + encodeURIComponent(key) : link;
    });
    const response = await fetcher('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {authorization: `Bearer ${config.sendKey}`, 'content-type': 'application/json',
        'Idempotency-Key': `vivid-sjn-pilot/${row.reply_token}/${followUp ? 'follow-up' : 'initial'}`},
      body: JSON.stringify({from, to: [recipient], reply_to: replyAddress(row), subject, text: body, html: html(body)})
    });
    if (!response.ok) throw new Error('The provider did not accept the test email.');
    const {id} = await response.json();
    if (!uuid.test(id)) throw new Error('The provider did not return a receipt.');
    return id;
  }
  return {checkReply, send};
}

function mount(app, {q, pool, transaction, token, checkToken, config}) {
  if (!config) return;
  const mail = create(config);
  const read = async () => (await q('SELECT * FROM organization_sjn_email_pilot WHERE organization_id=$1', [organizationId])).rows[0];
  const route = handler => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const s = await access(req, q, organizationId);
      if (!s.canManage || s.organizationId !== organizationId) throw fail('SJN administrator access is required.');
      await handler(req, res, s);
    } catch (error) {
      if (!error.status) console.error('SJN email pilot:', error.code || error.name);
      res.status(error.status || 503).type('text').send(error.status ? error.message : 'The SJN email test could not be confirmed. Check its status before trying again.');
    }
  };

  function canRepeat(row) {
    return row?.initial_state === 'sent' && ['sent', 'stopped'].includes(row.follow_up_state) && row.prior_result === null;
  }

  function sendForm(req, s, action, label) {
    return `<form method="post" action="${h(url(s, action))}"><input type="hidden" name="csrf" value="${h(token(req))}"><button>${h(label)}</button></form>`;
  }

  app.get(path, route(async (req, res, s) => {
    const row = await read();
    const status = row ? `<p>Initial email: ${h(row.initial_state)}</p><p>Follow-up: ${h(row.follow_up_state || 'Waiting for provider acceptance')}${row.follow_up_at ? ` · ${h(new Date(row.follow_up_at).toISOString())}` : ''}</p>${row.replied_at ? '<p>Reply detected. The pending follow-up was stopped.</p>' : ''}` :
      sendForm(req, s, path, 'Send the SJN test email');
    const repeat = canRepeat(row) ? sendForm(req, s, path + '/repeat', 'Send one fresh SJN reply test') : '';
    const tracking = row?.initial_state === 'sent' ? `<form method="post" action="${h(url(s,path+'/links'))}"><input type="hidden" name="csrf" value="${h(token(req))}"><button>Open tracked test links</button></form>` : '';
    res.send(page(s, 'SJN email test', `<p>To ${recipient}. One test follow-up is due five days after provider acceptance. A matched reply cancels it.</p>${status}${repeat}${tracking}<h2>${h(config.subject)}</h2><div>${html(config.body)}</div>`));
  }));

  app.post(path+'/links', route(async(req,res,s)=>{
    checkToken(req);
    const row=await read();
    if(row?.initial_state!=='sent')throw fail('The initial test send must be confirmed first.',409);
    const links=await require('./sponsor-journey').pilotLinks(q);
    const placements=(await q('SELECT id,title FROM organization_opportunities WHERE organization_id=$1 AND space_id=44 AND id=ANY($2::int[])',[organizationId,[24,20,25]])).rows;
    const choices=[...links].map(([path,id])=>{
      const name=placements.find(p=>p.id===Number(path.split('/').pop()))?.title||'View placement';
      return '<li><a href="'+h(path+'?sjn_invite='+id)+'">'+h(name)+'</a></li>';
    }).join('');
    res.send(page(s,'Tracked test links','<p>Open a placement to test the CRM activity for the SJN pilot. Links in previously delivered emails retain their original addresses.</p><ul>'+choices+'</ul>'));
  }));
  async function sendInitial(row) {
    if (!row) return;
    let id;
    try {
      id = await mail.send(row, false, await require('./sponsor-journey').pilotLinks(q));
    } catch (error) {
      await q("UPDATE organization_sjn_email_pilot SET initial_state='unconfirmed' WHERE organization_id=$1 AND reply_token=$2", [organizationId, row.reply_token]);
      throw error;
    }
    await transaction(pool, async write => {
      await write(`UPDATE organization_sjn_email_pilot SET initial_state='sent',initial_id=$3,
        follow_up_state='pending',follow_up_at=clock_timestamp()+interval '5 days'
        WHERE organization_id=$1 AND reply_token=$2`, [organizationId, row.reply_token, id]);
      await require('./sponsor-journey').recordAcceptedPilot(write);
    });
  }

  app.post(path, route(async (req, res, s) => {
    checkToken(req);
    const {domain} = await mail.checkReply();
    const row = (await q(`INSERT INTO organization_sjn_email_pilot (organization_id,requested_by,reply_token,reply_domain)
      VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id) DO NOTHING RETURNING *`, [organizationId, s.actor, randomBytes(24).toString('hex'), domain])).rows[0];
    await sendInitial(row);
    res.redirect(303, url(s, path));
  }));

  app.post(path+'/repeat', route(async (req, res, s) => {
    checkToken(req);
    if (!canRepeat(await read())) throw fail('A fresh test is available once, after the previous test finishes.',409);
    const {domain} = await mail.checkReply();
    // Preserve the completed test and atomically reserve the single authorized repeat.
    const row = (await q(`UPDATE organization_sjn_email_pilot p SET
      prior_result=to_jsonb(p)-'prior_result',requested_by=$2,reply_token=$3,reply_domain=$4,
      requested_at=clock_timestamp(),initial_id=NULL,initial_state='sending',follow_up_at=NULL,
      follow_up_state=NULL,follow_up_id=NULL,follow_up_recorded_at=NULL,reply_id=NULL,replied_at=NULL
      WHERE organization_id=$1 AND prior_result IS NULL AND initial_state='sent'
        AND follow_up_state IN ('sent','stopped') RETURNING *`, [organizationId, s.actor, randomBytes(24).toString('hex'), domain])).rows[0];
    if (!row) throw fail('The fresh test has already been reserved.',409);
    await sendInitial(row);
    res.redirect(303, url(s, path));
  }));

  let running = false;
  async function checkPending() {
    if (running) return;
    running = true;
    try {
      const row = await read();
      if (row?.follow_up_state !== 'pending') return;
      const {replyId} = await mail.checkReply(row);
      if (replyId) {
        await q(`UPDATE organization_sjn_email_pilot SET follow_up_state='stopped',follow_up_recorded_at=clock_timestamp(),reply_id=$3,replied_at=clock_timestamp()
          WHERE organization_id=$1 AND reply_token=$2 AND follow_up_state='pending'`, [organizationId, row.reply_token, replyId]);
        return;
      }
      const claimed = (await q(`UPDATE organization_sjn_email_pilot SET follow_up_state='sending'
        WHERE organization_id=$1 AND reply_token=$2 AND follow_up_state='pending' AND follow_up_at<=clock_timestamp()
        RETURNING organization_id`, [organizationId, row.reply_token])).rows[0];
      if (!claimed) return;
      let id;
      try {
        id = await mail.send(row, true);
      } catch (error) {
        await q("UPDATE organization_sjn_email_pilot SET follow_up_state='unconfirmed' WHERE organization_id=$1 AND reply_token=$2", [organizationId, row.reply_token]);
        throw error;
      }
      await q("UPDATE organization_sjn_email_pilot SET follow_up_state='sent',follow_up_recorded_at=clock_timestamp(),follow_up_id=$3 WHERE organization_id=$1 AND reply_token=$2", [organizationId, row.reply_token, id]);
    } catch (error) {
      console.error('SJN test follow-up check:', error.code || error.name);
    } finally {
      running = false;
    }
  }
  setInterval(checkPending, 30000).unref();
}

module.exports = {create, mount, settings, path, organizationId};
