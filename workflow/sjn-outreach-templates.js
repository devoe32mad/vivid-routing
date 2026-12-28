'use strict';

const {h, url} = require('./view');
const {access, fail} = require('./access');
const copy = require('./campaign-copy');

const organizationId = 23;
const locationId = 44;
const path = '/org-campaign-builder/templates';
const school = 'St. John Neumann';
const campus = 24;
const football = 20;
const magazine = 25;
const placementIds = [campus, football, magazine];
const visible = s => s.organizationId === organizationId && s.canEdit && s.locationIds?.includes(locationId);
const sender = 'I’m Mike DeVoe with Vivid Spots.';
const dollars = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 2});

const templates = [
  {
    key: 'neighborhood-diner', label: 'Café or Diner · Car Line Fence', lead: campus,
    subject: p => `A ${school} sponsorship idea for ${p.business}`,
    opening: p => `I thought a campus placement could help ${p.business} reach local families as they plan where to stop for breakfast or lunch.`,
    offer: p => `The ${p.title} ${cost(p)} and puts your business’s name in front of families during drop-off and pickup. If you’d prefer to reach families around games or through the school magazine, those options are available to review too.`,
    closing: 'Would you be open to taking a look at the fence placement?'
  },
  {
    key: 'real-estate', label: 'Real Estate · Celtic Nation Magazine', lead: magazine,
    subject: p => `${p.contact ? p.contact + ', a' : 'A'} magazine placement with the SJN community`,
    opening: () => `I thought Celtic Nation Magazine could be a good way to introduce yourself to ${school} families and alumni who may be planning a move locally.`,
    offer: p => `SJN offers a full-page print and digital ad${p.term ? ' for ' + p.term : ''}. You could use the space for a photo, a short introduction, and a link to your site. ${p.rate ? `The listed price is ${p.rate}.` : 'I’d be happy to confirm pricing and timing if you’re interested.'}`,
    closing: 'Would you like me to send the ad specifications?'
  },
  {
    key: 'insurance-campus', label: 'Insurance Agency · Car Line Fence', lead: campus,
    subject: p => `Year-round visibility for ${p.business} at SJN`,
    opening: () => `I thought a campus placement at ${school} could help nearby families keep your agency in mind.`,
    offer: p => `The ${p.title} ${cost(p)}. The sign gives parents a chance to see your agency’s name during their regular school routine and remember it when they need a local agent.`,
    closing: 'Would you like me to confirm availability and send over the sign details?'
  },
  {
    key: 'insurance-athletics', label: 'Insurance Agency · Football Stadium', lead: football,
    subject: p => `${p.contact ? p.contact + ', a' : 'A'} Celtics football sponsorship for ${p.business}`,
    opening: p => `I thought sponsoring Celtics football might be a good way for ${p.business} to support a school in the community you serve.`,
    offer: p => `The ${p.title} ${cost(p)} and reaches SJN families, alumni, and visiting teams during football season.`,
    closing: 'Would you be interested in seeing where your agency would be featured?'
  },
  {
    key: 'group-dining', label: 'Restaurant Group Dining · Football Stadium', lead: football,
    subject: () => `A game-day dining partnership with ${school}`,
    opening: p => `I thought of ${p.business} as a nearby option for SJN team dinners and family meals around games.`,
    offer: p => `The ${p.title} ${cost(p)}. It gives you a way to support local athletics and introduce the restaurant to families and visiting teams. The placement could highlight your group dining menu.`,
    closing: 'Who on your team would be the best person to talk with about a local sponsorship?'
  }
];

function cost(p) {
  return p.rate ? `is ${p.rate}` : 'has pricing available on request';
}

function clean(value, limit) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, limit) : '';
}

function profile(input) {
  return {template: clean(input.template, 50), business: clean(input.business, 110),
    contact: clean(input.contact, 60), opening: clean(input.opening, 420)};
}

function savedProspects(config) {
  if (!config) return [];
  const data = JSON.parse(config);
  if (!Array.isArray(data) || data.length > templates.length) throw Error('Invalid SJN draft presets.');
  const rows = data.map(profile);
  if (rows.some(p => !p.business || !templates.some(t => t.key === p.template))) throw Error('Incomplete SJN draft preset.');
  return rows;
}

function placement(row, market) {
  const item = copy.placement(row, market);
  const billing = clean(item.billing, 60);
  const unit = clean(item.unit, 30);
  return {...item,
    label: item.id === magazine ? 'Celtic Nation Magazine full-page ad' : item.title,
    rate: item.price !== null && item.price !== '' && Number.isFinite(Number(item.price)) ? dollars.format(Number(item.price)).replace(/\.00$/, '') + (billing ? ' ' + billing.toLowerCase() : '') : '',
    term: item.term && unit ? `${item.term} ${Number(item.term) === 1 ? unit.replace(/s$/i, '') : unit}`.toLowerCase() : ''};
}

function buildDraft(p, offers, market) {
  const template = templates.find(t => t.key === p.template);
  if (!template || !p.business) throw fail('Choose a template and enter a business name.', 400);
  const lead = offers.find(x => x.id === template.lead);
  if (!lead || !market) return {p, template, unavailable: true};
  const ordered = [lead, ...offers.filter(x => x.id !== lead.id)];
  const links = ordered.map(x => `${x.label} — ${x.link}`).concat(`All SJN sponsorship opportunities — ${market}`);
  const greeting = p.contact || p.business + ' team';
  const subject = template.subject(p);
  const body = [`Hi ${greeting},`, `${sender} ${p.opening || template.opening(p)}`,
    template.offer(lead), template.closing, links.join('\n'), 'Thanks,\nMike DeVoe | Vivid Spots'].join('\n\n');
  return {p, template, subject, body};
}

async function availableOffers(q) {
  const rows = (await q(`SELECT p.id,p.title,p.space_id,p.price,p.pricing_unit,p.suggested_term_length,p.suggested_term_unit,o.slug
    FROM organization_opportunities p JOIN organizations o ON o.id=p.organization_id
    JOIN spaces s ON s.id=p.space_id AND s.organization_id=o.id
    WHERE o.id=$1 AND COALESCE(o.is_active,true) AND NOT COALESCE(s.is_archived,false)
    AND p.space_id=$2 AND p.id=ANY($3::int[]) AND COALESCE(p.is_active,true) AND p.status='Available'
    AND (p.available_from IS NULL OR p.available_from<=CURRENT_DATE) AND (p.available_until IS NULL OR p.available_until>=CURRENT_DATE)`,
  [organizationId, locationId, placementIds])).rows;
  const market = copy.marketplace(rows[0]?.slug);
  return {market, offers: placementIds.flatMap(id => rows.filter(row => row.id === id).map(row => placement(row, market)))};
}

function cards(drafts) {
  return drafts.map((d, i) => `<section class="panel wf-panel" id="draft-${i + 1}"><h2>${h(d.template.label)}</h2><p>Business: ${h(d.p.business)}</p>${d.unavailable
    ? '<p>The featured placement is currently unavailable. Recheck inventory before using this template.</p>'
    : `<label>Subject<input type="text" value="${h(d.subject)}"></label><label>Message<textarea rows="16">${h(d.body)}</textarea></label>`}</section>`).join('');
}

function form(s, token, p = {}) {
  return `<section class="panel wf-panel"><h2>Draft for a new business</h2><form method="post" action="${h(url(s, path))}">
    <input type="hidden" name="csrf" value="${h(token)}">
    <label>Template<select name="template" required>${templates.map(t => `<option value="${h(t.key)}"${t.key === p.template ? ' selected' : ''}>${h(t.label)}</option>`).join('')}</select></label>
    <label>Business name<input name="business" value="${h(p.business)}" maxlength="110" required></label>
    <label>Contact first name (optional)<input name="contact" value="${h(p.contact)}" maxlength="60"></label>
    <label>Opening after Mike’s introduction (optional)<textarea name="opening" rows="2" maxlength="420">${h(p.opening)}</textarea></label>
    <button>Generate draft preview</button></form></section>`;
}

function mount(app, {q, token, checkToken, handle, page}) {
  const scoped = handler => handle(async (req, res) => {
    const s = await access(req, q, organizationId);
    if (!visible(s)) throw fail('Outreach templates require SJN campaign editing access.');
    const {market, offers} = await availableOffers(q);
    const render = (drafts, p) => res.send(page(s, 'Outreach templates', `
      <p>Edit and copy these draft previews. This page does not send or schedule email.</p>
      ${drafts.length > 1 ? `<nav aria-label="Draft previews">${drafts.map((d, i) => `<p><a href="#draft-${i + 1}">${h(d.template.label)}</a></p>`).join('')}</nav>` : ''}
      ${cards(drafts)}${form(s, token(req), p)}`));
    await handler(req, {market, offers, render});
  });

  app.get(path, scoped((_req, {market, offers, render}) => {
    const drafts = savedProspects(process.env.SJN_OUTREACH_REVIEW_PROSPECTS).map(p => buildDraft(p, offers, market));
    render(drafts);
  }));
  app.post(path, scoped((req, {market, offers, render}) => {
    checkToken(req);
    const p = profile(req.body);
    render([buildDraft(p, offers, market)], p);
  }));
}

module.exports = {path, visible, mount, buildDraft, savedProspects, placement, cards};
