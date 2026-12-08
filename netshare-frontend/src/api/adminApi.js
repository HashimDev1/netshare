import axiosInstance from "./axiosInstance";

export const getAdminUserDetails = async (id) => (await axiosInstance.get(`/admin/users/${id}`)).data;
export const restrictUser = async (id, note) => (await axiosInstance.put(`/admin/users/${id}/restrict`, { note })).data;

export const getAdminDashboard = async () => {
  const res = await axiosInstance.get("/admin/dashboard");
  return res.data;
};

export const getAdminUsers = async (params = {}) => {
  const res = await axiosInstance.get("/admin/users", { params });
  return res.data;
};

export const getAdminNodes = async (params = {}) => {
  const res = await axiosInstance.get("/admin/nodes", { params });
  return res.data;
};

export const getAdminTasks = async (params = {}) => {
  const res = await axiosInstance.get("/admin/tasks", { params });
  return res.data;
};

export const getAdminMonitors = async (params = {}) => {
  const res = await axiosInstance.get("/admin/monitors", { params });
  return res.data;
};

export const getAdminMonitorDetails = async (kind, id) => {
  const res = await axiosInstance.get(`/admin/monitors/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`);
  return res.data;
};

export const pauseAdminMonitor = async (kind, id) => {
  const res = await axiosInstance.put(`/admin/monitors/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/pause`);
  return res.data;
};

export const resumeAdminMonitor = async (kind, id) => {
  const res = await axiosInstance.put(`/admin/monitors/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/resume`);
  return res.data;
};

export const cancelAdminMonitor = async (kind, id) => {
  const res = await axiosInstance.put(`/admin/monitors/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/cancel`);
  return res.data;
};

export const getAdminTransactions = async (params = {}) => {
  const res = await axiosInstance.get("/admin/transactions", { params });
  return res.data;
};

export const blockUser = async (id) => {
  const res = await axiosInstance.put(`/admin/users/${id}/block`);
  return res.data;
};

export const unblockUser = async (id) => {
  const res = await axiosInstance.put(`/admin/users/${id}/unblock`);
  return res.data;
};

export const getAdminLogs = async () => {
  const res = await axiosInstance.get("/admin/logs");
  return res.data;
};

export const addDemoCredit = async (payload) => {
  const res = await axiosInstance.post("/wallet/demo-credit", payload);
  return res.data;
};

export const getAdminIntelligenceOverview = async () => {
  const res = await axiosInstance.get("/admin/intelligence/overview");
  return res.data;
};

export const getAdminIntelligenceProject = async (id) => {
  const res = await axiosInstance.get(`/admin/intelligence/projects/${encodeURIComponent(id)}`);
  return res.data;
};

export const pauseAdminIntelligenceProject = async (id, resume = false) => {
  const res = await axiosInstance.post(`/admin/intelligence/projects/${encodeURIComponent(id)}/pause`, { resume });
  return res.data;
};

export const cancelAdminIntelligenceProject = async (id) => {
  const res = await axiosInstance.post(`/admin/intelligence/projects/${encodeURIComponent(id)}/cancel`);
  return res.data;
};

export const getAdminAiHealth = async () => {
  const res = await axiosInstance.get("/admin/intelligence/ai-health");
  return res.data;
};

export const runAdminAiHealthCheck = async (payload = {}) => {
  const res = await axiosInstance.post("/admin/intelligence/ai-health/check", payload);
  return res.data;
};

export const reloadAdminGeoIp = async () => {
  const res = await axiosInstance.post("/admin/nodes/geoip-reload");
  return res.data;
};

export const getAdminTelemetryObservability = async () => {
  const res = await axiosInstance.get("/admin/telemetry/observability");
  return res.data;
};

export const getAdminPricingPolicy = async () =>
  (await axiosInstance.get("/admin/billing/pricing-policy")).data;

export const updateAdminPricingPolicy = async (payload) =>
  (await axiosInstance.put("/admin/billing/pricing-policy", payload)).data;

export const getAdminFinancialReport = async (params = {}) =>
  (await axiosInstance.get("/admin/billing/financial-report", { params })).data;

export const getAdminReconciliationDryRun = async (params = {}) =>
  (await axiosInstance.get("/admin/billing/reconciliation", { params })).data;

export const applyAdminReconciliation = async (payload) =>
  (await axiosInstance.post("/admin/billing/reconciliation/apply", payload)).data;
