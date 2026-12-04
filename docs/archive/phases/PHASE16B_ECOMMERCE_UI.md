# Phase 16B — E-commerce monitoring UI and results

Date: 2026-10-17 (Asia/Karachi)

Status: React and Flutter interfaces are implemented against the Phase 16A authenticated backend contract. Creation remains unavailable unless both required backend capabilities are enabled. Browser screenshot review was attempted but is unavailable in this environment; no screenshot is represented as a verified render. Android physical execution remains deferred.

## Scope and boundaries

Phase 16B adds client-side setup, persisted monitor inventory, and product observation history. It does not alter task allocation, Android execution, WebRTC, VPN routing, or credit settlement. Results continue to come from the authenticated, owner-scoped Phase 16A APIs. Failed and malformed observations do not become price or stock changes, and missing prices remain unavailable rather than zero.

## Interfaces

### React client portal

- Added **E-commerce Monitoring** to the client navigation, with inventory, create, and detail routes under `/client/ecommerce-monitors`.
- The inventory shows product totals, active monitors, latest known stock states, products with a latest observed price movement, completed checks, and consumed credits. Rows show latest valid prices using integer minor units and the backend currency exponent.
- Creation accepts product name, public HTTPS/443 JSON endpoint, supported target region, safe dotted/array field paths, ISO currency, optional stock path, interval, run maximum, and a credit budget. The estimate comes from the existing authenticated `/tasks/estimate` API. The final quote and reservation remain backend-authoritative.
- Details show the saved product/region metadata, latest and previous valid price values, direction and percentage, persisted price chart points, stock timeline, observation table with failed/unknown checks, HTTP and latency metadata, and consumed/available/in-flight/refunded budget plus scheduled-run progress.
- Cancellation requires a confirmation dialog. The UI consumes and displays the cumulative `refundedCredits` value returned in the updated monitor document; it does not calculate or promise a refund.
- The Task Results hub links to the separate e-commerce results area. Existing task result records, filters, and rendering were not changed.

### Flutter client app

- Added **E-commerce Monitoring** to the client dashboard and an e-commerce result link from Results & Evidence.
- Added authenticated list, create, detail, history, and cancellation requests to `ClientApi`, plus a monitor model and integer minor-unit currency formatter.
- The screens provide product/region summaries, gated configuration with regional quote and wallet estimate, price history chart, stock timeline, persisted observation history, error/unknown states, and confirmed cancellation with the backend refund total.
- Added an e-commerce fixture preview to the existing results demo system. It is available only in a debug build with `NETSHARE_RESULTS_DEMO=true`, is prominently labeled **DEMO DATA**, and makes no API or storage writes.

## API mapping

All client requests use the existing authenticated API client and owner-scoped Phase 16A routes:

| UI action | Request and consumed response |
|---|---|
| List | `GET /api/ecommerce-monitors?limit=100` → requires `serviceType: ECOMMERCE_MONITOR` and `monitors[]` |
| Detail and summary | `GET /api/ecommerce-monitors/:id?limit=500` → `monitor`, `summary`, and persisted `observations[]` |
| History/chart | `GET /api/ecommerce-monitors/:id/history?limit=500` → `monitorId`, ascending `observations[]`, optional older-page cursor |
| Create | `POST /api/ecommerce-monitors` with all Phase 16A input fields and an `Idempotency-Key` → `monitor` and `pricePerRunCredits` |
| Estimate | `POST /api/tasks/estimate` with region and one execution → `quote.totalCredits` |
| Cancel | `DELETE /api/ecommerce-monitors/:id` → `monitor`, `cancelled`; refund display reads `monitor.refundedCredits` |
| Capability | `GET /api/tasks/capabilities` → creation requires both `ecommerceMonitorEnabled` and `publicDataFetchEnabled` to be true |

The UI uses only the five target regions accepted by the backend (Pakistan, UAE, USA, UK, India). JSON paths are limited to the backend's supported syntax and reject prototype/unsafe segments. The backend remains responsible for final URL/DNS validation, ISO currency support and exponent, authorization, quote, budget reservation, and refunds. When the backend disables e-commerce history reads, the UI reports that state explicitly. If history remains readable while public fetch is off, it remains read-only and creation stays disabled.

## Data integrity and presentation

- Latest price and chart points use persisted `priceMinorUnits` and `currencyFractionDigits`; formatting avoids binary floating-point conversion. Unsupported/missing values display `Not recorded`.
- A row contributes a price or availability measurement only when `status === observed` and the corresponding persisted field is valid. Failed rows remain visible with their stored failure, HTTP, and latency details.
- Stock is `Unknown` for failed runs, absent fields, or non-boolean persisted values. Price direction and percentage are taken from backend observations, not recomputed in the UI.
- Monitor totals and credits are derived from returned monitor records. No empty record is described as a successful check.
- The development preview uses explicit sample-only fixtures. It is isolated from production routes, APIs, wallet operations, and persistent storage.

## Files changed for Phase 16B

React:

- `netshare-frontend/src/layouts/ClientLayout.jsx`
- `netshare-frontend/src/routes/AppRoutes.jsx`
- `netshare-frontend/src/pages/client/EcommerceMonitors.jsx`
- `netshare-frontend/src/pages/client/CreateEcommerceMonitor.jsx`
- `netshare-frontend/src/pages/client/EcommerceMonitorDetails.jsx`
- `netshare-frontend/src/pages/client/EcommerceMonitors.css`
- `netshare-frontend/src/pages/client/ecommerceMonitorView.js` and `.test.js`
- `netshare-frontend/src/pages/client/TaskResults.jsx`
- `netshare-frontend/src/pages/client/ResultsDemo.jsx`

Flutter:

- `Netshare/netshare_node_app/lib/services/client_api.dart`
- `Netshare/netshare_node_app/lib/models/ecommerce_monitor.dart`
- `Netshare/netshare_node_app/lib/screens/client/ecommerce_monitors_screen.dart`
- `Netshare/netshare_node_app/lib/screens/client/create_ecommerce_monitor_screen.dart`
- `Netshare/netshare_node_app/lib/screens/client/ecommerce_monitor_details_screen.dart`
- `Netshare/netshare_node_app/lib/screens/client/client_dashboard_screen.dart`
- `Netshare/netshare_node_app/lib/screens/client/task_results_screen.dart`
- `Netshare/netshare_node_app/lib/dev/ecommerce_demo_screen.dart`
- `Netshare/netshare_node_app/test/ecommerce_client_test.dart`

No Phase 16A backend code was changed by this phase. Existing working backend and audit changes were preserved.

## Verification

| Check | Result |
|---|---|
| Backend full regression | **302/302 passed**, 23 files, isolated database `netshare_phase16b_regression_20261017`, port 18161 |
| Backend feature flags during regression | E-commerce, public data fetch, uptime, content-change, and browser-inspect schedulers logged disabled; port 8000 was not used or stopped |
| React tests | **38/38 passed** |
| React ESLint | **Passed** |
| React production build | **Passed** (Vite reports the existing large-chunk advisory) |
| Flutter focused e-commerce tests | **5/5 passed** |
| Flutter full test suite | **133/133 passed** after the final UI changes |
| Flutter analyze | **Passed, no issues found** after the final UI changes |
| Android arm64 debug APK | **Passed** after the final UI changes at `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk` |
| Browser at 1440×900 | Not captured. The computer-use runtime returned no browser apps, and isolated headless Chrome failed to initialize its graphics backend before rendering. No screenshot is claimed or included. |

No physical Android test was performed or declared complete. The e-commerce execution path still requires the separate authorized, feature-enabled physical Android acceptance planned after UI review.

## Remaining acceptance

1. Capture and inspect React inventory/create/detail at 1440×900 when a browser runtime is available. This environment provided no browser app, and headless Chrome failed before rendering; screenshots are not included.
2. Keep both `ECOMMERCE_MONITOR_ENABLED=false` and `PUBLIC_DATA_FETCH_ENABLED=false` until the separately authorized physical Android acceptance is complete.
3. On an authorized Android node and controlled public HTTPS JSON endpoint, confirm real persisted price, stock, failure, refund, and repeated-schedule evidence end to end. No sample fixture substitutes for that execution.

## Recheck (2026-10-17)

The current workspace was checked again against the Phase 16A routes and response fields. Focused backend monitor tests passed **8/8** on an isolated database with `ECOMMERCE_MONITOR_ENABLED=false` and `PUBLIC_DATA_FETCH_ENABLED=false`; React passed **38/38 tests**, ESLint, and production build; Flutter passed **133/133 tests**, analysis, and the Android arm64 debug build. No product/result data is fixture-backed outside the explicitly labeled development preview. Browser rendering and screenshots remain unverified due the unavailable browser runtime; this does not change the automated test results.
