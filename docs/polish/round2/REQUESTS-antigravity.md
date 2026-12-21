# Shared & Out-of-Ownership Requests — Antigravity (`polish/round2-antigravity`)

## Backend
1. **Cloud `performance_testing` with `PAGESPEED_ENABLED=false`**: Currently submitting `performance_testing` with `executionMode: "cloud"` (even with `performanceProfile: "network"`) fails with `"Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made."` Consider allowing `performanceProfile: "network"` cloud runs to use the existing NetShare cloud HTTP timing executor without requiring `PAGESPEED_API_KEY`.
2. **Non-443 TLS check (`tls-v1-2.badssl.com:1012`)**: Intentionally blocked by SSRF guard (`validateSslCheckTarget` / `validateTarget(..., { allowedPorts: [443] })`). Documented honestly; not weakened.
