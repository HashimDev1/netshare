# NetShare GeoIP Database Replacement & Egress Consistency Report

## 1. Root Cause Recap

During physical Android device testing (`OPPO CPH2725`, Android 15) over a Cloudflare HTTPS Quick Tunnel with `TRUST_PROXY` and `TRUSTED_PROXY_IPS` active, the NetShare client and admin dashboards reported **South Africa (`ZA`)** while the device's actual ISP exit (`154.192.0.0/16`, Nayatel) was in **Pakistan (`PK`)**.

Investigation confirmed:
- The backend trusted proxy chain and HTTP egress extraction correctly identified the server-observed public client IP (`154.192.xxx.xxx`).
- The legacy `geoip-lite` (`^2.0.3`) bundled dataset misclassified `154.192.0.0/16` (transferred/managed under historical AFRINIC custodian allocations) as `ZA`.
- Both dashboards previously lacked a unified freshness/provenance boundary for legacy GeoIP records: legacy `geoip_database` records persisted stale `region` / `countryCode` fields until TTL expiration.

---

## 2. Offline MMDB Architecture & Data Source Provenance

`geoip-lite` has been removed from [package.json](../../netshare-backend/package.json) and replaced with the `maxmind` (`^5.1.0`) MMDB reader in [geoIpService.js](../../netshare-backend/services/geoIpService.js).

### Active Dataset Metadata
Recorded in [geoip-country.meta.json](../../netshare-backend/data/geoip-country.meta.json):
- **Provider:** DB-IP Country Lite (`DBIP-Country-Lite`)
- **Database File:** [geoip-country.mmdb](../../netshare-backend/data/geoip-country.mmdb) (`8,412,283` bytes)
- **Release Month / Build Epoch:** `2026-12` (`2026-12-01T02:37:53.000Z`)
- **Version Identifier:** `DBIP-Country-Lite:2026-12-01T02:37:53.000Z`
- **IP Version & Node Count:** IPv6-capable (`ipVersion: 6`), `1,393,730` nodes
- **SHA-256:** `83d74f5ddede7aa8a842e4025318f5428e06db969593a9210b92c80b17c09c1d`
- **License & Attribution Requirement:** Creative Commons Attribution 4.0 (`CC BY 4.0`). Public UI attribution (`IP Geolocation by DB-IP` linking to `https://db-ip.com`) is rendered in [RegionAvailabilityPanel.jsx](../../netshare-frontend/src/components/client/RegionAvailabilityPanel.jsx).

### Active Localization vs. Registered Custodian Precedence
In [geoIpService.js](../../netshare-backend/services/geoIpService.js), `resolveIpLocation(ip)` reads **`record?.country?.iso_code` strictly** and never falls back to `record?.registered_country`, because `registered_country` reflects RIR administrative custodianship (such as AFRINIC `ZA` assignments) rather than active geographic routing. IPv4, native IPv6, and IPv4-mapped IPv6 (`::ffff:`) addresses are normalized before lookup.

### Configurable Path & MaxMind GeoLite2 Support
- [env.js](../../netshare-backend/config/env.js) exposes `config.geoip.mmdbPath` via `GEOIP_MMDB_PATH`.
- [updateGeoIpDb.mjs](../../netshare-backend/scripts/updateGeoIpDb.mjs) (`npm run geoip:update`) supports both monthly DB-IP snapshots (`--source dbip`) and licensed MaxMind GeoLite2 Country MMDB files (`--source maxmind --file /path/to/GeoLite2-Country.mmdb`). Every replacement MMDB buffer is opened, sanity-checked across public IPv4, IPv4-mapped IPv6, and IPv6 addresses, hashed with SHA-256, and swapped atomically via temporary file rename.

### Failure Behavior (Offline Fail-Closed)
- If the MMDB file is missing, unreadable, or corrupt on startup/reload, `loadGeoIpDatabase()` catches the error, clears the reader, and sets `available: false` in `getGeoIpMetadata()` without crashing the backend.
- Any public lookup while unavailable returns `countryCode: 'UNKNOWN'`, `countryName: 'Unknown'`, `confidence: 'none'`, and `detectionMethod: 'geoip_unavailable'`.

---

## 3. Egress Verification Separation, Version Invalidation & Dashboard Alignment

### 1. Separating Public IP Observation from Country Confidence
- In [geoIpService.js](../../netshare-backend/services/geoIpService.js) (`resolveEgressFromRequest`) and [nodeController.js](../../netshare-backend/controllers/nodeController.js) (`getEgressEcho`, `verifyNodeEgress`):
  - **Public IP observed** (`!isPrivate`): sets `verified: true` (`ipVerified: true`), `egressVerified: true`, `method: 'backend_http_egress'`, and masks `egressIp`.
  - **GeoIP resolved** (`countryResolved: true`): sets `countryCode`, `countryName`, `geoConfidence: 'high'`, `geoDetectionMethod: 'geoip_mmdb'`, `geoProvider`, `geoDatabaseVersion`, and `egressExpiresAt`.
  - **GeoIP unavailable or unmapped** (`countryResolved: false`): persists `egressVerified: true` for IP observation, while setting `countryCode: 'UNKNOWN'`, `countryName: 'Unknown'`, `region: 'UNKNOWN'`, `geoConfidence: 'none'`, `egressExpiresAt: null`, and refusing availability/allocation via `isCountryVerificationFresh()` and `isAllocationEligible()`.

### 2. Automatic Stale & Legacy Database Invalidation
- [NodeDevice.js](../../netshare-backend/models/NodeDevice.js) now records `geoProvider` and `geoDatabaseVersion`.
- `isCountryVerificationFresh()` in [geoIpService.js](../../netshare-backend/services/geoIpService.js) rejects:
  - Legacy `geoip-lite` records (`geoDetectionMethod === 'geoip_database'` or `geoProvider === 'geoip-lite'`).
  - Any non-high confidence record (`geoConfidence && geoConfidence !== 'high'`).
  - Any node verified against an older MMDB snapshot (`node.geoDatabaseVersion !== activeVersion`).
- [socketService.js](../../netshare-backend/services/socketService.js) selects `geoConfidence geoDetectionMethod geoProvider geoDatabaseVersion` during `heartbeat` checks, clears stale `egressCountryCode`/`region` fields immediately when invalidated, and emits `node:egress_reverify_required` (`reason: 'geoip_database_updated'`) so active nodes re-verify against the updated MMDB.
- [taskAllocationService.js](../../netshare-backend/services/taskAllocationService.js) and [regionAvailabilityService.js](../../netshare-backend/services/regionAvailabilityService.js) exclude legacy `geoip_database`, stale MMDB versions, and `UNKNOWN` nodes from both regional availability and task assignment.
- [adminController.js](../../netshare-backend/controllers/adminController.js) & [adminRoutes.js](../../netshare-backend/routes/adminRoutes.js) add `POST /api/admin/nodes/geoip-reload` (admin-only) to reload the offline MMDB and bulk-invalidate stale persisted `NodeDevice` leases while signaling connected nodes to re-verify.

### 3. Admin & Client Dashboard Consistency
- `GET /api/admin/nodes` and `GET /api/admin/users/:id` in [adminController.js](../../netshare-backend/controllers/adminController.js) return `egressFresh`, `effectiveCountryCode`, and `effectiveCountryName` computed via `isCountryVerificationFresh()`, alongside `geoipMetadata`.
- [nodeCountry.js](../../netshare-frontend/src/utils/nodeCountry.js), [AdminDashboard.jsx](../../netshare-frontend/src/pages/admin/AdminDashboard.jsx), [AdminDataPage.jsx](../../netshare-frontend/src/pages/admin/AdminDataPage.jsx), and [ManageUsers.jsx](../../netshare-frontend/src/pages/admin/ManageUsers.jsx) display `formatVerifiedNodeRegion(node)` (`effectiveCountryName` when fresh, or `Unverified / Unknown` otherwise) rather than stale `node.region` values.

---

## 4. Verification Results

All automated checks were executed after the final code and test edits:

### Backend (`netshare-backend`)
- Command: `npm test` (`vitest run`)
- Result: **31 test files passed, 442 tests passed, 0 failed** (including [geoIpDetection.test.js](../../netshare-backend/tests/geoIpDetection.test.js), [egressVerificationSecurity.test.js](../../netshare-backend/tests/egressVerificationSecurity.test.js), and [regionAvailabilityService.test.js](../../netshare-backend/tests/regionAvailabilityService.test.js)).
- Covered scenarios:
  - `154.192.0.1`, `154.192.128.1`, and `111.119.187.1` resolve to `PK` (`Pakistan`) with `geoDetectionMethod: 'geoip_mmdb'` and never `ZA`.
  - Active `country.iso_code` precedence over custodian `registered_country.iso_code` (`registered_country`-only records fail closed to `UNKNOWN`).
  - IPv4, IPv4-mapped IPv6 (`::ffff:`), and native IPv6 lookups; private/loopback rejection (`127.0.0.1`, `10.x`, `172.16.x`, `192.168.x`, `::1`, `::ffff:127.0.0.1`).
  - Untrusted/malformed `X-Forwarded-For` header rejection vs. trusted proxy extraction.
  - Unavailable and unmapped MMDB failure modes preserving `ipVerified: true` while persisting `countryCode: 'UNKNOWN'`, `geoConfidence: 'none'`, and excluding `UNKNOWN` from availability and task allocation.
  - Automatic invalidation of legacy `geoip_database` / `geoip-lite` records and older MMDB versions via freshness checks, Admin `/api/admin/nodes`, Client `/api/nodes/availability`, and `POST /api/admin/nodes/geoip-reload`.

### Frontend (`netshare-frontend`)
- `npm test` (`node --test`): **46 passed, 0 failed** (including [regionAvailabilityView.test.js](../../netshare-frontend/tests/regionAvailabilityView.test.js)).
- `npx eslint src/utils/nodeCountry.js src/pages/admin/AdminDashboard.jsx src/pages/admin/AdminDataPage.jsx src/pages/admin/ManageUsers.jsx src/components/client/RegionAvailabilityPanel.jsx tests/regionAvailabilityView.test.js`: **exited 0**.
- `npm run build` (`vite build`): **exited 0** (`1940` modules transformed cleanly).

### Physical Device Verification (`OPPO CPH2725`, Android 15)
- Verified live on physical device `10b0eae2` (`CPH2725`) with `adb reverse --remove-all` over a temporary Cloudflare HTTPS Quick Tunnel (`cloudflared` -> local backend running with `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS=127.0.0.1,::1`, no `.env` modifications):
  - Debug APK built with `--dart-define=NETSHARE_ENV=production --dart-define=NETSHARE_API_URL=https://gray-trends-strength-involve.trycloudflare.com/api` launched and authenticated cleanly.
  - After tapping **Start Participation**, backend logs recorded `PUT /api/nodes/start` (`200`), `GET /api/nodes/egress-echo` (`200`), and `POST /api/nodes/verify-egress` (`200`).
  - Live Android dashboard displayed `NODE STATUS: Active` and `oppo • Pakistan (PK)`.
  - Persisted `NodeDevice` (`_id: 6acbcccddd8d779d08c2b158`, `deviceName: "oppo"`) recorded `egressIp: "154.192.***.***"`, `egressVerified: true`, `egressCountryCode: "PK"`, `egressCountryName: "Pakistan"`, `egressDetectionMethod: "backend_http_egress"`, `geoConfidence: "high"`, `geoDetectionMethod: "geoip_mmdb"`, `geoProvider: "DB-IP Country Lite"`, and `geoDatabaseVersion: "DBIP-Country-Lite:2026-12-01T02:37:53.000Z"`.
  - `GET /api/nodes/availability` returned `totalOnlineNodes: 1`, `totalEligibleNodes: 1`, `countriesWithAvailableNodes: 1`, and `PK` (`Pakistan`, `available: true`, `availableSlots: 10`).
  - `GET /api/admin/nodes` returned matching `effectiveCountryCode: "PK"`, `effectiveCountryName: "Pakistan"`, `egressFresh: true`, and `geoipMetadata.versionId: "DBIP-Country-Lite:2026-12-01T02:37:53.000Z"`.
  - Stopping participation via **Stop Participation** transitioned the device cleanly back to `NODE STATUS: Standby` / `Exit: Unverified`, after which the temporary Quick Tunnel and port `8001` test backend were terminated.
