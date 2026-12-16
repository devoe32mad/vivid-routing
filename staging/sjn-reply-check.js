'use strict';

const {timingSafeEqual} = require('node:crypto');
const path = '/_staging/sjn-reply-check';
const recipient = 'mike@vividspots.com';
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const email = value => String(value ?? '').trim().toLowerCase().replace(/^.*<([^<>]+)>$/, '$1');

function authorized(req, env = process.env) {
  const key = env.SJN_EMAIL_PILOT_RELAY_KEY;
  const supplied = req.get('authorization') || '';
  if (!/^[a-f0-9]{64}$/.test(key || '') || !/^Bearer [a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(key), Buffer.from(supplied.slice(7)));
}

function create(fetcher, env) {
  const {OUTREACH_EMAIL_PILOT_RECEIVE_KEY: key, OUTREACH_EMAIL_PILOT_REPLY_DOMAIN: domain} = env;
  if (!/^re_[A-Za-z0-9_-]+$/.test(key || '') || !/^[a-z0-9-]+\.resend\.app$/.test(domain || '')) return null;

  async function get(resource) {
    const response = await fetcher('https://api.resend.com/emails/receiving' + resource, {
      headers: {authorization: `Bearer ${key}`, accept: 'application/json'},
      redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw Error('The reply inbox is unavailable.');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 1024 * 1024) throw Error('The reply response exceeded its size limit.');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async function check(input) {
    const ready = input?.ready === true;
    const address = ready ? `sjn-readiness@${domain}` : String(input?.address || '');
    const since = Date.parse(input?.since);
    if (!ready && (!/^sjn-[a-f0-9]{48}$/.test(address.split('@')[0]) || address.split('@')[1] !== domain ||
        address.split('@').length !== 2 || !Number.isFinite(since) || since > Date.now() + 60000)) {
      throw Object.assign(Error('Invalid reply check.'), {status: 400});
    }
    const list = await get('?' + new URLSearchParams({to: address, limit: '20'}));
    if (!Array.isArray(list.data)) throw Error('The reply inbox returned an invalid result.');
    if (ready) return {ready: true, domain, replyId: null};

    const candidate = item => uuid.test(item.id) && email(item.from) === recipient &&
      item.to?.length === 1 && email(item.to[0]) === address && Date.parse(item.created_at) >= since;
    for (const summary of list.data.filter(candidate).slice(0, 5)) {
      const item = await get(`/${summary.id}?html_format=cid`);
      if (item.id !== summary.id || !candidate(item)) continue;
      const auth = item.authentication;
      if (auth?.dmarc !== 'pass' && !(auth?.dmarc === 'gray' && auth.dkim === 'pass')) continue;
      const headers = Object.fromEntries(Object.entries(item.headers || {}).map(([name, value]) => [name.toLowerCase(), String(value).trim()]));
      if (!/^<[^<>\s]{1,254}>$/.test(headers['in-reply-to'] || '') ||
          (headers['auto-submitted'] && headers['auto-submitted'].toLowerCase() !== 'no') ||
          /^(bulk|list|junk)$/i.test(headers.precedence || '') || headers['return-path'] === '<>') continue;
      // The opaque address was issued for this single test and shared with its one recipient.
      return {ready: true, domain, replyId: item.id};
    }
    if (list.has_more) throw Error('The reply inbox check was incomplete.');
    return {ready: true, domain, replyId: null};
  }
  return {check};
}

function mount(app, fetcher, env = process.env) {
  const relay = create(fetcher, env);
  if (!relay || !/^[a-f0-9]{64}$/.test(env.SJN_EMAIL_PILOT_RELAY_KEY || '')) return;
  app.post(path, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!authorized(req, env)) return res.sendStatus(401);
    try {
      res.json(await relay.check(req.body));
    } catch (error) {
      res.sendStatus(error.status || 503);
    }
  });
}

module.exports = {mount, create, authorized, path};
