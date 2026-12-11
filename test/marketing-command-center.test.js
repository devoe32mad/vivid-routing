"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {dateRange,summarize,renderCommandCenter,recommendations,intelligenceRecommendations}=require("../marketing-command-center");
const {registerMarketingCommandCenterRoutes}=require("../marketing-command-center-routes");
function harness({q,scope={organizationId:2},env={}}={}){
  const routes={};
  const login=(req,res,next)=>req.session?.user?next():res.status(401).send("Login required");
  const permission=key=>{assert.equal(key,"manage_advertisers");return (req,res,next)=>req.session?.orgUser?next():res.status(403).send("Permission required");};
  registerMarketingCommandCenterRoutes({app:{get:(path,...fns)=>routes[path]=fns,post:(path,...fns)=>routes["POST "+path]=fns},q,page:(_,b)=>b,orgPage:(_,b)=>b,organizationNav:()=>"",requireLogin:login,requireOrganizationPermission:permission,getOrganizationScope:async()=>scope,env});
  return async(path,req)=>{req.query||={};req.body||={};const res={code:200,status(code){this.code=code;return this;},send(body){this.body=body;return this;},redirect(location){this.code=302;this.location=location;return this;}};const stack=routes[path];let i=0;const next=()=>stack[i++]?.(req,res,next);await next();return res;};
}
const userPath="/admin/marketing-command-center",orgPath="/org-marketing-command-center/advertiser/:advertiserId";
const economicsPath="POST /admin/marketing-command-center/economics";
// Native campaign ownership and subscription lookups require the original
// placement tables even in a payment-only fixture. Keep them empty here.
const nativePlacementFixture=`CREATE TABLE users(id INT PRIMARY KEY,advertiser_customer_id INT,email TEXT);
CREATE TABLE spaces(id INT PRIMARY KEY,user_id INT,name TEXT,location TEXT);
CREATE TABLE qr_codes(id INT PRIMARY KEY,space_id INT,name TEXT,description TEXT);
CREATE TABLE qr_campaigns(qr_id INT,campaign_id INT,is_active BOOLEAN);
CREATE TABLE organization_advertising_requests(id INT PRIMARY KEY,organization_id INT,created_vivid_user_id INT,created_qr_id INT,email TEXT,status TEXT);`;

test("dates reject invalid calendar dates, arrays, reversed and oversized periods",()=>{
  for(const query of [{from:"2026-02-30"},{from:["2026-01-01"]},{from:"2026-09-03",to:"2026-09-01"},{from:"2020-01-01",to:"2026-01-01"}])assert.throws(()=>dateRange(query));
  assert.deepEqual(dateRange({},new Date("2026-09-22T12:00:00Z")),{from:"2026-08-24",to:"2026-09-22"});
});
test("Square evidence remains a subset, and suggestions do not authorize budget changes",()=>{
  const rows=[{id:3,name:"Offer",conversions:2,conversion_value:100,square_conversions:1,square_value:40}];
  assert.equal(summarize(rows).conversion_value,100);
  assert.match(recommendations(rows,{kind:"advertiser"})[0].reason,/does not establish incremental lift/);
});
test("anonymous and unprivileged enterprise requests perform no database reads",async()=>{
  const run=harness({q:()=>{throw Error("Unexpected DB");}});
  assert.equal((await run(userPath,{session:{}})).code,401);
  assert.equal((await run(orgPath,{session:{}})).code,403);
});
test("margin setup is CSRF-protected, owner-scoped and supports not sure",async()=>{
  const calls=[],run=harness({q:async(sql,args=[])=>{calls.push({sql,args});return {rows:[]};}}),session={user:{id:7},marketingEconomicsCsrf:"safe",marketingReturn:{from:"2026-09-01",to:"2026-09-22"}};
  assert.equal((await run(economicsPath,{session,body:{csrf:"wrong",gross_margin_pct:"40",action:"save"}})).code,403);assert.equal(calls.length,0);
  const saved=await run(economicsPath,{session,body:{csrf:"safe",gross_margin_pct:"40",action:"save"}});assert.equal(saved.code,302);assert.match(saved.location,/economics=saved/);assert.deepEqual(calls.at(-1).args,[7,40]);
  await run(economicsPath,{session,body:{csrf:"safe",action:"unknown"}});assert.deepEqual(calls.at(-1).args,[7,null]);
});
test("invalid drill-down queries and enterprise private-account requests fail before database reads",async()=>{
  const run=harness({q:()=>{throw Error("Unexpected DB");}});
  for(const query of [{platform:"unknown"},{platform:["vivid"]},{platform:"google_ads",campaign:"1:99<script>"}])assert.equal((await run(userPath,{session:{user:{id:7}},query})).code,400);
  assert.equal((await run(orgPath,{session:{orgUser:{id:4}},params:{advertiserId:8},query:{platform:"google_ads"}})).code,403);
});
test("organic content is an accepted dashboard platform",async()=>{
  const run=harness({q:async()=>({rows:[]})});
  const res=await run(userPath,{session:{user:{id:7}},query:{platform:"organic",from:"2026-09-01",to:"2026-09-22"}});
  assert.equal(res.code,200);assert.match(res.body,/Organic Content Performance/);
});
test("advertiser identity comes from session even for admin and ignores supplied owner",async()=>{
  const calls=[],run=harness({q:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}});
  const res=await run(userPath,{session:{user:{id:7,role:"super_admin"}},query:{user_id:999,from:"2026-09-01",to:"2026-09-22"}});
  const metrics=calls.find(c=>/WHERE \(c.user_id=\$1/.test(c.sql));
  assert.equal(res.code,200);assert.ok(metrics);assert.deepEqual(metrics.params,[7,"2026-09-01","2026-09-22"]);assert.equal(calls.some(c=>(c.params||[]).includes(999)),false);
});
test("foreign advertiser is rejected before any metric or merchant reads",async()=>{
  const calls=[],run=harness({q:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}});
  const res=await run(orgPath,{session:{orgUser:{id:4}},params:{advertiserId:99},query:{organization_id:999}});
  assert.equal(res.code,404);assert.equal(calls.length,1);assert.deepEqual(calls[0].params,[99,2]);
});
test("enterprise metric query has both boundaries and never reads Square account data",async()=>{
  const calls=[],run=harness({env:{SQUARE_PRODUCTION_ENABLED:"true",GOOGLE_ADS_OBSERVATION_ENABLED:"true"},q:async(sql,params)=>{calls.push({sql,params});return {rows:calls.length===1?[{id:8,name:"Advertiser",organization_name:"Enterprise"}]:[]};}});
  const res=await run(orgPath,{session:{orgUser:{id:4}},params:{advertiserId:8},query:{from:"2026-09-01",to:"2026-09-22"}});
  assert.equal(res.code,200);assert.equal(calls.length,2);assert.match(calls[1].sql,/c.organization_id=\$1 AND c.advertiser_id=\$2/);assert.deepEqual(calls[1].params,[2,8,"2026-09-01","2026-09-22"]);
  assert.doesNotMatch(res.body,/integrations\/square\/production\/customers/);
  assert.doesNotMatch(calls.map(c=>c.sql).join(" "),/google_ads_private/);
});
test("unbuilt connectors remain planned, Meta is connectable, and customer content is escaped",()=>{
  const html=renderCommandCenter({title:"<script>secret</script>",scope:{kind:"advertiser",userId:7},range:{from:"2026-09-01",to:"2026-09-22"},campaigns:[{id:3,name:'<img src=x onerror=alert(1)>',clicks:2}],squareStatus:"Not enabled"});
  assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/LinkedIn Ads/);assert.match(html,/Awaiting application setup/);assert.match(html,/TikTok Ads/);assert.match(html,/Next integration/);assert.match(html,/YouTube Analytics/);assert.match(html,/Paid YouTube campaigns remain in Google Ads/);assert.match(html,/ChatGPT Ads/);assert.match(html,/Planned/);assert.match(html,/POS and sales verification are preserved outside this marketing-platform view/);assert.match(html,/data-platform="meta"/);
  assert.match(html,/mcc-platform-logo/);assert.match(html,/aria-label="Google Ads"/);assert.match(html,/aria-label="Pinterest"/);assert.doesNotMatch(html,/>X Ads</);
  assert.equal((html.match(/Facebook &amp; Instagram paid media/g)||[]).length,1);
  assert.match(html,/Connect another platform/);assert.match(html,/Connected platforms load automatically whenever you sign in/);assert.match(html,/Connect platform/);
});
test("connected LinkedIn evidence appears in the main command center",()=>{
  const range={from:"2026-09-01",to:"2026-09-22"};
  const linkedinEvidence={connections:[{id:5,account_name:"Vivid LinkedIn",account_id:"557716005",currency_code:"USD",status:"connected",last_synced_at:new Date()}],rows:[{connection_id:5,campaign_id:"9",campaign_name:"Decision Makers",currency_code:"USD",impressions:"100",clicks:"12",link_clicks:"8",cost_micros:"12345678",conversions:"1",leads:"2",conversion_value:"45.5"}]};
  const html=renderCommandCenter({title:"Account",scope:{kind:"advertiser",userId:1},range,campaigns:[],squareStatus:"Not connected",linkedinEvidence,linkedinEnabled:true});
  assert.match(html,/Automatic hourly sync/);
  assert.match(html,/1 campaigns with reporting · 1 accounts/);
  assert.match(html,/>Paid media</);
  assert.match(html,/platform=paid_media/);
  const setup=html.match(/<section class="mcc-setup"[\s\S]*?<\/section>/)?.[0]||"";
  assert.match(setup,/Connect another platform/);
  assert.match(setup,/Google Ads/);
  assert.doesNotMatch(setup,/LinkedIn Ads/);
  assert.doesNotMatch(setup,/Manage connection/);
});
test("AI recommendations identify customer, anonymous cohort and external evidence",()=>{
  const scope={kind:"advertiser",userId:7};
  const benchmark={available:true,organizationCount:12,campaignCount:34,confidence:"Medium",privacy:"Only aggregate distributions are shown.",aiInterpretation:{opportunityMetric:"conversionRate",opportunityPercentile:21,recommendation:"Improve the conversion path before increasing spend."}};
  const items=intelligenceRecommendations([{id:1,name:"Offer",clicks:8,conversions:0}],benchmark,scope);
  assert.equal(items.some(item=>item.source==="Vivid benchmark"),true);
  assert.equal(items.some(item=>item.source==="External guidance"),true);
  assert.equal(JSON.stringify(items).includes("12 organizations"),true);
  assert.equal(JSON.stringify(items).includes("Only aggregate distributions"),true);
});
test("AI recommendation cards render evidence, confidence and limitations safely",()=>{
  const html=renderCommandCenter({title:"Account",scope:{kind:"advertiser",userId:7},range:{from:"2026-09-01",to:"2026-09-22"},campaigns:[{id:1,name:"Offer",clicks:8,conversions:0}],squareStatus:"Not connected",aiVisible:true,benchmark:{available:true,organizationCount:12,campaignCount:34,confidence:"Medium",privacy:'<script>private</script>',aiInterpretation:{opportunityMetric:"conversionRate",opportunityPercentile:21,recommendation:"Improve the conversion path."}}});
  assert.match(html,/AI performance recommendations/);
  assert.match(html,/Why Vivid suggested this/);
  assert.match(html,/Anonymous Vivid cohort/);
  assert.match(html,/Open official source/);
  assert.doesNotMatch(html,/<script>private/);
});
test("AI recommendation cards rank cross-platform actions and show an approval-safe next step",()=>{
  const fresh=new Date().toISOString(),connection=(id,name)=>({id,account_name:name,currency_code:"USD",status:"connected",last_synced_at:fresh,last_error:""}),evidence=(id,cost)=>({connections:[connection(id,"Account")],rows:[{connection_id:id,impressions:5000,clicks:100,cost_micros:cost,conversions:2,conversion_value:50}]});
  const html=renderCommandCenter({title:"Account",scope:{kind:"advertiser",userId:7},range:{from:"2026-09-01",to:"2026-09-22"},campaigns:[],squareStatus:"Not connected",aiVisible:true,googleEvidence:evidence(1,50000000),googleEnabled:true,linkedinEvidence:evidence(2,100000000),linkedinEnabled:true});
  assert.match(html,/Medium priority/);assert.match(html,/Recommended next step/);assert.match(html,/controlled traffic test/);assert.match(html,/No campaign, bid, budget or spending change is made without review and approval/);
});
test("real PostgreSQL aggregation excludes other owners, organizations, test campaigns and out-of-period events",async()=>{
  const {PGlite}=require("@electric-sql/pglite"),db=new PGlite();
  try{
    await db.exec(nativePlacementFixture+`CREATE TABLE organizations(id INT PRIMARY KEY,name TEXT);
      CREATE TABLE advertisers(id INT PRIMARY KEY,organization_id INT,name TEXT,is_active BOOLEAN);
      CREATE TABLE campaigns(id INT PRIMARY KEY,name TEXT,user_id INT,organization_id INT,advertiser_id INT,is_test BOOLEAN);
      CREATE TABLE events(id INT PRIMARY KEY,campaign_id INT,type TEXT,value NUMERIC,created_at TIMESTAMP,square_payment_key TEXT);
      INSERT INTO organizations VALUES(2,'School'); INSERT INTO advertisers VALUES(8,2,'Shop',true);
      INSERT INTO campaigns VALUES(1,'Own',7,2,8,false),(2,'Other owner',9,2,9,false),(3,'Other enterprise',7,3,8,false),(4,'Test',7,2,8,true);
      INSERT INTO events VALUES(1,1,'conversion',40,'2026-09-01','payment'),(2,1,'conversion',60,'2026-09-22 23:59:59',NULL),
        (3,1,'conversion',999,'2026-09-23',NULL),(4,2,'conversion',200,'2026-09-15',NULL),
        (5,3,'conversion',300,'2026-09-15',NULL),(6,4,'conversion',1000,'2026-09-15',NULL);`);
    await db.exec('ALTER TABLE events ADD COLUMN qr_id INT');
    const results=[],run=harness({q:async(sql,params)=>{const result=await db.query(sql,params);if(sql.includes('GROUP BY')&&sql.includes('FROM campaigns c'))results.push(result.rows);return result;}});
    const query={from:"2026-09-01",to:"2026-09-22"};
    const own=await run(userPath,{session:{user:{id:7}},query});
    assert.equal(own.code,200);assert.deepEqual(results[0].map(r=>r.id),[1,3]);assert.equal(summarize(results[0]).conversion_value,400);
    const org=await run(orgPath,{session:{orgUser:{id:4}},params:{advertiserId:8},query});
    assert.equal(org.code,200);assert.deepEqual(results[1].map(r=>r.id),[1]);assert.equal(summarize(results[1]).conversion_value,100);assert.equal(summarize(results[1]).square_value,40);
    // Older deployments may not yet have Square's optional projection column.
    await db.exec('ALTER TABLE events DROP COLUMN square_payment_key');
    assert.equal((await run(userPath,{session:{user:{id:7}},query})).code,200);
  }finally{await db.close();}
});
test("startup installers compose against the real server without starting it",()=>{
  const fs=require('fs'),os=require('os'),path=require('path'),{execFileSync}=require('child_process');
  const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'vivid-command-center-'));
  try{
    const installers=['install-public-marketplace-redirect.js','install-ai-insights-performance.js','install-performance-center.js','install-vivid-intelligence.js','install-ai-readiness.js','install-marketplace-campaign-builder.js','install-google-ads-observation.js','install-marketing-command-center.js','install-google-ads-readonly.js'];
    for(const file of ['server.js',...installers])fs.copyFileSync(path.join(root,file),path.join(tmp,file));
    for(const file of installers)execFileSync(process.execPath,[path.join(tmp,file)],{stdio:'pipe'});
    const source=fs.readFileSync(path.join(tmp,'server.js'),'utf8'),{install}=require('../install-marketing-command-center');
    assert.equal(install(source),source);assert.equal(require('../install-google-ads-readonly').install(source),source);assert.match(source,/registerGoogleAdsReadOnlyRoutes\(\{app,q,pool,page,requireLogin\}\)/);assert.match(source,/registerMarketingCommandCenterRoutes\(\{/);
    execFileSync(process.execPath,['--check',path.join(tmp,'server.js')],{stdio:'pipe'});
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test("account selection is restricted, remembered, and never reads another user's private ad connections",async()=>{
  const calls=[];
  const q=async(sql,params)=>{calls.push({sql,params});
    if(sql.startsWith("SELECT id,name FROM users"))return {rows:[{id:1,name:"Owner"},{id:17,name:"Square <pilot>"}]};
    if(sql.includes("SELECT expires_at"))return {rows:[{expires_at:"2027-01-01"}]};
    if(sql.includes("SELECT status,last_success"))return {rows:[{status:"ok",last_success:"2026-09-24"}]};
    if(sql.includes("SELECT l.payment"))return {rows:[1,2,3].map(id=>({payment:{id:String(id),status:"COMPLETED",total:{amount:100,currency:"USD"}},refunds:[]}))};
    if(sql.includes("FROM campaigns c"))return {rows:[{id:66,name:"Pilot",square_conversions:2,square_value:2,conversions:2,conversion_value:2}]};
    return {rows:[]};};
  const run=harness({q,env:{SQUARE_PRODUCTION_ENABLED:"true"}}),session={user:{id:1,role:"super_admin"}};
  let res=await run(userPath,{session,query:{account:"17",platform:"square"}});
  assert.equal(res.code,200);assert.equal(session.marketingAccountId,17);
  assert.match(res.body,/Square &lt;pilot&gt; · Account 17/);assert.match(res.body,/3 USD/);assert.match(res.body,/2 USD/);
  assert.match(res.body,/customers\/17\/sales/);assert.match(res.body,/account=17/);
  assert.ok(calls.filter(c=>/FROM campaigns c|square_production/.test(c.sql)).every(c=>c.params[0]===17));
  assert.ok(calls.every(c=>!/google_ads_private|meta_ads_private/.test(c.sql)));
  calls.length=0;res=await run(userPath,{session,query:{}});assert.equal(res.code,200);assert.match(res.body,/Account 17/);
  assert.doesNotMatch(res.body,/data-platform="google_ads"|data-platform="meta"/);
  res=await run(userPath,{session,query:{account:"1"}});assert.equal(res.code,200);assert.equal(session.marketingAccountId,1);
  for(const role of ["customer","admin","advertiser"]){calls.length=0;
    assert.equal((await run(userPath,{session:{user:{id:1,role}},query:{account:"17"}})).code,403);assert.equal(calls.length,0);
  }
  for(const account of [["17"],"17x","0"]){calls.length=0;assert.equal((await run(userPath,{session,query:{account}})).code,400);assert.equal(calls.length,0);}
  calls.length=0;assert.equal((await run(userPath,{session,query:{account:"999"}})).code,404);assert.equal(calls.length,1);
  calls.length=0;assert.equal((await run(userPath,{session,query:{account:"17",platform:"google_ads"}})).code,403);assert.equal(calls.length,1);
});

test("Square totals query isolates merchant, dates, refunds and currencies in PostgreSQL",async()=>{
  const {PGlite}=require("@electric-sql/pglite"),db=new PGlite();
  try {
    await db.exec(nativePlacementFixture+`CREATE TABLE campaigns(id INT PRIMARY KEY,name TEXT); CREATE TABLE events(id INT PRIMARY KEY,qr_id INT,campaign_id INT,type TEXT,value NUMERIC,created_at TIMESTAMP); CREATE TABLE square_production_connections(customer_id INT,merchant_id TEXT,expires_at TIMESTAMPTZ);
      CREATE TABLE square_production_sync(customer_id INT,status TEXT,last_success TIMESTAMPTZ);
      CREATE TABLE square_production_ledger(customer_id INT,merchant_id TEXT,payment JSONB,refunds JSONB);
      INSERT INTO square_production_connections VALUES(17,'current','2027-01-01');
      INSERT INTO square_production_sync VALUES(17,'ok','2026-09-24');`);
    const insert=async(customer,merchant,id,date,currency,amount,status="COMPLETED",refunds=[])=>db.query('INSERT INTO square_production_ledger VALUES($1,$2,$3,$4)',[customer,merchant,JSON.stringify({id,created_at:date,status,total:{currency,amount}}),JSON.stringify(refunds)]);
    await insert(17,'current','a','2026-09-22T12:00:00Z','USD',300,["COMPLETED"][0],[{payment_id:'a',status:'COMPLETED',amount:{currency:'USD',amount:100}},{payment_id:'a',status:'PENDING',amount:{currency:'USD',amount:100}}]);
    await insert(17,'current','b','2026-09-22T12:00:00Z','CAD',500);
    await insert(17,'old','c','2026-09-22T12:00:00Z','USD',99900);
    await insert(2,'current','d','2026-09-22T12:00:00Z','USD',99900);
    await insert(17,'current','e','2026-08-01T12:00:00Z','USD',99900);
    await insert(17,'current','f','2026-09-22T12:00:00Z','USD',99900,'PENDING');
    const run=harness({env:{SQUARE_PRODUCTION_ENABLED:"true"},q:(sql,params)=>sql.includes('FROM campaigns c')?Promise.resolve({rows:[]}):db.query(sql,params)});
    const res=await run(userPath,{session:{user:{id:17}},query:{platform:'square',from:'2026-09-01',to:'2026-09-24'}});
    assert.equal(res.code,200);assert.match(res.body,/3 USD · 5 CAD/);assert.match(res.body,/2 USD · 5 CAD/);assert.doesNotMatch(res.body,/999/);
  }finally{await db.close();}
});
