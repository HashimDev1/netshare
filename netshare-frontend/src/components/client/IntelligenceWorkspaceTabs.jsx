import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  GitCompare,
  History,
  Layers,
  Shield,
  Sparkles,
} from "lucide-react";

const PAGE_SIZE = 10;

export function WorkspacePagination({ page, totalItems, pageSize = PAGE_SIZE, onChange }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 12, flexWrap: "wrap", fontSize: "0.82rem", color: "var(--ns-muted)" }}>
      <span>
        Showing {Math.min(totalItems, (page - 1) * pageSize + 1)}–{Math.min(totalItems, page * pageSize)} of {totalItems}
      </span>
      <div className="ns-ai-pill-row">
        <button type="button" className="ns-ai-btn secondary sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          Previous
        </button>
        <span style={{ padding: "0 6px", color: "#e2e8f0" }}>Page {page} / {totalPages}</span>
        <button type="button" className="ns-ai-btn secondary sm" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}

export function OverviewTab({
  project,
  frontierStats,
  documents,
  exportsList,
  researchState,
  onSaveSchedule,
  busyAction,
  onNavigate,
  onGenerateExport,
}) {
  const [freqInput, setFreqInput] = useState(
    project?.collectionFrequencyMinutes != null ? String(project.collectionFrequencyMinutes) : ""
  );
  const [budgetInput, setBudgetInput] = useState(String(project?.maxCreditBudget ?? 100));
  const spent = Number(project?.spentCredits || 0);
  const budget = Math.max(1, Number(project?.maxCreditBudget || 1));
  const budgetPct = Math.min(100, Math.round((spent / budget) * 100));

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-report-grid">
        <div className="ns-ai-card">
          <h3 style={{ margin: "0 0 8px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={15} color="#06b6d4" /> Project Scope &amp; Investigation State
          </h3>
          <div style={{ display: "grid", gap: 6, fontSize: "0.84rem" }}>
            <div><strong>Objective:</strong> {project.objective}</div>
            <div>
              <strong>Seed URL:</strong>{" "}
              <a href={project.startUrl} target="_blank" rel="noreferrer" style={{ color: "#38bdf8", wordBreak: "break-all" }}>
                {project.startUrl}
              </a>
            </div>
            <div><strong>Target Region:</strong> {project.targetRegion || "Pakistan"} · <strong>Collection Mode:</strong> {project.collectionMode}</div>
            <div><strong>State:</strong> {researchState?.label || project.status} {researchState?.detail ? `— ${researchState.detail}` : ""}</div>
            <div><strong>Robots Policy:</strong> {project.robotsPolicy?.status || "checked on crawl"}</div>
          </div>
          <div className="ns-ai-pill-row" style={{ marginTop: 12 }}>
            <button type="button" className="ns-ai-btn primary sm" onClick={() => onNavigate("assistant")}>
              Open AI Research Chat
            </button>
            <button type="button" className="ns-ai-btn secondary sm" onClick={() => onNavigate("report")}>
              View 12-Section Report
            </button>
            <button type="button" className="ns-ai-btn secondary sm" onClick={() => onGenerateExport("pdf")}>
              <Download size={13} /> Download PDF
            </button>
          </div>
        </div>

        <div className="ns-ai-card">
          <h3 style={{ margin: "0 0 8px", fontSize: "0.98rem" }}>Corpus &amp; Credit Governance</h3>
          <div style={{ display: "grid", gap: 8, fontSize: "0.84rem" }}>
            <div><strong>Documents Collected:</strong> {documents.length} / {project.maxPages || 10} max pages</div>
            <div><strong>Frontier Links:</strong> {frontierStats.total} ({frontierStats.selected} selected, {frontierStats.failed} failed/blocked)</div>
            <div><strong>Generated Exports:</strong> {exportsList.length}</div>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span><strong>Collection Credits:</strong> {spent} / {budget}</span>
                <span>{budgetPct}%</span>
              </div>
              <div className="ns-ai-bar-track">
                <div className="ns-ai-bar-fill" style={{ width: `${budgetPct}%` }} />
              </div>
            </div>
            <div style={{ fontSize: "0.78rem", color: "#6ee7b7" }}>
              Category B AI reasoning, comparisons, and report exports use 0 Android node credits.
            </div>
          </div>
        </div>

        <form
          className="ns-ai-card"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveSchedule({
              collectionFrequencyMinutes: freqInput.trim() === "" ? null : Number(freqInput),
              maxCreditBudget: Number(budgetInput),
            });
          }}
        >
          <h3 style={{ margin: "0 0 8px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
            <Clock size={15} color="#fcd34d" /> Investigation Schedule &amp; Budget Cap
          </h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <div>
              <label style={{ fontSize: "0.76rem", color: "var(--ns-muted)" }}>Repeat Interval (mins, blank=off)</label>
              <input
                type="number"
                min={15}
                max={10080}
                placeholder="15–10080 or blank"
                className="ns-ai-input"
                value={freqInput}
                onChange={(e) => setFreqInput(e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: "0.76rem", color: "var(--ns-muted)" }}>Max Credit Budget</label>
              <input
                type="number"
                min={Math.max(1, spent)}
                max={50000}
                className="ns-ai-input"
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
              />
            </div>
          </div>
          {project.nextScheduledRunAt && (
            <div style={{ fontSize: "0.78rem", color: "#7dd3fc", marginBottom: 8 }}>
              Next scheduled check approval queued after: {new Date(project.nextScheduledRunAt).toLocaleString()}
            </div>
          )}
          <div className="ns-ai-pill-row">
            <button type="submit" className="ns-ai-btn primary sm" disabled={busyAction === "save_schedule"}>
              {busyAction === "save_schedule" ? "Saving..." : "Save Schedule & Budget"}
            </button>
            {project.collectionFrequencyMinutes && (
              <button
                type="button"
                className="ns-ai-btn secondary sm"
                disabled={busyAction === "save_schedule"}
                onClick={() => {
                  setFreqInput("");
                  onSaveSchedule({ collectionFrequencyMinutes: null, maxCreditBudget: Number(budgetInput) });
                }}
              >
                Pause Schedule
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

export function ProgressTab({ project, frontierStats, pendingApprovals, liveActivities, tasks }) {
  const completedTasks = tasks.filter(t => ["completed", "settled"].includes(t.status)).length;
  const failedTasks = tasks.filter(t => t.status === "failed").length;
  const runningTasks = tasks.filter(t => ["pending", "queued", "assigned", "running", "routing"].includes(t.status)).length;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-kpi-grid">
        <div className="ns-ai-kpi">
          <div className="ns-ai-kpi-label">Frontier Collected</div>
          <div className="ns-ai-kpi-val" style={{ color: "#6ee7b7" }}>{frontierStats.collected} / {frontierStats.total}</div>
        </div>
        <div className="ns-ai-kpi">
          <div className="ns-ai-kpi-label">In-Flight Collection</div>
          <div className="ns-ai-kpi-val" style={{ color: "#38bdf8" }}>{frontierStats.queuedOrRunning + runningTasks}</div>
        </div>
        <div className="ns-ai-kpi">
          <div className="ns-ai-kpi-label">Pending Approvals</div>
          <div className="ns-ai-kpi-val" style={{ color: "#fcd34d" }}>{pendingApprovals.length}</div>
        </div>
        <div className="ns-ai-kpi">
          <div className="ns-ai-kpi-label">Settled Tasks / Failed</div>
          <div className="ns-ai-kpi-val">{completedTasks} / {failedTasks}</div>
        </div>
      </div>

      <div className="ns-ai-card">
        <h3 style={{ margin: "0 0 10px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
          <Activity size={15} color="#06b6d4" /> Live Investigation Activity Timeline ({project.status})
        </h3>
        {liveActivities.length === 0 ? (
          <div style={{ fontSize: "0.85rem", color: "var(--ns-muted)" }}>
            No live execution events recorded in this session yet. Ask the AI Assistant or authorize collection to trace progress step by step.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {[...liveActivities].reverse().slice(0, 30).map((act, idx) => (
              <div key={idx} className="ns-ai-source-card" style={{ padding: "8px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: "0.82rem" }}>
                  <strong>{act.label || act.phase}</strong>
                  <span className={`ns-ai-chip ${act.status === "failed" ? "danger" : act.status === "running" ? "cyan" : "emerald"}`}>
                    {act.toolName ? `${act.toolName} · ` : ""}{act.status}
                  </span>
                </div>
                {act.timestamp && (
                  <div style={{ fontSize: "0.74rem", color: "var(--ns-muted)" }}>{new Date(act.timestamp).toLocaleString()}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ServicesTab({ tasks, evidenceLayer }) {
  const [page, setPage] = useState(1);
  const allTasks = Array.isArray(tasks) && tasks.length > 0 ? tasks : (evidenceLayer?.tasks || []);
  const perfList = evidenceLayer?.performanceSummaries || [];
  const a11yList = evidenceLayer?.accessibilityAudits || [];
  const l10nList = evidenceLayer?.localizationAudits || [];
  const paged = allTasks.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {(perfList.length > 0 || a11yList.length > 0 || l10nList.length > 0) && (
        <div className="ns-ai-report-grid">
          {perfList.map((p, i) => (
            <div key={i} className="ns-ai-card">
              <strong style={{ fontSize: "0.9rem" }}>Performance: {p.targetUrl}</strong>
              <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)", marginTop: 4 }}>
                Avg {p.metrics?.averageLatencyMs != null ? `${Math.round(p.metrics.averageLatencyMs)} ms` : "N/A"} · p95 {p.metrics?.p95LatencyMs ?? "N/A"} ms · TTFB {p.metrics?.averageTtfbMs != null ? `${Math.round(p.metrics.averageTtfbMs)} ms` : "N/A"}
              </div>
              <Link to={`/client/tasks/${p.taskId}`} className="ns-ai-chip cyan" style={{ marginTop: 8, textDecoration: "none", display: "inline-flex" }}>
                Open Service Results <ExternalLink size={11} />
              </Link>
            </div>
          ))}
          {a11yList.map((a, i) => (
            <div key={i} className="ns-ai-card">
              <strong style={{ fontSize: "0.9rem" }}>Accessibility (Static HTML): {a.targetUrl}</strong>
              <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)", marginTop: 4 }}>
                {a.summary?.issues?.length ?? 0} issue(s) · Missing alt: {a.summary?.imagesMissingAlt ?? 0} · Unlabeled controls: {a.summary?.unlabeledFormFields ?? 0}
              </div>
              <Link to={`/client/tasks/${a.taskId}`} className="ns-ai-chip cyan" style={{ marginTop: 8, textDecoration: "none", display: "inline-flex" }}>
                Open Service Results <ExternalLink size={11} />
              </Link>
            </div>
          ))}
          {l10nList.map((l, i) => (
            <div key={i} className="ns-ai-card">
              <strong style={{ fontSize: "0.9rem" }}>Localization: {l.targetUrl}</strong>
              <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)", marginTop: 4 }}>
                HTML lang: {l.summary?.htmlLanguages?.[0] || "N/A"} · Header: {l.summary?.contentLanguages?.[0] || "N/A"} · Hreflang: {l.summary?.hreflangCount ?? 0}
              </div>
              <Link to={`/client/tasks/${l.taskId}`} className="ns-ai-chip cyan" style={{ marginTop: 8, textDecoration: "none", display: "inline-flex" }}>
                Open Service Results <ExternalLink size={11} />
              </Link>
            </div>
          ))}
        </div>
      )}

      <div className="ns-ai-card">
        <h3 style={{ margin: "0 0 10px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
          <Layers size={15} color="#06b6d4" /> Distributed Service Tasks ({allTasks.length})
        </h3>
        {allTasks.length === 0 ? (
          <div style={{ fontSize: "0.85rem", color: "var(--ns-muted)" }}>
            No project-linked node service tasks have been dispatched yet.
          </div>
        ) : (
          <>
            <div className="ns-ai-table-box">
              <table className="ns-ai-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Target URL</th>
                    <th>Region</th>
                    <th>Status</th>
                    <th>Credits</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {paged.map((t) => {
                    const tid = t.taskId || t._id;
                    return (
                      <tr key={tid}>
                        <td><code>{t.service || t.serviceType}</code></td>
                        <td style={{ wordBreak: "break-all" }}>{t.targetUrl || "Project task"}</td>
                        <td>{t.region || t.targetRegion || "Any"}</td>
                        <td>
                          <span className={`ns-ai-chip ${["completed", "settled"].includes(t.status) ? "emerald" : t.status === "failed" ? "danger" : "cyan"}`}>
                            {t.status}
                          </span>
                        </td>
                        <td>{t.estimatedCost ?? 0}</td>
                        <td>
                          <Link to={`/client/tasks/${tid}`} className="ns-ai-chip cyan" style={{ textDecoration: "none" }}>
                            Inspect Results
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <WorkspacePagination page={page} totalItems={allTasks.length} onChange={setPage} />
          </>
        )}
      </div>
    </div>
  );
}

export function FindingsTab({ mergedReportAnalysis, latestAssistantMsg, evidenceLayer, onNavigate }) {
  const rep = mergedReportAnalysis || {};
  const ev = latestAssistantMsg?.structuredEvidence || {};
  const facts = Array.isArray(rep.keyFindings) ? rep.keyFindings : [];
  const interpretations = Array.isArray(ev.interpretations) ? ev.interpretations : [];
  const cross = rep.crossServiceSignals || {};

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-card">
        <div className="ns-ai-header-row" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: "1rem" }}>Verified Key Findings &amp; Interpretations</h3>
          <button type="button" className="ns-ai-btn secondary sm" onClick={() => onNavigate("assistant")}>
            Ask Follow-up in AI Chat
          </button>
        </div>
        {facts.length === 0 && interpretations.length === 0 ? (
          <div style={{ fontSize: "0.86rem", color: "var(--ns-muted)" }}>
            Ask the AI Research Agent a question in this workspace to synthesize grounded facts and source citations.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {facts.map((kf, i) => (
              <div key={i} className="ns-ai-source-card">
                <div style={{ fontSize: "0.86rem" }}><strong>[{kf.ref || `S${i + 1}`}]</strong> {kf.finding || kf.statement}</div>
                {kf.citationUrl && (
                  <a href={kf.citationUrl} target="_blank" rel="noreferrer" style={{ fontSize: "0.78rem", color: "#38bdf8" }}>
                    {kf.pageTitle || kf.citationUrl}
                  </a>
                )}
              </div>
            ))}
            {interpretations.length > 0 && (
              <div style={{ paddingTop: 8, borderTop: "1px solid var(--ns-border)" }}>
                <strong style={{ fontSize: "0.86rem" }}>Analyst Interpretations</strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: "0.84rem", color: "#cbd5e1" }}>
                  {interpretations.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="ns-ai-report-grid">
        <div className="ns-ai-card">
          <h4 style={{ margin: "0 0 8px", fontSize: "0.94rem" }}>Stored Product Findings ({(evidenceLayer?.products || []).length})</h4>
          {(evidenceLayer?.products || []).slice(0, 6).map((p, i) => (
            <div key={i} style={{ fontSize: "0.82rem", padding: "6px 0", borderBottom: "1px dashed rgba(255,255,255,0.08)" }}>
              <strong>{p.productName}</strong> — {p.formattedPrice || "N/A"} ({p.stockStatus || "Unknown"})
            </div>
          ))}
          {(evidenceLayer?.products || []).length === 0 && (
            <span style={{ fontSize: "0.82rem", color: "var(--ns-muted)" }}>No structured product records stored for this project yet.</span>
          )}
        </div>
        <div className="ns-ai-card">
          <h4 style={{ margin: "0 0 8px", fontSize: "0.94rem" }}>Cross-Service Telemetry Coverage</h4>
          <div style={{ display: "grid", gap: 4, fontSize: "0.82rem", color: "#cbd5e1" }}>
            <div>Page Inspections: {cross.pageInspections?.length || 0}</div>
            <div>SSL Intelligence: {cross.ssl ? `${cross.ssl.adHocChecks?.length || 0} checks · ${cross.ssl.monitors?.length || 0} monitors` : "Not queried"}</div>
            <div>Uptime Summaries: {(evidenceLayer?.uptimeSummaries || []).length}</div>
            <div>Performance / A11y / L10n: {(evidenceLayer?.performanceSummaries || []).length} / {(evidenceLayer?.accessibilityAudits || []).length} / {(evidenceLayer?.localizationAudits || []).length}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AlertsTab({ alertsData, alertsLoading, alertsError, onRefresh, onMarkRead }) {
  const signals = alertsData?.signals || [];
  const notifications = alertsData?.notifications || [];

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-card">
        <div className="ns-ai-header-row" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: "1rem", display: "flex", alignItems: "center", gap: 8 }}>
            <Bell size={16} color="#fcd34d" /> Active Intelligence &amp; Monitor Alerts ({signals.length})
          </h3>
          <button type="button" className="ns-ai-btn secondary sm" onClick={onRefresh} disabled={alertsLoading}>
            {alertsLoading ? "Refreshing..." : "Refresh Alerts"}
          </button>
        </div>
        {alertsError && (
          <div style={{ padding: 10, borderRadius: 8, background: "rgba(239,68,68,0.14)", color: "#fecaca", fontSize: "0.84rem", marginBottom: 10 }}>
            {alertsError}
          </div>
        )}
        {signals.length === 0 && !alertsLoading ? (
          <div style={{ fontSize: "0.85rem", color: "var(--ns-muted)" }}>
            No active threshold, SSL, downtime, price, or approval alerts right now.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {signals.map((sig) => (
              <div key={sig.id} className="ns-ai-source-card" style={{ borderColor: sig.severity === "danger" ? "rgba(239,68,68,0.45)" : sig.severity === "warning" ? "rgba(245,158,11,0.45)" : "var(--ns-border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: "0.88rem", display: "flex", alignItems: "center", gap: 6 }}>
                    <AlertTriangle size={14} color={sig.severity === "danger" ? "#f87171" : "#fcd34d"} />
                    {sig.title}
                  </strong>
                  {sig.link && (
                    <Link to={sig.link} className="ns-ai-chip cyan" style={{ textDecoration: "none" }}>
                      Inspect
                    </Link>
                  )}
                </div>
                <div style={{ fontSize: "0.82rem", color: "#cbd5e1" }}>{sig.message}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ns-ai-card">
        <div className="ns-ai-header-row" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: "0.96rem" }}>Recent Notification Feed ({notifications.length})</h3>
          <Link to="/client/notifications" className="ns-ai-chip cyan" style={{ textDecoration: "none" }}>
            Full Notification Center
          </Link>
        </div>
        {notifications.length === 0 ? (
          <span style={{ fontSize: "0.84rem", color: "var(--ns-muted)" }}>No client notifications stored yet.</span>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {notifications.slice(0, 12).map((n) => {
              const isRead = n.status ? n.status === "read" : Boolean(n.read);
              return (
              <div key={n._id} className="ns-ai-source-card" style={{ opacity: isRead ? 0.72 : 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: "0.84rem" }}>{n.title}</strong>
                  <div className="ns-ai-pill-row">
                    <span className="ns-ai-chip">{isRead ? "Read" : "Unread"}</span>
                    {!isRead && (
                      <button type="button" className="ns-ai-btn secondary sm" onClick={() => onMarkRead(n._id)}>
                        Mark Read
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: "0.8rem", color: "#cbd5e1" }}>{n.message}</div>
                <div style={{ fontSize: "0.72rem", color: "var(--ns-muted)" }}>{new Date(n.createdAt).toLocaleString()}</div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function HistoryTab({ sessionsList, approvals, onSelectSession }) {
  const [page, setPage] = useState(1);
  const sortedApprovals = useMemo(
    () => [...(approvals || [])].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)),
    [approvals]
  );
  const pagedApprovals = sortedApprovals.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-card">
        <h3 style={{ margin: "0 0 10px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
          <History size={15} color="#06b6d4" /> Investigation Threads ({sessionsList.length})
        </h3>
        {sessionsList.length === 0 ? (
          <span style={{ fontSize: "0.84rem", color: "var(--ns-muted)" }}>No agent sessions recorded yet.</span>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {sessionsList.map((s) => (
              <div key={s._id} className="ns-ai-source-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
                <div>
                  <strong>{s.title || "Research Thread"}</strong>
                  <div style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>
                    {s.messageCount ?? 0} message(s) · Status: {s.runStatus || "idle"} · Updated {new Date(s.updatedAt).toLocaleString()}
                  </div>
                </div>
                <button type="button" className="ns-ai-btn secondary sm" onClick={() => onSelectSession(s._id)}>
                  Open Thread
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ns-ai-card">
        <h3 style={{ margin: "0 0 10px", fontSize: "0.98rem", display: "flex", alignItems: "center", gap: 8 }}>
          <Shield size={15} color="#10b981" /> Authorization &amp; Approval Audit Log ({sortedApprovals.length})
        </h3>
        {sortedApprovals.length === 0 ? (
          <span style={{ fontSize: "0.84rem", color: "var(--ns-muted)" }}>No collection or monitoring approvals requested yet.</span>
        ) : (
          <>
            <div className="ns-ai-table-box">
              <table className="ns-ai-table">
                <thead>
                  <tr>
                    <th>Request</th>
                    <th>Action</th>
                    <th>Credits</th>
                    <th>Status</th>
                    <th>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedApprovals.map((a) => (
                    <tr key={a._id}>
                      <td>{a.title}</td>
                      <td><code>{a.actionType}</code></td>
                      <td>{a.estimatedCredits ?? 0}</td>
                      <td>
                        <span className={`ns-ai-chip ${a.status === "approved" || a.status === "executed" ? "emerald" : a.status === "pending" ? "warn" : "danger"}`}>
                          {a.status}
                        </span>
                      </td>
                      <td>{new Date(a.decidedAt || a.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <WorkspacePagination page={page} totalItems={sortedApprovals.length} onChange={setPage} />
          </>
        )}
      </div>
    </div>
  );
}

export function HistoricalTab({
  projectId,
  otherProjects,
  compareProjectId,
  onChangeCompareProjectId,
  onRunCompare,
  compareBusy,
  compareError,
  docComparison,
  historicalChanges,
}) {
  const internalChanges = historicalChanges?.internalChanges || [];
  const crossDiffs = historicalChanges?.crossProjectDiffs || [];

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="ns-ai-card">
        <div className="ns-ai-header-row" style={{ marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: "1rem", display: "flex", alignItems: "center", gap: 8 }}>
              <GitCompare size={16} color="#06b6d4" /> Historical &amp; Cross-Project Comparison (Zero Node Credits)
            </h3>
            <p style={{ margin: "2px 0 0", fontSize: "0.82rem", color: "var(--ns-muted)" }}>
              Detects SHA-256 content hashes changed over time within this workspace or compared against any baseline project you own.
            </p>
          </div>
          <div className="ns-ai-pill-row">
            <select
              className="ns-ai-select"
              style={{ width: "auto", minWidth: 210, minHeight: 34 }}
              value={compareProjectId}
              onChange={(e) => onChangeCompareProjectId(e.target.value)}
            >
              <option value="">Current Project Runs Only</option>
              {otherProjects
                .filter((p) => String(p._id) !== String(projectId))
                .map((p) => (
                  <option key={p._id} value={p._id}>{p.title} ({p.seedDomain})</option>
                ))}
            </select>
            <button type="button" className="ns-ai-btn primary sm" disabled={compareBusy} onClick={onRunCompare}>
              {compareBusy ? "Comparing..." : "Run Comparison"}
            </button>
          </div>
        </div>
        {compareError && (
          <div style={{ padding: 10, borderRadius: 8, background: "rgba(239,68,68,0.14)", color: "#fecaca", fontSize: "0.84rem" }}>
            {compareError}
          </div>
        )}
      </div>

      <div className="ns-ai-report-grid">
        <div className="ns-ai-card">
          <h4 style={{ margin: "0 0 8px", fontSize: "0.94rem" }}>Internal Re-Collection Deltas ({internalChanges.length})</h4>
          {internalChanges.length === 0 ? (
            <span style={{ fontSize: "0.83rem", color: "var(--ns-muted)" }}>
              No hash deltas observed yet across re-collected URLs in this project.
            </span>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {internalChanges.map((ch, idx) => (
                <div key={idx} className="ns-ai-source-card">
                  <strong style={{ fontSize: "0.82rem", wordBreak: "break-all" }}>{ch.url}</strong>
                  <div style={{ fontSize: "0.76rem", color: "#fcd34d" }}>
                    {ch.previousHash?.slice(0, 10)} → {ch.latestHash?.slice(0, 10)} (Words: {ch.previousWordCount ?? "?"} → {ch.latestWordCount ?? "?"})
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ns-ai-card">
          <h4 style={{ margin: "0 0 8px", fontSize: "0.94rem" }}>Baseline Project Diffs ({crossDiffs.length})</h4>
          {crossDiffs.length === 0 ? (
            <span style={{ fontSize: "0.83rem", color: "var(--ns-muted)" }}>
              Select another owned project above and click Run Comparison to detect cross-project changes.
            </span>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {crossDiffs.map((df, idx) => (
                <div key={idx} className="ns-ai-source-card">
                  <strong style={{ fontSize: "0.82rem", wordBreak: "break-all" }}>{df.url}</strong>
                  <div style={{ fontSize: "0.76rem", color: "#38bdf8" }}>
                    Baseline {df.baselineHash?.slice(0, 10)} → Current {df.currentHash?.slice(0, 10)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {docComparison && (
        <div className="ns-ai-card">
          <h4 style={{ margin: "0 0 8px", fontSize: "0.94rem", display: "flex", alignItems: "center", gap: 8 }}>
            <CheckCircle2 size={14} color="#10b981" /> Cross-Source Agreements &amp; Disagreements
          </h4>
          {(docComparison.disagreements || []).length > 0 && (
            <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: "0.83rem", color: "#fde68a" }}>
              {docComparison.disagreements.map((d, i) => <li key={i}>{d}</li>)}
            </ul>
          )}
          {(docComparison.agreements || []).length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem", color: "#cbd5e1" }}>
              {docComparison.agreements.map((a, i) => <li key={i}>{a}</li>)}
            </ul>
          ) : (
            <span style={{ fontSize: "0.83rem", color: "var(--ns-muted)" }}>No multi-source agreement notes recorded yet.</span>
          )}
        </div>
      )}
    </div>
  );
}
