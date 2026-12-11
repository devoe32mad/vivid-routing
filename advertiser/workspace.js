'use strict';
// Private replacement advertiser reports; never writes plans, events, spend or connector settings.
const {h}=require('../workflow/view'),{fail,id}=require('../workflow/access');
const {period}=require('../enterprise/performance-insights'),{enabled}=require('../enterprise/portal');
const {day,money}=require('../workflow/data'),{returnEstimate}=require('../revenue-evidence');
const D=86400000,roles=['customer','advertiser'],norm=v=>String(v??'').trim(),num=v=>Number(v||0),fmt=v=>num(v).toLocaleString('en-US');
const dollars=v=>v===null?'Not available':money(BigInt(Math.round(v*100)));
const safeId=v=>/^\d+$/.test(String(v||''))&&Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const blank=()=>({scans:0,clicks:0,conversions:0,value:0,verified:0,verifiedCount:0});
const add=(a,b)=>{for(const k of Object.keys(a))a[k]+=num(b[k]);return a;};
function actorEligible(req){return !req.session?.orgUser&&!req.session?.ccpsReview&&!req.session?.hfhsReview&&!req.session?.rubberWorldReview&&roles.includes(norm(req.session?.user?.role).toLowerCase());}
async function access(req,q){
 if(!actorEligible(req))throw fail('Sign in with your advertiser account to continue.');
 const session=req.session.user,login=id(session.login_user_id||session.id);
 const actor=(await q("SELECT id,role,advertiser_customer_id FROM users WHERE id=$1 AND COALESCE(account_status,'active')='active'",[login])).rows[0];
 if(!actor||!roles.includes(norm(actor.role).toLowerCase()))throw fail('Your advertiser account is unavailable.');
 const account=Number(actor.advertiser_customer_id||actor.id);
 if(account!==Number(session.id)||!safeId(account))throw fail('Your advertiser account has changed. Sign in again.');
 const primary=(await q("SELECT id,name,role FROM users WHERE id=$1 AND COALESCE(account_status,'active')='active'",[account])).rows[0];
 if(!primary||!roles.includes(norm(primary.role).toLowerCase()))throw fail('Your advertiser account is unavailable.');
 if(req.query?.account!==undefined&&safeId(req.query.account)!==account)throw fail('Account access denied.');
 return {account,login,name:primary.name||'Your account'};
}
async function tableExists(q,name){return !!(await q('SELECT to_regclass($1)::text AS present',[name])).rows[0]?.present;}
async function load(q,s,query,now=new Date()){
 const p=period(query,now),includeTest=query.include_test==='1',account=s.account;
 const requests=(await q(`SELECT ar.id,ar.created_qr_id,ar.created_campaign_id
 FROM organization_advertising_requests ar JOIN users u ON u.id=ar.created_vivid_user_id
 WHERE LOWER(TRIM(ar.status))='approved' AND COALESCE(u.advertiser_customer_id,u.id)=$1`,[account])).rows;
 const qrIds=[...new Set(requests.map(r=>r.created_qr_id).filter(Boolean))];
 const plans=await tableExists(q,'sponsorship_performance_plans');
 const rows=(await q(`SELECT qr.id,qr.name,qr.live_date,qr.end_date,qr.total_cost,qr.is_active,qr.is_archived,
 s.name AS location,${plans?'p.plan,p.status':'NULL::text AS plan,NULL::text AS status'}
 FROM qr_codes qr JOIN spaces s ON s.id=qr.space_id
 ${plans?'LEFT JOIN sponsorship_performance_plans p ON p.qr_id=qr.id':''}
 WHERE (s.user_id=$1 OR qr.id=ANY($2::int[]))
 AND NOT EXISTS(SELECT 1 FROM organization_advertising_requests ar LEFT JOIN users u ON u.id=ar.created_vivid_user_id
 WHERE ar.created_qr_id=qr.id AND LOWER(TRIM(ar.status))='approved'
 AND COALESCE(u.advertiser_customer_id,u.id) IS DISTINCT FROM $1)
 ORDER BY qr.name,qr.id`,[account,qrIds])).rows;
 const marketplace=!!requests.length||rows.some(r=>r.plan);
 const placements=rows.filter(r=>r.status!=='cancelled').map(r=>({...r,
 entitlement:qrIds.includes(r.id)||r.plan?(r.plan==='performance'&&r.status==='active'?'performance':'basic'):'legacy',
 metric:blank(),prior:blank()}));
 const basic=placements.filter(r=>r.entitlement==='basic'),full=!marketplace||placements.some(r=>r.entitlement==='performance');
 // Do not allow Basic marketplace accounts to unlock paid metrics by creating a legacy QR.
 const eligible=full?placements.filter(r=>r.entitlement!=='basic'):[],eligibleIds=eligible.map(r=>r.id),basicIds=basic.map(r=>r.id);
 const requested=query.campaign_id===undefined?null:safeId(query.campaign_id);
 if(query.campaign_id!==undefined&&!requested)throw fail('Choose a valid campaign.',400);
 const approvedCampaignIds=requests.filter(r=>eligibleIds.includes(r.created_qr_id)).map(r=>r.created_campaign_id).filter(Boolean);
 const campaignCondition="(c.user_id=$1 OR c.user_id IS NULL OR c.id=ANY($4::int[]))";
 const common=[account,eligibleIds,includeTest,approvedCampaignIds];
 const [assigned,eventResult,scans]=await Promise.all([
 full?q(`SELECT c.id,c.name,c.user_id,c.is_archived,c.start_date,c.end_date,qc.qr_id,(COALESCE(qc.is_active,true) AND COALESCE(qc.started_at,qc.assigned_at,CURRENT_TIMESTAMP)<=CURRENT_TIMESTAMP AND (qc.ended_at IS NULL OR qc.ended_at>CURRENT_TIMESTAMP)) AS active
 FROM qr_campaigns qc JOIN campaigns c ON c.id=qc.campaign_id
 WHERE qc.qr_id=ANY($2::int[]) AND ($3::boolean OR NOT COALESCE(c.is_test,false)) AND ${campaignCondition}
 UNION SELECT c.id,c.name,c.user_id,c.is_archived,c.start_date,c.end_date,cs.qr_id,COALESCE(cs.is_active,true)
 FROM campaign_schedules cs JOIN campaigns c ON c.id=cs.campaign_id
 WHERE cs.qr_id=ANY($2::int[]) AND ($3::boolean OR NOT COALESCE(c.is_test,false)) AND ${campaignCondition}`,common):{rows:[]},
 full?q(`SELECT e.qr_id,e.campaign_id,c.name AS campaign_name,
 CASE WHEN e.created_at >= $5::date THEN 'current' ELSE 'previous' END AS period,
 COUNT(*) FILTER(WHERE e.type='scan')::int scans,
 COUNT(*) FILTER(WHERE e.type IN ('offer','maps','waze','destination_click'))::int clicks,
 COUNT(*) FILTER(WHERE e.type='conversion')::int conversions,
 COALESCE(SUM(e.value) FILTER(WHERE e.type='conversion'),0)::text value,
 COALESCE(SUM(e.value) FILTER(WHERE e.type='conversion' AND NULLIF(to_jsonb(e)->>'square_payment_key','') IS NOT NULL),0)::text verified,
 COUNT(*) FILTER(WHERE e.type='conversion' AND NULLIF(to_jsonb(e)->>'square_payment_key','') IS NOT NULL)::int AS "verifiedCount"
 FROM events e LEFT JOIN campaigns c ON c.id=e.campaign_id
 WHERE e.qr_id=ANY($2::int[]) AND (e.campaign_id IS NULL OR (c.id IS NOT NULL AND ${campaignCondition}))
 AND ($3::boolean OR NOT COALESCE(c.is_test,false)) AND e.created_at >= $6::date AND e.created_at < $7::date + INTERVAL '1 day'
 GROUP BY e.qr_id,e.campaign_id,c.name,period`,[...common,p.from,p.previousFrom,p.to]):{rows:[]},
 q(`SELECT e.qr_id,COUNT(*)::int scans FROM events e LEFT JOIN campaigns c ON c.id=e.campaign_id
 WHERE e.qr_id=ANY($1::int[]) AND e.type='scan' AND ($2::boolean OR NOT COALESCE(c.is_test,false))
 AND e.created_at >= $3::date AND e.created_at < $4::date + INTERVAL '1 day' GROUP BY e.qr_id`,[basicIds,includeTest,p.from,p.to])
 ]);
 const campaigns=new Map(),placementsById=new Map(eligible.map(r=>[r.id,r]));
 const ensure=c=>{if(!campaigns.has(c.id))campaigns.set(c.id,{id:c.id,name:c.name||'Unnamed campaign',owner:Number(c.user_id)===account,archived:c.is_archived,qrIds:new Set(),active:false,metric:blank()});return campaigns.get(c.id);};
 for(const r of assigned.rows){const c=ensure(r);c.qrIds.add(r.qr_id);
 const qr=placementsById.get(r.qr_id);c.active||=r.active&&!r.is_archived&&qr?.is_active!==false&&!qr?.is_archived&&(!day(qr?.live_date)||day(qr.live_date)<=p.today)&&(!day(qr?.end_date)||day(qr.end_date)>=p.today)&&(!day(r.start_date)||day(r.start_date)<=p.today)&&(!day(r.end_date)||day(r.end_date)>=p.today);}
 if(!marketplace){for(const c of (await q('SELECT id,name,user_id,is_archived FROM campaigns WHERE user_id=$1 AND ($2::boolean OR NOT COALESCE(is_test,false))',[account,includeTest])).rows)ensure(c);}
 const totals=blank(),prior=blank();
 for(const e of eventResult.rows){
  const r=placementsById.get(e.qr_id);if(!r)continue;
  const c=e.campaign_id?ensure({id:e.campaign_id,name:e.campaign_name}):null;if(c)c.qrIds.add(e.qr_id);
  if(requested&&e.campaign_id!==requested)continue;
  if(e.period==='current'){add(totals,e);add(r.metric,e);if(c)add(c.metric,e);}else{add(prior,e);add(r.prior,e);}
 }
 for(const e of scans.rows){const r=basic.find(r=>r.id===e.qr_id);if(r)r.metric.scans=num(e.scans);}
 if(requested&&!campaigns.has(requested))throw fail('Campaign not found in your account.',404);
 // Direct edit links are only offered for the advertiser's own campaigns
 // whose assignments/schedules are all within their paid/legacy QR scope.
 const blocked=(await q(`SELECT DISTINCT campaign_id FROM (
  SELECT campaign_id,qr_id FROM qr_campaigns WHERE campaign_id=ANY($1::int[])
  UNION SELECT campaign_id,qr_id FROM campaign_schedules WHERE campaign_id=ANY($1::int[])
 ) x WHERE qr_id IS NULL OR NOT(qr_id=ANY($2::int[]))`,[[...campaigns.keys()],eligibleIds])).rows;
 const blockedIds=new Set(blocked.map(r=>r.campaign_id));
 for(const c of campaigns.values())c.canEdit=c.owner&&!c.archived&&!blockedIds.has(c.id);

 let cost=0,covered=0,unknownCost=0;
 // Only complete recorded placement terms support cost allocation. Count every QR once.
 if(!requested)for(const r of eligible){
  const start=day(r.live_date),end=day(r.end_date),v=r.total_cost==null?null:Number(r.total_cost);
  if(!start||!end||start>end||v===null||!Number.isFinite(v)||v<0){unknownCost++;continue;}
  const a=start>p.from?start:p.from,b=end<p.to?end:p.to;if(a>b){if(r.metric.scans||r.metric.clicks||r.metric.conversions)unknownCost++;continue;}
  cost+=v*(Date.parse(b)-Date.parse(a)+D)/(Date.parse(end)-Date.parse(start)+D);covered++;
 }
 const investment=!requested&&covered>0&&unknownCost===0?cost:null;
 let margin=null;
 if(full&&await tableExists(q,'marketing_account_economics'))margin=(await q('SELECT gross_margin_pct FROM marketing_account_economics WHERE owner_user_id=$1',[account])).rows[0]?.gross_margin_pct??null;
 const returns=returnEstimate({value:totals.value,spend:investment??0,marginPct:margin});
 let websiteVisits=null;
 if(full&&await tableExists(q,'campaign_website_visits')){
  const result=await q(`SELECT COUNT(*)::int visits FROM campaign_website_visits w
  JOIN campaigns c ON c.id=w.campaign_id JOIN events e ON e.id=w.scan_event_id AND e.qr_id=w.qr_id
  WHERE w.qr_id=ANY($2::int[]) AND ($3::boolean OR NOT COALESCE(c.is_test,false)) AND ${campaignCondition}
  AND w.created_at >= $5::date AND w.created_at < $6::date + INTERVAL '1 day'
  AND ($7::int IS NULL OR w.campaign_id=$7)`,[...common,p.from,p.to,requested]);
  websiteVisits=num(result.rows[0]?.visits);
 }
 return {s,p,includeTest,requested,full,basic,eligible:eligible.filter(r=>!requested||campaigns.get(requested).qrIds.has(r.id)),campaigns:[...campaigns.values()].filter(c=>!requested||c.id===requested).sort((a,b)=>b.metric.conversions-a.metric.conversions||b.metric.scans-a.metric.scans||a.name.localeCompare(b.name)),totals,prior,investment,unknownCost,returns,websiteVisits,query};
}


const channels=[
 ['google_ads','Google Ads','Paid advertising','google-ads-readonly-store','ads'],
 ['meta','Meta Ads','Paid advertising','meta-ads-store','ads'],
 ['linkedin','LinkedIn Ads','Paid advertising','linkedin-ads-store','ads'],
 ['tiktok','TikTok Ads','Paid advertising','tiktok-ads-store','ads'],
 ['reddit','Reddit Ads','Paid advertising','reddit-ads-store','ads'],
 ['pinterest','Pinterest Ads','Paid advertising','pinterest-ads-store','ads'],
 ['ga4','Google Analytics','Website performance','google-analytics-store','web'],
 ['organic','Google Search Console','Organic search','google-search-console-store','search'],
 ['youtube','YouTube Analytics','Organic content','youtube-analytics-store','video']
];
const prefixes={google_ads:'google_ads',meta:'meta_ads',linkedin:'linkedin_ads',tiktok:'tiktok_ads',reddit:'reddit_ads',pinterest:'pinterest_ads',ga4:'google_analytics',organic:'google_search_console',youtube:'youtube_analytics'};
async function loadChannels(q,d){
 if(!d.full)return [];
 return Promise.all(channels.map(async([key,label,category,module,type])=>{
  try{
   const prefix=prefixes[key]+'_private_',required=key==='organic'?['connections','summary','rows']:key==='google_ads'?['connections','daily','campaigns']:['connections','daily'];
   const exists=await Promise.all(required.map(t=>tableExists(q,prefix+t)));
   if(!exists.every(Boolean))return {key,label,category,type,groups:[],rows:[],status:'Not connected'};
   const e=await require('../'+module).dashboardEvidence(q,d.s.account,d.p);
   const rows=(type==='search'?e.summary:e.rows)||[],connections=e.connections||[];
   // Never add conversions across platforms or currencies.
   const groups=new Map();
   for(const r of rows){
    const currency=/^[A-Z]{3}$/.test(r.currency_code||'')?r.currency_code:'',g=groups.get(currency)||{currency,impressions:0,clicks:0,spend:0,conversions:0,sessions:0,events:0,views:0};
    g.impressions+=num(r.impressions);g.clicks+=num(r.clicks);g.spend+=num(r.cost_micros)/1e6;
    g.conversions+=num(key==='meta'?num(r.purchases)+num(r.leads):r.conversions);
    g.sessions+=num(r.sessions);g.events+=num(r.key_events);g.views+=num(r.views);groups.set(currency,g);
   }
   const last=connections.map(c=>c.last_synced_at).filter(Boolean).sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
   return {key,label,category,type,groups:[...groups.values()],rows,detailRows:type==='search'?(e.rows||[]):rows,last,status:connections.length?(rows.length?'Saved reporting available':connections.some(c=>c.status==='connected')?'Connected · no saved data for this period':'No active connection'):'Not connected'};
  }catch(e){return {key,label,category,type,groups:[],rows:[],status:'Reporting unavailable'};}
 }));
}
const paths={insights:'/advertiser/performance-insights',marketing:'/advertiser/marketing-manager'};
function url(path,d,extras={}){const p=new URLSearchParams({from:d.p.from,to:d.p.to});if(d.includeTest)p.set('include_test','1');if(d.requested)p.set('campaign_id',d.requested);for(const [k,v]of Object.entries(extras))v?p.set(k,String(v)):p.delete(k);return path+'?'+p;}
const link=(target,label,cls='')=>`<a${cls?' class="'+cls+'"':''} href="${h(target)}">${h(label)}</a>`;
const card=(title,value,note)=>`<div class="aw-kpi"><span>${h(title)}</span><strong>${h(value)}</strong><small>${h(note)}</small></div>`;
const table=(headers,rows)=>`<div class="aw-scroll"><table><thead><tr>${headers.map(v=>'<th>'+h(v)+'</th>').join('')}</tr></thead><tbody>${rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
function shell(d,title,body){return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · Vivid</title><style>${css}</style></head><body data-advertiser-workspace="v1"><header><div><b>vivid.</b><small>Advertiser Portal · ${h(d.s.name)}</small></div>${link('/my-setup','← Return to Overview','aw-button')}</header><main><h1>${h(title)}</h1>${body}</main></body></html>`;}
function filters(d,path,channel=''){return `<form class="aw-filter" method="get" action="${path}"><label>From <input type="date" name="from" value="${d.p.from}"></label><label>To <input type="date" name="to" value="${d.p.to}"></label>${d.requested?'<input type="hidden" name="campaign_id" value="'+d.requested+'">':''}${channel?'<input type="hidden" name="channel" value="'+h(channel)+'">':''}<label class="aw-check"><input type="checkbox" name="include_test" value="1"${d.includeTest?' checked':''}> Include test campaigns</label><button>Apply dates</button>${link(path,'Reset filters')}</form>`;}
function basicSection(d){return d.basic.length?`<section class="aw-panel"><h2>Basic sponsorships · scan reporting</h2><p>These placements include QR scans. Clicks, conversions, website activity, cost and marketing insights are not included in Basic.</p>${table(['Placement','Location','Recorded scans','Plan'],d.basic.map(r=>[h(r.name||'Placement'),h(r.location),fmt(r.metric.scans),h(r.status==='upgrade_requested'?'Upgrade requested':'Basic')]))}<p>${link('/my-setup','Review your sponsorship and plan options →')}</p></section>`:'';}
function recommendations(d){
 const t=d.totals,rows=d.campaigns,items=[],high=rows.find(c=>c.metric.conversions>0);
 if(high)items.push(['Repeat what is working',high.name+' recorded '+fmt(high.metric.conversions)+' conversion event(s). Compare the offer and placement before extending it.',url(paths.insights,d,{campaign_id:high.id})]);
 const weak=rows.filter(c=>c.metric.clicks>=20&&c.metric.conversions===0).sort((a,b)=>b.metric.clicks-a.metric.clicks)[0];
 if(weak)items.push(['Check the path after the click',weak.name+' has '+fmt(weak.metric.clicks)+' clicks and no recorded conversions. Check the landing page and conversion tracking before spending more.',url(paths.insights,d,{campaign_id:weak.id})]);
 const noClick=rows.filter(c=>c.metric.scans>=10&&c.metric.clicks===0).sort((a,b)=>b.metric.scans-a.metric.scans)[0];
 if(noClick)items.push(['Test the call to action',noClick.name+' received '+fmt(noClick.metric.scans)+' scans but no engagement clicks. Try one clearer offer and measure results.',url(paths.insights,d,{campaign_id:noClick.id})]);
 if(!items.length)items.push(['Build a measurable baseline',t.scans||t.clicks?'Keep collecting activity before judging profitability or changing spend.':'Test one assigned QR and confirm the destination and conversion tracking. No recorded activity is not proof of poor performance.','/my-setup']);
 if(d.investment===null)items.push(['Confirm placement investment',d.unknownCost?'One or more placements lack a complete recorded cost/term. Review those records before using return metrics.':'Campaign-specific cost has not been allocated here. Review the placement cost and reporting scope.','/my-setup']);
 return items.slice(0,3).map(([title,reason,target])=>`<article class="aw-panel aw-action"><h3>${h(title)}</h3><p>${h(reason)}</p>${link(target,'Review supporting evidence →')}</article>`).join('');
}
function insights(d){
 const t=d.totals,hasCost=d.investment!==null&&d.investment>0,validROI=t.verifiedCount>0&&t.conversions===t.verifiedCount&&d.returns.roi!==null;
 const trend=k=>{const n=t[k]-d.prior[k];return n===0?'No recorded change vs prior period':(n>0?'+':'')+fmt(n)+' vs prior period';};
 return shell(d,'Performance Insights',`<p>Your QR advertising results and practical next steps. Compare like-for-like periods and review the evidence before changing a campaign.</p>${filters(d,paths.insights)}
 ${!d.full?'<section class="aw-panel"><h2>Performance Insights is available with Vivid Performance</h2><p>Your Basic placements include scan reporting. Your existing plan and pricing have not changed.</p></section>':`
 <div class="aw-actions">${link(url(paths.marketing,d,{campaign_id:''}),'Open Marketing Manager','aw-button')}${link('/my-setup','Manage campaigns and QR placements')}</div>
 ${d.requested?`<p>Campaign: <b>${h(d.campaigns[0]?.name)}</b> · ${link(url(paths.insights,d,{campaign_id:''}),'All campaigns')}</p>`:''}
 <h2>Performance snapshot</h2><div class="aw-grid">${card('QR scans',fmt(t.scans),trend('scans'))}${card('Engagement clicks',fmt(t.clicks),trend('clicks'))}${card('Recorded conversions',fmt(t.conversions),trend('conversions'))}${card('Tracked website page visits',d.websiteVisits===null?'Not available':fmt(d.websiteVisits),'Recorded QR-linked visits, not all website traffic')}${card('Attributed conversion value',dollars(t.value),'Recorded values; may include leads')}${card('Allocated placement investment',dollars(d.investment),'Known complete placement terms only')}${card('Cost per conversion',hasCost&&t.conversions?dollars(d.investment/t.conversions):'Not available','Placement investment / conversion events')}${card('Value-based return',hasCost?d.returns.roas.toFixed(2)+'×':'Not available','Conversion value / placement investment; not profit ROI')}${card('Estimated profit ROI',validROI?d.returns.roi.toFixed(1)+'%':'Not available','Requires matched sales, investment and recorded gross margin')}</div>
 <p class="aw-note">Prior period: ${d.p.previousFrom} to ${d.p.previousTo}. ${d.includeTest?'Includes':'Excludes'} test campaigns. ${dollars(t.verified)} matched sales and ${dollars(t.value-t.verified)} other recorded value; matched sales are already included. Cost excludes digital ad spend and fees not recorded in placement cost. Event counts are not unique customers.</p>
 <h2>What should I do next?</h2><div class="aw-grid aw-actions-grid">${recommendations(d)}</div>
 <h2>Campaign performance</h2>${d.campaigns.length?table(['Campaign','QR placements','Scans','Clicks','Conversions','Recorded value'],d.campaigns.map(c=>[link(url(paths.insights,d,{campaign_id:c.id}),c.name),fmt(c.qrIds.size),fmt(c.metric.scans),fmt(c.metric.clicks),fmt(c.metric.conversions),dollars(c.metric.value)])):'<p>No eligible campaigns yet. Set up a campaign from Overview.</p>'}
 <h2>Placement performance</h2>${d.eligible.length?table(['QR placement','Location','Scans','Clicks','Conversions','Recorded value'],d.eligible.map(r=>[h(r.name||'QR placement'),h(r.location),fmt(r.metric.scans),fmt(r.metric.clicks),fmt(r.metric.conversions),dollars(r.metric.value)])):'<p>No performance-enabled placements yet.</p>'}`}${basicSection(d)}`);
}
function sourceMetric(c){
 if(!c.groups.length)return '<p>No saved evidence in this period.</p>';
 const amount=(v,currency)=>currency?new Intl.NumberFormat('en-US',{style:'currency',currency}).format(v):'Currency not recorded';
 return c.groups.map(g=>`<p>${c.type==='ads'?fmt(g.impressions)+' impressions · '+fmt(g.clicks)+' clicks · '+h(amount(g.spend,g.currency))+' reported spend · '+fmt(g.conversions)+' reported outcomes':c.type==='web'?fmt(g.sessions)+' sessions · '+fmt(g.events)+' key events':c.type==='search'?fmt(g.impressions)+' impressions · '+fmt(g.clicks)+' search clicks':fmt(g.views)+' video views'}</p>`).join('');
}
function channelAdvice(c){
 if(!c.groups.length)return 'No saved evidence to evaluate. When the platform is connected, collect a baseline before judging results.';
 if(c.type==='ads'&&c.groups.some(g=>g.clicks>=30&&g.conversions===0))return 'Review the landing page and conversion tracking: at least 30 reported clicks with no reported outcomes. Confirm the data before approving spend changes.';
 if(c.type==='ads')return 'Compare reported outcomes and costs by campaign, and reconcile them with verified sales before changing spend.';
 return 'Compare this saved reporting period with a similar period before adjusting your content or website.';
}
function channelTable(c){
 const rows=(c.detailRows||c.rows||[]).slice(0,100);
 if(!rows.length)return '';
 if(c.type==='ads')return table(['Campaign','Impressions','Clicks','Reported outcomes'],rows.map(r=>[h(r.campaign_name||'Campaign'),fmt(r.impressions),fmt(r.clicks),fmt(c.key==='meta'?num(r.leads)+num(r.purchases):r.conversions)]));
 if(c.type==='web')return table(['Source','Medium','Sessions','Key events'],rows.map(r=>[h(r.source||'Not recorded'),h(r.medium||'Not recorded'),fmt(r.sessions),fmt(r.key_events)]));
 if(c.type==='video')return table(['Video','Views','Watch minutes'],rows.map(r=>[h(r.video_title||'Video'),fmt(r.views),fmt(r.watch_minutes)]));
 // Search Console stores exact-period query and page views separately.
 const queries=rows.filter(r=>r.row_type==='query');
 return queries.length?table(['Search query','Impressions','Clicks'],queries.map(r=>[h(r.label||'Query'),fmt(r.impressions),fmt(r.clicks)])):'';
}
function marketing(d,platforms,channel=''){
 const active=channel?platforms.find(c=>c.key===channel):null;
 if(channel&&!active&&d.full)throw fail('Choose a supported marketing platform.',400);
 return shell(d,'Marketing Manager',`<p>Manage physical campaigns from one place and review independently reported online marketing results. Connections are read-only in this private sandbox.</p>${filters(d,paths.marketing,channel)}
 ${!d.full?'<section class="aw-panel"><h2>Marketing Manager is available with Vivid Performance</h2><p>Basic sponsorships keep scan reporting. Upgrade options are managed through the existing sponsorship workflow.</p></section>':`
 <div class="aw-actions">${link(url(paths.insights,d,{campaign_id:''}),'Performance Insights','aw-button')}${link('/my-setup','Manage QR codes, deals and schedules','aw-button')}</div>
 <h2>Your physical marketing</h2><div class="aw-grid">${card('Active campaigns',fmt(d.campaigns.filter(c=>c.active).length),'Connected to eligible placements')}${card('QR scans',fmt(d.totals.scans),'Performance-enabled placements')}${card('Engagement clicks',fmt(d.totals.clicks),'Offers, maps and destination clicks')}${card('Recorded conversions',fmt(d.totals.conversions),'Not unique customers')}</div>
 ${d.campaigns.length?table(['Campaign','Placements','Scans','Conversions','Next step'],d.campaigns.map(c=>[h(c.name)+(c.archived?' · Archived':''),fmt(c.qrIds.size),fmt(c.metric.scans),fmt(c.metric.conversions),link(url(paths.insights,d,{campaign_id:c.id}),'Review performance')+(c.canEdit?' · '+link('/admin/edit-campaign/'+c.id,'Edit campaign'):'')])):'<p>No eligible campaigns yet. Open Overview to create or assign a campaign.</p>'}
 <h2>Online marketing platforms</h2><p>Saved platform imports stay separate from Vivid results and from each other. Live connections, synchronization and ad spending are disabled during private review.</p>
 ${active?`<section class="aw-panel"><p>${link(url(paths.marketing,d,{channel:''}),'← All marketing platforms')}</p><h3>${h(active.label)}</h3><p>${h(active.status)}${active.last?' · Last saved sync '+h(day(active.last)):''}</p>${sourceMetric(active)}<p><b>Recommended next step:</b> ${h(channelAdvice(active))}</p>${channelTable(active)}</section>`:`<div class="aw-grid aw-platform-grid">${platforms.map(c=>`<a class="aw-platform" data-channel-id="${h(c.key)}" href="${h(url(paths.marketing,d,{channel:c.key}))}"><small>${h(c.category)}</small><h3>${h(c.label)}</h3><b>${h(c.status)}</b>${sourceMetric(c)}<span>Review platform →</span></a>`).join('')}</div>`}`}${basicSection(d)}`);
}
const css=`*{box-sizing:border-box}body{margin:0;background:#f3f6f4;color:#16323a;font:16px/1.55 Arial,sans-serif}header{background:#102b35;color:white;padding:16px max(22px,calc((100vw - 1240px)/2));display:flex;align-items:center;justify-content:space-between;gap:12px}header b{font-size:30px;display:block;line-height:1.1}header small{display:block;color:#c5dbd7;font-size:13px}main{max-width:1240px;margin:auto;padding:26px 22px 55px}h1{font-size:36px;margin:0 0 8px}h2{margin:25px 0 12px;font-size:23px}h3{margin:8px 0;font-size:19px}p{margin:8px 0 16px}a{color:#176b59;font-weight:bold}button,.aw-button{background:#176b59;color:white!important;border:0;border-radius:9px;padding:12px 16px;font:inherit;font-weight:bold;text-decoration:none;cursor:pointer;display:inline-block}header .aw-button{background:#e9f6ef;color:#143f32!important}input,select{font:inherit;border:1px solid #c4d3cd;border-radius:7px;padding:8px;background:white;min-height:42px}.aw-filter{display:flex;gap:14px;align-items:end;flex-wrap:wrap;background:white;border:1px solid #d5e2dc;border-radius:12px;padding:16px;margin-bottom:18px}.aw-filter label{display:flex;flex-direction:column;gap:4px;font-weight:bold;font-size:14px}.aw-filter .aw-check{flex-direction:row;align-items:center}.aw-check input{min-height:0}.aw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:14px}.aw-kpi,.aw-panel,.aw-platform{padding:19px;border:1px solid #d5e2dc;border-radius:13px;background:white}.aw-kpi{display:flex;flex-direction:column;gap:8px}.aw-kpi span{font-size:14px;color:#526b66;font-weight:bold}.aw-kpi strong{font-size:25px;line-height:1.2}.aw-kpi small,.aw-note{font-size:13px;color:#516860}.aw-panel{margin:18px 0}.aw-actions-grid .aw-panel{margin:0}.aw-actions-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr))}.aw-action{border-top:4px solid #176b59}.aw-actions{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:18px 0}.aw-scroll{overflow-x:auto;border:1px solid #d5e2dc;border-radius:12px;background:white;margin-bottom:22px}table{width:100%;border-collapse:collapse;text-align:left;min-width:550px}th,td{padding:13px;border-bottom:1px solid #dfe8e3;vertical-align:top}th{background:#edf4f0}.aw-platform-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,275px),1fr))}.aw-platform{display:flex;flex-direction:column;text-decoration:none;color:inherit;font-weight:normal}.aw-platform:hover,.aw-platform:focus-visible{border-color:#176b59;box-shadow:0 0 0 2px #176b5922}.aw-platform small{color:#526b66}.aw-platform span{margin-top:auto;color:#176b59;font-weight:bold}@media(max-width:640px){header{padding:14px 18px;flex-wrap:wrap}header .aw-button{width:100%;text-align:center}h1{font-size:29px}}`;
function decorate(html,req){
 if(typeof html!=='string'||!/<html[\s>]/i.test(html)||!/<body[\s>]/i.test(html))return html;
 // Replace only the native shared advertiser navigation bar.
 const nav=/<div style="background:var\(--vivid-navy\);padding:14px 24px;display:flex;gap:18px;align-items:center;flex-wrap:wrap;">[\s\S]*?<\/div>/i;
 const overview=req.path==='/my-setup',anchor=overview?`<nav aria-label="Advertiser navigation" style="display:flex;gap:10px;flex-wrap:wrap;background:#102b35;padding:15px 24px"><a style="color:white;font-weight:bold;padding:10px" href="/my-setup">Overview</a>${[['/reports','Reports'],[paths.insights,'Performance Insights'],[paths.marketing,'Marketing Manager'],['/admin/archived-campaigns','Archive Center'],['/admin/reports','Export Center'],['/help','Help']].map(([p,n])=>`<a style="color:white;font-weight:bold;padding:10px" href="${p}">${n}</a>`).join('')}</nav>`:`<nav aria-label="Advertiser navigation" style="display:flex;justify-content:flex-end;background:#102b35;padding:12px 24px"><a style="display:inline-block;border-radius:8px;background:#e9f6ef;color:#143f32;padding:12px 18px;font-weight:bold;text-decoration:none" href="/my-setup">← Return to Overview</a></nav>`;
 return nav.test(html)?html.replace(nav,anchor):html;
}
function mount(app,{q}){
 app.use((req,res,next)=>{
  const native=['/my-setup','/reports','/reports-qr','/reports-campaign','/reports-location','/admin/reports','/admin/archived-campaigns'].includes(req.path)||/^\/admin\/(?:edit-campaign|view-campaign|edit-qr|schedule|assign)(?:\/|$)/.test(req.path);
  if(!enabled()||req.method!=='GET'||!actorEligible(req)||!native)return next();
  const send=res.send;res.send=function(body){if(res.statusCode<400)body=decorate(body,req);return send.call(this,body);};return next();
 });
 const handler=marketingView=>async(req,res,next)=>{
  if(!enabled())return next();
  try{const s=await access(req,q),d=await load(q,s,req.query);const body=marketingView?marketing(d,await loadChannels(q,d),norm(req.query.channel).slice(0,50)):insights(d);res.set('Cache-Control','private, no-store').send(body);}
  catch(e){if(!e.status)console.error('Advertiser workspace:',e.code||e.message);res.status(e.status||503).send(h(e.status?e.message:'Unable to load your advertiser workspace. Please try again.'));}
 };
 app.get(paths.insights,handler(false));app.get(paths.marketing,handler(true));
}
module.exports={access,load,loadChannels,insights,marketing,decorate,mount};
