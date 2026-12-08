# Sandbox workflow migration into Vivid

Updated December 8, 2026

December 8 release preparation: the production-specific command and separate transactional migration ledger are implemented and locally tested. They preserve native renewal processing and omit startup data jobs. No production change is deployed. The isolated live-data recovery/reconciliation rehearsal and integration configuration remain open; see `production-workflow-release.md` for current evidence and limits.

Status: Overview, Sponsors & Pipeline, scoped Campaign Builder and native advertiser handoff are integrated in private synthetic staging. The current staging application is pinned to `10070af82f819de9173fba74d27c4819897cc2d9`; role verification is in `workflow-role-acceptance.md`. The authorized read-only live database audit and manual backup are complete, and the earlier synthetic backup restore passed. No production application changes, business-data imports or live permission changes have been made. The production backup still needs an isolated restore test.

**Feature-only migration decision (December 3):** Mike confirmed that simulated businesses and schools do not carry forward. Do not import sandbox accounts, prospects, inventory, stages, contracts, payments, activity, passwords, sessions, or illustrative results, including public-research prospects mixed into the simulation. Preserve existing production records in place. Complete the migration, then perform the business acceptance journey with a newly created enterprise customer. This supersedes the earlier sandbox business-data import/manifest plan. No deletion of existing production customer or demonstration records is included in this checkpoint.

Production baseline: `devoe32mad/vivid-routing` main `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`, verified against GitHub on December 2. Integration branch: `integration/sandbox-workflow-20261202`.

Sandbox reference: `devoe32mad/vivid-ai-integration-staging`, branch `feature/local-sponsor-crm`; private runtime `7ba6a30a10be7886adad3bccc7e65fe0c3b06bdd`. Its `integration-test` directory contains the isolated implementation. It is a reference for selected features, not a production host or database to deploy wholesale.

## Agreed scope

| Area | Required result |
| --- | --- |
| Campaign Builder | Port the new sandbox sponsor discovery, inventory selection and outreach preparation workflow to the existing platform. Preserve existing campaign briefs and public submission links. |
| Overview | Replace the organization overview presentation with the sandbox's actionable cards and next steps, using real authorized records. |
| Sponsors & Pipeline | Port sponsor cards, stages, follow-ups and assignments; retain stable links to existing advertisers, opportunities, requests and contracts. |
| Revenue Pipeline | Keep the current live module, calculation rules and drill-down routes. Reconcile its values before and after migration. |
| Sales Rep Report | Make the existing report accessible inside Sponsors & Pipeline and connect sales stages to the same responsibility records. Do not create a second rep roster or conflicting owner assignments. |
| Accounts and hierarchy | Preserve platform, organization and advertiser sign-ins; organization/location scope; individual user assignments; existing read/write permissions and history. |
| Performance Insights | Deferred until migration and data reconciliation are complete. |

CRM remains optional in the user interface. Inventory, sponsor approval and onboarding must work when CRM is off. Optional outreach maintains CRM records when enabled. Pausing automation must not delete records or stop manual work. Preserve the existing advertiser portal and native My Setup flow.

December 3 scope update: Mike parked artwork-upload and placement-proof changes. Defer that design/integration; continue Campaign Builder, Sponsors & Pipeline, native login and responsibility validation. Do not treat the deferred upload module as implemented or change the original advertiser setup to accommodate it. Internal regression/recovery checks continue before release; the user's final business acceptance test will use a new enterprise customer after the full migration.

## Implementation order and exit criteria

1. **Baseline and production-compatible staging.** Inventory the actual PostgreSQL schema, existing users/memberships, ownership links, counts and financial totals read-only. Prepare a separate PostgreSQL staging environment using the native authentication/session stack and synthetic or approved sanitized data. Verify a recoverable backup before production data work. Exit: documented baseline, tested restore and a staging instance of the current platform.
2. **Shared integration layer.** Add explicit, versioned schema migrations and organization feature settings. Replace sandbox organization/location constants with authenticated scope. Use native PostgreSQL transactions and existing users, assets and records. Exit: migrations can be rehearsed and rerun safely; unauthorized reads and writes are denied.
3. **Overview and Sponsors & Pipeline.** Port cards, next actions and sponsor work against native records. Add the existing Sales Rep Report and retain Revenue Pipeline access. Exit: clickable cards open the exact record, personal/team views obey permissions, counts and values reconcile with native reports.
4. **Campaign Builder.** Port the guided workflow and saved plans into the same records. Prefill inventory, price, term and ownership; distinguish an explicit zero from missing pricing. Preserve existing public campaign-brief submissions. Exit: draft/review/save/resume work without duplicate CRM records or unexpected changes to live campaigns and QR destinations. Automatic sending is a separate enabled capability, not a migration side effect.
5. **Existing-data preservation rehearsal.** Add only the reviewed feature schema. Keep all seven new workflow tables empty at migration time. Capture protected native records and financial groups before and after; verify reruns and failure rollback. No sandbox database, name-based merge, business-record import or simulated-history cleanup runs against production. Exit: zero unexplained changes to existing customer IDs, owners, memberships, financial values, QR destinations, campaigns and event history. See `feature-only-migration.md`.
6. **Release and new-enterprise acceptance.** Finish internal role/data checks, isolated restore testing and release preparation. Record the production release explicitly, then create a new enterprise customer and test inventory → sponsor workflow → approval → real invitation → advertiser self-setup → native portal → campaign/QR/reporting. Confirm optional CRM and staff responsibilities with that customer. Artwork/proof redesign remains deferred. Performance Insights follows.

## Access and responsibility checks

Use existing authentication and persisted membership, not a new sandbox account system. Recheck organization, location and record ownership on every sensitive request; an assignment alone must not grant access.

| Persona or case | Required check |
| --- | --- |
| Platform admin / super admin | Active platform admins can access every organization/location and perform authorized platform work without individual school memberships. Disabled/demoted sessions cannot keep cached authority. |
| Organization owner / admin / district admin | Authorized organization-wide views and assignments work without exposing another organization. |
| Location manager | Reads and writes stay within assigned locations and permitted actions. |
| Assigned staff / sales rep | Personal work uses the linked user and current assignments; reassignment preserves history and follows existing permissions. A named rep without a user account does not gain a login. |
| Standard / read-only user | Permitted views work; direct POST, reassignment and approval attempts cannot bypass read-only access. |
| Advertiser | Sees only their own sponsorships, QR codes, campaigns, artwork and reports in the original portal. |
| Duplicate names, stale sessions, changed membership | Routes use stable IDs; revoked access is denied; no fallback to another same-name sponsor or broader location scope. |

Test at least two organizations and two differently scoped staff users. Cover both page views and submitted changes, conflicting edits, empty states, failed saves and safe resume.

## Data rules

- Production remains the source of truth for existing accounts, inventory, opportunities, requests, contracts, revenue, assets and event history.
- Preserve existing IDs and printed QR URLs in place. No sandbox source-to-target business import or name/email merge is part of this migration.
- Preserve owner links, next actions, due dates, notes and audit history. Report missing/inactive owners for review rather than granting them permissions or silently assigning everyone to an admin.
- Exclude every sandbox business record, sample account/password, test contract/payment, illustrative result, rehearsal event/schedule, acceptance job and test-account shortcut. Sandbox public-research prospects also stay out; new customer work starts in the native platform.
- Keep forecast opportunity value, contract value and money actually received distinct. Migration must not mark an invoice paid or a sponsorship active without the required evidence.
- Use versioned transactional schema changes, with no business-row writes in the migration. Reconcile record fingerprints, counts and exact money before and after on an isolated copy. Live activity between checkpoints requires investigation, not automatic data repair or restoration over new customer activity.

## Source map and known gaps

| Area | Sandbox reference | Production integration point |
| --- | --- | --- |
| Overview / navigation | `src/sponsorship-review.mjs`, `src/compact-organization-nav.mjs` | `server.js` organization overview and organization navigation |
| Sponsors / pipeline | `src/pipeline-hub.mjs`, `src/sponsor-workspace.mjs`, `src/platform-growth.mjs` | Native advertiser/opportunity/request/contract records and organization routes |
| Sales / responsibilities | `src/sales-stage-report.mjs`, `src/responsible-reps.mjs` | `responsibility-routes.js`, `responsibility-store.js`, `/org-sales-reps` |
| Campaign Builder | `src/platform-growth.mjs`, retained growth application and `src/campaign-actions-ui.mjs` | `marketplace-campaign-builder-routes.js`, campaign collaboration and native CRM |
| Revenue Pipeline | Existing native routes retained in review | `/org-revenue-pipeline` and its location drill-downs in `server.js` |
| Advertiser setup | `src/native-sponsor-setup.mjs`, `src/sponsor-portal-access.mjs` | Existing login, sponsorship setup, QR/campaign creation and `/my-setup` |

The sandbox host always creates an isolated PGlite database and seeds fixtures; changing a review flag is not a production adapter. Its custom transaction helper, test sessions and ESM composition must not replace production PostgreSQL/session/startup behavior. Remove hardcoded SJN workspace keys and named test-data repairs from reusable modules. Extract migrations from startup DDL. Preserve the current HEXPOL tracking work and existing customer/demo routes.

Sandbox campaign schedule demonstrations and `vivid_connected_test_*` tables are not native live campaign scheduling or measured analytics. If exposed in the migrated builder, scheduling must use native campaigns/assignments/schedules and existing plan permissions; test scans must never be imported as customer results.

Current verification includes the live read-only audit/manual backup, the earlier synthetic restore, native setup/QR acceptance, targeted role/write tests and a feature-only schema preservation rehearsal. That local rehearsal uses native schema and disposable fixtures; it does not substitute for restoring the production backup or checking the complete live schema. Remaining release work includes an isolated production-data rehearsal, production-compatible startup without staging/test seeders, remaining legacy permission checks, integration/provider configuration and a controlled production rollout. No migration date or production-readiness claim is implied.
