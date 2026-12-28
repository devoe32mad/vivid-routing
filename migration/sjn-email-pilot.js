'use strict';

async function migrate() {
  if (process.env.SJN_EMAIL_PILOT !== 'enabled') return;
  const pilot = require('../workflow/sjn-email-pilot');
  const config = pilot.settings(process.env, true);
  await pilot.create(config).checkReply();
  const {Pool} = require('pg');
  require('../native/start').configuration(process.env);
  const migration = require('./workflow-job').configuration({...process.env, VIVID_WORKFLOW_MIGRATION: 'apply'});
  const pool = new Pool(migration.pool);
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS organization_sjn_email_pilot (
      organization_id integer PRIMARY KEY REFERENCES organizations(id) CHECK (organization_id = 23),
      requested_by integer NOT NULL REFERENCES users(id),
      reply_token text UNIQUE NOT NULL CHECK (reply_token ~ '^[a-f0-9]{48}$'),
      reply_domain text NOT NULL CHECK (reply_domain ~ '^[a-z0-9-]{1,63}[.]resend[.]app$'),
      requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      initial_id uuid UNIQUE,
      initial_state text NOT NULL DEFAULT 'sending' CHECK (initial_state IN ('sending','sent','unconfirmed')),
      follow_up_at timestamptz,
      follow_up_state text CHECK (follow_up_state IN ('pending','stopped','sending','sent','unconfirmed')),
      follow_up_id uuid UNIQUE,
      follow_up_recorded_at timestamptz,
      reply_id uuid UNIQUE,
      replied_at timestamptz
    )`);
    await pool.query('ALTER TABLE organization_sjn_email_pilot ADD COLUMN IF NOT EXISTS prior_result jsonb');
    await pool.query('SELECT reply_domain, initial_state, follow_up_at FROM organization_sjn_email_pilot LIMIT 0');
  } finally {
    await pool.end();
  }
}

if (require.main === module) migrate().catch(error => {
  console.error('SJN email pilot migration failed:', error.code || error.name);
  process.exitCode = 1;
});
