# NetShare — Staging Deployment, CI/CD & Operational Engineering Guide

## 1. Overview & System Architecture

NetShare is a distributed bandwidth and edge proxy platform comprising four primary components:
1. **Control & Execution Plane (`netshare-backend`)**: Node.js/Express API, WebSocket/Socket.IO signaling, WebRTC negotiation, and transaction settlement engine.
2. **Client & Admin Web Console (`netshare-frontend`)**: React 19 / Vite single-page application served via Nginx reverse proxy.
3. **Node Ranking Engine (`ml-service`)**: Python 3.12 / Flask microservice implementing synthetic-trained and benchmarked Random Forest suitability ranking. (Analytical ranking remains the primary default).
4. **Mobile Node Agent (`Netshare/netshare_node_app`)**: Flutter 3.41 / Dart 3.11 mobile client running foreground VPN services on Android.

---

## 2. CI/CD Architecture (GitHub Actions)

The automated pipeline is defined in `.github/workflows/ci.yml` and triggers on `push`, `pull_request`, and `workflow_dispatch`.

```
┌────────────────────────────────────────────────────────────────────────┐
│                     GitHub Actions CI Pipeline                         │
├─────────────────┬─────────────────┬──────────────────┬─────────────────┤
│  backend-test   │ frontend-build  │ ml-service-test  │  flutter-test   │
│  (Node 24,      │  (Node 24,      │  (Python 3.12,   │  (Flutter,      │
│   Mongo+Redis)  │   Vite build)   │   pytest)        │   Dart analyze) │
└────────┬────────┴────────┬────────┴────────┬─────────┴────────┬────────┘
         │                 │                 │                  │
         └─────────────────┴────────┬────────┴──────────────────┘
                                    │
                         ┌──────────▼──────────┐
                         │   security-audit    │
                         │ (npm audit, secrets)│
                         └─────────────────────┘
```

### Pipeline Jobs Breakdown

| Job Name | Environment | Dependencies & Services | Verification Commands |
| :--- | :--- | :--- | :--- |
| **`backend-test`** | `ubuntu-latest`, Node.js 24 | MongoDB 7.0 container (replica set `rs0`), Redis 7-alpine container | `npm ci`, Pre-flight ACID transaction check, `npm test` (385 vitest tests) |
| **`frontend-build`** | `ubuntu-latest`, Node.js 24 | N/A | `npm ci`, `npm test` (38 tests), `npm run build` |
| **`ml-service-test`** | `ubuntu-latest`, Python 3.12 | Pytest, Scikit-learn, Joblib | `pip install -r requirements.txt pytest`, `python -m pytest -v` (17 tests) |
| **`flutter-analyze-and-test`** | `ubuntu-latest`, Java 21, Flutter Stable | Flutter SDK, OpenJDK 21 | `flutter pub get`, `flutter analyze --no-fatal-infos`, `flutter test` (143 tests) |
| **`android-kotlin-unit-test`** | `ubuntu-latest`, Java 21, Flutter Stable | Android SDK, OpenJDK 21 | `flutter pub get`, `./gradlew :app:testDebugUnitTest --no-daemon` |
| **`security-audit`** | `ubuntu-latest`, Node.js 24 | N/A | `npm audit --audit-level=critical` (backend & frontend), Git index secret exclusion check |

### Detailed CI Mechanisms

#### 2.1 MongoDB Replica Set Initialization & Transaction Readiness
Standard MongoDB CI service containers initialize as standalone nodes, which cannot process multi-document ACID transactions (`session.startTransaction()`). This causes transaction tests (`transactionConcurrency.test.js`, `walletSettlement.test.js`) to fail in automated pipelines.
NetShare solves this by launching a dedicated Docker container step in `backend-test`:
1. **Container Start**:
   `docker run -d --name mongodb -p 27017:27017 mongo:7.0 --replSet rs0 --bind_ip_all`
2. **Ping Polling**: Polls `mongosh --eval 'db.adminCommand({ ping: 1 }).ok'` until MongoDB is responsive.
3. **Replica Set Initiation**:
   ```javascript
   rs.initiate({
     _id: "rs0",
     members: [{ _id: 0, host: "127.0.0.1:27017" }]
   });
   ```
4. **Primary Election Polling**: Loops up to 30 seconds querying `db.hello().isWritablePrimary` until the single member is elected primary.
5. **Pre-flight ACID Transaction Assertion**: Executes a Node.js verification script starting a session, opening a transaction, creating a test document, and committing the transaction before running the full Vitest regression suite.

#### 2.2 Native Android Kotlin Unit Testing
While Flutter automated tests (`flutter test`) validate the Dart business logic and UI widgets, NetShare's native Android networking and VPN routing layers require native JVM verification:
* **Test File**: `Netshare/netshare_node_app/android/app/src/test/kotlin/com/example/netshare_node_app/TrafficPolicyTest.kt`
* **Execution**: `./gradlew :app:testDebugUnitTest --no-daemon`
* **Isolation**: By targeting `:app:testDebugUnitTest` directly, Gradle executes the application's Kotlin unit tests while avoiding evaluation of external Android plugin test tasks that encounter cross-drive path mismatches on Windows developer machines.

#### 2.3 Strict Security Auditing & Secret Exclusion
Masked audit commands (`|| true`) hide dangerous supply-chain vulnerabilities. The CI pipeline enforces an unmasked audit policy:
* **Zero Critical Vulnerabilities**: Runs `npm audit --audit-level=critical` on both backend and frontend.
* **Exit Code Handling**: If exit code is `1` (indicating critical vulnerabilities exist), the job fails immediately. Any non-zero exit code due to npm registry connectivity is logged with a descriptive diagnostic.
* **Secret Leak Inspection**: Uses `git ls-files --error-unmatch` to ensure no live `.env`, `.env.staging`, or `deployment/mongodb.keyfile` files are tracked in the Git repository index.

---

## 3. Local Development Setup & Running Automated Tests

### Prerequisites
* **Node.js**: v20+ (v24.15 recommended)
* **Python**: v3.11 or v3.12 with `pip`
* **Flutter**: v3.24+ (v3.41 stable recommended) with Android SDK 34+
* **MongoDB**: v7.0+ (running locally on port 27017)
* **Redis**: v7.0+ (optional; in-memory resilient fallback is active by default)

### Running All Automated Tests Locally

```powershell
# 1. Backend test suite (28 test suites, 385 tests)
Set-Location netshare-backend
npm test

# 2. Frontend test suite (38 tests)
Set-Location ../netshare-frontend
npm test

# 3. Python ML test suite (17 tests)
Set-Location ../ml-service
python -m pytest

# 4. Flutter test suite (143 tests)
Set-Location ../Netshare/netshare_node_app
flutter test

# 5. Flutter static analysis
flutter analyze
```

---

## 4. Production Build Verification

### Backend Verification
Verify module loading and configuration:
```powershell
Set-Location netshare-backend
node -e "Promise.all([import('./config/env.js'), import('./lib/logger.js'), import('./routes/healthRoutes.js')]).then(() => console.log('Backend OK'))"
```

### Frontend Production Bundle
```powershell
Set-Location netshare-frontend
npm run build
# Generates optimized static assets in netshare-frontend/dist/
```

### Python ML Service Model Readiness
```powershell
Set-Location ml-service
python -c "import joblib; m = joblib.load('models/node_ranker_v1.joblib'); print('Model OK:', type(m))"
```

### Flutter Android Debug APK Build
```powershell
Set-Location Netshare/netshare_node_app
flutter build apk --debug
# Outputs app-debug.apk in build/app/outputs/flutter-apk/
```

---

## 5. Staging Deployment Architecture

Staging uses a multi-container Docker deployment configured in `docker-compose.staging.yml`:

```
                           Internet / Client Devices
                                      │
                                      ▼
                      ┌───────────────────────────────┐
                      │    Nginx Ingress (Port 3000)   │
                      │  - Serves React Static Bundle │
                      │  - Proxies /api/              │
                      │  - Proxies /socket.io/ (WSS)  │
                      │  - Proxies /health/           │
                      └───────┬───────────────┬───────┘
                              │               │
                              │ (Internal)    │ (Internal)
                              ▼               ▼
                   ┌──────────────────┐    ┌─────────────────┐
                   │ Backend API      │    │ ML Service      │
                   │ (Express, :8000) │◄───┤ (Flask, :5001)  │
                   └───────┬──────────┘    └─────────────────┘
                           │
             ┌─────────────┴─────────────┐
             │                           │
             ▼                           ▼
    ┌─────────────────┐         ┌─────────────────┐
    │ MongoDB rs0     │         │ Redis Queue     │
    │ (Replica Set)   │         │ (BullMQ, :6379) │
    └─────────────────┘         └─────────────────┘
```

### Staging Deployment Procedure

1. **Configure Environment Secrets**:
   ```bash
   cp .env.staging.example .env.staging
   # Edit .env.staging with strong credentials:
   # - Set MONGO_ROOT_PASSWORD and MONGO_URI
   # - Set JWT_SECRET (min 32 characters, random base64)
   # - Set SMTP credentials for OTP authentication
   ```

2. **Generate MongoDB Replica Set Keyfile**:
   ```bash
   openssl rand -base64 756 > deployment/mongodb.keyfile
   chmod 400 deployment/mongodb.keyfile
   ```

3. **Deploy Containers**:
   ```bash
   docker compose -f docker-compose.staging.yml --env-file .env.staging up -d --build
   ```

4. **Verify Health & Readiness**:
   ```bash
   curl -i http://localhost:3000/health/live
   curl -i http://localhost:3000/health/ready
   ```

### 5.1 Static Pre-Flight Compose Validation (Docker-Less Environments)

When preparing deployments from developer machines that lack a local Docker daemon or Docker CLI (such as Windows development hosts without Docker Desktop), NetShare provides an automated pre-flight static validator: `scripts/preflight_staging_compose.py`.

Run static verification:
```powershell
python scripts/preflight_staging_compose.py
```

The script evaluates **41 automated structural, security, and networking assertions**:
1. **YAML Integrity**: Validates `docker-compose.staging.yml` syntax.
2. **Service Completeness**: Ensures `mongo`, `mongo-init`, `redis`, `ml-service`, `backend`, and `frontend` are present.
3. **Healthcheck Definitions**: Asserts active container health probes on all background daemons (`mongo`, `redis`, `ml-service`, `backend`).
4. **Network Isolation**: Verifies declaration and attachment to `netshare-staging-net`.
5. **Port Security**: Confirms that only the Nginx ingress (`frontend`) exposes host ports (port 3000). Backend, database, cache, and ML containers have zero host port mappings to prevent port sniffing on host interfaces.
6. **Volume & Storage Durability**: Asserts persistent named volumes `mongo_staging_data` and `redis_staging_data`.
7. **Secrets Validation**: Asserts top-level declaration of `mongodb_keyfile`.
8. **Environment Template Integrity**: Verifies all required staging variables are declared in `.env.staging.example`.
9. **Ingress Reverse Proxy Routing**: Asserts that `netshare-frontend/nginx.conf` properly defines reverse proxy rules for `/api/`, `/socket.io/` (with WebSocket upgrade headers), and `/health/`.

---

## 6. Health & Readiness Semantics

NetShare exposes two standard health probes:

### 1. Liveness Probe (`GET /health/live`)
* **Purpose**: Used by container orchestrators (Kubernetes / Docker) to detect hung processes.
* **Response**: HTTP 200 `{ "status": "alive", "uptimeSeconds": 1420 }`.

### 2. Readiness Probe (`GET /health/ready`)
* **Purpose**: Used by ingress load balancers to determine whether traffic can be routed to the instance.
* **Separation of Dependencies**:
  * **Required Dependencies**:
    * `mongodb`: Must be `'connected'`.
    * `socketIo`: Must be `'ready'`.
    * `config`: JWT secret must be valid (at least 32 characters in production).
    * `transactions`: In production, MongoDB must be a replica set (`rs0`) to permit ACID multi-document transactions.
  * **Optional Dependencies**:
    * `redis`: If unavailable, system operates in `'fallback_in_memory'` mode without failing readiness.
    * `mlService`: Analytical ranking is the active default allocator. If ML service is offline or circuit breaker is `'circuit_open'`, system operates in analytical fallback without failing readiness.

---

## 7. Secrets Management & Deployment Security Rules

1. **Zero Secret Hardcoding**: `JWT_SECRET`, database passwords, and SMTP keys must never be committed to Git. All templates (`.env.example`, `.env.staging.example`) use placeholder strings.
2. **Production Flagging**: In `NODE_ENV=production`, `config/env.js` strictly validates that `JWT_SECRET` is at least 32 characters long and fatal-exits immediately if missing.
3. **Experimental Features Disabled**:
   * `ENABLE_ML_ALLOCATION=false`
   * `ENABLE_ML_SHADOW_EVALUATION=false`
   * `PUBLIC_DATA_FETCH_ENABLED=false`
   * `CONTENT_CHANGE_MONITOR_ENABLED=false`
   * `ECOMMERCE_MONITOR_ENABLED=false`
4. **CORS Security**: Restricted to explicit domains in `CORS_ORIGINS`; wildcards (`*`) are disallowed in production.

---

## 8. Database Backup & Migration Precautions

1. **ACID Transactions Requirement**:
   * Task creation, credit holds, task cancellation refunds, and task settlement require MongoDB multi-document transactions.
   * Standalone MongoDB nodes do not support transactions; staging and production **must** run as a replica set (`rs0`).
2. **TTL Index Safety**:
   * Ephemeral operational telemetry purges automatically: `NodeHeartbeat` (7 days), `NodeTelemetry` (14 days), `MlShadowEvaluation` (30 days).
   * Financial collections (`Wallet`, `CreditTransaction`, `TaskResult`, `TopupRequest`) have **zero TTL** and must never have expiration indexes added.
3. **Backup Command**:
   ```bash
   mongodump --uri="mongodb://username:password@localhost:27017/netshare_db?replicaSet=rs0&authSource=admin" --out=/backups/$(date +%F_%T)
   ```

---

## 9. Rollback Procedure

If a staging deployment exhibits regression:
1. **Container Rollback**:
   ```bash
   docker compose -f docker-compose.staging.yml down
   git checkout <PREVIOUS_STABLE_COMMIT_HASH>
   docker compose -f docker-compose.staging.yml up -d --build
   ```
2. **Database State Preservation**:
   * Do not drop or recreate `mongo_staging_data` volume. Mongoose schema changes are additive and backward-compatible.
3. **Queue Drain**:
   * If Redis queue contains stale jobs, clear via `redis-cli FLUSHDB` or restart backend in in-memory queue mode.

---

## 10. Known Deployment Limitations

1. **Windows Cross-Drive Gradle Path Limitation**:
   * On Windows machines where the codebase is on drive `F:\` and the Flutter pub cache is on `C:\`, running direct Gradle plugin unit tests (`./gradlew testDebugUnitTest`) triggers an `IllegalArgumentException: this and base files have different roots`.
   * Standard Flutter CLI builds (`flutter build apk --debug`, `flutter test`) and Linux CI runners (`ubuntu-latest` in GitHub Actions) do not suffer from this limitation.
2. **Physical Hardware Disconnection**:
   * Automated tests must not depend on an attached physical Android device. All CI jobs execute purely in headless/containerized mode.
