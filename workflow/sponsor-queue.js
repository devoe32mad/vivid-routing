'use strict';

const {randomUUID,createHash} = require('node:crypto');
const {fail} = require('./access');
const directory = require('./local-directory');
const {normalize} = require('./discovery-providers');

const readyTarget = 25;
const reserveFloor = 5;
const batchSize = 25;
const radius = 10;
const scope = 'organization_id=$1 AND location_id=$2 AND origin=$3';

function key(s, placement, address) {
  return [s.organizationId, placement.space_id, address.trim().replace(/\s+/g,' ').toLowerCase()];
}

async function install(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS organization_sponsor_queues (
    organization_id integer NOT NULL REFERENCES organizations(id), location_id integer NOT NULL REFERENCES spaces(id),
    origin text NOT NULL, enabled boolean NOT NULL DEFAULT true, lease uuid, lease_until timestamptz,
    checked_at timestamptz, next_check timestamptz, last_error boolean NOT NULL DEFAULT false,
    PRIMARY KEY(organization_id,location_id,origin))`);
  await client.query(`CREATE TABLE IF NOT EXISTS organization_sponsor_queue_entries (
    organization_id integer NOT NULL, location_id integer NOT NULL, origin text NOT NULL,
    provider_id text NOT NULL, position bigserial NOT NULL, facts jsonb NOT NULL,
    status text NOT NULL CHECK(status IN ('ready','reserve','planned','skipped')),
    PRIMARY KEY(organization_id,location_id,origin,provider_id),
    FOREIGN KEY(organization_id,location_id,origin) REFERENCES organization_sponsor_queues(organization_id,location_id,origin))`);
}

async function state(q,k) {
  const settings=(await q('SELECT enabled,checked_at,last_error FROM organization_sponsor_queues WHERE '+scope,k)).rows[0];
  const {rows:[entries]}=await q(`SELECT coalesce(jsonb_agg(jsonb_build_object('provider_id',provider_id,'facts',facts)
    ORDER BY position) FILTER(WHERE status='ready'),'[]'::jsonb) AS ready,
    count(*) FILTER(WHERE status='reserve')::int AS reserve FROM organization_sponsor_queue_entries
    WHERE ${scope} AND status IN ('ready','reserve')`,k);
  return {enabled:settings?.enabled!==false,checked:settings?.checked_at,error:settings?.last_error===true,
    ready:entries.ready,reserve:entries.reserve};
}

async function lock(q,k) {
  await q('INSERT INTO organization_sponsor_queues(organization_id,location_id,origin) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',k);
  return (await q(`SELECT *,coalesce(lease_until>now(),false) AS busy,coalesce(next_check>now(),false) AS cooling
    FROM organization_sponsor_queues WHERE ${scope} FOR UPDATE`,k)).rows[0];
}

async function promote(q,k) {
  await q(`UPDATE organization_sponsor_queue_entries SET status='ready'
    WHERE ${scope} AND provider_id IN (
      SELECT provider_id FROM organization_sponsor_queue_entries WHERE ${scope} AND status='reserve' ORDER BY position
      LIMIT (SELECT greatest(0,$4::int-count(*)::int) FROM organization_sponsor_queue_entries WHERE ${scope} AND status='ready'))`,[...k,readyTarget]);
}

async function begin(q,k,action,providerId) {
  const current=await lock(q,k);
  if(action==='pause'){
    await q('UPDATE organization_sponsor_queues SET enabled=false,lease=NULL,lease_until=NULL WHERE '+scope,k);
    return;
  }
  if(action==='resume')await q('UPDATE organization_sponsor_queues SET enabled=true WHERE '+scope,k);
  if(action==='skip'){
    const result=await q(`UPDATE organization_sponsor_queue_entries SET status='skipped'
      WHERE ${scope} AND provider_id=$4 AND status IN ('ready','skipped') RETURNING provider_id`,[...k,providerId]);
    if(!result.rows.length)throw fail('This business is no longer ready. Refresh the queue.',409);
  }
  if(!current.enabled && action!=='resume' && action!=='check')return;
  await promote(q,k);
  const {rows:[counts]}=await q(`SELECT count(*)::int AS active,count(*) FILTER(WHERE status='reserve')::int AS reserve
    FROM organization_sponsor_queue_entries WHERE ${scope} AND status IN ('ready','reserve')`,k);
  if(counts.reserve>=reserveFloor||current.busy||(current.cooling&&action!=='check'))return;
  const excluded=(await q(`SELECT provider_id FROM organization_sponsor_queue_entries WHERE ${scope}
    UNION SELECT provider_id FROM organization_sponsor_candidates WHERE organization_id=$1 AND location_id=$2
    AND provider='local-directory' AND plan_id IS NOT NULL`,k)).rows.map(r=>r.provider_id);
  const lease=randomUUID();
  await q(`UPDATE organization_sponsor_queues SET lease=$4,lease_until=now()+interval '2 minutes' WHERE ${scope}`,[...k,lease]);
  return {lease,excluded,limit:readyTarget+batchSize-counts.active};
}

async function fetchBatch(address,job) {
  const criteria={allLocal:true,location:address,radius,limit:job.limit};
  const hits=await directory.search(criteria,fetch,new Set(job.excluded));
  const rows=[];
  for(let i=0;i<hits.length;i+=batchSize){
    const batch=hits.slice(i,i+batchSize).map(r=>({...r.facts,provider_id:r.provider_id}));
    rows.push(...normalize(batch,'local-directory'));
  }
  return rows;
}

async function finish(q,k,job,rows) {
  const current=await lock(q,k);
  if(current.lease!==job.lease)return;
  if(rows){
    await q(`INSERT INTO organization_sponsor_queue_entries(organization_id,location_id,origin,provider_id,facts,status)
      SELECT $1,$2,$3,hit->>'provider_id',hit->'facts','reserve' FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS x(hit,rank)
      WHERE NOT EXISTS (SELECT 1 FROM organization_sponsor_candidates c WHERE c.organization_id=$1 AND c.location_id=$2
      AND c.provider='local-directory' AND c.provider_id=hit->>'provider_id' AND c.plan_id IS NOT NULL)
      ORDER BY rank ON CONFLICT DO NOTHING`,[...k,JSON.stringify(rows)]);
    await promote(q,k);
  }
  await q(`UPDATE organization_sponsor_queues SET lease=NULL,lease_until=NULL,checked_at=now(),last_error=$4,
    next_check=CASE WHEN $4 THEN now()+interval '15 minutes' WHEN $5 THEN now()+interval '1 hour' ELSE NULL END WHERE ${scope}`,
    [...k,rows===null,rows!==null&&rows.length<job.limit]);
}

async function candidateForReview(q,k,providerId,inventoryId,actor) {
  const record=(await q(`SELECT facts FROM organization_sponsor_queue_entries WHERE ${scope} AND provider_id=$4 AND status='ready'`,[...k,providerId])).rows[0];
  if(!record)throw fail('This business is no longer ready. Refresh the queue.',409);
  const identity=[k[0],k[1],inventoryId,providerId];
  const existing=(await q(`SELECT id FROM organization_sponsor_candidates WHERE organization_id=$1 AND location_id=$2
    AND inventory_id=$3 AND provider='local-directory' AND provider_id=$4`,identity)).rows[0];
  if(existing)return existing.id;
  const requestKey=createHash('sha256').update(JSON.stringify(['queue',...k,inventoryId,providerId])).digest('hex').slice(0,48);
  const receipt=(await q(`INSERT INTO organization_sponsor_searches(organization_id,location_id,inventory_id,request_key,provider,
    mode,criteria,status,result_count,created_by,finished_at) VALUES($1,$2,$3,$4,'local-directory','live',$5::jsonb,'Complete',1,$6,now())
    ON CONFLICT(organization_id,request_key) DO UPDATE SET request_key=EXCLUDED.request_key RETURNING id`,
    [k[0],k[1],inventoryId,requestKey,JSON.stringify({source:'queue-review',keywords:'Local sponsor queue',location:k[2],radius}),actor])).rows[0];
  const candidate=(await q(`INSERT INTO organization_sponsor_candidates(organization_id,location_id,inventory_id,provider,provider_id,mode,facts,first_search_id,last_search_id)
    VALUES($1,$2,$3,'local-directory',$4,'live',$5::jsonb,$6,$6)
    ON CONFLICT(organization_id,inventory_id,location_id,provider,provider_id) DO UPDATE SET provider_id=EXCLUDED.provider_id RETURNING id`,
    [...identity,JSON.stringify(record.facts),receipt.id])).rows[0];
  return candidate.id;
}

async function planned(q,s,placement,candidate) {
  if(candidate.provider!=='local-directory')return;
  // Use the same lock order as a refill. A plan consumes a slot at this campus,
  // including when it was prepared from a one-off search for another placement.
  const queues=(await q(`SELECT origin,enabled FROM organization_sponsor_queues
    WHERE organization_id=$1 AND location_id=$2 ORDER BY origin FOR UPDATE`,[s.organizationId,placement.space_id])).rows;
  for(const queue of queues){
    const k=[s.organizationId,placement.space_id,queue.origin];
    const changed=await q(`UPDATE organization_sponsor_queue_entries SET status='planned'
      WHERE ${scope} AND provider_id=$4 AND status IN ('ready','reserve') RETURNING provider_id`,[...k,candidate.provider_id]);
    if(queue.enabled&&changed.rows.length)await promote(q,k);
  }
}
module.exports={install,key,state,begin,fetchBatch,finish,candidateForReview,planned,readyTarget,radius};
