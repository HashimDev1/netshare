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
  getAdminInfrastructureStatus,
  testAdminTurnRelay,
  testAdminRedisQueue,
  testAdminMlService,
  testAdminSmtpEmail,
} from "../controllers/adminController.js";
import { createWindowLimiter } from "../middleware/securityMiddleware.js";
import { protect } from "../middleware/authMiddleware.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import { listTopUps, listWithdrawals, getTopUpProof, decideTopUp, decideWithdrawal, reconcileTopUpPayment } from "../controllers/adminPaymentController.js";
import {
  getAdminPricingPolicy,
  updateAdminPricingPolicy,
  getAdminFinancialReport,
  getAdminReconciliationDryRun,
  applyAdminReconciliation,
} from "../controllers/adminBillingController.js";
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
router.get("/billing/pricing-policy", protect, allowRoles("admin"), getAdminPricingPolicy);
router.put("/billing/pricing-policy", protect, allowRoles("admin"), updateAdminPricingPolicy);
router.get("/billing/financial-report", protect, allowRoles("admin"), getAdminFinancialReport);
router.get("/billing/reconciliation", protect, allowRoles("admin"), getAdminReconciliationDryRun);
router.post("/billing/reconciliation/apply", protect, allowRoles("admin"), applyAdminReconciliation);
router.put("/users/:id/block", protect, allowRoles("admin"), blockUser);
router.put('/users/:id/restrict', protect, allowRoles('admin'), restrictUser);
router.put("/users/:id/unblock", protect, allowRoles("admin"), unblockUser);
router.get("/logs", protect, allowRoles("admin"), getAdminLogs);
router.get("/payments/top-ups", protect, allowRoles("admin"), listTopUps);
router.get("/payments/top-ups/:id/proof", protect, allowRoles("admin"), getTopUpProof);
router.post("/payments/top-ups/:id/approve", protect, allowRoles("admin"), decideTopUp("approved"));
router.post("/payments/top-ups/:id/reject", protect, allowRoles("admin"), decideTopUp("rejected"));
router.post("/payments/top-ups/:id/request-info", protect, allowRoles("admin"), decideTopUp("info_requested"));
router.post("/payments/top-ups/:id/verify", protect, allowRoles("admin"), reconcileTopUpPayment);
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

const adminInfraTestLimiter = createWindowLimiter({
  windowMs: 60 * 1000,
  max: 12,
  message: "Too many infrastructure verification requests. Please wait a minute.",
  skipInTest: true,
});
router.get("/infrastructure", protect, allowRoles("admin"), getAdminInfrastructureStatus);
router.post("/infrastructure/test-turn", protect, allowRoles("admin"), adminInfraTestLimiter, testAdminTurnRelay);
router.post("/infrastructure/test-redis", protect, allowRoles("admin"), adminInfraTestLimiter, testAdminRedisQueue);
router.post("/infrastructure/test-ml", protect, allowRoles("admin"), adminInfraTestLimiter, testAdminMlService);
router.post("/infrastructure/test-email", protect, allowRoles("admin"), adminInfraTestLimiter, testAdminSmtpEmail);

export default router;
