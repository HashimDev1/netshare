import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  analyzeProjectHandler,
  approveHandler,
  askAgentHandler,
  askAgentStreamHandler,
  askUniversalAgentHandler,
  askUniversalAgentStreamHandler,
  cancelAgentHandler,
  cancelApprovalHandler,
  cancelUniversalAgentHandler,
  compareProjectHandler,
  createAgentSessionHandler,
  createExportHandler,
  createProjectApproval,
  createProjectHandler,
  createUniversalAgentSessionHandler,
  deleteProjectHandler,
  deleteUniversalAgentSessionHandler,
  downloadExportHandler,
  exportUniversalAgentSessionHandler,
  generateServiceInsightHandler,
  getAiProviderHealthHandler,
  getClientAlertsHandler,
  getDocumentDetail,
  getIntelligenceDashboard,
  getProjectDetail,
  getProjectEvidenceHandler,
  getPublicFetchLibraryHandler,
  getServiceRegistryHandler,
  getToolCatalogHandler,
  getUniversalAgentSessionHandler,
  invokeAgentToolHandler,
  invokeUniversalToolHandler,
  launchWorkflowPlanHandler,
  listExportsHandler,
  listProjects,
  listUniversalAgentSessionsHandler,
  listWorkflowsHandler,
  planAgentHandler,
  planUniversalAgentHandler,
  rejectHandler,
  resumeAgentHandler,
  resumeUniversalAgentHandler,
  saveServiceResultToProjectHandler,
  searchCollectionHandler,
  suggestMatchingProjectsHandler,
  updateAgentPlanHandler,
  updateAutoApprovePolicy,
  updateLinkSelection,
  updateProjectHandler,
  updateProjectScheduleHandler,
  updateUniversalAgentSessionHandler,
  verifyAiProviderHandler,
} from '../controllers/intelligenceController.js';

const router = express.Router();

router.use(protect, allowRoles('platform_client', 'both'));

router.get('/dashboard', getIntelligenceDashboard);
router.get('/alerts', getClientAlertsHandler);
router.get('/ai/health', getAiProviderHealthHandler);
router.post('/ai/verify', verifyAiProviderHandler);
router.get('/tools', getToolCatalogHandler);
router.get('/services', getServiceRegistryHandler);
router.post('/service-insights', generateServiceInsightHandler);
router.get('/public-fetch/library', getPublicFetchLibraryHandler);
router.get('/projects', listProjects);
router.post('/projects', createProjectHandler);
router.post('/projects/from-result', saveServiceResultToProjectHandler);
router.get('/projects/:id', getProjectDetail);
router.patch('/projects/:id', updateProjectHandler);
router.get('/projects/:id/evidence', getProjectEvidenceHandler);
router.get('/projects/:id/data-layer', getProjectEvidenceHandler);
router.delete('/projects/:id', deleteProjectHandler);

router.put('/projects/:id/auto-approve', updateAutoApprovePolicy);
router.patch('/projects/:id/schedule', updateProjectScheduleHandler);
router.put('/projects/:id/links/selection', updateLinkSelection);
router.post('/projects/:id/approvals', createProjectApproval);

router.post('/approvals/:approvalId/approve', approveHandler);
router.post('/approvals/:approvalId/reject', rejectHandler);
router.post('/approvals/:approvalId/cancel', cancelApprovalHandler);

router.get('/projects/:id/documents/:docId', getDocumentDetail);
router.post('/projects/:id/analyze', analyzeProjectHandler);
router.get('/projects/:id/search', searchCollectionHandler);
router.get('/projects/:id/compare', compareProjectHandler);

router.get('/workflows', listWorkflowsHandler);
router.post('/workflows/plan', launchWorkflowPlanHandler);
router.get('/agent/sessions', listUniversalAgentSessionsHandler);
router.post('/agent/sessions', createUniversalAgentSessionHandler);
router.post('/agent/plan', planUniversalAgentHandler);
router.get('/agent/sessions/:sessionId', getUniversalAgentSessionHandler);
router.patch('/agent/sessions/:sessionId', updateUniversalAgentSessionHandler);
router.patch('/agent/sessions/:sessionId/plan', updateAgentPlanHandler);
router.delete('/agent/sessions/:sessionId', deleteUniversalAgentSessionHandler);
router.post('/agent/sessions/:sessionId/exports', exportUniversalAgentSessionHandler);
router.post('/agent/ask', askUniversalAgentHandler);
router.post('/agent/ask/stream', askUniversalAgentStreamHandler);
router.post('/agent/cancel', cancelUniversalAgentHandler);
router.post('/agent/resume', resumeUniversalAgentHandler);
router.post('/agent/suggest-projects', suggestMatchingProjectsHandler);
router.post('/agent/tools/:toolName', invokeUniversalToolHandler);

router.post('/projects/:id/agent/plan', planAgentHandler);
router.post('/projects/:id/agent/ask', askAgentHandler);
router.post('/projects/:id/agent/ask/stream', askAgentStreamHandler);
router.post('/projects/:id/agent/sessions', createAgentSessionHandler);
router.post('/projects/:id/agent/cancel', cancelAgentHandler);
router.post('/projects/:id/agent/resume', resumeAgentHandler);
router.post('/projects/:id/agent/tools/:toolName', invokeAgentToolHandler);

router.post('/projects/:id/exports', createExportHandler);
router.get('/exports', listExportsHandler);
router.get('/exports/:exportId/download', downloadExportHandler);

export default router;
