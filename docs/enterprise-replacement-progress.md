# Enterprise portal replacement

Status as of December 8, 2026: preparation branch only; the complete replacement is not deployed.

## Scope agreed with Mike

Replace the enterprise experience with the reviewed sandbox as one coherent portal, in a separate staging app/database before production review. Keep the original advertiser portal, customer invitation/password/login paths, email record links, organization/location roles, sales responsibilities, existing revenue pipeline and live records. Do not import sandbox businesses, schools or synthetic activity. Artwork changes and new Performance Insights work are deferred.

- Branch: `integration/enterprise-sandbox-replacement-20261208`
- Base: `1326228e03afa4b331cd22f116dc48e4b0be81b7`
- Reviewed sandbox frontend source: Site `appgprj_6ad8f7810338819184204e8264bd6e4e`, version 57, commit `fb75fc93b6bf6d56eafa6b83faed032354be9388`. The private-platform adapter contains additional reviewed fixes and must also be reconciled; the original frontend alone is not the whole reviewed application.
- Production remains pinned to `27ebb7e315beebd13e60f99be56659d1cc0caef2`. Nothing in this branch has been promoted.
- The isolated `vivid-workflow-staging` project already exists. No deployment of this branch, reset of its database, or production data change has been performed during this replacement preparation.

## Enterprise Excel summary

Mike identified **Reports → Export Excel**. The existing `/org-export/report.xlsx` code already creates summary metrics, but has no in-sheet executive heading, organization or period context and no explicit opening-tab selection. The user's downloaded workbook has not been inspected, so the reported absence of the sheet itself has not been reproduced.

The replacement branch now makes Executive Summary the explicit visible opening worksheet. It adds the organization, reporting period, permitted location selection, report reader, generated time and confidentiality label. Existing numeric metrics, formats and detailed worksheets are retained. The PDF and advertiser export handlers are unchanged. The transform is installed in both native and staging source compositions, and fails if the native summary boundary changes.

Validation:

- `node --test test/enterprise-report-summary.test.js`: 6 checks pass. Runs the composed native Excel and PDF handlers, serializes and reopens actual XLSX bytes, compares all 18 PDF summary metrics for populated/filtered, empty and existing HFHS demo-label cases, checks detail worksheets and access denial, and verifies PDF/advertiser routes remain unchanged.
- `NATIVE_TEST_COMPOSITION=production node --test test/native-workflow-roles.test.js test/native-sponsor-handoff.test.js`: 11 checks pass. Disposable database and captured mail only. Covers active/inactive roles, location scope, native approval invitation/password/QR/campaign handoff and unchanged financial/responsibility records. No real email was sent.
- These are automated local checks, not a browser visual review or a live download verification.

## Still required for the full replacement

1. Port the reviewed sandbox enterprise views and workflow, including private-adapter fixes, onto organization-scoped native records. Exclude hardcoded SJN identities, bundled example businesses and simulated onboarding/checkout.
2. Use one enterprise navigation/layout across native location, inventory, sponsor, contract and report pages. In particular, the current native `organizationNav` still links Campaign Builder to `/org-campaign-builder-requests`, while the partial migration links `/org-campaign-builder`. This is the route regression Mike encountered. Preserve existing collaboration records under an explicit secondary destination rather than deleting their functionality.
3. Add the missing cross-page regression: Overview → Location → Campaign Builder, plus refresh/back/deep-link behavior. Current tests follow links from Overview but do not establish consistent navigation inside the destination pages.
4. Deploy only to isolated staging, verify the complete enterprise journey and original advertiser handoff, and provide a working review URL. Production promotion follows review of that replacement.
