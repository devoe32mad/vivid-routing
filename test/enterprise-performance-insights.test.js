'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {prepare}=require('../staging/prepare'),{bootstrap}=require('../staging/start');
const {access}=require('../workflow/access'),insights=require('../enterprise/performance-insights');
const now=new Date('2026-12-11T12:00:00Z'),range={from:'2026-12-01',to:'2026-12-10'};
test('dates are inclusive and compare equal preceding periods; missing dates and invalid ranges are explicit',()=>{
 assert.deepEqual(insights.period(range,now),{...range,days:10,previousFrom:'2026-11-21',previousTo:'2026-11-30',today:'2026-12-11'});
 assert.equal(insights.period({},now).days,30);assert.throws(()=>insights.period({to:'not-a-date'},now),e=>e.status===400);
 assert.throws(()=>insights.period({from:'2026-12-12',to:'2026-12-13'},now),e=>e.status===400);
 assert.throws(()=>insights.period({from:'2025-01-01',to:'2026-12-10'},now),e=>e.status===400);
 assert.equal(insights.categoryFor([{business_category:'Dental'},{business_category:' dental '}]).key,'dental');
 assert.equal(insights.categoryFor([{business_category:'Dental'},{business_category:'Food'}]).label,'Unclassified');
});
test('recorded insights reconcile event totals, stable identities, test exclusion, dates, renewals and location permissions',async()=>{
 const db=new PGlite(),q=(s,p)=>p?db.query(s,p):db.exec(s).then(a=>a.at(-1)),client={query:q,release(){}},pool={connect:async()=>client};
 const old=process.env.STAGING_QA_PASSWORD;process.env.STAGING_QA_PASSWORD='insights-test-'.repeat(5);
 try{
  await bootstrap(pool,prepare(require('node:path').resolve(__dirname,'..')));const f=await require('../staging/workflow-fixtures').seed(pool);
  const qr=async(loc,name)=>(await q("INSERT INTO qr_codes(space_id,name,live_date,is_active) VALUES($1,$2,'2026-11-21',true) RETURNING id",[loc,name])).rows[0].id;
  const campaign=async(advertiser,name,test=false)=>(await q("INSERT INTO campaigns(name,advertiser_id,start_date,is_test,is_archived) VALUES($1,$2,'2026-11-21',$3,false) RETURNING id",[name,advertiser,test])).rows[0].id;
  const assign=(qr,c,start)=>q("INSERT INTO qr_campaigns(qr_id,campaign_id,started_at,assigned_at,is_active) VALUES($1,$2,$3,$3,true)",[qr,c,start]);
  const add=(qr,c,type,count,dt,val='0')=>q("INSERT INTO events(qr_id,campaign_id,type,created_at,value) SELECT $1,$2,$3,$4::timestamp,$5::numeric FROM generate_series(1,$6::int)",[qr,c,type,dt,val,count]);
  const [dental,food,foreign]=f.sponsorIds;
  const dentalQR=await qr(f.loc,'Dental fence'),foodQR=await qr(f.hiddenLoc,'Food gym'),unknownQR=await qr(f.loc,'Unlinked sign'),foreignQR=await qr(f.foreignLoc,'Foreign QR');
  const dentalC=await campaign(dental,'Dental promotion'),foodC=await campaign(food,'Food promotion'),testC=await campaign(dental,'Explicit test campaign',true),foreignC=await campaign(foreign,'Foreign campaign');
  await assign(dentalQR,dentalC,'2026-11-21');await assign(dentalQR,dentalC,'2026-11-25'); // overlapping assignment must not multiply daily exposure
  await assign(foodQR,foodC,'2026-12-01');await assign(dentalQR,testC,'2026-12-01');await assign(foreignQR,foreignC,'2026-11-21');
  await q("UPDATE organization_opportunities SET qr_id=$1,advertising_type='Fence banner',price=1000,pricing_unit='Per Year' WHERE id=$2",[dentalQR,f.inventory]);
  const foodInv=(await q("INSERT INTO organization_opportunities(organization_id,space_id,qr_id,title,advertising_type,price,annual_price,pricing_unit,status) VALUES($1,$2,$3,'Gym banner','Gym banner',400,400,'Per Year','Sold') RETURNING id",[f.org,f.hiddenLoc,foodQR])).rows[0].id;
  await q("UPDATE organization_advertising_requests SET business_category='Dental' WHERE id=$1",[f.request]);
  await q("INSERT INTO organization_advertising_requests(organization_id,location_id,opportunity_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price,created_advertiser_id,business_category) VALUES($1,$2,$3,'Sample food','Synthetic contact','test@example.invalid','Test only','https://example.invalid','Gym banner',400,$4,'Restaurants')",[f.org,f.hiddenLoc,foodInv,food]);
  const dentalContract=(await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,opportunity_id,qr_id,contract_name,status,start_date,end_date,renewal_date,total_contract_value) VALUES($1,$2,$3,$4,$5,'Dental renewal candidate','Active','2026-11-21','2026-12-31','2026-12-20',1000) RETURNING id",[f.org,dental,f.loc,f.inventory,dentalQR])).rows[0].id;
  await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,opportunity_id,qr_id,contract_name,status,start_date,end_date,renewed_at,total_contract_value) VALUES($1,$2,$3,$4,$5,'Previous dental contract','Renewed','2026-01-01','2026-11-20','2026-12-03',800)",[f.org,dental,f.loc,f.inventory,dentalQR]);
  await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,opportunity_id,qr_id,contract_name,status,start_date,end_date,total_contract_value) VALUES($1,$2,$3,$4,$5,'Food contract','Active','2026-12-01','2027-12-01',400)",[f.org,food,f.hiddenLoc,foodInv,foodQR]);
  await add(dentalQR,dentalC,'scan',10,'2026-12-03');await add(dentalQR,dentalC,'destination_click',4,'2026-12-03');await add(dentalQR,dentalC,'conversion',2,'2026-12-03','50.25');
  await add(dentalQR,dentalC,'scan',4,'2026-11-25');await add(dentalQR,dentalC,'conversion',1,'2026-11-25','10.00');
  await add(foodQR,foodC,'scan',6,'2026-12-05');await add(foodQR,foodC,'offer',20,'2026-12-05');
  await add(unknownQR,null,'scan',3,'2026-12-06');await add(dentalQR,testC,'scan',50,'2026-12-03');
  await add(foreignQR,foreignC,'scan',60,'2026-12-03');await add(dentalQR,dentalC,'scan',99,'2026-12-11');
  const scope=async(name='owner-a',extra={})=>access({session:{orgUser:{id:f.users[name],organization_id:f.org}},query:{organization_id:f.org,...extra}},q);
  const before=async()=>({events:(await q('SELECT count(*)::int n FROM events')).rows[0].n,campaigns:(await q('SELECT count(*)::int n FROM campaigns')).rows[0].n,contracts:(await q('SELECT id,status,total_contract_value FROM contracts ORDER BY id')).rows});
  const snapshot=await before(),owner=await scope(),d=await insights.load(q,owner,range,now),r=d.result;
  assert.equal(r.current.scans,19);assert.equal(r.current.assignedScans,16);assert.equal(r.current.clicks,24);assert.equal(r.current.conversions,2);assert.equal(r.current.value,10050n);
  assert.equal(r.current.days,20,'duplicate assignments must not multiply days or events');
  assert.equal(r.previous.scans,4);assert.equal(r.previous.days,10);assert.equal(r.previous.value,1000n);
  assert.equal(r.current.renewals.size,1);
  assert.equal(r.categories.find(a=>a.key==='dental').scans,10);assert.equal(r.categories.find(a=>a.key==='restaurants').scans,6);
  assert.equal(r.categories.find(a=>a.label==='Unclassified').scans,3);
  assert.equal(r.advertisers.filter(a=>a.label==='Synthetic Duplicate Sponsor').length,2,'identical business names remain separate advertiser IDs');
  assert.equal(r.attention.length,1);assert.equal(r.attention[0].key,food);
  assert.equal(r.upcoming[0].id,dentalContract);assert.equal(r.upcoming[0].evidence.scans,10);assert.equal(r.upcoming[0].peerMedian,null);
  assert.equal(r.reps.find(a=>a.key===f.rep).scans,10);
  const html=insights.render(owner,d);assert.match(html,/Which types of businesses respond/);assert.match(html,/Advertisers needing attention/);assert.match(html,/Renewals &amp; pricing opportunities|Renewals & pricing opportunities/);assert.match(html,/Unlinked advertiser activity: 3 scans/);assert.match(html,/\$100\.50/);assert.match(html,/Small sample — directional only/);assert.match(html,/UTC event dates · 10 days selected/);assert.doesNotMatch(html,/Foreign campaign|Explicit test campaign|\$\{p.days\}/);
  assert.equal((await insights.load(q,owner,{...range,include_test:'1'},now)).result.current.scans,69);
  assert.equal((await insights.load(q,owner,{...range,category:'dental'},now)).result.current.scans,10);
  assert.equal((await insights.load(q,owner,{...range,category:'__unclassified__'},now)).result.current.scans,3);
  assert.equal((await insights.load(q,owner,{...range,placement_type:'gym banner'},now)).result.current.scans,6);
  assert.equal((await insights.load(q,owner,{...range,campaign_id:String(dentalC)},now)).result.current.scans,10);
  assert.equal((await insights.load(q,owner,{...range,placement_id:String(dentalQR)},now)).result.current.scans,10);
  const manager=await scope('manager-a'),m=await insights.load(q,manager,range,now);assert.equal(m.result.current.scans,13);assert.equal(m.result.current.clicks,4);assert.doesNotMatch(insights.render(manager,m),/Food promotion|Food gym|Foreign campaign|Restaurants/);
  const hiddenFilter=await insights.load(q,manager,{...range,campaign_id:String(foodC)},now);assert.equal(hiddenFilter.result.current.scans,0);assert.equal(hiddenFilter.unmatched,true);
  const selected=await scope('owner-a',{location_id:f.hiddenLoc});assert.equal((await insights.load(q,selected,range,now)).result.current.scans,6);
  assert.deepEqual(await before(),snapshot,'insights are read-only');
  // Enterprise view: explicitly different winners for advertising revenue and scans.
  await q("UPDATE contracts SET activated_at='2026-12-02' WHERE id=$1",[dentalContract]);
  await q("UPDATE contracts SET activated_at='2026-11-25' WHERE contract_name='Food contract'");
  const oldInv=(await q("INSERT INTO organization_opportunities(organization_id,space_id,title,advertising_type,price,annual_price,pricing_unit,suggested_term_length,suggested_term_unit,status,created_at,available_from,is_active) VALUES($1,$2,'Old available fence','Fence banner',750,750,'Per Year',1,'Years','Available','2026-01-01','2026-01-10',true) RETURNING id",[f.org,f.loc])).rows[0].id;
  const youngQR=await qr(f.loc,'Recently listed sign'),youngInv=(await q("INSERT INTO organization_opportunities(organization_id,space_id,qr_id,title,advertising_type,price,annual_price,pricing_unit,suggested_term_length,suggested_term_unit,status,created_at,is_active) VALUES($1,$2,$3,'Recently listed sign','Fence banner',500,500,'Per Year',1,'Years','Available','2026-11-15',true) RETURNING id",[f.org,f.loc,youngQR])).rows[0].id;
  await add(youngQR,null,'scan',15,'2026-12-08');
  await q("INSERT INTO organization_opportunities(organization_id,space_id,title,price,status,created_at,is_active) VALUES($1,$2,'Foreign oldest available',100,'Available','2025-01-01',true)",[f.foreignOrg,f.foreignLoc]);
  await q("INSERT INTO organization_responsibility(organization_id,dataset,root_kind,root_id,rep_id,next_action,due_date,updated_by) VALUES($1,'live','opportunity',$2,$3,'Contact local sponsors','2026-12-01','Synthetic test')",[f.org,oldInv,f.rep]);
  await q("INSERT INTO organization_responsibility_audit(organization_id,dataset,root_kind,root_id,version,rep_id,next_action,due_date,follow_up_status,notes,changed_by,changed_at) VALUES($1,'live','opportunity',$2,1,$3,'Contact local sponsors','2026-12-01','In progress','','Synthetic test','2026-12-05')",[f.org,oldInv,f.rep]);
  for(const type of ['Sales stage changed','Simulated sponsor outreach'])await q("INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment,created_at) VALUES($1,$2,$3,$4,$5,'Synthetic test','2026-12-05')",[f.org,dental,f.ops[0],f.users['manager-a'],type]);
  await q("UPDATE advertiser_relationship_tasks SET status='Complete',completed_at='2026-12-06' WHERE id=$1",[f.task]);
  await q("INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,task_description,assigned_user_id,due_date,status) VALUES($1,$2,$3,'Sponsor follow-up',$4,'2026-12-01','Open')",[f.org,dental,f.ops[0],f.users['manager-a']]);
  const salesBefore=await before(),salesPage=await insights.load(q,owner,range,now),si=salesPage.sales.result;
  assert.equal(si.contractValue,140000n);assert.equal(si.activatedValue,100000n);assert.equal(si.priorActivatedValue,40000n);
  assert.equal(si.scans,34);assert.equal(si.topRevenue[0].id,f.inventory);assert.equal(si.topRevenue[0].contractValue,100000n);
  assert.equal(si.topScans[0].id,youngInv);assert.equal(si.topScans[0].scans,15);
  assert.equal(si.unsold[0].id,oldInv);assert.ok(si.unsold[0].age>si.unsold.find(x=>x.id===youngInv).age);
  assert.equal(si.potential,125000n);assert.equal(si.knownPotential,2);
  assert.ok(!si.unsold.some(o=>o.id===f.inventory),'available status conflicting with an active contract is excluded from unsold inventory');
  assert.ok(si.conflicts.some(o=>o.id===f.inventory));
  const rep=si.repRows.find(x=>x.id===f.rep);assert.equal(rep.contractValue,100000n);assert.ok(rep.overdue>=1);assert.equal(rep.updates,1);assert.equal(rep.simulated,1);assert.equal(rep.crmActions,1);assert.equal(rep.completed,1);assert.equal(rep.crmOverdue,1);assert.equal(rep.activityTypes.get('Sales stage changed'),1);assert.equal(rep.activityTypes.get('Simulated sponsor outreach'),1);assert.equal(rep.lastRecorded,'2026-12-06');
  const placementHTML=require('../enterprise/placement-insights').render(owner,salesPage);
  assert.match(placementHTML,/Best placements/);assert.match(placementHTML,/Longest outstanding placements/);assert.match(placementHTML,/Sales rep activity & results/);assert.match(placementHTML,/\$1,400\.00/);assert.match(placementHTML,/Old available fence/);assert.doesNotMatch(placementHTML,/Which types of businesses respond|Foreign oldest available/);
  const restricted=await insights.load(q,manager,range,now),restrictedSales=restricted.sales.result;
  assert.equal(restrictedSales.contractValue,100000n);assert.equal(restrictedSales.scans,28);assert.doesNotMatch(require('../enterprise/placement-insights').render(manager,restricted),/Food contract|Food gym|Foreign oldest available/);
  const repFiltered=(await insights.load(q,owner,{...range,rep_id:String(f.rep)},now)).sales.result;assert.equal(repFiltered.contractValue,100000n);assert.equal(repFiltered.unsold[0].id,oldInv);
  await q('INSERT INTO organization_workflow_settings(organization_id,crm_enabled) VALUES($1,false)',[f.org]);
  const crmOff=await insights.load(q,owner,range,now);assert.equal(crmOff.sales.result.crm,false);assert.equal(crmOff.sales.result.repRows.find(x=>x.id===f.rep).updates,1);assert.match(require('../enterprise/placement-insights').render(owner,crmOff),/CRM is off/);
  assert.deepEqual(await before(),salesBefore,'sales insights do not modify underlying records');
  // Revenue growth: four independently booked, comparable fence placements, not synthetic guesses.
  const peerIds=[];
  for(let n=0;n<4;n++){
   const sponsor=(await q("INSERT INTO advertisers(organization_id,name) VALUES($1,$2) RETURNING id",[f.org,'Comparable dental sponsor '+n])).rows[0].id;
   const peer=(await q("INSERT INTO organization_opportunities(organization_id,space_id,title,advertising_type,price,annual_price,pricing_unit,suggested_term_length,suggested_term_unit,status,created_at,is_active) VALUES($1,$2,$3,'Fence banner',$4,$4,'Per Year',1,'Years','Sold','2026-01-01',true) RETURNING id",[f.org,f.loc,'Booked comparable fence '+n,1000+100*n])).rows[0].id;
   peerIds.push(peer);
   await q("INSERT INTO organization_advertising_requests(organization_id,location_id,opportunity_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price,created_advertiser_id,business_category,status) VALUES($1,$2,$3,$4,'Synthetic contact','peer@example.invalid','Test only','https://example.invalid','Comparable fence',1000,$5,'Dental','Approved')",[f.org,f.loc,peer,'Comparable dental sponsor '+n,sponsor]);
   await q("INSERT INTO contracts(organization_id,advertiser_id,location_id,opportunity_id,contract_name,status,start_date,end_date,total_contract_value,activated_at) VALUES($1,$2,$3,$4,$5,'Active','2026-01-01','2026-12-31',$6,'2026-01-01')",[f.org,sponsor,f.loc,peer,'Comparable annual fence '+n,1000+100*n]);
  }
  // Two competing pending inquiries must not double-count the same available placement.
  for(const v of [750,850])await q("INSERT INTO organization_advertising_requests(organization_id,location_id,opportunity_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price,pricing_unit,suggested_term_length,suggested_term_unit,status) VALUES($1,$2,$3,'Pending sponsor','Synthetic contact','pending@example.invalid','Test only','https://example.invalid','Old available fence',$4,'Per Year',1,'Years','Pending')",[f.org,f.loc,oldInv,v]);
  await q("INSERT INTO organization_opportunities(organization_id,space_id,title,advertising_type,price,status,created_at,is_active) VALUES($1,$2,'Reserved inventory','Fence banner',500,'Reserved','2026-10-01',true),($1,$2,'Inactive inventory','Fence banner',500,'Available','2026-10-01',false)",[f.org,f.loc]);
  const beforeGrowth=await before(),growthPage=await insights.load(q,owner,range,now),g=growthPage.sales.result.growth;
  const opportunity=g.opportunities.find(o=>o.id===oldInv);
  assert.equal(opportunity.pricing.state,'below');assert.equal(opportunity.pricing.count,4);assert.equal(opportunity.pricing.sponsors,4);assert.equal(opportunity.pricing.median,115000n);assert.equal(opportunity.termValue,75000n);
  assert.equal(opportunity.suggestedCategory.label,'Dental');assert.ok(opportunity.suggestedCategory.advertisers>=4);assert.equal(opportunity.pendingCount,2);
  assert.equal(g.pendingPotential,85000n);assert.equal(g.pendingPlacements,1);assert.ok(g.renewalReviews.some(c=>peerIds.includes(c.op?.id)&&c.pricing.count>=3));
  const u=g.utilization.total;assert.equal(u.booked,6);assert.equal(u.available,2);assert.equal(u.reserved,1);assert.equal(u.eligible,9);assert.ok(u.excluded>=1);assert.equal(u.utilization,6/9*100);
  assert.equal(g.utilization.location.find(x=>x.key===f.loc).booked,5);
  const growthHTML=require('../enterprise/placement-insights').render(owner,growthPage);
  assert.match(growthHTML,/Revenue growth opportunities/);assert.match(growthHTML,/Inventory utilization/);assert.match(growthHTML,/Intelligent pricing review/);assert.match(growthHTML,/Revenue outlook/);assert.match(growthHTML,/Below comparable median/);assert.match(growthHTML,/\$1,150\.00/);assert.match(growthHTML,new RegExp('org-sponsor-discovery[^"]*inventory_id='+oldInv+'[^"]*keywords=Dental'));
  assert.match(growthHTML,/must not be added together/);
  const noPeers=require('../enterprise/revenue-insights').pricingReview(opportunity,75000n,365,new Map());assert.equal(noPeers.state,'insufficient');
  assert.equal(require('../enterprise/revenue-insights').termDays({suggested_term_length:2,suggested_term_unit:'Issues'},'2026-12-11'),null);
  assert.deepEqual(await before(),beforeGrowth,'growth recommendations do not write records or send outreach');


 }finally{await db.close();if(old===undefined)delete process.env.STAGING_QA_PASSWORD;else process.env.STAGING_QA_PASSWORD=old;}
});
