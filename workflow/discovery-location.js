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
async function formDefaults(q,s,placement) {
  const result=await q('SELECT o.sponsor_discovery_address, p.address,p.city,p.state,p.zip_code,p.location FROM organizations o JOIN spaces p ON p.organization_id=o.id WHERE o.id=$1 AND p.id=$2 AND p.id=ANY($3::int[])',[s.organizationId,placement.space_id,s.locationIds]);
  if(!result.rows[0])throw fail('Location is outside your permitted records.',404);
  return searchAddress(result.rows[0].sponsor_discovery_address,result.rows[0]);
}
function companyProvider(s,providers,env=process.env) {
  if (providers.companies) return providers.companies; // Existing isolated test configuration.
  if (!s.sponsorDiscovery || s.dataset!=='live') return null;
  if (env.APOLLO_COMPANY_SEARCH_KEY) return apollo({key:env.APOLLO_COMPANY_SEARCH_KEY,limit:5});
  if (!/^[a-f0-9]{64}$/.test(env.VIVID_COMPANY_SEARCH_SERVICE_KEY||'')) return null;
  return {name:'apollo',mode:'live',limit:5,async search({keywords,location}) {
    const response=await fetch('https://private-vivid-portal-private-review.up.railway.app/integrations/v1/company-search',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
      headers:{'content-type':'application/json',authorization:'Bearer '+env.VIVID_COMPANY_SEARCH_SERVICE_KEY},
      body:JSON.stringify({keywords,location})
    });
    if(!response.ok)throw Error('Company search unavailable');
    return apolloCompanies(await response.json()).slice(0,5);
  }};
}
module.exports={searchAddress,formDefaults,companyProvider};
