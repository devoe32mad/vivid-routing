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

function activePath(pathname) {
  if (/^\/org-(?:active-campaigns|campaign\/)/.test(pathname)) return '/org-advertisers';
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

function navigation(scope, pathname = '', query = {}) {
  // The Overview is the navigation hub; every other enterprise page gets one
  // prominent return action, with the same authorized organization/report scope.
  const overview='/org-organization/'+scope.organizationId;
  if(pathname!==overview)return `<a class="ep-skip" href="#enterprise-content">Skip to content</a><header class="ep-top-navigation ep-compact-navigation" data-enterprise-navigation="compact-return"><div class="ep-navigation-inner"><div><p class="ep-organization">${h(scope.organizationName)}</p><p class="ep-portal-label">Organization Portal</p></div><a class="ep-overview-return" href="${h(href(scope,overview,query))}">← Return to Overview</a></div></header>`;
  const active = activePath(pathname);
  const link = (label, destination) => `<a class="wf-nav-button ep-nav-link" href="${h(href(scope,destination,query))}"${active === destination ? ' aria-current="page"' : ''}>${h(label)}</a>`;
  return `<a class="ep-skip" href="#enterprise-content">Skip to content</a><header class="ep-top-navigation" data-enterprise-navigation="review-reference"><div class="ep-navigation-inner"><p class="ep-organization">${h(scope.organizationName)}</p><p class="ep-portal-label">Organization Portal</p><nav class="wf-enterprise-nav ep-navigation" aria-label="Enterprise navigation">${items(scope).flatMap(([,links])=>links).map(([label,destination])=>link(label,destination)).join('')}</nav>${scope.isPlatformAdmin ? `<p class="ep-platform-return"><a href="${scope.platformRole === 'super_admin' ? '/org-organizations' : '/admin'}">← ${scope.platformRole === 'super_admin' ? 'Back to Enterprise Customers' : 'Back to Platform Admin'}</a></p>` : ''}</div></header>`;
}

function page(scope, title, body, legacyStyles = '') {
  const current = context.getStore();
  const pathname = current?.pathname || items(scope).flatMap(([,links])=>links).find(([label])=>label===title)?.[1] || '';
  const query = current?.query || {};
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${h(title)} · Vivid</title>${legacyStyles}<style>${css}</style></head><body class="ep-body" data-enterprise-portal="sandbox-replacement-v1">${navigation(scope,pathname,query)}<header class="ep-page-heading"><p class="ep-eyebrow">Vivid Organizations</p><h1>${h(title)}</h1></header><main class="ep-main wf-wrap" id="enterprise-content">${body}</main></body></html>`;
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
  if(state.overview) html = require('./overview').decorate(html,state);
  // The original Insights evidence report remains filterable rather than
  // jumping back to the executive workspace when its form is submitted.
  if(state.pathname==='/org-advertisers'&&state.query.native==='1'){
    html=html.replace(/(<form\b[^>]*action="\/org-advertisers"[^>]*>)/i,(_m,form)=>form+'<input type="hidden" name="native" value="1">');
  }
  if(state.pathname==='/org-performance'&&state.query.native==='1'){
    html=html.replace(/(<form\b[^>]*action="\/org-performance"[^>]*>)/i,(_m,form)=>form+'<input type="hidden" name="native" value="1">'+(state.scope.selectedLocationId?'<input type="hidden" name="location_id" value="'+state.scope.selectedLocationId+'">':''));
  }
  html = html.replace(/<body\b([^>]*)>/i, (_match, attributes) => {
    const withoutClass = attributes.replace(/\sclass=(?:"[^"]*"|'[^']*')/i, '');
    const oldClass = attributes.match(/\sclass=(?:"([^"]*)"|'([^']*)')/i);
    return `<body${withoutClass} class="${h(oldClass?.[1] || oldClass?.[2] || '')} ep-body ep-native" data-enterprise-portal="sandbox-replacement-v1">${navigation(state.scope,state.pathname,state.query)}<div class="ep-native-content" id="enterprise-content">`;
  });
  html = html.replace(/<\/head>/i, `<style>${css}</style></head>`).replace(/<\/body>/i, '</div></body>');
  return html;
}

function mount(app, {q}) {
  app.use(async (req, res, next) => {
    if (!enabled() || !['GET','POST'].includes(req.method) || !req.path.startsWith('/org-') ||
        ['/org-login','/org-logout','/org-organizations'].includes(req.path)) return next();
    const explicit = req.path.match(/^\/org-organization\/(\d+)$/)?.[1];
    const locationId = req.path.match(/^\/org-location\/(\d+)$/)?.[1];
    let scope;
    try {
      scope = await require('../workflow/access').access(req,q,explicit);
      if(locationId&&!scope.allowedLocationIds.includes(Number(locationId)))throw Object.assign(Error('Location not found in your permitted locations.'),{status:404});
    } catch(error) {
      if(explicit||locationId)return res.status(error.status||503).send(h(error.status?error.message:'Unable to check organization access.'));
      return next(); // Other native routes retain their existing authorization.
    }
    const state = {scope, pathname: req.path, query: {from:req.query.from,to:req.query.to,view:req.query.view,native:req.query.native}};
    if(explicit && req.method==='GET'){
      try { state.overview = require('./overview').sections(scope,await require('../workflow/data').load(q,scope),req.query,new Date(),require('../workflow/routes').token(req)); }
      catch { return res.status(503).send('Unable to load your organization overview. Please try again.'); }
    }
    const send = res.send;
    res.send = function(body) {
      if (res.statusCode < 400 && typeof body === 'string') body = decorate(body,state);
      return send.call(this,body);
    };
    return context.run(state,next);
  });
}

module.exports = {enabled,href,navigation,page,nativeNavigation,decorate,mount,activePath,setupStep};
