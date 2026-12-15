'use strict';

const {validate, blockExternalServices} = require('./guard');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');

async function bootstrap(pool, prepared) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(2026120201)');
    const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r => r.tablename);
    if (tables.length && !tables.includes('vivid_synthetic_staging')) throw Error('Refusing to initialize an unmarked database.');
    await client.query(`CREATE TABLE IF NOT EXISTS vivid_synthetic_staging (id integer PRIMARY KEY CHECK(id=1), marker text NOT NULL, schema_hash text NOT NULL, recovery_canary text NOT NULL DEFAULT 'baseline', created_at timestamptz NOT NULL DEFAULT now())`);
    const marker = (await client.query('SELECT * FROM vivid_synthetic_staging WHERE id=1')).rows[0];
    if (marker && marker.marker !== 'synthetic-only-v1') throw Error('Staging marker mismatch.');
    if (marker && marker.schema_hash !== prepared.schemaHash) {
      // Allow only the two reviewed additive inventory migrations in this synthetic database.
      const reviewed = [
        /^ALTER TABLE organization_opportunities ADD COLUMN IF NOT EXISTS advertising_type TEXT,\s*ADD COLUMN IF NOT EXISTS qr_cta TEXT,\s*ADD COLUMN IF NOT EXISTS stock_artwork_key TEXT\s*$/,
        /^ALTER TABLE organization_opportunities ADD COLUMN IF NOT EXISTS inventory_batch_key TEXT\s*$/
      ];
      const candidates = reviewed.map(pattern=>prepared.statements.filter(sql=>pattern.test(sql)));
      if (candidates.some(items=>items.length!==1)) throw Error('Unapproved staging schema version mismatch.');
      const hashWithout=items=>crypto.createHash('sha256').update(prepared.statements.filter(sql=>!items.includes(sql)).join('\n')).digest('hex');
      const transitions=[candidates[1],candidates[0],candidates.flat()];
      const additions=transitions.find(items=>hashWithout(items)===marker.schema_hash);
      if (!additions) throw Error('Unapproved staging schema version mismatch.');
      for (const addition of additions) await client.query(addition);
      await client.query('UPDATE vivid_synthetic_staging SET schema_hash=$1 WHERE id=1',[prepared.schemaHash]);
    }
    if (!marker) {
      await require('./prepare').initialize(client, prepared.statements);
      await client.query(require('../responsibility-store').SCHEMA);
      await client.query("INSERT INTO vivid_synthetic_staging(id,marker,schema_hash) VALUES(1,'synthetic-only-v1',$1)", [prepared.schemaHash]);
      const salt = crypto.randomBytes(16).toString('hex');
      const password = `scrypt$${salt}$${crypto.scryptSync(process.env.STAGING_QA_PASSWORD,salt,64).toString('hex')}`;
      const users = [
        ['platform','super_admin'], ['owner-a','organization_user'], ['owner-b','organization_user'],
        ['manager-a','organization_user'], ['reader-a','organization_user'], ['sponsor-a','customer']
      ];
      const ids = {};
      for (const [name,role] of users) ids[name] = (await client.query(
        "INSERT INTO users(name,email,password,role,account_status) VALUES($1,$2,$3,$4,'active') RETURNING id",
        ['Synthetic '+name,name+'@staging.example.invalid',password,role])).rows[0].id;
      const orgs = {};
      for (const suffix of ['a','b']) {
        const org = (await client.query("INSERT INTO organizations(name,organization_type,is_active) VALUES($1,'School',true) RETURNING id",['Synthetic School '+suffix.toUpperCase()])).rows[0].id;
        orgs[suffix] = org;
        await client.query("INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES($1,$2,'owner',true)",[org,ids['owner-'+suffix]]);
        await client.query('INSERT INTO spaces(organization_id,user_id,name,annual_impressions,placement_cost) VALUES($1,$2,$3,0,0)',[org,ids['owner-'+suffix],'Synthetic Campus '+suffix.toUpperCase()]);
        await client.query('INSERT INTO advertisers(organization_id,name,account_owner_user_id) VALUES($1,$2,$3)',[org,'Synthetic Sponsor '+suffix.toUpperCase(),ids['owner-'+suffix]]);
      }
      for (const [name,role] of [['manager-a','location_manager'],['reader-a','read_only']]) {
        await client.query('INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES($1,$2,$3,true)',[orgs.a,ids[name],role]);
      }
      const space = (await client.query('SELECT id FROM spaces WHERE organization_id=$1',[orgs.a])).rows[0].id;
      for (const name of ['manager-a','reader-a']) await client.query(
        'INSERT INTO location_users(organization_id,space_id,user_id,role,can_manage_contracts,can_manage_pricing,is_active) VALUES($1,$2,$3,$4,$5,$5,true)',
        [orgs.a,space,ids[name],name==='reader-a'?'read_only':'manager',name!=='reader-a']);
      await client.query('UPDATE users SET advertiser_customer_id=id WHERE id=$1',[ids['sponsor-a']]);
    }
    await require('./schema-gaps').apply(client);
    await require('../workflow/schema').apply(client);
    await require('../workflow/campaign-schema').apply(client);
    await require('../workflow/discovery-schema').apply(client);
    await require('../workflow/outreach-schema').apply(client);
    await require('../workflow/package-schema').apply(client);
    await require('./outreach-opt-out-schema').apply(client);
    // Native contract detail already reads this table. Create its existing
    // schema in the synthetic database without running the demo seed routine.
    await client.query(require('../sponsorship-operations').SCHEMA);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}

async function start() {
  validate(process.env); // Must precede any database connection or application import.
  blockExternalServices();
  const root = path.resolve(__dirname,'..');
  const prepared = require('./prepare').prepare(root);
  const {Pool} = require('pg');
  const pool = new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:2,connectionTimeoutMillis:10000});
  let workflowFixture;
  try { await bootstrap(pool, prepared); workflowFixture=await require('./workflow-fixtures').seed(pool); } finally { await pool.end(); }
  // Use normal CommonJS dependencies, native pg and PostgreSQL-backed sessions; no VM or test account chooser.
  const filename = path.join(root,'.synthetic-staging-runtime.cjs');
  const native = new Module(filename, module);
  native.filename = filename;
  native.paths = Module._nodeModulePaths(root);
  native._compile(prepared.source, filename);
  const {app,pool:runtimePool} = native.exports;
  let ready = false;
  app.get('/_staging/health', async (req,res) => {
    try { await runtimePool.query('SELECT 1'); res.status(ready?200:503).json({ready,environment:'synthetic-staging'}); }
    catch { res.status(503).json({ready:false}); }
  });
  const server = await new Promise(resolve => {const s=app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>resolve(s));});
  const stop = async () => { await new Promise(resolve=>server.close(resolve)); await runtimePool.end(); };
  process.once('SIGTERM',()=>stop().then(()=>process.exit(0)));
  process.once('SIGINT',()=>stop().then(()=>process.exit(0)));
  try {
    const evidence = await require('./verify').verify(process.env.BASE_URL,process.env.STAGING_QA_PASSWORD,workflowFixture);
    ready = true;
    const recovery = await require('./recovery').inspect(runtimePool);
    console.log(JSON.stringify({format:'vivid-staging-baseline-v1',ready:true,schemaHash:prepared.schemaHash,statements:prepared.statements.length,installers:prepared.applied.length,checks:evidence,recovery}));
  } catch (e) { await stop(); throw e; }
}

if (require.main === module) start().catch(e=>{console.error('Synthetic staging startup failed:',e.code||'ERROR',String(e.message).slice(0,500),String(e.stack||'').split('\n').filter(line=>/^\s+at /.test(line)).slice(0,3).join('\n'));process.exitCode=1;});
module.exports = {bootstrap,start};
