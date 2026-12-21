'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('native sponsor approval email, password setup and original portal preserve exact identities',async()=>{
 const db=new PGlite(),stores=[],mail=[];
 const keys=['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV','BASE_URL'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const password='disposable-handoff-password-'.repeat(3);
 Object.assign(process.env,{STAGING_QA_PASSWORD:password,SESSION_SECRET:password,RESEND_API_KEY:'re_synthetic_disabled',NODE_ENV:'production',BASE_URL:'https://native.staging.example.invalid'});
 let server;
 const query=async(sql,params)=>{const text=typeof sql==='string'?sql:sql.text,values=typeof sql==='string'?params:sql.values;const r=values?.length?await db.query(text,values):(await db.exec(text)).at(-1);return {...r,rowCount:r.affectedRows??r.rows?.length??0};};
 const client={query,release(){}},pool={connect:async()=>client};
 class LocalPool{on(){}connect(){return Promise.resolve(client);}end(){return Promise.resolve();}query(sql,params,callback){if(typeof params==='function'){callback=params;params=undefined;}const r=query(sql,params);if(callback)r.then(v=>callback(null,v),callback);return r;}}
 const PgStore=load('connect-pg-simple')(load('express-session'));
 class TrackedStore extends PgStore{constructor(options){super(options);stores.push(this);}}
 class CapturedMail{constructor(){this.emails={send:async message=>{assert.ok([].concat(message.to).every(addr=>addr==='mike@vividspots.com'||/@staging\.example\.invalid$/.test(addr)));mail.push(message);return {data:{id:'synthetic-capture-'+mail.length},error:null};}};}}
 try{
  const prepared=load('./staging/prepare').prepare(root);await load('./staging/start').bootstrap(pool,prepared);
  const f=await load('./staging/workflow-fixtures').seed(pool);
  // The selected sponsor is the SECOND of two records with the same name.
  await query('UPDATE organization_advertising_requests SET created_advertiser_id=$1 WHERE id=$2',[f.sponsorIds[1],f.request]);
  const filename=path.join(root,'.native-handoff-test.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:name==='resend'?{Resend:CapturedMail}:load(name);
  native._compile(require('./helpers/runtime-source')(prepared,root,true),filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  const cookies=r=>r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const request=async(url,cookie,body)=>{const r=await fetch(origin+url,{method:body?'POST':'GET',redirect:'manual',headers:{'x-forwarded-proto':'https',...(cookie?{cookie}:{}),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body?{body:new URLSearchParams(body)}:{})});await r.clone().arrayBuffer();return r;};
  const login=await request('/org-login','',{email:'owner-a@staging.example.invalid',password,organization_id:f.org});assert.equal(login.status,302);const owner=cookies(login);
  const approve='/org-advertising-request/'+f.request+'/approve';
  const detail=await request('/org-advertising-request/'+f.request,owner);assert.equal(detail.status,200,await detail.clone().text());
  const approvalCsrf=(await detail.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const terms={contract_start_date:'2026-12-01',contract_end_date:'2027-11-30',billing_frequency:'Annual',csrf:approvalCsrf};
  assert.equal((await request(approve,owner,{...terms,csrf:'wrong'})).status,403);assert.equal(mail.length,0);
  let r=await request(approve,owner,terms);assert.equal(r.status,302,await r.text());assert.equal(mail.length,1);
  const approved=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0];
  const contract=(await query('SELECT * FROM contracts WHERE id=$1',[approved.created_contract_id])).rows[0];
  assert.equal(contract.advertiser_id,f.sponsorIds[1],'Approval must use selected sponsor ID, never the first same-name record');
  assert.equal(contract.customer_id,approved.created_vivid_user_id);
  assert.equal((await query('SELECT customer_id FROM advertisers WHERE id=$1',[f.sponsorIds[1]])).rows[0].customer_id,approved.created_vivid_user_id);
  assert.equal((await query('SELECT customer_id FROM advertisers WHERE id=$1',[f.sponsorIds[0]])).rows[0].customer_id,null);
  const link=mail[0].html.match(/href="([^\"]+\/vivid-account-setup\/([a-f0-9]{64}))"/);assert.ok(link,'Invitation has native setup URL');
  assert.equal(new URL(link[1]).origin,'https://native.staging.example.invalid');assert.equal(approved.setup_token,crypto.createHash('sha256').update(link[2]).digest('hex'));
  assert.equal(mail[0].to,'qa@staging.example.invalid');
  assert.equal((await request(approve,owner,terms)).status,302);assert.equal(mail.length,1,'Retry cannot send a second approval invitation');
  const setupPath=new URL(link[1]).pathname;
  r=await request(setupPath);assert.equal(r.status,200);const setupHtml=await r.text();assert.match(setupHtml,/Create Your Password/);const setupCookie=cookies(r),csrf=setupHtml.match(/name="csrf" value="([^"]+)"/)[1];
  // Mail scanners may fetch an invitation; GET cannot consume it or sign in.
  assert.equal((await request('/my-setup',cookies(r))).status,302);
  assert.equal((await query('SELECT setup_token FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0].setup_token,approved.setup_token);
  assert.equal((await request(setupPath,setupCookie,{password,confirm_password:password,csrf:'bad'})).status,403);
  r=await request(setupPath,setupCookie,{password,confirm_password:password,csrf});assert.equal(r.status,302,await r.text());const sponsor=cookies(r);
  assert.equal(r.headers.get('location'),'/admin/new-location?marketplace_request_id='+f.request);
  const stored=(await query('SELECT password FROM users WHERE id=$1',[approved.created_vivid_user_id])).rows[0];assert.match(stored.password,/^scrypt\$/);assert.notEqual(stored.password,password);
  assert.equal((await request(setupPath)).status,400,'Setup token is single-use');
  assert.notEqual(sponsor,setupCookie,'Password creation rotates the session');
  r=await request(r.headers.get('location'),sponsor);assert.equal(r.status,302);const qrChoice=r.headers.get('location');assert.equal(qrChoice,`/admin/qr-setup-choice?space_id=${f.loc}&marketplace_request_id=${f.request}`);
  r=await request(qrChoice,sponsor);assert.equal(r.status,200);assert.match(await r.text(),/Synthetic placement/);
  r=await request('/my-setup',sponsor);assert.equal(r.status,200);const html=await r.text();assert.match(html,/My Setup/);assert.match(html,/Synthetic Campus A/);assert.doesNotMatch(html,/Synthetic Campus B|Synthetic restricted campus/);
  const other=cookies(await request('/login','',{email:'sponsor-a@staging.example.invalid',password}));assert.equal((await request(qrChoice,other)).status,403);
  assert.equal((await query('SELECT count(*)::int n FROM qr_codes')).rows[0].n,0,'Opening setup cannot create a QR');
  assert.equal((await query('SELECT count(*)::int n FROM campaigns')).rows[0].n,0,'Opening setup cannot create a campaign');
  assert.equal((await query('SELECT count(*)::int n FROM events')).rows[0].n,0);
  // Continue the native setup: approved placement -> QR -> initial campaign.
  const qrPath=`/admin/new-qr?space_id=${f.loc}&marketplace_request_id=${f.request}`;
  r=await request(qrPath,sponsor);assert.equal(r.status,200);const qrForm=await r.text();
  assert.match(qrForm,/Synthetic placement/);assert.match(qrForm,/Synthetic Campus A/);
  assert.match(qrForm,/name="live_date"\s+value="2026-12-01"/);
  assert.match(qrForm,/name="end_date"\s+value="2027-11-30"/);
  const qrBody={marketplace_request_id:f.request,space_id:f.loc,name:'Synthetic placement QR',description:'Native setup verification',annual_cost:'1000',live_date:'2026-12-01',end_date:'2027-11-30',annual_impressions:'0'};
  assert.equal((await request('/admin/new-qr',other,qrBody)).status,403,'Another advertiser cannot create a QR for this request');
  r=await request('/admin/new-qr',sponsor,qrBody);assert.equal(r.status,200);const qrSuccess=await r.text();assert.match(qrSuccess,/QR Code Created Successfully/);
  const qrSaved=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0];
  const qr=(await query('SELECT * FROM qr_codes WHERE id=$1',[qrSaved.created_qr_id])).rows[0];assert.ok(qr);assert.equal(qr.space_id,f.loc);assert.equal(qrSaved.created_advertiser_id,f.sponsorIds[1]);assert.equal(qrSaved.created_contract_id,contract.id);
  const campaignPath=`/admin/new-campaign?marketplace_request_id=${f.request}&qr_id=${qr.id}`;
  assert.ok(qrSuccess.includes(campaignPath),'Continue link carries the saved request and QR IDs');
  r=await request(campaignPath,sponsor);assert.equal(r.status,200);const campaignForm=await r.text();
  assert.match(campaignForm,/Synthetic Duplicate Sponsor/);assert.match(campaignForm,/https:\/\/example.invalid/);
  const campaignBody={marketplace_request_id:f.request,qr_id:qr.id,name:'Native sponsor journey campaign',advertiser:'Synthetic Duplicate Sponsor',campaign_url:'https://example.invalid/sponsor-offer',start_date:'2026-12-01',end_date:'2027-11-30',is_test:'on'};
  r=await request('/admin/new-campaign',sponsor,campaignBody);assert.equal(r.status,200);assert.match(await r.text(),/Sponsorship Setup Complete/);
  const completed=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0];
  const campaign=(await query('SELECT * FROM campaigns WHERE id=$1',[completed.created_campaign_id])).rows[0];
  assert.equal(campaign.user_id,approved.created_vivid_user_id);assert.equal(campaign.organization_id,f.org);assert.equal(campaign.organization_request_id,f.request);assert.equal(campaign.campaign_url,campaignBody.campaign_url);
  const assignment=(await query('SELECT * FROM qr_campaigns WHERE qr_id=$1 AND campaign_id=$2',[qr.id,campaign.id])).rows[0];assert.ok(assignment);assert.equal(assignment.is_active,true);
  assert.equal(completed.setup_status,'Complete');
  const activeContract=(await query('SELECT * FROM contracts WHERE id=$1',[contract.id])).rows[0];assert.equal(activeContract.qr_id,qr.id);assert.equal(activeContract.advertiser_id,f.sponsorIds[1]);assert.equal(activeContract.status,'Active');
  r=await request('/my-setup',sponsor);assert.equal(r.status,200);const savedSetup=await r.text();assert.match(savedSetup,/Synthetic placement QR/);assert.match(savedSetup,/Native sponsor journey campaign/);
  r=await request('/my-setup',other);assert.equal(r.status,200);assert.doesNotMatch(await r.text(),/Native sponsor journey campaign|Synthetic placement QR/);
  assert.equal((await query('SELECT count(*)::int n FROM events')).rows[0].n,0,'Setup does not manufacture scans or conversions');
  // A separate same-name request without a selected sponsor creates its own record.
  const second=(await query("INSERT INTO organization_advertising_requests(organization_id,location_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price) VALUES($1,$2,'Synthetic Duplicate Sponsor','Existing sponsor','sponsor-a@staging.example.invalid','Test only','https://example.invalid','Second placement',250) RETURNING id",[f.org,f.loc])).rows[0].id;
  r=await request('/org-advertising-request/'+second+'/approve',owner,terms);assert.equal(r.status,302,await r.text());assert.equal(mail.length,2);
  const existing=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[second])).rows[0];assert.equal(existing.created_vivid_user_id,f.users['sponsor-a']);assert.ok(!f.sponsorIds.includes(existing.created_advertiser_id));
  const existingLink=mail[1].html.match(/href="([^\"]+\/vivid-account-setup\/([a-f0-9]{64}))"/);assert.ok(existingLink);
  const existingPath=new URL(existingLink[1]).pathname;r=await request(existingPath);assert.equal(r.status,200);assert.match(await r.text(),/existing Vivid advertiser login/);
  assert.equal((await request('/my-setup',cookies(r))).status,302,'Fetching an existing-account invitation must not sign in');
  const continuation='/admin/new-location?marketplace_request_id='+second;
  r=await request(continuation);assert.equal(r.status,302);assert.equal(r.headers.get('location'),'/login');
  const returnCookie=cookies(r);r=await request('/login',returnCookie,{email:'sponsor-a@staging.example.invalid',password});assert.equal(r.status,302);assert.equal(r.headers.get('location'),continuation);
  r=await request(continuation,returnCookie);assert.equal(r.status,302);assert.equal((await request(r.headers.get('location'),returnCookie)).status,200);
  const wrong=(await query("INSERT INTO organization_advertising_requests(organization_id,location_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price,created_advertiser_id) VALUES($1,$2,'Synthetic Duplicate Sponsor','Conflicting sponsor','conflict@staging.example.invalid','Test only','https://example.invalid','Conflict placement',250,$3) RETURNING id",[f.org,f.loc,f.sponsorIds[1]])).rows[0].id;
  const beforeUsers=(await query('SELECT count(*)::int n FROM users')).rows[0].n;
  assert.equal((await request('/org-advertising-request/'+wrong+'/approve',owner,terms)).status,409);
  assert.equal((await query('SELECT count(*)::int n FROM users')).rows[0].n,beforeUsers,'Account conflict rolls back the newly created user');assert.equal(mail.length,2);
  // Direct submissions obey persisted read-only and per-location approval rights.
  for(const name of ['reader-a','manager-a']){
   const member=cookies(await request('/org-login','',{email:name+'@staging.example.invalid',password,organization_id:f.org}));
   const page=await request('/org-advertising-request/'+wrong,member);assert.equal(page.status,200);
   const memberCsrf=(await page.text()).match(/name="csrf" value="([^"]+)"/)[1];
   if(name==='manager-a')await query('UPDATE location_users SET can_manage_contracts=false WHERE user_id=$1',[f.users[name]]);
   assert.equal((await request('/org-advertising-request/'+wrong+'/approve',member,{...terms,csrf:memberCsrf})).status,403);
  }
  assert.equal(mail.length,2);
  // A revoked membership must fail with the already issued session and valid form token.
  await query('UPDATE organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[f.org,f.users['owner-a']]);
  assert.equal((await request('/org-advertising-request/'+wrong+'/approve',owner,terms)).status,403);
  await query("UPDATE organization_advertising_requests SET setup_token_expires_at=now()-interval '1 minute' WHERE id=$1",[second]);
  assert.equal((await request(existingPath)).status,400);
  await query("UPDATE organization_advertising_requests SET setup_token_expires_at=now()+interval '1 day' WHERE id=$1",[second]);
  await query('UPDATE organizations SET is_active=false WHERE id=$1',[f.org]);assert.equal((await request(existingPath)).status,400);
  await query('UPDATE organizations SET is_active=true WHERE id=$1',[f.org]);
  // Disabled customers cannot use a previously valid invitation.
  await query("UPDATE users SET account_status='inactive' WHERE id=$1",[existing.created_vivid_user_id]);
  assert.equal((await request(existingPath)).status,400);

  await require('./helpers/sjn-sponsor-journey')({query,request,cookies,f,password,mail});
 }finally{if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
