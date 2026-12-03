'use strict';

// Short-lived, authenticated read-only inspection. Never imports the app or seeders.
const http = require('node:http');
const crypto = require('node:crypto');
const { collectAudit } = require('./read-only-audit');

function configuration(env) {
  if (env.VIVID_MIGRATION_AUDIT !== 'read-only') throw new Error('Audit mode must be explicit.');
  const url = new URL(env.DATABASE_URL || '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('PostgreSQL is required.');
  if (!env.AUDIT_EXPECTED_HOST || url.hostname !== env.AUDIT_EXPECTED_HOST ||
      String(url.port || '5432') !== env.AUDIT_EXPECTED_PORT) throw new Error('Database endpoint does not match the approved target.');
  const token = env.AUDIT_ACCESS_TOKEN || '';
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('A dedicated audit access token is required.');
  const expires = Date.parse(env.AUDIT_EXPIRES_AT || '');
  if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 86400000) throw new Error('Audit expiration must be within 24 hours.');
  const port = Number(env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid listen port.');
  return { url, token, expires, port };
}

function handler({token, expires, state}) {
  const expected = crypto.createHash('sha256').update('Bearer ' + token).digest();
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json');
    const send = (status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); };
    if (Date.now() >= expires) return send(410, {status:'expired'});
    if (req.method !== 'GET') return send(405, {status:'method_not_allowed'});
    if (req.url === '/healthz') return send(200, {status:'running'});
    const supplied = crypto.createHash('sha256').update(String(req.headers.authorization || '')).digest();
    if (!crypto.timingSafeEqual(expected, supplied)) return send(401, {status:'unauthorized'});
    if (req.url !== '/audit') return send(404, {status:'not_found'});
    if (state.status !== 'complete') return send(state.status === 'failed' ? 503 : 202, {status:state.status});
    return send(200, state.report);
  };
}

async function start(env = process.env) {
  const config = configuration(env);
  const { Pool } = require('pg');
  // Matches the existing platform's TLS setting; no credentials are returned.
  const pool = new Pool({connectionString:config.url.href, ssl:{rejectUnauthorized:false},
    max:1, connectionTimeoutMillis:10000, application_name:'vivid-migration-readonly-audit',
    options:'-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000'});
  pool.on('error', () => { /* No raw database errors or credentials in logs. */ });
  const state = {status:'pending'};
  const server = http.createServer(handler({...config, state}));
  server.listen(config.port);
  const stop = () => { server.close(); server.closeAllConnections(); pool.end().catch(()=>{}); };
  setTimeout(stop, Math.max(1, config.expires - Date.now())).unref();
  try {
    state.report = await collectAudit(pool);
    state.report.endpoint = {host:config.url.hostname, port:config.url.port || '5432'};
    state.status = 'complete';
    console.log('Read-only migration audit completed.');
  } catch {
    state.status = 'failed';
    console.error('Read-only audit failed; no report or database changes were produced.');
  } finally { await pool.end(); }
  return server;
}

if (require.main === module) start().catch(() => { console.error('Audit configuration rejected.'); process.exitCode=1; });
module.exports = { configuration, handler, start };
