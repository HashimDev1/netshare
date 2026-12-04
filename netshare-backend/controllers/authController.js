import bcrypt from "bcryptjs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Wallet from "../models/Wallet.js";
import generateToken from "../utils/generateToken.js";
import { isValidEmail, isStrongPassword, isValidPhone } from "../utils/validation.js";
import { sendOtpEmail } from '../services/emailService.js';
import { findIdentity, normalizePhone } from '../services/identityService.js';
import logger from '../lib/logger.js';
import config, { isUnverifiedDevRegistrationEnabled } from '../config/env.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { recordFailedOtpAttempt, resetOtpAttempts } from '../middleware/otpProtection.js';
import { recordFailedLoginAttempt, clearFailedLoginAttempts } from '../middleware/securityMiddleware.js';
import { revokeToken } from '../services/tokenRevocationService.js';

// Helper to generate a 6-digit OTP
const generateOTP = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex');

const otpHashesEqual = (storedHex, submittedHex) => {
  if (typeof storedHex !== 'string' || typeof submittedHex !== 'string') return false;
  if (storedHex.length !== 64 || submittedHex.length !== 64) return false;
  const a = Buffer.from(storedHex, 'hex');
  const b = Buffer.from(submittedHex, 'hex');
  return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
};

// Explicit verification policy:
// - Production fails closed if any dev bypass flag is enabled, or if SMTP is disabled on signup/OTP delivery.
// - SMTP_ENABLED=false NEVER authorizes verification bypass on its own.
// - Direct unverified registration requires NODE_ENV=development AND an explicit dev flag (ALLOW_UNVERIFIED_DEV_REGISTRATION=true or DEV_SKIP_OTP_VERIFICATION=true).
const resolveVerificationPolicy = () => {
  const isProd = process.env.NODE_ENV === 'production';
  const isDev = process.env.NODE_ENV === 'development';
  const smtpEnabled = process.env.SMTP_ENABLED === 'true';
  const bypassRequested = isUnverifiedDevRegistrationEnabled(process.env);

  if (isProd && bypassRequested) {
    return {
      failClosed: true,
      status: 503,
      message: 'Unverified registration bypass is forbidden in production.',
      allowDirectDevBypass: false,
      requireOtp: true,
      isProd,
      smtpEnabled,
    };
  }

  if (isProd && !smtpEnabled) {
    return {
      failClosed: true,
      status: 503,
      message: 'Email verification is unavailable because SMTP is disabled in production.',
      allowDirectDevBypass: false,
      requireOtp: true,
      isProd,
      smtpEnabled,
    };
  }

  const allowDirectDevBypass = !isProd && isDev && bypassRequested;
  return {
    failClosed: false,
    allowDirectDevBypass,
    requireOtp: !allowDirectDevBypass,
    isProd,
    smtpEnabled,
  };
};

const isDevResponseEnvironment = () =>
  process.env.NODE_ENV === 'development' && process.env.NODE_ENV !== 'production';

const authUser = user => ({
  id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
});

// Idempotent direct-signup activation: provisions wallet without requiring a
// replica-set transaction or SMTP OTP delivery.
const activateDirectAccount = async user => {
  const isProd = process.env.NODE_ENV === 'production';
  const balance = !isProd && (user.role === 'platform_client' || user.role === 'both') ? 500 : 0;
  try {
    await Wallet.updateOne({ userId: user._id },
      { $setOnInsert: { userId: user._id, balance } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000 || !await Wallet.exists({ userId: user._id })) throw error;
  }
  await User.updateOne({ _id: user._id, isVerified: false }, { $set: {
    isVerified: true, signupOtpHash: null, signupOtpExpires: null,
    otpAttempts: 0, otpLockedUntil: null,
  } });
};

export const registerUser = async (req, res) => {
  try {
    const { name, password, role, verificationMethod } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = typeof req.body.phone === 'string' && req.body.phone ? normalizePhone(req.body.phone) : '';

    if (verificationMethod === 'sms') {
      return res.status(400).json({
        message: 'Mobile number OTP verification is disabled. Register directly with your email and password.',
      });
    }

    if (typeof name !== 'string' || !name.trim() || !email || typeof password !== 'string' || typeof role !== 'string') {
      return res.status(400).json({
        message: "Name, email, password and role are required",
      });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ message: "Invalid email format" });
    }

    if (!isStrongPassword(password)) {
      return res.status(400).json({ 
        message: "Password must be 8-128 characters long and contain an uppercase letter, a lowercase letter, and a number" 
      });
    }

    if (req.body.phone !== undefined && req.body.phone !== '' && (typeof req.body.phone !== 'string' || !phone)) {
      return res.status(400).json({ message: 'Use a unique international phone number such as +923001234567' });
    }

    const allowedRoles = ["node_participant", "platform_client", "both"];

    if (!allowedRoles.includes(role)) {
      return res.status(400).json({ message: "Invalid role selected" });
    }

    if (verificationMethod && verificationMethod !== 'email') {
      return res.status(400).json({ message: 'Only email registration is supported' });
    }

    const policy = resolveVerificationPolicy();
    if (policy.failClosed) {
      return res.status(policy.status).json({ message: policy.message });
    }

    const requireOtp = policy.requireOtp;
    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.status(409).json({ message: existingUser.isVerified === false
        ? !requireOtp
          ? 'Account already created. Sign in with your password to finish activation.'
          : 'Account already created but not verified. Request a new OTP.'
        : 'Email already registered' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const otp = requireOtp ? generateOTP() : null;
    const otpHash = otp ? hashOtp(otp) : null;
    const otpExpires = otp ? new Date(Date.now() + 10 * 60 * 1000) : null; // 10 minutes

    const user = await User.create({
      name: name.trim(),
      email,
      phone,
      verificationMethod: 'email',
      password: hashedPassword,
      role,
      isVerified: false,
      signupOtpHash: otpHash,
      signupOtpExpires: otpExpires,
      lastOtpSentAt: otp ? new Date() : undefined,
    });

    if (!requireOtp) {
      await activateDirectAccount(user);
      logger.warn({ userId: user._id }, 'Development-only direct unverified registration bypass used');
      return res.status(201).json({
        message: 'Registration successful.',
        verificationRequired: false,
        userId: user._id,
        email: user.email,
        token: generateToken(user),
        user: authUser(user),
      });
    }

    // Send OTP via email
    try {
      await sendOtpEmail(user.email, otp, 'signup');
    } catch (emailErr) {
      logger.warn({ userId: user._id }, 'Verification delivery failed');
      return res.status(503).json({ message: 'Account created but verification delivery failed. Retry using resend.', userId: user._id });
    }

    const response = {
      message: 'Registration successful. Enter the verification code sent to your email.',
      userId: user._id,
      email: user.email,
      identifier: user.email,
      verificationMethod: 'email',
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.status(201).json(response);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Email already registered' });
    logger.error({ err: error.message }, 'Registration failed');
    return res.status(500).json({
      message: "Registration failed",
    });
  }
};

export const verifySignupOtp = async (req, res) => {
  try {
    const policy = resolveVerificationPolicy();
    if (policy.failClosed && policy.reason === 'UNVERIFIED_BYPASS_FORBIDDEN_IN_PRODUCTION') {
      return res.status(policy.status).json({ message: policy.message });
    }
    const { email, otp } = req.body;

    if (typeof email !== 'string' || !email.trim() || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Email and OTP are required" });
    }

    const user = await findIdentity(email);

    if (policy.allowDirectDevBypass && (!user || user.isVerified !== false || !user.signupOtpHash)) {
      return res.status(409).json({ message: 'Signup OTP is disabled for local development. Sign in with your password instead.' });
    }

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (user.isVerified) {
      return res.status(400).json({ message: "User is already verified" });
    }

    const otpHash = hashOtp(otp);

    if (!user.signupOtpHash || !user.signupOtpExpires || new Date() > user.signupOtpExpires) {
      return res.status(400).json({ message: "OTP has expired. Request a new code." });
    }

    if (!otpHashesEqual(user.signupOtpHash, otpHash)) {
      await recordFailedOtpAttempt(user);
      return res.status(400).json({ message: "Invalid OTP. Use the latest code; requesting a new OTP replaces the previous one." });
    }

    const verified = await runTransaction(async session => {
      const changed = await User.findOneAndUpdate({ _id: user._id, isVerified: false,
        signupOtpHash: otpHash, signupOtpExpires: { $gte: new Date() } },
        { $set: { isVerified: true, signupOtpHash: null, signupOtpExpires: null,
          otpAttempts: 0, otpLockedUntil: null } }, { new: true, session });
      if (!changed) return false;
      await Wallet.create([{
        userId: user._id,
        balance: !config.isProduction && (user.role === 'platform_client' || user.role === 'both') ? 500 : 0,
      }], { session });
      return true;
    });
    if (!verified) return res.status(409).json({ message: 'OTP already consumed, changed, or expired' });

    return res.json({
      message: "Verification successful",
      token: generateToken(user),
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
      },
    });
  } catch (error) {
    if (error.status === 503) return res.status(503).json({
      message: 'Verification needs MongoDB replica set transactions. Configure a replica set, then retry or request a new OTP if the code expired.',
    });
    return res.status(500).json({ message: "Verification failed" });
  }
};

export const resendSignupOtp = async (req, res) => {
  try {
    const policy = resolveVerificationPolicy();
    if (policy.failClosed) {
      return res.status(policy.status).json({ message: policy.message });
    }
    if (policy.allowDirectDevBypass) {
      return res.status(409).json({ message: 'Signup OTP is disabled for local development. Sign in with your password instead.' });
    }
    const { email } = req.body;

    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    const user = await findIdentity(email);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (user.isVerified) {
      return res.status(400).json({ message: "User is already verified" });
    }

    const otp = generateOTP();
    const otpHash = hashOtp(otp);
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    user.signupOtpHash = otpHash;
    user.signupOtpExpires = otpExpires;
    user.lastOtpSentAt = new Date();
    await user.save();

    // Send OTP via email
    try {
      await sendOtpEmail(user.email, otp, 'resend');
    } catch (emailErr) {
      return res.status(503).json({ message: 'Verification delivery failed; retry later' });
    }

    const response = {
      message: "New OTP sent successfully",
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.json(response);
  } catch (error) {
    logger.error({ err: error.message }, 'Failed to resend OTP');
    return res.status(500).json({
      message: "Failed to resend OTP",
    });
  }
};

export const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({
        message: "Email and password are required",
      });
    }

    const user = await findIdentity(email);

    if (!user) {
      recordFailedLoginAttempt(req, email);
      return res.status(401).json({ message: "Invalid email or password" });
    }

    const isMatch = typeof user.password === 'string' && await bcrypt.compare(password, user.password);

    if (!isMatch) {
      recordFailedLoginAttempt(req, email);
      return res.status(401).json({ message: "Invalid email or password" });
    }

    clearFailedLoginAttempts(req, email);

    if (user.status === "blocked") {
      return res.status(403).json({ message: "Your account is blocked" });
    }

    const policy = resolveVerificationPolicy();

    // Only explicit non-production development bypass can complete activation of an unverified account.
    if (user.isVerified === false) {
      if (!policy.allowDirectDevBypass || policy.isProd) {
        return res.status(403).json({ message: "Please verify your email before logging in" });
      }
      await activateDirectAccount(user);
      logger.warn({ userId: user._id }, 'Development-only signup OTP bypass used for existing account');
    }

    return res.json({
      message: "Login successful",
      token: generateToken(user),
      user: authUser(user),
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Login failed');
    return res.status(500).json({
      message: "Login failed",
    });
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    if (process.env.NODE_ENV === 'production' && process.env.SMTP_ENABLED !== 'true') {
      return res.status(503).json({
        message: "Password recovery email delivery is unavailable because SMTP is disabled in production.",
      });
    }

    const user = await findIdentity(email);

    if (!user || user.status === 'blocked') {
      // Do not reveal if user exists or account status
      return res.json({ message: "If that email address is in our database, we will send you an email to reset your password." });
    }

    const otp = generateOTP();
    const otpHash = hashOtp(otp);
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    user.resetOtpHash = otpHash;
    user.resetOtpExpires = otpExpires;
    user.lastOtpSentAt = new Date();
    await user.save();

    // Send OTP via email
    try {
      await sendOtpEmail(user.email, otp, 'reset');
    } catch (emailErr) {
      logger.warn({ err: emailErr, email: user.email }, 'Failed to send reset OTP email');
    }

    const response = {
      message: "If that email address is in our database, we will send you an email to reset your password.",
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.json(response);
  } catch (error) {
    logger.error({ err: error.message }, 'Forgot password failed');
    return res.status(500).json({
      message: "Failed to process forgot password request",
    });
  }
};

export const verifyResetOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (typeof email !== 'string' || !email.trim() || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Email and OTP are required" });
    }

    const user = await findIdentity(email);

    if (!user || user.status === 'blocked') {
      return res.status(400).json({ message: "Invalid OTP or Email" });
    }

    const otpHash = hashOtp(otp);

    if (!user.resetOtpHash || !user.resetOtpExpires || new Date() > user.resetOtpExpires || !otpHashesEqual(user.resetOtpHash, otpHash)) {
      await recordFailedOtpAttempt(user);
      return res.status(400).json({ message: "Invalid or expired OTP" });
    }

    await resetOtpAttempts(user);
    return res.json({
      message: "OTP verified successfully. You can now reset your password.",
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Verify reset OTP failed');
    return res.status(500).json({
      message: "Failed to verify reset OTP",
    });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (typeof email !== 'string' || !email.trim() || typeof otp !== 'string' || !/^\d{6}$/.test(otp) || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ message: "Email, OTP and new password are required" });
    }

    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ 
        message: "Password must be 8-128 characters long and contain an uppercase letter, a lowercase letter, and a number" 
      });
    }

    const user = await findIdentity(email);

    if (!user || user.status === 'blocked') {
      return res.status(400).json({ message: "Invalid OTP or Email" });
    }

    const otpHash = hashOtp(otp);

    if (!user.resetOtpHash || !user.resetOtpExpires || new Date() > user.resetOtpExpires || !otpHashesEqual(user.resetOtpHash, otpHash)) {
      await recordFailedOtpAttempt(user);
      return res.status(400).json({ message: "Invalid or expired OTP" });
    }

    const changed = await User.findOneAndUpdate({ _id: user._id, resetOtpHash: otpHash,
      resetOtpExpires: { $gte: new Date() } }, {
      $set: {
        password: await bcrypt.hash(newPassword, 10), resetOtpHash: null, resetOtpExpires: null,
        otpAttempts: 0, otpLockedUntil: null,
      },
      $inc: { authorizationVersion: 1 },
    });
    if (!changed) return res.status(409).json({ message: 'Reset OTP already consumed or expired' });

    try {
      const { disconnectAccountSockets } = await import('../services/socketService.js');
      disconnectAccountSockets(user._id);
    } catch {}

    return res.json({
      message: "Password reset successfully. You can now login.",
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Reset password failed');
    return res.status(500).json({
      message: "Failed to reset password",
    });
  }
};

export const getMe = async (req, res) => {
  const { publicUser } = await import('../utils/publicUser.js');
  return res.json({
    user: publicUser(req.user),
  });
};

export const logoutUser = async (req, res) => {
  try {
    let token = req.headers.authorization;
    if (token && token.startsWith('Bearer ')) {
      token = token.split(' ')[1];
    }

    if (!token) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_TOKEN', message: 'No token provided', requestId: req.requestId },
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], ignoreExpiration: true });
    } catch {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid token signature', requestId: req.requestId },
      });
    }

    await revokeToken(token, { reason: 'logout', userId: decoded.id });

    try {
      const { disconnectTokenSockets } = await import('../services/socketService.js');
      disconnectTokenSockets(token);
    } catch {}

    return res.status(200).json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    if (error.code === 'REVOCATION_STORAGE_UNAVAILABLE') {
      return res.status(503).json({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Logout service temporarily unavailable; please retry',
          requestId: req.requestId,
        },
      });
    }
    logger.error({ err: error.message }, 'Failed to process logout');
    return res.status(500).json({
      success: false,
      message: 'Failed to process logout',
    });
  }
};
