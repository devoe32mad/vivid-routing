'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite'),express=require('express'),session=require('express-session');
const {prepare}=require('../staging/prepare'),{bootstrap}=require('../staging/start'),campaign=require('../workflow/campaign-store');
const {mount}=require('../workflow/routes');
const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
test('discovery and reviewed suggestions preserve identity, scope, optional CRM and original drafts',async()=>{
 const db=new PGlite(),q=(s,p)=>p?db.query(s,p):db.exec(s).then(a=>a.at(-1)),client={query:q,release(){}},pool={connect:async()=>client};
 const prev=process.env.STAGING_QA_PASSWORD;process.env.STAGING_QA_PASSWORD='discovery-test-password-'.repeat(3);let server;
 try{
 await bootstrap(pool,prepare(require('node:path').resolve(__dirname,'..')));const f=await require('../staging/workflow-fixtures').seed(pool);
 const providers=require('../staging/discovery-provider').create(q),actualSearch=providers.companies.search,actualGenerate=providers.drafts.generate;let searches=0,generations=0;
 providers.companies.search=async x=>{searches++;return actualSearch(x);};providers.drafts.generate=async x=>{generations++;return actualGenerate(x);};
 const app=express();app.use(express.urlencoded({extended:false}));app.use(session({secret:'test-only',resave:false,saveUninitialized:false}));app.get('/fixture/:name',(req,res)=>{const n=req.params.name;req.session.orgUser={id:f.users[n],organization_id:n==='owner-b'?f.foreignOrg:f.org};res.send('ok');});mount(app,{q,pool,providers});
 server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const origin='http://127.0.0.1:'+server.address().port,cookies={};
 for(const n of ['owner-a','owner-b','manager-a','reader-a']){const r=await fetch(origin+'/fixture/'+n);await r.text();cookies[n]=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');}
 const get=async(n,path)=>{const r=await fetch(origin+path,{headers:{cookie:cookies[n]},redirect:'manual'});await r.clone().text();return r;},post=async(n,path,body)=>{const r=await fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie:cookies[n],'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});await r.clone().text();return r;};
 const base='?organization_id='+f.org,entry='/org-sponsor-discovery'+base+'&inventory_id='+f.inventory;
 const prefilled=await(await get('owner-a',entry+'&keywords=Dental')).text();assert.match(prefilled,/name="keywords" value="Dental"/);assert.match(prefilled,/Search keyword prefilled for review/);assert.equal(searches,0,'insight link opens the form, never starts a search');
 let html=await(await get('owner-a',entry)).text();assert.match(html,/Sample search only/);let search={...hidden(html),keywords:'Dental',search_location:'Naples, Florida',confirm_search:'yes'};
 const count=async table=>(await q('SELECT count(*)::int n FROM '+table)).rows[0].n,originalAds=await count('advertisers'),originalOps=await count('advertiser_sales_opportunities');
 assert.equal((await post('owner-a','/org-sponsor-searches'+base,{...search,csrf:'bad'})).status,403);assert.equal(searches,0);
 assert.equal((await get('owner-b',entry)).status,403);
 const ro=await(await get('reader-a',entry)).text();assert.match(ro,/read-only access/);assert.doesNotMatch(ro,/<button>Load sample/);
 assert.equal((await post('owner-a','/org-sponsor-searches'+base,search)).status,303);assert.equal(searches,1);
 assert.equal((await post('owner-a','/org-sponsor-searches'+base,search)).status,303);assert.equal(searches,1,'Repeated submit must not call paid provider twice');
 let candidates=(await q('SELECT * FROM organization_sponsor_candidates ORDER BY id')).rows;assert.equal(candidates.length,2);assert.equal(candidates[0].facts.name,candidates[1].facts.name);assert.notEqual(candidates[0].provider_id,candidates[1].provider_id);
 assert.equal(await count('advertisers'),originalAds,'Discovery alone cannot add CRM records');
 html=await(await get('owner-a',entry)).text();search={...search,...hidden(html)};await post('owner-a','/org-sponsor-searches'+base,search);assert.equal(await count('organization_sponsor_candidates'),2,'New search reuses stable provider IDs');assert.equal(searches,2);
 const candidate='/org-sponsor-candidates/'+candidates[0].id+base;
 html=await(await get('owner-a',candidate)).text();assert.match(html,/Dental services/);let enrollment={...hidden(html),advertiser_id:'new',confirm_identity:'yes'};
 // Explicit identity review required; no implicit name merge.
 assert.equal((await post('owner-a',candidate.split('?')[0]+'/enroll'+base,{...enrollment,confirm_identity:''})).status,400);
 let r=await post('owner-a',candidate.split('?')[0]+'/enroll'+base,enrollment);assert.equal(r.status,303,await r.text());const planPath=r.headers.get('location');
 const p=(await q('SELECT * FROM organization_campaign_plans')).rows[0];assert.equal(await count('advertisers'),originalAds+1);assert.equal(await count('advertiser_sales_opportunities'),originalOps);assert.equal(p.recipient_email,'');
 assert.equal((await post('owner-a',candidate.split('?')[0]+'/enroll'+base,enrollment)).status,303);assert.equal(await count('advertisers'),originalAds+1);assert.equal(await count('organization_campaign_plans'),1);
 assert.equal((await get('manager-a',planPath)).status,200,'New draft sponsor is scoped to its candidate location');
 html=await(await get('owner-a',planPath)).text();assert.match(html,/Sample assistance only/);let generate={...hidden(html),confirm_generate:'yes'};
 assert.equal((await post('owner-a','/org-campaign-plans/'+p.id+'/suggest'+base,generate)).status,303);assert.equal(generations,1);
 await post('owner-a','/org-campaign-plans/'+p.id+'/suggest'+base,generate);assert.equal(generations,1);
 let proposal=(await q('SELECT * FROM organization_outreach_proposals')).rows[0];assert.equal(proposal.status,'Complete');assert.equal((await q('SELECT email_body FROM organization_campaign_plans WHERE id=$1',[p.id])).rows[0].email_body,p.email_body,'Suggestion cannot overwrite the saved draft');
 html=await(await get('owner-a',planPath)).text();assert.match(html,/Use this draft/);const applyPath='/org-campaign-plans/'+p.id+'/suggestions/'+proposal.id+'/apply'+base;
 assert.equal((await post('owner-a',applyPath,{...generate,confirm_apply:''})).status,400);
 assert.equal((await post('owner-a',applyPath,{...generate,confirm_apply:'yes'})).status,303);
 let changed=(await q('SELECT * FROM organization_campaign_plans WHERE id=$1',[p.id])).rows[0];assert.equal(changed.version,p.version+1);assert.equal(changed.status,'Draft');assert.match(changed.email_body,/sample suggestion/);assert.equal(changed.owner_user_id,p.owner_user_id);assert.equal(changed.quoted_price,p.quoted_price);
 assert.equal((await post('owner-a',applyPath,{...generate,confirm_apply:'yes'})).status,409);
 // Read-only users cannot call assistance or enroll, even with their own valid session token.
 html=await(await get('reader-a',planPath)).text();const readerForm=hidden(html),beforeDenied=generations;
 assert.equal((await post('reader-a','/org-campaign-plans/'+p.id+'/suggest'+base,{...readerForm,confirm_generate:'yes'})).status,403);
 assert.equal((await post('reader-a','/org-sponsor-candidates/'+candidates[1].id+'/enroll'+base,{...readerForm,version:1,advertiser_id:'new',confirm_identity:'yes'})).status,403);assert.equal(generations,beforeDenied);
 assert.equal((await get('owner-b',candidate)).status,403);
 // Changed inventory invalidates suggestions, even if the plan version did not change.
 html=await(await get('owner-a',planPath)).text();generate={...hidden(html),confirm_generate:'yes'};await post('owner-a','/org-campaign-plans/'+p.id+'/suggest'+base,generate);proposal=(await q('SELECT * FROM organization_outreach_proposals ORDER BY id DESC')).rows[0];await q('UPDATE organization_opportunities SET price=1100 WHERE id=$1',[f.inventory]);
 assert.equal((await post('owner-a','/org-campaign-plans/'+p.id+'/suggestions/'+proposal.id+'/apply'+base,{...generate,confirm_apply:'yes'})).status,409);
 // CRM-off hides the CRM workspace but still creates the native opportunity/task on review.
 await q('INSERT INTO organization_workflow_settings(organization_id,crm_enabled) VALUES($1,false)',[f.org]);
 html=await(await get('owner-a',planPath)).text();const valid={...hidden(html),owner_user_id:changed.owner_user_id,quoted_price:changed.quoted_price,estimated_total:changed.estimated_total,pricing_unit:changed.pricing_unit,term_length:changed.term_length,term_unit:changed.term_unit,recipient_email:'checked@example.invalid',email_subject:'Reviewed terms',email_body:'Reviewed terms only',action:'review',confirm_review:'yes'};
 assert.equal((await post('owner-a','/org-campaign-plans/'+p.id+base,valid)).status,303);assert.equal(await count('advertiser_sales_opportunities'),originalOps+1);
 assert.equal((await q('SELECT status FROM organization_campaign_plans WHERE id=$1',[p.id])).rows[0].status,'Reviewed');
 // Enabling CRM and reviewing again retains the link, without a second opportunity or advertiser.
 await q('UPDATE organization_workflow_settings SET crm_enabled=true WHERE organization_id=$1',[f.org]);html=await(await get('owner-a',planPath)).text();assert.equal((await post('owner-a','/org-campaign-plans/'+p.id+base,{...valid,...hidden(html)})).status,303);assert.equal(await count('advertiser_sales_opportunities'),originalOps+1);
 const linked=(await q('SELECT * FROM organization_campaign_plans WHERE id=$1',[p.id])).rows[0];assert.ok(linked.sales_opportunity_id);assert.equal(await count('advertisers'),originalAds+1);
 // Failures have a durable, non-sensitive receipt and leave stored drafts alone.
 providers.companies.search=async()=>{throw Error('secret-provider-error');};html=await(await get('owner-a',entry)).text();await post('owner-a','/org-sponsor-searches'+base,{...search,...hidden(html)});html=await(await get('owner-a',entry)).text();assert.match(html,/Search could not finish/);assert.doesNotMatch(html,/secret-provider-error/);assert.equal(await count('organization_sponsor_candidates'),2);
 providers.drafts.generate=async()=>{throw Error('secret-provider-error');};html=await(await get('owner-a',planPath)).text();await post('owner-a','/org-campaign-plans/'+p.id+'/suggest'+base,{...hidden(html),confirm_generate:'yes'});html=await(await get('owner-a',planPath)).text();assert.match(html,/Your saved email has not changed/);assert.doesNotMatch(html,/secret-provider-error/);
 // Cross-location and revoked access fail even with a previously issued valid token.
 await q('UPDATE organization_opportunities SET space_id=$1 WHERE id=$2',[f.hiddenLoc,f.inventory]);assert.equal((await get('manager-a',candidate)).status,404);
 await q('UPDATE organization_users SET is_active=false WHERE user_id=$1',[f.users['manager-a']]);assert.equal((await get('manager-a',entry)).status,403);
 assert.equal(await count('contracts'),0);assert.equal(await count('events'),0);
 }finally{if(server)await new Promise(r=>server.close(r));await db.close();if(prev===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=prev;}
});

test('provider transports bound requests, preserve provenance and reject unsafe/invalid output',async()=>{
 const p=require('../workflow/discovery-providers');let calls=[];
 const companies=p.apollo({key:'test-key',fetcher:async(url,args)=>{calls.push({url,args});return new Response(JSON.stringify({organizations:[{id:'1',name:'Same Name',website_url:'https://example.com',industry:'dental',city:'Naples'},{id:'2',name:'Same Name',website_url:'javascript:alert(1)'},{id:'1',name:'Duplicate provider ID'}]}));}});
 const found=await companies.search(p.criteria({keywords:'dentists',search_location:'Naples, FL'}));assert.equal(found.length,2);assert.equal(found[1].facts.website,'');assert.equal(found[0].facts.business_type,'dental');assert.equal(calls[0].args.redirect,'error');const body=JSON.parse(calls[0].args.body);assert.equal(body.per_page,25);assert.deepEqual(body.organization_locations,['Naples, FL']);assert.equal(calls[0].args.headers['x-api-key'],'test-key');
 for(const u of ['http://example.com','https://127.0.0.1/','https://[::1]/','https://user:pass@example.com','https://x.internal/'])assert.equal(p.website(u),'');
 const drafts=p.openai({key:'test-key',fetcher:async(url,args)=>{calls.push({url,args});return new Response(JSON.stringify({id:'response-test',model:'gpt-4o-mini',status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({subject:'Hello',body:'Review this draft.',review_notes:['Confirm contact.']})}]}]}));}});
 assert.equal((await drafts.generate({name:'Company'})).subject,'Hello');const request=JSON.parse(calls[1].args.body);assert.equal(request.store,false);assert.equal(request.text.format.strict,true);assert.equal(request.max_output_tokens,2400);assert.equal(request.tools,undefined);
 await assert.rejects(()=>p.openai({key:'test',fetcher:async()=>new Response(JSON.stringify({status:'incomplete',output:[]}))}).generate({}),/Incomplete/);
 assert.throws(()=>p.proposal({subject:'Header\nInjection',body:'x',review_notes:[]}));assert.throws(()=>p.criteria({keywords:'',search_location:'FL'}));assert.throws(()=>p.normalize([{name:'Missing provider identity'}]));
});


test('Apollo account results retain organization identity without merging duplicate names',()=>{
 const {apolloCompanies}=require('../workflow/discovery-providers');
 const rows=apolloCompanies({organizations:[{id:'org-1',name:'Same name',industry:'Dental'}],accounts:[{id:'account-91',organization_id:'org-1',name:'Same name'},{id:'account-92',organization_id:'org-2',name:'Same name',industry:'Restaurants'}]});
 assert.deepEqual(rows.map(r=>r.provider_id),['org-1','org-2']);
 assert.equal(rows[1].facts.business_type,'Restaurants');
 assert.equal(apolloCompanies({accounts:[{id:'account-99',organization_id:'org-1',name:'Same name'}]})[0].provider_id,rows[0].provider_id);
 assert.deepEqual(apolloCompanies({accounts:[]}),[]);
 assert.throws(()=>apolloCompanies({accounts:[{id:'account-only',name:'Missing organization'}]}),/identity/);
 assert.throws(()=>apolloCompanies({organizations:{},accounts:[]}),/response/);
 assert.throws(()=>apolloCompanies({organizations:Array.from({length:26},(_,i)=>({id:String(i),name:'Company'}))}),/results/);
});

test('native live discovery is explicitly enabled, never configured in a staging runtime and never sends on startup',async()=>{
 const {create}=require('../workflow/live-providers');
 const env={NODE_ENV:'production',VIVID_NATIVE_WORKFLOW:'production-v1',APOLLO_API_KEY:'fictional-apollo-test',OPENAI_API_KEY:'fictional-openai-test'};
 let calls=0;
 const fetcher=async url=>{calls++;assert.match(url,/^https:\/\/api\.apollo\.io\//);return new Response(JSON.stringify({organizations:[{id:'fictional-company',name:'Synthetic company'}]}));};
 assert.deepEqual(create(env,{fetcher}),{});
 for(const flag of ['VIVID_STAGING','STAGING_QA_PASSWORD','STAGING_ACCESS_SECRET','INVITATION_TEST_MODE'])assert.throws(()=>create({...env,VIVID_SPONSOR_DISCOVERY_MODE:'live-v1',[flag]:'synthetic'},{fetcher}),/separately approved/);
 assert.throws(()=>create({...env,VIVID_SPONSOR_DISCOVERY_MODE:'live-v1',OPENAI_API_KEY:''},{fetcher}),/missing an approved/);
 assert.throws(()=>create({...env,VIVID_SPONSOR_DISCOVERY_MODE:'unknown'},{fetcher}),/Unknown/);
 const p=create({...env,VIVID_SPONSOR_DISCOVERY_MODE:'live-v1'},{fetcher});
 assert.equal(p.companies.mode,'live');assert.equal(p.drafts.mode,'live');assert.equal(p.outreach,undefined);assert.equal(calls,0);
 const rows=await p.companies.search({keywords:'dentist',location:'Test city',limit:25,page:1});assert.equal(rows[0].provider_id,'fictional-company');assert.equal(calls,1);
});
