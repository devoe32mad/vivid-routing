'use strict';
const {h,url,page}=require('./view');
const fit=require('./sponsor-fit-view');
const hidden=(n,v)=>`<input type="hidden" name="${n}" value="${h(v)}">`;
function queueLanding(s,i,selection,csrf,panel,address){
 const ctx={inventory_id:i.id,...selection};
 const controls=`<nav class="wf-toolbar" aria-label="Sponsor search options">
   <a class="wf-button" href="${h(url(s,'/org-sponsor-discovery',ctx))}">Customize search</a>
   <a href="${h(url(s,'/org-campaign-builder',{section:'search',...ctx,sponsor_view:'records'}))}">Your sponsor records</a>
   <a href="${h(url(s,'/org-campaign-builder',{section:'inventory'}))}">Change placement</a></nav>`;
 const empty=address?'Choose an available placement to see local prospects.':'Save a street address for this organization or location to see local prospects.';
 const body=`<p><strong>${h(i.title)}</strong> · ${h(i.location_name)}</p>${controls}${panel||'<p>'+empty+'</p>'}`+fit.controller(s,i,selection,csrf);
 const reviewed=require('../enterprise/campaign-builder');
 return reviewed.enabled(s)?reviewed.discovery(s,'Search sponsors',body,i.id,null,selection):page(s,'Search sponsors',body);
}
function list(s,d,i,rows,csrf,requestKey,provider,{defaults={},keywords='',placementSelection={},localPreview,queuePanel=''}={}){
 const selection={inventory_id:i.id,...placementSelection},placementInputs=Object.entries(placementSelection).map(([name,value])=>hidden(name,value)).join('');
 const sample=provider?.mode==='sample';let b=`<p><a href="${h(s.sponsorDiscovery?url(s,'/org-sponsor-discovery',{...selection,list:'queue'}):url(s,'/org-campaign-builder',selection))}">← ${s.sponsorDiscovery?'Local sponsor queue':'Choose a sponsor'}</a></p><section class="wf-panel"><h2>Find sponsors for ${h(i.title)}</h2><p>${h(i.location_name)}</p><p>Search for companies, review their identity and business type, then prepare a sponsor plan.</p>`;
 if(s.sponsorDiscovery&&!require('../enterprise/campaign-builder').enabled(s))b+='<p><a href="'+h(url(s,'/org-funding',{location_id:i.space_id}))+'">Find funding</a></p>';
 if(keywords)b+='<p class="wf-muted">Search keyword prefilled for review. Change it or confirm it before running a search.</p>';
 if(s.sponsorDiscovery)b+=`<p><strong>Organization search address</strong><br>${h(defaults.address||'Add an organization address or select a location with a saved address.')}</p>`;
 if(s.sponsorDiscovery && s.canEdit && defaults.address) {
   b+=`<form method="get" action="/org-sponsor-discovery" class="wf-toolbar">
     ${hidden('organization_id',s.organizationId)}${s.selectedLocationId?hidden('location_id',s.selectedLocationId):''}${hidden('inventory_id',i.id)}${placementInputs}
     <label>Who should Vivid find?<input name="local_request" value="${h(localPreview?.keywords||keywords)}" maxlength="120" required placeholder="Dentists within 10 miles"></label>
     <label>Radius in miles<input type="number" name="radius" min="1" max="50" value="${h(localPreview?.radius||10)}" required></label>
     <small>A distance in your request overrides the radius field.</small>
     <button>Review search</button></form>`;
   if(localPreview)b+=`<form method="post" action="${h(url(s,'/org-sponsor-searches'))}" class="wf-toolbar">
     ${hidden('csrf',csrf)}${hidden('search_mode','local')}${hidden('confirm_search','yes')}${hidden('request_key',requestKey)}
     ${hidden('inventory_id',i.id)}${placementInputs}${hidden('keywords',localPreview.keywords)}${hidden('radius',localPreview.radius)}
     <p><strong>${h(localPreview.category ? [localPreview.cuisine,localPreview.category].filter(Boolean).join(' ') : localPreview.keywords)}</strong> within ${h(localPreview.radius)} miles of ${h(localPreview.location)}</p>
     <button>Find up to 25 nearby businesses</button></form>`;
 }
 if(sample)b+='<p class="wf-notice">Sample search only. The companies below are fictional fixtures; this does not search Apollo or use credits.</p>';
 if(provider?.search&&s.canEdit)b+=`<form method="post" action="${h(url(s,'/org-sponsor-searches'))}" class="wf-toolbar">${hidden('csrf',csrf)}${hidden('request_key',requestKey)}${hidden('inventory_id',i.id)}${placementInputs}<label>Business type or keyword<input name="keywords" value="${h(keywords)}" maxlength="120" required placeholder="Dentists, restaurants, home services"></label><label>Headquarters market<input name="search_location" value="${h(defaults.market||'')}" maxlength="120" required placeholder="City and state"></label><p>Location filters use company headquarters. They do not confirm a local branch or a distance from campus.</p><label><input type="checkbox" name="confirm_search" value="yes" required> ${sample?'Load the fictional sample results.':'Run one company search (may use provider credits).'}</label><button>${sample?'Load sample search':provider.limit===25?'Find up to 25 companies':'Search companies'}</button></form>`;
 else if(!s.sponsorDiscovery||!s.canEdit)b+=`<p class="wf-notice">${s.canEdit?'Company search is not connected in this workspace. Existing saved results are available below.':'Your account has read-only access.'}</p>`;
 b+='</section><section><h2>Search results</h2><div class="wf-grid">';
 const last=rows.searches.find(r=>r.status==='Complete'&&Array.isArray(r.provider_ids));
 const byId=new Map(rows.candidates.filter(c=>c.provider===last?.provider).map(c=>[c.provider_id,c]));
 const shown=s.sponsorDiscovery&&last?last.provider_ids.map(id=>byId.get(id)).filter(Boolean):rows.candidates;
 const resultCard=c=>`<a class="wf-card" href="${h(url(s,'/org-sponsor-candidates/'+c.id,placementSelection))}"><h3>${h(c.facts.name)}</h3><p>${h(c.facts.business_type||'Business type not recorded')} · ${h(c.provider==='local-directory'?c.facts.address:c.facts.headquarters||'Headquarters not recorded')}${c.provider==='local-directory'?' · '+h(c.facts.miles)+' mi':''}</p>${s.sponsorDiscovery&&c.mode==='live'?fit.badge(c.provider,c.provider_id):''}<p>${c.mode==='sample'?'Fictional sample · ':''}${c.plan_id?'Plan saved':'Needs review'}</p><span>${c.plan_id?'Open saved plan':'Review company'} →</span></a>`;
 b+=shown.map(resultCard).join('')||'<p>No saved results for this placement yet.</p>';
 b+='</div></section>'+queuePanel+'<section class="wf-panel"><h2>Search history</h2>';
 b+=rows.searches.map(r=>`<p><strong>${h(r.status)}</strong> · ${h(r.criteria.keywords)} · ${h(r.criteria.location)}${r.criteria.radius?' · '+h(r.criteria.radius)+' mi':''} · ${r.result_count} results · ${h(r.provider)}${r.mode==='sample'?' · Sample':''}<br>${h(r.error_message)} <span class="wf-muted">${h(new Date(r.created_at).toISOString())}</span></p>`).join('')||'<p>No searches yet.</p>';
 if(s.sponsorDiscovery&&last)b+=`<p>Latest completed search: ${h(last.criteria.keywords)} · ${h(last.criteria.location)} · ${last.result_count} companies.</p>`;
 b+='<p class="wf-muted">Saved companies keep their original facts for review. Repeating a search reuses the same provider identity. If a search is interrupted, submit a new search; previous results remain available.</p></section>';
 if(s.sponsorDiscovery)b+=fit.controller(s,i,placementSelection,csrf);
 return require('../enterprise/campaign-builder').enabled(s)?require('../enterprise/campaign-builder').discovery(s,'Search sponsors',b,i.id,null,placementSelection):page(s,'Sponsor discovery',b);
}
function candidate(s,d,i,c,csrf,placementSelection={},contacts){
 const placementInputs=Object.entries(placementSelection).map(([name,value])=>hidden(name,value)).join('');
 let b=`<p><a href="${h(url(s,'/org-sponsor-discovery',{inventory_id:i.id,...placementSelection}))}">← Search results</a></p><section class="wf-panel"><h2>${h(c.facts.name)}</h2><p>${h(c.facts.business_type||'Business type not recorded')} · ${h(c.provider==='local-directory'?c.facts.address:c.facts.headquarters||'Headquarters not recorded')}${c.provider==='local-directory'?' · '+h(c.facts.miles)+' mi':''}</p><p>${h(c.facts.description)}</p><p>Source: ${h(c.provider)}${c.mode==='sample'?' · Fictional sample':''} · Provider record ${h(c.provider_id)}</p>${c.facts.website?`<p><a href="${h(c.facts.website)}" target="_blank" rel="noopener noreferrer">Company website →</a></p>`:''}${c.facts.source_url?`<p><a href="${h(c.facts.source_url)}" target="_blank" rel="noopener noreferrer">Company source →</a></p>`:''}<p>Confirm the business identity, local presence and contact before outreach. These results do not establish sponsorship interest or giving history.</p></section>`;
 if(s.sponsorDiscovery && c.mode==='live')b+=fit.badge(c.provider,c.provider_id)+fit.controller(s,i,placementSelection,csrf);
 if(s.sponsorDiscovery && s.canEdit && c.mode==='live' && c.facts.website && require('./discovery-location').companyProvider(s,{})){
   b+=`<section class="wf-panel"><h2>Apollo contacts</h2><form method="post" action="${h(url(s,'/org-sponsor-candidates/'+c.id+'/contacts'))}">
   ${hidden('csrf',csrf)}${placementInputs}<button>Find contact in Apollo</button></form>`;
   if(contacts)b+=contacts.length?`<ul>${contacts.map(p=>'<li>'+h(p.name)+' · '+h(p.title)+' · '+h(p.organization)+'</li>').join('')}</ul>`:'<p>No matching contact was returned for this business website.</p>';
   b+='</section>';
 }
 if(c.plan_id)b+=`<a class="wf-card" href="${h(url(s,'/org-campaign-plans/'+c.plan_id,placementSelection))}"><h3>Open saved sponsor plan →</h3><p>The same plan and sponsor record are reused.</p></a>`;
 else if(s.canEdit)b+=`<section class="wf-panel"><h2>Choose the sponsor record</h2><p>Review existing records before creating another sponsor. Similar names are never merged automatically.</p><form method="post" action="${h(url(s,'/org-sponsor-candidates/'+c.id+'/enroll'))}">${hidden('csrf',csrf)}${hidden('version',c.version)}${placementInputs}<label>Sponsor identity<select name="advertiser_id" required><option value="">Choose an existing record or create a new sponsor</option>${d.advertisers.map(a=>`<option value="${a.id}">${h(a.name)} · #${a.id} · ${h(a.website||a.contact_email||'Contact not recorded')}</option>`).join('')}<option value="new">Create a new sponsor for ${h(c.facts.name)}</option></select></label><label><input type="checkbox" name="confirm_identity" value="yes" required> I reviewed the company identity and existing sponsor records.</label><p>Creates or resumes a draft plan. The contact email remains blank unless it is already recorded. Review the draft to add a CRM opportunity in the background, regardless of CRM visibility.</p><button>Prepare sponsor plan →</button></form></section>`;
 else b+='<p>Your account has read-only access.</p>';
 return require('../enterprise/campaign-builder').enabled(s)?require('../enterprise/campaign-builder').discovery(s,'Review sponsor',b,i.id,c.advertiser_id,placementSelection):page(s,'Review sponsor',b);
}
function assistance(s,p,rows,csrf,provider){const sample=provider?.mode==='sample',current=rows.find(x=>x.plan_version===p.version);let b=`<section class="wf-panel"><h2>Draft assistance</h2><p>Save your changes first. Suggestions use the saved plan and must be reviewed before replacing your email draft.</p>`;
 if(sample)b+='<p class="wf-notice">Sample assistance only. This tests the review workflow using fixed text, without calling AI.</p>';
 if(!provider?.generate)b+='<p>AI draft assistance is not connected in this workspace.</p>';
 else if(!current&&s.canEdit)b+=`<form method="post" action="${h(url(s,'/org-campaign-plans/'+p.id+'/suggest'))}">${hidden('csrf',csrf)}${hidden('version',p.version)}<label><input type="checkbox" name="confirm_generate" value="yes" required> ${sample?'Create a sample suggestion from this saved plan.':'Use this saved plan to generate an AI draft for my review.'}</label><button>${sample?'Create sample suggestion':'Generate AI draft'}</button></form>`;
 if(current){b+=`<p><strong>${h(current.status)}</strong> · ${h(current.provider)}${current.mode==='sample'?' · Sample':''}</p>`;if(current.content){b+=`<h3>${h(current.content.subject)}</h3><pre style="white-space:pre-wrap;font:inherit">${h(current.content.body)}</pre><ul>${current.content.review_notes.map(n=>`<li>${h(n)}</li>`).join('')}</ul>`;if(current.status==='Complete'&&s.canEdit)b+=`<form method="post" action="${h(url(s,'/org-campaign-plans/'+p.id+'/suggestions/'+current.id+'/apply'))}">${hidden('csrf',csrf)}${hidden('version',p.version)}<label><input type="checkbox" name="confirm_apply" value="yes" required> I reviewed the suggested facts, terms and message.</label><button>Use this draft</button><p>This replaces the saved subject and message and sets the plan back to Draft. Review it again before outreach.</p></form>`;}else b+=`<p>${h(current.error_message||'A suggestion is being prepared. Reload to check its status.')}</p><p>If the attempt failed or was interrupted, save the plan again before requesting a new suggestion.</p>`;}
 if(rows.some(x=>x.plan_version!==p.version))b+='<p class="wf-muted">Earlier suggestions are retained in the audit record. Only a suggestion for the current saved version can be applied.</p>';
 return b+'</section>';
}
module.exports={list,queueLanding,candidate,assistance};
