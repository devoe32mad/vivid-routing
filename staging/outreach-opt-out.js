'use strict';
const {createHash,randomBytes}=require('node:crypto');
const path='/_staging/outreach/opt-out';
const tokenPattern=/^[a-f0-9]{64}$/;
const hash=token=>createHash('sha256').update(token).digest('hex');

function create(baseUrl){
 let base;
 try{base=new URL(baseUrl);}catch{return undefined;}
 if(base.username||base.password||
    !(base.protocol==='https:'||base.protocol==='http:'&&['127.0.0.1','[::1]'].includes(base.hostname)))return undefined;
 const prefix=base.origin+path+'#';
 const issue=()=>{
  const token=randomBytes(32).toString('hex');
  return {url:prefix+token,hash:hash(token)};
 };
 const receiptLink=body=>{
  const line=body.trimEnd().split(/\r?\n/).at(-1);
  return line.startsWith(prefix)&&tokenPattern.test(line.slice(prefix.length))?line:undefined;
 };
 function mount(app,{pool,transaction,provider}){
  const reply=(res,status,title,body,nonce)=>{
   res.set({
    'Cache-Control':'no-store',
    // The private gateway requires a same-origin form POST. Keep the origin
    // while withholding the page path. The token stays in the fragment and POST body.
    'Referrer-Policy':'strict-origin',
    'X-Robots-Tag':'noindex, nofollow',
    'X-Frame-Options':'DENY',
    'Content-Security-Policy':`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'; script-src ${nonce?`'nonce-${nonce}'`:"'none'"}`
   });
   res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Vivid</title><style>body{margin:0;background:#f4f7f5;color:#163039;font:18px/1.5 system-ui}main{max-width:560px;margin:10vh auto;padding:32px}button{padding:12px 18px;font:inherit;background:#146653;color:white;border:0;border-radius:8px}button:disabled{opacity:.45}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`);
  };
  app.get(path,(_req,res)=>{
   const nonce=randomBytes(24).toString('base64');
   // The URL fragment never reaches proxies or server logs. Submit the token in the confirmation body.
   reply(res,200,'Unsubscribe from sponsorship outreach',
    `<p>Confirm to stop future sponsorship outreach from the organization that sent this message.</p>
     <form method="post" action="${path}"><input type="hidden" name="token"><button name="confirm" value="yes" disabled>Confirm unsubscribe</button></form>
     <p id="missing-link" hidden>Open the complete unsubscribe link from your email to continue.</p>
     <noscript><p>Enable JavaScript and open the unsubscribe link again to confirm.</p></noscript>
     <script nonce="${nonce}">const token=location.hash.slice(1);if(/^[a-f0-9]{64}$/.test(token)){document.querySelector('input[name="token"]').value=token;document.querySelector('button').disabled=false;}else{document.getElementById('missing-link').hidden=false;}</script>`,nonce);
  });
  app.post(path,async(req,res)=>{
   const {token,confirm}=req.body||{};
   if(typeof token!=='string'||!tokenPattern.test(token)||confirm!=='yes'){
    return reply(res,400,'Confirmation required','<p>Reopen the complete link and confirm your choice.</p>');
   }
   try{
    await transaction(pool,q=>require('../workflow/outreach').optOutFromReceipt(q,provider,hash(token)));
    reply(res,200,'You’re unsubscribed','<p>This organization’s future sponsorship outreach to your address is blocked.</p>');
   }catch(error){
    if(error.status===404)return reply(res,404,'Link unavailable','<p>Use the unsubscribe link from the original email.</p>');
    console.error('Sandbox opt-out failed:',error.code||error.name);
    reply(res,503,'Unable to confirm your opt-out','<p>Open the link and try again.</p>');
   }
  });
 }
 return {issue,receiptLink,mount};
}

module.exports={create};
