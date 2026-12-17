'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{parse}=require('acorn');
const {fixture}=require('./helpers/native-preservation');
const {capture,compare}=require('../migration/preservation');
const release=require('../migration/workflow-release');
const root=path.resolve(__dirname,'..');
async function nativeFixture(){const f=await fixture();await f.query('DROP TABLE vivid_staging_schema_migrations');return f;}

test('production plan is read-only; rehearsal rolls back; apply and repeat preserve native records',async()=>{
 const f=await nativeFixture();
 try{
  const before=await capture(f.pool);
  const plan=await release.run(f.pool);assert.equal(plan.pending.length,3);
  assert.equal((await f.query("SELECT to_regclass('vivid_workflow_migrations') ledger")).rows[0].ledger,null);
  const rehearsal=await release.run(f.pool,{mode:'rehearse'});assert.equal(rehearsal.committed,false);assert.equal(rehearsal.applied.length,3);
  assert.equal((await f.query("SELECT to_regclass('vivid_workflow_migrations') ledger")).rows[0].ledger,null);
  for(let i=0;i<2;i++){
   const result=await release.run(f.pool,{mode:'apply'});assert.equal(result.changed.length,i===0?3:0);
   assert.equal(compare(before,await capture(f.pool)).matches,true);
   for(const table of release.MIGRATIONS.flatMap(m=>m.tables))assert.equal((await f.query('SELECT count(*)::int n FROM '+table)).rows[0].n,0);
  }
  assert.deepEqual((await release.run(f.pool)).pending,[]);
  assert.equal((await f.query('SELECT count(*)::int n FROM vivid_workflow_migrations')).rows[0].n,3);
 }finally{await f.db.close();}
});

test('a mid-migration database error rolls back all new objects and allows a clean retry',async()=>{
 const f=await nativeFixture();
 try{
  const before=await capture(f.pool);
  const pool={connect:async()=>({release(){},query(sql,p){if(sql.startsWith('CREATE TABLE organization_campaign_plans'))return f.query('SELECT missing_migration_column FROM organizations');return f.query(sql,p);}})};
  await assert.rejects(release.run(pool,{mode:'apply'}),e=>e.code==='42703');
  assert.equal((await f.query("SELECT to_regclass('organization_workflow_settings') t")).rows[0].t,null);
  assert.equal((await f.query("SELECT to_regclass('vivid_workflow_migrations') t")).rows[0].t,null);
  assert.equal(compare(before,await capture(f.pool)).matches,true);
  await release.run(f.pool,{mode:'apply'});
  assert.equal(compare(before,await capture(f.pool)).matches,true);
 }finally{await f.db.close();}
});

test('test markers, untracked tables, missing native tables and schema drift stop migration',async()=>{
 const f=await nativeFixture();
 try{
  await f.query('CREATE TABLE vivid_synthetic_staging(id int)');
  await assert.rejects(release.run(f.pool),/Test database/);await f.query('DROP TABLE vivid_synthetic_staging');
  await f.query('CREATE TABLE organization_workflow_settings(id int)');
  await assert.rejects(release.run(f.pool,{mode:'apply'}),/Untracked/);await f.query('DROP TABLE organization_workflow_settings');
  await f.query('CREATE VIEW organization_workflow_settings AS SELECT 1 AS id');
  await assert.rejects(release.run(f.pool,{mode:'apply'}),e=>e.code==='42P07');await f.query('DROP VIEW organization_workflow_settings');
  await f.query('ALTER TABLE organization_program_users RENAME TO missing_native_table');
  await assert.rejects(release.run(f.pool),/Required native/);await f.query('ALTER TABLE missing_native_table RENAME TO organization_program_users');
  await release.run(f.pool,{mode:'apply'});
  await f.query("UPDATE vivid_workflow_migrations SET checksum='drift' WHERE id=$1",[release.MIGRATIONS[0].id]);
  await assert.rejects(release.run(f.pool),/changed/);
  await f.query('UPDATE vivid_workflow_migrations SET checksum=$1 WHERE id=$2',[release.MIGRATIONS[0].checksum,release.MIGRATIONS[0].id]);
  await f.query('ALTER TABLE organization_campaign_plans DROP CONSTRAINT organization_campaign_plans_quoted_price_check');
  await assert.rejects(release.run(f.pool),/changed/);
 }finally{await f.db.close();}
});

test('runner pins host, port and database and production startup refuses test configuration',async()=>{
 const env={DATABASE_URL:'postgres://unused:unused@expected.invalid:5432/app',WORKFLOW_EXPECTED_HOST:'expected.invalid',WORKFLOW_EXPECTED_PORT:'5432',WORKFLOW_EXPECTED_DATABASE:'app'};
 const {configuration,run}=require('../migration/workflow-job');
 assert.equal(configuration(env).mode,'plan');assert.match(configuration(env).pool.options,/read_only=on/);
 for(const change of [{WORKFLOW_EXPECTED_HOST:'wrong.invalid'},{WORKFLOW_EXPECTED_PORT:'5433'},{WORKFLOW_EXPECTED_DATABASE:'other'},{DATABASE_URL:env.DATABASE_URL+'?host=wrong.invalid'},{VIVID_WORKFLOW_MIGRATION:'repair'}])assert.throws(()=>configuration({...env,...change}));
 let connected=false,ended=false;
 class Pool{constructor(){connected=true;}connect(){throw Error('Synthetic connection failure');}async end(){ended=true;}}
 await assert.rejects(run({...env,WORKFLOW_EXPECTED_DATABASE:'wrong'},Pool,()=>{}));assert.equal(connected,false);
 await assert.rejects(run(env,Pool,()=>{}));assert.equal(ended,true);
 const startup=require('../native/start').configuration;
 const ready={...env,VIVID_NATIVE_WORKFLOW:'production-v1',NODE_ENV:'production',BASE_URL:'https://example.invalid',SESSION_SECRET:'local-only-check-'.repeat(4)};
 startup(ready);
 for(const key of ['VIVID_STAGING','STAGING_QA_PASSWORD','STAGING_ACCESS_SECRET','INVITATION_TEST_MODE'])assert.throws(()=>startup({...ready,[key]:'test'}),/Staging/);
 assert.throws(()=>startup({...ready,SESSION_SECRET:''}),/session secret/);
});

test('production composition retains native routes and renewal lifecycle without running startup data jobs',()=>{
 const before=fs.readFileSync(path.join(root,'server.js'),'utf8'),{prepare,INSTALLERS}=require('../native/prepare');
 const prepared=prepare(root),again=prepare(root);
 assert.equal(prepared.sourceHash,again.sourceHash);assert.equal(fs.readFileSync(path.join(root,'server.js'),'utf8'),before);
 assert.doesNotMatch(prepared.source,/require\(["']\.\/staging\//);
 assert.match(prepared.source,/workflow\/routes"\).mount\(app,\{q,pool\}\)/);
 assert.equal(INSTALLERS.some(n=>/^(seed-|polish-|diagnose-)|install-ccps-marketplace-opportunities/.test(String(n))),false);
 const listener=source=>{const ast=parse(source,{ecmaVersion:'latest'});const n=ast.body.find(n=>n.type==='ExpressionStatement'&&n.expression.type==='CallExpression'&&n.expression.callee.type==='MemberExpression'&&n.expression.callee.object.name==='app'&&n.expression.callee.property.name==='listen');return source.slice(n.start,n.end);};
 assert.equal(listener(prepared.source),listener(before),'native renewal startup and hourly callback must remain exact');
 for(const route of ['/my-setup','/org-revenue-pipeline','/vivid-account-setup/:token','/reports'])assert.ok(prepared.source.includes('"'+route+'"'),route);
 assert.match(prepared.source,/PIPELINE_CONTRACT_METRICS_V1/);
 assert.match(prepared.source,/responsibility-routes/);
 assert.match(prepared.source,/demo-session-isolation/);
 assert.equal(typeof require('../asset-bootstrap').wrapExpress,'function');
 assert.equal(typeof require('../mca-marketplace-concept').wrapExpress,'function');
});

test('upgrade an existing sponsor result-order column only when the original receipt matches',async()=>{
 const f=await nativeFixture();
 try{
  await release.run(f.pool,{mode:'apply'});
  const client={query:f.query};
  const discovery=require('../migration/sponsor-discovery');
  await discovery.apply(client); // Reproduce the interrupted upgrade on a disposable database.
  await assert.rejects(release.run(f.pool),/schema or migration receipt changed/);
  await discovery.applyForRelease(client);
  assert.deepEqual((await release.run(f.pool)).pending,[]);
  await discovery.applyForRelease(client);
  await f.query('ALTER TABLE organization_sponsor_searches ADD COLUMN unexpected text');
  await assert.rejects(discovery.applyForRelease(client),/outside this migration/);
 }finally{await f.db.close();}
});
