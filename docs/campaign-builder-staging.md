# Guided sponsor plans in native staging

December 3, 2026. This is the saved-plan portion of Campaign Builder, enabled only in the guarded private synthetic staging app. New-business discovery, AI generation, automatic outreach and the full advertiser self-setup handoff remain separate integration work. The existing public campaign briefs, native advertiser My Setup, Revenue Pipeline and Sales Rep Report are retained.

## User flow

1. Choose an available, permitted inventory placement.
2. Search existing authorized sponsors and open the exact advertiser ID.
3. Prepare the outreach draft. Inventory price, billing unit, term, contact and existing responsibility data prefill the form. A price of zero stays zero; a missing price stays unconfirmed.
4. Save a draft and resume it later, or explicitly mark a complete draft reviewed. The page confirms that nothing was sent.

Draft-only saves do not create CRM opportunities or tasks. With CRM enabled, marking a draft reviewed creates one native opportunity and follow-up when none exists for the advertiser/placement, or links an explicitly selected existing opportunity and reuses its open follow-up. Existing CRM value, stage, owner and task are retained. Subsequent draft changes do not silently rewrite linked CRM records. These actions do not reserve inventory or create contracts, payments, QR codes, native campaigns or scan events. CRM-off organizations can still use the plan workflow; CRM data remains stored.

## Integrity and permissions

- A unique organization/inventory/advertiser key prevents duplicate saved plans. Reopening the same selection resumes its plan. Version checks reject stale writes.
- Current organization membership, advertiser/location scope and inventory availability are rechecked on each save. Pricing/term edits require the existing location pricing permission or organization-wide administrative authority. Owner changes require an organization administrator, and the selected owner must retain active access to the location.
- A changed inventory fingerprint rejects an out-of-date form. Saved quotes are retained when inventory changes; published inventory is not updated by draft edits.
- Full-term forecast uses exact decimal arithmetic for compatible standard billing/term units. Custom units require a reviewed explicit estimate. An estimate does not record contract revenue or payment.
- Plan snapshots and native CRM activity are recorded transactionally. No provider credentials, public endpoint or outbound delivery are added.

## Validation

Fifteen local test groups passed, including native public campaign brief/install tests, migration audit tests, native staging initialization, workflow permissions, plan save/reopen, duplicate submission, zero/missing pricing, exact full-term forecasts, existing-opportunity/task reuse, read-only denial, pricing permission, owner-change denial, revoked membership, changed/unavailable inventory, and unchanged contract/event counts. A composed-native-server test also runs all 31 acceptance checks twice with intentionally delayed database session writes and proves the same plan and CRM links are reused.

The deployment launcher adds nine native HTTP acceptance checks to the prior 22. It creates one synthetic draft, marks it reviewed, checks its native CRM link, and then reuses that exact plan on subsequent restarts. This is intentional synthetic acceptance data, never an import of customer records.

Visual browser acceptance, provider discovery/AI/outreach adapters, the full role/write matrix, data mapping, production-backup restore testing and invitation/self-setup acceptance remain release gates. See sandbox-workflow-migration.md and migration-preflight.md. Do not merge or enable this code in production as a completed migration.

## Native acceptance follow-up

The initial deployment stopped on an HTTP access assertion. A subsequent diagnostic run passed all 31 checks on PostgreSQL. Delayed session-store writes reproduced a race in the acceptance client: it followed redirect headers before the response completed and the native session finished persisting. Login, page and plan-save helpers now consume the complete response before advancing. No authorization rules were weakened. The delayed-session regression test passes the full suite twice.

Verified deployment: `58cd58ce17dffa2a6733436b628da38c979ed213`, Railway deployment `9d6a8569-d22b-464a-bf2d-f1915a681350`. All 31 native login/HTTP acceptance checks passed against PostgreSQL at 10:14 Eastern on December 3, 2026, followed by a successful health check. The preceding diagnostic deployment `b13aa76b-43d4-4652-bbbc-92773ae2f812` also passed the save/review flow; the final deployment resumed that plan.

The baseline recovery fixture fingerprint remains `3c602628b3f99a3ef5a65bc9b5d896c7b3d37855d9423b4d39aa32d1b9145278`; this fingerprint covers the baseline fixture, not all newly created plan/opportunity rows. Contracts and events remain zero. Production app and cron still reference `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`. No production code, customer records, public staging endpoint or outbound credentials were changed.

## Discovery follow-up

The next checkpoint adds scoped sponsor discovery, company identity review and separately reviewed draft suggestions. CRM-off now also suppresses new CRM creation from a reviewed plan. See [sponsor-discovery-staging.md](sponsor-discovery-staging.md) for implementation, synthetic-provider limits and newer acceptance evidence.
