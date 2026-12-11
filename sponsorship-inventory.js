"use strict";
const enabled=process.env.VIVID_ENTERPRISE_PORTAL==="sandbox-replacement-v1";
const units=["Days","Weeks","Months","Quarters","Years","Campaigns","Events","Issues","Custom"];
const presets=[["1:Months","1 Month"],["3:Months","3 Months"],["6:Months","6 Months"],["1:Years","1 Year"],["2:Years","2 Years"],["3:Years","3 Years"]];
const h=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function term(body) {
 const preset=String(body.term_preset??"");
 if(preset && preset!=="custom"){
  if(!presets.some(([v])=>v===preset))return {length:NaN,unit:""};
  const [n,unit]=preset.split(":");return {length:Number(n),unit};
 }
 return {length:Number(body.suggested_term_length),unit:String(body.suggested_term_unit??"").trim()};
}
function termForm(record={}){
 const n=Number(record.suggested_term_length||1), u=units.includes(record.suggested_term_unit)?record.suggested_term_unit:"Years";
 const canonical=u==="Months"&&[12,24,36].includes(n)?(n/12)+":Years":n+":"+u;
 const selected=presets.some(([v])=>v===canonical)?canonical:"custom";
 return '<div style="grid-column:1/-1"><label for="term_preset" style="display:block;font-weight:bold;margin-bottom:7px">Sponsorship Term</label><select id="term_preset" name="term_preset" style="margin:0;max-width:320px;width:100%">'+presets.map(([v,l])=>'<option value="'+v+'"'+(v===selected?' selected':'')+'>'+l+'</option>').join("")+'<option value="custom"'+(selected==="custom"?' selected':'')+'>Custom Term</option></select><div id="vivid-custom-term" style="display:flex;gap:12px;align-items:end;flex-wrap:wrap;margin-top:10px"><label>Length<input type="number" name="suggested_term_length" min="1" step="1" value="'+h(n)+'" required></label><label>Unit<select name="suggested_term_unit">'+units.map(v=>'<option value="'+v+'"'+(v===u?' selected':'')+'>'+v+'</option>').join("")+'</select></label></div><small style="display:block;color:#52645a;margin-top:6px">Term is separate from the pricing frequency.</small></div><script>document.addEventListener("DOMContentLoaded",function(){const s=document.getElementById("term_preset"),c=document.getElementById("vivid-custom-term");if(!s||!c)return;function update(){const custom=s.value==="custom";c.style.display=custom?"flex":"none";c.querySelectorAll("input,select").forEach(x=>x.disabled=!custom);}s.addEventListener("change",update);update();});</script>';
}
function quantityForm(){
 return '<div style="grid-column:1/-1"><label for="placement_quantity" style="display:block;font-weight:bold;margin-bottom:7px">Number of Available Placements</label><input id="placement_quantity" name="placement_quantity" type="number" min="1" max="100" step="1" value="1" required style="max-width:150px;margin:0"><small style="display:block;color:#52645a;margin-top:6px">Create up to 100 identical placements with one form. Each receives its own inventory record, contract and QR when sold. Pricing is per placement.</small></div>';
}
function quantity(body){const raw=String(body.placement_quantity??"1");return /^\d+$/.test(raw)&&Number(raw)>=1&&Number(raw)<=100?Number(raw):null;}
// Only explicitly batched inventory groups, and only while all displayed terms match.
// The available rows are already filtered to the current organization, location and date.
function publicGroups(rows){
 if(!enabled)return rows;
 const groups=new Map(),result=[];
 for(const row of rows){
  if(!row.inventory_batch_key){result.push(row);continue;}
  const key=JSON.stringify([row.inventory_batch_key,row.inventory_variant]);
  let group=groups.get(key);
  if(!group){group={...row,available_quantity:0};groups.set(key,group);result.push(group);}
  group.available_quantity++;
 }
 return result;
}
const publicColumns=`oo.inventory_batch_key,
  md5(jsonb_build_array(oo.space_id,oo.program_id,oo.title,oo.description,oo.category,oo.price,oo.annual_price,oo.pricing_unit,oo.suggested_term_length,oo.suggested_term_unit,oo.advertising_type,oo.qr_cta,oo.stock_artwork_key,md5(oo.photo_data),oo.opportunity_group,oo.placement,oo.available_from,oo.available_until,oo.qr_id)::text) AS inventory_variant,`;
function availability(row){return row.available_quantity?row.available_quantity+" "+(row.available_quantity===1?"placement":"placements")+" available":"";}
async function mayEdit(req,q,org,space){
 if(!enabled)return true;
 try {const a=await require("./workflow/access").access(req,q,org);return a.canEdit&&a.allowedLocationIds.includes(Number(space));} catch(error){if(error.status===403||error.status===400)return false;throw error;}
}
module.exports={enabled,term,termForm,quantityForm,quantity,publicGroups,publicColumns,availability,mayEdit};
