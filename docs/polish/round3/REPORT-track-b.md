# Round 3 Track B Signature Views Report — Antigravity

- **Branch:** `polish/round3-antigravity` (branched from `master` at `f1f2590`, **not merged**)
- **Worktree:** `F:\NetshareCode\netshare-round3-ag`
- **Isolated stack:** Backend `http://localhost:8001`, DB `netshare_round3_ag`, Frontend `http://localhost:5174` (`vite preview` serving production `dist/`)
- **Screenshots:** `docs/polish/round3/screens/track-b/` (`1280×800` light & dark, open drawer, and `390×844` mobile)
- **Geometry JSON:** `docs/polish/round3/screens/track-b/geometry-checks.json`

## Pages Rebuilt with `SignatureStage` + `DetailsDrawer`

1. **Uptime (`src/pages/client/UptimeMonitorDetails.jsx` + `.css`)**
   - Big status line (`Operational` / `Down since <time>` / `Checks failing` with reason in subtitle) + colored dot with accessible text.
   - `StatusStrip` of the last **90 calendar days** from real runs; days with no data and check errors (`node_unavailable` / `measurement_failed`) render grey (`unknown`), never green.
   - Four side stats: 30-day uptime % (explicitly noting check errors excluded), average response, incidents, last check.
   - Incident pills open the `DetailsDrawer` directly on `incidents`. Drawer sections: `incidents`, `regions`, `response` (chart + latest check breakdown), `checks` (paginated), `evidence` (`MonitorEvidence` + raw JSON), `settings`.

2. **Content change (`src/pages/client/ContentChangeMonitorDetails.jsx` + `.css`)**
   - `BeforeAfterSlider` using stored previous and current snapshot text blocks (removed lines red + strikethrough on left, added lines green on right). Single-snapshot honest state: `"First snapshot saved <date>. Changes will show here."`
   - Verdict: importance `Seal` (`NEW` for baseline, `HIGH`/`MED`/`LOW` for changes) + one-sentence summary + detected timestamp.
   - Pills: suggested action (when present), `Timeline · N changes this month`, matched keywords (when present). Drawer sections: `diff` (full `ContentDiffViewer` + snapshot selector), `timeline`, `checks`, `evidence` (SHA-256 hashes + raw JSON), `settings`.

3. **E-commerce (`src/pages/client/EcommerceMonitorDetails.jsx` + `.css`)**
   - Product card with real extracted image (`productImageUrl`, else neutral `Package` icon), punched price tag in the monitor's **real currency** (never assumes PKR), stock state, and `"unchanged N days"`.
   - `PriceLadder` of latest delivered prices marking `You` and `Cheapest`; out-of-stock sellers excluded from cheapest and labelled `"Out of stock"`.
   - Verdict: `"You're <rank> of <N>, <currency> <diff> above/below the cheapest"` (or sole-seller tracking sentence).
   - Pills: biggest price move today (when present), stock change indicator (when present), `30-day price chart`. Drawer sections: `history`, `sellers` (match confidence + confirm/reject), `observations` (failed + paginated all), `evidence`, `settings` (alert rules form).

4. **SSL (`src/pages/client/SslMonitorDetails.jsx` + `.css`, `src/pages/client/reports/SslCheckReport.jsx`)**
   - Certificate card (issued to, SANs, issuer, valid from → to, protocol, short fingerprint) with grade `Seal` **only when `gradeCertificate()` computes a letter grade** (null → no seal).
   - `DaysLeftRing` (`validFrom` → `validTo`) + plain-English `"Renew before <date> to avoid browser warnings"` (or remediation sentence for expired/self-signed/mismatch).
   - Status stamps from real checks: `TRUSTED`/`UNTRUSTED`, `HOSTNAME OK`/`HOSTNAME MISMATCH`, `TLS 1.3`/`TLS 1.2`, `NOT SELF-SIGNED`/`SELF-SIGNED`, `EXPIRES SOON`/`EXPIRED`.
   - Drawer sections: `checks`, `subject`, `issuer`, `events`, `history` (`SslHandshakeChart` + `SslProbeTable`), `not-tested` (**explicitly noting cipher suites, key exchange, and revocation are not tested; not an SSL Labs grade**), `settings` (on monitor page), `evidence`.

## Pure Helpers & Unit Tests
- Added `src/pages/client/trackBSignatureHelpers.js` and `src/pages/client/trackBSignatureHelpers.test.js` (**5/5 pass**).
- Combined Track B targeted suite (`trackBSignatureHelpers`, `regionalUptimeView`, `sslMonitorView`, `contentChangeMonitorView`, `ecommerceMonitorView`): **40/40 pass**.

## Live Monitors Tested (`http://localhost:8001`, DB `netshare_round3_ag`)

| Service | Target | ID | Live Result |
|---|---|---|---|
| Uptime | `https://httpbingo.org/status/200` | `6b289874e50f2f7415a375fe` | `measurement_failed` (`PAGESPEED_ENABLED=false`); shown honestly as `Checks failing`, grey on 90-day strip, `—` uptime |
| Content change | `https://en.wikipedia.org/wiki/React_(software)` | `6b289878e50f2f7415a37605` | `first_observation`, HTTP 200, 2,048 chars stored |
| E-commerce | `https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html` | `6b28991ae50f2f7415a37625` | `GBP`, `£51.77`, `In stock (22)`, real cover image extracted |
| SSL monitor | `https://github.com/` | `6b28987fe50f2f7415a3760c` | `completed`, `valid`, `37` days left, grade `A`, `TLSv1.3` |
| SSL monitor | `https://expired.badssl.com/` | `6b289883e50f2f7415a37613` | `completed`, `expired`, `-4271` days left |
| SSL monitor | `https://self-signed.badssl.com/` | `6b289887e50f2f7415a37619` | `failed` (`unreachable`, badssl transient reset — rendered honestly without seal) |
| SSL one-off task | `https://github.com/` | `6b28988ce50f2f7415a3761f` | `settled`, `trusted=true`, `37` days left |

## First-Screen (`1280×800`) & Mobile (`390×844`) Checks

| Page | `1280×800` fits | `1280×800` hScroll | `pillsBottom` (px) | `390×844` hScroll |
|---|---|---|---|---|
| `uptime` | **Pass** | No | 480 | No (`390/390`) |
| `content` | **Pass** | No | 575 | No (`390/390`) |
| `ecommerce` | **Pass** | No | 467 | No (`390/390`) |
| `ssl-github` | **Pass** | No | 762 | No (`390/390`) |
| `ssl-expired` | **Pass** | No | 748 | No (`390/390`) |
| `ssl-self-signed` | **Pass** | No | 676 | No (`390/390`) |
| `ssl-task` | **Pass** | No | 676 | No (`390/390`) |

- Drawer Escape-to-close check (`?details=not-tested` on `ssl-github`): **`DRAWER_ESC_CLOSED: True`**.

## Verification
- `npm test -- --test-concurrency=1`: **234/239 pass** (same 5 pre-existing legacy assertions outside Track B ownership: `clientIntegrationView.test.js:47`, `phase2ServicesView.test.js:93`, `phase5CustomerExperience.test.js:157`, `regionAvailabilityView.test.js:61,82`).
- `npm run lint`: **0 errors, 0 warnings** (also re-linted patched files: 0 errors).
- `npm run build`: **passed** (`2080` modules, `2.94s` after micro-polish).
- Only Track B owned files + `trackBSignatureHelpers.{js,test.js}` + `docs/polish/round3/` were created/modified. Zero frozen or backend files touched.
