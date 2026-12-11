'use strict';
// Read-only executive decision screen. Native reports remain available.
const {access,fail}=require('../workflow/access');
const {h,url,page}=require('../workflow/view');
const {money,day}=require('../workflow/data');
const {validDate,load:responsibility}=require('../responsibility-store');
const MS=86400000,UNKNOWN='Unclassified',UNKNOWN_KEY='__unclassified__',UNLINKED='Unlinked advertiser',CLICKS=new Set(['offer','maps','waze','destination_click']);
const norm=v=>String(v??'').trim(),lower=v=>norm(v).toLowerCase(),id=v=>Number(v)||null;
const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*MS).toISOString().slice(0,10);
const number=v=>Number(v||0).toLocaleString('en-US');
const value=v=>money(typeof v==='bigint'?v:BigInt(v||0));
function recordedMoney(v){
 const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v??0));
 if(!m)return 'Value not recorded';
 const frac=(m[3]||'').padEnd(3,'0'),cents=BigInt(m[2])*100n+BigInt(frac.slice(0,2))+(frac[2]>='5'?1n:0n);
 return money(m[1]?-cents:cents);
}
const pair=(q,c)=>q+':'+(c||0);
const unique=values=>[...new Set(values.filter(v=>v!==null&&v!==undefined&&v!==''))];
const minimum=values=>values.filter(Boolean).sort()[0]||'';
const maximum=values=>values.filter(Boolean).sort().at(-1)||'';
function period(query,now=new Date()){
 const today=day(now),to=norm(query.to)||today;
 if(!validDate(to)||to>today)throw fail('Choose valid dates ending today or earlier.',400);
 const from=norm(query.from)||plus(to,-29);
 if(!validDate(from)||from>to)throw fail('Choose valid dates ending today or earlier.',400);
 const days=Math.round((Date.parse(to)-Date.parse(from))/MS)+1;
 if(days>366)throw fail('Choose a date range of 366 days or fewer.',400);
 return {from,to,days,previousFrom:plus(from,-days),previousTo:plus(from,-1),today};
}
const groupBy=(rows,key)=>{const m=new Map();for(const row of rows){const k=key(row);if(!m.has(k))m.set(k,[]);m.get(k).push(row);}return m;};
const index=(rows,key)=>new Map(rows.map(r=>[key(r),r]));
function categoryFor(rows){
 const categories=new Map();for(const r of rows||[]){const v=norm(r.business_category);if(v)categories.set(lower(v),v);}
 return categories.size===1?{key:[...categories.keys()][0],label:[...categories.values()][0]}:{key:UNKNOWN_KEY,label:UNKNOWN,conflicting:categories.size>1};
}
function contractWindow(c,today){
 const status=lower(c.status),start=day(c.start_date)||day(c.activated_at);
 if(!start||(!['active','renewed','expired','completed'].includes(status)&&!c.activated_at))return null;
 const end=minimum([day(c.end_date),day(c.cancelled_at),day(c.terminated_at),day(c.renewed_at),status==='active'?today:'']);
 if(!end||end<start)return null;
 return {start,end};
}
function assignmentWindow(a,qr,p){
 const start=maximum([day(a.started_at)||day(a.assigned_at),day(a.c_start_date),day(a.c_live_date),day(qr.live_date),p.previousFrom]);
 if(!a.started_at&&!a.assigned_at)return null;
 const knownEnd=minimum([day(a.ended_at),day(a.c_end_date),day(a.c_archived_at),day(qr.end_date),day(qr.archived_at)]);
 if((a.is_active===false||a.c_archived||qr.is_active===false||qr.is_archived)&&!knownEnd)return null;
 const end=minimum([knownEnd,p.to,p.today]);return start&&end&&start<=end?{start,end}:null;
}
function newMetric(){return {scans:0,assignedScans:0,clicks:0,conversions:0,value:0n,days:0,advertisers:new Set(),campaigns:new Set(),placements:new Set(),renewals:new Set(),activity:new Map(),labels:{}};}
function merge(metric,fact){
 metric.scans+=fact.scans;metric.assignedScans+=fact.assignedScans;metric.clicks+=fact.clicks;metric.conversions+=fact.conversions;metric.value+=fact.value;metric.days+=fact.days;
 if(fact.advertiserId)metric.advertisers.add(fact.advertiserId);if(fact.campaignId)metric.campaigns.add(fact.campaignId);if(fact.qrId)metric.placements.add(fact.qrId);
 if(fact.renewalId)metric.renewals.add(fact.renewalId);
 for(const [kind,count]of fact.activity)metric.activity.set(kind,(metric.activity.get(kind)||0)+count);
 return metric;
}
function aggregate(rows,dimension,label){
 const m=new Map();for(const f of rows){const k=dimension(f);if(!m.has(k))m.set(k,{key:k,label:label(f),...newMetric()});merge(m.get(k),f);}
 return [...m.values()];
}
const sortScans=(a,b)=>b.scans-a.scans||b.conversions-a.conversions||a.label.localeCompare(b.label);
const sortValue=(a,b)=>a.value===b.value?b.conversions-a.conversions||b.scans-a.scans:a.value>b.value?-1:1;
function rate(m){return m.scans?(100*m.conversions/m.scans).toFixed(1)+'%':'—';}
function scanRate(m){return m.days?(m.assignedScans/m.days).toFixed(2):'—';}
function filterFact(f,filters){return (!filters.category||f.categoryKey===filters.category)&&(!filters.placement_type||f.typeKey===filters.placement_type)&&(!filters.campaign_id||f.campaignId===Number(filters.campaign_id))&&(!filters.advertiser_id||f.advertiserId===Number(filters.advertiser_id))&&(!filters.placement_id||f.qrId===Number(filters.placement_id));}
function contextFor(qr,c,dt,meta){
 const windows=(meta.contractsByQR.get(qr.id)||[]).filter(x=>x.window&&x.window.start<=dt&&x.window.end>=dt);
 const explicit=c?.advertiser_id?meta.advertisers.get(id(c.advertiser_id)):null;
 // Never merge identical display names, and never substitute a conflicting foreign ID.
 const matched=explicit?windows.filter(x=>id(x.advertiser_id)===explicit.id):windows;
 const ids=unique(matched.map(x=>id(x.advertiser_id)).filter(x=>meta.advertisers.has(x)));
 const advertiser=explicit||(!c?.advertiser_id&&ids.length===1?meta.advertisers.get(ids[0]):null);
 const associated=advertiser?matched.filter(x=>id(x.advertiser_id)===advertiser.id):matched;
 const linkedOps=unique(associated.map(x=>id(x.opportunity_id))).map(x=>meta.opportunities.get(x)).filter(Boolean);
 const candidates=linkedOps.length?linkedOps:(meta.opportunitiesByQR.get(qr.id)||[]);
 const types=unique(candidates.map(x=>lower(x.advertising_type)));
 const typeKey=types.length===1?types[0]:UNKNOWN_KEY;
 const typeLabel=typeKey!==UNKNOWN_KEY?norm(candidates.find(x=>lower(x.advertising_type)===typeKey)?.advertising_type):UNKNOWN;
 const category=advertiser?meta.categories.get(advertiser.id)||{key:UNKNOWN_KEY,label:UNKNOWN}:{key:UNKNOWN_KEY,label:UNKNOWN};
 const repIds=unique(associated.map(x=>meta.repFor('contract',x.id)?.id).concat(candidates.map(x=>meta.repFor('opportunity',x.id)?.id)));
 const rep=repIds.length===1?meta.reps.get(repIds[0]):null;
 return {qrId:qr.id,qrName:qr.name||'Unnamed placement',locationId:qr.location_id,locationName:qr.location_name,campaignId:c?.campaign_id||null,campaignName:c?.c_name||'Unlinked campaign',advertiserId:advertiser?.id||null,advertiserName:advertiser?.name||UNLINKED,categoryKey:category.key,categoryLabel:category.label,typeKey,typeLabel,repId:rep?.id||null,repName:rep?.name||'Unassigned',contractIds:associated.map(x=>x.id)};
}
function blank(ctx,dt){return {...ctx,date:dt,scans:0,assignedScans:0,clicks:0,conversions:0,value:0n,days:0,activity:new Map()};}
// Aggregates at the QR/campaign/day grain so an event is counted once even
// when an assignment, contract or renewal is repeated or overlaps.
function compute(input,p,filters={}){
 const {qrs,assignments,events,opportunities,contracts,advertisers,categories,reps,repFor}=input;
 const qrMap=index(qrs,x=>x.id),byPair=groupBy(assignments,x=>pair(x.qr_id,x.campaign_id)),campaigns=index(assignments,x=>pair(x.qr_id,x.campaign_id));
 const meta={contractsByQR:groupBy(contracts.map(c=>({...c,window:contractWindow(c,p.today)})).filter(c=>c.qr_id&&qrMap.get(c.qr_id)?.location_id===c.location_id),x=>x.qr_id),opportunities:index(opportunities,x=>x.id),opportunitiesByQR:groupBy(opportunities.filter(o=>o.qr_id&&qrMap.get(o.qr_id)?.location_id===o.space_id),x=>x.qr_id),advertisers:index(advertisers,x=>x.id),categories,reps:index(reps,x=>x.id),repFor};
 const factMap=new Map(),intervals=new Map();
 function fact(qr,camp,dt){const key=pair(qr.id,camp?.campaign_id)+':'+dt;if(!factMap.has(key))factMap.set(key,blank(contextFor(qr,camp,dt,meta),dt));return factMap.get(key);}
 for(const set of byPair.values()){
  const a=set[0],qr=qrMap.get(a.qr_id);if(!qr)continue;
  const windows=set.map(row=>assignmentWindow(row,qr,p)).filter(Boolean).sort((a,b)=>a.start.localeCompare(b.start)),merged=[];
  for(const w of windows){const last=merged.at(-1);if(last&&w.start<=plus(last.end,1))last.end=maximum([last.end,w.end]);else merged.push({...w});}
  intervals.set(pair(qr.id,a.campaign_id),merged);
  // Split only where a contract or the comparison period changes. Avoid
  // materializing hundreds of empty records per assignment.
  const contractBoundaries=(meta.contractsByQR.get(qr.id)||[]).filter(x=>x.window).flatMap(x=>[x.window.start,plus(x.window.end,1)]);
  for(const w of merged){
   const after=plus(w.end,1),boundaries=unique([w.start,after,p.from,...contractBoundaries].filter(d=>d>=w.start&&d<=after)).sort();
   for(let j=0;j<boundaries.length-1;j++)fact(qr,a,boundaries[j]).days+=(Date.parse(boundaries[j+1])-Date.parse(boundaries[j]))/MS;
  }
 }
 for(const e of events){
  const qr=qrMap.get(e.qr_id);if(!qr)continue;
  const camp=campaigns.get(pair(e.qr_id,e.campaign_id)),dt=day(e.event_day),f=fact(qr,camp,dt),count=Number(e.count);
  f.activity.set(e.type||'Other',(f.activity.get(e.type||'Other')||0)+count);
  if(e.type==='scan'){f.scans+=count;if(camp&&(intervals.get(pair(e.qr_id,e.campaign_id))||[]).some(w=>w.start<=dt&&w.end>=dt))f.assignedScans+=count;}
  if(CLICKS.has(e.type))f.clicks+=count;
  if(e.type==='conversion'){f.conversions+=count;f.value+=BigInt(e.value_cents||0);}
 }
 const facts=[...factMap.values()];
 // A completed renewal is a recorded parent renewal, not an automated reminder.
 const renewalFacts=contracts.filter(c=>c.renewed_at&&lower(c.status)==='renewed').map(c=>{
  const dt=day(c.renewed_at),linked=meta.advertisers.get(id(c.advertiser_id)),op=meta.opportunities.get(id(c.opportunity_id)),cat=linked?categories.get(linked.id)||{key:UNKNOWN_KEY,label:UNKNOWN}:{key:UNKNOWN_KEY,label:UNKNOWN},rep=repFor('contract',c.id);
  return {...blank({advertiserId:linked?.id||null,advertiserName:linked?.name||UNLINKED,categoryKey:cat.key,categoryLabel:cat.label,typeKey:lower(op?.advertising_type)||UNKNOWN_KEY,typeLabel:norm(op?.advertising_type)||UNKNOWN,repId:rep?.id||null,repName:rep?.name||'Unassigned',campaignId:null,qrId:qrMap.get(c.qr_id)?.location_id===c.location_id?c.qr_id:null,qrName:qrMap.get(c.qr_id)?.name||'Unnamed placement',locationName:qrMap.get(c.qr_id)?.location_name||''},dt),renewalId:c.id};
 }).filter(f=>f.date>=p.previousFrom&&f.date<=p.to);
 const current=[...facts,...renewalFacts].filter(f=>f.date>=p.from&&f.date<=p.to&&filterFact(f,filters));
 const previous=[...facts,...renewalFacts].filter(f=>f.date>=p.previousFrom&&f.date<=p.previousTo&&filterFact(f,filters));
 const total=rows=>rows.reduce(merge,newMetric());
 const categoriesOut=aggregate(current,f=>f.categoryKey,f=>f.categoryLabel).sort(sortScans);
 const advertiserOut=aggregate(current,f=>f.advertiserId||0,f=>f.advertiserName).sort(sortScans);
 const campaignOut=aggregate(current.filter(f=>f.campaignId),f=>f.campaignId,f=>f.campaignName).sort(sortScans);
 const placementOut=aggregate(current.filter(f=>f.qrId),f=>f.qrId,f=>f.qrName+' · '+f.locationName).sort(sortScans);
 const repOut=aggregate(current,f=>f.repId||0,f=>f.repName).sort(sortScans);
 const attention=advertiserOut.filter(a=>a.key&&(a.clicks>=20&&a.conversions===0||a.days>=7&&a.scans===0)).sort((a,b)=>b.clicks-a.clicks||b.days-a.days);
 const contractFacts=new Map();
 for(const f of current){if(f.contractIds?.length!==1)continue;const key=f.contractIds[0];if(!contractFacts.has(key))contractFacts.set(key,[]);contractFacts.get(key).push(f);}
 const peerGroups=groupBy(current.filter(f=>f.qrId&&f.typeKey!==UNKNOWN_KEY),f=>f.typeKey);
 const peerMetrics=new Map([...peerGroups.entries()].map(([key,rows])=>[key,aggregate(rows,f=>f.qrId,f=>f.qrName).filter(m=>m.days>0)]));
 const upcoming=contracts.filter(c=>lower(c.status)==='active'&&day(c.renewal_date||c.end_date)>=p.today&&day(c.renewal_date||c.end_date)<=plus(p.today,90)).map(c=>{
  const linked=meta.advertisers.get(id(c.advertiser_id)),op=meta.opportunities.get(id(c.opportunity_id)),cat=linked?categories.get(linked.id)||{key:UNKNOWN_KEY,label:UNKNOWN}:{key:UNKNOWN_KEY,label:UNKNOWN};
  const evidence=total((contractFacts.get(c.id)||[]).filter(f=>f.advertiserId===linked?.id));
  const typeKey=lower(op?.advertising_type)||UNKNOWN_KEY;
  // Compare only other measured QRs of the same recorded placement type in
  // this selected date/location scope. No comparison across unlike placements.
  const peers=(peerMetrics.get(typeKey)||[]).filter(m=>m.key!==c.qr_id).map(m=>m.assignedScans/m.days).sort((a,b)=>a-b);
  const median=peers.length>=3?(peers[Math.floor((peers.length-1)/2)]+peers[Math.floor(peers.length/2)])/2:null;
  return {...c,qrId:c.qr_id,advertiserId:linked?.id||null,advertiserName:linked?.name||UNLINKED,categoryKey:cat.key,typeKey,op,evidence,peerCount:peers.length,peerMedian:median,due:day(c.renewal_date||c.end_date)};
 }).filter(c=>!filters.campaign_id&&filterFact(c,filters)).sort((a,b)=>a.due.localeCompare(b.due)||a.id-b.id);
 return {current:total(current),previous:total(previous),categories:categoriesOut,advertisers:advertiserOut,campaigns:campaignOut,placements:placementOut,reps:repOut,attention,upcoming,facts,options:{
  categories:[...new Map([...categories.values()].filter(c=>c.key!==UNKNOWN_KEY).map(c=>[c.key,c.label])).entries()].sort((a,b)=>a[1].localeCompare(b[1])).concat([[UNKNOWN_KEY,UNKNOWN]]),
  types:[...new Map(opportunities.filter(o=>norm(o.advertising_type)).map(o=>[lower(o.advertising_type),norm(o.advertising_type)])).entries()].sort((a,b)=>a[1].localeCompare(b[1])).concat([[UNKNOWN_KEY,UNKNOWN]]),
  campaigns:[...new Map(assignments.map(a=>[a.campaign_id,a.c_name||'Unnamed campaign'])).entries()].sort((a,b)=>a[1].localeCompare(b[1])),
  advertisers:advertisers.map(a=>[a.id,a.name+' (#'+a.id+')']).sort((a,b)=>a[1].localeCompare(b[1])),
  placements:qrs.map(q=>[q.id,(q.name||'Unnamed placement')+' · '+q.location_name]).sort((a,b)=>a[1].localeCompare(b[1]))
 }};
}
async function load(q,s,query,now=new Date(),{portfolio=false}={}){
 const p=period(query,now),includeTest=String(query.include_test)==='1';
 const [qrResult,opResult,contractResult,categoryResult,model]=await Promise.all([
  q(`SELECT qr.id,qr.name,qr.live_date,qr.end_date,qr.is_active,qr.is_archived,qr.archived_at,s.id AS location_id,s.name AS location_name
     FROM qr_codes qr JOIN spaces s ON s.id=qr.space_id WHERE s.organization_id=$1 AND s.id=ANY($2::int[])`,[s.organizationId,s.locationIds]),
  q('SELECT id,space_id,qr_id,title,advertising_type,price,pricing_unit,suggested_term_length,suggested_term_unit FROM organization_opportunities WHERE organization_id=$1 AND space_id=ANY($2::int[])',[s.organizationId,s.locationIds]),
  q('SELECT id,advertiser_id,location_id,qr_id,opportunity_id,contract_name,status,start_date,end_date,total_contract_value,billing_frequency,renewal_date,renewed_at,activated_at,cancelled_at,terminated_at,renewed_from_contract_id FROM contracts WHERE organization_id=$1 AND location_id=ANY($2::int[])',[s.organizationId,s.locationIds]),
  q("SELECT created_advertiser_id,business_category FROM organization_advertising_requests WHERE organization_id=$1 AND location_id=ANY($2::int[]) AND created_advertiser_id IS NOT NULL AND NULLIF(TRIM(business_category),'') IS NOT NULL",[s.organizationId,s.locationIds]),
  responsibility(q,{...s,hasOrganizationWideAccess:false,allowedLocationIds:s.locationIds})
 ]);
 const qrs=qrResult.rows,ids=qrs.map(r=>r.id);
 const [assignmentResult,eventResult]=await Promise.all([
  q(`SELECT qc.qr_id,qc.campaign_id,qc.started_at,qc.assigned_at,qc.ended_at,qc.is_active,
     c.name AS c_name,c.advertiser_id,c.start_date AS c_start_date,c.live_date AS c_live_date,c.end_date AS c_end_date,c.is_archived AS c_archived,c.archived_at AS c_archived_at,c.is_test
     FROM qr_campaigns qc JOIN campaigns c ON c.id=qc.campaign_id
     WHERE qc.qr_id=ANY($1::int[]) AND ($2::boolean OR NOT COALESCE(c.is_test,false))`,[ids,includeTest]),
  q(`SELECT e.qr_id,e.campaign_id,e.created_at::date AS event_day,e.type,COUNT(*)::int AS count,
      ROUND(COALESCE(SUM(e.value) FILTER(WHERE e.type='conversion'),0)*100)::text AS value_cents
     FROM events e LEFT JOIN campaigns c ON c.id=e.campaign_id
     WHERE e.qr_id=ANY($1::int[]) AND e.created_at >= $2::date AND e.created_at < $3::date + INTERVAL '1 day'
      AND ($4::boolean OR NOT COALESCE(c.is_test,false))
     GROUP BY e.qr_id,e.campaign_id,e.created_at::date,e.type`,[ids,p.previousFrom,p.to,includeTest])
 ]);
 const assignments=assignmentResult.rows,contracts=contractResult.rows;
 const advertiserIds=unique([...assignments.map(r=>id(r.advertiser_id)),...contracts.map(r=>id(r.advertiser_id))]);
 const advertisers=(await q('SELECT id,name FROM advertisers WHERE organization_id=$1 AND id=ANY($2::int[])',[s.organizationId,advertiserIds])).rows;
 const categoryRows=groupBy(categoryResult.rows,r=>r.created_advertiser_id);
 const categories=new Map(advertisers.map(a=>[a.id,categoryFor(categoryRows.get(a.id))]));
 const roots=index(model.roots,r=>r.key),repMap=index(model.reps,r=>r.id);
 const repFor=(kind,id)=>{const entity=model.entities.get(kind+':'+id),root=entity?roots.get(entity.root):null;return repMap.get(root?.rep_id)||null;};
 const input={qrs,assignments,events:eventResult.rows,opportunities:opResult.rows,contracts,advertisers,categories,reps:model.reps,repFor};
 const filters={category:norm(query.category).slice(0,200),placement_type:norm(query.placement_type).slice(0,200),campaign_id:norm(query.campaign_id),advertiser_id:norm(query.advertiser_id),placement_id:norm(query.placement_id)};
 for(const k of ['campaign_id','advertiser_id','placement_id'])if(filters[k]&&!/^\d{1,10}$/.test(filters[k]))throw fail('Choose a valid report filter.',400);
 const result=compute(input,p,filters);
 // An old filter may no longer exist after the user changes location: keep it
 // explicit and show no rows, not a broad result silently substituted.
 const valid={category:result.options.categories.map(x=>String(x[0])),placement_type:result.options.types.map(x=>String(x[0])),campaign_id:result.options.campaigns.map(x=>String(x[0])),advertiser_id:result.options.advertisers.map(x=>String(x[0])),placement_id:result.options.placements.map(x=>String(x[0]))};
 const unmatched=Object.keys(filters).some(k=>filters[k]&&!valid[k].includes(filters[k]));
 const d={p,filters,includeTest,unmatched,result};
 if(portfolio)d.portfolioInput=input;
 if(query.view!=='advertiser')d.sales=await require('./placement-insights').load(q,s,d,input,model,query);
 return d;
}
function render(s,d){
 const {p,filters,result:r,includeTest}=d;
 const params={view:'advertiser',from:p.from,to:p.to,...(includeTest?{include_test:'1'}:{}),...Object.fromEntries(Object.entries(filters).filter(([,v])=>v))};
 const report=(extra={})=>url(s,'/org-performance',Object.fromEntries(Object.entries({...params,...extra}).filter(([,v])=>v!==''&&v!==null&&v!==undefined)));
 const evidence=(path,extra={})=>url(s,path,{from:p.from,to:p.to,...extra});
 const button=(href,label)=>`<a class="pi-button" href="${h(href)}">${h(label)} →</a>`;
 const options=(name,rows,label)=>`<label>${h(label)}<select name="${name}"><option value="">All</option>${rows.map(([key,label])=>`<option value="${h(key)}"${String(key)===filters[name]?' selected':''}>${h(label)}</option>`).join('')}${filters[name]&&!rows.some(([key])=>String(key)===filters[name])?'<option selected value="'+h(filters[name])+'">Previous selection — unavailable here</option>':''}</select></label>`;
 const controls=`<form class="pi-filters wf-panel" method="get" action="/org-performance"><input type="hidden" name="organization_id" value="${s.organizationId}"><input type="hidden" name="view" value="advertiser"><label>From<input type="date" name="from" value="${p.from}"></label><label>To<input type="date" name="to" value="${p.to}"></label><label>Location<select name="location_id"><option value="">All permitted locations</option>${s.locations.map(l=>`<option value="${l.id}"${l.id===s.selectedLocationId?' selected':''}>${h(l.name)}</option>`).join('')}</select></label>${options('placement_type',r.options.types,'Placement type')}${options('category',r.options.categories,'Business type')}${options('advertiser_id',r.options.advertisers,'Advertiser')}${options('campaign_id',r.options.campaigns,'Campaign')}${options('placement_id',r.options.placements,'QR placement')}<label class="pi-check"><input type="checkbox" name="include_test" value="1" ${includeTest?'checked':''}> Include test data</label><button>Apply filters</button><a class="pi-button" href="${h(url(s,'/org-performance',{view:'advertiser',from:p.from,to:p.to}))}">Clear report filters</a></form>`;
 const delta=(a,b,format)=>{const diff=a-b;if(b===0||b===0n)return a===0||a===0n?'No recorded change':'No prior-period value for comparison';return (diff>0?'+':diff<0?'−':'')+format(diff<0?-diff:diff)+' vs prior period';};
 const kpi=(label,a,b,format,note)=>`<div class="pi-kpi"><span>${h(label)}</span><strong>${h(format(a))}</strong><p>${h(delta(a,b,format))}</p><small>${h(note)}</small></div>`;
 const metrics=`<div class="pi-grid">${kpi('Recorded scans',r.current.scans,r.previous.scans,number,'QR scan events; not unique people')}${kpi('Engagement clicks',r.current.clicks,r.previous.clicks,number,'Offers, Maps, Waze and destination clicks')}${kpi('Recorded conversions',r.current.conversions,r.previous.conversions,number,'Configured conversion events')}${kpi('Attributed conversion value',r.current.value,r.previous.value,value,'Recorded value; may include assigned lead values')}</div><p class="pi-muted">Comparison: ${p.previousFrom} to ${p.previousTo} (${p.days} days). Conversion events per scan: <b>${rate(r.current)}</b>. These event counts are not a unique-person funnel.</p>`;
 const measured=m=>m.scans+m.clicks+m.conversions>0;
 const top=r.campaigns.find(x=>x.scans>0),topValue=[...r.advertisers].filter(x=>x.key&&x.value>0n).sort(sortValue)[0],bestPlacement=[...r.placements].filter(x=>x.conversions>0).sort((a,b)=>b.conversions-a.conversions||sortValue(a,b))[0];
 const action=(title,facts,next,href,link)=>`<article class="pi-action"><h3>${h(title)}</h3><p>${h(facts)}</p><p><b>Next step:</b> ${h(next)}</p>${button(href,link)}</article>`;
 const recommendations=[];
 if(r.upcoming.length)recommendations.push(action('Renewals approaching',r.upcoming.length+' active contracts have renewal dates within 90 days.','Review the contract terms, measured engagement and current placement pricing before proposing a renewal.', '#renewal-insights','Review renewals'));
 if(r.attention.length)recommendations.push(action('Tracking or engagement needs attention',r.attention.length+' linked advertisers have 20+ engagement clicks without a recorded conversion, or 7+ assigned days and no scans.','Verify QR placement, destination and conversion tracking before changing pricing or creative.', '#attention-insights','Review advertisers'));
 if(top)recommendations.push(action('Learn from the leading campaign',top.label+' recorded '+number(top.scans)+' scans in this period.','Review the offer and placement details. Compare similar placements and equal time windows before repeating it.',report({campaign_id:top.key}),'Inspect campaign'));
 if(topValue)recommendations.push(action('Leading recorded conversion value',topValue.label+' recorded '+value(topValue.value)+' in attributed conversion value.','Review the conversion configuration and placement evidence before treating recorded value as sales or repeating the offer.',report({advertiser_id:topValue.key}),'Inspect advertiser'));
 if(!recommendations.length)recommendations.push(action('Start measuring your placements','No qualifying performance signal has appeared in this selection.','Confirm active QR assignments and tracking; review again after collecting comparable activity.',evidence('/org-placement-report'),'Open placement report'));
 const countLine=m=>m.advertisers.size+' advertiser'+(m.advertisers.size===1?'':'s')+' · '+m.campaigns.size+' campaign'+(m.campaigns.size===1?'':'s')+' · '+number(m.days)+' assigned placement-days';
 const table=(rows,kind,linkFn,renewals=false)=>`<div class="pi-table-wrap"><table class="pi-table"><thead><tr><th>${h(kind)}</th><th>Sample</th><th>Scans</th><th>Scans / day</th><th>Clicks</th><th>Conversions</th><th>Conversions / scan</th><th>Attributed value</th>${renewals?'<th>Renewals</th>':''}</tr></thead><tbody>${rows.map(m=>`<tr><th>${linkFn(m)?`<a href="${h(linkFn(m))}">${h(m.label)}</a>`:h(m.label)}${kind==='Advertiser'&&m.key?'<small>Record #'+m.key+'</small>':''}${m.advertisers.size<3&&kind==='Business type'?'<small>Small sample — directional only</small>':''}</th><td>${h(countLine(m))}</td><td>${number(m.scans)}</td><td>${scanRate(m)}</td><td>${number(m.clicks)}</td><td>${number(m.conversions)}</td><td>${rate(m)}</td><td>${h(value(m.value))}</td>${renewals?'<td>'+(filters.campaign_id?'—':number(m.renewals.size))+'</td>':''}</tr>`).join('')||'<tr><td colspan="'+(renewals?9:8)+'">No records in this selection.</td></tr>'}</tbody></table></div>`;
 const categories=table(r.categories,'Business type',m=>report({category:m.key}),true);
 const linkedAdvertisers=r.advertisers.filter(a=>a.key&&measured(a)),topAdvertisers=table(linkedAdvertisers.slice(0,10),'Advertiser',m=>report({advertiser_id:m.key}));
 const unlinked=r.advertisers.find(a=>!a.key);
 const attention=`<div class="pi-grid">${r.attention.map(a=>action(a.label,a.scans===0?number(a.days)+' assigned placement-days; no recorded scans.':number(a.clicks)+' engagement clicks; no recorded conversions.','Check tracking and destination first, then discuss changes with the advertiser.',report({advertiser_id:a.key}),'Inspect advertiser')).join('')||'<p>No advertisers meet the review criteria in this selection. This does not establish that tracking is complete.</p>'}</div>`;
 const activityLabels={scan:'QR scans',offer:'Offer clicks',maps:'Maps clicks',waze:'Waze clicks',destination_click:'Destination clicks',conversion:'Conversion events'};
 const activity=`<div class="pi-grid">${Object.entries(activityLabels).map(([k,v])=>`<div class="pi-kpi"><span>${v}</span><strong>${number(r.current.activity.get(k)||0)}</strong></div>`).join('')}<div class="pi-kpi"><span>Other recorded events</span><strong>${number([...r.current.activity].filter(([k])=>!activityLabels[k]).reduce((a,[,n])=>a+n,0))}</strong></div></div>`;
 const renewals=r.upcoming.map(c=>`<article class="pi-action"><span class="pi-muted">Due ${h(c.due)}</span><h3>${h(c.advertiserName)} · ${h(c.contract_name)}</h3><p>Contract: <b>${h(recordedMoney(c.total_contract_value))}</b> · ${h(day(c.start_date)||'Date not recorded')} to ${h(day(c.end_date)||'Open term')}</p><p>Current inventory: ${c.op?.price==null?'Price not recorded':h(recordedMoney(c.op.price)+' '+(c.op.pricing_unit||''))}</p><p>Unambiguously contract-linked activity in this period: ${number(c.evidence.scans)} scans · ${number(c.evidence.conversions)} conversions · ${h(value(c.evidence.value))} attributed value.</p><p><b>Pricing review:</b> ${c.peerMedian!==null&&c.evidence.days?`Same-type peer median: ${c.peerMedian.toFixed(2)} scans per assigned placement-day across ${c.peerCount} other placements. This contract: ${scanRate(c.evidence)}. ${c.evidence.assignedScans/c.evidence.days>=c.peerMedian?'Discuss maintaining or reviewing pricing with the sponsor if terms and demand are comparable.':'Review tracking and the offer before discussing a price change.'}`:'Not enough comparable measured placement data for a price benchmark. Review the recorded price and contract terms; confirm tracking before recommending a change.'}</p>${button(evidence('/org-contract/'+c.id),'Review contract')}</article>`).join('');
 const css=`<style>
 .pi-intro{max-width:950px;margin:0 0 22px;color:#48566a;font-size:16px;line-height:1.5}.pi-muted{color:#58687b;font-size:14px;line-height:1.5}.pi-section{margin:28px 0}.pi-section h2{font-size:23px;margin:0 0 8px}.pi-section>p{margin:0 0 14px}.pi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:13px}.pi-kpi,.pi-action{background:white;border:1px solid #dce5e1;border-radius:13px;padding:18px;min-width:0}.pi-kpi span,.pi-kpi small{display:block;color:#566779;line-height:1.45}.pi-kpi strong{display:block;font-size:30px;color:#173b50;margin:8px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.pi-kpi p{margin:4px 0 8px;font-size:14px;color:#465b76}.pi-action{border-top:4px solid #176b59}.pi-action h3{font-size:18px;margin:0 0 10px}.pi-action p{line-height:1.5}.pi-button{display:inline-block;font-weight:bold;padding:10px 0}.pi-filters{display:flex;flex-wrap:wrap;align-items:end;gap:10px}.pi-filters label{flex:1 1 135px;margin:0;min-width:130px}.pi-filters .pi-check{flex:0 1 auto;display:flex;align-items:center;gap:7px}.pi-filters .pi-check input{width:auto;margin:0}.pi-table-wrap{overflow:auto;border:1px solid #dde5e2;border-radius:13px;background:white}.pi-table{width:100%;border-collapse:collapse;min-width:880px;font-size:14px}.pi-table th,.pi-table td{text-align:left;vertical-align:top;white-space:normal;padding:13px 11px;border-bottom:1px solid #e5ebe8}.pi-table thead th{color:#315468;background:#eef4f3;font-size:13px}.pi-table tbody th{min-width:150px}.pi-table small{display:block;margin-top:6px;color:#826029;font-size:12px}.pi-notice{background:#fff8e5;border:1px solid #e1c990;padding:14px;border-radius:10px;margin:14px 0}.pi-links{display:flex;gap:20px;flex-wrap:wrap}.pi-section details{margin:12px 0}.pi-section details summary{font-weight:bold;cursor:pointer;margin:12px 0}.pi-topline{display:flex;justify-content:space-between;flex-wrap:wrap;align-items:center;gap:14px}
 @media(max-width:650px){.pi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pi-action{grid-column:1/-1}.pi-kpi strong{font-size:23px}.pi-filters label{flex:1 1 45%;min-width:120px}.pi-kpi{padding:12px}}
 </style>`;
 return page(s,'Performance Insights',css+`<p class="pi-links">${button(url(s,'/org-performance',{from:p.from,to:p.to}),'Placement & Sales Insights')} <b>Advertiser outcomes (supporting)</b></p><div class="pi-topline"><div><p class="pi-intro">See which sponsorships generate recorded activity, where measurement needs attention, and what to review next. Use the same date window and comparable placement types before making decisions.</p></div></div>
 ${process.env.STAGING_QA_PASSWORD?'<p class="pi-notice"><b>Private sandbox:</b> synthetic records only; not actual advertiser results.</p>':''}${controls}${includeTest?'<p class="pi-notice">Test campaign activity is included in this view. Do not use it for actual performance decisions.</p>':`<p class="pi-muted">Test campaigns excluded. UTC event dates · ${p.days} days selected.</p>`}${d.unmatched?'<p class="pi-notice">A previous filter is unavailable in this location scope. Clear or change that filter.</p>':''}
 <section class="pi-section"><h2>Measured performance</h2>${metrics}</section>
 <section class="pi-section"><h2>Vivid recommends reviewing</h2><p class="pi-muted">Evidence-based suggestions, not automatic changes or guaranteed results.</p><div class="pi-grid">${recommendations.join('')}</div></section>
 <section class="pi-section"><h2>Which types of businesses respond?</h2><p class="pi-muted">Recorded business categories from linked advertiser requests. Unclassified records are not guessed from business names. Use scans per assigned placement-day for a time-normalized comparison; small samples are directional. A renewal is a recorded completed renewal in this period, not a reminder.</p>${categories}</section>
 <section class="pi-section"><h2>Strongest recorded performers</h2><p class="pi-muted">Ranked by scan volume, not proof of profitability. Select a name to isolate that record's evidence.${bestPlacement?' Highest recorded conversions: '+h(bestPlacement.label)+' ('+number(bestPlacement.conversions)+').':''}</p>
 <details open><summary>Advertisers</summary>${topAdvertisers}</details>${unlinked?'<p class="pi-notice">Unlinked advertiser activity: '+number(unlinked.scans)+' scans · '+number(unlinked.conversions)+' conversions. Not attributed to a company without a stable record link.</p>':''}
 <details open><summary>Campaigns</summary>${table(r.campaigns.filter(measured).slice(0,10),'Campaign',m=>report({campaign_id:m.key}))}</details>
 <details><summary>QR placements</summary>${table(r.placements.filter(measured).slice(0,10),'Placement',m=>report({placement_id:m.key}))}</details></section>
 <section class="pi-section" id="attention-insights"><h2>Advertisers needing attention</h2><p class="pi-muted">Review signals: at least 20 clicks with no recorded conversions, or at least 7 assigned placement-days without a scan. Missing tracking is not a poor result.</p>${attention}</section>
 <section class="pi-section" id="renewal-insights"><h2>Renewals & pricing opportunities</h2><p class="pi-muted">Active contracts due in the next 90 days from today. Review whole-term contract value, published inventory terms and recorded metrics separately. Contract measurements exclude ambiguous overlaps. No suggested change is applied automatically.${filters.campaign_id?' Clear the campaign filter to review contract-level renewals.':''}</p><div class="pi-grid">${renewals||'<p>No matching upcoming renewals.</p>'}</div></section>
 <section class="pi-section"><h2>Sales rep insights</h2><p class="pi-muted">Activity attributed to the rep assigned to the existing placement responsibility record. This is not a measure of individual rep causation, commission or closed revenue.</p>${table(r.reps,'Assigned rep',()=>evidence('/org-sales-reps'),true)}</section>
 <section class="pi-section"><h2>Activity breakdown</h2>${activity}</section>
 <details class="wf-panel"><summary>How Vivid calculates these insights</summary><p>Events are counted once by QR and campaign, scoped to your permitted locations. Advertisers are linked only by saved advertiser IDs or a single date-matched contract; ambiguous relationships remain unlinked. Assigned placement-days reflect overlapping recorded assignment dates, not verified exposure days. Scans per day = scans within recorded assignment windows ÷ assigned placement-days. Scans outside recorded assignments remain in the total but not that rate. Conversion events per scan = recorded conversions ÷ scans; not a unique-person conversion probability. Recorded conversion value may include assigned lead values and is not verified sales, profit, contract revenue or advertising investment. A dash means missing denominator, not zero performance.</p><p>Unknown categories and unclassified placements are retained. Comparisons use the same filters and equal date windows; test data are explicitly excluded unless selected. Original detailed reports retain their native filters and may show a broader dataset. The report does not change your data or subscription.</p></details>
 <div class="pi-links">${filters.campaign_id&&!d.unmatched?button(evidence('/org-campaign/'+filters.campaign_id),'Open native campaign details'):''}${filters.placement_id&&!d.unmatched?button(evidence('/org-placement-report',{placement_id:filters.placement_id}),'Open native QR details'):''}${button(evidence('/org-placement-report'),'Detailed placement report')}${button(evidence('/org-renewals'),'Renewal records')}${button(evidence('/org-revenue-pipeline'),'Revenue pipeline')}${button(url(s,'/org-performance',{from:p.from,to:p.to,native:'1',...(includeTest?{include_test:'1'}:{})}),'Original detailed Performance Insights')}</div>`);
}
function mount(app,{q}){
 app.get('/org-performance',async(req,res,next)=>{
  if(!require('./portal').enabled()||req.query.native==='1')return next();
  try{const s=await access(req,q);const d=await load(q,s,req.query);res.set('Cache-Control','private, no-store').send(req.query.view==='advertiser'?render(s,d):require('./placement-insights').render(s,d));}
  catch(e){if(!e.status)console.error('Performance Insights failed:',e.code||e.message);res.status(e.status||503).send(h(e.status?e.message:'Unable to load Performance Insights. Please try again.'));}
 });
}
module.exports={period,contractWindow,assignmentWindow,categoryFor,compute,load,render,mount};
