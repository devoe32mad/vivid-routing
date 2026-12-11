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

## Enterprise-first clarification (December 11, 2026)

Mike clarified that the primary enterprise workspace must support the organization selling advertising, not the advertiser buying marketing. The default view is therefore **Placement & Sales Insights**: active contracted advertising value, new contract activations in the selected dates, available inventory and listed-term potential, pending requests, placement rankings by contract value and scans separately, oldest available listings, assigned sales team ownership and recorded activity/follow-ups, renewal work and QR tracking checks. The prior advertiser/business-type analysis is preserved as the secondary Advertiser outcomes view. Full-term contract value is not cash earned/collected; listed potential is not revenue. Inventory aging is calculated from the best recorded listing date, not an invented continuous unsold duration. Audit updates on a responsibility are not assumed to be personal rep actions; CRM logged actions use actor IDs and simulated outreach is separately labeled. CRM-off hides CRM activity, not the underlying placement responsibility work or saved records.


## Revenue Growth upgrade (December 11, 2026)

Inventory utilization uses distinct active, eligible inventory rows: booked/sold divided by booked + available + reserved status, with excluded records listed separately. Utilization can be reviewed by location, program and type. Revenue opportunities prioritize computable listed full-term values and link straight to the selected placement's sponsor discovery form; a recorded business category is suggested only with three distinct comparable sponsors and placements. The link pre-fills a search keyword without initiating a search, spending provider credits or sending outreach.

Pricing review uses one latest actual executed contract per distinct placement overlapping the last 365 days. Comparable records must have the same recorded location, program and advertising type, known positive value and a term within 10% of the target duration. At least three distinct placements and sponsors are required. Peer values are normalized to the same number of days; differences over 15% trigger review only. No implied price increase or decrease, and no normalization of issue/event/season terms into invented durations. Renewal review uses the current contract value and terms. The revenue outlook shows active contract value, renewal term value, deduplicated pending-request potential and listed potential separately; never sum overlapping opportunities or invent probabilities.
