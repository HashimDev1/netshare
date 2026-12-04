# NetShare Telemetry Data Quality & Operational Observability Specification

## 1. Executive Summary & Purpose
This document establishes the architecture, metric catalog, data provenance taxonomy, ingestion integrity rules, and operational observability framework for the NetShare decentralized edge compute and network testing platform.

As NetShare transitions toward real-world physical device deployments and scientific ML node evaluation, operational telemetry must adhere to strict principles of data provenance, non-fabrication of unmeasured metrics, bounded retention, and end-to-end traceability.

---

## 2. Telemetry Pipeline Architecture

```
[Android Node Agent / Physical Device]
  │  • TUN Virtual Interface Counters (Kernel stats)
  │  • STUN Bounded Probes (UDP RTT / Packet Loss via StunDiagnostics)
  │  • Android WebRTC PeerConnection & DataChannel state
  │  • Foreground Execution & Battery / Connectivity state
  ▼
[Real-Time Socket.IO Execution Plane]
  │  • Authenticated Handshake (JWT token or Node API key)
  │  • Event Boundary Authorization (revocation & authorizationVersion)
  │  • Telemetry Ingestion Sanitization (sanitizeTelemetryPayload)
  │  • Monotonic Counter Delta Validation & Reset Detection
  │  • Node Identity Binding Verification (anti-spoofing)
  ▼
[NetShare Control Plane Services & Storage]
  │  • NodeDevice (Observational snapshot & health score)
  │  • NodeTelemetry (Time-series metrics with 14-day TTL)
  │  • NodeHeartbeat (Network diagnostics with 7-day TTL)
  │  • TaskResult (Immutable execution record with explicit provenance)
  │  • MlShadowEvaluation (Non-blocking shadow mode with 30-day TTL)
  │  • operationalMetrics (In-memory circuit breaker & health counters)
  ▼
[Operational Dashboards & Governance APIs]
  │  • Admin Observability API: GET /api/admin/telemetry/observability
  │  • Admin System Dashboard: GET /api/admin/dashboard
  │  • Client Execution Results View
```

---

## 3. Comprehensive Telemetry Metric Catalog (14 Core Metrics)

| # | Metric Name | Measurement Origin | Unit | Collection Frequency | Conditions When Genuinely Unavailable | Storage Target | Primary Consumers |
|---|---|---|---|---|---|---|---|
| **1** | **Latency / RTT** | UDP STUN binding probes (`StunDiagnostics`), WebRTC DataChannel ping, or HTTP timing | Milliseconds (`ms`) | On-demand during WebRTC routing; 1-min cache; per-task | Node is idle (no active STUN probe/routing), or task dropped pre-connection | `NodeTelemetry.latency`, `NodeHeartbeat.networkStatus.latencyMs`, `TaskResult.latencyMs` | `taskAllocationService`, `nodeHealth`, Client results |
| **2** | **Bandwidth Throughput** | TUN interface transfer bytes delta over elapsed time (`NetShareVpnService`) | Megabits per second (`Mbps`) | Sampled every 1–5s during active TUN session; heartbeats | TUN interface disconnected or idle | `NodeHeartbeat.networkStatus.uploadSpeedMbps/downloadSpeedMbps` | `pricingService`, `taskAllocationService` |
| **3** | **TUN Packet/Byte Counters** | Linux/Android Kernel virtual network interface (`NetShareVpnService.kt`) | Safe integer (`bytes`, `packets`) | Continuous in VPN service; polled every 5s | VPN stopped, or non-TUN routed task | `TaskResult.resultData.executions[].tunForwarding` | `taskSettlementService` (cryptographic & physical audit) |
| **4** | **Task Bytes Transferred** | HTTP response payload size / verified TUN delta | Megabytes (`MB`) / Bytes (`B`) | Emitted once upon task execution completion | Task failed before payload transport | `TaskResult.bandwidthUsedMB`, `BandwidthUsage`, `NodeDevice.totalUsedBytes` | `walletService` (rewards), billing |
| **5** | **Node Reliability Score** | Deterministic rolling formula based on heartbeat continuity & completion | Percentage (0 – 100) | Recalculated on task completion and heartbeat evaluation | Newly provisioned node defaults to 100 | `NodeDevice.reliabilityScore` | `taskAllocationService`, node ranking |
| **6** | **Battery Level & Charging** | Android `BatteryManager` broadcast intent | Percentage (0 – 100) & Boolean | Event-based on battery delta | Emulators, non-mobile nodes, or disabled platform channels | Mobile UI state (omitted from socket heartbeat) | Node health & mobile battery preservation |
| **7** | **Node Health Score** | Deterministic 6-input formula in `nodeHealth.js` (freshness, success, latency, etc.) | Float (0.0 to 1.0) | Dynamic on allocation evaluation & health monitor | Always computable; defaults to 1.0 for new fresh nodes | `NodeDevice.healthScore` | Allocator filter (>= 0.4 threshold) |
| **8** | **Task Execution Duration** | High-resolution timer (`Stopwatch` on Android, `Date.now()` delta on backend) | Milliseconds (`ms`) | Per-task execution | Tasks timing out or terminated pre-execution | `TaskResult.publicFetch.totalTimeMs`, `TaskResult.resultData.totalDurationMs` | Settlement verification, client SLA |
| **9** | **Task Success / Failure Rate** | Node execution HTTP status code & execution verification | Boolean (`success`) & Percentage (0 – 100) | Per-task execution | In-flight tasks | `TaskResult.success`, `TaskResult.statusCode`, `TestingTask.status` | `walletService` (refunds), `nodeHealth` |
| **10** | **WebRTC Transport State** | WebRTC `RTCPeerConnectionState` and `RTCDataChannelState` | String Enum (`connected`, `failed`, `closed`, `open`) | Event-driven on state transition | No active routing session | `RoutingSession.iceState`, `RoutingSession.channelState` | `secureTaskRoutingService`, routing monitor |
| **11** | **Node Connection Status** | Socket.IO connection lifecycle + 10s heartbeat monitor loop (35s timeout) | String Enum (`active`, `busy`, `inactive`, `paused`, `offline`) | Real-time events + 10s evaluation cycle | Network partition (up to 35s detection window) | `NodeDevice.status`, `NodeHeartbeat.status` | Task allocation eligibility |
| **12** | **Geographic Region vs IP** | Declared device `region` vs GeoIP lookup on socket handshake IP address | ISO country / Region string (e.g. `Pakistan`, `us-east`) | Evaluated at handshake and task allocation | Localhost / loopback IPs, private RFC1918 subnets | `NodeDevice.region`, `NodeHeartbeat.networkStatus.ipAddress` | Geo-targeted task routing matching |
| **13** | **Hardware Fingerprint** | Unique client device hardware serial / android_id SHA-256 hash + `apiKey` | String (SHA-256 hex or UUID) | Sent during initial registration & socket handshake | Test fixtures and simulated runners | `NodeDevice.deviceFingerprint`, `NodeDevice.apiKey` | Authenticated handshake binding |
| **14** | **Concurrency & Active Load** | Atomic MongoDB counter tracking in allocator & settlement | Integer count | Updated on task assignment, start, and settlement | Always available | `NodeDevice.currentActiveTasks`, `NodeDevice.maxConcurrentTasks` | Concurrency capping, node saturation |

---

## 4. Data Provenance Taxonomy & Strict Separation

To protect production datasets and machine learning training pipelines from synthetic contamination, all telemetry and execution records are tagged with an explicit `provenance` metadata field:

```typescript
type DataProvenance =
  | 'physical_device'    // Verified real physical hardware (e.g. Samsung A52, Oppo)
  | 'automated_test'     // Ephemeral test fixtures generated by Vitest / Jest test runs
  | 'simulated_dev'      // Local development test harnesses or simulated node runners
  | 'historical_import'; // Legacy pre-provenance data imported from earlier development
```

### Contamination Prevention Rules:
1. **Model Tagging**: `NodeDevice`, `NodeTelemetry`, `NodeHeartbeat`, `TaskResult`, and `MlShadowEvaluation` explicitly enforce the `provenance` schema enum and maintain compound indexes `{ provenance: 1, timestamp: -1 }`.
2. **ML Pipeline Ingestion Filter**: The Python training pipeline (`ml-service/train.py`) enforces strict filtering:
   ```python
   physical_samples = db["taskresults"].count_documents({"provenance": "physical_device"})
   ```
   If fewer than 100 physical samples across at least 10 unique physical nodes exist, the pipeline explicitly declares `is_sufficient = False` and restricts model deployment to `EXPERIMENTAL / BENCHMARK ONLY`. Test fixtures (`automated_test`) and synthetic runs (`simulated_dev`) are permanently excluded from training datasets.

---

## 5. Telemetry Integrity & Validation Rules

1. **Non-Fabrication of Missing Latency**:
   - Idle nodes do not run continuous ICMP/UDP pings to avoid draining mobile batteries and congesting the network.
   - When latency is not actively measured, `NodeTelemetry.latency`, `NodeHeartbeat.networkStatus.latencyMs`, and `TaskResult.latencyMs` are stored as `null`.
   - The platform strictly forbids substituting `0` or `50` for missing latency (`0ms` implies impossible infinite speed; `50ms` fabricates arbitrary performance).
2. **Sanitization of Incoming Socket Telemetry**:
   - Out-of-bounds numeric fields (`cpuUsage > 100`, `memoryUsage > 100`, negative latencies, `packetLoss > 100`, `NaN`, `Infinity`) are sanitized to `null`.
   - Negative bandwidth values are clamped to 0. Maximum single-session bandwidth is bounded to 1,000,000 MB.
3. **Monotonic Bandwidth Counter Handling**:
   - The execution plane tracks the previous reported bandwidth counter for each node.
   - If a subsequent telemetry payload reports a lower bandwidth counter without an explicit reset indicator, an anomaly is logged, and `operationalMetrics.socket.monotonicCounterResets` is incremented.
4. **Timestamp Drift Integrity**:
   - Client timestamps are validated against server time. If the client measurement timestamp deviates by more than ±5 minutes (300,000 ms), `clientTimestamp` is rejected (set to `null`), and server arrival time is recorded as the authoritative `timestamp`.
5. **Node Identity Binding**:
   - Telemetry emitted over a Socket.IO connection is strictly bound to the authenticated node ID. If incoming telemetry claims a different `nodeId`, the packet is rejected and logged as a security violation.

---

## 6. Retention Policies & Database Indexing

Raw telemetry and heartbeat streams are bounded by MongoDB TTL (Time-To-Live) indexes to prevent unbounded storage expansion:

| Collection | Retention Period | TTL Field & Configuration | Operational Indexes |
|---|---|---|---|
| `NodeTelemetry` | **14 Days** | `{ timestamp: 1 }, expireAfterSeconds: 1209600` | `{ nodeId: 1, timestamp: -1 }`<br>`{ provenance: 1, timestamp: -1 }` |
| `NodeHeartbeat` | **7 Days** | `{ timestamp: 1 }, expireAfterSeconds: 604800` | `{ nodeId: 1, timestamp: -1 }`<br>`{ provenance: 1, timestamp: -1 }` |
| `MlShadowEvaluation` | **30 Days** | `{ createdAt: 1 }, expireAfterSeconds: 2592000` | `{ decisionTimestamp: -1 }`<br>`{ provenance: 1, decisionTimestamp: -1 }`<br>`{ "analyticalSelection.nodeId": 1 }` |
| `TaskResult` | **Permanent / Cold Archive** | Non-expiring financial & settlement evidence | `{ taskId: 1, nodeId: 1 }` (unique)<br>`{ provenance: 1, completedAt: -1 }` |

---

## 7. Operational Observability & Health Diagnostics

Without introducing heavyweight APM dependencies, NetShare incorporates an in-memory operational metrics collector (`netshare-backend/lib/operationalMetrics.js`) and administrative health diagnostic endpoint:

### Endpoint: `GET /api/admin/telemetry/observability`
- **Access Control**: Authenticated Admin (`protect`, `allowRoles("admin")`).
- **Response Structure**:
  * `operationalStatus`: Current system health (`HEALTHY`, `DEGRADED`).
  * `circuitBreaker`: State (`CLOSED`, `OPEN`, `HALF_OPEN`), `consecutiveFailures`, `cooldownRemainingMs`, `totalTrips`.
  * `socket`: Connection counts, disconnections by reason (`heartbeat_timeout`, `token_revoked`, `manual`), heartbeats received, evictions, sanitized telemetry count, counter resets.
  * `webrtc`: Offers received, answers accepted, ICE candidates accepted, signaling errors by error code.
  * `tasks`: Dispatched, completed, failed, timeouts, abandoned count.
  * `api`: Total requests, status code breakdown (`2xx`, `4xx`, `5xx`), and rolling ring buffer of recent errors.
  * `databaseMetrics`: Nodes partitioned by provenance, telemetry records count, null-latency percentage, and shadow evaluation retention status.

---

## 8. ML Shadow Data Governance

The ML Shadow Evaluation engine (`models/MlShadowEvaluation.js` and `taskAllocationService.js`) adheres to strict governance principles:
1. **Zero Operational Impact**: Evaluates asynchronously and non-blockingly; never alters node selection, task assignment, or execution latency.
2. **Outcome Linking**: Once a task settles in `taskSettlementService.js`, the verified execution outcome (`success`, `statusCode`, `latencyMs`) is linked to the shadow evaluation record for offline calibration.
3. **No Counterfactual Claims**: When the ML shadow pick differs from the analytical selection, no synthetic claims are made about how the unselected ML pick would have performed. Only true empirical agreement and observed outcomes on assigned nodes are evaluated.
4. **Bounded Storage**: Enforced by the 30-day MongoDB TTL index.
