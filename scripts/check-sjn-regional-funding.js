'use strict';
// Run explicitly from the native service environment to check the full provider path.
const {Pool} = require('pg');
const {formDefaults} = require('../workflow/discovery-location');
const funding = require('../workflow/funding-search');

async function check() {
  const pool = new Pool({connectionString:process.env.DATABASE_URL, ssl:{rejectUnauthorized:false}});
  let defaults;
  try {
    defaults = await formDefaults(pool.query.bind(pool),{organizationId:23,locationIds:[44]},{space_id:44},{campusFirst:true});
  } finally {
    await pool.end();
  }
  for (const level of ['local','state']) {
    try {
      const input = funding.criteria({level,project:'Youth arts and after-school education in Collier County',applicant:'Private Catholic high school'}, defaults);
      const rows = await funding.find(input);
      console.log('SJN funding check '+JSON.stringify({level,market:input.market,programs:rows.map(p=>({title:p.title,url:p.url}))}));
    } catch {
      console.error('SJN funding check failed for '+level);
      process.exitCode=1;
    }
  }
}
check().catch(()=>{ console.error('SJN funding check could not read the campus');process.exitCode=1; });
