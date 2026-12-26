import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import {
  createMonitor, listMonitors, getMonitor, pauseMonitor, resumeMonitor, cancelMonitor,
  checkNowMonitor, updateAlertsMonitor, exportReportMonitor,
  createProject, listProjects, getProject, deleteProject,
} from '../controllers/contentChangeMonitorController.js';
import { getReview, markReviewed, muteSection } from '../controllers/contentChangeReviewController.js';

import { createWindowLimiter } from '../middleware/securityMiddleware.js';
import { addRivalSite, changeRivalBoard, findRivalPages, getMorning, getRivalBoard, updateMorning } from '../controllers/contentBoardController.js';

const router = express.Router();
// Looking for the pages of a shop opens its website, so it is limited.
const findLimiter = createWindowLimiter({ windowMs: 60 * 60_000, max: 30, message: 'You looked up many shops in the last hour. Please try again later.' });
router.use(protect, allowRoles('platform_client', 'both'));

router.get('/rival-board', getRivalBoard);
router.put('/rival-board', changeRivalBoard);
router.post('/rival-board/find', findLimiter, findRivalPages);
router.post('/rival-board/sites', addRivalSite);
router.get('/morning', getMorning);
router.put('/morning', updateMorning);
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
