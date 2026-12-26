import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowRoles } from '../middleware/roleMiddleware.js';
import { createWindowLimiter } from '../middleware/securityMiddleware.js';
import { previewLinkHandler } from '../controllers/linkController.js';

const router = express.Router();
// Opening a page for the client costs no credits, so it is limited.
const previewLimiter = createWindowLimiter({ windowMs: 60 * 60_000, max: 60, message: 'You opened many links in the last hour. Please try again later.' });

router.post('/preview', protect, allowRoles('platform_client', 'both'), previewLimiter, previewLinkHandler);

export default router;
