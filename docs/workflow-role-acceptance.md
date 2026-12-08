# Native workflow roles and responsibility verification

December 3, 2026. Integration branch and private synthetic staging only.

Mike confirmed that an active platform admin must have platform-wide access, with no school membership required. Mike parked artwork uploads and placement-proof changes. They are deferred from the current migration increment. Current work is Campaign Builder, Sponsors & Pipeline, native logins, permissions and responsibility; Performance Insights follows migration.

## Correction

The composed native app reproduced an access gap: disabling a platform administrator blocked Campaign Builder and Sponsors & Pipeline, but the same cached session could still open the native Sales Rep Report. `responsibility-routes.js` trusted the platform role stored in the session without checking the current user record.

The shared responsibility/report access function now requires an active persisted user whose current role remains `admin` or `super_admin`. Disabled, missing or demoted accounts fail before reading reports or saving a sales rep. Authorized platform administrators still select an organization without requiring membership in that school. Normal organization membership checks and verified demo behavior are retained. This correction covers routes using the shared responsibility layer; it is not a complete audit of every legacy platform-admin route.

## Native HTTP verification

The new test composes the actual native server, PostgreSQL-compatible schema, native password login and database-backed sessions. It adds synthetic organization/district administrators and a user with different roles at two schools. It does not create a test sign-in bypass or send email.

| Scenario | Verified result |
| --- | --- |
| Platform `admin` and `super_admin` | Open Overview, Campaign Builder, Sponsors & Pipeline, Sales Rep Report and Revenue Pipeline for either synthetic organization without school membership. Both roles can save plan changes and add a native sales rep; administrator actions preserve the assigned owner and existing CRM links. |
| Owner, organization admin, district admin | Open permitted organization-wide records, including the restricted campus; another school is denied. |
| Location manager and read-only member | Open their permitted sponsor; another campus and its inventory filter are denied. Advertiser sessions cannot enter these organization workspaces. |
| One person, two school memberships | Separate native logins retain manager access at one school and read-only access at the other. URL/form organization changes cannot switch authority. |
| Reviewed Campaign Builder plan | The selected manager remains plan owner, opportunity owner and follow-up assignee. Reopening through all authorized roles resumes the same plan and CRM links. |
| Existing native financial records | An existing $2,500 active synthetic contract, QR/event counts, responsibility records and native Sales Rep Report tables remain unchanged after plan review. The reviewed plan creates its expected forecast opportunity only. |
| Role changed while a form is open | Downgrading the manager to read-only denies a save with the previously valid form token; the saved plan is unchanged. Revoking location access denies both reads and writes despite the rep assignment. |
| Disabled or demoted platform session | Campaign Builder, Sponsors & Pipeline, Sales Rep Report, Revenue Pipeline and a direct rep-creation POST reject the old session. Restoring the active platform role restores authorized report access. |

Validation: 27 other targeted tests passed, then all eight checks in the corrected native role test passed (35 passing checks in total). Coverage includes workflow edits, draft/review/resume, optional CRM, discovery with sample providers, unchanged financial/ownership records, the composed native acceptance flow repeated twice, native invitation/self-setup/QR/reporting, bounded mail and independent demo sessions. Local mail transport is captured; no additional invitation or deployed tracking event was created.

The change does not alter revenue calculations, account assignments, database schema, data imports, provider settings or production startup. Private deployment evidence is recorded below after terminal success; do not infer a production release from this checkpoint. PR 198 remains draft and unmerged.

Remaining work: browser acceptance of the migrated school workflow; real provider/contact/AI quality; remaining legacy permissions and write paths; genuine-data mapping and financial reconciliation; isolated restoration of the production backup. Artwork/proof stays parked at Mike's request.

## Private deployment checkpoint

Code `10070af82f819de9173fba74d27c4819897cc2d9` is pinned in both private native environments:

- Original network-private staging: deployment `705734d5-3e99-4274-9ed5-de3111878269` reached SUCCESS at 14:42:19 Eastern on December 3, 2026. Its launcher still requires the native 43-check acceptance sequence before returning healthy. No domain or provider capability was added.
- Owner-private advertiser acceptance: deployment `fd624a7b-9dd0-4ae5-b302-204c78687571` reached SUCCESS at 14:47:37 Eastern. Read-back showed one running replica, no warnings/criticals and no pending work. Native email, password and QR guards remain in place. No new invitation was submitted.

Each reviewed deployment patch changed only its app's source commit pin. No variables, access policies, credentials, databases or volumes changed. The extra active-admin write checks are a test/documentation successor to that code; they require no app redeployment.

The older sandbox review remains at deployment `c9ca609b-2553-4cfc-86f7-b3dfc64bfef3`. Production remains at `a6a8fdb3-a0aa-4502-aca1-5b2dd6e86662`, with no staged changes. These checks do not claim a browser walkthrough of every migrated screen or a production release.
