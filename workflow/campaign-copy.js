'use strict';
// One outreach message, up to three individual placement alternatives.
// URLs are generated solely from configured origin and saved organization slug.
function marketplace(slug,base=process.env.BASE_URL){
 if(!slug||!base)return '';
 try{const u=new URL(base);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return '';return u.origin+'/advertise/'+encodeURIComponent(slug);}catch{return '';}
}
function placement(i,market,quote){
 return {id:i.id,title:i.title,location:i.location_name,description:String(i.description||'').slice(0,1200),price:quote?quote.quoted_price:i.price,billing:quote?quote.pricing_unit:i.pricing_unit,term:quote?quote.term_length:i.suggested_term_length,unit:quote?quote.term_unit:i.suggested_term_unit,link:market?market+'/location/'+i.space_id+'/opportunity/'+i.id:''};
}
// This pure function also runs in the browser to update the preview.
function block(items,market){
 const currency=n=>n==null||n===''?'Pricing to be confirmed':Number(n).toLocaleString('en-US',{style:'currency',currency:'USD'});
 const benefits=[
  '• Build visibility while supporting our organization.',
  '• After approval and onboarding, manage placement details and artwork in your Vivid advertiser portal.',
  '• See recorded scans for placements with active QR codes.',
  '• With eligible Vivid Performance features, update deals anytime using the same printed QR code. Schedule offers to switch automatically by time of day, day of the week, or event date so people have a timely reason to act when they scan.',
  '• See which offers drive clicks and tracked conversions, review performance reports and insights, and manage online campaigns. Performance features depend on your plan and tracking setup.'
 ].join('\n');
 return 'SPONSORSHIP OPTIONS\n'+(items.length>1?'These are individual options to compare, not a combined package price.\n':'')+'\n'+items.map(i=>'• '+i.title+' — '+i.location+'\n  '+currency(i.price)+(i.billing&&i.price!=null&&i.price!==''?' '+i.billing:'')+' · '+(i.term&&i.unit?i.term+' '+(Number(i.term)===1?i.unit.replace(/s$/i,''):i.unit):'Term to be confirmed')+(i.description?'\n  '+i.description:'')+(i.link?'\nView '+i.title+' →\n'+i.link:'')).join('\n\n')+'\n\nHOW YOUR BUSINESS COULD BENEFIT\n\n'+benefits+(market?'\n\nVIEW ALL AVAILABLE SPONSORSHIP OPPORTUNITIES →\n'+market:'')+'\n\nAvailability, prices, terms and eligible features are subject to confirmation.';
}
function merge(body,items,market){
 const normalized=body.replace(/\r\n?/g,'\n');
 const generated=block(items,market);
 const section=/(^|\n\n?)SPONSORSHIP OPTIONS\n[\s\S]*?\nAvailability, prices, terms and eligible features are subject to confirmation\.(?=\n|$)/g;
 let replaced=false;
 const updated=normalized.replace(section,(_match,separator)=>{
  if(replaced)return '';
  replaced=true;
  return separator+generated;
 });
 return replaced?updated:normalized.trimEnd()+'\n\n'+generated;
}
function draft(s,a,items,market){
 return {email_subject:('Sponsorship '+(items.length>1?'opportunities':'opportunity')+' at '+s.organizationName).slice(0,200),email_body:'Hello '+(a.contact_name||a.name+' team')+',\n\nWe would like to invite your business to explore sponsorship at '+s.organizationName+'.\n\n'+block(items,market)+'\n\nWould you be interested in learning more about '+(items.length>1?'one of these options':'this opportunity')+'?\n\nThank you,\n'+s.organizationName};
}
module.exports={marketplace,placement,block,merge,draft};
