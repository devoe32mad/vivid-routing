'use strict';
// Synthetic scenarios for isolation and stable-ID acceptance, never production data.
async function seed(pool){const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(2026120301)');
 if(!(await c.query("SELECT 1 FROM vivid_synthetic_staging WHERE marker='synthetic-only-v1'")).rows.length)throw Error('Synthetic marker required.');
 await c.query('CREATE TABLE IF NOT EXISTS vivid_workflow_fixture(id integer PRIMARY KEY CHECK(id=1),data jsonb NOT NULL)');
 const prior=(await c.query('SELECT data FROM vivid_workflow_fixture WHERE id=1')).rows[0];if(prior){await c.query('COMMIT');return prior.data;}
 const users=Object.fromEntries((await c.query("SELECT id,split_part(email,'@',1) AS name FROM users WHERE email LIKE '%@staging.example.invalid'")).rows.map(u=>[u.name,u.id]));
 const orgs=(await c.query("SELECT id,name FROM organizations WHERE name IN ('Synthetic School A','Synthetic School B') ORDER BY name")).rows;
 if(orgs.length!==2)throw Error('Baseline fixture missing');const org=orgs[0].id,foreignOrg=orgs[1].id;
 const loc=(await c.query('SELECT id FROM spaces WHERE organization_id=$1 ORDER BY id LIMIT 1',[org])).rows[0].id;
 const foreignLoc=(await c.query('SELECT id FROM spaces WHERE organization_id=$1 ORDER BY id LIMIT 1',[foreignOrg])).rows[0].id;
 const hiddenLoc=(await c.query("INSERT INTO spaces(organization_id,user_id,name) VALUES($1,$2,'Synthetic restricted campus') RETURNING id",[org,users['owner-a']])).rows[0].id;
 const sponsorIds=[];for(const [o,u,name] of [[org,users['owner-a'],'Synthetic Duplicate Sponsor'],[org,users['owner-a'],'Synthetic Duplicate Sponsor'],[foreignOrg,users['owner-b'],'Synthetic Foreign Sponsor']])sponsorIds.push((await c.query('INSERT INTO advertisers(organization_id,name,account_owner_user_id) VALUES($1,$2,$3) RETURNING id',[o,name,u])).rows[0].id);
 const inventory=(await c.query("INSERT INTO organization_opportunities(organization_id,space_id,title,price,annual_price,pricing_unit,status,is_active) VALUES($1,$2,'Synthetic placement',1000,1000,'Year','Available',true) RETURNING id",[org,loc])).rows[0].id;
 const ops=[];for(const [o,a,title,value,locations] of [[org,sponsorIds[0],'Synthetic visible opportunity','1000.10',[loc]],[org,sponsorIds[1],'Synthetic restricted opportunity','99.20',[hiddenLoc]],[foreignOrg,sponsorIds[2],'Synthetic foreign opportunity','77.30',[foreignLoc]],[org,sponsorIds[0],'Synthetic shared-location opportunity','20.01',[loc,hiddenLoc]]]){
 const op=(await c.query("INSERT INTO advertiser_sales_opportunities(organization_id,advertiser_id,opportunity_name,sales_stage,estimated_value,account_owner_user_id) VALUES($1,$2,$3,'Prospect',$4,$5) RETURNING id",[o,a,title,value,o===org?users['manager-a']:users['owner-b']])).rows[0].id;
 for(const l of locations)await c.query('INSERT INTO advertiser_sales_opportunity_locations(sales_opportunity_id,location_id) VALUES($1,$2)',[op,l]);ops.push(op);}
 const task=(await c.query("INSERT INTO advertiser_relationship_tasks(organization_id,advertiser_id,sales_opportunity_id,task_description,assigned_user_id,due_date) VALUES($1,$2,$3,'Synthetic first contact',$4,CURRENT_DATE) RETURNING id",[org,sponsorIds[0],ops[0],users['manager-a']])).rows[0].id;
 const request=(await c.query("INSERT INTO organization_advertising_requests(organization_id,location_id,opportunity_id,business_name,contact_name,email,phone,destination_url,opportunity_name,price,created_advertiser_id) VALUES($1,$2,$3,'Synthetic Duplicate Sponsor','Synthetic contact','qa@staging.example.invalid','Test only','https://example.invalid','Synthetic placement',1000,$4) RETURNING id",[org,loc,inventory,sponsorIds[0]])).rows[0].id;
 const rep=(await c.query("INSERT INTO organization_sales_reps(organization_id,dataset,name,user_id) VALUES($1,'live','Synthetic assigned rep',$2) RETURNING id",[org,users['manager-a']])).rows[0].id;
 await c.query("INSERT INTO organization_responsibility(organization_id,dataset,root_kind,root_id,rep_id,next_action,due_date,updated_by) VALUES($1,'live','opportunity',$2,$3,'Synthetic placement follow-up',CURRENT_DATE,'Synthetic staging initializer')",[org,inventory,rep]);
 const result={org,foreignOrg,loc,hiddenLoc,foreignLoc,users,sponsorIds,ops,task,request,inventory,rep};await c.query('INSERT INTO vivid_workflow_fixture(id,data) VALUES(1,$1)',[JSON.stringify(result)]);await c.query('COMMIT');return result;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
module.exports={seed};
