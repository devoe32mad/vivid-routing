# Performance Insights — after migration

Confirmed with Mike on December 3, 2026. This work follows the platform migration and data reconciliation.

- Strongest advertiser business types: compare dental, restaurants, home services, retail and other recorded categories. Allow organization, location, placement type, campaign and time-period filters.
- Show scan volume, conversions, attributed conversion revenue and renewals with each category, plus advertiser/campaign sample sizes and days active. Keep measured results separate from estimates and missing tracking. Use comparable periods and placement types; do not call a small sample a reliable benchmark.
- Include strongest advertisers and advertisers needing attention (rather than “worst”), sales rep insights, strongest spots, best campaigns and an activity breakdown.
- Separate scan benchmarks, conversion rates and attributed revenue. State each rate's denominator; do not use impressions as measured scans or manufacture conversions from missing tracking.
- Renewal pricing recommendations should reference actual contract terms, inventory pricing, measured engagement and comparable placements. Present them as reviewable suggestions, with evidence and uncertainty.
- Keep unknown/unclassified advertiser types visible. Do not silently infer or overwrite business categories from a name; any inferred classification needs a review path.

Access follows existing organization, location and advertiser permissions. No Performance Insights changes are part of the Overview/Pipeline staging checkpoint.

## Private sandbox implementation (December 11, 2026)

The new enterprise Performance Insights workspace is read-only and enabled only with the reviewed enterprise adapter. It retains the original detailed report via the clearly labeled native-report link. All data is scoped to authorized organization/location IDs; test campaigns are excluded by default. The main report compares equal date windows (default last 30 days), includes business category, placement type, advertiser, campaign and QR filters, and ranks recorded scans rather than asserting profitability.

Business categories come from recorded advertiser requests linked by advertiser ID, never business-name inference. Unknown/conflicting categories are retained as unclassified. QR/campaign/day event counts are aggregated once; duplicate assignment intervals are merged and only scans inside recorded assignment windows contribute to scans per assigned placement-day. Attributed value is recorded conversion value, not verified profit or revenue from contracts. Completed renewal counts use recorded renewed timestamps. Renewal reviews present actual contract and inventory terms, contract-linked recorded activity and same-placement-type median scan rates if at least three other measured placements are available. No pricing changes, campaign changes or subscriptions occur from the report.

The synthetic sandbox intentionally does not invent performance history. A new or inactive organization may have zero recorded activity; missing tracking and small samples are identified rather than presented as failure or reliable benchmarks.
