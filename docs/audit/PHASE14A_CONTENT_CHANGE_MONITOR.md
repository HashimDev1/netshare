# Phase 14A — Content Change Monitor Backend

Date: 2026-10-16

Scope: Backend foundation for monitoring changes in public website content

---

## Overview

Phase 14A adds a backend-only Content Change Monitor service to the NetShare platform. The service is a separate, feature-gated extension that detects whether the content of a public HTTPS page has changed between successive observations.

All fetches are executed exclusively via the existing **Android WebRTC/VpnService pipeline** using the `PUBLIC_DATA_FETCH` authorized GET executor. The backend never fetches client targets directly. Scheduled execution requires **both** `CONTENT_CHANGE_MONITOR_ENABLED=true` and `PUBLIC_DATA_FETCH_ENABLED=true` to be set.

---

## Architecture

### Relationship to Existing Services

```
┌──────────────────────────────────┐
│  contentChangeMonitorService.js  │  (Phase 14A — new)
│  - SHA-256 content hashing       │
│  - Change detection logic        │
│  - Credit budget accounting      │
│  - Lifecycle management          │
└──────────────┬───────────────────┘
               │ creates TestingTask (serviceType: PUBLIC_DATA_FETCH)
               ▼
┌──────────────────────────────────┐
│  Existing PUBLIC_DATA_FETCH      │
│  Android WebRTC/VpnService       │
│  execution pipeline              │
└──────────────────────────────────┘
```

Content is fetched on the node's Android device via WebRTC DataChannel. The settled payload containing `resultData.content` (raw UTF-8 string, max 16 KiB) is returned through the existing task settlement flow to `settleContentChangeRun`.

---

## New Files

### Models
| File | Purpose |
|------|---------|
| `models/ContentChangeMonitor.js` | Monitor configuration, credit counters, change state (baselineContentHash, changeStatus, totalChanges) |
| `models/ContentChangeRun.js` | Per-run execution record with outcome: `first_observation`, `no_change`, `changed`, `failed`, `cancelled` |

### Services
| File | Purpose |
|------|---------|
| `services/contentChangeMonitorService.js` | Core service: validation, creation, scheduling, settlement, cancellation, query |
| `services/contentChangeMonitorScheduler.js` | Durable polling scheduler with tick/claim/enqueue/reconcile pattern |

### API Layer
| File | Purpose |
|------|---------|
| `controllers/contentChangeMonitorController.js` | Thin HTTP adapter |
| `routes/contentChangeMonitorRoutes.js` | `POST/GET/GET:id/DELETE:id` under `/api/content-change-monitors` |

### Tests
| File | Tests |
|------|-------|
| `tests/phase14aContentChangeMonitor.test.js` | 17/17 passing |

---

## API Contracts

### POST /api/content-change-monitors
**Auth:** `platform_client` or `both` role required

**Headers:** `Idempotency-Key: <8-100 safe chars>` required

**Request:**
```json
{
  "targetUrl":       "https://example.com/page",
  "targetRegion":    "Pakistan",
  "intervalMinutes": 60,
  "maxRuns":         10,
  "creditBudget":    100
}
```
**Response 201:**
```json
{
  "serviceType": "CONTENT_CHANGE_MONITOR",
  "monitor": { "_id": "...", "status": "active", "changeStatus": null, ... },
  "pricePerRunCredits": 10
}
```

### GET /api/content-change-monitors
Lists all monitors owned by the authenticated client.

### GET /api/content-change-monitors/:id
Returns monitor details, change summary, and run history.

**Response:**
```json
{
  "monitor": { "changeStatus": "changed", "totalChanges": 3, "baselineContentHash": "...", ... },
  "summary": {
    "measuredChecks": 8, "failedExecutions": 1, "totalChanges": 3,
    "averageLatencyMs": 245.5, "p50LatencyMs": 230, "p95LatencyMs": 410,
    "trends": [{ "date": "2026-10-16", "checks": 8, "changes": 3, "averageLatencyMs": 245.5 }]
  },
  "runs": [ { "status": "changed", "contentHash": "...", "comparedAgainstHash": "...", ... } ]
}
```

### DELETE /api/content-change-monitors/:id
Cancels an active monitor and refunds all unused credits.

### GET /api/tasks/capabilities
Now includes `contentChangeMonitorEnabled: false` (disabled by default).

---

## Content Change Detection Logic

```
Run N result
    │
    ├── HTTP 2xx + non-empty content?
    │       YES → compute SHA-256(content)
    │       │
    │       ├── baselineContentHash is null?
    │       │     → status: first_observation
    │       │       set baseline = SHA-256(content)
    │       │       set changeStatus = 'no_change'
    │       │
    │       └── baseline exists?
    │             ├── SHA-256 == baseline → status: no_change
    │             └── SHA-256 != baseline → status: changed
    │                                       totalChanges += 1
    │
    └── Non-2xx / empty / error?
            → status: failed
              baseline and changeStatus: UNCHANGED
              reserved run credits: RETURNED to monitor budget
```

**Key invariant:** A transport failure, timeout, or HTTP error does **not** update `baselineContentHash`, `changeStatus`, or `totalChanges`. Failures are counted separately in `failedRuns` and the corresponding credits are restored to the available budget.

---

## Configuration

### Feature Flags (both required for execution)
```
CONTENT_CHANGE_MONITOR_ENABLED=false          # Phase 14A service
PUBLIC_DATA_FETCH_ENABLED=false               # Underlying fetch executor
CONTENT_CHANGE_MONITOR_SCHEDULER_INTERVAL_MS=15000
```

### Limits
| Parameter | Range |
|-----------|-------|
| `targetUrl` | HTTPS, port 443, no credentials, no hash, max 2048 chars |
| `targetRegion` | Pakistan, UAE, USA, UK, India |
| `intervalMinutes` | 5–1440 |
| `maxRuns` | 1–500 |
| `creditBudget` | 1–50,000 |
| `content` body | ≤ 16 KiB (mirrors PUBLIC_DATA_FETCH limit) |
| History per monitor | ≤ 500 runs |

---

## Security Properties

| Property | Implementation |
|----------|---------------|
| **SSRF** | `validateTarget(url, { allowedPorts: [443] })` — full DNS/IP/redirect validation |
| **No backend fetch** | Tasks are `serviceType: PUBLIC_DATA_FETCH` executed by Android node via WebRTC |
| **Credential leak** | URL credentials, query params, hash fragments rejected |
| **Redirect containment** | Same-origin HTTPS only (inherited from PUBLIC_DATA_FETCH pipeline) |
| **Data size** | 16 KiB body limit (mirrors PUBLIC_DATA_FETCH_MAX_BYTES) |
| **Content types** | `application/json`, `text/html`, `text/plain` only |
| **Ownership** | `clientId` filter on all queries; not exposed in API responses |
| **Idempotency** | SHA-256 request hash binds Idempotency-Key to request payload |
| **Atomic scheduling** | `findOneAndUpdate` with `scheduledRuns` optimistic lock prevents double-dispatch |
| **Duplicate settlement** | Run status check (`queued|running`) prevents re-settling already-completed runs |

---

## Credit Accounting

```
Creation:      wallet.balance -= creditBudget  (reserved atomically)
Successful run: monitor.availableCredits -= perRunCredits
                monitor.spentCredits     += perRunCredits
Failed run:     monitor.availableCredits += perRunCredits  (returned)
                (baseline remains unchanged)
Cancellation:  wallet.balance += monitor.availableCredits  (refunded once)
Completion:    remaining availableCredits refunded automatically
```

---

## Verification

| Suite | Result |
|-------|--------|
| Phase 14A new tests (`phase14aContentChangeMonitor.test.js`) | **17/17 PASS** |
| Phase 11A capability regression (`phase11aPublicDataFetch.test.js`) | Updated + passing |
| Full backend regression (`npm test`) | Pending completion |

---

## Constraints

- **Backend only.** No UI changes.
- Feature flags remain **disabled** by default.
- WebRTC, VPN, settlement, and browser security architectures are untouched.
- No browser rendering or unrestricted scraping.
- Physical Android testing remains deferred.
