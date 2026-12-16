'use strict';
const crypto=require('node:crypto');
const PROJECT='f700ff69-e1cc-4a55-a234-afb06b2e65a7';
const ENVIRONMENT='b081ab8b-9e62-4a12-b721-856b836690a4';
function validate(env){
 if(env.VIVID_STAGING!=='synthetic-invitation-only'||env.RAILWAY_PROJECT_ID!==PROJECT||env.RAILWAY_ENVIRONMENT_ID!==ENVIRONMENT)throw Error('Private invitation environment guard failed.');
 const db=new URL(env.DATABASE_URL);
 if(!['postgres:','postgresql:'].includes(db.protocol)||db.hostname!=='postgres.railway.internal'||(db.port||'5432')!=='5432'||db.pathname!=='/railway'||db.search)throw Error('Only the isolated private-review Postgres is permitted.');
 for(const key of ['SESSION_SECRET','STAGING_QA_PASSWORD','STAGING_ACCESS_SECRET'])if(!/^[a-f0-9]{64}$/.test(env[key]||''))throw Error('Separate acceptance-test secrets are required.');
 const origin=new URL(env.BASE_URL);
 if(origin.protocol!=='https:'||!origin.hostname.endsWith('.chatgpt.site')||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('An owner-private test site is required.');
 if(Object.keys(env).some(k=>/^(RESEND|SMTP|SENDGRID|STRIPE|SQUARE|APOLLO|OPENAI|GOOGLE|META)_/.test(k)&&env[k]))throw Error('General provider credentials are not permitted here.');
 if(!['disabled','manual'].includes(env.INVITATION_TEST_MODE))throw Error('Explicit invitation-test mode is required.');
 return origin.origin;
}
function middleware(app){
 app.use((req,res,next)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Robots-Tag','noindex, nofollow');
  if(req.path==='/_staging/health'&&req.method==='GET')return next();
  const relay=require('./sjn-reply-check');
  if(req.path===relay.path&&req.method==='POST'&&relay.authorized(req))return next();
  const supplied=req.get('x-vivid-staging-auth')||'',expected=process.env.STAGING_ACCESS_SECRET||'';
  if(!/^[a-f0-9]{64}$/.test(supplied)||!/^[a-f0-9]{64}$/.test(expected)||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return res.status(401).send('Private Vivid acceptance test.');
  const send=res.send;
  res.send=function(body){if(typeof body==='string')body=body.replace(/(<body[^>]*>)/i,'$1<div role="status" style="padding:12px;background:#fff2cc;text-align:center">Private native setup test · Synthetic records · Invitations to Mike only · No payments</div>');return send.call(this,body);};
  next();
 });
 // Keep the native staging operation restrictions, without its obsolete banner.
 app.use((req,res,next)=>{
  // A second guard, mounted after native sessions, permits only this fixture's QR.
  if(require('./invitation-qr').candidatePath(req.path))return app.locals.nativeAcceptanceQrGuard?next():res.status(403).send('This operation is disabled in private staging.');
  return /^\/(?:init-db|test-email|conversion|event|r\/|q\/|track|api\/|internal\/|admin\/(?:repair|diagnos|merge|marketing|square|google|meta|linkedin|tiktok|reddit|pinterest))/.test(req.path)?res.status(403).send('This operation is disabled in private staging.'):next();
 });
}
module.exports={validate,middleware,PROJECT,ENVIRONMENT};
