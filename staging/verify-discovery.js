'use strict';
const assert=require('node:assert/strict');
async function verifyDiscovery({origin,fixture:f,get:request,owner,reader,mgr}){
 let lastRoute;const evidence=[],base='?organization_id='+f.org,entry='/org-sponsor-discovery'+base+'&inventory_id='+f.inventory;
 const get=async(path,cookie)=>{lastRoute=path;return request(path,cookie);};
 const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 const post=async(path,body,cookie=owner)=>{lastRoute=path;const r=await fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie,'x-forwarded-proto':'https','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});await r.clone().arrayBuffer();return r;};
 try{
 let r=await get(entry,owner);assert.equal(r.status,200);let html=await r.text();assert.match(html,/Sample search only/);evidence.push('discovery-sample-provider-labelled');
 if(!html.includes('Sample Discovery Company')){
  const body={...hidden(html),keywords:'Dental services',search_location:'Fictional test city',confirm_search:'yes'};
  assert.equal((await post('/org-sponsor-searches'+base,body)).status,303);
  assert.equal((await post('/org-sponsor-searches'+base,body)).status,303);
  html=await(await get(entry,owner)).text();
 }
 assert.match(html,/Dental services/);assert.match(html,/Restaurants/);assert.match(html,/<strong>Complete<\/strong>/);evidence.push('discovery-results-and-receipt');
 const cards=[...html.matchAll(/<a class="wf-card"[\s\S]*?<\/a>/g)].map(m=>m[0]);const dental=cards.find(c=>c.includes('Dental services')),food=cards.find(c=>c.includes('Restaurants'));
 const link=card=>/href="([^"]+)"/.exec(card)[1].replaceAll('&amp;','&');assert.notEqual(link(dental),link(food));evidence.push('discovery-duplicate-names-distinct-ids');
 const candidate=link(dental);html=await(await get(candidate,owner)).text();assert.match(html,/Review the company identity|Confirm the business identity/);let planPath;
 const saved=/href="([^"]+)"><h3>Open saved sponsor plan/.exec(html);
 if(saved)planPath=saved[1].replaceAll('&amp;','&');
 else{const enroll=candidate.split('?')[0]+'/enroll'+base,body={...hidden(html),advertiser_id:'new',confirm_identity:'yes'};r=await post(enroll,body);assert.equal(r.status,303);planPath=r.headers.get('location');r=await post(enroll,body);assert.equal(r.status,303);assert.equal(r.headers.get('location'),planPath);}
 html=await(await get(planPath,owner)).text();assert.match(html,/Sample Discovery Company/);evidence.push('discovery-native-plan-resume');
 const planId=/\/org-campaign-plans\/(\d+)/.exec(planPath)[1];
 if(!html.includes('Open linked CRM opportunity')){
  const prior=/name="email_body"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)[1];
  const generate={...hidden(html),confirm_generate:'yes'};assert.equal((await post('/org-campaign-plans/'+planId+'/suggest'+base,generate)).status,303);
  assert.equal((await post('/org-campaign-plans/'+planId+'/suggest'+base,generate)).status,303);
  html=await(await get(planPath,owner)).text();assert.equal(/name="email_body"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)[1],prior);
  const apply=/action="([^"]+\/suggestions\/\d+\/apply[^\"]*)"/.exec(html)[1].replaceAll('&amp;','&');
  assert.equal((await post(apply,{...hidden(html),confirm_apply:'yes'})).status,303);html=await(await get(planPath,owner)).text();
  assert.match(/name="email_body"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)[1],/sample suggestion/);
  const body={...hidden(html),owner_user_id:f.users['manager-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Year',term_length:'12',term_unit:'Months',recipient_email:'discovery@staging.example.invalid',email_subject:'Synthetic discovered sponsor',email_body:'Reviewed synthetic sponsor draft. A sample suggestion was tested; no email was sent.',due_date:'',action:'review',confirm_review:'yes'};
  assert.equal((await post('/org-campaign-plans/'+planId+base,body)).status,303);html=await(await get(planPath,owner)).text();
 }
 assert.match(html,/sample suggestion/);assert.match(html,/Earlier suggestions are retained/);evidence.push('discovery-suggestion-review-and-apply');
 assert.match(html,/Open linked CRM opportunity/);evidence.push('discovery-reviewed-native-crm-link');
 assert.equal((await get(planPath,mgr)).status,200);evidence.push('discovery-assigned-location-plan-access');
 const ro=await get(planPath,reader);assert.equal(ro.status,200);const roHtml=await ro.text();assert.doesNotMatch(roHtml,/>Generate AI draft<|>Create sample suggestion<|>Use this draft</);assert.equal((await post('/org-campaign-plans/'+planId+'/suggest'+base,{...hidden(roHtml),confirm_generate:'yes'},reader)).status,403);evidence.push('discovery-read-only-generation-denied');
 assert.equal((await get('/org-sponsor-discovery'+base+'&inventory_id='+f.inventory+'&location_id='+f.hiddenLoc,mgr)).status,403);evidence.push('discovery-restricted-location-denied');
 return evidence;
 }catch(e){e.message='Discovery acceptance at '+String(lastRoute).split('?')[0]+': '+e.message;throw e;}
}
module.exports={verifyDiscovery};
