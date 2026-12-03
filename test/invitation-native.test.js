'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('private review sends through native approval and the bounded adapter only after a valid POST',async()=>{
 const db=new PGlite(),stores=[],mail=[];
 const keys=['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV','BASE_URL','STAGING_ACCESS_SECRET'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const password='disposable-handoff-password-'.repeat(3);
 Object.assign(process.env,{STAGING_QA_PASSWORD:password,SESSION_SECRET:password,RESEND_API_KEY:'re_synthetic_disabled',NODE_ENV:'production',BASE_URL:'https://native-test.example.chatgpt.site',STAGING_ACCESS_SECRET:'c'.repeat(64)});
 let server;
 const query=async(sql,params)=>{const text=typeof sql==='string'?sql:sql.text,values=typeof sql==='string'?params:sql.values;const r=values?.length?await db.query(text,values):(await db.exec(text)).at(-1);return {...r,rowCount:r.affectedRows??r.rows?.length??0};};
 const client={query,release(){}},pool={connect:async()=>client};
 class LocalPool{on(){}connect(){return Promise.resolve(client);}end(){return Promise.resolve();}query(sql,params,callback){if(typeof params==='function'){callback=params;params=undefined;}const r=query(sql,params);if(callback)r.then(v=>callback(null,v),callback);return r;}}
 const PgStore=load('connect-pg-simple')(load('express-session'));
 class TrackedStore extends PgStore{constructor(options){super(options);stores.push(this);}}
 class CapturedMail{constructor(){this.emails={send:async message=>{assert.match(String(message.to),/@staging\.example\.invalid$/);mail.push(message);return {data:{id:'synthetic-capture-'+mail.length},error:null};}};}}
 try{
  const prepared=load('./staging/prepare').prepare(root);await load('./staging/start').bootstrap(pool,prepared);
  const f=await load('./staging/workflow-fixtures').seed(pool);
  // The selected sponsor is the SECOND of two records with the same name.
  await query('UPDATE organization_advertising_requests SET created_advertiser_id=$1 WHERE id=$2',[f.sponsorIds[1],f.request]);
  const filename=path.join(root,'.native-handoff-test.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:name==='resend'?{Resend:CapturedMail}:load(name);
  const transport=load('./staging/invitation-mail');
  await query(transport.SCHEMA);
  await query('UPDATE organization_advertising_requests SET email=$1 WHERE id=$2',[transport.RECIPIENT,f.request]);
  native.invitationMail=transport.create({q:query,fetch:async(url,opts)=>{mail.push(JSON.parse(opts.body));return new Response(JSON.stringify({id:'native-provider-receipt'}),{status:201});},apiKey:'re_test_key',from:'Vivid <notifications@vividspots.com>',origin:process.env.BASE_URL,requestId:f.request,enabled:true});
  native._compile(load('./staging/invitation-start').compose(prepared),filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  load('./staging/invitation-start').mountReview(native.exports.app,{q:query,fixture:f,origin,password,mode:'manual'});
  const cookies=r=>r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const request=async(url,cookie,body)=>{const r=await fetch(origin+url,{method:body?'POST':'GET',redirect:'manual',headers:{'x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET,'x-forwarded-proto':'https',...(cookie?{cookie}:{}),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body?{body:new URLSearchParams(body)}:{})});await r.clone().arrayBuffer();return r;};
  const login=await request('/org-login','',{email:'owner-a@staging.example.invalid',password,organization_id:f.org});assert.equal(login.status,302);const owner=cookies(login);
  let r=await request('/_staging/invitation');const page=await r.text(),reviewCookie=cookies(r);assert.match(page,/Send test invitation to Mike/);assert.equal(mail.length,0);
  const csrf=page.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await request('/_staging/invitation',reviewCookie,{csrf:'wrong'})).status,403);assert.equal(mail.length,0);
  r=await request('/_staging/invitation',reviewCookie,{csrf});assert.equal(r.status,302,await r.text());assert.equal(mail.length,1);
  assert.equal(mail[0].to,'mike@vividspots.com');assert.match(mail[0].html,/native-test.example.chatgpt.site\/vivid-account-setup\/[a-f0-9]{64}/);
  assert.equal((await query('SELECT state FROM vivid_invitation_delivery')).rows[0].state,'accepted');
  r=await request('/_staging/invitation',reviewCookie,{csrf});assert.equal(r.status,302);assert.equal(mail.length,1);
  const setupPath=new URL(mail[0].html.match(/href="([^"]+)"/)[1]).pathname;
  r=await request(setupPath);assert.equal(r.status,200);assert.match(await r.text(),/Create Your Password/);
  const approved=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0];assert.equal(approved.created_advertiser_id,f.sponsorIds[1]);
  assert.equal((await request('/my-setup',cookies(r))).status,302);
 }finally{if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
