'use strict';

// One execution, no web server, no application startup or seeders.
const { collectAudit } = require('./read-only-audit');

function configuration(env) {
  if (env.VIVID_MIGRATION_AUDIT !== 'read-only') throw new Error('Read-only audit mode is required.');
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { throw new Error('Database configuration is missing or invalid.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !env.AUDIT_EXPECTED_HOST || !env.AUDIT_EXPECTED_PORT ||
      url.hostname !== env.AUDIT_EXPECTED_HOST || (url.port || '5432') !== env.AUDIT_EXPECTED_PORT) {
    throw new Error('Database endpoint does not match the expected target.');
  }
  return { connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000,
    application_name: 'vivid-migration-readonly-audit',
    options: '-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000',
    ssl: { rejectUnauthorized: false } };
}

async function run(env, Pool, writeReport) {
  const pool = new Pool(configuration(env));
  try { await writeReport(await collectAudit(pool)); }
  finally { await pool.end(); }
}

if (require.main === module) {
  // A hard limit also covers network stalls. Server-side statement/idle limits
  // bound any read-only transaction if this process loses its connection.
  const deadline = setTimeout(() => {
    process.stderr.write('Read-only migration audit exceeded its time limit.\n');
    process.exit(1);
  }, 300000);
  run(process.env, require('pg').Pool, report => {
    // Restricted deployment logs only. Do not publish this report in the PR.
    process.stdout.write(JSON.stringify(report) + '\n');
  }).catch(() => {
    // Driver errors can contain connection information; never echo them.
    process.stderr.write('Read-only migration audit failed; no migration was applied.\n');
    process.exitCode = 1;
  }).finally(() => clearTimeout(deadline));
}

module.exports = { configuration, run };
