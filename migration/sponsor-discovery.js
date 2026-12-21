'use strict';

// The first ALTER assigns false to existing organizations. After the default
// changes, every onboarding path inherits true for newly inserted organizations.
async function apply(client) {
  await client.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sponsor_discovery_enabled boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS sponsor_discovery_address text');
  await client.query('ALTER TABLE organization_sponsor_searches ADD COLUMN IF NOT EXISTS provider_ids jsonb');
  await client.query('ALTER TABLE organizations ALTER COLUMN sponsor_discovery_enabled SET DEFAULT true');
  await client.query(`UPDATE organizations SET sponsor_discovery_enabled=true
    WHERE id=23 AND slug='saint-john-neumann-high-school-23' AND NOT sponsor_discovery_enabled`);
  // The official school-directory address seeds only the initial pilot when its
  // organization address and structured campus address are both missing.
  await client.query(`UPDATE organizations o SET sponsor_discovery_address='3000 53rd St SW, Naples, FL 34116'
    WHERE o.id=23 AND o.slug='saint-john-neumann-high-school-23' AND COALESCE(trim(o.sponsor_discovery_address),'')=''
    AND EXISTS (SELECT 1 FROM spaces s WHERE s.id=44 AND s.organization_id=o.id AND COALESCE(trim(s.address),'')='')`);
}
async function applyForRelease(client) {
  const {MIGRATIONS,signature}=require('./workflow-release');
  const migration=MIGRATIONS.find(entry=>entry.id==='003-sponsor-discovery');
  const {rows:[receipt]}=await client.query('SELECT checksum,schema_hash FROM vivid_workflow_migrations WHERE id=$1 FOR UPDATE',[migration.id]);
  if(!receipt || receipt.checksum!==migration.checksum)throw Error('Sponsor discovery migration receipt mismatch.');
  await apply(client);
  await require('../workflow/sponsor-queue').install(client);
  await require('../workflow/funding-search').install(client);
  await require('../workflow/sponsor-fit').install(client);
  const journey=require('../workflow/sponsor-journey');
  await journey.install(client);
  await journey.recordAcceptedPilot(client.query.bind(client));
  const {rows:[column]}=await client.query(`SELECT udt_name,is_nullable,column_default,is_generated
    FROM information_schema.columns WHERE table_schema='public' AND table_name='organization_sponsor_searches' AND column_name='provider_ids'`);
  if(column?.udt_name!=='jsonb'||column.is_nullable!=='YES'||column.column_default!==null||column.is_generated!=='NEVER')throw Error('Unexpected sponsor result-order column shape.');
  const current=await signature(client,migration.tables);
  if(receipt.schema_hash===current)return;
  const previous=await signature(client,migration.tables,{beforeSponsorResultOrder:true});
  if(receipt.schema_hash!==previous)throw Error('Sponsor discovery schema changed outside this migration.');
  await client.query('UPDATE vivid_workflow_migrations SET schema_hash=$1 WHERE id=$2 AND schema_hash=$3',[current,migration.id,previous]);
}
async function migrate(){
  const {Pool}=require('pg');
  require('../native/start').configuration(process.env);
  const config=require('./workflow-job').configuration({...process.env,VIVID_WORKFLOW_MIGRATION:'apply'});
  const pool=new Pool(config.pool);
  try{
    const c=await pool.connect();
    try{await c.query('BEGIN');await applyForRelease(c);await c.query('COMMIT');}
    catch(e){await c.query('ROLLBACK');throw e;}
    finally{c.release();}
  } finally{await pool.end();}
}
if(require.main===module)migrate().catch(error=>{console.error('Sponsor discovery migration failed:',error.code||error.name);process.exitCode=1;});
module.exports={apply,applyForRelease,migrate};
