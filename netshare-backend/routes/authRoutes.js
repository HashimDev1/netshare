import express from 'express';
import jwt from 'jsonwebtoken';
import {
  registerUser,
  loginUser,
  getMe,
  verifySignupOtp,
  resendSignupOtp,
  getVerificationStatus,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  logoutUser,
} from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';
import { checkOtpAttempts, checkResendCooldown } from '../middleware/otpProtection.js';
import {
  registerRateLimiter,
  loginRateLimiter,
  forgotPasswordRateLimiter,
  checkLoginLockout,
} from '../middleware/securityMiddleware.js';

const router = express.Router();

// Normalize legacy identifier/verificationToken email lookup so cooldown & attempt limiters apply cleanly.
router.use((req, _res, next) => {
  if (req.body?.identifier !== undefined && !req.body?.email) {
    req.body.email = req.body.identifier;
  }
  if (!req.body?.email && typeof req.body?.verificationToken === 'string') {
    const decoded = jwt.decode(req.body.verificationToken);
    if (decoded?.email && typeof decoded.email === 'string') {
      req.body.email = decoded.email;
    }
  }
  next();
});

router.post('/register', registerRateLimiter, registerUser);
router.post('/verify-signup-otp', checkOtpAttempts, verifySignupOtp);
router.post('/resend-signup-otp', checkResendCooldown, resendSignupOtp);
router.post('/verification-status', getVerificationStatus);
router.post('/login', loginRateLimiter, checkLoginLockout, loginUser);
router.post('/forgot-password', forgotPasswordRateLimiter, checkResendCooldown, forgotPassword);
router.post('/verify-reset-otp', checkOtpAttempts, verifyResetOtp);
router.post('/reset-password', checkOtpAttempts, resetPassword);
router.post('/logout', logoutUser);
router.get('/me', protect, getMe);

export default router;
