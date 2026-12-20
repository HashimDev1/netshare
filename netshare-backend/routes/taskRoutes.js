import express from "express";
import {
  getClientDashboard,
  getTaskCapabilities,
  getServiceStatus,
  createTask,
  getMyTasks,
  getTaskById,
  startTask,
  completeTask,
  failTask,
  estimateTaskCost,
  planTaskExecution,
  getExecutionGroupDetails,
  getTaskObservations,
  getTaskConsolidatedReport,
  downloadExecutionGroupReport,
  downloadTaskReport,
  getTaskGroupComparison,
  compareBrowserInspectionTasks,
  rateTaskNode,
} from "../controllers/taskController.js";
import { protect } from "../middleware/authMiddleware.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import { validateTaskSubmission } from "../middleware/securityMiddleware.js";
import { developmentOnly } from '../middleware/productionGuard.js';
import config from '../config/env.js';
import { getClientResults } from '../controllers/resultEvidenceController.js';
import {
  authorizeScreenshotUpload,
  uploadScreenshotArtifact,
  downloadScreenshotArtifact,
} from '../controllers/screenshotArtifactController.js';
import {
  authorizeDocumentUpload,
  uploadDocumentArtifact,
  downloadDocumentArtifact,
} from '../controllers/documentArtifactController.js';
import { INTELLIGENCE_DOCUMENT_MAX_BYTES } from '../services/documentArtifactService.js';

const router = express.Router();

router.get(
  "/capabilities",
  protect,
  allowRoles("platform_client", "both"),
  getTaskCapabilities
);

router.get(
  "/service-status",
  protect,
  allowRoles("platform_client", "both", "admin"),
  getServiceStatus
);

router.get(
  "/client/dashboard",
  protect,
  allowRoles("platform_client", "both"),
  getClientDashboard
);

router.post(
  "/",
  protect,
  allowRoles("platform_client", "both"),
  validateTaskSubmission,
  createTask
);

router.post(
  "/plan",
  protect,
  allowRoles("platform_client", "both"),
  planTaskExecution
);

router.post(
  "/estimate",
  protect,
  allowRoles("platform_client", "both"),
  estimateTaskCost
);

router.get(
  "/my-tasks",
  protect,
  allowRoles("platform_client", "both"),
  getMyTasks
);

router.get('/results', protect, allowRoles('platform_client', 'both'), getClientResults);
router.get("/groups/:groupId", protect, getExecutionGroupDetails);
router.get("/groups/:groupId/report", protect, downloadExecutionGroupReport);
router.get("/:id/observations", protect, getTaskObservations);
router.get("/:id/consolidated-report", protect, getTaskConsolidatedReport);
router.get("/:id/group-comparison", protect, getTaskGroupComparison);
router.get("/:id/browser-compare", protect, compareBrowserInspectionTasks);
router.get("/:id/report", protect, downloadTaskReport);
router.get("/:id/report.csv", protect, downloadTaskReport);

router.post(
  '/:id/browser-artifacts/upload-grant',
  protect,
  allowRoles('node_participant', 'both'),
  authorizeScreenshotUpload,
);

router.put(
  '/:id/browser-artifacts/:artifactId',
  protect,
  allowRoles('node_participant', 'both'),
  express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: config.screenshotStorage.maxBytes }),
  uploadScreenshotArtifact,
);

router.get(
  '/:id/browser-artifacts/:artifactId',
  protect,
  downloadScreenshotArtifact,
);

router.post(
  '/:id/document-artifacts/upload-grant',
  protect,
  allowRoles('node_participant', 'both'),
  authorizeDocumentUpload,
);

router.put(
  '/:id/document-artifacts/:artifactId',
  protect,
  allowRoles('node_participant', 'both'),
  express.raw({
    type: ['application/pdf', 'text/csv', 'text/markdown', 'text/html', 'application/json', 'text/plain'],
    limit: INTELLIGENCE_DOCUMENT_MAX_BYTES,
  }),
  uploadDocumentArtifact,
);

router.get(
  '/:id/document-artifacts/:artifactId',
  protect,
  downloadDocumentArtifact,
);

router.post(
  "/:id/rating",
  protect,
  allowRoles("platform_client", "both"),
  rateTaskNode
);

router.get("/:id", protect, getTaskById);

router.put(
  "/:id/start",
  developmentOnly,
  protect,
  allowRoles("node_participant", "both", "admin"),
  startTask
);

router.put(
  "/:id/complete",
  developmentOnly,
  protect,
  allowRoles("node_participant", "both", "admin"),
  completeTask
);

router.put(
  "/:id/fail",
  developmentOnly,
  protect,
  allowRoles("node_participant", "both", "admin"),
  failTask
);

export default router;
