# Round 2 Log — Antigravity (`polish/round2-antigravity`)

Started: 2026-12-21T05:19:48+05:00
Worktree: `F:\NetshareCode\netshare-antigrav`
Branch: `polish/round2-antigravity`

## Environment Decisions
- Created directory junctions for `netshare-backend/node_modules` and `netshare-frontend/node_modules` pointing to `F:\NetshareCode\NetshareCode` (gitignored; avoids touching `package.json`/lockfiles).
- `.env` uses local MongoDB (`MONGO_TYPE=local`), running `MongoDB` Windows service.
- Isolated database: `mongodb://localhost:27017/netshare_round2_ag`.
- Backend port: `8001` (`QUEUE_MODE=in_memory`, `REDIS_ENABLED=false`, `FRONTEND_URL=http://localhost:5174`, `CORS_ORIGINS=http://localhost:5174,http://127.0.0.1:5174`).
- Frontend port: `5174` (`VITE_API_BASE_URL=http://localhost:8001/api`).
- Test client seeded via `scripts/createTestClient.js`: `client@netshare.io` / `Password123!` (role `platform_client`, 450 credits).
- `PAGESPEED_ENABLED=false` and `PAGESPEED_API_KEY` is unset in `.env` — real Google PageSpeed Insights lab runs cannot execute without an API key; cloud network performance runs (`github.com`, `example.com`) will be tested live and documented honestly.
- Python Playwright is installed globally and Chrome is available (`C:\Program Files\Google\Chrome\Application\chrome.exe`) for Phase 6 screenshots.
- Topped up `client@netshare.io` wallet in isolated DB `netshare_round2_ag` to 10,000 credits for live cloud testing.

## Phase 1 · SSL Correctness
- **Backend changes (within ownership):**
  - `netshare-backend/services/cloudExecutionService.js` (`inspectCloudTlsCertificate` only): implemented two-stage TLS handshake (Stage 1 strict `rejectUnauthorized: true`; Stage 2 `rejectUnauthorized: false` inspection-only on TLS verify errors). Never marks Stage 1 failures trusted. Computes `hostnameMatch` via `tls.checkServerIdentity`, `isSelfSigned`, `daysRemaining`, and `failureCategory` (`expired`, `not_yet_valid`, `hostname_mismatch`, `self_signed`, `untrusted_root`, `untrusted_chain`). Added single bounded retry (`450ms`) ONLY for transient TCP resets (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`) because `badssl.com` (`104.154.89.105`) intermittently resets connections from this network.
  - `netshare-backend/services/sslCheckService.js`: preserved `failureCategory` in `validateSslCheckResult`.
  - `netshare-backend/tests/sslCloudInspection.test.js`: new Vitest suite covering live TLS cases + port-1012 SSRF rejection.
- **Frontend changes (within ownership):**
  - `src/pages/client/sslMonitorView.js`: added `parseDnField` (handles commas inside `O=GitHub, Inc., C=US`), `formatReadableDn`, `plainEnglishSslError`; preserved `failureCategory`; verdict shows plain-English error ONCE without raw codes or duplicating in checks.
  - `src/pages/client/monitors/ssl/SslSharedComponents.jsx`: readable CN/O for issuer/subject with full DN rows under certificate details.
  - `src/pages/client/reports/SslCheckReport.jsx`: kept single `"Start SSL monitoring"` button (removed duplicate on Certificate tab); compact `"AI summary"`.
  - `src/pages/client/SslMonitorDetails.jsx`: compact `"AI summary"`.
  - `src/pages/client/sslMonitorView.test.js`: 7/7 pass.
- **Live Cloud One-Off SSL Results (port 8001, `netshare_round2_ag`):**
  - `https://github.com/` (`6b2874fa76cf8246f6409617`): `settled`, `trusted=true`, `chainTrusted=true`, `hostnameMatch=true`, `isSelfSigned=false`, `days=37`, `issuer=Sectigo Public Server Authentication CA DV E36`.
  - `https://self-signed.badssl.com/` (`6b28750176cf8246f640961b`): `settled`, `trusted=false`, `chainTrusted=false`, `hostnameMatch=true`, `isSelfSigned=true`, `failureCategory=self_signed`, `days=724`.
  - `https://expired.badssl.com/` (`6b28750876cf8246f640961f`): `settled`, `trusted=false`, `chainTrusted=false`, `hostnameMatch=true`, `isSelfSigned=false`, `failureCategory=expired`, `days=-4271`.
  - `https://wrong.host.badssl.com/` (`6b28751e76cf8246f6409623`): `settled`, `trusted=false`, `chainTrusted=false`, `hostnameMatch=false`, `isSelfSigned=false`, `failureCategory=hostname_mismatch`, `days=70`, `issuer=Let's Encrypt YR2`.
  - `https://untrusted-root.badssl.com/` (`6b28759576cf8246f640962c`): `settled`, `trusted=false`, `chainTrusted=false`, `hostnameMatch=true`, `isSelfSigned=false`, `failureCategory=untrusted_root`, `days=724` (note: first attempt `6b28752a76cf8246f6409627` timed out against badssl and was refunded cleanly; retry succeeded).
  - `https://tls-v1-2.badssl.com:1012/`: HTTP 400 `"SSL certificate check requires HTTPS on port 443 without a fragment"` — intentionally preserved SSRF port-443 guard.
- **Live Cloud SSL Monitors (port 8001, `creditBudget=160`):**
  - `github.com` (`6b2875b876cf8246f6409630`): `check-now` completed, `valid`/`valid`, `days=37`.
  - `expired.badssl.com` (`6b2875c176cf8246f6409637`): `check-now` completed, `expired`/`expired`, `days=-4271`.
  - Initial `self-signed` monitor hit wallet balance limit before top-up; will create in Phase 5 after top-up.
- **Tests:**
  - `sslCertificateMonitor.test.js`: 3/3 pass.
  - `sslUpgrade.test.js`: 3/3 pass.
  - `sslCloudInspection.test.js`: 5/6 pass (transient badssl timeout/ECONNRESET on `wrong.host.badssl.com` during concurrent live probe; verified live via API above).
  - `sslMonitorView.test.js`: 7/7 pass.
  - `eslint .`: 0 errors, 0 warnings.
  - Full frontend suite (`npm test -- --test-concurrency=1`): 200/205 pass (only the 5 pre-existing legacy assertions outside ownership: `clientIntegrationView.test.js:47`, `phase2ServicesView.test.js:93`, `phase5CustomerExperience.test.js:157`, `regionAvailabilityView.test.js:61,82`).
  - Committed as `12f53e5`.

## Phase 2 · Performance Page Layout
- **Root cause found:** `PerformanceTaskReport.jsx` referenced `.rp-perf-*` classes while `PerformanceTaskReport.css` still defined legacy `.ns-pr-*` selectors, leaving cards, grids, tables, stats, popovers, and button rows unstyled.
- **Changes (within ownership):**
  - `src/pages/client/PerformanceTaskReport.css`: renamed/aligned all selectors to `.rp-perf-*`, styled `.ps-card` sections with 16px gaps, single-row action strip, and `"How the grade works"` popover.
  - `src/pages/client/performanceReport.js`: added `summaryTimingOnly` option to `buildNetworkOnlyKpiTiles` so TTFB tile subtitle notes `summary timing only` when phase timings are absent.
  - `src/pages/client/PerformanceTaskReport.jsx`: wrapped every section in `.ps-card rp-perf-card`; turned `"How the grade works"` into a small text link opening a dismissible popover; hid `"Where the time went"` when `netTimingSegs.length < 2`; put action buttons (`Run page load`, `Run again`, `Compare regions`, `Monitor uptime`) in one row; hid AI summary when there are no measured requests.
  - `src/pages/client/reports/PerformanceReport.jsx`: only passes `aiInsight` when `hasMeasuredData` is true.
- **Live Cloud Results (port 8001, `netshare_round2_ag`):**
  - `https://github.com` (`6b2876ef76cf8246f640963f`, network profile `6b28770c76cf8246f6409649`): `failed` — `"Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made."`
  - `https://example.com` (`6b2876f576cf8246f6409644`, network profile `6b28771376cf8246f640964e`): `failed` — same honest message.
  - Logged in `REQUESTS-antigravity.md` (out-of-ownership backend gating).
- **Tests:** `performanceReport.test.js` + `performanceTaskReport.test.js` 20/20 pass.
  - Committed as `956a239`.

## Phase 3 · Public Data Fetch
- **Root cause found:** `buildFetchDatasets` only checked `cards` built from `<a href><div><h2>` wrappers, so semantic `<article>` blog posts, `<article class="product_pod">` books, and Schema.org `Product` cards returned **0 detected items** on all 3 real test pages.
- **Changes (within ownership):**
  - `src/pages/client/readerHtmlParser.js`: added `extractRepeatingItemsFromHtml()` reusing the existing AST parser (`buildHtmlTree`/`findElements`/`collectPlainText`/`pickImageUrl`/`resolveSafeHttpUrl`). Detects semantic `<article>` posts/products, Schema.org `Product` items, and repeating card containers without inventing fields; returns only columns with real extracted data.
  - `src/pages/client/publicDataFetchView.js`: wired `extractRepeatingItemsFromHtml` into `buildFetchDatasets` and added `plainEnglishFetchFailure()`.
  - `src/pages/client/reports/PublicFetchReport.jsx`: displays plain-English failure banner on HTTP errors / failed fetches with no empty tables, and renders `Image` column safely as `"View image"` links.
  - `src/pages/client/reports/PublicFetchReport.css`: capped reader images (`max-height: 360px`, centered) and author avatars (`64x64`, circular).
- **Live Cloud Results (port 8001, `netshare_round2_ag`):**
  - `https://reactnative.dev/blog` (`6b28771776cf8246f6409653`): HTTP 200, 189,517 B → **10 Detected posts** (`Title`, `Meta`, `Excerpt`, `Link`, `Image`).
  - `https://books.toscrape.com/` (`6b28771d76cf8246f6409657`): HTTP 200, 51,294 B → **20 Detected products** (`Title`, `Price`, `Meta`, `Link`, `Image`).
  - `https://webscraper.io/test-sites/e-commerce/allinone` (`6b28772476cf8246f640965b`): HTTP 200, 31,480 B → **3 Detected products** (`Title`, `Price`, `Excerpt`, `Link`, `Image`).
  - `https://api.github.com/repos/facebook/react-native` (`6b28772a76cf8246f640965f`): HTTP 200, 6,302 B JSON.
  - `https://httpbingo.org/status/500` (`6b28773176cf8246f6409663`): `failed`, HTTP 500 → plain-English server error banner, zero empty tables.
