'use strict';
// Enterprise portfolio, not the advertiser's own portal. All data is read-only
// and joined by durable advertiser IDs, not by a normalized business name.
const {access,fail,id}=require('../workflow/access');
const {day,money}=require('../workflow/data');
const {href,page,enabled}=require('./portal');
const {h}=require('../workflow/view');
const insights=require('./performance-insights');
const norm=v=>String(v??'').trim(),lower=v=>norm(v).toLowerCase();
const unknown='__unclassified__',categoryUnknown={key:unknown,label:'Unclassified'};
// Preserve the reviewed coverage taxonomy, including empty categories.
// Classify from recorded business type, not a company name; custom verified
// types remain visible as additional cards instead of being discarded.
const businessTypes=[
 ['dentists','Dentists',/\b(dental|dentist|dentists|dentistry|orthodontic\w*)\b/],
 ['doctors','Physician practices',/\b(physician\w*|doctor\w*|primary care|family medicine|internal medicine|medical practice|dermatology|pediatrics)\b/],
 ['pizza','Pizza restaurants',/\b(pizza|pizzeria)\b/],
 ['cafes','Cafés & bakeries',/\b(caf[eé]s?|coffee|baker\w*)\b/],
 ['italian','Italian restaurants',/\b(italian restaurant\w*|trattoria|ristorante)\b/],
 ['mexican','Mexican restaurants',/\b(taqueria|mexican restaurant\w*|cantina)\b/],
 ['grills','Grills & steakhouses',/\b(grills?|grille|steakhouse\w*|barbecue|bbq)\b/],
 ['restaurants','Other restaurants',/\b(restaurant\w*|bistro|diner|eatery|food service)\b/],
 ['fitness','Fitness & sports',/\b(fitness|gym\w*|athletic club|tennis club|golf club|martial arts|sports)\b/],
 ['finance','Banks & financial services',/\b(bank\w*|credit union|financial services|financial advisors?)\b/],
 ['hospitality','Hotels & resorts',/\b(hotel\w*|resort\w*|hospitality|inn)\b/],
 ['auto','Automotive',/\b(automotive|auto repair|auto dealer\w*|car dealer\w*|dealership|auto sales)\b/],
 ['retail','Retail',/\b(retail|hardware|bookstore|florist)\b/],
 ['services','Business & home services',/\b(business services|home services|plumbing|roofing|landscaping|insurance|accounting)\b/],
 [unknown,'Other / type unknown',null]
];
function typeFor(category){
 if(!category||category.key===unknown||category.conflicting)return {key:unknown,label:'Other / type unknown'};
 const label=norm(category.label),v=lower(label);
 const match=businessTypes.find(([key,name,pattern])=>key===v||lower(name)===v||pattern?.test(v));
 return match?{key:match[0],label:match[1]}:{key:category.key,label};
}
function typeCatalog(rows){
 const catalog=new Map(businessTypes.map(([key,label])=>[key,{key,label,count:0,current:0}]));
 for(const a of rows){
  const c=typeFor(a.category);if(!catalog.has(c.key))catalog.set(c.key,{...c,count:0,current:0});
  const b=catalog.get(c.key);b.count++;if(a.activeCount||a.campaigns.size)b.current++;
 }
 return [...catalog.values()];
}
const fmt=n=>Number(n||0).toLocaleString('en-US');
const pair=(q,c)=>q+':'+(c||0);
const group=(rows,key)=>{const m=new Map();for(const r of rows){const k=key(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r);}return m;};
const cents=v=>{const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v??''));if(!m)return null;const f=(m[3]||'').padEnd(3,'0');return (m[1]?-1n:1n)*(BigInt(m[2])*100n+BigInt(f.slice(0,2))+(f[2]>='5'?1n:0n));};
const activeContract=(c,today)=>lower(c.status)==='active'&&(!day(c.start_date)||day(c.start_date)<=today)&&(!day(c.end_date)||day(c.end_date)>=today)&&!c.cancelled_at&&!c.terminated_at;
const metrics=()=>({scans:0,clicks:0,conversions:0,value:0n});
function add(a,b){for(const k of ['scans','clicks','conversions','value'])a[k]+=b[k];return a;}
function build(input,facts,active,items,scope,p,recordTypes=new Map(),crmIds=new Set(),includeTest=false){
 const qrs=new Map(input.qrs.map(q=>[q.id,q])),ops=new Map(input.opportunities.map(o=>[o.id,o]));
 const allowed=new Set(scope.locationIds),locationNames=new Map(scope.locations.filter(l=>allowed.has(l.id)).map(l=>[l.id,l.name]));
 const accounts=new Map(input.advertisers.map(a=>[a.id,{...a,category:recordTypes.get(a.id)||input.categories.get(a.id)||categoryUnknown,contracts:[],placements:new Map(),campaigns:new Map(),locations:new Set(),engagement:new Map(),metric:metrics(),contractValue:0n,partial:0,activeCount:0,renewal:'',crm:crmIds.has(a.id)}]));
 const byItems=group(items,c=>c.contract_id),assignments=group(input.assignments,a=>pair(a.qr_id,a.campaign_id)),factGroups=group(facts,f=>pair(f.qrId,f.campaignId));
 const touch=(a,l)=>{if(locationNames.has(l))a.locations.add(l);};
 const placement=(a,q,op,l,label)=>{const key=q?'qr:'+q:op?'op:'+op:null;if(!key||!allowed.has(l))return;touch(a,l);a.placements.set(key,{key,qrId:q,opId:op,locationId:l,name:label||qrs.get(q)?.name||ops.get(op)?.title||'Placement',location:locationNames.get(l)});};
 for(const c of input.contracts){
  const a=accounts.get(c.advertiser_id);if(!a)continue;
  const related=byItems.get(c.id)||[],visible=related.every(i=>{
   const q=i.qr_code_id?qrs.get(i.qr_code_id):null,l=i.space_id||q?.location_id;
   return allowed.has(l)&&(!i.qr_code_id||q?.location_id===l);
  });
  const parentOp=c.opportunity_id?ops.get(c.opportunity_id):null,parentQr=qrs.get(c.qr_id||parentOp?.qr_id);
  const full=visible&&(!c.qr_id||parentQr?.location_id===c.location_id)&&(!c.opportunity_id||parentOp?.space_id===c.location_id);
  const current=activeContract(c,p.today),amount=full?cents(c.total_contract_value):null;
  // Partial contracts are counted as a linked relationship, never as a full
  // financial total or a detail link into unpermitted items.
  a.contracts.push({id:c.id,name:full?c.contract_name:'Contract spanning other locations',status:c.status,start:full?day(c.start_date):'',end:full?day(c.end_date):'',renewal:full?day(c.renewal_date||c.end_date):'',amount,full,current});
  touch(a,c.location_id);
  if(current){
   a.activeCount++;if(amount!==null)a.contractValue+=amount;else a.partial++;
   const due=full&&day(c.renewal_date||c.end_date);if(due&&due>=p.today&&(!a.renewal||due<a.renewal))a.renewal=due;
   placement(a,parentQr?.id,parentOp?.id,c.location_id,parentOp?.title||parentQr?.name);
   for(const item of related){const qr=qrs.get(item.qr_code_id);if(qr&&(!item.space_id||qr.location_id===item.space_id))placement(a,qr.id,null,qr.location_id,qr.name);}
  }
 }
 const unlinked=[];
 for(const c of active){
  if(c.is_test&&!includeTest)continue;
  const unknownPlacements=[];
  for(const pl of c.placements){
   const qr=qrs.get(pl.id);if(!qr)continue;
   const records=assignments.get(pair(pl.id,c.id))||[];
   if(!records.length){unknownPlacements.push(pl);continue;}
   const explicit=[...new Set(records.map(x=>x.advertiser_id).filter(Boolean))];
   const evidence=[...new Set((factGroups.get(pair(pl.id,c.id))||[]).filter(f=>f.date>=p.from&&f.date<=p.to).map(f=>f.advertiserId).filter(Boolean))];
   const a=explicit.length===1?accounts.get(explicit[0]):!explicit.length&&evidence.length===1?accounts.get(evidence[0]):null;
   if(!a){unknownPlacements.push(pl);continue;}
   a.campaigns.set(c.id,c.name);placement(a,qr.id,null,qr.location_id,qr.name);
  }
  if(unknownPlacements.length)unlinked.push({...c,placements:unknownPlacements});
 }
 for(const f of facts){
  if(f.date<p.from||f.date>p.to||!f.advertiserId)continue;
  const a=accounts.get(f.advertiserId);if(!a)continue;
  const key=pair(f.qrId,f.campaignId);if(!a.engagement.has(key))a.engagement.set(key,{qrId:f.qrId,qrName:f.qrName,locationId:f.locationId,location:f.locationName,campaignId:f.campaignId,campaign:f.campaignName,...metrics()});
  add(a.engagement.get(key),f);add(a.metric,f);touch(a,f.locationId);
 }
 const rows=[...accounts.values()].filter(a=>a.contracts.length||a.campaigns.size||a.engagement.size).sort((a,b)=>a.name.localeCompare(b.name)||a.id-b.id);
 return {rows,unlinked,activeCount:active.length,locationNames};
}
async function load(q,s,query,active){
 const d=await insights.load(q,s,{from:query.from,to:query.to,include_test:query.include_test,view:'advertiser'},new Date(),{portfolio:true}),input=d.portfolioInput;
 const [campaigns,items,typeRows,crm]=await Promise.all([
  active(s,query),
  q('SELECT id,contract_id,space_id,qr_code_id FROM contract_items WHERE contract_id=ANY($1::int[])',[input.contracts.map(c=>c.id)]),
  q(`SELECT advertiser_id,facts->>'business_type' AS business_category FROM organization_sponsor_candidates WHERE organization_id=$1 AND location_id=ANY($2::int[]) AND advertiser_id=ANY($3::int[]) AND reviewed_at IS NOT NULL AND mode='live'`,[s.organizationId,s.locationIds,input.advertisers.map(a=>a.id)]),
  require('../workflow/data').load(q,s)
 ]);
 // A recorded marketplace category takes priority; reviewed discovery facts
 // are only a fallback. Ambiguous classifications stay unclassified.
 const fallback=group(typeRows.rows,r=>r.advertiser_id),types=new Map(input.advertisers.map(a=>{
  const c=input.categories.get(a.id);return [a.id,c&&(c.key!==unknown||c.conflicting)?c:insights.categoryFor(fallback.get(a.id))];
 }));
 const portfolio=build(input,d.result.facts,campaigns,items.rows,s,d.p,types,new Set(crm.advertisers.map(a=>a.id)),d.includeTest);
 return {...portfolio,p:d.p,includeTest:d.includeTest,query,crmEnabled:crm.settings.crm_enabled};
}
function link(s,path,d,extras={}){
 const params=new URLSearchParams(href(s,path,d.query).split('?')[1]);
 for(const [k,v] of Object.entries({category:d.query.category,search:d.query.search,all:d.query.all,include_test:d.includeTest?'1':'',...extras}))if(v)params.set(k,String(v));
 return path+'?'+params.toString();
}
const anchor=(url,label,cls='')=>`<a${cls?' class="'+cls+'"':''} href="${h(url)}">${h(label)}</a>`;
const kpi=(label,value,note,href)=>`<${href?'a':'div'} class="sr-card"${href?' href="'+h(href)+'"':''}><span>${h(label)}</span><strong>${h(value)}</strong><small>${h(note)}</small></${href?'a':'div'}>`;
const table=(head,rows)=>`<div class="adv-table"><table><thead><tr>${head.map(x=>'<th>'+h(x)+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
function render(s,d){
 const rawCategory=norm(d.query.category).slice(0,200),search=norm(d.query.search).slice(0,200);
 const category=rawCategory?typeFor({key:rawCategory,label:rawCategory}).key:'';
 const matching=d.rows.filter(a=>!search||lower(a.name).includes(lower(search)));
 const categories=typeCatalog(matching),selectedType=categories.find(c=>c.key===category);
 const rows=matching.filter(a=>!category||typeFor(a.category).key===category);
 const showAccounts=!!(category||search||d.query.all==='1');
 const active=rows.filter(a=>a.activeCount||a.campaigns.size),total=active.reduce((n,a)=>n+a.contractValue,0n),metric=rows.reduce((m,a)=>add(m,a.metric),metrics()),partial=active.reduce((n,a)=>n+a.partial,0),placements=new Set(active.flatMap(a=>[...a.placements.keys()]));
 const typeCards=`<section class="adv-types" aria-label="Advertisers by business type"><div class="adv-type-heading"><div><h2>Advertisers by business type</h2><p>Select an industry to see its advertisers. A zero count highlights a category with no linked advertiser in this selection.</p></div>${anchor(link(s,'/org-advertisers',d,{category:'',search:'',all:'1'})+'#advertiser-results','View all advertisers →')}</div><div class="adv-type-grid">${categories.map(c=>`<a class="adv-type-card${category===c.key?' adv-type-selected':''}" data-business-type="${h(c.key)}" data-count="${c.count}" href="${h(link(s,'/org-advertisers',d,{category:c.key,all:''})+'#advertiser-results')}"${category===c.key?' aria-current="page"':''}><span>${h(c.label)}</span><strong>${fmt(c.count)}</strong><small>Linked advertiser${c.count===1?'':'s'} · ${fmt(c.current)} active</small><b>View advertisers →</b></a>`).join('')}</div></section>`;
 const filter=`<form class="adv-filters" method="get" action="/org-advertisers"><input type="hidden" name="organization_id" value="${s.organizationId}"><label>Business type<select name="category"><option value="">All business types</option>${categories.map(c=>`<option value="${h(c.key)}"${c.key===category?' selected':''}>${h(c.label)} (${c.count})</option>`).join('')}${category&&!categories.some(c=>c.key===category)?`<option selected value="${h(category)}">Previously selected type</option>`:''}</select></label><label>Search advertiser<input name="search" value="${h(search)}" placeholder="Business name"></label><label>Location<select name="location_id"><option value="">All permitted locations</option>${s.locations.map(l=>`<option value="${l.id}"${l.id===s.selectedLocationId?' selected':''}>${h(l.name)}</option>`).join('')}</select></label><label>From<input type="date" name="from" value="${h(d.query.from||'')}"></label><label>To<input type="date" name="to" value="${h(d.query.to||'')}"></label><label class="adv-check"><input type="checkbox" name="include_test" value="1"${d.includeTest?' checked':''}> Include test analytics</label><button>Apply filters</button>${anchor(href(s,'/org-advertisers'),'Clear filters')}</form>`;
 const cards=categories.map(c=>{
  const selected=rows.filter(a=>typeFor(a.category).key===c.key);if(!selected.length)return '';
  return `<section class="adv-group"><h2>${h(c.label)} <small>${selected.length} advertiser${selected.length===1?'':'s'}</small></h2><div class="adv-grid">${selected.map(a=>`<article class="adv-card" data-advertiser-id="${a.id}"><small>${h(a.category.label)} · Record #${a.id}</small><h3>${h(a.name)}</h3><p>${h([...a.locations].map(l=>d.locationNames.get(l)).join(' · '))}</p><dl><div><dt>Linked placements</dt><dd>${a.placements.size}</dd></div><div><dt>Contracted value</dt><dd>${h(money(a.contractValue))}${a.partial?'*':''}</dd></div><div><dt>Scans in period</dt><dd>${fmt(a.metric.scans)}</dd></div><div><dt>Next renewal</dt><dd>${h(a.renewal||'Not recorded')}</dd></div></dl><div class="adv-actions">${anchor(link(s,'/org-advertisers/'+a.id,d),'Open advertiser →','adv-button')}${a.crm&&d.crmEnabled?anchor(href(s,'/org-sponsors/'+a.id),'Customer record') : ''}</div></article>`).join('')}</div></section>`;
 }).join('');
 return page(s,'Advertisers',`<style>${css}</style><p>See which businesses advertise with you, their placements, sponsorship value, renewals and measured engagement. Select a business type card, or search for an individual advertiser.</p>${filter}<section class="sr-grid">${kpi('Active advertisers',active.length,'Linked contracts or campaigns')}${kpi('Linked placements',placements.size,'Distinct active or selected-period placements')}${kpi('Active Campaigns',d.activeCount,'All permitted native campaigns in this location/date selection, including test campaigns',href(s,'/org-active-campaigns',d.query))}${kpi('Contracted sponsorship value',money(total),'Current contracts; not payments'+(partial?' · '+partial+' value(s) unavailable in scope':''))}${kpi('Recorded scans',fmt(metric.scans),d.p.from+' to '+d.p.to)}</section><p class="adv-note">Campaigns use the selected dates (or current assignments if blank); engagement uses ${d.p.from} to ${d.p.to}. Contracted value is current, not conversion value. * Some records span other locations or have incomplete financial information.</p><div class="adv-actions">${d.crmEnabled?anchor(href(s,'/org-sponsors'),'Sponsors & Pipeline →'):''}${anchor(link(s,'/org-performance',d,{view:'advertiser',category:'',search:'',all:''}),'Advertiser performance →')}${anchor(link(s,'/org-advertisers',d,{native:'1'}),'Original advertiser report →')}</div>${typeCards}${showAccounts?`<section class="adv-type-results" id="advertiser-results"><div class="adv-actions">${anchor(link(s,'/org-advertisers',d,{category:'',search:'',all:''}),'← All business types')}</div><h2>${h(selectedType?.label||'All matching advertisers')}</h2><p>${rows.length} linked advertiser${rows.length===1?'':'s'} in this selection.</p>${cards||'<p>No linked advertisers match this business type. Review available inventory in Advertising Inventory before prospecting.</p>'}</section>`:''}${!category&&!search&&d.unlinked.length?`<section class="adv-group"><h2>Unlinked advertising records</h2><p>These campaigns do not have a verified advertiser record. They remain visible without merging businesses by name.</p>${table(['Recorded advertiser','Campaign','Placements'],d.unlinked.map(c=>[h(c.advertiser||'Not recorded'),anchor(href(s,'/org-campaign/'+c.id,d.query),c.name||'Unnamed campaign'),h(c.placements.map(p=>p.name+' · '+p.location).join(', '))]))}</section>`:''}`);
}
function detail(s,d,a){
 const current=a.contracts.filter(c=>c.current);
 return page(s,a.name,`<style>${css}</style><p>${anchor(link(s,'/org-advertisers',d),'← Back to Advertisers')} · ${h(a.category.label)} · Record #${a.id}</p><p>${h([...a.locations].map(l=>d.locationNames.get(l)).join(' · '))}</p><section class="sr-grid">${kpi('Linked placements',a.placements.size,'Active contracts or selected campaigns')}${kpi('Active contracts',current.length,'Current contracted relationships')}${kpi('Contracted value',money(a.contractValue),'Current sponsorships; not payments')}${kpi('Next renewal',a.renewal||'Not recorded','Current fully visible contracts')}</section><div class="adv-actions">${a.crm&&d.crmEnabled?anchor(href(s,'/org-sponsors/'+a.id),'Open customer record →','adv-button'):''}${anchor(link(s,'/org-performance',d,{view:'advertiser',advertiser_id:a.id,category:'',search:'',all:''}),'Performance report →')}</div><h2>Placements</h2>${a.placements.size?table(['Placement','Location'],[...a.placements.values()].map(p=>[p.qrId?anchor(href(s,'/org-qr/'+p.qrId,d.query),p.name):h(p.name),anchor(href(s,'/org-location/'+p.locationId,d.query),p.location)])):'<p>No linked active placements.</p>'}<h2>Contracts & renewals</h2>${a.contracts.length?table(['Contract','Status','Term','Value','Renewal'],a.contracts.map(c=>[c.full?anchor(href(s,'/org-contract/'+c.id),c.name):h(c.name),h(c.full?c.status:'Partially visible'),h(c.full?(c.start||'Not recorded')+' – '+(c.end||'Open term'):'Outside selected scope'),h(c.amount!==null?money(c.amount):'Not available'),h(c.renewal||'Not recorded')])):'<p>No linked contracts.</p>'}<h2>Engagement by placement and campaign</h2><p>${h(d.p.from)} to ${h(d.p.to)} · ${d.includeTest?'Including':'Excluding'} test campaigns. Recorded events, not unique people.</p><section class="sr-grid">${kpi('QR scans',fmt(a.metric.scans),'Scan events')}${kpi('Clicks',fmt(a.metric.clicks),'Offer, destination, Maps and Waze')}${kpi('Conversions',fmt(a.metric.conversions),'Recorded conversion events')}${kpi('Attributed value',money(a.metric.value),'Not sponsorship revenue')}</section>${a.engagement.size?table(['Placement','Campaign','Scans','Clicks','Conversions','Attributed value'],[...a.engagement.values()].map(x=>[anchor(href(s,'/org-qr/'+x.qrId,d.query),x.qrName)+' · '+h(x.location),x.campaignId?anchor(href(s,'/org-campaign/'+x.campaignId,d.query),x.campaign):h(x.campaign),fmt(x.scans),fmt(x.clicks),fmt(x.conversions),h(money(x.value))])):'<p>No measured engagement in this period.</p>'}`);
}
const css=`.adv-type-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin:26px 0 16px}.adv-type-heading h2{margin-bottom:6px}.adv-type-heading p{margin:0;color:#52675d}.adv-type-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr));gap:14px}.adv-type-card{display:flex;flex-direction:column;gap:7px;padding:18px 20px;background:#fff;border:1px solid #c8dacf;border-radius:12px;color:#173c2d!important;text-decoration:none!important;min-height:146px}.adv-type-card span{font-weight:700;font-size:17px;line-height:1.25}.adv-type-card strong{font-size:32px;line-height:1.1}.adv-type-card small{color:#52675d}.adv-type-card b{font-size:14px;margin-top:auto;color:#176b3a}.adv-type-card:hover,.adv-type-card:focus-visible,.adv-type-selected{border-color:#176b3a;box-shadow:0 0 0 2px #176b3a22}.adv-type-selected{background:#edf7f0;border:2px solid #176b3a}.adv-type-results{scroll-margin-top:24px;margin:30px 0}.adv-filters{display:flex;align-items:end;flex-wrap:wrap;gap:14px;padding:18px;background:#fff;border:1px solid #dce5df;border-radius:12px}.adv-filters label{display:flex;flex-direction:column;gap:5px;font-weight:600;font-size:14px}.adv-filters input,.adv-filters select,.adv-filters button{min-height:42px;border:1px solid #c7d6ce;border-radius:7px;padding:9px;background:#fff;font:inherit}.adv-filters button,.adv-button{background:#176b3a!important;color:white!important;border:0!important;padding:12px 16px;border-radius:8px;text-decoration:none;font-weight:bold}.adv-filters .adv-check{align-items:center;flex-direction:row}.adv-filters .adv-check input{min-height:auto}.adv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:16px}.adv-group{margin:28px 0}.adv-group h2 small{font-size:14px;font-weight:400;color:#52675d;margin-left:10px}.adv-card{border:1px solid #dce5df;border-radius:14px;background:white;padding:21px;display:flex;flex-direction:column}.adv-card h3{font-size:23px;margin:9px 0}.adv-card>small,.adv-note{color:#52675d}.adv-card p{margin:5px 0 12px}.adv-card dl{display:grid;grid-template-columns:1fr 1fr;gap:14px;padding:16px 0;border-top:1px solid #e0e7e3;margin:0}.adv-card dt{font-size:13px;color:#52675d}.adv-card dd{margin:5px 0;font-size:20px;font-weight:700}.adv-actions{display:flex;flex-wrap:wrap;gap:14px;align-items:center;margin:12px 0}.adv-card .adv-actions{margin-top:auto}.adv-table{overflow-x:auto;background:#fff;border:1px solid #dce5df;border-radius:10px;margin:14px 0 25px}.adv-table table{width:100%;border-collapse:collapse;text-align:left}.adv-table th,.adv-table td{padding:14px;border-bottom:1px solid #e3e9e6;vertical-align:top}.adv-table th{background:#f1f6f3}.adv-note{font-size:14px}`;
function mount(app,{q,active}){
 const handler=withId=>async(req,res,next)=>{
  if(!enabled()||(!withId&&req.query.native==='1'))return next();
  try{const s=await access(req,q),d=await load(q,s,req.query,active);const a=withId?d.rows.find(a=>a.id===id(req.params.advertiserId)):null;if(withId&&!a)throw fail('Advertiser not found in your permitted locations.',404);res.set('Cache-Control','private, no-store').send(withId?detail(s,d,a):render(s,d));}
  catch(e){if(!e.status)console.error('Advertiser portfolio failed:',e.code||e.message);res.status(e.status||503).send(h(e.status?e.message:'Unable to load Advertisers. Please try again.'));}
 };
 app.get('/org-advertisers',handler(false));app.get('/org-advertisers/:advertiserId',handler(true));
}
module.exports={typeFor,typeCatalog,build,load,render,detail,mount};
