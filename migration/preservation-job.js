'use strict';
// Same pinned-target, database-enforced read-only configuration as the audit.
// This job never loads server.js, a seeder, or a schema migration.
const {configuration}=require('./audit-job');
const {capture}=require('./preservation');
async function run(env,Pool,writeReport){
  const config=configuration(env);
  const pool=new Pool({...config,application_name:'vivid-migration-preservation'});
  try{await writeReport(await capture(pool));}finally{await pool.end();}
}
if(require.main===module){
  const deadline=setTimeout(()=>{process.stderr.write('Preservation checkpoint exceeded its time limit.\n');process.exit(1);},300000);
  run(process.env,require('pg').Pool,report=>process.stdout.write(JSON.stringify(report)+'\n'))
    .catch(()=>{process.stderr.write('Preservation checkpoint failed; no migration was applied.\n');process.exitCode=1;})
    .finally(()=>clearTimeout(deadline));
}
module.exports={run};
