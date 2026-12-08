# Feature-only migration and record preservation

December 3, 2026.

Mike's decision: migrate the workflow features; leave simulated schools, businesses and activity behind. Preserve current production customer records in place. After the full migration, test the complete journey with a new enterprise customer. Artwork/proof redesign and Performance Insights remain deferred.

There is no sandbox business-data import, prospect promotion, account merge, data reset or production cleanup in this phase. Even sandbox public-research prospects remain outside the migration. Existing live customer/demo records are not deleted based on names or inferred test status.

## Protected records

`migration/preservation.js` captures a bounded, repeatable-read, database-enforced read-only snapshot of 27 native tables: the 25 tables in the existing migration audit plus contract documents and events. Each table has an exact row count, schema fingerprint and ordered row fingerprint. PostgreSQL hashes its own JSONB text representation, so large numeric values never pass through JavaScript floating-point values. Only hashes, counts and grouped financial sums leave the database; individual rows, credentials, names, emails and QR destinations do not.

The financial groups keep contract value, opportunity forecast, request price, inventory price and event value separate. Sums are decimal strings. They do not assert collected payments, infer conversions from scans or classify revenue as cash received. Missing tables/financial columns, invalid counts or numeric amounts, timeouts and tables exceeding 100,000 rows cannot produce a successful comparison.

`migration/preservation-job.js` is an internal read-only runner using the existing audit's exact hostname/port guard and read-only connection defaults. It has no HTTP listener, app startup, seeder or migration invocation. It is prepared but has **not** run against production. Its output includes private aggregate financial information; keep it out of public GitHub, pages and application routes.

Before/after equality is intended for an isolated migration rehearsal or a controlled checkpoint. Real live activity between snapshots can legitimately change events or customer records; investigate differences rather than repairing or overwriting them automatically. The 27 tables are an explicit boundary, not complete coverage of every legacy integration, session, upload store or analytics table.

## Completed local rehearsal

`test/feature-migration-preservation.test.js` constructs the native schema and existing-customer fixtures in disposable PGlite, then applies the actual three workflow schema modules inside transactions. It never calls the staging bootstrap or imports the sandbox database.

- All seven new workflow/settings/plan/discovery tables start with zero rows. No sample organizations, advertisers, plans, discovery candidates, contracts, payments or events are inserted by these migrations.
- Applying the schema twice leaves the three migration receipts unchanged and all 27 protected tables identical.
- A failure after partial DDL rolls the new tables and migration receipts back; a subsequent clean application succeeds and existing records still match.
- A synthetic contract aggregate of `9007199254740993.03` is preserved exactly, along with an explicit zero-price placement, duplicate-name advertisers in different organizations, owner/membership links, forecast, next action, printed QR destination and campaign/events.
- The comparison catches a one-cent transfer between contracts even when the total stays identical, changed follow-up ownership and changed QR destination. It separately detects a changed financial total.
- Incomplete/oversized checkpoints fail closed. An attempted write inside capture is rejected by PostgreSQL and rolled back.
- The audit now recognizes active `admin`/`super_admin` ownership without school membership, while still flagging disabled users and ordinary users without memberships. It changes no user roles or memberships.

Validation: `node --test test/feature-migration-preservation.test.js test/migration-audit.test.js` — 12 passing checks.

These tests validate the feature DDL and comparison logic against the composed native test schema. The staging schema modules retain their staging ledger. On December 8 a separate production migration runner and source-only startup composition were prepared and tested locally; see `production-workflow-release.md`. They are not yet deployed. Do not deploy `staging/start.js`, `staging/invitation-start.js`, fixture loaders, test-account routes or sample discovery providers to production.

## Production checkpoint

Read-only Railway checks on December 3 reconfirmed the production Postgres service's original deployment, no pending changes, and backup `ed9cc34d-7cf6-4e05-9599-c8ee5cef3461` (December 2, 1289 MB, kept until deleted). PITR remains off. No backup restore, database copy, data deletion or production configuration change was performed.

The available volume restore action swaps the original service's volume; it must not be used as an isolated rehearsal. An isolated provider-supported restore or a controlled logical backup/restore remains necessary before production release. A logical backup rehearsal would validate that logical backup, not the existing volume snapshot.

## New enterprise acceptance after migration

Create a fresh enterprise through the intended native onboarding route, with a platform admin and separately scoped organization/admin/rep/advertiser users. Confirm that inventory and approval work with CRM off; enable CRM and verify owner/follow-up tracking, Campaign Builder, sponsor invitation delivery, password creation, native portal, QR routing, campaign/report linkage and retained Revenue Pipeline/Sales Rep Report. Keep real outreach and payment side effects explicitly controlled for that test. No sandbox accounts or activity are needed.
