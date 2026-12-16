# Native workflow production release

December 8, 2026. The feature migration is deployed to Vivid production. New-enterprise business acceptance and live invitation delivery remain to be completed.

## Production evidence

- Application: `https://vivid-routing-production.up.railway.app`; platform entry `/platform-login`, organization entry `/org-login`. Advertisers continue through native `/login` and `/my-setup`; the private sandbox `/advertiser-login` route is not a production entry point.
- First workflow deployment: `856ddf84-6ad3-423c-9786-3ef9f9abb3ba`, code `904834834d4ed03ab5942beeb72ea18a5193be2a`, healthy at 11:17 AM Eastern. Runtime source fingerprint: `bb74f940ac1ddca8ec4362c33d224bbac98219ba5d42cb8445200f1adde45f5f`. Native renewal startup completed with zero activations.
- Access-response correction deployment: `8dc501a5-4d27-4a17-991a-601f1f894c8a`, pinned code `05bc2cd466ec9902b4f9238eb49653292a8d9567`, successful at 11:25 AM Eastern. Runtime fingerprint `eda3316c90516411bbdfbfc39287bb5f929234505d963f45877f7edc258a7166` matches the local composition. This follow-up only corrects the anonymous Revenue Pipeline response and adds regression coverage. All three GitHub release checks passed; renewal startup again completed with zero activations.
- Fresh production database volume backup: `40a6327a-b83a-48b7-bb19-bdc157427c9e`, December 8 at 11:00 AM Eastern, 1296 MB, retained without expiry. This volume snapshot has not itself been restore-tested; the separate logical recovery below passed.
- Schema deployment: `c8d6627d-4d91-493e-8c0d-cdefa40c2a3b`, code `904834834d4ed03ab5942beeb72ea18a5193be2a`, committed at 11:03 AM Eastern. Applied `001-workflow-settings`, `002-campaign-plans`, `003-sponsor-discovery`; no pending migrations. The finite schema job exited afterward.
- The application uses `node native/start.js`, Node 22, production configuration and exact existing database host/port/database pins. Original credentials and persistent sessions are retained. Its source is pinned to a specific integration commit; later branch pushes do not automatically deploy it.
- Original daily cron remains on `main` with its original command/schedule. No database-service deployment or production data cleanup occurred. No sandbox accounts, prospects, schools, contracts or activity were imported.

The rollout keeps the original Revenue Pipeline, Sales Rep Report, responsibility records, native advertiser setup and account hierarchy while adding Overview, Sponsors & Pipeline, optional CRM settings and saved Campaign Builder plans. Production-composition tests verify active platform admins can access all organizations without school memberships; location and advertiser scope remain enforced.

Final external smoke checks confirmed readiness 200, native login and organization login 200, protected workflow/rep routes denied with 403, and My Setup redirects to login. The first smoke check found the legacy Revenue Pipeline returned 500 for a missing organization/session. The deployed follow-up now returns 403 and a sign-in message; report queries and authorization are unchanged. The current production deployment is healthy and has no pending Railway changes.

## Live-data recovery rehearsal

December 8 at 10:59 AM Eastern: private job `662c26ef-83ed-4993-8b11-4218eb07eb7a` completed on pinned code `d395f4e56bf0e9d7352c84e90777e2b36de990ba`. A 40,314,319-byte logical archive was restored to a distinct private PostgreSQL 18 server. All 27 protected native table counts/schema/row fingerprints and exact decimal financial groups matched. The three feature migrations applied on the copy; applying again changed nothing. All seven feature tables stayed empty. Checkpoint fingerprint: `4319e39ea48bb4057b691c8cca44deaed56ad3ab70f7ae32aedb0b4e56afee89`.

The source was accessed read-only. The 27-table checkpoint and custom-format dump shared an exported repeatable-read snapshot. The isolated restore used one transaction, no clean/drop/create-database command, and no application, provider, email or cron startup. Source/destination server identities were checked as distinct; an occupied destination is refused. The runner removed its private transient archive and exited. The recovery database remains private, with no public domain/TCP endpoint and no application attached. It contains a live-data copy and must not be used for outreach or customer testing.

This validates logical recovery and the explicitly protected tables, not the volume snapshot, global PostgreSQL roles/ownership/grants, every legacy table, external uploads or analytics integrations. Production can legitimately receive new activity after the snapshot; never repair such differences automatically.

## Safe startup and schema boundary

The production command composes reviewed native source installers in memory, retains native customer/demo presentation and scope boundaries, mounts the new workflow, and preserves the original scheduled-renewal startup/hourly processing. It never runs legacy startup seed, database-polish, diagnose or responsibility-seeding entrypoints. The optional HFHS visual installer was already skipped by the legacy command on this source and remains omitted. Asset serving, marketplace descriptions and the MCA concept notice are retained through import-safe Express wrappers.

Required configuration: `VIVID_NATIVE_WORKFLOW=production-v1`, `NODE_ENV=production`, existing persistent `SESSION_SECRET` (at least 32 characters), correct HTTPS `BASE_URL`, existing `DATABASE_URL`, and exact `WORKFLOW_EXPECTED_HOST`, `WORKFLOW_EXPECTED_PORT`, `WORKFLOW_EXPECTED_DATABASE`. Never put credentials in source or release reports. Staging/test-password/private-gateway/invitation-test variables cause startup to refuse. Startup checks migration receipts read-only; it does not apply schema. `/_workflow/health` returns readiness only after a database check.

`migration/workflow-job.js` defaults to a read-only plan. Rehearsal executes and rolls back; apply uses a separate bounded transaction and advisory lock. It creates seven empty feature tables and `vivid_workflow_migrations`, refusing wrong targets, missing native tables, staging markers, untracked feature objects, unknown/out-of-order receipts and checksum/schema-fingerprint changes. It does not write native business rows, change accounts, import records or perform destructive rollback. Reapplication is a verified no-op.

The default legacy `npm start` chain is unchanged in source but is not the new production application command. Do not accidentally switch the app back to it or make the existing cron follow the integration branch.

## Verification and limits

GitHub `native-workflow`, `recovery-postgres` and `sponsorship-performance` checks passed for the initial production pin. Tests include real PostgreSQL 18 pg_dump/pg_restore with concurrent source activity, refusal to overwrite a recovery target, transactional schema preservation, native password sessions, platform and organization roles, revoked/demoted accounts, responsibility/report values, and captured-email approval to password/native My Setup/QR/campaign/report handoff. Local staging, startup, demo isolation and database-outage regressions also passed. These checks use synthetic fixtures and captured mail; they do not establish delivery to a real inbox.

Company discovery and AI draft providers are not connected in production. Manual saved plans work; the UI states that company search/draft assistance is not connected. Automated outreach has not been activated. Native approval/invitation handling is retained, but no real email was sent during this release. Artwork/proof redesign and Performance Insights expansion remain deferred.

## Rollback and next acceptance

A code rollback must retain the additive schema and any new customer work. The first healthy workflow deployment `856ddf84-6ad3-423c-9786-3ef9f9abb3ba` is the immediate rollback point for the narrow access-message follow-up. The pre-migration deployment is `a6a8fdb3-a0aa-4502-aca1-5b2dd6e86662` on `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`; its legacy startup includes data jobs and needs review before reuse. Do not restore the production database volume or drop feature tables as an application rollback.

PR 198 remains unmerged because the original cron follows main; coordinate that service before merging. Production is already deployed from an explicit reviewed pin. Recovery/schema jobs are finite, non-public services; neither is the live application.

Next, create a fresh enterprise through native onboarding and verify inventory/approval with CRM off, CRM/rep ownership when enabled, Campaign Builder save/resume, an invitation to Mike's approved inbox, password creation, original advertiser setup, QR destination and campaign/report linkage. Keep real outreach/payment side effects controlled. Do not use sandbox customers or the recovery copy for this acceptance journey.

## Enterprise navigation correction

The first migrated Overview omitted the original enterprise navigation, making existing modules difficult to reach. The correction restores the native destinations on every migrated workspace: Locations, Advertisers, Advertising Inventory, Advertising Requests, Contracts, Renewals, Revenue Pipeline, Performance Insights, Reports, Administration and Help. Sponsors & Pipeline, Campaign Builder and Sales Rep Report remain available alongside them. All enterprise links retain one authorized organization parameter and the selected location. Platform users also get a return link to their permitted control center (Enterprise Customers for super admins; Platform Admin for admins). Add Sponsorship and card action labels are visible buttons; the underlying links retain keyboard accessibility.

Native HTTP regression tests follow all 15 navigation destinations as both platform roles and an organization owner. Administration is hidden from location-scoped/read-only members; Add Sponsorship is hidden from read-only members. Following navigation preserves contract, event, QR and responsibility records. The existing Administration route's super-admin-only shortcut now also accepts active persisted platform admins through the shared scope check, rejecting disabled/demoted sessions. Verified demo behavior remains unchanged.

Production-composition navigation/roles and sponsor handoff: 11 checks passed locally. Staging-composition navigation/roles, workflow behavior and demo regressions: 21 checks passed locally. No live business rows or schema are changed by this correction. Browser screenshot validation could not run in the local environment because its Chromium binary is missing; do not describe the HTTP checks as a visual walkthrough. Current production deployment `eaded6ad-eb39-4803-a72d-e8f249dd34f0` reached SUCCESS on December 8 at 11:49 AM Eastern, pinned to `27ebb7e315beebd13e60f99be56659d1cc0caef2`. All three GitHub release checks passed. Runtime source fingerprint `51a9449ff20cd360359e66724793dfe6f50fb1a79c2876f027a389c5e55fface` matches the tested composition; readiness returned 200 and both login pages returned 200. Native renewal startup reported zero activations. The deployment changed only the application code pin; no database migration, customer data update, credential or cron change was made. The prior deployment `8dc501a5-4d27-4a17-991a-601f1f894c8a` remains the immediate code rollback point.

## Reviewed enterprise rollout

The reviewed enterprise experience is the intended replacement for Vivid’s current live environment. The first production rollout covers the SJN Overview and Campaign Builder using SJN’s native records. `VIVID_REVIEWED_LAYOUT_ORGS` selects the organizations that use these layouts. The SJN rollout uses `23`. A wider rollout is a separate release decision. Layout selection does not grant organization access or change the email pilot recipient, send limit, or follow-up schedule.
