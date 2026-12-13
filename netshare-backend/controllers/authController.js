import bcrypt from "bcryptjs";
import crypto from "crypto";
import User from "../models/User.js";
import Wallet from "../models/Wallet.js";
import generateToken, {
  generateResetAuthorizationToken,
  generateVerificationChallengeToken,
  verifyScopedToken,
} from "../utils/generateToken.js";
import { isValidEmail, isStrongPassword, isValidPhone } from "../utils/validation.js";
import {
  getEmailDeliveryAvailability,
  sendOtpEmail,
  sendSecurityNotificationEmail,
} from '../services/emailService.js';
import { findIdentity, normalizePhone } from '../services/identityService.js';
import logger from '../lib/logger.js';
import { isUnverifiedDevRegistrationEnabled } from '../config/env.js';
import { resolveNotificationPreferences } from '../utils/publicUser.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { recordFailedOtpAttempt, resetOtpAttempts } from '../middleware/otpProtection.js';
import { recordFailedLoginAttempt, clearFailedLoginAttempts } from '../middleware/securityMiddleware.js';

const RESEND_COOLDOWN_SECONDS = 60;

// Helper to generate a 6-digit OTP
const generateOTP = () => crypto.randomInt(100000, 1000000).toString();

const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex');

const otpHashesEqual = (storedHex, submittedHex) => {
  if (typeof storedHex !== 'string' || typeof submittedHex !== 'string') return false;
  if (storedHex.length !== 64 || submittedHex.length !== 64) return false;
  const a = Buffer.from(storedHex, 'hex');
  const b = Buffer.from(submittedHex, 'hex');
  return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
};

const getResendCooldownRemaining = (user) => {
  if (!user?.lastOtpSentAt) return 0;
  const elapsedMs = Date.now() - new Date(user.lastOtpSentAt).getTime();
  if (elapsedMs >= RESEND_COOLDOWN_SECONDS * 1000) return 0;
  return Math.max(1, Math.ceil((RESEND_COOLDOWN_SECONDS * 1000 - elapsedMs) / 1000));
};

// Explicit verification policy:
// - Production fails closed if any dev bypass flag is enabled, or if no email provider (Brevo/Resend HTTPS API or SMTP) is configured.
// - SMTP_ENABLED=false NEVER authorizes verification bypass on its own, and does not block HTTPS email providers like Brevo.
// - Direct unverified registration requires NODE_ENV=development AND explicit env flags, and ignores request overrides.
const isEmailAvailableForAuth = (availability = getEmailDeliveryAvailability()) =>
  availability.available
  || (process.env.VITEST === 'true' && availability.transportType === 'smtp' && availability.enabled);

const resolveVerificationPolicy = () => {
  const isProd = process.env.NODE_ENV === 'production';
  const isDev = process.env.NODE_ENV === 'development';
  const emailAvailability = getEmailDeliveryAvailability();
  const emailAvailable = isEmailAvailableForAuth(emailAvailability);
  const bypassRequested = isUnverifiedDevRegistrationEnabled(process.env);

  if (isProd && bypassRequested) {
    return {
      failClosed: true,
      reason: 'UNVERIFIED_BYPASS_FORBIDDEN_IN_PRODUCTION',
      status: 503,
      message: 'Unverified registration bypass is forbidden in production.',
      allowDirectDevBypass: false,
      requireOtp: true,
      isProd,
      emailAvailable,
      emailProvider: emailAvailability.provider,
    };
  }

  if (isProd && !emailAvailable) {
    return {
      failClosed: true,
      reason: emailAvailability.reasonCode || 'EMAIL_DELIVERY_UNAVAILABLE',
      status: 503,
      message: emailAvailability.reason || 'Email verification is unavailable in production because no email provider is configured.',
      allowDirectDevBypass: false,
      requireOtp: true,
      isProd,
      emailAvailable: false,
      emailProvider: emailAvailability.provider,
    };
  }

  const allowDirectDevBypass = !isProd && isDev && bypassRequested;
  return {
    failClosed: false,
    allowDirectDevBypass,
    requireOtp: !allowDirectDevBypass,
    isProd,
    emailAvailable,
    emailProvider: emailAvailability.provider,
  };
};

// Never include devOtp when a real email delivery provider is configured, in production, or outside headless Vitest runs.
const isDevResponseEnvironment = () =>
  process.env.VITEST === 'true'
  && !getEmailDeliveryAvailability().available
  && process.env.NODE_ENV !== 'production';

const authUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  isVerified: Boolean(user.isVerified),
  notificationPreferences: resolveNotificationPreferences(user.notificationPreferences),
});

// Idempotent direct-signup activation: provisions wallet only when explicit dev test bypass is active.
const activateDirectAccount = async (user) => {
  const isProd = process.env.NODE_ENV === 'production';
  const balance = !isProd && (user.role === 'platform_client' || user.role === 'both') ? 500 : 0;
  try {
    await Wallet.updateOne(
      { userId: user._id },
      { $setOnInsert: { userId: user._id, balance } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== 11000 || !await Wallet.exists({ userId: user._id })) throw error;
  }
  await User.updateOne(
    { _id: user._id, isVerified: false },
    {
      $set: {
        isVerified: true,
        signupOtpHash: null,
        signupOtpExpires: null,
        otpAttempts: 0,
        otpLockedUntil: null,
      },
    }
  );
};

const resolveChallengeEmail = (bodyEmail, verificationToken) => {
  const normalizedBody = typeof bodyEmail === 'string' && bodyEmail.trim()
    ? bodyEmail.trim().toLowerCase()
    : '';

  if (!verificationToken) {
    return { email: normalizedBody, tokenUserId: null };
  }

  const decoded = verifyScopedToken(verificationToken, 'email_verification');
  const tokenEmail = String(decoded.email || '').trim().toLowerCase();

  if (normalizedBody && tokenEmail && normalizedBody !== tokenEmail) {
    throw Object.assign(new Error('Verification challenge does not match this email address'), {
      status: 403,
      code: 'VERIFICATION_CONTEXT_MISMATCH',
    });
  }

  return {
    email: tokenEmail || normalizedBody,
    tokenUserId: String(decoded.sub),
    tokenAuthV: decoded.authorizationVersion,
  };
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
        message: "Password must be 8-128 characters long and contain an uppercase letter, a lowercase letter, and a number",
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
      if (existingUser.isVerified !== true) {
        if (!requireOtp) {
          return res.status(409).json({
            message: 'Account already created. Sign in with your password to finish activation.',
          });
        }
        return res.status(409).json({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          verificationRequired: true,
          email: existingUser.email,
          resendCooldownRemaining: getResendCooldownRemaining(existingUser),
          message: 'Account already created but not verified. Request a new OTP.',
        });
      }
      return res.status(409).json({ message: 'Email already registered' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const otp = requireOtp ? generateOTP() : null;
    const otpHash = otp ? hashOtp(otp) : null;
    const otpExpires = otp ? new Date(Date.now() + 10 * 60 * 1000) : null;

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
      user.isVerified = true;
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

    const verificationToken = generateVerificationChallengeToken(user, 'email_verification');

    let mailResult;
    try {
      mailResult = await sendOtpEmail(user.email, otp, 'signup');
    } catch (emailErr) {
      logger.warn({ userId: user._id, err: emailErr.message }, 'Verification delivery failed');
      return res.status(503).json({
        code: 'EMAIL_DELIVERY_FAILED',
        verificationRequired: true,
        otpDelivered: false,
        userId: user._id,
        email: user.email,
        identifier: user.email,
        verificationToken,
        message: "We couldn't send your verification code. Please try again.",
      });
    }

    const otpDelivered = Boolean(mailResult?.acceptedByEmailProvider ?? mailResult?.acceptedBySmtp);
    const response = {
      message: otpDelivered
        ? 'Check your email for your verification code, including your Spam folder.'
        : 'Account created. Email delivery is disabled in this test environment.',
      verificationRequired: true,
      otpDelivered,
      userId: user._id,
      email: user.email,
      identifier: user.email,
      role: user.role,
      verificationMethod: 'email',
      verificationToken,
      resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.status(201).json(response);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Email already registered' });
    logger.error({ err: error.message }, 'Registration failed');
    return res.status(500).json({ message: "Registration failed" });
  }
};

export const verifySignupOtp = async (req, res) => {
  try {
    const policy = resolveVerificationPolicy();
    if (policy.failClosed && policy.reason === 'UNVERIFIED_BYPASS_FORBIDDEN_IN_PRODUCTION') {
      return res.status(policy.status).json({ message: policy.message });
    }

    const { otp, verificationToken } = req.body;
    let resolved;
    try {
      resolved = resolveChallengeEmail(req.body.email, verificationToken);
    } catch (tokenErr) {
      return res.status(tokenErr.status || 401).json({
        code: tokenErr.code || 'INVALID_VERIFICATION_TOKEN',
        message: tokenErr.message || 'Verification challenge expired or invalid',
      });
    }

    if (!resolved.email || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Email and 6-digit OTP are required" });
    }

    const user = await findIdentity(resolved.email);

    if (policy.allowDirectDevBypass && (!user || user.isVerified !== false || !user.signupOtpHash)) {
      return res.status(409).json({ message: 'Signup OTP is disabled for local development. Sign in with your password instead.' });
    }

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (resolved.tokenUserId && String(user._id) !== resolved.tokenUserId) {
      return res.status(403).json({
        code: 'VERIFICATION_CONTEXT_MISMATCH',
        message: 'Verification challenge does not match this account.',
      });
    }

    if (user.isVerified === true) {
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

    const verified = await runTransaction(async (session) => {
      const changed = await User.findOneAndUpdate(
        {
          _id: user._id,
          isVerified: { $ne: true },
          signupOtpHash: otpHash,
          signupOtpExpires: { $gte: new Date() },
        },
        {
          $set: {
            isVerified: true,
            signupOtpHash: null,
            signupOtpExpires: null,
            otpAttempts: 0,
            otpLockedUntil: null,
          },
        },
        { new: true, session }
      );
      if (!changed) return false;
      const existingWallet = await Wallet.exists({ userId: user._id }).session(session);
      if (!existingWallet) {
        await Wallet.create(
          [{
            userId: user._id,
            balance: !policy.isProd && (user.role === 'platform_client' || user.role === 'both') ? 500 : 0,
          }],
          { session }
        );
      }
      return true;
    });

    if (!verified) {
      return res.status(409).json({ message: 'OTP already consumed, changed, or expired' });
    }

    user.isVerified = true;

    sendSecurityNotificationEmail(user.email, {
      title: 'Email Verified — Welcome to NetShare',
      message: 'Your NetShare email address has been verified and your account is now active.',
      eventType: 'email_verified',
      link: user.role === 'node_participant' ? '/node/dashboard' : '/client/dashboard',
    }).catch(() => {});

    return res.json({
      message: "Email verified successfully!",
      token: generateToken(user),
      user: authUser(user),
    });
  } catch (error) {
    if (error.status === 503) {
      return res.status(503).json({
        message: 'Verification needs MongoDB replica set transactions. Configure a replica set, then retry or request a new OTP if the code expired.',
      });
    }
    logger.error({ err: error.message }, 'Verification failed');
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

    const { verificationToken } = req.body;
    let resolved;
    try {
      resolved = resolveChallengeEmail(req.body.email, verificationToken);
    } catch (tokenErr) {
      return res.status(tokenErr.status || 401).json({
        code: tokenErr.code || 'INVALID_VERIFICATION_TOKEN',
        message: tokenErr.message || 'Verification challenge expired or invalid',
      });
    }

    if (!resolved.email) {
      return res.status(400).json({ message: "Email is required" });
    }

    const user = await findIdentity(resolved.email);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (resolved.tokenUserId && String(user._id) !== resolved.tokenUserId) {
      return res.status(403).json({
        code: 'VERIFICATION_CONTEXT_MISMATCH',
        message: 'Verification challenge does not match this account.',
      });
    }

    if (user.isVerified === true) {
      return res.status(400).json({ message: "User is already verified" });
    }

    // Preserve previous OTP snapshot so a transient SMTP failure never invalidates a usable code
    const prevSnapshot = {
      signupOtpHash: user.signupOtpHash,
      signupOtpExpires: user.signupOtpExpires,
      lastOtpSentAt: user.lastOtpSentAt,
    };

    const otp = generateOTP();
    const otpHash = hashOtp(otp);
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000);

    user.signupOtpHash = otpHash;
    user.signupOtpExpires = otpExpires;
    user.lastOtpSentAt = new Date();
    await user.save();

    let mailResult;
    try {
      mailResult = await sendOtpEmail(user.email, otp, 'resend');
    } catch (emailErr) {
      await User.updateOne({ _id: user._id }, { $set: prevSnapshot }).catch(() => {});
      logger.warn({ userId: user._id, err: emailErr.message }, 'Resend OTP email delivery failed');
      return res.status(503).json({
        code: 'EMAIL_DELIVERY_FAILED',
        message: "We couldn't send your verification code. Please try again.",
        otpDelivered: false,
      });
    }

    const otpDelivered = Boolean(mailResult?.acceptedByEmailProvider ?? mailResult?.acceptedBySmtp);
    const response = {
      message: otpDelivered
        ? 'Check your email for your verification code, including your Spam folder.'
        : 'New OTP generated, but email delivery is disabled in this test environment.',
      otpDelivered,
      resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.json(response);
  } catch (error) {
    logger.error({ err: error.message }, 'Failed to resend OTP');
    return res.status(500).json({ message: "Failed to resend OTP" });
  }
};

export const getVerificationStatus = async (req, res) => {
  try {
    const verificationToken = req.body?.verificationToken || req.query?.verificationToken;
    if (!verificationToken || typeof verificationToken !== 'string') {
      return res.status(400).json({ message: 'Verification token is required' });
    }

    const decoded = verifyScopedToken(verificationToken, 'email_verification');
    const user = await User.findById(decoded.sub).select('email isVerified lastOtpSentAt status role');
    if (!user || user.email !== decoded.email) {
      return res.status(404).json({ message: 'Pending verification account not found' });
    }

    return res.json({
      email: user.email,
      isVerified: Boolean(user.isVerified),
      status: user.status,
      resendCooldownRemaining: getResendCooldownRemaining(user),
    });
  } catch (error) {
    return res.status(error.status || 401).json({
      code: 'INVALID_VERIFICATION_TOKEN',
      message: error.message || 'Verification session expired',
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

    // Authoritative check: enforce email verification before issuing any normal session JWT.
    if (user.isVerified !== true) {
      if (!policy.allowDirectDevBypass || policy.isProd) {
        const verificationToken = generateVerificationChallengeToken(user, 'email_verification');
        return res.status(403).json({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          verificationRequired: true,
          email: user.email,
          verificationToken,
          resendCooldownRemaining: getResendCooldownRemaining(user),
          message: "Please verify your email before logging in",
        });
      }
      await activateDirectAccount(user);
      user.isVerified = true;
      logger.warn({ userId: user._id }, 'Development-only signup OTP bypass used for existing account');
    }

    return res.json({
      message: "Login successful",
      token: generateToken(user),
      user: authUser(user),
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Login failed');
    return res.status(500).json({ message: "Login failed" });
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    const emailAvailability = getEmailDeliveryAvailability();
    if (process.env.NODE_ENV === 'production' && !isEmailAvailableForAuth(emailAvailability)) {
      return res.status(503).json({
        code: emailAvailability.reasonCode || 'EMAIL_DELIVERY_UNAVAILABLE',
        message: emailAvailability.reason || 'Password recovery email delivery is unavailable because no email provider is configured in production.',
      });
    }

    const user = await findIdentity(email);

    // Preserve account enumeration protection; also refuse password reset bypass for unverified accounts.
    if (!user || user.status === 'blocked' || user.isVerified !== true) {
      return res.json({
        message: "If that email address is registered and verified, check your email for your verification code, including your Spam folder.",
      });
    }

    const prevSnapshot = {
      resetOtpHash: user.resetOtpHash,
      resetOtpExpires: user.resetOtpExpires,
      lastOtpSentAt: user.lastOtpSentAt,
    };

    const otp = generateOTP();
    const otpHash = hashOtp(otp);
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000);

    user.resetOtpHash = otpHash;
    user.resetOtpExpires = otpExpires;
    user.lastOtpSentAt = new Date();
    await user.save();

    let mailResult;
    try {
      mailResult = await sendOtpEmail(user.email, otp, 'reset');
    } catch (emailErr) {
      await User.updateOne({ _id: user._id }, { $set: prevSnapshot }).catch(() => {});
      logger.warn({ err: emailErr.message, userId: user._id }, 'Failed to send reset OTP email');
      return res.status(503).json({
        code: 'EMAIL_DELIVERY_FAILED',
        message: "We couldn't send your verification code. Please try again.",
        otpDelivered: false,
      });
    }

    const otpDelivered = Boolean(mailResult?.acceptedByEmailProvider ?? mailResult?.acceptedBySmtp);
    const response = {
      message: otpDelivered
        ? 'If that email address is registered and verified, check your email for your verification code, including your Spam folder.'
        : 'Password reset code generated (email delivery is disabled in this test environment).',
      otpDelivered,
      resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    };

    if (isDevResponseEnvironment()) {
      response.devOtp = otp;
    }

    return res.json(response);
  } catch (error) {
    logger.error({ err: error.message }, 'Forgot password failed');
    return res.status(500).json({ message: "Failed to process forgot password request" });
  }
};

export const verifyResetOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (typeof email !== 'string' || !email.trim() || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Email and OTP are required" });
    }

    const user = await findIdentity(email);

    if (!user || user.status === 'blocked' || user.isVerified !== true) {
      return res.status(400).json({ message: "Invalid OTP or Email" });
    }

    const otpHash = hashOtp(otp);

    if (!user.resetOtpHash || !user.resetOtpExpires || new Date() > user.resetOtpExpires || !otpHashesEqual(user.resetOtpHash, otpHash)) {
      await recordFailedOtpAttempt(user);
      return res.status(400).json({ message: "Invalid or expired OTP" });
    }

    await resetOtpAttempts(user);

    const resetAuth = generateResetAuthorizationToken(user);
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          resetAuthorizationJti: resetAuth.jti,
          resetAuthorizationExpires: resetAuth.expiresAt,
        },
      }
    );

    return res.json({
      message: "OTP verified successfully. You can now reset your password.",
      resetToken: resetAuth.token,
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Verify reset OTP failed');
    return res.status(500).json({ message: "Failed to verify reset OTP" });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const { email, otp, resetToken, newPassword } = req.body;

    if (typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ message: "New password is required" });
    }

    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({
        message: "Password must be 8-128 characters long and contain an uppercase letter, a lowercase letter, and a number",
      });
    }

    let targetEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    let decodedReset = null;

    if (resetToken) {
      try {
        decodedReset = verifyScopedToken(resetToken, 'password_reset_authorization');
        const tokenEmail = String(decodedReset.email || '').trim().toLowerCase();
        if (targetEmail && targetEmail !== tokenEmail) {
          return res.status(403).json({ message: 'Reset authorization does not match email' });
        }
        targetEmail = tokenEmail;
      } catch {
        return res.status(400).json({ message: 'Invalid or expired reset authorization' });
      }
    } else if (!targetEmail || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Email, OTP and new password are required" });
    }

    const user = await findIdentity(targetEmail);
    if (!user || user.status === 'blocked' || user.isVerified !== true) {
      return res.status(400).json({ message: "Invalid OTP or Email" });
    }

    const now = new Date();
    const filter = {
      _id: user._id,
      status: { $ne: 'blocked' },
      isVerified: true,
    };

    if (decodedReset) {
      if (String(user._id) !== String(decodedReset.sub) || user.resetAuthorizationJti !== decodedReset.jti) {
        return res.status(400).json({ message: 'Reset authorization already used or invalid' });
      }
      filter.resetAuthorizationJti = decodedReset.jti;
      filter.resetAuthorizationExpires = { $gte: now };
    } else {
      const otpHash = hashOtp(otp);
      if (!user.resetOtpHash || !user.resetOtpExpires || now > user.resetOtpExpires || !otpHashesEqual(user.resetOtpHash, otpHash)) {
        await recordFailedOtpAttempt(user);
        return res.status(400).json({ message: "Invalid or expired OTP" });
      }
      filter.resetOtpHash = otpHash;
      filter.resetOtpExpires = { $gte: now };
    }

    const changed = await User.findOneAndUpdate(
      filter,
      {
        $set: {
          password: await bcrypt.hash(newPassword, 10),
          resetOtpHash: null,
          resetOtpExpires: null,
          resetAuthorizationJti: null,
          resetAuthorizationExpires: null,
          otpAttempts: 0,
          otpLockedUntil: null,
        },
        $inc: { authorizationVersion: 1 },
      }
    );

    if (!changed) {
      return res.status(409).json({ message: 'Reset authorization already consumed or expired' });
    }

    try {
      const { disconnectAccountSockets } = await import('../services/socketService.js');
      disconnectAccountSockets(user._id);
    } catch {}

    try {
      await sendSecurityNotificationEmail(user.email, {
        title: 'Password Reset Completed',
        message: 'Your NetShare account password was updated. Active sessions have been signed out for security.',
        eventType: 'password_reset',
      });
    } catch (emailErr) {
      logger.warn({ err: emailErr.message }, 'Failed to send password reset security notice');
    }

    return res.json({
      message: "Password reset successfully. You can now login.",
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Reset password failed');
    return res.status(500).json({ message: "Failed to reset password" });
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
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_TOKEN', message: 'No token provided', requestId: req.requestId },
      });
    }

    const token = authHeader.split(' ')[1];
    const jwt = (await import('jsonwebtoken')).default;
    const config = (await import('../config/env.js')).default;
    let decoded;
    try {
      decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], ignoreExpiration: true });
    } catch {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid token signature', requestId: req.requestId },
      });
    }

    const { revokeToken } = await import('../services/tokenRevocationService.js');
    await revokeToken(token, decoded.id, decoded.exp ? new Date(decoded.exp * 1000) : null);

    try {
      const { disconnectTokenSockets } = await import('../services/socketService.js');
      disconnectTokenSockets(token);
    } catch {}

    return res.status(200).json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    if (error.code === 'REVOCATION_STORE_UNAVAILABLE') {
      return res.status(503).json({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Logout service temporarily unavailable; please retry',
          requestId: req.requestId,
        },
      });
    }
    logger.error({ err: error.message }, 'Logout failed');
    return res.status(500).json({
      success: false,
      message: 'Failed to process logout',
    });
  }
};
