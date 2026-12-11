'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {capture,compare,TABLES}=require('../migration/preservation');
const modules=['../workflow/schema','../workflow/campaign-schema','../workflow/discovery-schema','../workflow/outreach-schema','../workflow/package-schema'].map(require);
const ADDED=['organization_workflow_settings','organization_workflow_settings_audit','organization_campaign_plans','organization_campaign_plan_activity','organization_sponsor_searches','organization_sponsor_candidates','organization_outreach_proposals','organization_campaign_outreach','organization_campaign_outreach_receipts','organization_campaign_placement_options'];

const {fixture}=require('./helpers/native-preservation');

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
      assert.equal((await query("SELECT count(*)::int n FROM vivid_staging_schema_migrations WHERE id<>'001-native-schema-gaps'")).rows[0].n,5);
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
