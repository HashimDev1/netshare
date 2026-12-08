import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import net from 'node:net';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import { resetAuthRateLimitsForTests } from '../middleware/securityMiddleware.js';
import { authenticateSocketHandshake } from '../services/socketService.js';

const isTcpUp = (host, port) =>
  new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(500);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => { sock.destroy(); resolve(false); });
    sock.connect(port, host);
  });

const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex');

describe('Mandatory Email Verification Policy Across Web, Node, Android & API', () => {
  const prefix = `verify_policy_${Date.now()}`;
  const password = 'StrongPassword123';
  const createdEmails = [];
  let mailpitLive = false;

  const trackEmail = (suffix) => {
    const email = `${prefix}_${suffix}@netshare.local`;
    createdEmails.push(email);
    return email;
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await Promise.all([User.init(), Wallet.init(), NodeDevice.init()]);
    mailpitLive = await isTcpUp('127.0.0.1', 1025) && await isTcpUp('127.0.0.1', 8025);
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
    resetAuthRateLimitsForTests();
    vi.stubEnv('DEV_SKIP_OTP_VERIFICATION', 'false');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'false');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    const users = await User.find({ email: { $in: createdEmails } }).select('_id');
    const userIds = users.map((u) => u._id);
    await NodeDevice.deleteMany({ userId: { $in: userIds } });
    await Wallet.deleteMany({ userId: { $in: userIds } });
    await User.deleteMany({ _id: { $in: userIds } });
  });

  it('rejects public admin role assignment and ignores dev-bypass payload flags', async () => {
    const adminAttempt = await request(app).post('/api/auth/register').send({
      name: 'Attempt Admin',
      email: trackEmail('admin_block'),
      password,
      role: 'admin',
      verificationMethod: 'email',
    });
    expect(adminAttempt.status).toBe(400);

    const bypassPayloadEmail = trackEmail('payload_bypass');
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Bypass Attempt',
      email: bypassPayloadEmail,
      password,
      role: 'platform_client',
      skipOtp: true,
      bypassVerification: true,
      isVerified: true,
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeUndefined();
    expect(reg.body.verificationRequired).toBe(true);
    expect(reg.body.verificationToken).toEqual(expect.any(String));

    const dbUser = await User.findOne({ email: bypassPayloadEmail });
    expect(dbUser.isVerified).toBe(false);
  });

  it('prevents normal JWT issuance, blocks protected APIs & sockets before OTP verification, then auto-logs in on valid OTP', async () => {
    const clientEmail = trackEmail('client_flow');
    if (mailpitLive) {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('SMTP_ENABLED', 'true');
      vi.stubEnv('SMTP_HOST', '127.0.0.1');
      vi.stubEnv('SMTP_PORT', '1025');
    }

    const reg = await request(app).post('/api/auth/register').send({
      name: 'Client User',
      email: clientEmail,
      password,
      role: 'platform_client',
      verificationMethod: 'email',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeUndefined();
    expect(reg.body.verificationRequired).toBe(true);
    if (mailpitLive) {
      // Never leak devOtp when active SMTP is enabled
      expect(reg.body.devOtp).toBeUndefined();
      expect(reg.body.message).toContain('Spam folder');
    }

    const verificationToken = reg.body.verificationToken;
    expect(verificationToken).toEqual(expect.any(String));

    // Scoped verificationToken MUST NOT grant access to protected endpoints or sockets
    for (const [method, path, body] of [
      ['get', '/api/auth/me'],
      ['get', '/api/users/profile'],
      ['get', '/api/wallet'],
      ['post', '/api/tasks', { targetUrl: 'https://example.com' }],
      ['post', '/api/nodes/register', { deviceName: 'Test Phone' }],
      ['post', '/api/marketplace/orders', {}],
      ['get', '/api/admin/infrastructure'],
    ]) {
      const res = await request(app)[method](path)
        .set('Authorization', `Bearer ${verificationToken}`)
        .send(body);
      expect(res.status).toBe(401);
    }

    // Even a forged/pre-existing JWT for an unverified user is rejected with 403 EMAIL_VERIFICATION_REQUIRED
    const unverifiedUser = await User.findOne({ email: clientEmail });
    const jwtMod = (await import('jsonwebtoken')).default;
    const config = (await import('../config/env.js')).default;
    const accessLikeToken = jwtMod.sign(
      { id: unverifiedUser._id, jti: crypto.randomUUID(), authorizationVersion: 0 },
      config.jwt.secret,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const protectedUnverified = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessLikeToken}`);
    expect(protectedUnverified.status).toBe(403);
    expect(protectedUnverified.body.code).toBe('EMAIL_VERIFICATION_REQUIRED');

    // Socket.IO rejects both verificationToken and unverified access token
    const verifyTokSockErr = await new Promise((resolve) => {
      authenticateSocketHandshake({ handshake: { auth: { token: verificationToken }, query: {}, headers: {} } }, resolve);
    });
    expect(verifyTokSockErr).toBeInstanceOf(Error);

    const accessSockErr = await new Promise((resolve) => {
      authenticateSocketHandshake({ handshake: { auth: { token: accessLikeToken }, query: {}, headers: {} } }, resolve);
    });
    expect(accessSockErr).toBeInstanceOf(Error);
    expect(accessSockErr.message).toMatch(/EMAIL_VERIFICATION_REQUIRED/i);

    // Binding check: verificationToken rejects wrong email
    const mismatchRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'someone.else@netshare.local',
      otp: '123456',
      verificationToken,
    });
    expect(mismatchRes.status).toBe(403);

    // Verification status endpoint restores email/cooldown cleanly without issuing session JWT
    const statusRes = await request(app).post('/api/auth/verification-status').send({ verificationToken });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.email).toBe(clientEmail);
    expect(statusRes.body.isVerified).toBe(false);
    expect(statusRes.body.token).toBeUndefined();

    // Set a known OTP hash cleanly (or retrieve from Mailpit if running) to test OTP verification
    const actualOtp = '482913';
    await User.updateOne(
      { _id: unverifiedUser._id },
      { $set: { signupOtpHash: hashOtp(actualOtp), signupOtpExpires: new Date(Date.now() + 600_000) } }
    );

    // Wrong OTP fails cleanly
    const badOtp = await request(app).post('/api/auth/verify-signup-otp').send({
      email: clientEmail,
      otp: '000000',
      verificationToken,
    });
    expect(badOtp.status).toBe(400);

    // Valid OTP verifies account and issues usable normal access token (auto-login)
    const verifyRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: clientEmail,
      otp: actualOtp,
      verificationToken,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.token).toEqual(expect.any(String));
    expect(verifyRes.body.user.isVerified).toBe(true);
    expect(verifyRes.body.user.role).toBe('platform_client');

    // Verified user can access protected endpoints
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${verifyRes.body.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.isVerified).toBe(true);

    // Cannot reuse used OTP
    const replayRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: clientEmail,
      otp: actualOtp,
    });
    expect([400, 409]).toContain(replayRes.status);
  });

  it('resumes incomplete verification across unverified login, enforces cooldown & attempt lockout, and blocks duplicate registration', async () => {
    const nodeEmail = trackEmail('node_resume');
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Node Resume',
      email: nodeEmail,
      password,
      role: 'node_participant',
    });
    expect(reg.status).toBe(201);

    // Duplicate registration returns 409 EMAIL_VERIFICATION_REQUIRED without creating another user
    const dupReg = await request(app).post('/api/auth/register').send({
      name: 'Node Resume',
      email: nodeEmail,
      password,
      role: 'node_participant',
    });
    expect(dupReg.status).toBe(409);
    expect(dupReg.body.code).toBe('EMAIL_VERIFICATION_REQUIRED');
    expect(await User.countDocuments({ email: nodeEmail })).toBe(1);

    // Login with unverified account validates credentials and returns verification challenge (no session token)
    const loginUnverified = await request(app).post('/api/auth/login').send({
      email: nodeEmail,
      password,
    });
    expect(loginUnverified.status).toBe(403);
    expect(loginUnverified.body.code).toBe('EMAIL_VERIFICATION_REQUIRED');
    expect(loginUnverified.body.verificationRequired).toBe(true);
    expect(loginUnverified.body.token).toBeUndefined();
    expect(loginUnverified.body.verificationToken).toEqual(expect.any(String));

    // Cooldown prevents immediate resend spam
    const immediateResend = await request(app).post('/api/auth/resend-signup-otp').send({
      email: nodeEmail,
      verificationToken: loginUnverified.body.verificationToken,
    });
    expect(immediateResend.status).toBe(429);
    expect(immediateResend.body.retryAfterSeconds).toBeGreaterThan(0);

    // Failed SMTP resend does NOT invalidate a still-usable previous OTP
    await User.updateOne(
      { email: nodeEmail },
      {
        $set: {
          signupOtpHash: hashOtp('774411'),
          signupOtpExpires: new Date(Date.now() + 600_000),
          lastOtpSentAt: new Date(Date.now() - 120_000),
        },
      }
    );
    vi.stubEnv('SMTP_ENABLED', 'true');
    vi.stubEnv('SMTP_HOST', '127.0.0.1');
    vi.stubEnv('SMTP_PORT', '19999'); // Guaranteed closed port in test
    const failedResend = await request(app).post('/api/auth/resend-signup-otp').send({ email: nodeEmail });
    expect(failedResend.status).toBe(503);
    expect(failedResend.body.code).toBe('EMAIL_DELIVERY_FAILED');
    vi.unstubAllEnvs();
    vi.stubEnv('DEV_SKIP_OTP_VERIFICATION', 'false');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'false');

    // Cross-application continuation without same-device verificationToken succeeds using previous preserved OTP
    const crossAppVerify = await request(app).post('/api/auth/verify-signup-otp').send({
      email: nodeEmail,
      otp: '774411',
    });
    expect(crossAppVerify.status).toBe(200);
    expect(crossAppVerify.body.token).toEqual(expect.any(String));
    expect(crossAppVerify.body.user.role).toBe('node_participant');

    // Unverified Node API key rejected on Socket.IO
    const unverifiedApiEmail = trackEmail('unverified_apikey');
    const uApi = await User.create({
      name: 'Unverified Key Owner',
      email: unverifiedApiEmail,
      password: await bcrypt.hash(password, 10),
      role: 'node_participant',
      isVerified: false,
    });
    const fakeKey = crypto.randomBytes(16).toString('hex');
    await NodeDevice.create({
      userId: uApi._id,
      deviceName: 'Unverified Device',
      apiKey: fakeKey,
      region: 'UNKNOWN',
    });
    const apiKeySockErr = await new Promise((resolve) => {
      authenticateSocketHandshake({ handshake: { auth: { apiKey: fakeKey }, query: {}, headers: {} } }, resolve);
    });
    expect(apiKeySockErr).toBeInstanceOf(Error);
    expect(apiKeySockErr.message).toMatch(/not authorized/i);
  });

  it('rejects expired OTPs, enforces OTP brute-force lockout, and validates single-use reset authorization', async () => {
    const dualEmail = trackEmail('dual_role');
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Dual Account',
      email: dualEmail,
      password,
      role: 'both',
    });
    expect(reg.status).toBe(201);

    // Expired OTP rejected
    await User.updateOne(
      { email: dualEmail },
      { $set: { signupOtpHash: hashOtp('111222'), signupOtpExpires: new Date(Date.now() - 5_000) } }
    );
    const expiredRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: dualEmail,
      otp: '111222',
    });
    expect(expiredRes.status).toBe(400);

    // Brute-force lockout after 5 bad attempts
    await User.updateOne(
      { email: dualEmail },
      { $set: { signupOtpHash: hashOtp('333444'), signupOtpExpires: new Date(Date.now() + 600_000), otpAttempts: 0, otpLockedUntil: null } }
    );
    for (let i = 0; i < 5; i += 1) {
      const attempt = await request(app).post('/api/auth/verify-signup-otp').send({
        email: dualEmail,
        otp: '999999',
      });
      expect(attempt.status).toBe(400);
    }
    const lockedRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: dualEmail,
      otp: '333444',
    });
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.body.code).toBe('OTP_LOCKED');

    // Clear lock & verify dual-role account
    await User.updateOne({ email: dualEmail }, { $set: { otpAttempts: 0, otpLockedUntil: null } });
    const verifyRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: dualEmail,
      otp: '333444',
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user.role).toBe('both');

    // Dual-role cannot access admin routes
    const adminCheck = await request(app)
      .get('/api/admin/infrastructure')
      .set('Authorization', `Bearer ${verifyRes.body.token}`);
    expect(adminCheck.status).toBe(403);

    // Password reset: single-use resetToken cannot be reused and cannot be swapped with signup OTP
    await request(app).post('/api/auth/forgot-password').send({ email: dualEmail });
    await User.updateOne(
      { email: dualEmail },
      { $set: { resetOtpHash: hashOtp('555666'), resetOtpExpires: new Date(Date.now() + 600_000) } }
    );

    const verifyReset = await request(app).post('/api/auth/verify-reset-otp').send({
      email: dualEmail,
      otp: '555666',
    });
    expect(verifyReset.status).toBe(200);
    const resetToken = verifyReset.body.resetToken;
    expect(resetToken).toEqual(expect.any(String));

    const resetOk = await request(app).post('/api/auth/reset-password').send({
      email: dualEmail,
      resetToken,
      newPassword: 'UpdatedDualPassword123',
    });
    expect(resetOk.status).toBe(200);

    // Reusing resetToken is rejected
    const resetReplay = await request(app).post('/api/auth/reset-password').send({
      email: dualEmail,
      resetToken,
      newPassword: 'AnotherDualPassword123',
    });
    expect([400, 409]).toContain(resetReplay.status);

    // Pre-reset token revoked cleanly
    const oldMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${verifyRes.body.token}`);
    expect(oldMe.status).toBe(401);
  });

  it('requires OTP verification before changing an account email address', async () => {
    const originalEmail = trackEmail('email_change_old');
    const nextEmail = trackEmail('email_change_new');

    const user = await User.create({
      name: 'Email Change User',
      email: originalEmail,
      password: await bcrypt.hash(password, 10),
      role: 'platform_client',
      isVerified: true,
    });

    const loginRes = await request(app).post('/api/auth/login').send({
      email: originalEmail,
      password,
    });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.token;

    const reqChange = await request(app)
      .post('/api/users/change-email/request')
      .set('Authorization', `Bearer ${token}`)
      .send({ newEmail: nextEmail, password });
    expect(reqChange.status).toBe(200);

    // Active email MUST remain original until verified
    expect((await User.findById(user._id)).email).toBe(originalEmail);

    await User.updateOne(
      { _id: user._id },
      { $set: { pendingEmailOtpHash: hashOtp('246810'), pendingEmailOtpExpires: new Date(Date.now() + 600_000) } }
    );
    const verifyChange = await request(app)
      .post('/api/users/change-email/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ otp: '246810' });
    expect(verifyChange.status).toBe(200);
    expect(verifyChange.body.user.email).toBe(nextEmail);
    expect((await User.findById(user._id)).email).toBe(nextEmail);
  });
});
