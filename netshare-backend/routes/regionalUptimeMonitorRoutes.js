import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  createMonitor, listMonitors, getMonitor, pauseMonitor, resumeMonitor, cancelMonitor,
  checkNowMonitor, getIncident, listAlarms, updateAlarmChoice, updateAlertPreferences, exportMonitorReport,
  createProject, listProjects, getProject, deleteProject,
} from '../controllers/regionalUptimeMonitorController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));
router.post('/projects', createProject);
router.get('/projects', listProjects);
router.get('/projects/:projectId', getProject);
router.delete('/projects/:projectId', deleteProject);
router.get('/alarms', listAlarms);
router.put('/alarms', updateAlarmChoice);
router.post('/', createMonitor);
router.get('/', listMonitors);
router.get('/:id', getMonitor);
router.get('/:id/incidents/:sequence', getIncident);
router.post('/:id/check-now', checkNowMonitor);
router.put('/:id/alerts', updateAlertPreferences);
router.get('/:id/report', exportMonitorReport);
router.put('/:id/pause', pauseMonitor);
router.put('/:id/resume', resumeMonitor);
router.delete('/:id', cancelMonitor);

export default router;
