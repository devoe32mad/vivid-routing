'use strict';
const path=require('node:path'),{PGlite}=require('@electric-sql/pglite');
async function fixture(){
  const db=new PGlite();
  const query=async(sql,values)=>values?.length?db.query(sql,values):(await db.exec(sql)).at(-1);
  const client={query,release(){}},pool={connect:async()=>client};
  try{
    const native=require('../../staging/prepare');const prepared=native.prepare(path.resolve(__dirname,'../..'));
    await query('BEGIN');await native.initialize(client,prepared.statements);
    await query(require('../../responsibility-store').SCHEMA);
    await require('../../staging/schema-gaps').apply(client);
    await query('COMMIT');
    // Existing-customer fixtures are local only. Never invoke a sandbox importer
    // or the staging bootstrap/fixture seeder as part of the migration itself.
    await query(`INSERT INTO users(id,name,email,password,role,account_status) VALUES
      (101,'Existing platform owner','owner@example.invalid','PRIVATE-PASSWORD','super_admin','active'),
      (102,'Existing school user','school@example.invalid','PRIVATE-PASSWORD','organization_user','active');
      INSERT INTO organizations(id,name,organization_type) VALUES(201,'Existing organization','School'),(202,'Other organization','Nonprofit');
      INSERT INTO organization_users(organization_id,user_id,role,is_active) VALUES(201,102,'owner',true);
      INSERT INTO spaces(id,organization_id,user_id,name) VALUES(301,201,102,'Existing campus'),(302,202,101,'Other campus');
      INSERT INTO location_users(organization_id,space_id,user_id,role,is_active) VALUES(201,301,102,'manager',true);
      INSERT INTO advertisers(id,organization_id,name,account_owner_user_id) VALUES(401,201,'Duplicate business',102),(402,202,'Duplicate business',101);
      INSERT INTO organization_opportunities(id,organization_id,space_id,title,price,annual_price,pricing_unit,status) VALUES(501,201,301,'Existing placement',0,0,'Year','Available');
      INSERT INTO advertiser_sales_opportunities(id,organization_id,advertiser_id,opportunity_name,account_owner_user_id,estimated_value,sales_stage) VALUES(601,201,401,'Existing forecast',102,1234.56,'Proposal');
      INSERT INTO advertiser_sales_opportunity_locations(sales_opportunity_id,location_id) VALUES(601,301);
      INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,task_description,assigned_user_id,due_date) VALUES(201,401,601,'Existing next action',102,'2026-12-15');
      INSERT INTO contracts(id,organization_id,advertiser_id,location_id,contract_name,total_contract_value,status,owner_user_id) VALUES
      (701,201,401,301,'Large existing amount',9007199254740993.01,'active',102),
      (702,201,401,301,'Small existing amount',0.02,'active',102),
      (703,202,402,302,'Other organization amount',50.00,'active',101);
      INSERT INTO qr_codes(id,space_id,name,description,is_imported) VALUES(801,301,'Printed QR','https://example.invalid/unchanged?private=destination',true);
      INSERT INTO campaigns(id,name,campaign_url,is_test) VALUES(901,'Existing campaign','https://example.invalid/unchanged',false);
      INSERT INTO qr_campaigns(qr_id,campaign_id) VALUES(801,901);
      INSERT INTO events(qr_id,campaign_id,store_id,type,value) VALUES(801,901,301,'scan',0),(801,901,301,'conversion',25.05);
      INSERT INTO organization_sales_reps(id,organization_id,dataset,name,user_id) VALUES(1001,201,'live','Existing rep',102);
      INSERT INTO organization_responsibility(organization_id,dataset,root_kind,root_id,rep_id,next_action,updated_by) VALUES(201,'live','opportunity',501,1001,'Existing responsibility','Existing user');`);
    return {db,query,client,pool};
  }catch(e){await db.close();throw e;}
}

module.exports={fixture};
