import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  BarChart2,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Link2,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react";
import {
  analyzeIntelligenceProject,
  approveIntelligenceRequest,
  askIntelligenceAgent,
  askIntelligenceAgentStream,
  cancelAgentGeneration,
  cancelIntelligenceRequest,
  compareProjectSources,
  createAgentSession,
  downloadIntelligenceExport,
  generateProjectExport,
  getIntelligenceAlerts,
  getIntelligenceDocument,
  getIntelligenceEvidence,
  getIntelligenceProject,
  getIntelligenceToolCatalog,
  listIntelligenceProjects,
  markClientNotificationRead,
  refreshAgentPlan,
  rejectIntelligenceRequest,
  requestIntelligenceApproval,
  resumeAgentSession,
  searchProjectCollection,
  updateAutoApprovePolicy,
  updateFrontierSelection,
  updateProjectSchedule,
  verifyAiProviderConnection,
} from "../../api/intelligenceApi";
import { useSocket } from "../../context/socketState";
import PublicFetchViewer from "./PublicFetchViewer";
import IntelligenceMarkdownRenderer, { ChartSpecCard } from "../../components/client/IntelligenceMarkdownRenderer";
import {
  AlertsTab,
  FindingsTab,
  HistoricalTab,
  HistoryTab,
  OverviewTab,
  ProgressTab,
  ServicesTab,
  WorkspacePagination,
} from "../../components/client/IntelligenceWorkspaceTabs";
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

const escapeDocHtml = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const parseHeadingLevelNum = (lvl) => {
  const m = /(\d)/.exec(String(lvl || '2'));
  const n = m ? Number(m[1]) : 2;
  return Number.isFinite(n) ? Math.min(6, Math.max(1, n)) : 2;
};

const buildPublicFetchFromDocument = (doc) => {
  if (!doc) return null;
  const isHtml = doc.documentType === "html" || String(doc.contentType || "").toLowerCase().includes("html");
  const isJson = doc.documentType === "json" || String(doc.contentType || "").toLowerCase().includes("json");
  const rawHtml = typeof doc.rawHtmlSnapshot === "string" && doc.rawHtmlSnapshot.trim() ? doc.rawHtmlSnapshot : null;
  const raw = rawHtml || doc.plainText || (doc.paragraphs || []).map((p) => p.text).join("\n\n") || "";
  const mediaType = isHtml ? "text/html" : isJson ? "application/json" : "text/plain";
  const hasHtmlMarkup = Boolean(rawHtml) || /<(?:html|body|article|main|p|h1|table)\b/i.test(raw);
  let content = raw;
  if (isHtml && !hasHtmlMarkup) {
    const headingsHtml = (doc.headings || [])
      .slice(0, 20)
      .map((h) => {
        const level = parseHeadingLevelNum(h?.level);
        return `<h${level}>${escapeDocHtml(h?.text || "")}</h${level}>`;
      })
      .join("");
    const paraHtml = (doc.paragraphs || []).length > 0
      ? doc.paragraphs.map((p) => `<p>${escapeDocHtml(p.text)}</p>`).join("")
      : `<pre>${escapeDocHtml(raw)}</pre>`;
    const tablesHtml = (doc.tables || [])
      .slice(0, 10)
      .map((t) => {
        const heads = (t.headers || []).map((h) => `<th>${escapeDocHtml(h)}</th>`).join("");
        const rows = (t.rows || []).map((r) => `<tr>${r.map((c) => `<td>${escapeDocHtml(c)}</td>`).join("")}</tr>`).join("");
        return `<table>${heads ? `<thead><tr>${heads}</tr></thead>` : ""}<tbody>${rows}</tbody></table>`;
      })
      .join("");
    content = `<!doctype html><html><head><title>${escapeDocHtml(doc.title || doc.finalUrl || "Document")}</title></head><body><h1>${escapeDocHtml(doc.title || doc.finalUrl || "Document")}</h1>${headingsHtml}${paraHtml}${tablesHtml}</body></html>`;
  }
  return {
    state: raw ? "ready" : "empty",
    mediaType,
    contentType: doc.contentType || `${mediaType}; charset=utf-8`,
    finalUrl: doc.finalUrl || doc.sourceUrl,
    httpStatus: doc.httpStatus ?? 200,
    responseSizeBytes: doc.responseSizeBytes ?? new TextEncoder().encode(content).length,
    executedAt: doc.executedAt,
    nodeRegion: doc.observedExitCountry || "Verified Node",
    content,
  };
};

export default function IntelligenceWorkspace() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const requestedDocId = searchParams.get("docId") || "";
  const requestedView = searchParams.get("view") || "";
  const { socket, isConnected } = useSocket() || {};

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(id && id !== "new"));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Primary workspace layout tabs: overview | assistant | progress | services | reader | findings | alerts | history | historical | report | controls
  const [mainView, setMainView] = useState(() => {
    if (requestedDocId) return "reader";
    if (["overview", "assistant", "progress", "services", "reader", "findings", "alerts", "history", "historical", "report", "controls"].includes(requestedView)) {
      return requestedView;
    }
    return "assistant";
  });
  const [sideTab, setSideTab] = useState("results"); // results | sources | exports
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [copiedMsgKey, setCopiedMsgKey] = useState("");

  // Conversational AI state
  const [activeSessionId, setActiveSessionId] = useState("");
  const [question, setQuestion] = useState("");
  const [sendingAsk, setSendingAsk] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [liveActivities, setLiveActivities] = useState([]);
  const [expandedToolsMap, setExpandedToolsMap] = useState({});
  const [verifyingAi, setVerifyingAi] = useState(false);
  const [verifiedAiStatus, setVerifiedAiStatus] = useState(null);

  // Reader View & Cross-Service Evidence state
  const [selectedDocId, setSelectedDocId] = useState(() => requestedDocId);
  const [loadedDocDetail, setLoadedDocDetail] = useState(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [evidence, setEvidence] = useState([]);
  const [evidenceLayer, setEvidenceLayer] = useState(null);
  const [datasetProducts, setDatasetProducts] = useState([]);
  const [datasetUptime, setDatasetUptime] = useState([]);
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [docSearchHits, setDocSearchHits] = useState(null);
  const [docSearchError, setDocSearchError] = useState("");
  const [docComparison, setDocComparison] = useState(null);
  const [historicalChanges, setHistoricalChanges] = useState(null);
  const [compareProjectId, setCompareProjectId] = useState("");
  const [otherProjects, setOtherProjects] = useState([]);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareError, setCompareError] = useState("");
  const [alertsData, setAlertsData] = useState({ signals: [], notifications: [], unreadCount: 0 });
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsError, setAlertsError] = useState("");
  const [frontierPage, setFrontierPage] = useState(1);
  const [toolCatalogMap, setToolCatalogMap] = useState({});

  // Links & Controls secondary tab state
  const [frontierFilter, setFrontierFilter] = useState("all");
  const [busyAction, setBusyAction] = useState("");
  const [exportBusyFormat, setExportBusyFormat] = useState("");
  const [autoApproveForm, setAutoApproveForm] = useState({ enabled: false, spendingLimitCredits: 15, largeSpendThresholdCredits: 100 });
  const [aiSynthesis, setAiSynthesis] = useState(null);
  const [aiSynthesisBusy, setAiSynthesisBusy] = useState(false);

  const handleRunProjectSynthesis = async (force = false) => {
    if (!id || id === "new") return;
    setAiSynthesisBusy(true);
    setError("");
    try {
      const res = await analyzeIntelligenceProject(id, force);
      setAiSynthesis(res);
      setNotice(res.cached ? "Loaded cached project synthesis matching current evidence revision." : "Generated fresh project synthesis.");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Project synthesis could not be generated."));
    } finally {
      setAiSynthesisBusy(false);
    }
  };

  const [nowMs, setNowMs] = useState(() => Date.now());
  const chatBottomRef = useRef(null);
  const streamAbortRef = useRef(null);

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
        setEvidenceLayer(evRes.value);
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
          setEvidenceLayer(evRes.value);
          setEvidence(evRes.value.evidence);
          setDatasetProducts(Array.isArray(evRes.value?.products) ? evRes.value.products : []);
          setDatasetUptime(Array.isArray(evRes.value?.uptimeSummaries) ? evRes.value.uptimeSummaries : []);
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
      if (active) {
        setDocLoading(true);
        setDocError("");
      }
    });
    getIntelligenceDocument(id, selectedDocId)
      .then((res) => {
        if (active) setLoadedDocDetail(res.document || null);
      })
      .catch((err) => {
        const fallbackDoc = (data?.documents || []).find((d) => d._id === selectedDocId) || null;
        if (active) {
          setLoadedDocDetail(fallbackDoc);
          if (!fallbackDoc) {
            setDocError(extractIntelligenceApiError(err, "Failed to load document content."));
          }
        }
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
    setStreamingText("");
    setError("");
    setNotice("");
    if (!overrideText) setQuestion("");
    setLiveActivities([{ phase: "planning", label: "Analyzing objective & orchestrating tools...", status: "running", timestamp: new Date().toISOString() }]);
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl;
    let receivedStreamEvent = false;
    try {
      let res = null;
      try {
        res = await askIntelligenceAgentStream(
          id,
          { question: q, sessionId: session?._id || activeSessionId || null },
          {
            signal: abortCtrl.signal,
            onEvent: (eventName, payload) => {
              receivedStreamEvent = true;
              if (eventName === "phase" || eventName === "tool_start" || eventName === "tool_done") {
                setLiveActivities((prev) => [
                  ...prev.slice(-29),
                  {
                    phase: payload?.phase || "analyzing",
                    label: payload?.label || payload?.toolName || "Executing step...",
                    toolName: payload?.toolName,
                    status: eventName === "tool_done" ? (payload?.status || "completed") : "running",
                    timestamp: payload?.timestamp || new Date().toISOString(),
                  },
                ]);
              } else if (eventName === "delta" && payload?.delta) {
                setStreamingText((prev) => `${prev}${payload.delta}`);
              } else if (eventName === "approval_required" && payload?.approval) {
                setNotice(`Approval requested: ${payload.approval.title} (${payload.approval.estimatedCredits} credits).`);
              }
            },
          }
        );
      } catch (streamErr) {
        if (abortCtrl.signal.aborted || streamErr?.name === "AbortError") {
          throw streamErr;
        }
        if (!receivedStreamEvent) {
          res = await askIntelligenceAgent(id, {
            question: q,
            sessionId: session?._id || activeSessionId || null,
          });
        } else {
          throw streamErr;
        }
      }
      if (res?.session?._id) setActiveSessionId(res.session._id);
      setStreamingText("");
      await loadWorkspace(res?.session?._id || activeSessionId);
    } catch (err) {
      if (err?.name !== "AbortError") {
        setError(extractIntelligenceApiError(err, "AI agent request failed."));
      }
      setStreamingText("");
      await loadWorkspace();
    } finally {
      if (streamAbortRef.current === abortCtrl) streamAbortRef.current = null;
      setSendingAsk(false);
    }
  };

  const handleStopGeneration = async () => {
    try {
      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
        streamAbortRef.current = null;
      }
      await cancelAgentGeneration(id, session?._id || activeSessionId || null);
      setNotice("Stop signal sent to agent.");
      setStreamingText("");
      setSendingAsk(false);
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Could not cancel generation."));
    }
  };

  const handleVerifyAi = async () => {
    setVerifyingAi(true);
    setError("");
    try {
      const res = await verifyAiProviderConnection();
      setVerifiedAiStatus(res.verification || null);
      if (res.verification?.ok) {
        setNotice(`AI Provider verified: ${res.verification.provider} (${res.verification.model}) in ${res.verification.latencyMs ?? 0}ms.`);
      } else {
        setNotice(
          res.verification?.error?.message ||
          res.verification?.validation?.errors?.[0] ||
          "External AI provider is not connected; local deterministic engine active."
        );
      }
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "AI connection verification failed."));
    } finally {
      setVerifyingAi(false);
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

  const loadAlerts = useCallback(async () => {
    setAlertsLoading(true);
    setAlertsError("");
    try {
      const res = await getIntelligenceAlerts({ limit: 40 });
      setAlertsData(res || { signals: [], notifications: [], unreadCount: 0 });
    } catch (err) {
      setAlertsError(extractIntelligenceApiError(err, "Failed to load alerts."));
    } finally {
      setAlertsLoading(false);
    }
  }, []);

  const loadComparison = useCallback(async (baselineId = compareProjectId) => {
    if (!id) return;
    setCompareBusy(true);
    setCompareError("");
    try {
      const res = await compareProjectSources(id, baselineId);
      setDocComparison(res?.comparison || res || null);
      if (res?.changes) setHistoricalChanges(res.changes);
    } catch (err) {
      setCompareError(extractIntelligenceApiError(err, "Comparison request failed."));
    } finally {
      setCompareBusy(false);
    }
  }, [id, compareProjectId]);

  useEffect(() => {
    if (!id || id === "new") return undefined;
    let active = true;
    listIntelligenceProjects({ status: "all" })
      .then((res) => {
        if (active) setOtherProjects(Array.isArray(res?.projects) ? res.projects : []);
      })
      .catch(() => {});
    Promise.resolve().then(() => {
      if (active) void loadAlerts();
    });
    return () => {
      active = false;
    };
  }, [id, loadAlerts]);

  const handleSaveSchedule = async (payload) => {
    setBusyAction("save_schedule");
    setError("");
    try {
      await updateProjectSchedule(id, payload);
      setNotice(payload.collectionFrequencyMinutes
        ? `Schedule updated (every ${payload.collectionFrequencyMinutes} mins).`
        : "Recurring schedule paused.");
      await loadWorkspace();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to update investigation schedule."));
    } finally {
      setBusyAction("");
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

  const statusLabel = (() => {
    const raw = String(project?.status || "").trim();
    if (!raw) return "Active";
    return raw.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
  })();

  const starterCards = (() => {
    const meta = [
      { title: "Compare & Extract Prices", desc: "Analyze prices, key facts, and conflicting claims across sources", icon: Sparkles },
      { title: "Build Metric Breakdown", desc: "Compute price spread and generate visual comparison charts", icon: BarChart2 },
      { title: "Audit Coverage Gaps", desc: "Check missing evidence and prioritize next links to inspect", icon: CheckCircle2 },
      { title: "Generate PDF Research Brief", desc: "Compile a structured 12-section executive report from findings", icon: FileText },
    ];
    return promptStarters.map((prompt, idx) => ({
      prompt,
      title: meta[idx]?.title || `Research Task ${idx + 1}`,
      desc: meta[idx]?.desc || prompt,
      icon: meta[idx]?.icon || Sparkles,
    }));
  })();

  return (
    <ClientLayout pageTitle={project.title || "Research Workspace"} pageSubtitle={project.objective || "Distributed AI Web Intelligence"}>
    <div className="ns-ai-page" style={{ gap: 12 }}>
      {/* Slim Claude / ChatGPT / Gemini Workspace Chrome */}
      <div className="ns-llm-chrome">
        <div className="ns-llm-topbar">
          <div className="ns-llm-title-group">
            <Link to="/client/intelligence" className="ns-llm-icon-btn" title="Back to Intelligence Hub">
              <ArrowLeft size={16} />
            </Link>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h1 style={{ margin: 0, fontSize: "1.06rem", fontWeight: 650, letterSpacing: "-0.015em", color: "#f8fafc" }}>
                  {project.title}
                </h1>
                <span className={`ns-ai-chip ${project.status === "completed" ? "emerald" : project.status === "failed" ? "danger" : "cyan"}`} style={{ padding: "2px 9px", fontSize: "0.7rem", fontWeight: 600 }}>
                  {statusLabel}
                </span>
              </div>
              <div className="ns-llm-subline">
                <span><Globe size={11} style={{ verticalAlign: "-1px", marginRight: 3 }} />{project.targetRegion}</span>
                <span className="ns-llm-dot-sep">·</span>
                <span>{project.spentCredits ?? 0}/{project.maxCreditBudget} cr</span>
                <span className="ns-llm-dot-sep">·</span>
                <span>{documents.length} {documents.length === 1 ? "doc" : "docs"}</span>
                {data?.researchState && (
                  <>
                    <span className="ns-llm-dot-sep">·</span>
                    <span title={formatResearchState(data.researchState).detail}>
                      {formatResearchState(data.researchState).label}
                    </span>
                  </>
                )}
                <span className="ns-llm-dot-sep">·</span>
                <span title={aiDisclosure.detail || aiDisclosure.label} style={{ color: aiHealth?.externalConfigured ? "#6ee7b7" : "#fcd34d" }}>
                  {aiHealth?.externalConfigured ? (aiHealth.model || aiHealth.provider) : "Local Engine"}
                </span>
                <span className="ns-llm-dot-sep">·</span>
                <span>{isConnected ? "Live" : "Polling"}</span>
                {verifiedAiStatus && (
                  <>
                    <span className="ns-llm-dot-sep">·</span>
                    <span style={{ color: verifiedAiStatus.ok ? "#6ee7b7" : "#fcd34d" }}>
                      {verifiedAiStatus.ok ? `Verified (${verifiedAiStatus.latencyMs ?? 0}ms)` : "AI Offline"}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="ns-ai-pill-row">
            <Link
              to={`/client/agent?importProjectId=${encodeURIComponent(project._id)}`}
              className="ns-ai-btn secondary sm"
              style={{ textDecoration: "none" }}
              title="Open this project in the Universal AI Agent alongside any other project"
            >
              <Sparkles size={14} /> Universal AI Agent
            </Link>
            {mainView === "assistant" && (
              <button
                type="button"
                className={`ns-ai-btn ${drawerOpen ? "primary" : "secondary"} sm`}
                onClick={() => setDrawerOpen((v) => !v)}
                title="Toggle live activity, sources, plan & exports panel"
              >
                {drawerOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                <span>
                  Context ({evidence.length || documents.length} {(evidence.length || documents.length) === 1 ? "doc" : "docs"}
                  {frontierStats.discovered + frontierStats.selected > 0 ? ` · ${frontierStats.discovered + frontierStats.selected} queued` : ""})
                </span>
              </button>
            )}
            <button type="button" className="ns-llm-icon-btn" onClick={() => loadWorkspace()} title="Refresh workspace">
              <RefreshCw size={14} />
            </button>
          </div>
        </div>

        {/* Focused Primary Navigation + More Overflow Menu */}
        <div className="ns-llm-nav-wrap">
          <nav className="ns-llm-nav" aria-label="Workspace views">
            {[
              { id: "assistant", label: "AI Chat", icon: Sparkles },
              { id: "overview", label: "Overview", icon: Cpu },
              { id: "reader", label: `Evidence (${documents.length})`, icon: BookOpen },
              { id: "report", label: "Report", icon: FileText },
              { id: "controls", label: `Links (${frontier.length})`, icon: Layers },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`ns-llm-nav-tab ${mainView === tab.id ? "active" : ""}`}
                  onClick={() => {
                    setMainView(tab.id);
                    setMoreMenuOpen(false);
                  }}
                >
                  <Icon size={13} /> {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="ns-llm-more-wrap">
            {(() => {
              const secondaryTabs = [
                { id: "progress", label: "Progress", icon: Activity },
                { id: "services", label: `Services (${tasks.length})`, icon: Wrench },
                { id: "findings", label: "Findings", icon: CheckCircle2 },
                { id: "alerts", label: `Alerts (${(alertsData?.signals || []).length})`, icon: AlertTriangle },
                { id: "history", label: `History (${sessionsList.length})`, icon: RotateCcw },
                { id: "historical", label: "Historical Compare", icon: RefreshCw },
              ];
              const activeSecondary = secondaryTabs.find((t) => t.id === mainView);
              return (
                <>
                  <button
                    type="button"
                    className={`ns-llm-nav-tab ${activeSecondary ? "active" : ""}`}
                    onClick={() => setMoreMenuOpen((v) => !v)}
                    aria-expanded={moreMenuOpen}
                  >
                    <MoreHorizontal size={14} />
                    <span>{activeSecondary ? activeSecondary.label : "More"}</span>
                    <ChevronDown size={12} />
                  </button>
                  {moreMenuOpen && (
                    <div className="ns-llm-more-menu" role="menu">
                      {secondaryTabs.map((item) => {
                        const ItemIcon = item.icon;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            className={`ns-llm-more-item ${mainView === item.id ? "active" : ""}`}
                            onClick={() => {
                              setMainView(item.id);
                              setMoreMenuOpen(false);
                            }}
                          >
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                              <ItemIcon size={13} />
                              {item.label}
                            </span>
                          </button>
                        );
                      })}
                      <div className="ns-llm-more-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        className="ns-llm-more-item"
                        disabled={verifyingAi}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          handleVerifyAi();
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          <Cpu size={13} />
                          {verifyingAi ? "Checking AI Provider..." : "Verify AI Connection"}
                        </span>
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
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
            <button
              type="button"
              className="ns-ai-btn secondary sm"
              disabled={busyAction === app._id}
              onClick={() => handleApprovalAction(app._id, "cancel")}
            >
              Cancel
            </button>
          </div>
        </div>
      ))}

      {mainView === "overview" && (
        <OverviewTab
          project={project}
          frontierStats={frontierStats}
          documents={documents}
          exportsList={exportsList}
          researchState={data?.researchState}
          onSaveSchedule={handleSaveSchedule}
          busyAction={busyAction}
          onNavigate={setMainView}
          onGenerateExport={handleGenerateExport}
        />
      )}

      {mainView === "progress" && (
        <ProgressTab
          project={project}
          frontierStats={frontierStats}
          pendingApprovals={pendingApprovals}
          liveActivities={liveActivities}
          tasks={tasks}
        />
      )}

      {mainView === "services" && (
        <ServicesTab tasks={tasks} evidenceLayer={evidenceLayer} />
      )}

      {mainView === "findings" && (
        <FindingsTab
          mergedReportAnalysis={mergedReportAnalysis}
          latestAssistantMsg={latestAssistantMsg}
          evidenceLayer={evidenceLayer}
          onNavigate={setMainView}
        />
      )}

      {mainView === "alerts" && (
        <AlertsTab
          alertsData={alertsData}
          alertsLoading={alertsLoading}
          alertsError={alertsError}
          onRefresh={loadAlerts}
          onMarkRead={async (nid) => {
            try {
              await markClientNotificationRead(nid);
              await loadAlerts();
            } catch (err) {
              setAlertsError(extractIntelligenceApiError(err, "Could not mark notification as read."));
            }
          }}
        />
      )}

      {mainView === "history" && (
        <HistoryTab
          sessionsList={sessionsList}
          approvals={approvals}
          onSelectSession={(sid) => {
            setActiveSessionId(sid);
            setMainView("assistant");
            void loadWorkspace(sid);
          }}
        />
      )}

      {mainView === "historical" && (
        <HistoricalTab
          projectId={id}
          otherProjects={otherProjects}
          compareProjectId={compareProjectId}
          onChangeCompareProjectId={setCompareProjectId}
          onRunCompare={() => loadComparison(compareProjectId)}
          compareBusy={compareBusy}
          compareError={compareError}
          docComparison={docComparison}
          historicalChanges={historicalChanges}
        />
      )}

      {/* VIEW 1: PRIMARY CLAUDE / CHATGPT / GEMINI CONVERSATIONAL WORKSPACE */}
      {mainView === "assistant" && (
        <div className={`ns-llm-stage ${drawerOpen ? "with-drawer" : ""}`}>
          <section className="ns-llm-chat-canvas">
            {/* Compact Top Chat Session Bar */}
            <div className="ns-llm-chat-bar">
              <div className="ns-ai-pill-row">
                <select
                  className="ns-hub-pill-select"
                  style={{ height: 32, fontSize: "0.8rem" }}
                  value={session?._id || ""}
                  onChange={(e) => {
                    setActiveSessionId(e.target.value);
                    loadWorkspace(e.target.value);
                  }}
                >
                  {sessionsList.length === 0 ? (
                    <option value="">New Research Thread</option>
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
                  style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                  disabled={busyAction === "new_thread"}
                  onClick={handleNewThread}
                >
                  <Plus size={13} /> New Chat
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

              <div className="ns-ai-pill-row" style={{ fontSize: "0.75rem", color: "#8b949e" }}>
                {frontierStats.queuedOrRunning > 0 && (
                  <span className="ns-ai-chip cyan" style={{ padding: "2px 8px", fontSize: "0.72rem" }}>
                    {frontierStats.queuedOrRunning} running
                  </span>
                )}
                {session?.usageSummary?.totalTokens > 0 && (
                  <span>
                    {session.usageSummary.totalTokens.toLocaleString()} tok (~${session.usageSummary.estimatedCostUsd})
                  </span>
                )}
              </div>
            </div>

            {/* Clean Editorial Scroll Stream */}
            <div className="ns-llm-feed">
              <div className="ns-llm-stream-col">
                {messages.length === 0 && (
                  <div className="ns-llm-welcome">
                    <div className="ns-llm-welcome-badge">
                      <Sparkles size={20} color="#10b981" />
                    </div>
                    <h2>How can I research &ldquo;{project.title}&rdquo;?</h2>
                    <p>
                      {aiHealth?.externalConfigured
                        ? `${aiHealth.model || aiHealth.provider} ready · ${documents.length} ${documents.length === 1 ? "source" : "sources"} indexed${frontierStats.discovered + frontierStats.selected > 0 ? ` · ${frontierStats.discovered + frontierStats.selected} queued links` : ""}`
                        : (aiHealth?.capabilities?.limitation || "Local deterministic research synthesis is active over your stored evidence.")}
                    </p>
                    <div className="ns-llm-starters-grid">
                      {starterCards.map((card) => {
                        const CardIcon = card.icon;
                        return (
                          <button
                            key={card.prompt}
                            type="button"
                            className="ns-llm-starter-card"
                            onClick={() => handleSendQuestion(card.prompt)}
                          >
                            <span className="ns-llm-starter-title">
                              <CardIcon size={14} color="#10b981" />
                              {card.title}
                            </span>
                            <span className="ns-llm-starter-desc">{card.desc}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {messages.map((m, idx) => {
                  const isUser = m.role === "user";
                  const msgKey = m._id || String(idx);
                  const toolsOpen = Boolean(expandedToolsMap[msgKey]);
                  const toolList = m.toolCalls || [];
                  const analysis = m.structuredAnalysis || {};
                  if (isUser) {
                    return (
                      <div key={msgKey} className="ns-llm-turn-user">
                        {m.content}
                      </div>
                    );
                  }
                  return (
                    <div key={msgKey} className="ns-llm-turn-assistant">
                      <div className="ns-llm-assistant-head">
                        <span className="ns-llm-assistant-avatar">
                          <Sparkles size={13} color="#10b981" />
                        </span>
                        <strong style={{ color: "#e2e8f0", fontSize: "0.84rem" }}>NetShare AI</strong>
                        <span className="ns-llm-dot-sep">·</span>
                        <span>
                          {m.providerMode === "local_deterministic"
                            ? "Deterministic Engine"
                            : (m.modelUsed || m.providerMode)}
                        </span>
                        {analysis.coverageScore != null && (
                          <>
                            <span className="ns-llm-dot-sep">·</span>
                            <span style={{ color: "#67e8f9" }}>{analysis.coverageScore}% coverage</span>
                          </>
                        )}
                        {m.stoppedEarly && (
                          <span className="ns-ai-chip danger" style={{ padding: "1px 7px", fontSize: "0.7rem" }}>
                            Stopped Early
                          </span>
                        )}
                      </div>

                      <div className="ns-llm-assistant-body">
                        {toolList.length > 0 && (
                          <div style={{ marginBottom: 10 }}>
                            <button
                              type="button"
                              className="ns-llm-thought-pill"
                              onClick={() => setExpandedToolsMap((prev) => ({ ...prev, [msgKey]: !prev[msgKey] }))}
                            >
                              {toolsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                              <Wrench size={12} />
                              <span>Analyzed {toolList.length} research step{toolList.length === 1 ? "" : "s"}</span>
                            </button>
                            {toolsOpen && (
                              <div className="ns-llm-steps-body">
                                {toolList.map((tc, tIdx) => (
                                  <div key={tIdx} className="ns-ai-tool-row" style={{ padding: "6px 8px", borderRadius: 8, background: "rgba(255,255,255,0.02)" }}>
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.8rem" }}>
                                        <strong style={{ color: "#e2e8f0" }}>{toolCatalogMap[tc.toolName]?.title || tc.toolName}</strong>
                                        {tc.durationMs != null && <span style={{ fontSize: "0.72rem", color: "#6e7681" }}>{tc.durationMs} ms</span>}
                                      </div>
                                      {tc.argsSummary && <div style={{ fontSize: "0.74rem", color: "#8b949e", wordBreak: "break-word" }}>Input: {tc.argsSummary}</div>}
                                      {tc.resultSummary && <div style={{ fontSize: "0.75rem", color: "#cbd5e1", wordBreak: "break-word" }}>Output: {tc.resultSummary}</div>}
                                    </div>
                                    <span className={`ns-ai-chip ${tc.status === "blocked" || tc.status === "failed" ? "danger" : tc.status === "awaiting_approval" ? "warn" : "emerald"}`} style={{ padding: "2px 7px", fontSize: "0.7rem" }}>
                                      {tc.status}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <IntelligenceMarkdownRenderer
                          content={m.content}
                          onCitationClick={(ref) => {
                            const matchedDoc = m.citations?.find((c, ci) => (c.ref || `S${ci + 1}`) === ref);
                            if (matchedDoc?.documentId) {
                              setSelectedDocId(matchedDoc.documentId);
                              setMainView("reader");
                            } else {
                              setSideTab("sources");
                              setDrawerOpen(true);
                            }
                          }}
                        />

                        {m.stoppedEarly && idx > 0 && messages[idx - 1]?.role === "user" && (
                          <div style={{ marginTop: 10 }}>
                            <button
                              type="button"
                              className="ns-ai-btn secondary sm"
                              disabled={sendingAsk}
                              onClick={() => handleSendQuestion(messages[idx - 1].content)}
                            >
                              <RotateCcw size={12} /> Retry Turn
                            </button>
                          </div>
                        )}

                        {Array.isArray(analysis.charts) &&
                          analysis.charts.map((ch, cIdx) => <ChartSpecCard key={cIdx} chart={ch} />)}

                        {Array.isArray(analysis.generatedExports) && analysis.generatedExports.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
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
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                            {analysis.clarifyingQuestions.map((cq, cqIdx) => (
                              <button
                                key={cqIdx}
                                type="button"
                                className="ns-hub-template-btn"
                                onClick={() => handleSendQuestion(cq)}
                              >
                                {cq}
                              </button>
                            ))}
                          </div>
                        )}

                        {Array.isArray(m.pendingApprovals) && m.pendingApprovals.length > 0 && (
                          <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                            {m.pendingApprovals.map((pa, paIdx) => {
                              const livePending = pendingApprovals.find((p) => String(p._id) === String(pa._id));
                              return (
                                <div key={pa._id || paIdx} className="ns-ai-approval-banner" style={{ padding: "10px 14px" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.82rem" }}>
                                    <Clock size={14} color="#fcd34d" />
                                    <span><strong>{pa.title || pa.actionType}</strong> · {pa.estimatedCredits ?? 0} credits</span>
                                  </div>
                                  {livePending && (
                                    <div className="ns-ai-pill-row">
                                      <button type="button" className="ns-ai-btn primary sm" disabled={busyAction === livePending._id} onClick={() => handleApprovalAction(livePending._id, "approve")}>Approve</button>
                                      <button type="button" className="ns-ai-btn danger sm" disabled={busyAction === livePending._id} onClick={() => handleApprovalAction(livePending._id, "reject")}>Reject</button>
                                      <button type="button" className="ns-ai-btn secondary sm" disabled={busyAction === livePending._id} onClick={() => handleApprovalAction(livePending._id, "cancel")}>Cancel</button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {Array.isArray(m.citations) && m.citations.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
                            {m.citations.slice(0, 6).map((c, cIdx) => (
                              <a
                                key={cIdx}
                                href={c.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ns-hub-template-btn"
                                style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 5, maxWidth: 250, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                                title={`${c.title} (${c.url})`}
                              >
                                <Link2 size={11} color="#38bdf8" />
                                <span>[{cIdx + 1}] {c.title || c.url}</span>
                              </a>
                            ))}
                          </div>
                        )}

                        <div className="ns-llm-msg-footer">
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            {m.usage?.promptTokens > 0 && (
                              <span>{(m.usage.promptTokens + m.usage.completionTokens).toLocaleString()} tokens</span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="ns-llm-copy-btn"
                            onClick={() => {
                              if (navigator.clipboard) {
                                navigator.clipboard.writeText(m.content || "");
                                setCopiedMsgKey(msgKey);
                                window.setTimeout(() => setCopiedMsgKey(""), 1800);
                              }
                            }}
                          >
                            {copiedMsgKey === msgKey ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                            <span>{copiedMsgKey === msgKey ? "Copied" : "Copy"}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {(sendingAsk || session?.runStatus === "running" || session?.runStatus === "collecting") && (
                  <div className="ns-llm-turn-assistant">
                    <div className="ns-llm-assistant-head">
                      <span className="ns-llm-assistant-avatar">
                        <span className="ns-ai-thinking-dot" />
                      </span>
                      <strong style={{ color: "#e2e8f0", fontSize: "0.84rem" }}>
                        {session?.runStatus === "collecting"
                          ? "Android nodes collecting approved pages..."
                          : (streamingText ? "Writing response..." : "Researching & analyzing evidence...")}
                      </strong>
                    </div>
                    <div className="ns-llm-assistant-body">
                      {!streamingText && (
                        <div style={{ fontSize: "0.82rem", color: "#8b949e", marginBottom: 6 }}>
                          {liveActivities[liveActivities.length - 1]?.label || "Executing tools and verifying sources..."}
                        </div>
                      )}
                      {streamingText && <IntelligenceMarkdownRenderer content={streamingText} />}
                    </div>
                  </div>
                )}
                <div ref={chatBottomRef} />
              </div>
            </div>

            {/* Anchored Pill Composer */}
            <div className="ns-llm-composer-area">
              <div className="ns-llm-composer-pill">
                <textarea
                  className="ns-llm-composer-input"
                  rows={2}
                  placeholder="Ask NetShare AI anything, compare sources, or inspect a URL..."
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSendQuestion();
                    }
                  }}
                />
                <div className="ns-llm-composer-actions">
                  <div className="ns-ai-pill-row" style={{ gap: 6 }}>
                    {frontierStats.discovered + frontierStats.selected > 0 && (
                      <button
                        type="button"
                        className="ns-hub-template-btn"
                        disabled={Boolean(busyAction)}
                        onClick={() => handleRequestCollection(project.collectionMode === "automatic" ? "automatic" : "controlled")}
                        title="Approve & dispatch node collection for queued URLs"
                      >
                        <Play size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                        Collect Batch ({frontierStats.discovered + frontierStats.selected})
                      </button>
                    )}
                    {messages.length > 0 && promptStarters[0] && (
                      <button
                        type="button"
                        className="ns-hub-template-btn"
                        onClick={() => handleSendQuestion(promptStarters[0])}
                      >
                        {promptStarters[0].length > 48 ? `${promptStarters[0].slice(0, 45)}...` : promptStarters[0]}
                      </button>
                    )}
                  </div>

                  <div className="ns-ai-pill-row" style={{ gap: 10 }}>
                    <span style={{ fontSize: "0.74rem", color: "#6e7681" }}>
                      {aiHealth?.externalConfigured ? aiHealth.model : "Local Engine"} · 0 node cr for analysis
                    </span>
                    {sendingAsk || session?.runStatus === "running" ? (
                      <button
                        type="button"
                        className="ns-llm-send-circle stop"
                        onClick={handleStopGeneration}
                        title="Stop generation"
                        aria-label="Stop generation"
                      >
                        <Square size={14} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ns-llm-send-circle"
                        disabled={!question.trim()}
                        onClick={() => handleSendQuestion()}
                        title="Send message"
                        aria-label="Send message"
                      >
                        <ArrowUp size={16} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Collapsible Context & Sources Drawer */}
          {drawerOpen && (
          <aside className="ns-llm-drawer">
            <div style={{ padding: 2 }}>
              <div className="ns-ai-tabbar" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "results" ? "active" : ""}`}
                  onClick={() => setSideTab("results")}
                >
                  <Activity size={13} /> Activity
                </button>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "sources" ? "active" : ""}`}
                  onClick={() => setSideTab("sources")}
                >
                  <FileText size={13} /> Sources ({evidence.length || documents.length})
                </button>
                <button
                  type="button"
                  className={`ns-ai-tab ${sideTab === "exports" ? "active" : ""}`}
                  onClick={() => setSideTab("exports")}
                >
                  <Download size={13} /> Exports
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
          )}
        </div>
      )}

      {/* VIEW 2: SECONDARY SOURCES & FULL READER VIEW / VISUAL PREVIEW */}
      {mainView === "reader" && (
        <div className="ns-ai-reader-grid">
          <div className="ns-ai-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong>Collected Sources ({documents.length})</strong>
            <form
              style={{ display: "flex", gap: 6 }}
              onSubmit={async (e) => {
                e.preventDefault();
                setDocSearchError("");
                if (!docSearchQuery.trim()) { setDocSearchHits(null); return; }
                try {
                  const res = await searchProjectCollection(id, docSearchQuery.trim());
                  setDocSearchHits(res?.matches || res?.results || []);
                } catch (err) {
                  setDocSearchError(extractIntelligenceApiError(err, "Document search failed."));
                  setDocSearchHits([]);
                }
              }}
            >
              <input
                type="search"
                value={docSearchQuery}
                onChange={(e) => {
                  setDocSearchQuery(e.target.value);
                  if (!e.target.value.trim()) {
                    setDocSearchHits(null);
                    setDocSearchError("");
                  }
                }}
                placeholder="Search across all collected docs..."
                style={{ flex: 1, background: "rgba(2,6,23,0.65)", border: "1px solid var(--ns-border)", borderRadius: 8, padding: "6px 10px", color: "#fff", fontSize: "0.8rem" }}
              />
              <button type="submit" className="ns-ai-btn secondary sm">Find</button>
            </form>
            {docSearchError && (
              <div style={{ fontSize: "0.78rem", color: "#fecaca", background: "rgba(239,68,68,0.14)", padding: "6px 8px", borderRadius: 8 }}>
                {docSearchError}
              </div>
            )}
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
            {docError && (
              <div style={{ padding: 10, marginBottom: 10, borderRadius: 8, background: "rgba(239,68,68,0.14)", color: "#fecaca", fontSize: "0.84rem" }}>
                {docError}
              </div>
            )}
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
                  task={{
                    _id: loadedDocDetail?._id,
                    targetUrl: loadedDocDetail?.finalUrl || loadedDocDetail?.sourceUrl,
                  }}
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
                p.formattedPrice || (p.numericPrice != null ? `${p.currency || ""} ${p.numericPrice}`.trim() : (p.priceText || "N/A")),
                p.discountPercent != null ? `-${p.discountPercent}%` : "—",
                p.stockStatus || p.availability || "Unknown",
                p.sourceUrl || "",
              ]),
            }
          : rep.comparisonTable;
        const fallbackCharts = (rep.charts || []).length > 0
          ? rep.charts
          : (() => {
              const groups = new Map();
              for (const p of datasetProducts) {
                if (!Number.isFinite(Number(p.numericPrice))) continue;
                const curr = String(p.currency || "UNKNOWN").toUpperCase();
                if (!groups.has(curr)) groups.set(curr, []);
                groups.get(curr).push(p);
              }
              const charts = [];
              for (const [curr, items] of groups.entries()) {
                if (items.length >= 2) {
                  charts.push({
                    title: groups.size > 1 ? `Stored Product Price Comparison (${curr})` : "Stored Product Price Comparison",
                    unit: curr === "UNKNOWN" ? "" : curr,
                    items: items.slice(0, 8).map(p => ({ label: p.productName, value: Number(p.numericPrice) })),
                  });
                }
              }
              return charts;
            })();
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="ns-ai-card">
              <div className="ns-ai-header-row" style={{ marginBottom: 8 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Structured Intelligence Report (12 Core Sections + Telemetry)</h2>
                  <p style={{ margin: "2px 0 0", fontSize: "0.82rem", color: "var(--ns-muted)" }}>
                    Evidence-grounded analysis synthesized from distributed NetShare nodes and monitors (0 node credits charged for report viewing/export).
                  </p>
                </div>
                <div className="ns-ai-pill-row">
                  <button
                    type="button"
                    className="ns-ai-btn primary sm"
                    disabled={aiSynthesisBusy || documents.length === 0}
                    onClick={() => handleRunProjectSynthesis(Boolean(aiSynthesis))}
                  >
                    <Sparkles size={12} /> {aiSynthesisBusy ? "Synthesizing..." : (aiSynthesis ? "Refresh Synthesis" : "Synthesize Findings")}
                  </button>
                  <button
                    type="button"
                    className="ns-ai-btn secondary sm"
                    disabled={compareBusy}
                    onClick={() => loadComparison(compareProjectId)}
                  >
                    {compareBusy ? "Comparing..." : "Compare All Sources"}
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
              {(aiSynthesis?.analysis || project.aiAnalysisCache?.summary) && (() => {
                const synth = aiSynthesis?.analysis || project.aiAnalysisCache?.summary;
                return (
                  <div style={{ marginTop: 12, padding: 12, borderRadius: 10, background: "rgba(15,23,42,0.55)", border: "1px solid var(--ns-border)", display: "grid", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <strong style={{ fontSize: "0.88rem" }}>Project-Wide Objective Synthesis</strong>
                      <span className="ns-ai-chip cyan">
                        {aiSynthesis?.cached ? "Cached revision" : (synth.mode || "grounded")} · {(synth.citations || []).length} sources
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: "0.84rem", color: "#e2e8f0" }}>{synth.executiveSummary}</p>
                    {Array.isArray(synth.keyFindings) && synth.keyFindings.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.82rem", color: "#cbd5e1", display: "grid", gap: 4 }}>
                        {synth.keyFindings.slice(0, 6).map((kf, idx) => (
                          <li key={idx}>
                            {kf.finding || String(kf)}
                            {kf.sourceUrl && (
                              <> — <a href={kf.sourceUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#7dd3fc" }}>{kf.sourceTitle || kf.sourceUrl}</a></>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </div>

            {(latestAssistantMsg || documents.length > 0 || datasetProducts.length > 0) && (
              <div className="ns-ai-report-grid">
                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>1. Executive Summary</h3>
                  <p style={{ margin: 0, fontSize: "0.86rem", color: "#e2e8f0" }}>
                    {rep.executiveSummary || `Collected ${documents.length} source document(s) and ${datasetProducts.length} normalized product record(s) for "${project.title}".`}
                  </p>
                </div>

                <div className="ns-ai-card">
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>2. Investigation Objective &amp; 3. Methodology</h3>
                  <div style={{ fontSize: "0.83rem", color: "#cbd5e1", display: "grid", gap: 4 }}>
                    <div><strong>Objective:</strong> {rep.researchObjective?.objective || project.objective}</div>
                    <div><strong>Seed URL:</strong> {rep.researchObjective?.startUrl || project.startUrl}</div>
                    <div><strong>Region &amp; Collection Mode:</strong> {rep.researchObjective?.targetRegion || project.targetRegion} · {rep.researchObjective?.collectionMode || project.collectionMode} (max {project.maxPages} pages, {project.maxCreditBudget} cr)</div>
                    <div><strong>AI &amp; Cost Governance:</strong> Category B synthesis runs on stored client evidence with 0 node credits deducted.</div>
                    <div><strong>Collection Timestamps:</strong> Created {project.createdAt ? new Date(project.createdAt).toLocaleString() : "N/A"} · Latest capture {project.lastCollectionAt ? new Date(project.lastCollectionAt).toLocaleString() : "Pending"}</div>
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
                  {Array.isArray(rep.numericMetrics) && rep.numericMetrics.length > 0 ? (
                    <div style={{ fontSize: "0.84rem", display: "grid", gap: 4 }}>
                      {rep.numericMetrics.slice(0, 6).map((m, i) => (
                        <div key={i}><strong>{m.label}:</strong> {m.value}</div>
                      ))}
                    </div>
                  ) : rep.numericMetrics?.valid ? (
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
                    {cross.performance?.length > 0 && <div><strong>Performance Tasks:</strong> {cross.performance.length}</div>}
                    {cross.accessibility?.length > 0 && <div><strong>Accessibility Scans:</strong> {cross.accessibility.length}</div>}
                    {cross.localization?.length > 0 && <div><strong>Localization Scans:</strong> {cross.localization.length}</div>}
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
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>11. Risks, Opportunities &amp; Limitations ({rep.coverageScore ?? 0}% coverage)</h3>
                  {datasetProducts.some(p => Number(p.discountPercent) > 0) && (
                    <div style={{ fontSize: "0.82rem", color: "#6ee7b7", marginBottom: 6 }}>
                      <strong>Identified Opportunities:</strong>{" "}
                      {datasetProducts
                        .filter(p => Number(p.discountPercent) > 0)
                        .slice(0, 3)
                        .map(p => `${p.productName} (-${p.discountPercent}%)`)
                        .join(", ")}
                    </div>
                  )}
                  {(historicalChanges?.internalChanges || []).length > 0 && (
                    <div style={{ fontSize: "0.82rem", color: "#38bdf8", marginBottom: 6 }}>
                      <strong>Historical Deltas:</strong> {historicalChanges.internalChanges.length} URL(s) changed between re-collections.
                    </div>
                  )}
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
                  <h3 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>12. Collection Timestamps, Exports &amp; Actions</h3>
                  <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginBottom: 8 }}>
                    {documents.slice(0, 4).map((d, di) => (
                      <div key={di}>[{di + 1}] {d.title || d.finalUrl}: {new Date(d.executedAt || d.createdAt).toLocaleString()}</div>
                    ))}
                  </div>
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
                    <th>URL &amp; Title</th>
                    <th>Category</th>
                    <th>Depth</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFrontier.slice((frontierPage - 1) * 15, frontierPage * 15).map((item) => (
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
                        {(item.relevanceReason || item.linkPurpose) && (
                          <div style={{ fontSize: "0.72rem", color: "var(--ns-muted)", marginTop: 2 }}>
                            {item.linkPurpose ? `${item.linkPurpose}` : ""}{item.relevanceScore ? ` · score ${item.relevanceScore}` : ""}{item.relevanceReason ? ` · ${item.relevanceReason}` : ""}
                          </div>
                        )}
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
            <WorkspacePagination
              page={frontierPage}
              pageSize={15}
              totalItems={filteredFrontier.length}
              onChange={setFrontierPage}
            />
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
