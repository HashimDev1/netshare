# Phase 13B — Regional Uptime Monitor UI

Date: 2026-10-16

Scope: React and Flutter client interfaces for Regional Uptime Monitoring

## Overview

Phase 13B completes the client interfaces for the existing Regional Uptime Monitoring backend (implemented in Phase 13A). Both the React web application (`netshare-frontend`) and Flutter mobile application (`Netshare/netshare_node_app`) now provide full client-facing monitoring management, parameter configuration, metric visualization, and probe history inspection.

## Implemented Features

### 1. React Client Portal (`netshare-frontend`)
- **Capability Gating & Utilities** (`src/pages/client/regionalUptimeView.js`):
  - Strict capability check via `isRegionalUptimeMonitorEnabled(capabilities)`.
  - Input validation enforcing HTTPS, port 443, no userinfo/hash, interval (5–1440 min), runs (1–500), and dynamic credit budget bounds.
  - Formatter functions for uptime percentage and p50/p95/average latency that preserve null states without fabricating synthetic values.
  - Safe 8–100 character `Idempotency-Key` generator (`uptime-<timestamp>-<nonce>`).
- **Monitor List View** (`src/pages/client/UptimeMonitors.jsx` & `.css`):
  - Displays summary statistics: Total Monitors, Active, Completed, Checks Dispatched.
  - Search by target URL or region; status filter chips (`all`, `active`, `completed`, `budget_exhausted`, `cancelled`).
  - Monitor cards with URL, region badge, interval pill, expected status, run progress bar, spent budget, next/last run times, and click navigation to details.
  - Loading, empty, error, and feature-disabled banner states.
- **Monitor Creation Form** (`src/pages/client/CreateUptimeMonitor.jsx` & `.css`):
  - Form inputs: Target URL, target region dropdown, expected HTTP status, check interval (with 5m, 15m, 30m, 60m presets), maximum runs, and credit budget.
  - Live price estimation via `POST /api/tasks/estimate` (`executionLimit: 1`).
  - Real wallet balance display and credit shortage alerts.
  - Gated submission sending the `Idempotency-Key` header; disabled when feature flag is off.
- **Monitor Details View** (`src/pages/client/UptimeMonitorDetails.jsx` & `.css`):
  - Metric cards: Uptime %, p50 latency, p95 latency, average latency (displays `N/A` or `--` when unmeasured).
  - Credit Budget Breakdown: Total Reserved, Spent, Available, In-Flight, Refunded.
  - Daily availability trend cards (date, uptime %, checks count, avg latency).
  - Execution Run History table: Sequence, status badge, HTTP response code, latency, target/node region, timestamp, error reason.
  - Cancellation control for active monitors with refund confirmation dialog invoking `DELETE /api/uptime-monitors/:id`.
  - Note: Pause controls are excluded because the backend API does not support pausing.
- **Routing & Navigation**:
  - Registered `/client/uptime-monitors`, `/client/uptime-monitors/new`, `/client/uptime-monitors/:id` in `src/routes/AppRoutes.jsx`.
  - Added "Uptime Monitors" navigation item with `Clock` icon in `src/layouts/ClientLayout.jsx`.

### 2. Flutter Client Application (`Netshare/netshare_node_app`)
- **Client API Service** (`lib/services/client_api.dart`):
  - Extended `_request` and `_json` to support HTTP `DELETE` and custom headers.
  - Added `uptimeMonitors()`, `uptimeMonitor(id)`, `createUptimeMonitor(input, idempotencyKey)`, and `cancelUptimeMonitor(id)`.
- **Data Models** (`lib/models/uptime_monitor.dart`):
  - Strongly typed `UptimeMonitor`, `UptimeSummary`, `UptimeTrend`, and `UptimeRun` models with strict null safety.
- **Monitor List Screen** (`lib/screens/client/uptime_monitors_screen.dart`):
  - ListView of active and past monitors with status badges, run progress bar, pull-to-refresh, empty state, and disabled alert banner.
  - Floating action button to schedule new monitors.
- **Monitor Creation Screen** (`lib/screens/client/create_uptime_monitor_screen.dart`):
  - URL validation (HTTPS, port 443, no creds/fragments).
  - Region dropdown populated from `widget.api.regions()`.
  - Live cost estimate via `widget.api.estimate(region, 1)` and wallet balance checks.
  - Interval presets, max runs bounds, and budget validation.
- **Monitor Details Screen** (`lib/screens/client/uptime_monitor_details_screen.dart`):
  - Metric cards for Uptime %, p50/p95 latency, average latency.
  - Financial budget cards (reserved, spent, available, in-flight, refunded).
  - Probe executions history list with sequence, status color, HTTP status, latency, timestamps, and error reasons.
  - Cancellation confirmation dialog triggering `cancelUptimeMonitor` and refreshing state.
- **Dashboard Navigation** (`lib/screens/client/client_dashboard_screen.dart`):
  - Added "Regional Uptime Monitors" action button in the client dashboard.

## Verification & Test Results

1. **React Client Suite**:
   - `node --test tests/regionalUptimeView.test.js`: **16/16 PASS** (325ms).
   - ESLint: `npm run lint` -> **0 errors, 0 warnings PASS**.
   - Vite Production Build: `npm run build` -> **PASS** in 6.01s.
2. **Flutter Client Suite**:
   - Focused regional uptime tests: `test/regional_uptime_client_test.dart` -> **10/10 PASS**.
   - Flutter static analysis: `flutter analyze` -> **0 issues found PASS** (19.4s).
   - Full Flutter test suite: `flutter test` -> **110/110 PASS across 14 test files** (0 failures).
3. **Backend Regression Suite**:
   - `npm test` -> **265/265 PASS across 15 test files** (11.53s).
   - Task capabilities endpoint returns `regionalUptimeMonitorEnabled: false` when disabled.
4. **Android Build Verification**:
   - `flutter build apk --debug --target-platform android-arm64` -> **PASS** in 23.1s (`app-debug.apk` generated).

## Constraints & Architectural Integrity
- WebRTC, Android VPN/TUN, secure routing protocol, and task settlement modules were unchanged.
- Browser execution architecture and private screenshot storage were untouched.
- Feature gating is strictly preserved: `REGIONAL_UPTIME_MONITOR_ENABLED=false` remains disabled in default configuration.
- Physical Android hardware verification remains deferred.
