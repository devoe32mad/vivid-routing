'use strict';
const path=require('node:path'),{Module,createRequire}=require('node:module');

function configuration(env){
 if(env.VIVID_NATIVE_WORKFLOW!=='production-v1'||env.NODE_ENV!=='production')throw Error('Native production workflow mode is required.');
 if(['VIVID_STAGING','STAGING_QA_PASSWORD','STAGING_ACCESS_SECRET','INVITATION_TEST_MODE'].some(k=>env[k]))throw Error('Staging configuration cannot launch the production workflow.');
 if(!env.SESSION_SECRET||env.SESSION_SECRET.length<32)throw Error('A persistent production session secret is required.');
 let base;try{base=new URL(env.BASE_URL);}catch{throw Error('Production origin is required.');}
 if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||base.pathname!=='/')throw Error('Invalid production origin.');
 const config=require('../migration/workflow-job').configuration({...env,VIVID_WORKFLOW_MIGRATION:'plan'});
 return config.pool;
}
async function start(){
 const poolConfig=configuration(process.env); // Validate the same env used by native code.
 const root=path.resolve(__dirname,'..'),prepared=require('./prepare').prepare(root);
 const {Pool}=require('pg'),checkPool=new Pool(poolConfig);
 try{
  const state=await require('../migration/workflow-release').run(checkPool);
  if(state.pending.length)throw Error('Workflow schema is not applied. Run the separate migration first.');
 }finally{await checkPool.end();}
 const load=createRequire(path.join(root,'package.json'));
 const express=load('./asset-bootstrap').wrapExpress(load('./mca-marketplace-concept').wrapExpress(load('express')));
 const filename=path.join(root,'.native-workflow-runtime.cjs'),runtime=new Module(filename,module);
 runtime.filename=filename;runtime.paths=Module._nodeModulePaths(root);
 runtime.require=name=>name==='express'?express:load(name);
 // Native listener and renewal timer are preserved. No initDb, fixture loader,
 // migration apply, seed script or sample discovery provider runs from here.
 runtime._compile(prepared.source,filename);
 console.log(JSON.stringify({format:'vivid-native-workflow-v1',sourceHash:prepared.sourceHash}));
}
if(require.main===module)start().catch(()=>{console.error('Native workflow startup refused. Check configuration and the separate migration receipt.');process.exitCode=1;});
module.exports={configuration,start};
