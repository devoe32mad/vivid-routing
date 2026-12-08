# Native workflow production release candidate

December 8, 2026. Prepared and tested locally; not deployed to production.

## Startup

The candidate command is `node native/start.js` (`npm run start:workflow`). It composes the reviewed native source installers in memory, retains native customer/demo presentation and scope boundaries, mounts the new workflow, and keeps the original listener's scheduled renewal startup/hourly processing unchanged. It never runs the legacy startup seed, database-polish, diagnose or responsibility-seeding entrypoints. Source files are not rewritten on disk. The optional HFHS visual installer was already skipped by the legacy command on this source (missing use-strict anchor); it remains omitted rather than introducing a new visual change.

Asset serving, marketplace descriptions and the existing MCA concept notice are preserved through import-safe Express wrappers. The legacy default `npm start` command still works as before; production and cron configuration have not been switched. The new app command must be selected explicitly at release. Do not change the daily job's command or accidentally follow this branch with auto-deploy.

Required configuration: `VIVID_NATIVE_WORKFLOW=production-v1`, `NODE_ENV=production`, the existing persistent `SESSION_SECRET` (at least 32 characters), the correct HTTPS `BASE_URL`, the existing `DATABASE_URL`, and `WORKFLOW_EXPECTED_HOST`, `WORKFLOW_EXPECTED_PORT`, `WORKFLOW_EXPECTED_DATABASE`. No credential values belong in source or a release report. Staging-mode, test-password, private-gateway and invitation-test variables cause startup to refuse. The app checks the applied migration receipts read-only before compiling the native server. A missing or changed receipt prevents listening. `/_workflow/health` returns only readiness after a database check.

The migrated builder does not automatically inherit Apollo/OpenAI credentials or sample providers. Manual saved plans work; company search and draft assistance clearly say they are not connected. Provider activation and automated outreach are separate, still-unverified integration work. Native approval/invitation delivery remains in the original native flow. No real email was sent in these local checks.

## Separate schema operation

`node migration/workflow-job.js` defaults to a read-only plan. It pins the exact database hostname, port and database name before connecting; URL query overrides are refused. Set `VIVID_WORKFLOW_MIGRATION=rehearse` to execute and roll back, or `apply` for the reviewed release operation. Merely starting the app never applies DDL.

The three existing feature DDL definitions create seven empty tables and a separate `vivid_workflow_migrations` ledger. The runner uses one transaction, a migration advisory lock and bounded statement/lock/idle timeouts. It refuses staging markers, missing native tables, untracked workflow tables, out-of-order/unknown receipts and changed checksums or feature-schema fingerprints. Fingerprints include columns, constraints and indexes. It performs no native business-row writes, account changes, repairs, imports or destructive down-migration. Repeating apply is a verified no-op.

## Validation

- 17 local migration/audit/preservation checks passed: plan without writes, rehearsal rollback, apply/reapply, partial failure and clean retry, wrong-target refusal, staging rejection, schema drift, and unchanged fingerprints/decimal financial groups across 27 protected native tables.
- Nine production-composition HTTP checks passed using normal native password login and PostgreSQL sessions: both platform roles across schools, scoped school/advertiser access, retained owner/follow-up/report values, revoked/demoted sessions, and the captured-email approval → password → original My Setup → QR → campaign → report journey. Public readiness and explicit disconnected discovery are checked too.
- Nine corresponding staging-composition checks passed.
- Legacy startup, responsibility and demo isolation checks passed. Eight CCPS review checks initially failed identically on the untouched baseline because their October invitation window had expired. The test module now uses a fixed October clock; all ten CCPS checks pass without extending a real review link or changing application access.

These are local PostgreSQL-compatible PGlite fixtures and captured mail, not a production deployment, provider delivery receipt or live-data recovery test. The native renewal listener is checked byte-for-byte against the existing listener; no renewal job is executed against live data by the tests.

## Remaining launch work

1. Rehearse a live-database logical backup into a separate private database, with source access read-only and no application, email, provider, payment or cron startup. Compare consistent-snapshot record fingerprints and exact financial groups, then apply/reapply the feature schema on the copy. Do not restore over the original live volume. The December 2 volume backup exists but has not itself been restore-tested.
2. Complete the deployment configuration and integration review, including provider activation scope. Record a rollback to the previous application deployment; retain additive tables and new customer work if rolling back code.
3. Apply the reviewed schema once, deploy the pinned application command, verify platform/organization/advertiser entry points and preserved native revenue/rep reports, and then run Mike's full acceptance journey with a newly created enterprise customer. Do not import sandbox businesses or schools. Artwork/proof redesign and Performance Insights remain deferred.

Railway read-only checks on December 8 confirmed production app/cron/database unchanged and no staged changes; the live database is PostgreSQL 18. The original private staging and invitation-acceptance deployments remain on their December 3 application code.

## Private recovery runner (December 8)

`migration/recovery-job.js` is a separate, finite PostgreSQL 18 job. Source and destination host/port/database are explicitly pinned, and their server system identifiers must differ. It refuses a destination containing any user relations/functions and holds a target advisory lock. Source sessions and pg_dump default to database-enforced read-only access. The 27-table checkpoint and custom-format dump share one exported repeatable-read snapshot, so concurrent live customer activity cannot create a false comparison. Source extensions beyond plpgsql, foreign servers, subscriptions and event triggers require separate review and stop the job.

The restore uses one transaction and no clean/drop/create-database commands. It restores into a new private database, compares native records and exact decimal groups, applies/reapplies only the feature schema, and checks seven feature tables remain empty. No application, email, cron, fixture or provider module is present in the minimal recovery image. Output contains controlled phases, pass/fail flags and an aggregate fingerprint; archive files are private and removed at exit. A failed restore/migration never triggers cleanup or repairs of the copied database. Repeating the entire job on an occupied target is refused.

This proves logical recovery and the explicitly protected tables only. Global PostgreSQL roles/ownership/grants, every legacy table and the December 2 volume snapshot are outside the comparison. Existing native role/access tests remain a separate release check. A PostgreSQL 18 CI test uses synthetic services and a concurrent source write to exercise exported snapshots, real pg_dump/pg_restore, migration preservation and refusal to overwrite an occupied target.

### Live-data rehearsal result

December 8, 2026, 10:59 Eastern: private job `662c26ef-83ed-4993-8b11-4218eb07eb7a` completed on pinned code `d395f4e56bf0e9d7352c84e90777e2b36de990ba`. A 40,314,319-byte logical archive was restored to a distinct private PostgreSQL 18 server. All 27 protected table counts/schema/row fingerprints and exact financial groups matched. The three feature migrations applied on the copy; a second application changed nothing. All seven feature tables stayed empty. Checkpoint fingerprint: `4319e39ea48bb4057b691c8cca44deaed56ad3ab70f7ae32aedb0b4e56afee89`.

The job exited and removed its transient archive. The recovery database has no public domain/TCP endpoint and no application/cron/email process. Production was read-only during this rehearsal. GitHub recovery-postgres, native-workflow and sponsorship-performance checks on this commit are green. The next release operation uses `migration/release/Dockerfile`, containing only the transactional migration runner, native table list and reviewed DDL; it cannot start the application or seeders. Production release evidence will be added after deployment, not inferred from this rehearsal.
