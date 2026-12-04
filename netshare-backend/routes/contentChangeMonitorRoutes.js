import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import { createMonitor, listMonitors, getMonitor, pauseMonitor, resumeMonitor, cancelMonitor } from '../controllers/contentChangeMonitorController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));

/**
 * POST   /api/content-change-monitors          Create a new content change monitor
 * GET    /api/content-change-monitors          List all monitors owned by the authenticated client
 * GET    /api/content-change-monitors/:id      Get monitor details + run history + change summary
 * PUT    /api/content-change-monitors/:id/pause  Pause scheduled runs
 * PUT    /api/content-change-monitors/:id/resume Resume scheduled runs
 * DELETE /api/content-change-monitors/:id      Cancel an active or paused monitor and refund unused credits
 */
router.post('/',    createMonitor);
router.get('/',     listMonitors);
router.get('/:id',  getMonitor);
router.put('/:id/pause', pauseMonitor);
router.put('/:id/resume', resumeMonitor);
router.delete('/:id', cancelMonitor);

export default router;
