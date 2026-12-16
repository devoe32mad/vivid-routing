'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {h} = require('../workflow/view');
const css = fs.readFileSync(path.join(__dirname,'portal.css'),'utf8');

function enabled(scope) {
  const allowed = (process.env.VIVID_REVIEWED_LAYOUT_ORGS || '').split(',').map(value => value.trim());
  return scope.dataset === 'live' && allowed.includes(String(scope.organizationId));
}
function href(scope, destination, query = {}) {
  const params = new URLSearchParams();
  params.set('organization_id', String(scope.organizationId));
  for (const key of ['from', 'to']) if (typeof query[key] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query[key])) params.set(key, query[key]);
  if (scope.selectedLocationId) params.set('location_id', String(scope.selectedLocationId));
  return destination + '?' + params.toString();
}

function items(scope) {
  // Match the reviewed enterprise Overview navigation, including its order.
  return [['', [
    ['Overview', '/org-organization/' + scope.organizationId],
    ['Locations', '/org-locations'], ['Campaign Builder', '/org-campaign-builder'],
    ['Advertisers', '/org-advertisers'], ['Advertising Inventory', '/org-marketplace'],
    ['Sponsors & Pipeline', '/org-sponsors'], ['Contracts', '/org-contracts'],
    ['Renewals', '/org-renewals'], ['Sales Rep Report', '/org-sales-reps'],
    ['Performance Insights', '/org-performance'], ['Reports', '/org-export'],
    ...(scope.hasOrganizationWideAccess ? [['Administration', '/org-operations']] : []),
    ['Help', '/org-help']
  ]]];
}

function navigation(scope,query={}) {
  const active = "/org-organization/"+scope.organizationId;
  const link = (label, destination) => `<a class="wf-nav-button ep-nav-link" href="${h(href(scope,destination,query))}"${active === destination ? ' aria-current="page"' : ''}>${h(label)}</a>`;
  return `<a class="ep-skip" href="#enterprise-content">Skip to content</a><header class="ep-top-navigation" data-enterprise-navigation="review-reference"><div class="ep-navigation-inner"><p class="ep-organization">${h(scope.organizationName)}</p><p class="ep-portal-label">Organization Portal</p><nav class="wf-enterprise-nav ep-navigation" aria-label="Enterprise navigation">${items(scope).flatMap(([,links])=>links).map(([label,destination])=>link(label,destination)).join('')}</nav>${scope.isPlatformAdmin ? `<p class="ep-platform-return"><a href="${scope.platformRole === 'super_admin' ? '/org-organizations' : '/admin'}">← ${scope.platformRole === 'super_admin' ? 'Back to Enterprise Customers' : 'Back to Platform Admin'}</a></p>` : ''}</div></header>`;
}

function setupStep(scope, data, query = {}) {
  if (!scope.canEdit || query.view === 'mine') return '';
  const noLocations = scope.locations.length === 0;
  if (!noLocations && data.inventory.length) return '';
  if (noLocations && !scope.canManage) return '';
  const title = noLocations ? 'Add your first location' : 'Add your first sponsorship';
  const description = noLocations
    ? 'Start with a school, venue or other location where your organization offers advertising.'
    : 'Add a placement, its availability and price. Your team can then connect a sponsor to it.';
  const destination = noLocations ? '/org-location/new' : '/org-opportunity/new';
  const target = new URL(href(scope,destination), 'https://example.invalid');
  const onlyLocation = scope.selectedLocationId || (scope.locations.length === 1 ? scope.locations[0].id : null);
  if (!noLocations && onlyLocation) target.searchParams.set('space_id',String(onlyLocation));
  return `<section class="wf-panel ep-setup-step" aria-label="Organization setup"><p class="ep-eyebrow">YOUR NEXT STEP</p><h2>${title}</h2><p>${description}</p><a class="wf-button" href="${h(target.pathname+target.search)}">${title}</a></section>`;
}


function renderOverview(html, scope, query, sections) {
  const body = require('./overview').decorate(html, {scope, query, overview:sections});
  return body.replace(/<body\b([^>]*)>/i,(_tag,attributes)=>{
    const existing = attributes.match(/\sclass=(["'])(.*?)\1/i);
    const rest = existing ? attributes.replace(existing[0],'') : attributes;
    return '<body'+rest+' class="ep-body ep-native '+h(existing?.[2]||'')+'" data-enterprise-portal="reviewed">'+navigation(scope,query)+'<div class="ep-native-content" id="enterprise-content">';
  }).replace(/<\/head>/i,()=>'<style>'+css+'</style></head>').replace(/<\/body>/i,'</div></body>');
}
module.exports={enabled,setupStep,renderOverview};
