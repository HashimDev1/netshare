# NetShare Intelligence — Distributed Data Collection & Client-Side AI Research Architecture Report

**Date:** 2026-12-05  
**Scope:** Implementation and verification of the strict two-layer NetShare architecture: Android distributed nodes collect and return web/monitoring evidence only, while the authenticated Client-Side AI Research Agent runs exclusively on the backend over the client-owned unified research data layer (including full offline operation when all Android nodes are disconnected).

---

## 1. Architecture Diagram

```mermaid
flowchart LR
  subgraph Nodes["Android Distributed Nodes (Data Collection Only)"]
    AND["Flutter / Android Node App\n(No AI Reasoning / No Planning)"]
  end

  subgraph BackendCollection["Backend Collection & Gateways"]
    GATE["Category A: Collection Tools (8)\nApproval Gate (3 min) + Wallet Reservation"]
    QUEUE["BullMQ / Redis + WebRTC / Socket.IO\nPublicFetch / DocumentFetch / BrowserInspect / SSL / Uptime / Content / Ecommerce"]
  end

  subgraph DataLayer["Client-Owned Research Data Layer (Strict clientId Tenant Isolation)"]
    MODELS["MongoDB Collections:\nCollectedDocument + TestingTask/Result + ScreenshotArtifact\nEcommerceMonitor/Observation + ContentChange + Uptime + SSL"]
    UNIFY["clientResearchDataService.js\nbuildClientResearchDataset() -> evidence[], products[], uptimeSummaries[]"]
  end

  subgraph ClientAI["Client Research AI Agent (Backend Intelligence Layer — Offline Capable)"]
    AGENT["intelligenceAgentService.js + aiProviderService.js\nCategory B Tools (25, 0 Node Credits)\nanalyzeStoredProducts(), comparisons, filtering, 12-section report"]
    EXPORTS["Export Engine (PDF, HTML, JSON, CSV, Markdown, TXT)"]
  end

  subgraph ClientUI["Authenticated Client UI"]
    UI["IntelligenceDashboard.jsx & IntelligenceWorkspace.jsx\n(Cat A vs Cat B badges + Collection vs Analysis billing summary)"]
  end

  UI -->|"Natural-language goal / follow-ups"| AGENT
  AGENT -->|"Category B read & analytics (works when all nodes offline)"| UNIFY
  MODELS --> UNIFY
  AGENT -->|"Category A missing evidence -> approval prompt"| GATE
  GATE -->|"Approved + credits reserved"| QUEUE
  QUEUE -->|"Dispatch collection task"| AND
  AND -->|"Raw page / inspect / monitor results"| QUEUE
  QUEUE -->|"Validated & persisted per clientId"| MODELS
  AGENT --> EXPORTS
  EXPORTS --> UI
```

---

## 2. Feature Classification Matrix

| Capability | Status | Verification Scope / Notes |
| --- | --- | --- |
| Distributed Collection vs Client AI Boundary (`Category A` = `8` node collection tools; `Category B` = `25` stored-data intelligence tools) | **Implemented and tested** | Enforced via `TOOL_GROUPS`, `executionBoundary`, and runtime `TOOL_BOUNDARY_VIOLATION` guard; verified in `clientIntelligenceArchitecture.test.js` & `intelligenceToolRegistry.test.js`. |
| Unified Client-Owned Research Data Layer (`clientResearchDataService.js`) | **Implemented and tested** | Unifies `CollectedDocument`, `TestingTask`/`TaskResult`/`ScreenshotArtifact`, `EcommerceMonitor`/`EcommerceObservation`, `ContentChangeMonitor`/`ContentChangeRun`, `RegionalUptimeMonitor`/`RegionalUptimeRun`, `SslCertificateMonitor`/`SslCertificateRun` under `{ clientId }`. |
| Offline Client AI Operation (0 Android Nodes Online) | **Implemented and tested** | Scenario A (`clientIntelligenceArchitecture.test.js`), frontend project creation fix (`IntelligenceDashboard.jsx`), and live HTTP smoke test against `:8000` (`POST /projects` -> `201`, `GET /data-layer` -> `200`, `POST /agent/ask` -> `200`). |
| Multi-Turn Follow-ups, Product/Brand Filtering & Computed Discounts/Prices | **Implemented and tested** | Verified stored price comparison, largest discount calculation (`analyzeStoredProducts`), brand keyword filtering (e.g., Samsung), uptime summaries (`GetUptimeIntelligence`), and PDF export. |
| Strict Cross-Client Tenant Isolation | **Implemented and tested** | Verified across `clientResearchDataService.js`, `intelligenceEvidenceService.js`, `intelligenceToolRegistry.test.js`, and Scenario F (`clientIntelligenceArchitecture.test.js`). |
| Billing & Usage Separation (`billingSummary`) | **Implemented and tested** | Collection credits (`spentCredits`/`reservedCredits`) strictly separated from Category B intelligence analysis (`analysisNodeCreditsCharged: 0`) + LLM token/cost tracking. |
| Provider-Independent LLM Layer (`openai_compatible`, `openai_responses`, `gemini`, custom adapters) | **Requires external credentials** | Verified with mocked `fetch` and local HTTP servers (`aiProviderLayer.test.js`, `intelligenceAiAgentE2E.test.js`); live OpenAI/Gemini APIs untested because `AI_PROVIDER`/`AI_API_KEY` are not set in `.env`. |
| Local Deterministic Research & Fallback Engine | **Implemented and tested** | Verified across `clientIntelligenceArchitecture.test.js`, `intelligenceAgentAndApproval.test.js`, and `intelligenceAiAgentE2E.test.js`; discloses deterministic mode honestly when external LLM credentials are unset. |
| Distributed Node Dispatch, 3-Minute Approval Gate, Wallet Reservations & Refunds | **Requires physical device verification** | Verified end-to-end against MongoDB replica set with simulated Android node sockets (including Scenario B/C and `intelligenceAgentAndApproval.test.js`); no physical Android phone attached via ADB at verification time. |
| Client Workspace UI (`IntelligenceDashboard.jsx`, `IntelligenceWorkspace.jsx`, `intelligenceEvidenceView.js`) | **Implemented and tested** | Fixed `validateResearchProjectForm` contract bug; enabled offline region selection; added `Cat A` / `Cat B` badges and `billingSummary` readout; verified via ESLint, Vite build, and 71 Node view tests. |
| Admin AI Health Oversight (`AdminIntelligence.jsx`, `/api/admin/intelligence/ai-health`, `/ai-health/check`) | **Implemented (not live-smoked)** | Compiled and verified in backend/frontend builds; not queried with a live admin JWT during the smoke check. |
| Token-by-Token SSE Text Streaming | **Not implemented** | Phase/tool progress events stream via Socket.IO (`intelligence:agent_activity`); final response arrives per turn. |

---

## 3. Changed & Added Files

### Backend (`netshare-backend/`)
- **New — `services/clientResearchDataService.js`:** Unified tenant-isolated research dataset builder (`buildClientResearchDataset`, `QUALITY_DEFINITIONS`, `maskNodeRef`) normalizing documents, tasks, screenshots, and monitor histories into `evidence[]`, `products[]`, and `uptimeSummaries[]`.
- **Updated — `services/intelligenceEvidenceService.js`:** Wraps `buildClientResearchDataset` while preserving `QUALITY_DEFINITIONS`, `maskNodeRef`, `buildProjectEvidence`, and `deriveResearchRunState`.
- **Updated — `services/intelligenceToolRegistry.js`:** Defines `TOOL_GROUPS` (`category_a_collection`, `category_b_client_intelligence`), `CATEGORY_A_COLLECTION_TOOLS` (`8` tools), `CATEGORY_B_INTELLIGENCE_TOOLS` (`25` tools), `GetUptimeIntelligence`, and explicit `executionBoundary` metadata (`canCreateNodeTask`, `mayConsumeNodeCredits`, `requiresClientApproval`, `worksWhenNodesOffline`) across all `33` registered tools.
- **Updated — `services/intelligenceAgentTools.js`:** Added `GetUptimeIntelligence` LLM declaration (`22` total LLM declarations) and exported deterministic `analyzeStoredProducts(products, { keyword })`.
- **Updated — `services/intelligenceAgentService.js`:** Added `GetUptimeIntelligence` execution handler, `TOOL_BOUNDARY_VIOLATION` guard preventing any Category B tool from requesting node approval/credits, `CollectPage`/`CollectWebPage` already-collected deduplication, wider `['completed', 'settled']` lookup on `GetPageInspectionResult`/`GetSslIntelligence`, offline-capable deterministic follow-up handling (`analyzeStoredProducts`, uptime summaries, brand filters, largest discount), and system prompt reinforcement of Category A vs Category B separation.
- **Updated — `services/intelligenceCollectionService.js`:** Moved `ensureRegionAvailable(lockedProject.targetRegion)` into `queueAndDispatchFrontierItems` right before fresh `TestingTask` creation so project creation and `CACHE_REUSE` flows operate cleanly even when 0 Android nodes are online.
- **Updated — `controllers/intelligenceController.js`:** Extended `getProjectDetail` with `billingSummary` (`collectionCreditsSpent`, `collectionCreditsReserved`, `analysisNodeCreditsCharged: 0`, `aiUsagePolicy`, `llmTokensUsed`, `estimatedLlmCostUsd`) and updated `getProjectEvidenceHandler` (`includeMonitors`).
- **Updated — `routes/intelligenceRoutes.js`:** Added `GET /api/intelligence/projects/:id/data-layer` alias mapped to `getProjectEvidenceHandler`.
- **New — `tests/clientIntelligenceArchitecture.test.js`:** Scenarios A–H integration test suite verifying offline analysis, missing-evidence approval flow, online node dispatch, multi-turn follow-ups, client isolation, 0-credit Category B analysis, and honest unconfigured-LLM disclosure.

### Frontend (`netshare-frontend/`)
- **Updated — `src/pages/client/IntelligenceDashboard.jsx`:** Fixed `validateResearchProjectForm(payload)` return check (string error or `null`, rather than `!validation.valid`), and allowed selecting a region with an honest offline notice when 0 nodes are currently online so stored-data analysis and workspace access remain available.
- **Updated — `src/pages/client/IntelligenceWorkspace.jsx`:** Added Category A (`Cat A · Node Collection`) vs Category B (`Cat B · Offline Client Data`) plan step badges and live `billingSummary` display (`Collection: X/Y cr · Analysis: 0 cr`).
- **Updated — `src/pages/client/intelligenceEvidenceView.js` & `intelligenceEvidenceView.test.js`:** Added and tested `formatToolCategoryBadge(toolDef)`.

---

## 4. API Contracts Added / Updated

- `GET /api/intelligence/tools`: Returns `{ tools }` (`33` tools total: `8` `category_a_collection`, `25` `category_b_client_intelligence`, with `toolGroup`, `costModel`, `requiresDistributedNode`, `executionBoundary`).
- `GET /api/intelligence/projects/:id/evidence` and `GET /api/intelligence/projects/:id/data-layer`: Returns normalized owner-scoped `evidence[]`, `products[]`, `uptimeSummaries[]`, `summary`, and `qualityDefinitions`.
- `GET /api/intelligence/projects/:id`: Preserves existing fields and adds `researchState`, `researchLimits`, and `billingSummary`.
- `POST /api/intelligence/projects`: Now succeeds (`201`) even when zero Android nodes are currently online in the target region (collection dispatch still requires an online node + client approval).

---

## 5. Automated Verification Results (Post-Final-Edit)

All commands were executed sequentially after the final code edit:

1. **Targeted AI Architecture Suites (`tests/clientIntelligenceArchitecture.test.js`, `intelligenceToolRegistry.test.js`, `intelligenceEvidence.test.js`, `intelligenceAiAgentE2E.test.js`, `intelligenceAgentAndApproval.test.js`, `aiProviderLayer.test.js`):**
   - Result: **`Test Files 6 passed (6)`**, **`Tests 20 passed (20)`**, Duration `48.22s`, exit code `0`.
2. **Full Backend Suite (`cd f:\NetshareCode\NetshareCode\netshare-backend; npm test`):**
   - Result: **`Test Files 44 passed (44)`**, **`Tests 505 passed (505)`**, Duration `246.27s`, exit code `0`.
3. **Frontend ESLint, Build & Node Tests (`cd f:\NetshareCode\NetshareCode\netshare-frontend`):**
   - `npm run lint`: Exited `0`.
   - `npm run build`: Exited `0` (`1966` modules transformed in `4.89s`; `dist/index.html`, `dist/assets/index-Dt2NHFYq.css`, `dist/assets/index-CeKpMIes.js`).
   - `node --test tests/browserPageInspectView.test.js tests/clientIntegrationView.test.js tests/contentChangeMonitorView.test.js tests/regionalUptimeView.test.js tests/regionAvailabilityView.test.js tests/resultRendering.test.js $clientTests`: **`tests 71, suites 4, pass 71, fail 0, skipped 0`**.
4. **Flutter Node App Sanity Check (`cd f:\NetshareCode\NetshareCode\Netshare\netshare_node_app`):**
   - `flutter analyze --no-pub`: **`No issues found!`** (`72.9s`), exit code `0`.
   - `flutter test --no-pub`: **`+152: All tests passed!`** (`00:30`), exit code `0`.

---

## 6. Live Server & End-to-End Smoke Evidence

Executed against freshly restarted `netshare-backend` (`http://127.0.0.1:8000`) and Vite frontend (`http://localhost:5173`) with 0 online Android nodes in MongoDB:

- `GET http://127.0.0.1:8000/health/ready` -> **`200`** (`status: "ready"`)
- `GET http://localhost:5173/client/intelligence` -> **`200`**
- `POST /api/auth/login` -> **`200`** (temporary verified `platform_client`)
- `GET /api/intelligence/tools` -> **`200`**, `toolCount: 33` (`catATools: 8`, `catBTools: 25`)
- `POST /api/intelligence/projects` (offline, `"Pakistan"`) -> **`201`**
- `GET /api/intelligence/projects/:id` -> **`200`**, `billingSummary.analysisNodeCreditsCharged: 0`
- `GET /api/intelligence/projects/:id/data-layer` -> **`200`**, `evidenceCount: 1`, `productCount: 2`
- `POST /api/intelligence/projects/:id/agent/ask` (`"Which stored Samsung product has the largest discount and what is its price?"`) -> **`200`**, `pendingApproval: false`, `reply.content` cited **`Samsung Galaxy Book Pro`**, **`15.9% off`**, and **`PKR 185000`** with `Zero Node Credits Used`
- `DELETE /api/intelligence/projects/:id` -> **`200`** (followed by full cleanup of temporary DB user, wallet, and documents).

---

## 7. Remaining Limitations

1. **External LLM Keys Unconfigured:** `.env` has no `AI_PROVIDER` / `AI_API_KEY`; external GPT/Gemini live API calls are untested outside mocked `fetch` and local HTTP test servers.
2. **Physical Android Device Offline:** No physical Android device was attached via ADB during verification, so live on-device collection tasks (`DiscoverLinks`, `CollectWebPage`, `RunPageInspection`, `CheckSslCertificate`) were tested using simulated node sockets rather than physical phone hardware.
3. **Live Admin UI Smoke Check:** Admin `/api/admin/intelligence/ai-health` endpoints and `AdminIntelligence.jsx` passed static checks and builds cleanly, but were not exercised with a live admin JWT in this smoke run.
4. **No Token-Level SSE Streaming:** Turn progress streams via Socket.IO (`intelligence:agent_activity`), while complete assistant responses return per turn.
