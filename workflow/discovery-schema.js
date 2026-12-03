'use strict';
const {createHash}=require('node:crypto');
const version='004-scoped-sponsor-discovery';
const sql=`CREATE TABLE organization_sponsor_searches (
 id serial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 inventory_id integer NOT NULL REFERENCES organization_opportunities(id), location_id integer NOT NULL REFERENCES spaces(id),
 request_key text NOT NULL, provider text NOT NULL, mode text NOT NULL CHECK(mode IN ('live','sample')),
 criteria jsonb NOT NULL, status text NOT NULL CHECK(status IN ('Running','Complete','Failed')),
 result_count integer NOT NULL DEFAULT 0, error_message text NOT NULL DEFAULT '',
 created_by integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 UNIQUE(organization_id,request_key)
);
CREATE TABLE organization_sponsor_candidates (
 id serial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 inventory_id integer NOT NULL REFERENCES organization_opportunities(id), location_id integer NOT NULL REFERENCES spaces(id),
 provider text NOT NULL, provider_id text NOT NULL, mode text NOT NULL CHECK(mode IN ('live','sample')),
 facts jsonb NOT NULL, first_search_id integer NOT NULL REFERENCES organization_sponsor_searches(id),
 last_search_id integer NOT NULL REFERENCES organization_sponsor_searches(id),
 advertiser_id integer REFERENCES advertisers(id), plan_id integer REFERENCES organization_campaign_plans(id),
 version integer NOT NULL DEFAULT 1, reviewed_by integer REFERENCES users(id), reviewed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(organization_id,inventory_id,location_id,provider,provider_id)
);
CREATE TABLE organization_outreach_proposals (
 id serial PRIMARY KEY, organization_id integer NOT NULL REFERENCES organizations(id),
 plan_id integer NOT NULL REFERENCES organization_campaign_plans(id), plan_version integer NOT NULL,
 input_hash text NOT NULL, provider text NOT NULL, mode text NOT NULL CHECK(mode IN ('live','sample')),
 status text NOT NULL CHECK(status IN ('Running','Complete','Failed','Applied')), content jsonb,
 error_message text NOT NULL DEFAULT '', created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, applied_by integer REFERENCES users(id),
 UNIQUE(plan_id,plan_version)
);`;
async function apply(c){const checksum=createHash('sha256').update(sql).digest('hex'),previous=(await c.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',[version])).rows[0];if(previous){if(previous.checksum!==checksum)throw Error('Discovery migration checksum changed.');return;}await c.query(sql);await c.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',[version,checksum]);}
module.exports={apply,sql};
