'use strict';
const assert=require('node:assert/strict');
// Native HTTP acceptance; only synthetic records in the guarded staging launcher.
async function verifyCampaign({origin,fixture:f,get:request,owner,reader,mgr}){
 let lastRoute;
 const get=async(path,cookie)=>{lastRoute=path;return request(path,cookie);};
 try{
 const evidence=[],base='?organization_id='+f.org,entry='/org-campaign-builder/new'+base+'&inventory_id='+f.inventory+'&advertiser_id='+f.sponsorIds[0];
 const hidden=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 const post=async(path,body,cookie)=>{lastRoute=path;const res=await fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie,'x-forwarded-proto':'https','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});await res.clone().arrayBuffer();return res;};
 const builder=await get('/org-campaign-builder'+base,owner);assert.equal(builder.status,200);assert.match(await builder.text(),/Choose inventory/);evidence.push('campaign-native-inventory');
 let response=await get(entry,owner),path,html;
 if(response.status===303){path=response.headers.get('location');response=await get(path,owner);}
 assert.equal(response.status,200);html=await response.text();assert.match(html,/Synthetic placement/);assert.match(html,/\$1,000\.00/);evidence.push('campaign-native-prefill');
 if(!path){const body={...hidden(html),owner_user_id:f.users['owner-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Year',term_length:'12',term_unit:'Months',recipient_email:'synthetic@example.invalid',email_subject:'Synthetic sponsor plan',email_body:'Synthetic draft for the existing placement. No message is sent.',due_date:'',action:'draft'};response=await post('/org-campaign-plans'+base,body,owner);assert.equal(response.status,303,'Native draft save');path=response.headers.get('location');html=await(await get(path,owner)).text();}
 assert.match(html,/Synthetic draft for the existing placement/);evidence.push('campaign-native-draft-save-resume');
 if(!html.includes('Open linked CRM opportunity')){const planId=/\/org-campaign-plans\/(\d+)/.exec(path)[1];const body={...hidden(html),owner_user_id:f.users['owner-a'],quoted_price:'1000.00',estimated_total:'1000.00',pricing_unit:'Year',term_length:'12',term_unit:'Months',recipient_email:'synthetic@example.invalid',email_subject:'Synthetic sponsor plan',email_body:'Synthetic draft for the existing placement. No message is sent.',due_date:'',action:'review',confirm_review:'yes'};response=await post('/org-campaign-plans/'+planId+base,body,owner);assert.equal(response.status,303,'Native reviewed plan save');path=response.headers.get('location');html=await(await get(path,owner)).text();}
 assert.match(html,/Open linked CRM opportunity/);assert.match(html,/Reviewed/);evidence.push('campaign-native-reviewed-crm-link');
 response=await get(entry,owner);assert.equal(response.status,303);assert.equal(response.headers.get('location').split('?')[0],path.split('?')[0]);evidence.push('campaign-repeat-resumes-same-plan');
 const ro=await get(path,reader);assert.equal(ro.status,200);const roHtml=await ro.text();assert.match(roHtml,/read-only access/);assert.doesNotMatch(roHtml,/>Save reviewed draft</);evidence.push('campaign-read-only-controls');
 response=await post(path,{...hidden(roHtml),action:'review',confirm_review:'yes'},reader);assert.equal(response.status,403);evidence.push('campaign-read-only-write-denied');
 assert.equal((await get('/org-campaign-builder/new'+base+'&inventory_id='+f.inventory+'&advertiser_id='+f.sponsorIds[1],mgr)).status,404);evidence.push('campaign-foreign-location-denied');
 const sponsorLink=/href="([^\"]+)">Open linked CRM opportunity/.exec(html)[1].replaceAll('&amp;','&');assert.match(await(await get(sponsorLink,owner)).text(),/Synthetic placement/);evidence.push('campaign-crm-drilldown');
 return evidence;
 }catch(e){e.message='Campaign acceptance at '+String(lastRoute).split('?')[0]+': '+e.message;throw e;}
}
module.exports={verifyCampaign};
