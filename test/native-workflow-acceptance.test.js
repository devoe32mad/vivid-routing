'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('native login and Campaign Builder wait for persisted sessions and resume existing plans',async()=>{
 const db=new PGlite(),stores=[];
 const previous=Object.fromEntries(['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV'].map(k=>[k,process.env[k]]));
 Object.assign(process.env,{STAGING_QA_PASSWORD:'disposable-native-test-password-'.repeat(3),SESSION_SECRET:'disposable-native-test-session-'.repeat(3),RESEND_API_KEY:'re_synthetic_disabled',NODE_ENV:'production'});
 let server;
 const query=async(sql,params)=>{
  const text=typeof sql==='string'?sql:sql.text,values=typeof sql==='string'?params:sql.values;
  // Reproduce a real asynchronous session-store write. Following redirect headers
  // before the final response byte can reach the next page without its session.
  if(/INSERT INTO .*user_sessions/.test(text))await new Promise(resolve=>setTimeout(resolve,75));
  const result=values?.length?await db.query(text,values):(await db.exec(text)).at(-1);
  return {...result,rowCount:result.affectedRows??result.rows?.length??0};
 };
 const client={query,release(){}},pool={connect:async()=>client};
 class LocalPool{on(){}connect(){return Promise.resolve(client);}end(){return Promise.resolve();}query(sql,params,callback){if(typeof params==='function'){callback=params;params=undefined;}const result=query(sql,params);if(callback)result.then(v=>callback(null,v),callback);return result;}}
 const PgStore=load('connect-pg-simple')(load('express-session'));
 class TrackedStore extends PgStore{constructor(options){super(options);stores.push(this);}}
 try{
  const prepared=load('./staging/prepare').prepare(root);await load('./staging/start').bootstrap(pool,prepared);
  const fixture=await load('./staging/workflow-fixtures').seed(pool);
  const filename=path.join(root,'.native-acceptance-test.cjs'),native=new Module(filename,module);
  native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:load(name);
  native._compile(prepared.source,filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  const checks=await load('./staging/verify').verify(origin,process.env.STAGING_QA_PASSWORD,fixture);
  assert.equal(checks.length,40);
  const receipts=(await query('SELECT id,status,plan_version FROM organization_outreach_proposals ORDER BY id')).rows;
  const discovery=(await query('SELECT id,advertiser_id,plan_id,version FROM organization_sponsor_candidates ORDER BY id')).rows;
  const before=(await query('SELECT id,version,sales_opportunity_id,task_id FROM organization_campaign_plans')).rows;
  assert.equal(before.length,2);
  const repeated=await load('./staging/verify').verify(origin,process.env.STAGING_QA_PASSWORD,fixture);
  assert.equal(repeated.length,40);
  assert.deepEqual((await query('SELECT id,status,plan_version FROM organization_outreach_proposals ORDER BY id')).rows,receipts);
  assert.deepEqual((await query('SELECT id,advertiser_id,plan_id,version FROM organization_sponsor_candidates ORDER BY id')).rows,discovery);
  assert.deepEqual((await query('SELECT id,version,sales_opportunity_id,task_id FROM organization_campaign_plans')).rows,before);
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  for(const store of stores)store.close();
  await db.close();
  for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
 }
});
