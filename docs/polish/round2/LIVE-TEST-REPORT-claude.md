# Live test report: E-commerce and Content Change (round 2)

Branch `polish/round2-claude`, tested on 21 December 2026 through the same API calls that the UI makes.

**Result:** both monitors now report correct titles, prices, currencies, stock and changes on every page tested.
The live tests exposed several defects, listed below with their fixes. What still fails or was not tested is at the end.

## Setup

| Item | Value |
|---|---|
| Backend and frontend | Ports 8010 and 5183. Ports 8000 and 5173 were in use by another checkout. |
| Database | Local `netshare_round2_claude`, used only for this test |
| Execution | All monitors ran with `executionMode: cloud` |
| E-mail | Switched off, so no test e-mail was sent |
| Test shop | `npm run fixtures:shop` on `127.0.0.1:8099`, allowed by `CLOUD_FETCH_DEV_ALLOW_HOSTS` |

## E-commerce

### Pages tested

| Page | Title | Price | Stock | Result |
|---|---|---|---|---|
| books.toscrape.com `a-light-in-the-attic_1000` | A Light in the Attic | GBP 51.77 | In stock (22) | Pass |
| books.toscrape.com `tipping-the-velvet_999` | Tipping the Velvet | GBP 53.74 | In stock (20) | Pass |
| books.toscrape.com `soumission_998` | Soumission | GBP 50.10 | In stock (20) | Pass |
| webscraper.io `allinone/product/100` | Dell Latitude 5480 | USD 1,110.14 | Not stated on the page | Pass |
| webscraper.io `allinone/product/101` | Lenovo Legion Y520-15IKBM | USD 1,112.91 | Not stated on the page | Pass |
| Test shop, 3 sellers | Anker Soundcore Life Q30 Headphones | PKR, changed during the test | Changed during the test | Pass |
| books.toscrape.com `sapiens-…_996`, currency left open | Sapiens: A Brief History of Humankind | GBP 54.23 | In stock (20) | Pass: adopted GBP |
| books.toscrape.com `sharp-objects_997`, monitor set to USD | none stored | none stored | none stored | Pass: reported as a currency mismatch |
| books.toscrape.com `no-such-book_1` | none stored | none stored | none stored | Pass: "The page was not found (HTTP 404)." |

The three books and both laptops were compared with the live page source.

### Controlled changes on the test shop

| Round | Change made | Recorded | Alert |
|---|---|---|---|
| 1, 2 | None | Baseline, then no change | None |
| 3 | Audio Hub price −10% | Price down 10%, 18,500 to 16,650 | Price drop, sent once |
| 4 | Gadget Lane sold out | Out of stock, gap in the chart | Out of stock, sent once |
| 5 | Sound Store starts a promotion | Promotion started, with its text | None (promotions have no alert rule) |
| 6 | Promotion ends; Audio Hub returns HTTP 503 | Promotion ended; failed check with a plain-English reason; gap in the chart | None |
| 7 | Audio Hub works again; Gadget Lane back in stock | Price unchanged; back in stock | Back in stock, sent once |
| 8 | Audio Hub drops again, 20 minutes after round 3 | Price down 4.5% | None: the 60-minute cooldown applies |
| 9 | Sound Store sold out | Out of stock | Out of stock, sent once |

Seller ranking after round 7: Audio Hub 16,650, Gadget Lane 17,900, Sound Store 19,999. The price index of Sound Store was 86:
the average competitor price of 17,275 divided by 19,999, times 100.

Screenshots (light and dark): [list](screenshots/ecommerce/list-light.png) ·
[overview](screenshots/ecommerce/detail-overview-light.png) · [sellers](screenshots/ecommerce/detail-sellers-light.png) ·
[history](screenshots/ecommerce/detail-history-light.png) · [evidence](screenshots/ecommerce/detail-evidence-light.png) ·
[currency mismatch](screenshots/ecommerce/currency-mismatch-light.png) · [book](screenshots/ecommerce/book-overview-light.png).
Replace `light` with `dark` in the file name for the dark version.

## Content change

### Pages tested

| Page | Expected | Observed |
|---|---|---|
| news.ycombinator.com, 10 checks in 31 minutes | Real changes, readable | 4 real changes, each one story added and one removed. The other 5 checks after the first were "no change": only ranks, points and times moved. An independent comparison with the live page confirmed that no story was missed. |
| books.toscrape.com | No change | No change in every check |
| en.wikipedia.org/wiki/Main_Page, watching "featured" | Changes only if the page changes | One real change: the article count went from 7,281,803 to 7,281,786. The watched word was not in the changed line, so it did not match. |
| Test shop `/pricing` and `/news` | Exactly the edits made | See the next table |

### Controlled edits on the test shop

| Edit | Status | Importance | Headline |
|---|---|---|---|
| Pro $29 to $35 | Changed | High | Pro price raised from $29 to $35 (+20.7%) |
| New Team tier at $79 | Changed | High | New price listed: "Team $79 per month, up to 20 users and priority support" |
| Paragraph reworded | Changed | Low | Wording changed under "Plans and pricing" |
| Only whitespace | No change | | Only spacing or page code changed |
| Only the date | No change | | Only dates, counters or the order of lines changed |
| New article | Changed | Medium | 2 new lines, for example "Free delivery in Lahore" |
| Page returns HTTP 404 | Failed | | The page was not found (HTTP 404). |
| Page works again, same text | No change | | No change detected |
| Five edits at once, watching "Pro" and "price" | Changed | High | Starter price raised from $9 to $12 (+33.3%), and 1 more price change |
| Free delivery threshold Rs. 2,500 to Rs. 2,000 | Changed | High | Amount lowered from Rs. 2,500 to Rs. 2,000 (−20.0%) |

For the five edits at once, the diff showed exactly five changes and highlighted "Pro". The word "price" is not on the page, so it did not match.

Screenshots (light and dark): [list](screenshots/content/list-light.png) · [changes](screenshots/content/detail-changes-light.png) ·
[timeline](screenshots/content/detail-timeline-light.png) · [evidence](screenshots/content/detail-evidence-light.png) ·
[Hacker News](screenshots/content/hacker-news-changes-light.png) · [empty list](screenshots/content/empty-state-light.png).
The empty list was captured by answering the list request with zero monitors, because the test account has monitors.

## Defects found and fixed

1. **Alerts of cloud checks were never sent**, for both monitor types. They were recorded and then dropped.
2. **"Auto" monitors for a country could not store a cloud result**, because the task region did not match the monitor region.
3. **Wrong product names** on pages where the share title or heading is about the site (webscraper.io).
4. **No price** on pages without structured data (books.toscrape.com) with the default setting.
5. **USD was assumed** when a page did not state its currency.
6. **Stock was not tracked by default**, because the create form left that field empty.
7. **Every HTTP 403 and 429 was reported as a CAPTCHA**, even without one.
8. **Failed cloud checks only said "cloud execution failed"**, without the HTTP status.
9. **The Sellers tab showed "Verified Match (0%)"** and its table was cut off.
10. **Text diffs compared lines by position** and read nested tables as one line, so a feed could look like a full rewrite.
11. **Words such as "plan" or "$50M" in a news headline made a change "Pricing, high"**.
12. **An amount changed inside a sentence was called only a number change.** Found and fixed during the last live round.
13. **Site codes with letters were turned into barcodes** by dropping the letters.
14. **Question marks at the end of a word were removed** from page text. Found by comparing Hacker News titles with the live page.

## Automated tests

No new failure was caused by this branch. `master` already had failing tests, so each result was compared with the same run on `master`.

| Suite | This branch | `master` |
|---|---|---|
| Backend, full run | 812 of 836 passed, 24 failed | 23 failing entries |
| Frontend, full run | 207 of 213 passed, 6 failed | 5 of the same 6 fail |
| Lint (`npm run lint`) | Clean | |

- **Backend:** 21 of the 24 failures are the same as on `master`. The other three (`intelligenceAiAgentE2E`, `mlServiceHttpIntegration`,
  `nodeAllocationEngine`) failed only in the long run. Run on their own, those files pass completely on both `master` and this branch
  (41 of 41), so they depend on test order or load.
- **After that full run** the diff engine and some texts changed again. All monitor tests were repeated afterwards: the only failure is
  "rejects valid ISO countries without live verified nodes", which also fails on `master`. The full backend suite was not repeated.
- **Frontend:** five failures are the same on `master`. The sixth, `themeContext.test.js`, passes on `master` and fails in any other
  worktree, because it loads files from the fixed path `f:/NetshareCode/NetshareCode/netshare-frontend`.
- **New tests:** page reading with saved pages, currency and stock texts, failure reasons, the development allowlist (including
  production), cloud fallback, alert delivery, the diff engine, dashboard data, seller history and the test shop.

## Not fixed or not tested

- **Device execution was not tested live.** No device was connected. The fallback from a device to the cloud, and the "node" failure
  reason, are covered by database tests only.
- **Every monitor check still creates a "Task Completed" notification.** The live test produced 95 of them next to the real
  alerts. They come from `unifiedExecutionService.js`, which is outside this branch's file list. I recommend skipping them for monitor tasks.
- **A failed device task may still send "Task Failed"** although its check moved to the cloud. That message comes from
  `secureTaskRoutingService.js`, also outside the list.
- **The default budget of 24 credits pays for one check** at the current 18 to 21 credits per check, while the form suggests 24 checks.
  This is a pricing decision, so it was not changed.
- **Pages built with JavaScript** cannot be read by cloud checks. The monitor says so and suggests an alternative.
- **Existing content monitors** treat their first check after this update as a new reference, because the stored text format changed.
- **`MonitorEvidence.jsx`** has nearly invisible check titles in light mode. Uptime and SSL pages may still use it.
