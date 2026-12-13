import express from "express";
import {
  getProfile,
  updateProfile,
  changePassword,
  updateRole,
  requestEmailChange,
  verifyEmailChange,
  getNotificationPreferences,
  updateNotificationPreferences,
} from "../controllers/userController.js";
import { protect } from "../middleware/authMiddleware.js";
import { checkOtpAttempts } from "../middleware/otpProtection.js";

const router = express.Router();

router.get("/profile", protect, getProfile);
router.put("/profile", protect, updateProfile);
router.get("/notification-preferences", protect, getNotificationPreferences);
router.put("/notification-preferences", protect, updateNotificationPreferences);
router.put("/change-password", protect, changePassword);
router.put('/role', protect, updateRole);
router.post('/change-email/request', protect, requestEmailChange);
router.post('/change-email/verify', protect, checkOtpAttempts, verifyEmailChange);

export default router;
