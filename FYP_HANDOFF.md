# NetShare — Technical Handoff Document (`FYP_HANDOFF.md`)

> **Repository:** `f:\NetshareCode\NetshareCode`  
> **Generated from codebase inspection:** All facts, file paths, versions, schemas, routes, environment variable names, and statuses below are verified directly against the repository source files. No existing code files were modified.

---

## 1. Project Overview & Tech Stack

### What NetShare Does
**NetShare** is a controlled, audited **distributed internet testing, telemetry, and web monitoring platform** (designed as a safe alternative to open residential proxies). Instead of allowing arbitrary egress traffic, NetShare routes strictly validated, `GET`-only HTTP/HTTPS verification tasks from **Platform Clients** to verified **Node Participants** running a dedicated **Flutter / Android** node app (`Netshare/netshare_node_app`) backed by a narrow-scope Android `VpnService` TUN (`10.254.1.0/24`) and authenticated **WebRTC DataChannels**.

Core capabilities implemented in the codebase include:
- **Distributed Web Testing (`TestingTask`):** `accessibility_testing`, `localization_testing`, `performance_testing`, and feature-gated `PUBLIC_DATA_FETCH` (bounded 16 KiB text/JSON fetch). (`ad_verification` and `BROWSER_PAGE_INSPECT` are explicitly gated/rejected in the current build; see Section 5.)
- **Scheduled Monitors (Phases 13–16):** Recurring **Regional Uptime Monitors**, **Content Change Monitors** (SHA-256 baseline diffing over `PUBLIC_DATA_FETCH`), and **E-commerce Price & Stock Monitors** (JSON path extraction with currency/basis-point tracking), each with atomic credit-budget reservation and cancellation refunds.
- **Node Lifecycle, GeoIP & Egress Verification:** Server-verified HTTP egress country detection via offline MaxMind/DB-IP `.mmdb` databases (`maxmind`), STUN diagnostics, network/VPN change invalidation, heartbeat & health scoring (`nodeHealth.js`), and a formal node state machine (`nodeStateMachine.js`).
- **Double-Entry Credit Ledger & Marketplace:** Atomic MongoDB replica-set transactions (`Wallet` with `balance`, `earnedCredits`, `withdrawableCredits`, `spentCredits` + `CreditTransaction` idempotency keys), manual Top-Up & Withdrawal request workflows with binary proof inspection, and an internal digital **Marketplace** (`MarketplaceProduct` / `MarketplaceOrder`).
- **Governance, Observability & ML Shadow Evaluation:** Rule-based anomaly detection (`AnomalyAlert`), user **Disputes**, **Notifications**, **AdminLogs**, CSV reporting, Pino structured logging, and a Python **ML Node Ranking Microservice** (`ml-service`) integrated via circuit breaker and shadow-mode logging (`MlShadowEvaluation`), with analytical JS ranking as the production default.

---

### Exact Languages, Frameworks, Libraries, and Versions

#### Root Workspace (`package.json` — `"type": "module"`)
| Component / Package | Version / Spec | Notes |
|---|---|---|
| `axios` | `^1.20.0` | Used by `tests/distributedSystemTest.js` |
| `jsonwebtoken` | `^9.0.3` | Used by `tests/distributedSystemTest.js` |
| `mongoose` | `^9.9.5` | Root test script dependency |
| `socket.io-client` | `^4.8.3` | Root test script dependency |
| `concurrently` (dev) | `^10.0.5` | Runs backend + frontend together (`npm run dev`) |

#### Backend Control & Execution Plane (`netshare-backend/package.json` — Node.js 24 in CI/Docker, `"type": "module"`)
| Package | Version | Role |
|---|---|---|
| `express` | `^5.1.0` | REST API HTTP server |
| `mongoose` | `^8.23.1` | MongoDB ODM (replica-set ACID transactions) |
| `mongodb` | `^7.2.0` | MongoDB driver |
| `socket.io` | `^4.8.3` | Real-time node telemetry & WebRTC signaling |
| `node-datachannel` | `^0.33.4` | Backend WebRTC PeerConnection & DataChannel (`libjuice`) |
| `bullmq` | `^6.3.4` | Redis-backed distributed task queue (with in-memory fallback) |
| `ioredis` | `^6.0.0` | Redis client for BullMQ |
| `jsonwebtoken` | `^9.0.2` | JWT auth + `authorizationVersion` claims |
| `bcryptjs` | `^3.0.2` | Password hashing |
| `maxmind` | `^5.1.0` | Offline MMDB GeoIP country resolution |
| `nodemailer` | `^10.0.10` | SMTP OTP email delivery |
| `helmet` | `^8.3.0` | Security headers |
| `cors` | `^2.8.5` | Strict origin CORS policy |
| `dotenv` | `^17.4.2` | `.env` configuration loader |
| `pino` / `pino-pretty` | `^10.3.1` / `^13.1.3` | Structured JSON logging |
| `vitest` / `supertest` (dev) | `^5.0.2` / `^7.3.0` | Backend test suite & HTTP assertions |

#### Frontend Web Portal (`netshare-frontend/package.json` — `"type": "module"`)
| Package | Version | Role |
|---|---|---|
| `react` / `react-dom` | `^19.2.5` | UI framework (React 19) |
| `react-router-dom` | `^7.15.0` | Client/Node/Admin role-protected SPA routing |
| `vite` | `^8.0.10` | Dev server & production bundler |
| `@vitejs/plugin-react` (dev) | `^6.0.1` | Vite React plugin |
| `axios` | `^1.16.0` | HTTP client with JWT interceptors |
| `socket.io-client` | `^4.8.3` | Real-time node/task event stream |
| `lucide-react` | `^1.14.0` | Icon library |
| `eslint` (dev) | `^10.2.1` | Static linting (`@eslint/js` `^10.0.1`, `eslint-plugin-react-hooks` `^7.1.1`, `eslint-plugin-react-refresh` `^0.5.2`, `globals` `^17.5.0`) |
| `@types/react` / `@types/react-dom` (dev) | `^19.2.14` / `^19.2.3` | React type definitions |

#### Mobile / Node App (`Netshare/netshare_node_app/pubspec.yaml` — Flutter / Dart + Native Android Kotlin)
| Language / Package | Version / Spec | Role |
|---|---|---|
| Dart SDK | `^3.11.5` | Flutter application language |
| `flutter` | SDK (CI: stable; Java 21; Android `minSdk` 24+) | Cross-platform UI & runtime |
| `flutter_webrtc` | `^1.6.2+hotfix.3` | WebRTC PeerConnection & DataChannel on node |
| `socket_io_client` | `^3.0.2` | Socket.IO signaling & heartbeat client |
| `http` | `^1.6.0` | REST client & bounded task HTTP execution |
| `shared_preferences` | `^2.5.5` | Local JWT/user/node state persistence |
| `intl` | `^0.20.2` | Date/number formatting |
| `cupertino_icons` | `^1.0.8` | iOS icons |
| `flutter_lints` (dev) | `^6.0.0` | Dart static analysis rules |
| Native Android (Kotlin) | Gradle Kotlin DSL (`build.gradle.kts`) | `NetShareVpnService` (narrow TUN), `NetShareNodeService` (FGS), `TrafficPolicy` |

#### Python ML Ranking Microservice (`ml-service/requirements.txt` — Python 3.11 Docker / 3.12 CI)
| Package | Version Spec | Role |
|---|---|---|
| `scikit-learn` | `>=1.3.0` | `RandomForestRegressor` / `LinearRegression` |
| `numpy` | `>=1.24.0` | Feature arrays & synthetic benchmark |
| `joblib` | `>=1.3.0` | Model artifact serialization (`.joblib`) |
| `flask` | `>=3.0.0` | REST API (`:5001`) |

#### Legacy Desktop Agent (`netshare-agent/package.json` — Retired for Production)
| Package | Version | Role |
|---|---|---|
| `axios` | `^1.7.9` | Legacy agent HTTP client |
| `dotenv` | `^16.4.7` | Env loader |
| `socket.io-client` | `^4.8.1` | Legacy Socket.IO client |

#### Infrastructure (Docker / CI)
- **MongoDB:** `mongo:7.0` (dev/staging/CI), `mongo:8.2` (`docker-compose.yml`), single-node replica set `rs0` for ACID transactions.
- **Redis:** `redis:7-alpine` (BullMQ queue).
- **Reverse Proxy:** `nginx:alpine` (`netshare-frontend/nginx.conf`).

---

## 2. Directory Structure

> Excluded from tree: `node_modules/`, `.git/`, `venv/`, `__pycache__/`, `dist/`, `build/`, `.dart_tool/`, `.gradle/`, `.kotlin/`, `.idea/`, `coverage/`, `Pods/`, lockfiles (`package-lock.json`, `pubspec.lock`), and `local-backups/` (which holds local Mongo/Chrome backup snapshots from prior testing).

```text
NetshareCode/
├── .env.staging.example                 # Staging environment variable template
├── .github/workflows/ci.yml             # 6-job GitHub Actions CI pipeline
├── README.md                            # Original Phase 1 project overview
├── package.json                         # Root workspace scripts & test deps
├── docker-compose.yml                   # Production-like single-host stack
├── docker-compose.dev.yml               # Local dev stack (Mongo, Redis, Backend)
├── docker-compose.staging.yml           # Staging stack (ReplicaSet Mongo, Redis, ML, Backend, Nginx)
├── run_mobile_usb.bat                   # Windows USB ADB helper (contains hardcoded desktop path)
├── deployment/                          # MongoDB replica-set init & keyfile startup scripts
│   ├── mongo-init.js
│   └── mongo-start.sh
├── scripts/                             # Operational & staging validation scripts
│   ├── netshare-demo-connect.ps1        # ADB reverse + health watch script
│   └── preflight_staging_compose.py     # Static validator for staging compose/env/nginx
├── tests/                               # Cross-service integration script (legacy secret/URI)
│   └── distributedSystemTest.js
├── docs/                                # Architecture, audit, engineering, ops, SRS & phase docs
│   ├── architecture/                    # Bandwidth, node health, lifecycle, speed-cap, telemetry specs
│   ├── archive/                         # Historical architecture & Phase 0–16B reports
│   ├── audit/                           # Audit reports, security/NFR/test plans, evidence screenshots
│   ├── engineering/                     # ML allocation, staging CI/CD, observability, testing guides
│   ├── operations/                      # Local dev, prod config, GeoIP, Android device testing
│   ├── requirements/                    # SRS, Chapter 3, and phase SRS proposals
│   └── security/                        # Secret rotation, security controls, Android readiness
│
├── netshare-backend/                    # Express 5.1 control plane, Socket.IO, WebRTC & BullMQ
│   ├── server.js                        # App bootstrap, DB/index init, routes, Socket.IO, schedulers
│   ├── vitest.config.js                 # Vitest configuration
│   ├── Dockerfile                       # Node 24 slim production container
│   ├── .env.example                     # Backend env variable template
│   ├── config/
│   │   ├── db.js                        # Mongoose connection manager
│   │   └── env.js                       # Validated config, ICE/TURN parser, feature flags
│   ├── controllers/                     # HTTP request handlers (16 controller modules)
│   │   ├── adminController.js           # Admin KPIs, user/node/task oversight, GeoIP reload
│   │   ├── adminPaymentController.js    # Top-up & withdrawal review/proof endpoints
│   │   ├── authController.js            # Register, OTP verify/resend, login, reset, logout
│   │   ├── contentChangeMonitorController.js # Phase 14A content monitor CRUD
│   │   ├── ecommerceMonitorController.js     # Phase 16A e-commerce monitor CRUD & history
│   │   ├── marketplaceController.js     # Catalog, user orders, admin product/order management
│   │   ├── nodeController.js            # Node registration, start/stop/pause, egress verify, telemetry
│   │   ├── operationsController.js      # Anomaly alerts, disputes, notifications, CSV reports
│   │   ├── paymentController.js         # Client top-up & node withdrawal submissions
│   │   ├── regionalUptimeMonitorController.js # Phase 13A uptime monitor CRUD
│   │   ├── resultEvidenceController.js  # Client & node persisted evidence views
│   │   ├── screenshotArtifactController.js    # Phase 12C grant-based PNG upload/download
│   │   ├── sessionController.js         # TaskSession read + dev-only legacy start/complete
│   │   ├── taskController.js            # Capabilities, cost estimate, task create, CSV, rating
│   │   ├── userController.js            # Profile, photo upload, password & role change
│   │   └── walletController.js          # Wallet balance, ledger history, dev-only demo credit
│   ├── data/                            # Offline MaxMind/DB-IP GeoIP database & metadata
│   │   ├── geoip-country.meta.json
│   │   └── geoip-country.mmdb
│   ├── lib/                             # Core cross-cutting primitives
│   │   ├── dataProvenance.js            # Classifies physical_device vs test/simulated data
│   │   ├── logger.js                    # Pino structured logger
│   │   ├── mlCircuitBreaker.js          # Circuit breaker for ML HTTP calls
│   │   ├── mongoTransaction.js          # Replica-set transaction wrapper + retry
│   │   ├── nodeHealth.js                # Node health score thresholds & calculation
│   │   ├── nodeStateMachine.js          # Allowed node lifecycle state transitions
│   │   ├── operationalMetrics.js        # In-memory counters for heartbeats & signaling
│   │   └── shutdown.js                  # Graceful HTTP/Socket/DB/worker shutdown
│   ├── middleware/                      # Auth, RBAC, rate limiting, validation, errors
│   │   ├── authMiddleware.js            # JWT, RevokedToken, status, authVersion checks
│   │   ├── errorMiddleware.js           # AppError, error classification, 404/error handlers
│   │   ├── otpProtection.js             # OTP brute-force lockout & resend cooldown
│   │   ├── productionGuard.js           # Disables legacy/demo endpoints in production (410)
│   │   ├── requestId.js                 # Correlation ID middleware
│   │   ├── roleMiddleware.js            # RBAC allowRoles(...)
│   │   └── securityMiddleware.js        # Rate limiter, input sanitizer, task URL/type check
│   ├── models/                          # 29 Mongoose schemas (see Section 4)
│   ├── routes/                          # 13 Express route modules mounted in server.js
│   ├── scripts/                         # Bootstrap, RC validation, GeoIP update, demo server
│   ├── services/                        # 39 business logic, WebRTC, scheduling & settlement services
│   ├── utils/                           # Token generators, publicUser sanitizer, validators
│   ├── workers/taskWorker.js            # BullMQ / InMemoryQueue job processor & timeout recovery
│   └── tests/                           # 30 Vitest test files + vitest.setup.js
│
├── netshare-frontend/                   # React 19 + Vite 8 web portal (Client, Node, Admin)
│   ├── Dockerfile & nginx.conf          # Multi-stage Vite build + Nginx reverse proxy
│   ├── index.html, vite.config.js, eslint.config.js, .env.example
│   ├── public/ & scripts/capture-results.mjs # Static hero/feature images & Playwright/capture script
│   ├── src/
│   │   ├── App.jsx, main.jsx, index.css, App.css
│   │   ├── api/                         # Axios client & domain API wrappers (admin, auth, marketplace, node, user)
│   │   ├── components/                  # admin/ (tables), client/ (RegionAvailabilityPanel, TaskCard), common/ (Nav, Sidebar, Guards, Bell)
│   │   ├── context/                     # AuthContext & SocketContext
│   │   ├── hooks/useRegionAvailability.js
│   │   ├── layouts/                     # AdminLayout, AuthLayout, ClientLayout, NodeLayout
│   │   ├── pages/
│   │   │   ├── LandingPage.jsx          # Public marketing landing page
│   │   │   ├── auth/                    # Login, Register, OTP verify, Forgot/Reset Password
│   │   │   ├── client/                  # Dashboard, SubmitTask, MyTasks, TaskDetails, TaskResults, Monitors (Uptime/Content/Ecommerce), Wallet, Marketplace, Orders, ResultsDemo (DEV)
│   │   │   ├── node/                    # NodeDashboard, NodeParticipation, NodeSession, NodeWallet, NodeEvidencePanel
│   │   │   ├── admin/                   # AdminDashboard, ManageUsers/Nodes/Tasks, Transactions, Payments, Operations, MarketplaceProducts/Orders
│   │   │   └── common/                  # Disputes, Profile
│   │   ├── routes/AppRoutes.jsx         # Full SPA route definitions
│   │   ├── styles/                      # theme.css & clientShared.css
│   │   └── utils/                       # constants, helpers, nodeCountry, regionOptions
│   └── tests/                           # 7 Node.js native unit test files (+ src/pages/client/ecommerceMonitorView.test.js)
│
├── ml-service/                          # Python Flask + scikit-learn node ranking service
│   ├── app.py                           # Flask REST server (/health, /ready, /predict-score, /rank-nodes)
│   ├── nodeRanking.py                   # Model loader, input validation, RF inference & analytical fallback
│   ├── train.py                         # Offline training, Mongo provenance audit, evaluation script
│   ├── requirements.txt & Dockerfile
│   ├── node_ranker.joblib               # Legacy serialized model path
│   ├── models/                          # Versioned model artifact, schema_v1.json, model_card.json
│   └── tests/                           # pytest suite (test_app.py, test_model.py)
│
├── netshare-agent/                      # Legacy headless Node.js daemon (RETIRED for production)
│   ├── agent.js                         # Immediately exits with error directing to Android client
│   ├── Dockerfile, package.json, .env.example
│   └── src/                             # Legacy executor/heartbeat/metrics/socket modules (used by RC tests)
│
└── Netshare/netshare_node_app/          # Flutter + Native Android Kotlin Node Participant app
    ├── pubspec.yaml, analysis_options.yaml
    ├── lib/
    │   ├── main.dart                    # App entry, lifecycle observer, ForegroundNodeService init
    │   ├── core/                        # backend_config.dart, ice_server_config.dart, api_constants.dart, app_theme.dart
    │   ├── models/                      # assigned_task, credit_transaction, node_device, user, wallet
    │   ├── screens/                     # Splash, Onboarding, Auth (Login/Register/OTP/Reset), NodeDashboard, Registration, Settings, AssignedTask, Evidence, Wallet, Withdrawals, BatteryOpt, Notifications, Profile
    │   ├── services/                    # api, auth, socket, android_webrtc, vpn, foreground_node, egress_probe, stun_diagnostics, task_executor, public_data_fetch_executor, browser_page_inspect_executor, secure_routing_protocol, routing_lease, mobile_document, backend_connectivity
    │   └── widgets/                     # BrandLogo, DashboardCard, LiveNodeMetrics, ResultEvidenceView, StatusBadge, etc.
    ├── android/                         # Kotlin native layer & Gradle config (minSdk 24+)
    │   └── app/src/main/kotlin/com/example/netshare_node_app/
    │       ├── MainActivity.kt          # MethodChannel/EventChannel bridge to Flutter
    │       ├── NetShareNodeApplication.kt
    │       ├── NetShareNodeService.kt   # Persistent Foreground Service & ConnectivityManager watcher
    │       ├── NetShareVpnService.kt    # Narrow-subnet VpnService (10.254.1.0/24 TUN + socket protect)
    │       └── TrafficPolicy.kt         # Enforces authorized host/port/method/DNS/IP boundaries
    ├── android/app/src/test/kotlin/.../ # Kotlin JUnit tests (NodeAgentStatePolicyTest, TrafficPolicyTest)
    ├── ios/, linux/, macos/, windows/, web/ # Standard Flutter platform runners
    └── test/                            # 20 Flutter unit/widget test files
```

### Module Responsibilities (1-Line Summary)
- `netshare-backend/`: Authoritative Express 5.1 REST control plane, Socket.IO signaling hub, WebRTC peer coordinator, BullMQ task worker, monitor schedulers, and MongoDB ACID financial ledger.
- `netshare-frontend/`: React 19 + Vite 8 web portal serving Platform Clients, Node Participants (monitoring/wallet/marketplace), and Administrators.
- `Netshare/netshare_node_app/`: Flutter mobile client + native Android Kotlin `VpnService`/`ForegroundService` that actually executes authorized tasks over residential connections via WebRTC DataChannels.
- `ml-service/`: Standalone Python Flask microservice wrapping a `RandomForestRegressor` for experimental node suitability scoring and shadow evaluation.
- `netshare-agent/`: Retired headless Node.js node daemon; `agent.js` exits with code 1 while `src/secureTaskExecutor.js` remains referenced by validation scripts.
- `deployment/` & `scripts/`: MongoDB replica-set initialization, staging compose validation, and Windows ADB USB demo helpers.
- `docs/`: Comprehensive SRS, architectural contracts, phase history, security controls, and audit reports.

---

## 3. System Architecture & Data Flow

### High-Level Component Communication

```text
+------------------------+       HTTPS / REST + Socket.IO        +--------------------------------------+
|  React 19 Web Portal   | <-----------------------------------> |  Express 5.1 Control Plane (:8000)   |
|  (Client/Node/Admin)   |                                       |  - Auth, Wallets, Tasks, Monitors    |
+------------------------+                                       |  - TaskQueue (BullMQ / In-Memory)    |
                                                                 |  - TaskWorker + Monitor Schedulers   |
+------------------------+   REST + Socket.IO (Signaling/HB)     |  - GeoIP (MaxMind MMDB)              |
|  Flutter Node App      | <-----------------------------------> |  - WebRTC Peer (node-datachannel)    |
|  (Android Node)        |                                       +---+--------------+---------------+---+
|  - NetShareNodeService |   WebRTC DataChannel ("netshare-control") |              |               |
|  - NetShareVpnService  | <========================================>+              |               |
|    (10.254.1.0/24 TUN) |                                                          |               |
+-----------+------------+                                                          v               v
            | protected residential socket (VpnService.protect)        +------------+--+  +---------+--------+
            v                                                          | MongoDB (rs0) |  | Redis 7 (BullMQ) |
  [ Target Public URL ]                                                | ACID Tx + TTL |  | (optional/fb)    |
                                                                       +---------------+  +------------------+
                                                                              ^
                                       HTTP POST /rank-nodes (750ms timeout)  |
                                       + circuit breaker + shadow log         v
                                                                 +------------+-------------+
                                                                 | Python ML Service (:5001)|
                                                                 | (Optional / Experimental)|
                                                                 +--------------------------+
```

### End-to-End Task Execution & Settlement Flow
1. **Task Submission (`POST /api/tasks`):**
   - Platform Client submits `{ targetUrl, serviceType, targetRegion, executionLimit }`.
   - `securityMiddleware.validateTaskSubmission` and `targetValidationService` enforce HTTP/HTTPS only, `GET`-only, no embedded URL credentials, and SSRF protection (blocking loopback, RFC1918, metadata IPs).
   - `pricingService.estimateTaskPrice` computes cost dynamically from regional availability (`regionAvailabilityService`), active demand, node reliability/latency, and region multiplier.
   - Inside a **MongoDB replica-set transaction**, credits are debited from `Wallet.balance` (`Wallet.spentCredits += cost`), a `CreditTransaction` (`idempotencyKey`) is written, and `TestingTask` is created with status `pending`.
   - `taskQueueService.enqueueTask` pushes the job to **BullMQ (Redis)** or falls back transparently to `InMemoryQueue`.
2. **Node Eligibility, Ranking & Claiming (`workers/taskWorker.js`):**
   - `taskAllocationService.rankEligibleNodes` filters `NodeDevice` records requiring: `status === 'active'`, connected Socket.IO session, fresh heartbeat (`<= MAX_HEARTBEAT_AGE_MS`), `healthScore >= HEALTHY`, free concurrent slot (`currentActiveTasks < maxConcurrentTasks`), remaining daily bandwidth, country match, and **fresh server-verified HTTP egress** (`egressVerified === true`, not expired, no unverified external VPN).
   - By default (`ENABLE_ML_ALLOCATION=false`), nodes are ranked by the deterministic JS weighted formula:
     `score = (0.40 * reliabilityScore + 0.25 * latencyScore + 0.20 * bandwidthAvailability + 0.15 * regionMatch) * connectionMultiplier`.
   - If `ENABLE_ML_ALLOCATION=true`, `mlCircuitBreaker` guards a `POST /rank-nodes` call (750 ms default timeout) to `ml-service`; on failure/open circuit, it falls back to JS ranking. If `ENABLE_ML_SHADOW_EVALUATION=true`, `MlShadowEvaluation` logs side-by-side comparison.
   - `allocationClaimService.claimTaskOnNode` atomically claims the task and increments `currentActiveTasks`.
3. **WebRTC Signaling & DataChannel Execution (`secureTaskRoutingService.js`):**
   - Backend creates a `RoutingSession` (`created` -> `negotiating` -> `active`) with a hashed short-lived `authTokenHash` and instantiates a `node-datachannel` `PeerConnection` (`webrtcPeerService.js`).
   - Socket.IO relays `secure_route:offer`, `secure_route:answer`, and `secure_route:ice_candidate` to the chosen Android node (`node_<nodeId>` room). Socket.IO **strictly carries signaling and telemetry only—never task payloads or results**.
   - Once the WebRTC DataChannel (`netshare-control`) opens, the task transitions to `running` and the backend sends a versioned `v: 1` `task_request` envelope containing `authorizedHost`, `authorizedPort`, `authorizedMethod`, `trafficPolicy`, and service parameters.
   - The Flutter app (`AndroidWebRtcService` + `TaskExecutorService` / `PublicDataFetchExecutor`) acquires a `RoutingLease` on `NetShareVpnService` (narrow `10.254.1.0/24` TUN, `TrafficPolicy.kt`), re-validates DNS/SSRF rules, executes the HTTP/HTTPS `GET` request over the device's residential connection (protected via `VpnService.protect` to avoid VPN loops), and returns `task_result` over the DataChannel.
   - **Timeout Recovery:** If a node does not begin execution within 45 seconds, `releaseUnstartedAssignment` aborts the route and re-enqueues the task; `taskRecoveryService` also reconciles stalled tasks periodically.
4. **Exactly-Once Atomic Settlement (`taskSettlementService.js`):**
   - Backend acknowledges receipt over DataChannel (`ack`), validates result schema/bounds, and runs a MongoDB transaction that:
     - Inserts an immutable `TaskResult` (enforced unique on `{ taskId, nodeId }`),
     - Updates `TestingTask` (`completed` -> `settled`), `TaskSession`, `NodeDevice` (bandwidth, latency, active slots), `ParticipationSession`, and `BandwidthUsage`,
     - Calculates reward via `rewardService.calculateReward` (or 70% split depending on task path — note: `taskSettlementService.js` uses `calculateReward`, while `taskController.js` legacy endpoint used `estimatedCost * 0.7`), credits the node owner's `Wallet.balance`, `earnedCredits`, and `withdrawableCredits`, and logs an idempotent `CreditTransaction`.
   - On failure (`handleTaskFailure` / `terminateAndroidRouteOnce`), `refundFailedTaskCredits` atomically refunds the client and releases node capacity.

### Scheduled Monitors Data Flow (Phases 13, 14, 16)
- `regionalUptimeScheduler.js`, `contentChangeMonitorScheduler.js`, and `ecommerceMonitorScheduler.js` poll MongoDB every 15s (configurable) when their feature flags are enabled.
- Each due monitor atomically reserves one run, spawns an internal `TestingTask` (`performance_testing` for uptime; `PUBLIC_DATA_FETCH` for content change and e-commerce), and enqueues it onto the exact same WebRTC/Android pipeline.
- Settlement callbacks update `RegionalUptimeRun`, `ContentChangeRun` (SHA-256 content hash comparison), or `EcommerceObservation` (JSON path price/stock extraction).

### Authentication & Authorization Flow
- **Registration & Verification:**
  - `POST /api/auth/register` supports `email` or `sms` (`verificationMethod`) for roles `node_participant`, `platform_client`, or `both` (never `admin`).
  - Generates a 6-digit CSPRNG OTP (`crypto.randomInt`), stores its SHA-256 hash (`signupOtpHash`) with 10-minute expiry, and dispatches via `emailService.js` (Nodemailer SMTP) or `smsService.js` (Twilio). In `NODE_ENV=development`, `devOtp` is returned in JSON; if `DEV_SKIP_OTP_VERIFICATION=true` in local `development`, accounts activate immediately.
  - `otpProtection.js` enforces 5 failed attempts -> 15-minute lockout (`otpLockedUntil`) and 60-second resend cooldown.
  - `verifySignupOtp` atomically marks `isVerified: true` and creates the user's `Wallet` inside a MongoDB transaction.
- **JWT & Session Invalidation (`authMiddleware.js`, `tokenRevocationService.js`):**
  - JWTs contain `{ id, role, authorizationVersion }` signed with `JWT_SECRET` (enforced `>= 32` chars in `production`).
  - Every HTTP request and Socket.IO handshake/packet verifies: signature, `RevokedToken` blacklist (populated by `POST /api/auth/logout`, TTL auto-purged at `expiresAt`), user existence, `isVerified === true`, `status !== 'blocked'` (and `status === 'restricted'` allows `GET`/`HEAD` only), and `token.authorizationVersion === user.authorizationVersion` (incremented on password change/reset, role change, or admin block/restrict, which also triggers `disconnectAccountSockets`).
- **Node Socket Authentication:** Supports either user JWT (`role: 'node'`) or per-node `apiKey` (`nsk_live_...` stored on `NodeDevice`). In production, Socket.IO requires an active `ParticipationSession` before a node socket can connect.
- **RBAC (`roleMiddleware.js`):** Routes enforce `allowRoles(...)` (`platform_client`, `node_participant`, `both`, `admin`). Note: Flutter mobile app explicitly rejects `platform_client` and `admin` logins, directing them to the web console.

---

## 4. Database Schema & API Endpoints

### A. Database Models (MongoDB / Mongoose — 29 Collections)

#### Identity, Auth & Operations
1. **`User`** (`models/User.js`)
   - Fields: `name`, `email` (unique partial index when string), `phone` (unique partial index when `verificationMethod: 'sms'`), `verificationMethod` (`email` | `sms`), `password` (bcrypt), `role` (`node_participant` | `platform_client` | `admin` | `both`), `profileImage` (base64 data URI), `status` (`active` | `blocked` | `restricted`), `authorizationVersion`, `isVerified`, `signupOtpHash`, `signupOtpExpires`, `resetOtpHash`, `resetOtpExpires`, `otpAttempts`, `otpLockedUntil`, `lastOtpSentAt`, timestamps.
2. **`RevokedToken`** (`models/RevokedToken.js`)
   - Fields: `tokenHash` (unique), `userId` -> `User`, `expiresAt` (TTL index `expireAfterSeconds: 0`), `reason` (`logout` | `password_change` | `admin_revocation` | `security_invalidation`), `revokedAt`.
3. **`AdminLog`** (`models/AdminLog.js`)
   - Fields: `adminId` -> `User`, `action`, `details`, `targetType` (`user` | `node` | `task` | `wallet` | `system`), `targetId`, timestamps.
4. **`AnomalyAlert`** (`models/AnomalyAlert.js`)
   - Fields: `dedupKey` (unique), `relatedUserId` -> `User`, `relatedDeviceId` -> `NodeDevice`, `relatedTaskId` -> `TestingTask`, `alertType`, `severity` (`warning` | `high` | `critical`), `description`, `evidence` (Mixed), `detector` (`rules-v1`), `status` (`open` | `under_review` | `resolved` | `dismissed`), `adminNote`, `reviewedBy` -> `User`, `reviewedAt`.
5. **`Dispute`** (`models/Dispute.js`)
   - Fields: `userId` -> `User`, `relatedType` (`task` | `order` | `topup` | `withdrawal`), `relatedId`, `description`, `status` (`open` | `under_review` | `resolved` | `dismissed`), `adminNote`, `reviewedBy`, `reviewedAt`, `history[]`. Unique index on `{ userId, relatedType, relatedId }`.
6. **`Notification`** (`models/Notification.js`)
   - Fields: `userId` -> `User`, `eventKey`, `type`, `message`, `relatedType`, `relatedId`, `status` (`unread` | `read`), `readAt`. Unique index on `{ userId, eventKey }`.

#### Wallets, Ledger, Payments & Marketplace
7. **`Wallet`** (`models/Wallet.js`)
   - Fields: `userId` -> `User` (unique), `balance`, `earnedCredits`, `withdrawableCredits`, `spentCredits`, timestamps.
8. **`CreditTransaction`** (`models/CreditTransaction.js`)
   - Fields: `userId` -> `User`, `taskId` -> `TestingTask`, `type` (`credit` | `debit`), `amount`, `description`, `status` (`completed` | `pending` | `failed`), `idempotencyKey` (unique partial index when string), timestamps.
9. **`TopUpRequest`** (`models/TopUpRequest.js`)
   - Fields: `userId` -> `User`, `amount`, `paymentMethod` (`bank_transfer` | `easypaisa` | `jazzcash`), `referenceNumber`, `referenceKey` (unique), `proofMime` (`image/jpeg` | `image/png` | `application/pdf`), `proofSize`, `proofData` (Buffer, `select: false`), `status` (`pending` | `approved` | `rejected`), `adminNote`, `reviewedBy`, `reviewedAt`.
10. **`WithdrawalRequest`** (`models/WithdrawalRequest.js`)
    - Fields: `userId` -> `User`, `requestKey` (unique sparse), `amount`, `method` (`bank_transfer` | `easypaisa` | `jazzcash`), `accountDetails` (String, `select: false`), `status` (`pending` | `approved` | `rejected` | `processed`), `adminNote`, `reviewedBy`, `reviewedAt`, `processedBy`, `processedAt`.
11. **`MarketplaceProduct`** (`models/MarketplaceProduct.js`)
    - Fields: `name`, `description`, `category` (`subscription` | `digital_tool` | `voucher` | `software` | `other`), `requiredCredits`, `imageUrl`, `stock`, `status` (`active` | `inactive`).
12. **`MarketplaceOrder`** (`models/MarketplaceOrder.js`)
    - Fields: `userId` -> `User`, `productId` -> `MarketplaceProduct`, `productName`, `creditsSpent`, `status` (`pending` | `fulfilled` | `cancelled` | `rejected`), `fulfilmentNote`, `fulfilledBy` -> `User`, `fulfilledAt`, `refundedAt`, `refundedCredits`, `refundTransactionId` -> `CreditTransaction`.

#### Nodes, Sessions & Telemetry
13. **`NodeDevice`** (`models/NodeDevice.js`)
    - Fields: `userId` -> `User`, `deviceName`, `deviceId`, `deviceFingerprint`, `region`, `countryCode`, `countryName`, `observedIp`, GeoIP metadata (`geoDetectedAt`, `geoDetectionMethod`, `geoProvider`, `geoDatabaseVersion`, `geoConfidence`), `status` (`inactive` | `active` | `busy` | `paused` | `draining` | `offline` | `unhealthy`), quotas/caps (`bandwidthLimitMB`, `usedBandwidthMB`, `bandwidthDay`, `uploadSpeedCapMbps`, `downloadSpeedCapMbps`, `speedCapMbps`, `maxConcurrentTasks`, `currentActiveTasks`, `totalUsedBytes`), quality (`reliabilityScore`, `successRate`, `ratingAverage`, `ratingTotal`, `ratingCount`, `latencyMs`, `healthScore`, `healthScoreVersion`, `consecutiveHealthyChecks`), egress verification (`connectionIp`, `connectionCountryCode`, `deviceObservedIp`, `egressIp`, `egressCountryCode`, `egressCountryName`, `egressDetectedAt`, `egressExpiresAt`, `egressDetectionMethod`, `egressVerified`, `taskEgressVerified`, `externalVpnDetected`, `lastNetworkType`), `apiKey` (unique sparse), `provenance` (`physical_device` | `automated_test` | `simulated_dev` | `historical_unverified` | `historical_import`).
14. **`ParticipationSession`** (`models/ParticipationSession.js`)
    - Fields: `sessionId`, `userId` -> `User`, `deviceId`/`nodeId` -> `NodeDevice`, `status` (`active` | `stopped` | `paused`), `stopReason`, `startTime`/`startedAt`, `endTime`/`stoppedAt`, `bandwidthUsed`/`bandwidthUsedMB`, `latency`, `packetLoss`, `networkQuality`, `activeTasksCount`, `creditsEarned`.
15. **`NodeHeartbeat`** (`models/NodeHeartbeat.js`)
    - Fields: `nodeId` -> `NodeDevice`, `status`, `cpuUsage`, `memoryUsage`, `provenance`, `clientTimestamp`, `networkStatus` (`latencyMs`, `uploadSpeedMbps`, `downloadSpeedMbps`, `packetLoss`, `packetLossSource`, `stabilityJitterMs`, `ipAddress`), `timestamp` (TTL 7 days).
16. **`NodeTelemetry`** (`models/NodeTelemetry.js`)
    - Fields: `nodeId` -> `NodeDevice`, `cpuUsage`, `memoryUsage`, `bandwidthUsed`, `latency`, `packetLoss`, `onlineStatus`, `provenance`, `clientTimestamp`, `timestamp` (TTL 14 days).
17. **`BandwidthUsage`** (`models/BandwidthUsage.js`)
    - Fields: `nodeId` -> `NodeDevice`, `sessionId`, `taskId` -> `TestingTask`, `uploadBandwidthMB`, `downloadBandwidthMB`, `totalBandwidthMB`, `networkAvailability`, `timestamp`.

#### Tasks, Routing, Results & ML
18. **`TestingTask`** (`models/TestingTask.js`)
    - Fields: `clientId` -> `User`, `targetUrl`, `method` (`GET`), `serviceType` (`ad_verification` | `accessibility_testing` | `localization_testing` | `performance_testing` | `PUBLIC_DATA_FETCH` | `BROWSER_PAGE_INSPECT`), `targetRegion`, `browserPageInspect` (viewport/timeouts), monitor refs (`regionalUptimeMonitorId`/`RunId`, `contentChangeMonitorId`/`RunId`, `ecommerceMonitorId`/`ObservationId`), `executionLimit`, `estimatedCost`, `pricingSnapshot`, `assignedNodeId` -> `NodeDevice`, `status` (`pending` | `assigned` | `running` | `completed` | `failed` | `settled` | `cancelled`), `resultSummary`, `clientRating`.
19. **`TaskSession`** (`models/TaskSession.js`)
    - Fields: `taskId` -> `TestingTask`, `clientId` -> `User`, `nodeId` -> `NodeDevice`, `sessionToken`, `status` (`created` | `running` | `completed` | `failed`), `bandwidthUsedMB`, `latencyMs`, `logs[]`. *(Legacy `simulatedSecureChannel` field removed.)*
20. **`RoutingSession`** (`models/RoutingSession.js`, collection `routing_sessions`)
    - Fields: `taskId` -> `TestingTask`, `nodeId` -> `NodeDevice`, `clientId` -> `User`, `authTokenHash` (`select: false`), `authTokenExpiresAt`, `authTokenIssuedAt`, `status` (`created` | `negotiating` | `active` | `recovering` | `completed` | `failed` | `expired`), `startedAt`, `endedAt` (TTL 7 days after `endedAt`), `expiresAt`, `maxActiveDurationMs`, `sdpOffer`/`sdpAnswer` (redacted/cleared), `iceCandidateCount`, `recoveryAttempts`, `iceRestartCount`, `dcOpenedAt`, `dcMessageCount`, `stateHistory[]`, `closeReason`, `failureDetail`.
21. **`TaskResult`** (`models/TaskResult.js`)
    - Fields: `taskId` -> `TestingTask`, `nodeId` -> `NodeDevice`, `clientId` -> `User`, `nodeUserId` -> `User`, `serviceType`, `targetUrl`, `success`, `successRate`, `latencyMs`, `packetLoss`, `bandwidthUsedMB`, `statusCode`, `provenance`, `resultData` (Mixed), `targetRegion`, `observedExitCountry`, `observedExitCountryCode`, `observedNodeIp`, `publicFetch` (bounded 16 KiB content/headers/TTFB), `browserPageInspect` (bounded 32 KiB text + `screenshotArtifact` ref), `completedAt`. Unique index `{ taskId, nodeId }`.
22. **`ScreenshotArtifact`** (`models/ScreenshotArtifact.js`, collection `screenshot_artifacts`)
    - Fields: `artifactId` (unique), `taskId` -> `TestingTask`, `clientId` -> `User`, `nodeId` -> `NodeDevice`, `routingSessionId` -> `RoutingSession`, `taskResultId` -> `TaskResult`, `contentType` (`image/png`), `sizeBytes`, `sha256`, `width`, `height`, `storageProvider`, `storageKey` (`select: false`), `status` (`pending` | `uploading` | `stored` | `registered` | `failed` | `expired` | `deleted`), `uploadGrantHash` (`select: false`), `uploadGrantExpiresAt`, `expiresAt`.
23. **`MlShadowEvaluation`** (`models/MlShadowEvaluation.js`)
    - Fields: `taskId` -> `TestingTask`, `targetRegion`, `decisionTimestamp`, `eligibleCandidateCount`, `analyticalSelection` (`nodeId`, `score`), `mlSelection` (`nodeId`, `score`, `status`, `errorReason`, `modelVersion`, `schemaVersion`, `latencyMs`), `agreement`, `provenance`, `taskOutcome`. TTL 30 days on `createdAt`.

#### Scheduled Monitors (Phases 13, 14, 16)
24. **`RegionalUptimeMonitor`** (`models/RegionalUptimeMonitor.js`) — `clientId`, `clientRequestKey` (unique per client), `targetUrl`, `targetRegion`, `expectedStatusCode`, `intervalMinutes` (5–1440), `maxRuns` (1–500), budget counters (`perRunCredits`, `creditBudget`, `availableCredits`, `inFlightCredits`, `spentCredits`, `refundedCredits`), run counters, `status` (`active` | `completed` | `budget_exhausted` | `cancelled`), `nextRunAt`.
25. **`RegionalUptimeRun`** (`models/RegionalUptimeRun.js`) — `monitorId` -> `RegionalUptimeMonitor`, `sequence`, `taskId` -> `TestingTask` (unique), `region`, `expectedStatusCode`, `costCredits`, `status` (`queued` | `running` | `completed` | `failed` | `cancelled`), `httpStatus`, `responseLatencyMs`, `availabilitySuccess`, `errorReason`, `nodeRegion`.
26. **`ContentChangeMonitor`** (`models/ContentChangeMonitor.js`) — mirrors uptime budget/schedule schema + `changeStatus` (`null` | `no_change` | `changed`), `baselineContentHash`, `baselineObservedAt`, `lastContentHash`, `lastContentType`, `totalChanges`.
27. **`ContentChangeRun`** (`models/ContentChangeRun.js`) — `monitorId` -> `ContentChangeMonitor`, `sequence`, `taskId` -> `TestingTask` (unique), `status` (`queued` | `running` | `first_observation` | `no_change` | `changed` | `failed` | `cancelled`), `contentHash`, `contentType`, `responseSizeBytes`, `httpStatus`, `responseLatencyMs`, `comparedAgainstHash`.
28. **`EcommerceMonitor`** (`models/EcommerceMonitor.js`) — mirrors monitor budget/schedule schema + `productName`, `productUrl`, `priceFieldPath`, `stockFieldPath`, `currency` (ISO 3-letter), `currencyFractionDigits`, `currentPriceMinorUnits`, `previousPriceMinorUnits`, `priceDirection` (`initial` | `increase` | `decrease` | `unchanged`), `priceChangeBasisPoints`, `stockAvailable`.
29. **`EcommerceObservation`** (`models/EcommerceObservation.js`) — `monitorId` -> `EcommerceMonitor`, `sequence`, `taskId` -> `TestingTask` (unique), `status` (`queued` | `running` | `observed` | `failed` | `cancelled`), `priceMinorUnits`, `previousPriceMinorUnits`, `priceDirection`, `priceChangeBasisPoints`, `stockAvailable`, `httpStatus`, `responseLatencyMs`, `responseSizeBytes`.

---

### B. REST API Endpoints (`netshare-backend`)

#### Health & System (`/health`, `/`)
| Method | Path | Auth | Purpose & Key Payloads |
|---|---|---|---|
| `GET` | `/` | Public | Service status & plane banner |
| `GET` | `/api/health` | Public | Legacy health + `connectedNodesCount` |
| `GET` | `/health/live` | Public | Liveness probe (`status: alive`, `uptimeSeconds`) |
| `GET` | `/health/ready` | Public | Readiness probe (MongoDB, replica-set transactions, Socket.IO, Redis, ML status; 200 or 503) |

#### Authentication (`/api/auth`)
| Method | Path | Auth | Purpose & Key Payloads |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Register (`name`, `email`/`phone`, `password`, `role`, `verificationMethod`) -> sends OTP (or `devOtp` in dev) |
| `POST` | `/api/auth/verify-signup-otp` | Public + OTP Lockout | Verify 6-digit OTP (`email`/`identifier`, `otp`) -> creates `Wallet`, returns `{ token, user }` |
| `POST` | `/api/auth/resend-signup-otp` | Public + Cooldown | Re-issue signup OTP |
| `POST` | `/api/auth/login` | Public | Authenticate (`email`/`identifier`, `password`) -> returns `{ token, user }` |
| `POST` | `/api/auth/forgot-password` | Public + Cooldown | Issue password reset OTP |
| `POST` | `/api/auth/verify-reset-otp` | Public + OTP Lockout | Verify reset OTP validity |
| `POST` | `/api/auth/reset-password` | Public + OTP Lockout | Reset password (`email`, `otp`, `newPassword`), bumps `authorizationVersion` |
| `POST` | `/api/auth/logout` | Bearer JWT | Revokes JWT in `RevokedToken` & disconnects matching sockets |
| `GET` | `/api/auth/me` | `protect` | Returns sanitized current `user` |

#### Users (`/api/users`)
| Method | Path | Auth | Purpose & Key Payloads |
|---|---|---|---|
| `GET` | `/api/users/profile` | `protect` | Get current user profile |
| `PUT` | `/api/users/profile` | `protect` | Update `name`, `phone`, `photo` (`mimeType`, `base64` PNG/JPEG) |
| `PUT` | `/api/users/change-password` | `protect` | Change password (`oldPassword`, `newPassword`); increments `authorizationVersion` |
| `PUT` | `/api/users/role` | `protect` | Switch role (`role`, `password`, `confirm: true`) |

#### Nodes (`/api/node` & legacy alias `/api/nodes`)
| Method | Path | Roles | Purpose & Key Payloads |
|---|---|---|---|
| `GET` | `/api/node/availability` | `platform_client`, `both`, `admin` | Live eligible node counts & region availability summary |
| `GET` | `/api/node/egress-echo` | `node_participant`, `both`, `admin` | Server-observed IP echo for node self-check |
| `POST` | `/api/node/verify-egress` | `node_participant`, `both`, `admin` | Verifies egress IP -> GeoIP country lease (`networkType`, `externalVpnActive`, optional device-observed IP) |
| `POST` | `/api/node/network-state` | `node_participant`, `both`, `admin` | Invalidates stale egress verification on network/VPN switch |
| `GET` | `/api/node/dashboard` | `node_participant`, `both`, `admin` | Node metrics, bandwidth usage, earnings, active task |
| `POST` | `/api/node/register` | `node_participant`, `both`, `admin` | Register `NodeDevice` (`deviceName`, `region`, bandwidth/speed caps) |
| `GET` | `/api/node/my-node` | `node_participant`, `both`, `admin` | Retrieve user's `NodeDevice` |
| `PUT` | `/api/node/settings` | `node_participant`, `both`, `admin` | Update quotas (`bandwidthLimitMB`, speed caps, `maxConcurrentTasks`, `region`) |
| `POST`/`PUT` | `/api/node/start` | `node_participant`, `both`, `admin` | Start `ParticipationSession` & mark node `active` |
| `POST`/`PUT` | `/api/node/stop` | `node_participant`, `both`, `admin` | Stop active `ParticipationSession` & mark node `inactive` |
| `PUT` | `/api/node/pause` & `/resume` | `protect` | Pause or resume node participation |
| `GET` | `/api/node/session/current` | `node_participant`, `both`, `admin` | Current participation session telemetry & assigned task |
| `GET` | `/api/node/transactions` | `node_participant`, `both`, `admin` | Node participant credit transaction history |
| `GET` | `/api/node/assigned-task` | `node_participant`, `both`, `admin` | Currently assigned task for this node |
| `GET` | `/api/node/evidence` | `node_participant`, `both`, `admin` | Persisted `TaskResult` & TUN evidence history for node |
| `GET` | `/api/node/api-key` | `node_participant`, `both`, `admin` | View node API key |
| `POST` | `/api/node/api-key/regenerate` | `node_participant`, `both`, `admin` | Rotate node API key |
| `GET` | `/api/node/telemetry` | `node_participant`, `both`, `admin` | Historical `NodeTelemetry` records |
| `GET` | `/api/node/heartbeats` | `node_participant`, `both`, `admin` | Historical `NodeHeartbeat` records |
| `GET` | `/api/node/bandwidth-usage` | `node_participant`, `both`, `admin` | Historical `BandwidthUsage` records |

#### Tasks & Browser Artifacts (`/api/tasks`)
| Method | Path | Roles | Purpose & Key Payloads |
|---|---|---|---|
| `GET` | `/api/tasks/capabilities` | `platform_client`, `both` | Active feature flags (`publicDataFetchEnabled`, `browserPageInspectEnabled`, monitor flags) |
| `GET` | `/api/tasks/client/dashboard` | `platform_client`, `both` | Client active/completed task counts & `availableCredits` |
| `POST` | `/api/tasks/estimate` | `platform_client`, `both` | Dynamic price quote (`targetRegion`, `executionLimit`) |
| `POST` | `/api/tasks` | `platform_client`, `both` | Submit task (`targetUrl`, `serviceType`, `targetRegion`, `executionLimit`) -> atomic debit + enqueue |
| `GET` | `/api/tasks/my-tasks` | `platform_client`, `both` | List client's tasks |
| `GET` | `/api/tasks/results` | `platform_client`, `both` | Filterable paginated results & evidence summaries (`service`, `region`, `status`) |
| `GET` | `/api/tasks/:id` | `protect` | Get task details + `TaskResult` |
| `GET` | `/api/tasks/:id/report.csv` | `protect` | Download task report as CSV |
| `POST` | `/api/tasks/:id/rating` | `platform_client`, `both` | Rate assigned node (1–5 stars + comment) |
| `POST` | `/api/tasks/:id/browser-artifacts/upload-grant` | `node_participant`, `both` | Issue time-limited screenshot upload grant (`nodeId`, `routingSessionId`, `sha256`, `sizeBytes`) |
| `PUT` | `/api/tasks/:id/browser-artifacts/:artifactId` | `node_participant`, `both` | Raw `image/png` upload authorized via `X-NetShare-Artifact-Grant` |
| `GET` | `/api/tasks/:id/browser-artifacts/:artifactId` | `protect` | Private authorized PNG screenshot download |
| `PUT` | `/api/tasks/:id/start`, `/complete`, `/fail` | `node_participant`, `both`, `admin` (`developmentOnly`) | Legacy simulation lifecycle endpoints (**410 Gone in production**) |

#### Scheduled Monitors (`/api/uptime-monitors`, `/api/content-change-monitors`, `/api/ecommerce-monitors`)
All endpoints require `platform_client` or `both` roles and respect `Idempotency-Key` on `POST`:
- **Uptime Monitors (`/api/uptime-monitors`):** `POST /` (create), `GET /` (list), `GET /:id` (details + runs), `DELETE /:id` (cancel & refund unused credits).
- **Content Change Monitors (`/api/content-change-monitors`):** `POST /`, `GET /`, `GET /:id` (details + runs + hash summary), `DELETE /:id` (cancel & refund).
- **E-commerce Monitors (`/api/ecommerce-monitors`):** `POST /`, `GET /`, `GET /:id` (details), `GET /:id/history` (cursor-paginated observations), `DELETE /:id` (cancel & refund).

#### Task Sessions (`/api/sessions`)
| Method | Path | Roles | Purpose |
|---|---|---|---|
| `GET` | `/api/sessions/task/:taskId` | `protect` (owner/admin) | Fetch `TaskSession` by `taskId` |
| `GET` | `/api/sessions/:id` | `protect` (owner/admin) | Fetch `TaskSession` by ID |
| `PUT` | `/api/sessions/:id/start`, `/:id/complete` | `node_participant`, `admin` (`developmentOnly`) | Legacy session endpoints (**410 Gone in production**) |

#### Wallet & Payments (`/api/wallet`)
| Method | Path | Roles | Purpose |
|---|---|---|---|
| `GET` | `/api/wallet` | `protect` | Current `Wallet` + `eligibleWithdrawalBalance` |
| `GET` | `/api/wallet/transactions` | `protect` | User's `CreditTransaction` ledger |
| `GET` / `POST` | `/api/wallet/top-ups` | `protect` | List or submit manual top-up (`amount`, `paymentMethod`, `referenceNumber`, base64 proof) |
| `GET` | `/api/wallet/withdrawals` | `protect` | List user's withdrawal requests |
| `POST` | `/api/wallet/withdrawals` | `node_participant`, `both` | Request payout (`amount`, `method`, `accountDetails`) |
| `POST` | `/api/wallet/demo-credit` | `admin` (`developmentOnly`) | Add demo credits (**410 Gone in production**) |

#### Marketplace (`/api/marketplace`)
| Method | Path | Roles | Purpose |
|---|---|---|---|
| `GET` | `/api/marketplace/products`, `/products/:id` | `protect` | Browse active in-stock products |
| `POST` | `/api/marketplace/orders` | `node_participant`, `platform_client`, `both` | Purchase product with credits (atomic stock decrement + debit) |
| `GET` | `/api/marketplace/my-orders` | `node_participant`, `platform_client`, `both` | User's order history |
| `GET`/`POST`/`PUT` | `/api/marketplace/admin/products`, `/admin/products/:id` | `admin` | Admin product management |
| `GET` / `PUT` | `/api/marketplace/admin/orders`, `/admin/orders/:id/status` | `admin` | Admin order listing & fulfillment/rejection/refund |

#### Admin, Operations, Disputes & Notifications (`/api/admin`, `/api/disputes`, `/api/notifications`)
- **Admin (`/api/admin/*`, `admin` only):** `GET /dashboard`, `GET /telemetry/observability`, `GET /users`, `GET /users/:id`, `PUT /users/:id/block`, `PUT /users/:id/restrict`, `PUT /users/:id/unblock`, `GET /nodes`, `POST /nodes/geoip-reload`, `GET /tasks`, `GET /transactions`, `GET /logs`, `GET /payments/top-ups`, `GET /payments/top-ups/:id/proof`, `POST /payments/top-ups/:id/approve|reject`, `GET /payments/withdrawals`, `POST /payments/withdrawals/:id/approve|reject|process`, `GET /alerts`, `PUT /alerts/:id/review`, `GET /reports`, `GET /reports/export` (CSV), `GET /disputes`, `PUT /disputes/:id/review`.
- **Disputes (`/api/disputes`, `protect`):** `GET /` (own disputes or all for admin), `POST /` (`relatedType`, `relatedId`, `description`).
- **Notifications (`/api/notifications`, `protect`):** `GET /`, `PUT /read-all`, `PUT /:id/read`.

#### Python ML Service (`ml-service/app.py`, port `5001`)
- `GET /health` — Model metadata, feature constraints, provenance note, and load status.
- `GET /ready` — Readiness probe (`ready`, `modelType`, `modelVersion`, `modelLoaded`).
- `POST /predict-score` — Single-node score from `{ latency, bandwidth, reliability, successRate }`.
- `POST /rank-nodes` — Batch ranking (up to 500 nodes) returning `rankedNodes` sorted descending by `nodeScore`.

#### Socket.IO & WebRTC DataChannel Events
- **Socket.IO (`socketService.js`, `webrtcSignalingService.js`):**
  - Node -> Backend: `heartbeat` (10s), `telemetry_update`, `node:network_changed`, `secure_route:answer`, `secure_route:ice_candidate`, `webrtc:*` relay events.
  - Backend -> Node/Client/Admin: `node_connect_ack`, `heartbeat_ack`, `node:egress_reverify_required`, `secure_route:offer`, `secure_route:ice_candidate`, `secure_route:settled`, `secure_route:error`, `node_status_change`, `task_assigned_event`, `task_completed_event`, `connected_nodes_snapshot`, `auth_revoked`.
- **WebRTC DataChannel (`netshare-control`, `v: 1`):** `task_request` (Backend -> Node), `task_result` (Node -> Backend), `ack` (Backend -> Node), `ping`/`pong`/`close`.

---

## 5. Current Implementation Status

### Completed & Working
- **Authentication, OTP & Session Security:** Registration (email & SMS), SHA-256 OTP hashing, brute-force lockout/cooldown (`otpProtection.js`), JWT `authorizationVersion` invalidation, server-side `RevokedToken` blacklist (`authController.js`, `authMiddleware.js`, `tokenRevocationService.js`), and RBAC (`roleMiddleware.js`).
- **Node Registration, Lifecycle & Egress Verification:** Full device registration, API key rotation, `ParticipationSession` start/stop/pause/resume, offline MaxMind/DB-IP `.mmdb` GeoIP lookup (`geoIpService.js`), `POST /api/node/verify-egress` & `POST /api/node/network-state`, and STUN diagnostics (`stun_diagnostics.dart`).
- **WebRTC + Android Narrow-TUN Execution Pipeline:** Backend `node-datachannel` (`webrtcPeerService.js`, `secureTaskRoutingService.js`) <-> Socket.IO signaling <-> Flutter `flutter_webrtc` (`android_webrtc_service.dart`) <-> native Android `NetShareVpnService.kt` (`10.254.1.0/24` TUN + `VpnService.protect`) + `NetShareNodeService.kt` (persistent foreground service & network listener) + `TrafficPolicy.kt` + `task_executor_service.dart` + `public_data_fetch_executor.dart`.
- **Task Queue, Allocation & Atomic Settlement:** BullMQ + Redis with automatic `InMemoryQueue` fallback (`taskQueueService.js`), weighted multi-factor JS node allocation (`taskAllocationService.js`), atomic claim (`allocationClaimService.js`), 45s timeout reassignment + `taskRecoveryService.js`, and replica-set ACID `TaskResult` + `Wallet` + `CreditTransaction` settlement (`taskSettlementService.js`).
- **Scheduled Monitors (Phases 13, 14, 16):** Full backend models, services, schedulers, controllers, routes, and React client pages for **Regional Uptime** (`UptimeMonitors.jsx`), **Content Change** (`ContentChangeMonitors.jsx`), and **E-commerce Price/Stock** (`EcommerceMonitors.jsx`) monitors.
- **React 19 Web Portal:** Complete Landing, Auth, Client, Node, and Admin portals (`AppRoutes.jsx`), including live region availability (`RegionAvailabilityPanel.jsx`), dynamic pricing, evidence/result viewers (`ResultEvidence.jsx`), wallet/payments, marketplace, disputes, and operations.
- **Flutter Mobile Node App:** Complete Node Participant app (`Netshare/netshare_node_app/lib/screens/`), with login/register/OTP, onboarding, node registration, dashboard, assigned task view, evidence screen, wallet & withdrawal requests, battery optimization guidance, and notifications.
- **Admin Governance & Observability:** User blocking/read-only restriction (`accountControlService.js`), manual top-up/withdrawal approval with binary proof viewer (`adminPaymentController.js`), rule-based anomaly alerts (`anomalyService.js`), disputes, CSV reports (`reportService.js`), and telemetry observability endpoints.
- **Automated Test Suites in Repo:** 30 Vitest backend test files, 7+1 frontend Node tests, 20 Flutter Dart test files, 2 Kotlin JUnit test files, and 2 Python `pytest` files (CI defined in `.github/workflows/ci.yml`).

### Partially Implemented / Stubbed / Feature-Gated
1. **`BROWSER_PAGE_INSPECT` (Phases 12A–12F) — Intentionally Closed Latch:**
   - Backend contracts, `ScreenshotArtifact` model/upload grants, and React result views (`BrowserPageInspectResult.jsx`) exist, **but** both `netshare-backend/services/browserPageInspectService.js` (`BROWSER_PAGE_INSPECT_EXECUTION_READY = false`) and `Netshare/netshare_node_app/lib/services/browser_page_inspect_executor.dart` (`browserPageInspectNetworkedRenderingAvailable = false`) keep it hard-disabled until Android WebView/Chromium traffic can be strictly isolated from bypassing the task TUN.
2. **Production Cloud Screenshot Storage (`screenshotArtifactService.js`):**
   - `LocalPrivateScreenshotStore` works in non-production (`SCREENSHOT_STORAGE_PROVIDER=local`), while production defaults to `provider: 'external'` with `objectStore = null` (returns `503 STORAGE_UNAVAILABLE` until an S3-compatible `ScreenshotObjectStore` subclass is wired).
3. **`ad_verification` Service Type:**
   - Listed in `TestingTask` enum, but explicitly rejected with HTTP 400 in `netshare-backend/middleware/securityMiddleware.js` (`'Ad verification requires an expected ad identifier and is not supported yet'`).
4. **Python ML Ranking Microservice (`ml-service/`):**
   - Trained only on 5,000 synthetic benchmark samples (`ml-service/models/model_card.json` notes `0` real `physical_device` samples in `TaskResult` at training time; `readyForProduction: false`). `ENABLE_ML_ALLOCATION` and `ENABLE_ML_SHADOW_EVALUATION` default to `false`; analytical JS ranking is the active production allocator.
5. **Payment Gateways (Manual Proof Workflow Only):**
   - Top-ups (`TopUpRequest`) and withdrawals (`WithdrawalRequest`) for `bank_transfer`, `easypaisa`, and `jazzcash` rely on manual receipt upload / account details and manual admin approval/processing—there is no automated Stripe/Easypaisa/JazzCash payment gateway webhook integration.
6. **Optional SMS/SMTP Providers & Dev Bypasses:**
   - `smsService.js` requires Twilio credentials (returns 503 if unconfigured); `emailService.js` logs emails to console when SMTP is unconfigured; `DEV_SKIP_OTP_VERIFICATION=true` bypasses signup OTP only when `NODE_ENV=development`.
7. **Legacy / Retired / Dev-Only Components:**
   - `netshare-agent/agent.js` is **retired** (exits immediately with code 1).
   - `PUT /api/sessions/:id/start|complete`, `PUT /api/tasks/:id/start|complete|fail`, and `POST /api/wallet/demo-credit` are wrapped in `developmentOnly` (`410 Gone` in production).
   - `netshare-frontend/src/pages/client/ResultsDemo.jsx` (`/dev/results`) and `resultsDemoFixtures.js` are `import.meta.env.DEV`-only fixtures.
8. **Advanced Feature Flags Off by Default:**
   - `PUBLIC_DATA_FETCH_ENABLED`, `REGIONAL_UPTIME_MONITOR_ENABLED`, `CONTENT_CHANGE_MONITOR_ENABLED`, and `ECOMMERCE_MONITOR_ENABLED` all default to `false` in `.env.example` / `.env.staging.example`.

### Known Issues & TODOs
- **Hardcoded Path in `run_mobile_usb.bat`:** Line 23 hardcodes `cd /d "c:\Users\Muhammad Hashim\Desktop\NetshareCode\Netshare\netshare_node_app"`, which does not match the current workspace path (`f:\NetshareCode\NetshareCode`) or other developer machines.
- **Outdated `tests/distributedSystemTest.js`:** Hardcodes `MONGO_URI = "mongodb://localhost:27017/netshare_db"` and legacy `JWT_SECRET = "netshare_phase_one_secret"`, and assumes standalone local setup rather than replica-set/WebRTC flow.
- **`docker-compose.dev.yml` Lacks Replica Set:** Runs `mongo:7.0` without `--replSet rs0`, whereas `createTask`, `verifySignupOtp`, `settleTaskResult`, marketplace orders, and monitors require MongoDB replica-set ACID transactions (returning `503` without `rs0`; note `docker-compose.yml` and `docker-compose.staging.yml` properly configure `rs0`).
- **Backend TURN Relay Limitation (`config/env.js`):** `node-datachannel` (`libjuice`) does not support `turn:?transport=tcp` or `turns:` TLS relays—only UDP TURN (`TurnUdp`) is added to backend native ICE servers (TCP/TLS TURN URIs are forwarded only to Android clients). No Coturn container is included in Docker Compose.
- **CPU/Memory Telemetry on Mobile (`socket_service.dart`):** Android node heartbeats explicitly send `cpuUsage: null` and `memoryUsage: null` because userland Android lacks reliable CPU/RAM metrics without a native channel.
- **Stale Audit & Reference Documentation:** Several docs in `docs/audit/` (e.g., `SIMULATED_OR_PLACEHOLDER_FEATURES.md`, `NETSHARE_VERIFIED_REMAINING_WORK.md`, `NETSHARE_DEVELOPMENT_STATUS_SUMMARY.md`) lag behind the codebase—they list JWT revocation as missing (now implemented in `RevokedToken.js`) and e-commerce monitors as unimplemented (now implemented in Phase 16A/B), and reference older Kotlin package names (`com.netshare.node` vs actual `com.example.netshare_node_app`).
- **Physical Android 14/15 & Device E2E Caveats:** Per `docs/audit/NETSHARE_VERIFIED_REMAINING_WORK.md` and `docs/audit/NETSHARE_DEVELOPMENT_STATUS_SUMMARY.md`, physical handset E2E validation of Phase 11–16 flags and Android 14/15 foreground/VPN lifecycle stress testing require a connected physical device (`adb`), and Android `minSdk` is locked to API 24+ (Android 7.0+) by Flutter/plugin constraints.

---

## 6. Environment & Run Instructions

### Required & Optional Environment Variable Names (Secrets Redacted)

#### Backend (`netshare-backend/.env`)
| Variable Name | Required / Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` / `production` / `test` | Controls production guards, CORS localhost allowance, and strict checks |
| `PORT` | Default `8000` | HTTP & Socket.IO listen port |
| `MONGO_URI` | **Required in prod** | MongoDB connection string (must include `?replicaSet=rs0` for ACID transactions) |
| `JWT_SECRET` | **Required in prod** (`>=32` chars) | HMAC signing secret for user JWTs |
| `JWT_EXPIRES_IN` | Default `7d` | JWT lifetime |
| `DEV_SKIP_OTP_VERIFICATION` | Dev only (`false`) | Bypass signup OTP only when `NODE_ENV=development` |
| `FRONTEND_URL` | **Required in compose** | Public web portal origin |
| `CORS_ORIGINS` | Comma-separated URLs | Allowed CORS & Socket.IO origins |
| `TRUST_PROXY` | `false` | Trust forwarding headers only with `TRUSTED_PROXY_IPS` |
| `TRUSTED_PROXY_IPS` | Comma-separated IPs | Explicit reverse proxy IP allowlist |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | **Required in prod** | Nodemailer SMTP config for OTP emails |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Optional | Twilio SMS OTP delivery |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | Optional (falls back to memory) | Redis connection for BullMQ |
| `ML_SERVICE_URL` | Default `http://localhost:5001` | Python ML ranking service base URL |
| `ML_TIMEOUT_MS` | Default `750` (100–5000) | HTTP timeout for ML requests |
| `ENABLE_ML_ALLOCATION` | Default `false` | Switch primary allocator from analytical JS to ML |
| `ENABLE_ML_SHADOW_EVALUATION` | Default `false` | Record `MlShadowEvaluation` comparison logs |
| `ML_CIRCUIT_BREAKER_THRESHOLD` | Default `3` | Consecutive failures before opening circuit |
| `ML_CIRCUIT_BREAKER_COOLDOWN_MS` | Default `15000` | Cooldown before half-open ML retry |
| `WEBRTC_STUN_URLS` | Default Google STUN in dev | Comma-separated `stun:`/`stuns:` URIs |
| `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL` | Optional (all 3 together) | TURN relay URI(s) and credentials |
| `WEBRTC_ICE_TIMEOUT_MS` | Default `10000` | Max ICE negotiation wait |
| `WEBRTC_DC_OPEN_TIMEOUT_MS` | Default `10000` | Max DataChannel open wait |
| `WEBRTC_IDLE_TIMEOUT_MS` | Default `300000` | Idle DataChannel auto-close |
| `WEBRTC_MAX_ICE_RESTARTS` | Default `3` | ICE restart budget |
| `GEOIP_MMDB_PATH` | Optional | Override path to `.mmdb` GeoIP file |
| `EGRESS_COUNTRY_MAX_AGE_MS` | Default `900000` (15m) | TTL for verified node egress country lease |
| `PUBLIC_DATA_FETCH_ENABLED` | Default `false` | Enables `PUBLIC_DATA_FETCH` tasks |
| `BROWSER_PAGE_INSPECT_ENABLED` | Default `false` | Env flag (also blocked by code-side latch) |
| `REGIONAL_UPTIME_MONITOR_ENABLED` | Default `false` | Enables regional uptime scheduler/routes |
| `REGIONAL_UPTIME_MONITOR_SCHEDULER_INTERVAL_MS` | Default `15000` | Poll interval (5000–60000 ms) |
| `CONTENT_CHANGE_MONITOR_ENABLED` | Default `false` | Enables content change scheduler (needs `PUBLIC_DATA_FETCH_ENABLED=true`) |
| `CONTENT_CHANGE_MONITOR_SCHEDULER_INTERVAL_MS` | Default `15000` | Poll interval (5000–60000 ms) |
| `ECOMMERCE_MONITOR_ENABLED` | Default `false` | Enables e-commerce monitor (needs `PUBLIC_DATA_FETCH_ENABLED=true`) |
| `ECOMMERCE_MONITOR_SCHEDULER_INTERVAL_MS` | Default `15000` | Poll interval (5000–60000 ms) |
| `SCREENSHOT_STORAGE_PROVIDER` | `local` (dev) / `external` (prod) | Screenshot storage adapter selector |
| `SCREENSHOT_STORAGE_LOCAL_DIR` | `./private/screenshot-artifacts` | Local dev screenshot storage path |
| `SCREENSHOT_ARTIFACT_MAX_BYTES`, `SCREENSHOT_UPLOAD_GRANT_TTL_MS`, `SCREENSHOT_ARTIFACT_RETENTION_MS`, `SCREENSHOT_CLEANUP_INTERVAL_MS`, `SCREENSHOT_ORPHAN_GRACE_MS`, `SCREENSHOT_ABANDONED_UPLOAD_MS` | Optional numeric limits | Artifact size, TTL, and cleanup bounds |
| `LOG_LEVEL` | `debug` (dev) / `info` (prod) | Pino log verbosity |
| `RC_MONGO_URI`, `RC_PORT`, `VITEST` | Test/RC scripts only | Release-candidate & test runtime flags |

#### Frontend (`netshare-frontend/.env`)
- `VITE_API_BASE_URL` (e.g., `http://localhost:8000/api` or `/api`)
- `VITE_SOCKET_URL` (optional; defaults to `VITE_BACKEND_URL` or `http://localhost:8000`)
- `VITE_BACKEND_URL` (optional fallback for socket origin)
- `VITE_RESULTS_REVIEW_DATA` (optional; dev results review fixture flag)

#### ML Service (`ml-service`)
- `PORT` (default `5001`)
- `MONGO_URI` (used only by offline `train.py` provenance audit)

#### Flutter Mobile App (`--dart-define` flags)
- `NETSHARE_ENV`: `usb` | `emulator` | `web` | `production`
- `NETSHARE_API_URL`: Explicit HTTP(S) API URL (required & HTTPS-only when `NETSHARE_ENV=production` or release build)
- `NETSHARE_WEBRTC_STUN_URLS`, `NETSHARE_WEBRTC_TURN_URL`, `NETSHARE_WEBRTC_TURN_USERNAME`, `NETSHARE_WEBRTC_TURN_CREDENTIAL`

#### Docker Compose / Staging (`.env.staging`)
- `MONGO_ROOT_USERNAME`, `MONGO_ROOT_PASSWORD`, `MONGO_KEYFILE_PATH` (plus backend vars above)

---

### Local Installation & Run Commands

#### Prerequisites
- **Node.js 20+ / 24+**, **MongoDB 7.0+** (configured as single-node replica set `rs0` for task/wallet/OTP transactions), **Redis 7** (optional; falls back to in-memory queue), **Python 3.11/3.12**, and **Flutter SDK (Dart ^3.11.5) + Android SDK (API 24+)** for mobile node execution.

#### 1. Install Dependencies
```bash
# Root workspace
npm install

# Backend & Frontend
npm --prefix netshare-backend install
npm --prefix netshare-frontend install

# Python ML Service (optional)
cd ml-service
pip install -r requirements.txt
cd ..

# Flutter Mobile Node App
cd Netshare/netshare_node_app
flutter pub get
cd ../..
```

#### 2. Configure Environment Files
```bash
# Copy templates and fill in local values (never commit .env files)
cp netshare-backend/.env.example netshare-backend/.env
cp netshare-frontend/.env.example netshare-frontend/.env
```
Ensure MongoDB is running as replica set `rs0` (e.g. `mongod --replSet rs0` + `rs.initiate()`), or use the staging compose stack below.

#### 3. Run Locally
```bash
# Run Backend (:8000) + Frontend (:5173) concurrently from project root
npm run dev

# Or start individually:
npm --prefix netshare-backend run dev
npm --prefix netshare-frontend run dev

# Optional: Python ML Ranking Service (:5001)
cd ml-service && python app.py

# Seed an Admin or Test Client (from netshare-backend/)
node scripts/createAdmin.js --email admin@netshare.io --password StrongPass1
node scripts/createTestClient.js

# Run Flutter Node App on connected Android USB device (after `adb reverse tcp:8000 tcp:8000`)
cd Netshare/netshare_node_app
flutter run --dart-define=NETSHARE_ENV=usb
# Or on Android Emulator / Flutter Web:
flutter run --dart-define=NETSHARE_ENV=emulator
flutter run -d chrome --dart-define=NETSHARE_ENV=web
```

#### 4. Run via Docker Compose (Staging / Full Stack)
```bash
# Provision staging env & Mongo replica-set keyfile first
cp .env.staging.example .env.staging
openssl rand -base64 756 > deployment/mongodb.keyfile && chmod 400 deployment/mongodb.keyfile
python scripts/preflight_staging_compose.py

# Start Mongo (rs0), Redis, ML Service, Backend, and Nginx Frontend (:3000)
docker compose -f docker-compose.staging.yml --env-file .env.staging up -d --build
```

#### 5. Run Automated Tests & Linters
```bash
# Backend Vitest suite (requires MongoDB rs0)
npm --prefix netshare-backend test

# Frontend unit tests, lint, and production build
npm --prefix netshare-frontend test
npm --prefix netshare-frontend run lint
npm --prefix netshare-frontend run build

# Python ML service tests
cd ml-service && python -m pytest -v

# Flutter static analysis, Dart tests, and Android Kotlin unit tests
cd Netshare/netshare_node_app
flutter analyze --no-fatal-infos
flutter test
cd android && ./gradlew :app:testDebugUnitTest --no-daemon
```
