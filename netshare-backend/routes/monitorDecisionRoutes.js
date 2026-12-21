import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import { countDecisions, decide, listDecisions } from '../controllers/monitorDecisionController.js';

const router = express.Router();
router.use(protect, allowRoles('platform_client', 'both'));
router.get('/', listDecisions);
router.get('/count', countDecisions);
router.post('/', decide);

export default router;
