'use strict';
// Only GitHub's two disposable, synthetic PostgreSQL services; never live endpoints.
const assert=require('node:assert/strict'),{Pool}=require('pg');
const {fixture}=require('./helpers/native-preservation'),recovery=require('../migration/recovery-job');
async function main(){
 const env=process.env;
 assert.equal(env.SOURCE_EXPECTED_HOST,'source');assert.equal(env.TARGET_EXPECTED_HOST,'target');
 const config=recovery.configuration(env);
 const writer=new Pool({...config.source.pool,options:'-c timezone=UTC'});
 const client=await writer.connect();
 const adapter={query:(s,p)=>client.query(s,p),exec:async s=>{const r=await client.query(s);return Array.isArray(r)?r:[r];},close:async()=>{}};
 try{
  const f=await fixture(adapter);await f.query('DROP TABLE vivid_staging_schema_migrations');
  let concurrent=false;
  const result=await recovery.run(env,{report:r=>console.log(JSON.stringify(r)),execute:async(file,args,childEnv)=>{
   if(file==='pg_dump'){
    // A real write after checkpoint must not enter the exported dump snapshot.
    await writer.query("UPDATE users SET name='Concurrent change' WHERE id=101");concurrent=true;
   }
   return recovery.command(file,args,childEnv);
  }});
  assert.equal(result.passed,true);assert.equal(concurrent,true);
  const target=new Pool(config.target.pool);
  try{assert.equal((await target.query('SELECT name FROM users WHERE id=101')).rows[0].name,'Existing platform owner');}finally{await target.end();}
  // A successful copy becomes occupied. A second run must refuse, not overwrite it.
  await assert.rejects(recovery.run(env),/preflight/);
  console.log('PostgreSQL 18 logical restore, concurrent snapshot, migration, rerun refusal: passed');
 }finally{client.release(true);await writer.end();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
