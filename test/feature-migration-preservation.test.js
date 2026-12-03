'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {capture,compare,TABLES}=require('../migration/preservation');
const modules=['../workflow/schema','../workflow/campaign-schema','../workflow/discovery-schema'].map(require);
const ADDED=['organization_workflow_settings','organization_workflow_settings_audit','organization_campaign_plans','organization_campaign_plan_activity','organization_sponsor_searches','organization_sponsor_candidates','organization_outreach_proposals'];

async function fixture(){
  const db=new PGlite();
  const query=async(sql,values)=>values?.length?db.query(sql,values):(await db.exec(sql)).at(-1);
  const client={query,release(){}},pool={connect:async()=>client};
  try{
    const native=require('../staging/prepare');const prepared=native.prepare(path.resolve(__dirname,'..'));
    await query('BEGIN');await native.initialize(client,prepared.statements);
    await query(require('../responsibility-store').SCHEMA);
    await require('../staging/schema-gaps').apply(client);
    await query('COMMIT');
    // Existing-customer fixtures are local only. Never invoke a sandbox importer
    // or the staging bootstrap/fixture seeder as part of the migration itself.
    await query(`INSERT INTO users(id,name,email,password,role,account_status) VALUES
      (101,'Existing platform owner','owner@example.invalid','PRIVATE-PASSWORD','super_admin','active'),
      (102,'Existing school user','school@example.invalid','PRIVATE-PASSWORD','organization_user','active');
      INSERT INTO organizations(id,name,organization_type) VALUES(201,'Existing organization','School'),(202,'Other organization','Nonprofit');
      INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES(201,102,'owner',true);
      INSERT INTO spaces(id,organization_id,user_id,name) VALUES(301,201,102,'Existing campus'),(302,202,101,'Other campus');
      INSERT INTO location_users(organization_id,space_id,user_id,role,is_active) VALUES(201,301,102,'manager',true);
      INSERT INTO advertisers(id,organization_id,name,account_owner_user_id) VALUES(401,201,'Duplicate business',102),(402,202,'Duplicate business',101);
      INSERT INTO organization_opportunities(id,organization_id,space_id,title,price,annual_price,pricing_unit,status) VALUES(501,201,301,'Existing placement',0,0,'Year','Available');
      INSERT INTO advertiser_sales_opportunities(id,organization_id,advertiser_id,opportunity_name,account_owner_user_id,estimated_value,sales_stage) VALUES(601,201,401,'Existing forecast',102,1234.56,'Proposal');
      INSERT INTO advertiser_sales_opportunity_locations(sales_opportunity_id,location_id) VALUES(601,301);
      INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,task_description,assigned_user_id,due_date) VALUES(201,401,601,'Existing next action',102,'2026-12-15');
      INSERT INTO contracts(id,organization_id,advertiser_id,location_id,contract_name,total_contract_value,status,owner_user_id) VALUES
      (701,201,401,301,'Large existing amount',9007199254740993.01,'active',102),
      (702,201,401,301,'Small existing amount',0.02,'active',102),
      (703,202,402,302,'Other organization amount',50.00,'active',101);
      INSERT INTO qr_codes(id,space_id,name,description,is_imported) VALUES(801,301,'Printed QR','https://example.invalid/unchanged?private=destination',true);
      INSERT INTO campaigns(id,name,campaign_url,is_test) VALUES(901,'Existing campaign','https://example.invalid/unchanged',false);
      INSERT INTO qr_campaigns(qr_id,campaign_id) VALUES(801,901);
      INSERT INTO events(qr_id,campaign_id,store_id,type,value) VALUES(801,901,301,'scan',0),(801,901,301,'conversion',25.05);
      INSERT INTO organization_sales_reps(id,organization_id,dataset,name,user_id) VALUES(1001,201,'live','Existing rep',102);
      INSERT INTO organization_responsibility(organization_id,dataset,root_kind,root_id,rep_id,next_action,updated_by) VALUES(201,'live','opportunity',501,1001,'Existing responsibility','Existing user');`);
    return {db,query,client,pool};
  }catch(e){await db.close();throw e;}
}

test('feature migration starts empty and preserves all protected native records on first apply and repeat',async()=>{
  const {db,query,client,pool}=await fixture();
  try{
    const before=await capture(pool);
    assert.deepEqual(before.missingTables,[]);assert.deepEqual(before.missingFinancials,[]);
    assert.equal(before.financials.contracts[0].amount,'9007199254740993.03');
    assert.equal(before.tables.advertisers.count,'2');
    assert.doesNotMatch(JSON.stringify(before),/PRIVATE-PASSWORD|Duplicate business|owner@example|private=destination/);
    for(let attempt=0;attempt<2;attempt++){
      await query('BEGIN');for(const m of modules)await m.apply(client);await query('COMMIT');
      assert.equal(compare(before,await capture(pool)).matches,true);
      for(const table of ADDED)assert.equal((await query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0,table+' must not seed records');
      assert.equal((await query("SELECT count(*)::int n FROM vivid_staging_schema_migrations WHERE id<>'001-native-schema-gaps'")).rows[0].n,3);
      assert.equal((await query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public' AND (tablename LIKE 'vivid_connected_test_%' OR tablename='vivid_synthetic_staging' OR tablename='pilot_workspace')")).rows[0].n,0);
    }
  }finally{await db.close();}
});

test('failed feature migration rolls schema and ledger back without changing existing records',async()=>{
  const {db,query,client,pool}=await fixture();
  try{
    const before=await capture(pool);
    await query('BEGIN');await modules[0].apply(client);await modules[1].apply(client);
    await assert.rejects(query('SELECT missing_migration_dependency FROM organizations'),e=>e.code==='42703');
    await query('ROLLBACK');
    assert.equal(compare(before,await capture(pool)).matches,true);
    assert.equal((await query('SELECT count(*)::int n FROM pg_tables WHERE schemaname=$1 AND tablename=ANY($2::text[])',['public',ADDED])).rows[0].n,0);
    assert.equal((await query('SELECT count(*)::int n FROM vivid_staging_schema_migrations')).rows[0].n,1);
    await query('BEGIN');for(const m of modules)await m.apply(client);await query('COMMIT');
    assert.equal(compare(before,await capture(pool)).matches,true);
  }finally{await db.close();}
});

test('preservation detects changed identities even when row counts and money totals match',async()=>{
  const {db,query,pool}=await fixture();
  try{
    const before=await capture(pool);
    await query('UPDATE contracts SET total_contract_value=total_contract_value+0.01 WHERE id=701');
    await query('UPDATE contracts SET total_contract_value=total_contract_value-0.01 WHERE id=702');
    await query('UPDATE advertiser_relationship_tasks SET assigned_user_id=101');
    await query("UPDATE qr_codes SET description='https://example.invalid/wrong'");
    const after=await capture(pool),result=compare(before,after);
    assert.deepEqual(before.financials.contracts,after.financials.contracts);
    assert.equal(result.matches,false);
    for(const table of ['contracts','advertiser_relationship_tasks','qr_codes'])assert.ok(result.changes.some(c=>c.table===table&&c.kind==='digest'));
    assert.equal(result.changes.some(c=>c.kind==='count'),false);
    await query('UPDATE contracts SET total_contract_value=total_contract_value+0.01 WHERE id=703');
    assert.ok(compare(before,await capture(pool)).changes.some(c=>c.table==='contracts'&&c.kind==='financials'));
  }finally{await db.close();}
});

test('partial or oversized snapshots cannot pass; the capture transaction enforces read-only access',async()=>{
  const {db,query,client,pool}=await fixture();
  try{
    const before=await capture(pool);
    const missing=structuredClone(before);delete missing.tables[TABLES[0]];
    assert.equal(compare(before,missing).complete,false);
    const rounded=structuredClone(before);rounded.financials.contracts[0].amount=9007199254740993.03;
    assert.equal(compare(before,rounded).complete,false);
    const omitted=structuredClone(before);omitted.financials.contracts=[];
    assert.equal(compare(omitted,omitted).complete,false);
    await assert.rejects(capture(pool,{maxRows:1}),/row limit exceeded/);
    assert.equal((await query("SELECT current_setting('transaction_read_only') v")).rows[0].v,'off');
    let released=false;
    await assert.rejects(capture({connect:async()=>({query:async(sql,p)=>{
      if(sql.startsWith('SELECT table_name'))await query('DELETE FROM contracts');
      return client.query(sql,p);
    },release(){released=true;}})}),e=>e.code==='25006');
    assert.equal(released,true);assert.equal(compare(before,await capture(pool)).matches,true);
  }finally{await db.close();}
});

test('preservation runner validates the database target before connecting and closes after errors',async()=>{
  const {run}=require('../migration/preservation-job');let connected=false,ended=false;
  class Pool{
    constructor(config){connected=true;assert.match(config.options,/default_transaction_read_only=on/);}
    async connect(){throw Error('Synthetic connection failure');}
    async end(){ended=true;}
  }
  const env={VIVID_MIGRATION_AUDIT:'read-only',DATABASE_URL:'postgres://unused:unused@expected.invalid:5432/app',AUDIT_EXPECTED_HOST:'expected.invalid',AUDIT_EXPECTED_PORT:'5432'};
  await assert.rejects(run({...env,AUDIT_EXPECTED_HOST:'wrong.invalid'},Pool,()=>assert.fail()),/expected target/);
  assert.equal(connected,false);
  await assert.rejects(run(env,Pool,()=>assert.fail()),/Synthetic connection failure/);
  assert.equal(ended,true);
});
