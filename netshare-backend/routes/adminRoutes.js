import express from "express";
import {
  getAdminDashboard,
  getAllUsers,
  getAllNodes,
  getAllTasks,
  getAllTransactions,
  blockUser,
  unblockUser,
  getAdminLogs,
  getUserDetails,
  restrictUser,
  getTelemetryObservability,
  reloadAdminGeoIp,
  getAdminMonitors,
  getAdminMonitorDetails,
  toggleAdminMonitorPause,
  cancelAdminMonitor,
} from "../controllers/adminController.js";
import { protect } from "../middleware/authMiddleware.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import { listTopUps, listWithdrawals, getTopUpProof, decideTopUp, decideWithdrawal } from "../controllers/adminPaymentController.js";
import {
  getAdminAiProviderHealth,
  getAdminIntelligenceOverview,
  getAdminIntelligenceProjectInspect,
  pauseAdminIntelligenceProject,
  cancelAdminIntelligenceProject,
  runAdminAiProviderCheck,
} from "../controllers/adminIntelligenceController.js";

const router = express.Router();

router.get("/dashboard", protect, allowRoles("admin"), getAdminDashboard);
router.get("/telemetry/observability", protect, allowRoles("admin"), getTelemetryObservability);
router.get("/users", protect, allowRoles("admin"), getAllUsers);
router.get('/users/:id', protect, allowRoles('admin'), getUserDetails);
router.get("/nodes", protect, allowRoles("admin"), getAllNodes);
router.post("/nodes/geoip-reload", protect, allowRoles("admin"), reloadAdminGeoIp);
router.get("/tasks", protect, allowRoles("admin"), getAllTasks);
router.get("/monitors", protect, allowRoles("admin"), getAdminMonitors);
router.get("/monitors/:kind/:id", protect, allowRoles("admin"), getAdminMonitorDetails);
router.put("/monitors/:kind/:id/pause", protect, allowRoles("admin"), toggleAdminMonitorPause("pause"));
router.put("/monitors/:kind/:id/resume", protect, allowRoles("admin"), toggleAdminMonitorPause("resume"));
router.put("/monitors/:kind/:id/cancel", protect, allowRoles("admin"), cancelAdminMonitor);
router.get("/transactions", protect, allowRoles("admin"), getAllTransactions);
router.put("/users/:id/block", protect, allowRoles("admin"), blockUser);
router.put('/users/:id/restrict', protect, allowRoles('admin'), restrictUser);
router.put("/users/:id/unblock", protect, allowRoles("admin"), unblockUser);
router.get("/logs", protect, allowRoles("admin"), getAdminLogs);
router.get("/payments/top-ups", protect, allowRoles("admin"), listTopUps);
router.get("/payments/top-ups/:id/proof", protect, allowRoles("admin"), getTopUpProof);
router.post("/payments/top-ups/:id/approve", protect, allowRoles("admin"), decideTopUp("approved"));
router.post("/payments/top-ups/:id/reject", protect, allowRoles("admin"), decideTopUp("rejected"));
router.get("/payments/withdrawals", protect, allowRoles("admin"), listWithdrawals);
router.post("/payments/withdrawals/:id/approve", protect, allowRoles("admin"), decideWithdrawal("approved"));
router.post("/payments/withdrawals/:id/reject", protect, allowRoles("admin"), decideWithdrawal("rejected"));
router.post("/payments/withdrawals/:id/process", protect, allowRoles("admin"), decideWithdrawal("processed"));
router.get("/intelligence/overview", protect, allowRoles("admin"), getAdminIntelligenceOverview);
router.get("/intelligence/ai-health", protect, allowRoles("admin"), getAdminAiProviderHealth);
router.post("/intelligence/ai-health/check", protect, allowRoles("admin"), runAdminAiProviderCheck);
router.get("/intelligence/projects/:id", protect, allowRoles("admin"), getAdminIntelligenceProjectInspect);
router.post("/intelligence/projects/:id/pause", protect, allowRoles("admin"), pauseAdminIntelligenceProject);
router.post("/intelligence/projects/:id/cancel", protect, allowRoles("admin"), cancelAdminIntelligenceProject);

export default router;
