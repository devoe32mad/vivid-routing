'use strict';
const {randomUUID}=require('node:crypto');
const {id,fail}=require('./access');
const {h}=require('./view');
const journey=require('./sponsor-journey');

function screen(title,body){
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · SJN</title><style>
 *{box-sizing:border-box}body{margin:0;color:#122942;background:#f5f8fc;font:16px/1.55 system-ui,sans-serif}main{max-width:42rem;margin:4vw auto;padding:1.25rem}section{margin-top:1rem;padding:clamp(1rem,4vw,2.5rem);background:white;border:1px solid #d1dce8;border-radius:14px}a{color:#194ea9}h1{line-height:1.18}label{display:block;font-weight:650;margin:1rem 0}input,textarea{width:100%;margin-top:.3rem;padding:.65rem;border:1px solid #8295aa;border-radius:6px;font:inherit}button{background:#174db3;color:white;padding:.8rem 1.25rem;border:0;border-radius:8px;font:inherit;font-weight:650;cursor:pointer}:focus-visible{outline:3px solid #e59323;outline-offset:2px}</style></head><body><main>${body}</main></body></html>`;
}
function readForm(body){
 const value=(key,max,optional=false)=>{
  const v=typeof body[key]==='string'?body[key].trim():'';
  if((!optional&&!v)||v.length>max)throw fail('Check your name, email and question before submitting.',400);
  return v;
 };
 const email=value('email',254).toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail('Enter a valid email address.',400);
 return {person:{name:value('name',120),business:value('business',160,true),email},question:value('question',1200)};
}
function mount(app,{q,pool,token,checkToken,transaction,handle}){
 const path='/advertise/'+journey.schoolSlug+'/location/:locationId/opportunity/:opportunityId/inquiry';
 app.get(path,handle(async(req,res)=>{
  const item=await journey.placement(q,id(req.params.locationId),id(req.params.opportunityId));
  const visit=journey.sessionJourney(req,item.id);
  const submission=randomUUID();
  visit.forms=[...(visit.forms||[]).slice(-5),submission];
  const back=journey.pathFor(item.space_id,item.id);
  res.send(screen('Ask a question',`<a href="${back}">← Back to placement</a><section><p>Saint John Neumann High School</p><h1>Ask a question</h1><p>${h(item.title)} · ${h(item.campus)}</p><form method="post" action="${back}/inquiry"><input type="hidden" name="csrf" value="${h(token(req))}"><input type="hidden" name="submission" value="${submission}"><label>Your name<input name="name" autocomplete="name" maxlength="120" required></label><label>Email address<input type="email" name="email" autocomplete="email" maxlength="254" required></label><label>Business name (optional)<input name="business" autocomplete="organization" maxlength="160"></label><label>Your question<textarea name="question" rows="5" maxlength="1200" required></textarea></label><button type="submit">Send question</button></form></section>`));
 }));
 app.post(path,handle(async(req,res)=>{
  checkToken(req);
  const campus=id(req.params.locationId),placement=id(req.params.opportunityId);
  const visit=journey.sessionJourney(req,placement),submission=req.body.submission;
  if(!visit.forms?.includes(submission))throw fail('Open the question form again before submitting.',403);
  const {person,question}=readForm(req.body);
  const savedId=await transaction(pool,async write=>{
   const item=await journey.placement(write,campus,placement);
   return journey.saveQuestion(write,item,visit,person,submission,question);
  });
  if(savedId)visit.id=savedId;
  res.redirect(303,journey.pathFor(campus,placement)+'/inquiry/received');
 }));
 app.get(path+'/received',handle(async(req,res)=>{
  const back=journey.pathFor(id(req.params.locationId),id(req.params.opportunityId));
  res.send(screen('Question received',`<section><h1>Question received</h1><p>SJN’s sponsorship team can reply using the email address you provided. The placement remains available for sponsorship.</p><a href="${back}">Return to placement</a></section>`));
 }));
}
module.exports={mount};
