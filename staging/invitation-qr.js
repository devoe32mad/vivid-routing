'use strict';

// Only the acceptance fixture may reach the existing native scan/click handlers.
// The gateway guard runs first; this guard runs after native sessions are loaded.
function candidatePath(path){return /^\/(?:r|click|destination-click)(?:\/|$)/i.test(path);}
function mount(app,{q,fixture,activeCampaignForQr}){
 if(!Number.isSafeInteger(fixture?.request)||!Number.isSafeInteger(fixture?.org))throw Error('Synthetic QR fixture is required.');
 app.use(async(req,res,next)=>{
  if(!candidatePath(req.path))return next();
  try{
   const scan=req.path.match(/^\/r\/([1-9]\d*)\/?$/);
   const click=req.path.match(/^\/click\/(offer|maps|waze)\/([1-9]\d*)\/?$/);
   const destination=req.path.match(/^\/destination-click\/([1-9]\d*)\/?$/);
   if(!scan&&!click&&!destination)return res.status(403).send('Only the saved test QR can be opened here.');
   if(req.method!=='GET')return res.status(405).send('Open the test QR with a normal browser visit.');
   if(!req.session?.user){
    req.session.afterLoginReturn=req.originalUrl;
    return res.redirect('/login');
   }
   const user=req.session.user;
   const qrId=Number(scan?.[1]||click?.[2]||req.query.qr_id);
   if(user.role!=='customer'||!Number.isSafeInteger(qrId)||qrId<=0)return res.status(404).send('Test QR unavailable for this account.');
   const saved=(await q(`SELECT ar.created_campaign_id,ar.created_vivid_user_id,ar.organization_id
    FROM organization_advertising_requests ar
    JOIN users u ON u.id=ar.created_vivid_user_id AND u.role='customer' AND COALESCE(u.account_status,'active')='active'
    JOIN organizations o ON o.id=ar.organization_id AND COALESCE(o.is_active,true)
    JOIN advertisers a ON a.id=ar.created_advertiser_id AND a.organization_id=ar.organization_id AND a.customer_id=u.id AND COALESCE(a.is_active,true)
    JOIN qr_codes qr ON qr.id=ar.created_qr_id AND qr.space_id=ar.created_location_id AND NOT COALESCE(qr.is_archived,false)
    WHERE ar.id=$1 AND ar.organization_id=$2 AND ar.created_vivid_user_id=$3 AND ar.created_qr_id=$4 AND ar.status='Approved'`,
    [fixture.request,fixture.org,user.id,qrId])).rows[0];
   if(!saved)return res.status(404).send('Test QR unavailable for this account.');
   const campaign=await activeCampaignForQr(qrId);
   if(!campaign){
    const message=saved.created_campaign_id?'Your saved campaign is not currently active. Check its dates and assignment in My Setup.':'This QR is saved. Create its campaign and choose a destination before opening it.';
    const continueLink=saved.created_campaign_id?'':`<p><a href="/admin/new-campaign?marketplace_request_id=${fixture.request}&amp;qr_id=${qrId}">Continue campaign setup</a></p>`;
    return res.status(409).type('html').send(`<!doctype html><html lang="en"><head><title>Complete your test campaign</title></head><body><main><h1>Complete your test campaign</h1><p>${message}</p>${continueLink}<p><a href="/my-setup">Back to My Setup</a></p></main></body></html>`);
   }
   const campaignId=Number(campaign.campaign_id||campaign.id);
   if(campaignId!==Number(saved.created_campaign_id)||Number(campaign.user_id)!==Number(user.id)||Number(campaign.organization_id)!==fixture.org||Number(campaign.organization_request_id)!==fixture.request)return res.status(404).send('Test campaign unavailable for this account.');
   if(destination){
    const permitted=await q('SELECT id FROM campaign_destinations WHERE id=$1 AND campaign_id=$2 AND COALESCE(is_active,true)',[Number(destination[1]),campaignId]);
    if(!permitted.rows.length)return res.status(404).send('Test destination unavailable.');
   }
   if(!scan){
    const clickId=String(req.query.vivid_click_id||req.query.click_id||'');
    const recorded=await q("SELECT id FROM events WHERE qr_id=$1 AND campaign_id=$2 AND type='scan' AND vivid_click_id=$3 AND created_at>now()-interval '1 day' LIMIT 1",[qrId,campaignId,clickId]);
    if(!recorded.rows.length)return res.status(403).send('Reopen your test QR before choosing an action.');
   }
   res.setHeader('X-Vivid-Environment','synthetic-invitation-test');
   next();
  }catch{res.status(503).send('Unable to check this test QR. Please try again.');}
 });
}
module.exports={candidatePath,mount};
