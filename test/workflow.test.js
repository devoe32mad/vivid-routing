'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const express=require('express'),session=require('express-session');
const {prepare}=require('../staging/prepare'),{bootstrap}=require('../staging/start');
const {mount}=require('../workflow/routes'),{load,sum,money}=require('../workflow/data'),{access}=require('../workflow/access');

test('workflow uses native records with scoped links, safe writes, optional CRM and preserved responsibilities',async()=>{
 const db=new PGlite();const client={query:(s,p)=>p?db.query(s,p):db.exec(s).then(a=>a.at(-1)),release(){}};
 const pool={connect:async()=>client},q=client.query;
 const previous=process.env.STAGING_QA_PASSWORD;process.env.STAGING_QA_PASSWORD='synthetic-test-password-'.repeat(3);
 let server;
 try{
 await bootstrap(pool,prepare(require('node:path').resolve(__dirname,'..')));const f=await require('../staging/workflow-fixtures').seed(pool);
 assert.deepEqual(await require('../staging/workflow-fixtures').seed(pool),f,'Fixture restart is idempotent');
 const app=express();app.use(express.urlencoded({extended:false}));app.use(session({secret:'local-http-test-only',resave:false,saveUninitialized:false}));
 // Only this disposable test server has a session fixture endpoint. Production uses native login.
 app.get('/fixture/:name',(req,res)=>{const name=req.params.name;req.session.orgUser={id:f.users[name],organization_id:name==='owner-b'?f.foreignOrg:f.org,organization_role:'owner'};res.send('ok');});
 app.get('/fixture-token',(req,res)=>res.json({csrf:req.session.workflowCsrf}));
 mount(app,{q,pool});server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const origin='http://127.0.0.1:'+server.address().port;
 const cookies={};for(const name of ['owner-a','owner-b','manager-a','reader-a']){const r=await fetch(origin+'/fixture/'+name);cookies[name]=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');}
 const get=(name,path)=>fetch(origin+path,{headers:{cookie:cookies[name]||''},redirect:'manual'});
 const post=(name,path,body)=>fetch(origin+path,{method:'POST',headers:{cookie:cookies[name],'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body),redirect:'manual'});
 const base='?organization_id='+f.org;
 const parse=(html,kind='')=>{const form=[...html.matchAll(/<form[\s\S]*?<\/form>/g)].map(m=>m[0]).find(x=>!kind||x.includes('/org-workflow/'+kind+'/'));return {csrf:form.match(/name="csrf" value="([^"]+)"/)[1],version:form.match(/name="version" value="([^"]+)"/)[1]};};
 assert.equal((await get('', '/org-sponsors'+base)).status,403);
 const ownerPage=await (await get('owner-a','/org-sponsors'+base)).text();
 assert.match(ownerPage,new RegExp('/org-sponsors/'+f.sponsorIds[0]+'\\?'));assert.match(ownerPage,new RegExp('/org-sponsors/'+f.sponsorIds[1]+'\\?'));assert.match(ownerPage,/\$1,119\.31/);assert.match(ownerPage,/\/org-sales-reps\?/);assert.match(ownerPage,/\/org-revenue-pipeline\?/);
 const managerPage=await (await get('manager-a','/org-sponsors'+base)).text();assert.match(managerPage,/\$1,000\.10/);assert.doesNotMatch(managerPage,/restricted opportunity|shared-location opportunity|Foreign Sponsor|1,119\.31/);
 assert.equal((await get('manager-a','/org-sponsors'+base+'&location_id='+f.hiddenLoc)).status,403);
 assert.equal((await get('manager-a','/org-sponsors/'+f.sponsorIds[1]+base)).status,404);
 assert.equal((await get('owner-b','/org-sponsors'+base)).status,403);
 assert.equal((await get('owner-a','/org-sponsors/'+f.sponsorIds[2]+base)).status,404);
 const managerSession={session:{orgUser:{id:f.users['manager-a'],organization_id:f.org}},query:{organization_id:String(f.org)}};
 const scope=await access(managerSession,q),records=await load(q,scope);assert.equal(records.opportunities.length,1);assert.equal(money(sum(records.opportunities)),'$1,000.10');assert.equal(records.model.roots.find(x=>x.id===f.inventory).rep_id,f.rep);
 const detail='/org-sponsors/'+f.sponsorIds[0]+base;
 let form=parse(await (await get('manager-a',detail)).text());
 const readerHtml=await (await get('reader-a',detail)).text();assert.doesNotMatch(readerHtml,/Save sales stage|Save follow-up/);
 const readerToken=await (await get('reader-a','/fixture-token')).json();
 assert.equal((await post('reader-a','/org-workflow/opportunity/'+f.ops[0]+base,{...form,...readerToken,stage:'Won'})).status,403);
 assert.equal((await post('manager-a','/org-workflow/opportunity/'+f.ops[0]+base,{...form,csrf:'wrong',stage:'Won'})).status,403);
 assert.equal((await post('manager-a','/org-workflow/opportunity/'+f.ops[1]+base,{...form,stage:'Won'})).status,404);
 assert.equal((await post('manager-a','/org-workflow/opportunity/'+f.ops[0]+base,{...form,stage:'Interested'})).status,303);
 assert.equal((await q('SELECT sales_stage FROM advertiser_sales_opportunities WHERE id=$1',[f.ops[0]])).rows[0].sales_stage,'Interested');
 assert.equal((await q('SELECT count(*)::int n FROM contract_activity WHERE sales_opportunity_id=$1',[f.ops[0]])).rows[0].n,1);
 assert.equal((await post('manager-a','/org-workflow/opportunity/'+f.ops[0]+base,{...form,stage:'Won'})).status,409);
 const taskForm=parse(await (await get('manager-a',detail)).text(),'task');
 assert.equal((await post('manager-a','/org-workflow/task/'+f.task+base,{...taskForm,description:'Confirmed follow-up',status:'Complete',due_date:'2026-12-10'})).status,303);
 assert.equal((await q('SELECT status FROM advertiser_relationship_tasks WHERE id=$1',[f.task])).rows[0].status,'Complete');
 const pref= parse(await (await get('owner-a','/org-workflow-settings'+base)).text());
 assert.equal((await post('owner-a','/org-workflow-settings'+base,{...pref,crm_enabled:'false'})).status,303);
 const off=await (await get('owner-a','/org-sponsors'+base)).text();assert.match(off,/CRM is off/);assert.doesNotMatch(off,/<h2>Sales stages/);assert.match(off,/Sponsor requests/);

 assert.equal((await post('manager-a','/org-workflow/opportunity/'+f.ops[0]+base,{...form,stage:'Won'})).status,409);
 assert.equal((await post('owner-a','/org-workflow-settings'+base,{...pref,crm_enabled:'true'})).status,409);
 const newPref=parse(await (await get('owner-a','/org-workflow-settings'+base)).text());
 assert.equal((await post('owner-a','/org-workflow-settings'+base,{...newPref,crm_enabled:'true'})).status,303);
 assert.equal((await q('SELECT count(*)::int n FROM organization_workflow_settings_audit')).rows[0].n,2);
 assert.equal((await q('SELECT estimated_value::text v FROM advertiser_sales_opportunities WHERE id=$1',[f.ops[0]])).rows[0].v,'1000.10');
 assert.equal((await q('SELECT count(*)::int n FROM contracts')).rows[0].n,0);assert.equal((await q('SELECT count(*)::int n FROM events')).rows[0].n,0);
 assert.equal((await q('SELECT rep_id FROM organization_responsibility WHERE root_id=$1',[f.inventory])).rows[0].rep_id,f.rep);
 await q('UPDATE organization_users SET is_active=false WHERE user_id=$1',[f.users['manager-a']]);
 assert.equal((await get('manager-a','/org-sponsors'+base)).status,403,'Revoked membership blocks an existing session');
 await q('UPDATE organization_users SET is_active=true WHERE user_id=$1',[f.users['manager-a']]);
 await q('UPDATE location_users SET is_active=false WHERE user_id=$1',[f.users['manager-a']]);
 assert.equal((await get('manager-a',detail)).status,404,'Revoked location assignment blocks the record');
 await q("UPDATE advertisers SET name='<script>alert(1)</script>' WHERE id=$1",[f.sponsorIds[0]]);
 const escaped=await (await get('owner-a',detail)).text();assert.doesNotMatch(escaped,/<script>alert/);assert.match(escaped,/&lt;script&gt;/);

 }finally{if(server)await new Promise(r=>server.close(r));if(previous===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=previous;await db.close();}
});
