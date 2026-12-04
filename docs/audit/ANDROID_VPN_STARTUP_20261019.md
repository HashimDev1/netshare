# Android VPN foreground startup repair — 2026-10-19

## Incident and root cause

The OPPO CPH2725 (Android 15) reported `ForegroundServiceDidNotStartInTimeException` for `NetShareVpnService` at 22:39:40.626 and 22:41:06.283 on October 18. Both exception traces were still present in the device's retained logcat and are preserved in [focused device logcat evidence](evidence/android-vpn-startup-20261019-logcat.txt). The traces identify the service and exception, but do not retain the triggering intent extras.

Source inspection found two concrete timeout paths. `MainActivity` called `startForegroundService()`, but `NetShareVpnService.startTunnel()` validated routing extras, parsed traffic policy, read preferences, and constructed a quota policy before calling `startForeground()`. An incomplete authorization returned through `stopSelf()` without ever promoting the service. Slow policy or storage work could also exhaust Android's foreground promotion deadline. This is a source-proven defect consistent with the reported exception; attributing either historical timestamp to a particular missing field would be speculation.

## Repair

- `onStartCommand(ACTION_START)` now creates the notification channel and promotes a valid `specialUse` foreground notification immediately, before parsing the request or touching VPN/network/storage state. A promotion failure logs the exception, publishes disconnected state, and stops that start ID.
- Invalid, malformed and conflicting start requests stop the foreground service and release any TUN route. An identical duplicate request keeps the established session; a conflicting authorization for the same routing session fails closed. A new session still tears down the old route before establishing the replacement.
- Stale TUN worker completion may stop only the worker's own VPN instance, protecting a replacement session.
- Flutter's native stop bridge sends an explicit `ACTION_STOP` command to the active VPN service and reports `stopping` while teardown is pending. The executor waits until the previous VPN has stopped, then requires a connected VPN with the expected routing-session ID and a ready `tun0` before executing the task. Native `getStatus()` and TUN metrics report connected only while the interface and forwarder are actually active.
- The manifest keeps `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_SPECIAL_USE`, the VPN service's `specialUse` type and subtype property, `BIND_VPN_SERVICE`, and its persistent notification channel. The unused `FOREGROUND_SERVICE_DATA_SYNC` declaration was removed. The installed package currently targets SDK 36 on an Android 15 / API 35 phone. Android's [foreground service launch guide](https://developer.android.com/develop/background-work/services/fgs/launch) and [type requirements](https://developer.android.com/about/versions/14/changes/fgs-types-required) require timely promotion and matching type/permission declarations. Background launch eligibility and OEM behavior still require physical evidence.

The authorized `/32` routes, selected port and method, captured physical upstream network, TUN relay, quota policy, WebRTC task binding, and settlement rules were not broadened or changed. Browser execution and experimental backend flags remain disabled.

## Validation

- `flutter test`: 133/133 passed. `flutter analyze`: no issues.
- Android `testDebugUnitTest`: BUILD SUCCESSFUL; `TrafficPolicyTest` had 5 tests and 0 failures/errors.
- `flutter build apk --debug --target-platform android-arm64`: BUILD SUCCESSFUL after the final worker ownership fix. APK: `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk`, package `com.example.netshare_node_app`, version 1.0.0 / code 1, min SDK 24, target SDK 36, 133,582,667 bytes, SHA-256 `863FE69DC5754F7FB75A17813443FBB2A58C2ED2D80BB4DE8E44A72BA55F8584`; Android Debug signing verified.
- Installed the final APK with `adb install -r` on OPPO CPH2725 (serial `10b0eae2`, Android 15/API 35); package metadata verified after install. `adb reverse --list` confirms `tcp:8000 tcp:8000`.
- APK manifest inspection confirms `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, `BIND_VPN_SERVICE`, service type `specialUse`, and subtype declaration. No `FOREGROUND_SERVICE_DATA_SYNC` permission remains.
- The app launches to its sign-in form, so there is no signed-in participant session on the device. The computer UI inventory also contained no signed-in client browser session. No account credentials were entered.
- An ADB shell attempt to start the non-exported VPN service was rejected by Android with `Permission Denial: service ... is not exported`. This did not exercise service startup and was not treated as a successful test. The service remains protected as declared.
- At the time of final checks, `http://127.0.0.1:8000/health/ready` could not connect and `netstat` showed no port 8000 listener. The process was not restarted or otherwise changed. This differs from the earlier session state and blocks authenticated client submission and backend result/settlement verification.
- Therefore the physical startup promotion, persistent foreground notification, actual TUN route, HTTPS task, WebRTC dispatch, persisted result, TUN deltas, and exactly-once ledger effects remain **unverified** on this build. The APK installs and opens; that alone does not establish VPN operation.

## Physical evidence

The retained device logs prove the two reported timeout crashes. There is no post-fix service-start trace because the installed app is unauthenticated and the non-exported service cannot be launched externally. A signed-in node account and running backend are needed to initiate a genuine participant session. A signed-in client session and a live backend are also needed to create the authorized one-run public HTTPS task. Do not infer VPN success from a start-service method return: the acceptance evidence must include foreground promotion, established route, WebRTC dispatch, positive real TUN deltas, HTTP response, persisted `TaskResult`, and once-only debit/reward entries for a named task.

## Previous five-run result and TUN counters

`TaskExecutorService` computes per-execution TUN packet/byte deltas and logs them during execution, but the `TaskResult` schema does not persist those raw counters. The Phase 10B audit explicitly records this limitation for its one- and three-run examples. Therefore an older five-run result lacking persisted TUN counters does not by itself prove that no packets crossed the VPN. Conversely, the reported foreground-service crash may have prevented that task from reaching the TUN. Without the task ID and surviving device logs, neither explanation can be assigned to that particular run. No historical counter values were reconstructed or inserted.

## Remaining checks

- Sign in to the node participant app on the OPPO and ensure backend port 8000 is running; then start and stop one genuine node participation session while collecting fresh logcat evidence. This verifies startup, sustained foreground status and orderly teardown.
- Use an already-authenticated client account to submit one authorized HTTPS GET to `https://example.com`, then collect its task ID, routing session ID, node ID, real TUN counter deltas, HTTP status/latency, persisted result and once-only wallet ledger evidence.
- Use a controlled endpoint with access to request logs if external source-IP verification is required.

## Follow-up: failed task teardown diagnosis (2026-10-20)

The user reported task `6ad68776d0662382a5f47b58` as failed. Read-only inspection of persisted TestingTask, TaskResult, TaskSession and RoutingSession records confirmed the task was an `accessibility_testing` request to `https://www.facebook.com/` in Pakistan for two runs. WebRTC DataChannel opened and the route became active, then failed seven seconds after creation with `TimeoutException: Previous VpnService did not stop`. The persisted HTTP status is `0`, with no latency or response bytes. The task never reached an HTTP request; this is not evidence that Facebook returned an HTTP failure. The legacy record contains no per-execution TUN byte/packet evidence.

Root cause was in the Android bridge: it called `Context.stopService(intent)` with an `ACTION_STOP` intent. That API stops the started state but does not deliver the intent to the VPN service while Android's VPN manager still binds it. The service could retain its TUN, while Flutter's five-second poll correctly timed out rather than starting another route over it.

`MainActivity` now sends `ACTION_STOP` to an active or connecting service using `startService(intent)`, allowing `onStartCommand()` to perform the existing safe TUN teardown. When no tunnel is active, the bridge retains its stop behavior. Routing authorization and settlement rules are unchanged. The fix rebuilt and installed on the connected OPPO CPH2725 with `NETSHARE_ENV=usb`; the Android arm64 debug build succeeded. `testDebugUnitTest` passed. The old task result was not rewritten. A new authorized HTTPS task and post-fix TUN/settlement evidence have not yet been recorded, so successful physical task execution is not claimed.
