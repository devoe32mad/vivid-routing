# Read-only migration preflight

This inspection runs separately from the live web app. It imports neither `server.js` nor the startup installers/seeders. It does not migrate data or grant access.

`migration/read-only-audit.js` checks a single repeatable-read, read-only PostgreSQL transaction, sets query/lock timeouts, collects schema metadata and bounded aggregate counts, and rolls back even on success. Monetary sums remain decimal strings. Missing tables/columns and invalid relationships are reported rather than repaired. Passwords, email addresses, sponsor names, notes, destinations and individual event data are not exported.

`migration/audit-service.js` is a temporary inspection service. It uses a dedicated bearer token for `/audit`, serves only generic status from `/healthz`, expires within 24 hours and closes its database pool immediately after the inspection. It refuses to connect unless the configured database hostname and port match the expected target. Its TLS setting matches the existing platform and the Railway Postgres template's self-signed certificate.

## Operation

Use a separate service with start command `node migration/audit-service.js`, no application startup command, no cron, no payment/email/provider keys, no pre-deploy command and restart policy `NEVER`. Pin the reviewed commit so later branch pushes cannot run it again.

Set `VIVID_MIGRATION_AUDIT=read-only`, `AUDIT_EXPECTED_HOST`, `AUDIT_EXPECTED_PORT`, `PORT=8080`, an expiry in `AUDIT_EXPIRES_AT`, and a dedicated randomly generated 64-character hexadecimal `AUDIT_ACCESS_TOKEN`. Resolve `DATABASE_URL` through Railway's reference to the existing app variable, without reading or copying its credential into source or chat. Never write the token, database URL or report to GitHub. Retrieve `/audit` with an Authorization bearer header, not a query parameter. Delete the temporary service after the report is captured; its automatic expiry is only a fallback.

The initial target is the database endpoint identified for the separate Vivid Postgres service. If the endpoint comparison fails, stop and resolve the discrepancy rather than relaxing the check. An audit success confirms the app's database reference resolves to that endpoint. Do not assume that a database containing similarly named tables is the live application's database without that confirmation.

This audit is not a database backup and does not certify migration readiness. Before any production write, obtain a verified backup, rehearse restoration in isolation, and complete organization/user/asset mapping. A preflight report with skipped checks or existing inconsistencies must be reviewed explicitly.

## Initial infrastructure findings, December 2, 2026

- The live app and daily job remain in `exciting-grace`, with no pending configuration changes at inspection time.
- A Postgres 18 service in `marvelous-encouragement` contains the Vivid table families. Railway listed zero volume backups, no automatic backup schedules and no point-in-time recovery. Its connection to the live app still requires the endpoint check above.
- A separate private project, `vivid-workflow-staging`, has been created with a `staging` environment. A fresh Postgres 18 service was staged there. No production data was copied.
- The migration branch contains only the plan and standalone audit code at this checkpoint. No live overview, pipeline, Campaign Builder, login or revenue behavior has been changed.

Validation: `node --test test/migration-audit.test.js` passes five checks covering PostgreSQL write rejection, exact decimal totals, relationship/owner diagnostics, cleanup on failure and authenticated report access. Tests use disposable PGlite databases and synthetic records; the live PostgreSQL audit remains a separate step.
