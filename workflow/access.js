'use strict';
const fail=(message,status=403)=>Object.assign(Error(message),{status});
const id=value=>{if(!/^\d+$/.test(String(value||''))||!Number.isSafeInteger(Number(value))||Number(value)<1)throw fail('Choose a valid record.',400);return Number(value);};
// Re-read membership and user status on each request; assignments never grant access.
async function access(req,q,explicitOrg){
 const session=req.session||{};
 if(session.ccpsReview||session.hfhsReview||session.rubberWorldReview)throw fail('Use an organization login.');
 const platform=['super_admin','admin'].includes(session.user?.role);
 if(!platform&&!session.orgUser?.id)throw fail('Sign in to your organization to continue.');
 const actor=id(platform?session.user.id:session.orgUser?.id);
 const user=(await q("SELECT id,role FROM users WHERE id=$1 AND COALESCE(account_status,'active')='active'",[actor])).rows[0];
 if(!user||(platform&&!['super_admin','admin'].includes(user.role)))throw fail('Your account does not have active access.');
 const org=id(platform?(explicitOrg||req.query.organization_id||req.body?.organization_id||session.orgUser?.organization_id):session.orgUser?.organization_id);
 for(const v of [explicitOrg,req.query.organization_id,req.body?.organization_id])if(v!==undefined&&id(v)!==org)throw fail('Organization access denied.');
 const organization=(await q("SELECT id,name,(to_jsonb(organizations)->>'sponsor_discovery_enabled')::boolean AS sponsor_discovery FROM organizations WHERE id=$1 AND COALESCE(is_active,true)",[org])).rows[0];
 if(!organization)throw fail('Organization unavailable.');
 const member=platform?null:(await q('SELECT role FROM organization_users WHERE organization_id=$1 AND user_id=$2 AND COALESCE(is_active,true)',[org,actor])).rows[0];
 if(!platform&&!member)throw fail('Your organization membership is no longer active.');
 const role=platform?'super_admin':String(member.role).toLowerCase();
 const wide=['super_admin','owner','organization_admin','district_admin'].includes(role);
 const locations=(await q(`SELECT s.id,s.name FROM spaces s WHERE s.organization_id=$1 AND NOT COALESCE(s.is_archived,false) AND ($2::boolean OR EXISTS(SELECT 1 FROM location_users l WHERE l.organization_id=s.organization_id AND l.space_id=s.id AND l.user_id=$3 AND COALESCE(l.is_active,true))) ORDER BY s.name,s.id`,[org,wide,actor])).rows;
 const allowed=locations.map(l=>Number(l.id)),selected=req.query.location_id?id(req.query.location_id):null;
 if(selected&&!allowed.includes(selected))throw fail('Location access denied.');
 return {sponsorDiscovery:organization.sponsor_discovery===true,organizationId:org,organizationName:organization.name,actor,role,isPlatformAdmin:platform,platformRole:platform?user.role:null,hasOrganizationWideAccess:wide,canEdit:wide||role==='location_manager',canManage:wide,allowedLocationIds:allowed,locationIds:selected?[selected]:allowed,selectedLocationId:selected,locations,dataset:'live'};
}
module.exports={access,fail,id};
