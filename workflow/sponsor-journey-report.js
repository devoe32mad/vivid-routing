'use strict';
const {access,fail}=require('./access');
const {h,page,url}=require('./view');
const {money}=require('./data');

const joins=`FROM organization_sponsor_journeys j
 JOIN organization_opportunities p ON p.id=j.placement_id AND p.organization_id=j.organization_id AND p.space_id=j.location_id
 LEFT JOIN organization_advertising_requests r ON r.id=j.request_id AND r.organization_id=j.organization_id AND r.location_id=j.location_id`;
async function timeline(q,s,advertiser){
 if(s.organizationId!==23)return '';
 const args=[s.organizationId,s.locationIds,advertiser];
 const records=(await q(`SELECT j.id,j.pilot,j.opened_at,p.title,r.submitted_at,r.approved_at,r.setup_started_at,r.setup_completed_at
 ${joins} WHERE j.organization_id=$1 AND j.location_id=ANY($2::int[]) AND j.advertiser_id=$3`,args)).rows;
 if(!records.length)return '';
 const events=[];
 function add(time,label,detail){if(time)events.push({time:new Date(time),label,detail});}
 const questions=(await q(`SELECT x.created_at,x.question,p.title FROM organization_sponsor_questions x
 JOIN organization_sponsor_journeys j ON j.id=x.journey_id JOIN organization_opportunities p ON p.id=j.placement_id AND p.organization_id=j.organization_id
 WHERE j.organization_id=$1 AND j.location_id=ANY($2::int[]) AND j.advertiser_id=$3`,args)).rows;
 for(const r of records){
  add(r.opened_at,'Tracked placement link opened',r.title);
  add(r.submitted_at,'Sponsorship requested',r.title);
  add(r.approved_at,'Sponsorship approved',r.title);
  add(r.setup_started_at,'Advertiser setup started',r.title);
  add(r.setup_completed_at,'Advertiser setup completed',r.title);
 }
 for(const x of questions)add(x.created_at,'Question received',x.title+' · '+x.question);
 let follow='';
 if(records.some(r=>r.pilot)){
  const p=(await q('SELECT * FROM organization_sjn_email_pilot WHERE organization_id=$1',[s.organizationId])).rows[0];
  if(p){
   if(p.initial_state==='sent'&&p.follow_up_at)add(new Date(new Date(p.follow_up_at).getTime()-5*86400000),'Initial email accepted by provider','SJN email test');
   add(p.replied_at,'Email reply detected','SJN email test');
   if(p.follow_up_state==='sent')add(p.follow_up_recorded_at,'Follow-up accepted by provider','SJN email test');
   if(p.follow_up_state==='stopped')add(p.follow_up_recorded_at,'Follow-up canceled','SJN email test');
   if(p.follow_up_state)follow='<p>Test follow-up · '+h(p.follow_up_state)+(p.follow_up_state==='pending'&&p.follow_up_at?' · Due '+h(new Date(p.follow_up_at).toISOString()):'')+'</p>';
  }
 }
 events.sort((a,b)=>a.time-b.time);
 return '<section class="wf-panel"><h2>Sponsor activity</h2>'+follow+'<ol>'+events.map(e=>'<li><strong>'+h(e.label)+'</strong> · '+h(e.detail)+' · <time>'+h(e.time.toISOString().slice(0,16).replace('T',' ')+' UTC')+'</time></li>').join('')+'</ol></section>';
}
function mount(app,{q,handle}){
 app.get('/org-sponsor-performance',handle(async(req,res)=>{
  const s=await access(req,q);
  if(s.organizationId!==23)throw fail('Report unavailable for this organization.',404);
  const rows=(await q(`SELECT j.pilot,count(j.opened_at)::int AS clicks,
   COALESCE(sum((SELECT count(*) FROM organization_sponsor_questions x WHERE x.journey_id=j.id)),0)::int AS questions,
   count(r.id)::int AS requests,count(r.approved_at)::int AS approvals,count(r.setup_completed_at)::int AS setups,
   COALESCE(sum(c.total_contract_value),0) AS contracted
   ${joins} LEFT JOIN contracts c ON c.id=r.created_contract_id AND c.organization_id=j.organization_id AND c.location_id=j.location_id
   WHERE j.organization_id=$1 AND j.location_id=ANY($2::int[]) GROUP BY j.pilot`,[s.organizationId,s.locationIds])).rows;
  const body=[false,true].map(pilot=>{
   const r=rows.find(x=>x.pilot===pilot)||{};
   const values=[['Questions received',r.questions],['Sponsorship requests',r.requests],['Approved requests',r.approvals],['Advertiser setups completed',r.setups]];
   if(pilot)values.unshift(['Tracked placement links opened',r.clicks]);else values.push(['Approved contract value',money(r.contracted||0)]);
   return '<section class="wf-panel"><h2>'+ (pilot?'SJN email test':'Marketplace sponsors')+'</h2><dl>'+values.map(([label,value])=>'<dt>'+label+'</dt><dd><strong>'+h(value||0)+'</strong></dd>').join('')+'</dl></section>';
  }).join('');
  res.send(page(s,'Sponsor response performance','<p>All activity recorded since sponsor tracking began, for your selected locations.</p>'+body+'<p><a href="'+h(url(s,'/org-performance'))+'">Back to Performance Insights</a></p>'));
 }));
}
module.exports={timeline,mount};
