# NetShare — Controlled Distributed Web Intelligence & Bandwidth Platform

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-green?logo=node.js)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5.1-lightgrey?logo=express)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose%208-green?logo=mongodb)](https://www.mongodb.com/)
[![React](https://img.shields.io/badge/React-19%20%2B%20Vite%208-blue?logo=react)](https://react.dev/)
[![Flutter](https://img.shields.io/badge/Flutter-3.11%2B-blue?logo=flutter)](https://flutter.dev/)
[![Python](https://img.shields.io/badge/Python-Flask%20%2B%20Scikit--Learn-yellow?logo=python)](https://python.org/)

**NetShare** is an authorization-gated distributed web intelligence, regional monitoring, and mobile execution platform. Instead of exposing node contributors' devices as open residential proxies, every task dispatched through NetShare is pre-authorized, domain/method-restricted, routed over an encrypted WebRTC DataChannel, executed by an authenticated Android participant node, and settled atomically in a double-entry credit ledger.

---

## Problem Statement

Traditional centralized cloud scrapers and test runners originate from predictable datacenter ASNs that websites frequently block or localize inaccurately, while generic residential proxy apps expose contributor devices to arbitrary, unvetted traffic. NetShare bridges this gap with **controlled, consent-based execution**:
- Clients verify regional reachability, TLS certificates, accessibility, page rendering, prices, and public data from genuine mobile networks.
- Node participants enforce bandwidth caps, concurrency bounds, foreground service visibility, and non-interference with external VPNs, receiving transparent **70% / 30% revenue-sharing rewards**.

---

## Core Functionality & Services

### Intelligence & Testing Services
- **Performance Testing** (`performance_testing`) — regional latency, TTFB, throughput, and HTTP reachability.
- **Accessibility Testing** (`accessibility_testing`) — HTML landmark, heading hierarchy, form label, `alt` attribute, and tabindex structural checks.
- **Localization Testing** (`localization_testing`) — region-specific response verification (`countryCode`, language, content localization).
- **Public Data Fetch** (`PUBLIC_DATA_FETCH`) — authenticated, bounded GET retrieval via Android passthrough.
- **Browser Page Inspect** (`BROWSER_PAGE_INSPECT`) — headless Android WebView inspection, DOM extraction, and private GridFS/local PNG screenshot capture.
- **SSL Certificate & TLS Check** (`SSL_CERTIFICATE_CHECK`) — live X.509 issuer/subject verification, SHA-256 fingerprint, expiry days remaining, and TLS protocol inspection.
- **Scheduled Monitors** — automated recurring jobs for **Regional Uptime**, **Content Change Diffing**, **E-Commerce Price & Stock**, and **SSL Certificate Expiration**.
- **Universal AI Research Agent** — project workspace & multi-provider AI orchestration (`Gemini`, `Groq`, `Cloudflare Workers AI`, `Cohere`) with sequential fallback, concurrency guards, `AbortController` cancellation, bounded context budgets, and stored evidence synthesis.

### Wallets, Billing, Top-Up & Digital Marketplace
- **Fixed-Point Credit Subunits (`1 credit = 100 subunits`)** with configurable **70% Node / 30% Platform** split per verified execution.
- **Add Funds Top-Up** — authoritative PKR pricing quotes supporting **Safepay Checkout (Sandbox)** with webhook HMAC-SHA512 verification and **Manual Bank Transfer** with private receipt upload & admin approval.
- **Digital Marketplace** — credit redemption & Safepay checkout with encrypted at-rest digital inventory/demo credential delivery (`Orders`, `Order Details`, email notifications).

---

## User Roles

| Role | Interface | Capabilities |
| :--- | :--- | :--- |
| **Platform Client** (`platform_client`) | Web Portal (`/client/*`) | Submit tasks, launch scheduled monitors, use AI Research Agent, top up credits via Safepay/bank transfer, inspect evidence & export reports, purchase digital products. |
| **Node Participant** (`node_participant`) | Web (`/node/*`) & Android App | Register mobile node, share regional bandwidth with real-time foreground notification, monitor GeoIP egress verification, earn 70% execution rewards, request payouts. |
| **Hybrid (`both`)** | Client + Node Portals | Both runs tasks and contributes mobile node capacity (with self-reward protections). |
| **Administrator** (`admin`) | Admin Console (`/admin/*`) | Inspect nodes/tasks/infrastructure health, approve/reject bank top-ups & payouts, manage dynamic pricing policies & marketplace inventory, retry pending fulfillment. |

---

## System Architecture

```mermaid
flowchart LR
    Web["React 19 Web Portal\n(Vercel)"] -->|HTTPS REST & Socket.IO| API["Node.js / Express 5 API\n(Render)"]
    Android["Flutter Android Node App\n(USB / LAN / HTTPS)"] -->|REST + Socket.IO Signaling| API
    API <-->|Encrypted WebRTC DataChannel| Android
    API <-->|Mongoose ACID Transactions + GridFS| DB[("MongoDB Atlas\nReplica Set")]
    API <-->|BullMQ Queue| Redis[("Hosted Redis")]
    API <-->|HTTP Scoring + JS Fallback| ML["Python Flask ML Service\n(Render)"]
    API -->|HTTPS API / SMTP| Mail["Email Delivery\n(Resend / Brevo / Gmail)"]
    API -->|Checkout & Webhook HMAC| Safepay["Safepay Gateway\n(Sandbox)"]
    API -->|Sequential Fallback| AI["Gemini / Groq / Cloudflare / Cohere"]
```

---

## Technology Stack

- **Backend (`netshare-backend`)**: Node.js, Express 5.1, Mongoose 8, Socket.IO 4.8, `node-datachannel` (WebRTC), BullMQ + IORedis, Helmet, MaxMind MMDB (`maxmind`), Nodemailer / HTTPS Email API, PDFKit, Cheerio, `@sfpy/node-core`.
- **Frontend (`netshare-frontend`)**: React 19, Vite 8, React Router v7, Axios, Socket.IO Client, Lucide React.
- **Mobile Node (`Netshare/netshare_node_app`)**: Flutter 3.11+, Android Kotlin `VpnService` (`tun0` narrow scope), `flutter_webrtc`, `ConnectivityManager` egress verification.
- **ML Microservice (`ml-service`)**: Python 3.9+, Flask, Gunicorn, Scikit-Learn Random Forest Regressor, Joblib.

---

## Repository Structure

```text
F:\NetshareCode\NetshareCode
├── netshare-backend/          # Node.js Express API, WebRTC server, settlement, AI & monitors
│   ├── config/                # Env validation, DB setup, localhost helpers
│   ├── controllers/           # REST controllers (auth, task, node, wallet, payment, marketplace, admin)
│   ├── models/                # Mongoose schemas (ACID & idempotency indexes)
│   ├── services/              # Core services (WebRTC routing, settlement, GeoIP, AI providers, Safepay)
│   ├── workers/               # BullMQ distributed task worker
│   └── tests/                 # Vitest integration & domain test suites
├── netshare-frontend/         # Unified React 19 + Vite web app (Client, Node, Admin)
│   ├── src/api/               # Axios + environment API modules
│   ├── src/pages/             # Client, Node, Admin & Shared UI pages
│   ├── tests/                 # Node `--test` frontend logic & UI regression suites
│   └── vercel.json            # Vercel SPA rewrite configuration
├── Netshare/netshare_node_app/ # Flutter Android application & Kotlin foreground/VPN service
│   ├── lib/                   # Executors, WebRTC peer service, egress probe, wallet & UI
│   ├── android/               # Native Kotlin NetShareNodeService & VpnService
│   └── test/                  # Flutter widget & executor tests
├── ml-service/                # Python Flask + scikit-learn node ranking service & pytest suite
├── deployment/                # MongoDB init scripts
├── docs/                      # Architecture docs, audits, and deployment guide
├── render.yaml                # Render Blueprint for backend + ML microservice
└── README.md
```

---

## Local Development Setup

### Prerequisites
- Node.js v20+ & npm
- MongoDB (local replica set on `mongodb://localhost:27017` or Atlas URI)
- Redis / Memurai *(optional — backend falls back cleanly to in-memory queue when `REQUIRE_REDIS=false`)*
- Python 3.9+ *(optional for ML service)*
- Flutter SDK + Android ADB *(for Android node execution)*

### 1. Backend
```powershell
cd netshare-backend
npm install
Copy-Item .env.example .env
# Edit .env with MONGO_URI, JWT_SECRET, AI provider keys, etc.
npm run dev
```

### 2. Frontend
```powershell
cd netshare-frontend
npm install
Copy-Item .env.example .env
npm run dev
```

### 3. ML Microservice *(optional)*
```powershell
cd ml-service
pip install -r requirements.txt
python app.py
```

---

## Android Node Connectivity

`BackendConfig` in [`backend_config.dart`](Netshare/netshare_node_app/lib/core/config/backend_config.dart) supports all local development workflows and production HTTPS builds:

| Mode | Command |
| :--- | :--- |
| **USB (ADB Reverse)** | `adb reverse tcp:8000 tcp:8000` then `flutter run --dart-define=NETSHARE_ENV=usb` |
| **LAN Direct** | `flutter run --dart-define=NETSHARE_ENV=usb --dart-define=NETSHARE_API_URL=http://<PC_LAN_IP>:8000/api` |
| **Cloudflare Quick Tunnel** | `flutter run --dart-define=NETSHARE_ENV=usb --dart-define=NETSHARE_API_URL=https://<tunnel>.trycloudflare.com/api` |
| **Production Hosted Release** | `flutter build apk --release --dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://<backend-domain>/api` |

---

## Environment Configuration

Safe variable templates are committed at:
- [`netshare-backend/.env.example`](netshare-backend/.env.example)
- [`netshare-frontend/.env.example`](netshare-frontend/.env.example)
- [`.env.staging.example`](.env.staging.example)

See [`docs/deployment/PRODUCTION_DEPLOYMENT_GUIDE.md`](docs/deployment/PRODUCTION_DEPLOYMENT_GUIDE.md) for the full Render, Vercel, MongoDB Atlas, Redis, Resend/Brevo HTTPS email API, and Safepay sandbox checklist.

---

## Testing Instructions

Run suites sequentially to avoid high CPU/RAM load during local development:

```powershell
# Backend Vitest suites
cd netshare-backend
npx vitest run

# Frontend tests, lint & production build
cd ../netshare-frontend
npm test
npm run lint
npm run build

# Flutter analysis & unit/widget tests
cd ../Netshare/netshare_node_app
flutter analyze
flutter test

# ML service tests
cd ../../ml-service
pytest
```

---

## Current Scope & Limitations

- **Safepay Payments & Digital Marketplace:** Configured for **Safepay Sandbox** and sandbox/credit demonstration fulfillment. Commercial fulfillment requires verified inventory upload rather than synthetic generation.
- **Email on Render Free Tier:** Outbound SMTP ports (`25`, `465`, `587`) are blocked on Render free instances; configure `EMAIL_PROVIDER=resend` or `brevo` with HTTPS API credentials so OTP & receipt emails deliver over port `443`.
- **Background Schedulers on Free Hosting:** Free-tier Render web services spin down when idle, pausing scheduled uptime/content/e-commerce/SSL monitors until an always-on tier or external cron trigger wakes them.
- **Android TURN Relay:** Mobile nodes behind strict carrier symmetric NATs benefit from configuring Cloudflare or Coturn TURN (`WEBRTC_TURN_PROVIDER`) for reliable WebRTC peer connectivity.
