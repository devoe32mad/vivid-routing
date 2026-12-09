"use strict";
const enabled = process.env.VIVID_ENTERPRISE_PORTAL === "sandbox-replacement-v1";
const types = {
  fence: "Fence / Banner", ground: "Ground / Floor Decal", print: "Magazine / Print",
  golf: "Golf Course Sign", arena: "Gymnasium / Arena", display: "Digital Display",
  fleet: "Vehicle / Fleet", event: "Event Sponsorship", web: "Website / Digital", other: "Other"
};
const defaultCTA = "Scan Here for New Deals!";
const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const qrApplicable = type => !["web","event","other"].includes(type);
const fs = require("node:fs"), path = require("node:path");
const stock = key => Object.hasOwn(types,key) && key !== "other" ? fs.readFileSync(path.join(__dirname,"assets","sponsorship-stock",key+".png")) : null;
const stockUrl = key => {const b=stock(key); return b ? "data:image/png;base64,"+b.toString("base64") : "";};
function fields(body, file) {
  if (!enabled || body.advertising_type === undefined) return {type:null,cta:null,stockKey:file?"":null,file};
  const type=String(body.advertising_type||"other"), mode=String(body.sponsorship_image_source||"keep");
  const cta=String(body.qr_cta??defaultCTA).trim();
  if(!Object.hasOwn(types,type)||!["keep","stock","upload"].includes(mode)||cta.length>100) return {error:"Choose a valid advertising type, image option and call to action (up to 100 characters)."};
  if(mode==="stock") {
    const b=stock(type);
    if(!b) return {error:"No stock artwork is available for this type. Choose your own photo instead."};
    return {type,cta,stockKey:type,file:{buffer:b,mimetype:"image/png",originalname:"vivid-illustrative-"+type+".png"}};
  }
  if(mode==="upload" && !file) return {error:"Select your sponsorship photo or choose Keep current photo."};
  return {type,cta,stockKey:file?"":null,file};
}
function qrMark() {
  return '<svg aria-label="Non-scannable sample QR" role="img" viewBox="0 0 45 45" width="70" height="70" style="flex:none;background:white;border:4px solid white"><g fill="#172d29"><path d="M2 2h14v14H2zM29 2h14v14H29zM2 29h14v14H2zM20 5h4v8h-4zM20 20h8v4h-8zM31 22h8v5h-8zM21 31h5v10h-5zM32 33h10v8H32z"/></g><g fill="white"><path d="M5 5h8v8H5zM32 5h8v8h-8zM5 32h8v8H5z"/></g><path d="M7 7h4v4H7zM34 7h4v4h-4zM7 34h4v4H7z" fill="#172d29"/><path d="M0 45L45 0" stroke="#d97706" stroke-width="4"/></svg>';
}
function artwork(type,cta) {
  const scene = stockUrl(type);
  return '<div style="margin:14px 0;border:1px solid #cadbd0;border-radius:12px;padding:12px;background:#f4f8f5"><div style="font-size:12px;color:#52645a;font-weight:bold">ILLUSTRATIVE ARTWORK · '+esc(types[type]||"Advertising placement")+'</div><img data-preview-scene alt="Illustrative placement example" '+(scene?'src="'+scene+'"':'hidden')+' style="width:100%;border-radius:8px;margin-top:8px"><div style="display:flex;align-items:center;gap:12px;margin-top:10px;background:#17482f;color:white;padding:14px;border-radius:8px;overflow-wrap:anywhere"><div style="flex:1;min-width:0"><strong>Your business here</strong><div style="margin-top:8px">'+esc(cta||defaultCTA)+'</div></div>'+qrMark()+'</div><small style="display:block;margin-top:8px;color:#52645a">Sample only — actual tracking QR is created during advertiser onboarding.</small></div>';
}
function form(record={}, editing=false) {
  if (!enabled) return "";
  const current=Object.hasOwn(types,record.advertising_type)?record.advertising_type:"other";
  const options=Object.entries(types).map(([key,label])=>'<option value="'+key+'"'+(key===current?' selected':'')+'>'+esc(label)+'</option>').join("");
  const images=Object.keys(types).filter(k=>k!=="other").map(k=>'<img data-stock-type="'+k+'" alt="'+esc(types[k])+' illustrative stock artwork" src="'+stockUrl(k)+'" hidden style="width:100%;max-width:420px;border-radius:10px;margin-top:10px">').join("");
  return '<section id="vivid-artwork-controls" style="grid-column:1/-1;border:1px solid #dbe5dd;border-radius:12px;padding:16px"><label for="advertising_type">Advertising Type</label><select id="advertising_type" name="advertising_type">'+options+'</select><label for="sponsorship_image_source">Sponsorship Image</label><select id="sponsorship_image_source" name="sponsorship_image_source"><option value="keep">'+(editing?'Keep current photo':'No stock image / use upload below')+'</option><option value="stock">Use Vivid illustrative stock artwork</option><option value="upload">Upload my own photo below</option></select>'+images+'<p style="color:#52645a;font-size:13px">Stock artwork is an example, not a photo of the actual placement.</p><div id="vivid-cta-wrap"><label for="qr_cta">QR Code Call to Action</label><input id="qr_cta" name="qr_cta" maxlength="100" value="'+esc(record.qr_cta??defaultCTA)+'"><div id="vivid-preview">'+artwork(current,record.qr_cta)+'</div></div><p style="font-weight:bold;color:#176b3a">Vivid advertiser benefits are automatically included in the listing.</p></section><script>document.addEventListener("DOMContentLoaded",function(){const s=document.getElementById("vivid-artwork-controls"),t=s.querySelector("#advertising_type"),m=s.querySelector("#sponsorship_image_source"),c=s.querySelector("#qr_cta"),p=s.querySelector("#vivid-preview"),u=s.parentElement.querySelector("input[name=sponsorship_photo]");function refresh(){m.options[1].disabled=t.value==="other";if(m.value==="stock"&&m.options[1].disabled)m.value="keep";s.querySelectorAll("[data-stock-type]").forEach(i=>{i.hidden=!(m.value==="stock"&&i.dataset.stockType===t.value)});s.querySelector("#vivid-cta-wrap").hidden=["web","event","other"].includes(t.value);p.querySelector("div:first-child").textContent="ILLUSTRATIVE ARTWORK · "+t.options[t.selectedIndex].text;const scene=p.querySelector("[data-preview-scene]"),stock=s.querySelector("[data-stock-type="+t.value+"]");if(scene){scene.hidden=!stock;if(stock)scene.src=stock.src;};p.querySelector("strong").nextElementSibling.textContent=c.value||'+JSON.stringify(defaultCTA)+';if(u){u.disabled=m.value==="stock";u.required=m.value==="upload";if(m.value==="stock")u.value="";}}t.addEventListener("change",refresh);m.addEventListener("change",refresh);c.addEventListener("input",refresh);refresh();});</script>';
}
function uploadForm(record,editing) {return form(record,editing);}
function benefits(record,experience) {
  if(!enabled||experience==="giving")return "";
  return ((record.stock_artwork_key || (!record.has_photo && stockUrl(record.advertising_type)))?'<p style="color:#52645a;font-size:13px">Illustrative stock artwork — actual placement may differ.</p>':'')+
    (record.advertising_type && qrApplicable(record.advertising_type)?artwork(record.advertising_type,record.qr_cta):"")+
    '<section style="margin:18px 0;padding:16px;border:1px solid #dbe5dd;border-radius:12px;background:#f4f8f5;color:#24382c"><h3 style="margin:0 0 8px;color:#17482f">More Than a Sponsorship</h3><p>Connect physical advertising to measurable digital marketing with the Vivid Advertiser Portal.</p><strong>Basic</strong><ul><li>Dynamic QR code where applicable and scan reporting.</li></ul><strong>Available with Performance</strong><ul><li>Change deals, offers and destinations as often as you like without replacing your physical advertisement.</li><li>Track clicks, engagement and measurable conversions.</li><li>Performance Insights and downloadable reports.</li><li>Create, schedule and manage campaigns; connect supported online marketing channels through Marketing Manager.</li></ul><small>Features depend on your selected plan, placement and connected integrations. No subscription is changed by this listing.</small></section>';
}
function currentStockPhoto(record) {
  // Only explicitly selected stock is refreshed; an uploaded photo remains authoritative.
  return enabled && record.stock_artwork_key ? stock(record.stock_artwork_key) : null;
}
function marketplaceImage(record) {
  if(record.has_photo) return "/org-opportunity/"+Number(record.id)+"/photo";
  if(!enabled) return "";
  return stockUrl(record.stock_artwork_key || record.advertising_type);
}
module.exports={enabled,types,fields,uploadForm,benefits,marketplaceImage,currentStockPhoto};
