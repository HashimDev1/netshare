import axiosInstance from "./axiosInstance";
import { parseSseEventBlock } from "../pages/client/intelligenceView";

export const getIntelligenceDashboard = async () =>
  (await axiosInstance.get("/intelligence/dashboard")).data;

export const listIntelligenceProjects = async (params = {}) =>
  (await axiosInstance.get("/intelligence/projects", { params })).data;

export const createIntelligenceProject = async (payload) =>
  (await axiosInstance.post("/intelligence/projects", payload)).data;

export const saveServiceResultToProject = async (payload) =>
  (await axiosInstance.post("/intelligence/projects/from-result", payload)).data;

export const getIntelligenceProject = async (id, params = {}) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}`, { params })).data;

export const getIntelligenceEvidence = async (id, params = {}) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}/evidence`, { params })).data;

export const getIntelligenceToolCatalog = async () =>
  (await axiosInstance.get("/intelligence/tools")).data;

export const getIntelligenceServiceRegistry = async (regions = []) =>
  (await axiosInstance.get("/intelligence/services", {
    params: Array.isArray(regions) && regions.length > 0 ? { regions: regions.join(",") } : {},
  })).data;

export const getIntelligenceDocument = async (projectId, docId) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(docId)}`)).data;

export const updateIntelligenceProject = async (id, payload) =>
  (await axiosInstance.patch(`/intelligence/projects/${encodeURIComponent(id)}`, payload)).data;

export const deleteIntelligenceProject = async (id) =>
  (await axiosInstance.delete(`/intelligence/projects/${encodeURIComponent(id)}`)).data;

export const updateAutoApprovePolicy = async (id, payload) =>
  (await axiosInstance.put(`/intelligence/projects/${encodeURIComponent(id)}/auto-approve`, payload)).data;

export const updateFrontierSelection = async (id, payload) =>
  (await axiosInstance.put(`/intelligence/projects/${encodeURIComponent(id)}/links/selection`, payload)).data;

export const requestIntelligenceApproval = async (id, payload) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/approvals`, payload)).data;

export const approveIntelligenceRequest = async (approvalId) =>
  (await axiosInstance.post(`/intelligence/approvals/${encodeURIComponent(approvalId)}/approve`)).data;

export const rejectIntelligenceRequest = async (approvalId, reason = "") =>
  (await axiosInstance.post(`/intelligence/approvals/${encodeURIComponent(approvalId)}/reject`, { reason })).data;

export const cancelIntelligenceRequest = async (approvalId) =>
  (await axiosInstance.post(`/intelligence/approvals/${encodeURIComponent(approvalId)}/cancel`)).data;

export const searchProjectCollection = async (id, query) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}/search`, { params: { q: query } })).data;

export const compareProjectSources = async (id, compareProjectId = "") =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}/compare`, {
    params: compareProjectId ? { compareProjectId } : {},
  })).data;

export const refreshAgentPlan = async (id, objective) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/plan`, { objective })).data;

export const getAiProviderHealth = async () =>
  (await axiosInstance.get("/intelligence/ai/health")).data;

export const verifyAiProviderConnection = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/ai/verify", payload)).data;

export const askIntelligenceAgent = async (id, payload) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/ask`, payload)).data;

export const askIntelligenceAgentStream = async (id, payload, { onEvent, signal } = {}) => {
  const baseUrl = String(axiosInstance.defaults.baseURL || "/api").replace(/\/+$/, "");
  const token = typeof localStorage !== "undefined" ? localStorage.getItem("netshare_token") : null;
  const res = await fetch(`${baseUrl}/intelligence/projects/${encodeURIComponent(id)}/agent/ask/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload || {}),
    signal,
  });

  if (!res.ok) {
    let errBody;
    try {
      errBody = await res.json();
    } catch {
      errBody = {};
    }
    const err = new Error(errBody?.message || `Streaming request failed (${res.status}).`);
    err.response = { status: res.status, data: errBody };
    throw err;
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    return askIntelligenceAgent(id, payload);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finalResult = null;
  let streamError = null;

  const processBlock = (block) => {
    const parsedEvent = parseSseEventBlock(block);
    if (!parsedEvent) return;
    const { eventName, payload: parsed } = parsedEvent;
    if (eventName === "error") {
      streamError = new Error(parsed?.message || "Agent stream failed.");
      streamError.code = parsed?.code;
    } else if (eventName === "complete") {
      finalResult = parsed;
    }
    if (typeof onEvent === "function") {
      onEvent(eventName, parsed);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";
    for (const part of parts) {
      if (part.trim()) processBlock(part);
    }
  }
  if (buffer.trim()) processBlock(buffer);
  if (streamError) throw streamError;
  return finalResult;
};

export const createAgentSession = async (id, objective = "") =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/sessions`, { objective })).data;

export const cancelAgentGeneration = async (id, sessionId = null) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/cancel`, { sessionId })).data;

export const resumeAgentSession = async (id, sessionId = null) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/resume`, { sessionId })).data;

export const invokeIntelligenceTool = async (id, toolName, params = {}) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/tools/${encodeURIComponent(toolName)}`, { params })).data;

export const generateServiceInsight = async (payload) =>
  (await axiosInstance.post("/intelligence/service-insights", payload)).data;

export const getIntelligenceAlerts = async (params = {}) =>
  (await axiosInstance.get("/intelligence/alerts", { params })).data;

export const markClientNotificationRead = async (id) =>
  (await axiosInstance.patch(`/notifications/${encodeURIComponent(id)}/read`)).data;

export const updateProjectSchedule = async (id, payload) =>
  (await axiosInstance.patch(`/intelligence/projects/${encodeURIComponent(id)}/schedule`, payload)).data;

export const getPublicFetchLibrary = async (params = {}, options = {}) =>
  (await axiosInstance.get("/intelligence/public-fetch/library", {
    params,
    ...(options?.signal ? { signal: options.signal } : {}),
  })).data;

export const generateProjectExport = async (id, payload) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/exports`, payload)).data;

export const analyzeIntelligenceProject = async (id, force = false) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/analyze`, { force })).data;

export const listUniversalAgentSessions = async (params = {}) =>
  (await axiosInstance.get("/intelligence/agent/sessions", { params })).data;

export const createUniversalAgentSession = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/agent/sessions", payload)).data;

export const getUniversalAgentSession = async (sessionId) =>
  (await axiosInstance.get(`/intelligence/agent/sessions/${encodeURIComponent(sessionId)}`)).data;

export const updateUniversalAgentSession = async (sessionId, payload) =>
  (await axiosInstance.patch(`/intelligence/agent/sessions/${encodeURIComponent(sessionId)}`, payload)).data;

export const deleteUniversalAgentSession = async (sessionId) =>
  (await axiosInstance.delete(`/intelligence/agent/sessions/${encodeURIComponent(sessionId)}`)).data;

export const exportUniversalAgentSession = async (sessionId, payload = { format: "pdf" }) =>
  (await axiosInstance.post(`/intelligence/agent/sessions/${encodeURIComponent(sessionId)}/exports`, payload)).data;

export const askUniversalAgent = async (payload) =>
  (await axiosInstance.post("/intelligence/agent/ask", payload)).data;

export const askUniversalAgentStream = async (payload, { onEvent, signal } = {}) => {
  const baseUrl = String(axiosInstance.defaults.baseURL || "/api").replace(/\/+$/, "");
  const token = typeof localStorage !== "undefined" ? localStorage.getItem("netshare_token") : null;
  const res = await fetch(`${baseUrl}/intelligence/agent/ask/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload || {}),
    signal,
  });

  if (!res.ok) {
    let errBody;
    try {
      errBody = await res.json();
    } catch {
      errBody = {};
    }
    const err = new Error(errBody?.message || `Streaming request failed (${res.status}).`);
    err.response = { status: res.status, data: errBody };
    throw err;
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    return askUniversalAgent(payload);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finalResult = null;
  let streamError = null;

  const processBlock = (block) => {
    const parsedEvent = parseSseEventBlock(block);
    if (!parsedEvent) return;
    const { eventName, payload: parsed } = parsedEvent;
    if (eventName === "error") {
      streamError = new Error(parsed?.message || "Agent stream failed.");
      streamError.code = parsed?.code;
    } else if (eventName === "complete") {
      finalResult = parsed;
    }
    if (typeof onEvent === "function") {
      onEvent(eventName, parsed);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";
    for (const part of parts) {
      if (part.trim()) processBlock(part);
    }
  }
  if (buffer.trim()) processBlock(buffer);
  if (streamError) throw streamError;
  return finalResult;
};

export const resumeUniversalAgent = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/agent/resume", payload)).data;

export const listWorkflowTemplates = async () =>
  (await axiosInstance.get("/intelligence/workflows")).data;

export const launchWorkflowPlan = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/workflows/plan", payload)).data;

export const updateAgentSessionPlan = async (sessionId, payload = {}) =>
  (await axiosInstance.patch(`/intelligence/agent/sessions/${encodeURIComponent(sessionId)}/plan`, payload)).data;

export const cancelUniversalAgent = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/agent/cancel", payload)).data;

export const suggestMatchingProjects = async (payload = {}) =>
  (await axiosInstance.post("/intelligence/agent/suggest-projects", payload)).data;

export const invokeUniversalAgentTool = async (toolName, payload = {}) =>
  (await axiosInstance.post(`/intelligence/agent/tools/${encodeURIComponent(toolName)}`, payload)).data;

export const downloadIntelligenceExport = async (exportArtifact) => {
  const res = await axiosInstance.get(
    `/intelligence/exports/${encodeURIComponent(exportArtifact.exportId)}/download`,
    { responseType: "blob" }
  );
  const blob = res.data instanceof Blob ? res.data : new Blob([res.data], { type: exportArtifact.contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = exportArtifact.filename || `netshare-export.${exportArtifact.format || "bin"}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};
