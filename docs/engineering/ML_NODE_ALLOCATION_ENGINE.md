# NetShare ML Node Allocation Engine — Architecture & Engineering Specification

## 1. Executive Summary & Operational Status

The NetShare Machine Learning Node Allocation Engine provides an intelligent, advisory ranking mechanism for scheduling peer-to-peer network tasks across geographically distributed edge nodes. 

| Attribute | Production Baseline | ML Component Status |
| :--- | :--- | :--- |
| **Operational Mode** | Deterministic Analytical Algorithm (Active Primary) | Validated Advisory Ranker (Feature-Flagged) |
| **Production Feature Flag** | `ENABLE_ML_ALLOCATION=false` (Default Safe Mode) | Enabled selectively via environment configuration |
| **Shadow Mode Feature Flag** | `ENABLE_ML_SHADOW_EVALUATION=false` (Default) | Standalone evaluation gate; non-blocking background telemetry |
| **Data Provenance** | Real telemetry & task state in MongoDB | Statistically insufficient for full supervised training (19 real TaskResults) |
| **Validation Stage** | Production Certified | Experimental Offline Validation & Real HTTP Integration Tested |
| **Failure Tolerance** | Minimal Circuit Breaker + 750ms timeout | Fast-fail in 0ms when tripped; zero impact on task dispatch |

---

## 2. Evaluation Discrepancy Analysis (Why ML Appeared Superior on Synthetic Data)

A rigorous scientific audit of the offline training pipeline and synthetic data generation revealed six distinct root causes that explain the apparent performance gap between the Random Forest Regressor ($R^2 \approx 0.96$) and the Analytical Baseline ($R^2 \approx 0.81$):

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       EVALUATION DISCREPANCY AUDIT                          │
├─────────────────────────────────┬───────────────────────────────────────────┤
│ Root Cause Discrepancy          │ Technical Mechanism & Distortion          │
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 1. Scoring Formula Divergence   │ Target A uses non-linear power curve      │
│                                 │ (lat/500)^0.85, whereas baseline uses     │
│                                 │ linear (lat/500). RF merely fits the power│
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 2. Normalization Divergence     │ Target A compresses bandwidth via log1p   │
│                                 │ (log(bw)/log(4096)), whereas baseline     │
│                                 │ clips at 2048 MB. Decision trees fit      │
│                                 │ logarithmic curves with lower MSE.        │
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 3. Weighting Divergence         │ Target A used [0.40, 0.25, 0.20, 0.15],   │
│                                 │ whereas backend dynamic weights evaluate  │
│                                 │ rel=0.24, succ=0.16, region=0.15, socket. │
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 4. Synthetic Label Circularity  │ The target y is an arbitrary mathematical │
│                                 │ utility formula, NOT empirical task       │
│                                 │ completion or network throughput.         │
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 5. Data Leakage & Sampling Bias │ Training and test sets were drawn from    │
│                                 │ identical parametric distributions (seed) │
│                                 │ inflating Top-1 agreement metrics.        │
├─────────────────────────────────┼───────────────────────────────────────────┤
│ 6. Benchmark Profile Bias       │ Synthetic profiles omit NAT traversal,    │
│                                 │ mobile handoffs, packet drops, and thermal│
│                                 │ CPU throttling seen on physical Androids. │
└─────────────────────────────────┴───────────────────────────────────────────┘
```

### Dual Target Benchmark Comparison (Held-Out Test Set $N = 750$)

| Evaluation Target | Candidate Architecture | MAE | RMSE | $R^2$ Score | Kendall's $\tau$ | Top-1 Match (%) | Latency |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Target A: Synthetic Non-Linear Utility** | **Analytical Baseline** | 0.0375 | 0.0493 | 0.8082 | 0.7651 | 72.7% | 0.0002 ms |
| *(Measures curve-fitting against generator)* | **Linear Regression** | 0.0179 | 0.0230 | 0.9584 | 0.8012 | 76.7% | 0.0017 ms |
| | **Random Forest Regressor** | **0.0169** | **0.0214** | **0.9639** | **0.8035** | **80.7%** | **0.1700 ms** |
| **Target B: Production Analytical Specification** | **Analytical Baseline** | **0.0000** | **0.0000** | **1.0000** | **1.0000** | **100.0%** | **0.0002 ms** |
| *(Measures fidelity to certified production logic)* | **Linear Regression** | 0.0279 | 0.0324 | 0.9509 | 0.8442 | 72.7% | 0.0017 ms |
| | **Random Forest Regressor** | 0.0056 | 0.0081 | 0.9969 | 0.9561 | 93.3% | 0.1700 ms |

> [!WARNING]
> **Scientific Integrity Standard**: Outperforming an analytical baseline on a synthetic target whose mathematical formula was injected with non-linear powers unknown to the baseline is expected and trivial. It does **NOT** demonstrate that the ML model produces higher real-world task success, lower network latency, or improved node uptime. Synthetic benchmark metrics must never be reported as measured real-world improvement.

---

## 3. Real Training Dataset Quality Audit

An exhaustive forensic inspection of the production MongoDB database (`netshare_db`) revealed:

1. **`TaskResult` Records (Total: 19)**:
   - Outcome distribution: 14 successful executions, 5 failed executions.
   - Node distribution: 12 out of 19 records (including **all 5 failures**) belong to a single node (`6acbcccddd8d779d08c2b158`). The other 7 records are spread across only 4 nodes.
   - Date range: September 6, 2026 to October 20, 2026.
2. **`NodeTelemetry` Records (Total: 955)**:
   - Node distribution: 817 records belong to a single node (`6acbccc...`), 77 to a second node, and the remaining 21 nodes have 1–3 records each.
   - Missing data: **826 out of 955 records (86.5%) have `latency: null`**. Only 129 records contain measured latency.
3. **`NodeDevice` Records (Total: 97)**:
   - Fixture contamination: 81 of the 97 devices are automated test fixtures (`Edge Worker 1` through `Edge Worker 80`) created in `us-east`. Only 3–5 devices correspond to real mobile devices (`Samsung A52`, `Oppo`).
   - Stale state: 93 of 97 devices have 0 lifetime completed tasks, and almost all `lastSeenAt` timestamps are stale by weeks or months.

### Supervised Learning Viability Assessment
Constructing a supervised learning model directly from this data is **statistically indefensible**:
- A classifier or regressor trained on this set would merely memorize that node `6acbccc...` had 5 failures and penalize it specifically.
- With 86.5% missing latency measurements and 5 total nodes, there is zero geographic, carrier, or device diversity.
- **Production Status**: Marked strictly as **EXPERIMENTAL / BENCHMARK READY**. The analytical engine remains certified for active production routing.

---

## 4. Feature Definitions & Schema Bounds

All candidate features are strictly validated, bounded, and guarded against non-finite values (`NaN`, `Infinity`, `null`):

| Feature Name | Type | Physical Bounds | Validated Clamp Range | Default Fallback | Units | Description |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `latency` | Float | $[0, \infty)$ | $[0.0, 2000.0]$ | `250.0` | Milliseconds (ms) | Live round-trip latency to edge gateway or test endpoint |
| `bandwidth` | Float | $[0, \infty)$ | $[0.0, 100000.0]$ | `100.0` | Megabytes (MB) | Unallocated bandwidth remaining (`bandwidthLimitMB - usedBandwidthMB`) |
| `reliability` | Float | $[0, 100]$ | $[0.0, 100.0]$ | `100.0` | Percentage (%) | Historical node uptime and telemetry reporting stability |
| `successRate`| Float | $[0, 100]$ | $[0.0, 100.0]$ | `100.0` | Percentage (%) | Historical execution success percentage for completed tasks |

Any input vector containing non-numeric, `NaN`, or infinite values is rejected with HTTP 400 Bad Request.

---

## 5. Minimal Circuit Breaker Architecture (`lib/mlCircuitBreaker.js`)

To prevent repeated 750ms network blocking during ML outages, a state-tracking Circuit Breaker is integrated into `taskAllocationService.js`:

```
           Success (consecutiveFailures = 0)
         ┌─────────────────────────────────┐
         │                                 │
         ▼                                 │
   ┌───────────┐   3 Failures / Timeouts  ┌──────────┐
   │  CLOSED   │ ───────────────────────► │   OPEN   │
   └───────────┘                          └──────────┘
         ▲                                     │
         │ Probe Success                       │ 15s Cooldown Elapsed
         │                                     ▼
         └────────────────────────────── ┌───────────┐
                                         │ HALF_OPEN │
                                         └───────────┘
                                               │
                                               │ Probe Failed
                                               └───────► (Returns to OPEN)
```

### Circuit Breaker States & Behaviors:
- **CLOSED**: Normal operation. Outgoing requests to `POST /rank-nodes` proceed with the 750ms timeout.
- **OPEN**: Tripped after 3 consecutive failures (timeouts, connection refusals, or HTTP 5xx). Subsequent allocation requests **fail fast in 0ms**, directly executing the in-process JS analytical allocator with zero queue delay.
- **HALF_OPEN**: After a 15-second cooldown period, 1 probe request is permitted. If it succeeds, the breaker transitions back to `CLOSED`. If it fails, it trips back to `OPEN`.

---

## 6. Safe Shadow Evaluation Mode

The shadow evaluation mode allows evaluating the ML model against live production candidate nodes without risking task dispatch or altering node selection:

```
[Incoming Task Allocation Request]
               │
               ▼
   [Candidate Filtering: isAllocationEligible()]
               │ (Pre-filtered eligible nodes only)
               ▼
   [Analytical Scoring Engine: calculateNodeScore()]
               │
               ├─────────────────────────────────────────────┐
               ▼ (Immediate Dispatch Return)                 ▼ (Non-blocking Background Telemetry)
      [Assign Selected Node]                   Is ENABLE_ML_SHADOW_EVALUATION=true?
                                                             │
                                                       ├── YES ──► Check Circuit Breaker
                                                       │                 │
                                                       │           Can Attempt?
                                                       │           ├── YES ──► Query ML Microservice (750ms timeout)
                                                       │           └── NO  ──► Record status="circuit_open"
                                                       │                 │
                                                       │                 ▼
                                                       │           Record MlShadowEvaluation Document:
                                                       │           - analyticalSelection { nodeId, score }
                                                       │           - mlSelection { nodeId, score, status }
                                                       │           - agreement (boolean)
                                                       │           - zero PII / no credentials / no IPs
                                                       └── NO  ──► No telemetry recorded
```

### Shadow Telemetry Guarantees:
1. **Separate Configuration Gate**: Gated by `ENABLE_ML_SHADOW_EVALUATION=true` (default: `false`), entirely independent from `ENABLE_ML_ALLOCATION`.
2. **Zero Dispatch Delay**: Evaluated via detached asynchronous promises (`Promise.resolve().then(...)`), ensuring task allocation returns in 0ms without waiting for ML HTTP responses.
3. **Zero Impact on Assignment**: The node assigned to the task is **always** the certified analytical selection.
4. **Zero PII**: Only contains node ObjectIds, scores, model version, timestamps, and execution outcomes. No IP addresses, credentials, or client secrets are ever persisted.
5. **Post-Execution Outcome Linking**: When a task completes in `taskSettlementService.js`, the verified execution outcome (`success`, `statusCode`, `latencyMs`) is linked to the shadow record to assess whether ML or analytical choices had better empirical outcomes.

---

## 7. Microservice API Contracts (`ml-service/app.py`)

- `GET /health`: Liveness probe returning service name, feature constraints, and provenance metadata.
- `GET /ready`: Readiness probe verifying model load status, version (`1.0.0-synthetic-validated`), and model type (`RandomForestRegressor`).
- `POST /predict-score`: Single node inference with strict numeric validation and clamping.
- `POST /rank-nodes`: Batch candidate ranking with descending sort and deterministic ID tie-breaking.

---

## 8. Deterministic Fallback Formula

When ML is disabled, offline, malformed, or circuit-broken, `calculateNodeScore()` executes:
$$\text{Score} = (0.40 \cdot R_{\text{adj}} + 0.25 \cdot L_{\text{score}} + 0.20 \cdot B_{\text{avail}} + 0.15 \cdot M_{\text{region}}) \cdot C_{\text{socket}}$$
Where:
- $R_{\text{adj}} = (0.60 \cdot \text{rel} + 0.40 \cdot \text{succ}) \cdot H_{\text{factor}}$
- $H_{\text{factor}}$: $1.0$ (age $\le 20\text{s}$), $0.85$ ($20\text{s} < \text{age} \le 40\text{s}$), $0.50$ ($\text{age} > 40\text{s}$)
- $L_{\text{score}} = \max(0, 1 - \frac{\text{latency}}{500})$
- $B_{\text{avail}} = \min(1, \frac{\text{availableMB}}{\text{limitMB}})$
- $M_{\text{region}}$: $1.0$ (exact match), $0.7$ (global), $0.2$ (mismatch)
- $C_{\text{socket}}$: $1.0$ (active socket), $0.8$ (disconnected)

---

## 9. Criteria for Future Production ML Promotion

Before ML-driven allocation (`ENABLE_ML_ALLOCATION=true`) can be considered for production routing, all of the following criteria must be met:

1. **Empirical Ground-Truth Volume**: At least **1,000 completed real-world tasks** across at least **100 geographically distinct edge nodes** must be recorded in MongoDB.
2. **Telemetry Completeness**: At least 95% of active nodes must have continuous, valid latency and packet-loss telemetry.
3. **Shadow Mode Empirical Validation**: Shadow evaluation must run in production for at least 14 days, demonstrating:
   - The ML top-choice node achieves a statistically significant lower task failure rate than the analytical top-choice.
   - The ML top-choice node achieves a lower empirical completion duration ($p < 0.05$).
4. **Circuit Breaker & Availability**: The ML microservice must achieve 99.9% uptime with p95 inference latency below 15ms under concurrent load.
