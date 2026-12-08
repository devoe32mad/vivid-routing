'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const recovery=require('../migration/recovery-job'),{capture}=require('../migration/preservation');
const env={VIVID_PRIVATE_RECOVERY:'logical-copy-v1',SOURCE_DATABASE_URL:'postgres://a:secret@source.invalid:5432/railway',SOURCE_EXPECTED_HOST:'source.invalid',SOURCE_EXPECTED_PORT:'5432',SOURCE_EXPECTED_DATABASE:'railway',TARGET_DATABASE_URL:'postgres://b:secret@target.invalid:5432/railway',TARGET_EXPECTED_HOST:'target.invalid',TARGET_EXPECTED_PORT:'5432',TARGET_EXPECTED_DATABASE:'railway'};
test('recovery pins both databases, requires different endpoints, and does not inherit unsafe process options',()=>{
 const c=recovery.configuration(env);
 assert.match(c.source.pool.options,/default_transaction_read_only=on/);assert.equal(c.source.env.PGSSLMODE,'require');
 assert.equal(c.source.env.SOURCE_DATABASE_URL,undefined);assert.equal(c.target.env.PGPASSWORD,'secret');
 for(const change of [{VIVID_PRIVATE_RECOVERY:''},{SOURCE_EXPECTED_HOST:'other'},{TARGET_EXPECTED_PORT:'5433'},{TARGET_EXPECTED_DATABASE:'other'},{SOURCE_DATABASE_URL:env.SOURCE_DATABASE_URL+'?host=other'},{TARGET_DATABASE_URL:env.SOURCE_DATABASE_URL,TARGET_EXPECTED_HOST:'source.invalid'}])assert.throws(()=>recovery.configuration({...env,...change}));
});
test('invalid snapshot cannot reach a connection; valid snapshot is imported before any SELECT',async()=>{
 let connected=false;await assert.rejects(capture({connect(){connected=true;}},{snapshotId:"a';DROP TABLE users;--"}),/Invalid exported snapshot/);assert.equal(connected,false);
 const calls=[];await assert.rejects(capture({connect:async()=>({release(){},query:async sql=>{calls.push(sql);if(sql.startsWith('SELECT'))throw Error('stop');return {rows:[]};}})},{snapshotId:'00000003-0000002A-1'}),/stop/);
 assert.equal(calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.equal(calls[1],"SET TRANSACTION SNAPSHOT '00000003-0000002A-1'");assert.equal(calls.at(-1),'ROLLBACK');
});
test('recovery refuses aliases to the source cluster before any restore command',async()=>{
 const configs=[],queries=[];let ended=0,executed=false;
 class Pool{constructor(c){configs.push(c);}async query(sql){queries.push(sql);return {rows:[{system_id:'42',database:'railway',version:'180006'}]};}async end(){ended++;}}
 await assert.rejects(recovery.run(env,{Pool,execute:async()=>{executed=true;}}),/preflight/);
 assert.equal(executed,false);assert.equal(ended,2);assert.equal(queries.length,2);assert.ok(queries.every(q=>q.startsWith('SELECT')));
});
test('any target table or function prevents restore, never drops existing objects',async()=>{
 for(const counts of [[1,0],[0,1]]){let i=0;await assert.rejects(recovery.assertEmpty({query:async()=>({rows:[{n:counts[i++]}]})}),/not empty/);}
 await recovery.assertEmpty({query:async()=>({rows:[{n:0}]})});
});
test('utility execution does not print stderr or preserve its sensitive contents',async()=>{
 await assert.rejects(recovery.command(process.execPath,['-e','process.stderr.write("private database record");process.exit(1)'],{PATH:process.env.PATH}),e=>!e.message.includes('private database record'));
});
