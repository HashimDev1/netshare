import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { HelpCircle, MoreVertical, Plus, RefreshCw, Search, X } from "lucide-react";

export function ServiceHelpDialog({ open, title, sections = [], onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ps-help-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title || "Service guide"}
      onClick={onClose}
    >
      <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 650, color: "var(--ps-text-primary, #ffffff)" }}>
            {title || "How it works"}
          </h2>
          <button type="button" className="ps-btn-icon" onClick={onClose} aria-label="Close help">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: "grid", gap: 14 }}>
          {sections.map((sec, idx) => (
            <div key={idx} className="ps-help-section">
              <h3>{sec.heading}</h3>
              {sec.body && <p>{sec.body}</p>}
              {Array.isArray(sec.bullets) && sec.bullets.length > 0 && (
                <ul>
                  {sec.bullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" className="ps-btn-dark" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function MonitorPageHeader({
  title,
  subtitle,
  createTo,
  createLabel = "New Monitor",
  canCreate = true,
  onRefresh,
  refreshing = false,
  helpTitle,
  helpSections = [],
  extraActions = null,
}) {
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <>
      <header className="ps-page-header">
        <div>
          <h1 className="ps-page-title">{title}</h1>
          {subtitle && <p className="ps-page-subtitle">{subtitle}</p>}
        </div>

        <div className="ps-header-actions">
          {extraActions}
          {onRefresh && (
            <button
              type="button"
              className="ps-btn-icon"
              onClick={onRefresh}
              disabled={refreshing}
              title="Refresh"
              aria-label="Refresh"
            >
              <RefreshCw size={15} />
            </button>
          )}
          {helpSections.length > 0 && (
            <button
              type="button"
              className="ps-btn-icon"
              onClick={() => setHelpOpen(true)}
              title="How monitoring works"
              aria-label="Open service guide"
            >
              <HelpCircle size={15} />
            </button>
          )}
          {createTo && canCreate && (
            <Link to={createTo} className="ps-btn-white">
              <Plus size={15} />
              <span>{createLabel}</span>
            </Link>
          )}
        </div>
      </header>

      <ServiceHelpDialog
        open={helpOpen}
        title={helpTitle || `${title} Guide`}
        sections={helpSections}
        onClose={() => setHelpOpen(false)}
      />
    </>
  );
}

export function CompactMetricsRow({ metrics = [], loading = false, error = false }) {
  return (
    <section className="ps-compact-metrics" aria-label="Summary metrics">
      {metrics.slice(0, 4).map((m, idx) => (
        <article className="ps-compact-metric" key={m.key || idx}>
          <span className="ps-compact-metric-label">{m.label}</span>
          <strong className={`ps-compact-metric-value ${m.tone || ""}`}>
            {loading ? "—" : error ? "Unavailable" : m.value}
          </strong>
        </article>
      ))}
    </section>
  );
}

export function MonitorToolbar({
  search = "",
  onSearchChange,
  searchPlaceholder = "Search by domain or URL...",
  filters = [],
  sortValue = "",
  onSortChange,
  sortOptions = [],
}) {
  return (
    <div className="ps-compact-toolbar">
      {onSearchChange && (
        <div className="ps-search-input-wrap">
          <Search size={14} style={{ color: "var(--ps-text-muted)", flexShrink: 0 }} />
          <input
            type="search"
            className="ps-search-field"
            placeholder={searchPlaceholder}
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label={searchPlaceholder}
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
              style={{
                background: "none",
                border: "none",
                color: "var(--ps-text-muted)",
                cursor: "pointer",
                padding: 2,
                display: "inline-flex",
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {filters.map((f, idx) => (
        <select
          key={f.ariaLabel || f.label || idx}
          aria-label={f.ariaLabel || f.label}
          className="ps-compact-select"
          value={f.value}
          onChange={(e) => f.onChange(e.target.value)}
        >
          {f.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      ))}

      {sortOptions.length > 0 && onSortChange && (
        <select
          aria-label="Sort monitors"
          className="ps-compact-select"
          value={sortValue}
          onChange={(e) => onSortChange(e.target.value)}
        >
          {sortOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function RowActionMenu({ actions = [] }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!actions.length) return null;

  return (
    <div
      className="ps-row-menu-wrap"
      ref={wrapRef}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="ps-btn-icon"
        style={{ width: 32, height: 32 }}
        aria-label="Row actions"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreVertical size={15} />
      </button>

      {open && (
        <div className="ps-row-menu-popover" role="menu">
          {actions.map((act, idx) => (
            <button
              key={idx}
              type="button"
              role="menuitem"
              disabled={Boolean(act.disabled)}
              className={`ps-row-menu-item ${act.danger ? "danger" : ""}`}
              onClick={() => {
                setOpen(false);
                act.onClick?.();
              }}
            >
              {act.icon}
              <span>{act.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function MonitorEmptyState({
  hasFilters = false,
  onClearFilters,
  emptyTitle = "No monitors yet.",
  emptyDescription = "Create a monitor to start automated checks.",
  createTo,
  createLabel = "New Monitor",
  canCreate = true,
}) {
  return (
    <div className="ps-empty-box">
      <h3>{hasFilters ? "No matching monitors" : emptyTitle}</h3>
      <p>
        {hasFilters
          ? "No monitors match your current search or filter settings."
          : emptyDescription}
      </p>
      {hasFilters && onClearFilters ? (
        <button type="button" className="ps-btn-dark" onClick={onClearFilters}>
          Clear filters
        </button>
      ) : (
        canCreate &&
        createTo && (
          <Link to={createTo} className="ps-btn-white">
            <Plus size={15} />
            <span>{createLabel}</span>
          </Link>
        )
      )}
    </div>
  );
}
