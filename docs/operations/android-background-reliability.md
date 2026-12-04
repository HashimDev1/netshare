# NetShare — Android Background Reliability & OPPO ColorOS Stabilization

**Target Device Audited & Tested:** OPPO `CPH2725`, Android `15` (API `35`), ColorOS.

---

## 1. Phase 1 Audit Summary (Code-Verified)

| Area | Primary Files | Audited Behavior & Gaps Found |
|---|---|---|
| Foreground Service & Android 15 FGS Types | [`AndroidManifest.xml`](../../Netshare/netshare_node_app/android/app/src/main/AndroidManifest.xml), [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt) | Uses `dataSync\|specialUse` foreground service (`NOTIFICATION_ID = 2027`, `stopWithTask="false"`, `START_STICKY`) plus task-scoped `NetShareVpnService` (`specialUse`, `ID = 2026`). Previously, `START_STICKY` null-intent restarts did not verify `wasDesiredRunning()`, and `onTimeout` emitted `service_stopped` (`fgs_timeout`) without clearing `desired_running` or triggering Dart-side session cleanup. |
| Cached FlutterEngine & Activity Lifecycle | [`NetShareNodeApplication.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeApplication.kt), [`MainActivity.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/MainActivity.kt) | Single synchronized cached engine (`ENGINE_ID = "netshare_node_engine"`) survives Activity backgrounding/closure (`shouldDestroyEngineWithHost() = false`), keeping timers and sockets alive without duplicating channels. |
| WakeLock Handling | [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt) | Holds one non-reference-counted `PARTIAL_WAKE_LOCK` (`NetShare::NodeParticipationWakeLock`, 6h cap) guarded by `if (wakeLock?.isHeld == true) return` and released cleanly on `shutdownService()` / `onDestroy()`. |
| NetworkCallback & Re-Verification | [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt), [`egress_probe_service.dart`](../../Netshare/netshare_node_app/lib/services/egress_probe_service.dart) | Monitors internet-capable networks while ignoring own `tun0`. Rapid transitions during an in-flight probe previously dropped follow-up verification calls once `_probeInFlight` was true. |
| Heartbeat & Socket.IO Recovery | [`socket_service.dart`](../../Netshare/netshare_node_app/lib/services/socket_service.dart), [`foreground_node_service.dart`](../../Netshare/netshare_node_app/lib/services/foreground_node_service.dart) | Emits `heartbeat` every 10s with real STUN/TUN metrics (`null` for unmeasurable CPU/memory). Previously, `_startRecoveryWatcher()` called `connect()` every 12s while offline—disposing an in-progress reconnect socket—and `onStatusChange(true)` did not re-verify egress if unverified after a backend restart. |
| Battery Restriction Detection | [`MainActivity.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/MainActivity.kt), [`vpn_service.dart`](../../Netshare/netshare_node_app/lib/services/vpn_service.dart) | Previously only read `PowerManager.isIgnoringBatteryOptimizations()`, returned `true` on `PlatformException` (`isBatteryOptimizationIgnored`), and lacked `ActivityManager.isBackgroundRestricted()` and `resolveActivity` checks. |

---

## 2. Changes Implemented

### Phase 2 — OPPO / Android Battery Guidance UX
- Added [`BatteryOptimizationScreen`](../../Netshare/netshare_node_app/lib/screens/battery_optimization_screen.dart) linked from:
  - [`node_dashboard_screen.dart`](../../Netshare/netshare_node_app/lib/screens/node_dashboard_screen.dart) (warning banner + `WidgetsBindingObserver` lifecycle status refresh)
  - [`profile_screen.dart`](../../Netshare/netshare_node_app/lib/screens/profile_screen.dart) (`Battery & Background Settings`)
  - [`onboarding_screen.dart`](../../Netshare/netshare_node_app/lib/screens/onboarding_screen.dart) (`Configure Battery Settings`)
- Added [`MainActivity.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/MainActivity.kt) platform methods (`getBatteryOptimizationStatus`, `openBatteryOptimizationSettingsWithDetails`, `openAppInfoSettingsWithDetails`) plus `<queries>` entries in [`AndroidManifest.xml`](../../Netshare/netshare_node_app/android/app/src/main/AndroidManifest.xml) for `IGNORE_BATTERY_OPTIMIZATION_SETTINGS` and `APPLICATION_DETAILS_SETTINGS`.
- Added [`BatteryOptimizationStatus`](../../Netshare/netshare_node_app/lib/services/vpn_service.dart) and changed `isBatteryOptimizationIgnored()` to fail closed (`false` on null/error) rather than falsely claiming unrestricted execution.
- Displays honest device model/OS (`OPPO · CPH2725 · Android 15`), Doze status (`Restricted` vs `Granted`), `ActivityManager.isBackgroundRestricted()` status, explicit intent fallback messages when unsupported, ColorOS manual instructions (`Settings -> Apps -> App management -> netshare_node_app -> Battery usage -> Allow background activity`), and explicit notice when ColorOS OEM toggles cannot be verified programmatically. Never alters battery settings silently.

### Phase 3 & 4 — Service Reliability, Timeout Handling & Reconnect Recovery
- [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt):
  - Added `NodeAgentStatePolicy.shouldStopOrphanedRestart(hasIntent, desiredRunning)` so null-intent OS restarts terminate cleanly with `START_NOT_STICKY` when participation is not desired.
  - Updated `onTimeout(startId, fgsType)` to clear `desired_running`, emit `service_stopped` (`reason: "fgs_timeout"`), release WakeLock/callback, and call `shutdownService()` cleanly without bypassing Android 15 quotas.
  - Added `NodeAgentStatePolicy.requiresOemBatteryGuidance(manufacturer)`.
- [`foreground_node_service.dart`](../../Netshare/netshare_node_app/lib/services/foreground_node_service.dart):
  - Added `_handleUnexpectedServiceStop(reason)` on `service_stopped` events to cancel periodic egress probes, clear desired-running preference, disconnect Socket.IO cleanly, and notify `NodeService.stopParticipation()`.
  - Handled `service_started` after OS restarts to trigger `_restoreRunningStateIfNeeded()`.
  - Triggered `_verifyEgressAndSyncNotification(reason: 'socket_reconnected')` when Socket.IO reconnects while egress is unverified (such as after backend restart or temporary drop).
- [`socket_service.dart`](../../Netshare/netshare_node_app/lib/services/socket_service.dart):
  - Added `_connectInFlight` guard to prevent concurrent `connect()` / `reconnect()` calls from spawning duplicate sockets.
  - Updated `_startRecoveryWatcher()` / `reconnect()` to nudge `_socket!.connect()` when an existing socket is disconnected rather than disposing active reconnect attempts every 12 seconds.
- [`egress_probe_service.dart`](../../Netshare/netshare_node_app/lib/services/egress_probe_service.dart):
  - Queued one follow-up `verifyNow()` run if a network change or reconnect occurs while `_probeInFlight` is active.

---

## 3. Verification Evidence

### Automated Suites (All Executed After Final Code Edits)
1. **Flutter Static Analysis (`Netshare/netshare_node_app`):**
   - `dart analyze lib test` -> **`No issues found!`**
2. **Flutter Unit & Widget Tests (`Netshare/netshare_node_app`):**
   - `flutter test --no-pub` -> **`141 passed, 0 failed`** (includes new tests in [`battery_optimization_guidance_test.dart`](../../Netshare/netshare_node_app/test/battery_optimization_guidance_test.dart)).
3. **Android Gradle Kotlin Unit Tests (`Netshare/netshare_node_app/android`):**
   - `.\gradlew.bat :app:testDebugUnitTest` -> **`BUILD SUCCESSFUL`** (**9 passed, 0 skipped, 0 failed** across `NodeAgentStatePolicyTest` [4 tests] and `TrafficPolicyTest` [5 tests] in JUnit XML reports).
   - *(Note: top-level `.\gradlew.bat testDebugUnitTest` fails in this Windows multi-drive workspace due to Gradle path-root mismatch on external `shared_preferences_android` on `C:` vs `build/` on `F:`, so `:app:testDebugUnitTest` targets the app module cleanly.)*
4. **Backend Regression Tests (`netshare-backend`):**
   - `npx vitest run tests/geoIpDetection.test.js tests/egressVerificationSecurity.test.js tests/regionAvailabilityService.test.js tests/nodeParticipantApiContract.test.js` -> **4 test files passed, 58 tests passed, 0 failed**.

### Physical OPPO `CPH2725` Verification
- **Executed & Verified Live (`adb -s 10b0eae2`, `NETSHARE_ENV=usb`, `adb reverse tcp:8000 tcp:8000`, no public tunnel):**
  - Built and installed updated debug APK on OPPO CPH2725 (Android 15).
  - Observed dashboard banner `"Background battery restriction active. Tap for OPPO / Android guidance."`.
  - Tapped banner and verified live [`BatteryOptimizationScreen`](../../Netshare/netshare_node_app/lib/screens/battery_optimization_screen.dart) output on device hardware:
    - `Battery Optimization Active`
    - `OPPO · CPH2725 · Android 15`
    - `Android Doze Exemption: Restricted (Not Exempt)`
    - `Background Restriction Bucket: Not Restricted`
- **Sustained Live Heartbeat Audit (`sess_mx56evrr_btlrg`, node `_id: 6acbcccddd8d779d08c2b158`):**
  - Observed `55` consecutive `NodeHeartbeat` records spanning **`539.88` seconds** (`2026-12-01T20:55:30.854Z` to `2026-12-01T21:04:30.734Z`).
  - Inter-heartbeat interval range: **`9.411s` min**, **`10.581s` max**, **`0` gaps > `35s`** (`gapsOver35Seconds: []`).
  - Concurrent `dumpsys` state: `NetShareNodeService` running with `isForeground=true foregroundId=2027`, `PARTIAL_WAKE_LOCK 'NetShare::NodeParticipationWakeLock' ACQ=-9m5s759ms LONG`, no Doze whitelist entry (`deviceidle whitelist` absent), and `mWakefulness=Awake` at the end-of-window inspection over USB.

---

## 4. Device Limitations & Remaining Blockers

1. **Unplugged / Prolonged Screen-Off Doze Beyond USB Session:** Although the `539.88s` (~9-minute) continuous session had zero heartbeat gaps > `10.581s`, the device was connected over USB and `mWakefulness=Awake` at final inspection (`02:04:36`). Unplugged deep-Doze survival without USB power remains to be validated when manually untethered over HTTPS.
2. **OPPO ColorOS Proprietary Battery Controls:** Standard Android APIs (`isIgnoringBatteryOptimizations`) cannot inspect ColorOS's *Allow background activity* or *Auto-launch* switches; users must verify them manually via App Info -> Battery usage.
3. **Android 15 `dataSync` 6-Hour Quota:** Declaring `dataSync|specialUse` subjects continuous sessions to Android 15's 6-hour rolling 24h `onTimeout()` boundary; [`NetShareNodeService.kt`](../../Netshare/netshare_node_app/android/app/src/main/kotlin/com/example/netshare_node_app/NetShareNodeService.kt) stops cleanly on `onTimeout` without bypassing quotas.
4. **WebRTC TURN & Cellular CGNAT End-to-End Task Test:** Still blocked until `WEBRTC_TURN_URL` / `WEBRTC_TURN_USERNAME` / `WEBRTC_TURN_CREDENTIAL` are provisioned and tested live on Wi-Fi and LTE/5G.
