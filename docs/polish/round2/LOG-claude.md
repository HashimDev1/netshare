# Round 2 log: Content Change + E-commerce (branch `polish/round2-claude`)

Decisions made while working unattended, newest phase last.

## Setup

- Ports 8000 and 5173 were already used by another checkout, so this branch runs its backend on
  **8010** and its frontend on **5183** instead of the ports named in the brief. Nothing that was
  already running was stopped.
- Live tests use their own local database (`netshare_round2_claude`) so the schedulers of the other
  backends cannot pick up these monitors. SMTP is switched off for this backend: no test e-mail is sent.
- Full test suites run on an exported snapshot of each commit, without `.env`, in two backend shards
  with one database each. The result is compared with the same run on `master`.
- `master` already has failing tests (see the live test report). The bar for each phase is "no new failures".

## Phase 1: shared fixes

- `ServiceResultShell` is now a centred column of at most 1200px with side padding that grows with the
  viewport. Both monitor detail pages already use the shell, so no other width rule was needed.
  This affects every page that uses the shell, including pages owned by the other agent.
- `LineChart` accepts `series`; `normalizeGrade` accepts `−` (U+2212). Both requests are marked DONE.
- `REQUESTS-track-a.md` is empty, so there was nothing to apply from it.

## Phase 2: e-commerce engine

- **Product title:** the order in the brief is JSON-LD, `og:title`, `<h1>`. On webscraper.io all three are
  wrong or missing (`og:title` is the company slogan and the `<h1>` is "Test Sites"), but the page has
  schema.org microdata. Microdata now ranks next to JSON-LD, before `og:title`.
- **Currency not chosen:** the monitor is stored with ISO code `XXX` ("no currency") until its first check,
  then adopts the page's currency. If the page does not state one, the check fails with a clear reason
  instead of assuming USD.
- **Currency mismatch:** the observation has `status: failed` and `failureCategory: currency_mismatch`. It keeps
  `detectedCurrency` and the printed price text, stores no comparable price, and its credits are returned.
- **Cloud fallback:** when a device allocation times out for an "auto" monitor, the same observation moves to
  a new cloud task. Its credits stay reserved, so the client is charged once. The shared
  `secureTaskRoutingService.js` (not in this branch's file list) may still send its generic "Task Failed"
  notice for the abandoned device task.
- **Bug fixed, "auto" monitors:** settlement compared the task region with the monitor region, so an "auto"
  monitor for a country could never settle a cloud result. It now compares with the observation's region.
- **Bug fixed, alerts:** alerts of cloud checks were recorded but never sent, for both monitor types.
  The schedulers now deliver them once after commit.
- **HTTP 403 / 429** are stored as `http_403` / `http_429`. They were stored as a CAPTCHA even when no CAPTCHA
  was shown. Old records are translated from their stored message.
- **Match confidence:** the API returns `match { status, label, confidence, reason }`. Confidence is a number only
  for a confirmed or likely match that was computed from evidence.
- New backend files outside the listed paths, because the phase needs them: `services/monitorFailureReasons.js`,
  `services/ecommercePageParsing.js`, `services/cloudFetchDevAllowlist.js`.

## Phase 3: local test shop

- `npm run fixtures:shop` serves three sellers and two content pages on `127.0.0.1:8099`. `POST /admin/state` changes them.
- `CLOUD_FETCH_DEV_ALLOW_HOSTS` accepts exact loopback `host:port` pairs only. It is ignored in production and
  logged when the cloud executor loads. Redirects from other sites to the local host stay blocked.
- Not changed, but worth knowing: with the existing `ALLOW_LOCALHOST_TESTING=true`, the backend already opens any
  port on `127.0.0.1` outside production. The new setting is stricter and does not depend on it.
