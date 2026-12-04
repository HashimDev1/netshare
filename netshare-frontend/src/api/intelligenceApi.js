import axiosInstance from "./axiosInstance";

export const getIntelligenceDashboard = async () =>
  (await axiosInstance.get("/intelligence/dashboard")).data;

export const listIntelligenceProjects = async (params = {}) =>
  (await axiosInstance.get("/intelligence/projects", { params })).data;

export const createIntelligenceProject = async (payload) =>
  (await axiosInstance.post("/intelligence/projects", payload)).data;

export const getIntelligenceProject = async (id, params = {}) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}`, { params })).data;

export const getIntelligenceEvidence = async (id, params = {}) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(id)}/evidence`, { params })).data;

export const getIntelligenceToolCatalog = async () =>
  (await axiosInstance.get("/intelligence/tools")).data;

export const getIntelligenceDocument = async (projectId, docId) =>
  (await axiosInstance.get(`/intelligence/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(docId)}`)).data;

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

export const askIntelligenceAgent = async (id, payload) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/agent/ask`, payload)).data;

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

export const getPublicFetchLibrary = async (params = {}) =>
  (await axiosInstance.get("/intelligence/public-fetch/library", { params })).data;

export const generateProjectExport = async (id, payload) =>
  (await axiosInstance.post(`/intelligence/projects/${encodeURIComponent(id)}/exports`, payload)).data;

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
