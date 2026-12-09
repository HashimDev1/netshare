# NetShare Production & Staging Deployment Guide

This guide documents how to deploy the NetShare monorepo across **Render** (Node.js backend + Python ML microservice), **Vercel** (React frontend), **MongoDB Atlas**, **Hosted Redis**, **HTTPS Email API**, **Safepay Sandbox**, and the **Android Node Application**.

> [!IMPORTANT]
> **Security First:** Never commit `.env` files, database dumps (`*.bson`), Redis dumps (`dump.rdb`), private upload artifacts (`netshare-backend/private/`), Android keystores (`*.jks` / `key.properties`), or real credentials to GitHub.

---

## 1. Backend Deployment on Render (`netshare-backend`)

### Build & Runtime Settings
A ready-to-use Blueprint is provided in [`render.yaml`](../../render.yaml). For manual creation in Render:

| Setting | Value |
| :--- | :--- |
| **Root Directory** | `netshare-backend` |
| **Runtime** | `Node` (Node 20+ recommended) |
| **Build Command** | `npm ci --omit=dev` |
| **Start Command** | `npm start` (`node server.js`) |
| **Health Check Path** | `/health/live` (`GET /health/ready` checks MongoDB/dependencies) |
| **Listen Host / Port** | Binds `0.0.0.0:$PORT` (via dynamic `process.env.PORT`) |

### Proxy Trust & GeoIP Egress Resolution Behind Render
Render terminates TLS at its load balancer and forwards the client IP via `X-Forwarded-For`. Set:
- `TRUST_PROXY=true`
- `TRUSTED_PROXY_IPS=10.0.0.0/8,100.64.0.0/10,172.16.0.0/12,192.168.0.0/16,127.0.0.1,::1`

`geoIpService.js` (`extractClientIp`) uses CIDR subnet matching (`net.BlockList`) to unwrap only Render/internal proxy hops and prevent client-spoofed `X-Forwarded-For` headers from bypassing geolocation.

### Required Backend Environment Variables (Names Only — Set Secret Values in Render Dashboard)

**Core & Security**
- `NODE_ENV=production`
- `PORT` (automatically injected by Render)
- `MONGO_URI` (MongoDB Atlas SRV connection string)
- `JWT_SECRET` (minimum 32-character cryptographic secret; backend refuses startup if weak)
- `JWT_EXPIRES_IN=7d`
- `FRONTEND_URL` (e.g., `https://netshare.vercel.app`)
- `CORS_ORIGINS` (comma-separated allowed origins, e.g., `https://netshare.vercel.app`)
- `TRUST_PROXY=true`
- `TRUSTED_PROXY_IPS=10.0.0.0/8,100.64.0.0/10,172.16.0.0/12,192.168.0.0/16,127.0.0.1,::1`
- `DEV_SKIP_OTP_VERIFICATION=false` (never enable outside local dev)

**Email Delivery (HTTPS API Recommended for Render Free Tier)**
Render free web services block outbound SMTP ports (`25`, `465`, `587`). Use `EMAIL_PROVIDER=resend` or `EMAIL_PROVIDER=brevo` (transmitted over HTTPS port `443`):
- `EMAIL_PROVIDER=resend` *(or `brevo`)*
- `EMAIL_API_KEY` *(or `RESEND_API_KEY` / `BREVO_API_KEY`)*
- `EMAIL_FROM` *(verified sender address, e.g., `"NetShare <noreply@yourdomain.com>"`)*
- Local/VPS SMTP fallback variables (`SMTP_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`) remain supported where port `587`/`465` is open.

**Redis & BullMQ Queue**
- `REDIS_URL` (`rediss://...` TLS connection string from Upstash / Render Key Value / Redis Cloud)
- `REDIS_TLS=true` *(auto-enabled for `rediss://` URLs)*
- `REQUIRE_REDIS=false` *(set `true` only if you run multiple worker instances and require external Redis)*
- `MULTI_WORKER_PRODUCTION=false`

> [!NOTE]
> **Free Hosting Caveat:** Render free web services spin down after inactivity and interrupt background schedulers (`startMonitoring`, uptime/content/e-commerce/SSL monitors, BullMQ workers). Upgrade to an always-on instance for uninterrupted scheduled monitoring.

**ML Service & Allocation**
- `ML_SERVICE_URL` (URL of deployed `netshare-ml-service`, e.g., `https://netshare-ml.onrender.com`)
- `ENABLE_ML_ALLOCATION=false` *(keep `false` until end-to-end verified; analytical JS ranking remains active)*
- `ENABLE_ML_SHADOW_EVALUATION=false`

**Storage**
- `SCREENSHOT_STORAGE_PROVIDER=gridfs`
- `INTELLIGENCE_STORAGE_PROVIDER=gridfs`

**AI Providers (Server-Side Only — Multi-Provider Sequential Fallback)**
- `AI_PROVIDER=auto`
- `AI_FREE_ONLY=true`
- `GEMINI_API_KEY`
- `GROQ_API_KEY`
- `CLOUDFLARE_AI_ENABLED`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_API_TOKEN`
- `COHERE_ENABLED`, `COHERE_API_KEY`
- Resource bounds: `AI_MAX_CONCURRENT_REQUESTS=2`, `AI_MAX_ACTIVE_REQUESTS_PER_CONVERSATION=1`, `AI_MAX_FALLBACK_ATTEMPTS=2`, `AI_REQUEST_TIMEOUT_MS=60000`, `AI_DEFAULT_CONTEXT_TOKENS=6000`, `AI_MAX_OUTPUT_TOKENS=2048`, `AI_MAX_TOOL_STEPS=5`, `AI_BACKGROUND_PROVIDER_TESTING=false`, `OLLAMA_ENABLED=false`

**Billing & Safepay Sandbox**
- `NODE_REVENUE_SHARE_PERCENT=70`
- `PLATFORM_REVENUE_SHARE_PERCENT=30`
- `SAFEPAY_ENV=sandbox`
- `SAFEPAY_HOST=https://sandbox.api.getsafepay.com`
- `SAFEPAY_API_KEY`, `SAFEPAY_SECRET_KEY`, `SAFEPAY_WEBHOOK_SECRET`
- `SAFEPAY_SUCCESS_URL=https://<your-vercel-domain>/client/checkout/success`
- `SAFEPAY_CANCEL_URL=https://<your-vercel-domain>/client/checkout/cancel`
- Safepay Webhook endpoint to configure in Safepay dashboard: `https://<your-render-backend>/api/payments/safepay/webhook`

**WebRTC ICE / TURN**
- `WEBRTC_STUN_URLS=stun:stun.l.google.com:19302`
- `WEBRTC_TURN_PROVIDER`, `CLOUDFLARE_TURN_TOKEN_ID`, `CLOUDFLARE_TURN_API_TOKEN` *(recommended behind cellular CGNAT)*

---

## 2. ML Microservice Deployment on Render (`ml-service`)

| Setting | Value |
| :--- | :--- |
| **Root Directory** | `ml-service` |
| **Runtime** | `Python 3` |
| **Build Command** | `pip install -r requirements.txt` |
| **Start Command** | `gunicorn app:app --bind 0.0.0.0:$PORT --workers 1 --threads 4` |
| **Health Check Path** | `/health` (`/ready` validates Random Forest `.joblib` artifact + schema) |

If `ml-service` sleeps or is unreachable, `netshare-backend` automatically preserves **analytical JS ranking** with circuit-breaker protection (`ML_CIRCUIT_BREAKER_THRESHOLD=3`).

---

## 3. Frontend Deployment on Vercel (`netshare-frontend`)

The unified React SPA serves **Platform Clients**, **Node Participants**, and **Administrators**.

| Setting | Value |
| :--- | :--- |
| **Root Directory** | `netshare-frontend` |
| **Framework Preset** | `Vite` |
| **Build Command** | `npm run build` |
| **Output Directory** | `dist` |

[`netshare-frontend/vercel.json`](../../netshare-frontend/vercel.json) rewrites all routes to `/index.html` so direct navigation to `/client/*`, `/node/*`, `/admin/*`, `/client/orders/:id`, `/client/checkout/success`, and `/client/wallet/topup/success` resolves cleanly.

### Vercel Environment Variables
- `VITE_API_BASE_URL=https://<your-render-backend>.onrender.com/api`
- `VITE_SOCKET_URL=https://<your-render-backend>.onrender.com`

> Never place backend API keys, JWT secrets, Safepay secrets, or SMTP passwords in `VITE_*` variables.

---

## 4. Safe Local MongoDB → MongoDB Atlas Migration Plan

Do **not** dump and upload local development databases to GitHub or copy synthetic demo orders/credentials into live customer spaces cleanly without review:

1. **Create a MongoDB Atlas M0/M10 Replica Set Cluster** (multi-document ACID transactions used in wallet settlement and order fulfillment require replica set support, which Atlas provides by default).
2. **Allowlist Render's outbound IPs** in Atlas Network Access (or allow Render IP ranges / private peering cleanly).
3. **Create Unique & Application Indexes Automatically:** Booting the backend against Atlas triggers `ensureIdentityIndexes()`, `ensureFinancialIndexes()`, and `Model.init()` across collections safely before traffic is served.
4. **Selective Catalog/Policy Export Only (Do Not Blindly Copy Dev PII/Demo Credentials):**
   - Export reusable catalog/config collections (`marketplaceproducts`, `pricingpolicies`, `creditpricingpolicies`, etc.) with `mongodump --uri="mongodb://localhost:27017/<db>" --collection=marketplaceproducts`.
   - Restore to Atlas with `mongorestore --uri="mongodb+srv://<atlas-uri>"`.
   - Never migrate raw local dev `users`, sandbox OTPs, receipts, or `demoCredentialsEncrypted` records into a genuine commercial environment.
5. **Verify Balances & Ledger:** Never mutate or reset your local database during migration prep.

---

## 5. Android Production APK Connectivity (`Netshare/netshare_node_app`)

[`BackendConfig`](../../Netshare/netshare_node_app/lib/core/config/backend_config.dart) derives REST, `/health/live`, `/health/ready`, and Socket.IO endpoints from a single `--dart-define` configuration while preserving local development workflows:

* **Local USB (ADB reverse):**
  ```bash
  adb reverse tcp:8000 tcp:8000
  flutter run --dart-define=NETSHARE_ENV=usb
  ```
* **LAN Testing:**
  ```bash
  flutter run --dart-define=NETSHARE_ENV=usb --dart-define=NETSHARE_API_URL=http://<LAN_IP>:8000/api
  ```
* **Cloudflare Quick Tunnel:**
  ```bash
  flutter run --dart-define=NETSHARE_ENV=usb --dart-define=NETSHARE_API_URL=https://<tunnel-url>/api
  ```
* **Production Hosted Release APK (only build once your Render URL is live):**
  ```bash
  flutter build apk --release \
    --dart-define=NETSHARE_ENV=production \
    --dart-define=NETSHARE_API_URL=https://<your-render-backend>.onrender.com/api
  ```
  `BackendConfig` strictly enforces HTTPS in `production` / `--release` builds and rejects HTTP loopback endpoints.
