'use strict';
// Forecast only. Contracts, billing and collected revenue stay in their native modules.
function estimate(price,billing,length,term){
 if(price==null||price===''||!/^\d{1,10}(?:\.\d{1,2})?$/.test(String(price))||!Number.isInteger(Number(length))||Number(length)<1||Number(length)>1200)return null;
 const unit=x=>String(x||'').trim().toLowerCase().replace(/^per\s+/,'').replace(/s$/,'');
 const b=unit(billing),t=unit(term),units={year:['calendar',12],quarter:['calendar',3],month:['calendar',1],week:['day',7],day:['day',1],hour:['hour',1],issue:['issue',1],event:['event',1],season:['season',1],game:['game',1]};
 const raw=String(price).split('.'),cents=BigInt(raw[0])*100n+BigInt((raw[1]||'').padEnd(2,'0'));
 let total;
 if(['one time','one-time','flat rate','flat fee'].includes(b))total=cents;
 else{if(!units[b]||!units[t]||units[b][0]!==units[t][0])return null;const divisor=BigInt(units[b][1]),numerator=cents*BigInt(Number(length))*BigInt(units[t][1]);total=(numerator+divisor/2n)/divisor;}
 if(total>999999999999n)return null;
 return (total/100n).toString()+'.'+(total%100n).toString().padStart(2,'0');
}
module.exports={estimate};
