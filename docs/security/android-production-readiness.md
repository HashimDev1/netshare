# NetShare Android Production-Readiness & Hardening Guide

This document records the Android node application (`Netshare/netshare_node_app`) security hardening configuration, release signing setup, network security enforcement, WebRTC ICE/TURN requirements, foreground lifecycle guarantees, and remaining operational risks.

---

## 1. Release Signing Setup (No Debug Keys)

[`android/app/build.gradle.kts`](../../Netshare/netshare_node_app/android/app/build.gradle.kts) no longer signs `release` builds with debug keys. Release packaging tasks (`assembleRelease`, `bundleRelease`, `packageRelease`, `sign*Release*`) fail closed with a `GradleException` unless valid release signing credentials are provided. Debug builds (`assembleDebug`, `testDebugUnitTest`) remain untouched.

### Generate a Release Keystore (Outside the Repository)

Store your keystore outside `f:\NetshareCode\NetshareCode` (or never commit it — both root [`.gitignore`](../../.gitignore) and [`android/.gitignore`](../../Netshare/netshare_node_app/android/.gitignore) ignore `key.properties`, `*.jks`, `*.keystore`, `*.p12`, and `*.pfx`).

```powershell
# Store outside git, e.g. $env:USERPROFILE\keystores\netshare-release.jks
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\keystores" | Out-Null
keytool -genkey -v `
  -keystore "$env:USERPROFILE\keystores\netshare-release.jks" `
  -alias netshare_release `
  -keyalg RSA `
  -keysize 4096 `
  -validity 10000
```

### Option A: Configure via Environment Variables (Recommended for CI/CD)

```powershell
$env:NETSHARE_ANDROID_KEYSTORE_PATH  = "$env:USERPROFILE\keystores\netshare-release.jks"
$env:NETSHARE_ANDROID_STORE_PASSWORD = "<store-password>"
$env:NETSHARE_ANDROID_KEY_ALIAS      = "netshare_release"
$env:NETSHARE_ANDROID_KEY_PASSWORD   = "<key-password>"

Set-Location f:\NetshareCode\NetshareCode\Netshare\netshare_node_app
flutter build apk --release `
  --dart-define=NETSHARE_ENV=production `
  --dart-define=NETSHARE_API_URL=https://<YOUR_PUBLIC_HOST>/api
```

### Option B: Configure via Untracked `android/key.properties` (Local Release Builds)

Create `Netshare/netshare_node_app/android/key.properties` (ignored by git):

```properties
storePassword=<store-password>
keyPassword=<key-password>
keyAlias=netshare_release
storeFile=C:\\Users\\<you>\\keystores\\netshare-release.jks
```

Environment variables take precedence over `android/key.properties` if both are present. Never commit `key.properties` or `.jks`/`.keystore` files.

---

## 2. Network Security & Transport Consistency

| Layer | Debug Behavior | Production / Release Behavior | Source |
|---|---|---|---|
| Android Manifest | Inherits `usesCleartextTraffic="false"` from main; Android 7+ defers to debug XML overlay | `android:usesCleartextTraffic="false"` | [`AndroidManifest.xml`](../../Netshare/netshare_node_app/android/app/src/main/AndroidManifest.xml), [`debug/AndroidManifest.xml`](../../Netshare/netshare_node_app/android/app/src/debug/AndroidManifest.xml) |
| Network Security Config | Permits HTTP **only** for `127.0.0.1`, `localhost`, `10.0.2.2`; trusts `system` CAs only | Denies **all** cleartext (`cleartextTrafficPermitted="false"`); trusts `system` CAs only (no `user` CA anchors) | [`main/res/xml/network_security_config.xml`](../../Netshare/netshare_node_app/android/app/src/main/res/xml/network_security_config.xml), [`debug/res/xml/network_security_config.xml`](../../Netshare/netshare_node_app/android/app/src/debug/res/xml/network_security_config.xml) |
| Dart `BackendConfig` | Permits `http://` for `usb`/`emulator`/`web` dev | Enforces `https://` for **all** hosts whenever `releaseMode == true` (`kReleaseMode`) or `NETSHARE_ENV=production` (including loopback) | [`backend_config.dart`](../../Netshare/netshare_node_app/lib/core/config/backend_config.dart) |
| HTTP TLS Validation | System trust store only (no `badCertificateCallback` overrides) | System trust store only | [`api_service.dart`](../../Netshare/netshare_node_app/lib/services/api_service.dart), [`backend_connectivity_service.dart`](../../Netshare/netshare_node_app/lib/services/backend_connectivity_service.dart) |

> [!NOTE]
> `TaskExecutorService` and `PublicDataFetchExecutor` run target requests through Dart sockets routed via `NetShareVpnService` (`tun0`). `PublicDataFetchExecutor` enforces `https://` only on port `443`; generic task types (`performance_testing`, `accessibility_testing`, `localization_testing`) remain bounded by server-issued `authorizedHost` / `authorizedPort` (`80`, `443`, `8080`, `8443`) and anti-SSRF IP filtering.

---

## 3. WebRTC ICE, STUN & TURN Configuration & Reliability

WebRTC signaling delivers per-session `iceServers` inside `secure_route:offer` from the backend (`WEBRTC_STUN_URLS`, `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL`). Android also validates and optionally merges build-time overrides via [`ice_server_config.dart`](../../Netshare/netshare_node_app/lib/core/config/ice_server_config.dart):

- `--dart-define=NETSHARE_WEBRTC_STUN_URLS=stun:stun.example.com:3478`
- `--dart-define=NETSHARE_WEBRTC_TURN_URL=turns:turn.example.com:5349`
- `--dart-define=NETSHARE_WEBRTC_TURN_USERNAME=<user>`
- `--dart-define=NETSHARE_WEBRTC_TURN_CREDENTIAL=<secret>`

Security, reliability, and diagnostic guarantees across [`env.js`](../../netshare-backend/config/env.js), [`webrtcPeerService.js`](../../netshare-backend/services/webrtcPeerService.js), [`secureTaskRoutingService.js`](../../netshare-backend/services/secureTaskRoutingService.js), [`webrtcSignalingService.js`](../../netshare-backend/services/webrtcSignalingService.js), [`allocationClaimService.js`](../../netshare-backend/services/allocationClaimService.js), [`ice_server_config.dart`](../../Netshare/netshare_node_app/lib/core/config/ice_server_config.dart), [`android_webrtc_service.dart`](../../Netshare/netshare_node_app/lib/services/android_webrtc_service.dart), [`socket_service.dart`](../../Netshare/netshare_node_app/lib/services/socket_service.dart), and [`foreground_node_service.dart`](../../Netshare/netshare_node_app/lib/services/foreground_node_service.dart):

1. Zero hardcoded STUN or TURN credentials anywhere in backend, Dart, or Kotlin.
2. Backend parses comma-separated `WEBRTC_TURN_URL` entries (`turn:` / `turns:`), validates host/port/transport, rejects incomplete credentials or control characters without logging secrets, and constructs structured native `IceServer` objects (`hostname`, `port`, `username`, `password`, `relayType: 'TurnUdp'`) for `node-datachannel` so credentials containing special characters (e.g., `:`, `@`, `+`, `/`, `=`) are never corrupted by URI string concatenation.
3. **Installed WebRTC Stack Limitation (`node-datachannel` / `libjuice`):** `libjuice` on the backend peer supports **UDP TURN (`turn:` with UDP)** only and ignores TCP/TLS TURN (`turns:` or `?transport=tcp`); additionally, `node-datachannel/polyfill` does **not** implement `restartIce()`. When both peers need relay traversal, `WEBRTC_TURN_URL` should include at least one reachable UDP `turn:` URI alongside any `turns:` URI sent to Android (`flutter_webrtc`). On ICE timeout (`WEBRTC_ICE_TIMEOUT_MS`, default 10s) or ICE/DataChannel failure, the backend performs a single clean terminal teardown (`secure_route:error`) rather than calling unsupported `restartIce()`.
4. Early remote ICE candidates arriving before `setRemoteDescription` on the backend are validated and buffered in a bounded per-session queue (`MAX_PENDING_ICE_CANDIDATES = 64`), flushed in FIFO order upon SDP application, and cleared on settlement/failure/timeout/close.
5. `webrtc:close`, `secure_route:error`, and `webrtc:closed` coordinate terminal state between Android and backend idempotently without double-decrementing `NodeDevice.currentActiveTasks` or releasing already `settled`/`completed` tasks, while `claimTaskOnNode` enforces canonical ISO/country-name normalization (`normalizeCountry`) and fresh high-confidence GeoIP MMDB verification matching `rankEligibleNodes`.
6. Missing STUN or missing TURN is explicitly logged via `AndroidWebRtcService.onLog` (`ForegroundNodeService.executionLogs`) at peer setup and startup—never silently assuming NAT/CGNAT traversal works. TURN usernames and credentials are never included in `IceConfigurationAssessment.summary` logs or backend validation errors.

---

## 4. Background Lifecycle, Permissions & Cleanup

- **Android 13+ Notification Permission (`POST_NOTIFICATIONS`):** Requested gracefully in `ForegroundNodeService.start()` via `MainActivity` (`checkNotificationPermission` / `requestNotificationPermission`). Denial logs a warning instead of crashing.
- **Android 14+ Foreground Service Types:**
  - `NetShareNodeService` declares `foregroundServiceType="dataSync|specialUse"` with `FOREGROUND_SERVICE_DATA_SYNC`, `FOREGROUND_SERVICE_SPECIAL_USE`, and `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`.
  - `NetShareVpnService` declares `foregroundServiceType="specialUse"` (`BIND_VPN_SERVICE`).
  - Both services wrap `startForeground(...)` in `try/catch` (`NetShareNodeService.kt` + `NetShareNodeApplication.kt` `FGS_START_FAILED`), rolling back Dart running state cleanly if Android 14+ blocks background FGS promotion.
- **Android 15 FGS Timeout (`onTimeout`):** [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt) implements `onTimeout(startId, fgsType)` to emit `service_stopped`, release locks, unregister network callbacks, and call `shutdownService()` before the OS raises `ForegroundServiceDidNotStopInTimeException`.
- **WakeLock & Cleanup:** `PARTIAL_WAKE_LOCK` (non-reference-counted, 6-hour safety timeout) and `ConnectivityManager.NetworkCallback` are cleanly released in both `shutdownService()` and `onDestroy()`.
- **Battery Optimization & Minimal Permissions:** `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is deliberately absent from `AndroidManifest.xml`; onboarding only opens `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` on user action.

---

## 5. Remaining Risks & Pre-Store Operational Notes

1. **R8 / ProGuard Minification Disabled (`isMinifyEnabled = false`):** Code shrinking is currently left off in `build.gradle.kts` because no `proguard-rules.pro` rules have been written/tested for `flutter_webrtc` JNI classes or reflection-based plugins. Enable and verify with `-keep` rules before Play Store submission.
2. **Application ID (`com.example.netshare_node_app`):** `defaultConfig.applicationId` in `build.gradle.kts` still uses the placeholder `com.example.*` namespace, which Play Store rejects. Update cleanly across Gradle, Kotlin package/channels, and backend/docs when finalizing distribution identity.
3. **Physical-Device Verification Pending:** Signing, manifest/network security config, Flutter analyzer/tests, Gradle unit tests, and release APK compilation were verified locally; live physical Android 13/14/15 behavioral checks (VPN consent, carrier CGNAT + TURN relay, OEM Doze screen lock, and real HTTPS backend execution) remain to be run using [android-device-integration-test.md](../operations/android-device-integration-test.md).
4. **TURN Server Provisioning:** Without a reachable `turns:`/`turn:` server configured via backend `WEBRTC_TURN_*` (or build-time `--dart-define`), symmetric NAT / cellular carriers can still drop WebRTC ICE connections despite HTTPS/Socket.IO working.
