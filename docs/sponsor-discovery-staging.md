# Sponsor discovery and draft review in native staging

December 3, 2026. This checkpoint adds durable sponsor discovery and draft-suggestion review to the native platform integration branch. It is enabled only by the private, synthetic staging launcher. Production server.js and the production start command are unchanged.

## User flow

1. Choose permitted inventory in Campaign Builder, then open **Find new sponsors**.
2. Search companies by business keyword and headquarters location. Results appear as clickable cards with business type, location, provider identity and source links. Each search has a durable success/failure receipt.
3. Review a company and explicitly choose an existing authorized sponsor or create a new sponsor. Identical names never merge automatically. The action creates or resumes one native draft plan; it does not contact the company or reserve inventory.
4. Review the prefilled placement/quote/owner. Contact email stays blank for new company-only records until a valid contact is recorded. Draft-only saves create no sales opportunity or task.
5. Request a suggestion from the saved plan. The proposed subject, message and review notes stay separate from the original. Explicitly applying it returns the plan to Draft, preserving price, owner and existing CRM links. Save a reviewed draft to add/link native CRM records when CRM is enabled.

The organization-level CRM-off preference now also prevents new opportunity/task creation from a reviewed campaign plan. Existing linked CRM records remain intact. Sponsor discovery and plan preparation remain usable.

## Implemented boundaries

Migration 004 adds PostgreSQL search receipts, scoped candidate/provenance records, and versioned outreach proposals. Migration checksums are enforced on guarded staging startup. Records carry organization, inventory and location identity. Source business type is retained separately from verified business classification for future Performance Insights; it is not used as a performance ranking.

Search requests have durable submission keys and a per-organization hourly limit. Repeated searches reuse provider IDs per placement/location. The first company facts remain stable for review; later receipts do not silently replace the identity or enrolled sponsor. Enrollment is transactional and locks the candidate row. It never merges by company name or email. Permission and inventory availability are checked again after provider work and before saving.

Proposals carry saved-plan version, canonical input hash, provider/model metadata and status. Duplicate generation requests reuse the same version's proposal. Changed plan/source facts reject an old suggestion. Applying text requires a separate reviewed action and writes a normal plan activity snapshot. Generation failures retain the original draft and a sanitized failure receipt. There is no delivery, simulation of delivery, reservation, contract, payment, QR activation or portal-account creation here.

Newly enrolled advertisers are visible only through their permitted location association (or existing native access). Organization membership, read-only restrictions, location scope, ownership rules, pricing permission, CSRF and stale-write checks remain in force. Native Revenue Pipeline, Sales Rep Report and advertiser My Setup are preserved.

## Provider integration status

Apollo company-search and OpenAI Responses adapters are implemented and contract-tested with mocked responses. They require explicit injection; workflow routes do not read environment keys or enable a provider automatically. Search is limited to one 25-result page per action. Apollo location filters are headquarters-based, not a verified campus radius or branch search. No contact enrichment is included in this checkpoint.

The actual staging app injects a clearly labelled, fixed **sample provider** after checking the synthetic database marker. Two fictional same-name companies exercise identity handling. Draft suggestions are fixed sample text, not AI output. Existing staging guards still reject outbound credentials and external HTTP. No live Apollo/OpenAI calls, provider credits, email delivery or real-business imports have been tested or enabled.

Provider contracts checked against official documentation:
- https://docs.apollo.io/reference/organization-search
- https://developers.openai.com/api/docs/guides/structured-outputs

## Validation and remaining gates

Local suite covers native authorization, native-session persistence, saved plans, optional CRM, real-identity reuse, duplicate submissions, same-name companies with distinct IDs, missing contacts, source changes, revoked/read-only access, retained drafts, provider errors, bounded request contracts and unchanged contract/event counts. The composed native-server acceptance flow runs twice and checks that plans, candidates and proposal receipts are reused rather than duplicated.

Nine native HTTP checks extend the prior 31 to 40. First startup deliberately adds one fictional advertiser, one plan and one reviewed native CRM opportunity/follow-up. The recovery aggregate will therefore have six advertisers rather than five and a new fixture hash. It still excludes new workflow tables from its hash; the native acceptance checks separately verify those records.

Remaining: live-provider enablement and real response validation; verified contacts/local branches; sample-to-live data separation review; AI quality evaluation; customer email invitation and self-setup into the native advertiser portal; visual acceptance; full role/write matrix; production data mapping/reconciliation; isolated restore of the production backup. This checkpoint does not clear production release gates or complete the migration.

## Verified deployment

All 17 local test groups passed. Railway deployment `ec19d92b-c4fb-49b8-b025-c46c6ee368be`, pinned to `abf81297c158ee7c6401944b2ca69da135cc63bb`, passed all 40 native acceptance checks against PostgreSQL at 10:33 Eastern on December 3, 2026. The health check succeeded at 10:33:32 Eastern. The sample company, plan, suggestion application and reviewed native CRM link were exercised by the deployed server.

The recovery aggregate has six advertisers, six users, two organizations, three locations, one sales rep, one responsibility assignment, zero contracts and zero events. Its new fixture hash is `cf9095e54cd46b5c927db7ecc2fa086221e0581419bc3f911617e3cb360a327c`; the increase from five advertisers is the intentional fictional discovery acceptance record, not imported customer data. No public staging endpoint or outbound provider credentials were added. Production app and cron were rechecked and remain on `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`.

## Native handoff follow-up

See `native-sponsor-handoff-staging.md` for the subsequent native approval/self-setup checks, selected-sponsor identity correction, and Apollo two-bucket response handling. The free connector lookup is separate from the still-disabled staging provider adapters.
