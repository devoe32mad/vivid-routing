'use strict';

const {apollo,apolloCompanies} = require('./discovery-providers');
const {fail} = require('./access');
const clean = value => String(value || '').trim().replace(/\s+/g, ' ');
const postal = /\s+\d{5}(?:-\d{4})?$/;

function searchAddress(organizationAddress, campus) {
  const structuredMarket = [campus.city, campus.state].map(clean).filter(Boolean).join(', ');
  const fullCampus = [campus.address, structuredMarket, campus.zip_code].map(clean).filter(Boolean).join(', ');
  const address = clean(organizationAddress) || fullCampus || clean(campus.location);
  if (!organizationAddress && structuredMarket) return {address, market:structuredMarket};
  const parts = address.split(',').map(clean).filter(Boolean);
  if (parts.length && /^(USA|US|United States(?: of America)?)$/i.test(parts.at(-1))) parts.pop();
  if (parts.length && /^\d{5}(-\d{4})?$/.test(parts.at(-1))) parts.pop();
  if (parts.length) parts[parts.length-1] = parts.at(-1).replace(postal, '');
  const market = parts.length >= 2 ? parts.slice(-2).join(', ') : (parts[0] || '');
  // A street alone is not a headquarters market.
  return {address, market:/^\d/.test(market) ? '' : market};
}
async function formDefaults(q,s,placement,{campusFirst=false}={}) {
  const result=await q('SELECT o.sponsor_discovery_address, p.address,p.city,p.state,p.zip_code,p.location FROM organizations o JOIN spaces p ON p.organization_id=o.id WHERE o.id=$1 AND p.id=$2 AND p.id=ANY($3::int[])',[s.organizationId,placement.space_id,s.locationIds]);
  if(!result.rows[0])throw fail('Location is outside your permitted records.',404);
  const row=result.rows[0];
  if(campusFirst&&clean(row.city)&&clean(row.state))return searchAddress('',row);
  return searchAddress(row.sponsor_discovery_address,row);
}
function companyProvider(s,providers,env=process.env) {
  if (providers.companies) return providers.companies; // Existing isolated test configuration.
  if (!s.sponsorDiscovery || s.dataset!=='live') return null;
  if (env.APOLLO_COMPANY_SEARCH_KEY) return apollo({key:env.APOLLO_COMPANY_SEARCH_KEY,limit:25});
  if (!/^[a-f0-9]{64}$/.test(env.VIVID_COMPANY_SEARCH_SERVICE_KEY||'')) return null;
  let endpoint;
  try { endpoint=new URL(env.VIVID_COMPANY_SEARCH_URL); } catch { return null; }
  if (endpoint.protocol!=='https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
  return {name:'apollo',mode:'live',limit:25,async search({keywords,location}) {
    const response=await fetch(endpoint,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
      headers:{'content-type':'application/json',authorization:'Bearer '+env.VIVID_COMPANY_SEARCH_SERVICE_KEY},
      body:JSON.stringify({keywords,location,limit:25})
    });
    if(!response.ok)throw Error('Company search unavailable');
    return apolloCompanies(await response.json()).slice(0,25);
  }};
}
async function contactsForWebsite(website,env=process.env,fetcher=fetch) {
  const provider=companyProvider({dataset:'live',sponsorDiscovery:true},{},env);
  if(!provider)throw fail('Apollo contact lookup is unavailable.',503);
  let domain;
  try {domain=new URL(website).hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(!domain||!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain))throw fail('No business website is recorded for this prospect.',400);
  const direct=Boolean(env.APOLLO_COMPANY_SEARCH_KEY);
  const url=direct?'https://api.apollo.io/api/v1/mixed_people/api_search':env.VIVID_COMPANY_SEARCH_URL;
  const headers=direct?{'x-api-key':env.APOLLO_COMPANY_SEARCH_KEY}:{authorization:'Bearer '+env.VIVID_COMPANY_SEARCH_SERVICE_KEY};
  const body=direct?{q_organization_domains_list:[domain],person_titles:['owner','general manager','marketing director','community relations'],page:1,per_page:5}:{lookup:'contacts',domain};
  const response=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok)throw fail(response.status===403?'Apollo requires People Search access for this lookup.':'Apollo contact lookup is unavailable. Try again later.',response.status===429?429:502);
  const result=await response.json();
  if(!Array.isArray(result.people))throw fail('Apollo returned an incomplete contact response.',502);
  return result.people.slice(0,5).map(p=>direct?{name:[p.first_name,p.last_name||p.last_name_obfuscated].filter(Boolean).join(' '),title:p.title,organization:p.organization?.name}:p).filter(p=>p.name&&p.title&&p.organization);
}
module.exports={searchAddress,formDefaults,companyProvider,contactsForWebsite};
