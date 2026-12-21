'use strict';

const {h,url}=require('./view');
const {readyTarget,radius}=require('./sponsor-queue');
const hidden=(name,value)=>`<input type="hidden" name="${h(name)}" value="${h(value)}">`;

function panel(s,placement,selection,csrf,queue,address) {
  const action=url(s,'/org-sponsor-queue');
  const fields=hidden('csrf',csrf)+hidden('inventory_id',placement.id)+Object.entries(selection).map(([n,v])=>hidden(n,v)).join('');
  const form=(operation,label,providerId='')=>`<form method="post" action="${h(action)}" data-queue-action="${operation}">${fields}
    ${hidden('action',operation)}${providerId?hidden('provider_id',providerId):''}<button type="submit">${h(label)}</button></form>`;
  const count=queue.ready.length;
  const card=entry=>`<article class="wf-card"><h3>${h(entry.facts.name)}</h3>
    <p>${h(entry.facts.business_type)} · ${h(entry.facts.miles)} mi</p><p>${h(entry.facts.address)}</p>
    ${require('./sponsor-fit-view').badge('local-directory',entry.provider_id)}
    ${s.canEdit?form('review','Review business',entry.provider_id)+form('skip','Skip',entry.provider_id):''}</article>`;
  let body=`<h2>Local sponsor queue</h2><p><strong>${count} ready · ${queue.reserve} in reserve</strong></p>
    <p>Within ${radius} miles of ${h(address)}. ${queue.enabled?'Automatic refill is on.':'Automatic refill is paused.'}</p>`;
  if(!queue.checked&&queue.enabled&&s.canEdit)body+='<p role="status">The first refill runs when this page opens. You can also select Check now.</p>';
  if(queue.error)body+='<p role="status">The last directory check could not finish. Your saved businesses are still available.</p>';
  else if(queue.checked&&count<readyTarget&&!queue.reserve)body+='<p>These are all the eligible matches from the last check.</p>';
  if(s.canEdit)body+=`<div class="wf-toolbar">${form(queue.enabled?'pause':'resume',queue.enabled?'Pause automatic refill':'Resume automatic refill')}${form('check','Check now')}</div>`;
  if(count)body+=`<div class="wf-grid">${queue.ready.map(card).join('')}</div>`;
  if(queue.enabled&&s.canEdit)body+=`<form hidden method="post" action="${h(action)}" data-queue-auto>${fields}${hidden('action','auto')}</form>`;
  return `<section class="wf-panel" id="sponsor-queue">${body}</section>`;
}

// Background checks only touch the local discovery queue. Preserve the open
// list and keyboard focus while the page is being used.
const checks=`<script>(function(){
  let busy=false;
  async function check(){
    const panel=document.getElementById('sponsor-queue');
    const form=panel&&panel.querySelector('[data-queue-auto]');
    if(!form||document.hidden||busy||panel.contains(document.activeElement))return;
    busy=true;
    try{
      const response=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body:new URLSearchParams(new FormData(form))});
      if(!response.ok)return;
      const result=await response.json();
      if(panel.contains(document.activeElement)||typeof result.panel!=='string')return;
      const wrapper=document.createElement('template');wrapper.innerHTML=result.panel;
      const next=wrapper.content.firstElementChild;
      if(next?.id!=='sponsor-queue')return;
      if(panel.isEqualNode(next))return;
      panel.replaceWith(next);document.dispatchEvent(new Event('vivid-queue-updated'));
    }catch{}finally{busy=false;}
  }
  check();setInterval(check,300000);document.addEventListener('visibilitychange',check);
})()</script>`;
module.exports={panel,checks};
