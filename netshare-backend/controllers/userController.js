import { isTimeZone } from '../services/morningEmailService.js';
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import User from '../models/User.js';
import { NOTIFICATION_PREF_KEYS, publicUser, resolveNotificationPreferences } from '../utils/publicUser.js';
import { validateProof } from '../services/paymentService.js';
import { changeAccountRole } from '../services/accountControlService.js';
import { normalizePhone } from '../services/identityService.js';
import { isStrongPassword, isValidEmail, isValidPhone } from "../utils/validation.js";
import {
  getEmailDeliveryAvailability,
  sendOtpEmail,
  sendSecurityNotificationEmail,
} from "../services/emailService.js";
import { recordFailedOtpAttempt, resetOtpAttempts } from "../middleware/otpProtection.js";
import logger from "../lib/logger.js";

export const getProfile = async (req, res) => {
  return res.json({
    user: publicUser(req.user),
  });
};

export const updateProfile = async (req, res) => {
  try {
    const { name, phone, profileImage, photo, notificationPreferences } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.length > 120) {
        return res.status(400).json({ message: "Name cannot be empty" });
      }
      req.user.name = name;
    }

    if (phone !== undefined) {
      if (req.user.verificationMethod === 'sms' && normalizePhone(phone) !== req.user.phone) {
        return res.status(400).json({ message: 'Verified mobile identity cannot be changed through profile editing' });
      }
      if (!isValidPhone(phone)) {
        return res.status(400).json({ message: "Invalid phone format" });
      }
      if (phone && !normalizePhone(phone)) return res.status(400).json({ message: 'Use an international phone number beginning with +' });
      req.user.phone = phone ? normalizePhone(phone) : '';
    }

    if (profileImage !== undefined) {
      if (profileImage !== '') return res.status(400).json({ message: 'Upload a PNG/JPEG photo; external image URLs are not accepted' });
      req.user.profileImage = '';
    }
    if (photo !== undefined) {
      if (!['image/png', 'image/jpeg'].includes(photo?.mimeType)) return res.status(400).json({ message: 'Photo must be PNG or JPEG' });
      const validated = validateProof(photo.mimeType, photo.base64);
      req.user.profileImage = `data:${photo.mimeType};base64,${validated.toString('base64')}`;
    }

    if (notificationPreferences !== undefined) {
      if (!notificationPreferences || typeof notificationPreferences !== 'object' || Array.isArray(notificationPreferences)) {
        return res.status(400).json({ message: 'notificationPreferences must be an object' });
      }
      const current = resolveNotificationPreferences(req.user.notificationPreferences);
      const next = { ...current };
      for (const key of NOTIFICATION_PREF_KEYS) {
        if (notificationPreferences[key] !== undefined) {
          if (typeof notificationPreferences[key] !== 'boolean') {
            return res.status(400).json({ message: `${key} must be a boolean` });
          }
          next[key] = notificationPreferences[key];
        }
      }
      req.user.notificationPreferences = next;
    }

    const updatedUser = await req.user.save();

    return res.json({
      message: "Profile updated successfully",
      user: publicUser(updatedUser),
    });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Mobile number already registered' });
    return res.status(error.status || 500).json({
      message: "Profile update failed",
      error: error.message,
    });
  }
};

export const changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;

    if (!oldPassword || !newPassword) {
      return res.status(400).json({ message: "Old and new passwords are required" });
    }

    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ 
        message: "New password must be at least 8 characters long, contain an uppercase letter, a lowercase letter, and a number" 
      });
    }

    const account = await User.findById(req.user._id).select('password');
    const isMatch = typeof oldPassword === 'string' && account?.password && await bcrypt.compare(oldPassword, account.password);
    if (!isMatch) {
      return res.status(401).json({ message: "Incorrect old password" });
    }

    req.user.password = await bcrypt.hash(newPassword, 10);
    req.user.authorizationVersion = (req.user.authorizationVersion || 0) + 1;
    await req.user.save();

    try {
      const { disconnectAccountSockets } = await import('../services/socketService.js');
      disconnectAccountSockets(req.user._id);
    } catch {}

    let securityNoticeSent = false;
    try {
      const notice = await sendSecurityNotificationEmail(req.user.email, {
        title: 'Password Changed',
        message: 'Your NetShare account password was updated from Account Settings. All active sessions have been signed out for your protection.',
        eventType: 'password_changed',
      });
      securityNoticeSent = Boolean(notice?.acceptedByEmailProvider ?? notice?.acceptedBySmtp);
    } catch (emailErr) {
      logger.warn({ err: emailErr.message, userId: req.user._id }, 'Failed to send password change confirmation email');
    }

    return res.json({
      message: "Password changed successfully",
      securityNoticeSent,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to change password",
      error: error.message,
    });
  }
};

export const updateRole = async (req, res) => {
  if (req.body.confirm !== true) return res.status(400).json({ message: 'Confirm the role change' });
  try {
    const account = await User.findById(req.user._id).select('password');
    if (typeof req.body.password !== 'string' || !await bcrypt.compare(req.body.password, account.password)) {
      return res.status(401).json({ message: 'Current password required' });
    }
    const user = await changeAccountRole(req.user._id, req.body.role);
    const { disconnectAccountSockets } = await import('../services/socketService.js');
    disconnectAccountSockets(req.user._id);
    return res.json({ user: publicUser(user), message: 'Role updated; reopen your workspace' });
  } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : 'Role update failed' }); }
};

export const requestEmailChange = async (req, res) => {
  try {
    const newEmail = typeof req.body?.newEmail === 'string' ? req.body.newEmail.trim().toLowerCase() : '';
    const password = req.body?.password;

    if (!newEmail || !isValidEmail(newEmail)) {
      return res.status(400).json({ message: 'Enter a valid new email address' });
    }
    if (newEmail === req.user.email) {
      return res.status(400).json({ message: 'New email matches your current verified email address' });
    }
    if (typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Current password confirmation is required' });
    }

    const account = await User.findById(req.user._id).select('password email pendingEmailOtpHash pendingEmailOtpExpires pendingEmail');
    if (!account?.password || !(await bcrypt.compare(password, account.password))) {
      return res.status(401).json({ message: 'Incorrect current password' });
    }

    const emailAvailability = getEmailDeliveryAvailability();
    if (process.env.NODE_ENV === 'production' && !emailAvailability.available) {
      return res.status(503).json({
        code: emailAvailability.reasonCode || 'EMAIL_DELIVERY_UNAVAILABLE',
        message: emailAvailability.reason || 'Email verification is unavailable in production because no email provider is configured.',
      });
    }

    const conflict = await User.exists({ email: newEmail, _id: { $ne: req.user._id } });
    if (conflict) {
      return res.status(409).json({ message: 'That email address is already registered to another account' });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = crypto.createHash('sha256').update(otp).digest('hex');
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000);

    const prevSnapshot = {
      pendingEmail: account.pendingEmail || null,
      pendingEmailOtpHash: account.pendingEmailOtpHash || null,
      pendingEmailOtpExpires: account.pendingEmailOtpExpires || null,
    };

    await User.updateOne(
      { _id: req.user._id },
      { $set: { pendingEmail: newEmail, pendingEmailOtpHash: otpHash, pendingEmailOtpExpires: otpExpires } }
    );

    try {
      await sendOtpEmail(newEmail, otp, 'signup');
    } catch (emailErr) {
      await User.updateOne({ _id: req.user._id }, { $set: prevSnapshot }).catch(() => {});
      return res.status(503).json({ message: "We couldn't send your verification code. Please try again." });
    }

    return res.json({
      message: 'Check your new email for your verification code, including your Spam folder.',
      pendingEmail: newEmail,
    });
  } catch (error) {
    logger.error({ err: error.message, userId: req.user?._id }, 'Email change request failed');
    return res.status(500).json({ message: 'Failed to request email change' });
  }
};

export const verifyEmailChange = async (req, res) => {
  try {
    const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: 'Valid 6-digit OTP is required' });
    }

    const account = await User.findById(req.user._id);
    if (!account?.pendingEmail || !account.pendingEmailOtpHash || !account.pendingEmailOtpExpires || new Date() > account.pendingEmailOtpExpires) {
      return res.status(400).json({ message: 'Pending email verification expired or not requested' });
    }

    const submittedHash = crypto.createHash('sha256').update(otp).digest('hex');
    const storedBuf = Buffer.from(account.pendingEmailOtpHash, 'hex');
    const submittedBuf = Buffer.from(submittedHash, 'hex');
    if (storedBuf.length !== 32 || submittedBuf.length !== 32 || !crypto.timingSafeEqual(storedBuf, submittedBuf)) {
      await recordFailedOtpAttempt(account);
      return res.status(400).json({ message: 'Invalid verification code' });
    }

    const oldEmail = account.email;
    const newEmail = account.pendingEmail;
    account.email = newEmail;
    account.isVerified = true;
    account.pendingEmail = null;
    account.pendingEmailOtpHash = null;
    account.pendingEmailOtpExpires = null;
    account.authorizationVersion = (account.authorizationVersion || 0) + 1;
    await account.save();
    await resetOtpAttempts(account);

    try {
      const { disconnectAccountSockets } = await import('../services/socketService.js');
      disconnectAccountSockets(account._id);
    } catch {}

    sendSecurityNotificationEmail(oldEmail, {
      title: 'Account Email Changed',
      message: `Your NetShare account email was changed to ${newEmail}. Active sessions were signed out for protection.`,
      eventType: 'email_changed',
    }).catch(() => {});
    sendSecurityNotificationEmail(newEmail, {
      title: 'New Email Address Activated',
      message: 'Your new NetShare email address is now verified and active. Sign in again using your new email.',
      eventType: 'email_changed',
    }).catch(() => {});

    return res.json({
      message: 'Email address updated and verified. Please sign in again.',
      user: publicUser(account),
    });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'New email is already in use' });
    logger.error({ err: error.message, userId: req.user?._id }, 'Email change verification failed');
    return res.status(500).json({ message: 'Failed to verify new email' });
  }
};

export const getNotificationPreferences = async (req, res) => {
  return res.json({
    notificationPreferences: resolveNotificationPreferences(req.user?.notificationPreferences),
    mandatoryTransactionalEmails: [
      'registration_verification_otp',
      'password_recovery',
      'email_address_verification',
      'security_notifications',
      'payment_confirmations',
      'marketplace_orders',
      'withdrawal_confirmations',
    ],
  });
};

export const updateNotificationPreferences = async (req, res) => {
  try {
    const input = req.body?.notificationPreferences && typeof req.body.notificationPreferences === 'object'
      ? req.body.notificationPreferences
      : req.body;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return res.status(400).json({ message: 'Notification preferences payload must be an object' });
    }
    const current = resolveNotificationPreferences(req.user?.notificationPreferences);
    const next = { ...current };
    let changed = false;
    for (const key of NOTIFICATION_PREF_KEYS) {
      if (input[key] !== undefined) {
        if (typeof input[key] !== 'boolean') {
          return res.status(400).json({ message: `${key} must be a boolean` });
        }
        next[key] = input[key];
        changed = true;
      }
    }
    if (typeof input.timeZone === 'string' && isTimeZone(input.timeZone)) req.user.timeZone = input.timeZone;
    if (!changed) {
      return res.status(400).json({ message: 'Provide at least one supported notification preference boolean' });
    }
    req.user.notificationPreferences = next;
    const saved = await req.user.save();
    return res.json({
      message: 'Email notification preferences updated.',
      notificationPreferences: resolveNotificationPreferences(saved.notificationPreferences),
      user: publicUser(saved),
    });
  } catch (error) {
    logger.error({ err: error.message, userId: req.user?._id }, 'Failed to update notification preferences');
    return res.status(500).json({ message: 'Failed to update notification preferences' });
  }
};
