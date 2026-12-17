'use strict';
// The categories, classifier and card styles come from the reviewed enterprise Advertisers page.
const {h,url}=require('../workflow/view');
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
const css=`.adv-type-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin:26px 0 16px}.adv-type-heading h2{margin-bottom:6px}.adv-type-heading p{margin:0;color:#52675d}.adv-type-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr));gap:14px}.adv-type-card{display:flex;flex-direction:column;gap:7px;padding:18px 20px;background:#fff;border:1px solid #c8dacf;border-radius:12px;color:#173c2d!important;text-decoration:none!important;min-height:146px}.adv-type-card span{font-weight:700;font-size:17px;line-height:1.25}.adv-type-card strong{font-size:32px;line-height:1.1}.adv-type-card small{color:#52675d}.adv-type-card b{font-size:14px;margin-top:auto;color:#176b3a}.adv-type-card:hover,.adv-type-card:focus-visible,.adv-type-selected{border-color:#176b3a;box-shadow:0 0 0 2px #176b3a22}.adv-type-selected{background:#edf7f0;border:2px solid #176b3a}.adv-type-results{scroll-margin-top:24px;margin:30px 0}`;
function recordedType(labels) {
  const types=new Map();
  for(const label of labels||[])if(norm(label))types.set(lower(label),norm(label));
  if(types.size!==1)return categoryUnknown;
  const [key,label]=types.entries().next().value;
  return {key,label};
}
async function portfolio(q,s,query,rows) {
  const ids=[...new Set(rows.map(a=>a.advertiser_id).filter(Boolean))];
  const args=[s.organizationId,s.locationIds,ids];
  const categories=await q(`SELECT created_advertiser_id AS id,business_category AS label,1 AS priority
    FROM organization_advertising_requests WHERE organization_id=$1 AND location_id=ANY($2::int[])
    AND created_advertiser_id=ANY($3::int[]) AND NULLIF(trim(business_category),'') IS NOT NULL
    UNION ALL SELECT advertiser_id,facts->>'business_type',2 FROM organization_sponsor_candidates
    WHERE organization_id=$1 AND location_id=ANY($2::int[]) AND advertiser_id=ANY($3::int[])
    AND mode='live' AND reviewed_at IS NOT NULL AND NULLIF(trim(facts->>'business_type'),'') IS NOT NULL ORDER BY priority`,args);
  const byId=new Map();
  for(const r of categories.rows){
    if(!byId.has(r.id))byId.set(r.id,{priority:r.priority,labels:[]});
    if(byId.get(r.id).priority===r.priority)byId.get(r.id).labels.push(r.label);
  }
  const mapped=rows.map(row=>({row,category:recordedType(byId.get(row.advertiser_id)?.labels),activeCount:Number(row.active_campaigns)||0,campaigns:new Set()}));
  const types=typeCatalog(mapped),key=String(query.category||''),showAll=query.all==='1';
  const target=extra=>url(s,'/org-advertisers',{...(query.from?{from:query.from}:{}),...(query.to?{to:query.to}:{}),...extra})+'#advertiser-list';
  const cards=types.map(c=>`<a class="adv-type-card${key===c.key?' adv-type-selected':''}" data-business-type="${h(c.key)}" href="${h(target({category:c.key}))}"${key===c.key?' aria-current="page"':''}><span>${h(c.label)}</span><strong>${c.count}</strong><small>Linked advertiser${c.count===1?'':'s'}</small><b>View advertisers →</b></a>`).join('');
  const html=`<style>${css}</style><section class="adv-types" aria-label="Advertisers by business type"><div class="adv-type-heading"><div><h2>Advertisers by business type</h2><p>Select a business type to see its advertisers.</p></div><a href="${h(target({all:'1'}))}">View all advertisers →</a></div><div class="adv-type-grid">${cards}</div></section>`;
  return {html,allUrl:target({all:'1'}),rows:key?mapped.filter(r=>typeFor(r.category).key===key).map(r=>r.row):showAll?rows:[],showList:Boolean(key||showAll)};
}
function install(source) {
  const start=source.indexOf('app.get(\n  "/org-advertisers",'),end=source.indexOf('\napp.',start+8);
  if(start<0||end<0)throw Error('Advertisers route boundary changed.');
  let route=source.slice(start,end);
  function change(before,after){if(route.split(before).length!==2)throw Error('Advertisers integration point changed: '+before.slice(0,60));route=route.replace(before,()=>after);}
  change('      id,\n      name\n    FROM organizations','      id,\n      name, (to_jsonb(organizations)->>\'sponsor_discovery_enabled\')::boolean AS discovery_enabled\n    FROM organizations');
  change('const advertiserCards = advertisers.map',`const targetId=scope.organizationId;
      const reviewedTypes=(organization.discovery_enabled || require('./enterprise/portal').enabled({dataset:'live',organizationId:targetId})) && !req.session.ccpsReview && !req.session.hfhsReview && !req.session.rubberWorldReview;
      const portfolio=reviewedTypes ? await require('./enterprise/advertiser-types').portfolio(q,await require('./workflow/access').access(req,q),req.query,advertisers) : null;
      const advertiserCards = (portfolio?portfolio.rows:advertisers).map`);
  change('"#advertiser-list"', 'portfolio?.allUrl || "#advertiser-list"');
  change('<div\n  id="advertiser-list"', '${portfolio?.html||""}<div id="advertiser-list-results"${portfolio&&!portfolio.showList?\' hidden\':\'\'}><div\n  id="advertiser-list"');
  const after=route.indexOf('${advertiserCards ||');
  const boundary=route.indexOf('</div>',route.indexOf('`}',after)+2);
  if(after<0||boundary<0)throw Error('Missing advertiser list end');
  route=route.slice(0,boundary)+'</div>'+route.slice(boundary);
  return source.slice(0,start)+route+source.slice(end);
}
module.exports={portfolio,install};
