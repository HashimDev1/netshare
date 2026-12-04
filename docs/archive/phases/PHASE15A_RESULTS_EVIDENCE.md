# Phase 15A — Results and evidence dashboard

Date: 2026-10-17 (Asia/Karachi)

Status: React and Flutter result interfaces and read-only evidence APIs implemented. Automated verification and browser presentation captures are recorded below. Android physical acceptance remains deferred; this phase does not complete Phase 10B, 11D, 12, 13 or 14 physical testing.

## Scope and sources reviewed

Reviewed `TaskResult`, `TestingTask`, `ParticipationSession`, `NodeDevice`, credit transactions, task ownership/report APIs, task settlement record validation, the Android executor/batch serializer, existing React/Flutter task and monitor result views, and these audit sources:

- [Phase 10B physical evidence](PHASE10B_PHYSICAL_E2E.md)
- [Phase 11 public data fetch implementation](PHASE11A_PUBLIC_DATA_FETCH.md), [client interfaces](PHASE11C_PUBLIC_DATA_FETCH_CLIENT_UI.md), and [deferred physical acceptance](PHASE11D_PHYSICAL_FETCH_E2E.md)
- [Phase 13 monitoring backend](PHASE13A_REGIONAL_UPTIME_MONITORING.md) and [interfaces](PHASE13B_REGIONAL_UPTIME_MONITOR_UI.md)
- [Phase 14 monitoring backend](PHASE14A_CONTENT_CHANGE_MONITOR.md) and [interfaces](PHASE14B_CONTENT_CHANGE_MONITOR_UI.md)

## Audit findings and changes

| Finding | Implemented behavior |
| --- | --- |
| Task Results linked to the task list with a query parameter the list did not apply | A dedicated `/client/results` page consumes authenticated, owner-scoped `GET /api/tasks/results`. |
| No results hub service/region filters or result pagination | Account task counts, service/region/status filters, newest-first history, default 25 rows, 20/25/50/100 choices, paging, status, timestamp and task-detail navigation. |
| Uptime probes were indistinguishable from performance tasks; content probes appeared as ordinary public fetches | Results service filters derive the monitoring service from persisted task linkage. Executor types and execution dispatch remain unchanged. |
| Scalar model defaults could appear as HTTP 200, zero latency, or a successful measurement | The evidence layer uses execution rows or versioned persisted response contracts. Legacy rows are labeled limited; missing measurements stay null / “Not recorded.” |
| Failed/cancelled tasks without results displayed an awaiting-results message | Terminal tasks have an explicit no-evidence state. Pending tasks retain the waiting state. |
| Performance views showed scalar summaries without a distribution/chart | Average/min/max latency and total response bytes are calculated from stored execution rows; TTFB uses actual recorded timing. Charts preserve gaps for absent samples. |
| Ordinary-task TTFB and TUN deltas were lost before storage | Additive instrumentation records elapsed time to final response headers, including redirects. Existing measured TUN in/out byte and packet deltas are copied into batch records and bounded during persistence. No routing or settlement decision is changed. |
| Localization metadata was not visible and supported headers were dropped | Content-Language, HTML lang, content type and an allowlist of `content-language`, `content-type`, and `vary` headers are available in expandable details. No inferred location, translation quality, cookies or authorization headers. |
| Public fetch response viewing required safe rendering | Existing validated JSON formatting, inert HTML/plain-text source, copy, text-safe download and stored response metadata are retained. Failed-fetch placeholder zeros are not treated as measurements. |
| Monitor views lacked latency charts and visual observation timelines | React and Flutter show recorded run order, failed/unavailable observations, latency gaps and content-hash history. Existing detailed tables and credit accounting remain available. |
| Uptime “passed” label subtracted execution failures and overlooked HTTP mismatches | Backend exposes successful/unavailable check counts from `availabilitySuccess`. HTTP mismatches count as downtime. |
| Small-sample p95 used a low array index | Uptime and content-monitor p50/p95 use documented nearest-rank percentiles over real finite samples. Empty sets return null. |
| Flutter content results omitted the complete latest observation digest | Baseline and latest observation hashes are selectable; failures remain separate from changed/unchanged observations. No textual diff is generated. |
| Node web cards fell back to 45 ms latency and 100% reliability | Removed these UI fallbacks. Read APIs calculate task outcome rates from persisted results and expose the sample count; no samples returns null. Allocation scores/defaults are not changed. |
| Client overview reported 100% success when tasks existed but none had terminal outcomes | The overview now says there are no recorded outcomes until a completed/failed denominator exists. |
| Node evidence was spread across live widgets, results and wallet state | Owner-scoped `GET /api/node/evidence` serves stored task results/TUN deltas, latest 25 participation sessions, completed task counts and completed task-reward ledger totals. React dashboard panel and Flutter evidence screen consume it. |
| Credits earned could include unrelated credits | The node dashboard/evidence views count completed `task-reward:` ledger entries. Wallet balance, top-ups and client refunds are not presented as task earnings. Legacy unclassified credits are outside that reward total. |

## Data and authorization boundaries

- `GET /api/tasks/results` requires an authenticated `platform_client` or `both` account. Counts, filter choices and result rows are restricted to that account. Results history is paginated; full content is not included in list responses.
- `GET /api/tasks/:id` retains its existing owner/admin/assigned-node authorization and returns an additive normalized `evidence` object. CSV ownership and private screenshot authorization remain intact.
- `GET /api/node/evidence` requires a node role and always scopes results, sessions and rewards to the authenticated user. Its result-history window is the latest 100 records; task/session totals are account-wide. Missing TUN values are null.
- The existing public fetch and browser result contracts remain authoritative. Response content is never inserted as DOM HTML. Technical details use escaped text.
- Monitoring read/creation/cancellation APIs retain their existing feature gates. Screens handle disabled/unavailable responses and incomplete API payloads explicitly.
- No user target was fetched by the backend or the browser during this phase. No production task results, task submissions or transactions were created for presentation.
- New TUN/TTFB/header fields apply to future stored results. Existing historical records are not backfilled with reconstructed measurements.

## Execution flags

The local backend configuration was read directly during this phase and returned all four values as false. No `.env` or production execution flag was enabled:

| Capability | Value |
| --- | --- |
| `PUBLIC_DATA_FETCH_ENABLED` | false |
| `REGIONAL_UPTIME_MONITOR_ENABLED` | false |
| `CONTENT_CHANGE_MONITOR_ENABLED` | false |
| `BROWSER_PAGE_INSPECT_ENABLED` | false |

## Historical physical evidence

The result mapper recognizes the two task IDs documented in Phase 10B:

- `6acbf45e2312fc6b5e37a1cf`
- `6acbf47a2312fc6b5e37a2a5`

Only a stored result returned through the existing authorization boundary receives “Recorded physical execution · Phase 10B.” It is explicitly historical, never live. A read-only check found **zero matching tasks in the current `netshare_db` database**. The UI therefore does not load the audit document's numbers as account records, import an archive, or invent results. Access to an authorized database containing those records is still required to review them in an authenticated client screen.

## Development presentation mode

- React: `/dev/results`, with `?view=overview|performance|accessibility|localization|fetch|uptime|content`. Route and lazy fixture import are gated by `import.meta.env.DEV`. The production build excludes the fixture route/data.
- Flutter: results preview requires a debug build plus `--dart-define=NETSHARE_RESULTS_DEMO=true`; `kDebugMode` prevents release availability. Default is off. The client dashboard exposes the preview only when both conditions hold.
- Presentation screens prominently show **DEMO DATA** and label sample provenance. Fixtures use the actual evidence-rendering components. They contain no API calls, settlement calls or storage writes.
- A separate **browser acceptance harness** (`netshare-backend/scripts/serve-results-review.mjs`) persists fixtures only in the explicitly named `netshare_phase15a_browser_review` test database. It logs in through the normal API and serves the real authenticated task routes. It never starts workers, schedulers, WebRTC or settlement, and cannot select the application database. The frontend review server uses port 5175, `VITE_API_BASE_URL=http://127.0.0.1:8017/api`, `VITE_SOCKET_URL=http://127.0.0.1:8017`, and `VITE_RESULTS_REVIEW_DATA=true`. Its sticky **DEMO DATA / isolated browser acceptance database** banner is development-only. This verifies the actual private portal layout with persisted test records; it does not manufacture production records.
- Production/private result screens continue to use the authenticated persisted-data APIs. Loading and API errors do not become successful zero-result measurements.

## Browser review

The desktop browser connector exposed no usable browser session. A dedicated headless Chrome profile, separate from the user's Chrome profile, rendered the actual React development route and authenticated client routes at **1440 × 900, device scale 1, 100% page scale**. Seven standalone presentation views and five authenticated portal routes passed the runtime-error and horizontal-overflow checks. The real service selector was also exercised against the authenticated fixture API. These are clearly labeled fixtures, **not a physical execution trace or production-record capture**.

Authenticated portal captures:

- [Main results page](../../audit/screenshots/phase15a/portal-overview.png) and [complete history](../../audit/screenshots/phase15a/portal-overview-details.png)
- [Performance task details](../../audit/screenshots/phase15a/portal-performance.png) and [execution chart/history](../../audit/screenshots/phase15a/portal-performance-details.png)
- [Accessibility failure](../../audit/screenshots/phase15a/portal-accessibility.png)
- [Localization](../../audit/screenshots/phase15a/portal-localization.png)
- [Public fetch metadata](../../audit/screenshots/phase15a/portal-fetch.png) and [formatted JSON response](../../audit/screenshots/phase15a/portal-fetch-details.png)
- [Authenticated capture verification](../../audit/screenshots/phase15a/portal-verification.json)

Standalone component presentation captures:

| View | Screenshot |
| --- | --- |
| Results history | [Overview](../../audit/screenshots/phase15a/overview.png) |
| Performance | [Performance](../../audit/screenshots/phase15a/performance.png) |
| Accessibility failure | [Accessibility](../../audit/screenshots/phase15a/accessibility.png) |
| Localization | [Localization](../../audit/screenshots/phase15a/localization.png) |
| Public JSON response | [Public fetch](../../audit/screenshots/phase15a/fetch.png) |
| Regional uptime | [Uptime](../../audit/screenshots/phase15a/uptime.png) |
| Content hash timeline | [Content](../../audit/screenshots/phase15a/content.png) |

[Capture metadata](../../audit/screenshots/phase15a/verification.json) records viewport, scale, source label, overflow and runtime failures. Reproduce with a Vite development server on 127.0.0.1:5173 and `node scripts/capture-results.mjs` from `netshare-frontend`. The script uses an isolated profile under ignored `local-backups`.

## Automated verification

| Check | Result |
| --- | --- |
| Full backend Vitest suite | **294/294 PASS, 22 files** |
| React/Node tests | **32/32 PASS**, including actual React server-render escaping checks |
| React ESLint | **PASS** |
| React production build | **PASS**; Vite retains its large JavaScript bundle warning |
| Flutter tests | **128/128 PASS** |
| Flutter analyze | **PASS, no issues** |
| Android debug build | **PASS**, `Netshare/netshare_node_app/build/app/outputs/flutter-apk/app-debug.apk` |
| Browser | **12 routes PASS**, 1440×900 / 100%, plus three scrolled evidence captures |

Backend integration runs use isolated databases named `netshare_phase15a_*`, never the application database. Coverage includes real stored-record API mapping, ownership/role isolation, filters, monitor service mapping, default-value handling, percentiles, bounded TUN fields, disabled services, escaped content rendering, terminal/empty states, Flutter serialization and opt-in demo behavior. The production bundle is checked for absence of the fixture route, fixture IDs and review banner text. Verification logs remain local ignored `.log` artifacts under `docs/audit`.

The recorded full backend run passed all 294 tests in 22 files. A later repeat attempt could not complete because the test suite tried to bind port 8000 while that port was already occupied in the environment. The existing listener was left untouched; the successful recorded run remains the backend result cited above.

## Remaining physical acceptance

1. Re-run authorized Android single/multiple executions and inspect the newly persisted TUN deltas, response-header timing and localization headers in both clients. New fields have automated coverage; a phone was not used in this phase.
2. Obtain a controlled HTTPS endpoint and server-log access for independent source-IP/egress proof. Phase 10B's example.com success does not satisfy that requirement.
3. Complete deferred Public Data Fetch physical JSON/HTML/plain-text, redirect, bound, failure and exactly-once settlement checks before enabling it.
4. Complete uptime scheduling, disconnected-node, status-mismatch, cancellation, budget and recovery checks on an authorized phone.
5. Complete content-monitor first/unchanged/changed/failure hash observations on controlled resources and verify that a failed observation never changes the baseline.
6. Preserve the deferred secure browser physical acceptance and its feature flag. Existing browser result viewing is not a new browser-execution acceptance claim.
7. With an authorized owner session and retained physical records, capture their React/Flutter views. Authenticated web rendering was verified using the isolated fixture database; the screenshots deliberately retain their sample labels.

No VPN, WebRTC, allocator or financial settlement algorithm was rewritten, and no deferred Android E2E phase is declared complete.
