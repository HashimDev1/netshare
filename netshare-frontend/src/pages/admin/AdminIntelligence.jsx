import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Eye, BrainCircuit, ShieldAlert, Cpu, HardDrive, Pause, Play, XCircle } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import {
  cancelAdminIntelligenceProject,
  getAdminAiHealth,
  getAdminIntelligenceOverview,
  getAdminIntelligenceProject,
  pauseAdminIntelligenceProject,
  runAdminAiHealthCheck,
} from "../../api/adminApi";
import { extractIntelligenceApiError } from "../client/intelligenceView";
import "../client/IntelligenceWorkspace.css";

export default function AdminIntelligence() {
  const [data, setData] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [inspectTab, setInspectTab] = useState("frontier");
  const [overviewTab, setOverviewTab] = useState("approvals");
  const [loading, setLoading] = useState(true);
  const [aiHealthData, setAiHealthData] = useState(null);
  const [aiHealthLoading, setAiHealthLoading] = useState(true);
  const [checkingAi, setCheckingAi] = useState(false);
  const [aiCheckResult, setAiCheckResult] = useState(null);
  const [aiHealthError, setAiHealthError] = useState("");
  const [testingProviderKey, setTestingProviderKey] = useState("");
  const [selectedTestModels, setSelectedTestModels] = useState({});
  const [providerTestResults, setProviderTestResults] = useState({});
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const loadAiHealth = useCallback(async () => {
    setAiHealthLoading(true);
    try {
      const res = await getAdminAiHealth();
      setAiHealthData(res);
      setAiHealthError("");
    } catch (err) {
      setAiHealthError(extractIntelligenceApiError(err, "Failed to load AI provider health."));
    } finally {
      setAiHealthLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getAdminIntelligenceOverview();
      setData(res);
      setError("");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to load Intelligence oversight telemetry."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    getAdminIntelligenceOverview()
      .then((res) => {
        if (active) {
          setData(res);
          setError("");
        }
      })
      .catch((err) => {
        if (active) {
          setError(extractIntelligenceApiError(err, "Failed to load Intelligence oversight telemetry."));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    getAdminAiHealth()
      .then((res) => {
        if (active) {
          setAiHealthData(res);
          setAiHealthError("");
        }
      })
      .catch((err) => {
        if (active) {
          setAiHealthError(extractIntelligenceApiError(err, "Failed to load AI provider health."));
        }
      })
      .finally(() => {
        if (active) setAiHealthLoading(false);
      });
    return () => { active = false; };
  }, []);

  const handleRunAiCheck = async (providerId = null, modelId = null) => {
    if (providerId) setTestingProviderKey(providerId);
    else setCheckingAi(true);
    setAiHealthError("");
    try {
      const payload = providerId ? { provider: providerId, ...(modelId ? { model: modelId } : {}) } : {};
      const res = await runAdminAiHealthCheck(payload);
      if (providerId) {
        setProviderTestResults((prev) => ({ ...prev, [providerId]: res }));
      } else {
        setAiCheckResult(res);
      }
      if (res?.health) {
        setAiHealthData((prev) => ({ ...(prev || {}), health: res.health }));
      } else {
        await loadAiHealth();
      }
    } catch (err) {
      setAiHealthError(extractIntelligenceApiError(err, "Connection check failed."));
    } finally {
      if (providerId) setTestingProviderKey("");
      else setCheckingAi(false);
    }
  };

  const handleInspect = async (projectId) => {
    try {
      const res = await getAdminIntelligenceProject(projectId);
      setInspect(res);
      setInspectTab("frontier");
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to inspect project."));
    }
  };

  const handleProjectGovernance = async (projectId, action) => {
    setBusyId(`${action}:${projectId}`);
    setNotice("");
    setError("");
    try {
      if (action === "cancel") {
        await cancelAdminIntelligenceProject(projectId);
        setNotice(`Project ${projectId} cancelled and pending approvals cleaned up.`);
      } else {
        const resume = action === "resume";
        await pauseAdminIntelligenceProject(projectId, resume);
        setNotice(`Project ${projectId} ${resume ? "resumed" : "paused"}.`);
      }
      await load();
      if (inspect?.project?._id === projectId) {
        const refreshed = await getAdminIntelligenceProject(projectId);
        setInspect(refreshed);
      }
    } catch (err) {
      setError(extractIntelligenceApiError(err, `Project ${action} failed.`));
    } finally {
      setBusyId("");
    }
  };

  const metrics = data?.metrics || {};
  const approvalCounts = metrics.approvalCounts || {};
  const queueStatus = data?.queueStatus || {};

  return (
    <AdminLayout>
      <div className="intel-shell" style={{ display: "flex", flexDirection: "column", gap: "18px", padding: "8px 0" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div>
            <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
              <BrainCircuit size={20} color="#06b6d4" /> NetShare Intelligence Oversight
            </h2>
            <p style={{ margin: "4px 0 0", color: "var(--admin-muted)", fontSize: "13px" }}>
              Inspect research projects, collection tasks, Android node provenance, failed URLs, AI usage, approvals, ledger settlements, and storage.
            </p>
          </div>
          <button type="button" className="ps-btn-dark" onClick={load} disabled={loading}>
            <RefreshCw size={14} style={{ marginRight: "5px" }} /> Refresh
          </button>
        </div>

        {error && <div className="ps-alert error" role="alert">{error}</div>}
        {notice && <div className="ps-card" style={{ borderColor: "rgba(16,185,129,0.5)", color: "#6ee7b7" }}>{notice}</div>}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
          <div className="ps-card"><strong>Projects</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.totalProjects ?? 0}</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{metrics.activeCollecting ?? 0} collecting · {metrics.pausedProjects ?? 0} paused</span></div>
          <div className="ps-card"><strong>Collected Pages</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.totalCollectedPages ?? 0}</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{metrics.totalCollectionTasks ?? 0} node tasks</span></div>
          <div className="ps-card"><strong>Active AI Sessions</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.activeAgentSessions ?? 0}</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>Queue ({queueStatus.mode || "in-memory"}): {queueStatus.waiting ?? 0} wait / {queueStatus.active ?? 0} active</span></div>
          <div className="ps-card"><strong>Credits Reserved / Spent</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.totalReservedCredits ?? 0} / {metrics.totalSpentCredits ?? 0}</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>Verified wallet ledger</span></div>
          <div className="ps-card"><strong>Approvals (Pending / Auto)</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{approvalCounts.pending ?? 0} / {approvalCounts.auto_approved ?? 0}</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{metrics.expiredApprovals ?? approvalCounts.expired ?? 0} expired · {approvalCounts.rejected ?? 0} rejected</span></div>
          <div className="ps-card"><strong>AI Usage &amp; Tokens</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.agentUsage?.totalCalls ?? 0} calls</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{metrics.agentUsage?.totalTokens ?? 0} tokens · ${metrics.agentUsage?.estimatedCostUsd ?? 0}</span></div>
          <div className="ps-card"><strong>Exports &amp; Storage</strong><div style={{ fontSize: "24px", fontWeight: 700 }}>{metrics.exportsGenerated ?? 0} exports</div><span style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{Math.round((metrics.storageBytes || 0) / 1024)} KB used</span></div>
        </div>

        <div className="ps-card">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
            <HardDrive size={16} color="#a855f7" />
            <strong>Storage Adapter: {data?.storageStatus?.mode || "local_private"}</strong>
          </div>
          <div style={{ fontSize: "13px", color: "var(--admin-muted)" }}>
            {data?.storageStatus?.limitation || "Cross-instance durable storage active."}
          </div>
        </div>

        <div className="ps-card" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {(() => {
            const health = aiHealthData?.health || data?.aiHealth || {};
            const stats = health.stats || {};
            const limits = aiHealthData?.limits || {};
            const tools = aiHealthData?.tools || [];
            const status = health.status || (health.externalConfigured ? "configured_untested" : "not_configured");
            const statusTone = status === "healthy" ? "emerald" : status === "degraded" ? "danger" : status === "configured_untested" ? "cyan" : "warn";
            const formatToolCostLabel = (cm) => {
              if (!cm || cm.type === "free") return "Free";
              if (cm.type === "recurring_manual_confirmation") return "Recurring · manual";
              return "Paid · approval";
            };
            return (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <Cpu size={18} color="#06b6d4" />
                    <h3 style={{ margin: 0 }}>AI Provider &amp; Tool Registry</h3>
                    <span className={`ns-ai-chip ${statusTone}`}>{status}</span>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button type="button" className="ps-btn-dark" onClick={() => handleRunAiCheck()} disabled={checkingAi || aiHealthLoading}>
                      {checkingAi ? "Checking..." : "Run connection check"}
                    </button>
                  </div>
                </div>

                {aiHealthError && <div className="ps-alert error" role="alert">{aiHealthError}</div>}

                {aiCheckResult && (
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.1)", fontSize: "13px" }}>
                    <strong>Connection Check:</strong>{" "}
                    {aiCheckResult.ok
                      ? `Healthy (${aiCheckResult.model || health.model}, ${aiCheckResult.latencyMs ?? 0}ms)`
                      : `Status ${aiCheckResult.status}${aiCheckResult.error ? ` — ${aiCheckResult.error.code}: ${aiCheckResult.error.message}` : ""}`}
                  </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "10px", fontSize: "13px" }}>
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>PROVIDER / MODEL</div>
                    <strong>{health.provider || "local_deterministic"}</strong>
                    <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>{health.model || "local"}</div>
                  </div>
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>KEY CONFIGURED / HOST</div>
                    <strong>{health.keyConfigured ? "Yes" : "No"}</strong>
                    <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>{health.baseUrlHost || "default"}</div>
                  </div>
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>CALLS (OK / FAIL / FALLBACK)</div>
                    <strong>{stats.totalCalls ?? 0} ({stats.externalSuccess ?? 0} / {stats.externalFailures ?? 0} / {stats.fallbackCalls ?? 0})</strong>
                    <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>429: {stats.rateLimitedCount ?? 0} · Timeout: {stats.timeoutCount ?? 0}</div>
                  </div>
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>LAST SUCCESS / LATENCY</div>
                    <strong>{stats.lastSuccessAt ? new Date(stats.lastSuccessAt).toLocaleString() : "Never"}</strong>
                    <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>{stats.lastLatencyMs != null ? `${stats.lastLatencyMs}ms` : "No latency sample"}</div>
                  </div>
                  <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>TOKENS / EST. COST</div>
                    <strong>{(stats.totalTokens ?? 0).toLocaleString()} tok</strong>
                    <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>${stats.estimatedCostUsd ?? 0} · Max steps {limits.maxPlanSteps ?? 10}</div>
                  </div>
                </div>

                {health.diagnostics && (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "10px", fontSize: "13px" }}>
                    <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                      <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>NODE MEMORY (RSS / HEAP)</div>
                      <strong>{health.diagnostics.memory?.rssMb ?? 0} / {health.diagnostics.memory?.heapUsedMb ?? 0} MB</strong>
                      <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>Event Loop p95: {health.diagnostics.eventLoop?.p95Ms ?? 0} ms</div>
                    </div>
                    <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                      <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>AI CONCURRENCY</div>
                      <strong>
                        {health.diagnostics.concurrency?.activeAiRequests ?? 0} active / {health.diagnostics.concurrency?.queuedAiRequests ?? 0} queued
                      </strong>
                      <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>
                        Cap: {health.diagnostics.concurrency?.maxConcurrentRequests ?? 2} · Rejected busy: {health.diagnostics.concurrency?.rejectedBusyRequests ?? 0}
                      </div>
                    </div>
                    <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                      <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>TTFT &amp; CANCELLATIONS</div>
                      <strong>{health.diagnostics.latency?.avgTtftMs != null ? `${health.diagnostics.latency.avgTtftMs} ms avg TTFT` : "No TTFT sample"}</strong>
                      <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>
                        Cancelled: {health.diagnostics.latency?.cancelledCount ?? 0} · DB avg: {health.diagnostics.database?.avgQueryMs ?? 0} ms
                      </div>
                    </div>
                    <div style={{ padding: "10px 12px", borderRadius: "10px", background: "#0d0d0d", border: "1px solid rgba(255,255,255,0.08)" }}>
                      <div style={{ color: "var(--admin-muted)", fontSize: "11px" }}>LOCAL LIMITS &amp; SAFETY</div>
                      <strong>Ollama: {health.diagnostics.localInference?.ollamaEnabled ? "On" : "Off"}</strong>
                      <div style={{ color: "var(--admin-muted)", fontSize: "12px" }}>
                        Browser cap: {health.diagnostics.concurrency?.browserMaxConcurrency ?? 1} · Bg tests: {health.diagnostics.localInference?.backgroundProviderTesting ? "On" : "Off"}
                      </div>
                    </div>
                  </div>
                )}

                {(health.capabilities?.limitation || stats.lastError) && (
                  <div style={{ fontSize: "12.5px", color: "var(--admin-muted)" }}>
                    {health.capabilities?.limitation && <div>{health.capabilities.limitation}</div>}
                    {stats.lastError && (
                      <div style={{ color: "#fca5a5", marginTop: "4px" }}>
                        Last Error ({stats.lastErrorCode || "unknown"}): {stats.lastError}
                      </div>
                    )}
                  </div>
                )}

                {health.providers && (
                  <div style={{ overflowX: "auto" }}>
                    <table className="ps-data-table">
                      <thead>
                        <tr>
                          <th>Provider</th>
                          <th>Status &amp; Rate Limit</th>
                          <th>Requests (OK / Fail / 429)</th>
                          <th>Quota &amp; Tier Restrictions</th>
                          <th>Last Verified</th>
                          <th>Test Provider</th>
                        </tr>
                      </thead>
                      <tbody>
                        {["gemini", "groq", "cloudflare", "cohere"].map((pid) => {
                          const p = health.providers?.[pid];
                          if (!p) return null;
                          const models = Array.isArray(p.models) ? p.models : [];
                          const chosenModel = selectedTestModels[pid] || models[0]?.id || "";
                          const testOut = providerTestResults[pid];
                          const isTesting = testingProviderKey === pid;
                          return (
                            <tr key={pid}>
                              <td>
                                <strong>{p.label}</strong>
                                <div style={{ fontSize: "11.5px", color: "var(--admin-muted)" }}>
                                  {p.baseUrlHost || "default"} · {models.length} models
                                </div>
                              </td>
                              <td>
                                <span className={`ps-badge ${p.status === "healthy" ? "completed" : ["auth_failed", "quota_exhausted", "degraded"].includes(p.status) ? "failed" : "pending"}`}>
                                  {p.status}
                                </span>
                                <div style={{ fontSize: "11.5px", color: "var(--admin-muted)", marginTop: 4 }}>
                                  Limit: {p.rateLimitState || "ok"}
                                </div>
                              </td>
                              <td>
                                <strong>{p.stats?.successCount ?? 0} / {p.stats?.failureCount ?? 0} / {p.stats?.rateLimitedCount ?? 0}</strong>
                                <div style={{ fontSize: "11.5px", color: "var(--admin-muted)" }}>
                                  Fallback hits: {p.stats?.fallbackCount ?? 0}
                                </div>
                              </td>
                              <td style={{ maxWidth: 280 }}>
                                {p.usage?.type === "daily_neurons" && (
                                  <div style={{ fontSize: "12px", fontWeight: 600 }}>
                                    Neurons ({p.usage.dateUtc}): {(p.usage.neuronsUsed ?? 0).toLocaleString()} / {(p.usage.dailyNeuronLimit ?? 10000).toLocaleString()}
                                  </div>
                                )}
                                {p.usage?.type === "monthly_requests" && (
                                  <div style={{ fontSize: "12px", fontWeight: 600 }}>
                                    Monthly ({p.usage.monthUtc}): {(p.usage.requestsUsed ?? 0).toLocaleString()} / {(p.usage.monthlyRequestLimit ?? 1000).toLocaleString()}
                                  </div>
                                )}
                                <div style={{ fontSize: "11.5px", color: "var(--admin-muted)" }}>
                                  {p.restrictionNote}
                                </div>
                              </td>
                              <td>
                                <span style={{ fontSize: "12px" }}>
                                  {p.lastVerifiedAt ? new Date(p.lastVerifiedAt).toLocaleString() : "Never"}
                                </span>
                                {testOut && (
                                  <div style={{ fontSize: "11px", color: testOut.ok ? "#34d399" : "#fca5a5", marginTop: 3 }}>
                                    {testOut.ok ? `OK (${testOut.latencyMs ?? 0}ms)` : (testOut.error?.code || testOut.status)}
                                  </div>
                                )}
                              </td>
                              <td>
                                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                                  {models.length > 0 && (
                                    <select
                                      aria-label={`Select ${p.label} model to test`}
                                      className="ps-select"
                                      style={{ height: 32, minWidth: 150, fontSize: 12 }}
                                      value={chosenModel}
                                      onChange={(e) => setSelectedTestModels((prev) => ({ ...prev, [pid]: e.target.value }))}
                                    >
                                      {models.map((m) => (
                                        <option key={m.id} value={m.id}>
                                          {m.label}{m.verified === true ? " ✓" : m.deprecated ? " (deprecated)" : ""}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  <button
                                    type="button"
                                    className="ps-btn-dark"
                                    disabled={!p.configured || isTesting}
                                    onClick={() => handleRunAiCheck(pid, chosenModel)}
                                  >
                                    {isTesting ? "Testing..." : "Test Provider"}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: "8px" }}>
                    Registered Authorized Agent Tools ({tools.length})
                  </div>
                  <div style={{ overflowX: "auto", maxHeight: "300px", overflowY: "auto" }}>
                    <table className="ps-data-table">
                      <thead>
                        <tr><th>Tool Name</th><th>Category</th><th>Cost Model</th><th>Android Node</th><th>Timeout</th></tr>
                      </thead>
                      <tbody>
                        {tools.map((tool) => (
                          <tr key={tool.name}>
                            <td><strong>{tool.name}</strong></td>
                            <td>{tool.category}</td>
                            <td>{formatToolCostLabel(tool.costModel)}</td>
                            <td>{tool.requiresDistributedNode ? "Yes" : "No"}</td>
                            <td>{tool.timeoutMs} ms</td>
                          </tr>
                        ))}
                        {tools.length === 0 && (
                          <tr><td colSpan={5} style={{ color: "var(--admin-muted)" }}>{aiHealthLoading ? "Loading tool registry..." : "No registered tools returned."}</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}
        </div>

        <div className="ps-card">
          <h3 style={{ margin: "0 0 10px" }}>Client Research Projects</h3>
          <div style={{ overflowX: "auto" }}>
            <table className="ps-data-table">
              <thead>
                <tr><th>Project</th><th>Client</th><th>Mode / Depth</th><th>Collected / Links</th><th>Credits (Spent/Max)</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {(data?.projects || []).map((p) => (
                  <tr key={p._id}>
                    <td><strong>{p.title}</strong><div style={{ fontSize: "12px", color: "var(--admin-muted)" }}>{p.startUrl}</div></td>
                    <td>{p.clientId?.email || String(p.clientId)}</td>
                    <td>{p.collectionMode} · depth {p.crawlDepth} · {p.targetRegion}</td>
                    <td>{p.stats?.collectedPages ?? 0} / {p.stats?.discoveredLinks ?? 0}</td>
                    <td>{p.spentCredits} / {p.maxCreditBudget}</td>
                    <td><span className={`ps-badge ${p.status === "completed" ? "completed" : ["failed", "cancelled"].includes(p.status) ? "failed" : "pending"}`}>{p.status}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <button type="button" className="ps-btn-dark" onClick={() => handleInspect(p._id)}>
                          <Eye size={13} style={{ marginRight: "4px" }} /> Inspect
                        </button>
                        {!["cancelled", "failed", "completed"].includes(p.status) && (
                          <button
                            type="button"
                            className="ps-btn-dark"
                            disabled={busyId !== ""}
                            onClick={() => handleProjectGovernance(p._id, p.status === "paused" ? "resume" : "pause")}
                          >
                            {p.status === "paused" ? <Play size={13} /> : <Pause size={13} />}
                            <span style={{ marginLeft: "4px" }}>{p.status === "paused" ? "Resume" : "Pause"}</span>
                          </button>
                        )}
                        {!["cancelled", "failed"].includes(p.status) && (
                          <button
                            type="button"
                            className="ps-btn-danger"
                            disabled={busyId !== ""}
                            onClick={() => handleProjectGovernance(p._id, "cancel")}
                          >
                            <XCircle size={13} style={{ marginRight: "4px" }} /> Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="ps-card">
          <h3 style={{ margin: "0 0 10px" }}>Node Execution Tasks &amp; Provenance</h3>
          <div style={{ overflowX: "auto" }}>
            <table className="ps-data-table">
              <thead>
                <tr><th>Task ID</th><th>Target URL</th><th>Service</th><th>Node &amp; Country</th><th>Provenance</th><th>Cost</th><th>Status</th></tr>
              </thead>
              <tbody>
                {(data?.recentTasks || []).map((t) => (
                  <tr key={t._id}>
                    <td style={{ fontFamily: "monospace", fontSize: "12px" }}>{String(t._id).slice(-8)}</td>
                    <td style={{ maxWidth: "260px", minWidth: "180px", whiteSpace: "normal", wordBreak: "break-all", fontSize: "12px", lineHeight: 1.4 }}>{t.targetUrl}</td>
                    <td><span className="ps-badge pending">{t.serviceType}</span></td>
                    <td>{t.assignedNodeId?.deviceName || "Unassigned"} ({t.assignedNodeId?.egressCountryName || t.assignedNodeId?.region || "—"})</td>
                    <td>{t.assignedNodeId?.provenance || "—"}</td>
                    <td>{t.estimatedCost} cr</td>
                    <td><span className={`ps-badge ${t.status === "settled" ? "completed" : t.status === "failed" ? "failed" : "pending"}`}>{t.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {(data?.failedOrBlockedUrls || []).length > 0 && (
          <div className="ps-card">
            <h3 style={{ margin: "0 0 10px", display: "flex", alignItems: "center", gap: "6px" }}>
              <ShieldAlert size={16} color="#f59e0b" /> Failed or Policy-Blocked URLs
            </h3>
            <div style={{ overflowX: "auto" }}>
              <table className="ps-data-table">
                <thead><tr><th>URL</th><th>Status</th><th>Reason</th><th>Updated</th></tr></thead>
                <tbody>
                  {data.failedOrBlockedUrls.map((f) => (
                    <tr key={f._id}>
                      <td style={{ maxWidth: "320px", minWidth: "200px", whiteSpace: "normal", wordBreak: "break-all", fontSize: "12px", lineHeight: 1.4 }}>{f.url}</td>
                      <td><span className="ps-badge failed">{f.status}</span></td>
                      <td style={{ fontSize: "12px" }}>{f.failureReason || f.skipReason || "—"}</td>
                      <td style={{ fontSize: "12px" }}>{new Date(f.updatedAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="ps-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
            <h3 style={{ margin: 0 }}>Governance Telemetry (Approvals, Exports, Alerts &amp; Ledger)</h3>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              {[
                ["approvals", `Approvals (${(data?.approvals || []).length})`],
                ["exports", `Exports (${(data?.exports || []).length})`],
                ["transactions", `Transactions (${(data?.transactions || []).length})`],
                ["alerts", `Security Alerts (${(data?.securityAlerts || []).length})`],
              ].map(([k, lbl]) => (
                <button key={k} type="button" className={overviewTab === k ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setOverviewTab(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {overviewTab === "approvals" && (
            <div style={{ overflowX: "auto" }}>
              <table className="ps-data-table">
                <thead><tr><th>Action</th><th>Title</th><th>Items</th><th>Est. Credits</th><th>Status</th><th>Decided By</th><th>Requested</th></tr></thead>
                <tbody>
                  {(data?.approvals || []).map((a) => (
                    <tr key={a._id}>
                      <td><code>{a.actionType}</code></td>
                      <td>{a.title}</td>
                      <td>{a.itemCount}</td>
                      <td>{a.estimatedCredits} cr</td>
                      <td><span className={`ps-badge ${a.status === "approved" || a.status === "auto_approved" ? "completed" : ["rejected", "expired", "failed"].includes(a.status) ? "failed" : "pending"}`}>{a.status}</span></td>
                      <td>{a.decidedBy || "—"}</td>
                      <td>{a.requestedAt ? new Date(a.requestedAt).toLocaleString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {overviewTab === "exports" && (
            <div style={{ overflowX: "auto" }}>
              <table className="ps-data-table">
                <thead><tr><th>Filename</th><th>Format</th><th>Size</th><th>Storage</th><th>Created</th></tr></thead>
                <tbody>
                  {(data?.exports || []).map((e) => (
                    <tr key={e.exportId}>
                      <td>{e.filename}</td>
                      <td>{String(e.format || "").toUpperCase()}</td>
                      <td>{Math.max(1, Math.round((e.sizeBytes || 0) / 1024))} KB</td>
                      <td>{e.storageProvider || "local_private"}</td>
                      <td>{e.createdAt ? new Date(e.createdAt).toLocaleString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {overviewTab === "transactions" && (
            <div style={{ overflowX: "auto" }}>
              <table className="ps-data-table">
                <thead><tr><th>Key</th><th>Type</th><th>Category</th><th>Amount</th><th>Status</th><th>Description</th></tr></thead>
                <tbody>
                  {(data?.transactions || []).map((tx) => (
                    <tr key={tx._id}>
                      <td style={{ fontFamily: "monospace", fontSize: "12px" }}>{tx.idempotencyKey || String(tx._id).slice(-10)}</td>
                      <td>{tx.type}</td>
                      <td>{tx.category}</td>
                      <td>{tx.amount} cr</td>
                      <td><span className="ps-badge completed">{tx.status}</span></td>
                      <td>{tx.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {overviewTab === "alerts" && (
            <div style={{ overflowX: "auto" }}>
              <table className="ps-data-table">
                <thead><tr><th>Type</th><th>Severity</th><th>Status</th><th>Description</th><th>Recorded</th></tr></thead>
                <tbody>
                  {(data?.securityAlerts || []).length === 0 ? (
                    <tr><td colSpan={5} style={{ color: "var(--admin-muted)" }}>No SSRF, rate-limit, or settlement anomalies recorded.</td></tr>
                  ) : data.securityAlerts.map((al) => (
                    <tr key={al._id}>
                      <td><code>{al.alertType}</code></td>
                      <td>{al.severity}</td>
                      <td>{al.status}</td>
                      <td>{al.description}</td>
                      <td>{al.createdAt ? new Date(al.createdAt).toLocaleString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {inspect && (
          <div className="ps-card" style={{ borderColor: "rgba(6,182,212,0.5)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
              <h3 style={{ margin: 0 }}>Project Operational Inspection: {inspect.project?.title}</h3>
              <button type="button" className="ps-btn-dark" onClick={() => setInspect(null)}>Close</button>
            </div>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" }}>
              {[
                ["frontier", `Frontier (${inspect.frontier?.length || 0})`],
                ["documents", `Documents (${inspect.documents?.length || 0})`],
                ["tasks", `Tasks (${inspect.tasks?.length || 0})`],
                ["approvals", `Approvals (${inspect.approvals?.length || 0})`],
                ["exports", `Exports (${inspect.exports?.length || 0})`],
                ["transactions", `Transactions (${inspect.transactions?.length || 0})`],
              ].map(([k, lbl]) => (
                <button key={k} type="button" className={inspectTab === k ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setInspectTab(k)}>
                  {lbl}
                </button>
              ))}
            </div>

            {inspectTab === "frontier" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>URL</th><th>Depth</th><th>Category</th><th>Status</th><th>HTTP</th><th>Reason</th></tr></thead>
                  <tbody>
                    {(inspect.frontier || []).map((f) => (
                      <tr key={f._id}>
                        <td style={{ maxWidth: 320, wordBreak: "break-all" }}>{f.url}</td>
                        <td>{f.depth}</td>
                        <td>{f.category}</td>
                        <td><span className={`ps-badge ${f.status === "collected" ? "completed" : ["failed", "blocked"].includes(f.status) ? "failed" : "pending"}`}>{f.status}</span></td>
                        <td>{f.httpStatus ?? "—"}</td>
                        <td>{f.failureReason || f.skipReason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectTab === "documents" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>Title</th><th>URL</th><th>Type</th><th>HTTP</th><th>Exit Country</th><th>Executed</th></tr></thead>
                  <tbody>
                    {(inspect.documents || []).map((d) => (
                      <tr key={d._id}>
                        <td>{d.title || "Untitled"}</td>
                        <td style={{ maxWidth: 280, wordBreak: "break-all" }}>{d.finalUrl}</td>
                        <td>{d.documentType}</td>
                        <td>{d.httpStatus ?? "—"}</td>
                        <td>{d.observedExitCountry || "—"}</td>
                        <td>{d.executedAt ? new Date(d.executedAt).toLocaleString() : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectTab === "tasks" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>Task ID</th><th>Service</th><th>Target</th><th>Node</th><th>Cost</th><th>Status</th></tr></thead>
                  <tbody>
                    {(inspect.tasks || []).map((t) => (
                      <tr key={t._id}>
                        <td><code>{String(t._id).slice(-8)}</code></td>
                        <td>{t.serviceType}</td>
                        <td style={{ maxWidth: 280, wordBreak: "break-all" }}>{t.targetUrl}</td>
                        <td>{t.assignedNodeId?.deviceName || "Unassigned"}</td>
                        <td>{t.estimatedCost} cr</td>
                        <td><span className={`ps-badge ${t.status === "settled" ? "completed" : t.status === "failed" ? "failed" : "pending"}`}>{t.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectTab === "approvals" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>Action</th><th>Title</th><th>Credits</th><th>Status</th><th>Decided By</th></tr></thead>
                  <tbody>
                    {(inspect.approvals || []).map((a) => (
                      <tr key={a._id}>
                        <td><code>{a.actionType}</code></td>
                        <td>{a.title}</td>
                        <td>{a.estimatedCredits} cr</td>
                        <td>{a.status}</td>
                        <td>{a.decidedBy || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectTab === "exports" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>Filename</th><th>Format</th><th>Size</th><th>Created</th></tr></thead>
                  <tbody>
                    {(inspect.exports || []).map((e) => (
                      <tr key={e.exportId}>
                        <td>{e.filename}</td>
                        <td>{String(e.format || "").toUpperCase()}</td>
                        <td>{Math.max(1, Math.round((e.sizeBytes || 0) / 1024))} KB</td>
                        <td>{e.createdAt ? new Date(e.createdAt).toLocaleString() : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectTab === "transactions" && (
              <div style={{ overflowX: "auto" }}>
                <table className="ps-data-table">
                  <thead><tr><th>Transaction Key</th><th>Type</th><th>Category</th><th>Amount</th><th>Status</th></tr></thead>
                  <tbody>
                    {(inspect.transactions || []).map((tx) => (
                      <tr key={tx._id}>
                        <td style={{ fontFamily: "monospace", fontSize: "12px" }}>{tx.idempotencyKey || String(tx._id)}</td>
                        <td>{tx.type}</td>
                        <td>{tx.category}</td>
                        <td>{tx.amount} cr</td>
                        <td><span className="ps-badge completed">{tx.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
