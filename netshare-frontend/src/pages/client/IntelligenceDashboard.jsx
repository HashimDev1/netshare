import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Clock,
  Download,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  approveIntelligenceRequest,
  deleteIntelligenceProject,
  downloadIntelligenceExport,
  generateProjectExport,
  getIntelligenceDashboard,
  listIntelligenceProjects,
  rejectIntelligenceRequest,
  updateIntelligenceProject,
} from "../../api/intelligenceApi";
import { useSocket } from "../../context/socketState";
import {
  PROJECT_CATEGORY_OPTIONS,
  extractIntelligenceApiError,
  formatApprovalCountdown,
  formatProjectCategory,
} from "./intelligenceView";
import ClientLayout from "../../layouts/ClientLayout";
import NewInvestigationModal from "../../components/client/NewInvestigationModal";
import "./TaskDetails.css";
import "./IntelligenceWorkspace.css";

const statusBadgeModifier = (statusLabel = "") => {
  const s = String(statusLabel).toLowerCase();
  if (s.includes("completed") || s.includes("monitoring")) return "completed";
  if (s.includes("failed") || s.includes("cancel")) return "failed";
  if (s.includes("approval")) return "pending";
  return "running";
};

const stripMarkdownPlain = (raw = "") =>
  String(raw || "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/[#*_`>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export default function IntelligenceDashboard({ initialCreateOpen = false }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialStartUrl = searchParams.get("startUrl") || "";
  const { socket } = useSocket() || {};

  const cardMenuRef = useRef(null);

  const [data, setData] = useState(null);
  const [allProjects, setAllProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createModalOpen, setCreateModalOpen] = useState(() => Boolean(initialCreateOpen || initialStartUrl));
  const [dismissedInitialModal, setDismissedInitialModal] = useState(false);
  const modalVisible = createModalOpen || (Boolean(initialCreateOpen) && !dismissedInitialModal);
  const openCreateModal = () => {
    setDismissedInitialModal(false);
    setCreateModalOpen(true);
  };

  // Toolbar controls
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sortBy, setSortBy] = useState("activity");

  // Card action states
  const [openMenuProjectId, setOpenMenuProjectId] = useState("");
  const [exportingProjectId, setExportingProjectId] = useState("");
  const [renamingId, setRenamingId] = useState("");
  const [renameText, setRenameText] = useState("");
  const [actionBusyId, setActionBusyId] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadDashboard = useCallback(async () => {
    try {
      const [dashRes, listRes] = await Promise.all([
        getIntelligenceDashboard(),
        listIntelligenceProjects({ status: "all", sort: "activity" }).catch(() => ({ projects: null })),
      ]);
      setData(dashRes);
      setAllProjects(Array.isArray(listRes?.projects) ? listRes.projects : (dashRes?.recentProjects || []));
      setError("");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load NetShare Intelligence."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDashboard();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadDashboard]);

  useEffect(() => {
    const onOutside = (e) => {
      if (cardMenuRef.current && !cardMenuRef.current.contains(e.target)) {
        setOpenMenuProjectId("");
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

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

  const pendingApprovals = data?.pendingApprovals || [];

  useEffect(() => {
    if (pendingApprovals.length === 0) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [pendingApprovals.length]);

  const sourceProjects = useMemo(
    () => (allProjects.length > 0 ? allProjects : (data?.recentProjects || [])),
    [allProjects, data?.recentProjects]
  );

  const filteredProjects = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const filtered = sourceProjects.filter((p) => {
      if (categoryFilter !== "all") {
        const cat = String(p.category || "general").toLowerCase();
        if (cat !== categoryFilter.toLowerCase()) return false;
      }
      if (statusFilter !== "all") {
        const st = String(p.displayStatus || p.status || "").toLowerCase();
        if (st !== statusFilter.toLowerCase()) return false;
      }
      if (!q) return true;
      return (
        p.title?.toLowerCase().includes(q) ||
        p.objective?.toLowerCase().includes(q) ||
        p.keyFindingsSummary?.toLowerCase().includes(q) ||
        p.startUrl?.toLowerCase().includes(q) ||
        p.seedDomain?.toLowerCase().includes(q)
      );
    });
    const sorted = [...filtered];
    if (sortBy === "documents") {
      sorted.sort(
        (a, b) =>
          (b.collectedDocumentsCount ?? b.stats?.collectedPages ?? 0) -
          (a.collectedDocumentsCount ?? a.stats?.collectedPages ?? 0)
      );
    } else if (sortBy === "title") {
      sorted.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
    } else {
      sorted.sort(
        (a, b) =>
          new Date(b.lastActivityAt || b.updatedAt || 0) -
          new Date(a.lastActivityAt || a.updatedAt || 0)
      );
    }
    return sorted;
  }, [sourceProjects, searchTerm, categoryFilter, statusFilter, sortBy]);

  const handlePendingDecision = async (approvalId, action) => {
    setActionBusyId(approvalId);
    setError("");
    try {
      if (action === "approve") await approveIntelligenceRequest(approvalId);
      else await rejectIntelligenceRequest(approvalId, "Rejected from workspace");
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Approval action failed."));
    } finally {
      setActionBusyId("");
    }
  };

  const handleArchiveProject = async (id, title) => {
    setOpenMenuProjectId("");
    if (!window.confirm(`Archive project "${title}"?`)) return;
    try {
      await deleteIntelligenceProject(id);
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to archive project."));
    }
  };

  const handleRenameProject = async (id) => {
    const clean = renameText.trim();
    if (!clean) return;
    try {
      await updateIntelligenceProject(id, { title: clean });
      setRenamingId("");
      setRenameText("");
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to rename project."));
    }
  };

  const handleExportProject = async (project, format = "pdf") => {
    setOpenMenuProjectId("");
    setExportingProjectId(project._id);
    setError("");
    setNotice("");
    try {
      const res = await generateProjectExport(project._id, { format, includeAiAnalysis: true });
      const artifact = res?.exportArtifact || res?.export;
      if (artifact) {
        await downloadIntelligenceExport(artifact);
        setNotice(`Exported ${format.toUpperCase()} report for "${project.title}".`);
      }
      await loadDashboard();
    } catch (err) {
      setError(extractIntelligenceApiError(err, `Failed to export ${format.toUpperCase()} report.`));
    } finally {
      setExportingProjectId("");
    }
  };

  const hasActiveFilters = Boolean(searchTerm.trim()) || statusFilter !== "all" || categoryFilter !== "all";

  return (
    <ClientLayout pageTitle="Projects" pageSubtitle="">
      <div className="ns-ai-page">
        <div className="ns-hub-shell">
          {/* 1. Compact Header */}
          <header className="ns-intel-header">
            <div className="ns-intel-header-copy">
              <h1 className="ps-page-title">Projects</h1>
              <p className="ps-page-subtitle">
                Manage intelligence projects and continue research.
              </p>
            </div>
            <div className="ns-intel-header-actions">
              <button
                type="button"
                className="ps-btn-white"
                onClick={openCreateModal}
              >
                <Plus size={15} />
                <span>New Project</span>
              </button>
              <Link to="/client/agent" className="ps-btn-dark">
                <Sparkles size={15} />
                <span>Open AI Agent</span>
              </Link>
            </div>
          </header>

          {notice && (
            <div className="ps-alert success" role="status" style={{ marginBottom: 0 }}>
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div className="ps-alert error" role="alert" style={{ marginBottom: 0 }}>
              <span>{error}</span>
            </div>
          )}

          {pendingApprovals.length > 0 && (
            <div className="ns-ai-approval-banner">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Clock size={16} color="var(--ps-amber, #f59e0b)" />
                <div>
                  <strong style={{ color: "var(--ps-text-primary)", fontSize: "0.88rem" }}>
                    {pendingApprovals.length} Authorization Request Waiting
                  </strong>
                  <div style={{ fontSize: "0.8rem", color: "var(--ps-text-secondary)" }}>
                    {pendingApprovals[0].title} · {pendingApprovals[0].estimatedCredits} credits (
                    {formatApprovalCountdown(pendingApprovals[0].expiresAt, nowMs)})
                  </div>
                </div>
              </div>
              <div className="ns-ai-pill-row">
                <button
                  type="button"
                  className="ns-ai-btn primary sm"
                  disabled={actionBusyId === pendingApprovals[0]._id}
                  onClick={() => handlePendingDecision(pendingApprovals[0]._id, "approve")}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="ns-ai-btn danger sm"
                  disabled={actionBusyId === pendingApprovals[0]._id}
                  onClick={() => handlePendingDecision(pendingApprovals[0]._id, "reject")}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="ns-ai-btn secondary sm"
                  onClick={() => navigate(`/client/intelligence/projects/${pendingApprovals[0].projectId}`)}
                >
                  Open
                </button>
              </div>
            </div>
          )}

          {/* 2. Search & Filter Toolbar */}
          <div className="ns-projects-toolbar" role="search" aria-label="Filter projects">
            <div className="ns-toolbar-search">
              <Search size={14} className="ns-toolbar-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="ns-ai-input ns-toolbar-input"
                placeholder="Search projects..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                aria-label="Search projects"
              />
            </div>

            <select
              className="ns-ai-select ns-toolbar-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All Statuses</option>
              <option value="Draft">Draft</option>
              <option value="Planning">Planning</option>
              <option value="Awaiting Approval">Awaiting Approval</option>
              <option value="Collecting">Collecting</option>
              <option value="Analyzing">Analyzing</option>
              <option value="Completed">Completed</option>
              <option value="Monitoring">Monitoring</option>
              <option value="Failed">Failed</option>
            </select>

            <select
              className="ns-ai-select ns-toolbar-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
            >
              {PROJECT_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              className="ns-ai-select ns-toolbar-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort projects"
            >
              <option value="activity">Recent</option>
              <option value="documents">Most Findings</option>
              <option value="title">Name (A-Z)</option>
            </select>
          </div>

          {/* 3. Projects Grid / Empty State */}
          {loading ? (
            <div className="ps-loading-state">Loading projects...</div>
          ) : sourceProjects.length === 0 ? (
            <div className="ns-clean-empty">
              <h2 className="ns-clean-empty-title">No intelligence projects yet</h2>
              <p className="ns-clean-empty-sub">
                Create a project to collect public evidence, track targets, and run AI analysis.
              </p>
              <button
                type="button"
                className="ps-btn-white"
                onClick={openCreateModal}
              >
                <Plus size={15} />
                <span>Create First Project</span>
              </button>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="ns-clean-empty">
              <h2 className="ns-clean-empty-title">No matching projects</h2>
              <p className="ns-clean-empty-sub">
                Try adjusting your search query or filters.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="ps-btn-dark"
                  onClick={() => {
                    setSearchTerm("");
                    setStatusFilter("all");
                    setCategoryFilter("all");
                  }}
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <section className="ns-projects-grid" aria-label="Intelligence projects">
              {filteredProjects.map((p) => {
                const displayStatus = p.displayStatus || p.status || "Draft";
                const categoryLabel = formatProjectCategory(p.category);
                const docsCount = p.collectedDocumentsCount ?? p.stats?.collectedPages ?? 0;
                const findingsCount = p.evidenceCount ?? docsCount;
                const lastActive = p.lastActivityAt || p.updatedAt;
                const executionRegion = p.targetRegion || p.executionRegion || "";
                const summaryText = stripMarkdownPlain(p.keyFindingsSummary || p.objective || "");

                return (
                  <article key={p._id} className="ns-clean-project-card">
                    <div className="ns-clean-card-head">
                      {renamingId === p._id ? (
                        <div className="ns-rename-row">
                          <input
                            className="ns-ai-input"
                            style={{ minHeight: 34, padding: "4px 10px", fontSize: "0.88rem" }}
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleRenameProject(p._id);
                              if (e.key === "Escape") setRenamingId("");
                            }}
                            autoFocus
                          />
                          <button
                            type="button"
                            className="ns-ai-btn primary sm"
                            onClick={() => handleRenameProject(p._id)}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="ns-ai-btn secondary sm"
                            onClick={() => setRenamingId("")}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <h2 className="ns-clean-card-title">{p.title}</h2>
                          <div className="ns-clean-card-badges">
                            <span className={`ps-badge ${statusBadgeModifier(displayStatus)}`}>
                              {displayStatus}
                            </span>
                            <span className="ns-category-pill">{categoryLabel}</span>
                          </div>
                        </>
                      )}
                    </div>

                    <p className="ns-clean-card-summary ns-clamp-2">
                      {summaryText || "Ready for research and evidence analysis."}
                    </p>

                    <div className="ns-clean-card-meta">
                      {lastActive && <span>Updated {new Date(lastActive).toLocaleDateString()}</span>}
                      {executionRegion && <span>{executionRegion}</span>}
                      <span>
                        {findingsCount} {findingsCount === 1 ? "finding" : "findings"}
                      </span>
                    </div>

                    <div className="ns-clean-card-actions">
                      <div className="ns-clean-card-buttons">
                        <button
                          type="button"
                          className="ns-ai-btn primary sm"
                          onClick={() => navigate(`/client/intelligence/projects/${p._id}`)}
                        >
                          <FolderOpen size={14} />
                          <span>Open Project</span>
                        </button>
                        <button
                          type="button"
                          className="ns-ai-btn secondary sm"
                          onClick={() =>
                            navigate(`/client/intelligence/projects/${p._id}`, {
                              state: { focusContinue: true },
                            })
                          }
                        >
                          Continue
                        </button>
                        <button
                          type="button"
                          className="ns-ai-btn secondary sm"
                          onClick={() =>
                            navigate(`/client/agent?importProjectId=${encodeURIComponent(p._id)}`)
                          }
                        >
                          <Sparkles size={13} />
                          <span>Ask AI</span>
                        </button>
                        <button
                          type="button"
                          className="ns-ai-btn secondary sm"
                          disabled={exportingProjectId === p._id}
                          onClick={() => handleExportProject(p, "pdf")}
                        >
                          <Download size={13} />
                          <span>{exportingProjectId === p._id ? "Exporting..." : "Export"}</span>
                        </button>
                      </div>

                      <div
                        className="ns-agent-options-wrap"
                        ref={openMenuProjectId === p._id ? cardMenuRef : undefined}
                      >
                        <button
                          type="button"
                          className="ns-llm-icon-btn"
                          aria-label={`More actions for ${p.title}`}
                          onClick={() => setOpenMenuProjectId((cur) => (cur === p._id ? "" : p._id))}
                        >
                          <MoreHorizontal size={16} />
                        </button>
                        {openMenuProjectId === p._id && (
                          <div className="ns-agent-options-menu" role="menu">
                            <button
                              type="button"
                              className="ns-agent-options-item"
                              disabled={exportingProjectId === p._id}
                              onClick={() => handleExportProject(p, "markdown")}
                            >
                              <Download size={13} /> Export Markdown
                            </button>
                            <button
                              type="button"
                              className="ns-agent-options-item"
                              disabled={exportingProjectId === p._id}
                              onClick={() => handleExportProject(p, "json")}
                            >
                              <Download size={13} /> Export JSON
                            </button>
                            <div className="ns-agent-options-sep" />
                            <button
                              type="button"
                              className="ns-agent-options-item"
                              onClick={() => {
                                setOpenMenuProjectId("");
                                setRenamingId(p._id);
                                setRenameText(p.title || "");
                              }}
                            >
                              <Pencil size={13} /> Rename
                            </button>
                            <button
                              type="button"
                              className="ns-agent-options-item"
                              style={{ color: "var(--ps-accent-rose, #e11d48)" }}
                              onClick={() => handleArchiveProject(p._id, p.title)}
                            >
                              <Trash2 size={13} /> Archive
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          )}
        </div>
      </div>

      <NewInvestigationModal
        open={modalVisible}
        onClose={() => {
          setCreateModalOpen(false);
          setDismissedInitialModal(true);
        }}
        initialStartUrl={initialStartUrl}
        existingProjects={sourceProjects}
      />
    </ClientLayout>
  );
}
