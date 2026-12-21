import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  createMonitor, listMonitors, getMonitor, pauseMonitor, resumeMonitor, cancelMonitor,
  checkNowMonitor, updateAlertsMonitor, exportReportMonitor,
  createProject, listProjects, getProject, deleteProject,
} from '../controllers/contentChangeMonitorController.js';
import { getReview, markReviewed, muteSection } from '../controllers/contentChangeReviewController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));

router.post('/projects', createProject);
router.get('/projects', listProjects);
router.get('/projects/:projectId', getProject);
router.delete('/projects/:projectId', deleteProject);
router.post('/',    createMonitor);
router.get('/',     listMonitors);
router.get('/:id',  getMonitor);
router.get('/:id/review', getReview);
router.post('/:id/review', markReviewed);
router.put('/:id/muted-sections', muteSection);
router.post('/:id/check-now', checkNowMonitor);
router.put('/:id/alerts', updateAlertsMonitor);
router.get('/:id/report', exportReportMonitor);
router.put('/:id/pause', pauseMonitor);
router.put('/:id/resume', resumeMonitor);
router.delete('/:id', cancelMonitor);

export default router;
