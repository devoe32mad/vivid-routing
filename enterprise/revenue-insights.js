'use strict';
// Read-only revenue opportunity signals for the enterprise selling inventory.
const {estimate}=require('../workflow/campaign-pricing');
const {day}=require('../workflow/data');
const MS=86400000,UNKNOWN='__unclassified__';
const text=v=>String(v??'').trim(),lower=v=>text(v).toLowerCase();
const type=o=>lower(o?.advertising_type)||UNKNOWN;
const group=o=>JSON.stringify([o.space_id,o.program_id||null,type(o)]);
const asCents=v=>{const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v??''));if(!m)return null;const f=(m[3]||'').padEnd(3,'0'),c=BigInt(m[2])*100n+BigInt(f.slice(0,2))+(f[2]>='5'?1n:0n);return m[1]?-c:c;};
const amount=o=>{const v=estimate(o.price,o.pricing_unit,o.suggested_term_length,o.suggested_term_unit);return v===null?null:asCents(v);};
const compare=(a,b)=>a===b?0:a>b?1:-1;
const dateDays=(from,to)=>from&&to?Math.round((Date.parse(to)-Date.parse(from))/MS)+1:null;
function termDays(o,today){
 const length=Number(o.suggested_term_length),unit=lower(o.suggested_term_unit).replace(/s$/,'');
 if(!Number.isInteger(length)||length<1||length>1200)return null;
 if(unit==='day')return length;if(unit==='week')return length*7;
 const factor={month:1,quarter:3,year:12}[unit];if(!factor)return null;
 const start=new Date(today+'T00:00:00Z'),target=new Date(start);
 target.setUTCDate(1);target.setUTCMonth(target.getUTCMonth()+length*factor);
 const last=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
 target.setUTCDate(Math.min(start.getUTCDate(),last));
 return Math.round((target-start)/MS);
}
function stats(rows,unsoldIds,soldIds,today){
 let available=0,booked=0,reserved=0,excluded=0,listed=0n,known=0;
 for(const o of rows){
  if(o.is_active===false){excluded++;continue;}
  if(soldIds.has(o.id)){booked++;continue;}
  if(unsoldIds.has(o.id)){available++;const price=amount(o);if(price!==null){listed+=price;known++;}continue;}
  const inWindow=(!o.available_from||day(o.available_from)<=today)&&(!o.available_until||day(o.available_until)>=today);
  if(inWindow&&['pending','reserved','on hold','held'].includes(lower(o.status)))reserved++;else excluded++;
 }
 const eligible=available+booked+reserved;
 return {available,booked,reserved,excluded,eligible,listed,known,utilization:eligible?booked/eligible*100:null};
}
function breakdown(inventory,unsoldIds,soldIds,today,dimension,label){
 const groups=new Map();for(const o of inventory){const k=dimension(o);if(!groups.has(k))groups.set(k,{key:k,label:label(o),rows:[]});groups.get(k).rows.push(o);}
 return [...groups.values()].map(x=>({key:x.key,label:x.label,...stats(x.rows,unsoldIds,soldIds,today)})).sort((a,b)=>b.eligible-a.eligible||a.label.localeCompare(b.label));
}
// One latest dated actual contract per distinct placement. Retain contract
// links for evidence and never invent a price from a listing or an estimate.
function comparableHistory(contracts,opMap,categoryMap,today){
 const oldest=new Date(Date.parse(today)-365*MS).toISOString().slice(0,10),groups=new Map();
 const eligible=contracts.filter(c=>['active','renewed','expired','completed'].includes(lower(c.status))&&c.start_date&&c.end_date&&day(c.start_date)<=today&&day(c.end_date)>=oldest)
 .map(c=>{const op=opMap.get(c.opportunity_id),days=dateDays(day(c.start_date),day(c.end_date)),value=asCents(c.total_contract_value);
  return {contract:c,op,days,value,advertiser:categoryMap.has(c.advertiser_id)?c.advertiser_id:null,stamp:day(c.activated_at)||day(c.start_date)};
 }).filter(x=>x.op&&x.op.space_id===x.contract.location_id&&type(x.op)!==UNKNOWN&&x.days>0&&x.value!==null&&x.value>0n&&x.advertiser)
 .sort((a,b)=>b.stamp.localeCompare(a.stamp)||b.contract.id-a.contract.id);
 const seen=new Set();for(const x of eligible){if(seen.has(x.op.id))continue;seen.add(x.op.id);const key=group(x.op);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(x);}
 return groups;
}
function pricingReview(target,targetValue,days,history){
 if(!target||type(target)===UNKNOWN||targetValue===null||targetValue<=0n||!days||days<=0)return {state:'incomplete',sample:[],count:0,sponsors:0,targetValue,days};
 const peers=(history.get(group(target))||[]).filter(x=>x.op.id!==target.id&&Math.abs(x.days-days)*10<=days)
 .map(x=>({...x,normalized:(x.value*BigInt(days)+BigInt(Math.floor(x.days/2)))/BigInt(x.days)})).sort((a,b)=>compare(a.normalized,b.normalized));
 const sponsors=new Set(peers.map(x=>x.advertiser)).size;
 if(peers.length<3||sponsors<3)return {state:'insufficient',sample:[],count:peers.length,sponsors,targetValue,days};
 const mid=Math.floor(peers.length/2),median=peers.length%2?peers[mid].normalized:(peers[mid-1].normalized+peers[mid].normalized+1n)/2n;
 const difference=targetValue-median,state=targetValue*100n<median*85n?'below':targetValue*100n>median*115n?'above':'near';
 const gap=Number(difference*1000n/median)/10;
 return {state,median,low:peers[0].normalized,high:peers.at(-1).normalized,gap,targetValue,days,count:peers.length,sponsors,sample:peers.map(x=>({id:x.contract.id,placement:x.op.title,from:day(x.contract.start_date),to:day(x.contract.end_date),value:x.value,normalized:x.normalized}))};
}
function sponsorCategory(op,history,categories){
 const matches=(history.get(group(op))||[]).filter(x=>x.op.id!==op.id),groups=new Map();
 for(const x of matches){const cat=categories.get(x.advertiser);if(!cat||cat.key===UNKNOWN)continue;if(!groups.has(cat.key))groups.set(cat.key,{label:cat.label,advertisers:new Set(),placements:new Set()});const r=groups.get(cat.key);r.advertisers.add(x.advertiser);r.placements.add(x.op.id);}
 return [...groups.values()].map(x=>({label:x.label,advertisers:x.advertisers.size,placements:x.placements.size})).filter(x=>x.advertisers>=3&&x.placements>=3).sort((a,b)=>b.advertisers-a.advertisers||b.placements-a.placements||a.label.localeCompare(b.label))[0]||null;
}
function build({inventory,unsold,sold,pending,renewals,allOpportunities,contracts,categories,today}){
 const unsoldIds=new Set(unsold.map(x=>x.id)),soldIds=new Set(sold.map(x=>x.id));
 const history=comparableHistory(contracts,new Map(allOpportunities.map(o=>[o.id,o])),categories,today);
 const utilization={total:stats(inventory,unsoldIds,soldIds,today),location:breakdown(inventory,unsoldIds,soldIds,today,o=>o.space_id,o=>o.location||o.location_name||'Unassigned location'),program:breakdown(inventory,unsoldIds,soldIds,today,o=>o.program_id||0,o=>o.program_name||'No program'),type:breakdown(inventory,unsoldIds,soldIds,today,type,o=>text(o.advertising_type)||'Unclassified')};
 const opportunities=unsold.map(o=>({...o,termValue:amount(o),pricing:pricingReview(o,amount(o),termDays(o,today),history),suggestedCategory:sponsorCategory(o,history,categories),pendingCount:pending.filter(x=>x.opportunity_id===o.id).length})).sort((a,b)=>a.termValue===null?(b.termValue===null?(b.age??-1)-(a.age??-1):1):b.termValue===null?-1:compare(b.termValue,a.termValue)||(b.age??-1)-(a.age??-1)||a.id-b.id);
 const priceReviews=opportunities.filter(x=>['below','above'].includes(x.pricing.state)).sort((a,b)=>Math.abs(b.pricing.gap)-Math.abs(a.pricing.gap));
 const renewalReviews=renewals.map(c=>({...c,pricing:pricingReview(c.op,c.amount,dateDays(day(c.start_date),day(c.end_date)),history)}));
 // Avoid counting multiple pending bids for the same placement as separate
 // revenue. Use the highest computable quote per distinct unsold placement.
 const pendingByPlacement=new Map();
 for(const r of pending){if(!r.opportunity_id||!unsoldIds.has(r.opportunity_id))continue;const v=amount(r);if(v===null)continue;const old=pendingByPlacement.get(r.opportunity_id);if(old===undefined||v>old)pendingByPlacement.set(r.opportunity_id,v);}
 return {utilization,opportunities,priceReviews,insufficientPricing:opportunities.filter(x=>['incomplete','insufficient'].includes(x.pricing.state)).length,renewalReviews,renewalValue:renewalReviews.reduce((a,c)=>a+c.amount,0n),pendingPotential:[...pendingByPlacement.values()].reduce((a,n)=>a+n,0n),pendingPlacements:pendingByPlacement.size};
}
module.exports={build,pricingReview,termDays,stats,comparableHistory,sponsorCategory};
