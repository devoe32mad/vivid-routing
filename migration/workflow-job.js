'use strict';
function configuration(env){
 const mode=env.VIVID_WORKFLOW_MIGRATION||'plan';
 if(!['plan','apply','rehearse'].includes(mode))throw Error('Unknown migration mode.');
 let url;try{url=new URL(env.DATABASE_URL);}catch{throw Error('Missing database configuration.');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!env.WORKFLOW_EXPECTED_HOST||!env.WORKFLOW_EXPECTED_PORT||!env.WORKFLOW_EXPECTED_DATABASE||url.hostname!==env.WORKFLOW_EXPECTED_HOST||(url.port||'5432')!==env.WORKFLOW_EXPECTED_PORT||decodeURIComponent(url.pathname.slice(1))!==env.WORKFLOW_EXPECTED_DATABASE)throw Error('Database does not match the pinned target.');
 if(url.search)throw Error('Database URL options must be configured explicitly.');
 return {mode,pool:{connectionString:env.DATABASE_URL,max:1,connectionTimeoutMillis:10000,application_name:'vivid-workflow-migration',options:'-c statement_timeout=30000 -c lock_timeout=2000'+(mode==='plan'?' -c default_transaction_read_only=on':''),ssl:{rejectUnauthorized:false}}};
}
async function run(env,Pool,report){
 const config=configuration(env),pool=new Pool(config.pool);
 try{await report(await require('./workflow-release').run(pool,{mode:config.mode}));}finally{await pool.end();}
}
if(require.main===module){
 const deadline=setTimeout(()=>{process.stderr.write('Workflow migration timed out.\n');process.exit(1);},180000);
 run(process.env,require('pg').Pool,r=>process.stdout.write(JSON.stringify(r)+'\n')).catch(()=>{process.stderr.write('Workflow migration did not complete. Inspect the target and migration state before retrying.\n');process.exitCode=1;}).finally(()=>clearTimeout(deadline));
}
module.exports={configuration,run};
