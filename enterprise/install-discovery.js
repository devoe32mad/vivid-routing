'use strict';

// Keep the address beside the native organization record through both supported
// account-creation paths, including edits made after onboarding.
function install(source) {
  function change(before,after,count=1) {
    if(source.split(before).length!==count+1)throw Error('Organization address integration point changed: '+before.slice(0,55));
    source=source.split(before).join(after);
  }
  const field='<label>Organization address</label><input name="sponsor_discovery_address" maxlength="300" placeholder="Street address, city, state and postal code"';
  change('placeholder="School District, Chamber, Hotel, Media Company, etc."\n                    />','placeholder="School District, Chamber, Hotel, Media Company, etc."\n                    />'+field+' />');
  change('<input name="organization_type" placeholder="School, District, Gym, Hotel, Retail, Venue, etc." />','<input name="organization_type" placeholder="School, District, Gym, Hotel, Retail, Venue, etc." />'+field+' />');
  change('<input name="organization_type" value="${org.organization_type || ""}" />','<input name="organization_type" value="${org.organization_type || ""}" />'+field+' value="${require(\'./workflow/view\').h(org.sponsor_discovery_address)}" />');
  change('                contact_email,\n                is_active\n              )','                contact_email,\n                sponsor_discovery_address,\n                is_active\n              )');
  change('                $5,\n                true\n              )','                $5,\n                $6,\n                true\n              )');
  change('              organizationType || "",\n              name || "",\n              email','              organizationType || "",\n              name || "",\n              email, String(req.body.sponsor_discovery_address || "").trim().slice(0,300)');
  change('        notes\n      )\n      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)\nRETURNING id','        notes, sponsor_discovery_address\n      )\n      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)\nRETURNING id');
  change('      req.body.notes || ""\n    ]);\nawait q(', '      req.body.notes || "", String(req.body.sponsor_discovery_address || "").trim().slice(0,300)\n    ]);\nawait q(');
  const start=source.indexOf('app.post("/admin/edit-organization/:id"'),end=source.indexOf('app.get(',start+10);
  if(start<0||end<0)throw Error('Organization edit route boundary changed');
  let route=source.slice(start,end);
  const replace=(old,updated)=>{if(route.split(old).length!==2)throw Error('Organization edit integration point changed');route=route.replace(old,()=>updated);};
  route=route.replace('is_active = $8,','is_active = $8, sponsor_discovery_address=COALESCE($10,sponsor_discovery_address),');
  const second=route.lastIndexOf('is_active = $8,');route=route.slice(0,second)+route.slice(second).replace('is_active = $8,','is_active = $8, sponsor_discovery_address=COALESCE($12,sponsor_discovery_address),');
  const value='req.body.sponsor_discovery_address === undefined ? null : String(req.body.sponsor_discovery_address).trim().slice(0,300)';
  replace('            orgId\n          ]','            orgId, '+value+'\n          ]');
  replace('            currentUser.id\n          ]','            currentUser.id, '+value+'\n          ]');
  return source.slice(0,start)+route+source.slice(end);
}
module.exports={install};
