# NetShare — Public HTTPS Test Environment Guide

This procedure prepares a controlled, internet-reachable HTTPS endpoint for physical Android device testing of NetShare without relying on `adb reverse` (`127.0.0.1`) for egress verification and without weakening backend proxy, CORS, or transport security controls.

Related runbook: [Android Device Integration Test](./android-device-integration-test.md).

---

## 1. Why `adb reverse` Cannot Be Used for Public Egress Testing

In [`geoIpService.js`](../../netshare-backend/services/geoIpService.js) (`isPrivateOrLocalIp`, `resolveEgressFromRequest`, `getEgressEcho`, `verifyNodeEgress`), the backend deliberately treats loopback and RFC1918/CGNAT peers (`127.0.0.1`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`) as **unverifiable**:

- `POST /api/nodes/verify-egress` sets `egressVerified = false`, `egressCountryCode = "UNKNOWN"`, and `egressDetectionMethod = "local_loopback"` whenever the server-observed peer IP is local/loopback.
- Even when the Android app queries external IP echo services (`api.ipify.org`, `checkip.amazonaws.com` in [`egress_probe_service.dart`](../../Netshare/netshare_node_app/lib/services/egress_probe_service.dart)) and sends `observedPublicIp`, the backend stores it only in unverified diagnostic fields (`deviceObservedIp`, `deviceObservedCountryCode`) and **never** promotes it to authoritative `egressVerified`.
- In release builds or when `--dart-define=NETSHARE_ENV=production` is set, [`backend_config.dart`](../../Netshare/netshare_node_app/lib/core/config/backend_config.dart) enforces `https://` for all non-loopback hosts.

Therefore, real country verification requires the Android device (on Wi-Fi and cellular networks) to reach the backend through a **public HTTPS reverse proxy / TLS tunnel** that forwards the true client IP cleanly.

---

## 2. Network & Exposure Boundaries

Expose **only** the HTTPS reverse proxy to the public internet. Keep all backend and stateful ports bound locally to `127.0.0.1`:

| Service | Default Local Port | Public Exposure | Notes |
|---|---|---|---|
| TLS Reverse Proxy / Tunnel | `443` (HTTPS) | **Yes (HTTPS only)** | Terminates TLS and proxies `/api`, `/health`, `/socket.io` (with WebSocket upgrade), and optional frontend origin |
| NetShare Backend (`server.js`) | `8000` | **No** (`127.0.0.1:8000`) | Direct public access bypasses TLS and trusted proxy boundary |
| MongoDB (Replica Set) | `27017` | **No** | Required internally for ACID `runTransaction` settlement |
| Redis (BullMQ) | `6379` | **No** | Task queue & monitor scheduler state |
| ML Allocation Service | `5001` | **No** | Internal ranking service (optional / fallback analytical) |

**Never** disable firewall rules for `27017`, `6379`, `5001`, or raw HTTP `8000` on public interfaces.

---

## 3. Reverse Proxy & `TRUSTED_PROXY_IPS` Rules in Code

From [`config/env.js`](../../netshare-backend/config/env.js) and [`geoIpService.js`](../../netshare-backend/services/geoIpService.js):

1. Both `TRUST_PROXY=true` **and** a non-empty `TRUSTED_PROXY_IPS` allowlist must be set for forwarded headers to be honored (`trustProxyEnabled = process.env.TRUST_PROXY === 'true' && normalizedTrustedProxyIps.length > 0`).
2. `extractClientIp` inspects the raw TCP socket remote address (`req.socket.remoteAddress` / `socket.handshake.address`). It only parses `X-Forwarded-For` when that direct TCP peer IP is in `TRUSTED_PROXY_IPS`.
3. `extractFromForwardedHeader` walks `X-Forwarded-For` **right-to-left**, skipping IPs in `TRUSTED_PROXY_IPS` and returning the first untrusted client IP. This blocks client-spoofed leftmost `X-Forwarded-For` headers.

> [!IMPORTANT]
> If your TLS tunnel or reverse proxy runs on the **same Windows host** and connects to `127.0.0.1:8000` (or `::1:8000`), set `TRUSTED_PROXY_IPS=127.0.0.1,::1` (never `*`, never `0.0.0.0/0`). Do not leave `TRUST_PROXY=true` enabled if port `8000` is directly reachable from untrusted hosts on the LAN.

---

## 4. Recommended Public HTTPS Options (Windows Host)

Check available tools first (none of `cloudflared`, `caddy`, `nginx`, or `ngrok` are currently on system `PATH`):

```powershell
foreach ($t in @('cloudflared','caddy','nginx','openssl','node','mongosh')) {
  Get-Command $t -ErrorAction SilentlyContinue | Select-Object Name, Source
}
```

### Option A: Cloudflare Tunnel (`cloudflared`) — Recommended for Home/NAT Hosts

No router port forwarding required; provides valid publicly trusted HTTPS certificates (required by Android system trust store and `HttpClient`/`socket_io_client`).

1. Authenticate & create a tunnel (or use a Quick Tunnel solely for ephemeral smoke tests — named tunnel is recommended so URLs match `CORS_ORIGINS`):
   - **Named Tunnel:** Route `api-test.<your-domain>` -> `http://127.0.0.1:8000` (and optionally `app-test.<your-domain>` -> `http://127.0.0.1:4173` for previewed React frontend, or serve frontend behind the same host routing `/api` and `/socket.io` to `127.0.0.1:8000`).
   - Cloudflare automatically sets `CF-Connecting-IP` and appends the client IP to `X-Forwarded-For`, terminating TCP locally via `cloudflared` (`127.0.0.1` / `::1`).
2. Set `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS=127.0.0.1,::1` on the backend.
3. Verify WebSockets work across `/socket.io/?EIO=4&transport=websocket` (enabled by default on Cloudflare Tunnels).

### Option B: Caddy Reverse Proxy on a Public Host / Port-Forwarded Gateway

Use when you control a domain DNS record pointing to a public IPv4 with ports `80`/`443` open. Caddy automatically provisions Let's Encrypt certificates and sets `X-Forwarded-For`.

Example `Caddyfile`:

```caddyfile
api-test.example.com {
    reverse_proxy 127.0.0.1:8000
}

app-test.example.com {
    reverse_proxy 127.0.0.1:5173
}
```

Set `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS=127.0.0.1,::1` if Caddy is on the same host, or the Caddy host's exact internal IP if Caddy runs on a separate proxy node.

### Option C: Nginx TLS Reverse Proxy

If using Nginx with a valid CA-signed certificate (Let's Encrypt / ZeroSSL — **do not use untrusted self-signed certs** on Android unless you install a user CA, and remember Android release verification expects system-trusted TLS):

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}

server {
    listen 443 ssl http2;
    server_name api-test.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 120s;
    }
}
```

---

## 5. Backend Environment Configuration Checklist

Use [`netshare-backend/.env.example`](../../netshare-backend/.env.example) as your template when creating or updating a test environment (do **not** commit `.env` or print secrets in logs).

| Variable | Recommended Value for Public HTTPS Test | Why It Matters |
|---|---|---|
| `NODE_ENV` | `development` (local test w/ relaxed startup checks) or `production` | In `production`, `MONGO_URI`, `JWT_SECRET` (>=32 chars), and `SMTP_*` are mandatory; Socket.IO requires an active `ParticipationSession`; `WEBRTC_STUN_URLS` has no fallback default |
| `PORT` | `8000` | Matches local proxy upstream |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/netshare_db?replicaSet=netshareLocalRs` | Replica set required by `runTransaction` in [`taskSettlementService.js`](../../netshare-backend/services/taskSettlementService.js) |
| `JWT_SECRET` | Random >=32 chars (never default dev string in shared tests) | Token signing |
| `TRUST_PROXY` | `true` | Enables trusted-proxy header inspection |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` (exact local proxy IP) | Required allowlist in [`config/env.js`](../../netshare-backend/config/env.js) |
| `FRONTEND_URL` | `https://app-test.example.com` (or `http://localhost:5173` if client stays local) | CORS & links |
| `CORS_ORIGINS` | `https://app-test.example.com,http://localhost:5173` | Explicit origin list; never `*` |
| `EGRESS_COUNTRY_MAX_AGE_MS` | `900000` (15m default; bounded `30000`–`3600000`) | Use `120000` (2m) temporarily only during Task #15 expiry testing |
| `PUBLIC_DATA_FETCH_ENABLED` | `true` (if testing `PUBLIC_DATA_FETCH`) | Required for public fetch tasks; keep `BROWSER_PAGE_INSPECT_ENABLED=false` |
| `WEBRTC_STUN_URLS` | `stun:stun.l.google.com:19302` (or your STUN server) | Mandatory when `NODE_ENV=production`; also drives `StunDiagnostics` |
| `WEBRTC_TURN_URL` / `USERNAME` / `CREDENTIAL` | Configured TURN server (e.g. `turn:turn.example.com:3478` or `turns:...`) | **Strongly recommended** for physical cellular tests behind carrier CGNAT / symmetric NAT |
| `WEBRTC_ICE_TIMEOUT_MS` | `10000` (or `15000` over slower mobile networks) | ICE connect timeout |
| `WEBRTC_DC_OPEN_TIMEOUT_MS` | `10000` | DataChannel open timeout |

> [!WARNING]
> Do **not** set `BROWSER_PAGE_INSPECT_ENABLED=true` expecting live browser tasks; both [`browserPageInspectService.js`](../../netshare-backend/services/browserPageInspectService.js) and [`browser_page_inspect_executor.dart`](../../Netshare/netshare_node_app/lib/services/browser_page_inspect_executor.dart) fail closed by design.

---

## 6. Secret Hygiene & Pre-Flight Verification

### Secret Hygiene Rules
1. Never place `JWT_SECRET`, `SMTP_PASS`, `WEBRTC_TURN_CREDENTIAL`, or user tokens in source files, Markdown docs, or shell command histories saved to git.
2. Verify `.gitignore` covers `netshare-backend/.env` and `netshare-frontend/.env` before starting.
3. Redact `Authorization: Bearer ...`, `apiKey`, and `nodeApiKey` from captured logs before archiving.

### Verify Backend Health & Trusted Proxy Before Connecting Device

Run from the host (PowerShell):

```powershell
# 1. Start backend locally on port 8000 (from netshare-backend/)
Set-Location f:\NetshareCode\NetshareCode\netshare-backend
npm start

# 2. Verify local health endpoints
Invoke-RestMethod -Uri http://127.0.0.1:8000/health/live
Invoke-RestMethod -Uri http://127.0.0.1:8000/health/ready
```

Check `/health/ready` reports `mongodb`, `socketIo`, `config`, `transactions`, and `redis` healthy (`200` status).

### Verify Public HTTPS & Egress Observation From External/Cellular Device

From an authenticated node JWT (`$TOKEN`) over the public HTTPS endpoint (from an external device or curl):

```powershell
# Confirm HTTPS reaches backend and returns non-loopback observed IP
curl.exe -sS -H "Authorization: Bearer $TOKEN" "https://<YOUR_PUBLIC_HOST>/api/nodes/egress-echo"
```

Expected response when proxy + `TRUST_PROXY=true` + `TRUSTED_PROXY_IPS` work properly:
- `"isPrivate": false`
- `"verified": true`
- `"countryCode": "<ISO-2>"` (e.g., `"PK"`, `"US"`, `"DE"`)
- `"detectionMethod": "backend_http_egress"`

If `"isPrivate": true` and `"detectionMethod": "local_loopback"`, check:
1. Reverse proxy is actually setting `X-Forwarded-For`.
2. Direct TCP peer IP seen by Node (`req.socket.remoteAddress`) is listed verbatim in `TRUSTED_PROXY_IPS`.
3. `TRUST_PROXY=true` is set in backend runtime environment.

### Build / Run Android & React Clients Against Public HTTPS

1. **Android Node App** (`f:\NetshareCode\NetshareCode\Netshare\netshare_node_app`):
   - Remove any stale `adb reverse` first so loopback is never accidentally used:
     ```powershell
     & "C:\Android\sdk\platform-tools\adb.exe" reverse --remove-all
     ```
   - Build & run pointing at the public HTTPS URL (note [`backend_config.dart`](../../Netshare/netshare_node_app/lib/core/config/backend_config.dart) strips/normalizes `/api` automatically):
     ```powershell
     Set-Location f:\NetshareCode\NetshareCode\Netshare\netshare_node_app
     flutter run --dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://<YOUR_PUBLIC_HOST>/api
     ```
     Or build an installable APK for untethered cellular/lockscreen testing:
     ```powershell
     flutter build apk --release --dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://<YOUR_PUBLIC_HOST>/api
     & "C:\Android\sdk\platform-tools\adb.exe" install -r build\app\outputs\flutter-apk\app-release.apk
     ```

2. **React Client / Admin Frontend** (`f:\NetshareCode\NetshareCode\netshare-frontend`):
   - Configure `VITE_API_BASE_URL=https://<YOUR_PUBLIC_HOST>/api` and `VITE_SOCKET_URL=https://<YOUR_PUBLIC_HOST>` (consumed in [`axiosInstance.js`](../../netshare-frontend/src/api/axiosInstance.js) and [`SocketContext.jsx`](../../netshare-frontend/src/context/SocketContext.jsx)) if not served on the same HTTPS origin.
