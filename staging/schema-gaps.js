'use strict';
// Staging-only compatibility additions. These nullable fields were present in
// the read-only production schema audit but absent from native initDb DDL.
// This is not a production migration or a complete copy of production constraints.
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {parse}=require('acorn');
const columns={
  campaign_destinations:{website_click_key:'text'},
  campaigns:{placement_id:'integer',offer:'text',revenue_per_conversion:'integer'},
  organization_advertising_requests:{reviewed_at:'timestamptz',reviewed_by:'bigint',approval_notes:'text',created_vivid_advertiser_id:'bigint'},
  organization_opportunities:{opportunity_group:'text',placement:'text',available_from:'date',available_until:'date',photo_path:'text'},
  organizations:{slug:'text',public_heading:'text',public_description:'text',public_logo_url:'text'},
  spaces:{customer_id:'integer',description:'text',host_name:'text'},
  users:{customer_id:'integer'}
};
function statements() {
  const result=[];
  for(const [table,fields] of Object.entries(columns))for(const [field,type]of Object.entries(fields))result.push(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${field} ${type}`);
  // Reuse the existing campaign brief schema without executing its request handlers.
  const source=fs.readFileSync(path.join(__dirname,'../marketplace-campaign-builder-routes.js'),'utf8');
  function walk(node,inSchema=false){
    if(!node||typeof node!=='object')return;
    inSchema=inSchema||(node.type==='FunctionDeclaration'&&node.id.name==='ensureSchema');
    if(inSchema&&node.type==='CallExpression'&&node.callee.name==='q'){
      const arg=node.arguments[0];
      if(arg?.type!=='TemplateLiteral'||arg.expressions.length)throw Error('Campaign brief schema changed.');
      const sql=arg.quasis[0].value.cooked;
      if(!/^\s*(CREATE TABLE|CREATE INDEX|ALTER TABLE)\b/.test(sql))throw Error('Unexpected campaign brief initializer.');
      result.push(sql);
    }
    for(const value of Object.values(node))if(Array.isArray(value))value.forEach(n=>walk(n,inSchema));else if(value&&typeof value==='object')walk(value,inSchema);
  }
  walk(parse(source,{ecmaVersion:'latest'}));
  if(result.length!==28)throw Error('Staging schema additions changed; review the migration.');
  return result;
}
async function apply(client){
  const sql=statements(), checksum=createHash('sha256').update(sql.join('\n')).digest('hex');
  await client.query('CREATE TABLE IF NOT EXISTS vivid_staging_schema_migrations(id text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  const prior=(await client.query('SELECT checksum FROM vivid_staging_schema_migrations WHERE id=$1',['001-native-schema-gaps'])).rows[0];
  if(prior){if(prior.checksum!==checksum)throw Error('Applied staging schema migration changed.');return;}
  for(const statement of sql)await client.query(statement);
  await client.query('INSERT INTO vivid_staging_schema_migrations(id,checksum) VALUES($1,$2)',['001-native-schema-gaps',checksum]);
}
module.exports={apply,statements};
