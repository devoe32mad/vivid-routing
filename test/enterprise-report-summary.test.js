'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {parse} = require('acorn');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const load = createRequire(path.join(root, 'package.json'));

function route(source, pathname) {
  const nodes = parse(source, {ecmaVersion: 'latest'}).body.filter(node =>
    node.type === 'ExpressionStatement' && node.expression.type === 'CallExpression' &&
    node.expression.callee.type === 'MemberExpression' && node.expression.callee.object.name === 'app' &&
    node.expression.callee.property.name === 'get' && node.expression.arguments[0]?.value === pathname);
  assert.equal(nodes.length, 1, 'one native route for ' + pathname);
  const handler = nodes[0].expression.arguments.at(-1);
  return source.slice(handler.start, handler.end);
}

async function download(source, format, data, scope, {hfhs = false, organizationId = scope.organizationId} = {}) {
  const chunks = [], text = [], calls = [], headers = {};
  class CapturedPDF extends PDFDocument {
    text(value, ...args) { text.push(String(value)); return super.text(value, ...args); }
  }
  const res = new PassThrough();
  res.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const finished = new Promise((resolve, reject) => { res.on('end', resolve); res.on('error', reject); });
  res.setHeader = (key, value) => { headers[key] = value; };
  res.statusCode = 200;
  res.status = code => { res.statusCode = code; return res; };
  res.send = body => res.end(body);
  const req = {query: {organization_id: String(organizationId)},
    session: {orgUser: {name: 'School Report Reader'}}, hfhsReviewVerified: hfhs};
  // Execute in the native realm: ExcelJS uses instanceof Array for row data.
  // A VM realm would incorrectly turn the exporter's array rows into empty objects.
  const globals = {
    ExcelJS, PDFDocument: CapturedPDF, console,
    getOrganizationScope: async () => scope,
    buildOrganizationExportData: async (...args) => { calls.push(args.slice(1)); return structuredClone(data); },
    q: () => { throw new Error('Export presentation must not perform an unscoped query.'); },
    require: name => name === './responsibility-routes'
      ? {context: async () => ({model: {roots: [], entities: new Map()}})} : load(name)
  };
  const handler = new Function(...Object.keys(globals), 'return (' + route(source, '/org-export/report.' + format) + ');')(...Object.values(globals));
  await handler(req, res);
  await finished;
  return {buffer: Buffer.concat(chunks), text, calls, headers, status: res.statusCode};
}

function sample(empty = false) {
  const data = {
    organization: {id: 41, name: 'Example Enterprise'},
    reportingPeriod: {fromDate: '2026-11-09', toDate: '2026-12-08'},
    summary: {approvedRevenue: 12345.67, pendingRevenue: 500.25, availableRevenue: 8000,
      advertiserRevenue: 321.42, economicImpact: 12667.09, placementValue: 16000,
      locations: 1, placements: 2, advertisers: 3, campaigns: 4, customerActions: 5,
      visitors: 120, clicks: 90, scans: 150, intent: 16, conversions: 9,
      conversionRate: 7.5, inventoryUtilization: 25,
      activePlacementValue: 15000, activePlacements: 2, activeContracts: 3},
    locations: [{locationId: 73, locationName: 'Example Campus', placements: 2, campaigns: 4,
      advertisers: 3, internalRevenue: 12345.67, advertiserRevenue: 321.42, economicImpact: 12667.09, conversions: 9}],
    placements: [], advertisers: [], campaigns: [], customerActions: [],
    approvedOpportunities: [], pendingOpportunities: [], availableOpportunities: []
  };
  if (empty) { for (const key of Object.keys(data.summary)) data.summary[key] = 0; data.locations = []; }
  return data;
}

test('enterprise Excel opens on a labeled summary and retains PDF metrics and detail worksheets', async t => {
  const source = require('../native/prepare').prepare(root).source;
  for (const [name, empty, hfhs] of [['filtered', false, false], ['empty', true, false], ['existing demo labels', false, true]]) {
    await t.test(name, async () => {
      const data = sample(empty);
      const scope = {organizationId: 41, selectedLocationId: empty ? null : 73,
        fromDate: data.reportingPeriod.fromDate, toDate: data.reportingPeriod.toDate};
      const excel = await download(source, 'xlsx', data, scope, {hfhs});
      assert.equal(excel.status, 200, excel.buffer.toString().slice(0,200));
      assert.match(excel.headers['Content-Disposition'], /Example-Enterprise-Executive-Report.xlsx/);
      const book = await new ExcelJS.Workbook().xlsx.load(excel.buffer);
      const summary = book.worksheets[0];
      assert.equal(summary.name, 'Executive Summary');
      assert.equal(summary.state, 'visible');
      assert.equal(book.views[0].activeTab, 0);
      assert.equal(book.views[0].firstSheet, 0);
      assert.equal(summary.getCell('A1').value, 'Executive Summary');
      assert.equal(summary.getCell('A2').value, 'Example Enterprise');
      assert.equal(summary.getCell('B3').value, '2026-11-09 through 2026-12-08');
      assert.equal(summary.getCell('B4').value, empty ? 'All permitted locations' : 'Example Campus');
      assert.equal(summary.getCell('B5').value, 'School Report Reader');
      assert.equal(summary.getCell('A9').value, 'Metric');
      const cells = new Map();
      summary.eachRow((row, number) => { if (number > 9 && row.getCell(1).value) cells.set(row.getCell(1).value, row.getCell(2)); });
      const pdf = await download(source, 'pdf', data, scope, {hfhs});
      assert.equal(pdf.status, 200);
      assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
      assert.deepEqual(excel.calls, [[41, '2026-11-09', '2026-12-08', empty ? '' : 73]]);
      assert.deepEqual(pdf.calls, [[41, '2026-11-09', '2026-12-08', empty ? null : 73]]);
      const first = pdf.text.indexOf('Executive Summary');
      const last = pdf.text.indexOf('Location Performance', first);
      assert.ok(first >= 0 && last > first);
      const metrics = pdf.text.slice(first + 1, last);
      assert.equal(metrics.length, cells.size * 2, 'every PDF summary metric has an Excel counterpart');
      for (let i = 0; i < metrics.length; i += 2) {
        const cell = cells.get(metrics[i]);
        assert.ok(cell, 'Excel includes PDF metric ' + metrics[i]);
        assert.equal(typeof cell.value, 'number', 'Excel keeps usable numeric values');
        const shown = metrics[i + 1];
        const comparable = shown.startsWith('$')
          ? cell.value.toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0})
          : shown.endsWith('%') ? `${(cell.value * 100).toFixed(1)}%` : cell.value.toLocaleString('en-US');
        assert.equal(comparable, shown, metrics[i]);
      }
      assert.equal(cells.get(hfhs ? 'Approved Sponsor Value' : 'Approved Revenue').value, data.summary.approvedRevenue);
      assert.equal(cells.get(hfhs ? 'Approved Sponsor Value' : 'Approved Revenue').numFmt, '$#,##0.00');
      assert.equal(cells.get('Conversion Rate').numFmt, '0.0%');
      assert.ok(book.getWorksheet('Locations'));
      assert.ok(book.getWorksheet('QR Placements'));
      assert.ok(book.getWorksheet('Advertisers'));
      assert.ok(book.getWorksheet('Campaigns'));
      assert.ok(book.getWorksheet('Customer Actions'));
      if (!empty) assert.equal(book.getWorksheet('Locations').getCell('A2').value, 'Example Campus');
      assert.equal(summary.pageSetup.printArea, `A1:B${summary.rowCount}`);
    });
  }
  await t.test('existing organization access denial occurs before any report is built', async () => {
    const result = await download(source, 'xlsx', sample(), {organizationId: 41}, {organizationId: 99});
    assert.equal(result.status, 403);
    assert.equal(result.buffer.toString(), 'Access denied');
    assert.deepEqual(result.calls, []);
  });
});

test('the patch changes only the enterprise Excel route in both runtime compositions', () => {
  const {install} = require('../enterprise/report-exports');
  const raw = require('node:fs').readFileSync(path.join(root, 'server.js'), 'utf8');
  const changed = install(raw);
  assert.equal(install(changed), changed);
  for (const pathname of ['/org-export/report.pdf', '/export/report.xlsx', '/export/report.pdf']) {
    assert.equal(route(changed, pathname), route(raw, pathname), pathname + ' stays unchanged');
  }
  for (const kind of ['native', 'staging']) {
    const composed = require('../' + kind + '/prepare').prepare(root).source;
    assert.match(route(composed, '/org-export/report.xlsx'), /enterprise\/report-summary/);
    assert.equal(install(composed), composed);
  }
});
