# Native staging baseline

This is preparation for the sandbox workflow migration, not a production release.
Run `node staging/start.js` only in the dedicated `vivid-workflow-staging` project,
`staging` environment. The launcher refuses other Railway IDs, database hosts,
provider credentials, weak staging secrets, and existing unmarked databases.

Use the private Postgres service reference for `DATABASE_URL`. Set unique random
`SESSION_SECRET` and `STAGING_QA_PASSWORD` values, `VIVID_STAGING=synthetic-only`,
`PORT=3000`, `BASE_URL=http://127.0.0.1:3000`, and `NODE_ENV=production`.
Do not copy production application variables. Do not attach a public domain.

The native application is composed with its source installers in memory. Legacy
demo seeders, repair commands, diagnostic CLI jobs and renewal timers are excluded.
Only static schema DDL is initialized; no native sample data initializer runs.
Production `server.js` and its start command are unchanged. Native Express, pg,
password hashing, authorization and PostgreSQL sessions remain in use.

The initial fixtures contain two synthetic schools, two locations, two advertisers,
and six test users (platform admin, two school owners, location manager, read-only
member, advertiser). All email addresses use `staging.example.invalid`. No test
outreach, payments, campaigns or production customer records are imported.
Restarting preserves saved staging work. Schema changes require an explicit next
migration; the marker hash stops an accidental schema replacement.

Readiness at `/_staging/health` becomes healthy only after native login and access
checks pass. Startup logs contain check names, schema hash and recovery aggregates;
passwords, session cookies and database connection strings must never be logged.

## Recovery rehearsal

1. Observe a successful staging application deployment and record its aggregate
   recovery evidence. Save a named backup of the **staging Postgres** service.
2. In a temporary, unexposed service with the same guarded staging configuration,
   run `node staging/recovery.js mark`. Verify the canary changed and the fixture
   hash stayed the same; remove that temporary job before restoring.
3. Restore that backup to **staging Postgres only**, reviewing the staged target
   before applying it. Never select the production database for this rehearsal.
4. Restart the staging application. Require native login checks to pass, the
   canary to read `baseline`, and fixture counts/hash to match the saved baseline.

This demonstrates synthetic staging recovery. It does not establish that the
production backup has been restored or that production migration reconciliation
has passed. Production backup restoration and business-data reconciliation remain
separate release gates.

Local verification: `node --test test/staging-baseline.test.js` after installing
development dependencies. Deployment uses production dependencies and the explicit
staging start command; never run the repository's legacy `npm start` in staging.

## Fresh-install schema drift

The first native organization-page check exposed missing inventory availability
fields. Comparison with the read-only audit found 21 nullable fields missing from
native `initDb`, plus the campaign brief table maintained by a separate route
initializer. `schema-gaps.js` adds those definitions through a checksummed,
transactional staging migration and reuses the brief initializer's static DDL.
It imports no records and does not modify production.

Production also has older column type/nullability differences, particularly on
advertising requests and location monetary/exposure fields. The synthetic baseline
is not a full schema clone. Exact types, lengths, precision, defaults, constraints
and indexes must be captured and reconciled before business-data rehearsal. The
native admin guard's legacy HTTP 200 `Access denied` response is recorded as a
denial only when its body matches exactly; it is not treated as an admin success.
