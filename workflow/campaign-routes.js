'use strict';
const {access,fail,id}=require('./access'),store=require('./campaign-store'),view=require('./campaign-view'),base=require('./view');
const pilot=require('./sjn-email-pilot');
const outreachTemplates=require('./sjn-outreach-templates');
const reviewed=require('../enterprise/campaign-builder');
function mount(app,{q,pool,token,checkToken,transaction,providers={}}){
 const pilotConfig=pilot.settings(process.env);
 pilot.mount(app,{q,pool,transaction,token,checkToken,config:pilotConfig});
 const handle=fn=>async(req,res)=>{try{res.set('Cache-Control','private, no-store');await fn(req,res);}catch(e){if(!e.status)console.error('Campaign plan request failed:',e.code||e.message);res.status(e.status||500).send(base.h(e.status?e.message:'Unable to load this campaign plan. Please try again.'));}};
 outreachTemplates.mount(app,{q,token,checkToken,handle,page:(s,title,body)=>reviewed.enabled(s)
  ? reviewed.shell(s,title,`<div class="school-start"><h1>${base.h(title)}</h1></div>${body}`,{section:'templates'})
  : base.page(s,title,`<p><a href="${base.h(base.url(s,'/org-campaign-builder'))}">← Campaign Builder</a></p>${body}`)});
 async function editorPlan(q,s,d,i,p,input){
  if(!reviewed.enabled(s))return p;
  const chosen=s.canEdit?store.withInventorySelection(d,i,p,input):p;
  return store.suggestedOptions(q,s,d,i,chosen);
 }
 const plan=(d,value)=>{const p=d.plans.find(p=>p.id===id(value));if(!p)throw fail('Campaign plan not found in your permitted records.',404);return p;};
 app.get('/org-campaign-builder',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s);if(req.query.inventory_id&&!d.inventory.some(i=>i.id===id(req.query.inventory_id)))throw fail('Placement not found.',404);token(req);
  const searchRequested=req.query.section==='search'||(!req.query.section&&req.query.inventory_id);
  if(s.sponsorDiscovery&&searchRequested&&req.query.sponsor_view!=='records'&&!Object.hasOwn(req.query,'search')){
   const item=req.query.inventory_id?d.inventory.find(i=>i.id===id(req.query.inventory_id)):d.inventory.find(store.available);
   if(item&&store.available(item)){
    const selection=reviewed.enabled(s)?store.selectionParams(req.query):{};
    return res.redirect(base.url(s,'/org-sponsor-discovery',{inventory_id:item.id,...selection,list:'queue'}));
   }
  }
  const testPath=pilotConfig&&s.canManage&&s.organizationId===pilot.organizationId?pilot.path:null;if(!reviewed.enabled(s))return res.send(view.list(s,d,req.query,testPath));
  s.pilotPath=testPath;
  if(testPath&&req.query.section==='follow-ups')d.pilot=(await q('SELECT initial_state,follow_up_state,follow_up_at FROM organization_sjn_email_pilot WHERE organization_id=$1',[s.organizationId])).rows[0];
  res.send(reviewed.list(s,d,req.query));}));
 app.get('/org-campaign-builder/new',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s),{i,a}=store.selections(d,req.query.inventory_id,req.query.advertiser_id);const prior=d.plans.find(p=>p.inventory_id===i.id&&p.advertiser_id===a.id);if(prior)return res.redirect(303,base.url(s,'/org-campaign-plans/'+prior.id,reviewed.enabled(s)?store.selectionParams(req.query):{}));if(!store.available(i))throw fail('This placement is no longer available.',409);res.send(view.editor(s,d,i,a,await editorPlan(q,s,d,i,store.defaults(s,d,i,a),req.query),token(req),await store.canPrice(q,s,i.space_id)));}));
 app.get('/org-campaign-plans/:id',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s),p=plan(d,req.params.id),{i,a}=store.selections(d,p.inventory_id,p.advertiser_id);const activity=(await q('SELECT x.action,x.version,x.created_at,u.name AS actor_name FROM organization_campaign_plan_activity x JOIN users u ON u.id=x.actor_id WHERE x.organization_id=$1 AND x.plan_id=$2 ORDER BY x.version DESC LIMIT 30',[s.organizationId,p.id])).rows;res.send(view.editor(s,d,i,a,await editorPlan(q,s,d,i,p,req.query),token(req),await store.canPrice(q,s,i.space_id),{activity,saved:req.query.saved==='1',assistance:require('./discovery-view').assistance(s,p,(await q('SELECT * FROM organization_outreach_proposals WHERE organization_id=$1 AND plan_id=$2 ORDER BY id DESC LIMIT 20',[s.organizationId,p.id])).rows,token(req),providers.drafts)}));}));
 for(const path of ['/org-campaign-plans','/org-campaign-plans/:id'])app.post(path,handle(async(req,res)=>{
 checkToken(req);
 try{const destination=await transaction(pool,async query=>{const s=await access(req,query),d=await store.load(query,s),p=req.params.id?plan(d,req.params.id):null;const saved=await store.save(query,s,d,req.body,p);return base.url(s,'/org-campaign-plans/'+saved.id,{saved:1});});res.redirect(303,destination);}
 catch(e){
  // Validation failures keep the user's draft on screen; rejected access/conflicts never expose records.
  if(e.status!==400)throw e;
  const s=await access(req,q),d=await store.load(q,s),p=req.params.id?plan(d,req.params.id):null,{i,a}=store.selections(d,p?.inventory_id||req.body.inventory_id,p?.advertiser_id||req.body.advertiser_id);
  const editable=['owner_user_id','estimated_total','quoted_price','pricing_unit','term_length','term_unit','recipient_email','email_subject','email_body','due_date'];const draft={...(p||store.defaults(s,d,i,a))};for(const k of editable)if(req.body[k]!==undefined)draft[k]=String(req.body[k]);
  // Invalid date text must not throw while redisplaying the validation error.
  if(!require('../responsibility-store').validDate(draft.due_date))draft.due_date='';
  if(reviewed.enabled(s)&&Object.keys(store.selectionParams(req.body)).length){
   draft.placement_options=[2,3].flatMap(position=>{
    const item=d.inventory.find(x=>store.optionKey(x)===req.body['additional_placement_'+position]);
    return item?[{position,inventory_id:item.id,location_id:item.space_id}]:[];
   });
  }
  res.status(400).send(view.editor(s,d,i,a,draft,token(req),await store.canPrice(q,s,i.space_id),{error:e.message}));
 }
 }));
}
module.exports={mount};
