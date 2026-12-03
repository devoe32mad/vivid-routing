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

## Remaining work

Campaign Builder has not yet been migrated; the Overview currently links the existing native campaign briefs. The new detail page edits existing opportunities and tasks; opportunity creation and the complete onboarding journey remain subsequent work. Native legacy routes are not comprehensively replaced or re-audited by this phase.

Production release still requires schema/data reconciliation, isolated restore testing of the production backup, the complete role/write matrix, financial reconciliation and invitation/self-setup acceptance. The prior synthetic restore test is not a production-backup restore test. Performance Insights follows migration; see performance-insights-next.md.
