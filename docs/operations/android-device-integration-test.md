# NetShare — Controlled Real Android Device Integration Test Plan

This document maps the verified Android node lifecycle across Flutter, Android Kotlin (`MainActivity`, `NetShareNodeService`, `NetShareVpnService`), and the Node.js backend, defines the 10 independent success states, and provides a 15-point physical device verification checklist.

Environment prerequisite: follow [Public HTTPS Test Environment](./public-https-test-environment.md) first so the device tests against a real public HTTPS endpoint rather than `adb reverse` (`127.0.0.1`).

---

## 1. End-to-End Android Node Lifecycle (Code-Verified Audit)

| Stage | Layer & Primary Files | Implemented Behavior | Status |
|---|---|---|---|
| 1. App Startup & Auth | [`main.dart`](../../Netshare/netshare_node_app/lib/main.dart), [`splash_screen.dart`](../../Netshare/netshare_node_app/lib/screens/splash_screen.dart), [`login_screen.dart`](../../Netshare/netshare_node_app/lib/screens/login_screen.dart) | Checks backend reachability, restores JWT, validates `role` (`node_participant` or `both`) via `/auth/me`, checks `OnboardingScreen.shouldShow()`. | **Genuine** |
| 2. Onboarding, VPN Consent & Battery | [`onboarding_screen.dart`](../../Netshare/netshare_node_app/lib/screens/onboarding_screen.dart), [`MainActivity.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/MainActivity.kt) | 4-step wizard prompts for optional battery optimization (`ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`, no auto-whitelist permission) and explicit `VpnService.prepare` consent. `ForegroundNodeService.start()` also prompts `POST_NOTIFICATIONS` on Android 13+. | **Genuine** (Battery exemption is manual; OEM ROMs such as ColorOS may have extra toggles) |
| 3. Node Registration & Participation Start | [`node_service.dart`](../../Netshare/netshare_node_app/lib/services/node_service.dart), [`nodeController.js`](../../netshare-backend/controllers/nodeController.js) | `POST /api/nodes/register` initializes node with `region='UNKNOWN'`, `egressVerified=false` (ignores client-claimed region). `PUT /api/nodes/start` marks `NodeDevice.status='active'` and creates `ParticipationSession`. | **Genuine** |
| 4. Persistent Foreground Agent & WakeLock | [`NetShareNodeApplication.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeApplication.kt), [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt), [`foreground_node_service.dart`](../../Netshare/netshare_node_app/lib/services/foreground_node_service.dart) | Cached `FlutterEngine` survives activity backgrounding (`stopWithTask="false"`, `START_STICKY`). Holds `PARTIAL_WAKE_LOCK` (6h timeout), shows notification ID `2027` with `Stop Participation` action. Rehydrates if desired flag set. | **Genuine** |
| 5. Socket.IO Signaling & Telemetry | [`socket_service.dart`](../../Netshare/netshare_node_app/lib/services/socket_service.dart), [`socketService.js`](../../netshare-backend/services/socketService.js) | Authenticates with JWT/API keys (in `NODE_ENV=production`, requires active `ParticipationSession`). Sends `heartbeat` every 10s; backend evicts after >35s silence. | **Genuine** (`cpuUsage`/`memoryUsage` are `null`; `StunDiagnostics` supplies STUN probe latency/loss/jitter; TUN Mbps reported only while tunnel is connected) |
| 6. Public IP & Country Verification | [`egress_probe_service.dart`](../../Netshare/netshare_node_app/lib/services/egress_probe_service.dart), [`nodeController.js`](../../netshare-backend/controllers/nodeController.js), [`geoIpService.js`](../../netshare-backend/services/geoIpService.js) | Probes `/api/nodes/egress-echo` on start and every 3 min, then calls `POST /api/nodes/verify-egress`. Backend trusts **only** server-observed IP (via configured `TRUSTED_PROXY_IPS`), queries the offline MMDB (`maxmind` / DB-IP Country Lite), and sets `egressExpiresAt` (`EGRESS_COUNTRY_MAX_AGE_MS`, default 15 min). | **Genuine** (CGNAT/private or unmapped IP stays `UNKNOWN`) |
| 7. Network Change Detection | [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt), [`foreground_node_service.dart`](../../Netshare/netshare_node_app/lib/services/foreground_node_service.dart) | `ConnectivityManager.NetworkCallback` ignores own `tun0` VPN, detects Wi-Fi/Cellular/External-VPN changes, emits `node:network_changed` & `POST /api/nodes/network-state`, immediately clearing `egressVerified=false` until fresh re-probe completes. | **Genuine** |
| 8. Dynamic Region Availability | [`regionAvailabilityService.js`](../../netshare-backend/services/regionAvailabilityService.js) | `GET /api/nodes/availability` returns only countries with online (`lastSeenAt <= 60s`), socket-connected, owner-verified nodes holding fresh, unexpired `egressVerified=true`. Zero hardcoded country fallback. | **Genuine** |
| 9. WebRTC Peer & DataChannel | [`taskWorker.js`](../../netshare-backend/workers/taskWorker.js), [`secureTaskRoutingService.js`](../../netshare-backend/services/secureTaskRoutingService.js), [`webrtcPeerService.js`](../../netshare-backend/services/webrtcPeerService.js), [`android_webrtc_service.dart`](../../Netshare/netshare_node_app/lib/services/android_webrtc_service.dart) | Backend initiates `RTCPeerConnection` offer via Socket.IO `secure_route:offer`; Android answers (`secure_route:answer`), exchanges ICE (`secure_route:ice_candidate`), opens DataChannel `netshare-control`, receives versioned `task_request` envelope. Early Android ICE candidates are buffered on the backend until SDP answer applies; `webrtc:close` / `secure_route:error` / `webrtc:closed` coordinate single terminal teardown cleanly. Legacy Socket.IO task transport is disabled. | **Code Hardened; Physical TURN Test Pending** (Backend `libjuice` supports UDP TURN only and omits in-place `restartIce()`) |
| 10. Per-Task `VpnService` & TUN Forwarding | [`NetShareVpnService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareVpnService.kt), [`task_executor_service.dart`](../../Netshare/netshare_node_app/lib/services/task_executor_service.dart), [`public_data_fetch_executor.dart`](../../Netshare/netshare_node_app/lib/services/public_data_fetch_executor.dart) | Starts foreground `VpnService` (ID `2026`) **per task** (never idle-global) with `addAllowedApplication(packageName)`, `10.254.1.0/24`, and specific authorized `/32` public target IPs. User-space TCP relay reads IPv4 packets from `tun0`, `protect()`s (or binds `upstreamNetwork`) upstream sockets, counts `packetsIn`/`bytesIn`/`packetsOut`/`bytesOut`, and enforces `tunConfirmed` deltas before reporting success. | **Genuine** for `accessibility_testing`, `performance_testing`, `localization_testing`, and `PUBLIC_DATA_FETCH` |
| 11. Browser Page Inspect | [`browserPageInspectService.js`](../../netshare-backend/services/browserPageInspectService.js), [`browser_page_inspect_executor.dart`](../../Netshare/netshare_node_app/lib/services/browser_page_inspect_executor.dart) | Explicitly gated closed (`BROWSER_PAGE_INSPECT_EXECUTION_READY = false`, `browserPageInspectNetworkedRenderingAvailable = false`). No Android WebView/Chromium TUN boundary implemented. | **Incomplete / Fail-Closed (By Design)** |
| 12. Settlement, Disconnect & Recovery | [`taskSettlementService.js`](../../netshare-backend/services/taskSettlementService.js), [`socketService.js`](../../netshare-backend/services/socketService.js) | Atomic MongoDB transaction creates `TaskResult`, records `BandwidthUsage`, credits wallet idempotently (`task-reward:<taskId>`), updates `RoutingSession`, tears down `NetShareVpnService`. Disconnected or >35s silent nodes trigger `abortAndroidRoutesForNode`, invalidate `egressVerified`, and re-queue unstarted tasks (45s worker timer). | **Genuine** |

---

## 2. Ten Independent Success States (Do Not Conflate)

Each milestone below must be verified independently during testing. Passing an earlier stage does **not** imply a later stage works.

1. **Connected App:** App launches, reaches `/health/live`, authenticates user JWT (`node_participant` / `both`), and opens dashboard (`LoginScreen` -> `NodeDashboardScreen`).
2. **Registered Node:** `NodeDevice` document exists in MongoDB for the user (`POST /api/nodes/register`). Note: initial registration always sets `egressVerified: false` and `countryCode: "UNKNOWN"`.
3. **VPN Permission Granted:** `VpnService.prepare(context) == null` (`NetShareVpnBridge.checkPermission() == true`). Android OS dialog approved; no third-party VPN overriding profile.
4. **VPN / Node Foreground Service Running:** `NetShareNodeService` (notification ID `2027`) is running persistently with `PARTIAL_WAKE_LOCK` and Socket.IO connected (`NODE STATUS: Active`). *Important:* `NetShareVpnService` (ID `2026`, `tun0`) is **not** up yet while idle; it starts only during an assigned task.
5. **Backend Egress Country Verified:** `POST /api/nodes/verify-egress` returned `verified: true` from non-private, server-observed IP with valid `egressExpiresAt` > `now`, causing `GET /api/nodes/availability` to list that country.
6. **WebRTC Peer Connected:** `secure_route:offer`, `secure_route:answer`, and ICE candidates complete between `node-datachannel` (`webrtcPeerService.js`) and Flutter `RTCPeerConnection` (`AndroidWebRtcService`), reaching connected ICE/DTLS state.
7. **DataChannel Transfer:** DataChannel labeled `netshare-control` opens, backend claims task (`running`) and sends `task_request`, node replies with `task_result`, and backend sends `ack`.
8. **TUN Traffic Forwarding Confirmed:** During task execution, `NetShareVpnService` (ID `2026`) binds `10.254.1.0/24` + target `/32`, relays TCP segments through `tun0`, and produces `packetsInDelta > 0`, `bytesInDelta > 0` (`PUBLIC_DATA_FETCH` also requires `packetsOut > 0`, `bytesOut > 0`).
9. **Task Completed & Persisted:** `settleTaskResult` commits `TaskResult` inside a MongoDB transaction (`TestingTask.status = 'settled'`, real `statusCode`, `latencyMs`, `provenance`) and `secure_route:settled` is emitted.
10. **Wallet Reward Settled:** `addCredits` with idempotency key `task-reward:<taskId>` increments withdrawable node participant balance and logs wallet transaction + `ParticipationSession.creditsEarned`.

---

## 3. Physical-Device Test Checklist (15 Verification Tests)

Perform these tests in sequence on a physical Android device (Android 13+ recommended to cover runtime `POST_NOTIFICATIONS`) over a public HTTPS backend.

### Test 01 — Fresh Install, Onboarding & Auth
- **Exact Action:** Uninstall any prior build (`adb uninstall com.example.netshare_node_app`), install clean APK pointing to HTTPS URL, launch app, register/log in as `node_participant`, step through `OnboardingScreen` (Pages 1–4).
- **Expected Result:** Splash checks `/health/live`, login succeeds, onboarding shows `Battery Optimization` (Step 2) and `VPN Permission` (Step 3), lands on `NodeDashboardScreen`.
- **Backend Endpoint / Log:** `GET /api/auth/me` (`200`), Android UI `OnboardingScreen`.
- **Evidence Required:** Screenshot of Onboarding Step 3/4 + authenticated dashboard; ADB log showing HTTPS `BackendConfig` resolution (`!url.contains('127.0.0.1')`).
- **Pass Criteria:** Login & onboarding complete with zero HTTP fallback or cleartext errors.

### Test 02 — Node Registration
- **Exact Action:** Tap register device on dashboard (`RegisterNodeScreen` or auto-registration prompt) with a unique `deviceName`.
- **Expected Result:** Node created with `status: "inactive"`, `egressVerified: false`, `countryCode: "UNKNOWN"`, `region: "UNKNOWN"` (never pre-populated from client claim).
- **Backend Endpoint / Log:** `POST /api/nodes/register` (`201`), `GET /api/nodes/my-node` (`200`).
- **Evidence Required:** MongoDB `nodedevices` document showing `deviceId`, `egressVerified: false`, `connectionCountryCode` populated separately from `egressCountryCode: "UNKNOWN"`.
- **Pass Criteria:** `201` returned; `egressVerified === false` prior to participation/verification.

### Test 03 — Android VPN Permission Consent
- **Exact Action:** Ensure no external VPN is active; tap `Grant VPN Consent` (or tap Start Participation to trigger prompt) and tap **OK** on Android's system VPN dialog. Also deny once first (optional negative check) to verify graceful error handling.
- **Expected Result:** `NetShareVpnBridge.checkPermission()` flips from `false` to `true`; denying shows permission prompt cleanly without crashing.
- **Backend Endpoint / Log:** Local `MainActivity.kt` (`ACTION_REQUEST_VPN_PERMISSION` -> `RESULT_OK`); `logcat` tag `MainActivity` / `NetShareVpnService`.
- **Evidence Required:** `logcat` excerpt or screenshot showing VPN permission granted.
- **Pass Criteria:** `checkPermission()` returns `true`; no crash on cancel/accept.

### Test 04 — Persistent Foreground Service Notification
- **Exact Action:** Ensure Android notification permission is allowed; tap **Start Participation** on dashboard. Pull down the notification shade.
- **Expected Result:** `PUT /api/nodes/start` succeeds, Socket.IO connects, dashboard shows `NODE STATUS: Active`, persistent ongoing notification (`ID 2027`, channel `netshare_node_agent`) appears with **Stop Participation** button. Note: `tun0` VPN notification (`2026`) is not expected while idle.
- **Backend Endpoint / Log:** `PUT /api/nodes/start` (`200`), Socket `node_connect_ack`, `logcat` tag `NetShareNodeService`.
- **Evidence Required:** Screenshot of ongoing notification `2027` + `adb shell dumpsys activity services com.example.netshare_node_app` showing `NetShareNodeService` in `isForeground=true`.
- **Pass Criteria:** Ongoing notification visible, swipe-dismiss prevented, status `Active`.

### Test 05 — Background & Screen-Lock Persistence
- **Exact Action:** While participating (`NODE STATUS: Active`): (a) press Home/Back and use Chrome/YouTube for 90s; (b) lock phone screen for at least 3 minutes (more than 5x the 35s backend heartbeat timeout); (c) unlock and resume NetShare. Repeat/check with battery optimization unrestricted if OEM kills process.
- **Expected Result:** `NetShareNodeService` keeps running with `PARTIAL_WAKE_LOCK`; Dart emits `heartbeat` every 10s; backend does NOT evict node (`heartbeat timed out` absent); resuming NetShare restores active dashboard immediately via cached engine.
- **Backend Endpoint / Log:** Continuous backend `NodeHeartbeat` rows spaced ~10s apart; absence of `Node heartbeat timed out. Marking offline.` in backend logs; `NetShareNodeApplication` logs.
- **Evidence Required:** MongoDB `nodeheartbeats` timestamp series across the 3-minute screen-lock window + `dumpsys power` / notification screenshot.
- **Pass Criteria:** <=1 missed heartbeat gap (<35s max interval), Socket stays connected, `NodeDevice.status` remains `active`. *(Record as OEM-blocked FAIL if device Doze kills Dart timers, noting whether Battery Optimization unrestricted fixes it.)*

### Test 06 — Wi-Fi Connection & Verified Country
- **Exact Action:** Connect phone to Wi-Fi (cellular data off, no external VPN), wait up to 10s or start participation.
- **Expected Result:** Device hits `GET /api/nodes/egress-echo` -> `POST /api/nodes/verify-egress` via HTTPS proxy on Wi-Fi IP; backend sees public IPv4/IPv6, resolves ISO country, sets `egressVerified=true`, `lastNetworkType="wifi"`.
- **Backend Endpoint / Log:** `GET /api/nodes/egress-echo`, `POST /api/nodes/verify-egress`, `broadcastNodeStatus` (`availability_updated`).
- **Evidence Required:** `verify-egress` JSON (`verified: true`, `detectionMethod: "backend_http_egress"`, `maskedIp`, `countryCode`) + React client `/api/nodes/availability` showing that country online.
- **Pass Criteria:** `verified === true`, `countryCode !== "UNKNOWN"`, masked IP matches Wi-Fi ISP prefix (not `127.0.0.***.***`).

### Test 07 — Cellular Connection & IP Refresh
- **Exact Action:** Turn off Wi-Fi and switch to Mobile Data (LTE/5G) without restarting app. Wait 5–10 seconds.
- **Expected Result:** `NetShareNodeService` `NetworkCallback` fires `network_changed` (`networkType: "cellular"`); `ForegroundNodeService` emits `node:network_changed` + `POST /api/nodes/network-state`, reconnects if socket dropped, and re-runs `EgressProbeService.verifyNow()` over cellular IP.
- **Backend Endpoint / Log:** Socket `node:network_changed`, `POST /api/nodes/network-state`, `POST /api/nodes/verify-egress` (`networkType: "cellular"`).
- **Evidence Required:** Logs showing transition `wifi` -> `cellular` + updated `maskedIp` matching carrier prefix.
- **Pass Criteria:** Cellular public IP observed and re-verified automatically within 15s without manual restart.

### Test 08 — Wi-Fi to Cellular Immediate Invalidation Check
- **Exact Action:** While actively querying `/api/nodes/availability` (or checking DB/Socket listener on Admin/Client), switch Wi-Fi -> Cellular (or enable an external commercial VPN briefly, which also changes `externalVpnActive`). Observe backend state *immediately* upon transition before re-probe completes.
- **Expected Result:** On transition, backend clears `egressVerified: false`, `egressCountryCode: "UNKNOWN"`, `egressExpiresAt: null`, `countryCode: "UNKNOWN"` immediately; React client availability drops to `0` if this is the only node in that country, then restores only after fresh `verify-egress` passes.
- **Backend Endpoint / Log:** `node:network_changed` -> `node:egress_reverify_required`, `POST /api/nodes/network-state`, `availability_updated`.
- **Evidence Required:** Timestamped backend logs / Socket event capture proving `egressVerified: false` precedes the subsequent `verify-egress` (`verified: true`).
- **Pass Criteria:** Zero window where stale Wi-Fi country remains active under a different network without re-verification.

### Test 09 — Real Country Detection Accuracy
- **Exact Action:** Cross-check backend `egressCountryCode` / `egressCountryName` (and unverified `deviceObservedCountryCode`) on both Wi-Fi and Cellular against the carrier/ISP's actual geographic country.
- **Expected Result:** `egressCountryCode` matches real ISP exit country (offline MMDB lookup of server-observed IP, never `registered_country`).
- **Backend Endpoint / Log:** `POST /api/nodes/verify-egress` response + `NodeDevice` document.
- **Evidence Required:** Compare `verify-egress` response `countryCode` + `maskedIp` with expected ISP geography.
- **Pass Criteria:** Correct ISO-2 country resolved; non-routable/CGNAT IP (if encountered) safely yields `UNKNOWN` / `verified: false` rather than a fake country.

### Test 10 — Backend Egress Verification Anti-Spoof Check
- **Exact Action:** Send a manual `POST /api/nodes/verify-egress` test request (via `curl.exe` using node JWT) supplying spoofed body fields `{ "observedPublicIp": "8.8.8.8", "countryCode": "US", "egressVerified": true, "networkType": "wifi", "externalVpnActive": false }` AND a spoofed leftmost header `X-Forwarded-For: 1.1.1.1` through the HTTPS proxy.
- **Expected Result:** Backend ignores client `countryCode` / `egressVerified`, stores `8.8.8.***` only in `deviceObservedIp` (unverified diagnostic), uses right-to-left `X-Forwarded-For` from trusted proxy only, and sets `egressCountryCode` strictly from the real client IP.
- **Backend Endpoint / Log:** `POST /api/nodes/verify-egress` (`nodeController.js:1003-1102`), `extractFromForwardedHeader` (`geoIpService.js:219-235`).
- **Evidence Required:** Exact HTTP request/response JSON from `curl.exe`.
- **Pass Criteria:** Returned `countryCode` and `maskedIp` match actual caller IP, never `1.1.1.1` or spoofed `"US"`.

### Test 11 — WebRTC Peer Connection Establishment (Wi-Fi & Cellular)
- **Exact Action:** From React Client Dashboard, select the device's verified live country and submit a controlled HTTPS task (e.g., `performance_testing` or `PUBLIC_DATA_FETCH` with `https://example.com`). Run once on Wi-Fi and once on Cellular.
- **Expected Result:** BullMQ worker (`taskWorker.js`) runs `startAndroidSecureRouting`, emits `secure_route:offer` with `iceServers`; Android responds with `secure_route:answer` and ICE candidates; ICE & DTLS connect (`RoutingSession.status = 'active'`).
- **Backend Endpoint / Log:** Backend `[TaskWorker] Started secure Android route ...`, `RoutingSession` (`negotiating` -> `active`); Android `logcat` `AndroidWebRtcService`.
- **Evidence Required:** Backend logs + MongoDB `routingsessions` document (confirm no raw SDP or TURN password stored).
- **Pass Criteria:** ICE reaches connected state on both Wi-Fi and Cellular without `datachannel_open_timeout` (45s) or `ICE_TIMEOUT`.

### Test 12 — DataChannel Task Dispatch & Protocol Envelope
- **Exact Action:** Observe the open `netshare-control` WebRTC DataChannel during Test 11.
- **Expected Result:** `webrtcPeerService` `onOpen` claims `TestingTask` (`status: 'running'`), transmits version `1` JSON `task_request` (`msgId`, `routingSessionId`, `authorizedHost`, `authorizedPort`, `authorizedMethod`, `trafficPolicy`). Node validates target/SSRF, executes, sends `task_result` over DataChannel, and receives `ack` before peer closes.
- **Backend Endpoint / Log:** Backend `Task dispatched over WebRTC DataChannel` (`secureTaskRoutingService.js:149`), `secure_route:settled`; Android `AndroidWebRtcService` logs.
- **Evidence Required:** Backend log excerpt + `TaskSession.logs` entry `"Android WebRTC DataChannel opened; secure task dispatched."`.
- **Pass Criteria:** Task payload/result exchanged exclusively over DataChannel (legacy socket task transport unused).

### Test 13 — Actual Android TUN Packet Forwarding & Target Request
- **Exact Action:** During task execution in Test 11/12, inspect Android `logcat` for `NetShareVpnService` and `TaskExecutorService` / `PublicDataFetchExecutor`. Repeat test with **unauthorized** port/private URL attempt via negative API test (`http://127.0.0.1` -> must reject before dispatch) and confirm normal apps (e.g. Chrome browsing another domain) are untouched.
- **Expected Result:** `NetShareVpnService` establishes `tun0` (`10.254.1.0/24` + `/32` target IP(s), `addAllowedApplication(packageName)`), relays TCP segments via `protect()`/`upstreamNetwork`, logs `Authorized task TUN counters: packetsInDelta=... bytesInDelta=... confirmed=true`, and tears down TUN (`Stopping NetShare VPN tunnel`) cleanly after completion.
- **Backend Endpoint / Log:** Android `logcat` tags `NetShareVpnService`, `flutter` (`Authorized task TUN counters`); MongoDB `TaskResult.provenance` / `resultData.executions[0].tunForwarding`.
- **Evidence Required:** `logcat` showing `NetShare VPN interface established`, `Authorized TCP TUN relay started`, `packetsInDelta > 0`, `bytesInDelta > 0`, and saved `TaskResult` JSON (`httpStatus`, `latencyMs`, `responseSizeBytes`).
- **Pass Criteria:** `tunForwarding.confirmed === true`, HTTP `2xx`/`3xx` status persisted in `TaskResult`, TUN torn down afterwards, Wallet balance credited (`task-reward:<taskId>`).

### Test 14 — Disconnect & Recovery (Abrupt App/Network Loss)
- **Exact Action:** (a) Submit a task and toggle Airplane Mode **during** WebRTC negotiation or execution (before result arrives); (b) Wait 45–60s after Airplane Mode off / re-connect.
- **Expected Result:** Socket disconnect or heartbeat timeout (>35s) triggers `abortAndroidRoutesForNode`, closes `RoutingSession`, marks `NodeDevice.status = 'inactive'` and `egressVerified = false`. If unstarted at 45s timeout, `releaseUnstartedAssignment` re-enqueues or cleanly fails (`refundFailedTaskCredits`); if failed after execution failure, client receives refund (no node reward). When connectivity returns, `NodeSocketService` reconnects with 1s–15s backoff and re-verifies egress.
- **Backend Endpoint / Log:** `disconnectNode` / `startHeartbeatEvictionMonitor`, `abortAndroidRoutesForNode`, `refundFailedTaskCredits`, Android `NodeSocketService` reconnect log.
- **Evidence Required:** Backend logs + MongoDB `TestingTask`, `RoutingSession`, and `WalletTransaction` showing zero double-reward and clean refund/recovery.
- **Pass Criteria:** No hung `TestingTask` stuck in `assigned`/`running`; no orphan TUN interface active on Android; node reconnects cleanly.

### Test 15 — Egress Verification Expiry & Dynamic Region Invalidation
- **Exact Action:** Temporarily start backend with `EGRESS_COUNTRY_MAX_AGE_MS=120000` (2 minutes). Verify node egress on device, then block/pause periodic `EgressProbeService` (or toggle offline/stop probe timer in debug test, or verify what happens right after `egressExpiresAt` passes while socket heartbeats continue before the 3-min periodic probe fires!).
- **Expected Result:** Once `now > egressExpiresAt`, the next 10s `heartbeat` detects `!isCountryVerificationFresh(...)` (`socketService.js:949`), sets `egressVerified: false`, `egressCountryCode: 'UNKNOWN'`, emits `node:egress_reverify_required` + `availability_updated`. `GET /api/nodes/availability` immediately removes that country (zero available slots), and new task creation targeting that country fails gracefully.
- **Backend Endpoint / Log:** Socket `heartbeat` expiration branch (`socketService.js:949`), `GET /api/nodes/availability`, `POST /api/tasks`.
- **Evidence Required:** `availability` JSON before vs after expiry + rejected `POST /api/tasks` response (`400`/unavailable).
- **Pass Criteria:** Expired verification cannot fulfill tasks or keep a country available; restoring probe re-enables the country cleanly.

---

## 4. Exact PowerShell, ADB & Log Collection Commands

Run all commands from Windows PowerShell (`C:\Android\sdk\platform-tools\adb.exe`):

```powershell
$ADB = "C:\Android\sdk\platform-tools\adb.exe"

# 1. Verify USB / wireless ADB connection and ensure NO leftover adb reverse exists
& $ADB devices -l
& $ADB reverse --list
& $ADB reverse --remove-all

# 2. Check installed package, VPN consent/foreground state, and battery optimization
& $ADB shell pm list packages com.example.netshare_node_app
& $ADB shell dumpsys activity services com.example.netshare_node_app
& $ADB shell dumpsys deviceidle whitelist | Select-String netshare

# 3. Clear logcat buffer right before starting a test case, then stream filtered NetShare logs
& $ADB logcat -c
& $ADB logcat -v time | Select-String -Pattern "NetShare|flutter|VpnService|AndroidWebRtc|EgressProbe|NetworkCallback"

# 4. Save clean evidence log file during task execution (Ctrl+C to stop capture)
New-Item -ItemType Directory -Force -Path .\logs\device-test | Out-Null
& $ADB logcat -v time -d > .\logs\device-test\android_logcat_$(Get-Date -Format 'yyyyMMdd_HHmmss').txt
```

Inspect MongoDB state during verification (`mongosh`):

```powershell
mongosh "mongodb://127.0.0.1:27017/netshare_db?replicaSet=netshareLocalRs" --eval "
print('--- NODE ---');
printjson(db.nodedevices.find({}, {deviceName:1, status:1, egressVerified:1, egressCountryCode:1, egressExpiresAt:1, lastNetworkType:1, observedIp:1, egressIp:1, lastSeenAt:1}).toArray());
print('--- RECENT HEARTBEATS ---');
printjson(db.nodeheartbeats.find().sort({timestamp:-1}).limit(5).toArray());
print('--- RECENT TASKS ---');
printjson(db.testingtasks.find({}, {serviceType:1, targetUrl:1, targetRegion:1, status:1, assignedNodeId:1}).sort({createdAt:-1}).limit(5).toArray());
print('--- RECENT ROUTING SESSIONS ---');
printjson(db.routingsessions.find({}, {taskId:1, nodeId:1, status:1, closeReason:1, expiresAt:1}).sort({createdAt:-1}).limit(5).toArray());
print('--- RECENT TASK RESULTS ---');
printjson(db.taskresults.find({}, {taskId:1, success:1, statusCode:1, latencyMs:1, observedExitCountryCode:1, provenance:1}).sort({completedAt:-1}).limit(5).toArray());
"
```

---

## 5. Repeatable OPPO CPH2725 (Android 15) Physical Test Procedure

Keep USB local debugging and public HTTPS egress testing strictly separated:

| Mode | Android `--dart-define` | `adb reverse` | Backend `TRUST_PROXY` | Purpose |
|---|---|---|---|---|
| **USB Local Dev** | `NETSHARE_ENV=usb` (`http://127.0.0.1:8000/api`) | `adb -s 10b0eae2 reverse tcp:8000 tcp:8000` | Not required | Auth, UI, Socket.IO over USB (egress stays `UNKNOWN` / `local_loopback`) |
| **Public HTTPS Test** | `NETSHARE_ENV=production` + `NETSHARE_API_URL=https://<tunnel>/api` | **None** (`adb -s 10b0eae2 reverse --remove-all`) | `TRUST_PROXY=true`, `TRUSTED_PROXY_IPS=127.0.0.1,::1` | Real ISP GeoIP verification, client availability, and cellular handoff |

> [!IMPORTANT]
> Never pass `NETSHARE_ENV=development` (`BackendConfig.parseEnvironment` only accepts `usb`, `emulator`, `web`, or `production`). Never modify `.env` permanently for temporary tunnels — pass `TRUST_PROXY` and `TRUSTED_PROXY_IPS` only in the scoped test terminal session.

### Pre-Flight Checklist (OPPO CPH2725 / ColorOS)
1. Confirm MongoDB (`27017` replica set) is healthy locally and `netshare-backend/data/geoip-country.mmdb` is present.
2. On the OPPO device, grant **Unrestricted** battery usage (`Settings -> Apps -> netshare_node_app -> Battery usage -> Allow background activity` / disable pause app activity if unused) so ColorOS Doze does not suspend 10s Socket.IO heartbeats during screen lock.
3. Verify no active third-party VPN is running on Android unless intentionally executing a negative VPN-invalidation test.

### Execution Steps (Public HTTPS Verification)
1. **Start scoped proxy-trust backend (PowerShell Terminal 1):**
   ```powershell
   Set-Location f:\NetshareCode\NetshareCode\netshare-backend
   $env:TRUST_PROXY = "true"
   $env:TRUSTED_PROXY_IPS = "127.0.0.1,::1"
   npm start
   ```
2. **Start temporary Cloudflare Quick Tunnel (PowerShell Terminal 2) & copy `https://<host>.trycloudflare.com`:**
   ```powershell
   & "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://127.0.0.1:8000 --no-autoupdate
   ```
3. **Clear ADB reverse, build, install, and launch (PowerShell Terminal 3):**
   ```powershell
   $ADB = "C:\Android\sdk\platform-tools\adb.exe"
   & $ADB -s 10b0eae2 reverse --remove-all
   Set-Location f:\NetshareCode\NetshareCode\Netshare\netshare_node_app
   flutter build apk --debug --dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://<host>.trycloudflare.com/api
   & $ADB -s 10b0eae2 install -r .\build\app\outputs\flutter-apk\app-debug.apk
   & $ADB -s 10b0eae2 shell monkey -p com.example.netshare_node_app 1
   ```
4. **Verify Start -> Active -> Client/Admin Consistency -> Stop:**
   - Tap **Start Participation** on the phone and approve Android VPN consent if prompted.
   - Confirm Android UI shows `NODE STATUS: Active` and the verified country label (e.g., `Pakistan (PK)`).
   - Confirm `GET /api/nodes/availability` reports `totalOnlineNodes >= 1`, `totalEligibleNodes >= 1`, and the resolved country, and `GET /api/admin/nodes` reports matching `effectiveCountryCode`, `effectiveCountryName`, and `egressFresh: true`.
   - Tap **Stop Participation**, confirm UI returns to `NODE STATUS: Standby` / `Exit: Unverified`, and confirm zero `status: "active"` rows remain in `participationsessions` for the device.
5. **Mandatory Teardown After Test:**
   - Press `Ctrl+C` in Terminal 2 (`cloudflared`) and confirm `Get-Process cloudflared` returns empty.
   - Stop the `TRUST_PROXY=true` backend session if leaving USB-only dev mode.
   - If switching back to USB local testing, rebuild with `--dart-define=NETSHARE_ENV=usb` and run `& $ADB -s 10b0eae2 reverse tcp:8000 tcp:8000`.
