'use strict';

const {h} = require('../workflow/view');

function emailHtml(text){
 const lines=text.split(/\r\n?|\n/).map(line=>{
  const escaped=h(line);
  if(!/^https?:\/\/[^\s<>"']+$/.test(line))return escaped;
  let url;
  try{url=new URL(line);}catch{return escaped;}
  return url.username||url.password?escaped:`<a href="${h(url.href)}">${escaped}</a>`;
 });
 return `<div>${lines.join('<br>')}</div>`;
}

module.exports = {emailHtml};
