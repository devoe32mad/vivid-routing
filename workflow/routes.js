'use strict';
const crypto=require('node:crypto');
const {access,fail,id}=require('./access');
const data=require('./data'),view=require('./view');
const validDate=require('../responsibility-store').validDate;
function token(req){return req.session.workflowCsrf||(req.session.workflowCsrf=crypto.randomBytes(24).toString('hex'));}
function checkToken(req){const actual=String(req.body?.csrf||''),expected=req.session?.workflowCsrf;if(!expected||!/^[0-9a-f]{48}$/.test(actual)||actual.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))throw fail('Reload the form before saving.');}
async function transaction(pool,fn){const client=await pool.connect();try{await client.query('BEGIN');const value=await fn((sql,params)=>client.query(sql,params));await client.query('COMMIT');return value;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
function mount(app,{q,pool,providers={}}){
 const workspaceLogin=require('./workspace-login');
 app.get(workspaceLogin.pages,workspaceLogin.guard);
 require('./native-onboarding').guard(app,{q});
 const handle=fn=>async(req,res,next)=>{try{res.set('Cache-Control','private, no-store');await fn(req,res,next);}catch(e){if(!e.status)console.error('Workflow request failed:',e.code||e.message);res.status(e.status||500).send(view.h(e.status?e.message:'Unable to load this workspace. Please try again.'));}};
 const show=(title,render,explicit)=>handle(async(req,res)=>{const s=await access(req,q,explicit?req.params.id:undefined),d=await data.load(q,s);if(req.query.stage&&!data.stages.includes(req.query.stage))throw fail('Unknown stage.',400);if(req.query.view&&!['all','mine'].includes(req.query.view))throw fail('Unknown work view.',400);res.send(view.page(s,title,render(s,d,req.query,token(req))));});
 app.get('/org-organization/:id',handle(async(req,res,next)=>{
  const s=await access(req,q,req.params.id);
  if(req.query.view&&!['all','mine'].includes(req.query.view))throw fail('Unknown work view.',400);
  if(req.query.stage&&!data.stages.includes(req.query.stage))throw fail('Unknown stage.',400);
  const d=await data.load(q,s);
  const csrf=token(req);
  const portal=require('../enterprise/portal');
  if(!portal.enabled(s))return res.send(view.page(s,'Overview',view.overview(s,d,req.query,csrf)));
  const sections=require('../enterprise/overview').sections(s,d,req.query,new Date(),csrf);
  res.locals.reviewedOverviewScope=s;
  const send=res.send;
  res.send=function(body){
   if(res.statusCode<400&&typeof body==='string'&&/<html[\s>]/i.test(body))body=portal.renderOverview(body,s,req.query,sections);
   return send.call(this,body);
  };
  return next();
 }));
 app.get('/org-sponsors',show('Sponsors & Pipeline',view.pipeline));
 app.get('/org-sponsors/:id',handle(async(req,res)=>{const s=await access(req,q),d=await data.load(q,s),a=d.advertisers.find(a=>Number(a.id)===id(req.params.id));if(!a)throw fail('Sponsor not found in your permitted locations.',404);if(req.query.task&&!d.tasks.some(t=>Number(t.id)===id(req.query.task)&&t.advertiser_id===a.id))throw fail('Follow-up not found.',404);if(req.query.opportunity&&!d.opportunities.some(o=>Number(o.id)===id(req.query.opportunity)&&o.advertiser_id===a.id))throw fail('Opportunity not found.',404);res.send(view.page(s,a.name,view.detail(s,d,a,req.query,token(req))+await require('./sponsor-journey-report').timeline(q,s,a.id)));}));
 app.get('/org-workflow-settings',show('Workflow preferences',(s,d,query,t)=>view.preferences(s,d,t)));
 app.post('/org-workflow-settings',handle(async(req,res)=>{checkToken(req);const target=await transaction(pool,async query=>{const s=await access(req,query);if(!s.canManage)throw fail('Only an organization administrator can change workflow preferences.');if(!['true','false'].includes(req.body.crm_enabled)||!/^\d+$/.test(String(req.body.version)))throw fail('Check the preference values.',400);const version=Number(req.body.version),enabled=req.body.crm_enabled==='true';
 const result=await query(`INSERT INTO organization_workflow_settings(organization_id,crm_enabled,updated_by) SELECT $1,$2,$3 WHERE $4::int=0 ON CONFLICT DO NOTHING RETURNING version`,[s.organizationId,enabled,s.actor,version]);
 const updated=version===0?result:await query('UPDATE organization_workflow_settings SET crm_enabled=$1,version=version+1,updated_by=$2,updated_at=now() WHERE organization_id=$3 AND version=$4 RETURNING version',[enabled,s.actor,s.organizationId,version]);
 if(!updated.rows.length)throw fail('Preferences changed since this page opened. Reload before saving.',409);
 await query('INSERT INTO organization_workflow_settings_audit(organization_id,crm_enabled,version,updated_by) VALUES($1,$2,$3,$4)',[s.organizationId,enabled,updated.rows[0].version,s.actor]);if(require('../enterprise/portal').enabled(s)&&req.body.crm_return_page==='overview'){
  const params={};
  if(['mine','all'].includes(req.body.return_view))params.view=req.body.return_view;
  for(const k of ['from','to'])if(req.body['return_'+k]&&validDate(req.body['return_'+k]))params[k]=req.body['return_'+k];
  return view.url(s,'/org-organization/'+s.organizationId,params);
 }
 return view.url(s,'/org-sponsors');});res.redirect(303,target);}));
 for(const kind of ['opportunity','task'])app.post('/org-workflow/'+kind+'/:id',handle(async(req,res)=>{checkToken(req);const target=await transaction(pool,async query=>{const s=await access(req,query);if(!s.canEdit)throw fail('Your account has read-only access.');const d=await data.load(query,s);if(!d.settings.crm_enabled)throw fail('CRM is off for this organization.',409);const rows=kind==='opportunity'?d.opportunities:d.tasks,r=rows.find(x=>Number(x.id)===id(req.params.id));if(!r)throw fail('Record not found in your permitted locations.',404);if(String(req.body.version)!==r.version)throw fail('This record changed since you opened it. Reload before saving.',409);
 let result,description;
 if(kind==='opportunity'){
  const stage=String(req.body.stage);if(!data.stages.filter(x=>x!=='Other').includes(stage))throw fail('Select a sales stage.',400);
  if(stage===r.sales_stage)return view.url(s,'/org-sponsors/'+r.advertiser_id,{opportunity:r.id,saved:1});
  result=await query('UPDATE advertiser_sales_opportunities SET sales_stage=$1,updated_at=clock_timestamp(),updated_by_user_id=$2 WHERE id=$3 AND organization_id=$4 AND updated_at::text=$5 RETURNING id',[stage,s.actor,r.id,s.organizationId,r.version]);description=r.sales_stage+' → '+stage;
 }else{
  const text=String(req.body.description||'').trim(),due=String(req.body.due_date||''),status=String(req.body.status);
  if(!text||text.length>300||!validDate(due)||!['Open','Complete'].includes(status))throw fail('Check the next action, due date and status.',400);
  result=await query(`UPDATE advertiser_relationship_tasks SET task_description=$1,due_date=$2,status=$3,completed_at=CASE WHEN $3='Complete' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=clock_timestamp(),updated_by_user_id=$4 WHERE id=$5 AND organization_id=$6 AND updated_at::text=$7 RETURNING id`,[text,due||null,status,s.actor,r.id,s.organizationId,r.version]);description=text+' · '+status+(due?' · Due '+due:'');
 }
 if(!result.rows.length)throw fail('This record changed since you opened it. Reload before saving.',409);
 await query('INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment) VALUES($1,$2,$3,$4,$5,$6)',[s.organizationId,r.advertiser_id,kind==='opportunity'?r.id:r.sales_opportunity_id,s.actor,kind==='opportunity'?'Sales stage changed':'Follow-up updated',description]);
 return view.url(s,'/org-sponsors/'+r.advertiser_id,{[kind]:r.id,saved:1});});res.redirect(303,target);}));
 require('./follow-up-assignment').mount(app,{q,pool,handle,token,checkToken,transaction});
 require('./sponsor-inquiry').mount(app,{q,pool,token,checkToken,transaction,handle});
 require('./sponsor-journey-report').mount(app,{q,handle});
 require('./campaign-routes').mount(app,{q,pool,token,checkToken,transaction,providers});
 require('./discovery-routes').mount(app,{q,pool,token,checkToken,transaction,providers});
}
module.exports={mount,transaction};
