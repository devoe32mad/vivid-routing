"use strict";
const {h,url}=require("./view");
const selected=(v,current)=>v===current?" selected":"";
function controls(p,available,apolloRecipient){
 const m=p.outreach_mode||"review",f=p.follow_up_mode||"manual",days=Number(p.follow_up_days||5);
 return `<section class="wf-panel"><h2>Choose how outreach runs</h2><div class="wf-grid">
 <label>Initial outreach<select name="outreach_mode"><option value="review"${selected("review",m)}>Review first — send manually</option><option value="automatic"${selected("automatic",m)}${available?"":" disabled"}>Autopilot — after review</option></select></label>
 <label>Follow-ups<select name="follow_up_mode"><option value="manual"${selected("manual",f)}>Manual follow-up</option><option value="automatic"${selected("automatic",f)}${available?"":" disabled"}>Automatic follow-up</option></select></label>
 <label>Follow-up interval<select name="follow_up_days">${[3,5,7,14].map(v=>`<option value="${v}"${selected(v,days)}>${v} days after initial outreach</option>`).join("")}</select></label></div>
 <p class="wf-muted">The two controls work independently. A reviewed plan always creates or links CRM records, even when CRM is hidden. Autopilot starts only after you review the complete message. A reply, recipient opt-out or closed opportunity stops automatic follow-ups.</p>
 ${available?`<p class="wf-notice"><strong>Private sandbox:</strong> ${apolloRecipient?'Follow-ups are simulated. The Apollo test requires a separate send confirmation.':'all delivery is simulated; no real email is sent.'}</p>`:'<p class="wf-notice">Email delivery is not connected. Review drafts here; automatic delivery remains unavailable.</p>'}</section>`;
}
const date=v=>v?new Date(v).toISOString().slice(0,16).replace("T"," ")+" UTC":"";
function apolloTestForm(s,p,csrf,recipient){
 return `<form method="post" action="${h(url(s,'/_staging/outreach/email-pilot'))}">
 <input type="hidden" name="plan_id" value="${p.id}"><input type="hidden" name="version" value="${p.version}">
 <input type="hidden" name="csrf" value="${h(csrf)}">
 <label><input type="checkbox" name="confirm" value="yes" required> Send one Apollo test email to ${h(recipient)}</label>
 <button name="provider" value="apollo-send">Send reviewed Apollo test</button></form>`;
}
function history(s,p,csrf,rows,available,apolloRecipient){
 if(!p.id)return "";
 const form=(action,label)=>`<form method="post" action="${h(url(s,'/org-campaign-plans/'+p.id+'/outreach'))}"><input type="hidden" name="csrf" value="${h(csrf)}"><input type="hidden" name="version" value="${p.version}"><label><input type="checkbox" name="confirm" value="yes" required> Confirm sandbox action</label><button name="action" value="${action}">${label}</button></form>`;
 const canAct=available&&s.canEdit&&p.outreach_mode;
 const buttons=canAct&&p.status==="Reviewed"&&!p.options_auto_filled&&!p.stopped_at&&!p.recipient_opted_out?[
 !p.initial_simulated_at&&p.outreach_mode!=="automatic"?form("initial","Simulate reviewed outreach"):"",
 p.initial_simulated_at&&!p.follow_up_simulated_at&&p.follow_up_mode!=="automatic"?form("follow_up","Simulate manual follow-up"):"",
 p.follow_up_due_at&&!p.follow_up_simulated_at?form("test_due","Test scheduled follow-up now"):"",
 p.initial_simulated_at?form("response","Record response & stop follow-ups"):""
 ].join(""):"";
 const optOut=canAct&&p.outreach_recipient&&!p.recipient_opted_out&&(p.initial_simulated_at||p.status==="Reviewed")
  ?`<div><p>Block future outreach to <strong>${h(p.outreach_recipient)}</strong> for this organization.</p>${form("opt_out","Record recipient opt-out")}</div>`:"";
 const apolloTest=apolloRecipient&&canAct&&s.canManage&&p.status==='Reviewed'&&p.follow_up_mode==='automatic'&&
  !p.initial_simulated_at&&!p.stopped_at&&!p.recipient_opted_out&&!p.options_auto_filled&&/@example\.invalid$/i.test(p.recipient_email||'')
  ?apolloTestForm(s,p,csrf,apolloRecipient):'';
 return `<section class="wf-panel"><h2>Outreach & follow-up status</h2>
 <p>Initial outreach: <strong>${p.initial_simulated_at?"Simulated — "+date(p.initial_simulated_at):"Not sent"}</strong></p>
 <p>Follow-up: <strong>${p.recipient_opted_out?"Stopped — recipient opted out":p.stopped_at?h("Stopped — "+p.stop_reason):p.follow_up_simulated_at?"Simulated — "+date(p.follow_up_simulated_at):p.follow_up_due_at?"Scheduled — "+date(p.follow_up_due_at):"Not scheduled"}</strong></p>
 ${p.recipient_opted_out?`<p class="wf-notice"><strong>${h(p.outreach_recipient)}</strong> is opted out of outreach from this organization.</p>`:""}
 ${available&&p.follow_up_mode==="automatic"&&!p.recipient_opted_out&&!p.stopped_at?'<p class="wf-muted">A single follow-up will be simulated at the scheduled time. Use the test button to check it immediately.</p>':""}
 ${rows.length?'<h3>Delivery history (simulation only)</h3>'+rows.map(r=>`<details style="margin:10px 0"><summary>${r.kind==="initial"?"Initial outreach":"Follow-up"} · Simulated · ${date(r.simulated_at)}</summary><p>To: ${h(r.recipient_email)}</p><strong>${h(r.subject)}</strong><pre style="white-space:pre-wrap;font:inherit">${h(r.body)}</pre>${r.opt_out_link?`<p><a href="${h(r.opt_out_link)}" target="_blank" rel="noopener noreferrer">Open recipient unsubscribe page</a></p>`:""}</details>`).join(""):""}
 ${available&&p.status==="Reviewed"&&!p.outreach_mode?'<p class="wf-muted">Save the reviewed plan to initialize its outreach preferences.</p>':""}<div class="wf-grid">${apolloTest}${buttons}${optOut}</div></section>`;
}
module.exports={controls,history,apolloTestForm};
