'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {fail} = require('./access');

const milesPerDegree = Math.PI / 180;
const naples = {lat:26.173057468948, lon:-81.713735852986};
const normalized = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const referenceAddress = normalized('3000 53rd St SW, Naples, FL 34116');
const types = [
  ['Dentists', /\b(dentists?|dental|orthodont\w*)\b/, /dentist|dental|orthodont/, ['amenity=dentist','healthcare=dentist']],
  ['Physician practices', /\b(doctors?|physicians?|clinics?|medical practices?)\b/, /physician|doctor|medical_clinic|medical_center|family_practice/, ['amenity=doctors','amenity=clinic','healthcare=doctor']],
  ['Restaurants', /\b(restaurants?|dining|pizzeria|taqueria)\b/, /restaurant|pizzeria/, ['amenity=restaurant','amenity=fast_food']],
  ['Cafés and bakeries', /\b(cafes?|coffee|baker\w*)\b/, /cafe|coffee|baker/, ['amenity=cafe','shop=bakery']],
  ['Banks', /\b(banks?|credit unions?)\b/, /bank|credit_union/, ['amenity=bank']],
  ['Pet stores', /\bpet (store|shop|suppl)\w*\b/, /pet_(shop|store|suppl)/, ['shop=pet']],
  ['Fitness', /\b(gyms?|fitness)\b/, /fitness|gym/, ['leisure=fitness_centre']]
];
const cuisines = /\b(mexican|italian|thai|indian|chinese|japanese|greek|cuban|vietnamese|french|korean|mediterranean|pizza)\b/;
function criteria(request, selectedRadius, address) {
  const input = String(request || '').trim();
  if (!input || input.length > 120) throw fail('Enter a business type or business name, up to 120 characters.',400);
  if (!address) throw fail('Save a street address for the organization or campus first.',400);
  const distance = /\b(?:within\s+)?(\d+(?:\.\d+)?)\s*(?:miles?|mi)\b/i.exec(input);
  const radius = Number(distance ? distance[1] : selectedRadius || 10);
  if (!Number.isInteger(radius) || radius < 1 || radius > 50) throw fail('Choose a radius between 1 and 50 whole miles.',400);
  const keyword = input.slice(0, distance?.index ?? input.length).replace(/\s*\b(?:within|in a|in an?)\s*$/i,'').replace(/^(?:find|show me|all)\s+/i,'').trim();
  if (!keyword) throw fail('Enter the business type or name you want to find.',400);
  const text = normalized(keyword), kind = types.find(t=>t[1].test(text));
  const cuisine = kind?.[0]==='Restaurants' ? text.match(cuisines)?.[0] : undefined;
  return {keywords:keyword,category:kind?.[0] || '',cuisine:cuisine || '',location:address,radius,limit:25};
}
function distanceMiles(origin, point) {
  const a = Math.sin((point.lat-origin.lat)*milesPerDegree/2)**2 +
    Math.cos(origin.lat*milesPerDegree)*Math.cos(point.lat*milesPerDegree)*Math.sin((point.lon-origin.lon)*milesPerDegree/2)**2;
  return 7917.5226 * Math.asin(Math.min(1,Math.sqrt(a)));
}
let index;
function nearbyIndex() {
  if (!index) index = JSON.parse(gunzipSync(readFileSync(join(__dirname,'places/naples.json.gz'))));
  return index;
}
async function center(address,fetcher) {
  if (normalized(address)===referenceAddress) return naples;
  const url=new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
  url.search=new URLSearchParams({address,benchmark:'Public_AR_Current',format:'json'});
  const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!res.ok) throw Error('Address lookup unavailable');
  const matches=(await res.json()).result?.addressMatches;
  if(matches?.length!==1) throw fail('The saved address could not be located uniquely. Check the street, city, state and ZIP code.',422);
  const {x:lon,y:lat}=matches[0].coordinates;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180) throw Error('Invalid location coordinates');
  return {lat,lon};
}
function indexedPlaces(c) {
  const kind=types.find(t=>t[0]===c.category);
  return nearbyIndex().rows.filter(([,name,category])=>c.allLocal || (kind ?
    kind[2].test(category) && (!c.cuisine || category.includes(c.cuisine)) :
    normalized(name).includes(normalized(c.keywords)))).map(([id,name,category,street,city,state,zip,lat,lon,,website])=>({
      id,name,category,street,address:[street,city,state,zip].filter(Boolean).join(', '),lat,lon,website,
      source:'https://explore.overturemaps.org/?selected='+encodeURIComponent(id)
    }));
}
async function mappedPlaces(c,origin,fetcher) {
  const kind=types.find(t=>t[0]===c.category);
  const escapeRegex=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const filters=c.allLocal ? [...new Set(types.flatMap(t=>t[3]))].map(tag=>{const [key,value]=tag.split('=');return '["'+key+'"="'+value+'"]';}) : kind ? kind[3].map(v=>{const [k,value]=v.split('=');return '["'+k+'"="'+value+'"]'+(c.cuisine?'["cuisine"~"(^|;)'+c.cuisine+'(;|$)",i]':'');}) :
    ['["name"~'+JSON.stringify(escapeRegex(c.keywords))+',i]'];
  const around='(around:'+Math.ceil(c.radius*1609.344)+','+origin.lat+','+origin.lon+')';
  const query='[out:json][timeout:15];('+filters.map(f=>'nwr'+f+around+';').join('')+');out center;';
  const res=await fetcher('https://overpass-api.de/api/interpreter',{method:'POST',redirect:'error',body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(22000)});
  if(!res.ok) throw Error('Map search unavailable');
  const data=await res.json();
  if(data.remark||!Array.isArray(data.elements)) throw Error('Incomplete map search');
  return data.elements.map(e=>{
    const t=e.tags||{},street=[t['addr:housenumber'],t['addr:street']].filter(Boolean).join(' ');
    return {id:'osm:'+e.type+':'+e.id,name:t.name,category:c.category||t.amenity||t.shop||'',street:t['addr:street']?street:'',
      address:[street,t['addr:city'],t['addr:state'],t['addr:postcode']].filter(Boolean).join(', '),lat:e.lat??e.center?.lat,lon:e.lon??e.center?.lon,
      website:t.website||t['contact:website'],source:'https://www.openstreetmap.org/'+e.type+'/'+e.id};
  });
}
async function search(c,fetcher=fetch,excludeIds=new Set()) {
  const origin=await center(c.location,fetcher),index=nearbyIndex();
  const indexedCategories=['Dentists','Physician practices','Restaurants','Pet stores'];
  const covered=(c.allLocal || indexedCategories.includes(c.category)) && distanceMiles(origin,naples)+c.radius <= index.radius && index.failed.length===0;
  const places=covered?indexedPlaces(c):await mappedPlaces(c,origin,fetcher);
  const ranked=places.filter(p=>p.name&&p.street&&Number.isFinite(p.lat)&&Number.isFinite(p.lon))
    .map(p=>({...p,distance:distanceMiles(origin,p)})).filter(p=>p.distance<=c.radius)
    .sort((a,b)=>a.distance-b.distance||a.name.localeCompare(b.name)||String(a.id).localeCompare(String(b.id)));
  const seenNames=new Set(),seenSites=new Set(),hits=[];
  for(const p of ranked){
    const name=normalized(p.name);
    let domain='';
    try {domain=new URL(p.website).hostname.toLowerCase().replace(/^www\./,'');}catch{}
    if(/(^|\.)(facebook|instagram|google|square|wixsite|yelp|linktr)\./.test(domain))domain='';
    if(seenNames.has(name)||domain&&seenSites.has(domain))continue;
    seenNames.add(name);if(domain)seenSites.add(domain);
    if(excludeIds.has(String(p.id)))continue;
    hits.push({provider_id:String(p.id),facts:{name:p.name,website:p.website||'',business_type:c.category||String(p.category||'').replace(/_/g,' '),
      address:p.address,miles:Math.round(p.distance*10)/10,source_url:p.source,
      description:covered?'Overture Maps directory · '+index.release:'© OpenStreetMap contributors'}});
    if(hits.length===c.limit)break;
  }
  return hits;
}
function provider(address) {
  return {name:'local-directory',mode:'live',limit:25,criteria:body=>criteria(body.keywords,body.radius,address),search};
}
module.exports={criteria,search,provider};
