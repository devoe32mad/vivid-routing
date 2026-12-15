'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite'),express=require('express'),session=require('express-session');
const {prepare}=require('../staging/prepare'),{bootstrap}=require('../staging/start'),{mount}=require('../workflow/routes');
const campaign=require('../workflow/campaign-store'),{day}=require('../workflow/data');
const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
test('three native placement alternatives, correct direct links, automatic date preview and CRM follow-up',async()=>{
 const db=new PGlite(),q=(s,p)=>p?db.query(s,p):db.exec(s).then(a=>a.at(-1)),client={query:q,release(){}},pool={connect:async()=>client};
 const oldPassword=process.env.STAGING_QA_PASSWORD,oldBase=process.env.BASE_URL,oldPortal=process.env.VIVID_ENTERPRISE_PORTAL;
 process.env.STAGING_QA_PASSWORD='placement-options-test-'.repeat(4);process.env.BASE_URL='https://private.example.invalid';
 process.env.VIVID_ENTERPRISE_PORTAL='sandbox-replacement-v1';
 let server;
 try{
  await bootstrap(pool,prepare(require('node:path').resolve(__dirname,'..')));const f=await require('../staging/workflow-fixtures').seed(pool);
  await q("UPDATE organizations SET slug='synthetic-school-test' WHERE id=$1",[f.org]);
  const a=(await q("INSERT INTO advertisers(organization_id,name,contact_email,account_owner_user_id) VALUES($1,'Synthetic options sponsor','test@example.invalid',$2) RETURNING id",[f.org,f.users['owner-a']])).rows[0].id;
  const add=async(org,loc,title,price)=>(await q("INSERT INTO organization_opportunities(organization_id,space_id,title,price,pricing_unit,status,is_active,suggested_term_length,suggested_term_unit) VALUES($1,$2,$3,$4,'Per Year','Available',true,1,'Years') RETURNING id",[org,loc,title,price])).rows[0].id;
  const gym=await add(f.org,f.loc,'Basketball Gym',1000),duplicateGym=await add(f.org,f.loc,'Basketball Gym',1000),mag=await add(f.org,f.hiddenLoc,'Magazine',400),field=await add(f.org,f.loc,'Football Fence',1500),foreign=await add(f.foreignOrg,f.foreignLoc,'Foreign Placement',100);
  const key=async id=>campaign.optionKey((await q('SELECT o.*,s.name AS location_name FROM organization_opportunities o JOIN spaces s ON s.id=o.space_id WHERE o.id=$1',[id])).rows[0]);
  const provider=require('../staging/discovery-provider').create(q),app=express();app.use(express.urlencoded({extended:false}));app.use(session({secret:'test-only',resave:false,saveUninitialized:false}));
  app.get('/fixture/:name',(req,res)=>{req.session.orgUser={id:f.users[req.params.name],organization_id:req.params.name==='owner-b'?f.foreignOrg:f.org};res.send('ok');});mount(app,{q,pool,providers:provider});
  server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const origin='http://127.0.0.1:'+server.address().port,cookies={};
  for(const n of ['owner-a','manager-a','owner-b']){const r=await fetch(origin+'/fixture/'+n);await r.text();cookies[n]=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');}
  const get=(path,n='owner-a')=>fetch(origin+path,{headers:{cookie:cookies[n]},redirect:'manual'});
  const post=(path,body)=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie:cookies['owner-a'],'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  const base='?organization_id='+f.org,create='/org-campaign-plans'+base;
  let html=await(await get('/org-campaign-builder/new'+base+'&inventory_id='+gym+'&advertiser_id='+a)).text();
  assert.match(html,/Choose up to 3 sponsorship opportunities/);assert.match(html,/Magazine/);assert.doesNotMatch(html,/Foreign Placement/);
  const magKey=await key(mag),fieldKey=await key(field),foreignKey=await key(foreign),duplicateKey=await key(duplicateGym);
  const selectedOptions=html=>[...html.matchAll(/<select name="additional_placement_[23]"[^>]*>([\s\S]*?)<\/select>/g)].map(m=>m[1].match(/<option value="([^"]*)" selected>/)?.[1]||'');
  assert.deepEqual(selectedOptions(html),[fieldKey,magKey],'all three distinct choices are selected before any user input');
  assert.doesNotMatch(html,new RegExp(duplicateKey));
  assert.match(html,/3 available opportunities automatically selected/);
  const initialEmail=html.match(/<textarea name="email_body"[^>]*>([\s\S]*?)<\/textarea>/)[1];
  for(const [loc,id] of [[f.loc,gym],[f.hiddenLoc,mag],[f.loc,field]])assert.ok(initialEmail.includes('https://private.example.invalid/advertise/synthetic-school-test/location/'+loc+'/opportunity/'+id),'linked in initial email without extra selections');
  assert.match(initialEmail,/Schedule offers to switch automatically by time of day, day of the week, or event date/);
  assert.match(initialEmail,/See which offers drive clicks and tracked conversions/);

  const findLink=(page,match)=>[...page.matchAll(/href="([^"]+)"/g)].map(m=>m[1].replaceAll('&amp;','&')).find(href=>match.test(href));
  const selection={additional_placement_2:magKey,additional_placement_3:fieldKey};
  const searchPath='/org-campaign-builder'+base+'&section=search&inventory_id='+gym;
  const pickerPath='/org-campaign-builder'+base+'&section=inventory&program=location-'+f.loc+'&inventory_id='+gym;
  const picker=await(await get(pickerPath)).text();
  assert.match(picker,/Choose up to 3 placements/);
  assert.deepEqual(selectedOptions(picker),[fieldKey,magKey]);
  assert.match(picker,/Continue to Search sponsors/);
  assert.equal((await get(searchPath+'&'+new URLSearchParams({...selection,additional_placement_3:foreignKey}))).status,409);
  assert.equal((await get(searchPath+'&'+new URLSearchParams({...selection,additional_placement_3:magKey}))).status,400);
  assert.equal((await get(searchPath+'&'+new URLSearchParams(selection),'manager-a')).status,409,'restricted locations stay out of the picker flow');
  const sponsors=await(await get(searchPath+'&'+new URLSearchParams({...selection,search:'Synthetic options sponsor'}))).text();
  for(const placement of ['Basketball Gym','Magazine','Football Fence'])assert.match(sponsors,new RegExp(placement));
  const preparePath=findLink(sponsors,/\/org-campaign-builder\/new\?/);
  assert.ok(preparePath);
  const prepared=await(await get(preparePath)).text();
  assert.deepEqual(selectedOptions(prepared),[magKey,fieldKey]);
  assert.match(prepared,/3 opportunities selected in inventory/);
  const primaryOnly=await(await get('/org-campaign-builder/new'+base+'&inventory_id='+gym+'&advertiser_id='+a+'&additional_placement_2=&additional_placement_3=')).text();
  assert.deepEqual(selectedOptions(primaryOnly),['','']);

  const discoveryPath=findLink(sponsors,/\/org-sponsor-discovery\?/);
  const discovery=await(await get(discoveryPath)).text();
  const discovered=await post('/org-sponsor-searches'+base,{...hidden(discovery),keywords:'Restaurants',search_location:'Naples, Florida',confirm_search:'yes'});
  assert.equal(discovered.status,303,await discovered.text());
  const results=await(await get(discovered.headers.get('location'))).text();
  const candidatePath=findLink(results,/\/org-sponsor-candidates\/\d+\?/);
  const candidate=await(await get(candidatePath)).text();
  const enrolled=await post(candidatePath.split('?')[0]+'/enroll'+base,{...hidden(candidate),advertiser_id:'new',confirm_identity:'yes'});
  assert.equal(enrolled.status,303,await enrolled.text());
  assert.deepEqual(selectedOptions(await(await get(enrolled.headers.get('location'))).text()),[magKey,fieldKey]);

  // Execute the actual rendered editor script against its named inputs.
  const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(x=>x.includes('function refreshEmail'));
  assert.ok(script);
  const control=(value,options=[])=>({value,options,handlers:{},addEventListener(event,fn){this.handlers[event]=fn;}});
  const elements={quoted_price:control('1000.00'),pricing_unit:control('Per Year'),term_length:control('1'),term_unit:control('Years'),estimated_total:control('1000.00'),email_body:control('Personal opening.\n\nThank you, Mike.'),additional_placement_2:control('',[{value:''},{value:magKey},{value:fieldKey}]),additional_placement_3:control('',[{value:''},{value:magKey},{value:fieldKey}]),follow_up_mode:control('manual'),follow_up_days:control('5'),due_date:control('')};
  const manual={hidden:false},automatic={hidden:true},date={value:''},reset=control(''),form={elements,querySelector:s=>({'[data-manual-due]':manual,'[data-auto-due]':automatic,'[data-auto-date]':date,'[data-suggest-options]':reset}[s])};
  vm.runInNewContext(script,{document:{querySelector:()=>form}});
  elements.follow_up_mode.value='automatic';elements.follow_up_mode.handlers.change();
  assert.equal(manual.hidden,true);assert.equal(automatic.hidden,false);assert.equal(elements.due_date.disabled,true);
  const now=new Date();now.setDate(now.getDate()+5);const pad=n=>String(n).padStart(2,'0');assert.equal(date.value,now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate()));
  elements.additional_placement_2.value=magKey;elements.additional_placement_2.handlers.change();
  elements.additional_placement_3.value=fieldKey;elements.additional_placement_3.handlers.change();
  const market='https://private.example.invalid/advertise/synthetic-school-test';
  for(const [loc,id] of [[f.loc,gym],[f.hiddenLoc,mag],[f.loc,field]])assert.ok(elements.email_body.value.includes(market+'/location/'+loc+'/opportunity/'+id));
  assert.match(elements.email_body.value,/Personal opening/);assert.match(elements.email_body.value,/Thank you, Mike/);
  elements.additional_placement_2.value='';elements.additional_placement_2.handlers.change();assert.ok(!elements.email_body.value.includes(market+'/location/'+f.hiddenLoc+'/opportunity/'+mag));
  reset.handlers.click();assert.equal(elements.additional_placement_2.value,fieldKey);assert.equal(elements.additional_placement_3.value,magKey);

  const body={...hidden(html),owner_user_id:f.users['owner-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Per Year',term_length:1,term_unit:'Years',recipient_email:'test@example.invalid',email_subject:'Three placement options',email_body:elements.email_body.value,due_date:'',action:'review',confirm_review:'yes',outreach_mode:'automatic',follow_up_mode:'automatic',follow_up_days:'5',additional_placement_2:magKey,additional_placement_3:fieldKey};
  assert.equal((await post(create,{...body,additional_placement_3:magKey})).status,400);
  assert.equal((await post(create,{...body,additional_placement_3:foreignKey})).status,409);
  assert.equal((await post(create,{...body,additional_placement_3:field+':'+ '0'.repeat(64)})).status,409);
  // A legacy draft has no explicit options choice. Populate it on open, without silently changing saved email/CRM.
  const legacyAdvertiser=(await q("INSERT INTO advertisers(organization_id,name,contact_email,account_owner_user_id) VALUES($1,'Legacy draft sponsor','legacy@example.invalid',$2) RETURNING id",[f.org,f.users['owner-a']])).rows[0].id;
  const legacyHtml=await(await get('/org-campaign-builder/new'+base+'&inventory_id='+gym+'&advertiser_id='+legacyAdvertiser)).text();
  const {additional_placement_2,additional_placement_3,...legacyBody}={...body,...hidden(legacyHtml),action:'draft',outreach_mode:'review',email_body:'Legacy personalized opening. Thank you.'};
  let legacy=await post(create,legacyBody);assert.equal(legacy.status,303,await legacy.text());const legacyPath=legacy.headers.get('location');
  let legacyPage=await(await get(legacyPath)).text();
  assert.deepEqual(selectedOptions(legacyPage),[fieldKey,magKey]);assert.match(legacyPage,/Legacy personalized opening/);
  const legacyPlan=(await q('SELECT id,email_body FROM organization_campaign_plans WHERE advertiser_id=$1',[legacyAdvertiser])).rows[0];assert.equal(legacyPlan.email_body,'Legacy personalized opening. Thank you.');
  // Explicitly removing all options and saving is a user's choice, not an invitation to refill.
  legacy=await post('/org-campaign-plans/'+legacyPlan.id+base,{...legacyBody,...hidden(legacyPage),additional_placement_2:'',additional_placement_3:''});assert.equal(legacy.status,303,await legacy.text());
  legacyPage=await(await get(legacyPath)).text();assert.deepEqual(selectedOptions(legacyPage),['','']);assert.doesNotMatch(legacyPage,/opportunities automatically selected/);
  // Browsers submit textarea line breaks as CRLF. Older saves could also contain two generated sections.
  const copiedBlock=elements.email_body.value.slice(elements.email_body.value.indexOf('SPONSORSHIP OPTIONS\n'));
  const submittedEmail=(elements.email_body.value+'\n\n'+copiedBlock).replaceAll('\n','\r\n');
  const res=await post(create,{...body,email_body:submittedEmail});assert.equal(res.status,303,await res.text());
  let p=(await q('SELECT * FROM organization_campaign_plans WHERE advertiser_id=$1',[a])).rows[0];
  const options=(await q('SELECT inventory_id FROM organization_campaign_placement_options WHERE plan_id=$1 ORDER BY position',[p.id])).rows;assert.deepEqual(options.map(x=>x.inventory_id),[mag,field]);
  const receipt=(await q("SELECT body FROM organization_campaign_outreach_receipts WHERE plan_id=$1 AND kind='initial'",[p.id])).rows[0].body;
  for(const [loc,id] of [[f.loc,gym],[f.hiddenLoc,mag],[f.loc,field]])assert.equal(receipt.split(market+'/location/'+loc+'/opportunity/'+id).length,2);
  assert.equal(receipt.match(/^SPONSORSHIP OPTIONS$/gm)?.length,1);
  assert.match(receipt,/Personal opening\.\n\nThank you, Mike\./);
  assert.ok(receipt.includes('VIEW ALL AVAILABLE SPONSORSHIP OPPORTUNITIES →\n'+market));assert.match(receipt,/eligible Vivid Performance features/);
  assert.match(receipt,/Schedule offers to switch automatically by time of day, day of the week, or event date/);
  assert.equal((await q('SELECT estimated_value FROM advertiser_sales_opportunities WHERE id=$1',[p.sales_opportunity_id])).rows[0].estimated_value,'1000.00');
  const timing=(await q('SELECT initial_simulated_at,follow_up_due_at FROM organization_campaign_outreach WHERE plan_id=$1',[p.id])).rows[0];
  assert.equal(new Date(timing.follow_up_due_at)-new Date(timing.initial_simulated_at),5*86400000);
  assert.equal(day((await q('SELECT due_date FROM advertiser_relationship_tasks WHERE id=$1',[p.task_id])).rows[0].due_date),day(timing.follow_up_due_at));
  html=await(await get(res.headers.get('location'))).text();assert.match(html,/selected options are locked after initial outreach/);assert.match(html,/data-auto-date/);
  assert.equal((await get(res.headers.get('location'),'manager-a')).status,404,'a manager cannot view alternatives in a restricted location');
  assert.equal((await post('/org-campaign-plans/'+p.id+base,{...body,...hidden(html),additional_placement_2:'',additional_placement_3:fieldKey})).status,409,'cannot silently alter a previously delivered package');
  assert.equal((await q("SELECT count(*)::int n FROM organization_campaign_outreach_receipts WHERE plan_id=$1",[p.id])).rows[0].n,1);
 }finally{
  if(server)await new Promise(r=>server.close(r));await db.close();
  if(oldPassword===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=oldPassword;
  if(oldBase===undefined)delete process.env.BASE_URL;else process.env.BASE_URL=oldBase;
  if(oldPortal===undefined)delete process.env.VIVID_ENTERPRISE_PORTAL;else process.env.VIVID_ENTERPRISE_PORTAL=oldPortal;
 }
});
