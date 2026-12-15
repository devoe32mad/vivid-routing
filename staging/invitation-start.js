'use strict';
const path=require('node:path'),Module=require('node:module');
const {RECIPIENT,RUN,SCHEMA,create}=require('./invitation-mail');

async function approveFixture({origin,password,fixture,q}){
 const prior=(await q('SELECT state FROM vivid_invitation_delivery WHERE run=$1',[RUN])).rows[0];
 if(prior)return {state:prior.state,repeated:false};
 const current=(await q('SELECT status FROM organization_advertising_requests WHERE id=$1',[fixture.request])).rows[0];
 if(current.status!=='Pending')return {state:'approval-already-completed',repeated:false};
 const headers={'x-forwarded-proto':'https','x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET};
 const login=await fetch(origin+'/org-login',{method:'POST',redirect:'manual',headers:{...headers,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'owner-a@staging.example.invalid',password,organization_id:fixture.org})});await login.arrayBuffer();
 if(login.status!==302)throw Error('Native acceptance owner login failed.');
 const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
 const route='/org-advertising-request/'+fixture.request;
 const form=await fetch(origin+route,{headers:{...headers,cookie},redirect:'manual'});
 const csrf=(await form.text()).match(/name="csrf" value="([a-f0-9]{48})"/)?.[1];
 if(form.status!==200||!csrf)throw Error('Native approval form is unavailable.');
 const approved=await fetch(origin+route+'/approve',{method:'POST',redirect:'manual',headers:{...headers,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf,contract_start_date:'2026-12-03',contract_end_date:'2027-12-02',billing_frequency:'Annual'})});await approved.arrayBuffer();
 if(approved.status!==302)throw Error('Native fixture approval failed.');
 return (await q('SELECT state,provider_id FROM vivid_invitation_delivery WHERE run=$1',[RUN])).rows[0]||{state:'no-provider-attempt'};
}
function compose(prepared){
 let source=prepared.source.replace('require("./staging/guard").middleware(app);','require("./staging/invitation-guard").middleware(app);');
 const anchor='const resend = new Resend(process.env.RESEND_API_KEY);';
 if(source.split(anchor).length!==2)throw Error('Native mail boundary changed.');
 const qrAnchor='app.get("/r/:qrId", async (req, res) => {';
 if(source.split(qrAnchor).length!==2)throw Error('Native QR boundary changed.');
 source=source.replace(qrAnchor,'require("./staging/invitation-qr").mount(app,{q,fixture:module.acceptanceFixture,activeCampaignForQr});\napp.locals.nativeAcceptanceQrGuard=true;\n'+qrAnchor);
 return source.replace(anchor,'const resend = module.invitationMail;');
}
function mountReview(app,{q,fixture,origin,password,mode}){
 const csrf=require('../workflow/native-onboarding');
 app.get('/_staging/invitation',async(req,res)=>{
  const receipt=(await q('SELECT state,provider_id,created_at FROM vivid_invitation_delivery WHERE run=$1',[RUN])).rows[0];
  const state=receipt?.state||'not-sent';
  const text={accepted:'The mail provider accepted the invitation. Check Mike’s inbox to confirm delivery.',attempting:'A send was started. Check its receipt before taking further action.',uncertain:'Delivery could not be confirmed. This test will not resend automatically.',rejected:'The mail provider rejected this test. Review the connection before another attempt.','not-sent':'Ready to test the original advertiser setup flow.'}[state]||'Review the invitation receipt.';
  const form=!receipt&&mode==='manual'?`<form method="post" action="/_staging/invitation"><input type="hidden" name="csrf" value="${csrf.csrf(req)}"><button>Send test invitation to Mike</button></form>`:'';
  res.type('html').send(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vivid native setup test</title><style>body{margin:0;background:#f5f8f6;color:#163039;font:18px/1.6 system-ui}main{max-width:760px;margin:64px auto;padding:36px;background:white;border:1px solid #d9e3df;border-radius:20px}h1{line-height:1.2}button,a{font:inherit}button{background:#176958;color:white;border:0;border-radius:10px;padding:16px 24px;cursor:pointer}a{color:#176958}small{color:#53686f}</style></head><body><main><h1>Test advertiser self-setup</h1><p>${text}</p><p>The invitation goes to <strong>mike@vividspots.com</strong> for a synthetic $1,000 placement. Its link opens native password setup and carries that placement into the original advertiser workspace.</p>${form}<p><small>No live sponsorship, payment or general outreach is created. This page does not send on opening or refresh.</small></p><p><a href="/my-setup">Open advertiser workspace</a></p></main></body></html>`);
 });
 app.post('/_staging/invitation',async(req,res)=>{
  if(mode!=='manual'||!csrf.validCsrf(req))return res.status(403).send('Reopen the test page before sending.');
  try{await approveFixture({origin,password,fixture,q});res.redirect('/_staging/invitation');}
  catch{res.status(503).send('The invitation could not be confirmed. Reopen the test page to review its receipt before trying again.');}
 });
}
async function start(){
 const origin=require('./invitation-guard').validate(process.env);
 const sendFetch=globalThis.fetch.bind(globalThis); // Retained only by the bounded test mail adapters.
 const mailPilotModule=require('./outreach-mail-pilot');
 const transport=require('./outreach-pilot-resend').create(sendFetch,process.env);
 const apollo=require('./outreach-pilot-apollo').create(sendFetch,process.env);
 require('./guard').blockExternalServices();
 const root=path.resolve(__dirname,'..'),prepared=require('./prepare').prepare(root);
 const {Pool}=require('pg'),setupPool=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:2});
 let fixture;
 try{
  await require('./start').bootstrap(setupPool,prepared);fixture=await require('./workflow-fixtures').seed(setupPool);
  await setupPool.query(SCHEMA);
  await setupPool.query(mailPilotModule.SCHEMA);
  // Only an unapproved synthetic request may be prepared; boot never resets access.
  await setupPool.query("UPDATE organization_advertising_requests SET email=$1,contact_name='Mike — native setup test',created_advertiser_id=$2 WHERE id=$3 AND status='Pending' AND email='qa@staging.example.invalid'",[RECIPIENT,fixture.sponsorIds[1],fixture.request]);
 }finally{await setupPool.end();}
 const source=compose(prepared);
 const filename=path.join(root,'.native-invitation-runtime.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
 native.acceptanceFixture=fixture;
 native.invitationMail=create({q:(...args)=>native.exports.q(...args),fetch:sendFetch,apiKey:process.env.INVITATION_RESEND_KEY,from:process.env.INVITATION_FROM,origin,requestId:fixture.request,enabled:process.env.INVITATION_TEST_MODE==='manual'});
 native._compile(source,filename);
 const {app,pool,q}=native.exports;
 const mailPilot=mailPilotModule.create({q,pool,organizationId:fixture.org,transport,apollo});
 let ready=false;
 app.get('/_staging/health',async(req,res)=>{try{await q('SELECT 1');res.status(ready?200:503).json({ready,environment:'native-invitation-test'});}catch{res.status(503).json({ready:false});}});
 mountReview(app,{q,fixture,origin:'http://127.0.0.1:'+Number(process.env.PORT||3000),password:process.env.STAGING_QA_PASSWORD,mode:process.env.INVITATION_TEST_MODE});
 mailPilot.mount(app);
 require('./enterprise-review').mount(app,{q,fixture,origin:'http://127.0.0.1:'+Number(process.env.PORT||3000),password:process.env.STAGING_QA_PASSWORD});
 const server=await new Promise(resolve=>{const s=app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>resolve(s));});
 try{
  if(require('../enterprise/portal').enabled()){
   const checks=await require('./enterprise-review').verifyEntry('http://127.0.0.1:'+Number(process.env.PORT||3000));
   console.log(JSON.stringify({format:'native-enterprise-entry-verified',checks}));
  }
  ready=true;
 }catch(error){await new Promise(resolve=>server.close(resolve));await pool.end();throw error;}
 const outreach=require('../workflow/outreach'),simulation=require('./discovery-provider').create(q).outreach;
 let processing=false;
 const runFollowUps=async()=>{if(processing||!ready)return;processing=true;try{
  await outreach.runDue(q,pool,simulation);
 }catch(error){console.error('Private follow-up simulation check failed:',error?.code||error?.name||'Error');}finally{processing=false;}};
 const timer=setInterval(runFollowUps,30000);timer.unref();
 let checkingReplies=false;
 const replyTimer=transport||apollo?setInterval(async()=>{
  if(!ready||checkingReplies)return;
  checkingReplies=true;
  try{await mailPilot.poll();}
  catch(error){console.error('Private reply test failed:',error?.code||error?.name||'Error');}
  finally{checkingReplies=false;}
 },30000):null;
 replyTimer?.unref();
 process.once('SIGTERM',()=>{clearInterval(timer);clearInterval(replyTimer);server.close(()=>pool.end().then(()=>process.exit(0)));});
 console.log(JSON.stringify({format:'native-invitation-test-ready',request:fixture.request,mode:process.env.INVITATION_TEST_MODE,synthetic:true}));
}
if(require.main===module)start().catch(error=>{console.error('Private invitation startup failed:',error?.name||'Error',error?.code||'',String(error?.stack||'').split('\n').filter(line=>/^\s+at /.test(line)).slice(0,5).join('\n'));process.exitCode=1;});
module.exports={start,approveFixture,compose,mountReview};
