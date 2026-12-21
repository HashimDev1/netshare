# Round 3: file ownership

Two tracks rebuild the client result pages as one-screen "signature views" at the same time.
Each track edits only its own files. Paths are relative to `netshare-frontend/src/`.

## Track A (Claude Code)

- `pages/client/reports/PerformanceReport.jsx`
- `pages/client/reports/PublicFetchReport.jsx`
- `pages/client/reports/AccessibilityReport.jsx`
- `pages/client/reports/LocalizationReport.jsx`
- `pages/client/reports/BrowserInspectReport.jsx`
- `pages/client/PerformanceTaskReport.jsx`
- `pages/client/AccessibilityResultView.jsx`
- `pages/client/reports/evidence/PerformanceEvidence.jsx`, `AccessibilityEvidence.jsx`, `LocalizationEvidence.jsx`
- The CSS files of these components

## Track B (Antigravity)

- `pages/client/UptimeMonitorDetails.jsx`
- `pages/client/ContentChangeMonitorDetails.jsx`
- `pages/client/EcommerceMonitorDetails.jsx`
- `pages/client/SslMonitorDetails.jsx`
- `pages/client/reports/SslCheckReport.jsx`
- `pages/client/reports/evidence/SslEvidence.jsx`
- The CSS files of these components

## Frozen for both tracks

- Everything in `components/client/results/`, including `signature/`
- `components/client/ServiceResultShell.jsx`
- `pages/client/reports/shared/*`
- The backend

If you need a change in a file you do not own, write it in `REQUESTS-track-a.md` or `REQUESTS-track-b.md`
(file, what you need, why, smallest change) and work around it for now.

## Shared signature components

Import from `components/client/results/signature`. Each file documents its props at the top.

| Component | Use |
|---|---|
| `SignatureStage` | One-screen layout: title, visual, verdict, pills |
| `DetailsDrawer`, `DetailsButton`, `useDetailsDrawer` | Everything else, opened with `?details=<section>` |
| `FindingPill` | One finding; opens its drawer section |
| `Seal`, `Gauge`, `Ribbon`, `DaysLeftRing`, `PriceLadder` | Signature visuals |
| `BeforeAfterSlider`, `PhoneFrame`, `BrowserFrame` | Real screenshots or stored text |
| `StatusStrip` | Uptime strip (existing component) |

Minimal page:

```jsx
<>
  <SignatureStage
    eyebrow={["Performance", host, "from Pakistan"]}
    title="How fast is example.com?"
    actions={<>{existingActions}<DetailsButton /></>}
    visual={<PhoneFrame src={screenshotUrl} loading={isLoading} />}
    verdict={{ seal: <Seal value={score} caption="Speed" />, lead: "…", sub: "…" }}
    pills={[{ tone: "bad", label: "…", drawerSection: "images" }]}
  />
  <DetailsDrawer sections={[{ id: "images", title: "Images", content: … }]} />
</>
```

`SignatureStage` renders the page's `h1` and its own 1200px width, so do not put it inside `ServiceResultShell`.
Pass missing values as `null`: the components then show "Not measured" or "Screenshot not captured on this run".
