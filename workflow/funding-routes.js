'use strict';
const {access,fail}=require('./access');
const {url,h,page}=require('./view');
const funding=require('./funding-search');
const {formDefaults}=require('./discovery-location');
const builder=require('../enterprise/campaign-builder');
const path='/org-funding';
const statusNames={open:'Open',rolling:'Rolling',forecast:'Forecast',posted:'Posted',unconfirmed:'Cycle unconfirmed'};

function render(s,campus,defaults,runs,selected,csrf){
  let content='<section class="panel wf-panel"><h1>Find funding</h1>';
  if(!campus)return content+'<p>A permitted campus is required to search for funding.</p></section>';
  if(s.locations.length>1)content+='<form method="get" action="'+path+'"><input type="hidden" name="organization_id" value="'+h(s.organizationId)+'"><label>Campus <select name="location_id">'+s.locations.map(l=>'<option value="'+h(l.id)+'" '+(Number(l.id)===campus?'selected':'')+'>'+h(l.name)+'</option>').join('')+'</select></label> <button>Use campus</button></form>';
  const address=defaults.address||defaults.market;
  content+='<p>'+h(s.locations.find(l=>Number(l.id)===campus)?.name||s.organizationName)+(address?' · '+h(address):'')+'</p>';
  const here=url(s,path,{location_id:campus});
  const previous=runs.find(r=>r.fingerprint===selected)||runs[0];
  if(s.canEdit)content+=`<form method="post" action="${h(here)}" class="wf-toolbar">
    <input type="hidden" name="csrf" value="${h(csrf)}">
    <label>Funding level <select name="level">${Object.entries(funding.levels).map(([value,label])=>`<option value="${value}" ${value===(previous?.level||'local')?'selected':''}>${label}</option>`).join('')}</select></label>
    <label>Project keywords <input required minlength="2" maxlength="200" name="project" placeholder="After-school STEM education" value="${h(previous?.project||'')}"></label>
    <label>Applicant type (optional) <input maxlength="200" name="applicant" placeholder="Private nonprofit high school" value="${h(previous?.applicant||'')}"></label>
    <button type="submit">Find funding</button></form><p>Local and state searches research official agency pages. Federal searches match project keywords on Grants.gov. Review eligibility in each notice.</p>`;
  const florida=/(?:,|^)\s*(?:FL|Florida)\s*$/i.test(defaults.market||'');
  if(florida){
    const county=/^Naples,\s*(?:FL|Florida)$/i.test(defaults.market);
    content+='<p>Public funding sources: '+(county?'<a href="https://www.collier.gov/Resident-Resources/Community-and-Human-Services-Division/Housing-Programs/Grants" target="_blank" rel="noopener noreferrer">Collier County community grants</a> · ':'')+'<a href="https://dos.fl.gov/cultural/grants/grant-programs/" target="_blank" rel="noopener noreferrer">Florida cultural grant programs</a></p>';
  }
  content+='</section>';
  if(previous){
    content+='<section class="panel wf-panel" aria-live="polite"><h2>'+h(funding.levels[previous.level])+' funding · '+h(previous.project)+'</h2><p>'+h(previous.market)+'</p>';
    if(previous.status==='Searching')content+='<p>Search in progress. Refresh this page to see the results.</p>';
    if(previous.status==='Failed')content+='<p role="alert">The funding source could not complete this search. Try again. Any previously saved results are shown below.</p>';
    if(previous.checked_at)content+='<p>Last checked '+h(new Date(previous.checked_at).toISOString().slice(0,10))+' · '+previous.programs.length+' results</p>';
    if(previous.status==='Complete'&&!previous.programs.length)content+='<p>No matching programs were found. Try broader project keywords or another funding level.</p>';
    for(const p of previous.programs)content+=`<article class="workflow-card wf-card"><div><h3>${h(p.title)}</h3><p>${h(p.funder)} · ${h(statusNames[p.status]||'Cycle unconfirmed')}</p>${p.summary?'<p>'+h(p.summary)+'</p>':''}<p>${h(p.eligibility||'Confirm applicant eligibility with the funder.')}</p><p>Amount: ${h(p.amount||'See official notice')} · Deadline: ${h(p.deadline||'See official notice')}</p><a href="${h(p.url)}" target="_blank" rel="noopener noreferrer">View official funding notice</a></div></article>`;
    content+='</section>';
    if(runs.length>1)content+='<section class="panel wf-panel"><h2>Recent searches</h2><ul>'+runs.map(r=>'<li><a href="'+h(url(s,path,{location_id:campus,search:r.fingerprint}))+'">'+h(funding.levels[r.level])+' · '+h(r.project)+'</a></li>').join('')+'</ul></section>';
  }
  return content;
}
function mount(app,{q,token,checkToken,handle}){
  async function context(req){
    const s=await access(req,q);
    if(!s.sponsorDiscovery)throw fail('Funding discovery is unavailable for this organization.',403);
    const campus=s.selectedLocationId||s.locationIds[0];
    const defaults=campus?await formDefaults(q,s,{space_id:campus},{campusFirst:true}):{};
    return {s,campus,defaults};
  }
  app.get(path,handle(async(req,res)=>{
    const {s,campus,defaults}=await context(req);
    const key=String(req.query.search||'');
    if(key&&!/^[a-f0-9]{64}$/.test(key))throw fail('Invalid funding search.',400);
    const runs=campus?(await q(`SELECT fingerprint,level,project,market,applicant,status,checked_at,programs FROM organization_funding_searches
      WHERE organization_id=$1 AND location_id=$2 ORDER BY (fingerprint=$3) DESC,updated_at DESC LIMIT 10`,[s.organizationId,campus,key])).rows:[];
    const body=render(s,campus,defaults,runs,key,token(req));
    return res.send(builder.enabled(s)?builder.shell(s,'Find funding',body,{section:'funding'}):page(s,'Find funding',body));
  }));
  app.post(path,handle(async(req,res)=>{
    checkToken(req);
    const {s,campus,defaults}=await context(req);
    if(!s.canEdit||!campus)throw fail('An editor with access to this campus is required.');
    const input=funding.criteria(req.body,defaults),job=await funding.reserve(q,s,campus,input);
    if(job.attempt){
      let programs=null;
      try{programs=await funding.find(input);}catch{}
      await funding.finish(q,s.organizationId,campus,job,programs);
    }
    return res.redirect(303,url(s,path,{location_id:campus,search:job.key}));
  }));
}
module.exports={mount};
