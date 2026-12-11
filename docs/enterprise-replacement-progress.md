# Enterprise portal replacement

Status as of December 8, 2026: the first shared-layout checkpoint was rejected because it did not match the requested Overview. The reference Overview correction is deployed for private acceptance; the complete replacement is not deployed to production.

## Scope agreed with Mike

Replace the enterprise experience with the reviewed sandbox as one coherent portal, in a separate staging app/database before production review. Keep the original advertiser portal, customer invitation/password/login paths, email record links, organization/location roles, sales responsibilities, existing revenue pipeline and live records. Do not import sandbox businesses, schools or synthetic activity. Artwork changes and new Performance Insights work are deferred.

Earlier direction parked new Build My Campaign functionality. Mike subsequently rejected the interim Campaign Builder and requested the approved sandbox workspace; that explicit correction is now in scope. He confirmed the other screens look okay, so their layouts remain unchanged.

- Branch: `integration/enterprise-sandbox-replacement-20261208`
- Base: `1326228e03afa4b331cd22f116dc48e4b0be81b7`
- Reviewed sandbox frontend source: Site `appgprj_6ad8f7810338819184204e8264bd6e4e`, version 57, commit `fb75fc93b6bf6d56eafa6b83faed032354be9388`. The private-platform adapter contains additional reviewed fixes and must also be reconciled; the original frontend alone is not the whole reviewed application.
- Production remains pinned to `27ebb7e315beebd13e60f99be56659d1cc0caef2`. Nothing in this branch has been promoted.
- Private acceptance uses the already authorized `native-invitation-test` app and its separate synthetic Postgres, behind the owner-private `vivid-native-setup-test` Site. No new public domain is needed. The original review, separate baseline staging, production services and their databases are not deployment targets.

## Enterprise Excel summary

Mike identified **Reports → Export Excel**. The existing `/org-export/report.xlsx` code already creates summary metrics, but has no in-sheet executive heading, organization or period context and no explicit opening-tab selection. The user's downloaded workbook has not been inspected, so the reported absence of the sheet itself has not been reproduced.

The replacement branch now makes Executive Summary the explicit visible opening worksheet. It adds the organization, reporting period, permitted location selection, report reader, generated time and confidentiality label. Existing numeric metrics, formats and detailed worksheets are retained. The PDF and advertiser export handlers are unchanged. The transform is installed in both native and staging source compositions, and fails if the native summary boundary changes.

Validation:

- `node --test test/enterprise-report-summary.test.js`: 6 checks pass. Runs the composed native Excel and PDF handlers, serializes and reopens actual XLSX bytes, compares all 18 PDF summary metrics for populated/filtered, empty and existing HFHS demo-label cases, checks detail worksheets and access denial, and verifies PDF/advertiser routes remain unchanged.
- `NATIVE_TEST_COMPOSITION=production node --test test/native-workflow-roles.test.js test/native-sponsor-handoff.test.js`: 11 checks pass. Disposable database and captured mail only. Covers active/inactive roles, location scope, native approval invitation/password/QR/campaign handoff and unchanged financial/responsibility records. No real email was sent.
- These are automated local checks, not a browser visual review or a live download verification.

## Earlier shared-layout checkpoint (superseded)

The rejected checkpoint used `VIVID_ENTERPRISE_PORTAL=sandbox-replacement-v1` to opt the acceptance app into a sidebar. Mike clarified that this was the wrong reference; the correction below replaces that sidebar with the actual reviewed top navigation. The common navigation covers both migrated workflow pages and the original location, inventory, request, advertiser, contract and report pages. Native data, forms, endpoints and report calculations are retained. Administration visibility uses current organization scope, and the context is isolated across concurrent requests. The flag defaults off.

Every primary Campaign Builder link resolves to `/org-campaign-builder`. Existing collaboration records remain reachable through the builder's secondary link; they no longer replace the primary destination when a user opens a location or report. Date and permitted location selections travel with navigation, while action tokens and record-specific parameters do not.

A new enterprise receives an explicit next-step card: add its first location, then its first sponsorship. The location action uses the native creation form and redirect. Those cards disappear after actual records exist. Read-only users do not receive creation controls.

`/_staging/enterprise` is mounted only by the private invitation launcher and only when the replacement flag is enabled. It offers fixed synthetic organization-admin, location-manager and reader accounts, using the original login handler and PostgreSQL session. It requires the existing private gateway and a POST form token; page loads do not authenticate or send email. No platform-admin option, credentials in HTML, production route or live account impersonation is added.

Validation with the replacement enabled: **29 passing checks** across native roles, sponsor handoff, Excel/PDF parity, private invitation, mail boundaries and staging baseline. Includes 40 native page/role combinations, following primary navigation back into the correct builder, concurrent organizations, new-enterprise native location creation, test-account entry, revoked/read-only access and unchanged financial/responsibility/QR records. Mail remains locally captured. Browser visual review and deployed checks remain separate.

With the flag absent, **12 checks passed** for native roles, sponsor handoff and persisted login sessions. The composed production source contains no enterprise-review test entry.

## Private deployment checkpoint

- Code commit: `c232ef531fd079597a5c41a5c92cfe8651c11551`; tree matches the tested local change.
- Railway app: `native-invitation-test`, `c11fa076-e9e8-49fe-b5fc-e2c87f4effeb`, in private-review `b081ab8b-9e62-4a12-b721-856b836690a4`.
- Applied patch `1be74230-9d18-4758-bfac-e011bcabb23d` changed only this app's source branch/commit and added the portal opt-in flag. No domain, database, credentials, mail settings, original review or production service changes.
- Deployment `d227e0f5-2c69-4a3b-a608-873b31020d16` reached **SUCCESS**, December 8, 2026, 1:12 PM Eastern; health check passed.
- Review entry: https://vivid-native-setup-test.michaelandrewdevoe.chatgpt.site/_staging/enterprise . Choose **Open as organization administrator** for the enterprise view; restricted test accounts are also available.
- The owner-only Site policy is unchanged (owner only, no external visitors). The browser reached its ChatGPT sign-in gate, so an authenticated visual walkthrough was not completed. No user password was requested or entered.
- Production read-back remains `27ebb7e315beebd13e60f99be56659d1cc0caef2`, deployment `eaded6ad-eb39-4803-a72d-e8f249dd34f0`, with no staged changes.

This is a review checkpoint, not acceptance of the complete enterprise replacement. Shared navigation is in place; remaining page-level parity and full new-customer onboarding acceptance are still open.

## Review sign-in correction

Mike reported `Sign in to your organization to continue` immediately after account selection. Deployed request logs confirmed the chooser POST returned 303 and the subsequent organization overview returned 403.

The chooser relayed a successful native login cookie, but its own rolling session appended a second `connect.sid` cookie. A browser retained the last, unauthenticated session. The original test combined both cookie values into the request header, where the parser picked the first, incorrectly hiding the fault. A new assertion reproduced the failure: two session cookies instead of one.

The chooser now retires its old session after native login succeeds and before relaying the sole new session cookie. No authorization, gateway restriction, production login, password or advertiser route is changed. Tests now use browser-style last-cookie replacement, verify the old session is unusable, switch among all three permitted roles, and check a second page and refresh. All seven targeted invitation/mail checks pass, including the existing advertiser handoff with locally captured mail.

The private launcher also waits for a deployed HTTP self-check of all three review roles before reporting healthy. It follows account selection to the real overview and refresh using browser-style cookie handling. This uses only synthetic sessions, logs status codes without credentials, and sends no email. Browser visual acceptance remains separate.

Correction deployed at commit `b7eb68ff8b7fab91fc01f05cb902d69d244f8103` in deployment `b798c35a-ac3c-4536-8dfd-493e94986ab9`, **SUCCESS** December 8, 2026, 1:25 PM Eastern. The deployed `native-enterprise-entry-verified` event confirms owner, manager and reader each reached overview **200** and refresh **200** before health passed. The only Railway change was this test app's commit pin (patch `25f1f4f8-6c3a-4500-9b17-c74d813585f4`). A further flag-off advertiser handoff test passes; composed production source hash remains `9dcdd794f29abfb9ce33f019e35da47cde0643098d6805c25a2fd41eb929b5bd`. The private review URL is unchanged.

## Correct Overview reference — December 8

Mike provided the exact reference: `https://vivid-platform-review.michaelandrewdevoe.chatgpt.site/org-organization/23`, with top navigation, a full-width blue Overview header, **Today’s work**, then **Sponsor work** and the original business/location reports. The teal sidebar dashboard was the wrong screen, even though its sign-in had been repaired.

The opt-in portal now uses the reference navigation order, Arial typography, blue buttons/header and original native Overview body. The existing native report calculations and location cards are used directly instead of reconstructing a substitute dashboard. The reviewed `sponsorship-review.mjs` work-queue/card structure is adapted to organization-scoped native records, without hardcoded SJN identifiers or preview fulfillment tables. Due/overdue tasks use exact sponsor/task IDs; pending requests and assigned placement work open their native records. CRM preference, permitted locations and My work still apply. Empty organizations keep the native first-location/first-sponsorship next step below the work sections.

Restoring the native Overview exposed two inherited button failures during HTTP acceptance: the Available Advertising business-breakdown route never completed, and the location-detail route rejected platform `admin` users. Overview business cards now open the matching existing filtered inventory/request/contract/placement reports. Overview links retain organization/location/date scope. Location detail rechecks current organization and allowed-location membership; active platform administrators can open it without gaining or altering school membership. Tests explicitly deny hidden/foreign location details.

Validation: **14 passing checks** with the replacement flag, including every Overview link for organization owner, manager, reader, platform super admin and platform admin; preserved native reports; exact record links; hidden/foreign/anonymous denials; all three deployed-entry role simulations; and the unchanged advertiser email/password/QR/report journey with captured mail. **10 checks pass with the flag off**. Earlier in this increment, Excel summary/PDF parity and sponsor handoff checks also passed. No production data, advertiser UI, email settings or campaign-building behavior is changed. The deployed readiness check now requires the reference top navigation, Today’s work and Sponsor work, in addition to persisted sign-in/refresh success.

Visual limitation: HTML was captured from the actual native HTTP response for comparison, but browser screenshot rendering was unavailable (local Chromium missing; the cloud browser could not reach the local preview). The supplied screenshot and source structure are the reference; authenticated visual acceptance of the deployed correction remains open. This does not establish completion of the whole enterprise migration.

Deployment evidence: code `001e699c92ba66d88c48bf455f7b1fad4817628c`, tree `65698cc97c435e145ce77ed3eebdd0ee87512a60` (identical to the tested local tree), deployment `47dda11b-b958-4a11-a613-b8401af01799` reached **SUCCESS** on December 8, 2026 at **1:44 PM Eastern**. The deployed verification confirmed owner, manager and reader each opened and refreshed the reference-structured Overview with HTTP 200 before health passed. Patch `5decfe0a-b40a-45e0-9122-024509a84ffe` changed only the private acceptance app's commit pin. Production was re-read and remains at `27ebb7e315beebd13e60f99be56659d1cc0caef2` with no staged changes. The review URL and private access policy remain unchanged.

## Still required for the full replacement

1. Port the reviewed sandbox enterprise views and workflow, including private-adapter fixes, onto organization-scoped native records. Exclude hardcoded SJN identities, bundled example businesses and simulated onboarding/checkout.
2. Review the shared layout in a browser and reconcile the remaining page-level sandbox workflows. Shared navigation does not by itself mean every reviewed sandbox screen has been migrated.
3. Finish end-to-end enterprise invitation/new-customer acceptance and verify all required actions within the common workspace. Build My Campaign and artwork remain parked.
4. Deploy only to isolated acceptance, verify its review entry and original advertiser handoff, and provide a working review URL. Production promotion follows review of the complete replacement.


## Campaign Builder correction — December 8

The reference enterprise navigation opens `/org-ai-growth`, which serves the
supporter-growth sponsor workspace. The four-step `/org-campaign-builder` view was
an interim native implementation and did not match that source.

Deployed the scoped native adapter in `enterprise/campaign-builder/` for private acceptance:

- Retained the reference stylesheet unchanged and adapted its workspace, program
  cards, placement cards, sponsor cards, match/email tabs and workflow lists.
- Six workflow destinations: Choose inventory, Search sponsors, Prepare outreach,
  Replies & follow-ups, Sponsor onboarding, Active sponsors.
- Program/location cards use native permitted inventory, including unavailable
  placements with their actual status. Zero prices stay zero; missing prices stay
  unconfirmed. No SJN fixture businesses or browser-local simulation is loaded.
- Email forms, pricing and responsibility checks, optimistic saving, provider
  provenance and optional CRM behavior retain the existing native implementation.
- Old `/org-ai-growth` and `/org-campaign-builder-requests` entry links now redirect
  to this workspace only when the replacement flag is on.
- Native contract links exposed a missing `sponsorship_fulfillment` table in the
  synthetic bootstrap. It now creates the existing module's schema only; it never
  runs that module's HFHS fixture seeder.
- Private deployment readiness now checks the Campaign Builder marker and content
  for owner, location manager and read-only sessions, as well as the Overview.

Validation: 20 checks pass with the replacement enabled using production source
composition (native roles, Campaign Builder links, plan/discovery workflow and
invitation/advertiser handoff). 15 pass with the flag off. All six workflow
sections and their record links were opened through actual HTTP handlers for
five roles. Cross-organization and restricted-location access is rejected.
Native financial/customer records remain unchanged by navigation. Mail was
captured locally; no actual invitation was sent. This is automated HTTP/source
validation, not a pixel-level browser acceptance review.

Remaining boundary: this is the native adapter of the reviewed workspace, not a
wholesale installation of the SJN simulation. Native plans currently represent
one placement; AI search/drafting depend on configured providers, and sending and
autopilot remain disabled. Multi-opportunity packages, revenue planning and grants
from the pilot are not claimed as migrated by this correction. Other enterprise
pages and the advertiser portal are unchanged.


Private acceptance deployment `eb0d9ce3-5a56-4886-b383-e781f3e40c85` succeeded
December 8 at 2:02 PM Eastern, pinned to code
`bb496d6fdd52f492500c4f44924c1fc9f6c103b8` (tree
`e570a4f072866d1e83350448508ece912d1972ac`). The only staged infrastructure change
was the private app commit pin. Deployed logs confirm native owner/manager/reader
sessions each opened and refreshed the reference Overview and opened the reviewed
Campaign Builder with HTTP 200. Invitation mode remains manual; no invitation
was resent. Production was not changed.

## December 9: Active Campaigns drill-down

The Advertisers summary linked Active Campaigns to Performance Insights. With
the replacement enabled it now opens `/org-active-campaigns`, showing one
clickable card per campaign ID and carrying organization, location and dates.
The summary count and list share the native advertiser relationship selection,
so duplicate advertiser names cannot duplicate the overall campaign count.
Each card opens the existing native campaign detail with a Back to Active
Campaigns link. Campaign detail existence, events and placement queries now
respect the authenticated organization and permitted/selected locations.
No advertiser portal, campaign data or production infrastructure was changed.

Validation: 16 automated HTTP checks passed with the replacement enabled
(production composition for role checks plus the private invitation composition),
and 10 passed with it disabled. Checks covered five roles, duplicate campaign
names, multiple placements, restricted locations, cross-organization requests,
archived campaigns, date filters, an empty list and return navigation. Invitation
mail was captured locally; no real email was sent. Private startup verification
also follows the Advertisers card, campaign list and each visible campaign detail
for administrator, location manager and read-only sessions before readiness.

## December 9: Inventory Marketplace button and button contrast

The enterprise link color overrode primary Marketplace button text, producing
blue text on blue backgrounds. Marketplace action links now explicitly retain
white text, including visited links. The inventory hierarchy also omitted the
original inventory page's automatic URL initialization for new organizations.
When the replacement is enabled, organization administrators now initialize
only a missing Marketplace slug, using the original organization-name/ID format.
Existing URLs are preserved, including concurrent initialization. Location
managers and read-only accounts do not initialize organization URLs.

Validation: 17 HTTP checks pass, covering the new Marketplace button, its public
destination, existing URLs, roles, native invitations and prior campaign changes.
Private startup verification follows the inventory Marketplace button for all
three review roles. Browser screenshot verification was unavailable locally
because the Chromium binary was missing and its download was blocked; the CSS
fix was checked against the rendered markup and conflicting selectors.

## December 11: Campaign Builder outreach and CRM
- The original reference layout, inventory selection, sponsor search, saved plans, match tabs and onboarding links stay in place.
- Each plan stores independent initial outreach (review first or automatic after explicit review) and follow-up (manual or automatic) preferences. The default is review first/manual, with one optional follow-up after 3, 5, 7 or 14 days.
- Reviewed plans create or retain one scoped CRM opportunity and follow-up task regardless of CRM visibility. No initial delivery on draft save; existing CRM stages and responsibility are retained unless an initial simulated receipt advances a new/reviewed stage to Contacted.
- Only the explicitly injected synthetic adapter plus the isolated database marker can create simulated receipts. There is no email transport in this module. A private-only timer processes due follow-ups. Recording a response stops follow-ups; progressed/closed sponsors, inactive owners, unavailable placements and changed facts block delivery. The preview can test a scheduled follow-up immediately. No real sponsor outreach, payment or contract creation is enabled.
- Additive migration stores preferences and delivery receipts separately from existing plan, advertiser, inventory and financial records. Production migration code is reviewed in disposable tests only; no production deployment or database action.
- Remaining launch work: verified real provider delivery and inbound-reply/opt-out handling, live discovery integration, multi-placement packages and advertiser Marketing Manager/Performance Insights acceptance.
