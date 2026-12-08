'use strict';
// One-off private logical recovery. No server, seeders, providers or scheduled jobs.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const preservation=require('./preservation'),release=require('./workflow-release');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function endpoint(env,prefix){
 let u;try{u=new URL(env[prefix+'_DATABASE_URL']);}catch{throw Error('Missing recovery database.');}
 if(!['postgres:','postgresql:'].includes(u.protocol)||u.search||u.hash||!u.username||!u.password||
  u.hostname!==env[prefix+'_EXPECTED_HOST']||(u.port||'5432')!==env[prefix+'_EXPECTED_PORT']||
  decodeURIComponent(u.pathname.slice(1))!==env[prefix+'_EXPECTED_DATABASE'])throw Error('Recovery target pin mismatch.');
 const readonly=prefix==='SOURCE';
 const options='-c statement_timeout=120000 -c lock_timeout=2000 -c timezone=UTC'+(readonly?' -c default_transaction_read_only=on':'');
 return {pool:{connectionString:u.href,max:2,connectionTimeoutMillis:10000,application_name:'vivid-private-recovery-'+prefix.toLowerCase(),options,ssl:{rejectUnauthorized:false}},
  // A clean allowlist: no inherited PG service files, URL overrides, email or provider secrets.
  env:{PATH:process.env.PATH,LANG:'C.UTF-8',PGHOST:u.hostname,PGPORT:u.port||'5432',PGDATABASE:decodeURIComponent(u.pathname.slice(1)),PGUSER:decodeURIComponent(u.username),PGPASSWORD:decodeURIComponent(u.password),PGSSLMODE:'require',PGCONNECT_TIMEOUT:'10',PGOPTIONS:options}};
}
function configuration(env){
 if(env.VIVID_PRIVATE_RECOVERY!=='logical-copy-v1')throw Error('Explicit private recovery mode required.');
 const source=endpoint(env,'SOURCE'),target=endpoint(env,'TARGET');
 if(source.env.PGHOST===target.env.PGHOST&&source.env.PGPORT===target.env.PGPORT)throw Error('Recovery requires a different database server.');
 return {source,target};
}
function command(file,args,env){
 return new Promise((resolve,reject)=>{
  const p=spawn(file,args,{env,stdio:['ignore','ignore','pipe'],shell:false});let warned=false;
  // Do not print database errors, which can include restored rows or credentials.
  p.stderr.on('data',()=>{warned=true;});
  const timer=setTimeout(()=>p.kill('SIGKILL'),240000);
  p.on('error',()=>{clearTimeout(timer);reject(Error('Recovery utility could not start.'));});
  p.on('close',code=>{clearTimeout(timer);code===0&&!warned?resolve():reject(Error('Recovery utility failed or reported a warning.'));});
 });
}
async function identity(pool){
 return (await pool.query("SELECT system_identifier::text AS system_id,current_database() AS database,current_setting('server_version_num') AS version FROM pg_control_system()")).rows[0];
}
async function assertEmpty(client){
 const r=await client.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'`);
 const f=await client.query(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'`);
 if(r.rows[0].n||f.rows[0].n)throw Error('Recovery target is not empty.');
}
async function sourceSafety(pool){
 const r=await pool.query(`SELECT
  (SELECT count(*)::int FROM pg_extension WHERE extname<>'plpgsql') AS extensions,
  (SELECT count(*)::int FROM pg_subscription) AS subscriptions,
  (SELECT count(*)::int FROM pg_foreign_server) AS foreign_servers,
  (SELECT count(*)::int FROM pg_event_trigger) AS event_triggers`);
 if(Object.values(r.rows[0]).some(n=>Number(n)!==0))throw Error('Source has objects requiring separate recovery review.');
 const plan=await release.run(pool);
 if(plan.applied.length||plan.pending.length!==release.MIGRATIONS.length)throw Error('Recovery expects the unmigrated native database.');
}
async function run(env,{Pool=require('pg').Pool,execute=command,report=()=>{}}={}){
 const config=configuration(env),source=new Pool(config.source.pool),target=new Pool(config.target.pool);
 let exportClient,guard,dir,phase='preflight';
 const progress=next=>{phase=next;report({phase});};
 try{
  const a=await identity(source),b=await identity(target);
  if(!a.system_id||a.system_id===b.system_id||!/^18\d{4}$/.test(a.version)||!/^18\d{4}$/.test(b.version))throw Error('A distinct PostgreSQL 18 target is required.');
  if(a.database!==config.source.env.PGDATABASE||b.database!==config.target.env.PGDATABASE)throw Error('Database identity mismatch.');
  guard=await target.connect();
  if(!(await guard.query('SELECT pg_try_advisory_lock(2026120802) AS locked')).rows[0]?.locked)throw Error('A recovery job already holds the target.');
  await assertEmpty(guard);await sourceSafety(source);
  exportClient=await source.connect();
  await exportClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await exportClient.query("SET LOCAL idle_in_transaction_session_timeout='10min'");
  const snapshotId=(await exportClient.query('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot;
  progress('source-checkpoint');
  const before=await preservation.capture(source,{snapshotId});
  if(!preservation.compare(before,before).complete)throw Error('Source checkpoint is incomplete.');
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'vivid-private-recovery-'));await fs.chmod(dir,0o700);
  const archive=path.join(dir,'database.dump');
  progress('logical-backup');
  await execute('pg_dump',['--format=custom','--no-owner','--no-acl','--no-subscriptions','--lock-wait-timeout=2000','--snapshot='+snapshotId,'--file='+archive],config.source.env);
  const size=(await fs.stat(archive)).size;if(!size||size>1073741824)throw Error('Archive size outside recovery bounds.');
  await exportClient.query('ROLLBACK');exportClient.release();exportClient=null;
  // Recheck just before restore; never clean, drop or overwrite an occupied target.
  await assertEmpty(guard);progress('private-restore');
  await execute('pg_restore',['--single-transaction','--exit-on-error','--no-owner','--no-acl','--no-subscriptions','--dbname='+config.target.env.PGDATABASE,archive],config.target.env);
  const restored=await preservation.capture(target),restoration=preservation.compare(before,restored);
  if(!restoration.matches)throw Error('Restored native checkpoint differs.');
  progress('copy-migration');
  const applied=await release.run(target,{mode:'apply'}),after=await preservation.capture(target);
  if(!preservation.compare(before,after).matches)throw Error('Copy migration changed protected native records.');
  const repeated=await release.run(target,{mode:'apply'});
  if(repeated.changed.length||!preservation.compare(before,await preservation.capture(target)).matches)throw Error('Repeated migration did not preserve records.');
  for(const table of release.MIGRATIONS.flatMap(m=>m.tables))if((await target.query('SELECT count(*)::text AS n FROM public.'+table)).rows[0].n!=='0')throw Error('Feature migration inserted business rows.');
  const result={format:'vivid-private-recovery-v1',passed:true,sourceReadOnly:true,distinctServer:true,
   protectedTables:preservation.TABLES.length,restoredRecordsMatch:true,migratedRecordsMatch:true,repeatNoOp:true,
   featureTablesEmpty:true,migrations:applied.changed,archiveBytes:size,
   checkpointHash:digest({tables:before.tables,financials:before.financials}),
   limitation:'Private logical recovery only; not a restore test of the December 2 volume snapshot, global roles, or application readiness.'};
  report(result);return result;
 }catch{
  // Only a controlled phase crosses the log boundary, never the original error.
  throw Error('Private recovery stopped during '+phase+'. Inspect the isolated copy before retrying.');
 }finally{
  if(exportClient){try{await exportClient.query('ROLLBACK');}catch{}exportClient.release(true);}
  if(guard)guard.release(true);
  if(dir)await fs.rm(dir,{recursive:true,force:true});
  await Promise.allSettled([source.end(),target.end()]);
 }
}
if(require.main===module){
 const deadline=setTimeout(()=>{process.stderr.write('Private recovery exceeded its time limit.\n');process.exit(1);},600000);
 run(process.env,{report:r=>process.stdout.write(JSON.stringify(r)+'\n')}).catch(e=>{process.stderr.write(e.message+'\n');process.exitCode=1;}).finally(()=>clearTimeout(deadline));
}
module.exports={configuration,run,command,assertEmpty};
