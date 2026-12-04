# Phase 16A — E-commerce Monitor Backend

Date: 2026-10-17 (Asia/Karachi)

Status: Backend implementation complete. Full backend regression passed. Client UI is Phase 16B. Physical Android acceptance remains deferred.

## Scope and design

Adds a feature-gated `ECOMMERCE_MONITOR` service for price and optional stock observations from authorized public HTTPS JSON endpoints. Commerce checks create ordinary one-execution `PUBLIC_DATA_FETCH` `TestingTask` records. They continue through the existing task allocator, node identity checks, Android WebRTC/VpnService executor, public-fetch response validation, and transaction settlement. The backend does not fetch a target from its own network, introduce a browser executor, change VPN/WebRTC behavior, or alter ordinary task allocation and settlement.

Both `ECOMMERCE_MONITOR_ENABLED=false` and `PUBLIC_DATA_FETCH_ENABLED=false` are preserved in defaults and `.env.example`. Creation requires both flags; the durable scheduler runs only if both flags are enabled. No flag or readiness restriction is bypassed.

## Configuration and limits

| Setting | Default | Bounds / rule |
| --- | --- | --- |
| `ECOMMERCE_MONITOR_ENABLED` | `false` | Must be explicitly enabled together with public fetch |
| `ECOMMERCE_MONITOR_SCHEDULER_INTERVAL_MS` | `15000` | 5000–60000 ms |
| Target URL | — | Public HTTPS port 443, no URL credentials or fragment; existing target DNS/SSRF validation applies |
| Response media type | — | `application/json` (optional UTF-8 charset), as supported by the existing Phase 11 contract |
| Response size | — | At most 16 KiB, enforced by the existing public-fetch validator and commerce parser |
| JSON field path | — | Dotted properties and numeric array indexes; max 256 characters / 16 segments; blocks prototype keys, `$` paths, unsafe and excessive indexes |
| Interval | — | 5–1440 minutes |
| Maximum runs | — | 1–500 |
| Credit budget | — | Positive integer, at most 50,000 credits and no more than quoted cost × maximum runs |
| Active monitors per client | — | 25 |
| History response | — | Max 500 observations; endpoints paginate chronologically by sequence |

Price fields accept JSON non-negative decimal numbers or decimal strings. The parser preserves the original JSON numeric lexeme before conversion to safe integer minor units, rejects currency overprecision and out-of-range values, and returns normalized decimal strings. Currency must be a supported ISO 4217 code; fraction digits follow `Intl` currency metadata (PKR is explicitly two digits). Price direction is `initial`, `increase`, `decrease`, or `unchanged`. Percentage change is rounded to basis points and exposed as a percent string (for example `5.53`). Stock supports booleans, non-negative quantities, and recognized availability strings (`true/yes/available/in stock`, `false/no/unavailable/out of stock/sold out`).

## API contract

All routes require a valid bearer token and `platform_client` or `both` role. Reads and cancellation are scoped to the authenticated owner. Creation requires an `Idempotency-Key` header containing 8–100 safe characters; the same key and payload return the prior monitor, while a changed payload conflicts.

### Create monitor

`POST /api/ecommerce-monitors`

```json
{
  "productName": "Example Widget",
  "productUrl": "https://shop.example/api/product/123",
  "targetRegion": "Pakistan",
  "priceFieldPath": "product.price.amount",
  "currency": "PKR",
  "stockFieldPath": "product.inventory.quantity",
  "intervalMinutes": 60,
  "maxRuns": 24,
  "creditBudget": 240
}
```

Response: `{ "serviceType": "ECOMMERCE_MONITOR", "monitor": ..., "pricePerRunCredits": n }`. The monitor starts with `nextRunAt` due immediately. Creation transactionally reserves the complete approved budget.

### List, details, history and cancel

- `GET /api/ecommerce-monitors?limit=100` — owned monitors, newest first (limit 1–100).
- `GET /api/ecommerce-monitors/:id?limit=25` — monitor, bounded observation history and summary.
- `GET /api/ecommerce-monitors/:id/history?limit=100&beforeSequence=25` — chart-oriented observations in ascending sequence; `nextBeforeSequence` supports older-page retrieval.
- `DELETE /api/ecommerce-monitors/:id` — stop future checks, cancel unassigned queued work, and return unused credits. A dispatched run remains bound to its existing settlement path; any remaining unused budget is returned once it becomes terminal.

Observation entries include sequence, timestamp, configured and assigned-node regions, status, currency, integer minor units, normalized decimal price, previous price, direction, percentage change, optional stock availability, HTTP status, response latency/size, and bounded failure reason. The API stores no raw response body. `priceHistory`, `availabilityHistory`, daily points, success/failure counts, and change counts are derived from persisted observations only.

## Scheduling, security and financial behavior

- Atomic Mongo transaction claims one in-flight observation per monitor and creates exactly one linked one-request `PUBLIC_DATA_FETCH` task.
- Unique monitor/sequence and task/observation indexes protect idempotent run creation. The scheduler reconciles persisted queued tasks that were not yet added to the task queue.
- Task settlement verifies task, monitor, client, region, endpoint, service type, run cost, and observation identity in the existing transaction. Failure settlement is idempotent and releases the reserved run amount back into available monitor budget; terminal unused budget is refunded through existing wallet idempotency keys.
- Only a successful, validated 2xx JSON response with configured price (and valid configured stock value, if selected) updates current/previous price and availability. Transport errors, non-2xx responses, malformed JSON, missing fields, invalid decimal/currency precision, and bad stock values create failed observations and do not change price history.
- JSON values are parsed without prototype inheritance; `__proto__`, `constructor`, `prototype`, `$`-prefixed paths, over-deep paths, and oversized numeric indexes are rejected.
- Failed observations do not fabricate zero prices, availability, or changes. Their failure reason is bounded and common credential-like query strings/Bearer tokens are redacted.

## Files changed

- `netshare-backend/models/EcommerceMonitor.js`
- `netshare-backend/models/EcommerceObservation.js`
- `netshare-backend/models/TestingTask.js`
- `netshare-backend/config/env.js`, `netshare-backend/.env.example`
- `netshare-backend/services/ecommerceMonitorService.js`
- `netshare-backend/services/ecommerceMonitorScheduler.js`
- `netshare-backend/controllers/ecommerceMonitorController.js`
- `netshare-backend/routes/ecommerceMonitorRoutes.js`
- `netshare-backend/services/taskSettlementService.js`
- `netshare-backend/services/secureTaskRoutingService.js`
- `netshare-backend/workers/taskWorker.js`
- `netshare-backend/controllers/taskController.js` (capability response)
- `netshare-backend/server.js`
- `netshare-backend/tests/phase16aEcommerceMonitor.test.js`

## Verification and remaining work

Focused tests: **8/8 passed**. Coverage includes dual feature gates, URL/region/path/currency validation, exact minor-unit conversion, budget reservation and idempotency, `PUBLIC_DATA_FETCH` task linking, persisted task settlement, historical price and stock changes, malformed-response refunds, client-role and owner isolation, cancellation idempotency, and concurrent scheduler claims. Full backend regression: **302/302 passed across 23 test files** on an isolated local MongoDB replica-set database (`netshare_phase16a_regression_final_20261017`) with test port **18160** and commerce, public-fetch, uptime, content-change, and browser-inspect flags set false. Existing port 8000 was not stopped or used. A final focused rerun passed **8/8** against separate isolated test databases.

No React or Flutter UI was added. Physical Android testing remains deferred; do not interpret backend scheduling tests as evidence of Android execution. Phase 16B must add client configuration/history screens and browser verification before the feature flags are considered for activation.
