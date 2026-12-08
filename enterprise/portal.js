'use strict';
const {AsyncLocalStorage} = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');
const context = new AsyncLocalStorage();
const css = fs.readFileSync(path.join(__dirname, 'portal.css'), 'utf8');
const h = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const enabled = () => process.env.VIVID_ENTERPRISE_PORTAL === 'sandbox-replacement-v1';
const marker = '<nav data-enterprise-shell-nav></nav>';

// Only report/navigation scope travels between screens. Form tokens, record IDs
// and action parameters must never be copied into unrelated navigation links.
function href(scope, destination, query = {}) {
  const params = new URLSearchParams();
  params.set('organization_id', String(scope.organizationId));
  for (const key of ['from', 'to']) if (typeof query[key] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query[key])) params.set(key, query[key]);
  if (scope.selectedLocationId) params.set('location_id', String(scope.selectedLocationId));
  return destination + '?' + params.toString();
}

function items(scope) {
  const groups = [
    ['YOUR WORKSPACE', [
      ['Overview', '/org-organization/' + scope.organizationId],
      ['Locations', '/org-locations'],
      ['Advertising Inventory', '/org-marketplace'],
      ['Sponsors & Pipeline', '/org-sponsors'],
      ['Campaign Builder', '/org-campaign-builder'],
      ['Advertising Requests', '/org-advertising-requests'],
      ['Advertisers', '/org-advertisers']
    ]],
    ['RESULTS & TEAM', [
      ['Contracts', '/org-contracts'], ['Renewals', '/org-renewals'],
      ['Revenue Pipeline', '/org-revenue-pipeline'], ['Sales Rep Report', '/org-sales-reps'],
      ['Performance Insights', '/org-performance'], ['Reports', '/org-export']
    ]]
  ];
  groups.push(['WORKSPACE SETTINGS', [
    ...(scope.hasOrganizationWideAccess ? [['Administration', '/org-operations']] : []),
    ['Help', '/org-help']
  ]]);
  return groups;
}

function activePath(pathname) {
  if (/^\/org-location(?:s|\/)/.test(pathname)) return '/org-locations';
  if (/^\/org-(?:marketplace|opportunit)/.test(pathname)) return '/org-marketplace';
  if (/^\/org-(?:campaign|sponsor-discovery|sponsor-candidate|sponsor-search)/.test(pathname)) return '/org-campaign-builder';
  if (/^\/org-sponsors(?:\/|$)/.test(pathname)) return '/org-sponsors';
  if (/^\/org-advertising-request/.test(pathname)) return '/org-advertising-requests';
  if (/^\/org-advertiser/.test(pathname)) return '/org-advertisers';
  if (/^\/org-contract/.test(pathname)) return '/org-contracts';
  if (/^\/org-renewal/.test(pathname)) return '/org-renewals';
  if (/^\/org-export/.test(pathname)) return '/org-export';
  if (/^\/org-(?:users|settings|permissions|operations|programs)/.test(pathname)) return '/org-operations';
  return pathname;
}

function sidebar(scope, pathname = '', query = {}) {
  const active = activePath(pathname);
  const link = (label, destination) => `<a class="wf-nav-button ep-nav-link" href="${h(href(scope,destination,query))}"${active === destination ? ' aria-current="page"' : ''}>${h(label)}</a>`;
  return `<a class="ep-skip" href="#enterprise-content">Skip to content</a><aside class="ep-sidebar" aria-label="Enterprise workspace"><a class="ep-logo" href="${h(href(scope,'/org-organization/'+scope.organizationId,query))}">vivid<span>.</span></a><p class="ep-organization">${h(scope.organizationName)}</p><p class="ep-role">${h(String(scope.role || '').replaceAll('_',' '))}</p><details class="ep-mobile-nav" open><summary>Workspace menu</summary><nav class="wf-enterprise-nav ep-navigation" aria-label="Enterprise navigation">${items(scope).map(([heading,links])=>`<p class="ep-nav-heading">${h(heading)}</p>${links.map(([label,destination])=>link(label,destination)).join('')}`).join('')}</nav></details><div class="ep-sidebar-bottom">${scope.isPlatformAdmin ? `<a href="${scope.platformRole === 'super_admin' ? '/org-organizations' : '/admin'}">← ${scope.platformRole === 'super_admin' ? 'Back to Enterprise Customers' : 'Back to Platform Admin'}</a>` : ''}<span>Vivid · Enterprise workspace</span></div></aside>`;
}

function page(scope, title, body, legacyStyles = '') {
  const current = context.getStore();
  const pathname = current?.pathname || items(scope).flatMap(([,links])=>links).find(([label])=>label===title)?.[1] || '';
  const query = current?.query || {};
  const back = title === 'Overview' ? '' : `<a class="ep-back" href="${h(href(scope,'/org-organization/'+scope.organizationId,query))}">← Return to Overview</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${h(title)} · Vivid</title>${legacyStyles}<style>${css}</style></head><body class="ep-body" data-enterprise-portal="sandbox-replacement-v1">${sidebar(scope,pathname,query)}<main class="ep-main wf-wrap" id="enterprise-content">${back}<header class="ep-page-heading"><p class="ep-eyebrow">${h(scope.organizationName)}</p><h1>${h(title)}</h1>${title==='Overview'?'<p>Choose your next step. Your inventory, sponsors and team stay connected.</p>':''}</header>${body}</main></body></html>`;
}

function nativeNavigation() {
  return enabled() && context.getStore()?.scope ? marker : null;
}

function setupStep(scope, data, query = {}) {
  if (!enabled() || !scope.canEdit || query.view === 'mine') return '';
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

function decorate(html, state) {
  if (!/<html[\s>]/i.test(html) || !/<body[\s>]/i.test(html) || html.includes('data-enterprise-portal="sandbox-replacement-v1"')) return html;
  // Native form bodies and links remain intact. Only the shared navigation
  // placeholder and page chrome are replaced; no data/action HTML is rebuilt.
  html = html.split(marker).join('');
  html = html.replace(/<body\b([^>]*)>/i, (_match, attributes) => {
    const withoutClass = attributes.replace(/\sclass=(?:"[^"]*"|'[^']*')/i, '');
    const oldClass = attributes.match(/\sclass=(?:"([^"]*)"|'([^']*)')/i);
    return `<body${withoutClass} class="${h(oldClass?.[1] || oldClass?.[2] || '')} ep-body ep-native" data-enterprise-portal="sandbox-replacement-v1">${sidebar(state.scope,state.pathname,state.query)}<div class="ep-native-content" id="enterprise-content">`;
  });
  html = html.replace(/<\/head>/i, `<style>${css}</style></head>`).replace(/<\/body>/i, '</div></body>');
  return html;
}

function mount(app, {q}) {
  app.use(async (req, res, next) => {
    if (!enabled() || !['GET','POST'].includes(req.method) || !req.path.startsWith('/org-') ||
        ['/org-login','/org-logout','/org-organizations'].includes(req.path)) return next();
    const explicit = req.path.match(/^\/org-organization\/(\d+)$/)?.[1];
    let scope;
    try { scope = await require('../workflow/access').access(req,q,explicit); }
    catch { return next(); } // Original route remains responsible for authorization/errors.
    const state = {scope, pathname: req.path, query: {from:req.query.from,to:req.query.to}};
    const send = res.send;
    res.send = function(body) {
      if (res.statusCode < 400 && typeof body === 'string') body = decorate(body,state);
      return send.call(this,body);
    };
    return context.run(state,next);
  });
}

module.exports = {enabled,href,sidebar,page,nativeNavigation,decorate,mount,activePath,setupStep};
