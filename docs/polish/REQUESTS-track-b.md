# Track B — Frozen Shared File Requests

## 1. Optional multi-series support in `LineChart` (for B3 E-commerce)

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
