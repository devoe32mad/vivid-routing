'use strict';

const PROJECT = 'ab9a07e5-6c84-45ef-bd4c-867a71013c17';
const ENVIRONMENT = 'e85003b8-ca12-4429-a2d4-f0ad47db2a1a';
const HOST = 'postgres.railway.internal';

function validate(env) {
  if (env.VIVID_STAGING !== 'synthetic-only' || env.RAILWAY_PROJECT_ID !== PROJECT ||
      env.RAILWAY_ENVIRONMENT_ID !== ENVIRONMENT) throw Error('Staging project/environment guard failed.');
  let db;
  try { db = new URL(env.DATABASE_URL); } catch { throw Error('Staging database URL is missing.'); }
  if (!['postgres:', 'postgresql:'].includes(db.protocol) || db.hostname !== HOST ||
      (db.port || '5432') !== '5432' || db.pathname !== '/railway' || db.search) {
    throw Error('Only the private staging database is permitted.');
  }
  if ((env.SESSION_SECRET || '').length < 40 || (env.STAGING_QA_PASSWORD || '').length < 40) {
    throw Error('Separate staging secrets are required.');
  }
  const providerKeys = Object.keys(env).filter(k => /^(RESEND|SENDGRID|SMTP|STRIPE|SQUARE|APOLLO|OPENAI|GOOGLE|META|LINKEDIN|TIKTOK|PINTEREST|REDDIT)_/.test(k) && env[k]);
  if (providerKeys.length) throw Error('Provider credentials are not permitted in synthetic staging.');
  const origin = new URL(env.BASE_URL);
  if (origin.origin !== `http://127.0.0.1:${Number(env.PORT || 3000)}`) throw Error('Staging origin must remain internal.');
  return {host: HOST, project: PROJECT, environment: ENVIRONMENT};
}

function localRequest(input) {
  try {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    return url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

function blockExternalServices() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    if (!localRequest(input)) return Promise.reject(Error('External services are disabled in synthetic staging.'));
    // Manual redirects prevent a local request from forwarding to an external origin.
    return originalFetch(input, {...options, redirect:'manual'});
  };
  for (const protocol of ['http', 'https']) {
    const mod = require(protocol), originalRequest = mod.request;
    mod.request = function(input, ...args) {
      const local = protocol === 'http' && (localRequest(input) ||
        (input && typeof input === 'object' && !('href' in input) &&
         ['127.0.0.1', '::1'].includes(input.hostname || input.host)));
      if (!local) throw Error('External HTTP transport is disabled in synthetic staging.');
      return originalRequest.call(this, input, ...args);
    };
    mod.get = function(...args) { const req = mod.request(...args); req.end(); return req; };
  }
  // A deliberately invalid placeholder only satisfies SDK construction. No live key is installed.
  process.env.RESEND_API_KEY = 're_synthetic_disabled';
}

function middleware(app) {
  app.use((req, res, next) => {
    res.setHeader('X-Vivid-Environment', 'synthetic-staging');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    // Native maintenance, external integrations and public tracking are out of scope here.
    if (/^\/(?:init-db|test-email|conversion|event|r\/|q\/|track|api\/|internal\/|admin\/(?:repair|diagnos|merge|marketing|square|google|meta|linkedin|tiktok|reddit|pinterest))/.test(req.path)) {
      return res.status(403).send('This operation is disabled in synthetic staging.');
    }
    const send = res.send;
    res.send = function(body) {
      if (typeof body === 'string' && /<body[\s>]/i.test(body)) {
        body = body.replace(/(<body[^>]*>)/i, '$1<div role="status" style="padding:12px;background:#fff2cc;color:#403200;text-align:center">Private staging · Synthetic records · Email and payments disabled</div>');
      }
      return send.call(this, body);
    };
    next();
  });
}

module.exports = {validate, blockExternalServices, middleware, localRequest, PROJECT, ENVIRONMENT, HOST};
