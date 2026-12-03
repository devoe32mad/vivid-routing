# Native Overview and Sponsors & Pipeline checkpoint

December 3, 2026. This phase is enabled only by the guarded synthetic staging launcher. The production server and start command are unchanged.

## Behavior

- Organization Overview and Sponsors & Pipeline use the native inventory, advertiser, opportunity, request, task and responsibility records.
- Sponsor links use numeric advertiser IDs. Two sponsors with the same name open separate records. Legacy name-based routes are unchanged.
- Existing Revenue Pipeline and Sales Rep Report remain linked. Responsibility assignments remain in the existing model.
- CRM can be hidden by an organization administrator without deleting records. Inventory, sponsorship requests and sponsor records remain available.
- Stage and follow-up edits write native CRM history in the same transaction. CSRF protection, per-request membership checks and optimistic row versions reject unauthorized or stale changes.
- Organization and location scope are checked on reads and writes. Shared-location opportunities are hidden from members who cannot access every linked location. Read-only members cannot save changes.

## Validation

Ten local test groups passed: six migration-audit tests, three baseline staging tests and one workflow integration test with HTTP/database assertions. Workflow coverage includes duplicate names, cross-organization and cross-location access, shared-location records, revoked membership and location access, read-only access, CSRF, stale updates, successful stage/task writes and native activity, CRM disable/re-enable, retained values/responsibilities and escaped stored HTML.

The staging launcher additionally performs native login and HTTP route checks against PostgreSQL before becoming healthy. Its synthetic fixtures are idempotent and do not create payments, contracts, scan events or external messages.

Verified deployment: `7870be9d78d2f5f98d78479b7df5d4d7b4a9350b`, Railway deployment `5eb17a28-8df8-4939-b726-e32239501b90`, succeeded December 3, 2026 at 09:44 Eastern. All 22 native login/HTTP checks passed on PostgreSQL, including native Revenue Pipeline and Sales Rep Report, platform-admin Overview, duplicate-name sponsor cards, scoped location/organization denials and read-only controls. The app remains private, with no public endpoint.

The expanded synthetic fixture has 6 users, 2 organizations, 3 locations, 5 advertisers, 1 sales rep and 1 responsibility; contracts and scan events remain zero. Its new baseline fingerprint is `3c602628b3f99a3ef5a65bc9b5d896c7b3d37855d9423b4d39aa32d1b9145278`. This intentionally differs from the prior restore-check fixture because this phase adds synthetic workflow records. No new restore exercise was performed in this phase.

Production app and cron deployment IDs were rechecked after the staging deploy and still reference main commit `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`. Successful workflow writes were tested in the local integration test; the deployed startup checks verify native reads/logins and rejected writes. Visual browser acceptance, full production-equivalent data tests and successful-write acceptance on staging remain future gates.

## Remaining work

The next Campaign Builder checkpoint adds a guided inventory/sponsor/outreach draft flow and explicit native CRM linking, with successful-save acceptance. See campaign-builder-staging.md for current validation and deployment evidence. Discovery, AI generation, delivery and the complete advertiser onboarding journey remain subsequent work. Native legacy routes are not comprehensively replaced or re-audited by these phases.

Production release still requires schema/data reconciliation, isolated restore testing of the production backup, the complete role/write matrix, financial reconciliation and invitation/self-setup acceptance. The prior synthetic restore test is not a production-backup restore test. Performance Insights follows migration; see performance-insights-next.md.
