import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';

import { app } from '../server.js';
import config, {
  isUnverifiedDevRegistrationEnabled,
  validateProductionSecurityConfig,
} from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import RevokedToken from '../models/RevokedToken.js';
import generateToken from '../utils/generateToken.js';
import { resetAuthRateLimitsForTests } from '../middleware/securityMiddleware.js';

const prefix = `sec_audit_${Date.now()}`;
const strongPassword = 'AuditPass123';
const createdEmails = [];

const runServerBootCheck = (extraEnv) =>
  new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', "await import('./config/env.js'); console.log('BOOT_OK');"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ...extraEnv,
        },
      }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(process.env.MONGO_URI);
  }
  await Promise.all([User.init(), Wallet.init(), RevokedToken.init()]);
});

beforeEach(() => {
  resetAuthRateLimitsForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  const users = await User.find({
    $or: [
      { name: prefix },
      { email: { $in: createdEmails } },
    ],
  }).select('_id');
  const ids = users.map((u) => u._id);
  await Wallet.deleteMany({ userId: { $in: ids } });
  await RevokedToken.deleteMany({ userId: { $in: ids } });
  await User.deleteMany({ _id: { $in: ids } });
});

describe('Authentication Security and Production Readiness Audit', () => {
  it('blocks privilege escalation during registration, mass-assignment, and role updates', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');

    // 1. Public registration with role=admin is strictly denied
    const adminReg = await request(app)
      .post('/api/auth/register')
      .send({
        name: prefix,
        email: `${prefix}_admin_attempt@test.io`,
        password: strongPassword,
        role: 'admin',
      });
    expect(adminReg.status).toBe(400);
    expect(await User.findOne({ email: `${prefix}_admin_attempt@test.io` })).toBeNull();

    // 2. Mass assignment of privileged fields is ignored during registration
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'false');
    vi.stubEnv('DEV_SKIP_OTP_VERIFICATION', 'false');
    const injectedEmail = `${prefix}_mass@test.io`;
    createdEmails.push(injectedEmail);
    const massAssign = await request(app)
      .post('/api/auth/register')
      .send({
        name: prefix,
        email: injectedEmail,
        password: strongPassword,
        role: 'platform_client',
        isVerified: true,
        status: 'active',
        authorizationVersion: 99,
      });
    expect(massAssign.status).toBe(201);
    expect(massAssign.body.token).toBeUndefined();
    const massUser = await User.findOne({ email: injectedEmail });
    expect(massUser.isVerified).toBe(false);
    expect(massUser.authorizationVersion).toBe(0);

    // 3. Authenticated standard user cannot escalate role to admin via PUT /api/users/role
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    const clientEmail = `${prefix}_client@test.io`;
    createdEmails.push(clientEmail);
    const clientReg = await request(app)
      .post('/api/auth/register')
      .send({
        name: prefix,
        email: clientEmail,
        password: strongPassword,
        role: 'platform_client',
      });
    expect(clientReg.status).toBe(201);
    const token = clientReg.body.token;

    const roleEsc = await request(app)
      .put('/api/users/role')
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'admin', password: strongPassword, confirm: true });
    expect(roleEsc.status).toBe(400);
    expect((await User.findOne({ email: clientEmail })).role).toBe('platform_client');

    // 4. Non-admin JWT is blocked from /api/admin/users
    const adminRoute = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${token}`);
    expect(adminRoute.status).toBe(403);
  });

  it('enforces case-insensitive email uniqueness and handles concurrent duplicate registrations cleanly', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    const canonical = `${prefix}_dup@test.io`;
    createdEmails.push(canonical);

    const results = await Promise.all([
      request(app).post('/api/auth/register').send({
        name: prefix, email: `  ${canonical.toUpperCase()}  `, password: strongPassword, role: 'platform_client',
      }),
      request(app).post('/api/auth/register').send({
        name: prefix, email: canonical, password: strongPassword, role: 'platform_client',
      }),
    ]);

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await User.countDocuments({ email: canonical })).toBe(1);
  });

  it('enforces strong password policy, hashes with bcrypt, and prevents type-confusion or credential leakage', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    const email = `${prefix}_hash@test.io`;
    createdEmails.push(email);

    // Weak passwords & non-string type confusion rejected with 400
    for (const badPassword of ['weakpass', 'nouppercase1', 'NOLOWERCASE1', 'NoDigitsHere', 'A'.repeat(129) + 'a1', ['Pass1234'], { $ne: '' }]) {
      const bad = await request(app)
        .post('/api/auth/register')
        .send({ name: prefix, email, password: badPassword, role: 'platform_client' });
      expect(bad.status).toBe(400);
    }

    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: prefix, email, password: strongPassword, role: 'platform_client' });
    expect(res.status).toBe(201);

    const saved = await User.findOne({ email });
    expect(saved.password).toMatch(/^\$2[aby]\$10\$/);
    expect(await bcrypt.compare(strongPassword, saved.password)).toBe(true);

    // NoSQL / type confusion in login payload rejected cleanly without 500
    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: { $ne: '' } });
    expect(badLogin.status).toBe(400);

    // /me and /profile redact password hash and OTP secrets
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.password).toBeUndefined();
    expect(me.body.user.signupOtpHash).toBeUndefined();
    expect(me.body.user.resetOtpHash).toBeUndefined();
  });

  it('enforces JWT validation, expiration, revocation on logout, and invalidation on password reset', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    const email = `${prefix}_jwt@test.io`;
    createdEmails.push(email);

    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: prefix, email, password: strongPassword, role: 'platform_client' });
    const token = reg.body.token;
    const userDoc = await User.findOne({ email });

    // Expired or tampered token rejected
    const expiredToken = jwt.sign(
      { id: userDoc._id, jti: crypto.randomUUID(), authorizationVersion: 0 },
      config.jwt.secret,
      { algorithm: 'HS256', expiresIn: '-10s' }
    );
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expiredToken}`)).status).toBe(401);

    const wrongSecret = jwt.sign(
      { id: userDoc._id, jti: crypto.randomUUID(), authorizationVersion: 0 },
      'wrong_secret_value_not_valid_for_verification',
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${wrongSecret}`)).status).toBe(401);

    // Password reset flow invalidates existing JWT via authorizationVersion
    const forgot = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email });
    expect(forgot.status).toBe(200);
    const resetOtp = forgot.body.devOtp;
    expect(resetOtp).toMatch(/^\d{6}$/);

    const verifyReset = await request(app)
      .post('/api/auth/verify-reset-otp')
      .send({ email, otp: resetOtp });
    expect(verifyReset.status).toBe(200);

    const newPassword = 'NewAuditPass456';
    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, otp: resetOtp, newPassword });
    expect(resetRes.status).toBe(200);

    // Pre-reset token is now invalid
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);

    // Reusing reset OTP fails cleanly
    expect((await request(app).post('/api/auth/reset-password').send({ email, otp: resetOtp, newPassword: 'AnotherPass789' })).status).toBe(400);

    // Old password no longer works; new password issues fresh token that revokes on logout
    expect((await request(app).post('/api/auth/login').send({ email, password: strongPassword })).status).toBe(401);
    const relogin = await request(app).post('/api/auth/login').send({ email, password: newPassword });
    expect(relogin.status).toBe(200);
    const freshToken = relogin.body.token;
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${freshToken}`)).status).toBe(200);

    expect((await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${freshToken}`)).status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${freshToken}`)).status).toBe(401);
  });

  it('prevents unauthenticated user-status enumeration in loginUser and enforces login/register rate limiting', async () => {
    const blockedEmail = `${prefix}_blocked@test.io`;
    const unverifiedEmail = `${prefix}_unverified@test.io`;
    createdEmails.push(blockedEmail, unverifiedEmail);
    const passwordHash = await bcrypt.hash(strongPassword, 10);

    await User.create([
      {
        name: prefix, email: blockedEmail, password: passwordHash,
        role: 'platform_client', isVerified: true, status: 'blocked',
      },
      {
        name: prefix, email: unverifiedEmail, password: passwordHash,
        role: 'platform_client', isVerified: false, status: 'active',
      },
    ]);

    // Wrong password against blocked or unverified account must NOT leak 403 account status
    const wrongBlocked = await request(app)
      .post('/api/auth/login')
      .send({ email: blockedEmail, password: 'WrongPassword123' });
    expect(wrongBlocked.status).toBe(401);
    expect(wrongBlocked.body.message).toBe('Invalid email or password');

    const wrongUnverified = await request(app)
      .post('/api/auth/login')
      .send({ email: unverifiedEmail, password: 'WrongPassword123' });
    expect(wrongUnverified.status).toBe(401);
    expect(wrongUnverified.body.message).toBe('Invalid email or password');

    // Correct password reveals status / verification denial
    expect((await request(app).post('/api/auth/login').send({ email: blockedEmail, password: strongPassword })).status).toBe(403);
    expect((await request(app).post('/api/auth/login').send({ email: unverifiedEmail, password: strongPassword })).status).toBe(403);

    // Failed login attempt lockout triggers 429 after 5 failed attempts on same account/IP
    resetAuthRateLimitsForTests();
    for (let i = 0; i < 5; i++) {
      const fail = await request(app)
        .post('/api/auth/login')
        .send({ email: unverifiedEmail, password: 'WrongPassword999' });
      expect(fail.status).toBe(401);
    }
    const locked = await request(app)
      .post('/api/auth/login')
      .send({ email: unverifiedEmail, password: strongPassword });
    expect(locked.status).toBe(429);

    // Registration rate limiter triggers 429 after 15 requests in window
    resetAuthRateLimitsForTests();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    for (let i = 0; i < 15; i++) {
      const attempt = await request(app)
        .post('/api/auth/register')
        .send({ name: prefix, email: `invalid-email-${i}`, password: strongPassword, role: 'platform_client' });
      expect(attempt.status).toBe(400);
    }
    const throttledReg = await request(app)
      .post('/api/auth/register')
      .send({ name: prefix, email: `${prefix}_rl@test.io`, password: strongPassword, role: 'platform_client' });
    expect(throttledReg.status).toBe(429);
  });

  it('requires explicit dev bypass flag (SMTP_ENABLED=false alone never bypasses) and fails closed in production', async () => {
    // 1. SMTP_ENABLED=false alone in dev does NOT bypass email verification
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SMTP_ENABLED', 'false');
    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'false');
    vi.stubEnv('DEV_SKIP_OTP_VERIFICATION', 'false');
    const emailNoBypass = `${prefix}_nobypass@test.io`;
    createdEmails.push(emailNoBypass);
    const devReg = await request(app)
      .post('/api/auth/register')
      .send({ name: prefix, email: emailNoBypass, password: strongPassword, role: 'platform_client' });
    expect(devReg.status).toBe(201);
    expect(devReg.body.token).toBeUndefined();
    expect((await User.findOne({ email: emailNoBypass })).isVerified).toBe(false);

    // 2. Production with SMTP disabled fails closed on registration and forgot-password, while allowing verified users to log in
    const verifiedProdEmail = `${prefix}_prod_verified@test.io`;
    createdEmails.push(verifiedProdEmail);
    await User.create({
      name: prefix,
      email: verifiedProdEmail,
      password: await bcrypt.hash(strongPassword, 10),
      role: 'platform_client',
      isVerified: true,
      authorizationVersion: 0,
    });

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_ENABLED', 'false');
    expect((await request(app).post('/api/auth/register').send({
      name: prefix, email: `${prefix}_prod_blocked@test.io`, password: strongPassword, role: 'platform_client',
    })).status).toBe(503);
    expect((await request(app).post('/api/auth/forgot-password').send({ email: verifiedProdEmail })).status).toBe(503);
    expect((await request(app).post('/api/auth/login').send({ email: verifiedProdEmail, password: strongPassword })).status).toBe(200);

    // 3. Production with bypass enabled fails closed both at controller runtime and config startup check
    expect(isUnverifiedDevRegistrationEnabled({ ALLOW_UNVERIFIED_DEV_REGISTRATION: 'true' })).toBe(true);
    expect(validateProductionSecurityConfig({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb://localhost:27017/netshare_db',
      JWT_SECRET: 'strong_production_secret_over_32_characters_long',
      ALLOW_UNVERIFIED_DEV_REGISTRATION: 'true',
    }).ok).toBe(false);

    vi.stubEnv('ALLOW_UNVERIFIED_DEV_REGISTRATION', 'true');
    const prodRuntimeBypass = await request(app)
      .post('/api/auth/register')
      .send({ name: prefix, email: `${prefix}_prod_fail@test.io`, password: strongPassword, role: 'platform_client' });
    expect(prodRuntimeBypass.status).toBe(503);

    // Real subprocess boot check: production MUST exit non-zero if bypass is enabled, and boot 0 cleanly when SMTP is off & bypass is false
    const failBoot = await runServerBootCheck({
      NODE_ENV: 'production',
      VITEST: 'false',
      MONGO_URI: 'mongodb://localhost:27017/netshare_db',
      JWT_SECRET: 'strong_production_secret_over_32_characters_long',
      SMTP_ENABLED: 'false',
      ALLOW_UNVERIFIED_DEV_REGISTRATION: 'true',
      DEV_SKIP_OTP_VERIFICATION: 'false',
    });
    expect(failBoot.code).toBe(1);
    expect(failBoot.stderr).toContain('FATAL');

    const cleanBoot = await runServerBootCheck({
      NODE_ENV: 'production',
      VITEST: 'false',
      MONGO_URI: 'mongodb://localhost:27017/netshare_db',
      JWT_SECRET: 'strong_production_secret_over_32_characters_long',
      SMTP_ENABLED: 'false',
      ALLOW_UNVERIFIED_DEV_REGISTRATION: 'false',
      DEV_SKIP_OTP_VERIFICATION: 'false',
    });
    expect(cleanBoot.code).toBe(0);
    expect(cleanBoot.stdout).toContain('BOOT_OK');
  });
});
