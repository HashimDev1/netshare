import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import { validateProductionSecurityConfig } from '../config/env.js';
import {
  getEmailDeliveryAvailability,
  getEmailDiagnostics,
  resetEmailDiagnosticsForTests,
  verifySmtpConnection,
} from '../services/emailService.js';
import { resetAuthRateLimitsForTests } from '../middleware/securityMiddleware.js';

const extractSixDigitOtp = (body = {}) => {
  const fromText = String(body.textContent || '').match(/Verification Code:\s*(\d{6})/i);
  if (fromText) return fromText[1];
  const fromHtml = String(body.htmlContent || '').match(/letter-spacing:8px[^>]*>(\d{6})</i);
  return fromHtml ? fromHtml[1] : null;
};

describe('Production OTP & Provider-Aware Email Delivery (Brevo / Resend / SMTP)', () => {
  const prefix = `prod_email_${Date.now()}`;
  const password = 'StrongPassword123';
  const createdEmails = [];
  const origFetch = globalThis.fetch;

  const trackEmail = (suffix) => {
    const email = `${prefix}_${suffix}@example.com`;
    createdEmails.push(email);
    return email;
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await Promise.all([User.init(), Wallet.init()]);
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = origFetch;
    resetAuthRateLimitsForTests();
    resetEmailDiagnosticsForTests();
    vi.stubEnv('DEV_SKIP_OTP_VERIFICATION', 'false');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'false');
    vi.stubEnv('EMAIL_PROVIDER', 'auto');
    vi.stubEnv('EMAIL_API_KEY', '');
    vi.stubEnv('BREVO_API_KEY', '');
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('EMAIL_FROM', '');
    vi.stubEnv('SMTP_FROM', '');
    vi.stubEnv('SMTP_USER', '');
    vi.stubEnv('SMTP_PASS', '');
    vi.stubEnv('SMTP_HOST', '');
    vi.stubEnv('SMTP_ENABLED', 'false');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    globalThis.fetch = origFetch;
    resetEmailDiagnosticsForTests();
    const users = await User.find({ email: { $in: createdEmails } }).select('_id');
    const userIds = users.map((u) => u._id);
    await Wallet.deleteMany({ userId: { $in: userIds } });
    await User.deleteMany({ _id: { $in: userIds } });
  });

  it('delivers signup OTP, resend OTP, and password recovery via Brevo HTTPS API in production when SMTP_ENABLED=false', async () => {
    const sentPayloads = [];
    const secretBrevoKey = 'xkeysib-super-secret-regression-key';
    globalThis.fetch = async (url, init) => {
      const headers = init?.headers || {};
      const body = init?.body ? JSON.parse(init.body) : null;
      sentPayloads.push({ url, method: init?.method || 'GET', headers, body });
      if (String(url).includes('/v3/account')) {
        return new Response(JSON.stringify({ email: 'verified@netshare.io' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ messageId: `<brevo_${sentPayloads.length}@netshare.io>` }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_ENABLED', 'false');
    vi.stubEnv('EMAIL_PROVIDER', 'brevo');
    vi.stubEnv('EMAIL_API_KEY', secretBrevoKey);
    vi.stubEnv('EMAIL_FROM', 'verified@netshare.io');
    vi.stubEnv('MONGO_URI', 'mongodb+srv://user:pass@cluster.mongodb.net/netshare_db');
    vi.stubEnv('JWT_SECRET', 'prod_jwt_secret_over_32_characters_long_abc123');

    expect(validateProductionSecurityConfig(process.env)).toEqual({ ok: true, errors: [] });

    const availability = getEmailDeliveryAvailability();
    expect(availability.available).toBe(true);
    expect(availability.configured).toBe(true);
    expect(availability.transportType).toBe('https_api');
    expect(availability.provider).toBe('brevo');

    // Before first email submission: configured=true, available=true, providerAccepted=false
    const preReady = await request(app).get('/health/ready');
    expect(preReady.body.integrations.emailStatus).toMatchObject({
      provider: 'brevo',
      transportType: 'https_api',
      configured: true,
      available: true,
      providerAccepted: false,
      inboxDeliveryConfirmed: false,
    });
    expect(preReady.body.integrations.email).not.toBe('disabled');
    expect(preReady.body.integrations.email).not.toBe('unavailable');

    const userEmail = trackEmail('brevo_prod');
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Brevo Prod Client',
      email: userEmail,
      password,
      role: 'platform_client',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.otpDelivered).toBe(true);
    expect(regRes.body.devOtp).toBeUndefined();
    expect(regRes.body.message).toContain('Spam folder');
    expect(JSON.stringify(regRes.body)).not.toContain(secretBrevoKey);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(sentPayloads[0].headers['api-key']).toBe(secretBrevoKey);

    const signupOtp = extractSixDigitOtp(sentPayloads[0].body);
    expect(signupOtp).toMatch(/^\d{6}$/);

    // Verify signup OTP completes activation and triggers welcome security email via Brevo
    const verifyRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: userEmail,
      otp: signupOtp,
      verificationToken: regRes.body.verificationToken,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.token).toEqual(expect.any(String));

    // Allow immediate forgot-password without hitting 60s resend cooldown in test
    await User.updateOne({ email: userEmail }, { $set: { lastOtpSentAt: new Date(Date.now() - 120_000) } });

    const forgotRes = await request(app).post('/api/auth/forgot-password').send({ email: userEmail });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.otpDelivered).toBe(true);
    expect(forgotRes.body.devOtp).toBeUndefined();
    expect(forgotRes.body.message).not.toMatch(/SMTP is disabled/i);

    const resetEmailPayload = sentPayloads.find((call) => String(call.body?.subject || '').includes('Password Reset OTP'));
    expect(resetEmailPayload).toBeDefined();
    const resetOtp = extractSixDigitOtp(resetEmailPayload.body);
    expect(resetOtp).toMatch(/^\d{6}$/);

    // Unknown address preserves account enumeration protection
    const unknownForgot = await request(app).post('/api/auth/forgot-password').send({ email: `${prefix}_nobody@example.com` });
    expect(unknownForgot.status).toBe(200);
    expect(unknownForgot.body.message).toContain('If that email address is registered and verified');

    const verifyReset = await request(app).post('/api/auth/verify-reset-otp').send({
      email: userEmail,
      otp: resetOtp,
    });
    expect(verifyReset.status).toBe(200);
    expect(verifyReset.body.resetToken).toEqual(expect.any(String));

    const resetDone = await request(app).post('/api/auth/reset-password').send({
      email: userEmail,
      resetToken: verifyReset.body.resetToken,
      newPassword: 'UpdatedBrevoPassword123',
    });
    expect(resetDone.status).toBe(200);

    // Replay reset token is blocked
    const replay = await request(app).post('/api/auth/reset-password').send({
      email: userEmail,
      resetToken: verifyReset.body.resetToken,
      newPassword: 'AnotherPassword123',
    });
    expect([400, 409]).toContain(replay.status);

    // After provider accepts submission: providerAccepted becomes true (distinguished from confirmed inbox delivery)
    const postReady = await request(app).get('/health/ready');
    expect(postReady.body.integrations.emailStatus).toMatchObject({
      provider: 'brevo',
      configured: true,
      available: true,
      providerAccepted: true,
      inboxDeliveryConfirmed: false,
    });
  });

  it('recognizes local development Gmail SMTP as available even when HTTPS keys are absent', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('EMAIL_PROVIDER', 'auto');
    vi.stubEnv('SMTP_ENABLED', 'true');
    vi.stubEnv('SMTP_HOST', 'smtp.gmail.com');
    vi.stubEnv('SMTP_PORT', '587');
    vi.stubEnv('SMTP_USER', 'dev@example.com');
    vi.stubEnv('SMTP_PASS', 'abcd efgh ijkl mnop');
    vi.stubEnv('SMTP_FROM', 'dev@example.com');

    const availability = getEmailDeliveryAvailability();
    expect(availability.available).toBe(true);
    expect(availability.configured).toBe(true);
    expect(availability.transportType).toBe('smtp');
    expect(availability.provider).toBe('gmail');
  });

  it('rejects missing or placeholder Brevo credentials and detects rejected API keys in diagnostics without leaking secrets', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_ENABLED', 'false');
    vi.stubEnv('EMAIL_PROVIDER', 'brevo');
    vi.stubEnv('EMAIL_API_KEY', '__REQUIRED_BREVO_API_KEY__');
    vi.stubEnv('EMAIL_FROM', '');

    const configCheck = validateProductionSecurityConfig({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb+srv://u:p@c.mongodb.net/netshare_db',
      JWT_SECRET: 'prod_jwt_secret_over_32_characters_long_abc123',
      EMAIL_PROVIDER: 'brevo',
      EMAIL_API_KEY: '__REQUIRED_BREVO_API_KEY__',
      EMAIL_FROM: '',
      SMTP_ENABLED: 'false',
    });
    expect(configCheck.ok).toBe(false);
    expect(configCheck.errors.some((e) => e.includes('EMAIL_API_KEY'))).toBe(true);
    expect(configCheck.errors.some((e) => e.includes('EMAIL_FROM'))).toBe(true);

    const missingAvail = getEmailDeliveryAvailability();
    expect(missingAvail.available).toBe(false);
    expect(missingAvail.reasonCode).toBe('HTTPS_EMAIL_NOT_CONFIGURED');
    expect(missingAvail.reason).not.toMatch(/SMTP is disabled/i);

    const regMissing = await request(app).post('/api/auth/register').send({
      name: 'Missing Brevo Key',
      email: trackEmail('missing_key'),
      password,
      role: 'platform_client',
    });
    expect(regMissing.status).toBe(503);
    expect(regMissing.body.message).toMatch(/Brevo/i);

    const forgotMissing = await request(app).post('/api/auth/forgot-password').send({ email: 'any@example.com' });
    expect(forgotMissing.status).toBe(503);
    expect(forgotMissing.body.message).toMatch(/Brevo/i);

    // Configured key rejected by Brevo (401 Unauthorized)
    const badKey = 'xkeysib-invalid-key-999';
    vi.stubEnv('EMAIL_API_KEY', badKey);
    vi.stubEnv('EMAIL_FROM', 'verified@netshare.io');

    globalThis.fetch = async (url) => {
      if (String(url).includes('/v3/account')) {
        return new Response(JSON.stringify({ message: `Key not found ${badKey}` }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
    };

    const verifyRes = await verifySmtpConnection();
    expect(verifyRes.ok).toBe(false);
    expect(verifyRes.configured).toBe(true);
    expect(verifyRes.available).toBe(false);
    expect(verifyRes.providerAccepted).toBe(false);
    expect(JSON.stringify(verifyRes)).not.toContain(badKey);

    const diag = getEmailDiagnostics();
    expect(diag.configured).toBe(true);
    expect(diag.available).toBe(false);
    expect(diag.providerAccepted).toBe(false);
    expect(diag.inboxDeliveryConfirmed).toBe(false);
    expect(JSON.stringify(diag)).not.toContain(badKey);
  });

  it('preserves previous OTP snapshots and fails safely when Brevo returns a transient 502 error', async () => {
    const email = trackEmail('provider_failure');
    const prevHash = crypto.createHash('sha256').update('445566').digest('hex');
    const prevExpires = new Date(Date.now() + 600_000);

    await User.create({
      name: 'Provider Outage User',
      email,
      password: await bcrypt.hash(password, 10),
      role: 'platform_client',
      isVerified: true,
      resetOtpHash: prevHash,
      resetOtpExpires: prevExpires,
      lastOtpSentAt: new Date(Date.now() - 120_000),
    });

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_ENABLED', 'false');
    vi.stubEnv('EMAIL_PROVIDER', 'brevo');
    vi.stubEnv('EMAIL_API_KEY', 'xkeysib-transient-test');
    vi.stubEnv('EMAIL_FROM', 'verified@netshare.io');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'Upstream gateway timeout' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });

    const forgotFail = await request(app).post('/api/auth/forgot-password').send({ email });
    expect(forgotFail.status).toBe(503);
    expect(forgotFail.body.code).toBe('EMAIL_DELIVERY_FAILED');
    expect(forgotFail.body.otpDelivered).toBe(false);

    const stored = await User.findOne({ email });
    expect(stored.resetOtpHash).toBe(prevHash);
    expect(stored.resetOtpExpires.getTime()).toBe(prevExpires.getTime());
  });

  it('supports admin password-recovery OTP and admin email diagnostics verification under Brevo with SMTP_ENABLED=false', async () => {
    const adminEmail = trackEmail('admin_otp');
    await User.create({
      name: 'NetShare Admin',
      email: adminEmail,
      password: await bcrypt.hash(password, 10),
      role: 'admin',
      isVerified: true,
      lastOtpSentAt: new Date(Date.now() - 120_000),
    });

    const captured = [];
    globalThis.fetch = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      captured.push({ url, body });
      if (String(url).includes('/v3/account')) {
        return new Response(JSON.stringify({ email: 'verified@netshare.io' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ messageId: `<admin_msg_${captured.length}@netshare.io>` }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_ENABLED', 'false');
    vi.stubEnv('EMAIL_PROVIDER', 'brevo');
    vi.stubEnv('EMAIL_API_KEY', 'xkeysib-admin-valid-key');
    vi.stubEnv('EMAIL_FROM', 'verified@netshare.io');

    // Admin login -> JWT
    const loginRes = await request(app).post('/api/auth/login').send({ email: adminEmail, password });
    expect(loginRes.status).toBe(200);
    const adminToken = loginRes.body.token;

    // Admin infrastructure test-email endpoint verifies Brevo without failing on SMTP_ENABLED=false
    const testEmailRes = await request(app)
      .post('/api/admin/infrastructure/test-email')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(testEmailRes.status).toBe(200);
    expect(testEmailRes.body.verification.ok).toBe(true);
    expect(testEmailRes.body.verification.provider).toBe('brevo');
    expect(testEmailRes.body.verification.acceptedByEmailProvider).toBe(true);

    const emailCard = testEmailRes.body.infrastructure.find((item) => item.id === 'email_smtp');
    expect(emailCard.health).toBe('healthy');
    expect(emailCard.statusLabel).toContain('Brevo HTTPS API');
    expect(emailCard.providerAccepted).toBe(true);

    // Admin password-recovery OTP flow
    const adminForgot = await request(app).post('/api/auth/forgot-password').send({ email: adminEmail });
    expect(adminForgot.status).toBe(200);
    expect(adminForgot.body.otpDelivered).toBe(true);

    const otpMsg = captured.find((c) => String(c.body?.subject || '').includes('Password Reset OTP'));
    const adminOtp = extractSixDigitOtp(otpMsg.body);
    expect(adminOtp).toMatch(/^\d{6}$/);

    const verifyAdminOtp = await request(app).post('/api/auth/verify-reset-otp').send({
      email: adminEmail,
      otp: adminOtp,
    });
    expect(verifyAdminOtp.status).toBe(200);
    expect(verifyAdminOtp.body.resetToken).toEqual(expect.any(String));
  });
});
