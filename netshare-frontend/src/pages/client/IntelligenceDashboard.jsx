import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Layers,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  approveIntelligenceRequest,
  createIntelligenceProject,
  deleteIntelligenceProject,
  downloadIntelligenceExport,
  getIntelligenceDashboard,
  rejectIntelligenceRequest,
} from "../../api/intelligenceApi";
import { useSocket } from "../../context/socketState";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { formatRegionOptionLabel, pickLiveTargetRegion } from "../../utils/regionOptions";
import {
  extractIntelligenceApiError,
  formatApprovalCountdown,
  getAiCapabilityDisclosure,
  validateResearchProjectForm,
} from "./intelligenceView";
import ClientLayout from "../../layouts/ClientLayout";
import "./TaskDetails.css";
import "./IntelligenceWorkspace.css";

const QUICK_TEMPLATES = [
  {
    label: "Compare E-commerce Prices",
    title: "Market Price & Availability Benchmark",
    objective: "Collect target product pages, extract exact prices and availability, highlight any conflicting listings across pages, and build a cited comparison report.",
    collectionMode: "controlled",
    maxPages: 5,
    crawlDepth: 1,
  },
  {
    label: "Policy / PDF Compliance Audit",
    title: "Document & Policy Compliance Audit",
    objective: "Inspect target website and downloadable PDF/policy documents, summarize obligations and limitations with citations, and export a PDF report.",
    collectionMode: "controlled",
    maxPages: 4,
    crawlDepth: 1,
  },
  {
    label: "Deep Topic Research (Bounded)",
    title: "Multi-Page Topic Research",
    objective: "Discover and collect relevant subpages automatically within budget, compare key findings and metrics, and deliver an executive brief.",
    collectionMode: "automatic",
    maxPages: 6,
    crawlDepth: 2,
  },
];

export default function IntelligenceDashboard({ initialCreateOpen = false }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialStartUrl = searchParams.get("startUrl") || "";
  const { socket } = useSocket() || {};
  const { regions: liveRegions, loading: regionsLoading } = useRegionAvailability();
  const createCardRef = useRef(null);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [actionBusyId, setActionBusyId] = useState("");

  const [form, setForm] = useState({
    title: "",
    objective: "",
    startUrl: initialStartUrl,
    targetRegion: "",
    collectionMode: "controlled",
    crawlDepth: 1,
    maxPages: 5,
    maxPageBytes: 1048576,
    maxCreditBudget: 80,
    allowedDomainsText: "",
    excludedPatternsText: "",
    collectionFrequencyMinutes: "",
    autoApproveEnabled: false,
    autoApproveLimitCredits: 15,
  });

  const loadDashboard = useCallback(async () => {
    try {
      const res = await getIntelligenceDashboard();
      setData(res);
      setError("");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load NetShare Intelligence."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await getIntelligenceDashboard();
        if (!active) return;
        setData(res);
        setError("");
      } catch (err) {
        if (active) setError(extractIntelligenceApiError(err, "Failed to load NetShare Intelligence."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const effectiveTargetRegion = useMemo(
    () => form.targetRegion || pickLiveTargetRegion(liveRegions, "") || (liveRegions?.[0]?.countryName || "Pakistan"),
    [form.targetRegion, liveRegions]
  );

  const selectedRegionOnline = useMemo(() => {
    const match = (liveRegions || []).find(
      (c) => String(c.countryName || c.region || "").toLowerCase() === String(effectiveTargetRegion || "").toLowerCase()
    );
    return match ? Boolean(match.available) : false;
  }, [liveRegions, effectiveTargetRegion]);

  useEffect(() => {
    if (!socket) return undefined;
    const onRefresh = () => loadDashboard();
    socket.on("intelligence:updated", onRefresh);
    socket.on("intelligence:agent_resumed", onRefresh);
    return () => {
      socket.off("intelligence:updated", onRefresh);
      socket.off("intelligence:agent_resumed", onRefresh);
    };
  }, [socket, loadDashboard]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (initialCreateOpen && createCardRef.current) {
      createCardRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [initialCreateOpen]);

  const aiDisclosure = useMemo(() => getAiCapabilityDisclosure(data?.aiHealth), [data?.aiHealth]);

  const filteredProjects = useMemo(() => {
    const list = data?.recentProjects || [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.title?.toLowerCase().includes(q) ||
        p.objective?.toLowerCase().includes(q) ||
        p.startUrl?.toLowerCase().includes(q) ||
        p.seedDomain?.toLowerCase().includes(q)
    );
  }, [data?.recentProjects, searchTerm]);

  const applyTemplate = (tpl) => {
    setForm((prev) => ({
      ...prev,
      title: prev.title || tpl.title,
      objective: tpl.objective,
      collectionMode: tpl.collectionMode,
      maxPages: tpl.maxPages,
      crawlDepth: tpl.crawlDepth,
    }));
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    const resolvedTitle = form.title.trim() || (form.objective.trim().slice(0, 64) || "AI Research Project");
    const payload = {
      title: resolvedTitle,
      objective: form.objective.trim(),
      startUrl: form.startUrl.trim(),
      targetRegion: effectiveTargetRegion,
      collectionMode: form.collectionMode,
      crawlDepth: Number(form.crawlDepth),
      maxPages: Number(form.maxPages),
      maxPageBytes: Number(form.maxPageBytes),
      maxCreditBudget: Number(form.maxCreditBudget),
      allowedDomains: form.allowedDomainsText.split(",").map((s) => s.trim()).filter(Boolean),
      excludedPatterns: form.excludedPatternsText.split(",").map((s) => s.trim()).filter(Boolean),
      collectionFrequencyMinutes: form.collectionFrequencyMinutes ? Number(form.collectionFrequencyMinutes) : null,
      autoApproveEnabled: form.autoApproveEnabled,
      autoApproveLimitCredits: Number(form.autoApproveLimitCredits || 0),
    };

    const validationError = validateResearchProjectForm(payload);
    if (validationError) {
      setError(validationError);
      return;
    }

    setCreating(true);
    setError("");
    try {
      const res = await createIntelligenceProject(payload);
      navigate(`/client/intelligence/projects/${res.project._id}`);
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to launch AI research project."));
    } finally {
      setCreating(false);
    }
  };

  const handlePendingDecision = async (approvalId, action) => {
    setActionBusyId(approvalId);
    setError("");
    try {
      if (action === "approve") await approveIntelligenceRequest(approvalId);
      else await rejectIntelligenceRequest(approvalId, "Rejected from Intelligence home");
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Approval action failed."));
    } finally {
      setActionBusyId("");
    }
  };

  const handleArchiveProject = async (id, title) => {
    if (!window.confirm(`Archive research project "${title}"? Financial ledger records remain preserved.`)) return;
    try {
      await deleteIntelligenceProject(id);
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to archive project."));
    }
  };

  const summary = data?.summary || {};
  const pendingApprovals = data?.pendingApprovals || [];
  const recentExports = data?.recentExports || [];

  return (
    <ClientLayout pageTitle="NetShare Intelligence" pageSubtitle="AI-powered distributed web research workspace">
    <div className="ns-ai-page">
      <div className="ns-hub-shell">
        {/* Clean Minimal Hub Header */}
        <div className="ns-ai-header-row">
          <div>
            <h1 className="ns-ai-title" style={{ fontSize: "1.28rem" }}>
              <Sparkles size={20} color="#10b981" />
              NetShare Intelligence
            </h1>
            <p className="ns-ai-sub" style={{ fontSize: "0.84rem" }}>
              AI-orchestrated web research &amp; regional collection across verified Android nodes.
            </p>
          </div>
          <div className="ns-ai-pill-row">
            <span className={`ns-ai-chip ${data?.aiHealth?.externalConfigured ? "emerald" : "warn"}`} title={aiDisclosure.detail || aiDisclosure.label}>
              <Cpu size={13} />
              {data?.aiHealth?.externalConfigured
                ? `${data.aiHealth.provider} · ${data.aiHealth.model}`
                : "Local Deterministic Engine"}
            </span>
            {data?.aiHealth?.stats?.totalTokens > 0 && (
              <span className="ns-ai-chip">
                {data.aiHealth.stats.totalTokens.toLocaleString()} tok (~${data.aiHealth.stats.estimatedCostUsd})
              </span>
            )}
          </div>
        </div>

        {!data?.aiHealth?.externalConfigured && data?.aiHealth && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.8rem", color: "#fcd34d", padding: "8px 12px", borderRadius: 10, background: "rgba(245, 158, 11, 0.08)", border: "1px solid rgba(245, 158, 11, 0.22)" }}>
            <Bot size={15} />
            <span>External cloud LLM disabled — local deterministic synthesis is active over stored client evidence.</span>
          </div>
        )}

        {error && (
          <div className="ns-ai-card" style={{ borderColor: "rgba(239, 68, 68, 0.45)", background: "rgba(127, 29, 29, 0.25)", padding: "10px 14px" }}>
            <span style={{ color: "#fecaca", fontSize: "0.88rem" }}>{error}</span>
          </div>
        )}

        {/* Unified Minimal KPI Strip */}
        <div className="ns-hub-metrics">
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Projects</span>
            <span className="ns-hub-metric-val">{summary.totalProjects ?? 0}</span>
          </div>
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Collected Docs</span>
            <span className="ns-hub-metric-val" style={{ color: "#6ee7b7" }}>{summary.pagesCollected ?? 0}</span>
          </div>
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Discovered Links</span>
            <span className="ns-hub-metric-val">{summary.discoveredLinks ?? 0}</span>
          </div>
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Exports</span>
            <span className="ns-hub-metric-val" style={{ color: "#67e8f9" }}>{summary.reportsGenerated ?? 0}</span>
          </div>
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Node Credits</span>
            <span className="ns-hub-metric-val">{summary.creditsSpent ?? 0}</span>
          </div>
          <div className="ns-hub-metric">
            <span className="ns-hub-metric-label">Unread Alerts</span>
            <span className="ns-hub-metric-val" style={{ color: (summary.unreadAlertsCount ?? 0) > 0 ? "#fcd34d" : "#94a3b8" }}>
              <Link to="/client/notifications" style={{ color: "inherit", textDecoration: "none" }}>
                {summary.unreadAlertsCount ?? 0}
              </Link>
            </span>
          </div>
        </div>

        {/* Urgent Pending Approvals */}
        {pendingApprovals.length > 0 && (
          <div className="ns-ai-approval-banner">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Clock size={18} color="#fcd34d" />
              <div>
                <strong style={{ color: "#fef3c7", fontSize: "0.9rem" }}>{pendingApprovals.length} Approval Waiting (3-Min Gate)</strong>
                <div style={{ fontSize: "0.82rem", color: "#fde68a" }}>
                  {pendingApprovals[0].title} · {pendingApprovals[0].estimatedCredits} cr ({formatApprovalCountdown(pendingApprovals[0].expiresAt, nowMs)})
                </div>
              </div>
            </div>
            <div className="ns-ai-pill-row">
              <button type="button" className="ns-ai-btn primary sm" disabled={actionBusyId === pendingApprovals[0]._id} onClick={() => handlePendingDecision(pendingApprovals[0]._id, "approve")}>Approve</button>
              <button type="button" className="ns-ai-btn danger sm" disabled={actionBusyId === pendingApprovals[0]._id} onClick={() => handlePendingDecision(pendingApprovals[0]._id, "reject")}>Reject</button>
              <button type="button" className="ns-ai-btn secondary sm" onClick={() => navigate(`/client/intelligence/projects/${pendingApprovals[0].projectId}`)}>Open Workspace</button>
            </div>
          </div>
        )}

        {/* Perplexity / Claude Prompt-First Hero Launcher */}
        <form ref={createCardRef} onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="ns-hub-launcher" style={initialCreateOpen ? { borderColor: "rgba(16, 185, 129, 0.5)" } : undefined}>
            <textarea
              className="ns-hub-prompt-input"
              rows={2}
              required
              placeholder="What would you like to investigate? Describe your research goal (e.g. Compare prices, extract policies, verify SSL & changes)..."
              value={form.objective}
              onChange={(e) => setForm((p) => ({ ...p, objective: e.target.value }))}
            />

            <div className="ns-hub-toolbar">
              <div className="ns-hub-toolbar-inputs">
                <input
                  type="url"
                  required
                  className="ns-hub-pill-input"
                  placeholder="https://example.com/"
                  value={form.startUrl}
                  onChange={(e) => setForm((p) => ({ ...p, startUrl: e.target.value }))}
                />
                <select
                  className="ns-hub-pill-select"
                  value={effectiveTargetRegion}
                  onChange={(e) => setForm((p) => ({ ...p, targetRegion: e.target.value }))}
                  disabled={regionsLoading}
                  title={!regionsLoading && !selectedRegionOnline ? "No online nodes right now — Category B works offline" : "Target node egress region"}
                >
                  <option value="">{regionsLoading ? "Checking nodes..." : "Select region"}</option>
                  {(liveRegions || []).length > 0 ? (
                    (liveRegions || []).map((c) => (
                      <option key={c.countryCode || c.countryName} value={c.countryName || c.region}>
                        {formatRegionOptionLabel(c)}
                      </option>
                    ))
                  ) : (
                    <option value="Pakistan">Pakistan (Offline analysis)</option>
                  )}
                </select>
                <select
                  className="ns-hub-pill-select"
                  value={form.collectionMode}
                  onChange={(e) => setForm((p) => ({ ...p, collectionMode: e.target.value }))}
                >
                  <option value="controlled">Controlled Approval</option>
                  <option value="automatic">Auto Crawl</option>
                </select>
                <button
                  type="button"
                  className="ns-hub-template-btn"
                  style={{ height: 36, display: "inline-flex", alignItems: "center", gap: 6 }}
                  onClick={() => setShowAdvanced((v) => !v)}
                >
                  <SlidersHorizontal size={13} />
                  <span>Options</span>
                  {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              </div>

              <button type="submit" className="ns-ai-btn primary" style={{ borderRadius: 999, padding: "8px 18px" }} disabled={creating}>
                <Plus size={15} />
                {creating ? "Starting..." : "Start Research"}
              </button>
            </div>

            {!regionsLoading && !selectedRegionOnline && (
              <div style={{ fontSize: "0.75rem", color: "#eab308", paddingLeft: 2 }}>
                No Android nodes online in this region right now — analysis of stored data works immediately; new collection waits for a connected node.
              </div>
            )}

            {showAdvanced && (
              <div className="ns-ai-advanced-grid">
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Project Title (optional)</label>
                <input
                  className="ns-ai-input"
                  placeholder="Auto-derived from objective"
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Crawl Depth (0–3)</label>
                <input
                  type="number"
                  min={0}
                  max={3}
                  className="ns-ai-input"
                  value={form.crawlDepth}
                  onChange={(e) => setForm((p) => ({ ...p, crawlDepth: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Max Pages (1–100)</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  className="ns-ai-input"
                  value={form.maxPages}
                  onChange={(e) => setForm((p) => ({ ...p, maxPages: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Credit Budget Cap</label>
                <input
                  type="number"
                  min={1}
                  max={100000}
                  className="ns-ai-input"
                  value={form.maxCreditBudget}
                  onChange={(e) => setForm((p) => ({ ...p, maxCreditBudget: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Allowed Domains (comma)</label>
                <input
                  className="ns-ai-input"
                  placeholder="e.g. docs.example.com"
                  value={form.allowedDomainsText}
                  onChange={(e) => setForm((p) => ({ ...p, allowedDomainsText: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Excluded URL Patterns (comma)</label>
                <input
                  className="ns-ai-input"
                  placeholder="e.g. /login, /cart, .pdf"
                  value={form.excludedPatternsText}
                  onChange={(e) => setForm((p) => ({ ...p, excludedPatternsText: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ fontSize: "0.78rem", color: "var(--ns-muted)" }}>Recurring Schedule (mins)</label>
                <input
                  type="number"
                  min={15}
                  max={10080}
                  placeholder="Optional (min 15)"
                  className="ns-ai-input"
                  value={form.collectionFrequencyMinutes}
                  onChange={(e) => setForm((p) => ({ ...p, collectionFrequencyMinutes: e.target.value }))}
                />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, alignSelf: "end", minHeight: 42 }}>
                <input
                  id="optInAuto"
                  type="checkbox"
                  checked={form.autoApproveEnabled}
                  onChange={(e) => setForm((p) => ({ ...p, autoApproveEnabled: e.target.checked }))}
                />
                <label htmlFor="optInAuto" style={{ fontSize: "0.8rem" }}>
                  Opt-in 3m auto-approve ≤ {form.autoApproveLimitCredits} cr
                </label>
              </div>
            </div>
          )}
          </div>
          <div className="ns-hub-template-row">
            <span style={{ fontSize: "0.75rem", color: "#6e7681" }}>Try:</span>
            {QUICK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                className="ns-hub-template-btn"
                onClick={() => applyTemplate(tpl)}
              >
                + {tpl.label}
              </button>
            ))}
          </div>
        </form>

      {/* Projects History & Exports */}
      <div className="ns-ai-dashboard-split">
        <div className="ns-ai-card">
          <div className="ns-ai-header-row" style={{ marginBottom: 14 }}>
            <h2 style={{ margin: 0, fontSize: "1.05rem", display: "flex", alignItems: "center", gap: 8 }}>
              <Layers size={18} color="#06b6d4" />
              Research Projects &amp; Agent Sessions
            </h2>
            <div style={{ position: "relative", flex: "1 1 210px", maxWidth: 280 }}>
              <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--ns-muted)", pointerEvents: "none" }} />
              <input
                className="ns-ai-input"
                style={{ paddingLeft: 32, minHeight: 38, paddingTop: 6, paddingBottom: 6 }}
                placeholder="Filter projects or URLs..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          {loading ? (
            <p style={{ color: "var(--ns-muted)" }}>Loading research workspaces...</p>
          ) : filteredProjects.length === 0 ? (
            <p style={{ color: "var(--ns-muted)", fontSize: "0.9rem" }}>
              No research projects yet. Enter your research objective and URL above to start!
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
              {filteredProjects.map((p) => (
                <div key={p._id} className="ns-ai-project-item">
                  <div className="ns-ai-project-top">
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <strong style={{ fontSize: "0.98rem" }}>{p.title}</strong>
                      <span className={`ns-ai-chip ${p.status === "completed" ? "emerald" : p.status === "failed" ? "danger" : "cyan"}`}>
                        {p.status}
                      </span>
                      <span className="ns-ai-chip">
                        <Globe size={11} /> {p.targetRegion}
                      </span>
                    </div>
                    <div className="ns-ai-pill-row">
                      <button
                        type="button"
                        className="ns-ai-btn primary sm"
                        onClick={() => navigate(`/client/intelligence/projects/${p._id}`)}
                      >
                        <FolderOpen size={14} /> Open AI Workspace
                      </button>
                      <button
                        type="button"
                        className="ns-ai-btn secondary sm"
                        title="Archive project"
                        onClick={() => handleArchiveProject(p._id, p.title)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "var(--ns-muted)", lineHeight: 1.45 }}>
                    {p.objective}
                  </div>
                  <div className="ns-ai-project-meta">
                    <span style={{ wordBreak: "break-all" }}>Seed: {p.startUrl}</span>
                    <span>Collected: {p.stats?.collectedPages ?? 0} doc(s)</span>
                    <span>Discovered: {p.stats?.discoveredLinks ?? 0} link(s)</span>
                    <span>Spent: {p.spentCredits ?? 0}/{p.maxCreditBudget} cr</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent Exports & Governance Summary */}
        <div className="ns-ai-card">
          <h2 style={{ margin: "0 0 8px", fontSize: "1.02rem", display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldCheck size={18} color="#10b981" />
            Recent Exports &amp; Safety Rules
          </h2>
          <p style={{ margin: "0 0 12px", fontSize: "0.82rem", color: "var(--ns-muted)", lineHeight: 1.45 }}>
            All AI node tasks strictly follow the 3-minute approval gate, robots policy checks, and wallet credit caps.
          </p>
          {recentExports.length === 0 ? (
            <p style={{ fontSize: "0.84rem", color: "var(--ns-muted)" }}>
              No report exports generated yet. Open a project workspace to generate PDF, HTML, JSON, CSV, Markdown, or TXT outputs.
            </p>
          ) : (
            <div className="ns-ai-export-scroll">
              {recentExports.map((ex) => (
                <div
                  key={ex.exportId}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "9px 11px",
                    borderRadius: 10,
                    background: "rgba(255, 255, 255, 0.025)",
                    border: "1px solid var(--ns-border)",
                    fontSize: "0.82rem",
                    gap: 8,
                  }}
                >
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                    <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ex.filename}</strong>
                    <span style={{ color: "var(--ns-muted)", fontSize: "0.75rem" }}>
                      {ex.format.toUpperCase()} · {ex.sourceCount} source(s)
                    </span>
                  </div>
                  <div className="ns-ai-pill-row" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className="ns-ai-btn secondary sm"
                      title={`Download ${ex.filename}`}
                      onClick={() => downloadIntelligenceExport(ex)}
                    >
                      <Download size={13} />
                    </button>
                    <button
                      type="button"
                      className="ns-ai-btn secondary sm"
                      title="Open project workspace"
                      onClick={() => navigate(`/client/intelligence/projects/${ex.projectId}`)}
                    >
                      <ExternalLink size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
    </div>
    </ClientLayout>
  );
}
