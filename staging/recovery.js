'use strict';
const {createHash}=require('node:crypto');
const {validate}=require('./guard');
const TABLES=['users','organizations','organization_users','location_users','spaces','advertisers','organization_sales_reps','organization_responsibility','organization_responsibility_audit','contracts','events'];

async function inspect(pool) {
  const marker=(await pool.query('SELECT marker,schema_hash,recovery_canary FROM vivid_synthetic_staging WHERE id=1')).rows[0];
  if(marker?.marker!=='synthetic-only-v1')throw Error('Recovery requires the synthetic staging marker.');
  const counts={}, hash=createHash('sha256');
  // Only aggregate evidence leaves the database. Sessions are intentionally excluded.
  for(const table of TABLES) {
    const rows=(await pool.query(`SELECT to_jsonb(t) AS record FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows;
    counts[table]=rows.length;hash.update(table+'\n'+JSON.stringify(rows)+'\n');
  }
  return {canary:marker.recovery_canary,schemaHash:marker.schema_hash,counts,fixtureHash:hash.digest('hex')};
}

async function main(action) {
  validate(process.env);
  if(!['inspect','mark'].includes(action))throw Error('Use inspect or mark.');
  const {Pool}=require('pg');
  const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:1,connectionTimeoutMillis:10000});
  try {
    const before=await inspect(pool);
    if(action==='mark') {
      if(before.canary!=='baseline')throw Error('Recovery canary is already changed.');
      const changed=await pool.query("UPDATE vivid_synthetic_staging SET recovery_canary='changed-for-restore-rehearsal' WHERE id=1 AND marker='synthetic-only-v1' AND recovery_canary='baseline'");
      if(changed.rowCount!==1)throw Error('Recovery canary changed concurrently.');
    }
    console.log(JSON.stringify({format:'vivid-staging-recovery-v1',action,evidence:await inspect(pool)}));
  } finally {await pool.end();}
}
if(require.main===module)main(process.argv[2]).catch(e=>{console.error('Synthetic recovery check failed:',e.code||e.message);process.exitCode=1;});
module.exports={inspect};
