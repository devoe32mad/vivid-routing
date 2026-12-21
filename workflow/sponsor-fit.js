'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {fail}=require('./access');
const campaign=require('./campaign-store'),store=require('./discovery-store');
const location=require('./discovery-location'),queue=require('./sponsor-queue');

async function install(client){
  await client.query(`CREATE TABLE IF NOT EXISTS organization_sponsor_ratings (
    organization_id integer NOT NULL REFERENCES organizations(id), fingerprint text NOT NULL, attempt uuid NOT NULL,
    result jsonb, retry_at timestamptz NOT NULL, PRIMARY KEY(organization_id,fingerprint))`);
}
function contextFor(s,placements,c){
  const facts=c.facts,local=c.provider==='local-directory';
  const company={source:c.provider,name:facts.name,businessType:facts.business_type||'',description:local?'':(facts.description||'').slice(0,1000),
    location:local?facts.address:facts.headquarters,distanceMiles:local?facts.miles:undefined};
  const fingerprint=createHash('sha256').update(JSON.stringify([1,s.organizationName,placements,c.provider_id,company])).digest('hex');
  return {key:c.provider+':'+c.provider_id,fingerprint,company};
}
async function requestRatings(organization,placements,companies){
  const url=new URL(process.env.VIVID_COMPANY_SEARCH_URL);
  const key=process.env.VIVID_COMPANY_SEARCH_SERVICE_KEY;
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/integrations/v1/company-search'||!/^[a-f0-9]{64}$/.test(key||''))throw Error('Rating connection unavailable');
  url.pathname='/integrations/v1/sponsor-fit';
  const res=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(50000),
    headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({organization,placements,companies})});
  if(!res.ok)throw Error('Rating provider unavailable');
  const response=await res.json();
  if(!Array.isArray(response.results))throw Error('Incomplete ratings');
  return response.results;
}
async function assess(q,s,placements,rows){
  const output={},items=[];
  for(const c of rows){
    const item=contextFor(s,placements,c);
    if(!item.company.businessType.trim()&&!item.company.description.trim()){
      output[item.key]={rating:null,reason:'More company information is needed to rate this prospect.'};
    }else items.push(item);
  }
  if(!items.length)return output;
  const ids=items.map(i=>i.fingerprint),attempt=randomUUID();
  let claimed=[];
  if(s.canEdit){
    claimed=(await q(`INSERT INTO organization_sponsor_ratings(organization_id,fingerprint,attempt,retry_at)
      SELECT $1,id,$3,now()+interval '2 minutes' FROM unnest($2::text[]) id ORDER BY id
      ON CONFLICT(organization_id,fingerprint) DO UPDATE SET attempt=excluded.attempt,retry_at=excluded.retry_at
      WHERE organization_sponsor_ratings.result IS NULL AND organization_sponsor_ratings.retry_at<=now()
      RETURNING fingerprint`,[s.organizationId,ids,attempt])).rows.map(r=>r.fingerprint);
  }
  if(claimed.length){
    const companies=items.filter(i=>claimed.includes(i.fingerprint)).map(i=>({id:i.fingerprint,...i.company}));
    let results=[];
    try{results=await requestRatings(s.organizationName,placements,companies);}catch{}
    for(const result of results){
      if(!claimed.includes(result.id)||typeof result.reason!=='string'||!result.reason.trim())continue;
      const placement=placements.find(p=>p.id===result.placementId);
      if(result.rating!==null&&(!Number.isInteger(result.rating)||result.rating<1||result.rating>5||!placement))continue;
      const saved={rating:result.rating,reason:result.reason.slice(0,300),placement:placement?.name};
      await q('UPDATE organization_sponsor_ratings SET result=$4::jsonb WHERE organization_id=$1 AND fingerprint=$2 AND attempt=$3',[s.organizationId,result.id,attempt,JSON.stringify(saved)]);
    }
  }
  const cached=(await q('SELECT fingerprint,result FROM organization_sponsor_ratings WHERE organization_id=$1 AND fingerprint=ANY($2::text[])',[s.organizationId,ids])).rows;
  for(const item of items){
    output[item.key]=cached.find(r=>r.fingerprint===item.fingerprint)?.result||{rating:null,reason:s.canEdit?'Assessment pending or temporarily unavailable. Reopen this page to check again.':'Awaiting assessment.'};
  }
  return output;
}
function mount(app,{q,context,handle,checkToken}){
  app.post('/org-sponsor-ratings',handle(async(req,res)=>{
    checkToken(req);
    const {s,d}=await context(req);
    if(!s.sponsorDiscovery)throw fail('Sponsor ratings are unavailable.');
    const i=store.inventory(d,req.body.inventory_id);
    const options=campaign.selectedInventory(d,i,req.body);
    const placements=[i,...options.map(o=>d.inventory.find(p=>p.id===o.inventory_id))].map(p=>({id:p.id,name:p.title,description:(p.description||'').slice(0,800)}));
    const keys=Array.isArray(req.body.keys)?req.body.keys:[req.body.keys];
    if(!keys.length||keys.length>8||keys.some(k=>typeof k!=='string'||k.length>160))throw fail('Choose up to eight sponsor records.',400);
    const records=(await q(`SELECT provider,provider_id,facts FROM organization_sponsor_candidates
      WHERE organization_id=$1 AND location_id=$2 AND inventory_id=$3 AND mode='live' AND (provider||':'||provider_id)=ANY($4::text[])`,[s.organizationId,i.space_id,i.id,keys])).rows;
    const {address}=await location.formDefaults(q,s,i);
    if(address){
      const k=queue.key(s,i,address);
      const ready=(await q(`SELECT 'local-directory' AS provider,provider_id,facts FROM organization_sponsor_queue_entries
        WHERE organization_id=$1 AND location_id=$2 AND origin=$3 AND status='ready' AND ('local-directory:'||provider_id)=ANY($4::text[])`,[...k,keys])).rows;
      for(const row of ready)if(!records.some(c=>c.provider===row.provider&&c.provider_id===row.provider_id))records.push(row);
    }
    const suitable=campaign.available(i)?s:{...s,canEdit:false};
    res.json(await assess(q,suitable,placements,records));
  }));
}
module.exports={install,mount};
