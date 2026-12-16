// UI only. All writes remain native CSRF-protected forms; no local demo storage.
(() => {
 'use strict';
 function filterInventory(){const q=(document.getElementById('school-inventory-query')?.value||'').trim().toLowerCase(),category=document.getElementById('school-inventory-category')?.value||'All';let count=0;for(const card of document.querySelectorAll('[data-program]')){card.hidden=!card.dataset.search.includes(q)||(category!=='All'&&card.dataset.category!==category);if(!card.hidden)count++;}const empty=document.getElementById('school-inventory-empty');if(empty)empty.hidden=count>0;}
 for(const id of ['school-inventory-query','school-inventory-category'])document.getElementById(id)?.addEventListener('input',filterInventory);
 if(document.getElementById('school-inventory-query'))filterInventory();
 const placementSelects=[...document.querySelectorAll('[data-inventory-placements] select')];
 function syncPlacements(){
  for(const select of placementSelects){
   const other=placementSelects.find(field=>field!==select);
   for(const option of select.options)option.disabled=Boolean(option.value&&option.value===other?.value&&option.value!==select.value);
  }
 }
 for(const select of placementSelects)select.addEventListener('change',syncPlacements);
 syncPlacements();
 function selectPlanTab(key){if(!['match','outreach','onboarding'].includes(key))return;for(const panel of document.querySelectorAll('[data-plan-panel]'))panel.hidden=panel.dataset.planPanel!==key;for(const button of document.querySelectorAll('.sponsor-plan-steps [data-plan-tab]')){button.classList.toggle('active',button.dataset.planTab===key);if(button.dataset.planTab===key)button.setAttribute('aria-current','step');else button.removeAttribute('aria-current');}history.replaceState(null,'','#'+key);}
 for(const button of document.querySelectorAll('[data-plan-tab]'))button.addEventListener('click',()=>selectPlanTab(button.dataset.planTab));
 if(document.querySelector('[role=alert]'))selectPlanTab('outreach');else if(document.querySelector('[data-plan-panel]'))selectPlanTab(location.hash.slice(1)||'outreach');
 function renderEmailBody(node,value){node.replaceChildren();for(const line of value.split(/(https?:\/\/[^\s<>"']+)/g)){let parsed;try{parsed=new URL(line);}catch{}if(parsed&&['https:','http:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password){const anchor=document.createElement('a');anchor.href=parsed.href;anchor.textContent=line;anchor.target='_blank';anchor.rel='noopener noreferrer';node.append(anchor);}else node.append(document.createTextNode(line));}}
 const toggle=document.querySelector('[data-email-preview]');toggle?.addEventListener('click',()=>{const preview=document.querySelector('[data-email-preview-panel]'),editor=document.querySelector('[data-email-editor]');const show=preview.hidden;if(show){document.querySelector('[data-email-subject]').textContent=editor.querySelector('[name=email_subject]')?.value||'';renderEmailBody(document.querySelector('[data-email-body]'),editor.querySelector('[name=email_body]')?.value||'');}preview.hidden=!show;editor.hidden=show;toggle.textContent=show?'Back to editing':'Preview email';toggle.setAttribute('aria-pressed',String(show));});
})();
