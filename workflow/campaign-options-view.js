'use strict';
const {h}=require('./view'),{money}=require('./data'),store=require('./campaign-store'),copy=require('./campaign-copy');
const price=p=>p==null?'Contact for pricing':money(p);
const safeJson=value=>JSON.stringify(value).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026');
function extraOptions(d,i,p){
 const selected=p.placement_options||[];
 const choices=store.alternativeInventory(d,i,selected);
 const option=(pos)=>{const old=selected.find(x=>x.position===pos),active=choices.find(x=>x.id===old?.inventory_id);
  return `<label>Placement ${pos} (optional)<select name="additional_placement_${pos}" ><option value="">No additional placement</option>${choices.map(x=>`<option value="${store.optionKey(x)}" ${x.id===old?.inventory_id?'selected':''}>${h(x.title)} · ${h(x.location_name)} · ${h(price(x.price))} ${h(x.pricing_unit||'')}</option>`).join('')}${old&&!active?`<option value="${old.inventory_id}:unavailable" selected>Previously selected option unavailable — remove or replace</option>`:''}</select></label>`;
 };
 return `<section class="wf-panel"><h2>Choose up to 3 sponsorship opportunities</h2>${p.options_auto_filled?`<p role="status" class="wf-notice" data-auto-notice><strong>${1+selected.length} ${p.options_selected_in_inventory?'opportunities selected in inventory':'available opportunities automatically selected'}.</strong> Your email includes all of them. Review and save, or change or remove any alternatives below.</p>`:''}<p><strong>Placement 1:</strong> ${h(i.title)} · ${h(i.location_name)}</p><div class="wf-grid">${option(2)}${option(3)}</div>${p.suggested_options?.length?`<div class="wf-toolbar"><button type="button" class="secondary" data-suggest-options>Reset to suggested opportunities</button></div>`:''}<p class="wf-muted">Offer individual alternatives in one email, each with its own terms and Marketplace link. The CRM forecast uses the primary placement until the sponsor chooses. Your introduction and closing are preserved when the placement section updates.</p>${!d.marketplace?'<p class="wf-notice">Marketplace links are unavailable until the organization’s Marketplace and public URL are configured.</p>':''}</section>`;
}
function prepare(s,d,i,a,p){
 if(d.marketplace&&p.email_body&&!/^SPONSORSHIP OPTIONS\r?$/m.test(p.email_body)){
  const opts=(p.placement_options||[]).map(x=>d.inventory.find(i=>i.id===x.inventory_id)).filter(Boolean);
  const items=[copy.placement(i,d.marketplace,p),...opts.map(x=>copy.placement(x,d.marketplace))];
  const oldPrice=p.quoted_price==null||p.quoted_price===''?'Pricing to be confirmed':money(p.quoted_price)+(p.pricing_unit?' '+p.pricing_unit:'');
  const oldTerm=p.term_length&&p.term_unit?p.term_length+' '+p.term_unit:'Term to be confirmed';
  const oldBody='Hello '+(a.contact_name||a.name)+',\n\nWe would like to invite '+a.name+' to consider '+i.title+' at '+s.organizationName+'.\n\nPlacement: '+i.title+'\nLocation: '+i.location_name+'\nPrice: '+oldPrice+'\nTerm: '+oldTerm+'\n\nPlease reply if you would like to discuss this opportunity.\n\nThank you,\n'+s.organizationName;
  p={...p,email_body:p.email_body===oldBody?copy.draft(s,a,items,d.marketplace).email_body:copy.merge(p.email_body,items,d.marketplace)};
 }
 if(p.options_auto_filled){
  const alternatives=(p.placement_options||[]).map(x=>d.inventory.find(y=>y.id===x.inventory_id)).filter(Boolean);
  const placements=[copy.placement(i,d.marketplace,p),...alternatives.map(x=>copy.placement(x,d.marketplace))];
  const one=copy.draft(s,a,placements.slice(0,1),d.marketplace),all=copy.draft(s,a,placements,d.marketplace);
  const generatedSubject=['Sponsorship opportunity at '+s.organizationName,'Sponsorship opportunity: '+i.title+' at '+s.organizationName].includes(p.email_subject);
  p={...p,email_subject:generatedSubject?all.email_subject:p.email_subject,email_body:p.email_body===one.email_body?all.email_body:copy.merge(p.email_body||'',placements,d.marketplace)};
 }
 return p;
}
function script(s,d,i,p){
 const items=store.alternativeInventory(d,i,p.placement_options||[]).map(x=>({...copy.placement(x,d.marketplace),key:store.optionKey(x)}));
 return `<script>(()=>{const block=${copy.block.toString()},merge=${copy.merge.toString()};const f=document.querySelector('[data-email-editor] form[method=post]');if(!f)return;const names=['quoted_price','pricing_unit','term_length','term_unit'];const primary=${safeJson(copy.placement(i,d.marketplace,p))},items=${safeJson(items)},market=${safeJson(d.marketplace)},org=${safeJson(s.organizationName)},suggested=${safeJson((p.suggested_options||[]).map(x=>{const item=d.inventory.find(y=>y.id===x.inventory_id);return item?store.optionKey(item):'';}))};const selects=[f.elements.additional_placement_2,f.elements.additional_placement_3];
 function refreshEmail(){const chosen=selects.map(x=>items.find(i=>i.key===x?.value)).filter(Boolean);const current={...primary,price:f.elements.quoted_price.value,billing:f.elements.pricing_unit.value,term:f.elements.term_length.value,unit:f.elements.term_unit.value};f.elements.email_body.value=merge(f.elements.email_body.value,[current,...chosen],market);const subject=f.elements.email_subject;if(subject&&['Sponsorship opportunity at '+org,'Sponsorship opportunities at '+org,'Sponsorship opportunity: '+primary.title+' at '+org].includes(subject.value))subject.value=('Sponsorship '+(chosen.length?'opportunities':'opportunity')+' at '+org).slice(0,200);}
 for(const name of names)f.elements[name].addEventListener('input',refreshEmail);
 function choices(){for(const sel of selects){if(!sel)continue;const other=selects.find(x=>x!==sel);for(const option of sel.options)if(option.value&&!option.value.endsWith(':unavailable'))option.disabled=Boolean(other?.value===option.value&&option.value!==sel.value);}}
 function updateSelectionNotice(){const notice=f.querySelector('[data-auto-notice]');if(notice)notice.textContent=(1+selects.filter(sel=>sel?.value&&!sel.value.endsWith(':unavailable')).length)+' opportunities selected. Your email reflects these choices. Review and save when ready.';}
 for(const sel of selects)sel?.addEventListener('change',()=>{choices();refreshEmail();updateSelectionNotice();});
 choices();
 const suggestButton=f.querySelector('[data-suggest-options]');suggestButton?.addEventListener('click',()=>{selects.forEach((sel,index)=>{if(sel)sel.value=suggested[index]||'';});choices();refreshEmail();updateSelectionNotice();});
 })();</script>`;
}
module.exports={prepare,extraOptions,script};
