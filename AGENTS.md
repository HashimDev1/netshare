# NetShare Repository Engineering & UI Standards

## UI & Theme Consistency Rule (Mandatory)

All UI work across `netshare-frontend` must strictly follow the existing NetShare application design system:

1. **Reuse Existing Design Tokens & Components**
   - Always use existing client theme CSS variables defined in `src/layouts/ClientLayout.css` and `src/styles/clientShared.css` (`--ps-canvas`, `--ps-sidebar-bg`, `--ps-card-bg`, `--ps-card-bg-elevated`, `--ps-surface-card`, `--ps-surface-card-hover`, `--ps-border-subtle`, `--ps-card-border`, `--ps-text-primary`, `--ps-text-secondary`, `--ps-text-muted`, `--ps-emerald`, `--ps-cyan`, `--ps-amber`, `--ps-accent-rose`).
   - Reuse shared components and classes (`.ps-card`, `.ps-page-header`, `.ps-btn-dark`, `.ps-btn-white`, `.ps-btn-danger`, `.ps-input`, `.ps-select`, `ClientLayout`, `ServiceResultShell`, `ServiceAiInsightCard`, `ServiceResultActionsBar`).

2. **No Independent Page Themes or Floating Frame Hacks**
   - Never introduce separate/hardcoded page color palettes, competing dark/slate surface colors, decorative gradients/glows, or unnecessary nested card wrappers.
   - Full-viewport workspaces (such as the Universal AI Agent `/client/agent`) must use `<ClientLayout fullBleed ...>` so parent layout padding/overflow does not wrap the page in floating borders, outer margins, rounded boxes, or double scrollbars.
   - Maintain a single flush collapsible sidebar separated by a subtle vertical border (`1px solid var(--ps-border-subtle)`), responsive grid breakpoints, and clean Markdown rendering.
