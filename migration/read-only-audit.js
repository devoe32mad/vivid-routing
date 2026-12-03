'use strict';

// This module is intentionally independent of server.js and its startup seeders.
// It can inspect a database, but cannot apply a migration or repair a record.
const TABLES = Object.freeze([
  'organizations', 'users', 'organization_users', 'location_users',
  'organization_programs', 'organization_program_users', 'spaces',
  'advertisers', 'advertiser_sales_opportunities',
  'advertiser_sales_opportunity_locations', 'advertiser_relationship_tasks',
  'organization_opportunities', 'organization_advertising_requests',
  'contracts', 'contract_items', 'contract_activity',
  'organization_sales_reps', 'organization_responsibility',
  'organization_responsibility_audit', 'qr_codes', 'campaigns',
  'qr_campaigns', 'campaign_schedules', 'campaign_destinations',
  'marketplace_campaign_briefs'
]);

const GROUPS = [
  ['contracts', ['organization_id', 'status'], ['total_contract_value']],
  ['advertiser_sales_opportunities', ['organization_id', 'sales_stage', 'outcome'], ['estimated_value']],
  ['organization_advertising_requests', ['organization_id', 'status', 'pricing_unit'], ['price']],
  ['organization_opportunities', ['organization_id', 'status', 'pricing_unit'], ['annual_price']],
  ['organization_users', ['organization_id', 'role', 'is_active'], []],
  ['location_users', ['organization_id', 'is_active'], []],
  ['organization_sales_reps', ['organization_id', 'dataset', 'is_active'], []],
  ['organization_responsibility', ['organization_id', 'dataset', 'follow_up_status'], []]
];

const RELATIONSHIPS = [
  { key: 'opportunity_advertiser_scope',
    needs: {advertiser_sales_opportunities:['advertiser_id','organization_id'], advertisers:['id','organization_id']},
    sql: `SELECT count(*)::text AS count FROM public.advertiser_sales_opportunities x LEFT JOIN public.advertisers a ON a.id=x.advertiser_id AND a.organization_id=x.organization_id WHERE a.id IS NULL` },
  { key: 'opportunity_location_scope',
    needs: {advertiser_sales_opportunity_locations:['sales_opportunity_id','location_id'], advertiser_sales_opportunities:['id','organization_id'], spaces:['id','organization_id']},
    sql: `SELECT count(*)::text AS count FROM public.advertiser_sales_opportunity_locations x LEFT JOIN public.advertiser_sales_opportunities o ON o.id=x.sales_opportunity_id LEFT JOIN public.spaces s ON s.id=x.location_id AND s.organization_id=o.organization_id WHERE o.id IS NULL OR s.id IS NULL` },
  { key: 'request_location_scope',
    needs: {organization_advertising_requests:['location_id','organization_id'], spaces:['id','organization_id']},
    sql: `SELECT count(*)::text AS count FROM public.organization_advertising_requests r LEFT JOIN public.spaces s ON s.id=r.location_id AND s.organization_id=r.organization_id WHERE s.id IS NULL` },
  { key: 'request_inventory_scope',
    needs: {organization_advertising_requests:['opportunity_id','organization_id','location_id'], organization_opportunities:['id','organization_id','space_id']},
    sql: `SELECT count(*)::text AS count FROM public.organization_advertising_requests r LEFT JOIN public.organization_opportunities o ON o.id=r.opportunity_id AND o.organization_id=r.organization_id AND o.space_id=r.location_id WHERE r.opportunity_id IS NOT NULL AND o.id IS NULL` },
  { key: 'responsibility_rep_scope',
    needs: {organization_responsibility:['organization_id','dataset','rep_id'], organization_sales_reps:['id','organization_id','dataset']},
    sql: `SELECT count(*)::text AS count FROM public.organization_responsibility r LEFT JOIN public.organization_sales_reps p ON p.id=r.rep_id AND p.organization_id=r.organization_id AND p.dataset=r.dataset WHERE r.rep_id IS NOT NULL AND p.id IS NULL` },
  { key: 'qr_location_link',
    needs: {qr_codes:['space_id'], spaces:['id']},
    sql: `SELECT count(*)::text AS count FROM public.qr_codes q LEFT JOIN public.spaces s ON s.id=q.space_id WHERE s.id IS NULL` },
  { key: 'assignment_asset_links',
    needs: {qr_campaigns:['qr_id','campaign_id'], qr_codes:['id'], campaigns:['id']},
    sql: `SELECT count(*)::text AS count FROM public.qr_campaigns x LEFT JOIN public.qr_codes q ON q.id=x.qr_id LEFT JOIN public.campaigns c ON c.id=x.campaign_id WHERE q.id IS NULL OR c.id IS NULL` },
  { key: 'schedule_asset_links',
    needs: {campaign_schedules:['qr_id','campaign_id'], qr_codes:['id'], campaigns:['id']},
    sql: `SELECT count(*)::text AS count FROM public.campaign_schedules x LEFT JOIN public.qr_codes q ON q.id=x.qr_id LEFT JOIN public.campaigns c ON c.id=x.campaign_id WHERE q.id IS NULL OR c.id IS NULL` }
];

async function collectAudit(pool) {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '30s'");
    const q = (sql, values) => client.query(sql, values);
    const meta = (await q(`SELECT current_setting('transaction_read_only') AS read_only,
      current_setting('transaction_isolation') AS isolation,
      current_setting('server_version_num') AS server_version_num,
      CURRENT_TIMESTAMP::text AS captured_at`)).rows[0];
    if (meta.read_only !== 'on' || meta.isolation !== 'repeatable read') {
      throw new Error('The database did not establish the required read-only snapshot.');
    }
    const columns = (await q(`SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns WHERE table_schema='public'
      AND table_name=ANY($1::text[]) ORDER BY table_name, ordinal_position`, [TABLES])).rows;
    const has = (table, names) => names.every(name => columns.some(c => c.table_name === table && c.column_name === name));
    const present = new Set(columns.map(c => c.table_name));
    const counts = {};
    for (const table of TABLES.filter(t => present.has(t))) {
      // Identifiers come exclusively from the constant allowlist above.
      counts[table] = (await q(`SELECT count(*)::text AS count FROM public.${table}`)).rows[0].count;
    }
    const groups = {}, skipped = [];
    for (const [table, keys, amounts] of GROUPS) {
      if (!has(table, [...keys, ...amounts])) { skipped.push('group:' + table); continue; }
      const sums = amounts.map(a => `coalesce(sum(${a}),0)::text AS ${a}_sum`);
      groups[table] = (await q(`SELECT ${[...keys, 'count(*)::text AS count', ...sums].join(',')}
        FROM public.${table} GROUP BY ${keys.join(',')} ORDER BY ${keys.join(',')}`)).rows;
    }
    const relationships = {};
    for (const check of RELATIONSHIPS) {
      if (!Object.entries(check.needs).every(([t, cols]) => has(t, cols))) {
        skipped.push('relationship:' + check.key); continue;
      }
      relationships[check.key] = (await q(check.sql)).rows[0].count;
    }
    const ownerChecks = {};
    for (const [table, owner] of [['advertisers','account_owner_user_id'], ['advertiser_sales_opportunities','account_owner_user_id'], ['advertiser_relationship_tasks','assigned_user_id']]) {
      if (!has(table, ['organization_id', owner]) || !has('users',['id','account_status','role']) || !has('organization_users',['organization_id','user_id','is_active'])) {
        skipped.push('owner:' + table); continue;
      }
      ownerChecks[table] = (await q(`SELECT x.organization_id,
        count(*) FILTER(WHERE x.${owner} IS NULL)::text AS unassigned,
        count(*) FILTER(WHERE x.${owner} IS NOT NULL AND u.id IS NULL)::text AS missing_user,
        count(*) FILTER(WHERE x.${owner} IS NOT NULL AND u.id IS NOT NULL AND
          (coalesce(u.account_status,'active')<>'active' OR (coalesce(u.role,'') NOT IN ('admin','super_admin') AND NOT EXISTS (
            SELECT 1 FROM public.organization_users m WHERE m.user_id=x.${owner}
              AND m.organization_id=x.organization_id AND coalesce(m.is_active,true)
          ))))::text AS needs_membership_review
        FROM public.${table} x LEFT JOIN public.users u ON u.id=x.${owner}
        GROUP BY x.organization_id ORDER BY x.organization_id`)).rows;
    }
    await client.query('ROLLBACK'); // The audit never commits, even on success.
    return {
      format: 'vivid-migration-audit-v1', mode: 'read-only', snapshot: meta,
      columns, counts, groups, relationships, ownerChecks,
      missingTables: TABLES.filter(t => !present.has(t)), skippedChecks: skipped,
      limitations: [
        'Counts and money are a baseline, not an authorization or migration readiness certificate.',
        'Contract and opportunity totals are not collected payments.',
        'Names, emails, password hashes, tokens, destinations, notes and individual event data are not exported.',
        'Ownership review flags do not change assignments or permissions.'
      ]
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { destroy = true; }
    throw error;
  } finally {
    client.release(destroy);
  }
}

module.exports = { collectAudit, TABLES };
