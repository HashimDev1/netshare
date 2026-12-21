import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import { csvHandler, detailHandler, listHandler, pageHandler, quoteHandler, removeHandler, startHandler, stopHandler } from '../controllers/websiteDataController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));
router.get('/', listHandler);
router.post('/', startHandler);
router.get('/quote', quoteHandler);
router.get('/:id', detailHandler);
router.get('/:id/csv', csvHandler);
router.get('/:id/pages/:pageId', pageHandler);
router.post('/:id/stop', stopHandler);
router.delete('/:id', removeHandler);

export default router;
