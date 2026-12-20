import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Activity,
  ArrowUp,
  BarChart2,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  FolderKanban,
  FolderPlus,
  Globe,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  approveIntelligenceRequest,
  askUniversalAgent,
  askUniversalAgentStream,
  cancelUniversalAgent,
  createUniversalAgentSession,
  deleteUniversalAgentSession,
  downloadIntelligenceExport,
  exportUniversalAgentSession,
  generateProjectExport,
  getUniversalAgentSession,
  launchWorkflowPlan,
  listIntelligenceProjects,
  listUniversalAgentSessions,
  listWorkflowTemplates,
  rejectIntelligenceRequest,
  resumeUniversalAgent,
  updateAgentSessionPlan,
  updateUniversalAgentSession,
} from "../../api/intelligenceApi";
import { useSocket } from "../../context/socketState";
import IntelligenceMarkdownRenderer, { ChartSpecCard } from "../../components/client/IntelligenceMarkdownRenderer";
import {
  extractIntelligenceApiError,
  formatApprovalCountdown,
} from "./intelligenceView";
import ClientLayout from "../../layouts/ClientLayout";
import "./TaskDetails.css";
import "./IntelligenceWorkspace.css";

const PROVIDER_DISPLAY_NAMES = {
  gemini: "Gemini",
  groq: "Groq",
  cloudflare: "Cloudflare",
  cohere: "Cohere",
  openai: "OpenAI",
  openai_compatible: "OpenAI",
  openai_responses: "OpenAI",
  local_deterministic: "Local Engine",
};

const MODEL_PROVIDERS_ORDER = ["gemini", "groq", "cloudflare", "cohere"];

const UNIVERSAL_STARTERS = [
  {
    title: "Research a website",
    desc: "Collect and summarize content, structure, or public details from a website",
    prompt: "Help me research a website and outline what information I should collect first.",
    icon: Globe,
  },
  {
    title: "Compare product prices",
    desc: "Compare product prices, availability, and discounts across tracked sources",
    prompt: "Compare stored e-commerce prices, discounts, and availability in a clean table.",
    icon: BarChart2,
  },
  {
    title: "Analyze my projects",
    desc: "Synthesize findings across imported research projects and highlight gaps",
    prompt: "Analyze my imported research projects, summarize key findings, and highlight missing evidence.",
    icon: FolderKanban,
  },
  {
    title: "Check website performance",
    desc: "Review measured latency, regional uptime, SSL, and accessibility telemetry",
    prompt: "Summarize my latest website performance, regional uptime, and SSL status findings.",
    icon: Activity,
  },
];

const DEFAULT_VISIBLE_MESSAGES = 30;
const STREAM_FLUSH_INTERVAL_MS = 65;

const AgentMessageRow = memo(function AgentMessageRow({
  m,
  idx,
  stepsOpen,
  isCopied,
  asking,
  approvalBusyId,
  onToggleSteps,
  onRetryFromIndex,
  onCopyContent,
  onQuickFollowUp,
  onApprovalDecision,
}) {
  if (m.role === "user") {
    return (
      <div className="ns-llm-turn-user">
        {m.content}
      </div>
    );
  }

  const hasFailedTool = Array.isArray(m.toolCalls) && m.toolCalls.some((tc) => tc.status === "failed");
  const showsUnavailable = Boolean(m.fallbackReason) || /AI service is temporarily unavailable/i.test(String(m.content || ""));

  return (
    <div className="ns-llm-turn-assistant">
      <div className="ns-llm-assistant-head">
        <span className="ns-llm-assistant-avatar">
          <Sparkles size={13} color="#10b981" />
        </span>
        <span style={{ fontWeight: 600, color: "var(--ps-text-primary, #e2e8f0)" }}>NetShare</span>
      </div>

      {Array.isArray(m.toolCalls) && m.toolCalls.length > 0 && (
        <div style={{ paddingLeft: 32 }}>
          <button
            type="button"
            className="ns-llm-thought-pill"
            onClick={() => onToggleSteps(idx)}
          >
            {stepsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>Execution details ({m.toolCalls.length} step{m.toolCalls.length === 1 ? "" : "s"})</span>
          </button>
          {stepsOpen && (
            <div className="ns-llm-steps-body">
              {m.toolCalls.map((tc, tIdx) => (
                <div key={tIdx} style={{ fontSize: "0.78rem", color: "var(--ps-text-muted, #94a3b8)" }}>
                  <strong style={{ color: "var(--ps-text-secondary, #cbd5e1)" }}>{tc.toolName}</strong> · {tc.status}
                  {tc.resultSummary ? ` — ${tc.resultSummary}` : ""}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="ns-llm-assistant-body">
        <IntelligenceMarkdownRenderer
          content={m.content}
          citations={m.citations || []}
        />

        {Array.isArray(m.structuredAnalysis?.charts) && m.structuredAnalysis.charts.length > 0 && (
          <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
            {m.structuredAnalysis.charts.map((chart, cIdx) => (
              <ChartSpecCard key={cIdx} spec={chart} />
            ))}
          </div>
        )}

        {Array.isArray(m.pendingApprovals) && m.pendingApprovals.some((a) => a.status === "pending") && (
          <div style={{ marginTop: 12, padding: "10px 14px", borderRadius: 10, background: "rgba(245, 158, 11, 0.08)", border: "1px solid rgba(245, 158, 11, 0.25)" }}>
            <strong style={{ fontSize: "0.82rem", color: "#fde68a" }}>Authorization Required</strong>
            {m.pendingApprovals.filter((a) => a.status === "pending").map((pa) => (
              <div key={pa._id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 8, fontSize: "0.82rem" }}>
                <span>{pa.title} ({pa.estimatedCredits ?? 0} credits)</span>
                <div className="ns-ai-pill-row">
                  <button type="button" className="ns-ai-btn primary sm" disabled={approvalBusyId === pa._id} onClick={() => onApprovalDecision(pa._id, "approve")}>Approve</button>
                  <button type="button" className="ns-ai-btn secondary sm" disabled={approvalBusyId === pa._id} onClick={() => onApprovalDecision(pa._id, "reject")}>Reject</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {Array.isArray(m.structuredAnalysis?.clarifyingQuestions) && m.structuredAnalysis.clarifyingQuestions.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
            {m.structuredAnalysis.clarifyingQuestions.slice(0, 4).map((fq, fIdx) => (
              <button
                key={fIdx}
                type="button"
                className="ns-hub-template-btn"
                disabled={asking}
                onClick={() => onQuickFollowUp(fq)}
              >
                {fq}
              </button>
            ))}
          </div>
        )}

        <div className="ns-llm-msg-footer">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {m.modelUsed && (
              <span className="ns-llm-model-meta">
                {PROVIDER_DISPLAY_NAMES[m.providerMode] || m.providerMode || "AI"}
                {m.providerMode !== "local_deterministic" ? ` · ${m.modelUsed}` : ""}
              </span>
            )}
            {Array.isArray(m.citations) && m.citations.length > 0 && (
              <span>
                {`${m.citations.length} source${m.citations.length === 1 ? "" : "s"} cited`}
              </span>
            )}
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {(hasFailedTool || showsUnavailable) && (
              <button
                type="button"
                className="ns-llm-copy-btn"
                disabled={asking}
                onClick={() => onRetryFromIndex(idx)}
              >
                <RotateCcw size={12} /> Retry
              </button>
            )}
            <button
              type="button"
              className="ns-llm-copy-btn"
              onClick={() => onCopyContent(idx, m.content || "")}
            >
              {isCopied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

export default function UniversalAgentWorkspace() {
  const { sessionId: routeSessionId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { socket } = useSocket() || {};

  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(routeSessionId || "");
  const [sessionDetail, setSessionDetail] = useState(null);
  const [importedProjects, setImportedProjects] = useState([]);
  const [allProjects, setAllProjects] = useState([]);
  const [attachedResult, setAttachedResult] = useState(null);
  const [pendingApprovals, setPendingApprovals] = useState([]);

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth > 900
  );
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [threadSearch, setThreadSearch] = useState("");
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importFilter, setImportFilter] = useState("");
  const [selectedImportIds, setSelectedImportIds] = useState([]);
  const [renamingSessionId, setRenamingSessionId] = useState("");
  const [renameValue, setRenameValue] = useState("");

  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [livePhaseLabel, setLivePhaseLabel] = useState("");
  const [error, setError] = useState("");
  const [lastFailedPrompt, setLastFailedPrompt] = useState("");
  const [exportingFormat, setExportingFormat] = useState("");
  const [notice, setNotice] = useState("");
  const [approvalBusyId, setApprovalBusyId] = useState("");
  const [openStepsByIdx, setOpenStepsByIdx] = useState({});
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [aiHealth, setAiHealth] = useState(null);
  const [selectedModelChoice, setSelectedModelChoice] = useState("auto");
  const [visibleMessagesCap, setVisibleMessagesCap] = useState(DEFAULT_VISIBLE_MESSAGES);
  const [workflowTemplates, setWorkflowTemplates] = useState([]);
  const [workflowModalOpen, setWorkflowModalOpen] = useState(false);
  const [workflowSubmitting, setWorkflowSubmitting] = useState(false);
  const [workflowDraft, setWorkflowDraft] = useState({
    templateId: "website_health",
    objective: "",
    targetUrl: "",
    targetRegion: "Pakistan",
    maxEstimatedCredits: "",
  });
  const [editingPlan, setEditingPlan] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [planDraft, setPlanDraft] = useState({ targetUrlsText: "", regionsText: "", maxEstimatedCredits: "" });
  const [resumingAgent, setResumingAgent] = useState(false);
  const [liveActivityText, setLiveActivityText] = useState("");

  const abortRef = useRef(null);
  const sendingLockRef = useRef(false);
  const streamBufferRef = useRef("");
  const streamFlushTimerRef = useRef(null);
  const lastScrollAtRef = useRef(0);
  const lastSocketRefreshRef = useRef(0);
  const didBootWorkspaceRef = useRef(false);
  const threadEndRef = useRef(null);
  const optionsMenuRef = useRef(null);
  const didHandleQueryRef = useRef(false);
  const didAutoSendRef = useRef(false);

  const flushStreamBuffer = useCallback(() => {
    if (streamFlushTimerRef.current) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    setStreamingText(streamBufferRef.current);
  }, []);

  const scheduleStreamFlush = useCallback(() => {
    if (streamFlushTimerRef.current) return;
    streamFlushTimerRef.current = setTimeout(() => {
      streamFlushTimerRef.current = null;
      setStreamingText(streamBufferRef.current);
    }, STREAM_FLUSH_INTERVAL_MS);
  }, []);

  const upsertSidebarSession = useCallback((sess) => {
    if (!sess?._id) return;
    const msgArr = Array.isArray(sess.messages) ? sess.messages : [];
    const entry = {
      _id: sess._id,
      title: sess.title,
      objective: sess.objective,
      scope: sess.scope || (sess.projectId ? "project" : "global"),
      projectId: sess.projectId || null,
      importedProjectIds: Array.isArray(sess.importedProjectIds) ? sess.importedProjectIds.map(String) : [],
      runStatus: sess.runStatus || "completed",
      messageCount: msgArr.length,
      lastMessagePreview: msgArr.length > 0 ? String(msgArr[msgArr.length - 1]?.content || "").slice(0, 120) : "",
      preferredProvider: sess.preferredProvider || "auto",
      preferredModel: sess.preferredModel || "auto",
      usageSummary: sess.usageSummary,
      updatedAt: sess.updatedAt || new Date().toISOString(),
      createdAt: sess.createdAt || new Date().toISOString(),
    };
    setSessions((prev) => [entry, ...prev.filter((item) => String(item._id) !== String(sess._id))]);
  }, []);

  const parseModelChoice = (choice) => {
    if (!choice || choice === "auto") {
      return { provider: "auto", model: "auto" };
    }
    const idx = choice.indexOf("::");
    if (idx === -1) return { provider: "auto", model: choice };
    return {
      provider: choice.slice(0, idx),
      model: choice.slice(idx + 2),
    };
  };

  const loadSessionsAndProjects = useCallback(async () => {
    try {
      const [sessRes, projRes, wfRes] = await Promise.all([
        listUniversalAgentSessions(),
        listIntelligenceProjects({ status: "all", sort: "activity" }).catch(() => ({ projects: [] })),
        listWorkflowTemplates().catch(() => ({ workflows: [] })),
      ]);
      const list = Array.isArray(sessRes?.sessions) ? sessRes.sessions : [];
      setSessions(list);
      if (sessRes?.aiHealth) setAiHealth(sessRes.aiHealth);
      setAllProjects(Array.isArray(projRes?.projects) ? projRes.projects : []);
      if (Array.isArray(wfRes?.workflows)) setWorkflowTemplates(wfRes.workflows);
      return list;
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load AI Agent workspace."));
      return [];
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadSessionDetail = useCallback(async (sid) => {
    if (!sid) {
      setSessionDetail(null);
      setPendingApprovals([]);
      setAttachedResult(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const res = await getUniversalAgentSession(sid);
      const sess = res?.session || null;
      setSessionDetail(sess);
      if (res?.aiHealth) setAiHealth(res.aiHealth);
      if (sess?.preferredProvider && sess?.preferredProvider !== "auto" && sess?.preferredModel && sess?.preferredModel !== "auto") {
        setSelectedModelChoice(`${sess.preferredProvider}::${sess.preferredModel}`);
      } else {
        setSelectedModelChoice("auto");
      }
      const imps = Array.isArray(res?.importedProjects) ? res.importedProjects : [];
      setImportedProjects(imps);
      setSelectedImportIds(imps.map((p) => String(p._id)));
      if (sess?.attachedResult?.serviceType && sess?.attachedResult?.targetId) {
        setAttachedResult(sess.attachedResult);
      } else {
        setAttachedResult(null);
      }
      setPendingApprovals(Array.isArray(res?.pendingApprovals) ? res.pendingApprovals : []);
      setError("");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load conversation."));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    const handleOutside = (e) => {
      if (optionsMenuRef.current && !optionsMenuRef.current.contains(e.target)) {
        setOptionsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  // Initial mount load (runs once instead of re-fetching sidebar + all projects on every route transition)
  useEffect(() => {
    let active = true;
    void (async () => {
      const list = await loadSessionsAndProjects();
      if (!active) return;
      didBootWorkspaceRef.current = true;

      const queryImportId = searchParams.get("importProjectId");
      const queryImportIds = searchParams.get("importProjectIds");
      const parsedImportIds = [
        ...(queryImportId ? [queryImportId] : []),
        ...(queryImportIds ? queryImportIds.split(",").map((s) => s.trim()).filter(Boolean) : []),
      ].filter((v, idx, arr) => arr.indexOf(v) === idx);
      const queryPrompt = searchParams.get("prompt");
      const queryServiceType = searchParams.get("serviceType");
      const queryTargetId = searchParams.get("targetId");
      const queryTargetLabel = searchParams.get("targetLabel");
      const shouldStartFresh = Boolean(location.state?.startNewSession);

      if (queryPrompt && active) {
        setQuestion(queryPrompt);
      }

      if ((parsedImportIds.length > 0 || (queryServiceType && queryTargetId) || shouldStartFresh) && !didHandleQueryRef.current) {
        didHandleQueryRef.current = true;
        try {
          const attachedPayload = queryServiceType && queryTargetId
            ? {
                serviceType: queryServiceType,
                targetId: queryTargetId,
                label: queryTargetLabel || queryServiceType.replace(/_/g, " "),
              }
            : undefined;
          const created = await createUniversalAgentSession({
            title: attachedPayload
              ? `${attachedPayload.label.slice(0, 60)}`
              : parsedImportIds.length > 1
                ? "Multi-Project Comparison Session"
                : queryPrompt
                  ? queryPrompt.slice(0, 60)
                  : "Project Analysis Session",
            importedProjectIds: parsedImportIds,
            ...(attachedPayload ? { attachedResult: attachedPayload } : {}),
          });
          if (!active) return;
          const sid = created?.session?._id;
          if (sid) {
            upsertSidebarSession(created.session);
            setActiveSessionId(sid);
            if (attachedPayload) setAttachedResult(attachedPayload);
            await loadSessionDetail(sid);
            ["importProjectId", "importProjectIds", "prompt", "serviceType", "targetId", "targetLabel"].forEach((k) => searchParams.delete(k));
            setSearchParams(searchParams, { replace: true });
            navigate(`/client/agent/${sid}`, { replace: true, state: location.state });
            return;
          }
        } catch (err) {
          if (active) setError(extractIntelligenceApiError(err, "Could not initialize conversation context."));
        }
      }

      if (routeSessionId) {
        setActiveSessionId(routeSessionId);
        await loadSessionDetail(routeSessionId);
      } else if (list.length > 0 && !activeSessionId) {
        setActiveSessionId(list[0]._id);
        await loadSessionDetail(list[0]._id);
      }
    })();
    return () => {
      active = false;
      if (abortRef.current) abortRef.current.abort();
      if (streamFlushTimerRef.current) {
        clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load newly selected route session only when routeSessionId changes after mount (and skip if already loaded)
  useEffect(() => {
    if (!didBootWorkspaceRef.current || !routeSessionId) return undefined;
    if (String(sessionDetail?._id || "") === String(routeSessionId)) return undefined;
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      setActiveSessionId(routeSessionId);
      setVisibleMessagesCap(DEFAULT_VISIBLE_MESSAGES);
      await loadSessionDetail(routeSessionId);
    })();
    return () => {
      active = false;
    };
  }, [routeSessionId, sessionDetail?._id, loadSessionDetail]);

  // Only run countdown tick when there is at least one pending approval
  useEffect(() => {
    if (pendingApprovals.length === 0) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [pendingApprovals.length]);

  useEffect(() => {
    if (!socket) return undefined;
    const onRefresh = () => {
      const now = Date.now();
      if (sendingLockRef.current || now - lastSocketRefreshRef.current < 1200) return;
      lastSocketRefreshRef.current = now;
      setLiveActivityText("");
      if (activeSessionId) void loadSessionDetail(activeSessionId);
    };
    const onActivity = (evt) => {
      if (!evt || (evt.sessionId && activeSessionId && String(evt.sessionId) !== String(activeSessionId))) return;
      const msg = evt.message || (evt.phase ? `Agent phase: ${String(evt.phase).replace(/_/g, " ")}` : "");
      if (msg) setLiveActivityText(msg);
    };
    socket.on("intelligence:updated", onRefresh);
    socket.on("intelligence:agent_resumed", onRefresh);
    socket.on("intelligence:agent_activity", onActivity);
    return () => {
      socket.off("intelligence:updated", onRefresh);
      socket.off("intelligence:agent_resumed", onRefresh);
      socket.off("intelligence:agent_activity", onActivity);
    };
  }, [socket, activeSessionId, loadSessionDetail]);

  useEffect(() => {
    if (!threadEndRef.current || typeof threadEndRef.current.scrollIntoView !== "function") return;
    const now = Date.now();
    if (asking && now - lastScrollAtRef.current < 180) return;
    lastScrollAtRef.current = now;
    threadEndRef.current.scrollIntoView({ behavior: "auto" });
  }, [sessionDetail?.messages?.length, streamingText, asking]);

  const closeSidebarOnMobile = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth <= 900) {
      setSidebarOpen(false);
    }
  }, []);

  const handleSelectSession = async (sid) => {
    setVisibleMessagesCap(DEFAULT_VISIBLE_MESSAGES);
    setActiveSessionId(sid);
    closeSidebarOnMobile();
    navigate(`/client/agent/${sid}`);
    await loadSessionDetail(sid);
  };

  const handleNewChat = async () => {
    setError("");
    setNotice("");
    closeSidebarOnMobile();
    try {
      const res = await createUniversalAgentSession({
        title: "New Chat",
        importedProjectIds: [],
      });
      const sid = res?.session?._id;
      if (sid) {
        setImportedProjects([]);
        setSelectedImportIds([]);
        setAttachedResult(null);
        setPendingApprovals([]);
        setActiveSessionId(sid);
        navigate(`/client/agent/${sid}`);
        await loadSessionsAndProjects();
        await loadSessionDetail(sid);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to create new conversation."));
    }
  };

  const handleSaveRename = async (sid) => {
    const clean = renameValue.trim();
    if (!clean) return;
    try {
      await updateUniversalAgentSession(sid, { title: clean });
      setRenamingSessionId("");
      setRenameValue("");
      await loadSessionsAndProjects();
      if (sid === activeSessionId) await loadSessionDetail(sid);
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to rename conversation."));
    }
  };

  const handleDeleteSession = async (sid) => {
    try {
      await deleteUniversalAgentSession(sid);
      const updated = await loadSessionsAndProjects();
      if (sid === activeSessionId) {
        const nextId = updated[0]?._id || "";
        setActiveSessionId(nextId);
        if (nextId) {
          navigate(`/client/agent/${nextId}`);
          await loadSessionDetail(nextId);
        } else {
          setSessionDetail(null);
          navigate("/client/agent");
        }
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to delete conversation."));
    }
  };

  const handleApplyImportedProjects = async (nextIds) => {
    const unique = [...new Set(nextIds.map(String))];
    setSelectedImportIds(unique);
    const hydrated = allProjects.filter((p) => unique.includes(String(p._id)));
    setImportedProjects(hydrated);
    setImportModalOpen(false);
    if (activeSessionId) {
      try {
        await updateUniversalAgentSession(activeSessionId, { importedProjectIds: unique });
        await loadSessionDetail(activeSessionId);
        await loadSessionsAndProjects();
      } catch (err) {
        setError(extractIntelligenceApiError(err, "Failed to update attached projects."));
      }
    }
  };

  const handleClearAttachedResult = async () => {
    setAttachedResult(null);
    if (activeSessionId) {
      await updateUniversalAgentSession(activeSessionId, { attachedResult: null }).catch(() => {});
    }
  };

  const handleModelChange = async (nextChoice) => {
    setSelectedModelChoice(nextChoice);
    if (!activeSessionId) return;
    const idx = nextChoice.indexOf("::");
    const preferredProvider = nextChoice === "auto" || idx === -1 ? "auto" : nextChoice.slice(0, idx);
    const preferredModel = nextChoice === "auto" || idx === -1 ? "auto" : nextChoice.slice(idx + 2);
    await updateUniversalAgentSession(activeSessionId, {
      preferredProvider,
      preferredModel,
    }).catch(() => {});
  };

  const handleSend = useCallback(async (promptOverride = null) => {
    const clean = String(promptOverride ?? question).trim();
    if (!clean || asking || sendingLockRef.current) return;
    sendingLockRef.current = true;
    setError("");
    setNotice("");
    setLastFailedPrompt("");
    setAsking(true);
    streamBufferRef.current = "";
    setStreamingText("");
    setLivePhaseLabel("Thinking...");
    if (!promptOverride) setQuestion("");

    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    try {
      const parsedChoice = parseModelChoice(selectedModelChoice);
      const payload = {
        question: clean,
        sessionId: activeSessionId || undefined,
        importedProjectIds: selectedImportIds,
        provider: parsedChoice.provider,
        model: parsedChoice.model,
        requestId,
        ...(attachedResult?.serviceType && attachedResult?.targetId ? { attachedResult } : {}),
      };
      let out = null;
      try {
        out = await askUniversalAgentStream(payload, {
          signal: controller.signal,
          onEvent: (eventName, data) => {
            if (eventName === "phase" || eventName === "tool_start") {
              setLivePhaseLabel(data?.label || "Working...");
            } else if (eventName === "delta" && data?.delta) {
              streamBufferRef.current += data.delta;
              scheduleStreamFlush();
            } else if (eventName === "approval_required") {
              setLivePhaseLabel("Waiting for approval");
            }
          },
        });
      } catch (streamErr) {
        if (controller.signal.aborted || streamErr?.code === "AGENT_BUSY" || streamErr?.code === "DUPLICATE_REQUEST") {
          throw streamErr;
        }
        out = await askUniversalAgent(payload);
      }

      flushStreamBuffer();
      const returnedSession = out?.session;
      if (returnedSession?._id) {
        setSessionDetail(returnedSession);
        setPendingApprovals(Array.isArray(out?.pendingApprovals) ? out.pendingApprovals : []);
        if (out?.aiHealth) setAiHealth(out.aiHealth);
        upsertSidebarSession(returnedSession);
        if (!activeSessionId || activeSessionId !== returnedSession._id) {
          setActiveSessionId(returnedSession._id);
          navigate(`/client/agent/${returnedSession._id}`, { replace: true });
        }
      }
      setLastFailedPrompt("");
    } catch (err) {
      if (err?.name !== "AbortError" && err?.code !== "AGENT_CANCELLED") {
        setLastFailedPrompt(clean);
        setError(extractIntelligenceApiError(err, "The AI service is temporarily unavailable. You can retry or continue working with your saved research."));
      }
    } finally {
      if (streamFlushTimerRef.current) {
        clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      sendingLockRef.current = false;
      setAsking(false);
      streamBufferRef.current = "";
      setStreamingText("");
      setLivePhaseLabel("");
      abortRef.current = null;
    }
  }, [question, asking, selectedModelChoice, activeSessionId, selectedImportIds, attachedResult, scheduleStreamFlush, flushStreamBuffer, upsertSidebarSession, navigate]);

  useEffect(() => {
    const autoPrompt = location.state?.autoSendPrompt;
    if (autoPrompt && activeSessionId && !loadingDetail && !asking && !didAutoSendRef.current) {
      didAutoSendRef.current = true;
      navigate(location.pathname, { replace: true, state: null });
      void handleSend(autoPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, loadingDetail, location.state]);

  const handleStopGeneration = async () => {
    if (abortRef.current) abortRef.current.abort();
    if (streamFlushTimerRef.current) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    if (activeSessionId) {
      await cancelUniversalAgent({ sessionId: activeSessionId }).catch(() => {});
    }
    sendingLockRef.current = false;
    streamBufferRef.current = "";
    setAsking(false);
    setStreamingText("");
    setLivePhaseLabel("");
  };

  const handleExportReport = async (format = "pdf") => {
    if (exportingFormat) return;
    setOptionsMenuOpen(false);
    setExportingFormat(format);
    setError("");
    setNotice("");
    try {
      let res;
      if (selectedImportIds.length === 1) {
        res = await generateProjectExport(selectedImportIds[0], { format, includeAiAnalysis: true });
      } else if (activeSessionId) {
        res = await exportUniversalAgentSession(activeSessionId, { format, includeAiAnalysis: true });
      } else {
        setError("Start a conversation or attach a project before exporting a report.");
        return;
      }
      const artifact = res?.exportArtifact || res?.export;
      if (artifact) {
        await downloadIntelligenceExport(artifact);
        setNotice(`Downloaded ${artifact.filename}.`);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, `Failed to export ${format.toUpperCase()} report.`));
    } finally {
      setExportingFormat("");
    }
  };

  const handleApprovalDecision = async (approvalId, decision) => {
    setApprovalBusyId(approvalId);
    setError("");
    try {
      if (decision === "approve") await approveIntelligenceRequest(approvalId);
      else await rejectIntelligenceRequest(approvalId, "Rejected from AI Agent");
      if (activeSessionId) await loadSessionDetail(activeSessionId);
      await loadSessionsAndProjects();
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Approval action failed."));
    } finally {
      setApprovalBusyId("");
    }
  };

  const openWorkflowModal = (templateId = "website_health") => {
    setOptionsMenuOpen(false);
    setWorkflowDraft((prev) => ({ ...prev, templateId }));
    setWorkflowModalOpen(true);
  };

  const handleLaunchWorkflowPlan = async (e) => {
    e.preventDefault();
    if (workflowSubmitting) return;
    setWorkflowSubmitting(true);
    setError("");
    try {
      const targetUrls = workflowDraft.targetUrl
        .split(/[\n,]+/)
        .map((u) => u.trim())
        .filter(Boolean);
      const targetRegions = workflowDraft.targetRegion
        .split(/,+/)
        .map((r) => r.trim())
        .filter(Boolean);
      const res = await launchWorkflowPlan({
        templateId: workflowDraft.templateId,
        objective: workflowDraft.objective,
        targetUrls,
        targetRegions,
        maxEstimatedCredits: workflowDraft.maxEstimatedCredits !== "" ? Number(workflowDraft.maxEstimatedCredits) : null,
        importedProjectIds: selectedImportIds,
        createNew: !activeSessionId,
        sessionId: activeSessionId || null,
      });
      if (res?.session?._id) {
        setWorkflowModalOpen(false);
        upsertSidebarSession(res.session);
        setActiveSessionId(res.session._id);
        setSessionDetail(res.session);
        setNotice(`Planned "${res.template?.label || "Workflow"}" (est. ${res.workflow?.estimatedCredits ?? 0} credits, approval required before dispatch).`);
        navigate(`/client/agent/${res.session._id}`);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Could not create cross-service workflow plan."));
    } finally {
      setWorkflowSubmitting(false);
    }
  };

  const handleStartEditPlan = () => {
    const wf = sessionDetail?.workflowConfig || {};
    setPlanDraft({
      targetUrlsText: Array.isArray(wf.targetUrls) ? wf.targetUrls.join(", ") : "",
      regionsText: Array.isArray(wf.targetRegions) ? wf.targetRegions.join(", ") : "Pakistan",
      maxEstimatedCredits: wf.maxEstimatedCredits != null ? String(wf.maxEstimatedCredits) : "",
    });
    setEditingPlan(true);
  };

  const handleSavePlanEdit = async () => {
    if (!activeSessionId || planBusy) return;
    setPlanBusy(true);
    setError("");
    try {
      const targetUrls = planDraft.targetUrlsText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const targetRegions = planDraft.regionsText.split(/,+/).map((s) => s.trim()).filter(Boolean);
      const res = await updateAgentSessionPlan(activeSessionId, {
        ...(targetUrls.length > 0 ? { targetUrls } : {}),
        ...(targetRegions.length > 0 ? { targetRegions } : {}),
        ...(planDraft.maxEstimatedCredits !== "" ? { maxEstimatedCredits: Number(planDraft.maxEstimatedCredits) } : {}),
      });
      if (res?.session) setSessionDetail(res.session);
      setEditingPlan(false);
      setNotice("Execution plan updated. Spending still requires explicit approval.");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to update execution plan."));
    } finally {
      setPlanBusy(false);
    }
  };

  const handleCancelPlan = async () => {
    if (!activeSessionId || planBusy) return;
    setPlanBusy(true);
    setError("");
    try {
      const res = await updateAgentSessionPlan(activeSessionId, { cancelPlan: true });
      if (res?.session) setSessionDetail(res.session);
      setEditingPlan(false);
      setNotice("Execution plan cancelled without spending credits.");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to cancel execution plan."));
    } finally {
      setPlanBusy(false);
    }
  };

  const handleResumeAfterCollection = async () => {
    if (!activeSessionId || resumingAgent) return;
    setResumingAgent(true);
    setError("");
    try {
      const res = await resumeUniversalAgent({ sessionId: activeSessionId });
      if (res?.session) setSessionDetail(res.session);
      if (res?.reason && !res?.resumed) {
        setNotice(res.reason);
      } else {
        await loadSessionDetail(activeSessionId);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Could not resume analysis yet."));
    } finally {
      setResumingAgent(false);
    }
  };

  const filteredSessions = useMemo(() => {
    const q = threadSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title?.toLowerCase().includes(q) ||
        s.objective?.toLowerCase().includes(q) ||
        s.projectTitle?.toLowerCase().includes(q)
    );
  }, [sessions, threadSearch]);

  const filteredImportPool = useMemo(() => {
    const q = importFilter.trim().toLowerCase();
    if (!q) return allProjects;
    return allProjects.filter(
      (p) =>
        p.title?.toLowerCase().includes(q) ||
        p.startUrl?.toLowerCase().includes(q) ||
        p.objective?.toLowerCase().includes(q)
    );
  }, [allProjects, importFilter]);

  const rawSessionMessages = sessionDetail?.messages;
  const messages = useMemo(
    () => (Array.isArray(rawSessionMessages) ? rawSessionMessages : []),
    [rawSessionMessages]
  );
  const hiddenMessageCount = Math.max(0, messages.length - visibleMessagesCap);
  const visibleMessages = useMemo(
    () => (hiddenMessageCount > 0 ? messages.slice(hiddenMessageCount) : messages),
    [messages, hiddenMessageCount]
  );
  const handleToggleSteps = useCallback((msgIdx) => {
    setOpenStepsByIdx((prev) => ({ ...prev, [msgIdx]: !prev[msgIdx] }));
  }, []);
  const handleCopyMessageContent = useCallback((msgIdx, text) => {
    navigator.clipboard?.writeText(text || "").catch(() => {});
    setCopiedIdx(msgIdx);
    setTimeout(() => setCopiedIdx(null), 1500);
  }, []);
  const handleRetryFromIndex = useCallback((msgIdx) => {
    const prevUser = [...messages.slice(0, msgIdx)].reverse().find((pm) => pm.role === "user");
    if (prevUser?.content) void handleSend(prevUser.content);
  }, [messages, handleSend]);
  const handleQuickFollowUp = useCallback((fq) => {
    void handleSend(fq);
  }, [handleSend]);
  const hasExportableContext = Boolean(activeSessionId || selectedImportIds.length > 0);

  return (
    <ClientLayout
      hideSidebar
      compactTopbar
      fullBleed
      backTo={{ to: "/client/intelligence", label: "Back to Workspace" }}
      pageTitle="AI Agent"
      pageSubtitle=""
    >
      <div className={`ns-universal-shell ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
        {sidebarOpen && (
          <div
            className="ns-universal-backdrop"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}
        {/* Single Collapsible Conversation Sidebar */}
        <aside className={`ns-universal-sidebar ${sidebarOpen ? "" : "collapsed"}`} aria-label="Conversation history">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="ns-universal-new-btn" onClick={handleNewChat} style={{ flex: 1 }}>
              <Plus size={15} />
              <span>New Chat</span>
            </button>
            <button
              type="button"
              className="ns-llm-icon-btn"
              onClick={() => setSidebarOpen(false)}
              title="Collapse sidebar"
              aria-label="Collapse conversation sidebar"
            >
              <PanelLeftClose size={16} />
            </button>
          </div>

          <div style={{ position: "relative" }}>
            <Search size={13} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "#64748b", pointerEvents: "none" }} />
            <input
              className="ns-universal-search"
              placeholder="Search conversations..."
              value={threadSearch}
              onChange={(e) => setThreadSearch(e.target.value)}
            />
          </div>

          <div className="ns-universal-thread-list">
            {loadingSessions ? (
              <p style={{ fontSize: "0.78rem", color: "#64748b", padding: "10px 8px", margin: 0 }}>Loading conversations...</p>
            ) : filteredSessions.length === 0 ? (
              <p style={{ fontSize: "0.78rem", color: "#64748b", padding: "10px 8px", margin: 0, lineHeight: 1.45 }}>
                No conversations yet. Ask anything to get started.
              </p>
            ) : (
              filteredSessions.map((s) => {
                const isActive = String(s._id) === String(activeSessionId);
                return (
                  <div
                    key={s._id}
                    className={`ns-universal-thread-item ${isActive ? "active" : ""}`}
                    onClick={() => handleSelectSession(s._id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSelectSession(s._id);
                    }}
                  >
                    {renamingSessionId === s._id ? (
                      <div style={{ display: "flex", gap: 4, width: "100%" }} onClick={(e) => e.stopPropagation()}>
                        <input
                          className="ns-ai-input"
                          style={{ minHeight: 28, padding: "2px 6px", fontSize: "0.8rem" }}
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSaveRename(s._id);
                            if (e.key === "Escape") setRenamingSessionId("");
                          }}
                          autoFocus
                        />
                        <button type="button" className="ns-ai-btn primary sm" onClick={() => handleSaveRename(s._id)}>
                          <Check size={12} />
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                          <MessageSquare size={13} style={{ flexShrink: 0, color: isActive ? "var(--ps-emerald, #10b981)" : "var(--ps-text-muted, #64748b)" }} />
                          <span style={{ fontSize: "0.83rem", fontWeight: isActive ? 600 : 450, color: isActive ? "var(--ps-text-primary, #f8fafc)" : "var(--ps-text-secondary, #cbd5e1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {s.title || "Untitled Chat"}
                          </span>
                        </div>
                        <div className="ns-universal-thread-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            title="Rename conversation"
                            aria-label="Rename conversation"
                            onClick={() => {
                              setRenamingSessionId(s._id);
                              setRenameValue(s.title || "");
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            title="Delete conversation"
                            aria-label="Delete conversation"
                            onClick={() => handleDeleteSession(s._id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Chat Canvas */}
        <section className="ns-universal-main">
          {/* Minimal Header */}
          <div className="ns-universal-topbar">
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
              {!sidebarOpen && (
                <button
                  type="button"
                  className="ns-llm-icon-btn"
                  onClick={() => setSidebarOpen(true)}
                  title="Show conversation history"
                  aria-label="Expand conversation sidebar"
                >
                  <PanelLeftOpen size={16} />
                </button>
              )}
              <h1 style={{ margin: 0, fontSize: "0.95rem", fontWeight: 600, color: "var(--ps-text-primary, #f8fafc)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {sessionDetail?.title || "New Chat"}
              </h1>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <select
                aria-label="Select AI model"
                className="ns-llm-model-select"
                value={selectedModelChoice}
                disabled={asking}
                onChange={(e) => handleModelChange(e.target.value)}
                title="Select model or keep Auto"
              >
                <optgroup label="Auto">
                  <option value="auto">Auto</option>
                </optgroup>
                {MODEL_PROVIDERS_ORDER.map((provKey) => {
                  const provObj = aiHealth?.providers?.[provKey];
                  const models = Array.isArray(provObj?.models) ? provObj.models : [];
                  if (models.length === 0) return null;
                  return (
                    <optgroup key={provKey} label={PROVIDER_DISPLAY_NAMES[provKey] || provKey}>
                      {models.map((m) => {
                        const isUsable = Boolean(m.available) && m.verified !== false && !m.deprecated;
                        return (
                          <option
                            key={`${provKey}::${m.id}`}
                            value={`${provKey}::${m.id}`}
                            disabled={!isUsable}
                          >
                            {m.label}{!isUsable ? ` (${m.disabledReason || "Unavailable"})` : ""}
                          </option>
                        );
                      })}
                    </optgroup>
                  );
                })}
              </select>

              <div className="ns-agent-options-wrap" ref={optionsMenuRef}>
              <button
                type="button"
                className="ns-llm-icon-btn"
                onClick={() => setOptionsMenuOpen((v) => !v)}
                aria-expanded={optionsMenuOpen}
                aria-label="Conversation options"
                title="Options"
              >
                <MoreHorizontal size={17} />
              </button>

              {optionsMenuOpen && (
                <div className="ns-agent-options-menu" role="menu">
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    onClick={() => openWorkflowModal()}
                  >
                    <Sparkles size={14} /> Cross-Service Workflows
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    onClick={() => {
                      setOptionsMenuOpen(false);
                      setImportModalOpen(true);
                    }}
                  >
                    <FolderPlus size={14} /> Attach Research Projects
                  </button>
                  <Link
                    to="/client/intelligence/new"
                    className="ns-agent-options-item"
                    onClick={() => setOptionsMenuOpen(false)}
                  >
                    <Plus size={14} /> New Research Project
                  </Link>
                  <div className="ns-agent-options-sep" />
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("pdf")}
                  >
                    <Download size={14} /> {exportingFormat === "pdf" ? "Exporting PDF..." : "Export PDF Report"}
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("markdown")}
                  >
                    <FileText size={14} /> Export Markdown
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("json")}
                  >
                    <FileText size={14} /> Export JSON
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("csv")}
                  >
                    <FileText size={14} /> Export CSV
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("html")}
                  >
                    <FileText size={14} /> Export HTML
                  </button>
                  <button
                    type="button"
                    className="ns-agent-options-item"
                    disabled={!hasExportableContext || Boolean(exportingFormat)}
                    onClick={() => handleExportReport("txt")}
                  >
                    <FileText size={14} /> Export Plain Text (.txt)
                  </button>
                </div>
              )}
            </div>
            </div>
          </div>

          {notice && (
            <div style={{ maxWidth: 820, width: "calc(100% - 48px)", margin: "12px auto 0", padding: "9px 14px", borderRadius: 10, border: "1px solid rgba(16, 185, 129, 0.3)", background: "rgba(16, 185, 129, 0.1)", color: "var(--ps-emerald, #10b981)", fontSize: "0.84rem" }}>
              {notice}
            </div>
          )}

          {error && (
            <div style={{ maxWidth: 820, width: "calc(100% - 48px)", margin: "12px auto 0", padding: "9px 14px", borderRadius: 10, border: "1px solid rgba(225, 29, 72, 0.3)", background: "rgba(225, 29, 72, 0.1)", color: "var(--ps-accent-rose, #e11d48)", fontSize: "0.84rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span>{error}</span>
              {lastFailedPrompt && !asking && (
                <button
                  type="button"
                  className="ns-ai-btn secondary sm"
                  onClick={() => handleSend(lastFailedPrompt)}
                >
                  <RotateCcw size={13} /> Retry
                </button>
              )}
            </div>
          )}

          {liveActivityText && !asking && (
            <div style={{ maxWidth: 820, width: "calc(100% - 48px)", margin: "10px auto 0", padding: "7px 12px", borderRadius: 8, border: "1px solid var(--ps-border-subtle)", background: "var(--ps-card-bg)", color: "var(--ps-text-secondary)", fontSize: "0.8rem" }}>
              {liveActivityText}
            </div>
          )}

          {sessionDetail?.workflowConfig && sessionDetail.workflowConfig.status !== "cancelled" && sessionDetail.runStatus !== "cancelled" && (
            <div style={{ maxWidth: 820, width: "calc(100% - 48px)", margin: "10px auto 0", padding: "12px 14px", borderRadius: 10, border: "1px solid var(--ps-border-subtle)", background: "var(--ps-card-bg-elevated)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: "0.86rem", color: "var(--ps-text-primary)" }}>
                    Workflow Plan: {sessionDetail.workflowConfig.templateLabel || "Cross-Service Plan"}
                  </strong>
                  <div style={{ fontSize: "0.78rem", color: "var(--ps-text-secondary)", marginTop: 2 }}>
                    Services: {(sessionDetail.workflowConfig.services || []).join(", ") || "Custom"} · Regions: {(sessionDetail.workflowConfig.targetRegions || []).join(", ") || "Pakistan"} · Max Budget: {sessionDetail.workflowConfig.maxEstimatedCredits ?? sessionDetail.workflowConfig.estimatedCredits ?? 0} credits
                  </div>
                </div>
                <div className="ns-ai-pill-row">
                  <button type="button" className="ns-ai-btn secondary sm" disabled={planBusy} onClick={handleStartEditPlan}>
                    Edit Plan / Budget
                  </button>
                  <button type="button" className="ns-ai-btn danger sm" disabled={planBusy} onClick={handleCancelPlan}>
                    Cancel Plan
                  </button>
                  {sessionDetail?.pendingResume?.status === "waiting_collection" && (
                    <button type="button" className="ns-ai-btn primary sm" disabled={resumingAgent} onClick={handleResumeAfterCollection}>
                      {resumingAgent ? "Resuming..." : "Resume Analysis"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ns-ai-btn primary sm"
                    disabled={asking}
                    onClick={() => handleSend(`Execute and guide my approved "${sessionDetail.workflowConfig.templateLabel || "workflow"}" plan within ${sessionDetail.workflowConfig.maxEstimatedCredits ?? 0} credits for ${(sessionDetail.workflowConfig.targetUrls || []).join(", ") || "the configured target"}.`)}
                  >
                    Start Guided Step
                  </button>
                </div>
              </div>
              {Array.isArray(sessionDetail.researchPlan) && sessionDetail.researchPlan.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  {sessionDetail.researchPlan.map((step) => (
                    <span
                      key={step.stepNumber}
                      style={{
                        fontSize: "0.74rem",
                        padding: "3px 8px",
                        borderRadius: 999,
                        border: "1px solid var(--ps-border-subtle)",
                        color: step.status === "completed" ? "var(--ps-emerald)" : "var(--ps-text-secondary)",
                      }}
                    >
                      {step.stepNumber}. {step.title} ({step.status})
                    </span>
                  ))}
                </div>
              )}
              {editingPlan && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--ps-border-subtle)", display: "grid", gap: 8 }}>
                  <input
                    className="ps-input"
                    value={planDraft.targetUrlsText}
                    onChange={(e) => setPlanDraft((p) => ({ ...p, targetUrlsText: e.target.value }))}
                    placeholder="Comma-separated HTTPS URLs"
                  />
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input
                      className="ps-input"
                      style={{ flex: 1, minWidth: 160 }}
                      value={planDraft.regionsText}
                      onChange={(e) => setPlanDraft((p) => ({ ...p, regionsText: e.target.value }))}
                      placeholder="Regions (e.g. Pakistan)"
                    />
                    <input
                      className="ps-input"
                      type="number"
                      min={0}
                      max={10000}
                      style={{ width: 140 }}
                      value={planDraft.maxEstimatedCredits}
                      onChange={(e) => setPlanDraft((p) => ({ ...p, maxEstimatedCredits: e.target.value }))}
                      placeholder="Max credits"
                    />
                    <button type="button" className="ns-ai-btn primary sm" disabled={planBusy} onClick={handleSavePlanEdit}>
                      Save Plan
                    </button>
                    <button type="button" className="ns-ai-btn secondary sm" onClick={() => setEditingPlan(false)}>
                      Close
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Pending Approvals Banner */}
          {pendingApprovals.length > 0 && (
            <div style={{ maxWidth: 820, width: "calc(100% - 48px)", margin: "12px auto 0" }} className="ns-ai-approval-banner">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Clock size={16} color="#fcd34d" />
                <div>
                  <strong style={{ color: "#fef3c7", fontSize: "0.86rem" }}>Approval Required (3-Minute Window)</strong>
                  <div style={{ fontSize: "0.8rem", color: "#fde68a" }}>
                    {pendingApprovals[0].title} · {pendingApprovals[0].estimatedCredits ?? 0} credits ({formatApprovalCountdown(pendingApprovals[0].expiresAt, nowMs)})
                  </div>
                </div>
              </div>
              <div className="ns-ai-pill-row">
                <button type="button" className="ns-ai-btn primary sm" disabled={approvalBusyId === pendingApprovals[0]._id} onClick={() => handleApprovalDecision(pendingApprovals[0]._id, "approve")}>
                  Approve
                </button>
                <button type="button" className="ns-ai-btn danger sm" disabled={approvalBusyId === pendingApprovals[0]._id} onClick={() => handleApprovalDecision(pendingApprovals[0]._id, "reject")}>
                  Reject
                </button>
              </div>
            </div>
          )}

          {/* Scrollable Editorial Message Thread */}
          <div className="ns-universal-thread">
            {loadingDetail ? (
              <div style={{ padding: 48, textAlign: "center", color: "#8b949e", fontSize: "0.9rem" }}>Loading conversation...</div>
            ) : messages.length === 0 && !asking ? (
              <div className="ns-llm-welcome">
                <h2>How can NetShare help you?</h2>
                <p>
                  Ask questions, compare product prices, inspect technical metrics, or analyze your saved research.
                </p>
                <div className="ns-llm-starters-grid">
                  {UNIVERSAL_STARTERS.map((st) => {
                    const StarterIcon = st.icon;
                    return (
                      <button
                        key={st.title}
                        type="button"
                        className="ns-llm-starter-card"
                        onClick={() => handleSend(st.prompt)}
                      >
                        <div className="ns-llm-starter-title">
                          <StarterIcon size={15} color="#10b981" />
                          <span>{st.title}</span>
                        </div>
                        <div className="ns-llm-starter-desc">{st.desc}</div>
                      </button>
                    );
                  })}
                </div>
                {workflowTemplates.length > 0 && (
                  <div style={{ marginTop: 18, width: "100%", maxWidth: 680 }}>
                    <div style={{ fontSize: "0.78rem", color: "var(--ps-text-muted)", marginBottom: 8, textAlign: "center" }}>
                      Or start a structured Cross-Service Workflow (plan &amp; approve budget before dispatch):
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                      {workflowTemplates.map((wf) => (
                        <button
                          key={wf.id}
                          type="button"
                          className="ns-hub-template-btn"
                          onClick={() => openWorkflowModal(wf.id)}
                        >
                          {wf.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="ns-llm-thread-inner">
                {hiddenMessageCount > 0 && (
                  <div style={{ display: "flex", justifyContent: "center", marginBottom: 12 }}>
                    <button
                      type="button"
                      className="ns-llm-copy-btn"
                      onClick={() => setVisibleMessagesCap((prev) => prev + 30)}
                    >
                      Show earlier messages ({hiddenMessageCount} hidden)
                    </button>
                  </div>
                )}
                {visibleMessages.map((m, localIdx) => {
                  const idx = hiddenMessageCount + localIdx;
                  return (
                    <AgentMessageRow
                      key={m._id || `${m.role}-${idx}`}
                      m={m}
                      idx={idx}
                      stepsOpen={Boolean(openStepsByIdx[idx])}
                      isCopied={copiedIdx === idx}
                      asking={asking}
                      approvalBusyId={approvalBusyId}
                      onToggleSteps={handleToggleSteps}
                      onRetryFromIndex={handleRetryFromIndex}
                      onCopyContent={handleCopyMessageContent}
                      onQuickFollowUp={handleQuickFollowUp}
                      onApprovalDecision={handleApprovalDecision}
                    />
                  );
                })}

                {asking && (
                  <div className="ns-llm-turn-assistant">
                    <div className="ns-llm-assistant-head">
                      <span className="ns-llm-assistant-avatar">
                        <Sparkles size={13} color="#10b981" />
                      </span>
                      <span style={{ fontWeight: 600, color: "var(--ps-text-primary, #e2e8f0)" }}>NetShare</span>
                      {livePhaseLabel && <span style={{ fontSize: "0.76rem", color: "var(--ps-text-muted, #94a3b8)" }}>· {livePhaseLabel}</span>}
                    </div>
                    <div className="ns-llm-assistant-body">
                      {streamingText ? (
                        <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.65, color: "var(--ps-text-primary, #e2e8f0)" }}>
                          {streamingText}
                        </div>
                      ) : (
                        <span style={{ color: "var(--ps-text-muted, #8b949e)", fontSize: "0.88rem" }}>Thinking...</span>
                      )}
                    </div>
                  </div>
                )}
                <div ref={threadEndRef} />
              </div>
            )}
          </div>

          {/* Centered Bottom Composer with Removable Context Chips */}
          <div className="ns-llm-composer-area">
            <div className="ns-llm-composer-pill">
              {(importedProjects.length > 0 || attachedResult) && (
                <div className="ns-composer-attachments">
                  {attachedResult && (
                    <span className="ns-attachment-chip">
                      <Activity size={12} color="#10b981" />
                      <span>Result: {attachedResult.label || attachedResult.serviceType.replace(/_/g, " ")}</span>
                      <button
                        type="button"
                        aria-label="Detach service result"
                        onClick={handleClearAttachedResult}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  {importedProjects.map((proj) => (
                    <span key={proj._id} className="ns-attachment-chip">
                      <FolderKanban size={12} color="#06b6d4" />
                      <span>{proj.title}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${proj.title}`}
                        onClick={() => handleApplyImportedProjects(selectedImportIds.filter((pid) => pid !== String(proj._id)))}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                className="ns-llm-composer-input"
                rows={2}
                placeholder="Ask NetShare anything, or attach research projects..."
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
              />
              <div className="ns-llm-composer-actions">
                <button
                  type="button"
                  className="ns-llm-copy-btn"
                  onClick={() => openWorkflowModal()}
                  title="Launch a cross-service intelligence workflow plan"
                >
                  <Sparkles size={13} />
                  <span>Workflows</span>
                </button>
                <button
                  type="button"
                  className="ns-llm-copy-btn"
                  onClick={() => setImportModalOpen(true)}
                  title="Attach saved research projects to this chat"
                >
                  <Paperclip size={13} />
                  <span>
                    {selectedImportIds.length > 0
                      ? `Projects attached (${selectedImportIds.length})`
                      : "Attach project"}
                  </span>
                </button>

                {asking ? (
                  <button type="button" className="ns-llm-send-circle stop" onClick={handleStopGeneration} title="Stop generation" aria-label="Stop generation">
                    <Square size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ns-llm-send-circle"
                    disabled={!question.trim()}
                    onClick={() => handleSend()}
                    title="Send message"
                    aria-label="Send message"
                  >
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Project Attachment Modal */}
        {importModalOpen && (
          <div className="ns-import-modal-backdrop" onClick={() => setImportModalOpen(false)}>
            <div className="ns-import-modal" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: "1rem" }}>Attach Research Projects</h2>
                  <p style={{ margin: "2px 0 0", fontSize: "0.8rem", color: "var(--ns-muted)" }}>
                    Select one or more saved projects to give the assistant access to their stored evidence.
                  </p>
                </div>
                <button type="button" className="ns-llm-icon-btn" onClick={() => setImportModalOpen(false)} aria-label="Close">
                  <X size={16} />
                </button>
              </div>

              <input
                className="ns-ai-input"
                style={{ marginBottom: 10 }}
                placeholder="Search projects by title or URL..."
                value={importFilter}
                onChange={(e) => setImportFilter(e.target.value)}
              />

              <div className="ns-import-list">
                {filteredImportPool.length === 0 ? (
                  <p style={{ color: "var(--ns-muted)", fontSize: "0.85rem", padding: 12 }}>
                    No saved projects matched your search.
                  </p>
                ) : (
                  filteredImportPool.map((p) => {
                    const checked = selectedImportIds.includes(String(p._id));
                    return (
                      <label key={p._id} className={`ns-import-option ${checked ? "selected" : ""}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedImportIds((prev) => [...new Set([...prev, String(p._id)])]);
                            } else {
                              setSelectedImportIds((prev) => prev.filter((id) => id !== String(p._id)));
                            }
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <strong style={{ fontSize: "0.86rem" }}>{p.title}</strong>
                            <span style={{ fontSize: "0.74rem", color: "#94a3b8" }}>{p.collectedDocumentsCount ?? p.stats?.collectedPages ?? 0} docs</span>
                          </div>
                          <div style={{ fontSize: "0.75rem", color: "var(--ns-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {p.startUrl}
                          </div>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
                <button type="button" className="ns-ai-btn secondary sm" onClick={() => handleApplyImportedProjects([])}>
                  Clear
                </button>
                <button type="button" className="ns-ai-btn primary sm" onClick={() => handleApplyImportedProjects(selectedImportIds)}>
                  Attach ({selectedImportIds.length})
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Cross-Service Workflow Launcher Modal */}
        {workflowModalOpen && (
          <div className="ns-import-modal-backdrop" onClick={() => setWorkflowModalOpen(false)}>
            <form className="ns-import-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleLaunchWorkflowPlan}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: "1rem" }}>Cross-Service Workflow Planner</h2>
                  <p style={{ margin: "2px 0 0", fontSize: "0.8rem", color: "var(--ns-muted)" }}>
                    Builds a step-by-step execution plan and credit ceiling. No credits are spent without your explicit approval.
                  </p>
                </div>
                <button type="button" className="ns-llm-icon-btn" onClick={() => setWorkflowModalOpen(false)} aria-label="Close">
                  <X size={16} />
                </button>
              </div>

              <div style={{ display: "grid", gap: 10 }}>
                <label style={{ display: "grid", gap: 4, fontSize: "0.8rem" }}>
                  <span>Workflow Template</span>
                  <select
                    className="ps-select"
                    value={workflowDraft.templateId}
                    onChange={(e) => setWorkflowDraft((p) => ({ ...p, templateId: e.target.value }))}
                  >
                    {(workflowTemplates.length > 0 ? workflowTemplates : [
                      { id: "website_health", label: "Website Health Report", summary: "Performance + Regional Uptime + SSL + Browser Inspection" },
                      { id: "competitor_intelligence", label: "Competitor Intelligence", summary: "Public Data + E-commerce + Content Change" },
                      { id: "market_research", label: "Market Research", summary: "Multi-page Research + Seller Comparison + Export" },
                      { id: "regional_experience", label: "Regional Experience Report", summary: "Performance + Regional Uptime + Browser Inspection" },
                      { id: "business_monitoring", label: "Business Monitoring", summary: "Recurring Change, E-commerce, Uptime & SSL alerts" },
                    ]).map((wf) => (
                      <option key={wf.id} value={wf.id}>{wf.label}</option>
                    ))}
                  </select>
                </label>

                <label style={{ display: "grid", gap: 4, fontSize: "0.8rem" }}>
                  <span>Target HTTPS URL(s) (comma-separated)</span>
                  <input
                    className="ps-input"
                    required
                    placeholder="https://example.com"
                    value={workflowDraft.targetUrl}
                    onChange={(e) => setWorkflowDraft((p) => ({ ...p, targetUrl: e.target.value }))}
                  />
                </label>

                <label style={{ display: "grid", gap: 4, fontSize: "0.8rem" }}>
                  <span>Objective</span>
                  <input
                    className="ps-input"
                    placeholder="e.g., Check website health, rendering issues, and TLS posture from Pakistan"
                    value={workflowDraft.objective}
                    onChange={(e) => setWorkflowDraft((p) => ({ ...p, objective: e.target.value }))}
                  />
                </label>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <label style={{ display: "grid", gap: 4, fontSize: "0.8rem", flex: 1, minWidth: 150 }}>
                    <span>Target Region(s)</span>
                    <input
                      className="ps-input"
                      value={workflowDraft.targetRegion}
                      onChange={(e) => setWorkflowDraft((p) => ({ ...p, targetRegion: e.target.value }))}
                    />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: "0.8rem", width: 150 }}>
                    <span>Max Credits (optional)</span>
                    <input
                      className="ps-input"
                      type="number"
                      min={0}
                      max={10000}
                      placeholder="Auto"
                      value={workflowDraft.maxEstimatedCredits}
                      onChange={(e) => setWorkflowDraft((p) => ({ ...p, maxEstimatedCredits: e.target.value }))}
                    />
                  </label>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
                <button type="button" className="ns-ai-btn secondary sm" onClick={() => setWorkflowModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="ns-ai-btn primary sm" disabled={workflowSubmitting || !workflowDraft.targetUrl.trim()}>
                  {workflowSubmitting ? "Planning..." : "Create Execution Plan"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </ClientLayout>
  );
}
