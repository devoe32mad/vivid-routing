'use strict';

// Apply the authorized SJN scope only inside the original Overview report.
// All other organizations keep the original native navigation and scope checks.
function install(source) {
  const start = source.indexOf('app.get(\n  "/org-organization/:id",');
  const end = source.indexOf('app.get(', start + 8);
  if (start < 0 || end < 0) throw Error('Native Overview route boundary changed.');
  let route = source.slice(start,end);
  function replace(before, after) {
    if (route.split(before).length !== 2) throw Error('Native Overview integration point changed.');
    route = route.replace(before, () => after);
  }
  const guard = 'if (\n  req.session.user?.role !== "super_admin" &&';
  replace(guard, 'const reviewedScope = res.locals.reviewedOverviewScope;\nif (\n  reviewedScope?.organizationId !== orgId &&\n  req.session.user?.role !== "super_admin" &&');
  replace('const scope =\n  await getOrganizationScope(\n    req,\n    orgId\n  );',
    "const scope = reviewedScope ? require('./enterprise/overview').nativeScope(reviewedScope,req,getOrgDateFilter) : await getOrganizationScope(req,orgId);");
  replace('${organizationNav({', '${reviewedScope ? "" : organizationNav({');
  return source.slice(0,start)+route+source.slice(end);
}
module.exports={install};
