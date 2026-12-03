'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PGlite } = require('@electric-sql/pglite');
const { collectAudit } = require('../migration/read-only-audit');
const { configuration, handler } = require('../migration/audit-service');
const job = require('../migration/audit-job');

test('audit reads one PostgreSQL snapshot, preserves exact amounts and reports scope gaps without exporting personal data', async () => {
  const db = new PGlite();
  let released = false;
  try {
    await db.exec(`
      CREATE TABLE users(id int, account_status text, email text, password text, role text DEFAULT 'organization_user');
      CREATE TABLE organizations(id int);
      CREATE TABLE organization_users(organization_id int,user_id int,role text,is_active boolean);
      CREATE TABLE advertisers(id int,organization_id int,account_owner_user_id int,name text);
      CREATE TABLE advertiser_sales_opportunities(id int,organization_id int,advertiser_id int,account_owner_user_id int,sales_stage text,outcome text,estimated_value numeric);
      CREATE TABLE contracts(id int,organization_id int,status text,total_contract_value numeric);
      CREATE TABLE spaces(id int,organization_id int);
      CREATE TABLE qr_codes(id int,space_id int);
      CREATE TABLE campaigns(id int,campaign_url text);
      CREATE TABLE qr_campaigns(qr_id int,campaign_id int);
      CREATE TABLE campaign_schedules(qr_id int,campaign_id int);
      INSERT INTO organizations VALUES(1),(2);
      INSERT INTO users(id,account_status,email,password) VALUES(7,'active','private@example.invalid','DO-NOT-EXPORT'),(8,'inactive','old@example.invalid','PRIVATE-HASH');
      INSERT INTO organization_users VALUES(1,7,'owner',true),(1,8,'location_manager',false);
      INSERT INTO advertisers VALUES(1,1,7,'PRIVATE BUSINESS'),(2,2,7,'FOREIGN BUSINESS'),(3,1,8,'INACTIVE OWNER'),(4,1,null,'UNASSIGNED');
      INSERT INTO advertiser_sales_opportunities VALUES(1,1,1,7,'Proposal','Open',9007199254740993.01),(2,1,2,99,'Prospect','Open',0.02);
      INSERT INTO contracts VALUES(1,1,'active',9007199254740993.01),(2,1,'active',0.02),(3,2,'active',12.34);
      INSERT INTO spaces VALUES(44,1),(45,2);
      INSERT INTO qr_codes VALUES(10,44),(11,999);
      INSERT INTO campaigns VALUES(20,'https://private.example.invalid/offer?token=secret');
      INSERT INTO qr_campaigns VALUES(10,20),(10,999);
      INSERT INTO campaign_schedules VALUES(10,20);
    `);
    const before = await db.query('SELECT * FROM users ORDER BY id');
    const report = await collectAudit({connect:async()=>({query:(s,p)=>db.query(s,p),release:()=>{released=true;}})});
    assert.equal(report.snapshot.read_only, 'on');
    assert.equal(report.snapshot.isolation, 'repeatable read');
    assert.equal(report.counts.advertisers, '4');
    assert.equal(report.groups.contracts[0].total_contract_value_sum, '9007199254740993.03');
    assert.equal(report.relationships.opportunity_advertiser_scope, '1');
    assert.equal(report.relationships.qr_location_link, '1');
    assert.equal(report.relationships.assignment_asset_links, '1');
    assert.equal(report.relationships.schedule_asset_links, '0');
    assert.equal(report.ownerChecks.advertisers[0].unassigned, '1');
    assert.equal(report.ownerChecks.advertisers[0].needs_membership_review, '1');
    assert.equal(report.ownerChecks.advertisers[1].needs_membership_review, '1');
    assert.equal(report.ownerChecks.advertiser_sales_opportunities[0].missing_user, '1');
    assert.ok(report.missingTables.includes('organization_responsibility'));
    assert.ok(report.skippedChecks.includes('relationship:request_inventory_scope'));
    assert.doesNotMatch(JSON.stringify(report), /private@example|PRIVATE BUSINESS|DO-NOT-EXPORT|PRIVATE-HASH|token=secret/);
    assert.deepEqual((await db.query('SELECT * FROM users ORDER BY id')).rows, before.rows);
    assert.equal(released, true);
    assert.equal((await db.query("SELECT current_setting('transaction_read_only') AS value")).rows[0].value, 'off');
  } finally { await db.close(); }
});

test('ownership audit recognizes active platform admins without granting membership or ignoring disabled accounts',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE users(id int,role text,account_status text);
      CREATE TABLE organization_users(organization_id int,user_id int,is_active boolean);
      CREATE TABLE advertisers(id int,organization_id int,account_owner_user_id int);
      INSERT INTO users VALUES(1,'admin','active'),(2,'super_admin','active'),(3,'super_admin','inactive'),(4,'organization_user','active');
      INSERT INTO advertisers VALUES(1,10,1),(2,10,2),(3,10,3),(4,10,4);`);
    const result=await collectAudit({connect:async()=>({query:(s,p)=>db.query(s,p),release(){}})});
    assert.equal(result.ownerChecks.advertisers[0].needs_membership_review,'2');
    assert.equal((await db.query('SELECT count(*)::text n FROM organization_users')).rows[0].n,'0');
  }finally{await db.close();}
});

test('database rejects an attempted write during the audit and the connection is rolled back and released', async () => {
  const db = new PGlite();
  let released = false;
  try {
    await db.exec('CREATE TABLE users(id int); INSERT INTO users VALUES(1)');
    const pool = {connect:async()=>({
      query:async(sql, values)=>{
        if (sql.startsWith('SELECT table_name')) await db.query('DELETE FROM users');
        return db.query(sql,values);
      },release:()=>{released=true;}
    })};
    await assert.rejects(collectAudit(pool), e=>e.code==='25006');
    assert.equal((await db.query('SELECT count(*)::text AS count FROM users')).rows[0].count,'1');
    assert.equal(released,true);
  } finally { await db.close(); }
});

test('failed rollback destroys the connection without masking the original error', async()=>{
  const original = new Error('Inspection failed');
  let destroyed;
  await assert.rejects(collectAudit({connect:async()=>({query:async(sql)=>{
    if (sql.startsWith('BEGIN')) return {};
    if (sql==='ROLLBACK') throw new Error('Connection lost');
    throw original;
  },release:v=>{destroyed=v;}})}), e=>e===original);
  assert.equal(destroyed,true);
});

const env = () => ({VIVID_MIGRATION_AUDIT:'read-only', DATABASE_URL:'postgres://example:unused@db.example.invalid:5432/app',
  AUDIT_EXPECTED_HOST:'db.example.invalid', AUDIT_EXPECTED_PORT:'5432',
  AUDIT_ACCESS_TOKEN:'a'.repeat(64), AUDIT_EXPIRES_AT:new Date(Date.now()+3600000).toISOString()});

test('internal job refuses the wrong target before connecting and closes its pool after failure', async()=>{
  let constructed = false, ended = false;
  class Pool {
    constructor(config) { constructed = true; assert.match(config.options, /default_transaction_read_only=on/); }
    async connect() { throw new Error('Synthetic connection failure'); }
    async end() { ended = true; }
  }
  await assert.rejects(job.run({...env(),AUDIT_EXPECTED_HOST:'wrong.invalid'},Pool,()=>assert.fail('No report expected')));
  assert.equal(constructed,false);
  await assert.rejects(job.run(env(),Pool,()=>assert.fail('No report expected')),/Synthetic connection failure/);
  assert.equal(ended,true);
});

test('audit refuses a missing mode, mismatched database, weak token or expired access',()=>{
  assert.equal(configuration(env()).url.hostname,'db.example.invalid');
  for (const change of [{VIVID_MIGRATION_AUDIT:''},{AUDIT_EXPECTED_HOST:'another.invalid'},
    {AUDIT_EXPECTED_PORT:'6543'},{AUDIT_ACCESS_TOKEN:'short'},
    {AUDIT_EXPIRES_AT:'2000-01-01T00:00:00Z'}, {AUDIT_EXPIRES_AT:new Date(Date.now()+172800000).toISOString()}]) {
    assert.throws(()=>configuration({...env(),...change}));
  }
});

test('audit report requires its dedicated bearer token; public health and errors do not reveal the report',async()=>{
  const state={status:'complete',report:{counts:{contracts:'42'},private_marker:'DO_NOT_LEAK'}};
  const server=http.createServer(handler({token:'a'.repeat(64),expires:Date.now()+60000,state}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  try {
    for(const path of ['/healthz','/audit','/audit?token='+('a'.repeat(64))]){
      const r=await fetch(url+path);const body=await r.text();
      assert.equal(r.status,path==='/healthz'?200:401);
      assert.doesNotMatch(body,/DO_NOT_LEAK|contracts/);
      assert.equal(r.headers.get('cache-control'),'no-store');
    }
    const r=await fetch(url+'/audit',{headers:{authorization:'Bearer '+('a'.repeat(64))}});
    assert.equal(r.status,200);assert.deepEqual(await r.json(),state.report);
    assert.equal((await fetch(url+'/audit',{method:'POST',headers:{authorization:'Bearer '+('a'.repeat(64))}})).status,405);
    state.status='failed';
    const failure=await fetch(url+'/audit',{headers:{authorization:'Bearer '+('a'.repeat(64))}});
    assert.equal(failure.status,503);assert.doesNotMatch(await failure.text(),/DO_NOT_LEAK|contracts/);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
