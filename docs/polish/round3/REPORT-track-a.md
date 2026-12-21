# Round 3, track A: signature views

Branch `polish/round3-claude`, 21 December 2026. Five result pages now show title, visual, verdict and findings on one screen.
Everything else moved into the Details drawer.

**Still open:** no performance run with browser measurements and no stored browser screenshot exists on this machine, so those
two states were checked with test data only (see "Not shown for lack of data").

## What changed

| Page | First screen | Details drawer |
|---|---|---|
| Performance | Browser frame, grade, waiting time in words, up to three gauges, timeline, top 3 findings | Opportunities, waterfall, lab vs real device, history, execution, AI insight |
| Public data | Page outline with the first 3 items numbered, table with the first 6 rows, downloads | Full table with search, fields and page facts, links, JSON-LD, page content, execution, AI insight |
| Accessibility | Page outline with pins, % of checks passed, worst problem in words, top 4 problems | All problems with elements, passed checks, scope, all checks, history, execution, AI insight |
| Localization | One stamp per tested region: country code, language, match or mismatch | Checks, language signals, language versions, evidence per region, execution, AI insight |
| Browser inspection | Device frame with six callouts, page grade | Page checks, text, files and headers, execution, AI insight |

- New code is in `pages/client/reports/signature/`: one file of pure helpers per service, 24 unit tests, the shared page frame and two data hooks.
- No backend file changed. The other regions of a group, and the lab half of a hybrid run, come from the existing `GET /tasks/:id`.
- The scan history of an accessibility test was already in the response but never shown. It is now in the drawer.
- Fixed on the way: the "Good is under" column of the lab comparison was always empty.

## Screenshots

All from real results of the test client `client@netshare.io`, in [screens/track-a](screens/track-a/).

| Page | Run | 1280x800 | 390x844 |
|---|---|---|---|
| Performance | example.com, phone in Pakistan, 3 Dec | [view](screens/track-a/performance-1280x800.png) | [view](screens/track-a/performance-390x844.png) |
| Public data | books.toscrape.com, cloud, 21 Dec | [view](screens/track-a/public-fetch-1280x800.png) | [view](screens/track-a/public-fetch-390x844.png) |
| Accessibility | W3C "bad" demo page, cloud, 21 Dec | [view](screens/track-a/accessibility-1280x800.png) | [view](screens/track-a/accessibility-390x844.png) |
| Localization | wikipedia.org, phone in Pakistan, 3 Dec | [view](screens/track-a/localization-1280x800.png) | [view](screens/track-a/localization-390x844.png) |
| Browser inspection | example.com, phone in Pakistan, 3 Dec | [view](screens/track-a/browser-inspect-1280x800.png) | [view](screens/track-a/browser-inspect-390x844.png) |

Example of a full drawer: [performance](screens/track-a/drawer-performance.png).

## Checks

| Check | Result |
|---|---|
| No horizontal scroll at 390px | Pass, 11 results |
| Title, visual, verdict and findings visible at 1280x800 | Pass, 11 results |
| Drawer keeps focus, Escape closes it, focus returns to the opener | Pass, 19 openers on 5 pages |
| Light theme | Pass, 5 results |
| `npm run lint`, `npm run build` | Pass |
| `npm test -- --test-concurrency=1` | **252 of 258 pass, 6 fail.** The same 6 fail on `master` without this branch. After the merge of both tracks: 258 of 264, same 6. |

The 6 failing tests are in `clientIntegrationView`, `phase2ServicesView`, `phase5CustomerExperience`, `regionAvailabilityView` (2) and
`themeContext`. They expect older texts, or load files from the main checkout. Those files are not track A's, so they were not changed.

On performance pages the timeline starts on the first screen but ends below 800px. The required parts are all above it.

## Not shown for lack of data

| Page | Missing | What the client sees |
|---|---|---|
| Performance | PageSpeed is switched off here (`PAGESPEED_ENABLED=false`, no API key) and no phone page-load run is stored | "Screenshot not captured on this run", no gauges, and a timeline that names what was not measured |
| Browser inspection | All 8 stored screenshots are past their retention time | "The screenshot of this run has expired and is no longer stored" |
| Browser inspection | Raw HTML is not stored; older runs have no search information | One line for each; nothing is graded from missing fields |
| Localization | Currency is not recorded by this service, and no run covers several countries | No currency finding; one stamp |
| Accessibility | This service takes no screenshots | A simplified outline that says so |
| Public data | The service reads one page and records no robots.txt result | "1 page read, no further pages followed" |

The lab, phone page-load, phone-sized inspection and three-region layouts were checked with test responses, including the public Lighthouse sample from the
backend fixtures. Those pictures are not in this folder because they are not client results. That check found the performance findings below
the first screen; it is fixed.

## Decisions to review

- **Wide browser captures use a browser window, not the phone.** Stored runs are 1280 to 1365px wide, and a phone frame would cut off about three quarters of the picture. Phone-sized runs use the phone with callouts on both sides.
- **Blocked files read "at least 3"** when the count equals the loaded files, because the Android app caps the stored number there.
- **Cloud localization runs are "not compared"**: a data centre has no country, so there is no expected language.
- **Accessibility pins appear only when the element's selector names the page area.** On the W3C page that is 1 of 4 problems.

## Notes

- `docs/mockups/signature-views.html` is not in the repository. The file used was `signature-views-mockup.html` from the Downloads folder.
- The test ran on ports 8020 and 5193 with its own database, `netshare_round3_claude`. It holds copies of the test client's stored runs. The development database was only read. E-mail and AI providers were off, so AI insight texts come from the built-in fallback.
- Requests for shared files: [REQUESTS-track-a.md](REQUESTS-track-a.md). The first one also affects track B.
