# Native sponsor handoff verification

December 3, 2026. Private integration branch only; no production deployment or live invitation delivery.

## Confirmed problem and correction

The composed native approval handler selected the first advertiser with a matching business name. A native HTTP test with two same-name records reproduced the wrong contract link (selected advertiser 4, linked advertiser 3). Approval now uses `created_advertiser_id` within the request's organization. It binds an unconnected advertiser to the approved native customer, rejects conflicting account ownership, and preserves existing advertiser ownership/responsibility fields. Without an explicit selected advertiser it creates a separate record and stores that ID; name/email similarity never merges CRM records. Transaction failure rolls back newly created users and contracts.

`workflow/native-onboarding.js` adapts the existing native handlers in memory during staging composition. It does not replace the native account system, My Setup, QR creation, campaign creation, reporting, or revenue calculations. Production's start command is unchanged. The release launcher must explicitly compose this adapter alongside the workflow mount; it is not activated by merely copying the files.

Approval now checks the form session, current user and organization membership, read-only restrictions, location scope, and native `can_manage_contracts` permission before reaching the existing transactional approval handler. Password setup checks its form session, customer role, active account and active organization, and rotates the session after creation. Passwords remain native scrypt hashes; the native request token hash is consumed once. Existing-customer invitation GETs show a continuation into the ordinary native login instead of silently authenticating the user. Mail scanner GETs cannot set passwords or sign in.

The existing post-login installer already retains `marketplace_request_id` for both new and existing accounts. Its request-specific path connects the approved campus and opens the native QR setup choice. That path is deliberately retained.

## Verification

The local native-server test uses the actual composed routes, PostgreSQL-compatible schema, database-backed sessions, native password hashing, and a captured Resend transport. No email leaves the process. It checks:

- The selected second same-name sponsor is linked to the contract/customer; the first record remains untouched.
- Repeated approval creates no second invitation. An unlinked same-name request gets a distinct advertiser.
- The captured message has the native `/vivid-account-setup/:token` URL, expected recipient, and a token whose hash matches the native request.
- New-account password creation, session rotation, token replay denial, request-specific campus connection, QR choice and the original My Setup page work.
- An unrelated advertiser cannot open the request's QR setup. No QR, campaign or measured event is created merely by opening setup.
- Existing advertisers use normal login and return to the exact request.
- Conflicting account links roll back; read-only users, revoked membership and missing location approval permission are denied, including direct POSTs with valid form tokens.
- Expired links, inactive customers and inactive organizations are denied.

All 19 local test groups passed before adding three read-only deployed guard checks; the composed-server acceptance test was then rerun with 43 checks, twice, verifying repeat execution preserves existing workflow records. These three checks read the native approval form and confirm invalid-session and read-only POSTs are denied; they do not approve the persistent staging fixture or send mail.

## Provider observations

A free Apollo connector lookup returned distinct organization IDs for Truly Nolen entities. This confirms connector connectivity only, not the native application's credentials or search adapter. The adapter now supports both Apollo `organizations` and `accounts` buckets, using an account's `organization_id` rather than its account ID. Duplicate names remain distinct; missing organization identity fails instead of making an ambiguous link. Contract tests cover the two buckets and repeated organization IDs.

Read-only configuration checks found a Resend key configured on the live app, no Apollo/OpenAI keys there, and only backend/access settings on the private gateway. No credentials were exported or moved. Synthetic staging continues to reject provider credentials and outbound HTTP.

## Remaining release gates

Real native provider responses and AI output quality; a separately bounded Mike-only delivery environment and actual inbox/link test; completion of QR/campaign/artwork/proof onboarding; visual acceptance; complete role/write matrix; genuine-data mapping and financial reconciliation; isolated restoration of the production backup. The local captured-email test does not prove inbox delivery or a publicly reachable invitation URL. Production remains unchanged.

## Deployed checkpoint

Private Railway deployment `b6af3c90-ca4d-4939-9204-ac607466b2f7`, pinned to code `0ecd391f9ebb4ab4226048105710144fcfaf6b42`, reached SUCCESS on December 3, 2026 at 10:56:55 Eastern. Runtime evidence recorded all 43 native acceptance checks at 10:56:48 Eastern; the health check passed at 10:56:52. This includes the new approval form/session/read-only checks. The captured-email/password/portal journey was tested locally, not sent through the deployed mail provider.

The persistent staging recovery hash remains `cf9095e54cd46b5c927db7ecc2fa086221e0581419bc3f911617e3cb360a327c`, with six users, six advertisers, two organizations, three locations, one rep/responsibility, zero contracts and zero measured events. No public domain, provider credentials or data imports were added. The live app and cron were rechecked and remain on `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`. PR 198 remains a draft.
