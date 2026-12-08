'use strict';
const {parse} = require('acorn');

function install(source) {
  const marker = '// ENTERPRISE_EXCEL_EXECUTIVE_SUMMARY_V1';
  if (source.includes(marker)) return source;
  const ast = parse(source, {ecmaVersion: 'latest'});
  const routes = ast.body.filter(node => node.type === 'ExpressionStatement' &&
    node.expression.type === 'CallExpression' &&
    node.expression.callee.type === 'MemberExpression' &&
    node.expression.callee.object.name === 'app' && node.expression.callee.property.name === 'get' &&
    node.expression.arguments[0]?.value === '/org-export/report.xlsx');
  if (routes.length !== 1) throw new Error('Enterprise Excel route boundary changed.');
  const route = routes[0];
  const part = source.slice(route.start, route.end);
  const anchor = 'await workbook.xlsx.write(res);';
  if (part.split(anchor).length !== 2) throw new Error('Enterprise workbook write boundary changed.');
  const replacement = `${marker}
require('./enterprise/report-summary').finish(workbook, data, {
  selectedLocationId,
  generatedBy: req.session.user?.name || req.session.user?.email ||
    req.session.orgUser?.name || req.session.orgUser?.email || 'Organization User'
});
${anchor}`;
  return source.slice(0, route.start) + part.replace(anchor, replacement) + source.slice(route.end);
}

module.exports = {install};
