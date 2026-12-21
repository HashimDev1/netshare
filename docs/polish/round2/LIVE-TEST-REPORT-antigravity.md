# NetShare Round 2 Live Test Report — Antigravity

- **Branch:** `polish/round2-antigravity`
- **Worktree:** `F:\NetshareCode\netshare-antigrav`
- **Isolated environment:** Backend `http://localhost:8001`, Frontend `http://localhost:5174`, DB `mongodb://localhost:27017/netshare_round2_ag` (`QUEUE_MODE=in_memory`, `REDIS_ENABLED=false`)
- **Test client:** `client@netshare.io` (isolated DB only)
- **Screenshots:** `docs/polish/round2/screenshots/antigravity/` (light + dark, 1440×900 full-page)

## Commits
1. `12f53e5` — `round2(ssl): two-stage TLS inspection and readable SSL verdict UI`
2. `956a239` — `round2(performance): fix rp-perf CSS, ps-card layout, popover, and empty states`
3. `6c660a3` — `round2(public-fetch): extract repeating posts/products, cap images, plain-English errors`
4. `14c1d4a` — `round2(a11y): add missing WCAG mappings observed on W3C BAD pages`
5. `f034c1b` — `round2(dashboards): Better Stack uptime dashboard and CertView SSL inventory`

## Phase 1 · SSL Correctness (Cloud One-Off + Monitors)

| Target | Mode | Task / Monitor ID | Expected | Actual |
|---|---|---|---|---|
| `https://github.com/` | One-off cloud | `6b2874fa76cf8246f6409617` | Trusted, valid | `settled`, `trusted=true`, `chainTrusted=true`, `hostnameMatch=true`, `isSelfSigned=false`, `days=37`, Sectigo CA |
| `https://self-signed.badssl.com/` | One-off cloud | `6b28750176cf8246f640961b` | Untrusted, `self_signed` | `settled`, `trusted=false`, `chainTrusted=false`, `isSelfSigned=true`, `failureCategory=self_signed`, `days=724` |
| `https://expired.badssl.com/` | One-off cloud | `6b28750876cf8246f640961f` | Untrusted, `expired` | `settled`, `trusted=false`, `chainTrusted=false`, `failureCategory=expired`, `days=-4271` |
| `https://wrong.host.badssl.com/` | One-off cloud | `6b28751e76cf8246f6409623` | Untrusted, `hostname_mismatch` | `settled`, `trusted=false`, `chainTrusted=false`, `hostnameMatch=false`, `failureCategory=hostname_mismatch`, `days=70`, Let's Encrypt YR2 |
| `https://untrusted-root.badssl.com/` | One-off cloud | `6b28759576cf8246f640962c` | Untrusted, `untrusted_root` | `settled`, `trusted=false`, `chainTrusted=false`, `failureCategory=untrusted_root`, `days=724` (first attempt `6b28752a76cf8246f6409627` timed out against badssl and was refunded cleanly) |
| `https://tls-v1-2.badssl.com:1012/` | One-off cloud | — | SSRF port-443 block | HTTP 400 `"SSL certificate check requires HTTPS on port 443 without a fragment"` (preserved intentionally) |
| `https://github.com/` | Monitor (`check-now`) | `6b2875b876cf8246f6409630` | `valid` | `completed`, `valid`/`valid`, `days=37` |
| `https://expired.badssl.com/` | Monitor (`check-now`) | `6b2875c176cf8246f6409637` | `expired` | `completed`, `expired`/`expired`, `days=-4271` |
| `https://self-signed.badssl.com/` | Monitor (`check-now`) | `6b28775e76cf8246f6409684` | `self_signed` | `completed`, `untrusted`/`self_signed`, `days=724` |

**Fixes:**
- Two-stage TLS handshake in `inspectCloudTlsCertificate` (strict verify first; verification-off inspection only on TLS verify errors; never marks failed Stage 1 certs trusted).
- Single bounded retry (450ms) only for transient socket resets (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`) seen intermittently from `badssl.com` (`104.154.89.105`).
- Preserved `failureCategory` in `sslCheckService.js`.
- Readable CN/O DN parsing (handles commas inside `O=GitHub, Inc., C=US`), full DNs under Certificate details, single plain-English error in verdict, single `"Start SSL monitoring"` button, compact `"AI summary"`.

## Phase 2 · Performance Page Layout

| Target | Profile | Task ID | Actual |
|---|---|---|---|
| `https://github.com` | default & `network` | `6b2876ef76cf8246f640963f`, `6b28770c76cf8246f6409649` | `failed` — `"Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made."` |
| `https://example.com` | default & `network` | `6b2876f576cf8246f6409644`, `6b28771376cf8246f640964e` | Same honest server message |

**Fixes:**
- Found & fixed major CSS class mismatch: `PerformanceTaskReport.jsx` used `.rp-perf-*` while `PerformanceTaskReport.css` still defined legacy `.ns-pr-*` selectors.
- Wrapped sections in `.ps-card rp-perf-card` with 16px gaps.
- Converted `"How the grade works"` to a small text link opening a dismissible popover.
- Hid `"Where the time went"` when `netTimingSegs.length < 2` (notes `summary timing only` inside TTFB tile subtitle instead).
- Aligned action buttons in one row (`Run page load`, `Run again`, `Compare regions`, `Monitor uptime`).
- Hid AI summary when there are no measured requests.

## Phase 3 · Public Data Fetch

| Target | Task ID | Actual |
|---|---|---|
| `https://reactnative.dev/blog` | `6b28771776cf8246f6409653` | HTTP 200, 189,517 B HTML → **10 Detected posts** (`Title`, `Meta`, `Excerpt`, `Link`, `Image`) |
| `https://books.toscrape.com/` | `6b28771d76cf8246f6409657` | HTTP 200, 51,294 B HTML → **20 Detected products** (`Title`, `Price`, `Meta`, `Link`, `Image`) |
| `https://webscraper.io/test-sites/e-commerce/allinone` | `6b28772476cf8246f640965b` | HTTP 200, 31,480 B HTML → **3 Detected products** (`Title`, `Price`, `Excerpt`, `Link`, `Image`) |
| `https://api.github.com/repos/facebook/react-native` | `6b28772a76cf8246f640965f` | HTTP 200, 6,302 B JSON |
| `https://httpbingo.org/status/500` | `6b28773176cf8246f6409663` | `failed`, HTTP 500 → plain-English server error banner, no empty tables |

**Fixes:**
- Added `extractRepeatingItemsFromHtml()` in `readerHtmlParser.js` reusing the real AST parser (semantic `<article>` posts/products, Schema.org `Product`, repeating card blocks); zero fabricated fields.
- Added `plainEnglishFetchFailure()` in `publicDataFetchView.js`.
- Capped reader images (`max-height: 360px`, centered) and author avatars (`64x64`, circular) inside `PublicFetchReport.css`.

## Phase 4 · Accessibility, Localization, Browser Inspect

| Service | Target | Task ID | Actual |
|---|---|---|---|
| `accessibility_testing` | `w3.org/WAI/demos/bad/before/home.html` | `6b28778776cf8246f640968b` | 6 failed checks, 44 violating elements, 33/42 missing alt, 7/55 empty links, 1/1 unlabeled control, 7 passed |
| `accessibility_testing` | `w3.org/WAI/demos/bad/after/home.html` | `6b28778e76cf8246f640968f` | 2 failed checks, 2 violating elements, 0/9 missing alt, 0/55 empty links, 0/1 unlabeled control, 12 passed |
| `accessibility_testing` | `example.com` | `6b28779476cf8246f6409693` | 1 failed check, 5 passed |
| `localization_testing` | `apple.com/de/` | `6b28779b76cf8246f6409697` | `htmlLanguages: ['de-DE']`, `ltr`, 30 hreflang entries |
| `localization_testing` | `ikea.com/` | `6b2877a276cf8246f640969b` | `htmlLanguages` present, `ltr`, 30 hreflang entries |
| `localization_testing` | `example.com` | `6b2877a876cf8246f640969f` | `htmlLanguages` present, 0 hreflang entries |
| `BROWSER_PAGE_INSPECT` | `example.com`, `reactnative.dev` | — | HTTP 400 `"Execution mode 'cloud' is not supported for 'BROWSER_PAGE_INSPECT'."` (Android WebView only) |

**Fixes:**
- Added 3 missing WCAG mappings observed live on W3C BAD pages (`landmark-nav-present`, `semantic-structure`, `image-alt-empty-review`) in `accessibilityRules.js`.

## Phase 5 · Uptime & SSL Dashboards

- Created live cloud uptime monitors: `httpbingo.org/status/200` (`6b28773a76cf8246f6409668`), `httpbingo.org/status/503` (`6b28774476cf8246f640966f`), `httpbingo.org/delay/3` (`6b28774d76cf8246f6409676`), `api.github.com/zen` (`6b28775576cf8246f640967d`).
  - All 4 returned `measurement_failed` because backend cloud uptime routing is gated on `PAGESPEED_ENABLED=false` (logged in `REQUESTS-antigravity.md`; out of ownership).
- Redesigned `UptimeMonitors.jsx` + `UptimeMonitors.css` (Better Stack / UptimeRobot style) with `--ps-*` tokens (light & dark): status dot, name/URL/region/interval, 24h & 7d uptime % from real runs (`—` when `< 2` checks), compact `StatusStrip`, response time, last issue sentence, quick Check now / Pause / Actions.
- Redesigned `SslMonitors.jsx` (CertView style) with `gradeCertificate()` badge, urgency-colored days-left bar, readable issuer, expiry date, last check, and default sort by soonest expiry.

## Test Summary
- Backend `sslCertificateMonitor.test.js`: **3/3 pass**
- Backend `sslUpgrade.test.js`: **3/3 pass**
- Backend `sslCloudInspection.test.js`: **5/6 pass** (`wrong.host.badssl.com` hit transient badssl timeout during concurrent run; verified live via API `6b28751e76cf8246f6409623`)
- Frontend `sslMonitorView.test.js`: **7/7 pass**
- Frontend `performanceReport.test.js` + `performanceTaskReport.test.js`: **20/20 pass**
- Frontend `publicDataFetchView.test.js` (both): **9/9 pass**
- Frontend `accessibilityResultView.test.js` + `localizationReport.test.js` + `browserPageInspectView.test.js`: **9/9 pass**
- Frontend `regionalUptimeView.test.js`: **5/5 pass**
- Frontend full suite (`npm test -- --test-concurrency=1` after Phase 1): **200/205 pass** (same 5 pre-existing legacy assertions outside ownership: `clientIntegrationView.test.js:47`, `phase2ServicesView.test.js:93`, `phase5CustomerExperience.test.js:157`, `regionAvailabilityView.test.js:61,82`)
- ESLint (`eslint .` after Phase 1 and targeted lint after Phases 2–5): **0 errors, 0 warnings**

## Remaining Limitations / Out-of-Ownership Requests
See `docs/polish/round2/REQUESTS-antigravity.md`:
1. Cloud `performance_testing` (`network` profile) and cloud `REGIONAL_UPTIME_MONITOR` fail when `PAGESPEED_ENABLED=false` (no PageSpeed API key).
2. `BROWSER_PAGE_INSPECT` requires an Android WebView node (no cloud mode).
3. Non-443 TLS check (`tls-v1-2.badssl.com:1012`) is blocked by the SSRF port-443 guard (intentionally preserved).
