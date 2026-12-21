'use strict';
const {h,url}=require('./view');
function badge(provider,id){
  return `<p data-sponsor-fit="${h(provider+':'+id)}">Sponsor fit · Awaiting assessment</p>`;
}
function controller(s,i,selection,csrf){
  const action=url(s,'/org-sponsor-ratings');
  const fields={csrf,inventory_id:i.id,...selection};
  return `<form hidden id="sponsor-rating-request" action="${h(action)}" method="post">${Object.entries(fields).map(([k,v])=>`<input type="hidden" name="${h(k)}" value="${h(v)}">`).join('')}</form>
  <script>(function(){
    const form=document.getElementById('sponsor-rating-request'),known=new Map();
    let busy=false,again=false;
    function display(){
      for(const el of document.querySelectorAll('[data-sponsor-fit]')){
        const result=known.get(el.dataset.sponsorFit);
        if(!result)continue;
        const score=result.rating;
        el.textContent=(Number.isInteger(score)?'★'.repeat(score)+'☆'.repeat(5-score)+' · AI sponsor fit '+score+'/5':'Sponsor fit · Unrated')+' — '+result.reason+(result.placement?' ('+result.placement+')':'');
      }
    }
    async function refresh(){
      if(busy){again=true;return;}
      busy=true;
      try{
        const keys=[...new Set(Array.from(document.querySelectorAll('[data-sponsor-fit]'),el=>el.dataset.sponsorFit))].filter(k=>!known.has(k));
        for(let n=0;n<keys.length;n+=8){
          const batch=keys.slice(n,n+8),body=new URLSearchParams(new FormData(form));
          batch.forEach(k=>body.append('keys',k));
          let results={};
          try{const r=await fetch(form.action,{method:'POST',body});if(r.ok)results=await r.json();}catch{}
          for(const k of batch)known.set(k,results[k]||{rating:null,reason:'Rating unavailable. Reopen this page to retry.'});
          display();
        }
        display();
      }finally{busy=false;if(again){again=false;refresh();}}
    }
    document.addEventListener('vivid-queue-updated',refresh);refresh();
  })()</script>`;
}
module.exports={badge,controller};
