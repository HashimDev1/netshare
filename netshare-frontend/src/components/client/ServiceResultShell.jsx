import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

/**
 * Unified 4-tab layout shell for all NetShare service result pages:
 * - Consistent header with target title, service title, status, last execution & region
 * - 3-4 primary metrics strip
 * - Clean tab bar: Overview | Detailed Results | History | Sources & Evidence
 */
export default function ServiceResultShell({
  backTo,
  backLabel = "Back",
  targetTitle,
  targetUrl,
  serviceTitle,
  statusLabel,
  statusTone = "neutral", // good | warn | bad | neutral
  scheduleNotice = null,
  lastExecutedAt,
  lastExecutedLabel = "Last executed",
  region,
  regionLabel = "Verified region",
  headerActions = null,
  metrics = [],
  actionsBar = null,
  activeTab = "overview",
  onTabChange,
  tabs = [
    { id: "overview", label: "Overview" },
    { id: "details", label: "Detailed Results" },
    { id: "history", label: "History" },
    { id: "evidence", label: "Sources & Evidence" },
  ],
  children,
}) {
  const toneColors = {
    good: { bg: "rgba(16, 185, 129, 0.12)", border: "rgba(16, 185, 129, 0.3)", color: "#6ee7b7" },
    warn: { bg: "rgba(245, 158, 11, 0.12)", border: "rgba(245, 158, 11, 0.3)", color: "#fcd34d" },
    bad: { bg: "rgba(239, 68, 68, 0.12)", border: "rgba(239, 68, 68, 0.3)", color: "#fca5a5" },
    neutral: { bg: "rgba(255, 255, 255, 0.05)", border: "rgba(255, 255, 255, 0.12)", color: "#cbd5e1" },
  };
  const pill = toneColors[statusTone] || toneColors.neutral;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* Clean Header */}
      <div
        style={{
          background: "var(--ps-surface-card, rgba(255,255,255,0.02))",
          border: "1px solid var(--ps-border-subtle, rgba(255,255,255,0.08))",
          borderRadius: 12,
          padding: "16px 20px",
          display: "grid",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              {backTo && (
                <Link
                  to={backTo}
                  className="ps-btn-dark"
                  style={{ fontSize: 12, padding: "4px 10px", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 5 }}
                >
                  <ArrowLeft size={13} /> {backLabel}
                </Link>
              )}
              <span style={{ fontSize: 12, color: "var(--ps-text-secondary, #94a3b8)", fontWeight: 550 }}>
                {serviceTitle}
              </span>
              {statusLabel && (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    padding: "2px 9px",
                    borderRadius: 6,
                    background: pill.bg,
                    border: `1px solid ${pill.border}`,
                    color: pill.color,
                  }}
                >
                  {statusLabel}
                </span>
              )}
            </div>

            <h1 style={{ margin: 0, fontSize: "1.22rem", fontWeight: 650, color: "var(--ps-text-primary, #f8fafc)", wordBreak: "break-word" }}>
              {targetTitle}
            </h1>
            {targetUrl && targetUrl !== targetTitle && (
              <div style={{ fontSize: 12.5, color: "var(--ps-text-secondary, #94a3b8)", marginTop: 3, wordBreak: "break-all" }}>
                {targetUrl}
              </div>
            )}
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12, color: "var(--ps-text-muted, #94a3b8)", marginTop: 6 }}>
              {lastExecutedAt && <span>{lastExecutedLabel}: {lastExecutedAt}</span>}
              {region && <span>{regionLabel}: {region}</span>}
            </div>
          </div>

          {headerActions && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {headerActions}
            </div>
          )}
        </div>

        {scheduleNotice && (
          <div
            role="note"
            style={{
              padding: "9px 12px",
              borderRadius: 8,
              background: "rgba(245, 158, 11, 0.1)",
              border: "1px solid rgba(245, 158, 11, 0.28)",
              color: "#fde68a",
              fontSize: 12.5,
            }}
          >
            {scheduleNotice}
          </div>
        )}
      </div>

      {/* 3-4 Primary Metrics Strip */}
      {metrics.length > 0 && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: 12,
          }}
        >
          {metrics.slice(0, 4).map((m, idx) => (
            <div
              key={idx}
              style={{
                background: "var(--ps-surface-card, rgba(255,255,255,0.02))",
                border: "1px solid var(--ps-border-subtle, rgba(255,255,255,0.08))",
                borderRadius: 10,
                padding: "12px 14px",
              }}
            >
              <div style={{ fontSize: 11.5, color: "var(--ps-text-muted, #94a3b8)", fontWeight: 550 }}>
                {m.label}
              </div>
              <div
                style={{
                  fontSize: "1.15rem",
                  fontWeight: 650,
                  marginTop: 4,
                  color:
                    m.tone === "good"
                      ? "#6ee7b7"
                      : m.tone === "warn"
                        ? "#fcd34d"
                        : m.tone === "bad"
                          ? "#fca5a5"
                          : "var(--ps-text-primary, #f8fafc)",
                }}
              >
                {m.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Save / Export / Ask AI Bar */}
      {actionsBar}

      {/* Clean Tab Navigation */}
      <div
        role="tablist"
        aria-label={`${serviceTitle} views`}
        style={{
          display: "flex",
          gap: 4,
          borderBottom: "1px solid var(--ps-border-subtle, rgba(255,255,255,0.08))",
          overflowX: "auto",
        }}
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onTabChange?.(tab.id)}
              style={{
                background: "transparent",
                border: "none",
                borderBottom: active ? "2px solid #10b981" : "2px solid transparent",
                color: active ? "var(--ps-text-primary, #f8fafc)" : "var(--ps-text-secondary, #94a3b8)",
                fontWeight: active ? 650 : 500,
                fontSize: 13.5,
                padding: "10px 14px",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div>{children}</div>
    </div>
  );
}
