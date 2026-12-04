import express from 'express';
import {
  registerUser,
  loginUser,
  getMe,
  verifySignupOtp,
  resendSignupOtp,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  logoutUser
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
// The legacy 'email' request key accepts either canonical identity for compatibility.
router.use((req, _res, next) => { if (req.body?.identifier !== undefined) req.body.email = req.body.identifier; next(); });

router.post('/register', registerRateLimiter, registerUser);
router.post('/verify-signup-otp', checkOtpAttempts, verifySignupOtp);
router.post('/resend-signup-otp', checkResendCooldown, resendSignupOtp);
router.post('/login', loginRateLimiter, checkLoginLockout, loginUser);
router.post('/forgot-password', forgotPasswordRateLimiter, checkResendCooldown, forgotPassword);
router.post('/verify-reset-otp', checkOtpAttempts, verifyResetOtp);
router.post('/reset-password', checkOtpAttempts, resetPassword);
router.post('/logout', logoutUser);
router.get('/me', protect, getMe);

export default router;
