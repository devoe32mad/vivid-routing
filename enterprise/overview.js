'use strict';
const {access,fail}=require('../workflow/access');
const {h,url,visible,crmToggle}=require('../workflow/view');
const {day}=require('../workflow/data');

// Reuse the native report's date parsing while enforcing persisted permissions,
// including platform administrators and membership changes after sign-in.
async function nativeScope(req,q,organizationId,getDateFilter){
  const s=await access(req,q,organizationId),dates=getDateFilter(req);
  if(dates.error)throw fail(dates.error,400);
  const query=new URLSearchParams({organization_id:String(s.organizationId)});
  if(s.selectedLocationId)query.set('location_id',String(s.selectedLocationId));
  for(const [key,value] of [['from',dates.fromDate],['to',dates.toDate]])if(value)query.set(key,value);
  return {...s,organizationRole:s.role,isSuperAdmin:s.isPlatformAdmin,
    fromDate:dates.fromDate,toDate:dates.toDate,queryString:query.toString()};
}

function sections(s,data,query={},now=new Date(),token=''){
  const d=visible(data,s,query),today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const items=[],queue=(name,detail,label,target)=>items.push(`<li><div><strong>${h(name)}</strong><small>${h(detail)}</small></div><a href="${h(target)}">${h(label)} →</a></li>`);
  // Follow-ups use record IDs, so businesses with the same name stay separate.
  if(d.settings.crm_enabled)for(const t of d.tasks){
    const due=day(t.due_date);
    if(String(t.status).toLowerCase()!=='open'||!due||due>today)continue;
    queue(t.sponsor_name,t.task_description+' · '+(due<today?'Overdue since '+due:'Due today'),'Open follow-up',url(s,'/org-sponsors/'+t.advertiser_id,{task:t.id}));
  }
  const pending=d.requests.filter(r=>String(r.status).toLowerCase()==='pending');
  for(const r of pending)queue(r.business_name,r.opportunity_name,'Review request',url(s,'/org-advertising-request/'+r.id));
  // Artwork redesign is parked. Existing native placement responsibilities still
  // open their original records; no preview-only fulfillment tables are used.
  for(const r of d.model.roots){
    const due=day(r.due_date);
    if(!r.next_action||r.follow_up_status==='Complete'||(due&&due>today))continue;
    queue(r.title,r.next_action+(due?' · '+(due<today?'Overdue since '+due:'Due today'):''),'Open responsibility',url(s,'/org-responsibility',{kind:r.kind,id:r.id}));
  }
  const card=(label,value,target,detail)=>`<a class="sr-card" href="${h(target)}"><span>${h(label)}</span><strong>${h(value)}</strong><span class="sr-muted">${h(detail)} →</span></a>`;
  const more=(label,path,params={})=>`<a href="${h(url(s,path,params))}">${h(label)}</a>`;
  const work=`<section class="card" data-today-work><h2>Today’s work</h2>${items.length?`<ul class="sr-list">${items.join('')}</ul>`:'<p>No sponsor work needs your attention today.</p>'}</section>`;
  const sponsors=`<section data-sponsor-work><h2>Sponsor work</h2><div class="sr-grid">${card('New sponsor requests',pending.length,url(s,'/org-advertising-requests',{status:'Pending'}),'Review the requested placement')}${card(d.settings.crm_enabled?'Sponsors & Pipeline':'Sponsor records',d.settings.crm_enabled?d.opportunities.length:d.advertisers.length,url(s,'/org-sponsors',query.view==='mine'?{view:'mine'}:{}),d.settings.crm_enabled?'Open CRM records and next actions':'Open sponsor and request records')}</div><p class="ep-work-links">${s.canEdit?`<a class="btn" href="${h(url(s,'/org-campaign-builder'))}">Find sponsors →</a>`:''}${s.hasOrganizationWideAccess?more('Team assignments','/org-sales-reps')+more('Inventory','/org-marketplace')+more('Renewals','/org-renewals'):''}${more('Revenue Pipeline','/org-revenue-pipeline')}${more('Workflow preferences','/org-workflow-settings')}</p></section>`;
  const filters=`<details class="ep-work-filters"${s.selectedLocationId||query.view==='mine'?' open':''}><summary>Filter sponsor work</summary><form method="get"><input type="hidden" name="organization_id" value="${s.organizationId}">${['from','to'].filter(k=>/^\d{4}-\d{2}-\d{2}$/.test(query[k]||'')).map(k=>`<input type="hidden" name="${k}" value="${h(query[k])}">`).join('')}<label>Location<select name="location_id"><option value="">All permitted locations</option>${s.locations.map(l=>`<option value="${l.id}"${Number(l.id)===s.selectedLocationId?' selected':''}>${h(l.name)}</option>`).join('')}</select></label><label>Work view<select name="view"><option value="all">All permitted work</option><option value="mine"${query.view==='mine'?' selected':''}>My work</option></select></label><button class="btn">Apply</button></form></details>`;
  return crmToggle(s,data,token,'overview',query)+work+sponsors+require('./portal').setupStep(s,data,query)+filters;
}

function decorate(html,state){
  const anchor=/<div\s+class="wrap"\s*>/;
  if(!anchor.test(html))throw Error('Native Overview content boundary changed.');
  html=html.replace(anchor,m=>m+state.overview);
  // The inherited native page offered this edit CTA even to read-only users.
  if(!state.scope.canEdit)html=html.replace(/<a\b[^>]*>\s*\+ Add Sponsorship\s*<\/a>/g,'');
  html=html.replace(/href="(\/org-[^"]+)"/g,(_match,value)=>{
    const target=new URL(value.replaceAll('&amp;','&'),'https://example.invalid');
    // The old business-breakdown route does not finish its available response.
    // Open the existing, filtered records behind each summary card instead.
    if(target.pathname==='/org-business-breakdown'){
      const destination={available:['/org-marketplace','Available'],pending:['/org-advertising-requests','Pending'],active:['/org-contracts','Active'],'advertiser-revenue':['/org-placement-report',null]}[target.searchParams.get('metric')];
      if(destination){target.pathname=destination[0];target.searchParams.delete('metric');if(destination[1])target.searchParams.set('status',destination[1]);}
    }
    target.searchParams.set('organization_id',String(state.scope.organizationId));
    if(state.scope.selectedLocationId)target.searchParams.set('location_id',String(state.scope.selectedLocationId));
    for(const key of ['from','to'])if(/^\d{4}-\d{2}-\d{2}$/.test(state.query[key]||''))target.searchParams.set(key,state.query[key]);
    return `href="${h(target.pathname+target.search+target.hash)}"`;
  });
  // Fix a malformed legacy opening tag without changing the report content.
  return html.replace(/<div\s+(?=<h2)/g,'');
}
module.exports={nativeScope,sections,decorate};
