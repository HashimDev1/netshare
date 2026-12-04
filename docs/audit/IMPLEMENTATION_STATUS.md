# NetShare — Implementation Status

## Authoritative Comprehensive Audit (2026-11-22)

Conducted an exhaustive, code-level, skeptical implementation and production readiness audit of the entire NetShare monorepo post-Phase 16B. No application logic, flags, or database records were modified. Automated test suites were executed against isolated replica-set databases:
- **Backend:** 307/307 PASS across 24 test files on isolated test DB `netshare_audit_test_db` / port 18199.
- **Frontend (React):** 38/38 PASS across 7 test suites, ESLint clean (0 errors), Vite production build clean (1938 modules).
- **Mobile (Flutter):** 139/143 PASS, `flutter analyze` clean (0 errors, 0 warnings); 4 failures in `client_role_test.dart` and `phase9_test.dart` due to uncommitted UI layout changes.
- **Android Native:** 5/5 PASS in `TrafficPolicyTest.kt`.
- **Physical Verification Baseline:** Phase 10B OPPO CPH2725 (Android 15) verification remains the sole physical hardware baseline (1-run/3-run HTTPS GET over TUN with verified bytesInDelta/packetsInDelta, MongoDB persistence, and double-entry settlement). Physical Android testing of Phases 11-16 remains deferred.

Authoritative documentation produced:
- [Complete Implementation Audit](NETSHARE_COMPLETE_IMPLEMENTATION_AUDIT.md)
- [Audit Executive Summary](NETSHARE_AUDIT_EXECUTIVE_SUMMARY.md)
- [Verified Remaining Work Backlog](NETSHARE_VERIFIED_REMAINING_WORK.md)

---

## Phase 16A - E-commerce monitor backend (2026-10-17)

Implemented a disabled-by-default backend for public JSON price and availability monitoring. A monitor stores its client-defined product, HTTPS/443 URL, region, price and optional stock paths, currency, bounded interval/run count, and prepaid credit budget. It schedules one-run `PUBLIC_DATA_FETCH` tasks over the existing Android WebRTC/VpnService execution pipeline and atomically records price/stock observations, history, failures, and refunds. Safe JSON path validation blocks prototype/unsafe access; original JSON numeric lexemes are converted to exact integer minor units. `ECOMMERCE_MONITOR_ENABLED=false` and `PUBLIC_DATA_FETCH_ENABLED=false` remain in effect.

API: `POST/GET /api/ecommerce-monitors`, `GET /api/ecommerce-monitors/:id`, `GET /api/ecommerce-monitors/:id/history`, and `DELETE /api/ecommerce-monitors/:id`; bearer authentication and owner scoping are enforced. Focused tests **8/8 PASS**; full backend regression **302/302 PASS across 23 files** on isolated replica-set DB and test port 18160 with all experimental flags off. Phase 16B UI has since been completed (see below); physical Android testing remains deferred. See [Phase 16A audit](../archive/phases/PHASE16A_ECOMMERCE_MONITOR.md).

## Phase 16B - E-commerce monitoring UI and results (2026-10-17)

Implemented authenticated React and Flutter monitor inventory, capability-gated creation, persisted observation details/history, price and stock timelines, safe minor-unit currency display, cancellation confirmation with backend-returned refund totals, and development-only `DEMO DATA` previews. The Task Results hub links to the separate monitor results without changing existing task results. React uses the Phase 16A contract and requires both e-commerce and public-data capabilities to create; historical reads remain available where the backend permits. Both production flags remain false.

Validation: backend regression **302/302** on isolated DB/test port 18161; React tests **38/38**, ESLint and production build pass; Flutter tests **133/133**, analysis clean, and Android arm64 debug build pass. No screenshot was captured: this environment provided no browser runtime, and headless Chrome failed before rendering. Physical Android testing remains deferred. See [Phase 16B audit](../archive/phases/PHASE16B_ECOMMERCE_UI.md).

## Phase 15A - Results and evidence dashboard (2026-10-17)

Implemented the authenticated React results hub and Flutter results screen, service/region/status filters, pagination, execution history, service-specific evidence, stored-record performance charts, monitoring timelines and node evidence views. The read-only evidence layer calculates metrics from persisted records and preserves missing values. Uptime summaries distinguish HTTP mismatches from successes and use nearest-rank p50/p95. The node UI no longer invents 45 ms latency or 100% reliability; the client overview no longer assumes success without outcomes. Existing measured TUN deltas, response-header timing and supported localization headers are preserved for future ordinary-task records without changing execution, VPN, WebRTC, allocation or settlement decisions.

Validation: backend 294/294 tests; React 32/32 tests, ESLint and production build; Flutter 128/128 tests and analysis with no issues; Android debug APK build. Browser verification covers seven labeled presentation views and five authenticated client routes at 1440x900 / 100% zoom, including the actual service filter, with three additional evidence-section captures. Authenticated browser fixtures exist only in an isolated test database. Production execution flags for Public Data Fetch, Regional Uptime, Content Change and Browser Page Inspect remain false. Development fixtures are prominently labeled DEMO DATA, and their UI routes are excluded from production builds.

The current application database has neither documented Phase 10B task ID. Historical physical labels require an authorized persisted record; audit-document numbers are not imported into account data. Physical Android acceptance and controlled source-IP evidence remain deferred. This does not change any SRS completion denominator or declare deferred E2E complete. See [Phase 15A audit and screenshots](../archive/phases/PHASE15A_RESULTS_EVIDENCE.md).

## Phase 14B — Content Change Monitor UI (2026-10-17)

Completed the React and Flutter client interfaces for the Content Change Monitoring service. Clients can configure target public HTTPS endpoints, review cryptographic SHA-256 baseline hashes, inspect execution history timelines, and manage active monitors with automatic credit refunding.
- React Portal: Added `src/pages/client/contentChangeMonitorView.js`, `ContentChangeMonitors.jsx` & `.css`, `CreateContentChangeMonitor.jsx` & `.css`, and `ContentChangeMonitorDetails.jsx` & `.css`. Displays total monitors, active monitors, detected changes, completed checks, and credit usage. Added routes `/client/content-monitors`, `/client/content-monitors/new`, `/client/content-monitors/:id` and "Content Change" sidebar navigation with `FileDiff` icon.
- Flutter App: Added `ClientApi` content change methods, typed `ContentChangeMonitor`, `ContentChangeTrend`, `ContentChangeSummary`, and `ContentChangeRun` models, `ContentChangeMonitorsScreen`, `CreateContentChangeMonitorScreen`, and `ContentChangeMonitorDetailsScreen`, plus dashboard operations menu action.
- Status Distinctions: Strictly distinguishes `FIRST OBSERVATION`, `NO CHANGE`, `CONTENT CHANGED`, and `FETCH FAILED`. Transport/HTTP failures never pollute baseline hashes or increment change counts.
- Cryptographic Integrity: Strictly indicates that only 64-character SHA-256 hashes are persisted and bounded to 16 KiB. No synthetic diffs or raw HTML storage claims are displayed.
- Dual Capability Gating: Form submission and scheduled creation are disabled unless **both** `CONTENT_CHANGE_MONITOR_ENABLED` and `PUBLIC_DATA_FETCH_ENABLED` are true.
- Verification: React unit tests **25/25 PASS**, ESLint clean (0 errors, 0 warnings), Vite production build **PASS**; Flutter tests **120/120 PASS across 15 test files**, `flutter analyze` clean (0 issues), Android arm64 debug APK build **PASS** (105.1s); backend regression **282/282 PASS**. Physical Android testing remains deferred. See [Phase 14B audit](../archive/phases/PHASE14B_CONTENT_CHANGE_MONITOR_UI.md).

## Phase 14A — Content Change Monitor Backend (2026-10-16)

Implemented the backend foundation for public website content change monitoring as a separate, feature-gated service (`CONTENT_CHANGE_MONITOR_ENABLED=false`). Monitors schedule public HTTPS checks (JSON, HTML source, plain text up to 16 KiB) exclusively through the existing authorized Android WebRTC/VpnService `PUBLIC_DATA_FETCH` execution pipeline. The backend never fetches client targets directly.
- Monitor Lifecycle & Rules: Clients configure target HTTPS URL (port 443, no credentials/fragments), target region, check interval (5–1440 min), maximum runs (1–500), and prepaid credit budget. All queries and mutations are client-owner scoped with strict validation and `Idempotency-Key` protection.
- Change Detection Engine: Uses SHA-256 content hashing. First valid execution sets the baseline content hash (`first_observation`). Subsequent successful checks compare against the previous valid baseline (`no_change` or `changed`). Transport failures, timeouts, and non-2xx HTTP errors record `failed` without updating baseline or change counts, ensuring failure does not get misinterpreted as content change.
- Credit Accounting & Settlement: Prepaid budget is reserved upon creation. Each executed run consumes credits; failed runs return reserved run credits back to the monitor's available budget. Cancellation or natural exhaustion automatically refunds all remaining unspent credits to the client's wallet. Exactly-once settlement guards prevent duplicate billing.
- Durable Scheduler: MongoDB-backed scheduler uses atomic `findOneAndUpdate` claims and optimistic locking (`scheduledRuns`) to dispatch due monitors. Automatically suppressed unless both `CONTENT_CHANGE_MONITOR_ENABLED=true` and `PUBLIC_DATA_FETCH_ENABLED=true`.
- APIs: `POST /api/content-change-monitors`, `GET /api/content-change-monitors`, `GET /api/content-change-monitors/:id`, `DELETE /api/content-change-monitors/:id`, and updated capability flag in `GET /api/tasks/capabilities`.
- Verification: Dedicated test suite `tests/phase14aContentChangeMonitor.test.js` **17/17 PASS**. Full backend regression **282/282 PASS across 21 test files**. Backend only; no UI changes; physical Android testing remains deferred. See [Phase 14A audit](../archive/phases/PHASE14A_CONTENT_CHANGE_MONITOR.md).

## Phase 13B — Regional uptime monitor UI (2026-10-16)

Completed the React and Flutter client interfaces for the existing Regional Uptime Monitoring backend. Clients can now view, search, filter, and schedule regional uptime monitors, inspect live status metrics and budget consumption, and review execution history with response status codes, p50/p95 latency metrics, and failure diagnostics.
- React Portal: Added `src/pages/client/regionalUptimeView.js`, `UptimeMonitors.jsx`, `CreateUptimeMonitor.jsx`, and `UptimeMonitorDetails.jsx` with full glassmorphic cyber aesthetics, dynamic price quotes from `/tasks/estimate`, wallet balance checking, and safe `Idempotency-Key` headers. Registered routes `/client/uptime-monitors`, `/client/uptime-monitors/new`, `/client/uptime-monitors/:id` and sidebar navigation.
- Flutter App: Added `ClientApi` uptime endpoints (`uptimeMonitors`, `uptimeMonitor`, `createUptimeMonitor`, `cancelUptimeMonitor`) with `DELETE` and custom header support, typed `UptimeMonitor`/`UptimeSummary`/`UptimeRun` models, `UptimeMonitorsScreen`, `CreateUptimeMonitorScreen`, and `UptimeMonitorDetailsScreen`, plus client dashboard action.
- Truthful Metrics: Shows real observed metrics only (`N/A` and `--` for null samples); never fabricates monitoring data. Added cancel control with refund confirmation for active monitors (`DELETE /api/uptime-monitors/:id`); no fake pause controls added.
- Feature Gating: Respects backend capability (`regionalUptimeMonitorEnabled`); keeps feature disabled/unavailable when feature flag is false (`REGIONAL_UPTIME_MONITOR_ENABLED=false`).
- Verification: React tests **16/16 PASS**, ESLint clean (0 errors, 0 warnings), Vite build clean; Flutter tests **110/110 PASS across 14 test files**, `flutter analyze` clean (0 issues), Android arm64 debug APK build **PASS**; backend regression **265/265 PASS**.
- Physical Android testing remains deferred. See [Phase 13B audit](../archive/phases/PHASE13B_REGIONAL_UPTIME_MONITOR_UI.md).

## Phase 13A - Regional uptime monitoring (2026-10-15)

Added a backend-only `REGIONAL_UPTIME_MONITOR` service with a feature flag disabled by default. Authenticated clients can define public HTTPS/443 checks by region, expected status, bounded interval/run count, and a prepaid credit budget. A Mongo-backed scheduler atomically reserves each run and creates one ordinary `performance_testing` GET task, which follows the existing task allocation and secure WebRTC/VpnService/TUN route. The backend does not fetch monitored sites. Mongo unique indexes, a one-run in-flight limit, durable queue reconciliation, transaction settlement, and idempotency keys prevent duplicate execution and billing. Run history records timestamps, status, latency, success/failure and errors; uptime includes no-response failures as downtime.

- API: `POST/GET /api/uptime-monitors`, `GET/DELETE /api/uptime-monitors/:id`; all owner-scoped and restricted to client roles. Monitor creation requires `Idempotency-Key` and reserves the authorized budget; cancellation stops new probes and refunds unused credits.
- Phase 13A focused tests **6/6 PASS**. Full backend regression **265/265 PASS across 20 files** on an isolated local replica-set database, with the feature flag off. Ordinary task routing/settlement regression **20/20 PASS**.
- Physical Android tests remain deferred. No client UI was added. See [Phase 13A audit](../archive/phases/PHASE13A_REGIONAL_UPTIME_MONITORING.md) for bounds, API payloads, accounting rules, and activation gates.

## Phase 12F - Browser egress solution (2026-10-15)

Reviewed Phase 12A-12E audits and the current Android VPN/TUN, WebRTC dispatch, browser executor, and resource policy. Selected a separate browser APK in a dedicated managed work profile, with its own profile-scoped always-on lockdown VPN and a native, task-scoped egress broker. This is the strongest defensible on-device target that preserves the existing personal-profile node VPN and WebRTC routes. Android supplies per-app VPN and profile-owner lockdown building blocks, but the current node app has neither a managed browser profile nor a proven Chromium host/renderer routing boundary.

- No networked browser prototype was safe to implement without the managed profile and physical Android verification. No production code, routes, flags, task behavior, or UI were changed. The browser task remains fail-closed before network activity.
- Architecture audit compares shared-app full-tunnel, ordinary per-app VPN, managed-profile broker, and remote Chromium options; it defines deny-by-default handling and an implementation/test roadmap. See [Phase 12F audit](../archive/phases/PHASE12F_BROWSER_EGRESS_SOLUTION.md).
- Browser focused tests **8/8 PASS**; full Flutter tests **100/100 PASS**; Flutter analysis clean; Android arm64 debug APK **PASS**. No physical device test was run. Backend flag default and Android rendering latch remain off.
- Readiness: **BLOCKED** pending managed-profile prototype, renderer/UID routing proof, full IPv4/IPv6/DNS/UDP/redirect/subresource/VPN-loss instrumentation tests on physical Android, and production screenshot storage. If managed profiles cannot be required, evaluate the remote Chromium plus authenticated node egress tunnel as a separately approved product/privacy architecture. Ad Verification remains out of scope.

## Phase 12E — Browser task client UI (2026-10-15)

Prepared React and Flutter client forms and task-detail viewers for the persisted `BROWSER_PAGE_INSPECT` v1 contract. Both forms use the authenticated backend capability; with the capability false they show **Coming Soon**, disable the prepared viewport/timeout/screenshot controls, and block submission. Future enabled submissions reuse the existing target URL, region, quote, and task APIs. Result details display bounded page metadata, metrics, rendered text, and errors as inert text. Screenshot bytes are fetched only through the existing authenticated owner endpoint and checked before preview/download; upload grants and storage paths are never exposed. No browser execution, WebView, WebRTC, VPN, or settlement behavior changed.

- Backend **259/259 PASS** with experimental flags disabled; React **9/9 helper tests PASS**, build/lint PASS; Flutter **100/100 PASS**, analysis clean.
- Android arm64 debug APK: **PASS** at `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk`.
- Browser feature flag and readiness latches remain disabled. Networked rendering remains blocked pending the Phase 12D egress boundary and deferred device verification.

See [Phase 12E audit](../archive/phases/PHASE12E_BROWSER_TASK_CLIENT_UI.md).

## Phase 12D — Secure browser egress (2026-10-15)

Audited the Android TUN/VpnService, WebRTC dispatch, and browser resource policy. The current VPN includes the node app, installs only the task subnet and authorized IPv4 target `/32` routes, has no default/IPv6 route or VPN DNS configuration, and forwards IPv4 TCP only. Chromium DNS, changed-host redirects, third-party resources, service-worker traffic, WebSockets, QUIC/UDP and other destinations are therefore not demonstrably contained by this TUN. A broad route in the shared app identity could also capture existing WebRTC/control and task sockets, which the current TUN cannot safely forward. No route or network fallback change was made.

The browser task still fails before DNS, VPN startup, WebView creation, or socket activity. Backend flag and backend/Android readiness latches remain disabled. Added a regression that checks navigation, redirect, subresource and service-worker requests are rejected before DNS while task-scoped egress is unavailable. Dart tests cannot prove physical Chromium/TUN containment; physical verification remains deferred.

- Phase 12D audit: [secure browser egress](../archive/phases/PHASE12D_SECURE_BROWSER_EGRESS.md).
- Focused browser egress tests **8/8 PASS**; Flutter **97/97 PASS** and analysis clean; Android arm64 debug APK **PASS**; backend **259/259 PASS across 19 files** on an isolated local replica-set database with both experimental flags disabled. An initial shared-database backend run collided with stale Phase 9 legacy phone fixtures; the isolated full run passed.
- Readiness: **BLOCKED** until a platform-enforced, task-scoped deny-by-default renderer network boundary is designed and physical route-loss/fallback behavior is verified. Do not enable `BROWSER_PAGE_INSPECT_ENABLED`.

## Phase 12C — Private screenshot storage (2026-10-15)

Added a private screenshot artifact lifecycle for future `BROWSER_PAGE_INSPECT` results. Authenticated assigned nodes obtain a short-lived one-use grant bound to task, node, routing session, exact PNG length, and SHA-256 digest. Development bytes are stored in a private local object store behind a production adapter interface; MongoDB stores lifecycle metadata and the four-field opaque v1 reference only. Uploads validate the PNG signature/structure, dimensions, body limit, identity, route state, expiry, and exact digest. Owner-only retrieval requires the persisted `TaskResult` reference and returns download-only, `nosniff`, sandboxed, private/no-store responses. Expired grants/artifacts, abandoned uploads, failed/cancelled tasks, and unreferenced objects are cleaned automatically.

- Phase 12C security tests: **8/8 PASS**.
- Full backend regression: **259/259 PASS across 19 files** with `PUBLIC_DATA_FETCH_ENABLED=false` and `BROWSER_PAGE_INSPECT_ENABLED=false`.
- React production build and ESLint: **PASS**; Flutter tests **97/97 PASS**; Flutter analysis clean; Android arm64 debug APK build **PASS**.
- Browser execution remains fail closed. The backend readiness latch, Android rendering latch, and environment flag remain disabled; no WebView or physical E2E success is claimed.
- A production private object-store adapter and verified task-scoped Chromium egress boundary remain deployment blockers.
- See [Phase 12C audit](../archive/phases/PHASE12C_PRIVATE_SCREENSHOT_STORAGE.md) for storage/API contracts, lifecycle rules, security evidence, and blockers.

## Phase 12B — Android browser executor (2026-10-15)

Added `BROWSER_PAGE_INSPECT` v1 parsing, WebRTC DataChannel dispatch, cancellation, identity binding, a strict browser resource-policy model, screenshot-capture preparation, and versioned failure-result serialization to the Android Flutter node. The implementation is deliberately **fail closed**: it creates no WebView, no browser socket, no DNS lookup, and no VPN route because the current TUN is limited to a single authorized target route and cannot prove that WebView redirects, subresources, service workers, or Chromium-originated requests cannot fall back to the physical network. The backend flag and code-side readiness latch both remain disabled; no UI, ad-verification, screenshot-storage, transport, VPN-forwarder, or payment change was made.

- New focused Flutter security tests cover strict v1 contract parsing, private/rebound/timeout DNS, redirects, subresources, service workers, cancellation, unauthorized node binding, screenshot DataChannel prohibition, and the no-network fail-closed path.
- Validation: **8/8 focused browser tests PASS**, **97/97 full Flutter tests PASS**, `flutter analyze` clean, Android arm64 debug APK build PASS, and **251/251 backend tests PASS across 18 files** on a fresh isolated database with both experimental service flags disabled.
- Networked browser execution and physical E2E are **BLOCKED**, rather than reported as complete. A native task-scoped Chromium egress boundary, private artifact lifecycle, and device/TUN evidence are required before the latches can open.
- See [Phase 12B audit](../archive/phases/PHASE12B_ANDROID_BROWSER_EXECUTOR.md) for the contract, enforced behavior, limits, and required next implementation.

## Phase 12A — Secure browser execution foundation (2026-10-15)

Added the separate `BROWSER_PAGE_INSPECT` v1 backend contract and bounded task/result storage. The contract limits a task to one public HTTPS/443 GET, a 320–1920 by 320–2160 viewport, 1–20 second load timeout, 32 KiB extracted UTF-8 text, 64 resources, 8 MiB total transfer, and 2 MiB screenshot artifacts. Requests reject arbitrary scripts, headers, cookies, credentials, and unknown fields. Results bind task, route, node, and region, validate the final URL against the original origin and existing public target/DNS policy, and persist via the current transactionally idempotent settlement.

Android WebView is **not** yet authorized to execute this service: the existing TUN only routes the task subnet and the authorized destination IP set on one port, while browser pages may request additional destinations. Platform request interception also has known gaps. A code-side readiness latch stays closed even if the environment flag is set; `BROWSER_PAGE_INSPECT_ENABLED=false` is the default. There is no screenshot object store or retrieval endpoint. No Android or physical-device execution, UI, or ad-verification changes were made.

- Backend full regression: **251/251 PASS across 18 files**, using an isolated MongoDB replica set and port with `PUBLIC_DATA_FETCH_ENABLED=false` and `BROWSER_PAGE_INSPECT_ENABLED=false`.
- Focused browser/public-fetch/settlement suite: **18/18 PASS**.
- Architecture, blocker, result/request contracts, and future screenshot lifecycle: [Phase 12A audit](../archive/phases/PHASE12A_SECURE_BROWSER_EXECUTION_FOUNDATION.md) and [SRS change proposal](../requirements/changes/PHASE12A_BROWSER_PAGE_INSPECT_SRS_PROPOSAL.md).
- Next Android work: isolated no-script renderer plus per-request public DNS/redirect authorization and a deny-by-default task-scoped egress path that demonstrably cannot use WebView's unmediated fallback. Implement private artifact upload, registry, authorized retrieval, expiry, and cleanup. Do not open the readiness latch until both pass security tests.

## Phase 11E — Public Data Fetch hardening (2026-10-14)

The v1 `PUBLIC_DATA_FETCH` path was audited across backend dispatch/result validation, WebRTC DataChannel, Android VpnService/TUN executor, persisted `TaskResult`, and React/Flutter result viewers. Two confirmed gaps were fixed: backend result validation now requires the one-run success rate to agree with the reported success state; Android VPN readiness/metrics waits now obey the task deadline and recheck cancellation before any successful result can be returned. Regression coverage was added for contradictory result claims, exact 16 KiB multibyte UTF-8 content, debit/reward idempotency, delayed final TUN metrics, stalled stream cancellation, and invalid media charset. Existing public HTTPS/443, DNS/IP pinning, redirect revalidation, TUN binding, content/encoding and result ownership safeguards remain in place. `PUBLIC_DATA_FETCH_ENABLED=false`.

- Backend: **247/247 PASS across 17 files**, including malformed/spoofed result rejection, duplicate result handling, task-level debit/reward idempotency and owner authorization for persisted fetch content.
- React: **4/4 tests PASS**; production build PASS; ESLint PASS. Vite emitted a non-blocking large-chunk advisory.
- Flutter: **89/89 tests PASS**; `flutter analyze` clean; Android arm64 debug APK build PASS at `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk`.
- All automated regression/build checks ran with `PUBLIC_DATA_FETCH_ENABLED=false`.
- Physical Android Public Data Fetch E2E: **DEFERRED** until final project testing; no device test or E2E pass is claimed.
- Remaining acceptance gate: perform JSON, HTML-source, and plain-text fetches on a physical Android node through the authorized TUN route; verify persisted result ownership, TUN counters, and exactly-once client debit/node reward as specified by Phase 11D.

See [Phase 11E hardening audit](../archive/phases/PHASE11E_PUBLIC_DATA_FETCH_HARDENING.md). The feature remains disabled.

## Phase 11C — Public Data Fetch client UI (2026-10-14)

React and Flutter now gate `PUBLIC_DATA_FETCH` submission on the authenticated backend capability. Both use the existing target, region, estimate, and submission APIs, and show only the persisted, owner-authorized `TaskResult.publicFetch`. JSON is formatted as text; HTML source is escaped/displayed as text only and downloaded as `.html.txt` with a plain-text MIME type. Result metadata and explicit failed, empty, invalid, and oversized states are included. Existing testing services, result polling, CSV reports, ratings, and settlement are preserved. `PUBLIC_DATA_FETCH_ENABLED=false`; the option stays unavailable.

- Backend regression: **244/244 PASS** across 17 test files, including disabled capability and cross-client task-detail authorization.
- React: **4/4 public fetch helper tests PASS**; Vite production build PASS; full ESLint PASS.
- Flutter: **87/87 PASS**; `flutter analyze` has no issues.
- Android arm64 debug APK build: **PASS** at `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk`.
- Automated cases cover both sides of feature gating, JSON formatting, safe HTML source handling, plain-text download, encoding/type/status/size rejection, failed/empty results, and My Tasks navigation to the existing detail API.
- Physical Android verification and end-to-end settlement remain **unverified / blocked** because no device is attached; no physical E2E pass is claimed. Keep the service disabled until that gate is completed.

See the [Phase 11C audit](../archive/phases/PHASE11C_PUBLIC_DATA_FETCH_CLIENT_UI.md). Phases 11A and 11B remain historical records for the backend and Android execution stages.

## Phase 11B — Android public data fetch execution (2026-10-14)

The existing Android DataChannel executor now handles `PUBLIC_DATA_FETCH` v1 through its verified VpnService/TUN route, with public HTTPS/443 DNS and same-origin redirect checks, bounded UTF-8 JSON/HTML/plain text content, session/node binding, deduplication and cancellation. Flutter tests **81/81 PASS**, Flutter analysis clean, backend regression **243/243 PASS**, and Android arm64 debug APK build **PASS**. No Android device is attached, so physical TUN and end-to-end settlement acceptance remain blocked. The backend flag stays **`PUBLIC_DATA_FETCH_ENABLED=false`** and the service is not in the UI. See [Phase 11B audit](../archive/phases/PHASE11B_ANDROID_PUBLIC_DATA_FETCH.md).

## Phase 11A — Public Data Fetch backend foundation (2026-10-14)

`PUBLIC_DATA_FETCH` has a backend-only, versioned DataChannel task/result contract and bounded `TaskResult.publicFetch` storage. The service is disabled by default (`PUBLIC_DATA_FETCH_ENABLED=false`) and is not available in the client or Android node. HTTPS GET, port 443, same-origin redirects, public DNS targets, no credentials/cookies/custom headers, JSON/HTML/plain text and a 16 KiB response limit are required. The backend validates task/node/session identity and reuses the existing exactly-once transactional settlement; it does not fetch client targets. See [SRS proposal](../requirements/changes/PHASE11A_PUBLIC_DATA_FETCH_SRS_PROPOSAL.md) and [Phase 11A audit](../archive/phases/PHASE11A_PUBLIC_DATA_FETCH.md). Android execution and physical-device acceptance remain pending. **Full backend suite: 243/243 passed across 17 files**, using an isolated MongoDB test database and port (2026-10-14).

## Phase 10A — Real client task results (2026-10-11)

Implemented GET-only accessibility (HTTP reachability), performance (GET duration/size), and localization (response language observations). Unsupported ad, UX, compliance, and other methods are rejected. Android DataChannel execution now carries actual per-execution records plus aggregate observations; backend validates/binds and persists them, with exactly-once transactional settlement. React and Flutter details and CSV read the persisted result. No response preview is returned. See [Phase 10A audit](../archive/phases/PHASE10A_REAL_TASK_RESULTS.md). Physical CPH2725 GET executions passed in Phase 10B; controlled endpoint egress logs and broader device/network coverage remain outstanding.

## Phase 9 — Release Blocker Closure (authoritative, 2026-10-09)

This section supersedes the historical Phase 8 snapshot below. Completed phases were preserved; only the 20 partial FRs, API compatibility and production-path regressions were addressed. SRS and Chapter 3 were not changed.

- **221/221 backend tests PASS** (12 files, real isolated MongoDB replica set); **62/62 Flutter tests PASS**; **flutter analyze clean**; **5/5 native Kotlin tests PASS**.
- **Frontend production build/full lint PASS**; **Android arm64 debug build PASS**, actual APK minimum **24**, target **36**.
- **API 21 BLOCKED by the current toolchain**: Flutter 3.41.9 defines minimum 24 and resolved `shared_preferences_android 2.4.23` requires 24. Direct Gradle manifest merging with app minimum 21 failed against that dependency. No manifest override or SRS change masks this failure.
- **73 DONE / 11 PARTIAL / 0 NOT_DONE of 84 FRs (86.90%)**. Newly DONE: FR2.3, FR2.5, FR5.4–5.6, FR12.3–12.4, FR13.3–13.4.
- Implemented validated owner profile photos; confirmed transactional role changes; Flutter node withdrawals with retry idempotency; admin bandwidth/network KPIs, individual details and separate audited read-only restriction. Credential/OTP/API-key redaction and allocation/account-state race guards were hardened.
- Implemented canonical unique phone-only identity, web/Flutter email/SMS selection and bounded real-provider adapter; no live SMS delivery is claimed.
- Startup now migrates legacy phone and financial idempotency indexes explicitly. Shared contact numbers on email accounts remain untouched; genuine SMS-identity or transaction-key conflicts fail closed with actionable diagnostics.
- Implemented UTC quota rollover, persisted native TUN-byte caps/pacing, measured transfer counters, session activity and bounded STUN diagnostics with explicit measurement provenance. Invalid limits and edits during active tasks are rejected. Device/network acceptance remains blocked/unverified.
- Removed mobile manual/simulated task completion and retired the desktop Socket.IO task daemon. Production tasks remain authorized DataChannel execution only. Explicit integration-fixture modules remain, not a production fallback.
- A single Android VPN lease prevents overlapping routes from stopping or replacing another task's tunnel; failures clean up only owned resources.
- Real-device E2E, background/lock/revoke/handover, actual quota/speed enforcement, TURN/NAT, live SMS/ML, Docker and production infrastructure remain external acceptance gates. API 21 also requires a compatible toolchain/dependency migration, not merely hardware.
- Phase 8 NFR/performance findings are historical and unchanged, not rerun or upgraded by Phase 9: 23 strict NFRs = 12 MET / 5 PARTIAL / 6 UNVERIFIED.

Exact evidence and limits: [release report](RELEASE_CANDIDATE_REPORT.md), [84-row traceability](REQUIREMENTS_TRACEABILITY.md), [current backlog](../archive/IMPLEMENTATION_BACKLOG.md). **Release NOT READY. Phase 9 stopped here.**

## Historical Phase 8 snapshot (superseded where Phase 9 differs)
> Generated: 2026-09-26 | Updated: 2026-10-08 | Master status register of all modules and features

## Phase 8 — Release Candidate Validation (NOT READY)

Historical Phase 8 evidence, superseded by the Phase 9 section above where changed. Phase 0–7 implementation records below are preserved history, not blanket production acceptance. No new product features were added in Phase 8; that phase fixed failed validation/security/transaction/deployment checks.

- Backend: **205/205 PASS** across 10 files on real MongoDB 8.2.7 single-member `phase8rs`; baseline 179 plus 26 acceptance cases.
- Flutter: **50/50 PASS**, analysis clean; Android arm64 debug APK PASS. APK minimum API 24 conflicts with SRS OE-1 API 21.
- Frontend: production build and **full ESLint PASS**; no configured browser test suite. Backend/frontend/agent npm audits: **0 known vulnerabilities**.
- Real replica-set commit/rollback, bounded multiple-client/node allocation, duplicate settlement, payment/wallet/stock/OTP races and local restart/fallback recovery: **PASS**. Local replica is not authenticated production/HA/failover evidence.
- Actual production HTTP workflow: SMTP-sink signup OTP → node consent → allocation → real desktop native DataChannel → real HTTPS GET → exactly-once settlement → rating/report/manual payments/orders/disputes/notifications/admin: **PASS in that stated scope**, not Android/TUN or external cash.
- Android real-device E2E, background/screen lock, VPN revoke and Wi-Fi/mobile switch: **BLOCKED** (no device or AVD). STUN/TURN/NAT-separated connection: **UNVERIFIED**. Live Python ML health: BLOCKED by missing dependencies; unavailable/timeout JS fallback PASS.
- Docker production configuration hardened; runtime **BLOCKED** because CLI/daemon unavailable. No Compose runtime PASS or deployment is claimed.
- Official SRS: **84 FRs**, not the old 64-row subset. **64 DONE / 20 PARTIAL (76.19%)** with explicit scope/gaps. Strict NFRs: **23 total — 12 MET / 5 PARTIAL / 6 UNVERIFIED**, plus 32 separately audited interface/constraint statements.
- Actual local p50/p95 benchmark and limitations: [PERFORMANCE_RESULTS.md](PERFORMANCE_RESULTS.md). Local threshold passes do not establish deployed network, page-load, fleet or device NFRs.
- Regressions fixed: production demo/legacy funding/execution, authorization/redaction/password change, OTP lockout/atomic wallet activation, atomic allocation/timeout/task debit/settlement/marketplace financial effects, durable recovery, replay-safe observational telemetry, fake measurement defaults, Android authorized execution-count handling, frontend API routing/polling/lint and dependency vulnerabilities.
- Remaining product constraints include daily allowance rollover/strict enforcement, actual speed caps/speed/packet-loss measurements, phone-only/verification choice, validated profile photos, stored role changes, Flutter node withdrawals and incomplete admin detail/KPI surfaces. These are not silently counted as full SRS compliance.

Evidence and exact gate limitations: [RELEASE_CANDIDATE_REPORT.md](RELEASE_CANDIDATE_REPORT.md), [REQUIREMENTS_TRACEABILITY.md](REQUIREMENTS_TRACEABILITY.md), [NFR_AUDIT.md](NFR_AUDIT.md), [FINAL_DEPLOYMENT_CHECKLIST.md](../operations/FINAL_DEPLOYMENT_CHECKLIST.md). **Release candidate NOT READY. STOP after Phase 8.**

---

## Status Legend
- 🟢 **DONE** — Implemented with the explicitly stated evidence; not implicit real-device or production certification
- 🟡 **PARTIAL** — Some components exist but complete requirement doesn't work  
- 🔵 **MOCK_ONLY** — UI or placeholder exists, real functionality absent  
- 🔴 **NOT_STARTED** — No meaningful implementation  
- ⚫ **NOT_APPLICABLE** — Explicitly excluded from scope  

---

## Phase 0 Production Foundation (COMPLETE)
- **Phase 0 Production Foundation is COMPLETE**
- **New files added**: config/env.js, lib/logger.js, lib/shutdown.js, middleware/requestId.js, middleware/otpProtection.js, routes/healthRoutes.js, services/emailService.js, services/targetValidationService.js, scripts/createAdmin.js, tests/phase0.test.js, vitest.config.js, .env.example, .gitignore (root + backend)
- **Modified files**: server.js (Helmet, CORS, request IDs, health routes, graceful shutdown, structured logging), authController.js (removed admin role, added email OTP), walletService.js (MongoDB transactions, idempotency), authMiddleware.js (config-based), errorMiddleware.js (centralized error handling), config/db.js (logger integration), generateToken.js (config-based), nodeController.js (removed fake latency), User model (OTP tracking fields), CreditTransaction model (idempotencyKey), Register.jsx (removed admin option), docker-compose.yml (removed hardcoded secrets), authRoutes.js (OTP protection middleware), socketService.js (CORS restriction)
- **Backend file count**: was 35 source files, now 48 source files (13 new)
- **Documentation added**: 5 ops/security docs, 1 baseline doc

---

## Phase 1 Production Hardening (COMPLETE)
- **Phase 1 is COMPLETE — 49/49 tests passing**
- **Bugs fixed**: stopParticipation crash (req.body?.reason), draining→inactive transition, ParticipationSession.stopReason enum, health model weights, test expectation corrections, hardcoded fake latency defaults
- **New files**: docs/architecture/TELEMETRY_CONTRACT.md, BANDWIDTH_ACCOUNTING.md, SPEED_CAP_DESIGN.md, NODE_HEALTH_MODEL.md, NODE_LIFECYCLE.md
- **Modified**: nodeController.js, nodeHealth.js, NodeDevice.js, ParticipationSession.js, tests/phase0.test.js, tests/phase1.test.js, vitest.config.js

---

## Phase 2A Secure Routing Foundation (COMPLETE)
- **Phase 2A is COMPLETE — 30/30 new tests passing (79/79 total)**
- **New files**: models/RoutingSession.js, services/routingSessionService.js, services/webrtcSignalingService.js, tests/phase2a.test.js
- **Modified**: services/socketService.js (signaling registration, cleanup timer), models/TaskSession.js (simulatedSecureChannel removed)
- **RoutingSession states**: created → negotiating → active → recovering → completed/failed/expired
- **WebRTC signaling events**: webrtc:offer, webrtc:answer, webrtc:ice_candidate, webrtc:close
- **Security**: identity binding (taskId+nodeId+clientId), SHA-256 token hash, timing-safe comparison, token rotation on transitions, stale session cleanup
- **simulatedSecureChannel**: fully removed from TaskSession schema

---

## Phase 2B Real WebRTC Data Channel (COMPLETE)
- **Phase 2B is COMPLETE — 35/35 new tests passing (114/114 total across all phases)**
- **WebRTC Stack**: Integrated `node-datachannel` with W3C `RTCPeerConnection` polyfill compatibility layer for backend peer operations and integration testing.
- **New files**: `services/webrtcPeerService.js`, `tests/phase2b.test.js`
- **Modified files**:
  - `config/env.js`: Environment-based STUN (`WEBRTC_STUN_URLS`) and TURN (`WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL`) configuration. Never hardcoded credentials. Development fallback to public Google STUN. Configurable timeouts (`WEBRTC_ICE_TIMEOUT_MS`, `WEBRTC_DC_OPEN_TIMEOUT_MS`, `WEBRTC_IDLE_TIMEOUT_MS`, `WEBRTC_MAX_ICE_RESTARTS`).
  - `services/webrtcSignalingService.js`: Multi-step token refresh rotation (`webrtc:token_refresh`), ICE restart coordination (`webrtc:ice_restart`), and controlled DataChannel signaling relays (`webrtc:dc_message`).
  - `models/RoutingSession.js`: Added diagnostic fields (`iceRestartCount`, `dcOpenedAt`, `dcMessageCount`) and timeout reason enums (`ice_restart_timeout`, `dc_open_timeout`, `idle_timeout`).
  - `services/routingSessionService.js`: Added `recordDcOpen`, `recordDcMessages`, and integrated `iceRestartCount` increments into recovery flows.
- **Protocol Envelope (Version 1)**: Reliable, ordered DataChannel messages with schema: `{ v: 1, sessionId, type, msgId, payload, sentAt }`, deduplication/idempotency tracking, and ping→pong keepalive.
- **Security & Privacy**: Zero persistence of raw SDP, ICE credentials, or TURN passwords. Strict sessionId binding verification. Loopback test isolation.

---

## Phase 2D Real Controlled Task Routing (CODE COMPLETE — ANDROID E2E BLOCKED)
- **Phase 2D Backend & Node Implementation**: COMPLETE (126/126 backend tests passing across 5 test suites; 10/10 Flutter tests passing; Dart analyze clean with 0 errors/warnings; Android Gradle `compileDebugKotlin` BUILD SUCCESSFUL).
- **Loop-Safe Forwarding Architecture**:
  - Removed flawed `builder.addDisallowedApplication(packageName)` from `NetShareVpnService.kt`.
  - Replaced with standard Android loop-safe `protect(socket)` / `protect(fd)` so outbound residential target connections bypass the tunnel without causing routing loops, while task traffic enters and traverses the controlled TUN interface.
  - Active native `TunForwarderThread` reads raw IP packets from TUN descriptor (`FileInputStream`), handles ICMP ping probes with checksum recalculation, drops arbitrary unauthorized traffic, and tracks live throughput metrics (`packetsIn`, `bytesIn`, `packetsOut`, `bytesOut`).
- **Target Authorization & SSRF Filtering**:
  - Backend (`targetValidationService.js`) and Node Agent (`secureTaskExecutor.js`) + Flutter (`task_executor_service.dart`) independently enforce:
    - Target host must match task's `authorizedHost`.
    - Target port must match task's `authorizedPort` (strict web ports only: 80, 443, 8080, 8443; non-standard ports like 22, 25, 6379, 3306 are blocked).
    - Method strictly restricted to GET/HEAD.
    - Anti-SSRF: blocks loopback (`127.0.0.0/8`, `::1`), RFC1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), and cloud metadata IPs (`169.254.169.254`, `metadata.google.internal`).
    - Unsafe HTTP redirects are inspected; redirects pointing to private, metadata, or unauthorized ports are rejected rather than followed.
- **Controlled End-to-End Routing Service**:
  - Created `services/secureTaskRoutingService.js`: binds `TestingTask` → `RoutingSession` → WebRTC DataChannel message (`task_request`) → Residential Execution → `task_result`.
  - Idempotent Settlement: `settleTaskResult()` guarantees exactly-once `TaskResult` storage and dynamic wallet credit settlement (idempotency key + status checks + concurrency lock).
  - Lifecycle: transitions `RoutingSession` cleanly through `created` → `negotiating` → `active` → `completed` (or `failed`) and releases WebRTC peer connection resources.
- **Android E2E Emulator/Device Test Status**: **BLOCKED**
  - Host environment has no physical Android device connected (`adb devices` list is empty) and no Android emulator AVDs configured (`emulator -list-avds` returns empty).
  - In strict compliance with instructions, real Android execution is reported as **BLOCKED** rather than claiming Phase 2 complete.

## Phase 2E Final Secure Routing Validation (BLOCKED)
- **Automated validation**: PASS — 130/130 backend tests and 17/17 Flutter tests pass; `flutter analyze` reports no issues; Android arm64 debug APK `assembleDebug` is BUILD SUCCESSFUL.
- **Security validation**: PASS at backend, Node Agent, and Flutter unit/integration level for unrelated public hosts, localhost/loopback, RFC1918, metadata targets, unauthorized ports/methods, DNS resolution failure, and unsafe/cross-host redirects.
- **Exactly-once validation**: PASS at automated integration level. Duplicate/concurrent result delivery stores one task result and one reward; database unique/idempotency constraints and RoutingSession identity binding are enforced.
- **Recovery validation**: backend/local WebRTC ICE restart and recovery state tests PASS. Real Android background/screen-lock, VPN revoke, Wi-Fi/mobile interruption, and reconnect/resume tests are BLOCKED because no device/AVD is available.
- **Android E2E**: BLOCKED — no connected device, no AVD or installed system image, and emulator acceleration is inaccessible.
- **TURN/NAT**: UNVERIFIED — no TURN credentials/server or NAT-separated peers are available in this environment. Local loopback WebRTC and STUN configuration tests are not a substitute for TURN/NAT validation.
- **Validation finding**: the live Flutter node still receives tasks over Socket.IO and has no Android WebRTC peer/DataChannel implementation. The current VpnService TUN worker handles ICMP/metrics but does not forward approved public HTTP traffic through the TUN. Therefore the required Client task → RoutingSession → WebRTC → VpnService → HTTP → result chain is not yet claimable as PASS.

## Phase 2F Complete Android Secure Routing (IMPLEMENTATION COMPLETE — REAL E2E BLOCKED)
- **Android WebRTC**: DONE — `flutter_webrtc` implements backend-offer/Android-answer negotiation, authenticated ICE exchange, ordered reliable `netshare-control` DataChannel handling, strict version/session envelopes, duplicate-message rejection, task result return, and deterministic peer cleanup.
- **Production dispatch**: DONE — the task worker now creates a bound RoutingSession and backend WebRTC peer. Socket.IO carries signaling and telemetry only. The legacy `task_assigned` sender explicitly returns `LEGACY_SOCKET_TASK_TRANSPORT_DISABLED`, and Android no longer registers legacy task execution/result handlers.
- **Controlled TUN forwarding**: DONE in code — VpnService installs only validated public target `/32` routes for the NetShare app, accepts only the authorized port, rejects unrelated destinations, and relays TCP through protected upstream sockets. HTTP and HTTPS/TLS bytes traverse the TUN; successful task results require non-zero TUN packet/byte evidence.
- **Authorization**: DONE — the Android DataChannel executor independently enforces the immutable host, port, GET/HEAD method, public DNS answers, private/loopback/link-local/metadata blocks, and per-redirect revalidation before execution.
- **Exactly-once Android flow**: DONE at automated integration level — task IDs and DataChannel message IDs are deduplicated, RoutingSession identity bindings are checked, TaskResult is unique, wallet credit uses an idempotency key, duplicate settlement is ignored, and failed Android results are stored without reward.
- **Lifecycle/failure handling**: DONE — VPN permission is required before node participation; negotiation, DataChannel, timeout, disconnect, VPN revoke, execution, and settlement paths close peers, TUN descriptors, protected sockets, and task state. Android 14+ `specialUse` foreground-service metadata is declared.
- **Automated validation**: 132/132 backend tests and 22/22 Flutter tests PASS; Flutter analysis reports no issues; Android arm64 debug APK build succeeds.
- **Real Android E2E**: BLOCKED — no connected physical device or usable AVD is available. The compiled implementation is not presented as runtime device proof.

## Phase 3 Client Task Flow Completion (COMPLETE)
- **Region availability**: DONE — authenticated clients receive live per-region eligible-node and free-slot counts from nodes that are active, connected, below concurrency capacity, and below their bandwidth limit. The submit form displays the selected region's current state.
- **Dynamic pricing**: DONE — server-side deterministic `rule-v1` quotes use `ceil(8 base credits × executions × availability × demand × quality × region)`. Quality is derived from bounded latency/reliability inputs; all multipliers and the formula version are returned to the client and persisted as the task pricing snapshot.
- **Reports**: DONE — owning clients and admins can download CSV for completed/settled tasks with task, pricing, node, result, and rating fields. Unfinished/report-not-ready tasks are rejected.
- **Node ratings**: DONE — only the owning client can submit one integer 1–5 rating after completion. Atomic task claiming prevents duplicates; node rating totals/count/average and a bounded 2% reliability adjustment are updated together.
- **Client UI**: DONE — live availability and quote display on submission; completed task rows expose CSV download and one-time rating controls.
- **Validation**: 142/142 backend tests PASS; frontend production build PASS; touched client task pages pass targeted ESLint. Phase 3 coverage includes deterministic pricing, quote persistence at submission, live endpoint authentication, invalid inputs, report ownership/readiness, rating ownership/status/range, duplicate prevention, and bounded node updates.
- **Explicit exclusions**: ML pricing/allocation and top-up/withdrawal remain deferred as requested.

## Phase 4 ML Node Ranking Integration (CODE COMPLETE)
- **Allocation**: The worker passes only pre-eligible nodes to the Python `/rank-nodes` service. Eligibility requires active status, exact requested region, unexhausted bandwidth, healthy score, fresh heartbeat, available concurrency, and a live node signaling connection. The node reservation and pending-task claim are atomic, so retries or concurrent jobs cannot assign the same task twice.
- **Model contract**: Each candidate is sent as `{id, latency, bandwidth, reliability, successRate}`. The four numeric inputs are latency in ms, remaining bandwidth in MB, reliability 0–100, and success rate 0–100, matching `nodeRanking.py` input order. Recent telemetry supplies latency when present.
- **Safety/fallback**: The ML call has a bounded 750 ms default timeout. Non-2xx, timeout, network, missing/duplicate/unknown candidate, invalid count, and nonfinite/out-of-range score responses use the pre-existing deterministic JS weighted scorer on the same eligible set. Selection source is logged as `ML` or `JS fallback`. Docker backend is configured to address `ml-service:5001`.
- **Model limitation**: The RandomForest model uses synthetic training data; its offline synthetic-data metrics do not establish production prediction accuracy. Without scikit-learn, the Python service itself uses an analytical score.
- **Validation**: 151/151 full backend tests PASS (9 new Phase 4 tests). Python ranker script PASS in analytical mode. Live Flask health and HTTP ranking are UNVERIFIED on this host because Flask/scikit-learn and Docker are unavailable; production deployment health and empirical model accuracy remain unverified. No frontend files were touched.

## Phase 5 Top-Up, Withdrawal, and Admin Verification (CODE COMPLETE)
- **Top-up**: Authenticated users submit integer credit amounts, a supported local method, unique case-insensitive payment reference, and a PNG/JPEG/PDF proof (2 MB maximum; encoding and file signature validated). Proof bytes are stored privately in MongoDB and downloadable only by admins. Requests remain pending without wallet credit until verified; owners can view their history and status.
- **Admin verification**: Admin-only pending queues, proof download, approve/reject actions, notes, and `AdminLog` entries. Approval, wallet credit, unique ledger entry, status, and audit log commit in one MongoDB transaction. Duplicate or concurrent approval cannot credit twice. Rejection requires a note and never credits the wallet.
- **Withdrawal**: Node participants submit an integer amount, supported method, and account details. A dedicated `withdrawableCredits` balance tracks task rewards only; demo and newly purchased top-up credits cannot be cashed out. Submission atomically reserves/debits eligible credits and records a unique ledger entry. Admins can approve, reject with one atomic refund, or mark approved requests processed after manual payout; every transition is audited and duplicate processing is rejected. Owners see status/history, while account details are restricted to admin review.
- **Deployment requirement**: Financial transitions fail closed with HTTP 503 unless MongoDB is a replica set or sharded cluster. A standalone MongoDB cannot provide atomic wallet/request/ledger/audit updates. External payment and payout verification remain manual as specified by the SRS; no gateway integration or real-money payout was exercised in tests.
- **Validation**: 160/160 full backend tests PASS on an isolated local MongoDB replica set (9 new Phase 5 tests), frontend production build PASS, touched frontend ESLint PASS. Concurrent approvals/processes/withdrawal reservations, authorization, proof validation, global duplicate reference, top-up exclusion from cash-out, insufficient eligible funds, refund, and transaction rollback are covered.

---

## Phase 6 Alerts, Reports, Disputes, and Notifications (CODE COMPLETE)
- **Anomaly alerts**: Persistent `AnomalyAlert` records were absent despite the earlier backlog claim; implemented using Chapter 3 fields. Explicit `rules-v1` rules flag >=3 failed tasks/node/hour, unhealthy or over-limit nodes, >=20 tasks/client/10 minutes, >=3 rejected top-ups or withdrawals/user/24 hours, and >=10 payment requests/user/10 minutes. Severity, evidence, review state, admin notes, and transactional audit logs are stored. Unique rule/entity/UTC-day keys suppress concurrent/repeated alerts and do not reopen reviewed alerts that day. These are review flags, not ML predictions or proof of fraud.
- **Reports/export**: Admin-only task/status/cost, observed upload/download/total bandwidth, payment/status/amount, order, credit/debit ledger, wallet, and new-user summaries; CSV download. Strict inclusive UTC date filters, default 30 days, maximum 366 days, invalid/unknown filter rejection, CSV escaping. Creation-date cohorts use current statuses; ledger uses posting dates; bandwidth uses observation dates. Wallet balances are explicitly current snapshots, not reconstructed historical balances. Account details and proof bytes are not exported.
- **Disputes**: Authenticated users submit one case per owned task/order/top-up/withdrawal. Node task ownership requires a recorded result for that participant. Cross-user/nonexistent references are rejected. Admin-only open -> under_review -> resolved/dismissed transitions require notes; status, history, audit, and owner notification commit together. Identical retries have no second effect. Resolution records a decision and does not implicitly issue credits/refunds.
- **Notifications**: Persistent user-bound list, unread count, per-item/all read actions, stable read timestamps, and paginated UI in client/node/admin headers. Top-up decisions, every withdrawal transition, order finalization, and dispute review notifications commit with source transitions. A startup/60-second durable-source reconciliation creates task completion/failure (client and assigned node), order pending/status, and missed current-state payment notifications; unique user/event keys preserve read state on retry/restart. Node warnings and new alerts notify owners/admins. Delivery is in-app polling, not push/SMS/email. Reconciliation traverses cursors without a date cutoff; capacity/load testing remains outside this phase.
- **Idempotency fix found**: Marketplace finalization previously allowed concurrent refunds and terminal state changes. Final status, a single uniquely keyed refund, audit, and notification now share one Mongo transaction; finalized orders cannot be reopened.
- **Deployment**: Unique indexes initialize before serving writes. Atomic review/order/payment transitions require MongoDB replica-set or sharded transaction support and fail closed on standalone MongoDB. Local standalone development DB remains unsuitable for these transitions; isolated replica-set tests are separate from production proof.
- **Validation**: 179/179 full backend tests PASS (19 new Phase 6 tests), frontend production build PASS, all touched frontend JSX passes targeted ESLint. Coverage includes concurrent alert/dispute/refund deduplication, rules, admin authorization, date boundaries/export safety, linked-reference ownership, resolution/dismissal, payment notification atomicity and rollback, notification ownership/read state, and durable-source retries. No production deployment/load or browser interaction validation is claimed.
- **Files changed in Phase 6**:
  - Backend new: `models/AnomalyAlert.js`, `models/Dispute.js`, `models/Notification.js`, `lib/mongoTransaction.js`, `controllers/operationsController.js`, `routes/operationsRoutes.js`, `services/anomalyService.js`, `services/monitoringService.js`, `services/notificationService.js`, `services/reportService.js`, `services/orderStatusService.js`, `tests/phase6.test.js`.
  - Backend modified: `server.js`, `services/paymentService.js`, `controllers/marketplaceController.js`.
  - Frontend new: `src/components/common/NotificationBell.jsx`, `NotificationBell.css`, `src/pages/admin/Operations.jsx`, `src/pages/common/Disputes.jsx`, `Operations.css`.
  - Frontend modified: `src/layouts/AdminLayout.jsx`, `ClientLayout.jsx`, `NodeLayout.jsx`, `src/routes/AppRoutes.jsx`.
  - Audit: `docs/audit/IMPLEMENTATION_STATUS.md`, `docs/audit/IMPLEMENTATION_BACKLOG.md`.
- **Remaining Phase 6 implementation blockers**: None. Production replica-set configuration is required; production deployment and load validation remain unverified. Earlier Android device/TURN and live ML-service validation blockers are unchanged.

---

## Phase 7 Flutter Platform Client and Dual-Role Support (CODE COMPLETE)
- **Client mobile**: Dashboard uses backend active/completed task and credit totals plus recent task history. Submission exposes HTTP/HTTPS URL, supported service, live region availability, 1–100 executions, backend dynamic estimate/factors, and final backend-calculated submission cost. Edits invalidate quotes; failed/malformed quotes cannot enable submission. No local pricing/allocation/settlement logic or automatic mutation retries were added.
- **Task workflow**: My Tasks and details/results use existing owned-task APIs, with 10-second foreground-route polling, loading/error/retry/empty states, result metrics, completed-only CSV access, and one-time node rating. CSV is selectable/copyable; Android uses the system create-document dialog to save a UTF-8 CSV without exposing JWTs in links.
- **Wallet/top-up**: Balance, transaction history, top-up submission and request status/admin note. Android open-document picker accepts PNG/JPEG/PDF, reads at most 2 MB off the UI thread, and sends proof bytes to the existing manual-verification API. Server remains authoritative for proof signatures, duplicate references, approval, and credits. No payment gateway or mobile withdrawal workflow was added.
- **Shared functionality**: Existing marketplace/product/order and profile screens are reused. New paginated notification screen supports unread/read state and individual/all read actions; client and node headers show unread counts with 30-second polling.
- **Roles**: Login, OTP verification, and restored sessions route through `/auth/me` role validation. Node-only accounts never load client task APIs; client-only accounts never enter the node workspace. Both-role accounts have a per-user persisted Node Participant/Platform Client workspace switch. Switching views does not start/stop participation or request VPN permissions. Existing node screens and secure execution services are preserved. Logout stops the existing foreground node service before clearing the token.
- **API/configuration**: Authenticated API adapter has bounded 20-second requests, user-safe backend error decoding, injectable HTTP for tests, and no automatic task/top-up retries. Build-time `--dart-define=NETSHARE_API_URL=https://your-host/api` selects the deployment URL; the previous LAN development default is preserved. No backend source or business logic changes in this phase.
- **Validation**: Full backend regression 179/179 PASS; full Flutter suite 46/46 PASS (24 new Phase 7 tests); Flutter analysis reports no issues; Android arm64 debug APK builds successfully. Tests cover API payload/auth mapping, totals, invalid URL/count, live region/server quote success and failure, stale quote invalidation, task list/details/report/rating eligibility, wallet/top-up proof/status, notification reads, role switching/restoration/denial, expired sessions, and phone-width layout. Test findings fixed: Future-returning setState refresh callbacks and dropdown overflow on narrow phones.
- **Device validation**: Real Android client task/top-up/report picker/role-switch E2E remains BLOCKED: `adb devices` is empty and no AVD is configured. Widget/API mocks and compilation are not represented as real-device or live-network proof. Earlier secure-routing/TURN/NAT and live ML validation limitations are unchanged. Deployment still needs the reachable API URL and Phase 5/6 transactional MongoDB configuration.
- **Files changed in Phase 7** (under `Netshare/netshare_node_app/` unless noted):
  - New: `lib/screens/client/client_dashboard_screen.dart`, `submit_task_screen.dart`, `my_tasks_screen.dart`, `task_details_screen.dart` (includes ReportScreen), `client_wallet_screen.dart` (includes TopupScreen), `lib/screens/role_home_screen.dart`, `notifications_screen.dart`, `lib/services/client_api.dart`, `mobile_document_service.dart`, `lib/widgets/client_widgets.dart`, `notification_button.dart`, `test/client_role_test.dart`.
  - Modified: `lib/main.dart`, `lib/core/constants/api_constants.dart`, `lib/services/api_service.dart`, `auth_service.dart`, `lib/screens/login_screen.dart`, `register_screen.dart`, `splash_screen.dart`, `auth/verify_otp_screen.dart`, `node_dashboard_screen.dart`, `android/app/src/main/kotlin/com/example/netshare_node_app/MainActivity.kt`.
  - Audit: `docs/audit/IMPLEMENTATION_STATUS.md`, `docs/audit/IMPLEMENTATION_BACKLOG.md`.
- **Remaining Phase 7 code blockers**: None; real Android runtime E2E validation remains blocked by the missing device/AVD.

---

## Module 1 — User Registration and Login (FR1.x)

| Feature | Status | Notes |
|---|---|---|
| Email registration | 🟢 DONE | POST /api/auth/register |
| Password strength validation | 🟢 DONE | isStrongPassword() enforced |
| Role selection (node_participant, platform_client, both) | 🟢 DONE | Stored in User.role |
| Email OTP generation | 🟢 DONE | SHA-256 hashed, 10-min expiry |
| OTP email delivery | 🟢 DONE | Nodemailer integrated, devOtp removed from prod |
| OTP verification | 🟢 DONE | POST /api/auth/verify-signup-otp |
| Resend OTP | 🟢 DONE | POST /api/auth/resend-signup-otp |
| Login with JWT | 🟢 DONE | POST /api/auth/login |
| Forgot password OTP | 🟢 DONE | POST /api/auth/forgot-password |
| Password reset | 🟢 DONE | POST /api/auth/reset-password |
| Account blocked on login | 🟢 DONE | status=blocked check |

---

## Module 2 — Profile and Role Management (FR2.x)

| Feature | Status | Notes |
|---|---|---|
| View profile | 🟢 DONE | GET /api/users/profile |
| Update name/phone | 🟢 DONE | PUT /api/users/profile |
| Profile image upload | 🔵 MOCK_ONLY | Field stored as string only; no file upload endpoint |
| View current role | 🟢 DONE | Returned in /api/auth/me |
| Update role | 🟡 PARTIAL | No dedicated role-change endpoint; profile update only |
| Participation preference toggle | 🟢 DONE | PUT /api/node/settings |
| Change password | 🟢 DONE | PUT /api/users/change-password |

---

## Module 3 — Node Participation Dashboard (FR3.x)

| Feature | Status | Notes |
|---|---|---|
| View participation status | 🟢 DONE | GET /api/node/dashboard |
| Set bandwidth daily limit | 🟢 DONE | PUT /api/node/settings (bandwidthLimitMB) |
| Set upload/download speed caps | 🟡 PARTIAL | Stored; not enforced at agent HTTP request level |
| Set max concurrent tasks | 🟢 DONE | Enforced in taskAllocationService |
| Start participation | 🟢 DONE | POST /api/node/start |
| Stop participation | 🟡 PARTIAL | POST /api/node/stop; no graceful task drain |
| Live activity display | 🟢 DONE | /api/node/session/current uses actual stored telemetry (fake noise removed in Phase 0) |
| Credits earned display | 🟢 DONE | ParticipationSession.creditsEarned |
| Node device registration | 🟢 DONE | POST /api/node/register |
| Node API key generation | 🟢 DONE | GET /api/node/api-key |
| Node API key rotation | 🟢 DONE | POST /api/node/api-key/regenerate |

---

## Module 4 — Session Monitoring (FR4.x)

| Feature | Status | Notes |
|---|---|---|
| Session metrics display | 🟢 DONE | GET /api/node/session/current |
| Network metrics (latency, packet loss) | 🟢 DONE | Real telemetry values used (fake noise removed in Phase 0) |
| Session details (ID, region, speed) | 🟢 DONE | Returned in session/current response |
| Pause participation | 🟢 DONE | PUT /api/node/pause sets status=paused |
| Terminate session | 🟡 PARTIAL | POST /api/node/stop; no graceful active-task drain |
| Telemetry history charts | 🟢 DONE | GET /api/node/telemetry (last N records) |
| Heartbeat history | 🟢 DONE | GET /api/node/heartbeats |
| Bandwidth usage breakdown | 🟢 DONE | GET /api/node/bandwidth-usage |

---

## Module 5 — Wallet / Earnings / Withdrawal (FR5.x)

| Feature | Status | Notes |
|---|---|---|
| View wallet balance | 🟢 DONE | GET /api/wallet |
| View earnings summary | 🟢 DONE | Wallet.earnedCredits |
| View transaction history | 🟢 DONE | GET /api/wallet/transactions |
| Submit withdrawal request | 🟢 DONE | Transactional earned-credit reservation; owner history/status |
| Select withdrawal method | 🟢 DONE | Bank transfer, Easypaisa, JazzCash |
| Provide withdrawal account details | 🟢 DONE | Validated input, admin-only review visibility |
| Admin demo-credit top-up | 🟢 DONE | POST /api/wallet/demo-credit (admin only) |

---

## Module 6 — Platform Client Dashboard (FR6.x)

| Feature | Status | Notes |
|---|---|---|
| Active tasks count | 🟢 DONE | GET /api/tasks/client/dashboard |
| Completed tasks count | 🟢 DONE | GET /api/tasks/client/dashboard |
| Available credits display | 🟢 DONE | Wallet balance included in dashboard |
| Quick access to task submission | 🟢 DONE | Navigation in ClientDashboard |
| Quick access to task results | 🟢 DONE | Navigation to MyTasks |
| Quick access to top-up | 🟢 DONE | Client wallet top-up form and request history |
| Recent activity display | 🟢 DONE | MyTasks list sorted by date |

---

## Module 7 — Task Submission (FR7.x)

| Feature | Status | Notes |
|---|---|---|
| Enter target URL | 🟢 DONE | Validated via isValidUrl() |
| Select service type | 🟢 DONE | Enum: ad_verification, accessibility_testing, localization_testing, performance_testing |
| Select target region | 🟢 DONE | String field; used in node matching |
| Define execution limit | 🟢 DONE | Validated 1–100 |
| Submit and queue task | 🟢 DONE | Full flow: create → deduct credits → enqueue → allocate |
| Reset form | 🟢 DONE | Frontend form reset |
| Estimated cost display | 🟢 DONE | Live server quote with persisted `rule-v1` factor snapshot |
| Region availability indicator | 🟢 DONE | Live eligible connected node and free-slot counts by region |
| Credit pre-check | 🟢 DONE | Insufficient credits → 400 error |

---

## Module 8 — Task Results (FR8.x)

| Feature | Status | Notes |
|---|---|---|
| View task info | 🟢 DONE | GET /api/tasks/:id |
| View task status | 🟢 DONE | status field in TestingTask |
| View result summary | 🟢 DONE | TaskResult + resultSummary in TestingTask |
| Download task report | 🟢 DONE | Owner/admin CSV export for completed or settled tasks |
| Rate node after task | 🟢 DONE | Owner-only, completed-only, one rating per task; atomic node aggregates |

---

## Module 9 — Top-Up Credits (FR9.x)

| Feature | Status | Notes |
|---|---|---|
| Enter top-up amount | 🟢 DONE | Integer amount, 1–1,000,000 credits |
| Select payment method | 🟢 DONE | Bank transfer, Easypaisa, JazzCash |
| Provide payment reference | 🟢 DONE | Required, normalized unique method/reference pair |
| Upload payment proof | 🟢 DONE | Authenticated file submission, PNG/JPEG/PDF signatures, 2 MB limit; admin-only download |
| Submit top-up request | 🟢 DONE | Pending until manual admin approval; no early wallet credit |
| View verification status | 🟢 DONE | Owner-only request history and admin note |

---

## Module 10 — Marketplace (FR10.x)

| Feature | Status | Notes |
|---|---|---|
| Browse marketplace products | 🟢 DONE | GET /api/marketplace/products |
| View product details | 🟢 DONE | GET /api/marketplace/products/:id |
| Redeem product with credits | 🟢 DONE | POST /api/marketplace/orders |
| Admin create product | 🟢 DONE | POST /api/marketplace/admin/products |
| Admin update product | 🟢 DONE | PUT /api/marketplace/admin/products/:id |

---

## Module 11 — Order Confirmation (FR11.x)

| Feature | Status | Notes |
|---|---|---|
| Display product and credits before confirm | 🟢 DONE | Product info in Marketplace UI |
| Display wallet balance | 🟢 DONE | ClientWallet balance visible |
| Confirm order | 🟢 DONE | Atomic credit deduction + order creation |
| Cancel before confirm | 🟡 PARTIAL | Navigate away only; no explicit cancel API |
| View order status | 🟢 DONE | GET /api/marketplace/my-orders |
| Admin fulfil order | 🟢 DONE | PUT /api/marketplace/admin/orders/:id/status |
| Refund on cancel/reject | 🟢 DONE | addCredits called on cancelled/rejected |
| User notification on fulfilment | 🟢 DONE | Persistent in-app order status notifications (Phase 6) |

---

## Module 12 — Admin Dashboard (FR12.x)

| Feature | Status | Notes |
|---|---|---|
| Total users count | 🟢 DONE | GET /api/admin/dashboard |
| Active tasks count | 🟢 DONE | GET /api/admin/dashboard |
| Bandwidth usage stats | 🟡 PARTIAL | No BandwidthUsage aggregation in admin dashboard |
| Network performance indicators | 🟡 PARTIAL | Node list shows latency; no real-time admin charts |
| Suspicious activity alerts | 🟢 DONE | Rule-based detection, deduplication, admin review/audit and UI (Phase 6) |
| Quick user/node management | 🟢 DONE | Navigation in admin UI |

---

## Module 13 — User and Node Management (FR13.x)

| Feature | Status | Notes |
|---|---|---|
| List all users | 🟢 DONE | GET /api/admin/users (search, filter, paginate) |
| Node records and health | 🟢 DONE | GET /api/admin/nodes |
| View user details | 🟢 DONE | Included in user list response |
| Restrict user | 🟢 DONE | PUT /api/admin/users/:id/block (status=blocked) |
| Block user | 🟢 DONE | Same endpoint; unblock via /unblock |
| Admin audit log | 🟢 DONE | GET /api/admin/logs |

---

## Module 14 — Payments / Reports / Disputes (FR14.x)

| Feature | Status | Notes |
|---|---|---|
| Pending payment requests | 🟢 DONE | Admin top-up and withdrawal queues with proof/account review |
| Approve/reject payments | 🟢 DONE | Transactional, idempotent status and wallet effects; audit logs |
| Reports summary | 🟢 DONE | Stored task/bandwidth/payment/wallet/ledger summaries with UTC date filters |
| Export reports | 🟢 DONE | Admin-only CSV; PDF not required |
| View disputes | 🟢 DONE | Owned-reference submission/history and admin queue |
| Review dispute | 🟢 DONE | Transactional review notes, audit log and notification |
| Resolve dispute | 🟢 DONE | Reviewed cases resolve/dismiss, immutable terminal state |

---

## System / Infrastructure

| Feature | Status | Notes |
|---|---|---|
| MongoDB database | 🟢 DONE | Via Mongoose, 14 models |
| JWT authentication | 🟢 DONE | 7-day expiry |
| Role-based access control | 🟢 DONE | allowRoles middleware |
| Socket.IO real-time server | 🟢 DONE | Node ↔ backend bidirectional |
| BullMQ task queue | 🟢 DONE | Redis-backed with in-memory fallback |
| Task allocation engine | 🟢 DONE | Eligibility-gated ML ranking with bounded timeout and deterministic JS scoring fallback (Phase 4) |
| Reward calculation | 🟢 DONE | MB × baseRate × quality × regionFactor |
| Heartbeat monitoring | 🟢 DONE | 10s heartbeat, 35s eviction |
| Telemetry storage | 🟢 DONE | NodeTelemetry + NodeHeartbeat with TTL |
| Docker Compose deployment | 🟢 DONE | 6 services |
| React admin web | 🟢 DONE | All core admin/client/node pages |
| Flutter mobile app | 🟡 PARTIAL | Node, client and dual-role code implemented (Phase 7); real-device E2E remains blocked |
| Desktop node agent | 🟢 DONE | Real HTTP test execution |
| ML service (Python Flask) | 🟡 PARTIAL | Integrated into allocation; live Flask health/deployment and real-data predictive accuracy unverified; model trained on synthetic data |
| WebRTC secure routing | 🟡 PARTIAL | Backend signaling foundation done (Phase 2A); Android VpnService is Phase 2B |
| AnomalyAlert system | 🟢 DONE | Model added; rules-v1 detection with severity, evidence, deduplication and review |
| Notification system | 🟢 DONE | Persistent in-app events, durable-source reconciliation, owner-only list/read/unread UI |
| Email service | 🟢 DONE | Nodemailer OTP delivery (Phase 0); SMTP in prod, console in dev |
| Payment integration | 🟡 PARTIAL | Manual top-up/withdrawal verification implemented; no payment gateway or automated payout by design |

---

### Historical SRS Functional Requirements Baseline (FR1.1–FR14.7)

The counts below are the original audit baseline and have not been recalculated after Phases 3–5. Use the module rows and phase summaries above for current implementation status.

| Status | Count |
|---|---|
| DONE | 29 |
| PARTIAL | 15 |
| MOCK_ONLY | 2 |
| NOT_STARTED | 18 |
| BROKEN | 0 |
| **TOTAL** | **64** |

**Historical incomplete 64-row subset only: 29/64 was not a valid official denominator. Current authoritative audit: 64/84 DONE, 20 PARTIAL.**

### Historical Broader Implementation Inventory (FRs + Infrastructure)

This includes all tracked items: official FRs plus infrastructure/system items.

| Category | Done | Partial | Mock/Placeholder | Not Started | Total Items |
|---|---|---|---|---|---|
| FR1.x Auth | 10 | 0 | 0 | 1 | 11 |
| FR2.x Profile | 5 | 2 | 1 | 0 | 8 |
| FR3.x Node Dashboard | 8 | 3 | 0 | 0 | 11 |
| FR4.x Sessions | 5 | 2 | 0 | 0 | 7 |
| FR5.x Wallet | 4 | 0 | 0 | 3 | 7 |
| FR6.x Client Dashboard | 6 | 1 | 0 | 0 | 7 |
| FR7.x Task Submission | 6 | 2 | 1 | 0 | 9 |
| FR8.x Task Results | 3 | 0 | 0 | 2 | 5 |
| FR9.x Top-Up | 0 | 0 | 0 | 6 | 6 |
| FR10.x Marketplace | 5 | 0 | 0 | 0 | 5 |
| FR11.x Orders | 6 | 1 | 0 | 1 | 8 |
| FR12.x Admin Dashboard | 3 | 2 | 0 | 1 | 6 |
| FR13.x User/Node Mgmt | 6 | 0 | 0 | 0 | 6 |
| FR14.x Payments/Disputes | 0 | 1 | 0 | 4 | 5 |
| Infrastructure | 14 | 5 | 0 | 3 | 22 |
| **TOTAL** | **81** | **19** | **2** | **21** | **123** |

**Historical baseline only: ~66% items DONE; not recalculated after Phases 3–5.**

> Historical infrastructure inventory only, not SRS completion. The Phase 8 authoritative register covers all 84 official FRs: 64 DONE / 20 PARTIAL (76.19%), with real-device and deployment limitations explicit.

## Phase 10B — Physical Android task result acceptance (2026-10-12)

On the physical CPH2725 / Android 15 / ADB `10b0eae2`, authorized GETs to example.com passed for one and three executions through WebRTC DataChannel, Android TUN relay, device-network upstream, persisted TaskResult, owner API, and CSV. A CPH2725 runtime `VpnService.protect(Socket)` rejection was fixed by binding to the previously captured physical network while VPN authorization remains valid. Performance HTTP evidence now reflects the observed status, and the node logs measured TUN deltas. Backend and Flutter targeted suites pass; Flutter analysis and Android debug build pass. Independent source-IP verification remains blocked because the controlled endpoint URL/log access was not supplied. Device clock skew and lack of client UI capture are recorded. This does not certify other devices, networks, or production deployment. See [Phase 10B physical E2E audit](../archive/phases/PHASE10B_PHYSICAL_E2E.md).

## Phase 10B.1 — Live client node availability (2026-10-12)

- **Client availability UI:** DONE — client dashboard and task submission reuse authenticated `GET /api/node/availability`; dashboard shows regional availability, eligible-node counts, open slots, aggregate latency/reliability, and server update time. Task submission shows the selected region's same live metrics. Node IDs and IPs remain private; there is no manual node selection.
- **Refresh behavior:** DONE — both views poll every 10 seconds, refresh when the page becomes visible, abort/ignore obsolete requests, clean up timers on unmount, and distinguish loading, API errors, empty responses, and stale snapshots while preserving the last good response on refresh failure.
- **Allocator alignment:** DONE — availability uses the allocator's shared `isAllocationEligible` predicate, which checks exact normalized region, active status, capacity, remaining bandwidth, health threshold, heartbeat age, and live node connection. It also excludes owners who are inactive, unverified, or lack a node-participant role. Server allocation and pricing remain authoritative; the count is a capacity snapshot.
- **Validation:** full backend suite passes 232/232 on an isolated MongoDB replica set; frontend production build and ESLint pass. A Phase 8 OTP resend test now explicitly disables the local development bypass so it is independent of `.env`. The physical Android CPH2725 connected through ADB reverse, signed in, started participation, and the authenticated availability endpoint changed from Pakistan `eligibleNodes: 0` to `eligibleNodes: 1`, `availableSlots: 10`; the user confirmed the Client dashboard displayed 1. The user stopped participation; the stopped session and inactive node state were persisted, the authenticated endpoint returned `eligibleNodes: 0`, `availableSlots: 0`, and the user confirmed the open dashboard changed to 0 automatically without a manual refresh. The original zero-node defect was a query projection omitting `status`, which the shared allocator predicate requires; a regression assertion now covers that field. No latency or reliability value is shown as measured until real samples/ratings exist. The legacy public `/api/health` response now exposes the connected count only, not node identifiers/device names. The same 10-second polling hook is used by both client views; the dashboard's automatic stop transition is physically verified.

## Local client task submission repair (2026-10-12)

- The local backend's generic task-creation failure was caused by its standalone MongoDB service: task and wallet writes require a transaction. After user approval, the service was stopped, its data and config were backed up under the Git-ignored `local-backups/mongo-2026-10-12-before-replica/`, and all 250 copied files matched source SHA-256 hashes. The same service was started as the single-node `netshareLocalRs` replica set. Existing users, tasks, and the physical node remained present; a transaction rollback probe passed. After backend restart, `/health/ready` reported `transactions: available`.
- Task creation now returns an actionable HTTP 503 before pricing or wallet mutation when transactions are unavailable, instead of masking that condition as a generic failure. The client form displays specific server and network errors, validates HTTP(S) URLs and quote values, and offers a quote retry.
- A global `.form-group` style from the node dashboard was overriding the client task form with white text on a white background. The task fields now use scoped styles with explicit readable colors for inputs and dropdown options, plus responsive width constraints.
- Validation: full backend suite 233/233 passed on an isolated replica set; frontend production build and ESLint passed. After reloading the Client task page against the restarted local backend, the user confirmed both that form text is readable and that task submission succeeds. These are user-reported live UI checks, not an independently captured browser trace.

## Urgent Android VPN startup repair (2026-10-19) — PARTIAL

- Moved foreground notification promotion to the beginning of the `ACTION_START` service path; added safe teardown for failed/duplicate/replaced sessions and identity checks for stale TUN worker completion. Flutter status now reports actual permission, tunnel, and routing-session state; task execution waits for the previous tunnel to stop and confirms the requested session and `tun0` before proceeding.
- Validation passed: Flutter 133/133 tests, `flutter analyze`, Android `testDebugUnitTest` (5 app tests, 0 failures), arm64 debug APK build, APK signature/package inspection, and installation on OPPO CPH2725 / Android 15. APK metadata and SHA-256 are in [the startup audit](ANDROID_VPN_STARTUP_20261019.md). Original device exception traces are preserved in [logcat evidence](evidence/android-vpn-startup-20261019-logcat.txt).
- Still unverified on the device: a post-fix foreground VPN session, TUN traffic, WebRTC dispatch, HTTPS task result and exactly-once settlement. The installed app is at sign-in; no signed-in client browser was available. At final check, port 8000 had no listener and `/health/ready` could not connect. No credentials were entered and the server was not restarted. See the startup audit for required follow-up evidence.

## Mobile app backend reachability (2026-10-19)

- The Flutter API default incorrectly pointed to `10.0.2.2`, which is the Android emulator host alias and does not resolve to the developer PC from a physical OPPO phone. Changed the physical-device default to `http://127.0.0.1:8000/api`, which works through `adb reverse tcp:8000 tcp:8000`. Emulator use remains supported with an explicit `NETSHARE_API_URL=http://10.0.2.2:8000/api`; USB-free installs should use a reachable HTTPS URL.
- Updated the mobile README run instructions. Built and installed a fresh arm64 debug APK on OPPO CPH2725. With the ADB reverse active, the phone's `curl http://127.0.0.1:8000/health/ready` returned `ready`, MongoDB connected, and transactions available. Redis was unavailable but the backend reported ready.
- API connectivity is confirmed from the phone. User credential login was not submitted, so account authentication itself is not claimed as tested. See [mobile API configuration](../../Netshare/netshare_node_app/lib/core/constants/api_constants.dart) and [node app run instructions](../../Netshare/netshare_node_app/README.md).

## Android backend connectivity and reconnection (2026-10-20) — PARTIAL

- Centralized Flutter REST, health and Socket.IO URL derivation with separate USB, emulator and HTTPS production modes. Production/release configuration rejects cleartext. Added bounded readiness checks, accurate HTTP/network error states, manual login retry, app-resume health recovery, cancellable obsolete health probes, and bounded Socket.IO reconnect handling. Existing task and financial mutations remain single attempt.
- Added `scripts/netshare-demo-connect.ps1` for host health checks, authorized device detection, ADB reverse restoration/verification, phone health probe, and optional USB reconnect watch. It does not start or stop processes.
- Cause confirmed: prior physical builds could use emulator-only `10.0.2.2`; ADB reverse is lost after USB/ADB reconnect; login lacked readiness state; API errors collapsed distinct HTTP statuses; node dashboard suppressed errors; Socket.IO URL derivation was broad string replacement and its connection state was not surfaced.
- Validation: connectivity tests 10/10, full Flutter suite 143/143, Flutter analyze and Android unit tests passed; backend Phase 0/1 regression passed 49/49 on isolated `netshare_connectivity_test` with `netshareLocalRs`. Phone physical health/UI test passed, including expected offline state after reverse removal and recovered ready state after helper restoration. The final arm64 debug build was installed on the verified CPH2725 / Android 15 device; its existing authenticated session returned to the Node dashboard and loaded data after app restart. APK hash and device evidence are in [the connectivity audit](ANDROID_BACKEND_CONNECTIVITY_FIX.md).
- Still partial: user login credentials were not entered; authenticated Socket.IO/heartbeat, task/VPN flow, backend restart, and physical cable unplug/reconnect were not verified. Do not describe the fix as permanent until these cases have repeatable physical evidence.

## Android VPN task teardown regression follow-up (2026-10-20)

- Investigated failed task `6ad68776d0662382a5f47b58` directly from persisted task/result/session/route records. It reached WebRTC DataChannel and an active route, then reported `TimeoutException: Previous VpnService did not stop`. HTTP status was 0 and no response timing or bytes were recorded; no HTTP request was reached.
- Root cause: the Android method-channel stop bridge used `Context.stopService(intent)`, which does not deliver its `ACTION_STOP` to a VPN service that Android's VPN manager still binds. Changed the bridge to deliver the explicit stop command to active/connecting services, so the existing service handler closes the TUN before another task route starts.
- Validation: Flutter arm64 debug APK rebuilt and installed on OPPO CPH2725 / Android 15, USB configuration `NETSHARE_ENV=usb`; Android `testDebugUnitTest` passed. The existing failed record was left unchanged.
- Still unverified: a new authorized HTTPS task after this fix, real post-fix TUN deltas, persisted success, and exactly-once wallet settlement. Mark the VPN execution flow PARTIAL until those physical records exist.
