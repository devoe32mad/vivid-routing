'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {fail}=require('./access');
const {website}=require('./discovery-providers');
const levels={local:'Local',state:'State',federal:'Federal'};

async function install(client){
  await client.query(`CREATE TABLE IF NOT EXISTS organization_funding_searches (
    organization_id integer NOT NULL REFERENCES organizations(id), location_id integer NOT NULL REFERENCES spaces(id),
    fingerprint text NOT NULL, attempt uuid NOT NULL, level text NOT NULL CHECK(level IN ('local','state','federal')),
    project text NOT NULL, market text NOT NULL, applicant text NOT NULL, status text NOT NULL CHECK(status IN ('Searching','Complete','Failed')),
    updated_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz, programs jsonb NOT NULL DEFAULT '[]'::jsonb,
    PRIMARY KEY(organization_id,location_id,fingerprint))`);
}
function criteria(body,defaults){
  const field=(s,max)=>{if(typeof s!=='string'||s.length>max||/[\x00-\x1f]/.test(s))throw fail('Check your funding search fields.',400);return s.trim().replace(/\s+/g,' ');};
  const level=body.level,project=field(body.project,200),applicant=field(body.applicant||'',200);
  if(!Object.hasOwn(levels,level)||project.length<2)throw fail('Choose a funding level and enter project keywords.',400);
  const market=level==='federal'?'United States':defaults.market;
  if(!market||market.length>220)throw fail('Save a city and state for this location before searching regional funding.',400);
  return {level,project,applicant,market};
}
function fingerprint(input){return createHash('sha256').update(JSON.stringify([input.level,input.project,input.applicant,input.market].map(x=>x.toLowerCase()))).digest('hex');}
async function reserve(q,scope,campus,input){
  const key=fingerprint(input),attempt=randomUUID();
  const r=await q(`INSERT INTO organization_funding_searches (organization_id,location_id,fingerprint,attempt,level,project,market,applicant,status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Searching') ON CONFLICT(organization_id,location_id,fingerprint) DO UPDATE
    SET attempt=excluded.attempt,status='Searching',updated_at=now()
    WHERE organization_funding_searches.status='Failed' OR
      (organization_funding_searches.status='Searching' AND organization_funding_searches.updated_at<now()-interval '3 minutes') OR
      (organization_funding_searches.status='Complete' AND organization_funding_searches.checked_at<now()-interval '6 hours')
    RETURNING attempt`,[scope.organizationId,campus,key,attempt,input.level,input.project,input.market,input.applicant]);
  return {key,attempt:r.rows[0]?.attempt};
}
function closingDate(value){
  if(!value)return '';
  const v=String(value).trim(),match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if(match)return [match[3],match[1],match[2]].join('-');
  return /^\d{4}-\d{2}-\d{2}$/.test(v)?v:'';
}
async function find(input,env=process.env,fetcher=fetch,now=new Date()){
  if(input.level==='federal'){
    const res=await fetcher('https://api.grants.gov/v1/api/search2',{method:'POST',headers:{'content-type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(18000),body:JSON.stringify({keyword:input.project,oppStatuses:'posted|forecasted',rows:25,startRecordNum:0})});
    if(!res.ok)throw Error('Federal search unavailable');
    const response=await res.json(),hits=response.data?.oppHits;
    if(Number(response.errorcode)!==0||!Array.isArray(hits))throw Error('Federal search unavailable');
    // Compare against the current US Eastern calendar day, so opportunities stay visible throughout their listed closing date.
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
    const seen=new Set(),rows=[];
    for(const item of hits){
      const id=String(item?.id||''),status=String(item?.oppStatus||'').toLowerCase(),deadline=closingDate(item?.closeDate);
      if(!/^\d+$/.test(id)||seen.has(id)||!item.title||!['posted','forecasted'].includes(status)||deadline&&deadline<today)continue;
      seen.add(id);rows.push({title:String(item.title).slice(0,400),funder:String(item.agencyName||item.agency||item.agencyCode||'Federal agency').slice(0,200),
        url:'https://www.grants.gov/search-results-detail/'+id,status:status==='forecasted'?'forecast':'posted',
        summary:String(item.number||'').slice(0,150),amount:'',deadline,eligibility:'Review eligible applicants and geographic restrictions in the federal notice.'});
    }
    return rows;
  }
  const url=new URL(env.VIVID_COMPANY_SEARCH_URL);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/integrations/v1/company-search'||!/^([a-f0-9]{64})$/.test(env.VIVID_COMPANY_SEARCH_SERVICE_KEY||''))throw Error('Regional research unavailable');
  url.pathname='/integrations/v1/funding-search';
  const res=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(83000),
    headers:{'content-type':'application/json',authorization:'Bearer '+env.VIVID_COMPANY_SEARCH_SERVICE_KEY},body:JSON.stringify(input)});
  if(!res.ok)throw Error('Regional research unavailable');
  const data=await res.json();
  if(!Array.isArray(data.programs))throw Error('Regional research unavailable');
  return data.programs.slice(0,5).filter(p=>p&&website(p.url)&&p.title&&p.funder&&['open','rolling','forecast','unconfirmed'].includes(p.status));
}
async function finish(q,org,campus,job,rows){
  await q(`UPDATE organization_funding_searches SET status=$5,updated_at=now(),
    checked_at=CASE WHEN $5='Complete' THEN now() ELSE checked_at END,programs=coalesce($6::jsonb,programs)
    WHERE organization_id=$1 AND location_id=$2 AND fingerprint=$3 AND attempt=$4 AND status='Searching'`,
    [org,campus,job.key,job.attempt,rows===null?'Failed':'Complete',rows===null?null:JSON.stringify(rows)]);
}
module.exports={levels,install,criteria,reserve,find,finish};
