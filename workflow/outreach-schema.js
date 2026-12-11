"use strict";
const {createHash}=require("node:crypto");
const version="005-native-campaign-outreach";
const sql=`CREATE TABLE IF NOT EXISTS organization_campaign_outreach (
 plan_id integer PRIMARY KEY REFERENCES organization_campaign_plans(id),
 organization_id integer NOT NULL REFERENCES organizations(id),
 outreach_mode text NOT NULL DEFAULT 'review' CHECK(outreach_mode IN ('review','automatic')),
 follow_up_mode text NOT NULL DEFAULT 'manual' CHECK(follow_up_mode IN ('manual','automatic')),
 follow_up_days integer NOT NULL DEFAULT 5 CHECK(follow_up_days IN (3,5,7,14)),
 initial_simulated_at timestamptz, follow_up_due_at timestamptz, follow_up_simulated_at timestamptz,
 stopped_at timestamptz, stop_reason text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organization_campaign_outreach_receipts (
 id bigserial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 plan_id integer NOT NULL REFERENCES organization_campaign_plans(id),
 kind text NOT NULL CHECK(kind IN ('initial','follow_up')),
 mode text NOT NULL CHECK(mode='simulation'), plan_version integer NOT NULL,
 recipient_email text NOT NULL, subject text NOT NULL, body text NOT NULL,
 simulated_at timestamptz NOT NULL DEFAULT now(), actor_id integer REFERENCES users(id),
 UNIQUE(plan_id,kind)
);`;
async function apply(c){
 const checksum=createHash("sha256").update(sql).digest("hex");
 const previous=(await c.query("SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1",[version])).rows[0];
 if(previous){if(previous.checksum!==checksum)throw Error("Outreach migration checksum changed.");return;}
 await c.query(sql);
 await c.query("INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)",[version,checksum]);
}
module.exports={sql,apply};
