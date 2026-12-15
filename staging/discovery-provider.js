'use strict';
const {normalize,proposal}=require('../workflow/discovery-providers');
// Only composed staging injects this adapter. Native production never mounts it.
function create(q,{baseUrl=process.env.BASE_URL}={}){async function check(){const marker=(await q("SELECT marker FROM vivid_synthetic_staging WHERE id=1")).rows[0];if(marker?.marker!=='synthetic-only-v1')throw Error('Sample provider requires marked synthetic staging.');}
 return {
  outreach:{name:'staging-fixture',mode:'sample',optOut:require('./outreach-opt-out').create(baseUrl)},
  companies:{name:'staging-fixture',mode:'sample',async search(){await check();return normalize([
   {provider_id:'sample-dental-1',name:'Sample Discovery Company',business_type:'Dental services',headquarters:'Fictional test city',website:'https://dental.example.invalid/',description:'Fictional company used to test sponsor review.'},
   {provider_id:'sample-food-2',name:'Sample Discovery Company',business_type:'Restaurants',headquarters:'Fictional test city',website:'https://food.example.invalid/',description:'A separate fictional company with the same name.'}
  ]);}},
  drafts:{name:'staging-fixture',mode:'sample',async generate(facts){await check();return proposal({subject:'Sample suggestion: '+facts.placement.title,body:facts.current_draft.body+'\n\nThis is a sample suggestion for workflow testing.',review_notes:['Fictional sample: no AI provider was called.','Verify the contact and all quoted terms before outreach.'],model:'fixed-sample',response_id:'sample-plan-version-'+facts.version});}}
 };
}
module.exports={create};
