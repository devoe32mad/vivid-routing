'use strict';
const {access,fail,id}=require('./access');
const data=require('./data');
const view=require('./view');
const responsibility=require('../responsibility-store');

function placementFor(d,task){
 const opportunity=d.opportunities.find(o=>o.id===task.sales_opportunity_id&&o.advertiser_id===task.advertiser_id);
 return opportunity&&d.model.roots.find(r=>r.kind==='opportunity'&&r.id===opportunity.organization_opportunity_id);
}
async function context(req,q){
 const s=await access(req,q);
 if(s.organizationId!==23||!s.canEdit)throw fail('You do not have permission to assign this follow-up.');
 const d=await data.load(q,s);
 const task=d.tasks.find(t=>t.id===id(req.params.task));
 if(!d.settings.crm_enabled||!task||task.status!=='Open')throw fail('Open follow-up unavailable.',404);
 const placement=placementFor(d,task);
 if(!placement||!s.locationIds.includes(placement.location_id))throw fail('Placement unavailable.',404);
 return {s,task,placement};
}
async function candidates(q,s,placement){
 // A name-only roster entry cannot own a CRM task. Offer accounts with access to the placement.
 const result=await q(`SELECT u.id,u.name,u.email FROM users u
 WHERE COALESCE(u.account_status,'active')='active' AND (
   ($4::boolean AND u.id=$3 AND u.role IN ('super_admin','admin')) OR EXISTS (
    SELECT 1 FROM organization_users ou WHERE ou.user_id=u.id AND ou.organization_id=$1 AND COALESCE(ou.is_active,true)
    AND (lower(ou.role) IN ('owner','organization_admin','district_admin') OR
     (lower(ou.role)='location_manager' AND EXISTS(SELECT 1 FROM location_users lu
      WHERE lu.user_id=u.id AND lu.organization_id=ou.organization_id AND lu.space_id=$2 AND COALESCE(lu.is_active,true))))))
 ORDER BY lower(COALESCE(u.name,u.email)),u.id`,[s.organizationId,placement.location_id,s.actor,s.isPlatformAdmin]);
 return result.rows;
}
const target=(s,task)=>view.url(s,'/org-sponsors/'+task.advertiser_id,{task:task.id})+'#task-'+task.id;
const path=task=>'/org-workflow/task/'+task.id+'/assign-rep';
async function rosterId(q,s,user){
 // Serialize first-time roster links for the same account without matching people by name.
 await q('SELECT pg_advisory_xact_lock($1::int,$2::int)',[s.organizationId,user.id]);
 const existing=(await q("SELECT id FROM organization_sales_reps WHERE organization_id=$1 AND dataset='live' AND user_id=$2 AND is_active ORDER BY id LIMIT 1",[s.organizationId,user.id])).rows[0];
 if(existing)return existing.id;
 if(!s.canManage)throw fail('An organization administrator must link this account to the placement roster first.');
 const label=String(user.name||user.email).slice(0,100);
 for(const name of [label,label.slice(0,75)+' (account '+user.id+')']){
  const row=(await q("INSERT INTO organization_sales_reps(organization_id,dataset,name,user_id) VALUES($1,'live',$2,$3) ON CONFLICT DO NOTHING RETURNING id",[s.organizationId,name,user.id])).rows[0];
  if(row)return row.id;
 }
 throw fail('This account could not be linked to the sales roster. Review its existing rep entries.',409);
}
function mount(app,{q,pool,handle,token,checkToken,transaction}){
 const route='/org-workflow/task/:task/assign-rep';
 app.get(route,handle(async(req,res)=>{
  const {s,task,placement}=await context(req,q);
  const people=await candidates(q,s,placement);
  const options=people.map(p=>`<option value="${p.id}" ${p.id===task.assigned_user_id?'selected':''}>${view.h(p.name||p.email)}${p.id===s.actor?' (you)':''}${p.name&&p.email?' · '+view.h(p.email):''}</option>`).join('');
  const body=`<p><a href="${view.h(target(s,task))}">← Back to follow-up</a></p><section class="wf-panel"><h2>${view.h(placement.title)}</h2><p>${view.h(task.task_description)}</p>${people.length?`<form method="post" action="${view.h(view.url(s,path(task)))}">
   <input type="hidden" name="csrf" value="${view.h(token(req))}"><input type="hidden" name="task_version" value="${view.h(task.version)}">
   <input type="hidden" name="placement_version" value="${placement.version}">
   <label>Sales rep<select name="user_id" required><option value="">Choose a rep</option>${options}</select></label>
   <label><input type="checkbox" name="set_placement" value="yes" style="width:auto"> Also make this rep responsible for this placement and its future inquiries</label>
   <button type="submit">Save assignment</button></form>`:'<p>No active accounts are available for this placement.</p>'}</section>`;
  res.send(view.page(s,'Assign rep',body));
 }));
 app.post(route,handle(async(req,res)=>{
  checkToken(req);
  const destination=await transaction(pool,async write=>{
   const {s,task,placement}=await context(req,write);
   const chosen=id(req.body.user_id);
   const user=(await candidates(write,s,placement)).find(p=>p.id===chosen);
   if(!user)throw fail('Select an active account with access to this placement.');
   if(req.body.task_version!==task.version)throw fail('This follow-up changed. Reopen it before assigning a rep.',409);
   const result=await write(`UPDATE advertiser_relationship_tasks SET assigned_user_id=$1,updated_at=clock_timestamp(),updated_by_user_id=$2
    WHERE id=$3 AND organization_id=$4 AND updated_at::text=$5 AND status='Open' RETURNING id`,[chosen,s.actor,task.id,s.organizationId,task.version]);
   if(!result.rows.length)throw fail('This follow-up changed. Reopen it before assigning a rep.',409);
   if(req.body.set_placement==='yes'){
    if(String(placement.version)!==req.body.placement_version)throw fail('Placement responsibility changed. Reopen the assignment.',409);
    const rep=await rosterId(write,s,user);
    if(rep!==placement.rep_id)await responsibility.save(write,s,placement,{...placement,rep_id:rep,due_date:responsibility.date(placement.due_date)},'User '+s.actor);
   }
   await write(`INSERT INTO contract_activity(organization_id,advertiser_id,sales_opportunity_id,user_id,activity_type,comment)
    VALUES($1,$2,$3,$4,'Follow-up assigned',$5)`,[s.organizationId,task.advertiser_id,task.sales_opportunity_id,s.actor,'Assigned to '+(user.name||user.email)]);
   return target(s,task);
  });
  res.redirect(303,destination);
 }));
}
module.exports={placementFor,path,mount};
