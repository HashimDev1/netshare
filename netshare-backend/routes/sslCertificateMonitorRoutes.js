import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  createMonitor, listMonitors, getMonitor, getHistory, pauseMonitor, resumeMonitor, cancelMonitor,
  checkNowMonitor, updateAlertsMonitor, exportReportMonitor,
  createProject, listProjects, getProject, deleteProject,
} from '../controllers/sslCertificateMonitorController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));

router.post('/projects', createProject);
router.get('/projects', listProjects);
router.get('/projects/:projectId', getProject);
router.delete('/projects/:projectId', deleteProject);
router.post('/', createMonitor);
router.get('/', listMonitors);
router.get('/:id/history', getHistory);
router.get('/:id/report', exportReportMonitor);
router.post('/:id/check-now', checkNowMonitor);
router.put('/:id/alerts', updateAlertsMonitor);
router.get('/:id', getMonitor);
router.put('/:id/pause', pauseMonitor);
router.put('/:id/resume', resumeMonitor);
router.delete('/:id', cancelMonitor);
export default router;
