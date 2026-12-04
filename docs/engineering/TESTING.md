# NetShare Test Architecture & Engineering Standards

## 1. Overview & Core Philosophy

NetShare utilizes a domain-driven, automated test pyramid across all system layers. Tests are organized strictly by functional domain and responsibility rather than development milestones or phase numbers. 

### Core Testing Rules
- **No Phase-Numbered Naming**: Never name test suites after project phases (e.g., avoid `phase0.test.js`, `phase15a.test.dart`). All filenames must reflect the domain under test (e.g., `auth.test.js`, `taskAllocation.test.js`, `live_node_metrics_test.dart`).
- **Database Safety & Isolation**: Automated tests must never execute against the primary development/production database (`netshare_db`). All backend test suites must use an isolated or ephemeral test database (e.g., `netshare_audit_test_db`).
- **Fail-Closed Security Assertions**: Security boundaries (such as RFC1918 blocking, target URL whitelisting, authentication tokens, and egress isolation) must be asserted with negative test cases and fail-closed expectations.
- **Zero-Tolerance for Regressions**: All regression suites across backend, frontend, Flutter, and native Android must pass 100% without flake.

---

## 2. Test Organization & Directory Structure

```
NetshareCode/
├── netshare-backend/
│   └── tests/                              # Vitest Backend Test Suites (24 suites, 307 tests)
│       ├── adminGovernance.test.js         # Admin approval, pause, node status overrides
│       ├── auth.test.js                    # User registration, JWT issuance, OTP bypass
│       ├── browserPageInspectSettlement.test.js # Headless browser page inspection settlement
│       ├── contentChangeMonitor.test.js    # Recurring hash diff & change detection tests
│       ├── developmentOtpBypass.test.js    # Security guardrails for development OTP bypass
│       ├── ecommerceMonitor.test.js        # E-commerce price/stock observation & alerts
│       ├── nodeIdentity.test.js            # Cryptographic hardware signature & device binding
│       ├── nodeLifecycle.test.js           # Registration, heartbeat, standby, and offline expiry
│       ├── nodeTelemetry.test.js           # Bandwidth accounting, ping, latency reporting
│       ├── publicDataFetch.test.js         # Public HTTP GET scraping task dispatch
│       ├── publicDataFetchSettlement.test.js # Financial escrow settlement for public data fetch
│       ├── regionAvailabilityService.test.js # GeoIP and country-node matching service
│       ├── regionalUptimeMonitor.test.js   # Distributed multi-region uptime health check
│       ├── resultsEvidence.test.js         # Cryptographic result validation & evidence hashes
│       ├── screenshotArtifacts.test.js     # Storage & signed URL retrieval of inspection captures
│       ├── targetValidation.test.js        # SSRF protection, loopback/private IP blocking
│       ├── taskAllocation.test.js          # Node selection, priority queuing, and concurrency
│       ├── taskCreation.test.js            # Task creation, validation, escrow deduction
│       ├── taskCreationReadiness.test.js   # Pre-flight readiness checks before task creation
│       ├── taskDispatch.test.js            # Dispatching allocated tasks via WebSocket/Socket.IO
│       ├── taskExecution.test.js           # Task state transitions and completion handling
│       ├── taskFailureRefund.test.js       # Escrow refund policy upon execution timeouts/errors
│       ├── walletSettlement.test.js        # Node earnings, client billing, balance verification
│       └── webrtcSignaling.test.js         # SDP offer/answer exchange, ICE candidate signaling
├── netshare-frontend/
│   └── src/
│       └── pages/client/                   # React Frontend Tests (Jest / RTL, 38 tests)
│           ├── clientFlow.test.jsx         # Client dashboard end-to-end task flows
│           ├── ecommerceMonitorView.test.js# E-commerce monitor dashboard UI logic
│           ├── publicDataFetchFlow.test.jsx# Public data fetch job configuration UI
│           ├── regionalUptimeFlow.test.jsx # Regional monitor creation and visualization
│           ├── taskResults.test.jsx        # Result table, metric display, and payload export
│           └── ...
└── Netshare/netshare_node_app/
    ├── test/                               # Flutter App Tests (143 tests)
    │   ├── backend_connectivity_test.dart  # Liveness, readiness, auto-recovery checks
    │   ├── browser_page_inspect_test.dart  # Mobile browser task validation & envelope
    │   ├── client_role_test.dart           # Client dashboard navigation, task submission UI
    │   ├── content_change_client_test.dart # Content change configuration and list screens
    │   ├── live_node_metrics_test.dart     # Node dashboard real-time network widgets
    │   ├── native_channel_test.dart        # MethodChannel mock boundaries
    │   ├── node_role_test.dart             # Node dashboard controls & telemetry
    │   ├── public_data_fetch_test.dart     # Client public fetch job creation UI
    │   ├── regional_uptime_client_test.dart# Regional uptime monitor configuration screens
    │   ├── secure_http_client_test.dart    # Network interceptors, security headers
    │   ├── speed_test_client_test.dart     # Bandwidth measurement logic
    │   ├── stun_diagnostics_test.dart      # STUN candidate parsing & diagnostics
    │   ├── task_executor_security_test.dart# Mobile SSRF, private IP, and method blocking
    │   ├── task_result_evidence_test.dart  # Mobile client task results and proof inspector
    │   ├── vpn_service_test.dart           # MethodChannel bridge to Android VpnService
    │   └── widget_test.dart                # App bootstrap and splash screen smoke test
    └── android/app/src/test/kotlin/        # Android Native JUnit Tests (5 tests)
        └── com/example/netshare_node_app/
            └── TrafficPolicyTest.kt        # Native routing rules, subnet filtering, bypass lists
```

---

## 3. Test Execution Commands

### 3.1 Backend Tests (Vitest)

Backend tests require a running MongoDB instance. Tests must specify an isolated test database to protect development data.

```powershell
# Navigate to backend directory
cd netshare-backend

# Run the complete test suite against an isolated database
$env:MONGODB_URI="mongodb://localhost:27017/netshare_audit_test_db"; npx vitest run

# Run a specific domain suite (e.g., node lifecycle)
$env:MONGODB_URI="mongodb://localhost:27017/netshare_audit_test_db"; npx vitest run tests/nodeLifecycle.test.js

# Run in watch mode for development
$env:MONGODB_URI="mongodb://localhost:27017/netshare_audit_test_db"; npx vitest tests/auth.test.js
```

### 3.2 React Frontend Tests (Jest / React Testing Library)

```powershell
# Navigate to frontend directory
cd netshare-frontend

# Run all test suites
npm test -- --watchAll=false

# Run a specific test suite
npm test -- src/pages/client/taskResults.test.jsx --watchAll=false
```

### 3.3 Flutter Node App Tests

```powershell
# Navigate to Flutter app directory
cd Netshare/netshare_node_app

# Run static analysis
flutter analyze

# Run all Flutter unit and widget tests
flutter test

# Run a specific test suite
flutter test test/live_node_metrics_test.dart
```

### 3.4 Android Native Unit Tests (Kotlin / JUnit)

```powershell
# Navigate to Android directory
cd Netshare/netshare_node_app/android

# Run unit tests (offline mode if dependencies are cached)
./gradlew testDebugUnitTest --offline

# Standard online execution
./gradlew testDebugUnitTest
```

---

## 4. Database Isolation Standards

To maintain absolute database safety and avoid race conditions or dirty state:
1. **Never Run Tests on Default Database**: The production and development database name is `netshare_db`. Automated tests must use an explicit database name containing `test` (e.g., `netshare_audit_test_db`).
2. **Ephemeral Fixtures**: Each test file is responsible for initializing its required seed documents (e.g. users, nodes, wallets) in `beforeEach` or `beforeAll`, and dropping collections in `afterAll`.
3. **No Cross-Test Contamination**: Tests must generate unique identifiers (e.g., unique email prefixes like `test_${Date.now()}@netshare.local`) or reset the specific collections before and after suite runs.
4. **Post-Test Cleanup**: After running the test suite, drop the test database:
   ```javascript
   await mongoose.connection.db.dropDatabase();
   await mongoose.disconnect();
   ```

---

## 5. Mock vs. Integration Testing Boundaries

To ensure tests execute reliably in CI and offline developer environments while still guaranteeing real-world behavior:

| Layer | Mock Boundary | Real/Integration Boundary |
| :--- | :--- | :--- |
| **Backend API & Services** | External public target servers (via Nock/MSW or mocked HTTP responses for scrape targets). | Real MongoDB connection (replica set/local), real Mongoose schemas, real JWT generation and signing. |
| **WebRTC Signaling** | ICE peer connection UDP data transmission is mocked in Node environment (no physical network required). | Real Socket.IO client-server connection, real handshake authorization tokens, and message routing. |
| **Flutter Application** | `MethodChannel` calls to native Android (`android_webrtc_service`, `VpnService`) are mocked using test channel handlers. | Real Flutter widget tree rendering, provider state management, client validation logic, and view models. |
| **Android Native (Kotlin)** | Android OS system services (`VpnService.Builder`, `ConnectivityManager`) when running pure JVM JUnit tests. | Real routing decision trees, IP CIDR calculations, packet parsing logic in `TrafficPolicy.kt`. |

---

## 6. Regression Testing Standards

Before committing or submitting pull requests, developers must ensure all regression checks pass cleanly:

1. **Backend**: 24/24 test files passing, 307/307 tests passing.
2. **Frontend**: 7/7 test files passing, 38/38 tests passing.
3. **Flutter**: 16/16 test files passing, 143/143 tests passing, `flutter analyze` 0 issues.
4. **Clean Code Integrity**: No temporary `console.log` clutter, no hardcoded secrets or bypasses enabled in production configuration.
