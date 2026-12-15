'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {validate,localRequest,PROJECT,ENVIRONMENT}=require('../staging/guard');
const {prepare}=require('../staging/prepare');
const {bootstrap}=require('../staging/start');
const root=path.resolve(__dirname,'..');
const config={VIVID_STAGING:'synthetic-only',RAILWAY_PROJECT_ID:PROJECT,RAILWAY_ENVIRONMENT_ID:ENVIRONMENT,
  DATABASE_URL:'postgresql://synthetic:unused@postgres.railway.internal:5432/railway',
  SESSION_SECRET:'s'.repeat(64),STAGING_QA_PASSWORD:'q'.repeat(64),BASE_URL:'http://127.0.0.1:3000',PORT:'3000'};

test('staging refuses wrong project, database, origins and provider credentials',()=>{
  assert.equal(validate(config).project,PROJECT);
  for(const patch of [
    {RAILWAY_PROJECT_ID:'production'}, {RAILWAY_ENVIRONMENT_ID:'production'},
    {DATABASE_URL:'postgresql://synthetic:unused@switchyard.proxy.rlwy.net:49454/railway'},
    {DATABASE_URL:config.DATABASE_URL+'?host=production'}, {BASE_URL:'https://vividspots.com'},
    {SESSION_SECRET:'weak'},{RESEND_API_KEY:'live-key'},{SQUARE_ACCESS_TOKEN:'live-key'}
  ])assert.throws(()=>validate({...config,...patch}));
  assert.equal(localRequest('https://api.resend.com'),false);
  assert.equal(localRequest('http://localhost.evil.invalid'),false);
  assert.equal(localRequest('http://127.0.0.1:3000/login'),true);
});

test('native schema initializes synthetic records once and preserves them on restart',async()=>{
  const before=fs.readFileSync(path.join(root,'server.js'),'utf8');
  const prepared=prepare(root);
  assert.ok(prepared.statements.length>100);
  assert.ok(prepared.applied.length>20);
  assert.equal(fs.readFileSync(path.join(root,'server.js'),'utf8'),before);
  assert.ok(!prepared.source.includes('app.listen(port,'));
  const db=new PGlite();
  const client={query:(sql,params)=>params?db.query(sql,params):db.exec(sql).then(results=>results.at(-1)),release(){}};
  const pool={connect:async()=>client};
  const oldPassword=process.env.STAGING_QA_PASSWORD;
  process.env.STAGING_QA_PASSWORD=config.STAGING_QA_PASSWORD;
  try{
    await bootstrap(pool,prepared);
    assert.equal((await db.query('SELECT count(*)::int n FROM users')).rows[0].n,6);
    assert.equal((await db.query('SELECT count(*)::int n FROM organizations')).rows[0].n,2);
    assert.equal((await db.query('SELECT count(*)::int n FROM organization_users')).rows[0].n,4);
    assert.equal((await db.query('SELECT count(*)::int n FROM organization_sales_reps')).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM contracts')).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM events')).rows[0].n,0);
    await db.query('SELECT available_from,available_until FROM organization_opportunities LIMIT 0');
    await db.query('SELECT reference,requested_channels FROM marketplace_campaign_briefs LIMIT 0');
    const passwords=(await db.query('SELECT password FROM users')).rows.map(r=>r.password);
    assert.ok(passwords.every(p=>p.startsWith('scrypt$')&&!p.includes(config.STAGING_QA_PASSWORD)));
    const baseline=await require('../staging/recovery').inspect(client);
    assert.equal(baseline.canary,'baseline');
    assert.equal(baseline.counts.location_users,2);
    await db.query("UPDATE advertisers SET next_action='Keep this saved work' WHERE id=1");
    const changed=await require('../staging/recovery').inspect(client);
    assert.notEqual(changed.fixtureHash,baseline.fixtureHash);
    // Simulate the immediately preceding deployed synthetic schema, including preserved fixture content.
    const oldStatements=prepared.statements.filter(sql=>!sql.includes('ADD COLUMN IF NOT EXISTS inventory_batch_key TEXT'));
    const oldHash=require('node:crypto').createHash('sha256').update(oldStatements.join('\n')).digest('hex');
    await db.query('ALTER TABLE organization_opportunities DROP COLUMN inventory_batch_key');
    await db.query('DROP TABLE staging_campaign_outreach_opt_out_links');
    await db.query('ALTER TABLE staging_campaign_outreach_opt_outs ALTER COLUMN actor_id SET NOT NULL');
    await db.query("DELETE FROM vivid_staging_schema_migrations WHERE id='008-native-outreach-opt-out-links'");
    await db.query('UPDATE vivid_synthetic_staging SET schema_hash=$1 WHERE id=1',[oldHash]);
    await bootstrap(pool,prepared);
    await db.query('SELECT inventory_batch_key FROM organization_opportunities LIMIT 0');
    assert.equal((await db.query('SELECT schema_hash FROM vivid_synthetic_staging WHERE id=1')).rows[0].schema_hash,prepared.schemaHash);
    assert.equal((await require('../staging/recovery').inspect(client)).fixtureHash,changed.fixtureHash);
    assert.equal((await db.query('SELECT next_action FROM advertisers WHERE id=1')).rows[0].next_action,'Keep this saved work');
    assert.equal((await db.query('SELECT count(*)::int n FROM users')).rows[0].n,6);
    assert.equal((await db.query('SELECT count(*)::int n FROM vivid_staging_schema_migrations')).rows[0].n,8);
    assert.equal((await db.query('SELECT count(*)::int n FROM staging_campaign_outreach_opt_out_links')).rows[0].n,0);
  }finally{if(oldPassword===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=oldPassword;await db.close();}
});

test('staging refuses an existing unmarked database without changing it',async()=>{
  const db=new PGlite();
  try{
    await db.query('CREATE TABLE existing_customer_data(id integer PRIMARY KEY)');
    await db.query('INSERT INTO existing_customer_data VALUES(42)');
    await assert.rejects(bootstrap({connect:async()=>({query:(...args)=>db.query(...args),release(){}})},{schemaHash:'unused',statements:[]}),/unmarked/);
    assert.deepEqual((await db.query('SELECT * FROM existing_customer_data')).rows,[{id:42}]);
    assert.equal((await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n,1);
  }finally{await db.close();}
});
