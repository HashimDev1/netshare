# NetShare — Chapter 4 Implementation Audit (`NETSHARE_CHAPTER_4_IMPLEMENTATION_AUDIT.md`)

- **Audit Date:** 2026-12-07
- **Repository Root:** `f:\NetshareCode\NetshareCode`
- **Scope:** Complete, code-verified technical implementation reference for **Chapter 4 (Implementation)** of the NetShare Final Year Project (FYP) documentation.
- **Audit Integrity Rules Applied:** All file paths, dependencies, database schemas, REST endpoints, Socket.IO events, WebRTC protocols, formulas, and operational limits below were observed directly in the repository source code. No application code was modified during this audit, and no secrets, API keys, passwords, or tokens are exposed.

---

## 1. Project Structure and Technology Stack

### 1.1 Complete Project Directory Structure

```text
NetshareCode/
├── .env.staging.example                    # Staging environment variable template
├── .github/workflows/ci.yml                # 6-job GitHub Actions CI pipeline
├── AGENTS.md                               # NetShare UI & theme consistency engineering rules
├── FYP_HANDOFF.md                          # Prior technical handoff document
├── README.md                               # Phase 1 repository overview
├── package.json                            # Root workspace script definitions
├── docker-compose.dev.yml                  # Local development Compose (MongoDB 7, Redis 7, Backend)
├── docker-compose.staging.yml              # Staging Compose (MongoDB 7 rs0 + keyfile, Redis 7, ML, Backend, Nginx)
├── docker-compose.yml                      # Production-like single-host Compose (MongoDB 8.2 rs0, Redis 7, ML, Backend, Nginx)
├── run_mobile_usb.bat                      # Windows USB ADB helper script
├── deployment/
│   ├── mongo-init.js                       # Replica set rs0 initiator script
│   └── mongo-start.sh                      # Keyfile permission & mongod replica set entrypoint
├── scripts/
│   ├── netshare-demo-connect.ps1           # ADB reverse + /health/live + /health/ready watcher
│   └── preflight_staging_compose.py        # Static validator for staging compose, env, and Nginx
├── tests/
│   └── distributedSystemTest.js            # Legacy multi-node Socket.IO script (targets localhost:8000 / netshare_db)
├── docs/                                   # Architecture, audit, engineering, operations, requirements, security
├── ml-service/                             # Python Flask + scikit-learn node suitability ranking service
│   ├── Dockerfile
│   ├── README.md
│   ├── app.py                              # Flask REST endpoints (/health, /ready, /predict-score, /rank-nodes)
│   ├── nodeRanking.py                      # Model loader, clamping, inference & analytical fallback
│   ├── train.py                            # Provenance check & offline synthetic benchmark trainer
│   ├── requirements.txt
│   ├── node_ranker.joblib                  # Legacy artifact path
│   ├── models/
│   │   ├── model_card.json                 # Provenance, training split, benchmark metrics, discrepancy notes
│   │   ├── node_ranker_v1.joblib           # Serialized RandomForestRegressor artifact
│   │   └── schema_v1.json                  # Feature bounds & contract v1.0.0
│   └── tests/                              # pytest suite (test_app.py, test_model.py)
├── netshare-agent/                         # RETIRED legacy headless Node.js daemon (agent.js exits with code 1)
│   ├── agent.js
│   └── src/                                # Legacy modules retained for local RC validation harness
├── netshare-backend/                       # Express 5.1 control plane, Socket.IO, WebRTC & BullMQ
│   ├── Dockerfile                          # Node 24 bookworm-slim container
│   ├── .env.example
│   ├── server.js                           # Express app, Mongoose index init, routes, Socket.IO, workers/schedulers
│   ├── vitest.config.js
│   ├── config/
│   │   ├── db.js                           # Mongoose connection manager
│   │   ├── env.js                          # Env validation, buildIceConfig, getSafepayConfig, feature flags
│   │   └── localhostDevHelper.js           # Non-production localhost testing allowance
│   ├── controllers/                        # 16 HTTP controller modules
│   ├── data/                               # Offline MaxMind/DB-IP MMDB (geoip-country.mmdb, geoip-country.meta.json)
│   ├── lib/                                # dataProvenance, logger, mlCircuitBreaker, mongoTransaction, nodeHealth, nodeStateMachine, operationalMetrics, shutdown
│   ├── middleware/                         # authMiddleware, errorMiddleware, otpProtection, productionGuard, requestId, roleMiddleware, securityMiddleware
│   ├── models/                             # 40 Mongoose model definitions
│   ├── routes/                             # 16 Express route modules
│   ├── scripts/                            # createAdmin, createTestClient, rcValidation, updateGeoIpDb, verifyAiIntegrationReadiness, verifyCiTransactions
│   ├── services/                           # 50+ business logic, WebRTC, intelligence, AI, scheduler & payment services
│   │   └── paymentProviders/
│   │       └── safepayProvider.js          # @sfpy/node-core Safepay SDK & HMAC webhook verifier
│   ├── utils/                              # generateSessionToken, generateToken, publicUser, validation
│   ├── workers/
│   │   └── taskWorker.js                   # BullMQ / InMemoryQueue consumer & 45s assignment timeout
│   └── tests/                              # 52 Vitest test files + vitest.setup.js
├── netshare-frontend/                      # Unified React 19 + Vite 8 web SPA (Client, Node, Admin portals)
│   ├── Dockerfile & nginx.conf             # Multi-stage build -> Nginx static host + /api, /health, /socket.io proxy
│   ├── eslint.config.js & vite.config.js
│   ├── public/                             # Static landing & feature assets
│   ├── src/
│   │   ├── api/                            # axiosInstance + adminApi, authApi, intelligenceApi, marketplaceApi, nodeApi, userApi
│   │   ├── components/                     # admin/, client/, common/, marketplace/
│   │   ├── context/                        # AuthContext, CartContext, SocketContext
│   │   ├── hooks/                          # useRegionAvailability.js
│   │   ├── layouts/                        # AdminLayout, AuthLayout, ClientLayout, NodeLayout
│   │   ├── pages/                          # LandingPage, auth/, client/, node/, admin/, common/
│   │   ├── routes/AppRoutes.jsx            # Role-protected React Router v7 routes
│   │   ├── styles/                         # theme.css, clientShared.css
│   │   └── utils/                          # constants, devUrlValidation, helpers, nodeCountry, regionOptions
│   └── tests/                              # Node.js native test runner suites (+ src/pages/client/*.test.js)
└── Netshare/netshare_node_app/             # Flutter + Native Android Kotlin Node Participant Mobile App
    ├── pubspec.yaml & analysis_options.yaml
    ├── lib/
    │   ├── main.dart                       # App bootstrap, theme & foreground bridge init, lifecycle observer
    │   ├── core/                           # backend_config, ice_server_config, api_constants, app_theme, theme_controller, connection_helpers
    │   ├── models/                         # assigned_task, credit_transaction, marketplace_models, node_device, user, wallet
    │   ├── screens/                        # 25 screen files (30 Screen classes) including auth/
    │   ├── services/                       # 20 service files (API, Auth, Socket, WebRTC, VPN, FGS, Egress, STUN, Executors, Wallet/Marketplace)
    │   └── widgets/                        # Reusable UI, navigation, metrics, and evidence widgets
    ├── android/
    │   ├── build.gradle.kts & app/build.gradle.kts
    │   └── app/src/main/
    │       ├── AndroidManifest.xml
    │       └── kotlin/com/example/netshare_node_app/
    │           ├── MainActivity.kt
    │           ├── NetShareNodeApplication.kt
    │           ├── NetShareNodeService.kt
    │           ├── NetShareVpnService.kt
    │           ├── TrafficPolicy.kt
    │           └── BrowserInspectRenderer.kt
    ├── android/app/src/test/kotlin/        # Kotlin JUnit tests (NodeAgentStatePolicyTest, TrafficPolicyTest)
    └── test/                               # 23 Flutter unit/widget test files
```

### 1.2 Technology Stack and Dependency Versions

#### Backend (`netshare-backend/package.json`)
- **Runtime:** Node.js `v24.15.0` (verified on workstation; `node:24-bookworm-slim` in `netshare-backend/Dockerfile`), ESM (`"type": "module"`).
- **Framework & Core Libraries:**
  - `express`: `^5.1.0`
  - `mongoose`: `^8.23.1` (`mongodb`: `^7.2.0`)
  - `socket.io`: `^4.8.3`
  - `node-datachannel`: `^0.33.4` (libjuice-based WebRTC PeerConnection & DataChannel)
  - `bullmq`: `^6.3.4`, `ioredis`: `^6.0.0`
  - `jsonwebtoken`: `^9.0.2`, `bcryptjs`: `^3.0.2`
  - `helmet`: `^8.3.0`, `cors`: `^2.8.5`, `dotenv`: `^17.4.2`
  - `maxmind`: `^5.1.0` (offline GeoIP MMDB reader)
  - `nodemailer`: `^10.0.10` (SMTP OTP delivery)
  - `cheerio`: `^1.2.0` (server-side HTML parsing & extraction)
  - `unpdf`: `^2.2.3` (PDF text & metadata extraction)
  - `pdfkit`: `^0.21.0` (10-section PDF report generation)
  - `@sfpy/node-core`: `^0.3.7` (Safepay payment gateway client)
  - `pino`: `^10.3.1`, `pino-pretty`: `^13.1.3`
  - **Testing (`devDependencies`):** `vitest`: `^5.0.2`, `supertest`: `^7.3.0`

#### Web Portals: Client Web, Node Web & Admin Dashboard (`netshare-frontend/package.json`)
NetShare serves the **Client Portal** (`/client/*`), **Node Participant Web Portal** (`/node/*`), and **Administrator Dashboard** (`/admin/*`) from a single unified React SPA (`netshare-frontend/`):
- `react` / `react-dom`: `^19.2.5`
- `react-router-dom`: `^7.15.0`
- `vite`: `^8.0.10` (`vite v8.3.3` observed during production build), `@vitejs/plugin-react`: `^6.0.1`
- `axios`: `^1.16.0`, `socket.io-client`: `^4.8.3`, `lucide-react`: `^1.14.0`
- `eslint`: `^10.2.1` (`@eslint/js` `^10.0.1`, `eslint-plugin-react-hooks` `^7.1.1`, `eslint-plugin-react-refresh` `^0.5.2`, `globals` `^17.5.0`)
- Reverse proxy in containers: `nginx:alpine` (`netshare-frontend/nginx.conf`).

#### Mobile & Native Android (`Netshare/netshare_node_app/`)
- **Flutter & Dart:** Flutter `3.41.9` (`channel stable`), Dart SDK `^3.11.5` (`3.11.5` verified locally).
- **Dart Packages (`pubspec.yaml`):**
  - `flutter_webrtc`: `^1.6.2+hotfix.3`
  - `socket_io_client`: `^3.0.2`
  - `http`: `^1.6.0`
  - `shared_preferences`: `^2.5.5` (resolves `shared_preferences_android 2.4.23`, enforcing Android `minSdk >= 24`)
  - `intl`: `^0.20.2`, `cupertino_icons`: `^1.0.8`, `flutter_lints`: `^6.0.0`
- **Native Android & Kotlin (`android/app/build.gradle.kts`):**
  - Gradle Kotlin DSL (`8.14`), Java/Kotlin `JavaVersion.VERSION_17` (`jvmTarget = "17"`), Android `applicationId = "com.example.netshare_node_app"`, `minSdk = flutter.minSdkVersion` (24), `targetSdk = flutter.targetSdkVersion` (36).
  - Android Framework APIs: `android.net.VpnService`, `android.app.Service` (`START_STICKY`), `android.net.ConnectivityManager`, `android.os.PowerManager.WakeLock`, `MethodChannel`, `EventChannel`, `SharedPreferences`, `java.net.Socket` / `ServerSocket`.

#### Database, Queue, ML, AI & Payment Stack
- **Database:** MongoDB `8.2` (`C:\Program Files\MongoDB\Server\8.2` locally and `docker-compose.yml`), `mongo:7.0` in `docker-compose.dev.yml`, `docker-compose.staging.yml`, and CI; configured as a replica set (`netshareLocalRs` locally / `rs0` in Compose/CI) to support multi-document ACID transactions.
- **Queue / Cache:** Redis `7-alpine` for BullMQ (`task-queue`), with an automatic `InMemoryQueue` fallback when Redis is absent.
- **Machine Learning (`ml-service/requirements.txt`):** Python `3.12.10` locally (`3.11` in `ml-service/Dockerfile`), `scikit-learn >= 1.3.0`, `numpy >= 1.24.0`, `joblib >= 1.3.0`, `flask >= 3.0.0`, `pytest 9.2.0`.
- **AI Model & Provider Configuration (`netshare-backend/config/env.js`, `services/aiProviderService.js`):**
  - Configurable provider modes: `gemini` (`google_gemini`), `openai_compatible` (`openai`), `openai_responses` (`openai-responses` / `responses`), `none`, plus custom registered adapters.
  - Default models: `gemini-3.5-flash-lite` (Gemini), `gpt-4o-mini` (OpenAI-compatible / Responses), and `netshare-local-evidence-v1` (built-in deterministic offline/fallback engine).
- **Payment Gateway:** Safepay (`@sfpy/node-core ^0.3.7`) supporting `sandbox` (`https://sandbox.api.getsafepay.com`) and `production` (`https://api.getsafepay.com`), alongside manual `bank_transfer`, `easypaisa`, and `jazzcash` top-up/withdrawal verification.
- **Communication Protocols:** HTTPS/REST (JSON & `express.raw`), Server-Sent Events (`text/event-stream` on `/agent/ask/stream`), Socket.IO (`websocket` + HTTP long-polling), WebRTC (`ICE` + `STUN`/`TURN` + `DTLS` + `SCTP` DataChannel `'netshare-control'`), UDP STUN Binding probes (RFC 5389), and raw IPv4/TCP over Android `tun0`.
- **Retired Component (`netshare-agent/`):** Legacy headless Node.js daemon (`agent.js` immediately exits with code `1` directing operators to the Flutter Android client; `src/secureTaskExecutor.js` is retained only for local integration harnesses such as `scripts/rcValidation.mjs`).

---

## 2. Authentication and User Management

### 2.1 Registration, Login, and OTP Verification
Implemented in `netshare-backend/controllers/authController.js`, `netshare-backend/routes/authRoutes.js`, `netshare-backend/services/identityService.js`, `netshare-backend/services/emailService.js`, `netshare-backend/services/smsService.js`, and `netshare-backend/middleware/otpProtection.js`:
- **Registration (`registerUser`):**
  - Rejects `verificationMethod === 'sms'` with HTTP `400` (`SMS registration is currently unavailable`), enforcing email verification (`verificationMethod === 'email'`).
  - Validates `email` via `isValidEmail()` (max 254 chars, regex `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` in `utils/validation.js`), optional `phone` via `normalizePhone()` (E.164 `^\+[1-9]\d{7,14}$`), and `password` via `isStrongPassword()` (8–128 chars, at least 1 lowercase, 1 uppercase, 1 digit).
  - Restricts self-registration `role` strictly to `["node_participant", "platform_client", "both"]`; `admin` self-registration is blocked.
  - **OTP Generation & Storage:** Generates a 6-digit CSPRNG code via `crypto.randomInt(100000, 1000000).toString()` (`generateOTP()`), hashes it with SHA-256 (`hashOtp()`), and stores `signupOtpHash` with a 10-minute expiration (`signupOtpExpires`).
  - **Verification Policy (`resolveVerificationPolicy`):**
    - In `NODE_ENV === 'production'`, fails closed (`503`) if `ALLOW_UNVERIFIED_DEV_REGISTRATION === 'true'` or `DEV_SKIP_OTP_VERIFICATION === 'true'`, or if `SMTP_ENABLED !== 'true'`.
    - In non-production (`development`/`test`), if `isUnverifiedDevRegistrationEnabled(process.env)` is true and bypass is active, `activateDirectAccount()` verifies the user immediately and creates a `Wallet` (seeding `500` non-production credits for `platform_client`/`both` or `0` for `node_participant`).
    - Otherwise sends the OTP via `sendOtpEmail(user.email, otp, 'signup')` (`nodemailer` SMTP when `SMTP_ENABLED === 'true'`). In development (`isDevResponseEnvironment()`), `devOtp` is also returned in the JSON payload.
- **OTP Verification (`verifySignupOtp`) & Brute-Force Protection (`otpProtection.js`):**
  - `checkOtpAttempts` locks accounts for `15 minutes` (`LOCKOUT_DURATION_MS = 15 * 60 * 1000`) after `MAX_OTP_ATTEMPTS = 5` failed attempts, returning HTTP `429` (`OTP_LOCKED`).
  - `checkResendCooldown` enforces `RESEND_COOLDOWN_MS = 60 * 1000` (60s) between OTP resends (`resendSignupOtp`, `forgotPassword`).
  - Compares digests in constant time using `otpHashesEqual()` (`Buffer` length check for 64-hex SHA-256 + `crypto.timingSafeEqual`).
  - On valid signup OTP, executes inside `runTransaction()` to mark `isVerified = true`, clear OTP fields, create the `Wallet` document (`balance: 0` in production, `500` dev client bonus in non-prod), and issue a JWT.
- **Login (`loginUser`) & Password Reset (`forgotPassword`, `verifyResetOtp`, `resetPassword`):**
  - `loginUser` looks up `findIdentity(email)`, compares password via `bcrypt.compare()`, tracks failures per `${ip}:${email}` via `checkLoginLockout`/`recordFailedLoginAttempt` (5 failures / 15 min -> `429`), rejects `status === 'blocked'` (`403`), rejects `isVerified === false` (`403`), and issues a JWT via `generateToken(user)`. Users with `status === 'restricted'` can log in but are restricted to `GET`/`HEAD` requests.
  - `resetPassword` verifies the 6-digit `resetOtpHash`, validates `isStrongPassword`, hashes the new password with `bcryptjs` cost `10`, clears reset OTP fields, atomically increments `authorizationVersion` (`$inc: { authorizationVersion: 1 }`), and calls `disconnectAccountSockets(user._id)`.
- **SMS Adapter (`smsService.js`):** Contains a bounded Twilio Messages API adapter (`AbortSignal.timeout(8000)`, `redirect: 'error'`), currently unused in registration because `registerUser` rejects `verificationMethod === 'sms'`.

### 2.2 Password Hashing, JWT Management, and Revocation
- **Password Hashing:** `bcryptjs` with salt cost factor `10` (`registerUser`, `resetPassword`, `changePassword`).
- **JWT Issuance (`netshare-backend/utils/generateToken.js`):** Signs `{ id, jti: crypto.randomUUID(), authorizationVersion }` using `HS256` (`algorithm: 'HS256'`), `config.jwt.secret`, and `expiresIn: config.jwt.expiresIn` (default `'7d'`).
- **Token Revocation (`netshare-backend/services/tokenRevocationService.js`, `models/RevokedToken.js`):**
  - `logoutUser` verifies the token signature (`ignoreExpiration: true`) and stores its SHA-256 hash (`hashToken(token)`) in `RevokedToken` (`reason: 'logout'`) with a MongoDB TTL index (`expireAfterSeconds: 0` on `expiresAt`) and disconnects matching Socket.IO sockets (`disconnectTokenSockets`).
  - `isTokenRevoked(token)` queries `RevokedToken` and **fails closed** (throws `REVOCATION_STORAGE_UNAVAILABLE` -> HTTP `503`) if MongoDB cannot be queried.

### 2.3 Authentication Middleware, RBAC, Profile, and Role Changes
- **Authentication Middleware (`netshare-backend/middleware/authMiddleware.js` — `protect`):**
  1. Extracts `Authorization: Bearer <token>` (`401 NO_TOKEN`).
  2. Verifies JWT with `HS256`.
  3. Calls `isTokenRevoked(token)` (`401 TOKEN_REVOKED` or `503`).
  4. Loads `User.findById(decoded.id).select('-password')` (`401 USER_NOT_FOUND`).
  5. Rejects `status === 'blocked'` (`403 ACCOUNT_BLOCKED`).
  6. Validates `decoded.authorizationVersion === req.user.authorizationVersion` (missing claim rejected in production as `401 TOKEN_REVOKED`; mismatch rejected as `401`).
  7. Rejects `isVerified === false` (`403`).
  8. Enforces read-only access (`GET`/`HEAD` only) when `status === 'restricted'` (`403`).
- **Role-Based Access Control (`netshare-backend/middleware/roleMiddleware.js` — `allowRoles(...roles)`):**
  - Evaluates `roles.includes(req.user.role)` -> `403`. Supports `node_participant`, `platform_client`, `both`, and `admin` (routes explicitly include `'both'` wherever dual-role access is permitted).
- **Profile, Password, and Role Management (`controllers/userController.js`, `services/accountControlService.js`):**
  - `getProfile` / `updateProfile`: Returns `publicUser(req.user)` (stripping password, OTP hashes, attempt counters, and `__v`). `updateProfile` validates `name` (`<= 120` chars), `phone`, clears `profileImage`, or accepts a PNG/JPEG `photo` validated via `validateProof` magic-bytes check (`<= 2 MB`, stored as base64 data URI).
  - `changePassword`: Verifies `oldPassword` with `bcrypt.compare`, enforces `isStrongPassword`, hashes with cost `10`, increments `authorizationVersion`, and disconnects active sockets.
  - `updateRole` -> `changeAccountRole(userId, role)`: Runs in a MongoDB transaction (`runTransaction`), requires `confirm === true` and valid `password`, allows transitioning among `['node_participant', 'platform_client', 'both']` (forbids `admin` and non-`active` users), rejects with `409` if any active/pending/running `TestingTask`, active/busy/draining/paused `NodeDevice`, or active/paused/draining `ParticipationSession` exists, increments `authorizationVersion`, writes `CHANGE_OWN_ROLE` to `AdminLog`, and disconnects sockets.

---

## 3. Distributed Network and Android Node Implementation

### 3.1 Node Registration, Device Identity, and Participation Lifecycle
- **Registration & API Key (`controllers/nodeController.js`):**
  - `registerNode` (`POST /api/node/register`) creates a `NodeDevice` bound to `req.user._id` with `deviceName`, `deviceId`, `deviceFingerprint`, defaults `bandwidthLimitMB: 2048`, `uploadSpeedCapMbps: 5`, `downloadSpeedCapMbps: 10`, `maxConcurrentTasks: 1`, `reliabilityScore: 100`, `successRate: 100`, `region: 'UNKNOWN'`, and `provenance` determined by `resolveTrustedNodeProvenance()` (`lib/dataProvenance.js`).
  - `getNodeApiKey` / `regenerateNodeApiKey` issue a `nsk_live_` + 24 random bytes hex key on `NodeDevice.apiKey`.
  - `updateNodeSettings` (`PUT /api/node/settings`) performs an atomic update guarded by `currentActiveTasks: 0` (else HTTP `409`) and ignores client-supplied `region` strings (region is authoritative only via GeoIP egress verification).
- **Node State Machine (`netshare-backend/lib/nodeStateMachine.js`):**
  - Seven states (`NODE_STATES`): `inactive`, `active`, `busy`, `paused`, `draining`, `offline`, `unhealthy`.
  - `VALID_TRANSITIONS`: `inactive -> [active]`; `active -> [busy, paused, draining, inactive, offline, unhealthy]`; `busy -> [active, paused, draining, offline, unhealthy]`; `paused -> [active, offline, inactive]`; `draining -> [inactive, offline]`; `offline -> [active, inactive]`; `unhealthy -> [active, offline, inactive]`.
- **Start and Stop Participation:**
  - **Mobile (`node_dashboard_screen.dart` -> `ForegroundNodeService`):** Tapping **Start Participation** shows an explicit disclosure dialog, checks Android notification (`POST_NOTIFICATIONS`) and VPN consent (`VpnService.prepare`), starts `NetShareNodeService`, triggers `EgressProbeService` verification, connects `NodeSocketService`, and calls `POST /api/node/start`.
  - **Backend (`startParticipation` / `stopParticipation`):** `startParticipation` validates active/verified node owner, transitions `NodeDevice` to `active`, and creates an active `ParticipationSession`. `stopParticipation` transitions to `draining` if `currentActiveTasks > 0` (preventing new task claims until active routes settle); otherwise closes the `ParticipationSession`, resets egress verification fields, and sets `inactive`.

### 3.2 Native Android Foreground Service, Background Execution, and Battery Optimization
- **`NetShareNodeService.kt` (`Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt`):**
  - Declared in `AndroidManifest.xml` with `foregroundServiceType="dataSync|specialUse"`, `stopWithTask="false"`, `exported="false"`.
  - Starts with `START_STICKY`, creates notification channel `netshare_node_agent` (`NOTIFICATION_ID = 2027`), acquires a `PowerManager.PARTIAL_WAKE_LOCK` (`6 * 60 * 60 * 1000L` ms = 6 hours), and registers a `ConnectivityManager.NetworkCallback`.
  - Filters out NetShare's own `tun0` VPN when classifying physical network transitions (`wifi`, `cellular`, `ethernet`, `vpn`, `none`) and detects third-party VPNs (`externalVpnActive`).
  - `NodeAgentStatePolicy` detects orphaned OS restarts when user participation is not desired and identifies OEMs requiring manual background guidance (`Oppo`, `OnePlus`, `Realme`, `Xiaomi`, `Redmi`, `Poco`, `Vivo`, `iQOO`, `Huawei`, `Honor`, `Samsung`).
- **Battery Optimization Handling (`MainActivity.kt`, `battery_optimization_screen.dart`):**
  - `readBatteryOptimizationStatus` queries `PowerManager.isIgnoringBatteryOptimizations` and `ActivityManager.isBackgroundRestricted`. `BatteryOptimizationScreen` provides OEM-specific instructions (e.g., OPPO/ColorOS auto-launch and background freeze settings) and intent launchers to Android battery settings / App Info.
- **Permissions (`AndroidManifest.xml`):**
  - `INTERNET`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS`, plus `android.permission.BIND_VPN_SERVICE` on `NetShareVpnService` (`foregroundServiceType="specialUse"`, `exported="false"`). `usesCleartextTraffic="false"` in the main manifest (enabled only in `src/debug/AndroidManifest.xml` for local USB/emulator testing).

### 3.3 Android `VpnService`, TUN Implementation, and Traffic Policy
- **`NetShareVpnService.kt` (`.../NetShareVpnService.kt`):**
  - **Narrow Scope (No Global Tunneling):** Establishes a local TUN interface with `DEFAULT_VIRTUAL_IP = "10.254.1.2"` (`/32`), `DEFAULT_SUBNET_ROUTE = "10.254.1.0/24"`, `MTU = 1500`. **Never** installs `0.0.0.0/0`.
  - Calls `builder.addAllowedApplication(packageName)` and adds `/32` routes exclusively for the task's DNS-resolved public IPv4 addresses (`authorizedIps`).
  - `onStartCommand(ACTION_START)` promotes its `specialUse` foreground notification **before** parsing intents or touching VPN/storage state (fixing historical `ForegroundServiceDidNotStartInTimeException` on Android 15).
  - Validates `routeSessionId`, `routeHost`, `routeMethod in {"GET", "HEAD"}`, `routePort in {80, 443, 8080, 8443}`, and blocks non-public IPv4 addresses via `parsePublicIpv4()` (`0.0.0.0/8`, `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `>=224.0.0.0`).
  - Captures the physical non-VPN `activeNetwork` before `builder.establish()` and calls `setUnderlyingNetworks(arrayOf(physicalNetwork))`.
  - **User-Space IPv4 TCP Relay (`startTunForwarder` / `handleTunPacket` / `TcpTunnel`):** Inspects raw IPv4 TCP (`proto == 6`) packets from the TUN file descriptor; forwards only packets matching `destinationIp in allowedTargetIps && destinationPort == authorizedPort` (responding with `TCP_RST | TCP_ACK` to any unauthorized destination/port). Opens an upstream `Socket()`, attempts `protect(socket)` and falls back to `upstreamNetwork.bindSocket(socket)` if `protect()` returns false (verified necessary on OPPO Android 15). Tracks `bytesIn`, `bytesOut`, `packetsIn`, `packetsOut`, and 1-second windowed `uploadMbps`/`downloadMbps`.
- **`TrafficPolicy.kt` (`.../TrafficPolicy.kt`):**
  - Enforces server-issued `traffic_policy` (`nodeId`, UTC day `utcDay`, `dailyLimitBytes`, `settledUsedBytes`, `uploadMbps`, `downloadMbps`, expiring at `utcDay + 86400000L` ms).
  - Persists quota consumption in `SharedPreferences("traffic-policy")` in **64 KiB (`65536` byte)** forward reservations **before** forwarding bytes, failing closed on quota exhaustion, expiry, or storage error.
  - Enforces directional speed caps via nanosecond pacing (`durationNs = ceil(bytes * 8000.0 / capMbps)`).

### 3.4 Heartbeat, Socket.IO Connectivity, GeoIP, Egress Verification, and Health
- **Socket.IO Connectivity & Reconnection:**
  - Backend (`services/socketService.js`): `pingInterval: 10000`, `pingTimeout: 5000`. Authenticates via `apiKey` or `JWT` (requiring an active `ParticipationSession` in production). `startHeartbeatEvictionMonitor()` runs every `10000 ms` and evicts nodes whose `lastHeartbeatAt` exceeds `35000 ms`, resetting status to `inactive` and clearing egress verification.
  - Flutter (`services/socket_service.dart`, `services/backend_connectivity_service.dart`): `BackendConnectivityService` probes `/health/live` and `/health/ready` (4s timeout, 3 retries, exponential backoff). `NodeSocketService` connects via `['websocket', 'polling']` (8s timeout, unlimited reconnect attempts with `1000–15000 ms` backoff + 12s recovery timer) and sends `heartbeat` every `10 seconds`, attaching `StunDiagnostics.recent` (4 UDP STUN probes, 400ms timeout, 60s cache) and live TUN metrics when connected.
- **Regional IP Detection & Verified Public Egress (`services/geoIpService.js`, `services/egress_probe_service.dart`):**
  - Uses offline MaxMind/DB-IP MMDB (`netshare-backend/data/geoip-country.mmdb`) via `maxmind` (`resolveIpLocation`, reading `record.country.iso_code`).
  - `extractClientIp` honors `X-Forwarded-For` right-to-left **only** when `TRUST_PROXY=true` and the direct TCP peer IP is in `TRUSTED_PROXY_IPS`.
  - `isPrivateOrLocalIp` rejects RFC1918, loopback, link-local, CGNAT (`100.64.0.0/10`), and IPv6 ULA/link-local peers (`local_loopback`), preventing USB `adb reverse` (`127.0.0.1`) from ever falsifying `egressVerified = true`.
  - `EgressProbeService` runs every `3 minutes` (and on startup, reconnect, network change, and app resume). Calling `POST /api/nodes/verify-egress` verifies the HTTP peer IP against MMDB (`egressDetectionMethod: 'backend_http_egress'`, `geoConfidence: 'high'`, TTL `egressCountryMaxAgeMs = 900000 ms` / 15 min). On any network transition (`node:network_changed` or `POST /api/node/network-state`), backend unconditionally clears `egressVerified` and country fields until re-verified.
- **Node Health Score (`lib/nodeHealth.js`, `HEALTH_CONFIG` v1):**
  $$\text{healthScore} = 0.45 \cdot H_{\text{hb}} + 0.15 \cdot R_{\text{succ}} + 0.05 \cdot (1 - R_{\text{fail}}) + 0.15 \cdot L_{\text{norm}} + 0.10 \cdot B_{\text{rem}} + 0.10 \cdot (1 - S_{\text{task}})$$
  where $H_{\text{hb}} \in \{1.0 (<15\text{s}), 0.7 (<30\text{s}), 0.3 (<60\text{s}), 0.0\}$, $R_{\text{succ}}$ is the success ratio across the last 10 `TaskResult` records (`1.0` if none), $L_{\text{norm}} \in \{1.0 (<100\text{ms}), 0.7 (<300\text{ms}), 0.3 (<1000\text{ms}), 0.0\}$ (`0.5` if null), $B_{\text{rem}} = \text{clamp}((\text{limit} - \text{used})/\text{limit}, 0, 1)$, and $S_{\text{task}} = \min(1, \text{activeTasks}/\text{maxTasks})$. Thresholds: `HEALTHY >= 0.6`, `UNHEALTHY < 0.4`, `RECOVERY >= 0.5` for `3` consecutive checks.

### 3.5 End-to-End Task Travel: Backend to Physical Android Device and Back
1. **Submission & Queueing:** Client calls `POST /api/tasks` -> `validateTaskSubmission` + `validateTarget` -> `estimateTaskPrice` -> atomic MongoDB transaction creates `TestingTask` (`pending`) and debits `Wallet` -> `enqueueTask` pushes to BullMQ/Redis (or `InMemoryQueue`).
2. **Claiming:** `taskWorker.processTaskJob` runs `rankEligibleNodes` and calls `claimTaskOnNode` (atomic MongoDB transaction moving task `pending -> assigned` and incrementing `NodeDevice.currentActiveTasks`), starts a 45s unstarted timeout timer.
3. **WebRTC Negotiation:** `secureTaskRoutingService.startAndroidSecureRouting` creates a `RoutingSession` (`created -> negotiating`) with a hashed 5-minute `authToken`, instantiates a `node-datachannel` `PeerConnection` + DataChannel `'netshare-control'`, and emits `secure_route:offer` via Socket.IO to room `node_<nodeId>`.
4. **Android Setup & Execution:** `NodeSocketService` passes the offer to `AndroidWebRtcService`. Once the DataChannel opens (`active`), the backend transitions the task to `running` and sends the v1 `task_request` envelope (never over Socket.IO). The Flutter app acquires the singleton `RoutingLease`, verifies `taskId` has not been executed (`_executedTaskIds`), stops any prior tunnel, resolves public IPv4 `/32` routes, starts `NetShareVpnService` with `trafficPolicy` and `authorizedIps`, waits for `tun0` readiness, and pins the Dart `HttpClient` / `SecureSocket` to the authorized IPv4 so traffic traverses `tun0` -> `NetShareVpnService` (`TrafficPolicy` check + `protect(socket)` / `upstreamNetwork.bindSocket`) -> public target.
5. **Result Return & Settlement:** The Android executor measures TUN packet/byte deltas (`packetsInDelta > 0`, `bytesInDelta > 0`), packages `task_result` (chunked at 12 KiB chars if needed) over the WebRTC DataChannel, and receives an `ack`. `taskSettlementService.settleTaskResult` atomically writes `TaskResult`, updates `TestingTask` (`settled`), `NodeDevice`, `ParticipationSession`, `BandwidthUsage`, and credits the node participant's `Wallet`.

---

## 4. WebRTC and Secure Communication

### 4.1 Control Plane vs. Data Plane Separation
| Plane | Transport & Modules | Traffic Carried | Strict Enforcement |
| :--- | :--- | :--- | :--- |
| **Control Plane** | HTTPS REST + Socket.IO (`socketService.js`, `webrtcSignalingService.js`, `routingSessionService.js`) | Auth, heartbeats, telemetry, `RoutingSession` tokens, SDP offer/answer, ICE candidates, settlement notifications | `sendTaskToNode()` throws `LEGACY_SOCKET_TASK_TRANSPORT_DISABLED`; task URLs, headers, and response bodies **never** traverse Socket.IO |
| **Data Plane** | WebRTC `DTLS` + `SCTP` reliable ordered DataChannel `'netshare-control'` (`webrtcPeerService.js`, `android_webrtc_service.dart`) + Android `tun0` (`NetShareVpnService.kt`) | Versioned `task_request` envelopes, `task_result` payloads, `ack`, `ping`/`pong`, `chunk`, `close`; HTTP/TLS bytes via `/32` TUN | Authenticated `RoutingSession` binding (`taskId`, `nodeId`, `clientId`), single-use `RoutingLease`, `TrafficPolicy` quota/speed enforcement |

### 4.2 Signaling, ICE/STUN/TURN, DataChannel Protocol, and Error Recovery
- **Peer Connections:** Backend uses `node-datachannel` (`webrtcPeerService.js`); mobile uses `flutter_webrtc` (`android_webrtc_service.dart`) with Unified Plan SDP and reliable ordered DataChannel (`ordered: true`, label `'netshare-control'`).
- **Signaling & Authorization (`routingSessionService.js`, `secureTaskRoutingService.js`):**
  - `RoutingSession` generates a 32-byte random `authToken` (`TOKEN_TTL_MS = 300000` / 5 min), persists only its SHA-256 `authTokenHash` (`select: false`), verifies inbound answers/ICE candidates with `crypto.timingSafeEqual`, and rotates tokens across transitions (`created -> negotiating -> active -> completed/failed/expired`). `MAX_ACTIVE_DURATION_MS = 1800000` (30 min), `maxRecoveryAttempts = 3`.
  - Socket.IO signaling events: `secure_route:offer`, `secure_route:answer`, `secure_route:ice_candidate`, `secure_route:settled`, `secure_route:error`, plus relay events `webrtc:offer`, `webrtc:answer`, `webrtc:ice_candidate`, `webrtc:ice_restart`, `webrtc:dc_message`, `webrtc:token_refresh`, `webrtc:close`, `webrtc:closed`, `webrtc:error`.
  - Pending remote ICE candidates are buffered per session up to `MAX_PENDING_ICE_CANDIDATES = 64` (max `2048` chars each).
- **STUN/TURN Configuration (`config/env.js` `buildIceConfig`, `ice_server_config.dart`):**
  - `WEBRTC_STUN_URLS` parses `stun:`/`stuns:` URIs (falling back to `stun:stun.l.google.com:19302` in non-production only).
  - `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, and `WEBRTC_TURN_CREDENTIAL` must all be supplied together. Note: `node-datachannel` (`libjuice`) supports `TurnUdp` (`turn:...?transport=udp`), whereas `turn:?transport=tcp` and `turns:` URIs are forwarded to Android `flutter_webrtc` clients only (`backendTcpTlsSupported: false`).
- **DataChannel v1 Envelope, Validation & Chunking:**
  - Envelope: `{ v: 1, sessionId, type, msgId, payload, sentAt }`. Message types: `task_request`, `task_result`, `ack`, `ping`, `pong`, `chunk`, `close`.
  - Replay protection: `seenMessages` set capped at `500` `msgId` entries on backend (`webrtcPeerService.js`) plus `_executedTaskIds` / `_processedMsgIds` on Flutter.
  - **Payload Chunking & Size Limits:** Both backend (`webrtcPeerService.js`) and Flutter (`android_webrtc_service.dart`) split payloads exceeding `WEBRTC_CHUNK_SIZE_CHARS = 12288` (`12 KiB` chars) into `{ groupId, index, total, data }` `chunk` frames, capped at `MAX_WEBRTC_CHUNKS = 256`, `MAX_WEBRTC_ASSEMBLED_CHARS = 2097152` (`2 MiB`), and `MAX_CONCURRENT_CHUNK_GROUPS = 8`.
- **Timeouts, Termination & Error Recovery:**
  - Timeouts (`config.webrtc`): `iceConnectionTimeoutMs = 10000`, `dcOpenTimeoutMs = 10000`, `idleTimeoutMs = 300000`.
  - If the DataChannel does not open within `45000 ms`, `taskWorker.js` invokes `releaseUnstartedAssignment()` and `abortAndroidSecureRouting(..., 'datachannel_open_timeout')`, returning the `pending` task to the queue.
  - `taskRecoveryService.js` runs every `15000 ms` (`recoverPersistedTasks`), failing orphaned/expired `assigned` or `running` tasks and triggering `refundFailedTaskCredits`. `routingSessionService` runs stale session cleanup every `60000 ms`.

---

## 5. Machine Learning and Node Allocation

### 5.1 ML Model Type, Dataset, Features, and Metrics (`ml-service/`)
Audited directly from `ml-service/train.py`, `ml-service/nodeRanking.py`, `ml-service/app.py`, `ml-service/models/schema_v1.json`, and `ml-service/models/model_card.json`:
- **Model Type & Hyperparameters:** `sklearn.ensemble.RandomForestRegressor(n_estimators=100, max_depth=8, min_samples_split=4, min_samples_leaf=2, random_state=42)` serialized to `ml-service/models/node_ranker_v1.joblib`.
- **MongoDB Provenance Audit (Recorded 2026-11-23 in `model_card.json`):** Inspected `19` `taskresults` across `5` unique nodes: `0` `physical_device` samples across `0` physical nodes, `0` fixture samples, `19` unclassified samples (`is_sufficient: false`, threshold `>= 100` physical samples). **Operational status:** `VALIDATED_EXPERIMENTAL`, `production_ready: false`, `runtime_fallback_active: true`.
- **Dataset Source, Size, and Split:** Generated synthetic benchmark distribution (`synthetic_benchmark_distribution`, `5,000` samples, `seed=42`) across 4 parametric network profiles: `fiber` (`0.30`), `cable` (`0.35`), `mobile` (`0.25`), `congested` (`0.10`), split **70% / 15% / 15%**: `3,500` train / `750` validation / `750` test.
- **Input Features & Preprocessing (`schema_v1.json` v1.0.0):**
  1. `latency` (float, `[0.0, 2000.0]` ms, default `250.0`)
  2. `bandwidth` (float, `[0.0, 100000.0]` MB remaining quota, default `100.0`)
  3. `reliability` (float, `[0.0, 100.0]` %, default `100.0`)
  4. `successRate` (float, `[0.0, 100.0]` %, default `100.0`)
  Non-finite values are rejected (`HTTP 400`); out-of-range numeric values are clamped to schema bounds.
- **Observed Test-Set Metrics (`N = 750`, from `ml-service/models/model_card.json`):**

| Evaluation Target | Model | MAE | RMSE | $R^2$ | Spearman $\rho$ | Kendall $\tau$ | Top-1 Agreement | Inference Latency (ms/node) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Target A:** Non-linear Synthetic Utility (`(lat/500)^0.85`, `log1p(bw)`) | Analytical Baseline | 0.0375 | 0.0493 | 0.8082 | 0.9238 | 0.7651 | 0.7267 | 0.00013 |
| Target A | Linear Regression | 0.0179 | 0.0230 | 0.9584 | 0.9441 | 0.8012 | 0.7667 | 0.00091 |
| Target A | **Random Forest Regressor** | **0.0169** | **0.0214** | **0.9639** | **0.9456** | **0.8035** | **0.8067** | **0.07813** |
| **Target B:** Production Analytical Ground Truth | Analytical Baseline | 0.0000 | 0.0000 | 1.0000 | — | 1.0000 | 1.0000 | — |
| Target B | Linear Regression | 0.0279 | 0.0324 | 0.9509 | — | 0.8442 | 0.7267 | — |
| Target B | Random Forest Regressor | 0.0056 | 0.0081 | 0.9969 | — | 0.9561 | 0.9333 | — |

*(Note: `model_card.json` explicitly documents that Target A uses synthetic mathematical utility labels rather than empirical physical task outcomes, and both train and test splits come from the same synthetic distribution.)*

### 5.2 Backend Integration, Circuit Breaker, Ranking Algorithm, and Fallback
- **Circuit Breaker (`lib/mlCircuitBreaker.js`) & Shadow Evaluation (`models/MlShadowEvaluation.js`):**
  - `ENABLE_ML_ALLOCATION` defaults to `'false'`; `ENABLE_ML_SHADOW_EVALUATION` defaults to `'false'`.
  - When ML allocation is enabled, `taskAllocationService.requestMlRanking()` posts candidate features to `POST {ML_SERVICE_URL}/rank-nodes` (`750 ms` timeout, bounded `100–5000 ms`, max 500 nodes) guarded by `MlCircuitBreaker` (`failureThreshold = 3`, `cooldownPeriodMs = 15000` ms, states `CLOSED -> OPEN -> HALF_OPEN`).
  - `validateMlResponse()` verifies exact node count, unique matching IDs, and finite scores in `[0, 1]`. On any failure, timeout, or open circuit, ranking falls back transparently to the JS analytical engine. In shadow mode, `MlShadowEvaluation` records side-by-side analytical vs ML selections (30-day TTL).
- **Eligibility & Deterministic JS Ranking (`services/taskAllocationService.js`, `services/allocationClaimService.js`):**
  - **Eligibility Gate (`isAllocationEligible`):** Requires `status === 'active'`, `matchesCountry(node, targetRegion)`, remaining daily bandwidth (`usedBandwidthMB < bandwidthLimitMB`), free slot (`currentActiveTasks < maxConcurrentTasks`), `healthScore >= 0.6`, `lastSeenAt` within `60000 ms`, active Socket.IO connection, and fresh server-verified egress (`egressVerified === true`, `egressExpiresAt > now`, `isCountryVerificationFresh`, no `externalVpnDetected`).
  - **Analytical Node Scoring Formula (`calculateNodeScore`):**
    $$S_{\text{node}} = \left(0.40 \cdot R_{\text{weighted}} + 0.25 \cdot L_{\text{inv}} + 0.20 \cdot B_{\text{avail}} + 0.15 \cdot M_{\text{region}}\right) \cdot C_{\text{conn}}$$
    where:
    - $R_{\text{weighted}} = \text{clamp}\big((0.60 \cdot \frac{\text{reliabilityScore}}{100} + 0.40 \cdot \frac{\text{successRate}}{100}) \cdot f_{\text{hb}}, 0, 1\big)$, with $f_{\text{hb}} = 1.0\;(\le 20\text{s})$, $0.85\;(20\text{–}40\text{s})$, $0.5\;(>40\text{s})$.
    - $L_{\text{inv}} = \max(0, 1 - \text{clamp}(\text{liveLatency} / 500, 0, 1))$.
    - $B_{\text{avail}} = \min(1, (\text{bandwidthLimitMB} - \text{usedBandwidthMB}) / \text{bandwidthLimitMB})$.
    - $M_{\text{region}} = 1.0$ (country match), $0.7$ (`global`), $0.6$ (no targetRegion), $0.2$ (mismatch).
    - $C_{\text{conn}} = 1.0$ (Socket.IO connected) else $0.8$.

### 5.3 Dynamic Pricing (`services/pricingService.js`) and Anomaly Detection (`services/anomalyService.js`)
- **Dynamic Pricing Formula (`PRICING_VERSION = "rule-v1"`):**
  $$\text{totalCredits} = \max\left(1,\; \left\lceil 8 \times \text{executionLimit} \times M_{\text{avail}} \times M_{\text{demand}} \times M_{\text{quality}} \times M_{\text{region}} \right\rceil\right)$$
  - $M_{\text{avail}}$: `0` nodes $\rightarrow 1.5$, `1` $\rightarrow 1.35$, `2–3` $\rightarrow 1.2$, `4–7` $\rightarrow 1.05$, `>7` $\rightarrow 0.95$.
  - $M_{\text{demand}} = 1 + \text{clamp}(\text{demandRatio} \times 0.25, 0, 0.5)$, where $\text{demandRatio} = \text{activeDemand}/\text{availableSlots}$ (or $\text{activeDemand}+1$ if `0` slots).
  - $M_{\text{quality}} = 0.9 + 0.1 \cdot (\text{avgReliability}/100) + 0.1 \cdot (1 - \text{clamp}(\text{avgLatencyMs}/1000, 0, 1))$.
  - $M_{\text{region}}$: `pakistan: 1.0`, `india: 0.98`, `uae: 1.15`, `usa: 1.2`, `uk: 1.18`, default `1.1`.
- **Rule-Based Anomaly Detection (`anomalyService.js`, detector `rules-v1`):** Runs every `60000 ms` via `monitoringService.js` (`dedupKey` 1 alert per rule/entity/UTC-day):
  - `repeated_task_failures` (`high`): $\ge 3$ failed `TestingTask` per node in 60 min.
  - `abnormal_node` (`high`): `usedBandwidthMB > bandwidthLimitMB`, `currentActiveTasks > maxConcurrentTasks`, or `status === 'unhealthy'`.
  - `task_burst` (`warning`): $\ge 20$ tasks per client in 10 min.
  - `topup_rejections` / `withdrawal_rejections` (`high`): $\ge 3$ rejected requests per user in 24 h.
  - `topup_burst` / `withdrawal_burst` (`warning`): $\ge 10$ requests per user in 10 min.

---

## 6. Public Data Intelligence

- **Service Modes & Inputs:**
  1. Standalone **`PUBLIC_DATA_FETCH`** (`POST /api/tasks`, gated by `PUBLIC_DATA_FETCH_ENABLED=true`, `executionLimit = 1`, HTTPS port `443`, `GET`-only, no credentials/fragments/IP literals).
  2. Research project **`PUBLIC_DATA_FETCH`** & **`INTELLIGENCE_DOCUMENT_FETCH`** (`services/intelligenceCollectionService.js` `pickCollectionServiceType`: selects `INTELLIGENCE_DOCUMENT_FETCH` for `http://`, `.pdf`/`.csv`/`.md`, or `maxPageBytes > 1 MiB` up to `4 MiB`).
- **Execution & Response-Size Handling:**
  - Android `PublicDataFetchExecutor` (`public_data_fetch_executor.dart`) pins TCP sockets to TUN-installed `/32` IPv4 routes, permits max `3` same-origin HTTPS redirects, accepts `application/json`, `text/html`, and `text/plain` (UTF-8), bounds response & decompression (`gzip`/`deflate`) to **1 MiB (`1,048,576` bytes)**, and verifies all 4 TUN deltas $> 0$.
  - Android `IntelligenceDocumentFetchExecutor` (`intelligence_document_fetch_executor.dart`) supports HTTP `80` and HTTPS `443` up to **4 MiB (`4,194,304` bytes)** (`application/pdf`, `text/csv`, `text/markdown`, `text/html`, `application/json`, `text/plain`), validates `%PDF-` magic bytes, and uploads PDFs or $>1$ MiB text payloads via `POST /api/tasks/:id/document-artifacts/upload-grant` and `PUT /api/tasks/:id/document-artifacts/:artifactId` (`DocumentArtifact`).
- **Extraction & Parsing (`services/intelligenceExtractionService.js`):**
  - **HTML (`extractHtmlDocument` using `cheerio`):** Extracts `og:title`/`twitter:title`/`<title>`, `description`, `author`, `publishedAt`, `siteName`, `language`; extracts JSON-LD (`application/ld+json`, `<= 150,000` chars) and product cards (`<= 60`); strips chrome/scripts (`script, style, iframe, nav, footer, aside`); identifies `<main>` / `<article>` / `[role="main"]`; extracts structured `headings` (`h1`–`h4`), `paragraphs` (max `400`), semantic `blocks` (`p`, `ul`, `ol`, `blockquote`, `pre`), `tables` (max `25` tables, `100` rows each), and `images` (max `60`); detects anti-bot/CAPTCHA challenges (`extractionStatus = 'blocked'`) and empty React/Next SPA shells (`extractionStatus = 'limited'`).
  - **Link Discovery & Linked-Page Collection (`extractLinksFromHtmlCheerio`, `intelligenceUrlService.js`):** Extracts up to `250` deduplicated links (`a[href]`, `link[rel=alternate|canonical]`), filters `excludedPatterns`, categorizes into `LINK_CATEGORIES` (`internal`, `external`, `pdf`, `document`, `product`, `article`, `docs`, `download`), persists `CrawlFrontierItem`s (up to `400` per project, `crawlDepth` `0–3`), enforces `robots.txt` (`parseRobotsTxt`, treating HTTP 4xx except 429 as allow-all per RFC 9309), and dispatches selected/automatic items via `queueAndDispatchFrontierItems` (with 24h `CACHE_REUSE` when enabled).
  - **PDF & CSV Extraction:** PDF buffers verified for `%PDF-` magic header are parsed with `unpdf` (`extractText`, `getMeta`); CSV payloads are parsed with RFC-style quote-aware `parseCsvText()` (up to `200` preview rows).
- **Result Schema, Evidence, AI Insights & Exports:**
  - Persisted on `TaskResult.publicFetch` / `TaskResult.intelligenceFetch` (`models/TaskResult.js`) and `CollectedDocument` (`models/CollectedDocument.js`).
  - `GET /api/intelligence/public-fetch/library` (`serviceInsightService.getClientPublicFetchLibrary`) aggregates client-owned `PUBLIC_DATA_FETCH` tasks and `CollectedDocument`s.
  - `PublicFetchViewer.jsx`, `JsonStructuredViewer.jsx`, and `ServiceAiInsightCard.jsx` render structured evidence, AI insights (`POST /api/intelligence/service-insights`), and exports (`.html.txt`/`.json`/`.md` in viewer; `pdf`, `html`, `markdown`, `json`, `csv`, `txt` in Research Projects via `intelligenceExportService.js`).

---

## 7. Regional Uptime Monitoring

Implemented in `models/RegionalUptimeMonitor.js`, `models/RegionalUptimeRun.js`, `services/regionalUptimeMonitorService.js`, `services/regionalUptimeScheduler.js`, and `controllers/regionalUptimeMonitorController.js`:
- **Creation & Limits (`UPTIME_MONITOR_LIMITS`):** Gated by `REGIONAL_UPTIME_MONITOR_ENABLED=true`. Accepts `targetUrl` (HTTPS port 443), `targetRegion`, `expectedStatusCode` (`100–599`), `intervalMinutes` (`5–1440`), `maxRuns` (`1–500`), `creditBudget` (`1–50000`), and required `Idempotency-Key` (`8–100` chars, bound to SHA-256 `requestHash`). Transactionally reserves `creditBudget` from `Wallet` via `deductCredits` (`regional-uptime-reserve:<monitorId>`).
- **Scheduling & Regional Execution:** `regionalUptimeScheduler.js` polls every `15000 ms` (batch `25`), calls `scheduleNextRegionalUptimeRun` (atomically reserving `perRunCredits` into `inFlightCredits`, `inFlightRuns = 1`), creates an ordinary `performance_testing` `TestingTask` (`executionLimit: 1`), and enqueues it onto the WebRTC/Android pipeline.
- **Availability, Latency & Failure Handling:**
  - `availabilitySuccess = hasHttpResponse && statusCode === run.expectedStatusCode` (where `hasHttpResponse` requires integer `100 <= statusCode <= 599`).
  - **Availability Formula (`serviceInsightService.js`, `intelligenceAgentService.js`):** Measured denominator counts `RegionalUptimeRun`s with `status in ['completed', 'failed']` (cancelled-before-dispatch excluded):
    $$\text{uptimePercent} = \frac{\text{count}(\text{availabilitySuccess} = \text{true})}{\text{count}(\text{status} \in \{\text{completed}, \text{failed}\})} \times 100$$
  - Latency percentiles (`p50`, `p95`) use nearest-rank `percentile()` (`resultEvidenceService.js`) across measured `responseLatencyMs` values.
  - Transport failures (no valid HTTP `100–599` response) mark the run `failed`, return `costCredits` to `monitor.availableCredits` (or refund `Wallet` if terminal), and trigger `monitor_outage` notifications (and `monitor_recovery` when the subsequent sequence succeeds).
- **Lifecycle, Refunds & AI:** Supports `active`, `paused`, `completed`, `budget_exhausted`, and `cancelled` (unused `availableCredits` refunded atomically via `refundCredits`). `UptimeMonitorDetails.jsx` displays the colored Downtime & Availability Timeline and `ServiceAiInsightCard` (`REGIONAL_UPTIME_MONITOR`).

---

## 8. Content Change Monitoring

Implemented in `models/ContentChangeMonitor.js`, `models/ContentChangeRun.js`, `services/contentChangeMonitorService.js`, `services/contentChangeMonitorScheduler.js`, `services/serviceInsightService.js`, and `netshare-frontend/src/pages/client/monitorExport.js`:
- **Gating & Scheduling:** Requires both `CONTENT_CHANGE_MONITOR_ENABLED=true` and `PUBLIC_DATA_FETCH_ENABLED=true` (`isContentChangeMonitorExecutable()`). `contentChangeMonitorScheduler.js` polls every `15000 ms`. Dispatches `PUBLIC_DATA_FETCH` tasks (`maxResponseBytes = 1 MiB`).
- **Hashing & Baseline Normalization:**
  - **Exact UTF-8 Hashing (`hashContent`):** Computes `crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')` directly over the raw response string without stripping whitespace or HTML tags, so even a single-byte change is detected.
  - Stores truncated `baselineContentPreview` and `lastContentPreview` (`<= 2048` chars) on `ContentChangeMonitor` and `contentPreview` (`<= 2048` chars) on `ContentChangeRun`.
- **Change-Detection Algorithm (`settleContentChangeRun`):**
  ```text
  if (!publicFetch || httpStatus < 200 || httpStatus >= 300 || typeof content !== 'string'):
      mark run 'failed'; leave baselineContentHash and changeStatus untouched; return reserved credits
  hash = SHA256_UTF8(content)
  if (monitor.baselineContentHash == null):
      run.status = 'first_observation'
      monitor.baselineContentHash = hash; monitor.baselineContentPreview = content[0..2048]
      monitor.lastContentHash = hash; monitor.changeStatus = 'no_change'
  else:
      previousHash = monitor.lastContentHash || monitor.baselineContentHash
      if (hash == previousHash):
          run.status = 'no_change'
      else:
          run.status = 'changed'; monitor.totalChanges += 1
      monitor.lastContentHash = hash; monitor.lastContentPreview = content[0..2048]
      monitor.changeStatus = (hash == monitor.baselineContentHash) ? 'no_change' : 'changed'
  ```
- **Before-and-After Comparison, Alerts & AI:**
  - Backend `buildLineChangeSummary()` (`serviceInsightService.js`) diffs non-empty lines between `baselineContentPreview` and `lastContentPreview` via a multiset frequency bag, capping output at 40 added/removed lines and flagging up to 12 `importantChanges` matching price/discount/stock/policy keywords. Frontend `buildSideBySideDiff()` (`monitorExport.js`, tested up to 400 lines) renders red/green aligned diffs in `ContentChangeMonitorDetails.jsx`.
  - Emits `monitor_change` (`Content Change Detected`) or `monitor_error` notifications via `taskSettlementService.js` and renders `ServiceAiInsightCard` (`CONTENT_CHANGE_MONITOR`).

---

## 9. E-commerce Intelligence

Implemented in `models/EcommerceMonitor.js`, `models/EcommerceObservation.js`, `services/ecommerceMonitorService.js`, `services/ecommerceMonitorScheduler.js`, `controllers/ecommerceMonitorController.js`, and `EcommerceMonitors.jsx` / `EcommerceMonitorDetails.jsx`:
- **Monitor Creation & Limits:** Requires `ECOMMERCE_MONITOR_ENABLED=true` and `PUBLIC_DATA_FETCH_ENABLED=true`. Capped at `maxActivePerClient = 25`, `maxRuns = 500`, `intervalMinutes = 5..1440`, `maxBudgetCredits = 50000`, `maxPathDepth = 16`, `maxResponseBytes = 1 MiB`.
- **Supported Extraction Methods (`validateEcommerceFieldPath`, `parseObservation`):**
  1. **JSON API Endpoints:** Dotted/bracket paths (e.g., `items[0].price`), parsed via custom lexical parser `parseJsonExactNumbers()` that preserves raw numeric strings to avoid IEEE-754 float rounding before `BigInt` minor-unit conversion; extracts metadata (`title`, `image`, `description`, `originalPrice`, `promotionText`).
  2. **HTML Pages (`auto`, `meta:<key>`, `css:<selector>`):**
     - `auto`: Inspects JSON-LD `<script type="application/ld+json">` `Product`/`offers`, then OpenGraph/meta tags (`product:price:amount`, `og:price:amount`, `product:availability`, `og:availability`), then `[itemprop=price]` / `[itemprop=availability]`.
     - `meta:<key>`: Reads `<meta property|name|itemprop="...">`.
     - `css:<selector>`: Uses `cheerio` (`$(selector).first()`) with lightweight regex fallback; `normalizeHtmlPriceToken` handles European decimal commas (`19,99 €`, `1.299,99`).
- **Currency, Minor Units, Stock, Discounts & Basis Points:**
  - `fractionDigitsFor(currency)` validates ISO 4217 3-letter codes (`PKR` overridden to `2` minor digits). `priceToMinorUnits()` computes exact `BigInt` integer minor units (`whole * 10^digits + fraction`).
  - `classifyStock()` normalizes booleans, numeric quantities (`> 0`), Schema.org availability URIs, and stock strings (`InStock`, `OutOfStock`, `sold out`, etc.).
  - `computeOriginalAndDiscount()` computes `discountPercent = clamp(round(((origMinor - priceMinor) * 100) / origMinor), 1, 99)` when `origMinor > priceMinor`.
  - `percentageBasisPoints(previous, current)` uses `BigInt` half-up rounding (`((|diff * 10000| + prev/2) / prev) * sign`) to track `priceChangeBasisPoints` and `priceDirection` (`initial`, `increase`, `decrease`, `unchanged`).
- **Comparison, Alerts & AI:**
  - `EcommerceMonitors.jsx` provides Product Cards, search/stock filters, and a **Competitor & Tracked Product Comparison** rank table; `EcommerceMonitorDetails.jsx` displays peer comparison across client-owned monitors, historical price observations, and `ServiceAiInsightCard` (`ECOMMERCE_MONITOR`). Agent tool `analyzeStoredProducts` compares prices, brands, and discounts across stored evidence.
  - `taskSettlementService.js` emits `Price Drop Detected`, `Price Increase Detected`, `Product Back In Stock`, `Product Out Of Stock`, `Product Description Updated`, `Product Promotion Updated`, and failure notifications.
- **Actual Limitations:** Static HTTP fetch (`PUBLIC_DATA_FETCH`, max `1 MiB`) only; **no headless Chromium JS rendering**, so client-side SPAs (`js_rendered`), CAPTCHA/anti-bot pages (`captcha_blocked`), and login-gated pages (`login_required`) fail cleanly with classified `failureCategory` diagnostics. Currency mismatches against `monitor.currency` are rejected (`currency_mismatch`).

---

## 10. SSL Certificate Intelligence

Implemented in `Netshare/netshare_node_app/lib/services/ssl_check_executor.dart`, `netshare-backend/services/sslCheckService.js`, `services/sslCertificateMonitorService.js`, `services/sslCertificateScheduler.js`, `models/SslCertificateMonitor.js`, `models/SslCertificateRun.js`, and `SslMonitors.jsx` / `SslMonitorDetails.jsx`:
- **On-Device TLS Inspection (`SslCheckExecutor`):**
  - Enforces `SSL_CERTIFICATE_CHECK` v1 (`HTTPS` port `443` only, `executionLimit = 1`), pins TCP sockets to TUN-installed `/32` IPv4 addresses, establishes TLS via `SecureSocket.secure(..., onBadCertificate: ...)` **failing closed** (`return false`) while capturing `X509Certificate` metadata, TLS protocol, `tlsHandshakeMs`, `totalTimeMs`, and TUN deltas.
  - Computes leaf certificate `fingerprintSha256` in pure Dart using FIPS 180-4 SHA-256 (`sha256Hex` over `cert.der`).
- **Validation & Expiration Formula (`sslCheckService.js`):**
  - Validates 64-hex `fingerprintSha256`, `validTo > validFrom`, `0 <= tlsHandshakeMs <= totalTimeMs <= 300000`, non-empty `subject` and `issuer`, and hostname match against the target.
  - Expiration calculation:
    $$\text{daysRemaining} = \left\lfloor \frac{\text{validTo.getTime()} - \text{executedAt.getTime()}}{86{,}400{,}000} \right\rfloor$$
  - `dateInvalid = (validTo <= executedAt) || (validFrom > executedAt)`; `effectiveTrusted = Boolean(data.trusted) && !dateInvalid`.
- **Monitoring, Status Precedence & Alerts (`sslCertificateMonitorService.js`):**
  - Gated by `SSL_CERTIFICATE_MONITOR_ENABLED=true`. Accepts `warningDays` (`1–90`, default `30`), `intervalMinutes` (`5–1440`), `maxRuns` (`1–500`), `creditBudget` (`1–50000`).
  - Certificate status precedence in `settleSslCertificateRun`:
    1. `'failed'` (missing fingerprint/validity dates)
    2. `'expired'` (`validTo <= checkTime || daysRemaining <= 0 || (!trusted && /expired/i.test(trustError))`)
    3. `'untrusted'` (`!trusted || validFrom > checkTime`)
    4. `'expiring_soon'` (`daysRemaining <= monitor.warningDays`)
    5. `'changed'` (`prevFingerprint && prevFingerprint !== fingerprintSha256`)
    6. `'valid'` otherwise
  - Alerts (`taskSettlementService.js`): emits `SSL Certificate Expired`, `SSL Trust Verification Failed`, `SSL Certificate Expiring Soon`, `SSL Certificate Fingerprint Changed`, and `SSL Check Failed` notifications.
  - AI & UI: `SslMonitorDetails.jsx` displays a visual Expiration Countdown bar, Historical Certificate Changes timeline (`fingerprintChanged`, `issuerChanged`), and `ServiceAiInsightCard` (`SSL_CERTIFICATE_MONITOR`).
  - **Limitation:** Inspects and persists **leaf** X.509 certificate metadata only; intermediate CA chain arrays and full Subject Alternative Name (SAN) lists are not collected/persisted by `sslCheckService.js`.

---

## 11. Universal AI Agent

### 11.1 Provider Configuration, Models, and Context Management
Implemented in `netshare-backend/services/aiProviderService.js`, `services/intelligenceAgentService.js`, `services/intelligenceAgentTools.js`, `services/intelligenceToolRegistry.js`, `services/intelligenceApprovalService.js`, `services/universalAgentContextService.js`, and `models/AgentSession.js`:
- **Provider Resolution (`config/env.js` `config.aiProvider`):**
  - `provider`: `AI_PROVIDER` (or `'gemini'` if `GEMINI_API_KEY` is present, else `'none'`). Built-in adapters: `'gemini'`, `'openai_compatible'`, `'openai_responses'`, `'none'`, plus runtime `registerAiProviderAdapter()`.
  - **Configured Default Models:**
    - `gemini` $\rightarrow$ `'gemini-3.5-flash-lite'` (base URL `https://generativelanguage.googleapis.com/v1beta`, uses Gemini `functionDeclarations` -> `functionCall` -> `functionResponse` wire protocol).
    - `openai_compatible` / `openai_responses` $\rightarrow$ `'gpt-4o-mini'` (base URL `https://api.openai.com/v1`).
    - Fallback provider/model configurable via `AI_FALLBACK_PROVIDER`, `AI_FALLBACK_MODEL`, `AI_FALLBACK_BASE_URL`, `AI_FALLBACK_API_KEY`.
    - Local deterministic fallback $\rightarrow$ `'netshare-local-evidence-v1'` (`providerMode: 'local_deterministic'`).
  - **Runtime Limits:** `timeoutMs = 25000`, `maxRetries = 1`, `quotaCooldownMs = 60000`, `maxToolRounds = 8`, `maxRunDurationMs = 90000`, `maxLlmRequestsPerRun = 10`, `maxContextChars = 48000`, `maxPlanSteps = 10`, `maxPagesPerAgentBatch = 25`.
- **Conversation & Context Management:**
  - `AgentSession` supports `scope: 'project'` (bound to a `ResearchProject`) and `scope: 'global'` (Universal AI Agent workspace `/client/agent`), persisting `messages[]`, `importedProjectIds[]` (up to `12` verified client-owned projects), `attachedResult`, `researchPlan[]`, `toolInvocations[]`, `liveActivity[]`, `pendingResume`, and `usageSummary`.
  - `compactMessagesSafely(..., 10)` summarizes older conversation turns; `compactConversationMessages(..., maxContextChars)` truncates tool payloads over 600 chars to 500 chars and drops oldest atomic turn groups while preserving `assistant.toolCalls` $\leftrightarrow$ `tool` pairing (`stripOrphanedToolMessages`).

### 11.2 Two-Category Tool Architecture, Intent, Planning, and Approval Workflow
- **Intent Classification (`analyzeResearchIntent`) & General Conversation:**
  - General knowledge queries without an active project, imported projects, or attached result (`isGeneralQuestionWithoutProject`) bypass tool declarations (`toolDeclarations: []`, `maxToolRounds: 1`) and answer directly (returning `aiServiceUnavailable: true, canRetry: true` if external LLM is unavailable).
  - Research objectives classify intent (`analyzeResearchIntent`) and generate a multi-step plan (`createResearchPlanForObjective`) mapped to registered tools.
- **Tool Registry (`intelligenceToolRegistry.js` — 37 Registered Tools; 29 LLM Declarations):**
  - **Category A — Node Collection Tools (9 tools, `requiresClientApproval: true`, `requiresDistributedNode: true`, 30s timeout):** `DiscoverLinks`, `CollectPage` (alias), `CollectWebPage`, `CollectSelectedLinks` (alias), `DiscoverAndCollectLinks`, `CreateMonitoringRequest`, `RunPageInspection`, `CheckSslCertificate`, `RunServiceAudit`. Executed **sequentially** and **never** without an approved `CollectionApproval`.
  - **Category B — Client Stored-Data Intelligence Tools (28 tools, 0 node credits, works when all Android nodes are offline, 15s timeout except exports 30s):** `SearchCollection`, `ReadCollectedPage` (alias), `InspectPageMetadata`, `ReadDocumentChunks`, `GetPageInspectionResult`, `GetSslIntelligence`, `GetEcommerceIntelligence`, `GetContentChangeHistory`, `GetUptimeIntelligence`, `CheckRegionalAvailability`, `GetTechnicalServiceResults`, `SearchImportedProjects`, `ExtractStructuredData` (alias), `ExtractEntitiesAndSpecs`, `CompareSources`, `BuildComparisonTable`, `DetectContradictions`, `CalculateNumericMetrics`, `EvaluateEvidenceCoverage`, `GenerateChartSpec`, `GenerateComparisonReport`, `AnalyzeChanges`, `CompareProjects`, `PrepareExport`, `GeneratePDF` (alias), `GenerateHTML` (alias), `GenerateJSON` (alias), `GenerateCSV` (alias). Executed via `Promise.all` when batched by the LLM.
  - Runtime `TOOL_BOUNDARY_VIOLATION` guard in `invokeAgentTool` throws HTTP `500` if any Category B tool attempts to require approval/node credits.
- **3-Minute Approval Workflow (`intelligenceApprovalService.js`):**
  - When missing web evidence requires live collection, `requestCollectionApproval` creates a `CollectionApproval` (`expiresAt = now + 180000 ms`) with unit/total credit estimates, `largeSpendRequired` flag, and `executionIdempotencyKey`, and links `AgentSession.pendingResume` (`waiting_collection`).
  - Client approves (`POST /api/intelligence/approvals/:approvalId/approve`), rejects, or cancels. If `expiresAt` elapses (`processDueCollectionApprovals` in `intelligenceScheduler.js`), auto-approval occurs **only** if `autoApprovePolicy.enabled === true && autoApproveEligible === true && !largeSpendRequired && estimatedCredits <= spendingLimitCredits`; otherwise the approval expires and resets `pendingResume.status = 'cancelled_by_client'`.
  - When collection tasks settle, `resumeAgentSessionAfterCollection` resumes the session automatically (guarded by early `ResearchProject` ownership verification).

### 11.3 Request-to-Response Workflow, Error Handling & Security
```text
Client prompt (POST /api/intelligence/agent/ask or /ask/stream)
  ├─► Load AgentSession + verify clientId ownership on session, projectId, & importedProjectIds (<=12)
  ├─► analyzeResearchIntent() + build universal/project/attachedResult/imported context
  ├─► General question (no project/imports/result)?
  │     ├─ Yes ─► runExternalLlmToolTurn(tools=[]) ─► Reply (or honest unavailable + Retry)
  │     └─ No  ─► Multi-round loop (<= maxToolRounds=8, <= maxLlmRequestsPerRun=10, <= 90s):
  │                 ├─ External LLM configured & healthy?
  │                 │    ├─ Yes ─► Call Gemini / OpenAI wire protocol; emit Socket.IO + SSE phases
  │                 │    │          ├─ Tool calls? Validate args + detectPromptInjectionCollectionRisk()
  │                 │    │          │   ├─ Cat B ─► Execute in parallel (0 credits) ─► Append tool results
  │                 │    │          │   └─ Cat A ─► Create 3-min CollectionApproval ─► Pause (pendingApproval)
  │                 │    │          └─ Final answer ─► Validate structured 5-section Markdown + [S#] citations
  │                 │    └─ No / Quota(429) / Error ─► Try AI_FALLBACK_PROVIDER once ─► else runLocalDeterministicResearchTurn()
  └─► Persist messages[], toolInvocations[], usageSummary; return reply + billingSummary
```
- **Quota, Rate-Limit & Error Handling (`aiProviderService.js`):** `quota_exceeded` triggers provider cooldown (`quotaCooldownMs`, default 60s); HTTP 429 `rate_limited` honors `Retry-After` up to 30s (`min(4000, ...)` retry backoff); provider errors sanitize API keys (`[REDACTED_KEY]`).
- **Deterministic Evidence Fallback (`runLocalDeterministicResearchTurn`):** Executes Category B tools (`searchCollectionDocuments`, `compareCollectedSources`, `analyzeStoredProducts`, `calculateNumericMetrics`, `buildComparisonTableFromDocs`, uptime/SSL/service readers) directly on stored client evidence, producing cited answers and appending a clear disclosure that external LLM generation was unavailable.
- **Prompt-Injection Protection:** `sanitizeUntrustedWebContent()` strips scripts/styles/iframes/HTML tags, neutralizes spoofed XML/role tags (`[ESCAPED_TAG]`), and wraps evidence in `<UNTRUSTED_WEB_EVIDENCE source="..." truncated="...">`. `detectPromptInjectionCollectionRisk()` blocks Category A tool calls targeting domains outside `seedDomain`, `allowedDomains`, existing `frontier`, or explicit user prompt/objective domains.

---

## 12. Intelligence Workspace and Research Projects

Implemented across `IntelligenceDashboard.jsx`, `UniversalAgentWorkspace.jsx`, `IntelligenceWorkspace.jsx`, `intelligenceController.js`, `universalAgentContextService.js`, `clientResearchDataService.js`, and `intelligenceExportService.js`:
- **Intelligence Dashboard (`/client/intelligence` — `IntelligenceDashboard.jsx`):**
  - 5-section workspace featuring a **4-mode Composer** (`AI Research Agent`, `Research Project`, `Direct Service Tool`, `Monitor Setup`), **Direct Tools** launcher (`Public Data Fetch`, `SSL Check`, `Uptime Monitor`, `Content Change`, `E-commerce`), **Active Investigations** filterable by `PROJECT_CATEGORIES`, and live regional availability (`RegionAvailabilityPanel`).
- **Universal AI Agent Workspace (`/client/agent`, `/client/agent/:sessionId` — `UniversalAgentWorkspace.jsx`):**
  - Uses `<ClientLayout fullBleed ...>` per `AGENTS.md` rules (no floating outer frame/double scrollbars), with a flush collapsible conversation sidebar, project import selector (`suggestProjectsForObjective`, up to 12 projects), live tool step stream, and Markdown + GFM table + chart (`ChartSpecCard`) + citation (`[S#]`) rendering.
- **Research, Compare, Monitor & Inspect Workflows:**
  - `ResearchProject` (`draft -> discovering -> awaiting_selection -> awaiting_approval -> collecting -> completed/paused/failed/cancelled`) supports `controlled` (link selection + approval) and `automatic` (up to `maxPages`, `crawlDepth 0–3`) collection, scheduled re-collection (`collectionFrequencyMinutes` 15–10080 via `intelligenceScheduler.js`), and `POST /api/intelligence/projects/from-result` to attach any `TaskResult` or monitor into a project.
- **Unified Data Layer & Exports (`clientResearchDataService.js`, `intelligenceExportService.js`):**
  - `buildClientResearchDataset` unifies `CollectedDocument`, `TestingTask`/`TaskResult`/`ScreenshotArtifact`, `EcommerceMonitor`/`EcommerceObservation`, `ContentChangeMonitor`/`ContentChangeRun`, `RegionalUptimeMonitor`/`RegionalUptimeRun`, and `SslCertificateMonitor`/`SslCertificateRun` strictly scoped by `{ clientId }`.
  - `buildTenSectionReport` generates `ExportArtifact`s (`EXPORT_MAX_BYTES = 20 MiB`, 30-day TTL) in **`pdf` (`pdfkit`), `html`, `markdown`, `json` (`netshare.intelligence.export.v1`), `csv` (with `csvSafeCell` formula-injection neutralization), and `txt`**.
- **Core Entity Relationships:** `User (clientId)` $\rightarrow$ `ResearchProject (1:N)` $\rightarrow$ `CrawlFrontierItem (1:N)` $\rightarrow$ `TestingTask (1:1)` $\rightarrow$ `TaskResult / DocumentArtifact` $\rightarrow$ `CollectedDocument`; `ResearchProject (1:N)` $\rightarrow$ `CollectionApproval`, `AgentSession`, `ExportArtifact`; `AgentSession (M:N)` $\rightarrow$ `importedProjectIds -> ResearchProject`.

---

## 13. Financial Management and Credit Accounting

Implemented in `models/Wallet.js`, `models/CreditTransaction.js`, `models/TopUpRequest.js`, `models/WithdrawalRequest.js`, `services/walletService.js`, `services/rewardService.js`, `services/paymentService.js`, `controllers/walletController.js`, `controllers/paymentController.js`, and `controllers/adminPaymentController.js`:
- **Credit Wallet Architecture (`Wallet.js`):** Tracks `balance` (spendable credits), `earnedCredits` (cumulative earned), `withdrawableCredits` (node-reward-eligible balance, `min: 0`), and `spentCredits` (cumulative spent).
- **Spendable vs. Withdrawable vs. Reserved Credits:**
  - **Spendable:** `wallet.balance` (funded by manual top-ups, Safepay `credit_topup` packs, task refunds, or node rewards).
  - **Withdrawable:** `Math.max(0, Math.min(wallet.balance, wallet.withdrawableCredits))` — only `node_reward` settlements pass `withdrawable: true`; manual/Safepay top-ups increment `balance` only, preventing cash-out of promotional/top-up credits.
  - **Reserved:** Recurring monitors (`RegionalUptimeMonitor`, `ContentChangeMonitor`, `EcommerceMonitor`, `SslCertificateMonitor`) and `ResearchProject` budgets debit upfront into `availableCredits` / `inFlightCredits` and refund unused remainders upon completion, budget exhaustion, or cancellation.
- **Formulas:**
  - **Node Contribution Reward (`rewardService.js`):**
    $$\text{reward} = \max\left(1,\; \text{round}\left(\max(0.1, \text{bandwidthUsedMB}) \times 1.0 \times Q_{\text{node}} \times F_{\text{region}}\right)\right)$$
    where $Q_{\text{node}} = \text{clamp}(0.5 \cdot \frac{\text{reliability}}{100} + 0.3 \cdot \frac{\text{successRate}}{100} + 0.2 \cdot L_{\text{tier}}, 0.1, 1.5)$ with $L_{\text{tier}} \in \{1.05\;(\le 60\text{ms}), 1.0\;(\le 150\text{ms}), 0.9\;(\le 300\text{ms}), 0.75\;(>300\text{ms})\}$ and $F_{\text{region}} \in [1.0, 1.2]$ (`us-east`: `1.2`, `eu-central`/`uk`/`uae`: `1.15`, `pakistan`/`india`: `1.1`, `latam`/`africa`: `1.05`, `global`: `1.0`).
  - **Legacy Dev-Only Path Note:** `taskController.completeTask` (guarded by `developmentOnly`, HTTP `410` in production) used `estimatedCost * 0.7`; the active WebRTC settlement engine (`taskSettlementService.js`) uses `rewardService.calculateReward`.
- **Top-Ups, Withdrawals, Atomic Transactions & Idempotency:**
  - **Top-Ups (`TopUpRequest`):** `amount` (`1–1,000,000`), `paymentMethod` (`bank_transfer`, `easypaisa`, `jazzcash`), unique `referenceKey`, magic-byte verified PNG/JPEG/PDF `proofData` (`<= 2 MB`, `select: false`). Admin approval atomically increments `Wallet.balance` and writes an idempotent `CreditTransaction`.
  - **Withdrawals (`WithdrawalRequest`):** `node_participant`/`both` only; requires `requestKey` (`Idempotency-Key` + payload hash binding). Atomically decrements both `balance` and `withdrawableCredits` upon submission (`$gte: amount`). Admin lifecycle: `pending -> approved -> processed`, or `rejected` (atomically refunds both `balance` and `withdrawableCredits`).
  - **Atomicity & Duplicate Prevention:** `walletService.js` wraps operations in `mongoose.startSession().withTransaction(...)` (failing closed in `production` if replica-set transactions are unavailable) and enforces `CreditTransaction.idempotencyKey` via a unique partial index (`idempotencyKey: { $type: 'string' }`) verified at startup by `ensureFinancialIndexes()`.

---

## 14. Marketplace and Payment Gateway

Implemented in `models/MarketplaceProduct.js`, `models/MarketplaceOrder.js`, `models/Cart.js`, `models/PaymentEvent.js`, `services/cartService.js`, `services/safepayCheckoutService.js`, `services/paymentProviders/safepayProvider.js`, `services/digitalDeliveryService.js`, `services/orderStatusService.js`, `controllers/marketplaceController.js`, and `routes/paymentWebhookRoutes.js`:
- **Catalogue, Categories & Inventory:**
  - `MarketplaceProduct` categories: `subscription`, `digital_tool`, `voucher`, `software`, `testing_service`, `monitoring_plan`, `credit_pack`, `other`; `fulfillmentType`: `digital_good`, `credit_topup`, `task_service`, `monitor_service`.
  - Supports `requiredCredits`, `pricePkr`, `commissionBps` (default `1500` = 15%), `stock`, `allowsQuantity`/`maxQuantity`, and `digitalInventory[]` vault (`select: false`, storing `voucher_code`, `account_login`, `license_key`, `access_link`).
- **Cart, Quantity Management & Checkout:**
  - `Cart` is uniquely indexed per `userId`, merging identical `{ productId, configKey }` items up to `maxQuantity` (`1–100`) and stock bounds.
  - **Dual Checkout:**
    1. **Wallet-Credit Checkout (`POST /api/marketplace/checkout-credits` or `POST /api/marketplace/orders`):** Atomically deducts `requiredCredits * quantity` from `Wallet.balance` (`deductCredits`), decrements `stock`, auto-delivers vault items or provisions `credit_topup`, and generates `MarketplaceOrder` + `CreditTransaction`.
    2. **Safepay PKR Checkout (`POST /api/marketplace/checkout`):** Server computes `unitPriceMinor = toMinorUnits(pricePkr, 'PKR')` (`100` paisas/PKR), `commissionMinor = round(subtotalMinor * commissionBps / 10000)`, and `nodeRewardPoolMinor = subtotalMinor - commissionMinor`. Completely ignores frontend-supplied totals.
- **Safepay Integration (`safepayProvider.js`, `safepayCheckoutService.js`):**
  - Calls `client.payments.session.setup` (`currency: 'PKR'`, `intent: 'CYBERSOURCE'`, `mode: 'payment'`) to obtain `trackerToken`, calls `createPassportToken()` for time-based token `tbt`, and generates the hosted checkout URL (`?order=<orderNumber>`).
  - Supports idempotent checkout retry (`Idempotency-Key` + `requestHash`), refreshing expired `tbt` tokens or issuing new sessions if needed.
- **Webhook Verification, Status & Reconciliation:**
  - `POST /api/payments/safepay/webhook` is mounted in `server.js` **before** `express.json()` and `sanitizeInputs` using `express.raw({ type: 'application/json', limit: '2mb' })` so `verifyWebhookEvent` validates `X-SFPY-SIGNATURE` via timing-safe HMAC-SHA512 / SHA-256 over the exact raw request buffer.
  - `PaymentEvent` deduplicates webhook deliveries by unique `eventId`. Before running `confirmPaidOrderTransaction`, verifies `currency === order.currency` and `amountMinor === order.totalMinor` (flagging `reconciliationMismatch = true` on mismatch).
  - Also supports active polling/reconciliation via Safepay Reporter (`POST /api/marketplace/orders/:id/verify`, `POST /api/marketplace/admin/orders/:id/reconcile`).
- **Sandbox vs. Production Verification (`config/env.js` `getSafepayConfig`):**
  - **Sandbox (`SAFEPAY_ENV=sandbox`, default):** Targets `https://sandbox.api.getsafepay.com`, uses sandbox `SAFEPAY_API_KEY`, `SAFEPAY_SECRET_KEY`, and `SAFEPAY_WEBHOOK_SECRET`, and records `safepayEnvironment: 'sandbox'` on `MarketplaceOrder`. Uses test cards/wallets with zero real-money movement.
  - **Production (`SAFEPAY_ENV=production`):** Targets `https://api.getsafepay.com`, requires live merchant API/secret/webhook keys over `https://`, and records `safepayEnvironment: 'production'`. Missing any credential or non-HTTPS host disables Safepay (`configured: false` -> HTTP `503`).
- **Fulfilment, Receipts, Refunds, Disputes & Mobile Sync:**
  - On paid order confirmation: decrements `stock`, auto-assigns available `digitalInventory` secrets (`deliveryStatus: 'delivered'`) or queues manual admin fulfilment (`adminDeliverMarketplaceOrder`), credits `Wallet.balance` for `credit_topup`, or creates `TestingTask`/Monitor for service items.
  - `GET /api/marketplace/orders/:id/receipt` generates a text receipt. Credit orders support admin cancellation/rejection with atomic credit refund + stock restoration; Safepay orders cannot be mutated via manual status endpoints (`409`/`403` immutability guard). Users can open `Dispute`s (`relatedType: 'order'`).
  - Node Participants (`node_participant`, `both`) have full Marketplace access on both Web (`/node/marketplace`) and Flutter mobile (`MarketplaceScreen`), synchronized via shared REST APIs (Note: products with `requiresTargetConfig: true` are web-only).

---

## 15. Android Mobile Application

Implemented in `Netshare/netshare_node_app/lib/` (`25` screen files / `30` Screen classes, `NodeBottomNav`, `AppTheme`/`ThemeController` supporting persisted Dark and Light modes):

| Module / Screen | Source File & Class | Status | Implemented Behavior & Scope Notes |
| :--- | :--- | :--- | :--- |
| **Splash & Onboarding** | `splash_screen.dart` (`SplashScreen`), `onboarding_screen.dart` (`OnboardingScreen`) | **Fully Implemented** | Backend readiness check, JWT + `/auth/me` role gate, 4-step onboarding (bandwidth, battery, VPN consent, checklist). |
| **Authentication Screens** | `login_screen.dart`, `register_screen.dart`, `auth/verify_otp_screen.dart`, `auth/forgot_password_screen.dart`, `auth/reset_password_screen.dart` | **Fully Implemented** | Login (email/verified phone, rejects `platform_client`/`admin`), registration (locked to `node_participant`), 6-digit OTP verify/resend, forgot/reset password, connectivity banner. |
| **Home Dashboard & Participation** | `node_dashboard_screen.dart` (`NodeDashboardScreen`), `node_registration_screen.dart`, `node_settings_screen.dart` | **Fully Implemented** | 5-tab `IndexedStack`, Start/Stop with disclosure + VPN consent, 30s polling, live telemetry (`LiveNodeMetrics`), verified egress region, device registration & settings. |
| **Activity & Evidence** | `assigned_task_screen.dart` (`AssignedTaskScreen`), `node_evidence_screen.dart` (`NodeEvidenceScreen`) | **Fully Implemented** | Today/7d/30d filters, active routing banner, completed task `ResultEvidenceView`, participation session & reward summary. |
| **Marketplace & Product Details** | `marketplace_screen.dart` (`MarketplaceScreen`), `product_details_screen.dart` (`ProductDetailsScreen`) | **Fully Implemented** | Spendable credits banner, search, category chips, cart badge, stock/fulfillment view, quantity stepper, Add to Cart, Buy Now. *(Items with `requiresTargetConfig` direct users to Web Console.)* |
| **Shopping Cart & Checkout** | `shopping_cart_screen.dart` (`ShoppingCartScreen`), `checkout_screen.dart` (`CheckoutScreen`) | **Fully Implemented** | Cart `+`/`-`/delete/clear, credit checkout with confirmation & idempotency key, Safepay PKR hosted checkout via external browser. *(Direct Buy Now supports credits only.)* |
| **My Orders & Order Details** | `orders_screen.dart` (`MyOrdersScreen`, `OrderDetailsScreen`) | **Fully Implemented** | Order list & details, Reveal/Copy voucher/login secrets, verify Safepay payment, resume checkout, cancel unpaid order, save `.txt` receipt. |
| **Wallet (5 States & Collapsible Latest 10)** | `wallet_screen.dart` (`WalletScreen`) | **Fully Implemented** | Handles live verified, zero-balance, offline stale cache (`WalletCacheService`), loading, and unavailable states; collapsible **Latest 10 Transactions** section + withdrawal preview. |
| **Transaction History & Details** | `transaction_history_screen.dart` (`TransactionHistoryScreen`), `transaction_details_screen.dart` (`TransactionDetailsScreen`) | **Fully Implemented** | Infinite-scroll paginated ledger (10/page), search/category/direction/date/status filters, detail view with copyable ID & linked order/withdrawal navigation. |
| **Withdrawal Requests** | `withdrawals_screen.dart` (`WithdrawalsScreen`) | **Fully Implemented** | Idempotent `requestId` withdrawal submission (`bank_transfer`, `easypaisa`, `jazzcash`), balance check, status history. |
| **Profile, Device, Security & Theme** | `profile_screen.dart` (`ProfileScreen`), `profile_subscreens.dart` (`PersonalInfoScreen`, `RegisteredDeviceScreen`, `ConnectionStatusScreen`, `AppearanceScreen`, `HelpSupportScreen`) | **Fully Implemented** | Personal info & photo edit (with failed-load overwrite guard), change password, registered device status, live backend/Socket/VPN/battery diagnostics, Dark/Light theme toggle, logout stopping foreground service. |
| **Battery Optimization & Notifications** | `battery_optimization_screen.dart`, `notifications_screen.dart` | **Fully Implemented** | Live Doze/background-restriction status, OEM ColorOS steps, paginated notifications with mark-one/mark-all read. |
| **Client & Admin Portals** | — | **Unavailable (Web-Only)** | Task submission, Monitors, Intelligence Projects, AI Agent, Top-Ups, Disputes, and Admin Console are intentionally web-only. |

---

## 16. Administrative Dashboard

Implemented in `netshare-backend/controllers/adminController.js`, `adminPaymentController.js`, `adminIntelligenceController.js`, `operationsController.js`, `marketplaceController.js`, and `netshare-frontend/src/pages/admin/*.jsx`:
- **Admin Dashboard (`AdminDashboard.jsx`):** Platform KPIs (users, nodes, tasks, monitors, intelligence projects, paid marketplace orders, credits, `BandwidthUsage` 24h aggregations, live Socket.IO telemetry).
- **User Management (`ManageUsers.jsx`):** Paginated search/role/status/verified filters, `getUserDetails` (redacting passwords, OTPs, and node `apiKey`), `blockUser`, `unblockUser`, and `restrictUser` (audited read-only mode via `accountControlService.restrictAccount`, distinct from blocking).
- **Node & Task Monitoring (`ManageNodes.jsx`, `ManageTasks.jsx`, `ManageMonitors.jsx`):** Fleet table with GeoIP provenance, `Observability` stats, manual `GeoIP reload`, task filters/inspection, and cross-type monitor inspection (`ssl`, `uptime`, `content_change`, `ecommerce`) with `pause`/`resume`/`cancel` overrides.
- **Intelligence Oversight (`AdminIntelligence.jsx`):** Global approvals/projects/exports/provenance overview, AI provider health (`getAdminAiProviderHealth`) & live verification probe (`runAdminAiProviderCheck`), project inspection (`frontier`, documents, approvals), and admin `pause`/`cancel`.
- **Financial Management & Withdrawal Approval (`Transactions.jsx`, `Payments.jsx`):** Full `CreditTransaction` ledger + `AdminLog` audit log + CSV export; manual `TopUpRequest` binary proof inspection (`/proof`) + `approve`/`reject`; `WithdrawalRequest` `approve`/`reject`/`process` with required admin notes.
- **Marketplace, Fulfilment & Order Management (`MarketplaceProducts.jsx`, `MarketplaceOrders.jsx`):** Product CRUD (PKR pricing, commission BPS, fulfillmentType), `digitalInventory` vault add/delete, order filtering (`mismatchOnly`, status), Safepay analytics & `PaymentEvent` feed, Safepay Reporter reconcile (`/reconcile`), manual digital fulfilment (`/deliver`), and status transitions.
- **Disputes, Anomaly Alerts, Reports & System Health (`Operations.jsx`, `routes/healthRoutes.js`):** Review/resolve `AnomalyAlert`s and `Dispute`s, generate date-bounded operational summaries and CSV exports (max 366 days via `reportService.js`), and monitor `/health/live`, `/health/ready`, and `/api/health`.

---

## 17. Database Implementation

All **40** Mongoose models in `netshare-backend/models/` are cataloged below (collection names are Mongoose lowercase plurals unless explicitly overridden):

| # | Model (`File`) | Collection | Purpose | Key Fields, Types, Defaults & Validation | Relationships (`ref`) | Indexes & Uniqueness |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `AdminLog` (`AdminLog.js`) | `adminlogs` | Admin & system audit trail | `adminId` (ObjectId, `null`), `action` (String req), `details` (`""`), `targetType` (`user\|node\|task\|wallet\|system`, `"system"`), `targetId` (ObjectId, `null`) | `User` | `_id` |
| 2 | `AgentSession` (`AgentSession.js`) | `agentsessions` | Project & universal AI chat state | `projectId` (idx), `scope` (`project\|global`, idx), `importedProjectIds` (`[ObjectId]`, idx), `archivedAt` (idx), `clientId` (req, idx), `title` (max 200), `objective` (max 2500), `runStatus` (`idle\|running\|collecting\|awaiting_approval\|cancelled\|completed\|failed`, idx), `activeRunId`, `cancelRequested` (`false`), `liveActivity[]`, `attachedResult`, `pendingResume`, `researchPlan[]`, `toolInvocations[]`, `messages[]`, `usageSummary` | `ResearchProject`, `User`, `CollectionApproval` | `{projectId:1, updatedAt:-1}`, `{clientId:1, updatedAt:-1}` |
| 3 | `AnomalyAlert` (`AnomalyAlert.js`) | `anomalyalerts` | Rule-based anomaly & settlement alerts | `dedupKey` (String req), `alertType` (req), `severity` (`warning\|high\|critical` req), `description` (req), `evidence` (Mixed), `detector` (`'rules-v1'` immutable), `status` (`open\|under_review\|resolved\|dismissed`, `'open'`, idx), `adminNote`, `reviewedAt` | `User`, `NodeDevice`, `TestingTask` | `dedupKey` (unique), `status` |
| 4 | `BandwidthUsage` (`BandwidthUsage.js`) | `bandwidthusages` | Per-task bandwidth logs | `nodeId` (req, idx), `sessionId` (idx), `taskId` (idx), `uploadBandwidthMB` (`0`), `downloadBandwidthMB` (`0`), `totalBandwidthMB` (`0`), `networkAvailability` (`available\|limited\|congested\|offline`), `timestamp` (idx) | `NodeDevice`, `TestingTask` | `nodeId`, `sessionId`, `taskId`, `timestamp` |
| 5 | `Cart` (`Cart.js`) | `carts` | Persistent user shopping cart | `userId` (req), `items[]` (`itemId` req, `productId` req, `quantity` req 1..100, `configSnapshot`, `configKey` `"default"`, `addedAt`) | `User`, `MarketplaceProduct` | `userId` (unique) |
| 6 | `CollectedDocument` (`CollectedDocument.js`) | `collecteddocuments` | Normalized extracted research documents | `projectId` (req, idx), `clientId` (req, idx), `frontierItemId`, `taskId`, `sourceUrl`/`finalUrl`/`canonicalUrl` (req, max 2048), `domain` (req, lowercase), `documentType` (`html\|pdf\|plain_text\|markdown\|json\|csv`), `httpStatus`, `responseSizeBytes`, `contentSha256` (64-hex), `previousContentSha256`, `changedFromPrevious`, `rawArtifactId`, `title`, `headings[]`, `paragraphs[]`, `blocks[]`, `links[]`, `tables[]`, `images[]`, `extractedRecords[]`, `plainText`, `wordCount`, `pageCount`, `csvHeaders[]`, `extractionStatus` (`extracted\|limited\|blocked\|failed`), `collectionSource` (`PUBLIC_DATA_FETCH\|INTELLIGENCE_DOCUMENT_FETCH\|CACHE_REUSE`), `freshUntil` (+24h) | `ResearchProject`, `User`, `CrawlFrontierItem`, `TestingTask`, `NodeDevice`, self `CollectedDocument` | `{projectId:1, canonicalUrl:1}` (unique), `{clientId:1, canonicalUrl:1, executedAt:-1}`, text index `intel_doc_text_search` (`default_language:'none'`) |
| 7 | `CollectionApproval` (`CollectionApproval.js`) | `collectionapprovals` | 3-minute client credit/collection gates | `projectId` (req, idx), `clientId` (req, idx), `agentSessionId`, `requestedBy` (`client\|ai_agent`), `actionType` (8-enum req), `title` (req), `summary` (req), `targetUrls[]`, `frontierItemIds[]`, `monitorConfig`, `itemCount` (>=1), `unitEstimatedCredits`, `estimatedCredits`, `largeSpendRequired`, `autoApproveEligible`, `requestedAt`/`expiresAt` (req, idx), `status` (`pending\|approved\|auto_approved\|rejected\|expired\|cancelled\|superseded\|failed`, idx), `decidedBy`, `executionIdempotencyKey` (req) | `ResearchProject`, `User`, `AgentSession`, `CrawlFrontierItem` | `executionIdempotencyKey` (unique), `{projectId:1, status:1, expiresAt:1}` |
| 8 | `ContentChangeMonitor` (`ContentChangeMonitor.js`) | `contentchangemonitors` | Scheduled SHA-256 content monitors | `clientId` (req, idx), `clientRequestKey`, `requestHash` (sha256), `targetUrl` (req), `targetRegion` (req), `intervalMinutes` (5..1440), `maxRuns` (1..500), `perRunCredits` (>=1), `creditBudget` (>=1), `availableCredits`, `inFlightCredits`, `spentCredits`, `refundedCredits`, `inFlightRuns` (0..1), `changeStatus` (`no_change\|changed\|null`), `baselineContentHash`, `baselineContentPreview`, `lastContentHash`, `lastContentPreview`, `totalChanges`, `status` (`active\|paused\|completed\|budget_exhausted\|cancelled`, idx), `nextRunAt` (idx) | `User` | `{status:1, nextRunAt:1}`, `{clientId:1, createdAt:-1}`, `{clientId:1, clientRequestKey:1}` (unique partial string) |
| 9 | `ContentChangeRun` (`ContentChangeRun.js`) | `contentchangeruns` | Per-run content diff history | `monitorId` (req, idx), `sequence` (>=1), `taskId` (req), `region`, `costCredits` (>=1), `scheduledAt`, `status` (`queued\|running\|first_observation\|no_change\|changed\|failed\|cancelled`), `contentHash`, `contentPreview`, `contentType`, `responseSizeBytes`, `httpStatus`, `responseLatencyMs`, `comparedAgainstHash`, `errorReason`, `nodeRegion` | `ContentChangeMonitor`, `TestingTask` | `taskId` (unique), `{monitorId:1, sequence:1}` (unique), `{monitorId:1, scheduledAt:-1}` |
| 10 | `CrawlFrontierItem` (`CrawlFrontierItem.js`) | `crawlfrontieritems` | Discovered/queued research crawl frontier | `projectId` (req, idx), `clientId` (req, idx), `url`/`canonicalUrl` (req), `domain` (req), `category` (8-enum), `depth` (0..3), `selected`, `preferDocumentFetch`, `status` (`discovered\|selected\|queued\|collecting\|collected\|failed\|skipped\|blocked`, idx), `robotsAllowed`, `isRobotsFile`, `estimatedCredits`, `creditCost`, `taskId`, `collectedDocumentId`, `approvalId`, `dispatchedToQueueAt`, `attempts` | `ResearchProject`, `User`, `TestingTask`, `CollectedDocument`, `CollectionApproval` | `{projectId:1, canonicalUrl:1}` (unique), `{projectId:1, status:1, depth:1}` |
| 11 | `CreditTransaction` (`CreditTransaction.js`) | `credittransactions` | Immutable financial credit ledger | `userId` (req), `taskId`, `orderId`, `category` (9-enum, `'other'`), `currency` (`"CREDITS"`), `amountMinor`, `provider` (`"internal"`), `type` (`credit\|debit` req), `amount` (req), `description` (req), `status` (`completed\|pending\|failed`), `idempotencyKey` | `User`, `TestingTask`, `MarketplaceOrder` | `idempotencyKey_1` (unique partial `$type: "string"`) |
| 12 | `Dispute` (`Dispute.js`) | `disputes` | User disputes over tasks/orders/payments | `userId` (req), `relatedType` (`task\|order\|topup\|withdrawal` req), `relatedId` (req), `description` (req, max 2000), `status` (`open\|under_review\|resolved\|dismissed`, idx), `adminNote`, `reviewedBy`, `reviewedAt`, `history[]` | `User` | `{userId:1, relatedType:1, relatedId:1}` (unique), `status` |
| 13 | `DocumentArtifact` (`DocumentArtifact.js`) | `documentartifacts` | Private stored PDF/large doc artifacts | `artifactId` (32-hex req), `taskId`, `routingSessionId`, `nodeId`, `nodeUserId`, `clientId`, `taskResultId`, `contentType`, `sizeBytes` (1..4 MiB), `sha256` (64-hex), `storageKey`, `storageProvider` (`'local_private'`), `uploadGrantHash` (`select: false`), `grantExpiresAt`, `status` (`pending\|stored\|registered\|deleted`), `expiresAt` | `TestingTask`, `RoutingSession`, `NodeDevice`, `User`, `TaskResult` | `artifactId` (unique), `{taskId:1, status:1}` (unique partial active) |
| 14 | `EcommerceMonitor` (`EcommerceMonitor.js`) | `ecommercemonitors` | Product price/stock/promo monitors | `clientId` (req, idx), `clientRequestKey`, `requestHash`, `productName` (req), `productUrl` (req), `targetRegion` (req), `priceFieldPath` (req), `stockFieldPath`, `currency` (`/^[A-Z]{3}$/`), `currencyFractionDigits` (0..4), `intervalMinutes` (5..1440), `maxRuns` (1..500), `perRunCredits`, `creditBudget`, `availableCredits`, `inFlightCredits`, `spentCredits`, `refundedCredits`, `currentPriceMinorUnits`, `previousPriceMinorUnits`, `originalPriceMinorUnits`, `discountPercent` (0..100), `promotionText`, `priceDirection` (`initial\|increase\|decrease\|unchanged`), `priceChangeBasisPoints`, `stockAvailable`, `extractedTitle`, `productImageUrl`, `productDescription`, `lastDescriptionHash`, `descriptionChanged`, `lastFailureCategory`, `status` (`active\|paused\|completed\|budget_exhausted\|cancelled`, idx) | `User` | `{status:1, nextRunAt:1}`, `{clientId:1, createdAt:-1}`, `{clientId:1, clientRequestKey:1}` (unique partial string) |
| 15 | `EcommerceObservation` (`EcommerceObservation.js`) | `ecommerceobservations` | Per-check product observations | `monitorId` (req, idx), `sequence` (>=1), `taskId` (req), `region`, `nodeRegion`, `costCredits`, `scheduledAt`, `status` (`queued\|running\|observed\|failed\|cancelled`), `currency`, `currencyFractionDigits`, `priceMinorUnits`, `previousPriceMinorUnits`, `originalPriceMinorUnits`, `discountPercent`, `promotionText`, `priceDirection`, `priceChangeBasisPoints`, `stockAvailable`, `stockChanged`, `descriptionChanged`, `promotionChanged`, `httpStatus`, `responseLatencyMs`, `responseSizeBytes` (<=1 MiB), `failureCategory` | `EcommerceMonitor`, `TestingTask` | `taskId` (unique), `{monitorId:1, sequence:1}` (unique), `{monitorId:1, completedAt:-1}` |
| 16 | `ExportArtifact` (`ExportArtifact.js`) | `exportartifacts` | Persisted multi-format research exports | `exportId` (32-hex req), `projectId`, `sessionId`, `clientId` (req), `documentId`, `format` (`pdf\|html\|json\|csv\|markdown\|txt`), `variant`, `filename`, `contentType`, `sizeBytes` (1..20 MiB), `sha256` (64-hex), `storageKey`, `storageProvider`, `includeAiAnalysis`, `documentCount`, `expiresAt` (+30d) | `ResearchProject`, `AgentSession`, `User`, `CollectedDocument` | `exportId` (unique), `{projectId:1, createdAt:-1}`, `expiresAt` |
| 17 | `MarketplaceOrder` (`MarketplaceOrder.js`) | `marketplaceorders` | Credit & Safepay orders + deliverables | `orderNumber`, `userId` (req, idx), `productId`, `productName`, `creditsSpent`, `items[]`, `currency` (`PKR\|CREDITS`), `subtotalPkr`/`Minor`, `totalPkr`/`Minor`, `paymentProvider` (`credits\|safepay`), `safepayTrackerToken`, `safepayEnvironment`, `safepayCheckoutUrl`, `paymentStatus` (6-enum), `orderStatus` (7-enum), `status` (10-enum), `idempotencyKey`, `requestHash`, `reconciliationMismatch`, `platformCommissionMinor`, `nodeRewardPoolMinor`, `deliveryStatus` (4-enum), `deliveredItems[]`, `refundedCredits` | `User`, `MarketplaceProduct`, `TestingTask`, `CreditTransaction` | `orderNumber_unique_1` (unique partial string), `order_user_idempotency_unique_1` (unique partial string), `safepayTrackerToken`, `userId` |
| 18 | `MarketplaceProduct` (`MarketplaceProduct.js`) | `marketplaceproducts` | Store catalog & digital vault | `name` (req), `description` (req), `category` (8-enum), `requiredCredits` (req >=1), `pricePkr` (>=1), `currency` (`PKR`), `fulfillmentType` (`digital_good\|credit_topup\|task_service\|monitor_service`), `creditGrant`, `serviceType`, `allowsQuantity`, `maxQuantity` (1..100), `requiresTargetConfig`, `commissionBps` (1500, 0..10000), `stock` (10), `status` (`active\|inactive`), `digitalInventory[]` (`select: false`) | `MarketplaceOrder`, `User` | `_id` |
| 19 | `MlShadowEvaluation` (`MlShadowEvaluation.js`) | `mlshadowevaluations` | Shadow-mode JS vs ML ranking logs | `taskId`, `targetRegion` (req), `decisionTimestamp`, `eligibleCandidateCount`, `analyticalSelection` (`nodeId`, `score`), `mlSelection` (`nodeId`, `score`, `status` 5-enum, `modelVersion`, `schemaVersion`, `latencyMs`), `agreement`, `provenance` (4-enum), `taskOutcome` | `TestingTask`, `NodeDevice` | `decisionTimestamp`, `analyticalSelection.nodeId`, `mlSelection.nodeId`, `{provenance:1, decisionTimestamp:-1}`, TTL `createdAt` (`2592000s` / 30d) |
| 20 | `NodeDevice` (`NodeDevice.js`) | `nodedevices` | Node profiles, quotas, GeoIP & egress | `userId` (req), `deviceName` (req), `deviceId`, `deviceFingerprint`, `region` (req), `countryCode`/`Name`, GeoIP fields, `status` (7-enum `'inactive'`), `bandwidthLimitMB` (`2048`), `usedBandwidthMB` (`0`), `bandwidthDay`, `uploadSpeedCapMbps` (`5`), `downloadSpeedCapMbps` (`10`), `maxConcurrentTasks` (`1`), `currentActiveTasks` (`0`), `reliabilityScore`/`successRate` (`100`), `ratingAverage`/`Total`/`Count`, `latencyMs`, `lastSeenAt`, `connectionIp`/`Country*`, `deviceObservedIp`/`Country*`, `egressIp`/`Country*`/`Verified`/`ExpiresAt`/`DetectionMethod`, `externalVpnDetected`, `apiKey`, `totalUsedBytes`, `healthScore` (`1.0`), `provenance` (5-enum) | `User` | `apiKey` (unique sparse), `{provenance:1, status:1}`, `countryCode`, `egressCountryCode`, `egressVerified` |
| 21 | `NodeHeartbeat` (`NodeHeartbeat.js`) | `nodeheartbeats` | Short-lived node heartbeat samples | `nodeId` (req, idx), `status` (6-enum), `cpuUsage`, `memoryUsage`, `provenance`, `clientTimestamp`, `networkStatus` (`latencyMs`, `uploadSpeedMbps`, `downloadSpeedMbps`, `packetLoss`, `packetLossSource`, `stabilityJitterMs`, `ipAddress`), `timestamp` | `NodeDevice` | TTL `timestamp` (`604800s` / 7d), `{nodeId:1, timestamp:-1}`, `{provenance:1, timestamp:-1}` |
| 22 | `NodeTelemetry` (`NodeTelemetry.js`) | `nodetelemetries` | Periodic node telemetry metrics | `nodeId` (req, idx), `cpuUsage`, `memoryUsage`, `bandwidthUsed` (`0`), `latency`, `packetLoss`, `onlineStatus` (6-enum), `provenance`, `clientTimestamp`, `timestamp` | `NodeDevice` | TTL `timestamp` (`1209600s` / 14d), `{nodeId:1, timestamp:-1}`, `{provenance:1, timestamp:-1}` |
| 23 | `Notification` (`Notification.js`) | `notifications` | User-scoped alerts & status pushes | `userId` (req), `eventKey` (req), `type` (req), `title` (max 160), `message` (req), `link` (max 512), `relatedType`, `relatedId`, `status` (`unread\|read`), `readAt` | `User` | `{userId:1, eventKey:1}` (unique), `{userId:1, status:1, createdAt:-1}` |
| 24 | `ParticipationSession` (`ParticipationSession.js`) | `participationsessions` | Node active earning sessions | `sessionId` (req), `userId` (req), `deviceId` (req), `nodeId`, `status` (`active\|stopped\|paused`), `stopReason` (7-enum), `startTime`/`startedAt`, `endTime`/`stoppedAt`, `bandwidthUsed`/`bandwidthUsedMB`, `latency`, `packetLoss`, `networkQuality` (5-enum `'Not measured'`), `activeTasksCount`, `creditsEarned` | `User`, `NodeDevice` | `sessionId`, `userId` |
| 25 | `PaymentEvent` (`PaymentEvent.js`) | `paymentevents` | Deduplicated Safepay webhook log | `eventId` (req), `provider` (`'safepay'`), `eventType` (req), `trackerToken`, `orderId`, `signatureValid` (req `false`), `amountMinor`, `currency`, `rawPayloadHash`, `payload`, `processingStatus` (`received\|processed\|ignored\|mismatch\|failed`), `processingError`, `deliveryAttempts`, `processedAt` | `MarketplaceOrder` | `eventId` (unique), `trackerToken`, `orderId` |
| 26 | `RegionalUptimeMonitor` (`RegionalUptimeMonitor.js`) | `regionaluptimemonitors` | Scheduled HTTP availability monitors | `clientId` (req), `clientRequestKey`, `requestHash`, `targetUrl` (req), `targetRegion` (req), `expectedStatusCode` (100..599), `intervalMinutes` (5..1440), `maxRuns` (1..500), `perRunCredits`, `creditBudget`, `availableCredits`, `inFlightCredits`, `spentCredits`, `refundedCredits`, `inFlightRuns` (0..1), `status` (5-enum `'active'`), `nextRunAt` | `User` | `{status:1, nextRunAt:1}`, `{clientId:1, createdAt:-1}`, `{clientId:1, clientRequestKey:1}` (unique partial string) |
| 27 | `RegionalUptimeRun` (`RegionalUptimeRun.js`) | `regionaluptimeruns` | Individual uptime probe results | `monitorId` (req), `sequence` (>=1), `taskId` (req), `region`, `expectedStatusCode`, `costCredits`, `scheduledAt`, `status` (`queued\|running\|completed\|failed\|cancelled`), `httpStatus`, `responseLatencyMs`, `availabilitySuccess`, `errorReason`, `nodeRegion` | `RegionalUptimeMonitor`, `TestingTask` | `taskId` (unique), `{monitorId:1, sequence:1}` (unique), `{monitorId:1, scheduledAt:-1}` |
| 28 | `ResearchProject` (`ResearchProject.js`) | `researchprojects` | Persistent multi-page research projects | `clientId` (req), `title` (max 180), `objective` (max 2500), `startUrl`/`canonicalStartUrl`, `seedDomain`, `allowedDomains[]`, `excludedPatterns[]`, `targetRegion`, `collectionMode` (`controlled\|automatic`), `maxPages` (15, 1..100), `crawlDepth` (1, 0..3), `maxPageBytes` (1 MiB, 1 KiB..4 MiB), `allowPdfDocuments`, `reuseCachedDocuments`, `maxCreditBudget` (0..100000), `spentCredits`, `reservedCredits`, `autoApprovePolicy`, `collectionFrequencyMinutes` (15..10080), `status` (9-enum `'draft'`), `robotsPolicy`, `stats`, `category` (6-enum), `deletedAt` | `User` | `{clientId:1, createdAt:-1}`, `{clientId:1, status:1, deletedAt:1}` |
| 29 | `RevokedToken` (`RevokedToken.js`) | `revokedtokens` | Revoked JWT SHA-256 blacklist | `tokenHash` (req), `userId`, `expiresAt` (req), `reason` (`logout\|password_change\|admin_revocation\|security_invalidation`), `revokedAt` | `User` | `tokenHash` (unique), TTL `expiresAt` (`expireAfterSeconds: 0`) |
| 30 | `RoutingSession` (`RoutingSession.js`) | `routing_sessions` | WebRTC secure routing session state | `taskId` (req), `nodeId` (req), `clientId` (req), `authTokenHash` (req, `select: false`), `authTokenExpiresAt`, `status` (`created\|negotiating\|active\|recovering\|completed\|failed\|expired`), `expiresAt`, `maxActiveDurationMs` (`1800000`), `sdpOffer`/`sdpAnswer`, `iceCandidateCount`, `recoveryAttempts` (max `3`), `iceRestartCount`, `dcOpenedAt`, `dcMessageCount`, `stateHistory[]`, `closeReason` (14-enum) | `TestingTask`, `NodeDevice`, `User` | `{taskId:1, nodeId:1}`, TTL `endedAt` (`604800s` / 7d sparse) |
| 31 | `ScreenshotArtifact` (`ScreenshotArtifact.js`) | `screenshot_artifacts` | Private PNG artifacts for page inspect | `artifactId` (32-hex req), `taskId`, `clientId`, `nodeId`, `routingSessionId`, `taskResultId`, `contentType` (`image/png`), `sizeBytes` (1..2 MiB), `sha256` (64-hex), `width` (1..3840), `height` (1..4320), `storageProvider`, `storageKey` (`select: false`), `status` (7-enum `'pending'`), `uploadGrantHash` (`select: false`), `uploadGrantExpiresAt`, `expiresAt` | `TestingTask`, `User`, `NodeDevice`, `RoutingSession`, `TaskResult` | `artifactId` (unique), `{taskId:1}` (unique partial active), `{status:1, expiresAt:1}` |
| 32 | `SslCertificateMonitor` (`SslCertificateMonitor.js`) | `sslcertificatemonitors` | Scheduled SSL/TLS certificate monitors | `clientId` (req), `clientRequestKey`, `requestHash`, `targetUrl` (req), `hostname` (req lowercase), `targetRegion` (req), `warningDays` (30, 1..90), `intervalMinutes` (5..1440), `maxRuns` (1..500), `perRunCredits`, `creditBudget`, `availableCredits`, `inFlightCredits`, `spentCredits`, `refundedCredits`, `warningRuns`, `status` (5-enum `'active'`), `baselineFingerprintSha256`, `lastFingerprintSha256`, `lastIssuer`, `lastSubject`, `lastValidFrom`/`To`, `lastDaysRemaining`, `lastTlsProtocol`, `lastTlsHandshakeMs`, `lastTrusted`, `lastCertificateStatus` (7-enum `'pending'`), `certificateChanged` | `User` | `{status:1, nextRunAt:1}`, `{clientId:1, createdAt:-1}`, `{clientId:1, clientRequestKey:1}` (unique partial string) |
| 33 | `SslCertificateRun` (`SslCertificateRun.js`) | `sslcertificateruns` | Per-check SSL/TLS observations | `monitorId` (req), `clientId` (req), `sequence` (>=1), `taskId` (req), `status` (`queued\|running\|completed\|failed\|cancelled`), `certificateStatus` (`valid\|expiring_soon\|expired\|untrusted\|changed\|failed\|null`), `trusted`, `subject`, `issuer`, `fingerprintSha256`, `previousFingerprintSha256`, `fingerprintChanged`, `issuerChanged`, `validFrom`, `validTo`, `daysRemaining`, `tlsProtocol`, `tlsHandshakeMs`, `nodeRegion`, `creditsCharged` | `SslCertificateMonitor`, `User`, `TestingTask` | `taskId` (unique), `{monitorId:1, sequence:1}` (unique) |
| 34 | `TaskResult` (`TaskResult.js`) | `taskresults` | Immutable settled execution evidence | `taskId` (req), `nodeId` (req), `clientId` (req), `nodeUserId` (req), `serviceType` (req), `targetUrl` (req), `success`, `successRate` (0..100), `latencyMs`, `packetLoss`, `bandwidthUsedMB`, `statusCode`, `provenance` (5-enum), `resultData` (Mixed), `targetRegion`, `observedExitCountry`/`Code`, `observedNodeIp`, `publicFetch`, `browserPageInspect`, `sslCheck`, `intelligenceFetch`, `completedAt` | `TestingTask`, `NodeDevice`, `User` | `{taskId:1, nodeId:1}` (unique), `{provenance:1, completedAt:-1}` |
| 35 | `TaskSession` (`TaskSession.js`) | `tasksessions` | Per-task session logs & status | `taskId` (req), `clientId` (req), `nodeId` (req), `sessionToken` (req), `status` (`created\|running\|completed\|failed`), `bandwidthUsedMB`, `latencyMs`, `logs[]` | `TestingTask`, `User`, `NodeDevice` | `_id` |
| 36 | `TestingTask` (`TestingTask.js`) | `testingtasks` | Client & monitor execution tasks | `clientId` (req), `clientRequestKey`, `requestHash`, `targetUrl` (req), `method` (`GET`), `serviceType` (8-enum req), `maxPageBytes` (1 KiB..4 MiB), `targetRegion` (req), `browserPageInspect`, monitor/project refs (`regionalUptime*`, `contentChange*`, `ecommerce*`, `sslCertificate*`, `intelligence*`), `executionLimit` (req), `estimatedCost` (req), `pricingSnapshot`, `assignedNodeId`, `status` (7-enum `'pending'`), `resultSummary`, `clientRating` (1..5) | `User`, `NodeDevice`, Monitors, `ResearchProject`, `CrawlFrontierItem` | `{clientId:1, clientRequestKey:1}` (unique partial string), field indexes |
| 37 | `TopUpRequest` (`TopUpRequest.js`) | `topuprequests` | Manual credit top-up submissions | `userId` (req), `amount` (req >=1), `paymentMethod` (`bank_transfer\|easypaisa\|jazzcash`), `referenceNumber` (req), `referenceKey` (req), `proofMime` (`image/jpeg\|image/png\|application/pdf`), `proofSize` (req), `proofData` (Buffer `select: false`), `status` (`pending\|approved\|rejected`), `adminNote`, `reviewedBy`, `reviewedAt` | `User` | `referenceKey` (unique), `userId`, `status` |
| 38 | `User` (`User.js`) | `users` | Core user accounts & OTP state | `name` (req), `email`, `phone`, `verificationMethod` (`email\|sms`), `password` (req), `role` (`node_participant\|platform_client\|admin\|both` req), `profileImage`, `status` (`active\|blocked\|restricted`), `authorizationVersion` (`0`), `isVerified` (`false`), `signupOtpHash`/`Expires`, `resetOtpHash`/`Expires`, `otpAttempts` (`0`), `otpLockedUntil`, `lastOtpSentAt` (`autoIndex: false`) | — | `identity_email_unique` (partial string), `identity_phone_unique` (partial `verificationMethod:'sms'`) |
| 39 | `Wallet` (`Wallet.js`) | `wallets` | User credit balances | `userId` (req), `balance` (`0`), `earnedCredits` (`0`), `withdrawableCredits` (`0`, min `0`), `spentCredits` (`0`) | `User` | `userId` (unique) |
| 40 | `WithdrawalRequest` (`WithdrawalRequest.js`) | `withdrawalrequests` | Node credit payout requests | `userId` (req), `requestKey`, `amount` (req >=1), `method` (`bank_transfer\|easypaisa\|jazzcash`), `accountDetails` (req `select: false`), `status` (`pending\|approved\|rejected\|processed`), `adminNote`, `reviewedBy`, `reviewedAt`, `processedBy`, `processedAt` | `User` | `requestKey` (unique sparse), `userId`, `status` |

---

## 18. REST API, Socket.IO Events, and WebRTC Protocol

### 18.1 Health & System Endpoints (`server.js`, `routes/healthRoutes.js`)
| Method | Endpoint | Description | Authorized Roles | Request Params | Response Structure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/` | Root status banner | Public | — | `{ message, status, plane }` |
| `GET` | `/api/health` | Legacy health & connected socket count | Public | — | `{ status, timestamp, executionPlane: { socketServer, connectedNodesCount } }` |
| `GET` | `/health/live` | Liveness probe | Public | — | `{ status: "alive", uptimeSeconds, timestamp }` |
| `GET` | `/health/ready` | Readiness probe (Mongo, transactions, Socket.IO, Redis, ML) | Public | — | `200` or `503` `{ status, checks, timestamp }` |

### 18.2 Authentication & User Management (`routes/authRoutes.js`, `routes/userRoutes.js`)
| Method | Endpoint | Description | Authorized Roles | Request Params / Body | Response Structure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register account & issue email OTP | Public (`registerRateLimiter`) | `{ name, email, password, role, phone?, verificationMethod? }` | `201` `{ message, userId, verificationMethod, devOtp? }` |
| `POST` | `/api/auth/verify-signup-otp` | Verify 6-digit OTP & create `Wallet` | Public (`checkOtpAttempts`) | `{ email\|identifier, otp }` | `200` `{ token, user }` |
| `POST` | `/api/auth/resend-signup-otp` | Resend signup OTP (60s cooldown) | Public (`checkResendCooldown`) | `{ email\|identifier }` | `200` `{ message, devOtp? }` |
| `POST` | `/api/auth/login` | Authenticate & return JWT | Public (`loginRateLimiter` + lockout) | `{ email\|identifier, password }` | `200` `{ token, user }` |
| `POST` | `/api/auth/forgot-password` | Request password-reset OTP | Public (`forgotPasswordRateLimiter` + cooldown) | `{ email\|identifier }` | `200` `{ message, devOtp? }` |
| `POST` | `/api/auth/verify-reset-otp` | Check reset OTP validity | Public (`checkOtpAttempts`) | `{ email\|identifier, otp }` | `200` `{ valid: true }` |
| `POST` | `/api/auth/reset-password` | Reset password & bump `authorizationVersion` | Public (`checkOtpAttempts`) | `{ email\|identifier, otp, newPassword }` | `200` `{ message }` |
| `POST` | `/api/auth/logout` | Revoke JWT in `RevokedToken` & disconnect sockets | Bearer token (header/body) | — | `200` `{ message }` |
| `GET` | `/api/auth/me` | Fetch current sanitized user | Any authenticated (`protect`) | — | `200` `{ user }` |
| `GET` | `/api/users/profile` | Get own profile | Any authenticated | — | `200` `{ user }` |
| `PUT` | `/api/users/profile` | Update name, phone, or PNG/JPEG photo | Any authenticated | `{ name?, phone?, profileImage?, photo? }` | `200` `{ user }` |
| `PUT` | `/api/users/change-password` | Change password & revoke existing tokens | Any authenticated | `{ oldPassword, newPassword }` | `200` `{ message }` |
| `PUT` | `/api/users/role` | Change role (`node_participant`/`platform_client`/`both`) | Any non-admin authenticated | `{ role, password, confirm: true }` | `200` `{ user, message }` |

### 18.3 Node & Session Management (`routes/nodeRoutes.js` at `/api/node` and `/api/nodes`; `routes/sessionRoutes.js` at `/api/sessions`)
| Method | Endpoint | Description | Authorized Roles | Request Params / Body | Response Structure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/node/availability` | Live verified region node availability | `platform_client`, `both`, `admin` | Query: `regions?` | `{ regions[], summary }` |
| `GET` | `/api/node/evidence` | Node completed tasks, sessions & rewards | `node_participant`, `both`, `admin` | Query: `limit?` | `{ tasks[], sessions[], summary }` |
| `GET` | `/api/node/egress-echo` | Inspect server-observed IP & MMDB country | `node_participant`, `both`, `admin` | — | `{ observedIp, countryCode, countryName, verifiable }` |
| `POST` | `/api/node/verify-egress` | Authoritative server HTTP egress verification | `node_participant`, `both`, `admin` | `{ observedPublicIp?, networkType?, externalVpnActive? }` | `{ verified, countryResolved, node }` |
| `POST` | `/api/node/network-state` | Report network switch (clears egress verification) | `node_participant`, `both`, `admin` | `{ networkType, externalVpnActive? }` | `{ cleared, node }` |
| `GET` | `/api/node/dashboard` | Node dashboard metrics, quota & session | `node_participant`, `both`, `admin` | — | `{ node, activeSession, metrics, wallet }` |
| `POST` | `/api/node/register` | Register node device | `node_participant`, `both`, `admin` | `{ deviceName, deviceId?, deviceFingerprint?, bandwidthLimitMB?, uploadSpeedCapMbps?, downloadSpeedCapMbps?, maxConcurrentTasks? }` | `201` `{ node }` |
| `GET` | `/api/node/my-node` | Fetch owner's `NodeDevice` | `node_participant`, `both`, `admin` | — | `{ node }` |
| `PUT` | `/api/node/settings` | Update caps when `currentActiveTasks === 0` | `node_participant`, `both`, `admin` | `{ bandwidthLimitMB?, uploadSpeedCapMbps?, downloadSpeedCapMbps?, maxConcurrentTasks? }` | `200` `{ node }` |
| `POST`/`PUT` | `/api/node/start` | Start `ParticipationSession` & set `active` | `node_participant`, `both`, `admin` | — | `{ node, session }` |
| `POST`/`PUT` | `/api/node/stop` | Drain (`draining`) or stop (`inactive`) | `node_participant`, `both`, `admin` | — | `{ node, session }` |
| `PUT` | `/api/node/pause` / `resume` | Pause or resume participation | `node_participant`, `both`, `admin` | — | `{ node, session }` |
| `GET` | `/api/node/session/current` | Current active session telemetry | `node_participant`, `both`, `admin` | — | `{ session, networkQuality, assignedTask }` |
| `GET` | `/api/node/transactions` | Node participant credit earnings | `node_participant`, `both`, `admin` | — | `{ balance, transactions[] }` |
| `GET` | `/api/node/assigned-task` | Currently assigned `TestingTask` | `node_participant`, `both`, `admin` | — | `{ task }` |
| `GET`/`POST` | `/api/node/api-key` & `/api-key/regenerate` | Retrieve or rotate `nsk_live_` key | `node_participant`, `both`, `admin` | — | `{ apiKey }` |
| `GET` | `/api/node/telemetry`, `/heartbeats`, `/bandwidth-usage` | Historical node metrics | `node_participant`, `both`, `admin` | Query: `limit?` | `{ telemetry[] / heartbeats[] / bandwidthUsage[] }` |
| `GET` | `/api/sessions/task/:taskId`, `/api/sessions/:id` | Read `TaskSession` (owner/assigned node/admin) | Any authenticated (scoped) | Path `taskId` / `id` | `{ session }` |
| `PUT` | `/api/sessions/:id/start` & `/complete` | Legacy dev-only session mutation (`410` in prod) | `developmentOnly` + `node_participant`, `admin` | Path `id` | `{ session }` or `410` |

### 18.4 Tasks, Artifacts & Monitors (`routes/taskRoutes.js`, `routes/*MonitorRoutes.js`)
| Method | Endpoint | Description | Authorized Roles | Request Params / Body | Response Structure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/tasks/capabilities` | Feature flags for task/monitor types | `platform_client`, `both` | — | `{ publicDataFetchEnabled, browserPageInspectEnabled, regionalUptimeMonitorEnabled, contentChangeMonitorEnabled, ecommerceMonitorEnabled, sslCertificateMonitorEnabled }` |
| `GET` | `/api/tasks/service-status` | Detailed service & scheduler status | `platform_client`, `both`, `admin` | — | `{ services }` |
| `GET` | `/api/tasks/client/dashboard` | Client summary stats & recent tasks | `platform_client`, `both` | — | `{ stats, recentTasks, wallet }` |
| `POST` | `/api/tasks/` | Submit validated `GET` task (`validateTaskSubmission`) | `platform_client`, `both` | `{ targetUrl, serviceType, targetRegion, executionLimit, browserPageInspect? }` + `Idempotency-Key?` | `201` `{ task, pricing }` |
| `POST` | `/api/tasks/estimate` | Dynamic credit price estimate | `platform_client`, `both` | `{ targetRegion, executionLimit }` | `{ availability, quote }` |
| `GET` | `/api/tasks/my-tasks` & `/api/tasks/results` | Client's tasks or settled evidence | `platform_client`, `both` | Query: `serviceType?`, `limit?` | `{ tasks[] }` / `{ results[] }` |
| `GET` | `/api/tasks/:id` | Task details + `TaskResult` (scoped) | Owner, assigned node, or `admin` | Path `id` | `{ task, result }` |
| `GET` | `/api/tasks/:id/report.csv` | CSV execution report (scoped) | Owner or `admin` | Path `id` | `text/csv` attachment |
| `POST` | `/api/tasks/:id/rating` | Rate assigned node (1–5) | `platform_client`, `both` (owner) | `{ rating, comment? }` | `201` `{ task }` |
| `POST`/`PUT`/`GET` | `/api/tasks/:id/browser-artifacts/*` | Screenshot upload grant, PNG raw PUT, owner GET | Node (`POST`/`PUT`), Owner/Admin (`GET`) | Headers `X-NetShare-Artifact-Grant` | Grant / metadata / `image/png` |
| `POST`/`PUT`/`GET` | `/api/tasks/:id/document-artifacts/*` | Document upload grant, raw PUT (`<=4 MiB`), owner GET | Node (`POST`/`PUT`), Owner/Admin (`GET`) | Headers `X-NetShare-Artifact-Grant` | Grant / metadata / binary document |
| `PUT` | `/api/tasks/:id/start`, `/complete`, `/fail` | Legacy dev-only task mutations (`410` in prod) | `developmentOnly` + `node_participant`, `both`, `admin` | Path `id` | `410` in prod |
| `POST`/`GET`/`PUT`/`DELETE` | `/api/uptime-monitors/*` (`/`, `/:id`, `/:id/pause`, `/:id/resume`, `/:id`) | Regional Uptime Monitor CRUD & lifecycle | `platform_client`, `both` | `Idempotency-Key`, `{ targetUrl, targetRegion, expectedStatusCode, intervalMinutes, maxRuns, creditBudget }` | `{ monitor, runs[] }` |
| `POST`/`GET`/`PUT`/`DELETE` | `/api/content-change-monitors/*` | Content Change Monitor CRUD & lifecycle | `platform_client`, `both` | `Idempotency-Key`, `{ targetUrl, targetRegion, intervalMinutes, maxRuns, creditBudget }` | `{ monitor, runs[] }` |
| `POST`/`GET`/`PUT`/`DELETE` | `/api/ecommerce-monitors/*` (`+ /:id/history`) | E-commerce Monitor CRUD, history & lifecycle | `platform_client`, `both` | `Idempotency-Key`, `{ productName, productUrl, targetRegion, priceFieldPath, stockFieldPath?, currency, intervalMinutes, maxRuns, creditBudget }` | `{ monitor, observations[] }` |
| `POST`/`GET`/`PUT`/`DELETE` | `/api/ssl-monitors/*` (`+ /:id/history`) | SSL Certificate Monitor CRUD, history & lifecycle | `platform_client`, `both` | `Idempotency-Key`, `{ targetUrl, targetRegion, warningDays, intervalMinutes, maxRuns, creditBudget }` | `{ monitor, runs[] }` |

### 18.5 Wallet, Marketplace & Safepay Webhooks (`routes/walletRoutes.js`, `marketplaceRoutes.js`, `paymentWebhookRoutes.js`)
| Method | Endpoint | Description | Authorized Roles | Request Params / Body | Response Structure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/wallet/` | Wallet balance, earned, withdrawable, spent | Any authenticated | — | `{ wallet, eligibleWithdrawableCredits }` |
| `GET` | `/api/wallet/transactions` & `/:id` | Paginated transactions & single detail | Any authenticated (scoped) | Query: `page?`, `limit?`, `category?`, `type?`, `status?`, `search?`, `from?`, `to?` | `{ transactions[], pagination }` / `{ transaction }` |
| `GET`/`POST` | `/api/wallet/top-ups` | List or submit manual top-up w/ proof | Any authenticated | `{ amount, paymentMethod, referenceNumber, proofMime, proofBase64 }` | `{ requests[] }` / `201` `{ request }` |
| `GET`/`POST` | `/api/wallet/withdrawals` | List or submit idempotent withdrawal | `node_participant`, `both` (`POST`); any (`GET`) | `{ amount, method, accountDetails, requestKey? }` | `{ requests[] }` / `201` `{ request }` |
| `POST` | `/api/wallet/demo-credit` | Dev-only demo funding (`410` in prod) | `developmentOnly` + `admin` | `{ userId?, amount }` | `410` in prod |
| `GET` | `/api/marketplace/products` & `/:id` | Browse store catalog (vault secrets stripped) | Any authenticated | Query: `category?`, `search?` | `{ products[] }` / `{ product }` |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/marketplace/cart`, `/cart/items`, `/cart/items/:itemId` | Cart CRUD (`allowRoles` excludes `admin`) | `node_participant`, `platform_client`, `both` | `{ productId, quantity, configSnapshot? }` | `{ cart, summary }` |
| `POST` | `/api/marketplace/checkout` | Initiate Safepay PKR hosted checkout | `node_participant`, `platform_client`, `both` | `Idempotency-Key?`, `{ successUrl?, cancelUrl? }` | `{ order, checkoutUrl, trackerToken }` |
| `POST` | `/api/marketplace/checkout-credits` & `/orders` | Atomic wallet-credit checkout / direct order | `node_participant`, `platform_client`, `both` | `Idempotency-Key?`, `{ productId?, quantity? }` | `201` `{ order, wallet }` |
| `GET`/`POST` | `/api/marketplace/my-orders`, `/orders/:id`, `/:id/verify`, `/:id/retry`, `/:id/cancel`, `/:id/receipt` | Order list, detail, Safepay verify/retry/cancel, `.txt` receipt | Owner (`verify`/`receipt`/`orders/:id` also `admin`) | Path `id` | `{ orders[] }` / `{ order }` / text receipt |
| `POST` | `/api/payments/safepay/webhook` | Raw-body HMAC-SHA512 Safepay webhook | Public + `X-SFPY-SIGNATURE` | Raw JSON Buffer (`2mb` max) | `200` `{ received, status }` |
| `GET`/`POST`/`PUT`/`DELETE` | `/api/marketplace/admin/*` | Admin product CRUD, vault inventory, orders, analytics, `/reconcile`, `/deliver`, `/status` | `admin` | Product/inventory/deliverable payloads | `{ products / orders / analytics / order }` |

### 18.6 Intelligence, AI Agent, Operations & Admin (`routes/intelligenceRoutes.js`, `operationsRoutes.js`, `adminRoutes.js`)
- **Intelligence & AI Agent (`/api/intelligence/*`, `platform_client` & `both` — 48 endpoints):**
  - Workspace & metadata: `GET /dashboard`, `GET /alerts`, `GET /ai/health`, `POST /ai/verify`, `GET /tools` (37 tools), `GET /services`, `POST /service-insights`, `GET /public-fetch/library`.
  - Projects & evidence: `GET|POST /projects`, `POST /projects/from-result`, `GET|PATCH|DELETE /projects/:id`, `GET /projects/:id/evidence`, `GET /projects/:id/data-layer`, `PUT /projects/:id/auto-approve`, `PATCH /projects/:id/schedule`, `PUT /projects/:id/links/selection`, `GET /projects/:id/documents/:docId`, `GET /projects/:id/search`, `GET /projects/:id/compare`.
  - Approvals: `POST /projects/:id/approvals`, `POST /approvals/:approvalId/{approve,reject,cancel}`.
  - Universal AI Agent (`/agent/*`): `GET|POST /agent/sessions`, `GET|PATCH|DELETE /agent/sessions/:sessionId`, `POST /agent/sessions/:sessionId/exports`, `POST /agent/plan`, `POST /agent/ask`, `POST /agent/ask/stream` (SSE), `POST /agent/cancel`, `POST /agent/suggest-projects`, `POST /agent/tools/:toolName`.
  - Project AI Agent (`/projects/:id/agent/*`): `POST /agent/plan`, `POST /agent/ask`, `POST /agent/ask/stream` (SSE), `POST /agent/sessions`, `POST /agent/cancel`, `POST /agent/resume`, `POST /agent/tools/:toolName`.
  - Exports: `POST /projects/:id/exports`, `GET /exports`, `GET /exports/:exportId/download`.
- **Disputes & Notifications (`/api/disputes`, `/api/notifications`, `protect`):**
  - `GET|POST /api/disputes/`, `GET /api/notifications/`, `GET /api/notifications/unread-count`, `PUT /api/notifications/read-all`, `PUT /api/notifications/:id/read`.
- **Admin (`/api/admin/*`, `admin` only — 37 endpoints across `adminRoutes.js` + `adminOperationsRoutes`):**
  - Platform: `GET /dashboard`, `GET /telemetry/observability`, `GET /users`, `GET /users/:id`, `PUT /users/:id/{block,restrict,unblock}`, `GET /nodes`, `POST /nodes/geoip-reload`, `GET /tasks`, `GET /monitors`, `GET /monitors/:kind/:id`, `PUT /monitors/:kind/:id/{pause,resume,cancel}`, `GET /transactions`, `GET /logs`.
  - Payments: `GET /payments/top-ups`, `GET /payments/top-ups/:id/proof`, `POST /payments/top-ups/:id/{approve,reject}`, `GET /payments/withdrawals`, `POST /payments/withdrawals/:id/{approve,reject,process}`.
  - Intelligence Oversight: `GET /intelligence/overview`, `GET /intelligence/ai-health`, `POST /intelligence/ai-health/check`, `GET /intelligence/projects/:id`, `POST /intelligence/projects/:id/{pause,cancel}`.
  - Operations: `GET /alerts`, `PUT /alerts/:id/review`, `GET /reports`, `GET /reports/export`, `GET /disputes`, `PUT /disputes/:id/review`.

### 18.7 Socket.IO Events and WebRTC DataChannel Message Types
- **Socket.IO Node $\rightarrow$ Server:** `heartbeat`, `telemetry_update`, `node:network_changed`, `secure_route:answer`, `secure_route:ice_candidate`, `webrtc:offer`, `webrtc:answer`, `webrtc:ice_candidate`, `webrtc:ice_restart`, `webrtc:dc_message`, `webrtc:close`.
- **Socket.IO Server $\rightarrow$ Node / Client / Admin:** `node_connect_ack`, `heartbeat_ack`, `node:egress_reverify_required`, `auth_revoked`, `secure_route:offer`, `secure_route:ice_candidate`, `secure_route:settled`, `secure_route:error`, `webrtc:offer`, `webrtc:answer`, `webrtc:ice_candidate`, `webrtc:ice_restart`, `webrtc:dc_message`, `webrtc:token_refresh`, `webrtc:closed`, `webrtc:error`, `node_status_change`, `global_node_status`, `availability_updated`, `connected_nodes_snapshot`, `task_started_event`, `task_completed_event`, `task:status`, `wallet:updated`, `order:updated`, `monitor:updated`, `notification:new`, `intelligence:agent_activity`.
- **WebRTC DataChannel `'netshare-control'` v1 Messages:** `task_request` (backend $\rightarrow$ node), `task_result` (node $\rightarrow$ backend), `ack` (bidirectional), `ping` / `pong`, `chunk` (`{ groupId, index, total, data }`), `close` (`{ reason }`).

---

## 19. System Security

- **Authentication & Authorization:** `bcryptjs` (cost 10), `HS256` JWTs with `jti` and `authorizationVersion`, MongoDB `RevokedToken` blacklist (failing closed `503`), `otpProtection.js` (5 failed attempts -> 15-min lockout, 60s resend cooldown, `crypto.randomInt` + SHA-256 + `timingSafeEqual`), `allowRoles()`, and strict owner scoping on tasks, monitors, wallets, orders, artifacts, projects, and sessions.
- **Encryption & Transport Integrity:** WebRTC DataChannel uses mandatory DTLS/SCTP encryption; Safepay webhooks verify `X-SFPY-SIGNATURE` via timing-safe HMAC-SHA512/256 on untouched raw buffers (`express.raw`); `helmet` security headers and origin-allowlisted CORS (`server.js`).
- **Task Restrictions, Destination Validation & SSRF Prevention:**
  - `GET`-only enforcement (`HEAD` allowed in `TrafficPolicy` validation only; `validateTaskSubmission` requires `GET`). `ad_verification` and uncontained browser inspection remain rejected/gated.
  - `targetValidationService.validateTarget` strips/rejects URL credentials and sensitive query keys, restricts ports (`80, 443, 8080, 8443` general; `443` strict for `PUBLIC_DATA_FETCH`/monitors/`SSL_CERTIFICATE_CHECK`), blocks `.localhost/.local/.internal/.lan/.home/.onion`, blocks private/loopback/CGNAT/link-local/metadata IPv4 & IPv6 + IPv4-mapped IPv6, performs fail-closed DNS lookup (`dns.lookup(..., { all: true })`), and re-validates redirects (`validateRedirect`).
  - Both Flutter Dart executors and `NetShareVpnService.kt` re-enforce public IPv4 validation, pin sockets to TUN-installed `/32` IPs, and reject non-authorized destinations/ports inside the user-space TUN forwarder.
- **Rate Limiting, Request Limits & Replay Prevention:**
  - In-memory IP rate limiters (`securityMiddleware.js`): global `120 req/min`, register `15/15m`, login `30/15m` + `5` failed login lockout per `${ip}:${email}`, forgot-password `10/15m`.
  - Body limits: `10 MB` JSON (`2 MB` raw webhooks, `<= 2 MB` image proofs/avatars/screenshots, `<= 4 MiB` intelligence docs, `<= 20 MiB` exports).
  - Replay prevention: `RevokedToken`, WebRTC `seenMessages` (`500` `msgId`s), Flutter `_executedTaskIds`, `CreditTransaction.idempotencyKey`, `TestingTask`/`Monitor` `clientRequestKey`, `PaymentEvent.eventId`, and `CollectionApproval.executionIdempotencyKey`.
- **Financial Integrity & Production Guard:** MongoDB replica-set ACID transactions required in `production`; `productionGuard.js` returns HTTP `410` on legacy `/tasks/:id/{start,complete,fail}`, `/sessions/:id/{start,complete}`, and `/wallet/demo-credit`. `validateProductionSecurityConfig()` aborts startup in `production` if `JWT_SECRET < 32` chars, uses known defaults, or enables dev OTP bypass.
- **AI Security & Android Consent:** Untrusted web content is HTML/tag-sanitized and isolated inside `<UNTRUSTED_WEB_EVIDENCE>`; Category B tools cannot trigger paid Category A collection (`TOOL_BOUNDARY_VIOLATION`); `detectPromptInjectionCollectionRisk()` prevents off-scope paid crawls; Android requires explicit user disclosure acceptance + `VpnService.prepare` OS consent before `NetShareVpnService` runs.
- **Sensitive Data Protection:** `publicUser()` strips passwords/OTPs; `select: false` hides `authTokenHash`, `storageKey`, `uploadGrantHash`, `proofData`, `accountDetails`, and `digitalInventory`; Pino logger redacts secrets and `geoIpService.anonymizeIp` masks logged IPs.

---

## 20. Deployment and Environment Configuration

| Environment | Status | Configuration & Architecture |
| :--- | :--- | :--- |
| **Local Development** | **Implemented & Actively Run** | Backend (`npm run dev` on `:8000`), React/Vite (`:5173`), local MongoDB `8.2` (`netshareLocalRs` on `:27017`), optional Python ML (`:5001`), optional Redis (`:6379`) with automatic `InMemoryQueue` fallback. `docker-compose.dev.yml` also defines Mongo `7.0`, Redis `7`, and Backend. |
| **USB & ADB Reverse (Android Dev)** | **Implemented & Previously Tested on OPPO CPH2725** | `scripts/netshare-demo-connect.ps1` and `run_mobile_usb.bat` configure `adb reverse tcp:8000 tcp:8000`; Flutter builds with `--dart-define=NETSHARE_ENV=usb` targeting `http://127.0.0.1:8000/api`. Note: backend intentionally blocks `egressVerified` over `127.0.0.1` (`local_loopback`). |
| **Cloudflare Tunnel (Public HTTPS Testing)** | **Documented / Configured Option (Not Active in Current Session)** | Documented in `docs/operations/public-https-test-environment.md`: `cloudflared` terminates public HTTPS and forwards `/api`, `/health`, `/socket.io` to `127.0.0.1:8000` with backend `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS=127.0.0.1,::1` so real Android cellular/Wi-Fi egress IPs reach GeoIP verification. |
| **Staging & Production Compose** | **Configured & Statically Validated (41/41); Container Runtime Not Executed Here** | `docker-compose.staging.yml` (`mongo:7.0` `rs0` + `keyfile`, `redis:7-alpine`, `ml-service`, `backend`, `frontend` `nginx:alpine` on `127.0.0.1:3000:80`) and `docker-compose.yml` (`mongo:8.2` `rs0`). `netshare-backend/Dockerfile` (`node:24-bookworm-slim`), `netshare-frontend/Dockerfile`, `ml-service/Dockerfile`, `deployment/mongo-start.sh`, `deployment/mongo-init.js`. |
| **Android APK Generation** | **Configured (`build.gradle.kts`)** | Debug ARM64 APK compiled via `flutter build apk --debug --target-platform android-arm64`; release builds enforce signing config (`key.properties` or env vars) and fail if missing. |
| **Hosted Cloud Deployment (Backend/Frontend/Managed DB)** | **Not Deployed in Repo** | No live external cloud hosting provider URLs or managed Atlas/cloud deployments are configured as active production endpoints in the repository. |

- **Key Environment Variables (Names Only — No Secret Values):**
  - **Backend (`netshare-backend/.env.example` & `.env.staging.example`):** `NODE_ENV`, `PORT`, `MONGO_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `FRONTEND_URL`, `CORS_ORIGINS`, `TRUST_PROXY`, `TRUSTED_PROXY_IPS`, `SMTP_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `ML_SERVICE_URL`, `ML_TIMEOUT_MS`, `ENABLE_ML_ALLOCATION`, `ENABLE_ML_SHADOW_EVALUATION`, `ML_CIRCUIT_BREAKER_THRESHOLD`, `ML_CIRCUIT_BREAKER_COOLDOWN_MS`, `WEBRTC_STUN_URLS`, `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL`, `WEBRTC_ICE_TIMEOUT_MS`, `WEBRTC_DC_OPEN_TIMEOUT_MS`, `WEBRTC_IDLE_TIMEOUT_MS`, `WEBRTC_MAX_ICE_RESTARTS`, `GEOIP_MMDB_PATH`, `EGRESS_COUNTRY_MAX_AGE_MS`, `PUBLIC_DATA_FETCH_ENABLED`, `BROWSER_PAGE_INSPECT_ENABLED`, `REGIONAL_UPTIME_MONITOR_ENABLED`, `CONTENT_CHANGE_MONITOR_ENABLED`, `ECOMMERCE_MONITOR_ENABLED`, `SSL_CERTIFICATE_MONITOR_ENABLED`, `INTELLIGENCE_ENABLED`, `AI_PROVIDER`, `AI_MODEL`, `AI_BASE_URL`, `AI_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `AI_FALLBACK_PROVIDER`, `AI_FALLBACK_MODEL`, `AI_FALLBACK_BASE_URL`, `AI_FALLBACK_API_KEY`, `AI_QUOTA_COOLDOWN_MS`, `AI_TIMEOUT_MS`, `AI_MAX_RETRIES`, `AI_MAX_TOOL_ROUNDS`, `AI_MAX_RUN_MS`, `AI_MAX_LLM_REQUESTS_PER_RUN`, `AI_MAX_CONTEXT_CHARS`, `SAFEPAY_ENV`, `SAFEPAY_HOST`, `SAFEPAY_API_KEY`, `SAFEPAY_SECRET_KEY`, `SAFEPAY_WEBHOOK_SECRET`, `SAFEPAY_SUCCESS_URL`, `SAFEPAY_CANCEL_URL`, `SCREENSHOT_STORAGE_PROVIDER`, `LOG_LEVEL`.
  - **Frontend (`netshare-frontend/.env.example`):** `VITE_API_BASE_URL`, `VITE_SOCKET_URL`.
  - **Configuration Gap Note:** Neither `docker-compose.yml` nor `docker-compose.staging.yml` explicitly sets `SMTP_ENABLED=true` or `TRUST_PROXY=true`/`TRUSTED_PROXY_IPS`, so staging/production deployments using those templates must inject them in environment config for OTP emails and Nginx client IP forwarding to operate.
