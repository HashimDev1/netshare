# Phase 14B — Content Change Monitor UI

Date: 2026-10-17

Scope: React and Flutter client interfaces for Content Change Monitoring

## Overview

Phase 14B completes the client interfaces for the Content Change Monitoring service (backend implemented in Phase 14A). Both the React web portal (`netshare-frontend`) and Flutter mobile app (`Netshare/netshare_node_app`) provide complete client monitoring management, parameter configuration, cryptographic SHA-256 baseline inspection, execution timelines, and cancellation with accurate credit refund display.

All client requests interface directly with the authenticated backend APIs. Client targets are never fetched directly by the backend or browser; all polling is scheduled through the authorized Android WebRTC/VpnService `PUBLIC_DATA_FETCH` execution pipeline.

---

## Implemented Features

### 1. React Client Portal (`netshare-frontend`)
- **Capability Gating & Utilities** (`src/pages/client/contentChangeMonitorView.js`):
  - Strict capability check via `isContentChangeMonitorCreationEnabled(capabilities)`, requiring **both** `contentChangeMonitorEnabled` and `publicDataFetchEnabled` to be true.
  - Target URL validation enforcing HTTPS, port 443, no user credentials or URL fragments, and max 2048 chars.
  - Interval (5–1440 min), runs (1–500), and credit budget validators.
  - Safe 8–100 character `Idempotency-Key` generator with `ccm-` prefix.
  - Hash formatter for safe SHA-256 display and latency formatter preserving missing metrics (`--`).
  - Clear outcome mapping for execution statuses: `FIRST OBSERVATION`, `NO CHANGE`, `CONTENT CHANGED`, `FETCH FAILED`, `QUEUED`, `RUNNING`, `CANCELLED`.
- **Monitor Dashboard & List View** (`src/pages/client/ContentChangeMonitors.jsx` & `.css`):
  - Top summary cards: Total Monitors, Active Monitors, Content Changes Detected, Completed Checks, and Credit Usage.
  - Real-time search by target URL or region; status filter chips (`all`, `active`, `completed`, `budget_exhausted`, `cancelled`).
  - Monitor cards with target URL, region badge, interval pill, baseline change badge, run execution progress bar, budget consumption, SHA-256 preview, and navigation to details.
  - Loading, empty, error, and feature-disabled alert banner states.
- **Monitor Creation Form** (`src/pages/client/CreateContentChangeMonitor.jsx` & `.css`):
  - Target URL, geographic region dropdown with active node counts, interval presets (5m, 15m, 30m, 1h, 6h, 24h), maximum runs, and credit budget.
  - Live cost estimation from `POST /api/tasks/estimate` for 1 execution.
  - Real wallet balance display with credit shortage warnings.
  - Submission sending the `Idempotency-Key` header; disabled when either capability flag is false.
- **Monitor Details View** (`src/pages/client/ContentChangeMonitorDetails.jsx` & `.css`):
  - Metric cards: Baseline Status (`CHANGED`, `NO CHANGE`, `AWAITING BASELINE`), Content Changes count, Completed Checks vs max runs, and Average/p50/p95 latency.
  - Cryptographic Baseline card: Explains that raw HTML/JSON is bounded to 16 KiB and only 64-char SHA-256 digests are persisted without synthetic diffs. Displays baseline digest and latest observed digest with timestamps.
  - Financial Credit Accounting breakdown: Reserved, Spent, In-Flight Escrow, Available/Refundable, Refunded.
  - Daily Observation Trends table.
  - Execution History Table: Sequence, outcome status pill, HTTP status code, latency, payload size in KiB, observed SHA-256 hash, node region, timestamp, and failure reason.
  - Cancellation modal with confirmation and display of the exact remaining available credits refunded to the wallet balance (`DELETE /api/content-change-monitors/:id`).
- **Navigation & Routing**:
  - Registered `/client/content-monitors`, `/client/content-monitors/new`, `/client/content-monitors/:id` in `src/routes/AppRoutes.jsx`.
  - Added "Content Change" navigation item with `FileDiff` icon in `src/layouts/ClientLayout.jsx`.

### 2. Flutter Client Application (`Netshare/netshare_node_app`)
- **Client API Service** (`lib/services/client_api.dart`):
  - Added `contentChangeMonitors({limit})`, `contentChangeMonitor(id, {limit})`, `createContentChangeMonitor(input, {idempotencyKey})`, and `cancelContentChangeMonitor(id)`.
- **Data Models** (`lib/models/content_change_monitor.dart`):
  - Strongly typed `ContentChangeMonitor`, `ContentChangeTrend`, `ContentChangeSummary`, and `ContentChangeRun` models with strict null safety and parsing.
- **Monitor List Screen** (`lib/screens/client/content_change_monitors_screen.dart`):
  - Overview cards: Monitors, Changes, Checks completed and credit usage.
  - List of active and past monitors with status badges, change status chips, run progress bar, pull-to-refresh, empty state, and disabled alert banner.
  - Floating action button to schedule new monitors.
- **Monitor Creation Screen** (`lib/screens/client/create_content_change_monitor_screen.dart`):
  - URL validator enforcing HTTPS, port 443, no credentials or fragments.
  - Region selection dropdown populated from `widget.api.regions()`.
  - Live cost estimate via `widget.api.estimate(region, 1)` and wallet balance verification.
  - Interval presets, max runs bounds, and budget validation.
- **Monitor Details Screen** (`lib/screens/client/content_change_monitor_details_screen.dart`):
  - Metric cards for Baseline Status, Total Changes, Checks Completed, and Average/p50 latency.
  - Cryptographic baseline card displaying SHA-256 digest with explanatory bounds (16 KiB limit).
  - Credit breakdown: Reserved, Spent, Available, Refunded.
  - Runs execution history list with sequence, status color, HTTP status, latency, observed SHA-256 hash, node region, and error reasons.
  - Cancellation dialog with refund estimate invoking `cancelContentChangeMonitor`.
- **Dashboard Navigation** (`lib/screens/client/client_dashboard_screen.dart`):
  - Added "Content Change Monitors" action button in the client operations menu.

---

## Verification & Test Results

1. **React Client Suite**:
   - `node --test tests/*.test.js`: **25/25 PASS** (including 8 dedicated `contentChangeMonitorView.test.js` tests).
   - ESLint: `npm run lint` -> **0 errors, 0 warnings PASS**.
   - Vite Production Build: `npm run build` -> **PASS** in 4.38s (1927 modules transformed).
2. **Flutter Client Suite**:
   - Focused content change tests: `test/content_change_client_test.dart` -> **10/10 PASS**.
   - Flutter static analysis: `flutter analyze` -> **0 issues found PASS** (10.5s).
   - Full Flutter test suite: `flutter test` -> **120/120 PASS across 15 test files** (0 failures).
3. **Backend Regression Suite**:
   - Phase 14A suite: `tests/phase14aContentChangeMonitor.test.js` -> **17/17 PASS**.
   - Full backend regression: **282/282 PASS across 21 test files**.
4. **Android Build Verification**:
   - `flutter build apk --debug --target-platform android-arm64` -> **PASS** (105.1s, `app-debug.apk` built).

---

## Constraints & Security Invariants Preserved

- **No Backend Client Target Fetching**: All probe executions remain bound to authorized Android WebRTC/VpnService tasks.
- **No Synthetic Text Diffs or Content Fabrication**: Only SHA-256 hashes are persisted; UI states explicitly that raw HTML/JSON is not stored or synthetically diffed.
- **Feature Gating**: Creation is disabled unless **both** `CONTENT_CHANGE_MONITOR_ENABLED` and `PUBLIC_DATA_FETCH_ENABLED` are true. Flags remain `false` by default.
- **Separation of Failures**: Network/HTTP failures are marked `FETCH FAILED` without modifying baseline content hashes or incrementing change counts. Reserved credits for failed runs are restored to the monitor budget.
- **Physical Android Testing**: Deferred to scheduled hardware test sessions.
