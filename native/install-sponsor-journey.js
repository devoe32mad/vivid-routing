'use strict';
// Integrate with the native request confirmation and approval transactions.
function replace(source,before,after){
 if(source.split(before).length!==2)throw Error('Sponsor journey boundary changed: '+before.slice(0,55));
 return source.replace(before,()=>after);
}
function install(source){
 const anchor='      const opportunityExperience =\n        getMarketplaceProgramExperience(\n          opportunity\n        );';
 source=replace(source,anchor,anchor+`
      const journey = require("./workflow/sponsor-journey");
      const showSponsorChoices = journey.isSchool(organization.id,organization.slug);
      if (showSponsorChoices) {
        if (await journey.openPlacement(q,req,res,organization,location,opportunity)) return;
        opportunityExperience.formHeading = "Become a sponsor";
        opportunityExperience.requestIntro = "Choose a sponsorship or ask SJN a question about this placement.";
      }`);
 const original='                  <a\n                    href="#sponsor-form"';
 source=replace(source,original,'                  ${showSponsorChoices ? \x60<style>.summary-card a.continue-button,.continue-button.sjn-action,#sponsor-form button[type=submit]{background:#174db3!important;color:#fff!important}.sjn-action{display:block;text-align:center;width:100%;margin-top:12px;box-sizing:border-box}.sjn-action:focus-visible{outline:3px solid #e59323;outline-offset:2px}</style><a class="continue-button sjn-action" href="${journey.pathFor(location.id,opportunity.id)}/inquiry">Ask a question</a>\x60 : ""}\n'+original);
 source=replace(source,'href="#sponsor-form"\n                    class="continue-button"','href="#sponsor-form"\n                    class="continue-button ${showSponsorChoices ? \'sjn-action\' : \'\'}"');
 const begin='      const insertResult = await q(\x60\n        INSERT INTO organization_advertising_requests (';
 const end='const requestReference =\n  `${organization.slug.toUpperCase()}-${String(';
 const idx=source.indexOf(begin),endIdx=source.indexOf(end,idx);
 if(idx<0||endIdx<idx)throw Error('Native sponsorship request transaction moved.');
 const legacy=source.slice(idx,endIdx);
 const store=legacy.replace('const insertResult = await q(','const insertResult = await write(').replace('await q(\x60\n  UPDATE organization_opportunities','await write(\x60\n  UPDATE organization_opportunities');
 if(store.includes('await q('))throw Error('Unscoped sponsorship request write.');
 source=replace(source,legacy,`      const storeRequest = async write => {
${store}
        return requestId;
      };
      const journey = require("./workflow/sponsor-journey");
      let pilotRecipientOnly = false;
      let requestId;
      if (journey.isSchool(organization.id,organization.slug)) {
        const result = await require("./workflow/routes").transaction(pool,async write => {
          const item = await journey.placement(write,location.id,opportunity.id,true);
          const requestId = await storeRequest(write);
          const linked = await journey.linkRequest(write,item,journey.sessionJourney(req,item.id),
            {name:contactName,business:businessName,email:email.trim().toLowerCase()},requestId);
          return {requestId,linked};
        });
        requestId = result.requestId;
        journey.sessionJourney(req,opportunity.id).id = result.linked.id;
        pilotRecipientOnly = result.linked.pilot;
      } else {
        requestId = await storeRequest(q);
      }
`);
 const recipients='requestRecipientsResult.rows\n    .map(row => row.email)\n    .filter(Boolean)';
 source=replace(source,recipients,'pilotRecipientOnly ? ["mike@vividspots.com"] : '+recipients);
 const confirmed='      await client.query("COMMIT");\n\n      const setupUrl =';
 source=replace(source,confirmed,'      await require("./workflow/sponsor-journey").approve(client,organizationId,requestId);\n'+confirmed);
 const filter='              <form\n                method="GET"\n                action="/org-performance"';
 source=replace(source,filter,'              ${Number(organizationId)===23?\x60<p><a href="/org-sponsor-performance?organization_id=23${selectedLocationId?"&amp;location_id="+Number(selectedLocationId):""}">View sponsor response performance</a></p>\x60:""}\n'+filter);
 return source;
}
module.exports={install};
