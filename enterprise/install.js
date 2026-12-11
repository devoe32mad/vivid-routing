'use strict';
const {parse} = require('acorn');
function install(source) {
  const marker = '// ENTERPRISE_SHARED_PORTAL_V1';
  if (source.includes(marker)) return source;
  const ast = parse(source, {ecmaVersion:'latest'});
  const nav = ast.body.filter(n=>n.type==='FunctionDeclaration'&&n.id.name==='organizationNav');
  if (nav.length!==1) throw Error('Enterprise navigation function boundary changed.');
  const at=nav[0].body.start+1;
  source=source.slice(0,at)+`\n${marker}
  const enterpriseNavigation = require('./enterprise/portal').nativeNavigation();
  if (enterpriseNavigation !== null) return enterpriseNavigation;
`+source.slice(at);
  const routeStart=source.indexOf('app.get(\n  "/org-organization/:id",');
  const routeEnd=source.indexOf('app.get(',routeStart+8);
  if(routeStart<0||routeEnd<0)throw Error('Native Overview route boundary changed.');
  let overview=source.slice(routeStart,routeEnd);
  const guard='if (\n  req.session.user?.role !== "super_admin" &&';
  const scope='const scope =\n  await getOrganizationScope(\n    req,\n    orgId\n  );';
  if(overview.split(guard).length!==2||overview.split(scope).length!==2)throw Error('Native Overview scope boundary changed.');
  overview=overview.replace(guard,'if (\n  !require("./enterprise/portal").enabled() &&\n  req.session.user?.role !== "super_admin" &&');
  overview=overview.replace(scope,`const scope = require('./enterprise/portal').enabled()
  ? await require('./enterprise/overview').nativeScope(req,q,orgId,getOrgDateFilter)
  : await getOrganizationScope(req,orgId);`);
  source=source.slice(0,routeStart)+overview+source.slice(routeEnd);
  const locationStart=source.indexOf('app.get(\n  "/org-location/:locationId",');
  const locationEnd=source.indexOf('app.get(',locationStart+8);
  if(locationStart<0||locationEnd<0)throw Error('Native location route boundary changed.');
  let location=source.slice(locationStart,locationEnd);
  const organization='let organizationId = null;';
  if(location.split(organization).length!==2)throw Error('Native location organization boundary changed.');
  location=location.replace(organization,`let organizationId = require('./enterprise/portal').enabled()
        ? (await require('./workflow/access').access(req,q)).organizationId : null;`);
  source=source.slice(0,locationStart)+location+source.slice(locationEnd);
  const anchor='require("./workflow/routes").mount(app,{q,pool';
  if(source.split(anchor).length!==2)throw Error('Enterprise request context boundary changed.');
  return require('./active-campaigns').install(source.replace(anchor,'require("./enterprise/portal").mount(app,{q});\nrequire("./advertiser/workspace").mount(app,{q});\n'+anchor));
}
module.exports={install};
