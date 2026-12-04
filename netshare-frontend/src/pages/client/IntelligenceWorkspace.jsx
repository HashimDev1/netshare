import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Link2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react";
import {
  approveIntelligenceRequest,
  askIntelligenceAgent,
  cancelAgentGeneration,
  cancelIntelligenceRequest,
  compareProjectSources,
  createAgentSession,
  downloadIntelligenceExport,
  generateProjectExport,
  getIntelligenceDocument,
  getIntelligenceEvidence,
  getIntelligenceProject,
  getIntelligenceToolCatalog,
  refreshAgentPlan,
  rejectIntelligenceRequest,
  requestIntelligenceApproval,
  resumeAgentSession,
  searchProjectCollection,
  updateAutoApprovePolicy,
  updateFrontierSelection,
} from "../../api/intelligenceApi";
import { useSocket } from "../../context/socketState";
import PublicFetchViewer from "./PublicFetchViewer";
import IntelligenceMarkdownRenderer, { ChartSpecCard } from "../../components/client/IntelligenceMarkdownRenderer";
import {
  extractIntelligenceApiError,
  formatApprovalCountdown,
  getAiCapabilityDisclosure,
} from "./intelligenceView";
import {
  filterEvidence,
  formatCollectionMethod,
  formatEvidenceQuality,
  formatResearchState,
  formatToolCategoryBadge,
  formatToolCost,
} from "./intelligenceEvidenceView";
import ClientLayout from "../../layouts/ClientLayout";
import "./TaskDetails.css";
import "./IntelligenceWorkspace.css";

const EXPORT_FORMATS = ["pdf", "html", "json", "csv", "markdown", "txt"];

const buildPublicFetchFromDocument = (doc) => {
  if (!doc) return null;
  const isHtml = doc.documentType === "html" || String(doc.contentType || "").toLowerCase().includes("html");
  const isJson = doc.documentType === "json" || String(doc.contentType || "").toLowerCase().includes("json");
  const raw = doc.rawInlineExcerpt || doc.plainText || (doc.paragraphs || []).map((p) => p.text).join("\n\n") || "";
  const mediaType = isHtml ? "text/html" : isJson ? "application/json" : "text/plain";
  const content =
    isHtml && !/<(?:html|body|article|main|p|h1|table)\b/i.test(raw)
      ? `<!doctype html><html><body><h1>${(doc.title || doc.finalUrl || "Document").replace(/</g, "&lt;")}</h1>${
          (doc.paragraphs || []).length > 0
            ? doc.paragraphs.map((p) => `<p>${String(p.text || "").replace(/</g, "&lt;")}</p>`).join("")
            : `<pre>${raw.replace(/</g, "&lt;")}</pre>`
        }</body></html>`
      : raw;
  return {
    state: raw ? "ready" : "empty",
    mediaType,
    contentType: doc.contentType || `${mediaType}; charset=utf-8`,
    finalUrl: doc.finalUrl || doc.sourceUrl,
    httpStatus: doc.httpStatusCode || 200,
    responseSizeBytes: new TextEncoder().encode(content).length,
    executedAt: doc.executedAt,
    nodeRegion: doc.nodeRegion,
    content,
  };
};

export default function IntelligenceWorkspace() {
  const { id } = useParams();
  const { socket, isConnected } = useSocket() || {};

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(id && id !== "new"));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Primary workspace layout tabs
  const [mainView, setMainView] = useState("assistant"); // assistant | reader | controls
  const [sideTab, setSideTab] = useState("results"); // results | sources | exports

  // Conversational AI state
  const [activeSessionId, setActiveSessionId] = useState("");
  const [question, setQuestion] = useState("");
  const [sendingAsk, setSendingAsk] = useState(false);
  const [liveActivities, setLiveActivities] = useState([]);
  const [expandedToolsMap, setExpandedToolsMap] = useState({});

  // Reader View inspection state
  const [selectedDocId, setSelectedDocId] = useState("");
  const [loadedDocDetail, setLoadedDocDetail] = useState(null);
  const [docLoading, setDocLoading] = useState(false);
  const [sourceFilter, setSourceFilter] = useState("");
  const [evidence, setEvidence] = useState([]);
  const [datasetProducts, setDatasetProducts] = useState([]);
  const [datasetUptime, setDatasetUptime] = useState([]);
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [docSearchHits, setDocSearchHits] = useState(null);
  const [docComparison, setDocComparison] = useState(null);
  const [toolCatalogMap, setToolCatalogMap] = useState({});

  // Links & Controls secondary tab state
  const [frontierFilter, setFrontierFilter] = useState("all");
  const [busyAction, setBusyAction] = useState("");
  const [exportBusyFormat, setExportBusyFormat] = useState("");
  const [autoApproveForm, setAutoApproveForm] = useState({ enabled: false, spendingLimitCredits: 15, largeSpendThresholdCredits: 100 });

  const [nowMs, setNowMs] = useState(() => Date.now());
  const chatBottomRef = useRef(null);

  const loadWorkspace = useCallback(async (sessionIdOverride = null) => {
    if (!id || id === "new") {
      setLoading(false);
      return;
    }
    try {
      const targetSid = sessionIdOverride ?? activeSessionId;
      const [projRes, evRes] = await Promise.allSettled([
        getIntelligenceProject(id, targetSid ? { sessionId: targetSid } : {}),
        getIntelligenceEvidence(id),
      ]);
      if (projRes.status !== "fulfilled") throw projRes.reason;
      const res = projRes.value;
      setData(res);
      if (evRes.status === "fulfilled" && Array.isArray(evRes.value?.evidence)) {
        setEvidence(evRes.value.evidence);
        setDatasetProducts(Array.isArray(evRes.value?.products) ? evRes.value.products : []);
        setDatasetUptime(Array.isArray(evRes.value?.uptimeSummaries) ? evRes.value.uptimeSummaries : []);
      }
      if (res.agentSession?._id && !targetSid) {
        setActiveSessionId(res.agentSession._id);
      }
      if (res.project?.autoApprovePolicy) {
        setAutoApproveForm({
          enabled: res.project.autoApprovePolicy.enabled === true,
          spendingLimitCredits: res.project.autoApprovePolicy.spendingLimitCredits ?? 15,
          largeSpendThresholdCredits: res.project.autoApprovePolicy.largeSpendThresholdCredits ?? 100,
        });
      }
      if (res.documents?.length > 0) {
        setSelectedDocId((prev) => prev || res.documents[0]._id);
      }
      if (Array.isArray(res.agentSession?.liveActivity) && res.agentSession.liveActivity.length > 0) {
        setLiveActivities(res.agentSession.liveActivity);
      }
      setError("");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load research workspace."));
    } finally {
      setLoading(false);
    }
  }, [id, activeSessionId]);

  useEffect(() => {
    let active = true;
    if (!id || id === "new") {
      return undefined;
    }
    const targetSid = activeSessionId;
    void (async () => {
      try {
        const [projRes, evRes] = await Promise.allSettled([
          getIntelligenceProject(id, targetSid ? { sessionId: targetSid } : {}),
          getIntelligenceEvidence(id),
        ]);
        if (!active) return;
        if (projRes.status !== "fulfilled") throw projRes.reason;
        const res = projRes.value;
        setData(res);
        if (evRes.status === "fulfilled" && Array.isArray(evRes.value?.evidence)) {
          setEvidence(evRes.value.evidence);
        }
        if (res.agentSession?._id && !targetSid) setActiveSessionId(res.agentSession._id);
        if (res.project?.autoApprovePolicy) {
          setAutoApproveForm({
            enabled: res.project.autoApprovePolicy.enabled === true,
            spendingLimitCredits: res.project.autoApprovePolicy.spendingLimitCredits ?? 15,
            largeSpendThresholdCredits: res.project.autoApprovePolicy.largeSpendThresholdCredits ?? 100,
          });
        }
        if (res.documents?.length > 0) setSelectedDocId((prev) => prev || res.documents[0]._id);
        if (Array.isArray(res.agentSession?.liveActivity) && res.agentSession.liveActivity.length > 0) {
          setLiveActivities(res.agentSession.liveActivity);
        }
        setError("");
      } catch (err) {
        if (active) setError(extractIntelligenceApiError(err, "Failed to load research workspace."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, activeSessionId]);

  // Real-time Socket.IO events for node completion & live AI research milestones
  useEffect(() => {
    if (!socket) return undefined;
    const onProjectUpdate = (payload) => {
      if (!payload?.projectId || String(payload.projectId) === String(id)) {
        loadWorkspace();
      }
    };
    const onAgentActivity = (payload) => {
      if (payload?.projectId && String(payload.projectId) !== String(id)) return;
      setLiveActivities((prev) => [...prev.slice(-24), payload]);
      if (["completed", "awaiting_approval", "cancelled"].includes(payload?.status)) {
        loadWorkspace();
      }
    };
    const onAgentResumed = (payload) => {
      if (payload?.projectId && String(payload.projectId) !== String(id)) return;
      setNotice("Android collection settled — AI Agent automatically analyzed the new evidence.");
      loadWorkspace();
    };
    socket.on("intelligence:updated", onProjectUpdate);
    socket.on("intelligence:agent_activity", onAgentActivity);
    socket.on("intelligence:agent_resumed", onAgentResumed);
    return () => {
      socket.off("intelligence:updated", onProjectUpdate);
      socket.off("intelligence:agent_activity", onAgentActivity);
      socket.off("intelligence:agent_resumed", onAgentResumed);
    };
  }, [socket, id, loadWorkspace]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    getIntelligenceToolCatalog()
      .then((res) => {
        if (!active || !Array.isArray(res?.tools)) return;
        const map = {};
        for (const t of res.tools) {
          if (t?.name) map[t.name] = t;
        }
        setToolCatalogMap(map);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  // Load full document payload lazily when Reader View opens
  useEffect(() => {
    if (mainView !== "reader" || !selectedDocId) return;
    let active = true;
    queueMicrotask(() => {
      if (active) setDocLoading(true);
    });
    getIntelligenceDocument(id, selectedDocId)
      .then((res) => {
        if (active) setLoadedDocDetail(res.document || null);
      })
      .catch(() => {
        const fallbackDoc = (data?.documents || []).find((d) => d._id === selectedDocId) || null;
        if (active) setLoadedDocDetail(fallbackDoc);
      })
      .finally(() => {
        if (active) setDocLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mainView, selectedDocId, id, data?.documents]);

  const project = data?.project;
  const documents = useMemo(() => data?.documents || [], [data?.documents]);
  const frontier = useMemo(() => data?.frontier || [], [data?.frontier]);
  const approvals = useMemo(() => data?.approvals || [], [data?.approvals]);
  const exportsList = useMemo(() => data?.exports || [], [data?.exports]);
  const session = data?.agentSession || null;
  const sessionsList = useMemo(() => data?.agentSessions || [], [data?.agentSessions]);
  const tasks = useMemo(() => data?.tasks || [], [data?.tasks]);
  const aiHealth = data?.aiHealth;
  const aiDisclosure = useMemo(() => getAiCapabilityDisclosure(aiHealth), [aiHealth]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === "pending"),
    [approvals]
  );

  const frontierStats = useMemo(() => ({
    discovered: frontier.filter((f) => f.status === "discovered").length,
    selected: frontier.filter((f) => f.status === "selected").length,
    queuedOrRunning: frontier.filter((f) => ["queued", "collecting"].includes(f.status)).length,
    collected: documents.length,
    failedOrBlocked: frontier.filter((f) => ["failed", "blocked"].includes(f.status)).length,
  }), [frontier, documents.length]);

  const messages = useMemo(() => session?.messages || [], [session?.messages]);

  const latestAssistantMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i];
    }
    return null;
  }, [messages]);

  const mergedReportAnalysis = useMemo(() => {
    const merged = {};
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== "assistant" || !m.structuredAnalysis) continue;
      const a = m.structuredAnalysis;
      if (!merged.executiveSummary && a.executiveSummary) merged.executiveSummary = a.executiveSummary;
      if (!merged.researchObjective && a.researchObjective) merged.researchObjective = a.researchObjective;
      if (!merged.sourcesCollected?.length && a.sourcesCollected?.length) merged.sourcesCollected = a.sourcesCollected;
      if (!merged.keyFindings?.length && a.keyFindings?.length) merged.keyFindings = a.keyFindings;
      if (!merged.comparisonTable?.rows?.length && a.comparisonTable?.rows?.length) merged.comparisonTable = a.comparisonTable;
      if (!merged.disagreements?.length && a.disagreements?.length) merged.disagreements = a.disagreements;
      if (!merged.numericMetrics?.valid && a.numericMetrics?.valid) merged.numericMetrics = a.numericMetrics;
      if (!merged.charts?.length && a.charts?.length) merged.charts = a.charts;
      if (!merged.crossServiceSignals && a.crossServiceSignals) merged.crossServiceSignals = a.crossServiceSignals;
      if (!merged.recommendations?.length && a.recommendations?.length) merged.recommendations = a.recommendations;
      if (merged.coverageScore == null && a.coverageScore != null) merged.coverageScore = a.coverageScore;
      if (!merged.limitations?.length && a.limitations?.length) merged.limitations = a.limitations;
      if (!merged.clarifyingQuestions?.length && a.clarifyingQuestions?.length) merged.clarifyingQuestions = a.clarifyingQuestions;
      if (!merged.generatedExports?.length && a.generatedExports?.length) merged.generatedExports = a.generatedExports;
      if (!merged.suggestedActions?.length && a.suggestedActions?.length) merged.suggestedActions = a.suggestedActions;
    }
    return merged;
  }, [messages]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, sendingAsk]);

  const promptStarters = useMemo(() => {
    if (documents.length === 0) {
      return [
        "Discover links on the starting URL and check what can be collected",
        `Collect ${project?.startUrl || "the seed webpage"} via Android nodes`,
        "Create a step-by-step research plan for my objective",
      ];
    }
    return [
      "Compare all collected pages, extract key facts and prices, and explain conflicting data with citations",
      "Calculate price/metric spread across sources and render a comparison chart",
      "Evaluate evidence coverage gaps and recommend next collection steps",
      "Generate a downloadable PDF research report from collected evidence",
    ];
  }, [documents.length, project?.startUrl]);

  const handleSendQuestion = async (overrideText = null) => {
    const q = String(overrideText ?? question).trim();
    if (!q || sendingAsk) return;
    setSendingAsk(true);
    setError("");
    setNotice("");
    if (!overrideText) setQuestion("");
    setLiveActivities([{ phase: "planning", label: "Analyzing objective & orchestrating tools...", status: "running", timestamp: new Date().toISOString() }]);
    try {
      const res = await askIntelligenceAgent(id, {
        question: q,
        sessionId: session?._id || activeSessionId || null,
      });
      if (res.session?._id) setActiveSessionId(res.session._id);
      await loadWorkspace(res.session?._id || activeSessionId);
    } catch (err) {
      setError(extractIntelligenceApiError(err, "AI agent request failed."));
      await loadWorkspace();
    } finally {
      setSendingAsk(false);
    }
  };

  const handleStopGeneration = async () => {
    try {
      await cancelAgentGeneration(id, session?._id || activeSessionId || null);
      setNotice("Stop signal sent to agent.");
      setSendingAsk(false);
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Could not cancel generation."));
    }
  };

  const handleResumeAgent = async () => {
    setSendingAsk(true);
    setError("");
    try {
      const res = await resumeAgentSession(id, session?._id || activeSessionId || null);
      if (!res.resumed) {
        setNotice(res.reason || "Nothing waiting to resume.");
      } else {
        setNotice("AI Agent resumed synthesis on collected evidence.");
      }
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to resume agent."));
    } finally {
      setSendingAsk(false);
    }
  };

  const handleNewThread = async () => {
    setBusyAction("new_thread");
    try {
      const res = await createAgentSession(id, project?.objective || "");
      if (res.session?._id) {
        setActiveSessionId(res.session._id);
        setLiveActivities([]);
        await loadWorkspace(res.session._id);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to create thread."));
    } finally {
      setBusyAction("");
    }
  };

  const handleApprovalAction = async (approvalId, action) => {
    setBusyAction(approvalId);
    setError("");
    try {
      if (action === "approve") {
        await approveIntelligenceRequest(approvalId);
        setNotice("Approval authorized — Android nodes are collecting the requested URLs.");
      } else if (action === "reject") {
        await rejectIntelligenceRequest(approvalId, "Rejected by client");
        setNotice("Collection approval rejected.");
      } else {
        await cancelIntelligenceRequest(approvalId);
        setNotice("Collection approval cancelled.");
      }
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Approval action failed."));
    } finally {
      setBusyAction("");
    }
  };

  const handleToggleFrontierItem = async (itemId, currentSelected) => {
    try {
      await updateFrontierSelection(id, { itemIds: [itemId], selected: !currentSelected });
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to update selection."));
    }
  };

  const handleRequestCollection = async (mode) => {
    const actionType = mode === "automatic" ? "automatic_crawl" : "collect_selected_links";
    const selectedIds = frontier.filter((f) => f.selected && ["discovered", "selected"].includes(f.status)).map((f) => f._id);
    const seedIds = frontier.filter((f) => f.depth === 0 && ["discovered", "selected"].includes(f.status)).map((f) => f._id);
    const fallbackIds = frontier.filter((f) => ["discovered", "selected"].includes(f.status)).slice(0, project?.maxPages || 5).map((f) => f._id);
    const targetIds = selectedIds.length > 0 ? selectedIds : (seedIds.length > 0 ? seedIds : fallbackIds);

    if (targetIds.length === 0) {
      setError("No uncollected eligible links are available to queue.");
      return;
    }

    setBusyAction(`req_${mode}`);
    setError("");
    try {
      await requestIntelligenceApproval(id, {
        actionType,
        frontierItemIds: targetIds,
        agentSessionId: session?._id || null,
        title: mode === "automatic"
          ? `Bounded Automatic Crawl (max ${project?.maxPages} pages)`
          : `Collect ${targetIds.length} Selected Link(s)`,
        summary: `Request collection of ${targetIds.length} link(s) via ${project?.targetRegion} nodes.`,
      });
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to request collection approval."));
    } finally {
      setBusyAction("");
    }
  };

  const handleGenerateExport = async (format) => {
    setExportBusyFormat(format);
    setError("");
    try {
      const res = await generateProjectExport(id, { format, includeAiAnalysis: true });
      setNotice(`Generated ${res.exportArtifact.filename}`);
      await downloadIntelligenceExport(res.exportArtifact);
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, `Failed to generate ${format.toUpperCase()} export.`));
    } finally {
      setExportBusyFormat("");
    }
  };

  const handleSaveAutoApprove = async (e) => {
    e.preventDefault();
    setBusyAction("save_auto");
    try {
      await updateAutoApprovePolicy(id, autoApproveForm);
      setNotice("Auto-approval policy saved.");
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to update policy."));
    } finally {
      setBusyAction("");
    }
  };

  const filteredSources = useMemo(
    () => filterEvidence(evidence, sourceFilter),
    [evidence, sourceFilter]
  );

  const filteredFrontier = useMemo(() => {
    if (frontierFilter === "all") return frontier;
    if (frontierFilter === "failed") return frontier.filter((f) => ["failed", "blocked"].includes(f.status));
    return frontier.filter((f) => f.status === frontierFilter);
  }, [frontier, frontierFilter]);

  if (loading && !data) {
    return (
      <ClientLayout pageTitle="Research Workspace" pageSubtitle="AI-powered distributed web intelligence">
      <div className="ns-ai-page">
        <div className="ns-ai-card">Loading NetShare AI Research Workspace...</div>
      </div>
      </ClientLayout>
    );
  }

  if (!project) {
    return (
      <ClientLayout pageTitle="Research Workspace" pageSubtitle="AI-powered distributed web intelligence">
      <div className="ns-ai-page">
        <div className="ns-ai-card">
          <p style={{ color: "#fca5a5" }}>{error || "Research project not found."}</p>
          <Link to="/client/intelligence" className="ns-ai-btn secondary sm">
            <ArrowLeft size={14} /> Back to Intelligence Home
          </Link>
        </div>
      </div>
      </ClientLayout>
    );
  }

  const readerPublicFetch = buildPublicFetchFromDocument(loadedDocDetail || documents.find((d) => d._id === selectedDocId));

  return (
    <ClientLayout pageTitle={project.title || "Research Workspace"} pageSubtitle={project.objective || "Distributed AI Web Intelligence"}>
    <div className="ns-ai-page">
      {/* Top Workspace Bar */}
      <div className="ns-ai-card" style={{ padding: "14px 18px" }}>
        <div className="ns-ai-header-row">
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 260, flex: 1 }}>
            <Link to="/client/intelligence" className="ns-ai-btn secondary sm" title="Back to projects">
              <ArrowLeft size={15} />
            </Link>
            <div>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <h1 style={{ margin: 0, fontSize: "1.12rem", fontWeight: 700 }}>{project.title}</h1>
                <span className={`ns-ai-chip ${project.status === "completed" ? "emerald" : project.status === "failed" ? "danger" : "cyan"}`}>
                  {project.status}
                </span>
                <span className="ns-ai-chip">
                  <Globe size={11} /> {project.targetRegion}
                </span>
                <span className={`ns-ai-chip ${isConnected ? "emerald" : "warn"}`}>
                  {isConnected ? "Live Sync" : "Polling"}
                </span>
              </div>
              <div style={{ fontSize: "0.8rem", color: "var(--ns-muted)", marginTop: 2 }}>
                {project.objective} · <a href={project.startUrl} target="_blank" rel="noreferrer" style={{ color: "#38bdf8" }}>{project.startUrl}</a>
              </div>
            </div>
          </div>

          {/* Primary Navigation Pills */}
          <div className="ns-ai-tabbar">
            <button
              type="button"
              className={`ns-ai-tab ${mainView === "assistant" ? "active" : ""}`}
              onClick={() => setMainView("assistant")}
            >
              <Sparkles size={14} /> AI Assistant
            </button>
            <button
              type="button"
              className={`ns-ai-tab ${mainView === "reader" ? "active" : ""}`}
              onClick={() => setMainView("reader")}
            >
              <BookOpen size={14} /> Sources & Reader View ({documents.length})
            </button>
            <button
              type="button"
              className={`ns-ai-tab ${mainView === "report" ? "active" : ""}`}
              onClick={() => setMainView("report")}
            >
              <FileText size={14} /> Research Report (12 Sections)
            </button>
            <button
              type="button"
              className={`ns-ai-tab ${mainView === "controls" ? "active" : ""}`}
              onClick={() => setMainView("controls")}
            >
              <Layers size={14} /> Links & Controls ({frontier.length})
            </button>
          </div>
        </div>

        {/* Status & Honest Engine Ribbon */}
        <div className="ns-ai-pill-row" style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--ns-border)" }}>
          <span className={`ns-ai-chip ${aiHealth?.externalConfigured ? "emerald" : "warn"}`} title={aiDisclosure.description}>
            <Cpu size={12} />
            {aiHealth?.externalConfigured ? `AI: ${aiHealth.provider} (${aiHealth.model})` : "Local Deterministic Engine (No External LLM)"}
          </span>
          {data?.researchState && (() => {
            const stateBadge = formatResearchState(data.researchState);
            const toneCls = stateBadge.tone === "neutral" ? "" : ` ${stateBadge.tone}`;
            return (
              <span className={`ns-ai-chip${toneCls}`} title={stateBadge.detail}>
                State: {stateBadge.label}
              </span>
            );
          })()}
          <span className="ns-ai-chip" title={data?.billingSummary?.aiUsagePolicy || "Analysis of stored data charges 0 node credits."}>
            Collection: {project.spentCredits ?? 0}/{project.maxCreditBudget} cr
            {project.reservedCredits > 0 ? ` (${project.reservedCredits} reserved)` : ""} · Analysis: 0 cr
          </span>
          <span className="ns-ai-chip emerald">Collected Docs: {frontierStats.collected}</span>
          <span className="ns-ai-chip">Discovered (Uncollected): {frontierStats.discovered + frontierStats.selected}</span>
          {frontierStats.queuedOrRunning > 0 && (
            <span className="ns-ai-chip cyan">Nodes Running: {frontierStats.queuedOrRunning}</span>
          )}
          {frontierStats.failedOrBlocked > 0 && (
            <span className="ns-ai-chip danger">Failed/Blocked: {frontierStats.failedOrBlocked}</span>
          )}
          <button type="button" className="ns-ai-btn secondary sm" style={{ marginLeft: "auto" }} onClick={() => loadWorkspace()}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {error && (
        <div className="ns-ai-card" style={{ borderColor: "rgba(239, 68, 68, 0.5)", background: "rgba(127, 29, 29, 0.28)", padding: "10px 14px" }}>
          <span style={{ color: "#fecaca", fontSize: "0.88rem" }}>{error}</span>
        </div>
      )}
      {notice && (
        <div className="ns-ai-card" style={{ borderColor: "rgba(16, 185, 129, 0.45)", background: "rgba(6, 78, 59, 0.25)", padding: "10px 14px" }}>
          <span style={{ color: "#a7f3d0", fontSize: "0.88rem" }}>{notice}</span>
        </div>
      )}

      {/* Urgent 3-Min Approval Banner */}
      {pendingApprovals.map((app) => (
        <div key={app._id} className="ns-ai-approval-banner">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Clock size={20} color="#fcd34d" />
            <div>
              <strong style={{ color: "#fef3c7" }}>{app.title}</strong>
              <div style={{ fontSize: "0.83rem", color: "#fde68a" }}>
                {app.summary} · Est. <strong>{app.estimatedCredits} credits</strong> · Countdown: <strong>{formatApprovalCountdown(app.expiresAt, nowMs)}</strong>
              </div>
            </div>
          </div>
          <div className="ns-ai-pill-row">
            <button
              type="button"
              className="ns-ai-btn primary sm"
              disabled={busyAction === app._id}
              onClick={() => handleApprovalAction(app._id, "approve")}
            >
              Approve & Dispatch Nodes
            </button>
            <button
              type="button"
              className="ns-ai-btn danger sm"
              disabled={busyAction === app._id}
              onClick={() => handleApprovalAction(app._id, "reject")}
            >
              Reject
            </button>
          </div>
        </div>
      ))}

      {/* VIEW 1: PRIMARY AI RESEARCH ASSISTANT */}
      {mainView === "assistant" && (
        <div className="ns-ai-workspace-grid">
          {/* A. Conversational Assistant Column */}
          <section className="ns-ai-chat-shell">
            <div className="ns-ai-chat-topbar">
              <div className="ns-ai-pill-row">
                <Bot size={18} color="#10b981" />
                <select
                  className="ns-ai-select"
                  style={{ width: "auto", minHeight: 34, padding: "5px 32px 5px 10px", fontSize: "0.82rem" }}
                  value={session?._id || ""}
                  onChange={(e) => {
                    setActiveSessionId(e.target.value);
                    loadWorkspace(e.target.value);
                  }}
                >
                  {sessionsList.length === 0 ? (
                    <option value="">Default Research Thread</option>
                  ) : (
                    sessionsList.map((s) => (
                      <option key={s._id} value={s._id}>
                        {s.title || "Thread"} ({s.messageCount ?? 0} msgs)
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="ns-ai-btn secondary sm"
                  disabled={busyAction === "new_thread"}
                  onClick={handleNewThread}
                >
                  <Plus size={13} /> New Thread
                </button>
                {(session?.pendingResume?.status === "waiting_collection" || session?.runStatus === "awaiting_approval") &&
                  frontierStats.queuedOrRunning === 0 && (
                  <button
                    type="button"
                    className="ns-ai-btn warn sm"
                    disabled={sendingAsk}
                    onClick={handleResumeAgent}
                  >
                    <RotateCcw size={13} /> Resume Analysis
                  </button>
                )}
              </div>

              <div className="ns-ai-pill-row" style={{ fontSize: "0.76rem", color: "var(--ns-muted)" }}>
                {session?.usageSummary?.totalTokens > 0 && (
                  <span>
                    LLM Tokens: {session.usageSummary.totalTokens.toLocaleString()} (~${session.usageSummary.estimatedCostUsd})
                  </span>
                )}
              </div>
            </div>

            {/* Messages Feed */}
            <div className="ns-ai-chat-feed">
              {messages.length === 0 && (
                <div className="ns-ai-card" style={{ background: "#0d0d0d" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <Sparkles size={18} color="#10b981" />
                    <strong>How can I research "{project.title}" with you?</strong>
                  </div>
                  <p style={{ fontSize: "0.86rem", color: "var(--ns-muted)", margin: "0 0 12px" }}>
                    {aiHealth?.externalConfigured
                      ? `External ${aiHealth.provider} reasoning + NetShare distributed tool execution are active.`
                      : aiHealth?.capabilities?.limitation}
                  </p>
                  <div className="ns-ai-starter-list">
                    {promptStarters.map((starter) => (
                      <button
                        key={starter}
                        type="button"
                        className="ns-ai-starter-btn"
                        onClick={() => handleSendQuestion(starter)}
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m, idx) => {
                const isUser = m.role === "user";
                const msgKey = m._id || String(idx);
                const toolsOpen = Boolean(expandedToolsMap[msgKey]);
                const toolList = m.toolCalls || [];
                const analysis = m.structuredAnalysis || {};
                return (
                  <div key={msgKey} className={`ns-ai-msg ${isUser ? "user" : "assistant"}`}>
                    {isUser ? (
                      <div style={{ whiteSpace: "pre-wrap", fontSize: "0.93rem" }}>{m.content}</div>
                    ) : (
                      <>
                        <div className="ns-ai-msg-meta">
                          <span className={`ns-ai-chip ${m.providerMode === "local_deterministic" ? "warn" : "emerald"}`}>
                            {m.providerMode === "local_deterministic"
                              ? "Deterministic Local Engine"
                              : `${m.providerMode} · ${m.modelUsed}`}
                          </span>
                          {analysis.coverageScore != null && (
                            <span className="ns-ai-chip cyan">Coverage: {analysis.coverageScore}%</span>
                          )}
                          {m.stoppedEarly && <span className="ns-ai-chip danger">Stopped Early</span>}
                          {m.usage?.promptTokens > 0 && (
                            <span>{(m.usage.promptTokens + m.usage.completionTokens).toLocaleString()} tok</span>
                          )}
                        </div>

                        {toolList.length > 0 && (
                          <div className="ns-ai-tools-accordion">
                            <button
                              type="button"
                              onClick={() => setExpandedToolsMap((prev) => ({ ...prev, [msgKey]: !prev[msgKey] }))}
                              style={{
                                background: "transparent",
                                border: "none",
                                color: "#93c5fd",
                                cursor: "pointer",
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                padding: 0,
                                fontSize: "0.8rem",
                                fontWeight: 600,
                              }}
                            >
                              {toolsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              <Wrench size={13} />
                              Research Steps & Tools Executed ({toolList.length})
                            </button>
                            {toolsOpen && (
                              <div style={{ marginTop: 8 }}>
                                {toolList.map((tc, tIdx) => (
                                  <div key={tIdx} className="ns-ai-tool-row">
                                    <div>
                                      <strong>{toolCatalogMap[tc.toolName]?.title || tc.toolName}</strong>{" "}
                                      <span style={{ color: "var(--ns-muted)" }}>{tc.argsSummary}</span>
                                    </div>
                                    <span className={`ns-ai-chip ${tc.status === "blocked" || tc.status === "failed" ? "danger" : tc.status === "awaiting_approval" ? "warn" : "emerald"}`}>
                                      {tc.status} · {tc.resultSummary}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <IntelligenceMarkdownRenderer content={m.content} />

                        {Array.isArray(analysis.charts) &&
                          analysis.charts.map((ch, cIdx) => <ChartSpecCard key={cIdx} chart={ch} />)}

                        {Array.isArray(analysis.generatedExports) && analysis.generatedExports.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                            {analysis.generatedExports.map((ex, eIdx) => (
                              <button
                                key={eIdx}
                                type="button"
                                className="ns-ai-btn primary sm"
                                onClick={() => downloadIntelligenceExport(ex)}
                              >
                                <Download size={13} /> Download {ex.filename} ({String(ex.format || "").toUpperCase()})
                              </button>
                            ))}
                          </div>
                        )}

                        {Array.isArray(analysis.clarifyingQuestions) && analysis.clarifyingQuestions.length > 0 && (
                          <div style={{ marginTop: 6 }}>
                            <div style={{ fontSize: "0.78rem", color: "var(--ns-muted)", marginBottom: 6 }}>
                              Quick Replies:
                            </div>
                            <div className="ns-ai-starter-list">
                              {analysis.clarifyingQuestions.map((cq, cqIdx) => (
                                <button
                                  key={cqIdx}
                                  type="button"
                                  className="ns-ai-starter-btn"
                                  onClick={() => handleSendQuestion(cq)}
                                >
                                  {cq}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {Array.isArray(m.citations) && m.citations.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--ns-border)" }}>
                            {m.citations.slice(0, 6).map((c, cIdx) => (
                              <a
                                key={cIdx}
                                href={c.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ns-ai-chip"
                                style={{ textDecoration: "none", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                                title={`${c.title} (${c.url})`}
                              >
                                <Link2 size={11} color="#38bdf8" />
                                [{cIdx + 1}] {c.title || c.url}
                              </a>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}

              {(sendingAsk || session?.runStatus === "running" || session?.runStatus === "collecting") && (
                <div className="ns-ai-msg assistant" style={{ borderColor: "var(--ns-border-strong)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="ns-ai-thinking-dot" />
                    <strong>
                      {session?.runStatus === "collecting"
                        ? "Android nodes collecting approved pages..."
                        : "Researching & reasoning..."}
                    </strong>
                  </div>
                  <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                    {liveActivities[liveActivities.length - 1]?.label || "Executing tools and gathering evidence..."}
                  </div>
                </div>
              )}
              <div ref={chatBottomRef} />
            </div>

            {/* Composer */}
            <div className="ns-ai-composer">
              {messages.length > 0 && (
                <div className="ns-ai-starter-list">
                  {promptStarters.slice(0, 2).map((s) => (
                    <button key={s} type="button" className="ns-ai-starter-btn" onClick={() => handleSendQuestion(s)}>
                      + {s.length > 68 ? `${s.slice(0, 65)}...` : s}
                    </button>
                  ))}
                </div>
              )}
              <div className="ns-ai-composer-row">
                <textarea
                  className="ns-ai-textarea"
                  rows={2}
                  placeholder="Ask anything about collected pages, compare sources, request links/URLs, compute deltas, or generate reports..."
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSendQuestion();
                    }
                  }}
                />
                {sendingAsk || session?.runStatus === "running" ? (
                  <button type="button" className="ns-ai-btn danger" onClick={handleStopGeneration}>
                    <Square size={15} /> Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ns-ai-btn primary"
                    disabled={!question.trim()}
                    onClick={() => handleSendQuestion()}
                  >
                    <Send size={15} /> Send
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* B, C, D, E: Live Activity, Structured Results, Sources & Exports Sidecar */}
          <aside className="ns-ai-sidecar">
            <div className="ns-ai-card" style={{ padding: 14 }}>
              <div className="ns-ai-tabbar" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "results" ? "active" : ""}`}
                  onClick={() => setSideTab("results")}
                >
                  <Activity size={13} /> Results & Activity
                </button>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "sources" ? "active" : ""}`}
                  onClick={() => setSideTab("sources")}
                >
                  <FileText size={13} /> Evidence ({evidence.length || documents.length})
                </button>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "exports" ? "active" : ""}`}
                  onClick={() => setSideTab("exports")}
                >
                  <Download size={13} /> Exports (6)
                </button>
              </div>

              {sideTab === "results" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  {/* Live Research Activity Timeline */}
                  <div>
                    <strong style={{ fontSize: "0.86rem", display: "flex", alignItems: "center", gap: 6 }}>
                      <Activity size={14} color="#06b6d4" /> Live Research Activity
                    </strong>
                    <div className="ns-ai-timeline">
                      {(liveActivities.length > 0 ? liveActivities.slice(-6) : [{
                        phase: "ready",
                        label: documents.length > 0
                          ? `Ready (${documents.length} source(s) indexed, ${frontierStats.discovered + frontierStats.selected} link(s) uncollected)`
                          : "Ready to discover & collect pages via Android nodes",
                        status: "completed",
                      }]).map((act, aIdx) => (
                        <div key={aIdx} className="ns-ai-step-item">
                          <CheckCircle2
                            size={14}
                            color={act.status === "awaiting_approval" ? "#fcd34d" : act.status === "cancelled" ? "#f87171" : "#10b981"}
                            style={{ marginTop: 2, flexShrink: 0 }}
                          />
                          <div>
                            <div style={{ fontWeight: 600 }}>{act.label}</div>
                            {act.detail && <div style={{ color: "var(--ns-muted)", fontSize: "0.75rem" }}>{act.detail}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Quick Collection Trigger if 0 collected */}
                  {frontierStats.discovered + frontierStats.selected > 0 && (
                    <div className="ns-ai-source-card">
                      <div style={{ fontSize: "0.82rem", fontWeight: 600 }}>
                        {frontierStats.discovered + frontierStats.selected} Eligible Link(s) Not Yet Collected
                      </div>
                      <div className="ns-ai-pill-row">
                        <button
                          type="button"
                          className="ns-ai-btn primary sm"
                          disabled={Boolean(busyAction)}
                          onClick={() => handleRequestCollection(project.collectionMode === "automatic" ? "automatic" : "controlled")}
                        >
                          <Play size={12} /> Collect Next Batch (Approval)
                        </button>
                        <button
                          type="button"
                          className="ns-ai-btn secondary sm"
                          onClick={() => setMainView("controls")}
                        >
                          Select Specific Links
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Latest Structured Analyst Results */}
                  {latestAssistantMsg && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 10, borderTop: "1px solid var(--ns-border)" }}>
                      <strong style={{ fontSize: "0.86rem" }}>Analyst Summary & Limitations</strong>
                      {latestAssistantMsg.structuredAnalysis?.executiveSummary && (
                        <div style={{ fontSize: "0.82rem", color: "#cbd5e1" }}>
                          {latestAssistantMsg.structuredAnalysis.executiveSummary}
                        </div>
                      )}
                      {latestAssistantMsg.structuredEvidence?.disagreements?.length > 0 && (
                        <div className="ns-ai-source-card" style={{ borderColor: "rgba(245, 158, 11, 0.4)" }}>
                          <div style={{ fontSize: "0.8rem", fontWeight: 600, color: "#fcd34d", display: "flex", alignItems: "center", gap: 6 }}>
                            <AlertTriangle size={13} /> Conflicting Information ({latestAssistantMsg.structuredEvidence.disagreements.length})
                          </div>
                          {latestAssistantMsg.structuredEvidence.disagreements.slice(0, 4).map((d, i) => (
                            <div key={i} style={{ fontSize: "0.78rem", color: "#fde68a" }}>• {d}</div>
                          ))}
                        </div>
                      )}
                      {latestAssistantMsg.structuredEvidence?.missingEvidence?.length > 0 && (
                        <div className="ns-ai-source-card">
                          <div style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--ns-muted)" }}>
                            Evidence Gaps & Limitations
                          </div>
                          {latestAssistantMsg.structuredEvidence.missingEvidence.slice(0, 4).map((gap, i) => (
                            <div key={i} style={{ fontSize: "0.77rem", color: "var(--ns-muted)" }}>• {gap}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {(session?.researchPlan || []).length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 10, borderTop: "1px solid var(--ns-border)" }}>
                      <strong style={{ fontSize: "0.86rem" }}>Research Plan ({session.researchPlan.length} steps)</strong>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {session.researchPlan.map((st) => {
                          const toolDef = toolCatalogMap[st.toolName];
                          const costLabel = formatToolCost(toolDef?.costModel);
                          const groupBadge = formatToolCategoryBadge(toolDef);
                          return (
                            <div key={st.stepNumber} className="ns-ai-step-item">
                              <strong>{st.stepNumber}.</strong>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontWeight: 600 }}>{st.title}</div>
                                <div style={{ color: "var(--ns-muted)", fontSize: "0.75rem", marginBottom: 4 }}>{st.action}</div>
                                <div className="ns-ai-pill-row">
                                  <span className="ns-ai-chip">{st.status}</span>
                                  <span className={`ns-ai-chip ${groupBadge.tone}`}>{groupBadge.label}</span>
                                  <span className={`ns-ai-chip ${toolDef?.costModel?.type && toolDef.costModel.type !== "free" ? "warn" : "emerald"}`}>
                                    {costLabel}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {sideTab === "sources" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <input
                    className="ns-ai-input"
                    style={{ padding: "7px 10px", fontSize: "0.82rem" }}
                    placeholder="Filter collected evidence..."
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value)}
                  />
                  {filteredSources.length === 0 ? (
                    <p style={{ fontSize: "0.84rem", color: "var(--ns-muted)" }}>
                      No collected documents yet. Approve a link collection to gather real evidence via Android nodes.
                    </p>
                  ) : (
                    filteredSources.map((item) => {
                      const qBadge = formatEvidenceQuality(item.quality);
                      return (
                        <div key={item.evidenceId} className="ns-ai-source-card">
                          <div className="ns-ai-pill-row">
                            <span className="ns-ai-chip cyan">{item.evidenceId}</span>
                            <span className={`ns-ai-chip ${qBadge.tone}`} title={qBadge.title}>{qBadge.label}</span>
                            {item.provenance?.region && <span className="ns-ai-chip">{item.provenance.region}</span>}
                          </div>
                          <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>{item.title || item.sourceUrl}</div>
                          <div style={{ fontSize: "0.75rem", color: "#7dd3fc", wordBreak: "break-all" }}>{item.sourceUrl}</div>
                          <div style={{ fontSize: "0.74rem", color: "var(--ns-muted)" }}>
                            {item.website} · {formatCollectionMethod(item.collectionMethod)} · {item.collectedAt ? new Date(item.collectedAt).toLocaleString() : "N/A"}
                          </div>
                          {item.excerpt && (
                            <div style={{ fontSize: "0.78rem", color: "#cbd5e1", lineHeight: 1.4 }}>{item.excerpt}</div>
                          )}
                          {Array.isArray(item.warnings) && item.warnings.length > 0 && (
                            <div className="ns-ai-pill-row">
                              {item.warnings.map((w, wIdx) => (
                                <span key={wIdx} className="ns-ai-chip warn">{w}</span>
                              ))}
                            </div>
                          )}
                          <details style={{ fontSize: "0.75rem", color: "var(--ns-muted)" }}>
                            <summary style={{ cursor: "pointer" }}>Technical provenance</summary>
                            <div style={{ marginTop: 4 }}>
                              Task ID: {item.taskId || "N/A"} · Node: {item.provenance?.nodeRef || "Unassigned"} · Service: {item.service}
                            </div>
                          </details>
                          <div className="ns-ai-pill-row" style={{ marginTop: 4 }}>
                            {item.kind === "collected_document" && item.documentId && (
                              <button
                                type="button"
                                className="ns-ai-btn secondary sm"
                                onClick={() => {
                                  setSelectedDocId(item.documentId);
                                  setMainView("reader");
                                }}
                              >
                                <BookOpen size={12} /> Reader View
                              </button>
                            )}
                            <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="ns-ai-btn secondary sm">
                              <ExternalLink size={12} /> Open
                            </a>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {sideTab === "exports" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                    Generate & download executive evidence reports in all 6 formats:
                  </div>
                  <div className="ns-ai-export-grid">
                    {EXPORT_FORMATS.map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        className="ns-ai-btn secondary sm"
                        disabled={exportBusyFormat === fmt}
                        onClick={() => handleGenerateExport(fmt)}
                      >
                        <Download size={13} />
                        {exportBusyFormat === fmt ? "..." : fmt.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  {exportsList.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                      <strong style={{ fontSize: "0.8rem", color: "var(--ns-muted)" }}>Generated History</strong>
                      {exportsList.slice(0, 8).map((ex) => (
                        <button
                          key={ex.exportId}
                          type="button"
                          className="ns-ai-btn secondary sm"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => downloadIntelligenceExport(ex)}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{ex.filename}</span>
                          <span>{ex.format.toUpperCase()}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* VIEW 2: SECONDARY SOURCES & FULL READER VIEW / VISUAL PREVIEW */}
      {mainView === "reader" && (
        <div className="ns-ai-workspace-grid" style={{ gridTemplateColumns: "320px minmax(0, 1fr)" }}>
          <div className="ns-ai-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong>Collected Sources ({documents.length})</strong>
            <form
              style={{ display: "flex", gap: 6 }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!docSearchQuery.trim()) { setDocSearchHits(null); return; }
                try {
                  const res = await searchProjectCollection(id, docSearchQuery.trim());
                  setDocSearchHits(res?.matches || res?.results || []);
                } catch { setDocSearchHits([]); }
              }}
            >
              <input
                type="search"
                value={docSearchQuery}
                onChange={(e) => {
                  setDocSearchQuery(e.target.value);
                  if (!e.target.value.trim()) setDocSearchHits(null);
                }}
                placeholder="Search across all collected docs..."
                style={{ flex: 1, background: "rgba(2,6,23,0.65)", border: "1px solid var(--ns-border)", borderRadius: 8, padding: "6px 10px", color: "#fff", fontSize: "0.8rem" }}
              />
              <button type="submit" className="ns-ai-btn secondary sm">Find</button>
            </form>
            {Array.isArray(docSearchHits) && (
              <div style={{ fontSize: "0.78rem", color: "#7dd3fc", background: "rgba(14,165,233,0.1)", padding: "6px 8px", borderRadius: 8 }}>
                {docSearchHits.length} keyword match(es) across documents
                {docSearchHits.slice(0, 5).map((hit, idx) => (
                  <div key={idx} style={{ marginTop: 4 }}>
                    <button
                      type="button"
                      style={{ background: "none", border: "none", color: "#e0f2fe", cursor: "pointer", padding: 0, textAlign: "left", textDecoration: "underline", fontSize: "0.78rem" }}
                      onClick={() => hit.documentId && setSelectedDocId(hit.documentId)}
                    >
                      {hit.title || hit.url || "Match"}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {documents.map((doc) => (
              <button
                key={doc._id}
                type="button"
                onClick={() => setSelectedDocId(doc._id)}
                className="ns-ai-source-card"
                style={{
                  textAlign: "left",
                  cursor: "pointer",
                  borderColor: selectedDocId === doc._id ? "var(--ns-cyan)" : "var(--ns-border)",
                }}
              >
                <strong style={{ fontSize: "0.84rem", color: "#fff" }}>{doc.title || doc.finalUrl}</strong>
                <span style={{ fontSize: "0.75rem", color: "var(--ns-muted)" }}>
                  {doc.domain} · {doc.wordCount ?? 0} words · {doc.documentType}
                </span>
              </button>
            ))}
          </div>

          <div className="ns-ai-card">
            {!selectedDocId ? (
              <p style={{ color: "var(--ns-muted)" }}>Select a collected document to inspect Reader View & Visual Preview.</p>
            ) : docLoading ? (
              <p style={{ color: "var(--ns-muted)" }}>Loading document content...</p>
            ) : (
              <>
                <div className="ns-ai-header-row" style={{ marginBottom: 12 }}>
                  <div>
                    <strong>{loadedDocDetail?.title || "Document Inspector"}</strong>
                    <div style={{ fontSize: "0.8rem", color: "var(--ns-muted)" }}>{loadedDocDetail?.finalUrl}</div>
                  </div>
                  <button
                    type="button"
                    className="ns-ai-btn primary sm"
                    onClick={() => {
                      setQuestion(`Analyze and extract all key facts from ${loadedDocDetail?.finalUrl || loadedDocDetail?.title}`);
                      setMainView("assistant");
                    }}
                  >
                    <Sparkles size={13} /> Ask AI About This Page
                  </button>
                </div>
                <PublicFetchViewer
                  task={{ targetUrl: loadedDocDetail?.finalUrl || loadedDocDetail?.sourceUrl }}
                  taskId={loadedDocDetail?._id}
                  detail={loadedDocDetail}
                  publicFetch={readerPublicFetch}
                  onError={setError}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: STRUCTURED RESEARCH REPORT */}
      {mainView === "report" && (() => {
        const rep = mergedReportAnalysis;
        const ev = latestAssistantMsg?.structuredEvidence || {};
        const cross = rep.crossServiceSignals || {};
        const fallbackComparison = (!rep.comparisonTable?.rows?.length && datasetProducts.length > 0)
          ? {
              title: "Stored Product & Price Comparison",
              columns: ["Product", "Price", "Discount", "Availability", "Source"],
              rows: datasetProducts.slice(0, 20).map((p) => [
                p.productName || "Item",
                p.numericPrice != null ? `${p.currency || ""} ${p.numericPrice}`.trim() : (p.priceText || "N/A"),
                p.discountPercent != null ? `-${p.discountPercent}%` : "—",
                p.availability || "Unknown",
                p.sourceUrl || "",
              ]),
            }
          : rep.comparisonTable;
        const fallbackCharts = (rep.charts || []).length > 0
          ? rep.charts
          : (datasetProducts.filter(p => Number.isFinite(Number(p.numericPrice))).length >= 2
              ? [{
                  title: "Stored Product Price Comparison",
                  unit: datasetProducts.find(p => p.currency)?.currency || "",
                  items: datasetProducts.filter(p => Number.isFinite(Number(p.numericPrice))).slice(0, 8).map(p => ({ label: p.productName, value: Number(p.numericPrice) })),
                }]
              : []);
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="ns-ai-card">
              <div className="ns-ai-header-row" style={{ marginBottom: 8 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Structured Intelligence Report (10 Core Sections + Telemetry)</h2>
                  <p style={{ margin: "2px 0 0", fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                    Evidence-grounded analysis synthesized from distributed NetShare nodes and monitors (0 node credits charged for report viewing/export).
                  </p>
                </div>
                <div className="ns-ai-pill-row">
                  <button
                    type="button"
                    className="ns-ai-btn secondary sm"
                    onClick={async () => {
                      try {
                        const res = await compareProjectSources(id);
                        setDocComparison(res?.comparison || res || null);
                      } catch { /* ignore */ }
                    }}
                  >
                    Compare All Sources
                  </button>
                  {EXPORT_FORMATS.map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      className="ns-ai-btn secondary sm"
                      disabled={exportBusyFormat === fmt}
                      onClick={() => handleGenerateExport(fmt)}
                    >
                      <Download size={12} /> {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              {!latestAssistantMsg && documents.length === 0 && (
                <div style={{ padding: "12px 0", color: "var(--ns-muted)", fontSize: "0.88rem" }}>
                  Ask the AI Assistant a research question (or collect project evidence) to populate all structured report sections.
                </div>
              )}
              {docComparison && (
                <div style={{ marginTop: 10, padding: 10, borderRadius: 10, background: "rgba(15,23,42,0.65)", border: "1px solid var(--ns-border)", fontSize: "0.82rem" }}>
                  <strong>Source Comparison Snapshot:</strong> {docComparison.summary || `${docComparison.comparableCount || docComparison.items?.length || 0} comparable items indexed across sources.`}
                </div>
              )}
            </div>

            {(latestAssistantMsg || documents.length > 0 || datasetProducts.length > 0) && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14 }}>
                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>1. Executive Summary</h3>
                  <p style={{ margin: 0, fontSize: "0.86rem", color: "#e2e8f0" }}>
                    {rep.executiveSummary || `Collected ${documents.length} source document(s) and ${datasetProducts.length} normalized product record(s) for "${project.title}".`}
                  </p>
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>2. Research Objective &amp; Scope</h3>
                  <div style={{ fontSize: "0.83rem", color: "#cbd5e1", display: "grid", gap: 4 }}>
                    <div><strong>Objective:</strong> {rep.researchObjective?.objective || project.objective}</div>
                    <div><strong>Seed URL:</strong> {rep.researchObjective?.startUrl || project.startUrl}</div>
                    <div><strong>Region &amp; Mode:</strong> {rep.researchObjective?.targetRegion || project.targetRegion} · {rep.researchObjective?.collectionMode || project.collectionMode} (max {project.maxPages} pages, {project.maxCreditBudget} cr)</div>
                    <div><strong>Collection Window:</strong> Latest capture {project.lastCollectionAt ? new Date(project.lastCollectionAt).toLocaleString() : "Pending"}</div>
                  </div>
                </div>

                <div className="ns-ai-card" style={{ gridColumn: "1 / -1" }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>3. Collected Sources ({(rep.sourcesCollected || documents).length})</h3>
                  {(rep.sourcesCollected?.length ? rep.sourcesCollected : documents).length > 0 ? (
                    <div className="ev-table-scroll">
                      <table className="ev-table">
                        <thead><tr><th>Title</th><th>URL</th><th>Type</th><th>HTTP</th><th>Words</th></tr></thead>
                        <tbody>
                          {(rep.sourcesCollected?.length ? rep.sourcesCollected : documents).map((s, idx) => (
                            <tr key={idx}>
                              <td>{s.title || s.finalUrl}</td>
                              <td style={{ wordBreak: "break-all" }}><a href={s.url || s.finalUrl} target="_blank" rel="noreferrer">{s.url || s.finalUrl}</a></td>
                              <td>{s.documentType}</td>
                              <td>{s.httpStatusCode ?? s.httpStatus ?? "—"}</td>
                              <td>{s.wordCount ?? 0}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <span style={{ color: "var(--ns-muted)", fontSize: "0.84rem" }}>No documents collected yet.</span>}
                </div>

                <div className="ns-ai-card" style={{ gridColumn: "1 / -1" }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>4. Key Findings &amp; Citations ({(rep.keyFindings || []).length})</h3>
                  {(rep.keyFindings || []).length > 0 ? (
                    <div style={{ display: "grid", gap: 8 }}>
                      {rep.keyFindings.map((kf, i) => (
                        <div key={i} className="ns-ai-source-card">
                          <div style={{ fontSize: "0.84rem" }}><strong>[{kf.ref || `S${i + 1}`}]</strong> {kf.finding}</div>
                          {kf.citationUrl && <a href={kf.citationUrl} target="_blank" rel="noreferrer" style={{ fontSize: "0.76rem", color: "#38bdf8" }}>{kf.pageTitle || kf.citationUrl}</a>}
                        </div>
                      ))}
                    </div>
                  ) : <span style={{ color: "var(--ns-muted)", fontSize: "0.84rem" }}>Ask the AI Assistant a research question to generate source-cited findings.</span>}
                </div>

                {fallbackComparison?.rows?.length > 0 && (
                  <div className="ns-ai-card" style={{ gridColumn: "1 / -1" }}>
                    <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>5. {fallbackComparison.title || "Comparison Matrix"}</h3>
                    <div className="ev-table-scroll">
                      <table className="ev-table">
                        <thead><tr>{(fallbackComparison.columns || []).map((c, idx) => <th key={idx}>{c}</th>)}</tr></thead>
                        <tbody>
                          {fallbackComparison.rows.map((r, ri) => (
                            <tr key={ri}>{r.map((cell, ci) => <td key={ci}>{String(cell)}</td>)}</tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>6. Conflicting Evidence</h3>
                  {(rep.disagreements || ev.disagreements || []).length > 0 ? (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem", color: "#fde68a" }}>
                      {(rep.disagreements || ev.disagreements).map((d, i) => <li key={i}>{d}</li>)}
                    </ul>
                  ) : <span style={{ color: "var(--ns-muted)", fontSize: "0.84rem" }}>No material contradictions detected across sources.</span>}
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>7. Quantitative Metrics</h3>
                  {rep.numericMetrics?.valid ? (
                    <div style={{ fontSize: "0.84rem", display: "grid", gap: 4 }}>
                      <div><strong>Count:</strong> {rep.numericMetrics.count} · <strong>Average:</strong> {rep.numericMetrics.average}</div>
                      <div><strong>Min / Max:</strong> {rep.numericMetrics.min} / {rep.numericMetrics.max}</div>
                      <div><strong>Spread:</strong> {rep.numericMetrics.spread} ({rep.numericMetrics.spreadPctMinMax}%)</div>
                    </div>
                  ) : <span style={{ color: "var(--ns-muted)", fontSize: "0.84rem" }}>Collected Docs: {documents.length} · Stored Products: {datasetProducts.length} · Uptime Monitors: {datasetUptime.length}</span>}
                </div>

                {fallbackCharts.length > 0 && (
                  <div className="ns-ai-card" style={{ gridColumn: "1 / -1" }}>
                    <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>8. Visual Comparison Charts</h3>
                    <div style={{ display: "grid", gap: 10 }}>
                      {fallbackCharts.map((ch, idx) => <ChartSpecCard key={idx} chart={ch} />)}
                    </div>
                  </div>
                )}

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>9. Cross-Service NetShare Telemetry</h3>
                  <div style={{ fontSize: "0.82rem", color: "#cbd5e1", display: "grid", gap: 4 }}>
                    <div><strong>Page Inspections:</strong> {cross.pageInspections?.length || 0}</div>
                    <div><strong>SSL Intelligence:</strong> {cross.ssl ? `${cross.ssl.adHocChecks?.length || 0} checks · ${cross.ssl.monitors?.length || 0} monitors` : "Not queried"}</div>
                    <div><strong>E-Commerce Monitors:</strong> {cross.ecommerce?.length || 0}</div>
                    <div><strong>Content Change Monitors:</strong> {cross.contentChanges?.length || 0}</div>
                    <div><strong>Regional Nodes:</strong> {cross.regionalAvailability ? `${cross.regionalAvailability.totalOnlineNodes || 0} online` : "Not queried"}</div>
                  </div>
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>10. Recommendations</h3>
                  {(rep.recommendations || ev.recommendations || []).length > 0 ? (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem" }}>
                      {(rep.recommendations || ev.recommendations).map((rec, i) => <li key={i}>{rec}</li>)}
                    </ul>
                  ) : <span style={{ color: "var(--ns-muted)", fontSize: "0.84rem" }}>No recommendations issued for this query.</span>}
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>11. Evidence Gaps &amp; Coverage ({rep.coverageScore ?? 0}%)</h3>
                  {(rep.limitations || ev.missingEvidence || []).length > 0 ? (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                      {(rep.limitations || ev.missingEvidence).map((lim, i) => <li key={i}>{lim}</li>)}
                    </ul>
                  ) : <span style={{ color: "#6ee7b7", fontSize: "0.84rem" }}>Full objective coverage achieved.</span>}
                  {(rep.clarifyingQuestions || []).length > 0 && (
                    <div style={{ marginTop: 8, fontSize: "0.8rem", color: "#fcd34d" }}>
                      <strong>Clarifying questions:</strong> {rep.clarifyingQuestions.join(" · ")}
                    </div>
                  )}
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>12. Exports &amp; Next Actions</h3>
                  {(rep.generatedExports || []).length > 0 && (
                    <div style={{ display: "grid", gap: 6, marginBottom: 8 }}>
                      {rep.generatedExports.map((gx, i) => (
                        <button key={i} type="button" className="ns-ai-btn secondary sm" onClick={() => downloadIntelligenceExport(gx)}>
                          <Download size={12} /> {gx.filename} ({gx.format?.toUpperCase()})
                        </button>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                    {(rep.suggestedActions || []).length > 0
                      ? rep.suggestedActions.map((a, i) => <div key={i}>• {a.title || a.type}</div>)
                      : "Use any export button above to save a Snapshot in 6 formats."}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* VIEW 4: FRONTIER SELECTION, AUTO-APPROVE POLICY & NODE CONTROLS */}
      {mainView === "controls" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="ns-ai-card">
            <div className="ns-ai-header-row" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Crawl Frontier & Link Governance</h2>
                <p style={{ margin: "2px 0 0", fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                  Discovered links are NOT analyzed until selected, approved, and collected through Android nodes.
                </p>
              </div>
              <div className="ns-ai-pill-row">
                <button
                  type="button"
                  className="ns-ai-btn primary sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => handleRequestCollection("controlled")}
                >
                  Request Approval (Selected Links)
                </button>
                <button
                  type="button"
                  className="ns-ai-btn secondary sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => handleRequestCollection("automatic")}
                >
                  Start Bounded Auto Crawl
                </button>
              </div>
            </div>

            <div className="ns-ai-tabbar" style={{ marginBottom: 12 }}>
              {["all", "discovered", "selected", "collected", "failed"].map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`ns-ai-tab ${frontierFilter === st ? "active" : ""}`}
                  onClick={() => setFrontierFilter(st)}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="ns-ai-table-box">
              <table className="ns-ai-table">
                <thead>
                  <tr>
                    <th>Pick</th>
                    <th>URL & Title</th>
                    <th>Category</th>
                    <th>Depth</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFrontier.map((item) => (
                    <tr key={item._id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(item.selected)}
                          disabled={!["discovered", "selected"].includes(item.status)}
                          onChange={() => handleToggleFrontierItem(item._id, item.selected)}
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{item.title || item.url}</div>
                        <div style={{ fontSize: "0.76rem", color: "#7dd3fc", wordBreak: "break-all" }}>{item.url}</div>
                      </td>
                      <td>{item.category}</td>
                      <td>{item.depth}</td>
                      <td>
                        <span className={`ns-ai-chip ${item.status === "collected" ? "emerald" : item.status === "failed" || item.status === "blocked" ? "danger" : "cyan"}`}>
                          {item.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
            <form className="ns-ai-card" onSubmit={handleSaveAutoApprove}>
              <h3 style={{ margin: "0 0 10px", fontSize: "1rem", display: "flex", alignItems: "center", gap: 8 }}>
                <Shield size={16} color="#10b981" /> Opt-In 3-Min Auto-Approve Policy
              </h3>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.86rem", marginBottom: 10 }}>
                <input
                  type="checkbox"
                  checked={autoApproveForm.enabled}
                  onChange={(e) => setAutoApproveForm((p) => ({ ...p, enabled: e.target.checked }))}
                />
                Allow automatic execution after 3-minute timer if below spend limit
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: "0.76rem", color: "var(--ns-muted)" }}>Auto-Approve Limit (cr)</label>
                  <input
                    type="number"
                    className="ns-ai-input"
                    value={autoApproveForm.spendingLimitCredits}
                    onChange={(e) => setAutoApproveForm((p) => ({ ...p, spendingLimitCredits: Number(e.target.value) }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: "0.76rem", color: "var(--ns-muted)" }}>Large-Spend Threshold</label>
                  <input
                    type="number"
                    className="ns-ai-input"
                    value={autoApproveForm.largeSpendThresholdCredits}
                    onChange={(e) => setAutoApproveForm((p) => ({ ...p, largeSpendThresholdCredits: Number(e.target.value) }))}
                  />
                </div>
              </div>
              <button type="submit" className="ns-ai-btn primary sm" disabled={busyAction === "save_auto"}>
                Save Policy
              </button>
            </form>

            <div className="ns-ai-card">
              <div className="ns-ai-header-row" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0, fontSize: "1rem" }}>AI Research Plan & Node Tasks</h3>
                <button
                  type="button"
                  className="ns-ai-btn secondary sm"
                  onClick={() => refreshAgentPlan(id, project.objective).then(() => loadWorkspace())}
                >
                  Recompute Plan
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: "0.82rem" }}>
                {(session?.researchPlan || []).map((st) => {
                  const toolDef = toolCatalogMap[st.toolName];
                  return (
                    <div key={st.stepNumber} className="ns-ai-step-item">
                      <strong>{st.stepNumber}.</strong>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600 }}>{st.title} ({st.status})</div>
                        <div style={{ color: "var(--ns-muted)", marginBottom: 4 }}>{st.action}</div>
                        <div className="ns-ai-pill-row">
                          <span className={`ns-ai-chip ${toolDef?.costModel?.type && toolDef.costModel.type !== "free" ? "warn" : "emerald"}`}>
                            {formatToolCost(toolDef?.costModel)}
                          </span>
                          {toolDef?.requiresDistributedNode && (
                            <span className="ns-ai-chip cyan">Android node</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              {tasks.length > 0 && (
                <div style={{ marginTop: 10, fontSize: "0.78rem", color: "var(--ns-muted)" }}>
                  Distributed Node Tasks Executed: {tasks.length} (Latest: {tasks[0].status} — {tasks[0].targetUrl})
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
    </ClientLayout>
  );
}
