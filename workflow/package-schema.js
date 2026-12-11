'use strict';
const {createHash}=require('node:crypto');
const version='006-native-campaign-placement-options';
const sql=`CREATE TABLE IF NOT EXISTS organization_campaign_placement_options (
 plan_id integer NOT NULL REFERENCES organization_campaign_plans(id),
 organization_id integer NOT NULL REFERENCES organizations(id),
 inventory_id integer NOT NULL REFERENCES organization_opportunities(id),
 location_id integer NOT NULL REFERENCES spaces(id),
 position integer NOT NULL CHECK(position IN (2,3)),
 inventory_snapshot jsonb NOT NULL,
 PRIMARY KEY(plan_id,position), UNIQUE(plan_id,inventory_id)
);`;
async function apply(c){
 const checksum=createHash('sha256').update(sql).digest('hex');
 const previous=(await c.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',[version])).rows[0];
 if(previous){if(previous.checksum!==checksum)throw Error('Placement options migration checksum changed.');return;}
 await c.query(sql);
 await c.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',[version,checksum]);
}
module.exports={sql,apply};
