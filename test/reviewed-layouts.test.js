'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const portal = require('../enterprise/portal');
const overview = require('../enterprise/overview');
const builder = require('../enterprise/campaign-builder');
const store = require('../workflow/campaign-store');
const options = require('../workflow/campaign-options-view');
const view = require('../workflow/campaign-view');

const scope = {
  dataset: 'live', organizationId: 23, organizationName: 'SJN', actor: 8, role: 'owner',
  hasOrganizationWideAccess: true, canManage: true, canEdit: true,
  locations: [{id: 44, name: 'Campus'}], locationIds: [44]
};
const sponsor = {id: 4, name: 'Example business', contact_email: 'test@example.invalid', account_owner_user_id: 8};
const inventory = ['Car Line', 'Football', 'Magazine'].map((title, index) => ({
  id: index + 1, title, space_id: 44, location_name: 'Campus', status: 'Available', is_active: true,
  price: '1000.00', pricing_unit: 'per year', suggested_term_length: 1, suggested_term_unit: 'Years'
}));
const data = {
  inventory, users: [{id: 8, name: 'Team member', role: 'owner'}], advertisers: [sponsor], contracts: [], plans: [],
  opportunities: [], requests: [], tasks: [], settings: {crm_enabled: true, version: 3},
  model: {roots: [], reps: []}, marketplace: 'https://example.invalid/advertise/sjn'
};

test.before(() => { process.env.VIVID_REVIEWED_LAYOUT_ORGS = '23'; });

test('only authorized live rollout organizations select the reviewed pages', () => {
  assert.equal(portal.enabled(scope), true);
  assert.equal(portal.enabled({...scope, organizationId: 24}), false);
  assert.equal(portal.enabled({...scope, dataset: 'demo'}), false);
  assert.doesNotMatch(view.list({...scope, organizationId: 24}, data, {}), /data-campaign-builder="review-reference"/);
});

test('authorized native overview includes CRM, sponsor work and the original report', () => {
  const base = '<html><head></head><body><div class="wrap"><h2>Business Overview</h2></div></body></html>';
  const panels = overview.sections(scope, data, {}, new Date('2026-12-16T12:00:00Z'), 'local-csrf');
  const html = portal.renderOverview(base, scope, {}, panels);
  for (const text of ['Business Overview','Today’s work','Sponsor work','role="switch"','local-csrf','Enterprise navigation']) assert.ok(html.includes(text), text);
  const readonly = overview.sections({...scope, canManage: false, canEdit: false}, data, {});
  assert.doesNotMatch(readonly, /role="switch"/);
  assert.match(readonly, /CRM On/);
});

test('all six workspace sections retain SJN scope and the scheduled pilot appears on follow-ups', () => {
  for (const section of ['inventory','search','outreach','follow-ups','onboarding','active']) {
    const html = builder.list({...scope, pilotPath: '/pilot'}, {...data, pilot: {initial_state: 'sent', follow_up_state: 'pending', follow_up_at:'2026-12-21T15:59:34Z'}}, {section});
    assert.equal((html.match(/class="builder-nav /g) || []).length, 6);
    assert.match(html, /organization_id=23/);
    if (section === 'follow-ups') {
      assert.match(html, /Scheduled/);
      assert.match(html, /10:59 AM Eastern/);
      assert.match(html, /\/pilot\?organization_id=23/);
    }
  }
});

test('three distinct placements produce four links, preserve custom copy and persist within the existing draft', async () => {
  const [primary, second, third] = inventory;
  const fields = {additional_placement_2: store.optionKey(second), additional_placement_3: store.optionKey(third)};
  const initial = {...store.defaults(scope, data, primary, sponsor), email_body: 'Personal introduction'};
  const p = options.prepare(scope, data, primary, sponsor, store.withInventorySelection(data, primary, initial, fields));
  assert.match(p.email_body, /^Personal introduction/);
  assert.equal(p.email_body.split('\n').filter(line => line.startsWith('https://')).length, 4);
  const page = view.editor(scope, data, primary, sponsor, p, 'local-csrf', true);
  assert.match(page, /Preview email/);
  assert.match(page, /Choose up to 3 sponsorship opportunities/);
  assert.throws(() => store.selectedInventory(data, primary, {...fields, additional_placement_3: store.optionKey(second)}), /only once/);
  assert.throws(() => store.selectedInventory({...data, inventory:[primary,second]}, primary, fields), /outside your permitted inventory/);
  const queries = [];
  async function query(sql, args) {
    queries.push(sql);
    if (sql.includes('FROM organization_users')) return {rows: [{}]};
    if (sql.includes('INSERT INTO organization_campaign_plans')) {
      assert.deepEqual(JSON.parse(args[1]).placement_options.map(x => x.inventory_id), [2,3]);
      assert.equal(args[8], p.email_body);
      return {rows: [{id: 7, version: 1}]};
    }
    assert.ok(sql.includes('INSERT INTO organization_campaign_plan_activity'), sql);
    return {rows: []};
  }
  const saved = await store.save(query, scope, data, {...p, ...fields, action:'draft', inventory_version: store.fingerprint(primary),inventory_id:1, advertiser_id:4}, null);
  assert.equal(saved.id, 7);
  assert.equal(queries.length, 5);
});
