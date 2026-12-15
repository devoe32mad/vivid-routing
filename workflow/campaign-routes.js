'use strict';
const {access,fail,id}=require('./access'),store=require('./campaign-store'),view=require('./campaign-view'),base=require('./view'),outreach=require('./outreach');
function mount(app,{q,pool,token,checkToken,transaction,providers={}}){
 const handle=fn=>async(req,res,next)=>{try{res.set('Cache-Control','private, no-store');await fn(req,res,next);}catch(e){if(!e.status)console.error('Campaign plan request failed:',e.code||e.message);res.status(e.status||500).send(base.h(e.status?e.message:'Unable to load this campaign plan. Please try again.'));}};
 const plan=(d,value)=>{const p=d.plans.find(p=>p.id===id(value));if(!p)throw fail('Campaign plan not found in your permitted records.',404);return p;};
 // Historical enterprise entry links must reach the reviewed workspace too.
 // Advertiser help-request/detail routes and the advertiser portal are unchanged.
 for(const entry of ['/org-ai-growth','/org-ai-growth/app','/org-campaign-builder-requests'])app.get(entry,handle(async(req,res,next)=>{
  if(!require('../enterprise/campaign-builder').enabled())return next();
  const s=await access(req,q);res.redirect(303,base.url(s,'/org-campaign-builder'));
 }));
 app.get('/org-campaign-builder',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s);if(req.query.inventory_id&&!d.inventory.some(i=>i.id===id(req.query.inventory_id)))throw fail('Placement not found.',404);if(req.query.section==='follow-ups')await outreach.showRecipientStatus(q,s.organizationId,d.plans,providers.outreach);token(req);res.send(view.list(s,d,req.query));}));
 app.get('/org-campaign-builder/new',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s),{i,a}=store.selections(d,req.query.inventory_id,req.query.advertiser_id);const prior=d.plans.find(p=>p.inventory_id===i.id&&p.advertiser_id===a.id);if(prior)return res.redirect(303,base.url(s,'/org-campaign-plans/'+prior.id,store.selectionParams(req.query)));if(!store.available(i))throw fail('This placement is no longer available.',409);res.send(view.editor(s,d,i,a,await store.suggestedOptions(q,s,d,i,store.withInventorySelection(d,i,store.defaults(s,d,i,a),req.query)),token(req),await store.canPrice(q,s,i.space_id),{outreachAvailable:outreach.canSimulate(providers.outreach)}));}));
 app.get('/org-campaign-plans/:id',handle(async(req,res)=>{const s=await access(req,q),d=await store.load(q,s),p=plan(d,req.params.id),{i,a}=store.selections(d,p.inventory_id,p.advertiser_id);await outreach.showRecipientStatus(q,s.organizationId,[p],providers.outreach);const activity=(await q('SELECT x.action,x.version,x.created_at,u.name AS actor_name FROM organization_campaign_plan_activity x JOIN users u ON u.id=x.actor_id WHERE x.organization_id=$1 AND x.plan_id=$2 ORDER BY x.version DESC LIMIT 30',[s.organizationId,p.id])).rows;res.send(view.editor(s,d,i,a,await store.suggestedOptions(q,s,d,i,s.canEdit?store.withInventorySelection(d,i,p,req.query):p),token(req),await store.canPrice(q,s,i.space_id),{activity,saved:req.query.saved==='1',outreachAvailable:outreach.canSimulate(providers.outreach),apolloRecipient:app.locals.apolloOutreachRecipient,deliveryReceipts:await outreach.receipts(q,s.organizationId,p.id,providers.outreach,s.canEdit),assistance:require('./discovery-view').assistance(s,p,(await q('SELECT * FROM organization_outreach_proposals WHERE organization_id=$1 AND plan_id=$2 ORDER BY id DESC LIMIT 20',[s.organizationId,p.id])).rows,token(req),providers.drafts)}));}));
 app.post('/org-campaign-plans/:id/outreach',handle(async(req,res)=>{
  checkToken(req);const destination=await transaction(pool,async query=>{
   const s=await access(req,query),d=await store.load(query,s),p=plan(d,req.params.id);
   await outreach.action(query,s,p,req.body,providers.outreach);
   return base.url(s,'/org-campaign-plans/'+p.id,{saved:1});
  });res.redirect(303,destination);
 }));
 for(const path of ['/org-campaign-plans','/org-campaign-plans/:id'])app.post(path,handle(async(req,res)=>{
 checkToken(req);
 try{const destination=await transaction(pool,async query=>{const s=await access(req,query),d=await store.load(query,s),p=req.params.id?plan(d,req.params.id):null;const saved=await store.save(query,s,d,req.body,p);await outreach.save(query,s,saved,req.body,providers.outreach);return base.url(s,'/org-campaign-plans/'+saved.id,{saved:1});});res.redirect(303,destination);}
 catch(e){
  // Validation failures keep the user's draft on screen; rejected access/conflicts never expose records.
  if(e.status!==400)throw e;
  const s=await access(req,q),d=await store.load(q,s),p=req.params.id?plan(d,req.params.id):null,{i,a}=store.selections(d,p?.inventory_id||req.body.inventory_id,p?.advertiser_id||req.body.advertiser_id);
  const editable=['owner_user_id','estimated_total','quoted_price','pricing_unit','term_length','term_unit','recipient_email','email_subject','email_body','due_date','outreach_mode','follow_up_mode','follow_up_days'];const draft={...(p||store.defaults(s,d,i,a))};for(const k of editable)if(req.body[k]!==undefined)draft[k]=String(req.body[k]);
  // Invalid date text must not throw while redisplaying the validation error.
  if(!require('../responsibility-store').validDate(draft.due_date))draft.due_date='';
  if(!p?.initial_simulated_at&&['additional_placement_2','additional_placement_3'].some(k=>Object.hasOwn(req.body,k))){
   draft.placement_options=[2,3].map(position=>{const raw=String(req.body['additional_placement_'+position]||''),x=d.inventory.find(i=>store.optionKey(i)===raw);return x?{position,inventory_id:x.id,location_id:x.space_id}:raw.endsWith(':unavailable')?p?.placement_options?.find(x=>x.position===position):null;}).filter(Boolean);
  }
  res.status(400).send(view.editor(s,d,i,a,draft,token(req),await store.canPrice(q,s,i.space_id),{error:e.message,outreachAvailable:outreach.canSimulate(providers.outreach)}));
 }
 }));
}
module.exports={mount};
