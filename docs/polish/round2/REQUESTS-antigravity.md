# Shared & Out-of-Ownership Requests — Antigravity (`polish/round2-antigravity`)

## Backend
1. **Cloud `performance_testing` with `PAGESPEED_ENABLED=false`**: Currently submitting `performance_testing` with `executionMode: "cloud"` (even with `performanceProfile: "network"`) fails with `"Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made."` Consider allowing `performanceProfile: "network"` cloud runs to use the existing NetShare cloud HTTP timing executor without requiring `PAGESPEED_API_KEY`.
2. **Cloud `REGIONAL_UPTIME_MONITOR` with `PAGESPEED_ENABLED=false`**: All 4 live cloud uptime monitors (`http200`, `http503`, `delay3s`, `github-zen`) ended as `measurement_failed` because the cloud uptime executor routes through the PageSpeed-gated cloud performance check (`"Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made."`). An HTTP status + timing check should not depend on `PAGESPEED_API_KEY`.
3. **Cloud `BROWSER_PAGE_INSPECT`**: Returns HTTP 400 `"Execution mode 'cloud' is not supported for 'BROWSER_PAGE_INSPECT'."` (requires an Android WebView node). Documented honestly.
4. **Non-443 TLS check (`tls-v1-2.badssl.com:1012`)**: Intentionally blocked by SSRF guard (`validateSslCheckTarget` / `validateTarget(..., { allowedPorts: [443] })`). Documented honestly; not weakened.
