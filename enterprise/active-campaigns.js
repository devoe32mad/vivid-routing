'use strict';
const {access,fail}=require('../workflow/access');
const portal=require('./portal');
const {h}=require('../workflow/view');
const {validDate}=require('../responsibility-store');

function dates(query){
  const from=String(query.from||'').trim(),to=String(query.to||'').trim();
  if(!validDate(from)||!validDate(to)||(from&&to&&from>to))throw fail('Choose a valid date range.',400);
  return {from,to};
}

// Reuse the native Advertisers relationship selection. Counts and drill-downs
// must represent the same assignments, dates and permitted locations.
async function load(q,scope,query,relationships){
  const {from,to}=dates(query);
  const rows=(await q(`WITH selected AS (${relationships})
    SELECT DISTINCT c.id,c.name,c.advertiser,c.start_date,c.end_date,c.is_test,
      s.id AS location_id,s.name AS location_name,qr.id AS qr_id,qr.name AS qr_name
    FROM selected r JOIN campaigns c ON c.id=r.campaign_id
    JOIN spaces s ON s.id=r.location_id JOIN qr_codes qr ON qr.id=r.qr_id
    ORDER BY c.name,c.id,s.name,qr.id`,[scope.organizationId,from,to,scope.locationIds])).rows;
  const campaigns=new Map();
  for(const row of rows){
    if(!campaigns.has(row.id))campaigns.set(row.id,{...row,placements:[]});
    campaigns.get(row.id).placements.push({id:row.qr_id,name:row.qr_name,location:row.location_name});
  }
  return [...campaigns.values()];
}
function render(scope,query,campaigns){
  const {from,to}=dates(query),url=path=>portal.href(scope,path,{from,to});
  return portal.page(scope,'Active Campaigns',`<p><a href="${h(url('/org-advertisers'))}">← Back to Advertisers</a></p>
    <p>Open a campaign to review its details and connected QR placements${from||to?' for the selected period':''}.</p>
    <form class="ep-work-links" method="get"><input type="hidden" name="organization_id" value="${scope.organizationId}">
      <label>Location <select name="location_id"><option value="">All permitted locations</option>${scope.locations.map(l=>`<option value="${l.id}"${l.id===scope.selectedLocationId?' selected':''}>${h(l.name)}</option>`).join('')}</select></label>
      <label>From <input type="date" name="from" value="${h(from)}"></label><label>To <input type="date" name="to" value="${h(to)}"></label><button>Apply</button>
    </form><h2>${campaigns.length} campaign${campaigns.length===1?'':'s'}</h2>
    <section class="sr-grid" data-active-campaigns aria-label="Active campaigns">${campaigns.map(c=>`<a class="sr-card" data-campaign-id="${c.id}" href="${h(url('/org-campaign/'+c.id)+'&return_to=active-campaigns')}"><h3>${h(c.name||'Unnamed campaign')}</h3><p>${h(c.advertiser||'Advertiser not set')}</p><p>${h([...new Set(c.placements.map(p=>p.location))].join(' · '))}</p><p>${c.placements.length} QR placement${c.placements.length===1?'':'s'}</p><span>Open campaign →</span></a>`).join('')||'<p>No active campaigns match this selection.</p>'}</section>`);
}
function mount(app,{q,relationships}){
  require("./advertisers").mount(app,{q,active:(scope,query)=>load(q,scope,query,relationships)});
  app.get('/org-active-campaigns',async(req,res,next)=>{
    if(!portal.enabled())return next();
    try{
      const scope=await access(req,q);
      res.set('Cache-Control','private, no-store').send(render(scope,req.query,await load(q,scope,req.query,relationships)));
    }catch(error){
      if(!error.status)console.error('Active campaign list failed:',error.code||error.message);
      res.status(error.status||503).send(h(error.status?error.message:'Unable to load campaigns. Please try again.'));
    }
  });
  // Detail screens keep the native content but must use this same access scope.
  app.get('/org-campaign/:campaignId',async(req,res,next)=>{
    if(!portal.enabled())return next();
    try{req.enterpriseCampaignScope=await access(req,q);return next();}
    catch(error){return res.status(error.status||503).send(h(error.status?error.message:'Unable to check campaign access.'));}
  });
}

function install(source){
  const marker='// ENTERPRISE_ACTIVE_CAMPAIGNS_V1';
  if(source.includes(marker))return source;
  const start=source.indexOf('app.get(\n  "/org-advertisers",'),end=source.indexOf('\napp.',start+8);
  if(start<0||end<0)throw Error('Advertisers route boundary changed.');
  let section=source.slice(start,end);
  const selection=section.match(/WITH filtered_relationships AS \(\s*([\s\S]*?)\s+UNION/);
  if(!selection)throw Error('Advertiser campaign relationship query missing.');
  const relationships=selection[1];
  const old='"Active Campaigns",\n  totals.activeCampaigns.toLocaleString(),\n  `/org-performance?${advertiserDetailQuery}`';
  if(section.split(old).length!==2)throw Error('Active Campaigns summary link changed.');
  section=section.replace(old,'"Active Campaigns",\n  totals.activeCampaigns.toLocaleString(),\n  `${require("./enterprise/portal").enabled()?"/org-active-campaigns":"/org-performance"}?${advertiserDetailQuery}`');
  const cards='      const advertiserCards = advertisers.map';
  if(section.split(cards).length!==2)throw Error('Advertiser cards boundary changed.');
  section=section.replace(cards,`      if(require('./enterprise/portal').enabled()) {
        const campaignScope=await require('./workflow/access').access(req,q);
        totals.activeCampaigns=(await require('./enterprise/active-campaigns').load(q,campaignScope,{from:fromDate,to:toDate},${JSON.stringify(relationships)})).length;
      }
`+cards);
  source=source.slice(0,start)+section+source.slice(end);
  const detailStart=source.indexOf('app.get(\n  "/org-campaign/:campaignId",'),detailEnd=source.indexOf('\napp.',detailStart+8);
  if(detailStart<0||detailEnd<0)throw Error('Campaign detail boundary changed.');
  let detail=source.slice(detailStart,detailEnd);
  const replace=(before,after,count=1)=>{
    if(detail.split(before).length!==count+1)throw Error('Campaign detail scope boundary changed: '+before.slice(0,60));
    detail=detail.split(before).join(after);
  };
  replace('   const campaignId = Number(req.params.campaignId);',`   const campaignScope=req.enterpriseCampaignScope;
   if(campaignScope)organizationId=campaignScope.organizationId;
   const campaignLocationIds=campaignScope?campaignScope.locationIds:null;
   const campaignId = Number(req.params.campaignId);`);
  replace('AND s.organization_id = $2\n          )','AND s.organization_id = $2\n              AND ($3::int[] IS NULL OR s.id=ANY($3::int[]))\n          )');
  replace('[campaignId, organizationId]);','[campaignId, organizationId, campaignLocationIds]);');
  replace('WHERE e.campaign_id = $1\n  AND s.organization_id = $2','WHERE e.campaign_id = $1\n  AND s.organization_id = $2\n  AND ($5::int[] IS NULL OR s.id=ANY($5::int[]))');
  replace('WHERE qc.campaign_id = $1\n          AND s.organization_id = $2','WHERE qc.campaign_id = $1\n          AND s.organization_id = $2\n          AND ($5::int[] IS NULL OR s.id=ANY($5::int[]))');
  replace('  fromDate,\n  toDate\n]);','  fromDate,\n  toDate,\n  campaignLocationIds\n]);',2);
  replace('const backHref = originatingQr',`const backHref = campaignScope && req.query.return_to==='active-campaigns'
  ? require('./enterprise/portal').href(campaignScope,'/org-active-campaigns',{from:fromDate,to:toDate}) : originatingQr`);
  replace('const backLabel = originatingQr',"const backLabel = campaignScope && req.query.return_to==='active-campaigns' ? 'Back to Active Campaigns' : originatingQr");
  source=source.slice(0,detailStart)+detail+source.slice(detailEnd);
  const mount='require("./enterprise/portal").mount(app,{q});';
  if(source.split(mount).length!==2)throw Error('Campaign list mount boundary changed.');
  return source.replace(mount,mount+`\n${marker}\nrequire('./enterprise/active-campaigns').mount(app,{q,relationships:${JSON.stringify(relationships)}});`);
}
module.exports={load,render,mount,install};
