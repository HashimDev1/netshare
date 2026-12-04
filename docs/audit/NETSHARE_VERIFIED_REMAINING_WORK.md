# NETSHARE — VERIFIED REMAINING WORK & TECHNICAL BACKLOG

- **Document Version:** 2.0.0
- **Created Date:** 2026-11-22
- **Audit Basis:** Authoritative Code Inspection & Physical Hardware Log Review
- **Repository:** `NetshareCode`

---

## 1. Backlog Prioritization Schema

- **P0 — Critical Defense & Field Blocker:** Issues that crash the physical device, halt core demonstration pipelines, or cause critical runtime exceptions during evaluation.
- **P1 — High Architectural & Test Alignment:** Regressions in automated test suites, missing dependency requirements, and lack of token revocation.
- **P2 — Medium Service Verification & Enablement:** Gated advanced services (Phases 11–16) that are functionally complete in code but require physical hardware validation before feature flag enablement.
- **P3 — Low Technical Debt & DevOps Polish:** Production deployment containerization, third-party payment gateway integration, and production documentation cleanup.

---

## 2. Priority 0 (P0) — Critical Field Deployment Blockers

### `TASK-P0-1`: Physical Re-Verification of Android 14/15 Foreground Service Fixes
- **Component:** Native Android VPN Layer / Background Lifecycle
- **Problem Statement:** Android 15 enforces strict timing for foreground service starts. On 2026-10-18/19, physical OPPO CPH2725 experienced two `ForegroundServiceDidNotStartInTimeException` crashes during idle background wakeups, and a `TimeoutException: Previous VpnService did not stop` during rapid re-initialization. Fixes were committed and compiled into APK `52016E1C...`, but physical execution has not been verified since the device was detached.
- **Affected Files:**
  - `Netshare/netshare_node_app/android/app/src/main/kotlin/com/netshare/node/NetshareVpnService.kt`
  - `Netshare/netshare_node_app/android/app/src/main/kotlin/com/netshare/node/TunForwarder.kt`
  - `Netshare/netshare_node_app/lib/services/vpn_service.dart`
- **Dependencies:** Physical Android 14 or 15 device connected via ADB (`C:\Android\sdk\platform-tools\adb.exe`).
- **Acceptance Criteria:**
  1. APK installs and runs on physical Android 14/15 device.
  2. Device transitions from sleep/doze mode to active task execution without throwing `ForegroundServiceDidNotStartInTimeException`.
  3. Start/Stop participation toggle cycles 5 times consecutively without `TimeoutException`.
- **Verification Procedure:** Connect device, execute `./gradlew installDebug`, launch node app, trigger task execution from web client, monitor `adb logcat -s NetshareVPN:V TunForwarder:V AndroidRuntime:E`.

---

## 3. Priority 1 (P1) — High Architectural & Test Alignment

### `TASK-P1-1`: Remediate Flutter Widget Test Layout Failures
- **Component:** Flutter Mobile App (`netshare_node_app`)
- **Problem Statement:** 4 widget tests fail out of 143 (`client_role_test.dart` and `phase9_test.dart`). Uncommitted layout revisions in `client_dashboard_screen.dart` and `live_node_metrics.dart` collapsed metrics under collapsible accordions and modified widget trees.
- **Affected Files:**
  - `Netshare/netshare_node_app/test/client_role_test.dart`
  - `Netshare/netshare_node_app/test/phase9_test.dart`
  - `Netshare/netshare_node_app/lib/screens/client/client_dashboard_screen.dart`
  - `Netshare/netshare_node_app/lib/widgets/live_node_metrics.dart`
- **Dependencies:** Flutter SDK 3.29 (`C:\src\flutter\bin\flutter.bat`).
- **Acceptance Criteria:**
  1. Widget finders in test files updated to expand the collapsible accordion before asserting metric visibility.
  2. `flutter test --no-pub --no-version-check` achieves **143 passed, 0 failed** (100% pass rate).
- **Verification Procedure:** Run `flutter test test/client_role_test.dart test/phase9_test.dart` and verify all tests pass.

### `TASK-P1-2`: Resolve ML Service Dependency Isolation or Formalize Analytical Scheduler
- **Component:** Allocation Engine (`ml-service`)
- **Problem Statement:** Python ML service requires `flask`, `scikit-learn`, and `joblib`, which are missing in the local environment. Currently, node allocation silently falls back to JavaScript analytical scoring. The thesis/documentation must align with code reality.
- **Affected Files:**
  - `ml-service/nodeRanking.py`
  - `ml-service/requirements.txt`
  - `netshare-backend/services/taskAllocationService.js`
  - `docs/NETSHARE_CHAPTER_3.md`
- **Dependencies:** Python 3.12, virtual environment.
- **Acceptance Criteria:**
  - *Option A (Engineering Fix):* Create virtual environment, install requirements, train basic regressor on historical task data, verify port 5001 health.
  - *Option B (Documentation Alignment):* Formally document the Analytical Allocation Algorithm as the primary production scheduler, noting ML as an experimental branch.
- **Verification Procedure:** Test `curl http://localhost:5001/health` and verify `taskAllocationService.js` logs successful model scoring without timeout fallback.

### `TASK-P1-3`: Implement JWT Server-Side Blacklisting / Token Revocation
- **Component:** Backend Security
- **Problem Statement:** Current JWTs have a 24-hour expiration window with no refresh token rotation or revocation mechanism. Logging out purges tokens on the client but leaves the token cryptographically valid on the network.
- **Affected Files:**
  - `netshare-backend/controllers/authController.js`
  - `netshare-backend/middleware/authMiddleware.js`
  - `netshare-backend/models/TokenBlacklist.js` (to be created or Redis cache)
- **Dependencies:** MongoDB or Redis instance.
- **Acceptance Criteria:**
  1. Logout endpoint records token JTI or signature in a blacklist collection with TTL index matching token expiry.
  2. `authMiddleware.js` rejects blacklisted tokens with 401 Unauthorized.
- **Verification Procedure:** Login to obtain token, call `/api/auth/logout`, re-query `/api/auth/me` with same token, assert 401 response.

---

## 4. Priority 2 (P2) — Medium Service Verification & Enablement

### `TASK-P2-1`: Physical E2E Validation of Public Data Fetch (Phase 11)
- **Component:** Advanced Services / Mobile TUN Forwarder
- **Problem Statement:** Public Data Fetch backend and UI are tested with Vitest/Node, but the feature flag `PUBLIC_DATA_FETCH_ENABLED` remains `false`. Physical execution of JSON extraction over Android TUN has not been run.
- **Affected Files:**
  - `netshare-backend/services/publicDataFetchService.js`
  - `netshare-backend/.env`
- **Dependencies:** Connected Android device with active TUN VPN.
- **Acceptance Criteria:**
  1. Set `PUBLIC_DATA_FETCH_ENABLED=true`.
  2. Submit public data fetch task targeting valid HTTPS JSON API (e.g., `https://api.github.com/zen`).
  3. Verify physical node fetches data, extracts payload, signs hash, and persists result.
- **Verification Procedure:** Run physical E2E script and verify database record.

### `TASK-P2-2`: Physical E2E Validation of Regional Uptime & Change Monitors (Phases 13 & 14)
- **Component:** Periodic Monitoring Engine
- **Problem Statement:** Uptime and Content Change monitors rely on MongoDB-based scheduling. Background schedulers are disabled by default.
- **Affected Files:**
  - `netshare-backend/services/uptimeMonitorService.js`
  - `netshare-backend/services/contentChangeMonitorService.js`
- **Dependencies:** `PUBLIC_DATA_FETCH_ENABLED=true`, `REGIONAL_UPTIME_MONITOR_ENABLED=true`.
- **Acceptance Criteria:**
  1. Scheduler executes 3 consecutive runs of an uptime monitor at 5-minute intervals.
  2. SHA-256 content change monitor records `first_observation` and subsequent `no_change` without errors.
  3. Monitor cancellation releases reserved credits.
- **Verification Procedure:** Monitor scheduler logs in backend stdout and inspect `UptimeRun` records.

### `TASK-P2-3`: Android WebView Security Sandbox for Browser Page Inspect (Phase 12)
- **Component:** Android Mobile Native / Headless Inspector
- **Problem Statement:** Browser Page Inspect is currently fail-closed (`BROWSER_PAGE_INSPECT_ENABLED=false`) because standard Android `WebView` cannot be strictly isolated from the local home network (LAN SSRF risk).
- **Affected Files:**
  - `Netshare/netshare_node_app/android/app/src/main/kotlin/com/netshare/node/BrowserExecutor.kt`
- **Dependencies:** Android Work Profile or isolated process container.
- **Acceptance Criteria:**
  1. WebView instantiated in separate isolated Android process (`android:process=":browser"`).
  2. Network requests intercepted by custom `WebViewClient.shouldInterceptRequest()` and forced through `TunForwarder`.
- **Verification Procedure:** Attempt navigating to `http://192.168.1.1` from WebView and assert request is blocked.

---

## 5. Priority 3 (P3) — Low Technical Debt & DevOps Polish

### `TASK-P3-1`: Production Dockerization & Reverse Proxy Setup
- **Component:** DevOps & Infrastructure
- **Problem Statement:** `docker-compose.yml` uses development hot-reloading configurations and local bridge networking without SSL termination or Coturn STUN/TURN services.
- **Affected Files:**
  - `docker/backend.Dockerfile`
  - `docker/frontend.Dockerfile`
  - `docker-compose.yml`
  - `nginx/nginx.conf` (to be created)
- **Acceptance Criteria:**
  1. Multi-stage production Dockerfiles for Node.js (Alpine, non-root user) and React (Nginx Alpine).
  2. Automated Let's Encrypt SSL termination configuration.
  3. Integrated Coturn container with ephemeral credentials for WebRTC.
- **Verification Procedure:** Run `docker-compose -f docker-compose.prod.yml up --build` and verify clean initialization.

### `TASK-P3-2`: Real Payment Gateway Sandbox Integration
- **Component:** Client Financial System
- **Problem Statement:** Client wallet top-ups currently invoke a mock credit grant (`walletController.topUp`).
- **Affected Files:**
  - `netshare-backend/controllers/walletController.js`
  - `netshare-frontend/src/pages/client/Wallet.jsx`
- **Acceptance Criteria:**
  1. Integrate Stripe Elements test-mode checkout session.
  2. Secure Stripe webhook handler to credit user ledger only upon confirmed `checkout.session.completed`.
- **Verification Procedure:** Trigger test card purchase; confirm Stripe webhook writes credit transaction into MongoDB ledger.
