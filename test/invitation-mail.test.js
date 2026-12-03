'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {create,SCHEMA,RECIPIENT,RUN,digest}=require('../staging/invitation-mail');
const {validate,PROJECT,ENVIRONMENT,middleware}=require('../staging/invitation-guard');
const origin='https://native-test.example.chatgpt.site',token='a'.repeat(64);
const message={to:RECIPIENT,replyTo:RECIPIENT,html:`<p>Native invitation</p><a href="${origin}/vivid-account-setup/${token}">Set up</a>`};
async function fixture(t){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE organizations(id integer PRIMARY KEY,is_active boolean);
 CREATE TABLE users(id integer PRIMARY KEY,email text,role text,account_status text,password_created_at timestamptz);
 CREATE TABLE advertisers(id integer PRIMARY KEY,organization_id integer,customer_id integer);
 CREATE TABLE organization_advertising_requests(id integer PRIMARY KEY,organization_id integer,created_vivid_user_id integer,created_advertiser_id integer,email text,status text,setup_token text,setup_token_expires_at timestamptz);
 ${SCHEMA};INSERT INTO organizations VALUES(1,true);INSERT INTO users VALUES(7,'${RECIPIENT}','customer','active',NULL);INSERT INTO advertisers VALUES(3,1,7);`);
 await db.query("INSERT INTO organization_advertising_requests VALUES(42,1,7,3,$1,'Approved',$2,now()+interval '1 day')",[RECIPIENT,digest(token)]);
 const q=(sql,params)=>db.query(sql,params);
 const adapter=fetch=>create({q,fetch,apiKey:'re_test_key',from:'Vivid <notifications@vividspots.com>',origin,requestId:42,enabled:true});
 return {db,q,adapter};
}
test('only the approved native fixture invitation can leave; a duplicate returns its receipt',async t=>{
 const {q,adapter}=await fixture(t);const calls=[];
 const mail=adapter(async(url,options)=>{calls.push({url,...options});return new Response(JSON.stringify({id:'provider-receipt-123'}),{status:201});});
 for(const changed of [{to:'someone@example.com'},{to:[RECIPIENT]},{cc:'someone@example.com'},{bcc:RECIPIENT},{replyTo:'someone@example.com'},{html:message.html.replace(token,'b'.repeat(64))},{html:message.html.replace(origin,'https://vivid-routing-production.up.railway.app')},{html:message.html+'<a href="https://evil.invalid">Other</a>'}])await assert.rejects(mail.emails.send({...message,...changed}));
 assert.equal(calls.length,0);
 const [a,b]=await Promise.allSettled([mail.emails.send(message),mail.emails.send(message)]);
 assert.ok([a,b].some(r=>r.status==='fulfilled'));assert.equal(calls.length,1);
 assert.equal((await mail.emails.send(message)).data.id,'provider-receipt-123');assert.equal(calls.length,1);
 const payload=JSON.parse(calls[0].body);assert.equal(payload.to,RECIPIENT);assert.equal(payload.reply_to,RECIPIENT);assert.match(payload.subject,/PRIVATE TEST/);assert.match(payload.html,/Synthetic placement/);
 assert.equal(calls[0].url,'https://api.resend.com/emails');assert.equal(calls[0].redirect,'error');assert.equal(calls[0].headers['Idempotency-Key'],RUN);
 const row=(await q('SELECT * FROM vivid_invitation_delivery')).rows[0];assert.equal(row.state,'accepted');assert.equal(row.payload_hash.length,64);assert.ok(!JSON.stringify(row).includes(token));
});
test('an uncertain provider result is persisted and never automatically retried',async t=>{
 const {q,adapter}=await fixture(t);let calls=0;
 const mail=adapter(async()=>{calls++;throw Error('Connection closed after submission with sensitive detail');});
 await assert.rejects(mail.emails.send(message),/not confirmed/);await assert.rejects(mail.emails.send(message),/already attempted/);
 assert.equal(calls,1);assert.equal((await q('SELECT state FROM vivid_invitation_delivery')).rows[0].state,'uncertain');
});
test('a rejected provider response is preserved and does not enable retries or leak its body',async t=>{
 const {q,adapter}=await fixture(t);let calls=0;
 const mail=adapter(async()=>{calls++;return new Response('private provider detail',{status:403});});
 await assert.rejects(mail.emails.send(message),e=>!e.message.includes('private provider detail'));
 await assert.rejects(mail.emails.send(message),/already attempted/);assert.equal(calls,1);
 assert.equal((await q('SELECT state FROM vivid_invitation_delivery')).rows[0].state,'rejected');
});
test('revoked access, a wrong advertiser link and consumed or expired invitations cannot send',async t=>{
 const {q,adapter}=await fixture(t);let calls=0;const mail=adapter(async()=>{calls++;return new Response('{}');});
 for(const [alter,restore]of [
  ["UPDATE organizations SET is_active=false","UPDATE organizations SET is_active=true"],
  ["UPDATE advertisers SET customer_id=8","UPDATE advertisers SET customer_id=7"],
  ["UPDATE users SET password_created_at=now()","UPDATE users SET password_created_at=NULL"],
  ["UPDATE organization_advertising_requests SET setup_token_expires_at=now()-interval '1 day'","UPDATE organization_advertising_requests SET setup_token_expires_at=now()+interval '1 day'"]
 ]){await q(alter);await assert.rejects(mail.emails.send(message));await q(restore);}
 assert.equal(calls,0);assert.equal((await q('SELECT * FROM vivid_invitation_delivery')).rows.length,0);
});
test('invitation startup stays bound to its separate database, secrets and private origin',()=>{
 const env={VIVID_STAGING:'synthetic-invitation-only',RAILWAY_PROJECT_ID:PROJECT,RAILWAY_ENVIRONMENT_ID:ENVIRONMENT,DATABASE_URL:'postgresql://test:fake@postgres.railway.internal:5432/railway',SESSION_SECRET:'a'.repeat(64),STAGING_QA_PASSWORD:'b'.repeat(64),STAGING_ACCESS_SECRET:'c'.repeat(64),BASE_URL:origin,INVITATION_TEST_MODE:'disabled'};
 assert.equal(validate(env),origin);
 for(const changed of [{RAILWAY_PROJECT_ID:'production'},{DATABASE_URL:'postgres://test:fake@production.internal/railway'},{BASE_URL:'https://vividspots.com'},{OPENAI_API_KEY:'test'},{RESEND_API_KEY:'test'},{STAGING_ACCESS_SECRET:'short'},{INVITATION_TEST_MODE:'anything'}])assert.throws(()=>validate({...env,...changed}));
});
test('public backend requests and wrong gateway secrets cannot reach native routes',async t=>{
 const express=require('express'),app=express(),prior=process.env.STAGING_ACCESS_SECRET;process.env.STAGING_ACCESS_SECRET='c'.repeat(64);
 middleware(app);app.get('/my-setup',(req,res)=>res.send('Native setup'));app.get('/_staging/health',(req,res)=>res.send('Ready'));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(async()=>{await new Promise(resolve=>server.close(resolve));if(prior===undefined)delete process.env.STAGING_ACCESS_SECRET;else process.env.STAGING_ACCESS_SECRET=prior;});
 const url='http://127.0.0.1:'+server.address().port;
 assert.equal((await fetch(url+'/my-setup')).status,401);
 assert.equal((await fetch(url+'/my-setup',{headers:{'x-vivid-staging-auth':'d'.repeat(64)}})).status,401);
 assert.equal((await fetch(url+'/my-setup',{headers:{'x-vivid-staging-auth':'c'.repeat(64)}})).status,200);
 assert.equal((await fetch(url+'/_staging/health')).status,200);
 assert.equal((await fetch(url+'/test-email',{headers:{'x-vivid-staging-auth':'c'.repeat(64)}})).status,403);
});
