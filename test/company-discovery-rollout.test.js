'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {searchAddress,companyProvider}=require('../workflow/discovery-location');
const {apply}=require('../migration/sponsor-discovery');
const {portfolio}=require('../enterprise/advertiser-types');

test('SJN and new organizations inherit discovery while existing organizations retain their settings',async()=>{
  const db=new PGlite();const c={query:(s,v)=>db.query(s,v)};
  try{
    await db.exec("CREATE TABLE organizations(id int PRIMARY KEY,slug text);CREATE TABLE spaces(id int,organization_id int,address text);CREATE TABLE organization_sponsor_searches(id int);INSERT INTO organizations VALUES (23,'saint-john-neumann-high-school-23'),(3,'existing');INSERT INTO spaces VALUES(44,23,'');");
    await apply(c);
    await db.exec("INSERT INTO organizations(id,slug) VALUES(38,'new');UPDATE organizations SET sponsor_discovery_address='10 Cherry St, Toledo, OH 43604' WHERE id=38");
    await apply(c);
    const rows=(await db.query('SELECT id,sponsor_discovery_enabled AS enabled,sponsor_discovery_address AS address FROM organizations ORDER BY id')).rows;
    assert.deepEqual(rows.map(x=>[x.id,x.enabled]),[[3,false],[23,true],[38,true]]);
    assert.match(rows[1].address,/Naples/);assert.match(rows[2].address,/Toledo/);
    assert.deepEqual(searchAddress(rows[2].address,{city:'Miami',state:'FL'}),{address:rows[2].address,market:'Toledo, OH'});
    assert.equal(searchAddress('',{address:'10 Main',city:'Naples',state:'FL',zip_code:'34116'}).market,'Naples, FL');
    assert.equal(searchAddress('',{location:'Tampa, FL'}).market,'Tampa, FL');
    assert.equal(searchAddress('123 Main Street',{}).market,'');
  }finally{await db.close();}
});
test('only the authorized live scope obtains the five-company provider',()=>{
  const env={APOLLO_COMPANY_SEARCH_KEY:'synthetic'};
  assert.equal(companyProvider({dataset:'live',sponsorDiscovery:false},{},env),null);
  assert.equal(companyProvider({dataset:'demo',sponsorDiscovery:true},{},env),null);
  assert.equal(companyProvider({dataset:'live',sponsorDiscovery:true},{},env).limit,5);
});
test('advertiser boxes count recorded categories and drill down into permitted advertiser rows',async()=>{
  const s={organizationId:23,locationIds:[44]},rows=[{advertiser_id:1},{advertiser_id:2}];
  const q=async(sql,args)=>{assert.deepEqual(args,[23,[44],[1,2]]);return {rows:[{id:1,label:'Dentist',priority:1},{id:1,label:'Restaurant',priority:2}]};};
  const result=await portfolio(q,s,{category:'dentists'},rows);
  assert.match(result.html,/Advertisers by business type/);assert.match(result.html,/Pizza restaurants/);assert.deepEqual(result.rows,[rows[0]]);
  assert.deepEqual((await portfolio(q,s,{category:'__unclassified__'},rows)).rows,[rows[1]]);
});
test('a newly onboarded organization uses its own address, category and radius',async()=>{
  const directory=require('../workflow/local-directory');
  const address='10 Main Street, Toledo, OH';
  const c=directory.criteria('physicians within 5 miles',10,address);
  const queries=[];
  const fetcher=async(url,options)=>{
    queries.push(String(url));
    if(String(url).includes('census.gov')){
      assert.equal(new URL(url).searchParams.get('address'),address);
      return Response.json({result:{addressMatches:[{coordinates:{x:-83.55,y:41.65}}]}});
    }
    const query=options.body.get('data');
    assert.match(query,/around:8047,41.65,-83.55/);
    assert.match(query,/amenity"="doctors/);
    const place={type:'node',id:1,lat:41.65,lon:-83.55,tags:{name:'Local practice','addr:street':'Main Street','addr:housenumber':'11'}};
    return Response.json({elements:[place,{...place,id:2,lat:42,tags:{...place.tags,name:'Outside search'}}]});
  };
  const hits=await directory.search(c,fetcher);
  assert.equal(queries.length,2);
  assert.deepEqual(hits.map(r=>[r.facts.name,r.facts.address,r.facts.miles]),[['Local practice','11 Main Street',0]]);
});
