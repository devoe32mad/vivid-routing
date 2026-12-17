'use strict';
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(value).digest('hex');
const LEDGER='vivid_workflow_migrations';
const MIGRATIONS=Object.freeze([
 {id:'001-workflow-settings',sql:require('../workflow/schema').sql,tables:['organization_workflow_settings','organization_workflow_settings_audit']},
 {id:'002-campaign-plans',sql:require('../workflow/campaign-schema').sql,tables:['organization_campaign_plans','organization_campaign_plan_activity']},
 {id:'003-sponsor-discovery',sql:require('../workflow/discovery-schema').sql,tables:['organization_sponsor_searches','organization_sponsor_candidates','organization_outreach_proposals']}
].map(m=>({...m,checksum:hash(m.sql)})));
const FORBIDDEN=['vivid_synthetic_staging','vivid_staging_schema_migrations','pilot_workspace'];
const NATIVE_TABLES=require('./read-only-audit').TABLES;

async function signature(client,tables,{beforeSponsorResultOrder=false}={}){
 const columns=(await client.query(`SELECT table_name,column_name,ordinal_position,udt_name,is_nullable,column_default
 FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position`,[tables])).rows;
 const constraints=(await client.query(`SELECT c.relname AS table_name,k.conname,pg_get_constraintdef(k.oid) AS definition
 FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname,k.conname`,[tables])).rows;
 const indexes=(await client.query(`SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename,indexname`,[tables])).rows;
 // Reconstruct the pre-extension receipt only for the known additive column.
 // Indexes and constraints remain part of both signatures.
 const recordedColumns=beforeSponsorResultOrder?columns.filter(c=>!(c.table_name==='organization_sponsor_searches'&&c.column_name==='provider_ids')):columns;
 return hash(JSON.stringify({columns:recordedColumns,constraints,indexes}));
}
async function inspect(client){
 const tables=new Set((await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename));
 if([...tables].some(t=>FORBIDDEN.includes(t)||t.startsWith('vivid_connected_test_')))throw Error('Test database markers found; production migration refused.');
 if(NATIVE_TABLES.some(t=>!tables.has(t)))throw Error('Required native tables missing; no schema repair is permitted.');
 const receipts=tables.has(LEDGER)?(await client.query('SELECT id,checksum,schema_hash FROM '+LEDGER+' ORDER BY id')).rows:[];
 if(receipts.some(r=>!MIGRATIONS.some(m=>m.id===r.id)))throw Error('Unknown workflow migration receipt.');
 const pending=[],applied=[];let gap=false;
 for(const m of MIGRATIONS){
  const prior=receipts.find(r=>r.id===m.id),present=m.tables.filter(t=>tables.has(t));
  if(prior){
   if(gap||prior.checksum!==m.checksum||present.length!==m.tables.length||prior.schema_hash!==await signature(client,m.tables))throw Error('Workflow schema or migration receipt changed; review required.');
   applied.push(m.id);
  }else{
   gap=true;if(present.length)throw Error('Untracked workflow tables found; refusing to adopt or overwrite them.');
   pending.push(m.id);
  }
 }
 return {format:'vivid-workflow-release-v1',pending,applied};
}
async function run(pool,{mode='plan'}={}){
 if(!['plan','apply','rehearse'].includes(mode))throw Error('Unknown migration mode.');
 const client=await pool.connect();let destroy=false;
 try{
  await client.query(mode==='plan'?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
  await client.query("SET LOCAL search_path TO public, pg_catalog");
  await client.query("SET LOCAL statement_timeout='30s'; SET LOCAL lock_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='60s'");
  if(mode!=='plan'){
   const lock=(await client.query('SELECT pg_try_advisory_xact_lock(2026120801) AS locked')).rows[0];
   if(!lock?.locked)throw Error('Another workflow migration is running.');
  }
  const plan=await inspect(client);
  if(mode==='plan'){await client.query('ROLLBACK');return {...plan,mode};}
  if(plan.pending.length){
   await client.query('CREATE TABLE IF NOT EXISTS '+LEDGER+'(id text PRIMARY KEY,checksum text NOT NULL,schema_hash text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
   for(const m of MIGRATIONS.filter(m=>plan.pending.includes(m.id))){
    // A concurrent/untracked relation must fail, never be silently adopted.
    await client.query(m.sql.replaceAll('CREATE TABLE IF NOT EXISTS','CREATE TABLE'));
    await client.query('INSERT INTO '+LEDGER+'(id,checksum,schema_hash) VALUES($1,$2,$3)',[m.id,m.checksum,await signature(client,m.tables)]);
   }
  }
  const result=await inspect(client);
  await client.query(mode==='apply'?'COMMIT':'ROLLBACK');
  return {...result,mode,changed:plan.pending,committed:mode==='apply'};
 }catch(e){try{await client.query('ROLLBACK');}catch{destroy=true;}throw e;}
 finally{client.release(destroy);}
}
module.exports={MIGRATIONS,LEDGER,run,signature};
