# Dashboard sales read-only operations runbook

Status: development branch only. Production synchronization is disabled by default. Do not use this runbook against production until the company administrator has approved the release, storage, token, data definition, and Railway usage budget.

## Modes and side effects

| Operation | Gate | Side effects |
|---|---|---|
| GET /dashboard/sales | DASHBOARD_SALES_ENABLED=true and dedicated token digest configured | Reads existing SQLite in read-only mode |
| Sync CLI, one closed day | DASHBOARD_SALES_SYNC_ENABLED=true and exact shop/path env values | Calls RMS order APIs and writes one day plus sync logs to SQLite |
| Sync CLI --correct YYYY-MM-DD | Same as above | Re-collects one historical closed day and overwrites that day's aggregate transactionally |
| Sync CLI --initialize | Same as above; analytics directory must be empty except its own lock | Creates a new empty SQLite database; never run if any existing files/data are present |

The sync CLI does not run automatically. Do not add a cron, scheduled automation, Railway service, or repeated invocation until usage is approved.

## Preflight before any company-approved production sync

1. Confirm the Railway billing period, included allowance, current forecast, and remaining allowance in the billing dashboard. If the remaining allowance cannot be established, stop.
2. Confirm with the company administrator that the existing RMS order API use is authorized and that this exact sync operation is approved.
3. Confirm `/data` is the existing persistent volume and `/data/analytics/rakuten.sqlite` already exists. Do not initialize if the directory contains any other file. Do not replace or delete the database.
4. Confirm the SQLite schema version is 1 and that the target shop is exactly `IWISS TOOLS`. Never print order details, buyer data, addresses, or order identifiers.
5. Confirm the definition ID and documented sales semantics. Until R-Karte and RMS order aggregates are reconciled, keep them separate and label the RMS aggregate as unverified.
6. Confirm no other sync process holds `/data/analytics/.dashboard-sales-sync-lock`. The CLI uses this directory lock and does not steal stale locks automatically.
7. Run at most one closed day, then inspect only the date, aggregate count, status, and timestamps. Avoid full-month backfills and repeated retries.

## Safe stop and recovery

- A `cooldown` result means do not retry before the one-hour minimum interval.
- A failed or interrupted job leaves a started/failed marker. The reader rejects the current snapshot until a later successful retry completes.
- Existing `shop_day` rows are retained when collection fails. Never manually delete failure markers or edit SQLite to force a green status.
- If the lock exists, determine whether its owner is still running before any cleanup. Never remove it based only on age.
- If the reader returns 503/incomplete, display previous cached dashboard data as stale or unavailable; do not substitute zero.
- Do not use `--initialize` on a populated directory. It is for a confirmed empty new volume only.

## Verification commands (development checkout only)

```bash
npm run test:sales-contract
npm run typecheck
npm test
npm run build
node --test tests/dashboard-sales-sync.node.mjs tests/dashboard-sales-analytics.node.mjs tests/dashboard-sales.node.mjs
```

The source-contract test needs only Node.js. The TypeScript build and SQLite integration tests require the repository's locked dependencies and a compatible Node.js runtime (Node 22+ recommended for node:sqlite). Running these locally in a pre-existing development checkout does not require Railway or RMS credentials. Do not run `npm install` on a production instance.

## Explicitly not done by this document

No production environment variables, tokens, SQLite data, Railway deployment, cron schedule, or RMS order API request is created or changed.

## Backfill duration and daily freshness

The current collector intentionally processes at most one closed day per invocation and enforces a 60-minute cooldown globally for the sync job. If the monthly database is empty, filling a full month therefore requires multiple approved invocations over more than a day; it is not a one-shot bootstrap. Do not remove the cooldown or run a loop to accelerate it without a separate API-call and Railway-cost review.

Before enabling any daily schedule, the administrator must decide whether the existing database is already populated and maintained by another authorized job. If so, reuse that job and do not duplicate it. If it is empty, agree on a bounded backfill plan and the maximum permitted RMS API calls per day first. The read-only route returns incomplete/503 until all required closed dates have successful rows and completion markers.

The current reader verifies completeness and timestamps but does not enforce a maximum age for an otherwise complete historical monthly snapshot. Therefore the dashboard's retrieval timestamp must not be interpreted as proof that yesterday's data was freshly synchronized. A separate freshness SLA/maximum age must be approved and implemented before production reliance.

### Freshness behavior clarification

For the current-month closed-period reader, `closedDates(now)` always includes every closed JST date through yesterday. The validator requires every such date, and each row's `sourceAt` must be at or after the end of that JST day and no later than `now + 60 seconds`. Therefore a successful current-month snapshot necessarily includes yesterday and its collection timestamp cannot predate the start of today in JST. Missing or old yesterday data causes the period to be rejected as incomplete/invalid rather than silently accepted as current.

This is a completeness-based daily freshness gate, not a configurable age SLA. It does not prove that the underlying RMS source is semantically correct or that the source job ran at a particular hour. The dashboard must continue to show the source and retrieval time, and a failed/incomplete response must never be represented as a fresh success. If the company requires a stricter deadline (for example, data available by a fixed morning time), define and test that SLA separately before enabling production automation.

## Product and inventory snapshot exports

- Product sales: use the existing read-only `rms_get_product_sales_quantity` with the approved `manage_numbers` list (1–100) and a bounded date period. Use the multi-product result; do not export a single-product result containing matched order numbers.
- Inventory: use the new read-only `rms_get_inventory_snapshot_json` with the same approved management-number allowlist (1–100). It returns one JSON object with SKU rows and a completeness summary; ERROR rows make `complete=false`.
- Export only the tool's aggregate JSON text to a local file. Do not save raw order detail, buyer/customer information, addresses, phone numbers, or order numbers.
- Import the JSON into the matching dashboard panel. The dashboard validates source, shop, definition, freshness, scope, and fields before replacing the previous local cache.
- Do not run either tool on a schedule or for the entire catalog until API-call budget and approved SKU scope are confirmed. These are manual read-only MCP calls; they are not part of the dashboard's background sales refresh.

### Product sales JSON export

Use `rms_get_product_sales_snapshot_json` with:
- `manage_numbers`: the company-approved exact list (1–100 entries).
- `start_date` and `end_date`: an explicitly bounded `YYYY-MM-DD` period.

The tool returns only aggregate rows (manage number, quantity, tax-inclusive item subtotal, matched orders, item-line count), source/shop/definition/fetch timestamp, period and completeness metadata. It does not return matched order numbers or order details. It is read-only and is not scheduled. Do not use a single-product legacy result for export because that result may contain order-number lists.
