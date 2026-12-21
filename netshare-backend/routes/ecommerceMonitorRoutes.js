import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import { createWindowLimiter } from '../middleware/securityMiddleware.js';
import {
  archiveProjectHandler,
  cancelMonitor,
  checkNowMonitor,
  checkNowProjectHandler,
  createMonitor,
  createProjectHandler,
  discoverListingsHandler,
  exportMonitorHandler,
  exportProjectHandler,
  getHistory,
  getMonitor,
  getProjectHandler,
  listMonitors,
  listProjectsHandler,
  monitorCatalogHandler,
  pauseMonitor,
  resumeMonitor,
  reviewMatchHandler,
  scanCatalogHandler,
  sitePagesHandler,
  updateAlertRulesHandler,
  updateProjectHandler,
} from '../controllers/ecommerceMonitorController.js';
import { getDecision, postPrice, putPlan, putTarget } from '../controllers/priceDecisionController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));

// Reading a website for the client costs no credits, so it is limited.
const scanLimiter = createWindowLimiter({ windowMs: 60 * 60_000, max: 40, message: 'You looked up many websites in the last hour. Please try again later.' });

router.post('/discover', discoverListingsHandler);
router.post('/catalog/scan', scanLimiter, scanCatalogHandler);
router.post('/catalog/monitors', monitorCatalogHandler);
router.post('/site-pages', scanLimiter, sitePagesHandler);
router.post('/projects', createProjectHandler);
router.get('/projects', listProjectsHandler);
router.get('/projects/:projectId/export', exportProjectHandler);
router.post('/projects/:projectId/check-now', checkNowProjectHandler);
router.get('/projects/:projectId', getProjectHandler);
router.patch('/projects/:projectId', updateProjectHandler);
router.delete('/projects/:projectId', archiveProjectHandler);

router.post('/', createMonitor);
router.get('/', listMonitors);
router.get('/:id/export', exportMonitorHandler);
router.get('/:id/history', getHistory);
router.post('/:id/check-now', checkNowMonitor);
router.put('/:id/alerts', updateAlertRulesHandler);
router.put('/:id/match', reviewMatchHandler);
router.put('/:id/pause', pauseMonitor);
router.put('/:id/resume', resumeMonitor);
router.get('/:id/decision', getDecision);
router.put('/:id/decision/plan', putPlan);
router.post('/:id/decision/price', postPrice);
router.put('/:id/decision/target', putTarget);
router.get('/:id', getMonitor);
router.delete('/:id', cancelMonitor);

export default router;
