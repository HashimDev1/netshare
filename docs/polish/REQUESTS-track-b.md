# Track B — Frozen Shared File Requests

## 1. Optional multi-series support in `LineChart` (for B3 E-commerce) — DONE (round 2)

- **File:** `netshare-frontend/src/components/client/results/LineChart.jsx`
- **What we need:** Support plotting multiple sellers/series on the same shared Y-scale while keeping `null` gaps for missing, out-of-stock, or failed observations.
- **Why:** `EcommerceMonitorDetails.jsx` currently plots the tracked listing's price history with `LineChart` (single `values` array) because `LineChart` does not accept multiple series. Plotting one line per tracked seller on a shared price axis matches the E-commerce mock-up without duplicating SVG chart code inside the monitor page.
- **Smallest API:** Add an optional `series` prop:
  ```js
  // Each item: { id: string, label: string, values: Array<number|null>, color?: string }
  // When provided, compute a shared min/max across all finite points, render one path per series
  // (using existing linePaths gap behavior), and show a compact inline legend below the header.
  // Existing `values` prop remains unchanged for backwards compatibility.
  ```

## 2. Accept Unicode minus (`−`) in `normalizeGrade` (for B4 SSL `A−`) — DONE (round 2)

- **File:** `netshare-frontend/src/pages/client/resultScoring.js`
- **What we need:** Accept typographic minus `−` (`\u2212`) as equivalent to ASCII `-` in `normalizeGrade` (returning normalized `'A-'` or displaying `A−`).
- **Why:** `ScoreBadge` only matches `/^[ABCDF][+-]?$/`. Track B currently passes ASCII `'A-'` from `gradeCertificate()` so `ScoreBadge` renders properly without showing `"Score unavailable"`.
- **Smallest API:** Normalize `grade.replace(/\u2212/g, '-')` before testing `/^[ABCDF][+-]?$/`.

