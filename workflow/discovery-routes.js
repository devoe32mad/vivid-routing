'use strict';
const {randomBytes}=require('node:crypto');
const discovery=require('./discovery-location');
const directory=require('./local-directory');
const queue=require('./sponsor-queue');
const queueView=require('./sponsor-queue-view');
const {access,fail,id}=require('./access'),campaign=require('./campaign-store'),store=require('./discovery-store'),view=require('./discovery-view'),base=require('./view'),validation=require('./discovery-providers');
function mount(app,{q,pool,token,checkToken,transaction,providers={}}){
 const handle=fn=>async(req,res)=>{try{res.set('Cache-Control','private, no-store');await fn(req,res);}catch(e){if(!e.status)console.error('Discovery request failed:',e.code||'ERROR');res.status(e.status||500).send(base.h(e.status?e.message:'Unable to complete this request. Saved records have been retained.'));}};
 require('./funding-routes').mount(app,{q,token,checkToken,handle});
 const placementFields=(s,input)=>require('../enterprise/portal').enabled(s)?campaign.selectionParams(input):{};
 const context=async(req,query=q)=>{const s=await access(req,query),d=await campaign.load(query,s);return {s,d};};
 require('./sponsor-fit').mount(app,{q,context,handle,checkToken});
 const plan=(d,value)=>{const p=d.plans.find(x=>x.id===id(value));if(!p)throw fail('Plan not found in your permitted records.',404);return p;};
 app.get('/org-sponsor-discovery',handle(async(req,res)=>{
   const {s,d}=await context(req);
   const i=store.inventory(d,req.query.inventory_id);
   if(require('../enterprise/portal').enabled(s))campaign.selectedInventory(d,i,req.query);
   const provider=discovery.companyProvider(s,providers),defaults=s.sponsorDiscovery?await discovery.formDefaults(q,s,i):{};
   const selection=placementFields(s,req.query),csrf=token(req);
   const localPreview=s.sponsorDiscovery&&req.query.local_request?directory.criteria(req.query.local_request,req.query.radius,defaults.address):null;
   const queueLanding=s.sponsorDiscovery&&req.query.list==='queue';
   let queuePanel='';
   if(defaults.address&&campaign.available(i)){
     const k=queue.key(s,i,defaults.address);
     let state=await queue.state(q,k);
     if(queueLanding&&s.canEdit&&state.enabled&&!state.checked&&!state.ready.length){
       const job=await transaction(pool,query=>queue.begin(query,k,'auto'));
       if(job){
         await completeRefill(req,req.query,{address:defaults.address,k,job});
         state=await queue.state(q,k);
       }
     }
     queuePanel=queueView.panel(s,i,selection,csrf,state,defaults.address)+queueView.checks;
   }
   if(queueLanding)return res.send(view.queueLanding(s,i,selection,csrf,queuePanel,defaults.address));
   const keywords=require('../enterprise/portal').enabled(s)?String(req.query.keywords||'').trim().slice(0,120):'';
   res.send(view.list(s,d,i,await store.load(q,s,i),csrf,randomBytes(24).toString('hex'),provider,
     {defaults,localPreview,keywords,placementSelection:selection,queuePanel}));
 }));
 async function queueContext(req,query=q,input=req.body) {
   const {s,d}=await context(req,query);
   if(!s.sponsorDiscovery)throw fail('Local discovery is unavailable for this organization.');
   const placement=store.inventory(d,input.inventory_id);
   store.editable(s,placement);
   if(require('../enterprise/portal').enabled(s))campaign.selectedInventory(d,placement,input);
   const {address}=await discovery.formDefaults(query,s,placement);
   if(!address)throw fail('Save a street address before checking the local sponsor queue.',400);
   return {s,placement,address,k:queue.key(s,placement,address),selection:placementFields(s,input)};
 }
 async function completeRefill(req,input,result){
   if(!result.job)return;
   let matches=null;
   try{matches=await queue.fetchBatch(result.address,result.job);}catch{}
   await transaction(pool,async query=>{
     const current=await queueContext(req,query,input);
     if(current.k.some((value,n)=>value!==result.k[n]))throw fail('The search location changed. Reload the search page.',409);
     await queue.finish(query,current.k,result.job,matches);
   });
 }
 app.post('/org-sponsor-queue',handle(async(req,res)=>{
   checkToken(req);
   const action=req.body.action;
   if(!['auto','check','resume','pause','skip','review'].includes(action))throw fail('Invalid queue action.',400);
   const result=await transaction(pool,async query=>{
     const ctx=await queueContext(req,query);
     if(action==='review'){
       const candidateId=await queue.candidateForReview(query,ctx.k,req.body.provider_id,ctx.placement.id,ctx.s.actor);
       return {...ctx,candidateId};
     }
     return {...ctx,job:await queue.begin(query,ctx.k,action,req.body.provider_id)};
   });
   if(result.candidateId)return res.redirect(303,base.url(result.s,'/org-sponsor-candidates/'+result.candidateId,result.selection));
   await completeRefill(req,req.body,result);
   if(action==='auto'&&req.get('accept')==='application/json'){
     const ctx=await queueContext(req);
     return res.json({panel:queueView.panel(ctx.s,ctx.placement,ctx.selection,token(req),await queue.state(q,ctx.k),ctx.address)});
   }
   return res.redirect(303,base.url(result.s,'/org-sponsor-discovery',{inventory_id:result.placement.id,...result.selection,list:'queue'})+'#sponsor-queue');
 }));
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
