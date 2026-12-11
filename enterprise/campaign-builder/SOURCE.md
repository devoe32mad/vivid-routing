# Campaign Builder source and native adaptation

Reference: `vivid-platform-review` → Campaign Builder → `/org-ai-growth`.
That route serves the retained supporter-growth workspace, not the native
four-step plan form or `/org-campaign-builder-requests` collaboration page.

The retained source is supporter-growth revision
`fb75fc93b6bf6d56eafa6b83faed032354be9388` (Site version 57), with the platform
adapter's `sponsor-workflow-ui.mjs` navigation grouping. `reference.css` is an
unchanged copy of that source's `src/supporter-growth/style.css`.

`index.js` adapts the original `school-flow-ui.js` home/picker/card markup,
`pilot-shell.js` workspace, `sponsor-plan-ui.js` match/email tabs and the adapter's
workflow cards to native scoped inventory, advertisers, plans, tasks, requests
and contracts. The native plan forms retain their validation, permission checks,
optimistic versions, zero prices and explicit CRM links. Browser code only
filters cards, changes plan tabs and previews the current email text.

Boundaries: this adapter does not import SJN fixtures, shared browser state,
simulated contracts/payments, or the preview advertiser portal. The native plan retains one primary placement and permits up to two additional
individual options in Prepare outreach. Up to two distinct available alternatives
are automatically preselected on new or legacy unsent drafts, with the existing
plan owner's location permissions enforced. Explicit saved choices are retained. The earlier `packages.js` and
`email-copy.js` template inspired the native placement links, full Marketplace
link and entitlement-aware benefits. The CRM forecast remains the primary
quote, not the sum of alternatives. Live company search/AI assistance require their
existing configured providers; this change does not enable sending or autopilot.
Onboarding links use the existing native request and advertiser setup routes.

Enabled only by `VIVID_ENTERPRISE_PORTAL=sandbox-replacement-v1`. Other enterprise
screens and the original advertiser portal do not load this stylesheet or client.
