'use strict';
// Enterprise selling and inventory performance, distinct from advertiser outcomes.
const {h,url,page}=require('../workflow/view');
const {money,day}=require('../workflow/data');
const {estimate}=require('../workflow/campaign-pricing');
const MS=86400000,UNKNOWN='__unclassified__';
const lower=v=>String(v??'').trim().toLowerCase();
const number=v=>Number(v||0).toLocaleString('en-US');
const cents=v=>{const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v??0));if(!m)return 0n;const f=(m[3]||'').padEnd(3,'0'),n=BigInt(m[2])*100n+BigInt(f.slice(0,2))+(f[2]>='5'?1n:0n);return m[1]?-n:n;};
const unique=a=>[...new Set(a.filter(x=>x!==null&&x!==undefined&&x!==''))];
const inPeriod=(v,from,to)=>Boolean(v)&&day(v)>=from&&day(v)<=to;
const age=(date,today)=>date?Math.max(0,Math.round((Date.parse(today)-Date.parse(date))/MS)):null;
const listedSince=o=>[day(o.created_at),day(o.available_from)].filter(Boolean).sort().at(-1)||'';
const typeOf=o=>lower(o?.advertising_type)||UNKNOWN;
const priceLabel=o=>o.price==null?'Rate not recorded':money(cents(o.price))+' '+(o.pricing_unit||'');
const available=(o,today)=>o.is_active!==false&&lower(o.status)==='available'&&(!o.available_from||day(o.available_from)<=today)&&(!o.available_until||day(o.available_until)>=today);
const overdue=(due,today)=>Boolean(due)&&day(due)<today;
const byKeys=(rows,key)=>{const map=new Map();for(const row of rows){const k=key(row);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}return map;};
const sum=(rows,key)=>rows.reduce((a,r)=>a+r[key],0n);
const revenueSort=(a,b)=>a.contractValue===b.contractValue?b.scans-a.scans:a.contractValue>b.contractValue?-1:1;
function build(input,p,filters={}){
 const {model,qrs,contracts,facts,crm,activities=[],taskRows=[],audit=[]}=input;
 const repFilter=filters.rep_id||'',typeFilter=filters.placement_type||'';
 const roots=new Map(model.roots.map(r=>[r.key,r])),repById=new Map(model.reps.map(r=>[r.id,r]));
 const repByUser=byKeys(model.reps.filter(r=>r.user_id),r=>r.user_id);
 const userRep=u=>repByUser.get(u)?.length===1?repByUser.get(u)[0].id:null;
 const rootFor=(kind,id)=>{const e=model.entities.get(kind+':'+id);return e?roots.get(e.root):null;};
 const opRows=[...model.entities.values()].filter(e=>e.kind==='opportunity');
 const opById=new Map(opRows.map(o=>[o.id,o]));
 const qrById=new Map(qrs.map(q=>[q.id,q]));
 const qrOpps=byKeys(opRows.filter(o=>o.qr_id&&qrById.get(o.qr_id)?.location_id===o.space_id),o=>o.qr_id);
 const contractById=new Map(contracts.map(c=>[c.id,c]));
 function contractOp(c){
  const direct=opById.get(c.opportunity_id);if(direct?.space_id===c.location_id)return direct;
  if(c.opportunity_id)return null; // don't substitute a different explicit record
  const candidates=qrOpps.get(c.qr_id)||[];return candidates.length===1&&candidates[0].space_id===c.location_id?candidates[0]:null;
 }
 const selection=(type,rep)=> (!typeFilter||type===typeFilter)&&(!repFilter||(repFilter==='unassigned'?!rep:String(rep)===repFilter));
 const inventory=opRows.map(o=>{const root=rootFor('opportunity',o.id),rep=root?.rep_id||null;return {...o,root,rep,type:typeOf(o),location:o.location_name||'Location',listedSince:listedSince(o),age:age(listedSince(o),p.today)};}).filter(o=>selection(o.type,o.rep));
 const invById=new Map(inventory.map(o=>[o.id,o]));
 const placementRows=new Map(inventory.map(o=>['op:'+o.id,{key:'op:'+o.id,op:o,id:o.id,qrId:o.qr_id||null,qrIds:new Set(o.qr_id?[o.qr_id]:[]),label:o.title,location:o.location,rep:o.rep,root:o.root,type:o.type,contractValue:0n,activatedValue:0n,priorActivatedValue:0n,scans:0,priorScans:0,clicks:0,days:0,contractCount:0}]));
 const rowFor=(op,qr,rep,unlinked='Unlinked contract')=>{
  if(op)return placementRows.get('op:'+op.id)||null;
  const key=qr?'qr:'+qr.id:'unlinked:'+String(rep||0);
  if(!placementRows.has(key))placementRows.set(key,{key,op:null,id:null,qrId:qr?.id||null,qrIds:new Set(qr?[qr.id]:[]),label:qr?(qr.name||'Unnamed QR')+' (unlinked inventory)':unlinked,location:qr?.location_name||'Unlinked inventory',rep,root:null,type:UNKNOWN,contractValue:0n,activatedValue:0n,priorActivatedValue:0n,scans:0,priorScans:0,clicks:0,days:0,contractCount:0});
  return placementRows.get(key);
 };
 const activeOps=new Set(),activeContracts=[],currentActivated=[],priorActivated=[];
 const contractOpMap=new Map(contracts.map(c=>[c.id,contractOp(c)]));
 for(const c of contracts){
  const op=contractOpMap.get(c.id),rep=(op?rootFor('opportunity',op.id):rootFor('contract',c.id))?.rep_id||null;
  if(lower(c.status)==='active'&&op)activeOps.add(op.id);
  if(!selection(typeOf(op),rep))continue;
  const candidate=qrById.get(c.qr_id),qr=candidate?.location_id===c.location_id?candidate:null,row=rowFor(op,qr,rep);if(!row)continue;if(qr){row.qrIds.add(qr.id);row.qrId=row.qrIds.size===1?[...row.qrIds][0]:null;}
  if(lower(c.status)==='active'){row.contractValue+=cents(c.total_contract_value);row.contractCount++;activeContracts.push({...c,rep,op,amount:cents(c.total_contract_value)});}
  // Activation timestamp is the recorded sales event, not an inferred sale date.
  if(c.activated_at&&inPeriod(c.activated_at,p.from,p.to)){row.activatedValue+=cents(c.total_contract_value);currentActivated.push({...c,rep,op,amount:cents(c.total_contract_value)});}
  if(c.activated_at&&inPeriod(c.activated_at,p.previousFrom,p.previousTo)){row.priorActivatedValue+=cents(c.total_contract_value);priorActivated.push({...c,rep,op,amount:cents(c.total_contract_value)});}
 }
 // Sales-side placement mapping: QR activity is attributed only to an
 // unambiguous scoped inventory ID. Never join or group by a display name.
 for(const f of facts){
  if(!f.qrId)continue;
  const qr=qrById.get(f.qrId);if(!qr)continue;
  const ops=unique((f.contractIds||[]).map(cid=>contractOpMap.get(cid)?.id));
  const direct=qrOpps.get(f.qrId)||[];
  const op=ops.length===1?opById.get(ops[0]):(!ops.length&&direct.length===1?direct[0]:null);
  const rep=op?rootFor('opportunity',op.id)?.rep_id||null:f.repId||null;
  if(!selection(typeOf(op),rep))continue;
  const row=rowFor(op,qr,rep);if(!row)continue;row.qrIds.add(qr.id);row.qrId=row.qrIds.size===1?[...row.qrIds][0]:null;
  if(f.date>=p.from&&f.date<=p.to){row.scans+=f.scans;row.clicks+=f.clicks;row.days+=f.days;}
  else if(f.date>=p.previousFrom&&f.date<=p.previousTo)row.priorScans+=f.scans;
 }
 const placements=[...placementRows.values()];
 const unsold=inventory.filter(o=>available(o,p.today)&&!activeOps.has(o.id)).sort((a,b)=>(b.age??-1)-(a.age??-1)||a.id-b.id);
 const conflicts=inventory.filter(o=>available(o,p.today)&&activeOps.has(o.id));
 const sold=inventory.filter(o=>o.is_active!==false&&(activeOps.has(o.id)||['sold','booked','active','approved'].includes(lower(o.status))));
 const pending=[...model.entities.values()].filter(e=>e.kind==='request'&&lower(e.status)==='pending').map(r=>{
  const op=opById.get(r.opportunity_id),root=rootFor('request',r.id),rep=root?.rep_id||null,submitted=day(r.submitted_at)||day(r.created_at);
  return {...r,op,root,rep,type:typeOf(op),submitted,age:age(submitted,p.today)};
 }).filter(r=>selection(r.type,r.rep)).sort((a,b)=>(b.age??-1)-(a.age??-1)||a.id-b.id);
 const possible=unsold.map(o=>estimate(o.price,o.pricing_unit,o.suggested_term_length,o.suggested_term_unit));
 const potential=possible.reduce((a,n)=>a+(n===null?0n:cents(n)),0n);
 const repSummary=new Map();
 const getRep=id=>{const key=id||0;if(!repSummary.has(key))repSummary.set(key,{id:key,name:repById.get(key)?.name||'Unassigned / not mapped',assigned:0,available:0,contractValue:0n,activatedValue:0n,requests:0,open:0,overdue:0,updates:0,crmActions:0,simulated:0,completed:0,crmOpen:0,crmOverdue:0,lastRecorded:'',activityTypes:new Map()});return repSummary.get(key);};
 for(const o of inventory)if(o.is_active!==false)getRep(o.rep).assigned++;
 for(const o of unsold)getRep(o.rep).available++;
 for(const c of activeContracts)getRep(c.rep).contractValue+=c.amount;
 for(const c of currentActivated)getRep(c.rep).activatedValue+=c.amount;
 for(const r of pending)getRep(r.rep).requests++;
 // Each opportunity/request/contract lifecycle has one native responsibility root.
 const visibleRoots=new Map();
 for(const root of model.roots){
  const op=root.entities.find(x=>x.kind==='opportunity'),rep=root.rep_id||null;
  if(selection(typeOf(op),rep))visibleRoots.set(root.key,root);
 }
 for(const root of visibleRoots.values())if(root.next_action&&lower(root.follow_up_status)!=='complete'){const rep=getRep(root.rep_id);rep.open++;if(overdue(root.due_date,p.today))rep.overdue++;}
 for(const a of audit){const root=roots.get(a.root_kind+':'+a.root_id);if(!root)continue;const op=root.entities.find(x=>x.kind==='opportunity');if(selection(typeOf(op),a.rep_id)&&inPeriod(a.changed_at,p.from,p.to)){const rep=getRep(a.rep_id);rep.updates++;rep.lastRecorded=[rep.lastRecorded,day(a.changed_at)].sort().at(-1);}}
 if(crm){
  for(const a of activities){
   const op=opById.get(a.organization_opportunity_id)||(a.contract_id?contractOpMap.get(a.contract_id):null),rep=userRep(a.user_id);
   if(!selection(typeOf(op),rep))continue;
   const row=getRep(rep),kind=String(a.activity_type||'Recorded action').slice(0,120);
   if(lower(kind).startsWith('simulated sponsor '))row.simulated++;
   else row.crmActions++;
   row.activityTypes.set(kind,(row.activityTypes.get(kind)||0)+1);
   row.lastRecorded=[row.lastRecorded,day(a.created_at)].sort().at(-1);
  }
  for(const t of taskRows){
   const op=opById.get(t.organization_opportunity_id),rep=userRep(t.assigned_user_id);
   if(!selection(typeOf(op),rep))continue;
   const row=getRep(rep);
   if(lower(t.status)==='open'){row.crmOpen++;if(overdue(t.due_date,p.today))row.crmOverdue++;}
   if(lower(t.status)==='complete'&&inPeriod(t.completed_at,p.from,p.to)){row.completed++;row.lastRecorded=[row.lastRecorded,day(t.completed_at)].sort().at(-1);}
  }
 }
 const repRows=[...repSummary.values()].sort((a,b)=>b.overdue-a.overdue||b.assigned-a.assigned||a.name.localeCompare(b.name));
 const renewalList=activeContracts.filter(c=>day(c.renewal_date||c.end_date)>=p.today&&day(c.renewal_date||c.end_date)<=new Date(Date.parse(p.today)+90*MS).toISOString().slice(0,10)).map(c=>({...c,due:day(c.renewal_date||c.end_date),placement:placementRows.get('op:'+c.op?.id)})).sort((a,b)=>a.due.localeCompare(b.due));
 const noScans=placements.filter(r=>r.days>=7&&r.scans===0&&r.op&&r.contractCount>0).sort((a,b)=>b.days-a.days);
 return {unlinkedContractValue:placements.filter(r=>!r.op).reduce((a,r)=>a+r.contractValue,0n),unlinkedQRScans:placements.filter(r=>!r.op).reduce((a,r)=>a+r.scans,0),inventory,unsold,sold,conflicts,pending,placements,topRevenue:placements.filter(r=>r.contractValue>0n&&(r.op||r.qrId)).sort(revenueSort),topScans:placements.filter(r=>r.scans>0).sort((a,b)=>b.scans-a.scans||revenueSort(a,b)),noScans,activeContracts,currentActivated,priorActivated,contractValue:sum(activeContracts,'amount'),activatedValue:sum(currentActivated,'amount'),priorActivatedValue:sum(priorActivated,'amount'),scans:placements.reduce((n,r)=>n+r.scans,0),priorScans:placements.reduce((n,r)=>n+r.priorScans,0),potential,knownPotential:possible.filter(v=>v!==null).length,repRows,renewalList,crm,repOptions:[...new Map([...model.roots.filter(r=>r.rep_id).map(r=>[r.rep_id,r.rep_name]),...repRows.filter(x=>x.id).map(x=>[x.id,x.name])]).entries()].sort((a,b)=>a[1].localeCompare(b[1]))};
}
async function load(q,s,d,input,model,query){
 const p=d.p;
 const settings=(await q('SELECT crm_enabled FROM organization_workflow_settings WHERE organization_id=$1',[s.organizationId])).rows[0];
 const crm=settings?.crm_enabled!==false;
 const audit=(await q("SELECT root_kind,root_id,rep_id,changed_at FROM organization_responsibility_audit WHERE organization_id=$1 AND dataset='live' AND changed_at >= $2::date AND changed_at < $3::date + INTERVAL '1 day'",[s.organizationId,p.from,p.to])).rows;
 let activities=[],taskRows=[];
 if(crm){
  const scopedOps=(await q(`SELECT o.id FROM advertiser_sales_opportunities o WHERE o.organization_id=$1
   AND EXISTS(SELECT 1 FROM advertiser_sales_opportunity_locations l WHERE l.sales_opportunity_id=o.id AND l.location_id=ANY($2::int[]))
   AND NOT EXISTS(SELECT 1 FROM advertiser_sales_opportunity_locations l WHERE l.sales_opportunity_id=o.id AND NOT(l.location_id=ANY($2::int[])))
   AND NOT EXISTS(SELECT 1 FROM organization_campaign_plans p JOIN organization_campaign_placement_options x ON x.plan_id=p.id WHERE p.organization_id=o.organization_id AND p.sales_opportunity_id=o.id AND NOT(x.location_id=ANY($2::int[])))`,[s.organizationId,s.locationIds])).rows.map(x=>x.id);
  const contractIds=input.contracts.map(c=>c.id);
  activities=(await q(`SELECT a.id,a.activity_type,a.user_id,a.contract_id,a.created_at,o.organization_opportunity_id FROM contract_activity a
    LEFT JOIN advertiser_sales_opportunities o ON o.id=a.sales_opportunity_id AND o.organization_id=a.organization_id
    WHERE a.organization_id=$1 AND a.created_at >= $2::date AND a.created_at < $3::date + INTERVAL '1 day'
    AND ((a.sales_opportunity_id=ANY($4::int[])) OR (a.sales_opportunity_id IS NULL AND a.contract_id=ANY($5::int[])))`,[s.organizationId,p.from,p.to,scopedOps,contractIds])).rows;
  taskRows=(await q(`SELECT t.id,t.status,t.due_date,t.completed_at,t.assigned_user_id,o.organization_opportunity_id FROM advertiser_relationship_tasks t
   JOIN advertiser_sales_opportunities o ON o.id=t.sales_opportunity_id AND o.organization_id=t.organization_id AND o.advertiser_id=t.advertiser_id
   WHERE t.organization_id=$1 AND t.sales_opportunity_id=ANY($2::int[])`,[s.organizationId,scopedOps])).rows;
 }
 const rep_id=String(query.rep_id||'');if(rep_id&&!/^(unassigned|\d{1,10})$/.test(rep_id))throw require('../workflow/access').fail('Choose a valid sales rep filter.',400);
 const filters={placement_type:d.filters.placement_type,rep_id};
 return {filters,result:build({model,qrs:input.qrs,contracts:input.contracts,facts:d.result.facts,crm,activities,taskRows,audit},p,filters)};
}
function render(s,d){
 const {p,sales}=d,{filters,result:r}=sales;
 const query={from:p.from,to:p.to,...(d.includeTest?{include_test:'1'}:{}),...(filters.placement_type?{placement_type:filters.placement_type}:{}),...(filters.rep_id?{rep_id:filters.rep_id}:{})};
 const evidence=(path,extra={})=>url(s,path,{from:p.from,to:p.to,...extra});
 const currentLink=(extra={})=>url(s,'/org-performance',{...query,...extra});
 const moneyText=n=>money(n);
 const repName=id=>r.repRows.find(x=>x.id===(id||0))?.name||r.repOptions.find(x=>x[0]===id)?.[1]||'Unassigned / not mapped';
 const link=(href,label)=>`<a class="si-link" href="${h(href)}">${h(label)} →</a>`;
 const rootHref=root=>root?evidence('/org-responsibility',{kind:root.kind,id:root.id}):evidence('/org-marketplace');
 const placementHref=row=>row.root?rootHref(row.root):row.qrId?evidence('/org-placement-report',{placement_id:row.qrId}):evidence('/org-contracts');
 const repHref=id=>evidence('/org-sales-reps',{rep_id:id||'unassigned'});
 const option=(name,items,selected)=>`<select name="${name}"><option value="">All</option>${items.map(([id,label])=>`<option value="${h(id)}"${String(id)===selected?' selected':''}>${h(label)}</option>`).join('')}${selected&&!items.some(([id])=>String(id)===selected)?'<option selected value="'+h(selected)+'">Previous selection — unavailable</option>':''}</select>`;
 const metrics=(label,value,detail)=>`<article class="si-metric"><span>${h(label)}</span><strong>${h(value)}</strong><p>${h(detail)}</p></article>`;
 const delta=(a,b,format)=>b===0||b===0n?'No prior recorded value':(a>b?'+':a<b?'−':'')+format(a>b?a-b:b-a)+' vs prior period';
 const controls=`<form class="wf-panel si-filters" method="get" action="/org-performance"><input type="hidden" name="organization_id" value="${s.organizationId}"><label>From<input type="date" name="from" value="${p.from}"></label><label>To<input type="date" name="to" value="${p.to}"></label><label>Location<select name="location_id"><option value="">All permitted locations</option>${s.locations.map(l=>`<option value="${l.id}"${l.id===s.selectedLocationId?' selected':''}>${h(l.name)}</option>`).join('')}</select></label><label>Placement type${option('placement_type',d.result.options.types,filters.placement_type)}</label><label>Sales rep${option('rep_id',[...r.repOptions,['unassigned','Unassigned / not mapped']],filters.rep_id)}</label><label class="si-check"><input type="checkbox" name="include_test" value="1" ${d.includeTest?'checked':''}> Include test scan activity</label><button>Apply filters</button>${link(evidence('/org-performance'),'Reset filters')}</form>`;
 const dashboard=`<div class="si-grid">${metrics('Contracted advertising revenue',moneyText(r.contractValue),r.activeContracts.length+' active contracts · full-term contractual value, not cash collected')}${metrics('Newly activated contract value',moneyText(r.activatedValue),r.currentActivated.length+' recorded activations · '+delta(r.activatedValue,r.priorActivatedValue,moneyText))}${metrics('Available placements',number(r.unsold.length),number(r.sold.length)+' recorded booked/sold placements')}${metrics('Pending requests',number(r.pending.length),'Current sponsorship requests awaiting review')}${metrics('QR scans',number(r.scans),delta(r.scans,r.priorScans,number)+' · recorded events, not unique visitors')}${metrics('Listed inventory potential',moneyText(r.potential),r.knownPotential+' of '+r.unsold.length+' available records with computable quoted terms; not revenue')}</div>`;
 const action=(title,summary,next,href,cta)=>`<article class="si-action"><h3>${h(title)}</h3><p>${h(summary)}</p><p><b>Next:</b> ${h(next)}</p>${link(href,cta)}</article>`;
 const oldest=r.unsold[0],top=r.topRevenue[0],highScan=r.topScans[0],backlog=r.repRows.filter(x=>x.overdue||x.crmOverdue);
 const actions=[];
 if(oldest)actions.push(action('Sell the longest-listed placement',oldest.title+' · '+oldest.location+(oldest.age==null?' · listing date unavailable':' · '+oldest.age+' days since recorded listing'),'Review the listed rate, artwork and available sponsors. Confirm the placement is still available.',rootHref(oldest.root),'Review placement'));
 if(backlog.length)actions.push(action('Follow up on overdue sales work',backlog.reduce((n,x)=>n+x.overdue,0)+' overdue placement actions'+(r.crm?' · '+backlog.reduce((n,x)=>n+x.crmOverdue,0)+' overdue CRM tasks':''),'Review ownership and prioritize the next conversation.', '#sales-rep-insights','Review rep activity'));
 if(r.pending.length)actions.push(action('Respond to sponsorship requests',r.pending.length+' pending requests, oldest '+(r.pending[0].age==null?'date unknown':r.pending[0].age+' days'),'Review the request and confirm the next step before approving.',evidence('/org-advertising-request/'+r.pending[0].id),'Review oldest request'));
 if(r.renewalList.length)actions.push(action('Prepare upcoming renewals',r.renewalList.length+' active contracts due within 90 days.','Compare current contract terms, listed rates and measured placement scans before proposing renewal.', '#renewals','Review renewals'));
 if(top)actions.push(action('Learn from your highest-value placement',top.label+' · '+moneyText(top.contractValue)+' in current active contract value.','Review comparable inventory, pricing and audience exposure; consider offering similar placements.',placementHref(top),'Review placement'));
 if(r.noScans.length)actions.push(action('Check QR performance',r.noScans.length+' contracted placements have 7+ assigned placement-days without a recorded scan.','Verify the QR and physical placement before evaluating engagement.', '#tracking-checks','Review placements'));
 if(!actions.length)actions.push(action('Build your advertising inventory','No current sales or measurement signals in this selection.','Review inventory and assign the next action to a sales rep.',evidence('/org-marketplace'),'Review inventory'));
 const rank=(label,rows)=>`<section class="si-panel"><h3>${h(label)}</h3><div class="si-ranked">${rows.slice(0,10).map((row,i)=>`<article class="si-ranking"><span class="si-pos">${i+1}</span><div class="si-name"><a href="${h(placementHref(row))}">${h(row.label)}</a><small>${h(row.location)} · ${h(repName(row.rep))}${row.id?' · #'+row.id:''}</small>${row.qrId?link(evidence('/org-placement-report',{placement_id:row.qrId}),'QR evidence'):row.qrIds.size>1?link(evidence('/org-placement-report'),row.qrIds.size+' linked QRs — open placement report'):''}</div><div class="si-figures"><strong>${h(moneyText(row.contractValue))}</strong><small>Contracted</small><strong>${number(row.scans)}</strong><small>Scans this period</small>${row.activatedValue>0n?'<small>'+h(moneyText(row.activatedValue))+' activated this period</small>':''}</div></article>`).join('')||'<p>No positive recorded results in this selection.</p>'}</div></section>`;
 const table=(heads,rows)=>`<div class="si-scroll"><table class="si-table"><thead><tr>${heads.map(head=>'<th>'+h(head)+'</th>').join('')}</tr></thead><tbody>${rows.join('')||'<tr><td colspan="'+heads.length+'">No matching records.</td></tr>'}</tbody></table></div>`;
 const ageLabel=n=>n==null?'Unknown':number(n)+' days';
 const openTable=table(['Placement','Listed since','Age','Listed rate','Assigned rep','Next action'],r.unsold.slice(0,20).map(o=>`<tr><th><a href="${h(rootHref(o.root))}">${h(o.title)}</a><small>${h(o.location)} · #${o.id}</small></th><td>${h(o.listedSince||'Not recorded')}</td><td><strong>${ageLabel(o.age)}</strong></td><td>${h(priceLabel(o))}<small>${h(o.suggested_term_length&&o.suggested_term_unit?o.suggested_term_length+' '+o.suggested_term_unit:'Term not recorded')}</small></td><td>${h(repName(o.rep))}</td><td>${h(o.root?.next_action||'Set next action')}${o.root?.due_date?'<small>Due '+h(day(o.root.due_date))+'</small>':''}</td></tr>`));
 const requests=table(['Requested placement','Sponsor','Age','Assigned rep','Status'],r.pending.slice(0,15).map(x=>`<tr><th><a href="${h(evidence('/org-advertising-request/'+x.id))}">${h(x.opportunity_name||x.op?.title||'Placement request')}</a></th><td>${h(x.business_name||'Not recorded')}</td><td>${ageLabel(x.age)}</td><td>${h(repName(x.rep))}</td><td>${h(x.status)}</td></tr>`));
 const reps=table(['Sales rep','Active inventory assigned','Available placements','Active contract value','Activated value in period','Pending requests','Open placement actions / overdue','Recorded responsibility updates','Last recorded work'],r.repRows.map(x=>`<tr><th><a href="${h(repHref(x.id))}">${h(x.name)}</a></th><td>${number(x.assigned)}</td><td>${number(x.available)}</td><td>${h(moneyText(x.contractValue))}</td><td>${h(moneyText(x.activatedValue))}</td><td>${number(x.requests)}</td><td>${number(x.open)} / <strong class="${x.overdue?'si-overdue':''}">${number(x.overdue)}</strong></td><td>${number(x.updates)}</td><td>${h(x.lastRecorded||'None recorded')}</td></tr>`));
 const crm=r.crm?`<h3>Recorded CRM activity</h3><p class="si-muted">Activity counts reflect logged actions by the rep's mapped user account, not unrecorded calls or meetings. Simulated delivery is shown separately. Completed tasks are credited to their assigned rep. Multi-location CRM activity is shown only when all linked locations are in the selected scope.</p>${table(['Sales rep','Logged CRM / contract actions','Simulated outreach actions','Completed CRM tasks','Open CRM tasks / overdue'],r.repRows.map(x=>`<tr><th><a href="${h(repHref(x.id))}">${h(x.name)}</a></th><td>${number(x.crmActions)}</td><td>${number(x.simulated)}</td><td>${number(x.completed)}</td><td>${number(x.crmOpen)} / <strong class="${x.crmOverdue?'si-overdue':''}">${number(x.crmOverdue)}</strong></td></tr>`))}<details class="wf-panel"><summary>Activity breakdown by sales rep</summary>${r.repRows.filter(x=>x.activityTypes.size>0).map(x=>`<p><b>${h(x.name)}</b> — ${[...x.activityTypes.entries()].sort((a,b)=>b[1]-a[1]).map(([kind,n])=>h(kind)+': '+number(n)).join(' · ')}</p>`).join('')||'<p>No CRM actions were logged in the selected dates.</p>'}</details>`:'<p class="si-notice">CRM is off. Placement responsibilities remain visible; CRM details are retained in the background.</p>';
 const renewals=table(['Placement / contract','Due date','Current contract value','Listed placement rate','Scans this period','Assigned rep'],r.renewalList.slice(0,20).map(c=>`<tr><th><a href="${h(evidence('/org-contract/'+c.id))}">${h(c.op?.title||c.contract_name)}</a><small>${h(c.contract_name)}</small></th><td>${h(c.due)}</td><td>${h(moneyText(c.amount))}</td><td>${h(c.op?priceLabel(c.op):'Not linked')}</td><td>${c.placement?number(c.placement.scans):'Unlinked'}</td><td>${h(repName(c.rep))}</td></tr>`));
 const tracking=table(['Placement','Assigned placement-days','QR scans','Next step'],r.noScans.slice(0,10).map(x=>`<tr><th><a href="${h(placementHref(x))}">${h(x.label)}</a></th><td>${number(x.days)}</td><td>0 recorded</td><td>${link(x.qrId?evidence('/org-placement-report',{placement_id:x.qrId}):placementHref(x),'Check placement')}</td></tr>`));
 const css=`<style>
 .si-intro,.si-muted{color:#526375;line-height:1.5}.si-intro{margin:0 0 14px;font-size:16px;max-width:920px}.si-muted{font-size:14px}.si-tabs{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 20px}.si-tabs a,.si-tabs strong{padding:12px 16px;border:1px solid #cad9d1;border-radius:10px;text-decoration:none;font-weight:bold;background:white}.si-tabs strong{background:#154d3b;color:white;border-color:#154d3b}.si-filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end}.si-filters label{flex:1 1 150px;min-width:135px;margin:0}.si-check{display:flex;align-items:center;gap:8px;flex:0 0 auto!important}.si-check input{width:auto;margin:0}.si-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:13px}.si-grid.si-actions{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.si-metric,.si-action,.si-panel{background:#fff;border:1px solid #dbe5de;border-radius:13px;padding:18px;min-width:0}.si-metric span{display:block;color:#43596b;font-size:15px;font-weight:bold}.si-metric strong{display:block;font-size:29px;color:#173e32;margin:9px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.si-metric p{font-size:14px;color:#59697a;line-height:1.5;margin:4px 0 0}.si-section{margin:30px 0}.si-section h2{font-size:23px;margin:0 0 8px}.si-section h3{font-size:18px;margin:18px 0 10px}.si-section>p{margin:0 0 14px}.si-action{border-top:4px solid #176b59}.si-action h3,.si-panel h3{margin:0 0 12px}.si-action p{line-height:1.45}.si-link{font-weight:bold;display:inline-block;margin-top:6px}.si-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.si-ranked{display:grid}.si-ranking{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid #e3ebe6}.si-ranking:last-child{border-bottom:0}.si-pos{font-weight:bold;border-radius:50%;width:29px;height:29px;display:grid;place-items:center;background:#ebf4ef;color:#165b40;flex-shrink:0}.si-name{flex:1;min-width:0;overflow-wrap:anywhere}.si-name a{font-weight:bold}.si-name small,.si-figures small{display:block;color:#5f6c78;font-size:12px;line-height:1.35}.si-figures{text-align:right;max-width:45%;overflow-wrap:anywhere}.si-figures strong{display:block;margin:4px 0;font-variant-numeric:tabular-nums}.si-scroll{overflow:auto;border:1px solid #dce5df;border-radius:12px;background:white}.si-table{width:100%;border-collapse:collapse;min-width:700px;font-size:14px}.si-table th,.si-table td{padding:12px;vertical-align:top;text-align:left;border-bottom:1px solid #e1e9e3}.si-table thead th{background:#eef5f1;color:#285345;font-size:13px}.si-table th small,.si-table td small{display:block;color:#5c6d78;margin-top:5px;font-size:12px}.si-overdue{color:#a53a2b}.si-notice{background:#fff8e7;padding:14px;border:1px solid #decda6;border-radius:10px}.si-footer{display:flex;flex-wrap:wrap;gap:24px;margin:28px 0}
 @media(max-width:700px){.si-two{grid-template-columns:1fr}.si-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.si-grid.si-actions{grid-template-columns:1fr}.si-metric strong{font-size:23px}.si-filters label{flex:1 1 45%;min-width:120px}.si-ranking{gap:8px}}
 </style>`;
 return page(s,'Performance Insights',css+`<div class="si-tabs"><strong aria-current="page">Placement & Sales Insights</strong><a href="${h(currentLink({view:'advertiser',rep_id:''}))}">Advertiser outcomes (supporting)</a></div><p class="si-intro">Manage the business of selling advertising. See your highest-value placements, inventory waiting for sponsors, sales rep activity, and upcoming renewals — supported by measured QR activity.</p>${process.env.STAGING_QA_PASSWORD?'<p class="si-notice"><b>Private sandbox:</b> synthetic records, not actual advertiser results.</p>':''}${controls}${d.includeTest?'<p class="si-notice">Test campaign scan activity is included. Contract and sales values remain recorded native records.</p>':''}
 <section class="si-section"><h2>Advertising & inventory overview</h2><p class="si-muted">Inventory and active contract values are current snapshots. Activations and scan activity use ${p.from} to ${p.to} and compare ${p.previousFrom} to ${p.previousTo}.</p>${dashboard}</section>
 <section class="si-section"><h2>What should the team do next?</h2><div class="si-grid si-actions">${actions.join('')}</div></section>
 <section class="si-section"><h2>Best placements</h2><p class="si-muted">Ranked separately by active contracted advertising value and recorded scans. A high contract value is not a measure of cash collected, and scans are not measured sales.</p><div class="si-two">${rank('Top advertising revenue placements',r.topRevenue)}${rank('Top placements by scans',r.topScans)}</div>${r.unlinkedContractValue>0n||r.unlinkedQRScans>0?'<p class="si-notice">Unlinked inventory records: '+moneyText(r.unlinkedContractValue)+' contracted value and '+number(r.unlinkedQRScans)+' QR scans. These figures remain in the totals; review the placement links before attributing them to an inventory record.</p>':''}</section>
 <section class="si-section"><h2>Longest outstanding placements</h2><p class="si-muted">Currently available inventory without a linked active contract, oldest recorded listing first. Listing age does not prove a placement has been continuously unsold. Showing up to 20.</p>${openTable}${r.conflicts.length?'<p class="si-notice">'+r.conflicts.length+' inventory records are marked Available but have an active linked contract. Review them before offering them again.</p>':''}${link(evidence('/org-marketplace'),'View all advertising inventory')}</section>
 <section class="si-section" id="sales-rep-insights"><h2>Sales rep activity & results</h2><p class="si-muted">Assigned placement inventory, recorded contract value and pending work reflect current responsibility. Responsibility updates count changes logged on records assigned to the rep at that time; they do not imply the rep personally performed each change.</p>${reps}${crm}${link(evidence('/org-sales-reps'),'Open detailed Sales Rep Report')}</section>
 <section class="si-section"><h2>Outstanding sponsorship requests</h2><p class="si-muted">Oldest pending request first, based on recorded submission or creation date.</p>${requests}${link(evidence('/org-advertising-requests'),'Open all advertising requests')}</section>
 <section class="si-section" id="renewals"><h2>Upcoming renewals</h2><p class="si-muted">Active contracts due within 90 days of today. Review the existing terms, listed rate and recorded scans for each placement. No pricing changes are applied automatically.</p>${renewals}${link(evidence('/org-renewals'),'Open renewals')}</section>
 <section class="si-section" id="tracking-checks"><h2>Contracted placements needing a tracking check</h2><p class="si-muted">Seven or more recorded assigned placement-days but no scans in this period. Check that QR tracking works before evaluating performance.</p>${tracking}</section>
 <details class="wf-panel"><summary>How are these metrics calculated?</summary><p>Contracts are counted once by ID. Advertising revenue is shown as full-term contracted value for active contracts, not collected payments. New contract value is based only on recorded activation timestamps, and is not net revenue. Listed inventory potential is the sum of computable suggested term values; blank or custom terms remain excluded. QR activity is mapped to a placement only using a stable linked opportunity or a unique QR record; ambiguous QR activity remains separately labeled. Test campaigns are excluded from scan counts unless selected. Current inventory is not reconstructed historically. Recorded work does not include unlogged activity.</p></details>
 <div class="si-footer">${link(evidence('/org-placement-report'),'Detailed placement report')}${link(evidence('/org-revenue-pipeline'),'Revenue pipeline')}${link(evidence('/org-performance',{native:'1'}),'Original detailed report')}</div>`);
}
module.exports={build,load,render};
