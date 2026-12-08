'use strict';
const {createHash}=require('node:crypto');
const version='003-native-campaign-plans';
const sql=`CREATE TABLE IF NOT EXISTS organization_campaign_plans (
 id serial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 inventory_id integer NOT NULL REFERENCES organization_opportunities(id),
 advertiser_id integer NOT NULL REFERENCES advertisers(id), location_id integer NOT NULL REFERENCES spaces(id),
 owner_user_id integer NOT NULL REFERENCES users(id),
 sales_opportunity_id integer REFERENCES advertiser_sales_opportunities(id), task_id integer REFERENCES advertiser_relationship_tasks(id),
 inventory_snapshot jsonb NOT NULL, quoted_price numeric(12,2), estimated_total numeric(12,2), pricing_unit text NOT NULL DEFAULT '',
 term_length integer, term_unit text NOT NULL DEFAULT '',
 recipient_email text NOT NULL DEFAULT '', email_subject text NOT NULL DEFAULT '', email_body text NOT NULL DEFAULT '',
 due_date date, status text NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft','Reviewed')),
 version integer NOT NULL DEFAULT 1, created_by integer NOT NULL REFERENCES users(id), updated_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(quoted_price IS NULL OR quoted_price>=0), CHECK(estimated_total IS NULL OR estimated_total>=0), CHECK(term_length IS NULL OR term_length BETWEEN 1 AND 1200),
 UNIQUE(organization_id,inventory_id,advertiser_id)
);
CREATE TABLE IF NOT EXISTS organization_campaign_plan_activity (
 id bigserial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 plan_id integer NOT NULL REFERENCES organization_campaign_plans(id), version integer NOT NULL,
 actor_id integer NOT NULL REFERENCES users(id), action text NOT NULL, snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(plan_id,version)
);`;
async function apply(c){const checksum=createHash('sha256').update(sql).digest('hex');const previous=(await c.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',[version])).rows[0];if(previous){if(previous.checksum!==checksum)throw Error('Campaign migration checksum changed.');return;}await c.query(sql);await c.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',[version,checksum]);}
module.exports={apply,sql};
