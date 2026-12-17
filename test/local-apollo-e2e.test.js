'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{Module,createRequire}=require('node:module');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),load=createRequire(path.join(root,'package.json'));

test('SJN-style reviewed workflow on a disposable database',async t=>{
 const db=new PGlite(),stores=[];
 const realFetch=global.fetch;
 const keys=['STAGING_QA_PASSWORD','SESSION_SECRET','RESEND_API_KEY','NODE_ENV','NATIVE_TEST_COMPOSITION','APOLLO_COMPANY_SEARCH_KEY','VIVID_REVIEWED_LAYOUT_ORGS','BASE_URL'];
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
  await q("UPDATE organizations SET sponsor_discovery_enabled=true,sponsor_discovery_address='3000 53rd St SW, Naples, FL 34116' WHERE id=$1",[f.org]);
  process.env.APOLLO_COMPANY_SEARCH_KEY='synthetic-only';
  global.fetch=async(url,opts)=>{
   if(String(url)==='https://api.apollo.io/api/v1/mixed_companies/search'){
     const b=JSON.parse(opts.body);assert.deepEqual(b,{q_organization_keyword_tags:['restaurant'],organization_locations:['Naples, FL'],page:1,per_page:5});
     return Response.json({organizations:Array.from({length:5},(_,n)=>({id:'qa-org-'+n,name:'Mock business '+n,city:'Naples',state:'FL',industry:'Restaurant'})),accounts:[]});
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
 await t.test('discovery prefills the organization address and persists five companies for review in provider order',async()=>{
  const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
  const form=await html(route);assert.match(form,/3000 53rd St SW/);assert.match(form,/value="Naples, FL"/);assert.match(form,/Find 5 companies/);
  const before=await count('advertisers'), plans=await count('organization_campaign_plans');
  const r=await request('/org-sponsor-searches'+baseQuery,own,{...fields(form),keywords:'restaurant',search_location:'Naples, FL',confirm_search:'yes'});
  assert.equal(r.status,303,await r.text());
  const result=await html(r.headers.get('location'));assert.match(result,/5 companies/);
  assert.ok(result.indexOf('Mock business 0')<result.indexOf('Mock business 4'));
  assert.equal(await count('organization_sponsor_candidates'),5);
  assert.equal(await count('advertisers'),before);assert.equal(await count('organization_campaign_plans'),plans);
 });
 await t.test('reviews local search around the saved campus, then returns five unique practices without outreach',async()=>{
  const route='/org-sponsor-discovery'+baseQuery+'&inventory_id='+f.inventory;
  const preview=await html(route+'&local_request=dentists%20within%2010%20miles&radius=20');
  assert.match(preview,/Dentists<\/strong> within 10 miles of 3000 53rd St SW/);
  const form=preview.match(/<form method="post"[^>]*>[\s\S]*?Find 5 nearby businesses<\/button><\/form>/)[0];
  const before=await count('advertisers'),plans=await count('organization_campaign_plans');
  const reply=await request('/org-sponsor-searches'+baseQuery,own,fields(form));
  assert.equal(reply.status,303,await reply.text());
  const page=await html(reply.headers.get('location'));
  assert.match(page,/Caring Dentistry of Naples/i);assert.match(page,/4983 Golden Gate Pkwy/);assert.match(page,/0.6 mi/);assert.match(page,/5 companies/);
  assert.equal(await count('organization_sponsor_candidates',"WHERE provider='local-directory'"),5);
  assert.equal(await count('advertisers'),before);assert.equal(await count('organization_campaign_plans'),plans);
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
 }finally{global.fetch=realFetch;if(server)await new Promise(resolve=>server.close(resolve));for(const store of stores)store.close();await db.close();for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
