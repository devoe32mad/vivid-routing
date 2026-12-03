# Native invitation acceptance test

December 3, 2026. Separate synthetic acceptance environment; production and the existing private review remain unchanged.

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

## Deployment boundary

Automatic approval review rejected creating a Railway web domain for the acceptance backend because it would make an endpoint internet-reachable beyond the requested private staging boundary. No domain was created and no alternative route was used to bypass that decision. The owner-private Site proxy is prepared separately, but cannot be connected until that boundary is approved. The proposed backend requires its gateway secret on every application request; only a minimal health check is unauthenticated. The Site separately enforces owner-only access.

Until approval, keep `INVITATION_TEST_MODE=disabled`, do not send an invitation, do not publish a nonfunctional gateway, and do not change the existing live or review routes. The user must explicitly approve the guarded internet-reachable backend before requesting its domain again. Once connected, confirm the private URL is functional before initiating the Mike-only mail test. Actual inbox arrival, manual password creation, native placement/QR setup, and browser acceptance remain outstanding.

## Prepared checkpoint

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
