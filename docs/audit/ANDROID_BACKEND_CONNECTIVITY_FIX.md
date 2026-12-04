# Android Backend Connectivity and Reconnection Fix

**Date:** 2026-10-20  
**Device:** OPPO CPH2725, Android 15, ADB serial `10b0eae2`  
**Backend:** Existing local process on port 8000; not restarted by this work.

## Findings

The failure was caused by several independent conditions that could look identical in the mobile UI:

1. The Flutter app had previously used the Android emulator alias `10.0.2.2` as its development default. That address does not reach the Windows host from a physical phone. The development default is now the phone's `127.0.0.1` through `adb reverse`.
2. ADB reverse belongs to the current USB/ADB connection and disappears after a cable or ADB reconnect. The app cannot restore that host-side mapping itself.
3. Splash did not check backend health or readiness. REST timeout and transport errors were all reported as “Cannot reach backend,” while HTTP authentication and availability responses were thrown as generic exceptions.
4. Node dashboard code swallowed all node and wallet API errors, which could present a transport failure as an unregistered node.
5. Node Socket.IO derived its server address by replacing every `/api` substring in the REST URL and had no visible reconnect state or manual retry.

The backend binds with Node's default host behavior, exposes `/health/live` and `/health/ready`, permits originless mobile REST/Socket.IO requests, and uses the standard `/socket.io` path. Live health probes succeeded on this machine. Android release cleartext remains disabled by the main manifest; only the debug manifest permits the local HTTP development endpoint.

## Changes

- Added one `BackendConfig` for USB, emulator and production environments. It derives REST, health and Socket.IO addresses from the same API URL, normalizes `/api`, and rejects HTTP for release/production configurations.
- Added bounded liveness/readiness probes with a 4-second request timeout, three attempts, exponential backoff, obsolete-probe cancellation, and distinct `starting`, `unreachable`, `timedOut`, `authenticationRequired`, `unavailable`, and `connected` states.
- Splash checks backend readiness while starting. Login displays the current connection state and a Retry Connection action. Authentication errors remain authentication errors.
- `ApiService` preserves HTTP status and classifies 401, 403, 503, validation, server, timeout, and transport failures. Business POST/PUT calls are never retried by the transport layer.
- `ClientApi` now distinguishes unreachable/timeout/401/403/503 instead of labelling server responses as network errors.
- App resume runs a health check. An already active node requests a Socket.IO reconnect only after readiness succeeds.
- Socket.IO now uses the shared origin and `/socket.io`, an 8-second connection timeout, bounded reconnect attempts with capped backoff, authentication logging, online/offline state and explicit reconnect support.
- The node dashboard only treats an actual 404 as an unregistered node and exposes execution-plane state and retry.
- Added `scripts/netshare-demo-connect.ps1` to check host liveness/readiness, find the authorized phone, restore and verify ADB reverse, test the phone's health request, and optionally watch for USB reconnection. It never starts or stops backend or database processes.

## Configuration

| Mode | Build setting | REST URL | Socket.IO |
|---|---|---|---|
| Physical USB debug | `--dart-define=NETSHARE_ENV=usb` | `http://127.0.0.1:8000/api` | `http://127.0.0.1:8000/socket.io` |
| Android emulator debug | `--dart-define=NETSHARE_ENV=emulator` | `http://10.0.2.2:8000/api` | `http://10.0.2.2:8000/socket.io` |
| Production/release | `--dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://…/api` | configured HTTPS endpoint | same HTTPS origin, `/socket.io` |

## Validation performed

- Connectivity tests cover mode selection and URL normalization, HTTP requirement for production, liveness plus readiness, backend becoming ready, bounded timeouts, authentication classification, superseded checks, and single-attempt POST behavior.
- Full Flutter suite: **142 passed** before the final obsolete-check cancellation assertion was added; the focused connectivity suite after that assertion passed **10/10**. `flutter analyze` passed before the cancellation addition; rerun result is recorded below after final verification.
- Android `testDebugUnitTest`: **BUILD SUCCESSFUL**.
- Backend Phase 0 and Phase 1 regression: **49 tests passed** using the separate `netshare_connectivity_test` database and the existing `netshareLocalRs` replica set. The command uses `NODE_ENV=test`, so it does not bind port 8000. An initial attempt with the wrong replica-set name failed to connect and made no changes to the running service database.
- PowerShell helper syntax parsed successfully. Live run returned host `/health/live` HTTP 200, `/health/ready` HTTP 200, verified `UsbFfs tcp:8000 tcp:8000`, and passed `curl http://127.0.0.1:8000/health/live` on the phone.
- Physical cold launch reached Sign In and displayed **Connected successfully**. After temporarily removing only the ADB reverse rule, the app displayed **Backend unreachable. Check USB and ADB reverse.** Restoring the rule with the helper and reopening the app returned it to **Connected successfully**. The app was closed/reopened without stopping backend or MongoDB.
- Final APK was installed with `adb install -r`; the follow-up launch restored the existing signed-in session and loaded the Node dashboard. The live authenticated dashboard data therefore loaded after app restart. The connection chip appears on Sign In; an authenticated home screen is shown after the persisted token succeeds.
- Final APK: `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk`; SHA-256 `52016E1C92CCA8A598664F0C1F0A93024B465DFCFE5066D1EFD3C92ABAF0469E`. Device package and current UI/health capture: [device evidence](evidence/android-backend-connectivity-20261020.txt).

## Remaining limits

- User credentials were not available in this validation, so account login and authenticated REST calls are not claimed as physically tested.
- The node was not started on device, so authenticated Socket.IO handshake, heartbeat reconnection, VPN compatibility during outage, task execution, and settlement were not physically tested.
- Backend restart recovery and physical USB unplug/replug were not tested. Backend restart is excluded to avoid disrupting the active service; the helper's watch mode is available for a user-controlled cable reconnect.
- “Permanent” reliability is not certified across repeated user-controlled USB reconnects, backend restarts, other devices, or production network conditions.

## Demo instructions

1. Start MongoDB and the backend using the normal project workflow. Do not start a second copy if port 8000 is already serving the project.
2. Connect the authorized OPPO by USB with USB debugging enabled.
3. Run `powershell -ExecutionPolicy Bypass -File .\scripts\netshare-demo-connect.ps1`. For automatic mapping restoration after reconnect, add `-Watch` and leave the PowerShell window open.
4. Build/run the physical device with `--dart-define=NETSHARE_ENV=usb` (the new debug APK uses this setting).
5. Confirm **Connected successfully** on the sign-in screen before entering credentials. Existing signed-in users return to their dashboard after the health and `/api/auth/me` checks. If disconnected, use Retry Connection and run the helper to restore ADB reverse.
6. After login, verify normal authenticated API access. Start participation only after the device's VPN permission and account authorization are confirmed.

