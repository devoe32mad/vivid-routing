'use strict';
const {randomBytes}=require('node:crypto');
const discovery=require('./discovery-location');
const directory=require('./local-directory');
const {access,fail,id}=require('./access'),campaign=require('./campaign-store'),store=require('./discovery-store'),view=require('./discovery-view'),base=require('./view'),validation=require('./discovery-providers');
function mount(app,{q,pool,token,checkToken,transaction,providers={}}){
 const handle=fn=>async(req,res)=>{try{res.set('Cache-Control','private, no-store');await fn(req,res);}catch(e){if(!e.status)console.error('Discovery request failed:',e.code||'ERROR');res.status(e.status||500).send(base.h(e.status?e.message:'Unable to complete this request. Saved records have been retained.'));}};
 const placementFields=(s,input)=>require('../enterprise/portal').enabled(s)?campaign.selectionParams(input):{};
 const context=async(req,query=q)=>{const s=await access(req,query),d=await campaign.load(query,s);return {s,d};};
 const plan=(d,value)=>{const p=d.plans.find(x=>x.id===id(value));if(!p)throw fail('Plan not found in your permitted records.',404);return p;};
 app.get('/org-sponsor-discovery',handle(async(req,res)=>{const {s,d}=await context(req),i=store.inventory(d,req.query.inventory_id);if(require('../enterprise/portal').enabled(s))campaign.selectedInventory(d,i,req.query);const provider=discovery.companyProvider(s,providers),defaults=s.sponsorDiscovery?await discovery.formDefaults(q,s,i):{};res.send(view.list(s,d,i,await store.load(q,s,i),token(req),randomBytes(24).toString('hex'),provider,{defaults,localPreview:s.sponsorDiscovery&&req.query.local_request?directory.criteria(req.query.local_request,req.query.radius,defaults.address):null,keywords:require('../enterprise/portal').enabled(s)?String(req.query.keywords||'').trim().slice(0,120):'',placementSelection:placementFields(s,req.query)}));}));
 app.get('/org-sponsor-candidates/:id',handle(async(req,res)=>{const {s,d}=await context(req),c=(await q('SELECT * FROM organization_sponsor_candidates WHERE id=$1 AND organization_id=$2 AND location_id=ANY($3::int[])',[id(req.params.id),s.organizationId,s.locationIds])).rows[0];if(!c)throw fail('Prospect not found.',404);const i=store.inventory(d,c.inventory_id);if(i.space_id!==c.location_id||c.plan_id&&!d.plans.some(p=>p.id===c.plan_id))throw fail('Prospect is outside your permitted records.',404);if(require('../enterprise/portal').enabled(s))campaign.selectedInventory(d,i,req.query);res.send(view.candidate(s,d,i,c,token(req),placementFields(s,req.query)));}));
 app.post('/org-sponsor-candidates/:id/contacts',handle(async(req,res)=>{
  checkToken(req);
  const {s,d}=await context(req);
  if(!s.sponsorDiscovery||!s.canEdit)throw fail('Editor access is required for an Apollo lookup.');
  const candidate=(await q("SELECT * FROM organization_sponsor_candidates WHERE id=$1 AND organization_id=$2 AND location_id=ANY($3::int[]) AND mode='live'",
    [id(req.params.id),s.organizationId,s.locationIds])).rows[0];
  if(!candidate)throw fail('Prospect not found.',404);
  const placement=store.inventory(d,candidate.inventory_id);
  if(placement.space_id!==candidate.location_id)throw fail('Prospect is outside your permitted records.',404);
  const contacts=await discovery.contactsForWebsite(candidate.facts.website);
  res.send(view.candidate(s,d,placement,candidate,token(req),placementFields(s,req.body),contacts));
 }));
 app.post('/org-sponsor-searches',handle(async(req,res)=>{checkToken(req);const begun=await transaction(pool,async query=>{const {s,d}=await context(req,query);if(require('../enterprise/portal').enabled(s))campaign.selectedInventory(d,store.inventory(d,req.body.inventory_id),req.body);let provider=discovery.companyProvider(s,providers);
 if(req.body.search_mode==='local'){
   if(!s.sponsorDiscovery)throw fail('Local discovery is unavailable for this organization.',403);
   const defaults=await discovery.formDefaults(query,s,store.inventory(d,req.body.inventory_id));
   provider=directory.provider(defaults.address);
 }
 return {...await store.beginSearch(query,s,d,req.body,provider),provider};});
 if(begun.fresh){try{const raw=await begun.provider.search(begun.run.criteria),rows=validation.normalize(raw.map(r=>({...r.facts,provider_id:r.provider_id})),begun.provider.name);await transaction(pool,async query=>{const {s,d}=await context(req,query);await store.finishSearch(query,s,d,begun.run,rows);});}catch{await q("UPDATE organization_sponsor_searches SET status='Failed',error_message='Search could not finish. No new results were added. Please try a new search.',finished_at=now() WHERE id=$1 AND status='Running'",[begun.run.id]);}}
 const {s}=await context(req);res.redirect(303,base.url(s,'/org-sponsor-discovery',{inventory_id:begun.run.inventory_id,...placementFields(s,req.body)}));}));
 app.post('/org-sponsor-candidates/:id/enroll',handle(async(req,res)=>{checkToken(req);const dest=await transaction(pool,async query=>{const {s,d}=await context(req,query),p=await store.enroll(query,s,d,req.params.id,req.body);return base.url(s,'/org-campaign-plans/'+p.id,{saved:1,...placementFields(s,req.body)});});res.redirect(303,dest);}));
 app.post('/org-campaign-plans/:id/suggest',handle(async(req,res)=>{checkToken(req);const begun=await transaction(pool,async query=>{const {s,d}=await context(req,query);return store.beginProposal(query,s,d,plan(d,req.params.id),req.body,providers.drafts);});
 if(begun.fresh){try{const content=validation.proposal(await providers.drafts.generate(begun.facts));await transaction(pool,async query=>{const {s,d}=await context(req,query),p=plan(d,req.params.id);store.editable(s,store.inventory(d,p.inventory_id));if(store.digest(store.inputs(s,d,p))!==begun.row.input_hash)throw fail('Saved facts changed.',409);await query("UPDATE organization_outreach_proposals SET status='Complete',content=$1::jsonb,finished_at=now() WHERE id=$2 AND status='Running'",[JSON.stringify(content),begun.row.id]);});}catch{await q("UPDATE organization_outreach_proposals SET status='Failed',error_message='Draft assistance could not finish. Your saved email has not changed.',finished_at=now() WHERE id=$1 AND status='Running'",[begun.row.id]);}}
 const {s}=await context(req);res.redirect(303,base.url(s,'/org-campaign-plans/'+req.params.id)+'#draft-assistance');}));
 app.post('/org-campaign-plans/:id/suggestions/:proposal/apply',handle(async(req,res)=>{checkToken(req);const dest=await transaction(pool,async query=>{const {s,d}=await context(req,query),p=plan(d,req.params.id);await store.applyProposal(query,s,d,p,req.params.proposal,req.body);return base.url(s,'/org-campaign-plans/'+p.id,{saved:1});});res.redirect(303,dest);}));
}
module.exports={mount};
