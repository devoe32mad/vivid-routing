'use strict';

const pages=['/org-campaign-builder','/org-funding','/org-sponsor-discovery'];
const positiveId=/^[1-9]\d{0,14}$/;

// Return only a known workspace path, rebuilding its query from the URL.
function destination(value,organizationId){
  if(typeof value!=='string'||value.length>2000||!pages.includes(value.split('?')[0]))return '';
  const target=new URL(value,'https://vivid.invalid');
  const org=target.searchParams.get('organization_id');
  if(!positiveId.test(org)||target.searchParams.getAll('organization_id').length!==1)return '';
  if(organizationId!=null&&String(organizationId)!==org)return '';
  return target.pathname+'?'+target.searchParams.toString();
}
function organizationLogin(target){
  const params=new URLSearchParams(target.split('?')[1]);
  return '/org-login?'+new URLSearchParams({organization_id:params.get('organization_id'),return_to:target});
}
function guard(req,res,next){
  if(['admin','super_admin'].includes(req.session?.user?.role)||req.session?.orgUser?.id||req.session?.ccpsReview||req.session?.hfhsReview||req.session?.rubberWorldReview)return next();
  const target=destination(req.originalUrl);
  res.set('Cache-Control','private, no-store');
  const signIn=target?organizationLogin(target):'/org-login';
  if(req.session?.user)return res.status(403).send('<p>This page requires organization access.</p><a href="'+require('./view').h(signIn)+'">Sign in to the organization portal</a>');
  return res.redirect(303,signIn);
}
function adminLogin(target){
  const safe=destination(target);
  return safe?'/login?'+new URLSearchParams({return_to:safe}):'/login';
}

function retryLogin(org,target){
  if(target)return organizationLogin(target);
  return positiveId.test(String(org))?'/org-login?organization_id='+org:'/org-login';
}
module.exports={pages,destination,guard,organizationLogin,adminLogin,retryLogin};
