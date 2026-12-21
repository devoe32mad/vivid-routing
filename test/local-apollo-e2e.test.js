'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('SJN-style reviewed workflow on a disposable database',async t=>{
 const db=new PGlite(),stores=[];
 const realFetch=global.fetch;
 const keys=['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV','NATIVE_TEST_COMPOSITION','APOLLO_COMPANY_SEARCH_KEY','VIVID_COMPANY_SEARCH_URL','VIVID_COMPANY_SEARCH_SERVICE_KEY','VIVID_REVIEWED_LAYOUT_ORGS','BASE_URL'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const password='disposable-native-role-check-'.repeat(3);
 Object.assign(process.env,{STAGING_QA_PASSWORD:password,SESSION_SECRET:password,RESEND_API_KEY:'re_synthetic_disabled',NODE_ENV:'production',NATIVE_TEST_COMPOSITION:'production'});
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
  await load('./migration/sponsor-discovery').apply(client);
  await load('./workflow/sponsor-queue').install(client);
  await load('./workflow/funding-search').install(client);
  await load('./workflow/sponsor-fit').install(client);
  await q("UPDATE organizations SET sponsor_discovery_enabled=true,sponsor_discovery_address='3000 53rd St SW, Naples, FL 34116' WHERE id=$1",[f.org]);
  process.env.APOLLO_COMPANY_SEARCH_KEY='synthetic-only';
  process.env.VIVID_COMPANY_SEARCH_URL='https://research.example.invalid/integrations/v1/company-search';
  process.env.VIVID_COMPANY_SEARCH_SERVICE_KEY='d'.repeat(64);
  let fundingCalls=0,ratingCalls=0;
  global.fetch=async(url,opts)=>{
   if(String(url)==='https://research.example.invalid/integrations/v1/sponsor-fit'){
     ratingCalls++;
     const {companies,placements}=JSON.parse(opts.body);
     return Response.json({results:companies.map(c=>({id:c.id,rating:3,reason:'Local services may reach families at this placement.',placementId:placements[0].id}))});
   }
   if(String(url)==='https://api.grants.gov/v1/api/search2'){
     fundingCalls++;
     const b=JSON.parse(opts.body);assert.deepEqual(b,{keyword:'STEM',oppStatuses:'posted|forecasted',rows:25,startRecordNum:0});
     return Response.json({errorcode:0,data:{oppHits:[{id:'100',title:'Federal STEM program',agencyName:'Agency',oppStatus:'posted',closeDate:'06/20/2099'},{id:'100',title:'Duplicate record',oppStatus:'posted'},{id:'101',title:'Expired record',oppStatus:'posted',closeDate:'12/01/2000'},{id:'102',title:'Next round',oppStatus:'forecasted'},{id:'103',title:'Archived notice',oppStatus:'archived'}]}});
   }
   if(String(url)==='https://research.example.invalid/integrations/v1/funding-search'){
     fundingCalls++;
     const {market,level,project}=JSON.parse(opts.body);assert.equal(market,'Naples, FL');assert.equal(opts.headers.authorization,'Bearer '+process.env.VIVID_COMPANY_SEARCH_SERVICE_KEY);
     if(project==='unavailable')return new Response('',{status:503});
     return Response.json({programs:[{title:level+' arts grant',funder:'Test agency',status:'unconfirmed',url:'https://agency.example.org/grants/arts',eligibility:'Confirm school status',summary:'Arts education',amount:'',deadline:''}]});
   }
   if(String(url)==='https://api.apollo.io/api/v1/mixed_companies/search'){
     const b=JSON.parse(opts.body);assert.deepEqual(b,{q_organization_keyword_tags:['restaurant'],organization_locations:['Naples, FL'],page:1,per_page:25});
     return Response.json({organizations:Array.from({length:25},(_,n)=>({id:'qa-org-'+n,name:'Mock business '+n,city:'Naples',state:'FL',industry:'Restaurant'})),accounts:[]});
   }
   assert.match(String(url),/^http:\/\/127\.0\.0\.1:/);return realFetch(url,opts);
  };
  process.env.VIVID_REVIEWED_LAYOUT_ORGS = String(f.org);
  process.env.BASE_URL = 'https://isolated.example.invalid';
  const orgSlug='synthetic-review-school';
  await q('UPDATE organizations SET slug=$1 WHERE id=$2',[orgSlug,f.org]);
  const placementIds = [];
  for (const name of ['Football test placement','Magazine test placement']) {
    placementIds.push((await q("INSERT INTO organization_opportunities(organization_id,space_id,title,price,pricing_unit,status,is_active) VALUES($1,$2,$3,1000,'Year','Available',true) RETURNING id",[f.org,f.loc,name])).rows[0].id);
  }
  const filename=path.join(root,'.native-workflow-roles.cjs'),native=new Module(filename,module);native.filename=filename;native.paths=Module._nodeModulePaths(root);
  native.require=name=>name==='pg'?{Pool:LocalPool}:name==='connect-pg-simple'?()=>TrackedStore:load(name);
  native._compile(require('./helpers/runtime-source')(prepared,root),filename);
  server=await new Promise(resolve=>{const s=native.exports.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+server.address().port;
  const request=async(route,cookie,body)=>{const r=await fetch(origin+route,{method:body?'POST':'GET',redirect:'manual',headers:{'x-forwarded-proto':'https',...(cookie?{cookie}:{}),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body?{body:new URLSearchParams(body)}:{})});await r.clone().arrayBuffer();return r;};
  const login=async(name,org)=>{const r=await request(org?'/org-login':'/login','',{email:name+'@staging.example.invalid',password,...(org?{organization_id:org}:{})});assert.equal(r.status,302,'native login: '+name);return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');};
  const cookies={};for(const n of ['platform','platform-admin'])cookies[n]=await login(n);for(const n of ['owner-a','org-admin','district-admin','manager-a','reader-a'])cookies[n]=await login(n,f.org);

 const own=cookies['owner-a'], baseQuery='?organization_id='+f.org, overview='/org-organization/'+f.org+baseQuery;
 const fields=body=>Object.fromEntries([...body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 const html=async(route,cookie=own)=>{const r=await request(route,cookie);const body=await r.text();assert.equal(r.status,200,route+': '+body.slice(0,180));return body;};
 const count=async(table,where='')=>Number((await q('SELECT count(*) AS n FROM '+table+' '+where)).rows[0].n);
 await t.test('logged-out SJN links return members and administrators to the selected workspace',async()=>{
   for(const dest of ['/org-funding'+baseQuery+'&location_id='+f.loc,'/org-campaign-builder'+baseQuery+'&section=onboarding']){
     const start=await request(dest);assert.equal(start.status,303);
     const entry=start.headers.get('location'),orgForm=await html(entry,'');
     const next=fields(orgForm);assert.equal(next.organization_id,String(f.org));assert.equal(next.return_to.replaceAll('&amp;','&'),dest);
     const member=await request('/org-login','',{...next,return_to:dest,email:'owner-a@staging.example.invalid',password});
     assert.equal(member.headers.get('location'),dest);assert.equal((await request(dest,member.headers.getSetCookie()[0].split(';')[0])).status,200);
     const adminEntry=orgForm.match(/href="([^"]+)">Platform administrator sign-in/)[1].replaceAll('&amp;','&');
     const adminForm=await html(adminEntry,'');assert.equal(fields(adminForm).return_to.replaceAll('&amp;','&'),dest);
     const admin=await request('/login','',{email:'platform@staging.example.invalid',password,return_to:dest});
     assert.equal(admin.headers.get('location'),dest);assert.equal((await request(dest,admin.headers.getSetCookie()[0].split(';')[0])).status,200);
   }
 });
 await t.test('funding uses saved geography, scopes saved results, handles outages, and reuses repeated searches',async()=>{
   const link='/org-funding'+baseQuery+'&location_id='+f.loc;
   const initial=await html(link);assert.match(initial,/Find funding/);assert.match(initial,/3000 53rd St SW/);
   const csrf=fields(initial).csrf;
   assert.equal((await request(link,own,{level:'local',project:'STEM'})).status,403);
   assert.equal((await request('/org-funding'+baseQuery+'&location_id='+f.foreignLoc,own)).status,403);
   const reader=cookies['reader-a'],readToken=fields(await html('/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory,reader)).csrf;
   assert.equal((await request(link,reader,{csrf:readToken,level:'local',project:'STEM'})).status,403);
   for(const level of ['local','state','federal']){
     const input={csrf,level,project:level==='federal'?'STEM':'arts',applicant:'Private school'};
     const r=await request(link,own,input);assert.equal(r.status,303,await r.text());
     const page=await html(r.headers.get('location'));
     if(level==='federal'){assert.match(page,/Federal STEM program/);assert.match(page,/Next round/);assert.doesNotMatch(page,/Duplicate record|Expired record|Archived notice/);}
     else{assert.match(page,new RegExp(level+' arts grant'));assert.match(page,/Confirm school status/);}
     const before=fundingCalls;await request(link,own,input);assert.equal(fundingCalls,before);
   }
   assert.equal(fundingCalls,3);
   const failed=await request(link,own,{csrf,level:'state',project:'unavailable'});
   assert.match(await html(failed.headers.get('location')),/could not complete this search/);
   const foreign=await request('/org-funding?organization_id='+f.foreignOrg,own);assert.equal(foreign.status,403);
   assert.equal(await count('organization_funding_searches'),4);
   await q("UPDATE spaces SET city='Toledo',state='OH' WHERE id=$1",[f.hiddenLoc]);
   const second=await html('/org-funding'+baseQuery+'&location_id='+f.hiddenLoc);
   assert.match(second,/Toledo, OH/);assert.doesNotMatch(second,/Collier County|Federal STEM program|local arts grant/);
   assert.equal((await request('/org-funding'+baseQuery+'&location_id='+f.hiddenLoc,cookies['manager-a'])).status,403);
 });
 await t.test('discovery prefills the organization address and persists 25 companies for review in provider order',async()=>{
  const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
  const form=await html(route);assert.match(form,/3000 53rd St SW/);assert.match(form,/value="Naples, FL"/);assert.match(form,/Find up to 25 companies/);
  const before=await count('advertisers'), plans=await count('organization_campaign_plans');
  const r=await request('/org-sponsor-searches'+baseQuery,own,{...fields(form),keywords:'restaurant',search_location:'Naples, FL',confirm_search:'yes'});
  assert.equal(r.status,303,await r.text());
  const result=await html(r.headers.get('location'));assert.match(result,/25 companies/);
  assert.ok(result.indexOf('Mock business 0')<result.indexOf('Mock business 4'));
  assert.equal(await count('organization_sponsor_candidates'),25);
  assert.equal(await count('advertisers'),before);assert.equal(await count('organization_campaign_plans'),plans);
 });
 await t.test('reviews local search around the saved campus, then returns 25 unique practices without outreach',async()=>{
  const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
  const preview=await html(route+'&local_request=dentists%20within%2010%20miles&radius=20');
  assert.match(preview,/Dentists<\/strong> within 10 miles of 3000 53rd St SW/);
  const form=preview.match(/<form method="post"[^>]*>[\s\S]*?Find up to 25 nearby businesses<\/button><\/form>/)[0];
  const before=await count('advertisers'),plans=await count('organization_campaign_plans');
  const reply=await request('/org-sponsor-searches'+baseQuery,own,fields(form));
  assert.equal(reply.status,303,await reply.text());
  const page=await html(reply.headers.get('location'));
  assert.match(page,/Caring Dentistry of Naples/i);assert.match(page,/4983 Golden Gate Pkwy/);assert.match(page,/0.6 mi/);assert.match(page,/25 companies/);
  assert.equal(await count('organization_sponsor_candidates',"WHERE provider='local-directory'"),25);
  assert.equal(await count('advertisers'),before);assert.equal(await count('organization_campaign_plans'),plans);
 });
 await t.test('sponsor ratings use saved facts and selected inventory, and are shared with readers after assessment',async()=>{
   const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
   const page=await html(route);assert.match(page,/data-sponsor-fit=/);
   const keys=[...new Set([...page.matchAll(/data-sponsor-fit="([^"]+)"/g)].map(m=>m[1]))];
   assert.ok(keys.length>=25);
   const endpoint='/org-sponsor-ratings'+baseQuery;
   const body={csrf:fields(page).csrf,inventory_id:f.inventory,keys:keys[0]};
   const post=async(cookie,input)=>{const r=await request(endpoint,cookie,input);assert.equal(r.status,200,await r.clone().text());return r.json();};
   const reader=cookies['reader-a'],readerPage=await html(route,reader);
   const readBody={...body,csrf:fields(readerPage).csrf};
   const fresh=await post(reader,readBody);assert.equal(fresh[keys[0]].rating,null);assert.equal(ratingCalls,0);
   const rated=await post(own,body);assert.equal(rated[keys[0]].rating,3);assert.ok(rated[keys[0]].placement);assert.equal(ratingCalls,1);
   assert.deepEqual(await post(reader,readBody),rated);assert.deepEqual(await post(own,body),rated);assert.equal(ratingCalls,1);
 });
 await t.test('reviewed Advertisers uses business type boxes, including empty categories and scoped drilldown',async()=>{
  const page=await html('/org-advertisers'+baseQuery);
  assert.match(page,/Advertisers by business type/);assert.match(page,/data-business-type="dentists"/);
  assert.match(page,/href="[^"]*all=1#advertiser-list"/);
  const all=await html('/org-advertisers'+baseQuery+'&all=1');
  assert.match(all,/id="advertiser-list-results"><div/);
  assert.doesNotMatch(all,/id="advertiser-list-results" hidden/);
  const dentists=await html('/org-advertisers'+baseQuery+'&category=dentists');assert.match(dentists,/aria-current="page"/);
 });
 await t.test('reviewed Overview toggles CRM off and on, returns to filtered Overview and preserves existing work',async()=>{
  const before=await count('advertiser_relationship_tasks'), route=overview+'&location_id='+f.loc+'&view=mine';
  let page=await html(route);assert.match(page,/data-today-work/);
  for(const next of [false,true]) {
   const controls=fields(page);
   assert.match(page,new RegExp('aria-checked="'+(!next)+'"'));
   const r=await request('/org-workflow-settings'+baseQuery+'&location_id='+f.loc,own,{...controls,crm_enabled:String(next)});
   assert.equal(r.status,303,await r.text());
   const back=new URL(r.headers.get('location'),'http://localhost');
   assert.equal(back.pathname,'/org-organization/'+f.org);assert.equal(back.searchParams.get('view'),'mine');assert.equal(back.searchParams.get('location_id'),String(f.loc));
   page=await html(back.pathname+back.search);
   assert.match(page,new RegExp('aria-checked="'+next+'"'));assert.equal(await count('advertiser_relationship_tasks'),before);
  }
 });
 await t.test('read-only member can view CRM state and sees their permitted campus in Campaign Builder',async()=>{
  const page=await html(overview,cookies['reader-a']);assert.match(page,/CRM On/);assert.doesNotMatch(page,/role="switch"/);
  const builder=await html('/org-campaign-builder'+baseQuery,cookies['reader-a']);
  assert.match(builder,/data-campaign-builder="review-reference"/);assert.doesNotMatch(builder,/Synthetic restricted campus|Synthetic foreign opportunity|Synthetic School B/);
 });
 await t.test('save and reopen a three-link draft, then remove the magazine option and preserve the custom introduction',async()=>{
  const main='/org-campaign-builder'+baseQuery;
  const picker=await html(main+'&section=inventory&inventory_id='+f.inventory);
  const option=id=>picker.match(new RegExp('value="('+id+':[0-9a-f]{64})"'))?.[1];
  const selections={additional_placement_2:option(placementIds[0]),additional_placement_3:option(placementIds[1])};
  assert.ok(selections.additional_placement_2&&selections.additional_placement_3);
  const path='/org-campaign-builder/new'+baseQuery+'&inventory_id='+f.inventory+'&advertiser_id='+f.sponsorIds[0];
  const page=await html(path+'&'+new URLSearchParams(selections));
  assert.match(page,/Choose up to 3 sponsorship opportunities/);
  const tasks=await count('advertiser_relationship_tasks'),ops=await count('advertiser_sales_opportunities');
  const values={...fields(page),...selections,action:'draft',email_subject:'Placement details',email_body:'My custom introduction',owner_user_id:String(f.users['owner-a']),estimated_total:'',quoted_price:'1000',pricing_unit:'Year',term_length:'1',term_unit:'Year',due_date:'',recipient_email:'qa@example.invalid'};
  const saved=await request('/org-campaign-plans'+baseQuery,own,values);
  const where=saved.headers.get('location');assert.equal(saved.status,303,await saved.text());await html(where);
  const readPlan=async()=>(await q('SELECT * FROM organization_campaign_plans WHERE organization_id=$1 AND inventory_id=$2 AND advertiser_id=$3',[f.org,f.inventory,f.sponsorIds[0]])).rows[0];
  let plan=await readPlan();assert.equal(plan.status,'Draft');assert.equal(plan.email_subject,'Placement details');
  assert.match(plan.email_body,/^My custom introduction/);
  const urls=body=>body.split('\n').filter(x=>x.startsWith('https://'));
  assert.equal(urls(plan.email_body).length,4);
  assert.deepEqual(plan.inventory_snapshot.placement_options.map(x=>x.inventory_id),placementIds);
  const again=await request(path,own);assert.equal(again.status,303);
  const reopen=await html(again.headers.get('location'));
  const update=await request('/org-campaign-plans/'+plan.id+baseQuery,own,{...values,...fields(reopen),email_body:plan.email_body,additional_placement_3:''});
  assert.equal(update.status,303,await update.text());plan=await readPlan();
  assert.equal(urls(plan.email_body).length,3);assert.deepEqual(plan.inventory_snapshot.placement_options.map(x=>x.inventory_id),[placementIds[0]]);assert.match(plan.email_body,/^My custom introduction/);
  assert.equal(await count('advertiser_relationship_tasks'),tasks);assert.equal(await count('advertiser_sales_opportunities'),ops);
  assert.equal(await count('organization_campaign_plans'),1);
 });
 await t.test('reviewed screens share the blue portal theme and sponsor actions have visible labels',async()=>{
  for(const path of ['/org-sponsors','/org-advertisers','/org-campaign-builder','/org-funding','/org-organization/'+f.org]){
   const result=await html(path+baseQuery);
   assert.equal(result.split('data-vivid-portal-styles').length,2,path);
   if(path==='/org-sponsors')assert.match(result,/<span class="wf-cta">Open sponsor record →<\/span>/);
  }
 });
 await t.test('campus queue fills 25 ready, refills from reserve, and respects pause and placement scope',async()=>{
  const queueApi='/org-sponsor-queue'+baseQuery;
  const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
  const entry='/org-campaign-builder'+baseQuery+'&section=search';
  const landing=await request(entry+'&inventory_id='+f.inventory,own);
  assert.equal(landing.status,302);
  const destination=landing.headers.get('location');assert.match(destination,/list=queue/);
  const initial=await html(destination);
  assert.equal((initial.match(/data-queue-action="review"/g)||[]).length,25);
  assert.match(initial,/25 ready · 25 in reserve/);
  assert.match(initial,/Customize search/);
  assert.match((await request(entry,own)).headers.get('location'),/list=queue/);
  assert.match(await html(entry+'&inventory_id='+f.inventory+'&sponsor_view=records'),/Your sponsor records/);
  const token=fields(initial).csrf;
  const action=async(name,values={},cookie=own)=>request(queueApi,cookie,{csrf:token,inventory_id:f.inventory,action:name,...values});
  const queue=load('./workflow/sponsor-queue'),k=[f.org,f.loc,'3000 53rd st sw, naples, fl 34116'];
  const read=()=>queue.state(q,k);
  const plans=await count('organization_campaign_plans'),sponsors=await count('advertisers');
  assert.equal((await action('auto')).status,303);
  let state=await read();assert.equal(state.ready.length,25);assert.equal(state.reserve,25);
  const ids=state.ready.map(x=>x.provider_id);
  assert.equal(new Set(ids).size,25);
  const ratingBody=new URLSearchParams({csrf:token,inventory_id:placementIds[0]});
  const queueKeys=ids.slice(0,5).map(id=>'local-directory:'+id);
  for(const key of queueKeys)ratingBody.append('keys',key);
  const queueRatings=await request('/org-sponsor-ratings'+baseQuery,own,ratingBody);
  assert.equal(queueRatings.status,200,await queueRatings.clone().text());
  const scores=await queueRatings.json();
  assert.ok(queueKeys.every(k=>scores[k].rating===3&&scores[k].placement==='Football test placement'));
  assert.ok(state.ready.every(x=>x.facts.miles<=10&&x.facts.address));
  assert.match(await html('/org-sponsor-discovery'+baseQuery+'&inventory_id='+placementIds[0]),/25 ready · 25 in reserve/);
  assert.equal(((await html(route)).match(/data-queue-action="review"/g)||[]).length,25);
  assert.equal((await action('check')).status,303);assert.deepEqual((await read()).ready.map(e=>e.provider_id),ids);
  const review=await action('review',{provider_id:ids[0]});
  assert.equal(review.status,303);assert.match(review.headers.get('location'),/org-sponsor-candidates\//);
  assert.equal((await read()).ready.length,25);
  assert.equal((await action('pause')).status,303);
  assert.equal((await action('skip',{provider_id:ids[0]})).status,303);
  assert.equal((await action('skip',{provider_id:ids[0]})).status,303);
  assert.equal((await action('auto')).status,303);
  state=await read();assert.equal(state.enabled,false);assert.equal(state.ready.length,24);assert.equal(state.reserve,25);
  assert.equal((await action('resume')).status,303);
  state=await read();assert.equal(state.ready.length,25);assert.equal(state.reserve,24);
  assert.ok(!state.ready.some(x=>x.provider_id===ids[0]));
  assert.equal((await action('review',{provider_id:ids[0]})).status,409);
  const selected=await action('review',{provider_id:ids[1]});
  const detail=await html(selected.headers.get('location'));
  const enroll=await request(selected.headers.get('location').replace('?', '/enroll?'),own,
    {...fields(detail),advertiser_id:'new',confirm_identity:'yes'});
  assert.equal(enroll.status,303,await enroll.text());
  state=await read();assert.equal(state.ready.length,25);assert.equal(state.reserve,23);
  assert.ok(!state.ready.some(x=>x.provider_id===ids[1]));
  // Consume reserve to just above the threshold, then exercise the actual next-refill action.
  await q("UPDATE organization_sponsor_queue_entries SET status='skipped' WHERE position IN (SELECT position FROM organization_sponsor_queue_entries WHERE organization_id=$1 AND location_id=$2 AND status='reserve' ORDER BY position LIMIT 18)",[f.org,f.loc]);
  assert.equal((await read()).reserve,5);
  assert.equal((await action('skip',{provider_id:ids[2]})).status,303);
  state=await read();assert.equal(state.ready.length,25);assert.equal(state.reserve,25);
  assert.deepEqual((await q("SELECT count(*)::int AS n FROM organization_sponsor_queues WHERE organization_id<>$1",[f.org])).rows,[{n:0}]);
  assert.equal(await count('advertisers'),sponsors+1);assert.equal(await count('organization_campaign_plans'),plans+1);
  assert.equal((await action('check',{inventory_id:f.foreignInventory||-1})).status>=400,true);
  // The remainder of this suite exercises independent native-workflow fixtures.
 });
 }finally{global.fetch=realFetch;if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
