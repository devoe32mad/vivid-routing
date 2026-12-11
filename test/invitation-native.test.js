'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('private invitation continues through native setup, scoped QR routing and advertiser reports',async()=>{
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
  await query('UPDATE organization_advertising_requests SET created_advertiser_id=$1 WHERE id=$2',[process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'?null:f.sponsorIds[1],f.request]);
  const filename=path.join(root,'.native-handoff-test.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.acceptanceFixture=f;
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:name==='resend'?{Resend:CapturedMail}:load(name);
  const transport=load('./staging/invitation-mail');
  await query(transport.SCHEMA);
  await query('UPDATE organization_advertising_requests SET email=$1 WHERE id=$2',[transport.RECIPIENT,f.request]);
  native.invitationMail=transport.create({q:query,fetch:async(url,opts)=>{mail.push(JSON.parse(opts.body));return new Response(JSON.stringify({id:'native-provider-receipt'}),{status:201});},apiKey:'re_test_key',from:'Vivid <notifications@vividspots.com>',origin:process.env.BASE_URL,requestId:f.request,enabled:true});
  native._compile(load('./staging/invitation-start').compose(prepared),filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  load('./staging/invitation-start').mountReview(native.exports.app,{q:query,fixture:f,origin,password,mode:'manual'});
  load('./staging/enterprise-review').mount(native.exports.app,{q:query,fixture:f,origin,password});
  // Browsers replace an existing cookie with the last Set-Cookie for its name.
  // Sending duplicate Cookie names hides a stale-session overwrite in tests.
  const cookies=r=>[...new Map(r.headers.getSetCookie().map(c=>{const value=c.split(';')[0];return [value.slice(0,value.indexOf('=')),value];})).values()].join('; ');
  const request=async(url,cookie,body)=>{const r=await fetch(origin+url,{method:body?'POST':'GET',redirect:'manual',headers:{'x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET,'x-forwarded-proto':'https',...(cookie?{cookie}:{}),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body?{body:new URLSearchParams(body)}:{})});await r.clone().arrayBuffer();return r;};
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'){
   assert.equal((await fetch(origin+'/_staging/enterprise',{redirect:'manual'})).status,401,'review accounts are not public');
   const review=await request('/_staging/enterprise'),html=await review.text(),reviewCookie=cookies(review);
   assert.equal(review.status,200);assert.match(html,/Try the enterprise workspace/);assert.doesNotMatch(html,new RegExp(password));
   const token=html.match(/name="csrf" value="([^"]+)"/)[1];
   assert.equal((await request('/_staging/enterprise',reviewCookie,{csrf:'bad',role:'owner'})).status,403);
   assert.equal((await request('/_staging/enterprise',reviewCookie,{csrf:token,role:'platform'})).status,400);
   let currentCookie=reviewCookie,currentToken=token;
   for(const role of ['owner','manager','reader']){
    const previousCookie=currentCookie;
    const signed=await request('/_staging/enterprise',currentCookie,{csrf:currentToken,role});assert.equal(signed.status,303,await signed.clone().text());
    assert.equal(signed.headers.getSetCookie().filter(c=>/^connect\.sid=/.test(c)).length,1,'account selection must emit exactly one native session cookie');
    currentCookie=cookies(signed);
    const home=await request(signed.headers.get('location'),currentCookie);assert.equal(home.status,200);
    const content=await home.text();assert.match(content,/data-enterprise-portal="sandbox-replacement-v1"/);
    assert.equal(content.includes('href="/org-operations?'),role==='owner');
    if(role==='reader')assert.doesNotMatch(content,/\+ Add Sponsorship/);
    assert.equal((await request('/org-locations?organization_id='+f.org,currentCookie)).status,200,'session survives a second page');
    assert.equal((await request(signed.headers.get('location'),cookies(home))).status,200,'session survives refresh and rolling cookies');
    assert.equal((await request(signed.headers.get('location'),previousCookie)).status,403,'replaced chooser/account session is retired');
    const reopened=await request('/_staging/enterprise',currentCookie),reopenedHtml=await reopened.text();
    currentCookie=cookies(reopened);currentToken=reopenedHtml.match(/name="csrf" value="([^"]+)"/)[1];
   }
   assert.equal(mail.length,0,'review account selection cannot send invitations');
   assert.deepEqual(await load('./staging/enterprise-review').verifyEntry(origin),[...['owner','manager','reader'].map(role=>({role,overview:200,refresh:200,builder:200,campaigns:200})),{role:'advertiser',overview:200,insights:200,marketing:200}]);
   assert.equal(mail.length,0,'deployed readiness checks cannot send invitations');
  }
  const login=await request('/org-login','',{email:'owner-a@staging.example.invalid',password,organization_id:f.org});assert.equal(login.status,302);const owner=cookies(login);
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'){
   // The incoming inquiry starts unlinked. Create the reviewed sponsor plan
   // through the actual Campaign Builder, then connect the staff-confirmed
   // request to the same stable sponsor ID before native approval.
   const base='?organization_id='+f.org,form=await request('/org-campaign-builder/new'+base+'&inventory_id='+f.inventory+'&advertiser_id='+f.sponsorIds[1],owner);
   assert.equal(form.status,200);const html=await form.text();
   const fields=Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
   const saved=await request('/org-campaign-plans'+base,owner,{...fields,owner_user_id:f.users['owner-a'],quoted_price:'1000',estimated_total:'1000',pricing_unit:'Year',term_length:1,term_unit:'Years',recipient_email:transport.RECIPIENT,email_subject:'Synthetic sponsorship outreach',email_body:'Private synthetic test only.',due_date:'',action:'review',confirm_review:'yes',outreach_mode:'automatic',follow_up_mode:'automatic',follow_up_days:5});
   assert.equal(saved.status,303,await saved.clone().text());
   const plan=(await query('SELECT * FROM organization_campaign_plans WHERE advertiser_id=$1 AND inventory_id=$2',[f.sponsorIds[1],f.inventory])).rows[0];assert.ok(plan.sales_opportunity_id);
   const before=(await query('SELECT initial_simulated_at,follow_up_due_at,stopped_at FROM organization_campaign_outreach WHERE plan_id=$1',[plan.id])).rows[0];assert.ok(before.initial_simulated_at&&before.follow_up_due_at);assert.equal(before.stopped_at,null);
   const requestPath='/org-advertising-request/'+f.request+base,detail=await request(requestPath,owner);assert.equal(detail.status,200);
   const panel=await detail.text();assert.match(panel,/Link this inquiry to a Campaign Builder sponsor/);assert.match(panel,/Contact email matches/);
   const linkForm=panel.match(/<form method="post" action="[^"]+link-sponsor[^"]*"[^>]*>[\s\S]*?<\/form>/i);assert.ok(linkForm);
   const linkCsrf=linkForm[0].match(/name="csrf" value="([^"]+)"/)[1],linkPath='/org-advertising-request/'+f.request+'/link-sponsor'+base;
   assert.equal((await request(linkPath,owner,{csrf:linkCsrf,plan_id:plan.id})).status,400);
   assert.equal((await request(linkPath,owner,{csrf:linkCsrf,plan_id:999999,confirm_identity:'yes'})).status,404);
   const linked=await request(linkPath,owner,{csrf:linkCsrf,plan_id:plan.id,confirm_identity:'yes'});assert.equal(linked.status,303,await linked.clone().text());
   assert.equal((await query('SELECT created_advertiser_id FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0].created_advertiser_id,f.sponsorIds[1]);
   const after=(await query('SELECT stopped_at,follow_up_due_at,stop_reason FROM organization_campaign_outreach WHERE plan_id=$1',[plan.id])).rows[0];assert.ok(after.stopped_at);assert.equal(after.follow_up_due_at,null);assert.equal(after.stop_reason,'Marketplace inquiry linked');
   assert.equal((await query('SELECT sales_stage FROM advertiser_sales_opportunities WHERE id=$1',[plan.sales_opportunity_id])).rows[0].sales_stage,'Interested');
   assert.equal((await request(linkPath,owner,{csrf:linkCsrf,plan_id:plan.id,confirm_identity:'yes'})).status,303);
   assert.equal((await query("SELECT count(*)::int n FROM contract_activity WHERE sales_opportunity_id=$1 AND activity_type='Marketplace inquiry linked'",[plan.sales_opportunity_id])).rows[0].n,1);
   assert.match(await(await request(requestPath,owner)).text(),/Connected to an existing sponsor record/);
   const onboarding=await request(saved.headers.get('location'),owner);assert.equal(onboarding.status,200);assert.match(await onboarding.text(),new RegExp('/org-advertising-request/'+f.request+'\\?'));
   const sample=load('./staging/discovery-provider').create(query);
   assert.equal(await load('./workflow/routes').transaction(pool,q=>load('./workflow/outreach').runDue(q,sample.outreach,new Date(Date.now()+6*86400000))),0);
   assert.equal((await query('SELECT COUNT(*)::int n FROM organization_campaign_outreach_receipts WHERE plan_id=$1',[plan.id])).rows[0].n,1);

   assert.equal(mail.length,0,'simulated outreach and inquiry link do not send any real mail');
   assert.equal((await query('SELECT count(*)::int n FROM contracts')).rows[0].n,0,'an inquiry is not an executed contract');
  }
  let r=await request('/_staging/invitation');const page=await r.text(),reviewCookie=cookies(r);assert.match(page,/Send test invitation to Mike/);assert.equal(mail.length,0);
  const csrf=page.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await request('/_staging/invitation',reviewCookie,{csrf:'wrong'})).status,403);assert.equal(mail.length,0);
  r=await request('/_staging/invitation',reviewCookie,{csrf});assert.equal(r.status,302,await r.text());assert.equal(mail.length,1);
  assert.equal(mail[0].to,'mike@vividspots.com');assert.match(mail[0].html,/native-test.example.chatgpt.site\/vivid-account-setup\/[a-f0-9]{64}/);
  assert.equal((await query('SELECT state FROM vivid_invitation_delivery')).rows[0].state,'accepted');
  r=await request('/_staging/invitation',reviewCookie,{csrf});assert.equal(r.status,302);assert.equal(mail.length,1);
  const setupPath=new URL(mail[0].html.match(/href="([^"]+)"/)[1]).pathname;
  r=await request(setupPath);assert.equal(r.status,200);const setupHtml=await r.text();assert.match(setupHtml,/Create Your Password/);
  const approved=(await query('SELECT * FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0];assert.equal(approved.created_advertiser_id,f.sponsorIds[1]);
  assert.equal((await request('/my-setup',cookies(r))).status,302);
  const setupCookie=cookies(r),setupCsrf=setupHtml.match(/name="csrf" value="([^"]+)"/)[1];
  r=await request(setupPath,setupCookie,{password,confirm_password:password,csrf:setupCsrf});assert.equal(r.status,302);const sponsor=cookies(r);
  r=await request(r.headers.get('location'),sponsor);assert.equal(r.status,302);
  const qrBody={marketplace_request_id:f.request,space_id:f.loc,name:'Private native QR',annual_cost:'1000',live_date:'2026-12-03',end_date:'2027-12-02'};
  r=await request('/admin/new-qr',sponsor,qrBody);assert.match(await r.text(),/QR Code Created Successfully/);
  const qrId=(await query('SELECT created_qr_id FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0].created_qr_id;
  const scanPath='/r/'+qrId;
  r=await request(scanPath,sponsor);assert.equal(r.status,409);assert.match(await r.text(),/Continue campaign setup/);
  const campaignBody={marketplace_request_id:f.request,qr_id:qrId,name:'Private native campaign',advertiser:'Synthetic Duplicate Sponsor',campaign_url:'https://example.invalid/native-offer',destination_name:'Test offer',destination_type:'offer',destination_url:'https://example.invalid/native-offer',start_date:'2026-12-03',end_date:'2027-12-02'};
  r=await request('/admin/new-campaign',sponsor,campaignBody);assert.match(await r.text(),/Sponsorship Setup Complete/);
  const campaignId=(await query('SELECT created_campaign_id FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0].created_campaign_id;
  assert.equal((await request(scanPath)).status,302,'Anonymous scans require advertiser sign-in');
  assert.equal((await fetch(origin+scanPath,{redirect:'manual'})).status,401,'The backend still requires the private gateway');
  const other=cookies(await request('/login','',{email:'sponsor-a@staging.example.invalid',password}));
  assert.equal((await request(scanPath,other)).status,404);
  assert.equal((await request('/r/999999',sponsor)).status,404);
  assert.equal((await request(scanPath,sponsor,{anything:'posted'})).status,405);
  assert.equal((await fetch(origin+scanPath,{method:'HEAD',headers:{'x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET,'x-forwarded-proto':'https',cookie:sponsor}})).status,405,'HEAD must not record a scan');
  assert.equal((await request('/conversion',sponsor)).status,403);assert.equal((await request('/event',sponsor)).status,403);assert.equal((await request('/test-email',sponsor)).status,403);
  assert.equal((await query('SELECT count(*)::int n FROM events')).rows[0].n,0,'Denied and incomplete requests create no events');
  r=await request(scanPath,sponsor);assert.equal(r.status,302);assert.equal(r.headers.get('x-vivid-environment'),'synthetic-invitation-test');
  const actionUrl=r.headers.get('location');assert.match(actionUrl,/^\/destination-click\//);
  const scan=(await query("SELECT * FROM events WHERE type='scan'")).rows[0];assert.equal(scan.qr_id,qrId);assert.equal(scan.campaign_id,campaignId);
  assert.equal((await request(actionUrl.replace(/vivid_click_id=[^&]+/,'vivid_click_id=wrong'),sponsor)).status,403);
  assert.equal((await request(actionUrl,other)).status,404);
  r=await request(actionUrl,sponsor);assert.equal(r.status,302);const destination=new URL(r.headers.get('location'));assert.equal(destination.origin+destination.pathname,campaignBody.destination_url);assert.equal(destination.searchParams.get('vivid_click_id'),scan.vivid_click_id);
  const clicks=(await query("SELECT * FROM events WHERE type='destination_click'")).rows;assert.equal(clicks.length,1);assert.equal(clicks[0].vivid_click_id,scan.vivid_click_id);
  // Legacy Offer campaigns and imported QRs keep their native destinations too.
  await query('UPDATE campaign_destinations SET is_active=false WHERE campaign_id=$1',[campaignId]);
  r=await request(scanPath,sponsor);assert.equal(r.status,200);const nativePage=await r.text();assert.match(nativePage,/Private native setup test/);
  const offerPath=nativePage.match(/href="(\/click\/offer\/[^\"]+)"/)[1];r=await request(offerPath,sponsor);assert.equal(r.status,302);assert.ok(r.headers.get('location').startsWith(campaignBody.campaign_url));
  await query("UPDATE qr_codes SET is_imported=true,description='https://example.invalid/imported' WHERE id=$1",[qrId]);
  r=await request(scanPath,sponsor);assert.equal(r.status,302);assert.ok(r.headers.get('location').startsWith('https://example.invalid/imported?'));
  // Read the real native reports, including another advertiser on the same campus.
  const otherQr=(await query("INSERT INTO qr_codes(space_id,name) VALUES($1,'Other advertiser QR') RETURNING id",[f.loc])).rows[0].id;
  const otherCampaign=(await query("INSERT INTO campaigns(user_id,name,advertiser) VALUES($1,'Other advertiser campaign','Other advertiser') RETURNING id",[f.users['sponsor-a']])).rows[0].id;
  await query('INSERT INTO qr_campaigns(qr_id,campaign_id,is_active) VALUES($1,$2,true)',[otherQr,otherCampaign]);
  await query("INSERT INTO events(qr_id,campaign_id,type) VALUES($1,$2,'scan'),($1,$2,'scan')",[otherQr,otherCampaign]);
  const reportCells=(html,label)=>{
   const row=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].find(m=>m[1].includes(label));
   assert.ok(row,'Native report row missing: '+label);
   return [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m=>m[1].replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim());
  };
  const today=new Date().toISOString().slice(0,10),range=`?start_date=${today}&end_date=${today}`;
  for(const [route,label,scanIndex]of [['/reports','Private native campaign',3],['/reports-qr','Private native QR',2],['/reports-location','Synthetic Campus A',2]]){
   r=await request(route+range,sponsor);assert.equal(r.status,200);const reportHtml=await r.text();
   assert.doesNotMatch(reportHtml,/REPORT ERROR|Other advertiser QR|Other advertiser campaign/);
   const cells=reportCells(reportHtml,label);assert.equal(cells[scanIndex],'3',route+' reports the three native scans only');
   assert.ok(cells.slice(scanIndex+1).every(cell=>cell==='—'),route+' keeps paid metrics masked on Basic');
   r=await request(route+'?start_date=2000-01-01&end_date=2000-01-01',sponsor);assert.equal(r.status,200);assert.equal(reportCells(await r.text(),label)[scanIndex],'0',route+' applies the selected date range');
   r=await request(route+range,other);assert.equal(r.status,200);const otherHtml=await r.text();assert.doesNotMatch(otherHtml,/Private native QR|Private native campaign/);
   if(route==='/reports-location')assert.equal(reportCells(otherHtml,'Synthetic Campus A')[scanIndex],'2','Shared-campus report excludes the other advertiser scans');
  }
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'){
   const insights=await request('/advertiser/performance-insights?from='+today+'&to='+today,sponsor);assert.equal(insights.status,200);const insightHtml=await insights.text();assert.match(insightHtml,/Basic sponsorships · scan reporting/);assert.match(insightHtml,/Private native QR/);assert.doesNotMatch(insightHtml,/Other advertiser QR|Other advertiser campaign/);
   assert.equal((await request('/advertiser/marketing-manager',sponsor)).status,200);
   // Staff confirms the original selected sponsor was retained through setup.
   assert.equal((await query('SELECT created_advertiser_id FROM organization_advertising_requests WHERE id=$1',[f.request])).rows[0].created_advertiser_id,f.sponsorIds[1]);
  }
  await query('UPDATE organizations SET is_active=false WHERE id=$1',[f.org]);assert.equal((await request(scanPath,sponsor)).status,404);
  const counts=(await query('SELECT type,count(*)::int n FROM events WHERE qr_id=$1 GROUP BY type ORDER BY type',[qrId])).rows;
  assert.deepEqual(counts,[{type:'destination_click',n:1},{type:'offer',n:1},{type:'scan',n:3}]);assert.equal(mail.length,1,'QR testing cannot send another invitation');
 }finally{if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
