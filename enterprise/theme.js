'use strict';
const fs = require('node:fs');
const path = require('node:path');
const stylesheet = fs.readFileSync(path.join(__dirname, 'theme.css'), 'utf8');

function apply(html) {
  if (!/<html(?:\s|>)/i.test(html) || !/<\/head>/i.test(html)) return html;
  return html.replace(/<html\b/i, '<html data-vivid-portal-theme="blue"')
    .replace(/<\/head>/i, () => '<style data-vivid-portal-styles>'+stylesheet+'</style></head>');
}

function middleware(req, res, next) {
  if (!req.path.startsWith('/org-')) return next();
  const send = res.send;
  res.send = function(body) {
    if (typeof body === 'string' && !res.get('Content-Disposition')) {
      const requested = /^\/org-organization\/(\d+)\/?$/.exec(req.path)?.[1] || req.query.organization_id;
      const organization = requested || req.session?.orgUser?.organization_id;
      const reviewed = (process.env.VIVID_REVIEWED_LAYOUT_ORGS || '').split(',').map(id => id.trim());
      if (organization && reviewed.includes(String(organization))) body = apply(body);
    }
    return send.call(this, body);
  };
  next();
}
module.exports = {middleware,apply};
