# Native invitation acceptance test

December 3, 2026. Separate synthetic acceptance environment; production and the existing private review remain unchanged.

Current acceptance: Mike confirmed that the published advertiser self-setup flow works and reaches the native QR setup choice with the synthetic placement and campus already attached. The local native HTTP test now also covers QR creation and initial campaign completion. Real QR scanning, reporting, artwork/proof and the remaining release gates are not marked complete by that confirmation.

## Purpose and implementation

The existing approval, contract, password-setup, session and advertiser My Setup routes remain native. A dedicated launcher composes the same staging adapters and uses a new Postgres database in the existing private-review Railway project. It initializes synthetic fixtures only and refuses an unmarked existing database. It cannot connect to the live database or the original synthetic-staging project's database.

The launcher blocks ordinary outbound HTTP and native provider SDK calls. A separate transport retains one bounded mail capability: the native approval invitation to `mike@vividspots.com`. The recipient cannot be changed in the review form. Sending additionally requires the fixture's exact request ID, approved status, matching active customer and selected advertiser, unexpired native setup-token hash, and the private Site origin. Extra links, CC, BCC and attachments are rejected. The subject/body identify this as a synthetic private test.

`vivid_invitation_delivery` persists the send attempt before calling the mail provider. Concurrent/repeated sends cannot issue a second request. A timeout, rejected response or uncertain receipt cannot trigger an automatic retry. A successful provider response is recorded as **accepted**, not delivered. The ledger stores no raw setup token or email body. Ordinary startup, GET, page refresh and mail-scanner requests cannot send or authenticate.

The review page requires the private gateway secret, a native session and a valid POST form token to initiate the test. It performs the existing organization-owner login and request approval. The email then leads to native password creation and the original request-specific advertiser setup. The test never creates a password on Mike's behalf.

The two mail variables are references to the previous private review's existing test key and sender; no production credentials are copied. General outreach, payments, live tracking and live data imports remain disabled. Environment mode `disabled` blocks sends; `manual` permits only the deliberate review-form POST. There is no automatic send-on-start setting.

## Verification completed locally

- Native approval through the dedicated review POST reaches the bounded mail adapter with the correct Mike recipient and native setup URL.
- Invalid form tokens and public backend requests are denied; loading and refreshing the test page send nothing.
- Repeated and concurrent requests generate one provider call, with an idempotency key and durable receipt.
- Wrong recipients, account links, origins, revoked access, expired tokens, CC/BCC and extra links fail before an external call.
- Provider rejection and timeout persist their state, suppress retry and do not leak provider bodies.
- The native password setup page opens; fetching it leaves the visitor unauthenticated.
- The previous complete native password/portal journey and baseline database tests continue to pass.
- Private gateway tests preserve owner access, native login routes, same-origin POST protection and cookie/header filtering.

Local mail responses are captured. These tests do not establish inbox delivery.

## Deployment boundary (initial hold)

Automatic approval review rejected creating a Railway web domain for the acceptance backend because it would make an endpoint internet-reachable beyond the requested private staging boundary. No domain was created and no alternative route was used to bypass that decision. The owner-private Site proxy is prepared separately, but cannot be connected until that boundary is approved. The proposed backend requires its gateway secret on every application request; only a minimal health check is unauthenticated. The Site separately enforces owner-only access.

Until approval, keep `INVITATION_TEST_MODE=disabled`, do not send an invitation, do not publish a nonfunctional gateway, and do not change the existing live or review routes. The user must explicitly approve the guarded internet-reachable backend before requesting its domain again. Once connected, confirm the private URL is functional before initiating the Mike-only mail test. Actual inbox arrival, manual password creation, native placement/QR setup, and browser acceptance remain outstanding.

## Prepared checkpoint (before approval)

All 11 targeted native/mail/baseline test groups and five private gateway tests passed. Native code is committed at `4fc6104ae5745e5bfb8820843b14b62a0d5aa566` on draft PR 198. No deployment was applied for this acceptance environment.

- Railway account link: `link_6ad9ea269b1481918197a07e1b373fbb`.
- Existing private-review project: `f700ff69-e1cc-4a55-a234-afb06b2e65a7`; environment: `b081ab8b-9e62-4a12-b721-856b836690a4`.
- New, staged app: `native-invitation-test`, `c11fa076-e9e8-49fe-b5fc-e2c87f4effeb`; pinned to the native code commit above; start `node staging/invitation-start.js`.
- New, staged Postgres: `f40d51a5-9899-4210-8090-04ce2cc419a4`; volume `ac7ff51c-f969-4197-bfdf-76bdd5ce939a`. These are separate from the existing review SQLite volume and original native-staging database.
- Pending Railway patch: `538861a3-ed7e-4a67-84b6-3cd9471bf306`, 64 non-destructive changes affecting only the two new services and new volume. No managed database configuration edits and no domain.
- New owner-private Site: `appgprj_6b119572b7608191a8767e5b82b5103f`. Its expected origin is `https://vivid-native-setup-test.michaelandrewdevoe.chatgpt.site`; this is NOT a published link yet.
- Gateway source pushed at `95bde0e5d16c7022086c7c769d4130293abbc014`. Its access secret is saved as a Sites runtime secret; no backend URL is configured. The same generated secret is in the pending Railway app variables. No secret is stored in source.
- App mode is `disabled`; mail key/sender reference `private-vivid-portal.SJN_DIGEST_RESEND_KEY` and `private-vivid-portal.SJN_DIGEST_FROM`. Production credentials were not copied. No provider request was made.

After explicit approval of the network boundary: apply the reviewed isolated app/database patch, verify readiness and unauthenticated denial, create the protected backend domain, configure the new private gateway, publish it privately, and validate the URL. Only then set `INVITATION_TEST_MODE=manual` and initiate the existing approved Mike-only send through the review POST. Do not reset the database or ledger to retry an uncertain send.

## Approved web connection

Mike explicitly approved the protected internet-reachable test address on December 3, 2026 after the boundary and its access protections were explained. The initial automatic-review hold above is resolved for this scoped test; it is not permission to expose production or make the Site public.

The isolated app/database patch was applied. Postgres deployment `df89fc65-3633-4bbd-be23-5c746d68ffc2` succeeded. App deployment `70fc59ee-0411-4a8b-a4e8-a38a2f5e6ebc` succeeded with sends disabled. The app's guarded backend domain is `https://native-invitation-test-private-review.up.railway.app` (domain ID `194f2dfc-63fd-4089-a9de-b8cbd6ff0a32`). Direct HTTP checks confirmed health 200, anonymous My Setup and review page 401, authenticated private review 200, and legacy test-email 403. No email was sent by these checks.

The subsequent deliberate-send configuration deployed successfully as `e16a9637-616e-4b6b-a342-7ecb150f98cd` at 11:37:32 Eastern. Deployment metadata reports revision `71ca449d347e3d96fd954953673b6e94fe36cb68` (documentation successor of the tested code revision); its native code is unchanged. Mode is now `manual`, meaning only the approved review-form POST can send. Opening the page and restarting remain inert. The HTTP checks were repeated successfully, including the send-button markup, without submitting the form.

The owner-private Site has exactly its owner in its access policy, zero external visitors and runtime environment revision 2 with the backend URL and matching access secret. Its existing prepared gateway archive is ready for private publication from `95bde0e5d16c7022086c7c769d4130293abbc014`. Publication and actual browser/inbox/password acceptance are separate from backend readiness and must be recorded when observed. No mail provider request or delivery is claimed at this checkpoint.

The existing private review still runs deployment `c9ca609b-2553-4cfc-86f7-b3dfc64bfef3`; the live production app still runs `a6a8fdb3-a0aa-4502-aca1-5b2dd6e86662` from November 3. PR 198 remains draft and unmerged.

## Browser acceptance and next-step verification

The private gateway was submitted for publication from source `95bde0e5d16c7022086c7c769d4130293abbc014`, with version `appgver_d25b20a823d88191934c0fecd1b6de3d` and deployment `appgdep_29d830c318e081919d5d89e9d56ca41c`. Mike subsequently opened the published flow, shared the native **Choose Your QR Setup** screen for Synthetic placement / Synthetic Campus A, and confirmed **“flow is working correctly.”** Both QR choices carry `space_id=1` and `marketplace_request_id=1`. This is user-reported browser acceptance; it is not an independent inbox or delivery-ledger audit.

The expanded `test/native-sponsor-handoff.test.js` passed against the composed native app and a fresh local PostgreSQL-compatible database. It submits the real native QR and campaign forms and verifies:

- Approved placement, campus and contract dates prefill the QR form; another advertiser's submission for that request is denied.
- Creating the QR preserves the selected advertiser and contract, and carries the saved request/QR IDs into campaign setup.
- Campaign setup prefills the advertiser and destination. Saving the initial campaign preserves its exact destination URL, customer, organization and request IDs.
- Native Basic setup automatically creates the active QR/campaign assignment, completes the request and links the original contract to the QR.
- The advertiser sees the saved QR/campaign in native My Setup; the other synthetic advertiser does not.
- Setup creates no scan/conversion events. The test does not fetch the redirect, send live email, or change deployed data.

This checkpoint changes only test coverage and documentation. No application code, environment, deployment, live records or provider sending configuration changed. Continue browser acceptance with QR creation, campaign destination, then bounded scan/reporting and artwork/proof checks before promotion.

## Private QR opening correction

Mike reported “This operation is disabled in private staging” when opening the QR. The acceptance guard blocked every `/r/` request, including the QR created by the approved synthetic setup journey. A staging-only boundary now permits the original native scan, Offer/Maps/Waze and Customer Action handlers for the exact acceptance request's QR. The original network-private staging guard and production entrypoint are unchanged.

Every permitted visit still requires the owner-private gateway, an authenticated native customer, the exact synthetic request/organization, matching active advertiser/customer links, a nonarchived QR and the request's active campaign. Follow-up action clicks must reference a recent scan for that same QR and campaign; destination IDs must belong to that campaign. Anonymous visitors continue through native sign-in. Other accounts, QR IDs, malformed paths and non-GET requests are denied before recording events. Missing campaign setup offers a direct continuation instead of the blanket staging error; a saved inactive campaign points back to My Setup.

Only these deliberate private QR visits write scan/click events, through the original native handlers, into the isolated acceptance database. No conversions or revenue are manufactured. General tracking/ingestion endpoints, payments, outreach, provider access and maintenance routes remain blocked. Invitation sending and its one-attempt receipt are unchanged.

All 11 targeted invitation/native/baseline test groups passed after this change. The composed native HTTP journey covers incomplete setup, anonymous/wrong-account/unknown-QR/HEAD/POST denial, a Customer Action redirect retaining its scan ID, the legacy Offer path, an imported QR destination and access revoked after setup. The test records exactly three synthetic scans, one Customer Action click and one Offer click, with no conversion events or additional mail. Deployment is limited to `native-invitation-test`; the existing review, original private staging and production are not deployment targets.

The single staged source-pin change was applied as patch `7a52fb1c-02fb-4d9c-9c95-229224a7bd40`. Deployment `b1906bba-b7c4-44a4-9746-479053c7e761`, pinned to `a1cca3352c29ae9ffc5fb36fd8da279a07adf01c`, reached **SUCCESS** on December 3, 2026 at 12:04:36 Eastern. No environment variables, credentials, databases, domain policies or mail receipts were changed, and no pending Railway changes remain. Read-back confirmed the original review remains at `c9ca609b-2553-4cfc-86f7-b3dfc64bfef3` and production at `a6a8fdb3-a0aa-4502-aca1-5b2dd6e86662`.

A separate read-only HTTP check from the workspace timed out at the outbound proxy before returning application responses. Deployment success and the local composed-native tests are confirmed; the deployed authenticated QR journey still needs Mike's browser retest. No deployed scan or invitation was triggered by this verification attempt.
