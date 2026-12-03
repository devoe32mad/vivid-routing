# Read-only migration preflight

This inspection runs separately from the live web app. It imports neither `server.js` nor the startup installers/seeders. It does not migrate data or grant access.

`migration/read-only-audit.js` checks a single repeatable-read, read-only PostgreSQL transaction, sets query/lock timeouts, collects schema metadata and bounded aggregate counts, and rolls back even on success. Monetary sums remain decimal strings. Missing tables/columns and invalid relationships are reported rather than repaired. Passwords, email addresses, sponsor names, notes, destinations and individual event data are not exported.

`migration/audit-job.js` is the preferred one-time internal runner. It opens no HTTP listener, refuses a database hostname/port mismatch, enforces read-only connection defaults, closes its pool after inspection, and exits. A five-minute process deadline bounds the job. The aggregate report goes to restricted deployment logs, never to the source repository. Its TLS setting matches the existing platform and the Railway Postgres template's self-signed certificate.

`migration/audit-service.js` is an alternative HTTP wrapper with authenticated reports and expiring access. Its proposed production deployment and public domain were rejected by automatic approval review. The staged creation was discarded; it was not deployed and no domain was created. Do not use that wrapper for production without explicit approval.

## Operation

First prefer an already authorized database connection or existing runner. Railway's available connector could not execute arbitrary SQL, and the existing browser database console reported that it could not connect through SSH on December 2. The user subsequently approved a temporary internal audit service with no public URL and its removal after inspection.

The authorized one-time service ran in `exciting-grace` with start command `node migration/audit-job.js`, no public domain, no health check, no cron, no application startup, no pre-deploy command, no payment/email/provider keys and restart policy `NEVER`. It was pinned to commit `fc200e51e45799989c32ba5f7468b7989bf4cbcd`. The report was captured privately, then the temporary service was deleted. Do not assume approval for a different runner, a public endpoint or a production data mutation from this completed inspection.

Set only `VIVID_MIGRATION_AUDIT=read-only`, `AUDIT_EXPECTED_HOST`, and `AUDIT_EXPECTED_PORT`. Resolve `DATABASE_URL` through Railway's reference to the existing app variable, without reading or copying its credential into source or chat. Do not publish the report in GitHub. No bearer token or public port is needed for this job.

The initial target is the database endpoint identified for the separate Vivid Postgres service. If the endpoint comparison fails, stop and resolve the discrepancy rather than relaxing the check. An audit success confirms the app's database reference resolves to that endpoint. Do not assume that a database containing similarly named tables is the live application's database without that confirmation.

This audit is not a database backup and does not certify migration readiness. Before any production write, obtain a verified backup, rehearse restoration in isolation, and complete organization/user/asset mapping. A preflight report with skipped checks or existing inconsistencies must be reviewed explicitly.

December 3 scope clarification: the user chose a feature-only migration. No sandbox business, school, prospect or simulated history will be imported; existing native production IDs and relationships are preserved in place. The new local preservation rehearsal is documented in `feature-only-migration.md`. The standalone ownership audit now treats active platform admins as authorized without school membership; the earlier captured production audit has not been rerun with that reporting correction.

## Completed checkpoint, December 2, 2026

- The live app and daily job remain in `exciting-grace`, on their original November 3 deployments. After the temporary service was deleted, the environment contained only those two original services and no staged changes.
- The live app's database reference passed the exact hostname/port guard and reached Postgres 18 in `marvelous-encouragement`. The audit verified a repeatable-read snapshot with database-enforced read-only mode and completed successfully at 16:48 UTC (11:48 a.m. Eastern).
- All 25 target tables were present. No checks were skipped, and the eight implemented relationship checks found no broken references or scope mismatches. These are bounded structural checks, not a complete authorization audit.
- Existing owner/membership review flags and demo responsibility records were captured privately for mapping review. Do not automatically repair them, grant membership, promote demo assignments or infer user access from a rep label.
- A manual volume backup named `Vivid pre-migration baseline 2026-12-02` completed at 16:54:30 UTC (11:54 a.m. Eastern). Railway reports 1289 MB and no expiration. Backup ID: `ed9cc34d-7cf6-4e05-9599-c8ee5cef3461`. Automatic schedules and point-in-time recovery remain off.
- The separate private project `vivid-workflow-staging` now runs the native application and Postgres 18 with synthetic records only. App deployment `916241bb-0f1a-4278-b963-456dacd5a678` is pinned to `220ba417ead802c6aa868cf3e5ccc392a7fb25a2`. Both services have no public domain or TCP proxy. Twelve native HTTP/login/access checks passed before and after a staging-only backup restore; see `staging-baseline.md`.
- The migration branch contains planning, standalone audit code and the guarded staging launcher. No live overview, pipeline, Campaign Builder, login or revenue behavior has been changed. The production baseline remains `cc19111e4ebf646522e8b8c5e141c6b30a7a6048`.

## Production backup restore rehearsal is still outstanding

The completed production volume backup has not been restore-tested. A separate synthetic staging backup was restored successfully at 17:33 UTC, with record hashes and native checks matching at 17:34 UTC (12:34 p.m. Eastern). This validates the staging recovery procedure, not the production backup. Railway's volume restore stages a replacement volume on the original service; applying it to production would replace the live database's served state. Do not apply that action as a staging rehearsal. The current connector has no create-fork operation, the browser's environment duplication form describes copying services/configuration rather than restoring this backup, and PITR is off. Enabling PITR would redeploy the production database and is a separate operational change.

Before a production migration, establish an isolated restore route (a provider-supported copy of this backup or a controlled PostgreSQL logical backup restored into a separate private database), verify startup and compare counts, exact money totals, memberships and relationships. A logical restore test would validate that logical backup; it would not prove this volume snapshot restores correctly. Keep app credentials, sessions, payment keys, outreach providers and background jobs out of the rehearsal. Use synthetic or approved sanitized data for the application staging instance.

Provider references checked December 2: [volume backups](https://docs.railway.com/volumes/backups), [point-in-time recovery](https://docs.railway.com/volumes/point-in-time-recovery).

Validation: `node --test test/migration-audit.test.js` passes six checks covering PostgreSQL write rejection, exact decimal totals, relationship/owner diagnostics, cleanup on failure, target refusal before connection and authenticated report access. Tests use disposable PGlite databases and synthetic records. The separate live PostgreSQL audit then completed with all implemented checks executed. Aggregate report and financial baseline remain private and are not committed to GitHub.
