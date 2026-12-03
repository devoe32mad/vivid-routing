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
