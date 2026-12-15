'use strict';
const {createHash}=require('node:crypto');
const version='007-native-outreach-opt-outs';
const sql=`CREATE TABLE IF NOT EXISTS staging_campaign_outreach_opt_outs (
 organization_id integer NOT NULL REFERENCES organizations(id),
 recipient_email text NOT NULL,
 source_plan_id integer NOT NULL REFERENCES organization_campaign_plans(id),
 actor_id integer NOT NULL REFERENCES users(id),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,recipient_email),
 CHECK(recipient_email<>'' AND recipient_email=LOWER(BTRIM(recipient_email)))
);`;
const recipientSql=`ALTER TABLE staging_campaign_outreach_opt_outs ALTER COLUMN actor_id DROP NOT NULL;
CREATE TABLE staging_campaign_outreach_opt_out_links (
 receipt_id bigint PRIMARY KEY REFERENCES organization_campaign_outreach_receipts(id),
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$')
);`;

async function apply(client){
 for(const [id,statement] of [[version,sql],['008-native-outreach-opt-out-links',recipientSql]]){
  const checksum=createHash('sha256').update(statement).digest('hex');
  const previous=(await client.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',[id])).rows[0];
  if(previous){
   if(previous.checksum!==checksum)throw Error('Outreach opt-out migration checksum changed.');
   continue;
  }
  await client.query(statement);
  await client.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',[id,checksum]);
 }
}

module.exports={apply};
