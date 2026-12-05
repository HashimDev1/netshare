import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  approveHandler,
  askAgentHandler,
  askAgentStreamHandler,
  cancelAgentHandler,
  cancelApprovalHandler,
  compareProjectHandler,
  createAgentSessionHandler,
  createExportHandler,
  createProjectApproval,
  createProjectHandler,
  deleteProjectHandler,
  downloadExportHandler,
  generateServiceInsightHandler,
  getAiProviderHealthHandler,
  getClientAlertsHandler,
  getDocumentDetail,
  getIntelligenceDashboard,
  getProjectDetail,
  getProjectEvidenceHandler,
  getPublicFetchLibraryHandler,
  getToolCatalogHandler,
  invokeAgentToolHandler,
  listExportsHandler,
  listProjects,
  planAgentHandler,
  rejectHandler,
  resumeAgentHandler,
  searchCollectionHandler,
  updateAutoApprovePolicy,
  updateLinkSelection,
  updateProjectScheduleHandler,
  verifyAiProviderHandler,
} from '../controllers/intelligenceController.js';

const router = express.Router();

router.use(protect, allowRoles('platform_client', 'both'));

router.get('/dashboard', getIntelligenceDashboard);
router.get('/alerts', getClientAlertsHandler);
router.get('/ai/health', getAiProviderHealthHandler);
router.post('/ai/verify', verifyAiProviderHandler);
router.get('/tools', getToolCatalogHandler);
router.post('/service-insights', generateServiceInsightHandler);
router.get('/public-fetch/library', getPublicFetchLibraryHandler);
router.get('/projects', listProjects);
router.post('/projects', createProjectHandler);
router.get('/projects/:id', getProjectDetail);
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
router.get('/projects/:id/search', searchCollectionHandler);
router.get('/projects/:id/compare', compareProjectHandler);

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
