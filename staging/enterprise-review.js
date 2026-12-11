'use strict';
const {csrf,validCsrf}=require('../workflow/native-onboarding');
const {enabled}=require('../enterprise/portal');

// This is a private acceptance-test entry point, never mounted by native/start.
// Account choices are fixed synthetic fixtures and sign in through native auth.
function mount(app,{q,fixture,origin,password}) {
  if (!enabled()) return;
  const roles={
    owner:{key:'owner-a',label:'Organization administrator',detail:'Manage this test organization, its locations and team.'},
    manager:{key:'manager-a',label:'Location manager',detail:'Work only with the location assigned to this account.'},
    reader:{key:'reader-a',label:'Read-only user',detail:'Review permitted records without editing them.'},
    advertiser:{key:'sponsor-a',label:'Advertiser test account',detail:'Open the native advertiser workspace and review Performance Insights and Marketing Manager. No plan or payment changes.',advertiser:true}
  };
  app.get('/_staging/enterprise',(req,res)=>{
    const token=csrf(req);
    res.type('html').send(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vivid enterprise review</title><style>body{margin:0;background:#f5f7f4;color:#17333e;font:17px/1.55 system-ui}main{max-width:960px;margin:48px auto;padding:28px}header{background:#122e39;color:white;border-radius:18px;padding:32px}h1{font-size:36px;line-height:1.2}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;margin:24px 0}form{background:white;padding:24px;border:1px solid #dce4e2;border-radius:16px}h2{font-size:21px}button{background:#176b59;color:white;border:0;border-radius:10px;padding:14px;font:700 16px system-ui;cursor:pointer}a{color:#176b59}button:focus-visible,a:focus-visible{outline:3px solid #c89a30;outline-offset:3px}</style></head><body><main><header><p>VIVID · PRIVATE ENTERPRISE REVIEW</p><h1>Try the enterprise workspace</h1><p>Choose a test account to review navigation and access. These accounts use a separate test database.</p></header><section>${Object.entries(roles).map(([value,role])=>`<form method="post" action="/_staging/enterprise"><input type="hidden" name="csrf" value="${token}"><input type="hidden" name="role" value="${value}"><h2>${role.label}</h2><p>${role.detail}</p><button>Open as ${role.label.toLowerCase()}</button></form>`).join('')}</section><p>Signing in here switches this private test tab to the selected account. Live customer accounts are unchanged.</p><p><a href="/_staging/invitation">Advertiser setup test</a></p></main></body></html>`);
  });
  app.post('/_staging/enterprise',async(req,res)=>{
    if (!validCsrf(req)) return res.status(403).send('Reopen the private review page before selecting an account.');
    const role=Object.prototype.hasOwnProperty.call(roles,req.body.role)?roles[req.body.role]:null;
    if (!role) return res.status(400).send('Choose one of the listed test accounts.');
    try {
      const email=role.key+'@staging.example.invalid';
      const user=(await q('SELECT email FROM users WHERE id=$1',[fixture.users[role.key]])).rows[0];
      if (user?.email!==email) throw Error('Synthetic account mismatch.');
      const response=await fetch(origin+(role.advertiser?'/login':'/org-login'),{method:'POST',redirect:'manual',headers:{
        'x-forwarded-proto':'https','x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET,
        'content-type':'application/x-www-form-urlencoded'
      },body:new URLSearchParams({email,password,...(role.advertiser?{}:{organization_id:fixture.org})})});
      await response.arrayBuffer();
      if (response.status!==302) throw Error('Native test sign-in failed.');
      const cookies=response.headers.getSetCookie().filter(value=>/^connect\.sid=/.test(value));
      if (cookies.length!==1) throw Error('Native session was not saved unambiguously.');
      // The native login has saved a new session. Retire the chooser session
      // before responding: rolling sessions would otherwise append its old
      // cookie after the login cookie, and browsers keep that last value.
      await new Promise((resolve,reject)=>req.session.destroy(error=>error?reject(error):resolve()));
      res.setHeader('Set-Cookie',cookies);
      return res.redirect(303,role.advertiser?'/my-setup':'/org-organization/'+fixture.org+'?organization_id='+fixture.org);
    } catch { return res.status(503).send('This test account could not be opened. Its native login and access must be checked.'); }
  });
}
async function verifyEntry(origin) {
  const jar=new Map(),checks=[];
  const request=async(path,body)=>{
    const response=await fetch(origin+path,{method:body?'POST':'GET',redirect:'manual',headers:{
      'x-forwarded-proto':'https','x-vivid-staging-auth':process.env.STAGING_ACCESS_SECRET,
      cookie:[...jar.values()].join('; '),...(body?{'content-type':'application/x-www-form-urlencoded'}:{})
    },...(body?{body:new URLSearchParams(body)}:{})});
    // Match the browser: the last value replaces an older cookie of that name.
    for(const header of response.headers.getSetCookie()){
      const value=header.split(';')[0],name=value.slice(0,value.indexOf('='));
      if(name==='connect.sid')jar.set(name,value);
    }
    return {response,html:await response.text()};
  };
  for(const role of ['owner','manager','reader']){
    const entry=await request('/_staging/enterprise');
    const token=entry.html.match(/name="csrf" value="([a-f0-9]{48})"/)?.[1];
    if(entry.response.status!==200||!token)throw Error('Enterprise review entry unavailable.');
    const signed=await request('/_staging/enterprise',{csrf:token,role});
    const destination=signed.response.headers.get('location');
    if(signed.response.status!==303||!/^\/org-organization\/\d+\?organization_id=\d+$/.test(destination||'')||signed.response.headers.getSetCookie().filter(c=>/^connect\.sid=/.test(c)).length!==1)throw Error('Enterprise review session handoff failed.');
    const overview=await request(destination),refresh=await request(destination);
    for(const result of [overview,refresh])if(result.response.status!==200||!result.html.includes('data-enterprise-portal="sandbox-replacement-v1"'))throw Error('Enterprise review session did not survive navigation.');
    if(!overview.html.includes('data-today-work')||!overview.html.includes('data-sponsor-work')||!overview.html.includes('data-enterprise-navigation="review-reference"')||overview.html.includes('<aside'))throw Error('Enterprise Overview does not match the reference structure.');
    if(overview.html.includes('href="/org-operations?')!==(role==='owner'))throw Error('Enterprise review role scope mismatch.');
    const organizationId=new URL(destination,origin).searchParams.get('organization_id');
    const builder=await request('/org-campaign-builder?organization_id='+organizationId);
    if(builder.response.status!==200||!builder.html.includes('data-campaign-builder="review-reference"')||!builder.html.includes('Choose from your inventory')||builder.html.includes('aria-label="Campaign steps"'))throw Error('Campaign Builder is not the reviewed sponsor workspace.');
    const inventory=await request('/org-marketplace?organization_id='+organizationId);
    const marketplaceLink=inventory.html.match(/href="(\/advertise\/[^\"]+)"[^>]*>View Public Marketplace<\/a>/);
    if(inventory.response.status!==200||!marketplaceLink)throw Error('Inventory Marketplace button is missing.');
    if((await request(marketplaceLink[1])).response.status!==200)throw Error('Marketplace button cannot open the organization marketplace.');
    const advertisers=await request('/org-advertisers?organization_id='+organizationId);
    const campaignLink=[...advertisers.html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].find(m=>m[1].startsWith('/org-active-campaigns?')&&m[2].includes('Active Campaigns'));
    if(advertisers.response.status!==200||!campaignLink)throw Error('Active Campaigns card does not open the campaign list.');
    const campaigns=await request(campaignLink[1].replaceAll('&amp;','&'));
    if(campaigns.response.status!==200||!campaigns.html.includes('data-active-campaigns'))throw Error('Active campaign list is unavailable.');
    for(const match of campaigns.html.matchAll(/data-campaign-id="\d+" href="([^"]+)"/g)){
      const campaign=await request(match[1].replaceAll('&amp;','&'));
      if(campaign.response.status!==200||!campaign.html.includes('Back to Active Campaigns'))throw Error('Active campaign detail cannot be opened.');
    }
    checks.push({role,overview:overview.response.status,refresh:refresh.response.status,builder:builder.response.status,campaigns:campaigns.response.status});
  }
  // Check the same native advertiser login and both customer-facing reports.
  const entry=await request('/_staging/enterprise'),token=entry.html.match(/name="csrf" value="([a-f0-9]{48})"/)?.[1];
  const sponsor=await request('/_staging/enterprise',{csrf:token,role:'advertiser'});
  if(sponsor.response.status!==303||sponsor.response.headers.get('location')!=='/my-setup')throw Error('Advertiser review login unavailable.');
  const overview=await request('/my-setup'),insights=await request('/advertiser/performance-insights'),marketing=await request('/advertiser/marketing-manager');
  if(overview.response.status!==200||!overview.html.includes('href="/advertiser/performance-insights"')||!overview.html.includes('href="/advertiser/marketing-manager"'))throw Error('Advertiser Overview navigation unavailable.');
  for(const result of [insights,marketing])if(result.response.status!==200||!result.html.includes('data-advertiser-workspace="v1"'))throw Error('Advertiser workspace unavailable.');
  checks.push({role:'advertiser',overview:overview.response.status,insights:insights.response.status,marketing:marketing.response.status});
  await request('/logout');
  return checks;
}
module.exports={mount,verifyEntry};
