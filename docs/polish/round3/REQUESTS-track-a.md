# Requests from track A (round 3)

**All six are DONE.** They were applied when both tracks were merged, and track A's workarounds were removed.

| File | What is needed | Why | Smallest change |
|---|---|---|---|
| `components/client/results/signature/signature.css` | **Bug:** drawer sections shrink instead of scrolling | `.ns-sig-drawer-card` has `overflow-x: auto`, so grid rows may shrink. With long content every section was 84px high at 1280x800. Track B's pages are affected too. | Add `grid-auto-rows: max-content;` to `.ns-sig-drawer-body`, then remove the same rule from `reports/signature/SignatureReport.css` |
| `components/client/results/signature/FindingPill.jsx` | Optional `onClick` | The brief asks for "Download CSV" and "JSON" as pills. A pill can only open the drawer, so they are normal buttons above the pills. | Render the button when `onClick` or `drawerSection` is set |
| `components/client/results/signature/BrowserFrame.jsx` | Optional `children` | Page outlines with numbered boxes or pins now repeat the frame's markup | Render `children` instead of `FrameImage` when given |
| `pages/client/browserPageInspectView.js`, `BrowserPageInspectResult.jsx` | Do not judge fields that were never recorded | For runs without `pageInspection`, `buildStructuredInspectionModel` fills in empty texts. The old view then reports "Meta description: Missing" and grades the page lower. The new page does not use that part for such runs. | Leave `seo` out of the fallback model |
| `pages/client/performanceReport.js` | "See the Evidence tab" should be "See Execution details" | The tab is gone. The new page replaces the text when it shows it. | Change the string in `buildVerdict` |
| `layouts/ClientLayout.css` | No shadow while the mobile menu is closed | At 390px the hidden sidebar still casts a dark shadow over the left edge of every page | Move `box-shadow` to `.client-sidebar-container.mobile-open` |
