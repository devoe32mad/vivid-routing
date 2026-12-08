'use strict';

// A read-only checkpoint for a feature/schema-only migration. Never imports the
// app, creates fixtures, changes permissions, or exports individual records.
const {createHash}=require('node:crypto');
const {TABLES:BASE_TABLES}=require('./read-only-audit');
const TABLES=Object.freeze([...BASE_TABLES,'contract_documents','events']);
const MONEY=Object.freeze([
  ['contracts',['organization_id','status'],'total_contract_value'],
  ['advertiser_sales_opportunities',['organization_id','sales_stage','outcome'],'estimated_value'],
  ['organization_advertising_requests',['organization_id','status','pricing_unit'],'price'],
  ['organization_opportunities',['organization_id','status','pricing_unit'],'annual_price'],
  ['events',['type'],'value']
]);
const FORMAT='vivid-record-preservation-v1';
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');

async function capture(pool,{maxRows=100000,snapshotId}={}){
  if(!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>100000)throw Error('Invalid preservation row limit.');
  if(snapshotId!==undefined&&!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{8}-[0-9]+$/.test(snapshotId))throw Error('Invalid exported snapshot.');
  const c=await pool.connect();let destroy=false;
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // PostgreSQL snapshot identifiers are not bind parameters. Accept only the
    // server's strict identifier format, before any query acquires a snapshot.
    if(snapshotId!==undefined)await c.query("SET TRANSACTION SNAPSHOT '"+snapshotId+"'");
    await c.query("SET LOCAL statement_timeout='15s'");
    await c.query("SET LOCAL lock_timeout='2s'");
    await c.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
    const snapshot=(await c.query(`SELECT current_setting('transaction_read_only') AS read_only,
      current_setting('transaction_isolation') AS isolation,CURRENT_TIMESTAMP::text AS captured_at`)).rows[0];
    if(snapshot.read_only!=='on'||snapshot.isolation!=='repeatable read')throw Error('A read-only snapshot is required.');
    const columns=(await c.query(`SELECT table_name,column_name,data_type,udt_name,is_nullable,column_default
      FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])
      ORDER BY table_name,column_name`,[TABLES])).rows;
    const tables={},missingTables=[],missingFinancials=[],financials={};
    for(const table of TABLES){
      const fields=columns.filter(x=>x.table_name===table);
      if(!fields.length){missingTables.push(table);continue;}
      // PostgreSQL hashes its exact textual representation. Numeric values never
      // round-trip through JavaScript numbers; raw rows never leave the database.
      const rows=(await c.query(`SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash
        FROM public.${table} t ORDER BY row_hash LIMIT $1`,[maxRows+1])).rows;
      if(rows.length>maxRows)throw Error('Preservation row limit exceeded for '+table+'. No complete checkpoint was captured.');
      tables[table]={count:String(rows.length),digest:hash(rows.map(r=>r.row_hash)),schema:hash(fields)};
    }
    for(const [table,keys,amount] of MONEY){
      if(![...keys,amount].every(name=>columns.some(c=>c.table_name===table&&c.column_name===name))){missingFinancials.push(table);continue;}
      financials[table]=(await c.query(`SELECT ${keys.join(',')},count(*)::text AS count,
        count(${amount})::text AS valued_count,coalesce(sum(${amount}),0)::text AS amount
        FROM public.${table} GROUP BY ${keys.join(',')} ORDER BY ${keys.join(',')}`)).rows;
    }
    await c.query('ROLLBACK');
    return {format:FORMAT,mode:'read-only',snapshot,tables,financials,missingTables,missingFinancials};
  }catch(e){try{await c.query('ROLLBACK');}catch{destroy=true;}throw e;}
  finally{c.release(destroy);}
}

function complete(x){
  const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
  const count=v=>typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v);
  return x?.format===FORMAT&&x.mode==='read-only'&&x.snapshot?.read_only==='on'&&x.snapshot?.isolation==='repeatable read'
    &&Array.isArray(x.missingTables)&&x.missingTables.length===0
    &&Array.isArray(x.missingFinancials)&&x.missingFinancials.length===0
    &&TABLES.every(t=>count(x.tables?.[t]?.count)&&digest(x.tables[t].digest)&&digest(x.tables[t].schema))
    &&MONEY.every(([t,keys])=>{
      const rows=x.financials?.[t];
      if(!Array.isArray(rows)||!rows.every(r=>keys.every(k=>Object.hasOwn(r,k))&&count(r.count)&&count(r.valued_count)
        &&BigInt(r.valued_count)<=BigInt(r.count)&&typeof r.amount==='string'&&/^-?[0-9]+(?:\.[0-9]+)?$/.test(r.amount)))return false;
      return rows.reduce((n,r)=>n+BigInt(r.count),0n)===BigInt(x.tables[t].count)
        &&new Set(rows.map(r=>hash(keys.map(k=>r[k])))).size===rows.length;
    });
}

function compare(before,after){
  if(!complete(before)||!complete(after))return {format:'vivid-preservation-comparison-v1',matches:false,complete:false,changes:[],reason:'Both checkpoints must include every protected table and financial group.'};
  const changes=[];
  for(const table of TABLES)for(const field of ['count','digest','schema'])if(before.tables[table][field]!==after.tables[table][field])changes.push({table,kind:field});
  for(const [table] of MONEY)if(hash(before.financials[table])!==hash(after.financials[table]))changes.push({table,kind:'financials'});
  return {format:'vivid-preservation-comparison-v1',matches:changes.length===0,complete:true,changes,
    limitation:'Matching checkpoints cover the listed tables only. They do not prove restore recovery, complete authorization, or production readiness.'};
}

module.exports={capture,compare,TABLES};
