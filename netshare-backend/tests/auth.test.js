import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import config from '../config/env.js';
import { app } from '../server.js';
import User from '../models/User.js';
import RevokedToken from '../models/RevokedToken.js';
import generateToken from '../utils/generateToken.js';
import { hashToken, isTokenRevoked } from '../services/tokenRevocationService.js';
import { authenticateSocketHandshake, disconnectTokenSockets, getIoInstance, socketRegistry } from '../services/socketService.js';

// Wait for DB connection
beforeAll(async () => {
  // Give server time to initialize
  await new Promise(resolve => setTimeout(resolve, 3000));
}, 15000);

afterAll(async () => {
  // Clean up test data
  try {
    const User = (await import('../models/User.js')).default;
    const Wallet = (await import('../models/Wallet.js')).default;
    await User.deleteMany({ email: { $regex: /^test_phase0_/ } });
    await Wallet.deleteMany({ userId: { $exists: false } });
  } catch (e) {
    // Connection may already be closed by another test suite
  }
});

describe('Phase 0: Security Foundation Tests', () => {
  // === REGISTRATION SECURITY ===
  
  describe('Registration — Admin Role Blocking', () => {
    it('should reject registration with role=admin', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test Admin',
          email: 'test_phase0_admin@test.io',
          password: 'TestPass1',
          role: 'admin',
        });
      
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Invalid role');
    });
    
    it('should allow registration with role=platform_client', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test Client',
          email: 'test_phase0_client@test.io',
          password: 'TestPass1',
          role: 'platform_client',
        });
      
      expect(res.status).toBe(201);
      expect(res.body.userId).toBeDefined();
    });
    
    it('should allow registration with role=node_participant', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test Node',
          email: 'test_phase0_node@test.io',
          password: 'TestPass1',
          role: 'node_participant',
        });
      
      expect(res.status).toBe(201);
    });
    
    it('should allow registration with role=both', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test Both',
          email: 'test_phase0_both@test.io',
          password: 'TestPass1',
          role: 'both',
        });
      
      expect(res.status).toBe(201);
    });
  });
  
  describe('Registration — devOtp behavior', () => {
    it('should include devOtp in development mode', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Test DevOtp',
          email: 'test_phase0_devotp@test.io',
          password: 'TestPass1',
          role: 'platform_client',
        });
      
      expect(res.status).toBe(201);
      // In dev mode, devOtp should be present
      if (process.env.NODE_ENV === 'development') {
        expect(res.body.devOtp).toBeDefined();
      }
    });
  });
  
  // === AUTH MIDDLEWARE ===
  
  describe('Protected Routes', () => {
    it('should reject requests without JWT', async () => {
      const res = await request(app)
        .get('/api/users/profile');
      
      expect(res.status).toBe(401);
    });
    
    it('should reject requests with invalid JWT', async () => {
      const res = await request(app)
        .get('/api/users/profile')
        .set('Authorization', 'Bearer invalid_token_here');
      
      expect(res.status).toBe(401);
    });
  });

  // === AUTHENTICATION & SESSION SECURITY HARDENING ===

  describe('Authentication & Session Security Hardening', () => {
    let testUser;
    const testPassword = 'Password123!';
    let activeToken;

    beforeAll(async () => {
      const hashedPassword = await bcrypt.hash(testPassword, 10);
      testUser = await User.create({
        name: 'Auth Security User',
        email: `test_auth_sec_${Date.now()}@test.io`,
        password: hashedPassword,
        role: 'platform_client',
        isVerified: true,
        status: 'active',
        authorizationVersion: 0,
      });

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({
          email: testUser.email,
          password: testPassword,
        });
      activeToken = loginRes.body.token;
    });

    afterAll(async () => {
      if (testUser?._id) {
        await User.deleteOne({ _id: testUser._id });
        await RevokedToken.deleteMany({ userId: testUser._id });
      }
    });

    it('1. Successful logout invalidates token server-side (POST /api/auth/logout)', async () => {
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${activeToken}`);

      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body.success).toBe(true);
      expect(logoutRes.body.message).toContain('Logged out successfully');

      const tokenHash = hashToken(activeToken);
      const record = await RevokedToken.findOne({ tokenHash });
      expect(record).toBeDefined();
      expect(record.tokenHash).toBe(tokenHash);
      expect(record.userId.toString()).toBe(testUser._id.toString());
      expect(record.reason).toBe('logout');
      expect(record.token).toBeUndefined();
    });

    it('2. Duplicate logout behaves idempotently (POST /api/auth/logout)', async () => {
      const dupRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${activeToken}`);

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.success).toBe(true);
      expect(dupRes.body.message).toContain('Logged out successfully');
    });

    it('3. Revocation persists in database across simulated restarts and is rejected', async () => {
      const isRevoked = await isTokenRevoked(activeToken);
      expect(isRevoked).toBe(true);

      const res = await request(app)
        .get('/api/users/profile')
        .set('Authorization', `Bearer ${activeToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_REVOKED');
    });

    it('4. Revoked token denied by REST (401 TOKEN_REVOKED)', async () => {
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${activeToken}`);

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('TOKEN_REVOKED');
      expect(res.body.error.message).toContain('revoked');
    });

    it('5. Revoked token denied during socket handshake (authenticateSocketHandshake)', async () => {
      const fakeSocket = {
        handshake: {
          auth: { token: activeToken },
          query: {},
          headers: {},
        },
      };

      let handshakeError = null;
      await authenticateSocketHandshake(fakeSocket, (err) => {
        handshakeError = err;
      });

      expect(handshakeError).toBeDefined();
      expect(handshakeError.message).toContain('token has been revoked');
    });

    it('6. Already-connected socket loses authorization when token revoked (disconnectTokenSockets)', async () => {
      const testSocketId = `test_socket_${Date.now()}`;
      let emittedEvent = null;
      let emittedData = null;
      let disconnected = false;

      const mockSocket = {
        id: testSocketId,
        emit: (event, data) => {
          emittedEvent = event;
          emittedData = data;
        },
        disconnect: (close) => {
          disconnected = close;
        },
      };

      const io = getIoInstance();
      if (io?.sockets?.sockets) {
        io.sockets.sockets.set(testSocketId, mockSocket);
      }

      socketRegistry.set(testSocketId, {
        type: 'client',
        id: testUser._id.toString(),
        user: testUser,
        token: activeToken,
        tokenHash: hashToken(activeToken),
        authorizationVersion: 0,
      });

      disconnectTokenSockets(activeToken);

      expect(emittedEvent).toBe('auth_revoked');
      expect(emittedData.message).toContain('token has been revoked');
      expect(disconnected).toBe(true);

      if (io?.sockets?.sockets) {
        io.sockets.sockets.delete(testSocketId);
      }
      socketRegistry.delete(testSocketId);
    });

    it('7. Multi-device sessions: logging out of device A preserves session on device B', async () => {
      const tokenA = generateToken(testUser);
      const tokenB = generateToken(testUser);

      expect(tokenA).not.toBe(tokenB);

      const resA1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenA}`);
      const resB1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenB}`);
      expect(resA1.status).toBe(200);
      expect(resB1.status).toBe(200);

      const logoutA = await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${tokenA}`);
      expect(logoutA.status).toBe(200);

      const resA2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenA}`);
      expect(resA2.status).toBe(401);
      expect(resA2.body.error.code).toBe('TOKEN_REVOKED');

      const resB2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenB}`);
      expect(resB2.status).toBe(200);
      expect((resB2.body.user._id || resB2.body.user.id).toString()).toBe(testUser._id.toString());

      // Socket handshake for Device B remains fully authorized
      const socketB = {
        handshake: { auth: { token: tokenB }, query: {}, headers: {} },
      };
      let errorB = null;
      await authenticateSocketHandshake(socketB, (err) => { errorB = err; });
      expect(errorB).toBeFalsy();
      expect(socketB.user).toBeDefined();
    });

    it('8. Password-change / reset invalidation across all devices (authorizationVersion)', async () => {
      const freshUser = await User.findById(testUser._id);
      const preChangeToken = generateToken(freshUser);

      const preRes = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${preChangeToken}`);
      expect(preRes.status).toBe(200);

      const newPassword = 'NewSecretPassword456!';
      const changeRes = await request(app)
        .put('/api/users/change-password')
        .set('Authorization', `Bearer ${preChangeToken}`)
        .send({
          oldPassword: testPassword,
          newPassword,
        });
      expect(changeRes.status).toBe(200);

      const updatedUser = await User.findById(testUser._id);
      expect(updatedUser.authorizationVersion).toBeGreaterThan(freshUser.authorizationVersion || 0);

      // Pre-change token is rejected on REST
      const postDenialRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${preChangeToken}`);
      expect(postDenialRes.status).toBe(401);
      expect(postDenialRes.body.error.code).toBe('TOKEN_REVOKED');
      expect(postDenialRes.body.error.message).toContain('Session invalidated');

      // Pre-change token is rejected on socket handshake
      const oldSocket = { handshake: { auth: { token: preChangeToken }, query: {}, headers: {} } };
      let oldSocketErr = null;
      await authenticateSocketHandshake(oldSocket, (err) => { oldSocketErr = err; });
      expect(oldSocketErr).toBeDefined();
      expect(oldSocketErr.message).toMatch(/session invalidated/i);

      // Login with new password succeeds and produces a working token
      const reloginRes = await request(app)
        .post('/api/auth/login')
        .send({
          email: testUser.email,
          password: newPassword,
        });
      expect(reloginRes.status).toBe(200);
      const postChangeToken = reloginRes.body.token;

      const validRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${postChangeToken}`);
      expect(validRes.status).toBe(200);

      // New socket handshake succeeds
      const newSocket = { handshake: { auth: { token: postChangeToken }, query: {}, headers: {} } };
      let newSocketErr = null;
      await authenticateSocketHandshake(newSocket, (err) => { newSocketErr = err; });
      expect(newSocketErr).toBeFalsy();
    });

    it('9. Storage failure in revocation check fails closed with 503 (SERVICE_UNAVAILABLE)', async () => {
      const freshUser = await User.findById(testUser._id);
      const validToken = generateToken(freshUser);

      const spy = vi.spyOn(RevokedToken, 'findOne').mockImplementationOnce(() => {
        throw new Error('Database cluster connection failure');
      });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${validToken}`);

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.body.error.message).toContain('unavailable');

      spy.mockRestore();
    });

    it('10. Task and session authorization is blocked after token revocation', async () => {
      const freshUser = await User.findById(testUser._id);
      const taskToken = generateToken(freshUser);

      const okRes = await request(app)
        .get('/api/tasks/my-tasks')
        .set('Authorization', `Bearer ${taskToken}`);
      expect(okRes.status).not.toBe(401);

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${taskToken}`);
      expect(logoutRes.status).toBe(200);

      const getTasksRes = await request(app)
        .get('/api/tasks/my-tasks')
        .set('Authorization', `Bearer ${taskToken}`);
      expect(getTasksRes.status).toBe(401);
      expect(getTasksRes.body.error.code).toBe('TOKEN_REVOKED');

      const postTaskRes = await request(app)
        .post('/api/tasks')
        .set('Authorization', `Bearer ${taskToken}`)
        .send({
          serviceType: 'public_data_fetch',
          targetUrl: 'https://example.com/api',
        });
      expect(postTaskRes.status).toBe(401);
      expect(postTaskRes.body.error.code).toBe('TOKEN_REVOKED');
    });

    it('11. Expired token is rejected', async () => {
      const expiredToken = jwt.sign(
        { id: testUser._id, exp: Math.floor(Date.now() / 1000) - 30 },
        config.jwt.secret
      );

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('12. Malformed, forged, or unsigned tokens are rejected', async () => {
      const res1 = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer this.is.garbage');
      expect(res1.status).toBe(401);
      expect(res1.body.error.code).toBe('INVALID_TOKEN');

      const forgedToken = jwt.sign({ id: testUser._id }, 'wrong_secret_attacker');
      const res2 = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${forgedToken}`);
      expect(res2.status).toBe(401);
      expect(res2.body.error.code).toBe('INVALID_TOKEN');

      const res3 = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer ');
      expect(res3.status).toBe(401);
      expect(res3.body.error.code).toBe('NO_TOKEN');
    });

    it('13. Role authorization blocks platform_client from admin operations', async () => {
      const freshUser = await User.findById(testUser._id);
      const clientToken = generateToken(freshUser);

      const adminRes = await request(app)
        .get('/api/admin/nodes')
        .set('Authorization', `Bearer ${clientToken}`);

      expect(adminRes.status).toBe(403);
      expect(adminRes.body.message).toContain('Access denied');
    });
  });
  
  // === HEALTH ENDPOINTS ===
  
  describe('Health Endpoints', () => {
    it('should respond to liveness probe', async () => {
      const res = await request(app).get('/health/live');
      
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('alive');
    });
    
    it('should respond to readiness probe', async () => {
      const res = await request(app).get('/health/ready');
      
      expect(res.status).toBe(200);
      expect(res.body.checks.mongodb).toBe('connected');
    });
  });
  
  // === CORS ===
  
  describe('CORS', () => {
    it('should accept requests from configured origins', async () => {
      const res = await request(app)
        .get('/health/live')
        .set('Origin', 'http://localhost:5173');
      
      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    });
  });
  
  // === SECURITY HEADERS ===
  
  describe('Security Headers', () => {
    it('should include Helmet security headers', async () => {
      const res = await request(app).get('/health/live');
      
      // Helmet sets these by default
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
    });
  });
  
  // === REQUEST ID ===
  
  describe('Request Correlation ID', () => {
    it('should return X-Request-ID header', async () => {
      const res = await request(app).get('/health/live');
      
      expect(res.headers['x-request-id']).toBeDefined();
      expect(res.headers['x-request-id']).toMatch(/^req_/);
    });
    
    it('should accept and echo existing X-Request-ID', async () => {
      const res = await request(app)
        .get('/health/live')
        .set('X-Request-ID', 'test-correlation-123');
      
      expect(res.headers['x-request-id']).toBe('test-correlation-123');
    });
  });
  
  // === 404 ===
  
  describe('404 Handler', () => {
    it('should return structured 404 for unknown routes', async () => {
      const res = await request(app).get('/api/nonexistent');
      
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(res.body.error.requestId).toBeDefined();
    });
  });
  
  // === SSRF PROTECTION ===
  
  describe('SSRF Target Validation', () => {
    let validateTarget;
    
    beforeAll(async () => {
      const mod = await import('../services/targetValidationService.js');
      validateTarget = mod.validateTarget;
    });
    
    it('should block localhost', async () => {
      const result = await validateTarget('http://localhost/test');
      expect(result.valid).toBe(false);
    });
    
    it('should block 127.0.0.1', async () => {
      const result = await validateTarget('http://127.0.0.1/test');
      expect(result.valid).toBe(false);
    });
    
    it('should block RFC1918 10.x.x.x', async () => {
      const result = await validateTarget('http://10.0.0.1/admin');
      expect(result.valid).toBe(false);
    });
    
    it('should block RFC1918 192.168.x.x', async () => {
      const result = await validateTarget('http://192.168.1.1/admin');
      expect(result.valid).toBe(false);
    });
    
    it('should block cloud metadata endpoint', async () => {
      const result = await validateTarget('http://169.254.169.254/latest/meta-data/');
      expect(result.valid).toBe(false);
    });
    
    it('should block file:// protocol', async () => {
      const result = await validateTarget('file:///etc/passwd');
      expect(result.valid).toBe(false);
    });
    
    it('should block ftp:// protocol', async () => {
      const result = await validateTarget('ftp://evil.com/data');
      expect(result.valid).toBe(false);
    });
    
    it('should allow valid public URLs', async () => {
      const result = await validateTarget('https://httpbin.org/get');
      expect(result.valid).toBe(true);
    });
  });
});
