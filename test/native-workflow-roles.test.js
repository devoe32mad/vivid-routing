'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('native workflow keeps organization roles, plan ownership and linked reports scoped',async t=>{
 const db=new PGlite(),stores=[];
 const keys=['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const password='disposable-native-role-check-'.repeat(3);
 Object.assign(process.env,{STAGING_QA_PASSWORD:password,SESSION_SECRET:password,RESEND_API_KEY:'re_synthetic_disabled',NODE_ENV:'production'});
 const q=async(sql,params)=>{const text=typeof sql==='string'?sql:sql.text,values=typeof sql==='string'?params:sql.values;const r=values?.length?await db.query(text,values):(await db.exec(text)).at(-1);return {...r,rowCount:r.affectedRows??r.rows?.length??0};};
 const client={query:q,release(){}},pool={connect:async()=>client};
 class LocalPool{on(){}connect(){return Promise.resolve(client);}end(){return Promise.resolve();}query(sql,params,callback){if(typeof params==='function'){callback=params;params=undefined;}const r=q(sql,params);if(callback)r.then(v=>callback(null,v),callback);return r;}}
 const PgStore=load('connect-pg-simple')(load('express-session'));
 class TrackedStore extends PgStore{constructor(options){super(options);stores.push(this);}}
 let server;
 try{
  const prepared=load('./staging/prepare').prepare(root);await load('./staging/start').bootstrap(pool,prepared);
  const f=await load('./staging/workflow-fixtures').seed(pool);
  for(const [name,role]of [['platform-admin','admin'],['org-admin','organization_admin'],['district-admin','district_admin']]){
   const uid=(await q("INSERT INTO users(name,email,password,role,account_status) SELECT $1,$2,password,$3,'active' FROM users WHERE id=$4 RETURNING id",['Synthetic '+name,name+'@staging.example.invalid',role==='admin'?'admin':'organization_user',f.users['owner-a']])).rows[0].id;
   f.users[name]=uid;
   if(role!=='admin')await q('INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES($1,$2,$3,true)',[f.org,uid,role]);
  }
  await q("INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES($1,$2,'read_only',true)",[f.foreignOrg,f.users['manager-a']]);
  await q("INSERT INTO location_users(organization_id,space_id,user_id,role,is_active,can_manage_contracts,can_manage_pricing) VALUES($1,$2,$3,'read_only',true,false,false)",[f.foreignOrg,f.foreignLoc,f.users['manager-a']]);
  const existingInventory=(await q("INSERT INTO organization_opportunities(organization_id,space_id,title,price,status,is_active) VALUES($1,$2,'Existing contracted placement',2500,'Sold',true) RETURNING id",[f.org,f.loc])).rows[0].id;
  await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,opportunity_id,contract_name,total_contract_value,status,start_date,end_date) VALUES($1,$2,$3,$4,'Existing synthetic contract',2500,'Active','2026-12-01','2027-11-30')",[f.org,f.sponsorIds[0],f.loc,existingInventory]);
  const filename=path.join(root,'.native-workflow-roles.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:name==='resend'?{Resend:class {constructor(){this.emails={send:async()=>({data:{id:'synthetic-inventory-notice'}})};}}}:load(name);
  native._compile(require('./helpers/runtime-source')(prepared,root),filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  const request=async(route,cookie,body)=>{const r=await fetch(origin+route,{signal:AbortSignal.timeout(15000),method:body?'POST':'GET',redirect:'manual',headers:{'x-forwarded-proto':'https',...(cookie?{cookie}:{}),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body?{body:new URLSearchParams(body)}:{})});await r.clone().arrayBuffer();return r;};
  const login=async(name,org)=>{const r=await request(org?'/org-login':'/login','',{email:name+'@staging.example.invalid',password,...(org?{organization_id:org}:{})});assert.equal(r.status,302,'native login: '+name);return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');};
  const cookies={};for(const n of ['platform','platform-admin'])cookies[n]=await login(n);for(const n of ['owner-a','org-admin','district-admin','manager-a','reader-a'])cookies[n]=await login(n,f.org);
  if(process.env.NATIVE_TEST_COMPOSITION==='production'){
   const health=await request('/_workflow/health');assert.equal(health.status,200);assert.deepEqual(await health.json(),{ready:true});
   const discovery=await request('/org-sponsor-discovery?organization_id='+f.org+'&inventory_id='+f.inventory,cookies['owner-a']);
   assert.equal(discovery.status,200);assert.match(await discovery.text(),/Company search is not connected/);
  }
  const secondMembership=await login('manager-a',f.foreignOrg),sponsor=await login('sponsor-a');
  const base='?organization_id='+f.org,detail='/org-sponsors/'+f.sponsorIds[0]+base;
  const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
  const financial=async()=>({contracts:(await q('SELECT id,total_contract_value,status FROM contracts ORDER BY id')).rows,events:(await q('SELECT count(*)::int n FROM events')).rows,qr:(await q('SELECT count(*)::int n FROM qr_codes')).rows,responsibility:(await q('SELECT * FROM organization_responsibility ORDER BY organization_id,dataset,root_kind,root_id')).rows});
  const financialBefore=await financial();
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('Active Campaigns card opens scoped campaign cards and native details',async()=>{
   await q('BEGIN');
   try{
    await q("UPDATE spaces SET created_at='2026-10-01' WHERE id=ANY($1::int[])",[[f.loc,f.hiddenLoc,f.foreignLoc]]);
    const create=async(name,locations,archived=false)=>{
     const cid=(await q("INSERT INTO campaigns(name,advertiser,created_at,start_date,is_archived) VALUES($1,'Campaign test advertiser','2026-10-01','2026-10-01',$2) RETURNING id",[name,archived])).rows[0].id;
     for(const lid of locations){
      const qr=(await q("INSERT INTO qr_codes(space_id,name,created_at) VALUES($1,$2,'2026-10-01') RETURNING id",[lid,'Placement '+lid+' for '+cid])).rows[0].id;
      await q("INSERT INTO qr_campaigns(qr_id,campaign_id,assigned_at,started_at) VALUES($1,$2,'2026-10-01','2026-10-01')",[qr,cid]);
     }
     return cid;
    };
    const visible=await create('Matching campaign name',[f.loc]),duplicate=await create('Matching campaign name',[f.loc]);
    const shared=await create('Shared campaign',[f.loc,f.hiddenLoc]);
    const hidden=await create('Restricted campus campaign',[f.hiddenLoc]);
    const foreign=await create('Foreign campaign',[f.foreignLoc]);
    const archived=await create('Archived campaign',[f.loc],true);
    const period='&from=2026-11-01&to=2026-12-08';
    const ids=html=>[...html.matchAll(/data-campaign-id="(\d+)"/g)].map(m=>Number(m[1])).sort((a,b)=>a-b);
    for(const name of ['owner-a','manager-a','reader-a','platform','platform-admin']){
     const selected=base+'&location_id='+f.loc+period;
     const advertisers=await request('/org-advertisers'+selected,cookies[name]);assert.equal(advertisers.status,200);
     const html=await advertisers.text();
     const link=[...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].find(m=>m[2].includes('Active Campaigns')&&m[1].includes('/org-active-campaigns'));
     assert.ok(link,name+' Active Campaigns card links to campaign list');
     const target=new URL(link[1].replaceAll('&amp;','&'),'https://example.invalid');
     assert.equal(target.searchParams.get('organization_id'),String(f.org));assert.equal(target.searchParams.get('location_id'),String(f.loc));
     assert.equal(target.searchParams.get('from'),'2026-11-01');assert.equal(target.searchParams.get('to'),'2026-12-08');
     const r=await request(target.pathname+target.search,cookies[name]);assert.equal(r.status,200);
     const listing=await r.text();assert.deepEqual(ids(listing),[visible,duplicate,shared]);assert.match(listing,/3 campaigns/);
     assert.doesNotMatch(listing,/Restricted campus campaign|Foreign campaign|Archived campaign/);
     assert.doesNotMatch(listing.match(/<section class="sr-grid" data-active-campaigns[\s\S]*?<\/section>/)[0],/Synthetic restricted campus/);
     const cards=[...listing.matchAll(/data-campaign-id="(\d+)" href="([^"]+)"/g)];
     for(const [,cid,href] of cards){
      assert.ok(href.startsWith('/org-campaign/'+cid+'?'));
      const detail=await request(href.replaceAll('&amp;','&'),cookies[name]);assert.equal(detail.status,200,name+' campaign detail');
      const content=await detail.text();assert.match(content,/Back to Active Campaigns/);assert.doesNotMatch(content,/Synthetic restricted campus|Synthetic Campus B/);
      const back=content.match(/href="([^"]+)"[^>]*>\s*Back to Active Campaigns/);assert.ok(back);
      assert.deepEqual(ids(await(await request(back[1].replaceAll('&amp;','&'),cookies[name])).text()),[visible,duplicate,shared]);
     }
    }
    for(const name of ['manager-a','reader-a']){
     assert.deepEqual(ids(await(await request('/org-active-campaigns'+base+period,cookies[name])).text()),[visible,duplicate,shared]);
     assert.equal((await request('/org-campaign/'+hidden+base,cookies[name])).status,404);
     assert.equal((await request('/org-active-campaigns'+base+'&location_id='+f.hiddenLoc,cookies[name])).status,403);
    }
    assert.deepEqual(ids(await(await request('/org-active-campaigns'+base+period,cookies['owner-a'])).text()),[visible,duplicate,shared,hidden]);
    assert.equal((await request('/org-campaign/'+foreign+base,cookies['owner-a'])).status,404);
    assert.equal((await request('/org-active-campaigns?organization_id='+f.foreignOrg,cookies['owner-a'])).status,403);
    assert.equal((await request('/org-active-campaigns'+base)).status,403);
    assert.equal((await request('/org-active-campaigns'+base,sponsor)).status,403);
    assert.equal((await request('/org-active-campaigns'+base+'&from=2026-02-31',cookies['owner-a'])).status,400);
    assert.equal((await request('/org-active-campaigns'+base+'&from=2026-12-10&to=2026-12-01',cookies['owner-a'])).status,400);
    const empty=await request('/org-active-campaigns'+base+'&from=2025-01-01&to=2025-01-31',cookies['owner-a']);assert.equal(empty.status,200);assert.match(await empty.text(),/No active campaigns match/);
   }finally{await q('ROLLBACK');}
   assert.deepEqual(await financial(),financialBefore);
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('Advertisers shows clickable industry cards including zero counts, drills into stable accounts and scopes placements and contract values',async()=>{
   await q('BEGIN');
   try{
    const [dentist,restaurant,foreign]=f.sponsorIds;
    await q("UPDATE organization_advertising_requests SET business_category='Dentist' WHERE id=$1",[f.request]);
    await q("INSERT INTO organization_advertising_requests(organization_id,location_id,business_name,contact_name,email,phone,destination_url,opportunity_name,business_category,created_advertiser_id) VALUES($1,$2,'Synthetic Duplicate Sponsor','Test','test@example.invalid','Test','https://example.invalid','Restaurant placement','Restaurant',$3)",[f.org,f.hiddenLoc,restaurant]);
    const addCampaign=async(a,l,name,isTest=false)=>{
     const qr=(await q("INSERT INTO qr_codes(space_id,name,created_at) VALUES($1,$2,'2026-11-01') RETURNING id",[l,name+' QR'])).rows[0].id;
     const cid=(await q("INSERT INTO campaigns(name,advertiser,advertiser_id,created_at,start_date,is_test) VALUES($1,'Synthetic Duplicate Sponsor',$2,'2026-11-01','2026-11-01',$3) RETURNING id",[name,a,isTest])).rows[0].id;
     await q("INSERT INTO qr_campaigns(qr_id,campaign_id,assigned_at,started_at) VALUES($1,$2,'2026-11-01','2026-11-01')",[qr,cid]);
     await q("INSERT INTO events(qr_id,campaign_id,type,created_at,value) VALUES($1,$2,'scan','2026-12-04',0),($1,$2,'offer','2026-12-04',0),($1,$2,'conversion','2026-12-04',50)",[qr,cid]);
     return {qr,cid};
    };
    const d=await addCampaign(dentist,f.loc,'Dentist campaign'),r=await addCampaign(restaurant,f.hiddenLoc,'Restaurant campaign');
    await addCampaign(dentist,f.loc,'Test-only campaign',true);
    await addCampaign(foreign,f.foreignLoc,'Foreign advertiser campaign');
    const cross=(await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,qr_id,contract_name,total_contract_value,status,start_date,end_date) VALUES($1,$2,$3,$4,'Shared confidential contract',8000,'Active','2026-11-01','2027-11-01') RETURNING id",[f.org,dentist,f.loc,d.qr])).rows[0].id;
    await q("INSERT INTO contract_items(contract_id,space_id,qr_code_id) VALUES($1,$2,$3),($1,$4,$5)",[cross,f.loc,d.qr,f.hiddenLoc,r.qr]);
    const period='&from=2026-12-01&to=2026-12-08';
    const owner=await request('/org-advertisers'+base+period,cookies['owner-a']);assert.equal(owner.status,200);
    const html=await owner.text();assert.match(html,/Advertisers by business type/);
    assert.match(html,/data-business-type="dentists" data-count="1"/);assert.match(html,/data-business-type="restaurants" data-count="1"/);assert.match(html,/data-business-type="pizza" data-count="0"/);assert.equal((html.match(/data-business-type="/g)||[]).length,15);
    assert.doesNotMatch(html,/data-advertiser-id=|Foreign advertiser campaign/,'default view is the category card dashboard, not a long account list');
    const categoryLink=type=>{const m=html.match(new RegExp('data-business-type="'+type+'" data-count="[0-9]+" href="([^"]+)"'));assert.ok(m);return m[1].replaceAll('&amp;','&').split('#')[0];};
    const restaurantCard=await request(categoryLink('restaurants'),cookies['owner-a']);assert.equal(restaurantCard.status,200);
    const filtered=await restaurantCard.text();assert.match(filtered,new RegExp('data-advertiser-id="'+restaurant+'"'));assert.doesNotMatch(filtered,new RegExp('data-advertiser-id="'+dentist+'"'));
    const empty=await request(categoryLink('pizza'),cookies['owner-a']);assert.equal(empty.status,200);assert.match(await empty.text(),/No linked advertisers match this business type/);
    const all=await (await request('/org-advertisers'+base+period+'&all=1',cookies['owner-a'])).text();assert.match(all,new RegExp('data-advertiser-id="'+dentist+'"'));assert.match(all,new RegExp('data-advertiser-id="'+restaurant+'"'));assert.doesNotMatch(all,/Foreign advertiser campaign/);
    const oldCategory=await (await request('/org-advertisers'+base+period+'&category=restaurant',cookies['owner-a'])).text();assert.match(oldCategory,new RegExp('data-advertiser-id="'+restaurant+'"'));
    const detailRoute='/org-advertisers/'+dentist+base+period;
    const oDetail=await request(detailRoute,cookies['owner-a']);assert.equal(oDetail.status,200);const oh=await oDetail.text();
    assert.match(oh,/Engagement by placement and campaign/);assert.match(oh,/Dentist campaign/);assert.match(oh,/Shared confidential contract/);assert.match(oh,/\$10,500\.00/);assert.match(oh,/\$50\.00/);assert.doesNotMatch(oh,/Test-only campaign/);
    for(const name of ['manager-a','reader-a']){
     const list=await request('/org-advertisers'+base+period,cookies[name]);assert.equal(list.status,200);const lh=await list.text();
     assert.match(lh,/data-business-type="dentists" data-count="1"/);assert.match(lh,/data-business-type="restaurants" data-count="0"/);assert.doesNotMatch(lh,/Restaurant campaign|Synthetic restricted campus|Shared confidential contract|\$8,000/);
     const md=await request(detailRoute,cookies[name]);assert.equal(md.status,200);const mh=await md.text();assert.match(mh,/Contract spanning other locations/);assert.match(mh,/\$2,500\.00/);assert.doesNotMatch(mh,/Shared confidential contract|Restaurant campaign|Synthetic restricted campus|\$8,000/);
     assert.equal((await request('/org-advertisers/'+restaurant+base+period,cookies[name])).status,404);
    }
    assert.equal((await request('/org-advertisers/'+foreign+base+period,cookies['owner-a'])).status,404);
    assert.equal((await request(detailRoute,sponsor)).status,403);
    assert.equal((await request('/org-advertisers'+base+period,cookies['owner-a'])).status,200);
   }finally{await q('ROLLBACK');}
   assert.deepEqual(await financial(),financialBefore,'Advertiser views do not change contracts or measured records');
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('advertiser workspace preserves Basic/Performance entitlements, measured metrics and account scope',async()=>{
   await q('BEGIN');
   try{
    const a=f.users['sponsor-a'],foreign=(await q("INSERT INTO users(name,email,password,role,account_status) SELECT 'Foreign advertiser','foreign-sponsor@example.invalid',password,'customer','active' FROM users WHERE id=$1 RETURNING id",[a])).rows[0].id;
    await require('../sponsorship-performance-plan').ensureSchema(q);
    const make=async(owner,l,label,plan)=>{
     const qr=(await q("INSERT INTO qr_codes(space_id,name,live_date,end_date,total_cost) VALUES($1,$2,'2026-12-01','2026-12-08',80) RETURNING id",[l,label+' QR'])).rows[0].id;
     const campaign=(await q("INSERT INTO campaigns(user_id,name,advertiser,start_date) VALUES($1,$2,$2,'2026-12-01') RETURNING id",[owner,label])).rows[0].id;
     await q("INSERT INTO qr_campaigns(qr_id,campaign_id,started_at,assigned_at) VALUES($1,$2,'2026-12-01','2026-12-01'),($1,$2,'2026-12-01','2026-12-01')",[qr,campaign]);
     await q("INSERT INTO organization_advertising_requests(organization_id,location_id,business_name,contact_name,email,phone,destination_url,opportunity_name,status,created_vivid_user_id,created_qr_id,created_campaign_id) VALUES($1,$2,$3,'Test','test@example.invalid','Test','https://example.invalid',$3,'Approved',$4,$5,$6)",[owner===a?f.org:f.foreignOrg,l,label,owner,qr,campaign]);
     await q("INSERT INTO sponsorship_performance_plans(qr_id,plan,status) VALUES($1,$2,'active')",[qr,plan]);
     await q("INSERT INTO events(qr_id,campaign_id,type,created_at,value) VALUES($1,$2,'scan','2026-12-04',0),($1,$2,'offer','2026-12-04',0),($1,$2,'conversion','2026-12-04',123)",[qr,campaign]);
     return {qr,campaign};
    };
    const basic=await make(a,f.loc,'Basic sponsor placement','basic'),other=await make(foreign,f.foreignLoc,'Foreign sponsor placement','performance');
    const path='/advertiser/performance-insights',marketing='/advertiser/marketing-manager',dates='?from=2026-12-01&to=2026-12-08';
    let response=await request(path+dates,sponsor);assert.equal(response.status,200);
    let html=await response.text();assert.match(html,/available with Vivid Performance/);assert.match(html,/Basic sponsor placement QR/);assert.doesNotMatch(html,/\$123\.00|Foreign sponsor placement|aw-kpi"><span>Recorded conversions/);
    response=await request(marketing+dates,sponsor);assert.equal(response.status,200);assert.doesNotMatch(await response.text(),/data-platform=/);
    const premium=await make(a,f.loc,'Performance sponsor placement','performance');
    response=await request(path+dates,sponsor);assert.equal(response.status,200);html=await response.text();
    assert.match(html,/Performance sponsor placement/);assert.match(html,/Basic sponsor placement QR/);assert.match(html,/\$123\.00/);assert.match(html,/\$80\.00/);assert.match(html,/1\.54×/);assert.match(html,/Repeat what is working/);assert.doesNotMatch(html,/Foreign sponsor placement|\$246\.00/);
    assert.match(html,/Recorded conversions<\/span><strong>1<\/strong>/);assert.match(html,/QR scans<\/span><strong>1<\/strong>/);
    const filtered=await request(path+dates+'&campaign_id='+premium.campaign,sponsor);assert.equal(filtered.status,200);assert.match(await filtered.text(),/Campaign-specific cost has not been allocated|Not available/);
    assert.equal((await request(path+dates+'&campaign_id='+basic.campaign,sponsor)).status,404);
    assert.equal((await request(path+dates+'&campaign_id='+other.campaign,sponsor)).status,404);
    assert.equal((await request(path+dates+'&account='+foreign,sponsor)).status,403);
    assert.equal((await request(path+dates,cookies['owner-a'])).status,403);
    assert.equal((await request(path+dates)).status,403);
    // Persisted (synthetic-only) provider evidence: the other customer's
    // connection must not be included, and live synchronization is never called.
    await q(require('../google-ads-readonly-store').SCHEMA);
    for(const [owner,label,clicks] of [[a,'Review synthetic paid campaign',40],[foreign,'Foreign saved ad campaign',999]]){
     const connection=(await q("INSERT INTO google_ads_private_connections(owner_user_id,customer_id,account_name,currency_code,account_timezone,status) VALUES($1,$2,$3,'USD','America/New_York','connected') RETURNING id",[owner,String(owner),label])).rows[0].id;
     const sync=(await q("INSERT INTO google_ads_private_syncs(connection_id,date_from,date_to,status,api_version,started_at) VALUES($1,'2026-12-01','2026-12-08','complete','synthetic',NOW()) RETURNING id",[connection])).rows[0].id;
     await q("INSERT INTO google_ads_private_daily(connection_id,evidence_date,campaign_id,campaign_name,campaign_status,channel,currency_code,account_timezone,impressions,clicks,cost_micros,conversions,conversion_value,payload_hash,sync_id) VALUES($1,'2026-12-04','1',$2,'ENABLED','SEARCH','USD','America/New_York',2000,$3,12000000,0,0,'synthetic',$4)",[connection,label,clicks,sync]);
    }
    response=await request(marketing+dates,sponsor);assert.equal(response.status,200);html=await response.text();
    assert.match(html,/data-platform="google_ads"/);assert.match(html,/data-platform="ga4"/);assert.match(html,/data-platform="ai_traffic"/);assert.match(html,/data-platform="organic"/);assert.match(html,/Paid media/);assert.match(html,/mcc-platform-logo/);assert.doesNotMatch(html,/href="\/admin\/connectors|action="\/admin\/marketing-command-center/);assert.match(html,/Live connections, synchronization and ad spending are disabled/);assert.doesNotMatch(html,/Foreign sponsor placement|Basic sponsor placement<\/td>/);
    const detail=await request(marketing+dates+'&channel=google_ads',sponsor);assert.equal(detail.status,200);const dh=await detail.text();assert.match(dh,/All platforms/);assert.match(dh,/Review synthetic paid campaign/);assert.match(dh,/<td>40<\/td>/);assert.match(dh,/at least 30 reported clicks/);assert.doesNotMatch(dh,/Foreign saved ad campaign|<td>999<\/td>|href="\/admin\/connectors/);
    const paid=await request(marketing+dates+"&platform=paid_media",sponsor);assert.equal(paid.status,200);assert.match(await paid.text(),/Paid media platforms/);
    const campaignLink=dh.match(/href="([^"]+)"[^>]*>Review synthetic paid campaign<\/a>/);assert.ok(campaignLink);const paidDetail=await request(campaignLink[1].replaceAll("&amp;","&"),sponsor);assert.equal(paidDetail.status,200);assert.match(await paidDetail.text(),/Daily performance/);
    const ai=await request(marketing+dates+"&platform=ai_traffic",sponsor);assert.equal(ai.status,200);assert.match(await ai.text(),/AI Discovery &amp; Traffic/i);
    const overview=await request('/my-setup',sponsor);assert.equal(overview.status,200);const oh=await overview.text();assert.match(oh,/href="\/advertiser\/performance-insights"/);assert.match(oh,/href="\/advertiser\/marketing-manager"/);
    await q("UPDATE sponsorship_performance_plans SET status='cancelled' WHERE qr_id=$1",[premium.qr]);
    response=await request(path+dates,sponsor);assert.equal(response.status,200);assert.match(await response.text(),/available with Vivid Performance/);
   }finally{await q('ROLLBACK');}
   assert.deepEqual(await financial(),financialBefore,'Advertiser reports do not alter contracts, QR or event records');
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('inventory restores a new organization marketplace link without changing existing URLs',async()=>{
   await q('BEGIN');
   try{
    await q('UPDATE organizations SET slug=NULL WHERE id=$1',[f.org]);
    const slug=async()=>(await q('SELECT slug FROM organizations WHERE id=$1',[f.org])).rows[0].slug;
    for(const name of ['reader-a','manager-a']){
     assert.equal((await request('/org-marketplace'+base,cookies[name])).status,200);
     assert.equal(await slug(),null,'only organization administrators initialize the URL');
    }
    const response=await request('/org-marketplace'+base,cookies['owner-a']);assert.equal(response.status,200);
    const html=await response.text(),link=html.match(/href="(\/advertise\/[^\"]+)"[^>]*>View Public Marketplace<\/a>/);
    assert.ok(link,'new organization has its Marketplace button');assert.equal(link[1],'/advertise/synthetic-school-a-'+f.org);
    assert.equal(await slug(),'synthetic-school-a-'+f.org);
    const publicPage=await request(link[1]);assert.equal(publicPage.status,200);assert.match(await publicPage.text(),/Synthetic School A/);
    assert.match(html,/\+ Add Sponsorship/);assert.match(html,/Advertising Requests/);
    if(process.env.VIVID_SCREENSHOT_DIR){require('node:fs').mkdirSync(process.env.VIVID_SCREENSHOT_DIR,{recursive:true});require('node:fs').writeFileSync(path.join(process.env.VIVID_SCREENSHOT_DIR,'inventory.html'),html);}
    await q("UPDATE organizations SET slug='existing-marketplace' WHERE id=$1",[f.org]);
    for(const name of ['owner-a','manager-a','reader-a','platform','platform-admin']){
     const result=await request('/org-marketplace'+base,cookies[name]);assert.equal(result.status,200);
     assert.match(await result.text(),/href="\/advertise\/existing-marketplace"[^>]*>View Public Marketplace/);
     assert.equal(await slug(),'existing-marketplace');
    }
   }finally{await q('ROLLBACK');}
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('sponsorship can be created and edited without a program',async()=>{
   await q('BEGIN');
   try{
    const title='Optional program sponsorship';
    const page=await request('/org-opportunity/new'+base+'&space_id='+f.loc,cookies['owner-a']);
    assert.equal(page.status,200);
    const html=await page.text();assert.match(html,/Program \(optional\)/);assert.match(html,/<option value="">No program<\/option>/);
    assert.doesNotMatch(html,/<select\s+name="program_id"\s+required/);
    const body={organization_id:f.org,space_id:f.loc,program_id:'',title,category:'Athletics',description:'Synthetic test',price:1000,pricing_unit:'Per Year',suggested_term_length:1,suggested_term_unit:'Years',status:'Available',display_order:1};
    const post=async(route,fields)=>{const form=new FormData();for(const [key,value] of Object.entries(fields))form.append(key,String(value));return fetch(origin+route,{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'x-forwarded-proto':'https'},body:form});};
    const created=await post('/org-opportunity/new',body);assert.equal(created.status,302,await created.text());
    const record=(await q('SELECT id,program_id FROM organization_opportunities WHERE organization_id=$1 AND title=$2',[f.org,title])).rows[0];
    assert.ok(record);assert.equal(record.program_id,null);
    const listing=await request('/org-marketplace'+base,cookies['owner-a']);assert.match(await listing.text(),/program_id=unassigned/);
    const location=await request('/org-marketplace'+base+'&program_id=unassigned&location_id='+f.loc,cookies['owner-a']);assert.match(await location.text(),/Optional program sponsorship/);
    const slug=(await q('SELECT slug FROM organizations WHERE id=$1',[f.org])).rows[0].slug;
    const publicRoot=await request('/advertise/'+slug);assert.equal(publicRoot.status,200);const rootHtml=await publicRoot.text();assert.match(rootHtml,/All Opportunities/);assert.match(rootHtml,/Optional program sponsorship/);assert.match(rootHtml,new RegExp("/location/"+f.loc+"/opportunity/"+record.id));assert.doesNotMatch(rootHtml,/No active locations/);
    const publicLocation=await request('/advertise/'+slug+'/location/'+f.loc+'?program_id=all');assert.equal(publicLocation.status,200);assert.match(await publicLocation.text(),/Optional program sponsorship/);
    await q("UPDATE organization_opportunities SET is_active=false WHERE id=$1",[record.id]);
    assert.doesNotMatch(await(await request('/advertise/'+slug)).text(),/Optional program sponsorship/);
    await q("UPDATE organization_opportunities SET is_active=true,available_from=CURRENT_DATE+1 WHERE id=$1",[record.id]);
    assert.doesNotMatch(await(await request('/advertise/'+slug)).text(),/Optional program sponsorship/);
    await q("UPDATE organization_opportunities SET available_from=NULL WHERE id=$1",[record.id]);
    await q("UPDATE organization_opportunities SET is_active=false WHERE organization_id=$1",[f.org]);
    const empty=await(await request('/advertise/'+slug)).text();assert.match(empty,/No sponsorship opportunities are currently available/);assert.doesNotMatch(empty,/View All Programs/);
    await q("UPDATE organization_opportunities SET is_active=true WHERE id=$1",[record.id]);
    const updated=await post('/org-opportunity/edit/'+record.id,{...body,title:title+' edited'});assert.equal(updated.status,302,await updated.text());
    const saved=(await q('SELECT title,program_id FROM organization_opportunities WHERE id=$1',[record.id])).rows[0];assert.equal(saved.program_id,null);assert.equal(saved.title,title+' edited');
   }finally{await q('ROLLBACK');}
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('artwork choices persist, preserve photos and advertise plan-specific benefits',async()=>{
   await q('BEGIN');
   try{
    const page=await request('/org-opportunity/new'+base+'&space_id='+f.loc,cookies['owner-a']);const html=await page.text();
    for(const label of ['Advertising Type','Fence / Banner','Ground / Floor Decal','Magazine / Print','Golf Course Sign','Upload my own photo','Scan Here for New Deals!'])assert.ok(html.includes(label),label);
    const fields={organization_id:f.org,space_id:f.loc,program_id:'',title:'Art preview QA',category:'Athletics',description:'Private synthetic illustration',price:900,pricing_unit:'Per Year',suggested_term_length:1,suggested_term_unit:'Years',status:'Available',display_order:1,advertising_type:'golf',sponsorship_image_source:'stock',qr_cta:'Scan for a special deal!'};
    const post=async(route,body,file)=>{const form=new FormData();for(const [key,value] of Object.entries(body))form.append(key,String(value));if(file)form.append('sponsorship_photo',new Blob([file],{type:'image/png'}),'own.png');return fetch(origin+route,{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'x-forwarded-proto':'https'},body:form});};
    assert.equal((await post('/org-opportunity/new',{...fields,advertising_type:'invalid'})).status,400);
    const created=await post('/org-opportunity/new',fields);assert.equal(created.status,302,await created.text());
    const row=async()=> (await q('SELECT * FROM organization_opportunities WHERE organization_id=$1 AND title=$2',[f.org,fields.title])).rows[0];
    const r=await row();assert.equal(r.advertising_type,'golf');assert.equal(r.stock_artwork_key,'golf');assert.equal(r.qr_cta,fields.qr_cta);assert.ok(r.photo_data.length>100);
    const edit=await request('/org-opportunity/edit/'+r.id+base,cookies['owner-a']);assert.match(await edit.text(),/value="golf" selected/);
    await request('/org-marketplace'+base,cookies['owner-a']);
    const slug=(await q('SELECT slug FROM organizations WHERE id=$1',[f.org])).rows[0].slug;
    const link='/advertise/'+slug+'/location/'+f.loc+'/opportunity/'+r.id;
    const detail=await request(link);assert.equal(detail.status,200);const d=await detail.text();assert.match(d,/More Than a Sponsorship/);assert.match(d,/Available with Performance/);assert.match(d,/Scan for a special deal!/);assert.match(d,/Illustrative stock artwork/);assert.match(d,/Non-scannable sample QR/);
    const photo=await request('/org-opportunity/'+r.id+'/photo');assert.equal(photo.status,200);assert.match(photo.headers.get('content-type'),/image\/png/);
    // Old stock bytes remain in the database, but the selected stock asset updates automatically.
    const oldStock=Buffer.from('old illustrative stock');await q('UPDATE organization_opportunities SET photo_data=$2 WHERE id=$1',[r.id,oldStock]);
    const refreshed=await request('/org-opportunity/'+r.id+'/photo');assert.equal(refreshed.status,200);assert.ok(Buffer.from(await refreshed.arrayBuffer()).equals(Buffer.from(r.photo_data)), "refreshed stock matches current stock bytes");
    assert.deepEqual(Buffer.from((await row()).photo_data),oldStock,'artwork refresh does not rewrite inventory');
    await q('UPDATE organization_opportunities SET photo_data=$2 WHERE id=$1',[r.id,r.photo_data]);
    const kept=await post('/org-opportunity/edit/'+r.id,{...fields,sponsorship_image_source:'keep',qr_cta:'Updated offer'});assert.equal(kept.status,302,await kept.text());const k=await row();assert.equal(k.qr_cta,'Updated offer');assert.ok(Buffer.from(k.photo_data).equals(Buffer.from(r.photo_data)), "keeping photo preserves bytes");
    const bytes=require('node:fs').readFileSync(path.join(__dirname,'../assets/sponsorship-stock/fence.png'));
    const uploaded=await post('/org-opportunity/edit/'+r.id,{...fields,advertising_type:'fence',sponsorship_image_source:'upload'},bytes);assert.equal(uploaded.status,302,await uploaded.text());
    const u=await row();assert.equal(u.stock_artwork_key,null);assert.equal(u.advertising_type,'fence');assert.ok(Buffer.from(u.photo_data).equals(bytes), "custom upload bytes saved");
    const customPhoto=await request('/org-opportunity/'+r.id+'/photo');assert.ok(Buffer.from(await customPhoto.arrayBuffer()).equals(bytes),'uploaded photo remains authoritative');
    const custom=await request(link);assert.doesNotMatch(await custom.text(),/Illustrative stock artwork — actual placement may differ/);
    const digital=await post('/org-opportunity/edit/'+r.id,{...fields,advertising_type:'web',sponsorship_image_source:'keep'});assert.equal(digital.status,302,await digital.text());const digitalHtml=await(await request(link)).text();assert.match(digitalHtml,/More Than a Sponsorship/);assert.doesNotMatch(digitalHtml,/Non-scannable sample QR/);
   }finally{await q('ROLLBACK');}
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('quantity, term presets, duplicate and grouped availability preserve independent placement records',async()=>{
   await q('BEGIN');
   try{
    const b={organization_id:f.org,space_id:f.loc,program_id:'',title:'Bulk fence inventory QA',category:'Athletics',description:'Synthetic batch',price:1500,pricing_unit:'Per Year',term_preset:'1:Years',placement_quantity:3,status:'Available',display_order:1,advertising_type:'fence',sponsorship_image_source:'keep'};
    const create=async(fields,cookie=cookies['owner-a'])=>{const form=new FormData();for(const [k,v] of Object.entries(fields))form.append(k,String(v));return fetch(origin+'/org-opportunity/new',{method:'POST',redirect:'manual',headers:{cookie,'x-forwarded-proto':'https'},body:form});};
    const page=await request('/org-opportunity/new'+base+'&space_id='+f.loc,cookies['owner-a']);const html=await page.text();assert.match(html,/Number of Available Placements/);assert.match(html,/Sponsorship Term/);assert.match(html,/1:Years" selected/);
    assert.equal((await create({...b,placement_quantity:0})).status,400);assert.equal((await create({...b,placement_quantity:101})).status,400);assert.equal((await create({...b,term_preset:'invalid'})).status,400);
    assert.equal((await create(b,cookies['reader-a'])).status,403);
    const made=await create(b);assert.equal(made.status,302,await made.text());
    const rows=async()=> (await q('SELECT * FROM organization_opportunities WHERE organization_id=$1 AND title=$2 ORDER BY id',[f.org,b.title])).rows;
    const r=await rows();assert.equal(r.length,3);assert.equal(new Set(r.map(x=>x.inventory_batch_key)).size,1);assert.ok(r.every(x=>x.inventory_batch_key&&x.qr_id===null&&x.suggested_term_length===1&&x.suggested_term_unit==='Years'));
    const dup=await request('/org-opportunity/duplicate/'+r[0].id,cookies['owner-a'],{organization_id:f.org});assert.equal(dup.status,302,await dup.text());assert.equal((await rows()).length,4);
    assert.equal((await request('/org-opportunity/duplicate/'+r[0].id,cookies['reader-a'],{organization_id:f.org})).status,403);
    const int=await request('/org-marketplace'+base+'&location_id='+f.loc,cookies['owner-a']);const inHtml=await int.text();assert.match(inHtml,new RegExp('href="/org-opportunity/edit/'+r[0].id+'[^"]*" style="color:inherit'));
    const slug=(await q('SELECT slug FROM organizations WHERE id=$1',[f.org])).rows[0].slug;
    assert.ok(slug);
    const root='/advertise/'+slug,location=root+'/location/'+f.loc+'?program_id=all';
    for(const link of [root,location]){const p=await request(link);assert.equal(p.status,200);const h=await p.text();assert.match(h,/4 placements available/);assert.equal((h.match(/<h[23][^>]*>\s*Bulk fence inventory QA\s*<\/h[23]>/g)||[]).length,1);}
    const submit=root+'/location/'+f.loc+'/opportunity/'+r[0].id+'/submit';
    const form={business_name:'Synthetic bulk advertiser',contact_name:'Synthetic contact',email:'batch-test@staging.example.invalid',phone:'0000000000',destination_url:'https://example.invalid',approval_acknowledgement:'yes'};
    const sent=await Promise.all([request(submit,'',form),request(submit,'',{...form,email:'second-test@staging.example.invalid'})]);
    const results=sent.map(x=>x.status).sort();assert.equal(results.filter(x=>x===302||x===303).length,1,JSON.stringify(results));assert.ok(results.some(x=>x===404||x===409),JSON.stringify(results));
    assert.equal((await q('SELECT count(*)::int AS n FROM organization_advertising_requests WHERE opportunity_id=$1',[r[0].id])).rows[0].n,1);
    assert.equal((await rows()).filter(x=>x.status==='Available').length,3);
    const pub=await request(root);assert.match(await pub.text(),/3 placements available/);
    const edit=new FormData();for(const [k,v] of Object.entries({...b,placement_quantity:1}))edit.append(k,String(v));
    const editPending=await fetch(origin+'/org-opportunity/edit/'+r[0].id,{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'x-forwarded-proto':'https'},body:edit});assert.equal(editPending.status,302,await editPending.text());
    assert.equal((await rows())[0].status,'Pending','editing a reserved placement cannot reopen it');
    const changed=new FormData();for(const [k,v] of Object.entries({...b,placement_quantity:1,price:1800}))changed.append(k,String(v));
    const editVariant=await fetch(origin+'/org-opportunity/edit/'+r[1].id,{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'x-forwarded-proto':'https'},body:changed});assert.equal(editVariant.status,302,await editVariant.text());
    const variants=await(await request(root)).text();assert.match(variants,/2 placements available/);assert.match(variants,/1 placement available/);

    const form2=new FormData();for(const [k,v] of Object.entries({...b,title:'Custom term QA',placement_quantity:1,term_preset:'custom',suggested_term_length:2,suggested_term_unit:'Issues'}))form2.append(k,String(v));
    const custom=await fetch(origin+'/org-opportunity/new',{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'x-forwarded-proto':'https'},body:form2});assert.equal(custom.status,302,await custom.text());
    assert.equal((await q("SELECT suggested_term_unit FROM organization_opportunities WHERE title='Custom term QA' AND organization_id=$1",[f.org])).rows[0].suggested_term_unit,'Issues');
   }finally{await q('ROLLBACK');}
  });
  await t.test('anonymous Revenue Pipeline requests fail as access denials without querying another organization',async()=>{
   for(const suffix of ['',base,'?organization_id='+f.foreignOrg]){
    const r=await request('/org-revenue-pipeline'+suffix);
    assert.equal(r.status,403);
    assert.equal(await r.text(),'Sign in to your organization to continue.');
   }
   assert.deepEqual(await financial(),financialBefore);
  });
  assert.equal(financialBefore.contracts[0].total_contract_value,'2500');
  const reportTables=html=>[...html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/g)].map(m=>m[0]);
  const repTablesBefore=reportTables(await(await request('/org-sales-reps'+base,cookies['owner-a'])).text());
  assert.ok(repTablesBefore.length);assert.match(repTablesBefore.join(''),/2,500/);
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('reference Overview begins with today and sponsor work and preserves native reports',async()=>{
   for(const name of ['owner-a','manager-a','reader-a','platform','platform-admin']){
    const r=await request('/org-organization/'+f.org+base+'&location_id='+f.loc,cookies[name]);assert.equal(r.status,200);
    const html=await r.text(),today=html.match(/<section class="card" data-today-work>[\s\S]*?<\/section>/)?.[0],sponsors=html.match(/<section data-sponsor-work>[\s\S]*?<\/section>/)?.[0];
    assert.ok(today);assert.ok(sponsors);assert.match(html,/Organization revenue, advertisers, opportunities, and performance/);
    assert.ok(html.indexOf('data-today-work')<html.indexOf('data-sponsor-work'));
    assert.ok(html.indexOf('data-sponsor-work')<html.indexOf('Business Overview'));
    assert.doesNotMatch(html,/href="[^"]*org-business-breakdown/);assert.match(html,/Available Advertising/);assert.match(html,/Organization Overview/);assert.doesNotMatch(html,/<aside|Choose your next step/);
    assert.ok(today.includes('/org-sponsors/'+f.sponsorIds[0]+'?organization_id='+f.org+'&amp;location_id='+f.loc+'&amp;task='+f.task));
    for(const match of html.matchAll(/href="([^"]+)"/g)){
     if(!match[1].startsWith('/org-')||match[1]==='/org-organizations')continue;
     const target=new URL(match[1].replaceAll('&amp;','&'),'https://example.invalid');
     assert.equal(target.searchParams.get('organization_id'),String(f.org));
     assert.equal(target.searchParams.get('location_id'),String(f.loc));
     assert.equal((await request(target.pathname+target.search,cookies[name])).status,200,name+' Overview action '+target.pathname);
    }
    if(name==='owner-a'&&process.env.VIVID_SCREENSHOT_DIR){
     require('node:fs').mkdirSync(process.env.VIVID_SCREENSHOT_DIR,{recursive:true});
     require('node:fs').writeFileSync(path.join(process.env.VIVID_SCREENSHOT_DIR,'overview.html'),html);
    }
   }
   for(const name of ['owner-a','manager-a','reader-a'])assert.equal((await request('/org-organization/'+f.foreignOrg+'?organization_id='+f.foreignOrg,cookies[name])).status,403);
   assert.equal((await request('/org-organization/'+f.org+base+'&location_id='+f.hiddenLoc,cookies['manager-a'])).status,403);
   assert.equal((await request('/org-location/'+f.hiddenLoc+base,cookies['manager-a'])).status,404);
   assert.equal((await request('/org-location/'+f.foreignLoc+base,cookies['owner-a'])).status,404);
   assert.equal((await request('/org-organization/'+f.org+base,sponsor)).status,403);
   assert.equal((await request('/org-organization/'+f.org+base)).status,403);
   assert.deepEqual(await financial(),financialBefore);
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('prominent CRM toggle works on both pages and preserves records and permissions',async()=>{
   const snapshot=async()=>({sponsors:(await q('SELECT * FROM advertisers ORDER BY id')).rows,opportunities:(await q('SELECT * FROM advertiser_sales_opportunities ORDER BY id')).rows,tasks:(await q('SELECT * FROM advertiser_relationship_tasks ORDER BY id')).rows,financial:await financial()});
   const before=await snapshot(),owner=cookies['owner-a'];
   try{
   const toggleForm=html=>html.match(/<form class="wf-crm-toggle-form"[\s\S]*?<\/form>/)?.[0];
   const scope=base+'&location_id='+f.loc+'&view=mine';
   const pipeline='/org-sponsors'+scope,overview='/org-organization/'+f.org+scope;
   const formPath=form=>form.match(/action="([^"]+)"/)?.[1].replaceAll('&amp;','&');
   let page=await(await request(pipeline,owner)).text(),form=toggleForm(page);
   assert.ok(form);assert.ok(page.indexOf('data-crm-control')<page.indexOf('Sales stages'));assert.match(form,/role="switch" aria-label="CRM" aria-checked="true"/);
   assert.match(form,/name="crm_enabled" value="false"/);assert.match(page,/Sponsor records continue to be populated either way/);
   const fields=hidden(form);
   const switched=await request(formPath(form),owner,{...fields,crm_enabled:'false'});assert.equal(switched.status,303,await switched.text());assert.equal(switched.headers.get('location'),pipeline);
   page=await(await request(pipeline,owner)).text();assert.match(page,/CRM: Off/);assert.match(page,/aria-checked="false"/);assert.doesNotMatch(page,/<h2>Sales stages<\/h2>/);
   const overviewOff=await(await request(overview+'&from=2026-11-01&to=2026-12-08',owner)).text();assert.match(overviewOff,/CRM: Off/);assert.ok(overviewOff.indexOf('data-crm-control')<overviewOff.indexOf('<section class="card" data-today-work>'));
   assert.match(overviewOff,/Open sponsor and request records/);
   form=toggleForm(overviewOff);assert.ok(form);assert.match(form,/name="crm_enabled" value="true"/);assert.equal(hidden(form).crm_return_page,'overview');
   for(const name of ['manager-a','reader-a']){
    const hiddenPage=await(await request('/org-sponsors'+base,cookies[name])).text();assert.match(hiddenPage,/CRM: Off/);assert.doesNotMatch(hiddenPage,/role="switch"/);assert.match(hiddenPage,/Only an organization administrator/);
    assert.equal((await request(formPath(form),cookies[name],{...hidden(form),crm_enabled:'true'})).status,403);
   }
   assert.equal((await request('/org-workflow-settings'+scope,owner,{...fields,crm_enabled:'false'})).status,409,'stale toggle form cannot overwrite the newer preference');
   assert.deepEqual(await snapshot(),before);
   const restored=await request(formPath(form),owner,{...hidden(form),crm_enabled:'true'});assert.equal(restored.status,303,await restored.text());assert.equal(restored.headers.get('location'),overview+'&from=2026-11-01&to=2026-12-08');
   page=await(await request(pipeline,owner)).text();assert.match(page,/CRM: On/);assert.match(page,/<h2>Sales stages<\/h2>/);
   assert.deepEqual(await snapshot(),before,'changing CRM visibility never changes underlying CRM or financial records');
   }finally{await q('UPDATE organization_workflow_settings SET crm_enabled=true WHERE organization_id=$1 AND crm_enabled=false',[f.org]);}
  });
  await t.test('enterprise navigation retains original controls, scoped destinations and platform return',async()=>{
   const original=['/org-locations','/org-advertisers','/org-marketplace','/org-advertising-requests','/org-contracts','/org-renewals','/org-revenue-pipeline','/org-performance','/org-export','/org-help'];
   const problems=[];
   for(const name of ['platform','platform-admin','owner-a','manager-a']){
    const html=await(await request('/org-organization/'+f.org+base+'&location_id='+f.loc,cookies[name])).text();
    const nav=html.match(/<nav class="wf-enterprise-nav(?: [^"]*)?"[\s\S]*?<\/nav>/)?.[0];assert.ok(nav,name+' enterprise navigation');
    const links=[...nav.matchAll(/href="([^"]+)"/g)].map(m=>new URL(m[1].replaceAll('&amp;','&'),'https://example.invalid'));
    for(const route of original){const present=links.some(u=>u.pathname===route)||(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'&&['/org-advertising-requests','/org-revenue-pipeline'].includes(route)&&html.includes('href="'+route+'?'));assert.ok(present,name+' retains '+route);}
    for(const u of links){assert.deepEqual(u.searchParams.getAll('organization_id'),[String(f.org)]);assert.deepEqual(u.searchParams.getAll('location_id'),[String(f.loc)]);}
    assert.equal(html.includes('Back to Enterprise Customers'),name==='platform');
    assert.equal(html.includes('Back to Platform Admin'),name==='platform-admin');
    if(name.startsWith('platform')){
     let home=await request(name==='platform'?'/org-organizations':'/admin',cookies[name]);
     if(home.status===302){assert.equal(name,'platform-admin');assert.equal(home.headers.get('location'),'/my-setup');home=await request('/my-setup',cookies[name]);}
     assert.equal(home.status,200,name+' platform return');assert.doesNotMatch(await home.text(),/Access denied|Internal Server Error/);
    }
    assert.equal(links.some(u=>u.pathname==='/org-operations'),name!=='manager-a');
    if(name==='manager-a')continue;
    for(const u of links){const r=await request(u.pathname+u.search,cookies[name]);if(r.status!==200)problems.push(name+' '+u.pathname+' '+r.status+' '+(await r.text()).slice(0,160));}
   }
   assert.deepEqual(problems,[]);
   const reader=await(await request('/org-organization/'+f.org+base,cookies['reader-a'])).text();
   assert.doesNotMatch(reader,/\+ Add Sponsorship|href="\/org-operations\?/);
   const builder=await(await request('/org-campaign-builder'+base,cookies['owner-a'])).text();
   assert.match(builder,process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1'?/aria-label="Campaign Builder workflow"/:/aria-label="Enterprise navigation"/);
   assert.deepEqual(await financial(),financialBefore,'Navigation does not change contracts, events, QR or responsibility');
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('subpage headers show one scoped return to Overview; full banner appears only there',async()=>{
   const headerOf=html=>{
    assert.match(html,/data-enterprise-portal="sandbox-replacement-v1"/);
    assert.equal((html.match(/data-enterprise-navigation="compact-return"/g)||[]).length,1,'exactly one compact header');assert.doesNotMatch(html,/<aside|data-enterprise-navigation="review-reference"|<nav class="wf-enterprise-nav/);
    const header=html.match(/<header class="ep-top-navigation ep-compact-navigation"[\s\S]*?<\/header>/)?.[0];
    assert.ok(header,'native destination has compact navigation');assert.match(header,/class="ep-overview-return"[^>]*>← Return to Overview/);return header;
   };
   const scoped=base+'&location_id='+f.loc+'&from=2026-11-09&to=2026-12-08';
   for(const name of ['owner-a','manager-a','reader-a','platform']){
    for(const route of ['/org-locations','/org-location/'+f.loc,'/org-marketplace','/org-advertisers','/org-advertising-requests','/org-sponsors','/org-workflow-settings','/org-contracts','/org-renewals','/org-export','/org-sales-reps','/org-revenue-pipeline','/org-performance']){
     const r=await request(route+scoped,cookies[name]);assert.equal(r.status,200,name+' '+route);
     const header=headerOf(await r.text());
     const links=[...header.matchAll(/href="([^"]+)"/g)].map(m=>new URL(m[1].replaceAll('&amp;','&'),'https://example.invalid'));
     assert.equal(links.length,1,'only one return button in the banner');const u=links[0];
     assert.equal(u.pathname,'/org-organization/'+f.org);
     assert.deepEqual(u.searchParams.getAll('organization_id'),[String(f.org)]);
     assert.deepEqual(u.searchParams.getAll('location_id'),[String(f.loc)]);
     assert.equal(u.searchParams.get('from'),'2026-11-09');assert.equal(u.searchParams.get('to'),'2026-12-08');
     if(route==='/org-sponsors'){
      const follow=await request(u.pathname+u.search,cookies[name]);assert.equal(follow.status,200);
      const overview=await follow.text();assert.match(overview,/data-enterprise-navigation="review-reference"/);assert.doesNotMatch(overview,/data-enterprise-navigation="compact-return"/);
      const nav=overview.match(/<nav class="wf-enterprise-nav[^"]*"[\s\S]*?<\/nav>/)?.[0];assert.ok(nav);assert.match(nav,/org-campaign-builder/);assert.match(nav,/org-sponsors/);
      assert.equal(nav.includes('org-operations'),['owner-a','platform'].includes(name));
     }
    }
   }
   const insights=await request('/org-performance'+scoped,cookies['owner-a']);assert.equal(insights.status,200);assert.match(await insights.text(),/Longest outstanding placements/);
   const supporting=await request('/org-performance'+scoped+'&view=advertiser',cookies['owner-a']);assert.equal(supporting.status,200);assert.match(await supporting.text(),/Which types of businesses respond/);
   const legacy=await request('/org-performance'+scoped+'&native=1',cookies['owner-a']);assert.equal(legacy.status,200);const original=await legacy.text();assert.match(original,/Advertiser Outcome Funnel/);assert.match(original,/name="native" value="1"/);assert.doesNotMatch(original,/Which types of businesses respond/);
   const parallel=await Promise.all([f.org,f.foreignOrg,f.org,f.foreignOrg].map(async org=>{
    const r=await request('/org-locations?organization_id='+org,cookies.platform);assert.equal(r.status,200);return {org,header:headerOf(await r.text())};
   }));
   for(const {org,header}of parallel)for(const m of header.matchAll(/href="([^"]+)"/g))assert.equal(new URL(m[1].replaceAll('&amp;','&'),'https://example.invalid').searchParams.get('organization_id'),String(org));
   const portal=await request('/my-setup',sponsor);assert.equal(portal.status,200);assert.doesNotMatch(await portal.text(),/data-enterprise-portal|ep-top-navigation/,'advertiser portal remains native');
   assert.deepEqual(await financial(),financialBefore,'cross-page navigation does not write customer or financial records');
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('reviewed Campaign Builder opens native programs and every workflow section without demo data',async()=>{
   const scoped=base+'&location_id='+f.loc;
   const root='/org-campaign-builder'+scoped;
   const hrefs=html=>[...new Set([...html.matchAll(/href="([^"#]+)"/g)].map(m=>m[1].replaceAll('&amp;','&')))];
   for(const name of ['owner-a','manager-a','reader-a','platform','platform-admin']){
    const r=await request(root,cookies[name]);assert.equal(r.status,200);const html=await r.text();
    assert.match(html,/data-campaign-builder="review-reference"/);assert.match(html,/class="builder-overview-return"[^>]*>← Return to Overview/);
    assert.match(html,/Choose from your inventory/);assert.match(html,/school-program-card/);
    assert.doesNotMatch(html,/Existing campaign briefs|aria-label="Campaign steps"|SJN inventory example|Saint John Neumann|research-truly|localStorage/);
    for(const href of hrefs(html)){
     const u=new URL(href,origin);assert.equal(u.searchParams.get('organization_id'),String(f.org));assert.equal(u.searchParams.get('location_id'),String(f.loc));
     const dest=await request(u.pathname+u.search,cookies[name]);assert.equal(dest.status,200,name+' '+href);
    }
    const picker=await request(root+'&program=location-'+f.loc,cookies[name]);assert.equal(picker.status,200);const options=await picker.text();
    assert.match(options,/Synthetic placement/);assert.match(options,/Existing contracted placement/,'sold inventory remains visible');assert.match(options,/not currently available/);
    const search=await request(root+'&section=search&inventory_id='+f.inventory,cookies[name]);assert.equal(search.status,200);assert.match(await search.text(),/Your sponsor records/);
    for(const section of ['outreach','follow-ups','onboarding','active']){
     const response=await request(root+'&section='+section,cookies[name]);assert.equal(response.status,200);const content=await response.text();assert.match(content,/data-campaign-builder="review-reference"/);
     for(const href of hrefs(content)){
      const u=new URL(href,origin);if(!/\/org-(?:contract\/|advertising-request\/|sponsors\/)/.test(u.pathname))continue;
      const dest=await request(u.pathname+u.search,cookies[name]);assert.equal(dest.status,200,name+' '+section+' '+href);
     }
    }
   }
   for(const path of ['/org-ai-growth','/org-ai-growth/app','/org-campaign-builder-requests']){
    const response=await request(path+scoped,cookies['owner-a']);assert.equal(response.status,303);assert.equal(response.headers.get('location'),'/org-campaign-builder'+scoped);
    assert.equal((await request(path+scoped,sponsor)).status,403);
   }
   assert.equal((await request(root+'&section=not-a-section',cookies['owner-a'])).status,400);
   assert.equal((await request(root+'&program=location-'+f.hiddenLoc,cookies['manager-a'])).status,404);
   assert.equal((await request(root+'&program=location-'+f.foreignLoc,cookies['owner-a'])).status,404);
   assert.deepEqual(await financial(),financialBefore,'opening builder sections preserves customer and financial records');
   const dir=process.env.VIVID_SCREENSHOT_DIR;if(dir){require('node:fs').mkdirSync(dir,{recursive:true});require('node:fs').writeFileSync(path.join(dir,'campaign-builder.html'),await(await request(root,cookies['owner-a'])).text());}
  });
  await t.test('platform admins can select either organization without a school membership',async()=>{
   for(const name of ['platform','platform-admin'])for(const org of [f.org,f.foreignOrg])for(const route of ['/org-organization/'+org,'/org-campaign-builder','/org-sponsors','/org-sales-reps','/org-revenue-pipeline']){
    const r=await request(route+'?organization_id='+org,cookies[name]);assert.equal(r.status,200,name+' '+route);assert.doesNotMatch(await r.text(),/does not have active access|Access denied|Internal Server Error/);
   }
  });
  await t.test('organization administrators are wide; location and read-only users stay scoped',async()=>{
   for(const name of ['owner-a','org-admin','district-admin']){
    const r=await request('/org-sponsors/'+f.sponsorIds[1]+base,cookies[name]);assert.equal(r.status,200);assert.match(await r.text(),/Synthetic restricted opportunity/);
    assert.equal((await request('/org-sponsors?organization_id='+f.foreignOrg,cookies[name])).status,403);
   }
   for(const name of ['manager-a','reader-a']){
    assert.equal((await request(detail,cookies[name])).status,200);
    assert.equal((await request('/org-sponsors/'+f.sponsorIds[1]+base,cookies[name])).status,404);
    assert.equal((await request('/org-campaign-builder'+base+'&location_id='+f.hiddenLoc,cookies[name])).status,403);
   }
   for(const route of ['/org-campaign-builder','/org-sponsors','/org-sales-reps'])assert.equal((await request(route+base,sponsor)).status,403);
  });
  await t.test('one user has separate school roles and cannot change organization through form data',async()=>{
   let r=await request('/org-sponsors?organization_id='+f.foreignOrg,secondMembership);assert.equal(r.status,200);assert.match(await r.text(),/Synthetic Foreign Sponsor/);
   assert.equal((await request('/org-sponsors'+base,secondMembership)).status,403);
   assert.equal((await request('/org-sponsors?organization_id='+f.foreignOrg,cookies['manager-a'])).status,403);
   const html=await(await request('/org-workflow-settings?organization_id='+f.foreignOrg,secondMembership)).text();
   assert.doesNotMatch(html,/Save preferences/);
   const fields=hidden(html);
   assert.equal((await request('/org-workflow-settings?organization_id='+f.foreignOrg,secondMembership,{...fields,organization_id:f.org,crm_enabled:'false',version:'0'})).status,403);
  });
  let plan,valid;
  await t.test('reviewed plans retain the chosen owner and resume without duplicate CRM work',async()=>{
   const entry='/org-campaign-builder/new'+base+'&inventory_id='+f.inventory+'&advertiser_id='+f.sponsorIds[0];
   const html=await(await request(entry,cookies['owner-a'])).text();
   valid={...hidden(html),owner_user_id:f.users['manager-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Year',term_length:'12',term_unit:'Months',recipient_email:'role-check@example.invalid',email_subject:'Synthetic reviewed plan',email_body:'Private role check. No message is sent.',due_date:'2026-12-10',action:'review',confirm_review:'yes'};
   let r=await request('/org-campaign-plans'+base,cookies['owner-a'],valid);assert.equal(r.status,303,await r.text());
   plan=(await q('SELECT * FROM organization_campaign_plans')).rows[0];assert.equal(plan.owner_user_id,f.users['manager-a']);
   const op=(await q('SELECT * FROM advertiser_sales_opportunities WHERE id=$1',[plan.sales_opportunity_id])).rows[0];assert.equal(op.account_owner_user_id,f.users['manager-a']);assert.equal(op.estimated_value,'1000.00');
   assert.equal((await q('SELECT assigned_user_id FROM advertiser_relationship_tasks WHERE id=$1',[plan.task_id])).rows[0].assigned_user_id,f.users['manager-a']);
   for(const name of ['owner-a','org-admin','district-admin','manager-a','platform','platform-admin']){r=await request(entry,cookies[name]);assert.equal(r.status,303);assert.match(r.headers.get('location'),new RegExp('/org-campaign-plans/'+plan.id+'\\?'));}
   assert.equal((await q('SELECT count(*)::int n FROM organization_campaign_plans')).rows[0].n,1);
   const mine=await(await request('/org-sponsors'+base+'&view=mine',cookies['manager-a'])).text();assert.match(mine,/Review outreach delivery and sponsor response/);assert.doesNotMatch(mine,/Synthetic restricted opportunity/);
   assert.deepEqual(await financial(),financialBefore,'Plan review does not change contracts, QR, events or placement responsibility');
   assert.deepEqual(reportTables(await(await request('/org-sales-reps'+base,cookies['owner-a'])).text()),repTablesBefore,'Native rep report counts and values stay unchanged');
  });
  await t.test('active platform admins can edit plans and manage the native sales team without school membership',async()=>{
   const route='/org-campaign-plans/'+plan.id+base;
   for(const name of ['platform','platform-admin']){
    assert.equal((await q('SELECT count(*)::int n FROM organization_users WHERE user_id=$1',[f.users[name]])).rows[0].n,0);
    const fields=hidden(await(await request(route,cookies[name])).text());
    const text='Draft checked by '+name;
    const r=await request(route,cookies[name],{...valid,...fields,action:'draft',email_body:text});assert.equal(r.status,303,await r.text());
    const saved=(await q('SELECT * FROM organization_campaign_plans WHERE id=$1',[plan.id])).rows[0];
    assert.equal(saved.email_body,text);assert.equal(saved.updated_by,f.users[name]);assert.equal(saved.owner_user_id,f.users['manager-a']);
    assert.equal(saved.sales_opportunity_id,plan.sales_opportunity_id);assert.equal(saved.task_id,plan.task_id);
    const repFields=hidden(await(await request('/org-sales-reps'+base,cookies[name])).text());
    assert.equal((await request('/org-sales-reps/reps'+base,cookies[name],{...repFields,name:'Synthetic rep created by '+name})).status,302);
   }
   assert.deepEqual(await financial(),financialBefore,'Platform edits preserve contract, QR, event and assignment records');
  });
  await t.test('role changes are enforced on an already open plan without losing the saved work',async()=>{
   const route='/org-campaign-plans/'+plan.id+base;
   const before=(await q('SELECT * FROM organization_campaign_plans WHERE id=$1',[plan.id])).rows[0];
   const fields=hidden(await(await request(route,cookies['manager-a'])).text());
   await q("UPDATE organization_users SET role='read_only' WHERE user_id=$1 AND organization_id=$2",[f.users['manager-a'],f.org]);
   assert.equal((await request(route,cookies['manager-a'],{...valid,...fields,action:'draft',email_body:'Must not save'})).status,403);
   const readOnly=await(await request(route,cookies['manager-a'])).text();assert.match(readOnly,/read-only access/);assert.doesNotMatch(readOnly,/>Save reviewed draft</);
   assert.deepEqual((await q('SELECT * FROM organization_campaign_plans WHERE id=$1',[plan.id])).rows[0],before);
   await q("UPDATE organization_users SET role='location_manager' WHERE user_id=$1 AND organization_id=$2",[f.users['manager-a'],f.org]);
   await q('UPDATE location_users SET is_active=false WHERE user_id=$1 AND organization_id=$2',[f.users['manager-a'],f.org]);
   assert.equal((await request(route,cookies['manager-a'])).status,404,'Rep assignment alone must not grant location access');
   assert.equal((await request(route,cookies['manager-a'],{...valid,...fields,action:'draft'})).status,404);
   await q('UPDATE location_users SET is_active=true WHERE user_id=$1 AND organization_id=$2',[f.users['manager-a'],f.org]);
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('new enterprise starts with native location creation and progresses to sponsorship setup',async()=>{
   const org=(await q("INSERT INTO organizations(name,organization_type,is_active) VALUES('Empty enterprise acceptance','School',true) RETURNING id")).rows[0].id;
   const uid=(await q("INSERT INTO users(name,email,password,role,account_status) SELECT 'New enterprise owner','new-enterprise@staging.example.invalid',password,'organization_user','active' FROM users WHERE id=$1 RETURNING id",[f.users['owner-a']])).rows[0].id;
   await q("INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES($1,$2,'owner',true)",[org,uid]);
   const cookie=await login('new-enterprise',org),home='/org-organization/'+org+'?organization_id='+org;
   const first=await(await request(home,cookie)).text();assert.match(first,/Add your first location/);assert.doesNotMatch(first,/Synthetic School A|Synthetic Duplicate Sponsor/);
   const locationLink=first.match(/href="([^\"]*\/org-location\/new[^\"]*)"/)[1].replaceAll('&amp;','&');
   let form=await request(locationLink,cookie);assert.equal(form.status,200);const formHtml=await form.text();assert.match(formHtml,/name="live_date"/);assert.match(formHtml,/ep-top-navigation/);
   const created=await request('/org-location/new',cookie,{...hidden(formHtml),organization_id:org,name:'First campus',location:'Naples, FL',description:'Disposable acceptance record',live_date:'2026-12-08'});
   assert.equal(created.status,302,await created.clone().text());
   const location=await request(created.headers.get('location'),cookie);assert.equal(location.status,200);assert.match(await location.text(),/ep-top-navigation/);
   const second=await(await request(home,cookie)).text();assert.doesNotMatch(second,/Add your first location/);assert.match(second,/Add your first sponsorship/);
   const placementLink=second.match(/href="([^\"]*\/org-opportunity\/new[^\"]*)"/)[1].replaceAll('&amp;','&');
   form=await request(placementLink,cookie);assert.equal(form.status,200);assert.match(await form.text(),/ep-top-navigation/);
   const loc=(await q('SELECT id FROM spaces WHERE organization_id=$1',[org])).rows[0].id;
   await q("INSERT INTO organization_opportunities(organization_id,space_id,title,price,status,is_active) VALUES($1,$2,'First placement',0,'Available',true)",[org,loc]);
   assert.doesNotMatch(await(await request(home,cookie)).text(),/Add your first location|Add your first sponsorship/);
   assert.deepEqual(await financial(),financialBefore,'setup does not create payments, QR activity or responsibilities');
  });
  await t.test('inactive platform accounts cannot use cached privileges in linked native reports',async()=>{
   const repPage=await request('/org-sales-reps'+base,cookies.platform);
   const fields=hidden(await repPage.text());
   await q("UPDATE users SET account_status='inactive' WHERE id=$1",[f.users.platform]);
   for(const route of ['/org-campaign-builder','/org-sponsors','/org-sales-reps','/org-revenue-pipeline','/org-operations'])assert.equal((await request(route+base,cookies.platform)).status,403,route+' must recheck active platform access');
   assert.equal((await request('/org-sales-reps/reps'+base,cookies.platform,{...fields,name:'Must not be created'})).status,403);
   await q("UPDATE users SET account_status='active',role='organization_user' WHERE id=$1",[f.users.platform]);
   for(const route of ['/org-campaign-builder','/org-sponsors','/org-sales-reps','/org-revenue-pipeline','/org-operations'])assert.equal((await request(route+base,cookies.platform)).status,403,route+' must reject a demoted platform session');
   assert.equal((await request('/org-sales-reps/reps'+base,cookies.platform,{...fields,name:'Must not be created'})).status,403);
   assert.equal((await q("SELECT count(*)::int n FROM organization_sales_reps WHERE name='Must not be created'")).rows[0].n,0);
   await q("UPDATE users SET role='super_admin' WHERE id=$1",[f.users.platform]);
   assert.equal((await request('/org-sales-reps'+base,cookies.platform)).status,200,'Restored active access still works');
  });
  if(process.env.VIVID_ENTERPRISE_PORTAL==='sandbox-replacement-v1')await t.test('public marketplace inquiry links to the reviewed sponsor and preserves one customer record',async()=>{
   // This fixture uses the real route transactions on the disposable DB.
   // Run it last instead of nesting transactions inside rollback-only cases.
   const inventory=(await q("INSERT INTO organization_opportunities(organization_id,space_id,title,category,description,price,pricing_unit,suggested_term_length,suggested_term_unit,status,is_active) VALUES($1,$2,'Launch handoff QA','Athletics','Synthetic inquiry',1500,'Per Year',1,'Years','Available',true) RETURNING id",[f.org,f.loc])).rows[0].id;
   const sponsorRecord=(await q("INSERT INTO advertisers(organization_id,name,contact_email,account_owner_user_id) VALUES($1,'Synthetic bulk advertiser','batch-test@staging.example.invalid',$2) RETURNING id",[f.org,f.users['owner-a']])).rows[0].id;
   const draft=await request('/org-campaign-builder/new'+base+'&inventory_id='+inventory+'&advertiser_id='+sponsorRecord,cookies['owner-a']);assert.equal(draft.status,200);
   const reviewed=await request('/org-campaign-plans'+base,cookies['owner-a'],{...hidden(await draft.text()),owner_user_id:f.users['owner-a'],quoted_price:'1500',estimated_total:'1500',pricing_unit:'Per Year',term_length:1,term_unit:'Years',recipient_email:'batch-test@staging.example.invalid',email_subject:'Synthetic bulk offer',email_body:'Synthetic offer link only.',due_date:'',action:'review',confirm_review:'yes',outreach_mode:'review',follow_up_mode:'manual',follow_up_days:5});
   assert.equal(reviewed.status,303,await reviewed.clone().text());
   const reviewedPlan=(await q('SELECT * FROM organization_campaign_plans WHERE organization_id=$1 AND advertiser_id=$2 AND inventory_id=$3',[f.org,sponsorRecord,inventory])).rows[0];assert.ok(reviewedPlan.sales_opportunity_id);
   assert.equal((await request('/org-marketplace'+base,cookies['owner-a'])).status,200);
   const slug=(await q('SELECT slug FROM organizations WHERE id=$1',[f.org])).rows[0].slug;
   const posted=await request('/advertise/'+slug+'/location/'+f.loc+'/opportunity/'+inventory+'/submit','',{business_name:'Synthetic bulk advertiser',contact_name:'Synthetic contact',email:'batch-test@staging.example.invalid',phone:'0000000000',destination_url:'https://example.invalid',approval_acknowledgement:'yes'});
   assert.ok([302,303].includes(posted.status),await posted.clone().text());
   const intake=(await q('SELECT id,created_advertiser_id FROM organization_advertising_requests WHERE opportunity_id=$1',[inventory])).rows[0];assert.equal(intake.created_advertiser_id,null,'Public inquiry does not silently merge names or emails');
   const intakePath='/org-advertising-request/'+intake.id+base,html=await(await request(intakePath,cookies['owner-a'])).text();assert.match(html,/Link this inquiry to a Campaign Builder sponsor/);
   const linkForm=html.match(/<form method="post" action="[^"]+link-sponsor[^"]*"[^>]*>[\s\S]*?<\/form>/i)[0],body={...hidden(linkForm),plan_id:reviewedPlan.id,confirm_identity:'yes'};
   const reader=await request(intakePath,cookies['reader-a']);assert.equal(reader.status,200);assert.doesNotMatch(await reader.text(),/Link existing sponsor/);
   const target='/org-advertising-request/'+intake.id+'/link-sponsor'+base;
   assert.equal((await request(target,cookies['reader-a'],body)).status,403);
   assert.equal((await request(target,cookies['owner-a'],body)).status,303);
   assert.equal((await q('SELECT created_advertiser_id FROM organization_advertising_requests WHERE id=$1',[intake.id])).rows[0].created_advertiser_id,sponsorRecord);
   assert.equal((await q('SELECT sales_stage FROM advertiser_sales_opportunities WHERE id=$1',[reviewedPlan.sales_opportunity_id])).rows[0].sales_stage,'Interested');
   assert.equal((await q('SELECT COUNT(*)::int n FROM advertisers WHERE organization_id=$1 AND name=$2',[f.org,'Synthetic bulk advertiser'])).rows[0].n,1);
   assert.equal((await q('SELECT status FROM organization_opportunities WHERE id=$1',[inventory])).rows[0].status,'Pending');
   assert.deepEqual(await financial(),financialBefore,'Linking an inquiry changes neither contracts nor scan activity');
  });
 }finally{if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
