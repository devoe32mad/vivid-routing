# Read-only migration preflight

This inspection runs separately from the live web app. It imports neither `server.js` nor the startup installers/seeders. It does not migrate data or grant access.

`migration/read-only-audit.js` checks a single repeatable-read, read-only PostgreSQL transaction, sets query/lock timeouts, collects schema metadata and bounded aggregate counts, and rolls back even on success. Monetary sums remain decimal strings. Missing tables/columns and invalid relationships are reported rather than repaired. Passwords, email addresses, sponsor names, notes, destinations and individual event data are not exported.

`migration/audit-job.js` is the preferred one-time internal runner. It opens no HTTP listener, refuses a database hostname/port mismatch, enforces read-only connection defaults, closes its pool after inspection, and exits. A five-minute process deadline bounds the job. The aggregate report goes to restricted deployment logs, never to the source repository. Its TLS setting matches the existing platform and the Railway Postgres template's self-signed certificate.

`migration/audit-service.js` is an alternative HTTP wrapper with authenticated reports and expiring access. Its proposed production deployment and public domain were rejected by automatic approval review. The staged creation was discarded; it was not deployed and no domain was created. Do not use that wrapper for production without explicit approval.

## Operation

First prefer an already authorized database connection or existing runner. Railway's available connector could not execute arbitrary SQL, and the existing browser database console reported that it could not connect through SSH on December 2. No production audit has run.

The remaining proposal requires explicit approval: run a one-time internal service in `exciting-grace` with start command `node migration/audit-job.js`, no public domain, no health check, no cron, no application startup, no pre-deploy command, no payment/email/provider keys and restart policy `NEVER`. Pin the reviewed commit so branch pushes cannot rerun it. Delete the temporary service after privately capturing the report. This proposal is prepared but not staged or deployed.

Set only `VIVID_MIGRATION_AUDIT=read-only`, `AUDIT_EXPECTED_HOST`, and `AUDIT_EXPECTED_PORT`. Resolve `DATABASE_URL` through Railway's reference to the existing app variable, without reading or copying its credential into source or chat. Do not publish the report in GitHub. No bearer token or public port is needed for this job.

The initial target is the database endpoint identified for the separate Vivid Postgres service. If the endpoint comparison fails, stop and resolve the discrepancy rather than relaxing the check. An audit success confirms the app's database reference resolves to that endpoint. Do not assume that a database containing similarly named tables is the live application's database without that confirmation.

This audit is not a database backup and does not certify migration readiness. Before any production write, obtain a verified backup, rehearse restoration in isolation, and complete organization/user/asset mapping. A preflight report with skipped checks or existing inconsistencies must be reviewed explicitly.

## Initial infrastructure findings, December 2, 2026

- The live app and daily job remain in `exciting-grace`, with no pending configuration changes at inspection time.
- A Postgres 18 service in `marvelous-encouragement` contains the Vivid table families. Railway listed zero volume backups, no automatic backup schedules and no point-in-time recovery. Its connection to the live app still requires the endpoint check above.
- A separate private project, `vivid-workflow-staging`, has been created with a `staging` environment. Its fresh Postgres 18 deployment succeeded (`65e718a2-0f48-4f94-bf00-91f23a37813b`). No production data was copied. This is the database foundation; a staging application and migration rehearsal are still outstanding.
- The migration branch contains only the plan and standalone audit code at this checkpoint. No live overview, pipeline, Campaign Builder, login or revenue behavior has been changed.

Validation: `node --test test/migration-audit.test.js` passes six checks covering PostgreSQL write rejection, exact decimal totals, relationship/owner diagnostics, cleanup on failure, target refusal before connection and authenticated report access. Tests use disposable PGlite databases and synthetic records; the live PostgreSQL audit remains a separate step.
