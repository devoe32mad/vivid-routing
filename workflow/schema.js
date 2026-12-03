'use strict';
const {createHash}=require('node:crypto');
const version='002-native-workflow-settings';
const sql=`CREATE TABLE IF NOT EXISTS organization_workflow_settings (
 organization_id integer PRIMARY KEY REFERENCES organizations(id),
 crm_enabled boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1,
 updated_by integer REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organization_workflow_settings_audit (
 id bigserial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 crm_enabled boolean NOT NULL, version integer NOT NULL, updated_by integer NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(organization_id,version)
);`;
async function apply(client){
 const checksum=createHash('sha256').update(sql).digest('hex');
 // Called inside the guarded staging bootstrap transaction; no startup production DDL.
 const previous=(await client.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',[version])).rows[0];
 if(previous){if(previous.checksum!==checksum)throw Error('Workflow migration checksum changed.');return;}
 await client.query(sql);
 await client.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',[version,checksum]);
}
module.exports={apply,sql};
